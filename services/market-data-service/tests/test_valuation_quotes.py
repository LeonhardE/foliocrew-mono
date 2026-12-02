"""Canonical quote identity, bounded batch work and actual public HTTP flow, offline."""

import json
import os
import tempfile
import time
import unittest
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
from jwcrypto import jwk, jws

from app.cost_controls import CostControls, MarketLimited
from app.main import app
from app.manual_quote_access import FIREBASE_KEYS
from app.market_cache import CacheUnavailable, FirestoreMarketCache, SQLiteMarketCache
from app.market_data import MarketService, get_market_service
from app.stock_metrics import METRICS_LOCK
from app.valuation_quotes import (
    QuoteService,
    YahooQuoteProvider,
    checked_quote,
    get_quote_service,
    provider_symbol,
)
from folioview_shared.delegated_keys import KeyCache
from folioview_shared.valuation import ValuationError, validate_quote_batch

NOW = datetime(2026, 11, 13, 19, 0, tzinfo=UTC).timestamp()
US = {"symbol": "AAPL", "market": "XNAS", "currency": "USD"}
CA = {"symbol": "SHOP", "market": "XTSE", "currency": "CAD"}
META = {
    "symbol": "AAPL",
    "exchangeName": "NMS",
    "instrumentType": "EQUITY",
    "currency": "USD",
    "regularMarketPrice": 123.45,
    "regularMarketTime": int(NOW - 3600),
    "exchangeTimezoneName": "America/New_York",
}
CA_META = {**META, "symbol": "SHOP.TO", "exchangeName": "TOR", "currency": "CAD"}


class BatchCacheTests(unittest.TestCase):
    def test_sqlite_batch_reads_deduplicate_bound_and_parameterize(self):
        with tempfile.TemporaryDirectory() as folder:
            cache = SQLiteMarketCache(str(Path(folder) / "cache.sqlite3"))
            key = "a'); DROP TABLE market_entries;--"
            cache.put(key, {"price": "10"}, NOW)
            rows = cache.get_many([key, "missing", key])
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[key].value, {"price": "10"})
            self.assertIsNone(rows["missing"])
            self.assertEqual(cache.get(key), rows[key])
            self.assertEqual(cache.get_many([]), {})
            for invalid in [["a"] * 51, [None], ["a" * 129], "a"]:
                with self.assertRaises(CacheUnavailable):
                    cache.get_many(invalid)

    def fixture(self, limit=50):
        client = MagicMock()
        controls = CostControls(storage_limit=limit, clock=lambda: 0)
        client.collection.return_value.document.side_effect = lambda identity: SimpleNamespace(
            id=identity
        )
        with patch("app.market_cache.firestore.Client", return_value=client):
            cache = FirestoreMarketCache("unit-test", controls=controls)

        def snapshots(refs, **_options):
            return [SimpleNamespace(reference=r, to_dict=lambda: None) for r in refs]

        client.get_all.side_effect = snapshots
        return cache, client, controls

    def test_firestore_one_stream_charged_per_document_with_free_positive_and_negative_hits(self):
        cache, client, controls = self.fixture()
        keys = ["one", "two", "three"]
        cache.remember("one", SimpleNamespace(value={"price": "1"}, updated_at=NOW))
        first = cache.get_many(keys + ["two"])
        self.assertEqual(len(first), 3)
        self.assertIsNone(first["two"])
        self.assertEqual(controls.storage.tokens, 48)
        args, options = client.get_all.call_args
        self.assertEqual(len(args[0]), 2)
        self.assertEqual(options, {"timeout": 4, "retry": None})
        self.assertEqual(cache.get_many(keys), first)
        self.assertEqual(client.get_all.call_count, 1)
        self.assertEqual(controls.storage.tokens, 48)

    def test_bulk_admission_rejects_before_sdk_and_failed_partial_stream_does_not_cache_misses(
        self,
    ):
        cache, client, controls = self.fixture(1)
        with self.assertRaises(MarketLimited):
            cache.get_many(["a", "b"])
        client.get_all.assert_not_called()
        cache, client, _ = self.fixture()

        def failed(refs, **_options):
            yield SimpleNamespace(reference=refs[0], to_dict=lambda: None)
            raise OSError("private upstream text")

        client.get_all.side_effect = failed
        with self.assertRaises(CacheUnavailable):
            cache.get_many(["a", "b"])
        self.assertEqual(len(cache.read_cache), 0)
        client.get_all.side_effect = lambda refs, **_options: []
        with self.assertRaises(CacheUnavailable):
            cache.get_many(["a"])
        self.assertEqual(len(cache.read_cache), 0)


