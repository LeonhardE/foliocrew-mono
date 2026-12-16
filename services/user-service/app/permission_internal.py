"""Internal OIDC-authenticated v2 permission query endpoint for User Service."""

import os
from functools import lru_cache
from typing import Annotated, Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads
from folioview_shared.permissions import validate_permission_origin
from folioview_shared.service_identity import (
    GoogleCallerVerifier,
    IdentityVerificationUnavailable,
    InvalidIdentityToken,
    UntrustedServiceCaller,
)

from .resource_api import ResourceRoute, body, require_v2
from .user_permissions import _resolve_permission_store

router = APIRouter(
    prefix="/internal/v2/permissions", tags=["permissions"], route_class=ResourceRoute
)


@lru_cache(maxsize=4)
def configured_permission_callers(
    service_audience: str,
    hub_callers: str,
    portfolio_caller: str,
    permission_callers: str,
) -> GoogleCallerVerifier:
    """Build a pinned Google OIDC caller verifier from merged trusted caller allowlists."""
    try:
        validate_permission_origin(service_audience)
        merged: dict[str, str] = {}
        sources = [value.strip() for value in (hub_callers, portfolio_caller, permission_callers)]
        if not any(sources):
            raise ValueError("No permission callers configured.")
        for encoded in sources:
            if not encoded:
                continue
            parsed = strict_json_loads(encoded, max_bytes=4096)
            if type(parsed) is not dict or not 1 <= len(parsed) <= 8:
                raise ValueError("Invalid caller allowlist entry.")
            for subject, email in parsed.items():
                if type(subject) is not str or type(email) is not str:
                    raise ValueError("Caller entries must be string pairs.")
                existing = merged.get(subject)
                if existing is not None and existing != email:
                    raise ValueError("Conflicting caller email for subject.")
                merged[subject] = email
        if not 1 <= len(merged) <= 16:
            raise ValueError("Invalid merged caller count.")
        return GoogleCallerVerifier(service_audience, merged)
    except Exception:
        raise ContractError("authorization_unavailable") from None


def require_permission_workload(request: Request) -> None:
    """Verify internal permission query contract, headers, and pinned OIDC workload token."""
    if request.url.query:
        raise ContractError("unsupported_query")
    if request.headers.getlist("x-folioview-delegation"):
        raise ContractError("insufficient_scope")
    require_v2(request)
    credentials = request.headers.getlist("authorization")
    if len(credentials) != 1:
        raise ContractError("invalid_token")
    scheme, _, token = credentials[0].partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ContractError("invalid_token")
    verifier = configured_permission_callers(
        os.getenv("USER_SERVICE_AUDIENCE", ""),
        os.getenv("USER_TRUSTED_HUB_CALLERS", ""),
        os.getenv("USER_PRIVATE_PORTFOLIO_CALLER", ""),
        os.getenv("USER_TRUSTED_PERMISSION_CALLERS", ""),
    )
    try:
        verifier.verify(token)
    except InvalidIdentityToken:
        raise ContractError("invalid_token") from None
    except UntrustedServiceCaller:
        raise ContractError("insufficient_scope") from None
    except IdentityVerificationUnavailable:
        raise ContractError("authorization_unavailable") from None


class PermissionQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    contractVersion: Literal[CONTRACT_VERSION]
    ownerSubject: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


@router.post("/query")
async def query_owner_permissions(request: Request, response: Response) -> dict:
    require_permission_workload(request)
    payload = await body(request, PermissionQueryRequest, maximum=1024)
    try:
        store = _resolve_permission_store(request, required=True)
        snapshot = await run_in_threadpool(
            store.resolve_snapshot, payload.ownerSubject, allow_unrestricted_fallback=False
        )
    except ContractError:
        raise
    except Exception as error:
        raise ContractError("source_unavailable") from error
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-FolioView-Contract"] = CONTRACT_VERSION
    return {
        "contractVersion": CONTRACT_VERSION,
        "ownerSubject": snapshot.owner_subject,
        "permissions": list(snapshot.permissions),
        "revision": snapshot.revision,
        "effectiveAt": snapshot.effective_at,
    }
