"""Owner-only persistent identity controls, with explicit enrollment activation."""

import os
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.http import PrivateRoute

from .api import _invoke, body, transport
from .catalogue import CatalogueService, get_sources
from .oauth_config import OAuthConfig
from .permissions import AgentsReadOwner, AgentsWriteOwner
from .persistent_agents import PersistentAgentService
from .resource_consents import ResourceConsentService
from .store import get_store
from .vaults import VaultService

router = APIRouter(prefix="/api/v2/persistent-agents", route_class=PrivateRoute)


def resource_approval_enabled():
    if not all(
        os.getenv(flag) == "1"
        for flag in (
            "HUB_AGENT_OWNED_CREDENTIALS_ENABLED",
            "HUB_PERSISTENT_RESOURCE_CONSENTS_ENABLED",
        )
    ):
        return False
    return bool(OAuthConfig.environment().clients)


def require_resource_approval():
    if not resource_approval_enabled():
        raise ContractError("authorization_unavailable")


def get_resource_consent_service():
    store = get_store()
    return ResourceConsentService(store, CatalogueService(VaultService(store), get_sources()))


def get_persistent_service():
    # History and narrowing controls stay available if enrollment is disabled.
    return PersistentAgentService(get_store())


Service = Annotated[PersistentAgentService, Depends(get_persistent_service)]
Resources = Annotated[ResourceConsentService, Depends(get_resource_consent_service)]


def control_transport(request, *, operation=False):
    transport(request, operation=operation)
    if (
        request.headers.getlist("x-folioview-author-key")
        or request.headers.getlist("x-folioview-delegation")
        or request.headers.getlist("x-folioview-authority-delegation")
        or (not operation and request.headers.getlist("idempotency-key"))
    ):
        raise ContractError("malformed_request")


@router.get("/capabilities")
def capabilities(request: Request, user: AgentsReadOwner):
    from .persistent_execution_routes import execution_enabled

    _invoke(lambda: control_transport(request))
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": "folioview.persistent-agent-capabilities.v1",
        "enrollmentEnabled": False,
        "resourceConsentEnabled": _invoke(resource_approval_enabled),
        "executionEnabled": _invoke(execution_enabled),
    }


@router.get("/{vault_id}/{connection_id}")
def state(
    vault_id: str, connection_id: str, request: Request, user: AgentsReadOwner, service: Service
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.state(user.uid, vault_id, connection_id))


@router.get("/{vault_id}/{connection_id}/operations/{operation_id}")
def receipt(
    vault_id: str,
    connection_id: str,
    operation_id: str,
    request: Request,
    user: AgentsReadOwner,
    service: Service,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.receipt(user.uid, vault_id, connection_id, operation_id))


@router.post("/{vault_id}/{connection_id}/revocations", status_code=201)
async def revoke(
    vault_id: str,
    connection_id: str,
    request: Request,
    user: AgentsWriteOwner,
    service: Service,
):
    _invoke(lambda: control_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=24576)
    return await run_in_threadpool(
        _invoke,
        lambda: service.command(
            user.uid,
            vault_id,
            connection_id,
            value["command"],
            request.headers["idempotency-key"],
            revoke=True,
        ),
    )


@router.get("/{vault_id}/{connection_id}/resource-consent")
def resource_state(
    vault_id: str,
    connection_id: str,
    request: Request,
    user: AgentsReadOwner,
    service: Resources,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.state(user.uid, vault_id, connection_id))


@router.get("/{vault_id}/{connection_id}/resource-operations/{operation_id}")
def resource_receipt(
    vault_id: str,
    connection_id: str,
    operation_id: str,
    request: Request,
    user: AgentsReadOwner,
    service: Resources,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.receipt(user.uid, vault_id, connection_id, operation_id))


@router.get("/{vault_id}/{connection_id}/activation-context")
def activation_context(
    vault_id: str,
    connection_id: str,
    request: Request,
    user: AgentsReadOwner,
    service: Resources,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.activation_context(user.uid, vault_id, connection_id))


@router.post("/{vault_id}/{connection_id}/resource-approvals", status_code=201)
async def approve_resources(
    vault_id: str,
    connection_id: str,
    request: Request,
    user: AgentsWriteOwner,
    service: Resources,
):
    _invoke(lambda: control_transport(request, operation=True))
    _invoke(require_resource_approval)
    value = await body(request, {"contractVersion", "command"}, max_bytes=98304)
    return await run_in_threadpool(
        _invoke,
        lambda: service.command(
            user.uid,
            vault_id,
            connection_id,
            value["command"],
            request.headers["idempotency-key"],
        ),
    )


@router.post("/{vault_id}/{connection_id}/resource-revocations", status_code=201)
async def revoke_resources(
    vault_id: str,
    connection_id: str,
    request: Request,
    user: AgentsWriteOwner,
    service: Resources,
):
    _invoke(lambda: control_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=98304)
    return await run_in_threadpool(
        _invoke,
        lambda: service.command(
            user.uid,
            vault_id,
            connection_id,
            value["command"],
            request.headers["idempotency-key"],
            revoke=True,
        ),
    )
