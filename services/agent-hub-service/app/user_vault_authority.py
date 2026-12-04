"""Fetch and verify the current User vault for a transferred Hub account."""

import asyncio
import hashlib
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from contextlib import nullcontext
from dataclasses import dataclass, field
from functools import lru_cache
from uuid import uuid4
from weakref import WeakKeyDictionary

import httpx
from anyio import NoEventLoopError, fail_after
from anyio.from_thread import run as run_from_worker
from anyio.from_thread import start_blocking_portal

from folioview_shared.delegation import PRIVATE_AUTHORITY_DELEGATION_TYPE
from folioview_shared.encrypted.authority import RegistryCertificateMemo, verify_registry
from folioview_shared.encrypted.constants import CONTRACT_VERSION, MAX_READ_BYTES
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.encrypted.private_resources import (
    PRIVATE_AUTHORITY_PROFILE,
    PrivateRegistryCursor,
    private_authority_lookup,
    source_index_digest,
    verify_private_registry_transition,
)
from folioview_shared.encrypted.reference_history_v2 import (
    TRANSPORT_HISTORY_FORMAT,
    decode_transport_history,
)
from folioview_shared.identity import owner_key

from .catalogue import _JWT, remaining, workload_token
from .private_authority import numbered_user_origin
from .registry_reads import RegistryPrefixCache
from .signing import _EMAIL, get_signer, origin
from .store import private_resource_writer_fence_path

HUB_AUTHORITY_PATH = "/internal/v2/private-resources/hub-authority/read"
ARCHIVE_RETIREMENT_PATH = "/internal/v2/private-resources/hub-archive-retirement/read"
_AUTHORITY_FIELDS = {
    "ownerSubject",
    "vaultId",
    "rootKeyId",
    "rootJwk",
    "vaultVersion",
    "registry",
    "registryStart",
    "archive",
    "signedTransition",
    "sourcesDigest",
    "registryHistory",
    "sources",
}
_OWNER = re.compile(r"[a-f0-9]{64}\Z")
_READ_WINDOW = 8.0
_LOG = logging.getLogger("uvicorn.error.hub_user_authority")
_ASYNC_CLIENT_LOCK = threading.Lock()
_SHARED_ASYNC_CLIENTS: WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = (
    WeakKeyDictionary()
)
_MAX_VERIFIED_HISTORY_CACHE = 64


def _shared_async_client(loop: asyncio.AbstractEventLoop) -> httpx.AsyncClient:
    with _ASYNC_CLIENT_LOCK:
        client = _SHARED_ASYNC_CLIENTS.get(loop)
        if client is None or client.is_closed:
            client = httpx.AsyncClient(
                trust_env=False,
                follow_redirects=False,
                limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
            )
            _SHARED_ASYNC_CLIENTS[loop] = client
        return client


async def close_shared_async_clients() -> None:
    with _ASYNC_CLIENT_LOCK:
        clients = list(_SHARED_ASYNC_CLIENTS.values())
        _SHARED_ASYNC_CLIENTS.clear()
    current_loop = asyncio.get_running_loop()
    for client in clients:
        if not client.is_closed:
            try:
                await client.aclose()
            except RuntimeError:
                pass
    _ = current_loop


@dataclass
class _ReadTiming:
    started: float
    stage: str = "prepare"
    requested: float | None = None
    headers: float | None = None
    received: float | None = None

    def emit(self, result, now):
        def elapsed(start, end):
            return -1 if start is None or end is None else round(1000 * (end - start))

        log = _LOG.info if result == "ok" else _LOG.warning
        log(
            "hub_user_authority result=%s stage=%s elapsed_ms=%d header_ms=%d body_ms=%d",
            result,
            self.stage,
            elapsed(self.started, now),
            elapsed(self.requested, self.headers if self.headers is not None else now),
            elapsed(self.headers, self.received if self.received is not None else now),
        )


@dataclass(frozen=True)
class CurrentUserVault:
    authority: dict
    cursor: PrivateRegistryCursor
    writer_fence: dict
    expires_at: float
    retirement: dict | None = None
    verified_prefixes: RegistryPrefixCache | None = field(default=None, compare=False, repr=False)

    def require_active_holdings(self, bindings):
        active = {
            canonical_json(row["binding"])
            for row in self.authority["sources"]
            if row["state"] == "active"
        }
        if any(
            binding["ref"]["kind"] == "holdings" and canonical_json(binding) not in active
            for binding in bindings
        ):
            raise ContractError("version_conflict")

    def require_current(self, unit, now):
        owner = self.authority["ownerSubject"]
        if (
            now >= self.expires_at
            or unit.get(private_resource_writer_fence_path(owner)) != self.writer_fence
        ):
            raise ContractError("source_unavailable")


