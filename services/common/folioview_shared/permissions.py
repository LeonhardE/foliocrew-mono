"""Fine-grained permission grammar, normalization, and cross-service query client.

Importing this module performs no network requests, credential loading, or
route registration. Top-level imports use only the Python standard library and
existing ``folioview_shared`` primitives so services without ``httpx`` or
``fastapi`` in runtime dependencies can share the permission contract safely.
"""

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import Annotated

from .encrypted.constants import CONTRACT_VERSION
from .encrypted.errors import ContractError
from .encrypted.jsonutil import strict_json_loads
from .identity import owner_key

PERMISSIONS_QUERY_PATH = "/internal/v2/permissions/query"

RESOURCE_PROFILE = "profile"
RESOURCE_WATCHLISTS = "watchlists"
RESOURCE_SETTINGS = "settings"
RESOURCE_HOLDINGS = "holdings"
RESOURCE_VAULT = "vault"
RESOURCE_TASKS = "tasks"
RESOURCE_AGENTS = "agents"

OWNER_RESOURCES = frozenset(
    {
        RESOURCE_PROFILE,
        RESOURCE_WATCHLISTS,
        RESOURCE_SETTINGS,
        RESOURCE_HOLDINGS,
        RESOURCE_VAULT,
        RESOURCE_TASKS,
        RESOURCE_AGENTS,
    }
)

RESOURCE_USERS = "users"
RESOURCE_GEMINI_QUOTA = "gemini_quota"

ACTION_READ = "read"
ACTION_WRITE = "write"
ACTION_MANAGE = "manage"
ACTION_UNLIMITED = "unlimited"

PERM_MANAGE_USERS = "manage:users:*"
PERM_UNLIMITED_GEMINI_QUOTA = "unlimited:gemini_quota:*"

SPECIAL_PERMISSIONS = frozenset({PERM_MANAGE_USERS, PERM_UNLIMITED_GEMINI_QUOTA})
GRANTABLE_SPECIAL_PERMISSIONS = frozenset({PERM_UNLIMITED_GEMINI_QUOTA})

MAX_PERMISSIONS_PER_USER = 64
MAX_RAW_PERMISSION_INPUTS = 256
MAX_PERMISSION_RESPONSE_BYTES = 16_384
DEFAULT_PERMISSION_CACHE_TTL_SECONDS = 30.0
MAX_PERMISSION_CACHE_TTL_SECONDS = 300.0
MAX_PERMISSION_CACHE_ENTRIES = 256
DEFAULT_QUERY_TIMEOUT_SECONDS = 4.0
MAX_QUERY_TIMEOUT_SECONDS = 10.0
_MAX_WORKLOAD_TOKEN_BYTES = 16_384

_OWNER_RE = re.compile(r"[a-f0-9]{64}\Z")
_JWT_RE = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\Z")
_NO_STORE = {"Cache-Control": "no-store"}
_RESPONSE_KEYS = frozenset(
    {"contractVersion", "ownerSubject", "permissions", "revision", "effectiveAt"}
)
_PLACEHOLDER_OWNER = "0" * 64


class InvalidPermissionError(ValueError):
    """Raised when a permission scope, target, or permission payload is malformed."""


class PermissionDeniedError(PermissionError):
    """Raised when a verified principal lacks a required permission scope."""

    status_code = 403

    def __init__(self, message: str = "Insufficient permissions.") -> None:
        super().__init__(message)


class PermissionCheckUnavailable(RuntimeError):
    """Raised when permission authority verification fails closed."""

    status_code = 503

    def __init__(self, message: str = "Authorization is temporarily unavailable.") -> None:
        super().__init__(message)


@dataclass(frozen=True)
class PermissionScope:
    """Validated three-segment ``{action}:{resource}:{target}`` scope."""

    action: str
    resource: str
    target: str

    def format(self) -> str:
        """Render the canonical colon-delimited scope string."""
        return f"{self.action}:{self.resource}:{self.target}"


@dataclass(frozen=True)
class PermissionSnapshot:
    """Verified authoritative permission snapshot returned by User Service."""

    owner_subject: str
    permissions: tuple[str, ...]
    revision: int
    effective_at: int