class QuoteProviderTests(unittest.TestCase):
    def test_mapping_never_guesses_us_for_unknown_market_or_accepts_vendor_suffix_as_native(self):
        self.assertEqual(provider_symbol(CA), "SHOP.TO")
        self.assertEqual(provider_symbol({**CA, "symbol": "DLR.U", "currency": "USD"}), "DLR-U.TO")
        self.assertIsNone(provider_symbol({**CA, "symbol": "SHOP.TO"}))
        self.assertIsNone(provider_symbol({**US, "market": "ZZZZ"}))
        self.assertIsNone(provider_symbol({**US, "symbol": "^GSPC"}))

    def test_cboe_bzx_quotes_require_the_verified_bts_exchange(self):
        item = {"symbol": "DRAM", "market": "BATS", "currency": "USD"}
        meta = {**META, "symbol": "DRAM", "exchangeName": "BTS", "instrumentType": "ETF"}
        self.assertEqual(provider_symbol(item), "DRAM")
        self.assertEqual(checked_quote(item, meta, NOW)["price"], "123.45")
        self.assertEqual(
            checked_quote(item, {**meta, "exchangeName": "NMS"}, NOW)["reason"], "not_found"
        )

    def test_actual_currency_exchange_time_and_positive_bounded_native_price_are_required(self):
        result = checked_quote(CA, CA_META, NOW)
        self.assertEqual(result["price"], "123.45")
        self.assertEqual(result["source"], "yahoo_finance")
        for changes, reason in [
            ({"symbol": "SHOP"}, "not_found"),
            ({"exchangeName": "NMS"}, "not_found"),
            ({"currency": "USD"}, "currency_mismatch"),
            ({"regularMarketTime": None}, "unknown_time"),
            ({"regularMarketTime": NOW + 1}, "unknown_time"),
            ({"regularMarketTime": 10**400}, "unknown_time"),
        ]:
            value = checked_quote(CA, {**CA_META, **changes}, NOW)
            self.assertIsNone(value["price"])
            self.assertEqual(value["reason"], reason)
        for raw in [
            None,
            True,
            0,
            -1,
            float("nan"),
            float("inf"),
            "1e999999999",
            "0.0000000000000000001",
        ]:
            value = checked_quote(US, {**META, "regularMarketPrice": raw}, NOW)
            self.assertIsNone(value["price"])
            self.assertEqual(value["reason"], "invalid_value")
        self.assertEqual(
            checked_quote(US, {**META, "regularMarketPrice": "0.0000001"}, NOW)["price"],
            "0.0000001",
        )
        self.assertEqual(
            checked_quote(US, {**META, "instrumentType": []}, NOW)["reason"], "not_found"
        )

    def test_actual_worker_reuses_warm_subprocess_unadjusted_history_and_metadata(self):
        with tempfile.TemporaryDirectory() as folder:
            imports = Path(folder) / "imports.log"
            (Path(folder) / "yfinance.py").write_text(f"""
import os, pathlib
with open({str(imports)!r}, "a") as handle:
    handle.write(f"{{os.getpid()}}\\n")
class Ticker:
    def __init__(self, symbol): self.symbol = symbol
    def history(self, **kwargs):
        assert kwargs == dict(period="5d", interval="1d", auto_adjust=False, actions=False,
                              timeout=2, raise_errors=True, repair=False)
        self.loaded = True
    def get_history_metadata(self, repair):
        assert self.loaded and repair is False
        return dict(symbol=self.symbol, currency="USD", exchangeName="NMS")
""")
            provider = YahooQuoteProvider()
            try:
                with patch.dict(os.environ, {"PYTHONPATH": folder}):
                    first = provider.fetch(["AAPL", "MSFT"], 2)
                    second = provider.fetch(["MSFT"], 2)
            finally:
                provider.close()
            self.assertEqual(set(first), {"AAPL", "MSFT"})
            self.assertEqual(first["AAPL"]["symbol"], "AAPL")
            self.assertEqual(second["MSFT"]["symbol"], "MSFT")
            self.assertEqual(len(imports.read_text().splitlines()), 1)

    def test_timeout_reaps_worker_and_keeps_only_completed_metadata_lines(self):
        with tempfile.TemporaryDirectory() as folder:
            pid = Path(folder) / "pid"
            record = json.dumps({"symbol": "AAPL", "metadata": META})
            script = (
                "import os,pathlib,sys,time\n"
                + "sys.stdin.readline()\n"
                + f"pathlib.Path({str(pid)!r}).write_text(str(os.getpid()))\n"
                + f"print({record!r},flush=True)\n"
                + "time.sleep(10)\n"
            )
            recovered_script = (
                "import json,sys\n"
                + "for line in sys.stdin:\n"
                + "    if line.strip():\n"
                + f"        print({record!r},flush=True)\n"
                + "        print('{\"done\":true}',flush=True)\n"
            )
            provider = YahooQuoteProvider()
            try:
                start = time.monotonic()
                with patch("app.valuation_quotes.QUOTE_WORKER", script):
                    result = provider.fetch(["AAPL", "MSFT"], 0.3)
                self.assertLess(time.monotonic() - start, 2)
                self.assertEqual(result, {"AAPL": META})
                timed_out_pid = int(pid.read_text())
                with self.assertRaises(ProcessLookupError):
                    os.kill(timed_out_pid, 0)
                with patch("app.valuation_quotes.QUOTE_WORKER", recovered_script):
                    self.assertEqual(provider.fetch(["AAPL"], 2), {"AAPL": META})
            finally:
                provider.close()
        bad_provider = YahooQuoteProvider()
        try:
            with patch(
                "app.valuation_quotes.QUOTE_WORKER",
                "import sys\n"
                "sys.stdin.readline()\n"
                'print("bad-json",flush=True)\n'
                "print('{\"done\":true}',flush=True)\n",
            ):
                self.assertEqual(bad_provider.fetch(["AAPL"], 2), {})
        finally:
            bad_provider.close()
        oversize_provider = YahooQuoteProvider()
        try:
            with patch(
                "app.valuation_quotes.QUOTE_WORKER",
                'import sys\nsys.stdin.readline()\nprint("x"*32769,flush=True)\n',
            ):
                self.assertEqual(oversize_provider.fetch(["AAPL"], 2), {})
        finally:
            oversize_provider.close()


class QuoteServiceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = SQLiteMarketCache(str(Path(folder.name) / "cache.sqlite3"))
        self.now = NOW
        self.market = MarketService(self.cache, clock=lambda: self.now)
        self.provider = MagicMock()
        self.provider.fetch.return_value = {"AAPL": META, "SHOP.TO": CA_META}
        self.service = QuoteService(self.market, self.provider)
        self.request = {"instruments": [US, CA]}

    def test_native_us_ca_quotes_share_one_batch_read_and_cache_while_preserving_order(self):
        with patch.object(self.cache, "get_many", wraps=self.cache.get_many) as get:
            result = self.service.quotes({"instruments": [CA, US, CA]})
        self.assertEqual(get.call_count, 1)
        validate_quote_batch(result, requested=[CA, US])
        self.assertEqual([i["instrument"] for i in result["items"]], [CA, US])
        self.assertEqual(self.provider.fetch.call_count, 1)
        self.assertEqual(len(self.provider.fetch.call_args.args[0]), 2)
        self.assertEqual(self.service.quotes({"instruments": [CA, US]}), result)
        self.assertEqual(self.provider.fetch.call_count, 1)
        with self.cache.connection() as db:
            self.assertEqual(
                json.loads(db.execute("SELECT value FROM market_state").fetchone()[0])["count"], 4
            )

    def test_verified_friday_close_is_reused_until_monday_open(self):
        friday_close = datetime(2026, 11, 20, 21, tzinfo=UTC).timestamp()
        monday_open = datetime(2026, 11, 23, 14, 30, tzinfo=UTC).timestamp()
        self.now = friday_close + 60
        self.provider.fetch.return_value = {
            "AAPL": {**META, "regularMarketTime": int(friday_close)}
        }
        query = {"instruments": [US]}
        original = self.service.quotes(query)["items"][0]
        with patch.object(self.cache, "claim", side_effect=AssertionError):
            for self.now in [friday_close + 1000, friday_close + 86400, monday_open - 1]:
                for cache_only in [True, False]:
                    self.assertEqual(
                        self.service.quotes(query, cached_only=cache_only)["items"][0],
                        original,
                    )
        self.assertEqual(self.provider.fetch.call_count, 1)
        self.now = monday_open + 30
        self.provider.fetch.return_value = {
            "AAPL": {**META, "regularMarketTime": int(monday_open), "regularMarketPrice": 124}
        }
        self.assertEqual(self.service.quotes(query)["items"][0]["price"], "124")
        self.assertEqual(self.provider.fetch.call_count, 2)

    def test_an_intraday_observation_can_be_refreshed_after_market_close(self):
        friday_close = datetime(2026, 11, 20, 21, tzinfo=UTC).timestamp()
        self.now = friday_close - 1800
        self.provider.fetch.return_value = {"AAPL": {**META, "regularMarketTime": int(self.now)}}
        self.service.quotes({"instruments": [US]})
        self.now = friday_close + 300
        self.provider.fetch.return_value = {
            "AAPL": {**META, "regularMarketTime": int(friday_close), "regularMarketPrice": 124}
        }
        self.assertEqual(self.service.quotes({"instruments": [US]})["items"][0]["price"], "124")

    def test_two_twelve_item_batches_refresh_22_quotes_within_one_shared_minute(self):
        positions = [{**US, "symbol": f"T{i}"} for i in range(22)]
        self.provider.fetch.side_effect = lambda symbols, timeout: {
            symbol: {**META, "symbol": symbol} for symbol in symbols
        }
        for start in range(0, len(positions), 12):
            result = self.service.quotes({"instruments": positions[start : start + 12]})
            self.assertTrue(all(item["price"] == "123.45" for item in result["items"]))
        self.assertEqual(self.provider.fetch.call_count, 2)
        with self.cache.connection() as db:
            state = json.loads(db.execute("SELECT value FROM market_state").fetchone()[0])
        self.assertEqual(state["count"], 44)
        self.assertEqual(state["window_count"], 44)

    def test_six_batches_refresh_22_quotes_within_one_shared_minute(self):
        positions = [{**US, "symbol": f"Q{i}"} for i in range(22)]
        self.provider.fetch.side_effect = lambda symbols, timeout: {
            symbol: {**META, "symbol": symbol} for symbol in symbols
        }
        for start in range(0, len(positions), 4):
            result = self.service.quotes({"instruments": positions[start : start + 4]})
            self.assertTrue(all(item["price"] == "123.45" for item in result["items"]))
        self.assertIn("temporarily limited", self.cache.claim("overview:v1", self.now))
        self.assertEqual(self.provider.fetch.call_count, 6)
        with self.cache.connection() as db:
            state = json.loads(db.execute("SELECT value FROM market_state").fetchone()[0])
        self.assertEqual(state["count"], 44)
        self.assertEqual(state["window_count"], 44)

    def test_cached_only_and_busy_worker_do_no_provider_claim_or_write_and_old_dates_survive(self):
        original = self.service.quotes(self.request)
        self.now += 901
        self.provider.fetch.reset_mock()
        with (
            patch.object(self.cache, "claim", side_effect=AssertionError),
            patch.object(self.cache, "put", side_effect=AssertionError),
        ):
            result = self.service.quotes(self.request, cached_only=True)
            with METRICS_LOCK:
                self.service.quotes(self.request)
        self.assertTrue(all(i["status"] == "stale" for i in result["items"]))
        self.assertEqual(result["items"][0]["sourceAsOf"], original["items"][0]["sourceAsOf"])
        self.assertEqual(result["items"][0]["fetchedAt"], original["items"][0]["fetchedAt"])
        self.provider.fetch.assert_not_called()

    def test_provider_failure_does_not_erase_a_prior_usable_quote_and_only_cools_once(self):
        original = self.service.quotes(self.request)
        self.now += 901
        self.provider.fetch.return_value = {}
        with patch.object(self.cache, "fail", wraps=self.cache.fail) as fail:
            result = self.service.quotes(self.request)
        self.assertEqual(fail.call_count, 1)
        self.assertEqual(
            [i["price"] for i in result["items"]], [i["price"] for i in original["items"]]
        )
        self.assertTrue(all(i["status"] == "stale" for i in result["items"]))
        self.assertIn("Yahoo", self.cache.claim("other", self.now))
        self.assertIsNone(self.cache.claim("fx", self.now, provider="bank_of_canada"))

    def test_twelve_refresh_cap_unknown_markets_and_actual_currency_mismatch_are_explicit(self):
        request = {"instruments": [{**US, "symbol": f"S{i}"} for i in range(16)]}
        self.provider.fetch.return_value = {}
        result = self.service.quotes(request)
        self.assertEqual(len(result["items"]), 16)
        self.assertEqual(len(self.provider.fetch.call_args.args[0]), 12)
        with patch.object(self.cache, "get_many", side_effect=AssertionError):
            row = self.service.quotes({"instruments": [{**US, "market": "UNKNOWN"}]})["items"][0]
        self.assertEqual(row["status"], "unsupported")
        self.assertIsNone(row["price"])
        self.now += 1000
        self.provider.fetch.return_value = {"SHOP.TO": {**CA_META, "currency": "USD"}}
        row = self.service.quotes({"instruments": [CA]})["items"][0]
        self.assertEqual(row["reason"], "currency_mismatch")

    def test_cache_admission_and_outages_stop_paid_work_and_soft_deadline_stops_new_provider_work(
        self,
    ):
        with (
            patch.object(self.cache, "get_many", side_effect=MarketLimited(1)),
            self.assertRaises(MarketLimited),
        ):
            self.service.quotes(self.request)
        self.provider.fetch.assert_not_called()
        with (
            patch.object(self.cache, "get_many", side_effect=CacheUnavailable),
            patch.object(self.cache, "claim", side_effect=AssertionError),
        ):
            self.service.quotes(self.request)
        self.provider.fetch.assert_not_called()
        ticks = iter([0, 1, 2, 11, 12])
        service = QuoteService(self.market, self.provider, monotonic=lambda: next(ticks))
        service.quotes(self.request)
        self.provider.fetch.assert_not_called()

    def test_older_observation_does_not_replace_a_newer_cached_price(self):
        original = self.service.quotes(self.request)
        self.now += 901
        self.provider.fetch.return_value = {
            "AAPL": {**META, "regularMarketTime": META["regularMarketTime"] - 100}
        }
        row = self.service.quotes({"instruments": [US]})["items"][0]
        self.assertEqual(row["sourceAsOf"], original["items"][0]["sourceAsOf"])
        self.assertEqual(row["status"], "stale")

    def test_private_fields_and_fifty_one_inputs_fail_before_storage_and_mock_has_no_live_prices(
        self,
    ):
        with patch.object(self.cache, "get_many", side_effect=AssertionError):
            for value in [{"instruments": [US], "holdings": []}, {"instruments": [US] * 51}]:
                with self.assertRaises(ValuationError):
                    self.service.quotes(value)
            self.market.source = "mock"
            result = self.service.quotes(self.request)
        self.assertTrue(all(i["price"] is None for i in result["items"]))
        self.provider.fetch.assert_not_called()


