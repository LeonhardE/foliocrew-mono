"""Bounded native quotes with verified provider identity, never portfolio inputs."""

import hashlib
import json
import math
import os
import re
import select
import subprocess
import sys
import time
from datetime import datetime, timedelta
from datetime import time as local_time
from decimal import Decimal, InvalidOperation
from threading import Lock
from typing import Annotated
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query, Request, Response
from starlette.concurrency import run_in_threadpool

from folioview_shared.valuation import (
    VALUATION_CONTRACT,
    ValuationError,
    quote_request,
    validate_quote_batch,
)

from .cost_controls import MarketCostRoute
from .manual_quote_access import require_manual_quote_user
from .market_cache import (
    DAILY_LIMIT_REACHED,
    MANUAL_QUOTE_REUSE_SECONDS,
    MINUTE_LIMIT_REACHED,
    QUOTE_CACHE_PREFIX,
    RECENT_CACHE,
    REFRESH_PENDING,
    YAHOO_COOLDOWN,
    CacheUnavailable,
)
from .market_data import MarketService, get_market_service
from .stock_metrics import METRICS_LOCK
from .valuation_fx import stamp
from .valuation_http import public_request, unique_object
from .yahoo_provider import NEW_YORK

router = APIRouter(route_class=MarketCostRoute)
MAX_REFRESH = 12
WORKER_SECONDS = 7
WORK_SECONDS = 10
MAX_WORKER_OUTPUT_BYTES = 32768
TTL = 900
OPEN = local_time(9, 30)
CLOSE = local_time(16)
QUOTE_LIMIT_HEADER = "X-Foliocrew-Quote-Limit"
# Narrow mapping from the pinned provider's MIC/suffix and exchange-code tables.
# A suffix is not identity evidence: returned symbol/exchange/currency must match.
MARKETS = {
    "XNYS": ("", {"NYQ", "NYSE"}),
    "XNAS": ("", {"NMS", "NGM", "NCM", "NAS", "NASDAQ"}),
    "ARCX": ("", {"PCX"}),
    "BATS": ("", {"BTS"}),
    "XASE": ("", {"ASE"}),
    "XTSE": (".TO", {"TOR"}),
    "XTSX": (".V", {"VAN"}),
    "CNSX": (".CN", {"CNQ"}),
    "NEOE": (".NE", {"NEO"}),
}
NATIVE_SYMBOL = re.compile(r"^[A-Z0-9][A-Z0-9.-]{0,24}$")
QUOTE_WORKER = """
import concurrent.futures
import contextlib
import io
import json
import math
import sys
from datetime import datetime
output = sys.stdout
with contextlib.redirect_stdout(io.StringIO()):
    import yfinance as yf
    def fetch(symbol):
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                ticker = yf.Ticker(symbol)
                ticker.history(period="5d", interval="1d", auto_adjust=False,
                               actions=False, timeout=2, raise_errors=True, repair=False)
                meta = ticker.get_history_metadata(repair=False)
            keys = ("symbol", "exchangeName", "instrumentType", "currency", "regularMarketPrice",
                    "regularMarketTime", "exchangeTimezoneName")
            result = {key: meta.get(key) for key in keys}
            observed = result["regularMarketTime"]
            if isinstance(observed, datetime):
                try:
                    if (observed.tzinfo is None or observed.utcoffset() is None
                            or observed.microsecond or getattr(observed, "nanosecond", 0)):
                        observed = None
                    else:
                        seconds = observed.timestamp()
                        observed = (int(seconds)
                                    if math.isfinite(seconds) and int(seconds) == seconds else None)
                except (OverflowError, OSError, TypeError, ValueError):
                    observed = None
                result["regularMarketTime"] = observed
            return result
        except Exception as error:
            name = type(error).__name__.lower()
            return {"error": "rate_limited" if "ratelimit" in name else
                    "not_found" if "missing" in name or "delisted" in name
                    else "upstream_unavailable"}
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        jobs = {pool.submit(fetch, symbol): symbol for symbol in json.loads(line)}
        for job in concurrent.futures.as_completed(jobs):
            output.write(json.dumps({"symbol": jobs[job], "metadata": job.result()}) + "\\n")
            output.flush()
        output.write(json.dumps({"done": True}) + "\\n")
        output.flush()
"""