def is_owner_subject(value: object) -> bool:
    """Return True only when ``value`` is a canonical 64-hex SHA-256 owner key."""
    return type(value) is str and _OWNER_RE.fullmatch(value) is not None


def parse_permission(scope: object) -> PermissionScope:
    """Validate and parse a single ``{action}:{resource}:{target}`` scope string."""
    if (
        type(scope) is not str
        or not scope
        or len(scope) > 128
        or not scope.isascii()
        or any(char.isspace() or ord(char) < 32 for char in scope)
    ):
        raise InvalidPermissionError("Permission scope must be a bounded ASCII string.")
    parts = scope.split(":")
    if len(parts) != 3:
        raise InvalidPermissionError("Permission scope must have exactly three segments.")
    action, resource, target = parts
    if resource in OWNER_RESOURCES:
        if action not in (ACTION_READ, ACTION_WRITE):
            raise InvalidPermissionError("Unsupported action for owner resource.")
        if target != "*" and not is_owner_subject(target):
            raise InvalidPermissionError("Invalid owner resource target.")
        return PermissionScope(action=action, resource=resource, target=target)
    if resource == RESOURCE_USERS:
        if action not in (ACTION_READ, ACTION_MANAGE) or target != "*":
            raise InvalidPermissionError("Invalid users permission scope.")
        return PermissionScope(action=action, resource=resource, target=target)
    if resource == RESOURCE_GEMINI_QUOTA:
        if action != ACTION_UNLIMITED or target != "*":
            raise InvalidPermissionError("Invalid gemini_quota permission scope.")
        return PermissionScope(action=action, resource=resource, target=target)
    raise InvalidPermissionError("Unknown permission resource.")


def _collect_scopes(scopes: Iterable[str]) -> list[PermissionScope]:
    if isinstance(scopes, (str, bytes, bytearray)):
        raise InvalidPermissionError("Permissions must be an iterable of scope strings.")
    parsed: list[PermissionScope] = []
    for item in scopes:
        if len(parsed) >= MAX_RAW_PERMISSION_INPUTS:
            raise InvalidPermissionError("Too many permission scopes.")
        parsed.append(parse_permission(item))
    return parsed


def normalize_permissions(scopes: Iterable[str]) -> tuple[str, ...]:
    """Deduplicate and collapse implied scopes for canonical minimal persistence.

    When both ``write`` and ``read`` exist for the same resource target, only
    the ``write`` scope is kept. Wildcard ``write:{resource}:*`` collapses
    narrower scopes for that resource, and ``manage:users:*`` collapses
    ``read:users:*``.
    """
    parsed = _collect_scopes(scopes)
    owner_actions: dict[str, dict[str, set[str]]] = {}
    has_manage_users = False
    has_read_users = False
    has_unlimited_gemini = False

    for scope in parsed:
        if scope.resource in OWNER_RESOURCES:
            by_target = owner_actions.setdefault(scope.resource, {})
            by_target.setdefault(scope.target, set()).add(scope.action)
        elif scope.resource == RESOURCE_USERS:
            if scope.action == ACTION_MANAGE:
                has_manage_users = True
            else:
                has_read_users = True
        elif scope.resource == RESOURCE_GEMINI_QUOTA:
            has_unlimited_gemini = True

    canonical: set[str] = set()
    for resource, by_target in owner_actions.items():
        wildcard_actions = by_target.get("*", set())
        if ACTION_WRITE in wildcard_actions:
            canonical.add(f"{ACTION_WRITE}:{resource}:*")
            continue
        has_wildcard_read = ACTION_READ in wildcard_actions
        if has_wildcard_read:
            canonical.add(f"{ACTION_READ}:{resource}:*")
        for target, actions in by_target.items():
            if target == "*":
                continue
            if ACTION_WRITE in actions:
                canonical.add(f"{ACTION_WRITE}:{resource}:{target}")
            elif ACTION_READ in actions and not has_wildcard_read:
                canonical.add(f"{ACTION_READ}:{resource}:{target}")

    if has_manage_users:
        canonical.add(PERM_MANAGE_USERS)
    elif has_read_users:
        canonical.add(f"{ACTION_READ}:{RESOURCE_USERS}:*")

    if has_unlimited_gemini:
        canonical.add(PERM_UNLIMITED_GEMINI_QUOTA)

    if len(canonical) > MAX_PERMISSIONS_PER_USER:
        raise InvalidPermissionError("Normalized permission count exceeds limit.")
    return tuple(sorted(canonical))