class UserVaultAuthority:
    def __init__(
        self,
        *,
        issuer,
        caller,
        user_origin,
        signer_factory=get_signer,
        token_factory=workload_token,
        transport=None,
        clock=time.monotonic,
        wall_clock=time.time,
    ):
        self.issuer, self.caller, self.user_origin = issuer, caller, user_origin
        self.signer_factory, self.token_factory = signer_factory, token_factory
        self.transport, self.clock, self.wall_clock = transport, clock, wall_clock
        self._history_cache_lock = threading.Lock()
        self._verified_history_cache: OrderedDict[bytes, tuple] = OrderedDict()

    def read(
        self,
        uid,
        vault,
        writer_fence,
        *,
        minimum_epoch=2,
        deadline=None,
        retirement=False,
        retain_prefixes=False,
    ):
        owner = owner_key(uid)
        if (
            type(writer_fence) is not dict
            or writer_fence.get("ownerSubject") != owner
            or writer_fence.get("vaultId") != vault
            or writer_fence.get("state") != "transferred"
            or type(writer_fence.get("writerEpoch")) is not int
            or writer_fence["writerEpoch"] != 2
            or type(writer_fence.get("rootKeyId")) is not str
            or type(writer_fence.get("transitionFingerprint")) is not str
        ):
            raise ContractError("source_unavailable")
        lookup = private_authority_lookup(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": PRIVATE_AUTHORITY_PROFILE,
                "consumer": "hub",
                "ownerSubject": owner,
                "vaultId": vault,
                "sourceId": None,
                "minimumRegistryEpoch": minimum_epoch,
                "nonce": uuid4().hex,
            }
        )
        timing = _ReadTiming(self.clock())
        try:
            started_at = self.wall_clock()
            window = timing.started + _READ_WINDOW
            deadline = window if deadline is None else min(window, deadline)
            remaining(deadline, self.clock)
            raw = canonical_json(lookup)
            request_digest = hashlib.sha256(raw).hexdigest()
            path = ARCHIVE_RETIREMENT_PATH if retirement else HUB_AUTHORITY_PATH
            response = self._fetch(
                uid, lookup["nonce"], raw, request_digest, started_at, deadline, path, timing
            )
            timing.stage = "verify"
            expected = {
                key: lookup[key] for key in ("contractVersion", "profile", "consumer", "nonce")
            }
            expected["requestDigest"] = request_digest
            if (
                type(response) is not dict
                or set(response)
                != (
                    {*expected, "authority", "retirement"}
                    if retirement
                    else {*expected, "authority"}
                )
                or any(response[key] != value for key, value in expected.items())
            ):
                raise ContractError("recipient_binding_mismatch")
            prefix_cache = RegistryPrefixCache() if retain_prefixes else None
            verified = self._verify(
                response["authority"], lookup, writer_fence, int(self.wall_clock()), prefix_cache
            )
            remaining(deadline, self.clock)
            result = CurrentUserVault(
                response["authority"],
                verified,
                dict(writer_fence),
                started_at + _READ_WINDOW,
                response.get("retirement"),
                prefix_cache,
            )
        except (TimeoutError, httpx.TimeoutException):
            timing.emit("timeout", self.clock())
            raise ContractError("source_unavailable") from None
        except (ContractError, httpx.HTTPError, TypeError, ValueError, OverflowError):
            now = self.clock()
            timing.emit("timeout" if deadline is not None and now >= deadline else "failed", now)
            raise ContractError("source_unavailable") from None
        timing.emit("ok", self.clock())
        return result

    def _fetch(self, uid, nonce, raw, request_digest, started_at, deadline, path, timing):
        issuer = origin(self.issuer)
        user_origin = numbered_user_origin(issuer, self.user_origin)
        if _EMAIL.fullmatch(self.caller) is None:
            raise ContractError("authorization_unavailable")
        now = int(started_at)
        url = user_origin + path
        timing.stage = "workload_token"
        workload = self.token_factory(user_origin, deadline=deadline, clock=self.clock)
        timing.stage = "sign"
        delegation = self.signer_factory().sign(
            {
                "iss": issuer,
                "aud": url,
                "sub": uid,
                "iat": now,
                "exp": now + 60,
                "jti": nonce,
                "caller": self.caller,
                "purpose": "private_authority_read",
                "requestDigest": request_digest,
            },
            typ=PRIVATE_AUTHORITY_DELEGATION_TYPE,
            deadline=deadline,
            budget_clock=self.clock,
        )
        if any(
            type(token) is not str or len(token) > 16_384 or _JWT.fullmatch(token) is None
            for token in (workload, delegation)
        ):
            raise ContractError("invalid_token")
        headers = {
            "Authorization": f"Bearer {workload}",
            "X-FolioView-Delegation": delegation,
            "X-FolioView-Contract": CONTRACT_VERSION,
            "X-FolioView-History-Encoding": TRANSPORT_HISTORY_FORMAT,
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "Accept-Encoding": "identity",
        }
        # FastAPI worker threads can run cancellable HTTP on the server event loop.
        # Standalone synchronous callers use a short-lived, joined portal.
        try:
            body = run_from_worker(
                self._exchange, url, headers, raw, deadline, timing, self.transport is None
            )
        except NoEventLoopError:
            with start_blocking_portal() as portal:
                body = portal.call(self._exchange, url, headers, raw, deadline, timing, False)
        timing.stage = "decode"
        return strict_json_loads(body, max_bytes=MAX_READ_BYTES)

    async def _exchange(self, url, headers, raw, deadline, timing, pooled=False):
        budget = remaining(deadline, self.clock, maximum=_READ_WINDOW)
        timeout = httpx.Timeout(min(4.0, budget), read=budget)
        timing.requested = self.clock()
        timing.stage = "headers"
        # The outer deadline also cancels a partial body or an upstream trickling data.
        with fail_after(budget):
            client_cm = (
                nullcontext(_shared_async_client(asyncio.get_running_loop()))
                if pooled and self.transport is None
                else httpx.AsyncClient(
                    trust_env=False,
                    follow_redirects=False,
                    transport=self.transport,
                    limits=httpx.Limits(max_connections=4, max_keepalive_connections=2),
                )
            )
            async with (
                client_cm as client,
                client.stream(
                    "POST", url, headers=headers, content=raw, timeout=timeout
                ) as response,
            ):
                timing.headers = self.clock()
                timing.stage = "response"
                if (
                    response.status_code != 200
                    or response.headers.get("content-type", "").split(";", 1)[0].lower()
                    != "application/json"
                    or response.headers.get("x-folioview-contract") != CONTRACT_VERSION
                    or response.headers.get("content-encoding", "identity") != "identity"
                ):
                    raise ContractError("source_unavailable")
                timing.stage = "body"
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    remaining(deadline, self.clock)
                    if len(chunk) > MAX_READ_BYTES - len(body):
                        raise ContractError("source_unavailable")
                    body.extend(chunk)
                remaining(deadline, self.clock)
                timing.received = self.clock()
                return bytes(body)

    def _verify(self, value, lookup, fence, now, prefix_cache=None):
        if (
            type(value) is dict
            and type(value.get("registryHistory")) is dict
            and value["registryHistory"].get("format") == TRANSPORT_HISTORY_FORMAT
        ):
            value["registryHistory"] = decode_transport_history(value["registryHistory"])
        if (
            type(value) is not dict
            or value.keys() != _AUTHORITY_FIELDS
            or any(value[key] != lookup[key] for key in ("ownerSubject", "vaultId"))
            or value["rootKeyId"] != fence["rootKeyId"]
            or type(value["vaultVersion"]) is not int
            or value["vaultVersion"] < 2
            or type(value["registryHistory"]) is not list
            or not 1 <= len(value["registryHistory"]) <= 129
            or type(value["registry"]) is not dict
            or type(value["registry"].get("registryEpoch")) is not int
            or value["registry"]["registryEpoch"] < lookup["minimumRegistryEpoch"]
            or source_index_digest(value["sources"]) != value["sourcesDigest"]
        ):
            raise ContractError("recipient_binding_mismatch")
        scope = {
            "owner_subject": value["ownerSubject"],
            "vault_id": value["vaultId"],
            "pinned_root_key_id": value["rootKeyId"],
            "root_jwk": value["rootJwk"],
            "now": now,
        }
        first, *later = value["registryHistory"]
        fingerprint = signing_input_fingerprint(value["signedTransition"])
        if fingerprint != fence["transitionFingerprint"]:
            raise ContractError("registry_conflict")
        start = verify_private_registry_transition(
            value["signedTransition"],
            first_bundle=first,
            authenticated_start=value["registryStart"],
            **scope,
        )
        # Reuse only the signed chain. The nonce-bound User response, current root
        # transition, source digest, head and transaction fence are checked on every read.
        history_key = hashlib.sha256(
            canonical_json(
                [
                    lookup["ownerSubject"],
                    lookup["vaultId"],
                    value["rootKeyId"],
                    value["rootJwk"],
                    start.head(),
                    value["registryHistory"],
                ]
            )
        ).digest()
        with self._history_cache_lock:
            prefixes = self._verified_history_cache.get(history_key)
            if prefixes is not None:
                self._verified_history_cache.move_to_end(history_key)
        if prefixes is not None:
            # Consecutive checkpoints have nondecreasing issue times.
            if prefixes[-1].issued_at > now:
                raise ContractError("registry_conflict")
        else:
            verified = [start.registry]
            signature_memo = RegistryCertificateMemo()
            for bundle in later:
                previous = verified[-1]
                following = verify_registry(
                    bundle, previous=previous, signature_memo=signature_memo, **scope
                )
                if following.registry_sequence != previous.registry_sequence + 1:
                    raise ContractError("registry_conflict")
                verified.append(following)
            prefixes = tuple(verified)
        result = PrivateRegistryCursor(prefixes[-1], start.registry_epoch)
        if result.head() != value["registry"]:
            raise ContractError("registry_conflict")
        # Bounded immutable history prefix memo per client. Never retain response or source list.
        with self._history_cache_lock:
            self._verified_history_cache[history_key] = prefixes
            self._verified_history_cache.move_to_end(history_key)
            while len(self._verified_history_cache) > _MAX_VERIFIED_HISTORY_CACHE:
                self._verified_history_cache.popitem(last=False)
        if prefix_cache is not None:
            prefix_cache._remember(value["ownerSubject"], value, prefixes)
        return result