def identity(item):
    return item["symbol"], item["market"], item["currency"]


def cache_key(item):
    return QUOTE_CACHE_PREFIX + hashlib.sha256(json.dumps(identity(item)).encode()).hexdigest()


def provider_symbol(item):
    config = MARKETS.get(item["market"])
    symbol = item["symbol"]
    if not config or not NATIVE_SYMBOL.fullmatch(symbol) or ".." in symbol:
        return None
    suffix = config[0]
    # The canonical symbol is native to its stated exchange, without a vendor suffix.
    if suffix and symbol.endswith(suffix):
        return None
    return symbol.replace(".", "-") + suffix


class YahooQuoteProvider:
    def __init__(self):
        self._lock = Lock()
        self._process: subprocess.Popen[bytes] | None = None

    def _reap_locked(self) -> None:
        process = self._process
        self._process = None
        if process is None:
            return
        for stream in (process.stdin, process.stdout):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass
        if process.poll() is None:
            try:
                process.kill()
            except OSError:
                pass
        try:
            process.wait()
        except OSError:
            pass

    def _ensure_worker_locked(self) -> subprocess.Popen[bytes]:
        if self._process is not None and self._process.poll() is not None:
            self._reap_locked()
        if self._process is None:
            self._process = subprocess.Popen(
                [sys.executable, "-u", "-c", QUOTE_WORKER],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
            )
        return self._process

    def warm(self) -> bool:
        with self._lock:
            try:
                self._ensure_worker_locked()
                return True
            except OSError:
                self._reap_locked()
                return False

    def close(self) -> None:
        with self._lock:
            self._reap_locked()

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass

    def fetch(self, symbols, timeout):
        if not 1 <= len(symbols) <= MAX_REFRESH or not 0 < timeout <= WORKER_SECONDS:
            raise ValueError
        deadline = time.monotonic() + timeout
        payload = (json.dumps(symbols) + "\n").encode("utf-8")
        with self._lock:
            for attempt in range(2):
                output: dict = {}
                total_bytes = 0
                try:
                    process = self._ensure_worker_locked()
                    if process.stdin is None or process.stdout is None:
                        self._reap_locked()
                        return {}
                    process.stdin.write(payload)
                    process.stdin.flush()
                    fd = process.stdout.fileno()
                except OSError:
                    self._reap_locked()
                    if attempt == 0:
                        continue
                    return {}
                buffer = bytearray()
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        # Kill and reap so the timed-out child never stalls or leaks;
                        # complete lines emitted before the deadline stay usable.
                        self._reap_locked()
                        return output
                    try:
                        readable, _, _ = select.select([fd], [], [], remaining)
                    except (OSError, ValueError):
                        self._reap_locked()
                        return output
                    if not readable:
                        self._reap_locked()
                        return output
                    try:
                        chunk = os.read(fd, 4096)
                    except OSError:
                        self._reap_locked()
                        if attempt == 0 and not output and total_bytes == 0:
                            break
                        return output
                    if not chunk:
                        self._reap_locked()
                        if attempt == 0 and not output and total_bytes == 0:
                            break
                        return output
                    total_bytes += len(chunk)
                    if total_bytes > MAX_WORKER_OUTPUT_BYTES:
                        self._reap_locked()
                        return {}
                    buffer.extend(chunk)
                    while (newline := buffer.find(b"\n")) != -1:
                        line = bytes(buffer[:newline])
                        del buffer[: newline + 1]
                        try:
                            record = json.loads(line, object_pairs_hook=unique_object)
                            if (
                                isinstance(record, dict)
                                and record.get("done") is True
                                and len(record) == 1
                            ):
                                return output
                            symbol, metadata = record["symbol"], record["metadata"]
                            if (
                                symbol in symbols
                                and symbol not in output
                                and type(metadata) is dict
                            ):
                                output[symbol] = metadata
                        except (ValueError, TypeError, KeyError, RecursionError):
                            continue
            return {}