def default_owner_permissions(owner_subject: str, *, is_admin: bool = False) -> tuple[str, ...]:
    """Build the default canonical permissions for an admitted workspace owner."""
    if not is_owner_subject(owner_subject):
        raise InvalidPermissionError("Invalid owner subject.")
    if type(is_admin) is not bool:
        raise InvalidPermissionError("is_admin must be a boolean.")
    scopes = [f"{ACTION_WRITE}:{resource}:{owner_subject}" for resource in OWNER_RESOURCES]
    if is_admin:
        scopes.extend((PERM_MANAGE_USERS, PERM_UNLIMITED_GEMINI_QUOTA))
    return normalize_permissions(scopes)


def has_permission(
    granted: Iterable[str],
    required_action: str,
    resource: str,
    target: str,
) -> bool:
    """Return True if ``granted`` authorizes ``{required_action}:{resource}:{target}``."""
    required = parse_permission(f"{required_action}:{resource}:{target}")
    parsed = _collect_scopes(granted)

    if required.resource in OWNER_RESOURCES:
        for scope in parsed:
            if scope.resource != required.resource:
                continue
            if scope.target not in (required.target, "*"):
                continue
            if required.action == ACTION_READ and scope.action in (ACTION_READ, ACTION_WRITE):
                return True
            if required.action == ACTION_WRITE and scope.action == ACTION_WRITE:
                return True
        return False

    if required.resource == RESOURCE_USERS:
        for scope in parsed:
            if scope.resource != RESOURCE_USERS or scope.target != "*":
                continue
            if required.action == ACTION_READ and scope.action in (ACTION_READ, ACTION_MANAGE):
                return True
            if required.action == ACTION_MANAGE and scope.action == ACTION_MANAGE:
                return True
        return False

    if required.resource == RESOURCE_GEMINI_QUOTA:
        return any(
            scope.resource == RESOURCE_GEMINI_QUOTA
            and scope.action == ACTION_UNLIMITED
            and scope.target == "*"
            for scope in parsed
        )

    return False


def has_owner_permission(granted: Iterable[str], action: str, resource: str, uid: str) -> bool:
    """Evaluate ``action:resource:{owner_key(uid)}`` for a verified Firebase UID."""
    if type(uid) is not str or not uid:
        raise InvalidPermissionError("User UID must be a non-empty string.")
    return has_permission(granted, action, resource, owner_key(uid))


def can_manage_users(granted: Iterable[str]) -> bool:
    """Return True when ``granted`` holds ``manage:users:*``."""
    return has_permission(granted, ACTION_MANAGE, RESOURCE_USERS, "*")


def has_unlimited_gemini_quota(granted: Iterable[str]) -> bool:
    """Return True when ``granted`` holds ``unlimited:gemini_quota:*``."""
    return has_permission(granted, ACTION_UNLIMITED, RESOURCE_GEMINI_QUOTA, "*")


