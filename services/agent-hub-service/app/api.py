"""Bounded opaque vault enrollment and public directory projection transports."""

import asyncio
import os
import re
from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPBearer
from starlette.concurrency import run_in_threadpool

from folioview_shared.delegation import (
    CatalogueRequirement,
    DelegatedPrincipal,
    DelegationVerifier,
    make_delegation_dependency,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION, MAX_HTTP_WRITE_BYTES
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.http import PrivateRoute
from folioview_shared.service_identity import (
    GoogleCallerVerifier,
    IdentityVerificationUnavailable,
    InvalidIdentityToken,
    UntrustedServiceCaller,
)

from .errors import HubDomainError
from .fences import FenceService
from .key_renewals import VaultKeyRenewalService
from .private_authority import issue_portfolio_authority_token
from .signing import get_signer, mint_authority_token, origin, token_configuration
from .store import get_store
from .vault_lifecycle import VaultLifecycleService
from .vaults import VaultService

owner_router = APIRouter(prefix="/api/v2/vaults", route_class=PrivateRoute)
internal_router = APIRouter(prefix="/internal/v2", route_class=PrivateRoute)
public_router = APIRouter(route_class=PrivateRoute)
_bearer = HTTPBearer(auto_error=False)


def _invoke(action):
    try:
        return action()
    except HubDomainError as error:
        raise HTTPException(
            error.status, {"code": error.code}, headers={"Cache-Control": "no-store"}
        ) from None
    except ContractError as error:
        # Foundation verifiers also expose client-only integrity findings. Map
        # those to the existing public wire vocabulary at this server boundary.
        code = {
            "untrusted_key": "recipient_binding_mismatch",
            "rollback_detected": "registry_conflict",
        }.get(error.code, error.code)
        failure = ContractError(code)
        raise HTTPException(
            failure.status, {"code": code}, headers={"Cache-Control": "no-store"}
        ) from None


async def require_owner(request: Request):
    # Keep health/import independent of Firebase/ADC. This is the existing strict
    # verifier, not an alternate token scheme or local auth bypass.
    credentials = await _bearer(request)
    from folioview_shared.auth import require_google_user

    return await run_in_threadpool(require_google_user, request, credentials)


def get_service():
    return VaultService(get_store())


def get_fence_service():
    return FenceService(get_store())


def get_lifecycle_service():
    return VaultLifecycleService(get_store())


def get_key_renewal_service():
    return VaultKeyRenewalService(get_store())


Owner = Annotated[object, Depends(require_owner)]
Service = Annotated[VaultService, Depends(get_service)]
Fences = Annotated[FenceService, Depends(get_fence_service)]
Lifecycle = Annotated[VaultLifecycleService, Depends(get_lifecycle_service)]
KeyRenewal = Annotated[VaultKeyRenewalService, Depends(get_key_renewal_service)]


def transport(request, *, operation=False, author=False):
    if request.query_params:
        raise ContractError("unsupported_query")
    if request.headers.getlist("x-folioview-contract") != [CONTRACT_VERSION]:
        raise ContractError("unsupported_contract")
    for key, schema in (
        ("idempotency-key", "OperationIdentifier"),
        ("x-folioview-author-key", "KeyId"),
    ):
        if (key == "idempotency-key" and operation) or (key == "x-folioview-author-key" and author):
            if len(request.headers.getlist(key)) != 1:
                raise ContractError("malformed_request")
            validate_schema(schema, request.headers[key])


async def body(request, fields, *, optional_fields=(), max_bytes=MAX_HTTP_WRITE_BYTES):
    _invoke(lambda: transport(request))
    if (
        len(request.headers.getlist("content-type")) != 1
        or request.headers["content-type"].split(";", 1)[0].lower() != "application/json"
    ):
        raise HTTPException(415, {"code": "unsupported_media_type"})
    raw = bytearray()
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if len(chunk) > max_bytes - len(raw):
                    raise ContractError("payload_too_large")
                raw.extend(chunk)
        value = strict_json_loads(bytes(raw), max_bytes=max_bytes)
        if (
            type(value) is not dict
            or set(value).difference(optional_fields) != set(fields)
            or value.get("contractVersion") != CONTRACT_VERSION
        ):
            raise ContractError("malformed_request")
        return value
    except ContractError as error:
        raise HTTPException(error.status, {"code": error.code}) from None
    except TimeoutError:
        raise HTTPException(400, {"code": "malformed_request"}) from None


@owner_router.get("/current")
def current(request: Request, user: Owner, service: Service):
    _invoke(lambda: transport(request))
    return _invoke(lambda: service.current(user.uid))


@owner_router.post("", status_code=201)
async def bootstrap(request: Request, user: Owner, service: Service):
    _invoke(lambda: transport(request, operation=True))
    value = await body(
        request, {"contractVersion", "vaultId", "rootJwk", "rootKeyId", "registryBundle", "archive"}
    )
    return await run_in_threadpool(
        _invoke, lambda: service.bootstrap(user.uid, value, request.headers["idempotency-key"])
    )


@owner_router.put("/{vault_id}/registry")
async def registry(vault_id: str, request: Request, user: Owner, service: Service):
    _invoke(lambda: transport(request, operation=True))
    value = await body(request, {"contractVersion", "expectedVersion", "registryBundle"})
    return await run_in_threadpool(
        _invoke,
        lambda: service.update_registry(
            user.uid, vault_id, value, request.headers["idempotency-key"]
        ),
    )


def _lifecycle_transport(request, *, operation=False):
    transport(request, operation=operation)
    # The only signer is the vault's pinned root, selected by the service.
    if request.headers.getlist("x-folioview-author-key"):
        raise ContractError("malformed_request")


async def _lifecycle_read(request):
    _invoke(lambda: _lifecycle_transport(request))
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if chunk:
                    raise ContractError("malformed_request")
    except (ContractError, TimeoutError):
        raise HTTPException(400, {"code": "malformed_request"}) from None


@owner_router.get("/{vault_id}/archive")
async def archive_state(vault_id: str, request: Request, user: Owner, service: Lifecycle):
    await _lifecycle_read(request)
    return await run_in_threadpool(_invoke, lambda: service.state(user.uid, vault_id))


@owner_router.put("/{vault_id}/archive")
async def replace_archive(vault_id: str, request: Request, user: Owner, service: Lifecycle):
    _invoke(lambda: _lifecycle_transport(request, operation=True))
    value = await body(request, {"contractVersion", "archive", "command"}, max_bytes=65536)
    return await run_in_threadpool(
        _invoke,
        lambda: service.replace_archive(
            user.uid, vault_id, value, request.headers["idempotency-key"]
        ),
    )


@owner_router.post("/{vault_id}/recovery-authorizations", status_code=201)
async def authorize_recovery(vault_id: str, request: Request, user: Owner, service: Lifecycle):
    _invoke(lambda: _lifecycle_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=8192)
    return await run_in_threadpool(
        _invoke,
        lambda: service.authorize_recovery(
            user.uid, vault_id, value, request.headers["idempotency-key"]
        ),
    )


@owner_router.post("/{vault_id}/archive-deletions", status_code=201)
async def delete_archive(vault_id: str, request: Request, user: Owner, service: Lifecycle):
    _invoke(lambda: _lifecycle_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=8192)
    return await run_in_threadpool(
        _invoke,
        lambda: service.delete_archive(
            user.uid, vault_id, value, request.headers["idempotency-key"]
        ),
    )


@owner_router.post("/{vault_id}/retired-archive-cleanup")
async def retired_archive_cleanup(vault_id: str, request: Request, user: Owner, service: Service):
    from .retired_archive import cleanup_retired_archive

    await body(request, {"contractVersion"}, max_bytes=1024)
    return await run_in_threadpool(
        _invoke, lambda: cleanup_retired_archive(service, user.uid, vault_id)
    )


@owner_router.post("/{vault_id}/archive-deletion-withdrawals", status_code=201)
async def withdraw_archive_deletion(
    vault_id: str, request: Request, user: Owner, service: Lifecycle
):
    _invoke(lambda: _lifecycle_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command", "deletionCommand"}, max_bytes=24576)
    return await run_in_threadpool(
        _invoke,
        lambda: service.withdraw_deletion(
            user.uid, vault_id, value, request.headers["idempotency-key"]
        ),
    )


@owner_router.post("/{vault_id}/archive-deletion-checks")
async def check_archive_deletion(vault_id: str, request: Request, user: Owner, service: Lifecycle):
    _invoke(lambda: _lifecycle_transport(request))
    if request.headers.getlist("idempotency-key"):
        raise HTTPException(400, {"code": "malformed_request"})
    value = await body(request, {"contractVersion", "command"}, max_bytes=8192)
    return await run_in_threadpool(
        _invoke, lambda: service.check_deletion(user.uid, vault_id, value)
    )


@owner_router.post("/{vault_id}/recovery-authorizations/{authorization_id}/revoke")
async def revoke_recovery(
    vault_id: str, authorization_id: str, request: Request, user: Owner, service: Lifecycle
):
    _invoke(lambda: _lifecycle_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=8192)
    return await run_in_threadpool(
        _invoke,
        lambda: service.revoke_recovery(
            user.uid, vault_id, authorization_id, value, request.headers["idempotency-key"]
        ),
    )


@owner_router.get("/{vault_id}/archive-operations/{operation_id}")
async def archive_receipt(
    vault_id: str, operation_id: str, request: Request, user: Owner, service: Lifecycle
):
    await _lifecycle_read(request)
    return await run_in_threadpool(
        _invoke, lambda: service.receipt(user.uid, vault_id, operation_id)
    )


def _key_renewal_transport(request, *, operation=False):
    transport(request, operation=operation)
    if (
        request.headers.getlist("x-folioview-author-key")
        or request.headers.getlist("x-folioview-authority-delegation")
        or (not operation and request.headers.getlist("idempotency-key"))
    ):
        raise ContractError("malformed_request")


async def _key_renewal_read(request):
    _invoke(lambda: _key_renewal_transport(request))
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if chunk:
                    raise ContractError("malformed_request")
    except (ContractError, TimeoutError):
        raise HTTPException(400, {"code": "malformed_request"}) from None


@owner_router.get("/{vault_id}/key-renewal-state")
async def key_renewal_state(vault_id: str, request: Request, user: Owner, service: KeyRenewal):
    await _key_renewal_read(request)
    return await run_in_threadpool(_invoke, lambda: service.state(user.uid, vault_id))


@owner_router.post("/{vault_id}/key-renewals", status_code=201)
async def renew_owner_keys(vault_id: str, request: Request, user: Owner, service: KeyRenewal):
    _invoke(lambda: _key_renewal_transport(request, operation=True))
    value = await body(
        request,
        {"contractVersion", "registryBundle", "archive", "command", "archiveCommand"},
        max_bytes=MAX_HTTP_WRITE_BYTES,
    )
    return await run_in_threadpool(
        _invoke,
        lambda: service.renew(user.uid, vault_id, value, request.headers["idempotency-key"]),
    )


@owner_router.get("/{vault_id}/key-renewal-operations/{operation_id}")
async def key_renewal_receipt(
    vault_id: str, operation_id: str, request: Request, user: Owner, service: KeyRenewal
):
    await _key_renewal_read(request)
    return await run_in_threadpool(
        _invoke, lambda: service.receipt(user.uid, vault_id, operation_id)
    )


@owner_router.post("/{vault_id}/holdings-sources/{source_id}", status_code=201)
async def create_source(
    vault_id: str, source_id: str, request: Request, user: Owner, service: Service
):
    _invoke(lambda: transport(request, operation=True, author=True))
    value = await body(request, {"contractVersion", "command"})
    return await run_in_threadpool(
        _invoke,
        lambda: service.create_source(
            user.uid,
            vault_id,
            source_id,
            value,
            request.headers["idempotency-key"],
            request.headers["x-folioview-author-key"],
        ),
    )


@owner_router.post("/current/authority-token")
async def authority_token(request: Request, user: Owner, service: Service):
    await body(request, {"contractVersion"})

    def mint():
        if service.current(user.uid)["vault"] is None:
            raise ContractError("not_found")
        return mint_authority_token(user.uid, get_signer())

    return await run_in_threadpool(_invoke, mint)


@owner_router.post("/{vault_id}/portfolio-authority-tokens")
async def portfolio_authority_token(vault_id: str, request: Request, user: Owner, service: Service):
    value = await body(
        request, {"contractVersion", "sourceId", "nonce", "minimumRegistryEpoch"}, max_bytes=4096
    )
    return await run_in_threadpool(
        _invoke,
        lambda: issue_portfolio_authority_token(service.store, user.uid, vault_id, value),
    )


@lru_cache(maxsize=4)
def configured_verifier(configuration):
    audience, caller, callers = configuration
    try:
        allowed = strict_json_loads(callers, max_bytes=4096)
        if (
            type(allowed) is not dict
            or not 1 <= len(allowed) <= 8
            or any(value != caller for value in allowed.values())
        ):
            raise ValueError
        return DelegationVerifier(
            issuer=audience,
            audience=audience + "/internal/v2",
            source_service="portfolio",
            caller_verifier=GoogleCallerVerifier(audience, allowed),
        )
    except Exception:
        raise ContractError("authorization_unavailable") from None


def get_delegation_verifier():
    def configured():
        audience, caller = token_configuration()
        return configured_verifier(
            (audience, caller, os.getenv("HUB_TRUSTED_PORTFOLIO_CALLERS", ""))
        )

    return _invoke(configured)


def require_delegation(
    request: Request,
    response: Response,
    verifier: Annotated[DelegationVerifier, Depends(get_delegation_verifier)],
) -> DelegatedPrincipal:
    _invoke(lambda: transport(request))
    return make_delegation_dependency(verifier, CatalogueRequirement(frozenset({"holdings"})))(
        request, response
    )


Principal = Annotated[DelegatedPrincipal, Depends(require_delegation)]


@lru_cache(maxsize=4)
def configured_fence_verifier(configuration):
    audience, caller, callers = configuration
    try:
        origin(audience)
        allowed = strict_json_loads(callers, max_bytes=4096)
        if (
            type(allowed) is not dict
            or not 1 <= len(allowed) <= 8
            or any(value != caller for value in allowed.values())
        ):
            raise ValueError
        return GoogleCallerVerifier(audience, allowed)
    except Exception:
        raise ContractError("authorization_unavailable") from None


def get_fence_verifier():
    # Reverse invalidation is a deliberately narrow workload-only callback.
    # It neither mints/uses a user delegation nor needs a signing KMS key.
    return _invoke(
        lambda: configured_fence_verifier(
            (
                os.getenv("HUB_SERVICE_AUDIENCE", ""),
                os.getenv("HUB_PORTFOLIO_CALLER_EMAIL", ""),
                os.getenv("HUB_TRUSTED_PORTFOLIO_CALLERS", ""),
            )
        )
    )


def require_fence_caller(
    request: Request,
    verifier: Annotated[GoogleCallerVerifier, Depends(get_fence_verifier)],
):
    return verify_workload(request, verifier)


def verify_workload(request, verifier):
    _invoke(lambda: transport(request))
    # Only a full signed Authorization token is accepted. Cloud Run may strip
    # X-Serverless-Authorization signatures; that header is never proof here.
    tokens = request.headers.getlist("authorization")
    if not tokens:
        raise HTTPException(401, {"code": "invalid_token"})
    if (
        len(tokens) != 1
        or re.fullmatch(r"Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", tokens[0], re.I)
        is None
    ):
        raise HTTPException(401, {"code": "invalid_token"})
    if request.headers.getlist("x-folioview-delegation"):
        raise HTTPException(403, {"code": "insufficient_scope"})
    try:
        return verifier.verify(tokens[0].split(" ", 1)[1])
    except InvalidIdentityToken:
        raise HTTPException(401, {"code": "invalid_token"}) from None
    except UntrustedServiceCaller:
        raise HTTPException(403, {"code": "insufficient_scope"}) from None
    except IdentityVerificationUnavailable:
        raise HTTPException(503, {"code": "authorization_unavailable"}) from None


@lru_cache(maxsize=2)
def work_verifier(base, subject, email):
    return GoogleCallerVerifier(
        origin(base) + "/internal/v2/chatgpt-work/dispatch", {subject: email}
    )


def require_work_scheduler(request: Request):
    from .provider_dispatch import scheduler_enabled

    if not scheduler_enabled():
        raise HTTPException(404, {"code": "not_found"})
    try:
        verifier = work_verifier(
            os.environ["HUB_SERVICE_AUDIENCE"],
            os.environ["HUB_WORK_SCHEDULER_SUBJECT"],
            os.environ["HUB_WORK_SCHEDULER_EMAIL"],
        )
    except (KeyError, ValueError, ContractError):
        raise HTTPException(503, {"code": "authorization_unavailable"}) from None
    return verify_workload(request, verifier)


@internal_router.post("/chatgpt-work/dispatch")
async def dispatch_work(
    request: Request, caller: Annotated[object, Depends(require_work_scheduler)]
):
    from .catalogue import CatalogueService, get_sources
    from .provider_dispatch import drain

    await body(request, {"contractVersion"}, max_bytes=128)
    result = await run_in_threadpool(
        drain,
        get_store(),
        catalogue_factory=lambda: CatalogueService(VaultService(get_store()), get_sources()),
    )
    if result["failed"]:
        raise HTTPException(503, {"code": "authorization_unavailable"})
    return result


@internal_router.post("/source-fences")
async def invalidate_fence(
    request: Request,
    caller: Annotated[object, Depends(require_fence_caller)],
    service: Fences,
):
    value = await body(
        request,
        {
            "contractVersion",
            "ownerSubject",
            "mutationId",
            "ref",
            "expectedSourceEpoch",
            "newSourceEpoch",
            "reason",
        },
        max_bytes=8192,
    )
    return await run_in_threadpool(
        _invoke, lambda: service.deliver(value, source_service="portfolio")
    )


@internal_router.post("/portfolio-authorities/read")
async def public_authority(request: Request, principal: Principal, service: Service):
    value = await body(request, {"contractVersion", "sourceId"})
    return await run_in_threadpool(
        _invoke, lambda: service.authority(principal.owner_uid, value["sourceId"])
    )


@public_router.get("/.well-known/jwks.json")
def jwks():
    return _invoke(lambda: get_signer().jwks())