def empty(item, now, reason="upstream_unavailable", *, unsupported=False):
    return {
        "instrument": item,
        "price": None,
        "source": "none",
        "status": "unsupported" if unsupported else "missing",
        "sourceAsOf": None,
        "sourceDate": None,
        "fetchedAt": stamp(now),
        "reason": reason,
    }


def checked_quote(item, metadata, now):
    result = empty(item, now)
    error = metadata.get("error")
    if error:
        result["reason"] = (
            error if error in ("rate_limited", "not_found") else "upstream_unavailable"
        )
        return result
    if (
        metadata.get("symbol") != provider_symbol(item)
        or metadata.get("exchangeName") not in tuple(MARKETS[item["market"]][1])
        or metadata.get("instrumentType") not in ("EQUITY", "ETF")
    ):
        return empty(item, now, "not_found")
    if metadata.get("currency") != item["currency"]:
        return empty(item, now, "currency_mismatch")
    observed = metadata.get("regularMarketTime")
    if (
        type(observed) not in (int, float)
        or not 0 < observed <= now
        or not math.isfinite(observed)
        or int(observed) != observed
    ):
        return empty(item, now, "unknown_time")
    if now - observed > 7 * 86400:
        return empty(item, now, "not_found")
    raw = metadata.get("regularMarketPrice")
    try:
        if type(raw) not in (int, float, str) or len(str(raw)) > 64:
            raise ValueError
        price = Decimal(str(raw))
        if (
            not price.is_finite()
            or price <= 0
            or price.adjusted() > 19
            or not -18 <= price.as_tuple().exponent <= 20
        ):
            raise ValueError
        text = format(price, "f")
        if len(text) > 40:
            raise ValueError
        source_date = None
        try:
            zone = ZoneInfo(metadata.get("exchangeTimezoneName", ""))
            source_date = datetime.fromtimestamp(observed, zone).date().isoformat()
        except (ZoneInfoNotFoundError, ValueError, TypeError):
            pass
        source_as_of = stamp(observed)
        result.update(
            price=text,
            source="yahoo_finance",
            status="stale"
            if now - observed > 86400 and not latest_regular_close(source_as_of, now)
            else "available",
            sourceAsOf=source_as_of,
            sourceDate=source_date,
            reason=None,
        )
        validate_quote_batch(batch([result], now), requested=[item])
        return result
    except (InvalidOperation, ValueError, ValuationError):
        return empty(item, now, "invalid_value")


def batch(items, now):
    return {
        "contractVersion": VALUATION_CONTRACT,
        "profile": "folioview.quote-batch.v1",
        "snapshotId": "quote_"
        + hashlib.sha256(json.dumps(items, sort_keys=True).encode()).hexdigest(),
        "fetchedAt": stamp(now),
        "items": items,
    }


def latest_regular_close(source_as_of: str, now: float) -> bool:
    """Reuse a verified latest weekday close during nights and weekends."""
    local_now = datetime.fromtimestamp(now, NEW_YORK)
    clock = local_now.time()
    if local_now.weekday() < 5 and OPEN <= clock < CLOSE:
        return False
    close_day = local_now.date() - timedelta(days=clock < CLOSE)
    while close_day.weekday() >= 5:
        close_day -= timedelta(days=1)
    observed = datetime.fromisoformat(source_as_of).astimezone(NEW_YORK)
    return observed.date() == close_day and observed.time() >= CLOSE