def validate_permission_origin(origin: str) -> str:
    """Validate a configured User Service origin; refuse URL paths or unpinned schemes."""
    try:
        if (
            type(origin) is not str
            or not 1 <= len(origin) <= 2048
            or any(ord(char) < 33 or ord(char) > 126 for char in origin)
            or "\\" in origin
        ):
            raise ValueError
        parsed = urllib.parse.urlsplit(origin)
        if (
            not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError
        if parsed.scheme == "https":
            if parsed.port not in (None, 443):
                raise ValueError
            return origin
        if (
            parsed.scheme == "http"
            and "K_SERVICE" not in os.environ
            and parsed.hostname in ("localhost", "127.0.0.1")
            and parsed.port is not None
        ):
            return origin
        raise ValueError
    except (TypeError, ValueError) as error:
        raise InvalidPermissionError("Invalid User permission service origin.") from error


def fetch_workload_id_token(
    audience: str,
    *,
    timeout: float = DEFAULT_QUERY_TIMEOUT_SECONDS,
) -> str:
    """Fetch a Google OIDC workload identity token for ``audience`` without caching."""
    validate_permission_origin(audience)
    try:
        from google.auth.transport.requests import Request as GoogleAuthRequest
        from google.oauth2.id_token import fetch_id_token
    except ImportError as error:
        raise PermissionCheckUnavailable("Google workload identity SDK is unavailable.") from error

    class _BoundedGoogleRequest(GoogleAuthRequest):
        def __call__(self, *args, **kwargs):
            kwargs["timeout"] = timeout
            return super().__call__(*args, **kwargs)

    try:
        token = fetch_id_token(_BoundedGoogleRequest(), audience)
    except Exception as error:
        raise PermissionCheckUnavailable("Could not acquire workload identity token.") from error
    if (
        type(token) is not str
        or len(token) > _MAX_WORKLOAD_TOKEN_BYTES
        or _JWT_RE.fullmatch(token) is None
    ):
        raise PermissionCheckUnavailable("Workload identity token was malformed.")
    return token


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "Redirect refused", headers, fp)


def _default_post_json(
    url: str,
    headers: Mapping[str, str],
    body: bytes,
    timeout: float,
) -> tuple[int, Mapping[str, str], bytes]:
    request = urllib.request.Request(url, data=body, headers=dict(headers), method="POST")
    try:
        with urllib.request.build_opener(_NoRedirects()).open(request, timeout=timeout) as response:
            encoding = response.headers.get("Content-Encoding", "identity")
            if encoding.strip().lower() != "identity":
                raise PermissionCheckUnavailable("Unexpected permission response encoding.")
            raw = response.read(MAX_PERMISSION_RESPONSE_BYTES + 1)
            if type(raw) is not bytes or len(raw) > MAX_PERMISSION_RESPONSE_BYTES:
                raise PermissionCheckUnavailable("Permission response exceeded size budget.")
            return response.status, dict(response.headers.items()), raw
    except urllib.error.HTTPError as error:
        try:
            raw = error.read(MAX_PERMISSION_RESPONSE_BYTES + 1)
        except Exception:
            raw = b""
        return error.code, dict(error.headers.items()) if error.headers else {}, raw
    except PermissionCheckUnavailable:
        raise
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
        raise PermissionCheckUnavailable("Permission authority request failed.") from error


def _header(headers: Mapping[str, str], name: str) -> str | None:
    target = name.lower()
    for key, value in headers.items():
        if isinstance(key, str) and key.lower() == target and isinstance(value, str):
            return value
    return None