class QuoteHttpTests(unittest.TestCase):
    def tearDown(self):
        app.dependency_overrides.clear()

    def test_cached_price_is_kept_and_daily_limit_is_exposed_to_browser(self):
        with tempfile.TemporaryDirectory() as folder:
            cache = SQLiteMarketCache(str(Path(folder) / "cache.sqlite3"))
            now = [NOW]
            provider = MagicMock()
            provider.fetch.return_value = {"AAPL": META}
            service = QuoteService(MarketService(cache, clock=lambda: now[0]), provider)
            request = {"instruments": [US]}
            first = service.quotes(request)["items"][0]
            now[0] += 901
            cache.daily_limit = 2
            app.dependency_overrides[get_quote_service] = lambda: service
            with TestClient(app) as client:
                result = client.post("/api/valuation/quotes", json=request)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.headers["X-Foliocrew-Quote-Limit"], "daily")
                self.assertEqual(
                    result.headers["Access-Control-Expose-Headers"], "X-Foliocrew-Quote-Limit"
                )
                self.assertEqual(result.json()["items"], [{**first, "status": "stale"}])
                cached = client.post("/api/valuation/quotes?cached=true", json=request)
                self.assertNotIn("X-Foliocrew-Quote-Limit", cached.headers)
                self.assertEqual(provider.fetch.call_count, 1)

    def test_signed_in_manual_refresh_ignores_automatic_limits_and_reuses_recent_work(self):
        project = "folio-quotes-test"
        key = jwk.JWK.generate(kty="RSA", size=2048)
        public = key.export_public(as_dict=True)
        public.update(kid="test-signing-key", alg="RS256", use="sig")
        keys = KeyCache(
            FIREBASE_KEYS,
            transport=lambda *_args, **_kwargs: json.dumps({"keys": [public]}).encode(),
        )
        now = int(time.time())

        def auth(**changes):
            token = jws.JWS(
                json.dumps(
                    {
                        "aud": project,
                        "iss": f"https://securetoken.google.com/{project}",
                        "sub": "test-workspace-member",
                        "auth_time": now - 120,
                        "iat": now - 60,
                        "exp": now + 3540,
                        "firebase": {"sign_in_provider": "google.com"},
                        "foliocrew_workspace": "admitted-v1",
                        **changes,
                    }
                ).encode()
            )
            token.add_signature(
                key, protected=json.dumps({"alg": "RS256", "kid": public["kid"], "typ": "JWT"})
            )
            return {"Authorization": f"Bearer {token.serialize(compact=True)}"}

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.dict(os.environ, {"FIREBASE_PROJECT_ID": project}),
            patch("app.manual_quote_access.firebase_keys", return_value=keys),
            TestClient(app) as client,
        ):
            quote_now = [NOW]
            cache = SQLiteMarketCache(str(Path(folder) / "cache.sqlite3"))
            cache.daily_limit = 2
            provider = MagicMock()
            provider.fetch.return_value = {"AAPL": META}
            service = QuoteService(MarketService(cache, clock=lambda: quote_now[0]), provider)
            app.dependency_overrides[get_quote_service] = lambda: service
            request = {"instruments": [US]}
            route = "/api/valuation/quotes/manual"
            self.assertEqual(service.quotes(request)["items"][0]["price"], "123.45")
            quote_now[0] += 901
            provider.fetch.return_value = {"AAPL": {**META, "regularMarketPrice": 124}}
            for headers, expected in [
                ({}, 401),
                (auth(iss="https://example.com"), 401),
                (auth(foliocrew_workspace=None), 403),
            ]:
                self.assertEqual(
                    client.post(route, json=request, headers=headers).status_code, expected
                )
            self.assertEqual(provider.fetch.call_count, 1)
            automatic = client.post("/api/valuation/quotes", json=request)
            self.assertEqual(automatic.headers["X-Foliocrew-Quote-Limit"], "daily")
            self.assertEqual(automatic.json()["items"][0]["price"], "123.45")
            self.assertEqual(
                client.post(route, json={"instruments": [US] * 13}, headers=auth()).status_code, 400
            )

            for _ in range(2):
                result = client.post(route, json=request, headers=auth())
                self.assertEqual(result.status_code, 200)
                self.assertNotIn("X-Foliocrew-Quote-Limit", result.headers)
                self.assertEqual(result.json()["items"][0]["price"], "124")
            self.assertEqual(provider.fetch.call_count, 2)

            quote_now[0] += 31
            provider.fetch.return_value = {"AAPL": {"error": "rate_limited"}}
            for _ in range(2):
                result = client.post(route, json=request, headers=auth())
                self.assertEqual(result.headers["X-Foliocrew-Quote-Limit"], "provider")
                self.assertEqual(result.json()["items"][0]["price"], "124")
            self.assertEqual(provider.fetch.call_count, 3)
            with cache.connection() as db:
                state = json.loads(db.execute("SELECT value FROM market_state").fetchone()[0])
            self.assertEqual((state["count"], state["window_count"]), (2, 2))

            quote_now[0] += 61
            twelve = [{**US, "symbol": f"M{i}"} for i in range(12)]
            provider.fetch.return_value = {
                f"M{i}": {**META, "symbol": f"M{i}", "regularMarketPrice": 124} for i in range(12)
            }
            self.assertEqual(
                client.post(route, json={"instruments": twelve}, headers=auth()).status_code, 200
            )

    def test_actual_batch_route_and_validation_precede_storage_without_echoing_private_values(self):
        market = MagicMock()
        market.clock.return_value = NOW
        market.source = "yfinance"
        market.cache.get_many.return_value = {}
        service = QuoteService(market, MagicMock())
        app.dependency_overrides[get_quote_service] = lambda: service
        with TestClient(app) as client:
            result = client.post(
                "/api/valuation/quotes?cached=true", json={"instruments": [US, CA]}
            )
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.headers["cache-control"], "no-store")
            validate_quote_batch(result.json(), requested=[US, CA])
            market.cache.claim.assert_not_called()
            service.provider.fetch.assert_not_called()
            for body, code in [
                (b'{"instruments":[],"instruments":[]}', 400),
                (b'{"instruments":[],"private":"PRIVATE_CANARY"}', 400),
                (b" " * 8193, 413),
            ]:
                result = client.post(
                    "/api/valuation/quotes",
                    content=body,
                    headers={"content-type": "application/json"},
                )
                self.assertEqual(result.status_code, code)
                self.assertNotIn("PRIVATE_CANARY", result.text)
        app.dependency_overrides.clear()
        app.dependency_overrides[get_market_service] = lambda: (_ for _ in ()).throw(
            AssertionError("cache factory")
        )
        with TestClient(app) as client:
            self.assertEqual(
                client.post("/api/valuation/quotes", json={"instruments": []}).status_code, 400
            )