class QuoteService:
    def __init__(self, market: MarketService, provider=None, *, monotonic=time.monotonic):
        self.market = market
        self.provider = provider or YahooQuoteProvider()
        self.monotonic = monotonic

    @staticmethod
    def cached(entry, item, now):
        try:
            value = entry.value
            result = {k: v for k, v in value.items() if not k.startswith("_")}
            validate_quote_batch(batch([result], now), requested=[item])
            fetched = datetime.fromisoformat(result["fetchedAt"]).timestamp()
            if fetched > now or now - fetched > 7 * 86400:
                return None
            at = result["sourceAsOf"]
            if at and now - datetime.fromisoformat(at).timestamp() > 7 * 86400:
                return None
            updated = entry.updated_at
            if (
                type(updated) not in (int, float)
                or not fetched <= updated < fetched + 1
                or updated > now
            ):
                return None
            until = value["_refreshAfter"]
            if type(until) not in (int, float) or not updated <= until <= updated + TTL:
                return None
            if at:
                if latest_regular_close(at, now):
                    result["status"] = "available"
                elif now >= until or now - datetime.fromisoformat(at).timestamp() > 86400:
                    result["status"] = "stale"
            return result
        except (ValueError, TypeError, AttributeError, KeyError, ValuationError):
            return None

    def quotes(
        self, request, *, cached_only=False, manual=False, refresh_limits: set[str] | None = None
    ):
        instruments = quote_request(request)["instruments"]
        now, deadline = self.market.clock(), self.monotonic() + WORK_SECONDS
        results = {
            identity(i): empty(i, now, "unsupported_market", unsupported=True)
            for i in instruments
            if not provider_symbol(i)
        }
        supported = [i for i in instruments if provider_symbol(i)]
        cache = self.market.cache

        def report_manual_issue(issue: str) -> None:
            if manual and refresh_limits is not None:
                refresh_limits.add(issue)

        if self.market.source != "yfinance" or cache is None:
            report_manual_issue("unavailable")
            return validate_quote_batch(
                batch([results.get(identity(i), empty(i, now)) for i in instruments], now),
                requested=instruments,
            )
        try:
            entries = cache.get_many([cache_key(i) for i in supported]) if supported else {}
        except CacheUnavailable:
            entries = {}
            cached_only = True
            report_manual_issue("unavailable")
        pending = []
        for item in supported:
            key = cache_key(item)
            previous = self.cached(entries.get(key), item, now)
            results[identity(item)] = previous or empty(item, now)
            fresh = previous and (
                previous["status"] == "available" or now < entries[key].value["_refreshAfter"]
            )
            if manual or not fresh:
                pending.append(item)
        acquired = False
        try:
            if not cached_only and pending and self.monotonic() < deadline:
                acquired = (
                    METRICS_LOCK.acquire(timeout=max(0, min(2, deadline - self.monotonic())))
                    if manual
                    else METRICS_LOCK.acquire(blocking=False)
                )
                if not acquired:
                    report_manual_issue("busy")
            if acquired:
                admitted = []
                for item in pending[:MAX_REFRESH]:
                    if self.monotonic() >= deadline:
                        report_manual_issue("busy")
                        break
                    reason = (
                        cache.claim(cache_key(item), self.market.clock(), cost=2, manual=True)
                        if manual
                        else cache.claim(cache_key(item), self.market.clock(), cost=2)
                    )
                    if reason:
                        if manual and reason == RECENT_CACHE:
                            entry = entries.get(cache_key(item))
                            if (
                                not entry
                                or self.market.clock() - entry.updated_at
                                >= MANUAL_QUOTE_REUSE_SECONDS
                            ):
                                cache.invalidate(cache_key(item))
                                latest = self.cached(cache.get(cache_key(item)), item, now)
                                if latest:
                                    results[identity(item)] = latest
                            continue
                        if reason == DAILY_LIMIT_REACHED:
                            code, limit = "budget_exhausted", "daily"
                        elif reason == MINUTE_LIMIT_REACHED:
                            code, limit = "rate_limited", "minute"
                        elif manual and reason == YAHOO_COOLDOWN:
                            code, limit = "upstream_unavailable", "provider"
                        else:
                            code, limit = "upstream_unavailable", None
                            report_manual_issue(
                                "busy" if reason == REFRESH_PENDING else "unavailable"
                            )
                        if results[identity(item)]["price"] is None:
                            results[identity(item)]["reason"] = code
                        if limit and refresh_limits is not None:
                            refresh_limits.add(limit)
                        continue
                    admitted.append(item)
                remaining = min(WORKER_SECONDS, deadline - self.monotonic())
                if admitted and remaining > 0:
                    values = self.provider.fetch(
                        list(dict.fromkeys(provider_symbol(i) for i in admitted)), remaining
                    )
                    writable, cooled = True, False
                    for item in admitted:
                        at = self.market.clock()
                        current = checked_quote(
                            item,
                            values.get(provider_symbol(item), {"error": "upstream_unavailable"}),
                            at,
                        )
                        prior = results[identity(item)]
                        if (
                            current["price"] is not None
                            and prior["price"] is not None
                            and datetime.fromisoformat(current["sourceAsOf"])
                            < datetime.fromisoformat(prior["sourceAsOf"])
                        ):
                            results[identity(item)] = {**prior, "status": "stale"}
                            continue
                        if current["price"] is not None or prior["price"] is None:
                            results[identity(item)] = current
                        rate_limited = current["reason"] == "rate_limited"
                        if rate_limited:
                            report_manual_issue("provider")
                        elif current["reason"] == "upstream_unavailable":
                            report_manual_issue("unavailable")
                        if not writable or self.monotonic() >= deadline:
                            continue
                        try:
                            if current["reason"] in {"rate_limited", "upstream_unavailable"}:
                                cool_provider = not cooled and (not manual or rate_limited)
                                if cool_provider or (manual and rate_limited):
                                    cache.fail(
                                        cache_key(item),
                                        at,
                                        rate_limited=rate_limited,
                                        cool_provider=cool_provider,
                                    )
                                    cooled = cooled or cool_provider
                            else:
                                cache.put(
                                    cache_key(item),
                                    {
                                        **current,
                                        "_refreshAfter": at
                                        + (TTL if current["price"] is not None else 300),
                                    },
                                    at,
                                )
                        except CacheUnavailable:
                            writable = False
                elif admitted:
                    report_manual_issue("busy")
        except CacheUnavailable:
            report_manual_issue("unavailable")
        finally:
            if acquired:
                METRICS_LOCK.release()
        at = self.market.clock()
        return validate_quote_batch(
            batch([results[identity(i)] for i in instruments], at), requested=instruments
        )