class PermissionQueryClient:
    """Bounded-TTL OIDC client for ``POST /internal/v2/permissions/query``."""

    def __init__(
        self,
        origin: str,
        *,
        audience: str | None = None,
        token_factory: Callable[[str], str] | None = None,
        transport: Callable[
            [str, Mapping[str, str], bytes, float], tuple[int, Mapping[str, str], bytes]
        ]
        | None = None,
        ttl_seconds: float = DEFAULT_PERMISSION_CACHE_TTL_SECONDS,
        max_entries: int = MAX_PERMISSION_CACHE_ENTRIES,
        timeout_seconds: float = DEFAULT_QUERY_TIMEOUT_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._origin = validate_permission_origin(origin)
        self._audience = (
            validate_permission_origin(audience) if audience is not None else self._origin
        )
        if (
            type(ttl_seconds) not in (int, float)
            or not math.isfinite(ttl_seconds)
            or not 0 <= ttl_seconds <= MAX_PERMISSION_CACHE_TTL_SECONDS
            or type(max_entries) is not int
            or not 1 <= max_entries <= 1024
            or type(timeout_seconds) not in (int, float)
            or not math.isfinite(timeout_seconds)
            or not 0 < timeout_seconds <= MAX_QUERY_TIMEOUT_SECONDS
            or not callable(clock)
        ):
            raise ValueError("Invalid PermissionQueryClient configuration.")
        if token_factory is not None and not callable(token_factory):
            raise ValueError("token_factory must be callable.")
        if transport is not None and not callable(transport):
            raise ValueError("transport must be callable.")
        self._ttl_seconds = float(ttl_seconds)
        self._max_entries = max_entries
        self._timeout_seconds = float(timeout_seconds)
        self._clock = clock
        self._token_factory = token_factory or (
            lambda aud: fetch_workload_id_token(aud, timeout=self._timeout_seconds)
        )
        self._transport = transport or _default_post_json
        self._lock = threading.Lock()
        self._cache: OrderedDict[str, tuple[float, PermissionSnapshot]] = OrderedDict()

    def invalidate(self, owner_subject: str | None = None) -> None:
        """Drop one owner entry or clear the entire process-local cache."""
        with self._lock:
            if owner_subject is None:
                self._cache.clear()
            else:
                self._cache.pop(owner_subject, None)

    def get_permissions(
        self,
        owner_subject: str,
        *,
        max_age: float | None = None,
    ) -> PermissionSnapshot:
        """Fetch or reuse a bounded-TTL verified permission snapshot for ``owner_subject``."""
        if not is_owner_subject(owner_subject):
            raise InvalidPermissionError("Invalid owner subject.")
        if max_age is not None and (
            type(max_age) not in (int, float) or not math.isfinite(max_age) or max_age < 0
        ):
            raise ValueError("max_age must be a non-negative finite number.")

        effective_ttl = (
            self._ttl_seconds if max_age is None else min(self._ttl_seconds, float(max_age))
        )
        if effective_ttl > 0:
            now = self._clock()
            with self._lock:
                entry = self._cache.get(owner_subject)
                if entry is not None:
                    stored_at, snapshot = entry
                    if now - stored_at < effective_ttl:
                        self._cache.move_to_end(owner_subject)
                        return snapshot
                    del self._cache[owner_subject]

        snapshot = self._fetch_snapshot(owner_subject)
        if self._ttl_seconds > 0:
            stored_at = self._clock()
            with self._lock:
                self._cache[owner_subject] = (stored_at, snapshot)
                self._cache.move_to_end(owner_subject)
                while len(self._cache) > self._max_entries:
                    self._cache.popitem(last=False)
        return snapshot

    def _fetch_snapshot(self, owner_subject: str) -> PermissionSnapshot:
        try:
            token = self._token_factory(self._audience)
        except PermissionCheckUnavailable:
            raise
        except Exception as error:
            raise PermissionCheckUnavailable(
                "Could not acquire workload identity token."
            ) from error
        if (
            type(token) is not str
            or len(token) > _MAX_WORKLOAD_TOKEN_BYTES
            or _JWT_RE.fullmatch(token) is None
        ):
            raise PermissionCheckUnavailable("Workload identity token was malformed.")

        url = f"{self._origin}{PERMISSIONS_QUERY_PATH}"
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-FolioView-Contract": CONTRACT_VERSION,
            "Accept-Encoding": "identity",
            "Cache-Control": "no-store",
        }
        payload = json.dumps(
            {"contractVersion": CONTRACT_VERSION, "ownerSubject": owner_subject},
            separators=(",", ":"),
        ).encode("utf-8")

        try:
            status, response_headers, raw = self._transport(
                url, headers, payload, self._timeout_seconds
            )
        except PermissionCheckUnavailable:
            raise
        except Exception as error:
            raise PermissionCheckUnavailable("Permission authority request failed.") from error

        if status != 200:
            raise PermissionCheckUnavailable("Permission authority returned an error status.")
        if _header(response_headers, "x-folioview-contract") != CONTRACT_VERSION:
            raise PermissionCheckUnavailable("Permission response contract mismatch.")
        content_type = (_header(response_headers, "content-type") or "").split(";", 1)[0].strip()
        if content_type.lower() != "application/json":
            raise PermissionCheckUnavailable("Permission response was not JSON.")
        encoding = _header(response_headers, "content-encoding")
        if encoding is not None and encoding.strip().lower() != "identity":
            raise PermissionCheckUnavailable("Permission response encoding unsupported.")
        if type(raw) is not bytes or len(raw) > MAX_PERMISSION_RESPONSE_BYTES:
            raise PermissionCheckUnavailable("Permission response exceeded size budget.")

        try:
            parsed = strict_json_loads(raw, max_bytes=MAX_PERMISSION_RESPONSE_BYTES)
        except ContractError as error:
            raise PermissionCheckUnavailable("Permission response was malformed.") from error

        if (
            type(parsed) is not dict
            or parsed.keys() != _RESPONSE_KEYS
            or parsed["contractVersion"] != CONTRACT_VERSION
            or parsed["ownerSubject"] != owner_subject
            or type(parsed["revision"]) is not int
            or parsed["revision"] < 0
            or type(parsed["effectiveAt"]) is not int
            or parsed["effectiveAt"] < 0
            or type(parsed["permissions"]) is not list
            or not all(type(item) is str for item in parsed["permissions"])
        ):
            raise PermissionCheckUnavailable("Permission response shape was invalid.")

        try:
            normalized = normalize_permissions(parsed["permissions"])
        except InvalidPermissionError as error:
            raise PermissionCheckUnavailable("Permission response contained invalid scopes.") from (
                error
            )

        return PermissionSnapshot(
            owner_subject=owner_subject,
            permissions=normalized,
            revision=parsed["revision"],
            effective_at=parsed["effectiveAt"],
        )

    def check(
        self,
        owner_subject: str,
        required_action: str,
        resource: str,
        target: str | None = None,
        *,
        max_age: float | None = None,
    ) -> bool:
        """Query and check whether ``owner_subject`` holds the required permission."""
        effective_target = owner_subject if target is None else target
        parse_permission(f"{required_action}:{resource}:{effective_target}")
        snapshot = self.get_permissions(owner_subject, max_age=max_age)
        return has_permission(snapshot.permissions, required_action, resource, effective_target)

    def require(
        self,
        owner_subject: str,
        required_action: str,
        resource: str,
        target: str | None = None,
        *,
        max_age: float | None = None,
    ) -> PermissionSnapshot:
        """Require a permission for ``owner_subject`` or raise ``PermissionDeniedError``."""
        effective_target = owner_subject if target is None else target
        parse_permission(f"{required_action}:{resource}:{effective_target}")
        snapshot = self.get_permissions(owner_subject, max_age=max_age)
        if not has_permission(snapshot.permissions, required_action, resource, effective_target):
            raise PermissionDeniedError()
        return snapshot


