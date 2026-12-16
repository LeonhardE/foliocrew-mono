"""Owner permission enforcement and bounded-TTL User Service queries for Agent Hub."""

from __future__ import annotations

import os
from collections.abc import Callable
from threading import Lock
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPBearer
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted.errors import ContractError
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    ACTION_READ,
    ACTION_WRITE,
    RESOURCE_AGENTS,
    RESOURCE_TASKS,
    RESOURCE_VAULT,
    InvalidPermissionError,
    PermissionCheckUnavailable,
    PermissionQueryClient,
    default_owner_permissions,
    has_permission,
    has_unlimited_gemini_quota,
    parse_permission,
)

_bearer = HTTPBearer(auto_error=False)
_NO_STORE = {"Cache-Control": "no-store"}
_DEFAULT_CACHE_TTL_SECONDS = 30.0
_GEMINI_UNLIMITED_CACHE_TTL_SECONDS = 5.0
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
    return ("K_SERVICE" in os.environ) or (os.getenv("HUB_ENFORCE_PERMISSIONS") == "1")


def get_permission_client() -> PermissionQueryClient | None:
    """Return the bounded-TTL permission query client when User origin or enforcement is active."""
    origin = os.getenv("HUB_USER_ORIGIN", "").strip()
    if not origin:
        if _enforce_permissions():
            raise PermissionCheckUnavailable("HUB_USER_ORIGIN is not configured.")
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
                raise PermissionCheckUnavailable("Invalid HUB_USER_ORIGIN.") from error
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


def has_owner_unlimited_gemini_quota(
    owner_subject: str,
    *,
    max_age: float = _GEMINI_UNLIMITED_CACHE_TTL_SECONDS,
) -> bool:
    """Return True when ``owner_subject`` holds ``unlimited:gemini_quota:*``, failing closed."""
    try:
        granted = resolve_owner_permissions(owner_subject, max_age=max_age)
    except (PermissionCheckUnavailable, InvalidPermissionError) as error:
        raise ContractError("authorization_unavailable") from error
    return has_unlimited_gemini_quota(granted)


async def require_owner(request: Request):
    """Authenticate an owner request using a verified Google Firebase bearer token."""
    # Keep health/import independent of Firebase/ADC. This is the existing strict
    # verifier, not an alternate token scheme or local auth bypass.
    credentials = await _bearer(request)
    from folioview_shared.auth import require_google_user

    return await run_in_threadpool(require_google_user, request, credentials)


Owner = Annotated[object, Depends(require_owner)]


def require_hub_permission(action: str, resource: str) -> Callable:
    """Build a FastAPI dependency enforcing ``action:resource:{owner}`` on owner routes."""
    parse_permission(f"{action}:{resource}:{_PLACEHOLDER_OWNER}")

    async def _require_permission(user: Owner):
        uid = getattr(user, "uid", None)
        if type(uid) is not str or not uid:
            raise HTTPException(401, {"code": "invalid_token"}, headers=_NO_STORE)
        owner = owner_key(uid)
        try:
            granted = await run_in_threadpool(resolve_owner_permissions, owner)
            allowed = has_permission(granted, action, resource, owner)
        except (PermissionCheckUnavailable, InvalidPermissionError) as error:
            raise HTTPException(
                503, {"code": "authorization_unavailable"}, headers=_NO_STORE
            ) from error
        if not allowed:
            raise HTTPException(403, {"code": "insufficient_scope"}, headers=_NO_STORE)
        return user

    _require_permission._hub_permission_action = action  # type: ignore[attr-defined]
    _require_permission._hub_permission_resource = resource  # type: ignore[attr-defined]
    return _require_permission


VaultReadOwner = Annotated[object, Depends(require_hub_permission(ACTION_READ, RESOURCE_VAULT))]
VaultWriteOwner = Annotated[object, Depends(require_hub_permission(ACTION_WRITE, RESOURCE_VAULT))]
TasksReadOwner = Annotated[object, Depends(require_hub_permission(ACTION_READ, RESOURCE_TASKS))]
TasksWriteOwner = Annotated[object, Depends(require_hub_permission(ACTION_WRITE, RESOURCE_TASKS))]
AgentsReadOwner = Annotated[object, Depends(require_hub_permission(ACTION_READ, RESOURCE_AGENTS))]
AgentsWriteOwner = Annotated[object, Depends(require_hub_permission(ACTION_WRITE, RESOURCE_AGENTS))]