_DEFAULT_QUOTE_PROVIDER = YahooQuoteProvider()


def warm_quote_worker() -> bool:
    return _DEFAULT_QUOTE_PROVIDER.warm()


def close_quote_worker() -> None:
    _DEFAULT_QUOTE_PROVIDER.close()


def get_quote_service(market: Annotated[MarketService, Depends(get_market_service)]):
    return QuoteService(market, _DEFAULT_QUOTE_PROVIDER)


async def read_quotes_request(request: Request):
    return await public_request(request, quote_request, 8192, "stock quote")


async def quote_response(service, value, response, *, cached=False, manual=False):
    response.headers["Cache-Control"] = "no-store"
    limits: set[str] = set()
    batch = await run_in_threadpool(
        service.quotes, value, cached_only=cached, manual=manual, refresh_limits=limits
    )
    for limit in ("daily", "minute", "provider", "busy", "unavailable"):
        if limit in limits:
            response.headers[QUOTE_LIMIT_HEADER] = limit
            response.headers["Access-Control-Expose-Headers"] = QUOTE_LIMIT_HEADER
            break
    return batch


@router.post("/api/valuation/quotes")
async def batch_quotes(
    value: Annotated[dict, Depends(read_quotes_request)],
    response: Response,
    service: Annotated[QuoteService, Depends(get_quote_service)],
    cached: Annotated[bool, Query()] = False,
):
    return await quote_response(service, value, response, cached=cached)


async def read_manual_quotes_request(request: Request):
    def manual_batch(value):
        result = quote_request(value)
        if len(value["instruments"]) > MAX_REFRESH:
            raise ValuationError("too many instruments")
        return result

    return await public_request(request, manual_batch, 2048, "stock quote")


@router.post("/api/valuation/quotes/manual", dependencies=[Depends(require_manual_quote_user)])
async def manual_quotes(
    value: Annotated[dict, Depends(read_manual_quotes_request)],
    response: Response,
    service: Annotated[QuoteService, Depends(get_quote_service)],
):
    return await quote_response(service, value, response, manual=True)