def make_permission_dependency(
    action: str,
    resource: str,
    *,
    resolver: Callable[[str], Iterable[str] | PermissionSnapshot],
    target: str | None = None,
    user_dependency: Callable | None = None,
):
    """Build an opt-in FastAPI dependency enforcing ``action:resource:target``."""
    if not callable(resolver):
        raise ValueError("resolver must be callable.")
    parse_permission(f"{action}:{resource}:{_PLACEHOLDER_OWNER if target is None else target}")

    from fastapi import Depends, HTTPException
    from starlette.concurrency import run_in_threadpool

    if user_dependency is None:
        from .auth import require_google_user

        user_dependency = require_google_user

    async def _require_permission(user: Annotated[object, Depends(user_dependency)]):
        owner = owner_key(user.uid)
        effective_target = owner if target is None else target
        try:
            resolved = await run_in_threadpool(resolver, owner)
            granted = resolved.permissions if isinstance(resolved, PermissionSnapshot) else resolved
            allowed = has_permission(granted, action, resource, effective_target)
        except PermissionDeniedError as error:
            raise HTTPException(
                status_code=403,
                detail="Insufficient permissions.",
                headers=_NO_STORE,
            ) from error
        except (PermissionCheckUnavailable, InvalidPermissionError) as error:
            raise HTTPException(
                status_code=503,
                detail="Authorization is temporarily unavailable.",
                headers=_NO_STORE,
            ) from error
        if not allowed:
            raise HTTPException(
                status_code=403,
                detail="Insufficient permissions.",
                headers=_NO_STORE,
            )
        return user

    return _require_permission


require_owner_permission = make_permission_dependency
