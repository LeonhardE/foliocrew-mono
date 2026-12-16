"""Owner holdings permission enforcement and bounded-TTL User Service queries."""

from __future__ import annotations

import os
from collections.abc import Callable
from threading import Lock
from typing import Annotated

from fastapi import Depends, HTTPException
from starlette.concurrency import run_in_threadpool

from folioview_shared.auth import CurrentUser, require_google_user
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    ACTION_READ,
    ACTION_WRITE,
    RESOURCE_HOLDINGS,
    InvalidPermissionError,
    PermissionCheckUnavailable,
    PermissionQueryClient,
    default_owner_permissions,
    has_permission,
    parse_permission,
)

_NO_STORE = {"Cache-Control": "no-store"}
_DEFAULT_CACHE_TTL_SECONDS = 30.0
_PLACEHOLDER_OWNER = "0" * 64

_client_lock = Lock()
_clients: dict[str, PermissionQueryClient] = {}


def clear_permission_client_cache() -> None:
    """Clear cached OIDC permission query clients and their process-local caches."""
    with _client_lock:
        for client in _clients.values():
            client.invalidate()
        _clients.clear()


def _enforce_permissions() -> bool:
    return ("K_SERVICE" in os.environ) or (os.getenv("PORTFOLIO_ENFORCE_PERMISSIONS") == "1")


def get_permission_client() -> PermissionQueryClient | None:
    """Return the bounded-TTL permission query client when User origin or enforcement is active."""
    origin = (
        os.getenv("PORTFOLIO_USER_PERMISSION_ORIGIN", "").strip()
        or os.getenv("PORTFOLIO_USER_AUTHORITY_ORIGIN", "").strip()
    )
    if not origin:
        if _enforce_permissions():
            raise PermissionCheckUnavailable("PORTFOLIO_USER_AUTHORITY_ORIGIN is not configured.")
        return None
    with _client_lock:
        client = _clients.get(origin)
        if client is None:
            try:
                client = PermissionQueryClient(
                    origin,
                    ttl_seconds=_DEFAULT_CACHE_TTL_SECONDS,
                )
            except InvalidPermissionError as error:
                raise PermissionCheckUnavailable(
                    "Invalid Portfolio user permission origin."
                ) from error
            _clients[origin] = client
        return client


def resolve_owner_permissions(
    owner_subject: str,
    *,
    max_age: float | None = None,
) -> tuple[str, ...]:
    """Resolve granted permission scopes for ``owner_subject`` (fail-closed when configured)."""
    client = get_permission_client()
    if client is None:
        return default_owner_permissions(owner_subject, is_admin=False)
    return client.get_permissions(owner_subject, max_age=max_age).permissions


def require_holdings_permission(action: str) -> Callable:
    """Build a FastAPI dependency enforcing ``action:holdings:{owner}`` on owner routes."""
    parse_permission(f"{action}:{RESOURCE_HOLDINGS}:{_PLACEHOLDER_OWNER}")

    async def _require_permission(
        user: Annotated[CurrentUser, Depends(require_google_user)],
    ) -> CurrentUser:
        uid = getattr(user, "uid", None)
        if type(uid) is not str or not uid:
            raise HTTPException(401, {"code": "invalid_token"}, headers=_NO_STORE)
        owner = owner_key(uid)
        try:
            granted = await run_in_threadpool(resolve_owner_permissions, owner)
            allowed = has_permission(granted, action, RESOURCE_HOLDINGS, owner)
        except (PermissionCheckUnavailable, InvalidPermissionError) as error:
            raise HTTPException(
                503, {"code": "authorization_unavailable"}, headers=_NO_STORE
            ) from error
        if not allowed:
            raise HTTPException(403, {"code": "insufficient_scope"}, headers=_NO_STORE)
        return user

    _require_permission._portfolio_permission_action = action  # type: ignore[attr-defined]
    _require_permission._portfolio_permission_resource = RESOURCE_HOLDINGS  # type: ignore[attr-defined]
    return _require_permission


HoldingsReadOwner = Annotated[CurrentUser, Depends(require_holdings_permission(ACTION_READ))]
HoldingsWriteOwner = Annotated[CurrentUser, Depends(require_holdings_permission(ACTION_WRITE))]