class ScopedUserVaults:
    """Resolve the selected account before a Hub transaction and check it again within one."""

    def __init__(self, store, *, owner=None, client=None):
        if owner is not None and (type(owner) is not str or _OWNER.fullmatch(owner) is None):
            raise ContractError("authorization_unavailable")
        self.store, self.owner, self.client = store, owner, client

    def read(self, uid, vault=None, *, deadline=None, retain_prefixes=False):
        owner = owner_key(uid)
        if owner != self.owner:
            return None
        fence_path = private_resource_writer_fence_path(owner)
        fence = self.store.read_snapshot(lambda: [fence_path], lambda unit: unit.get(fence_path))
        if fence is None:
            return None
        if self.client is None or type(fence) is not dict:
            raise ContractError("source_unavailable")
        selected_vault = vault if vault is not None else fence.get("vaultId")
        if type(selected_vault) is not str:
            raise ContractError("source_unavailable")
        options = {}
        if deadline is not None:
            options["deadline"] = deadline
        if retain_prefixes:
            options["retain_prefixes"] = True
        return self.client.read(uid, selected_vault, fence, **options)


@lru_cache(maxsize=1)
def _user_authority(issuer, caller, user_origin):
    return UserVaultAuthority(issuer=issuer, caller=caller, user_origin=user_origin)


def scoped_user_vaults(store):
    if os.getenv("HUB_USER_VAULT_AUTHORITY_ENABLED") != "1":
        return ScopedUserVaults(store)
    owner = os.getenv("HUB_USER_PRIVATE_AUTHORITY_OWNER", "")
    return ScopedUserVaults(
        store,
        owner=owner,
        client=_user_authority(
            issuer=os.getenv("HUB_SERVICE_AUDIENCE", ""),
            caller=os.getenv("HUB_CATALOGUE_CALLER_EMAIL", ""),
            user_origin=os.getenv("HUB_USER_ORIGIN", ""),
        ),
    )
