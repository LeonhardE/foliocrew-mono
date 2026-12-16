"""Owner-only, explicitly gated provider migration; reads survive a disabled gate."""

import asyncio
import os
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.provider_connections import PROVIDER_CONNECTION_PROFILE
from folioview_shared.http import PrivateRoute

from .agent_credential_routes import agent_owned_enabled
from .agent_credential_routes import capabilities as credential_capabilities
from .agent_rollout import uid_allowed
from .api import _invoke, body
from .native_transport_routes import capabilities as account_capabilities
from .oauth_config import OAuthConfig
from .permissions import AgentsReadOwner, AgentsWriteOwner
from .persistent_routes import capabilities as agent_capabilities
from .persistent_routes import control_transport
from .provider_connections import ProviderConnectionService
from .store import get_store
from .vaults import VaultService

router = APIRouter(prefix="/api/v3/provider-connections", route_class=PrivateRoute)


def provider_slots_enabled():
    return os.getenv("HUB_PROVIDER_CONNECTION_SLOTS_ENABLED") == "1" and agent_owned_enabled()


def get_provider_service():
    def configured():
        config = OAuthConfig.environment()
        return ProviderConnectionService(
            get_store(), audience=config.issuer, client_ids=[c.client_id for c in config.clients]
        )

    return _invoke(configured)


Service = Annotated[ProviderConnectionService, Depends(get_provider_service)]


def _read_version(request):
    items = list(request.query_params.multi_items())
    if not items:
        control_transport(request)
        return 1
    if items != [("version", "2")]:
        raise ContractError("unsupported_query")
    if request.headers.getlist("x-folioview-contract") != [CONTRACT_VERSION]:
        raise ContractError("unsupported_contract")
    if (
        request.headers.getlist("x-folioview-author-key")
        or request.headers.getlist("x-folioview-delegation")
        or request.headers.getlist("x-folioview-authority-delegation")
        or request.headers.getlist("idempotency-key")
    ):
        raise ContractError("malformed_request")
    return 2


@router.get("/capabilities")
def capabilities(request: Request, user: AgentsReadOwner):
    version = _invoke(lambda: _read_version(request))
    enabled = _invoke(provider_slots_enabled) and uid_allowed(user.uid)
    base = {
        "contractVersion": CONTRACT_VERSION,
        "profile": PROVIDER_CONNECTION_PROFILE,
        "enabled": enabled,
        "providers": ["muse", "chatgpt", "claude", "gemini"]
        if version == 2
        else ["muse", "chatgpt"],
        "automaticMigration": False,
    }
    if version == 2:
        from .mcp_v4_routes import mcp_v4_enabled

        base["summaryVersion"] = 2
        base["directEnrollEnabled"] = enabled
        base["mcpV4Enabled"] = _invoke(mcp_v4_enabled) and uid_allowed(user.uid)
    return base


async def _empty_read(request, *, allow_version_2=False):
    version = _invoke(
        lambda: _read_version(request) if allow_version_2 else (control_transport(request) or 1)
    )
    async with asyncio.timeout(5):
        async for chunk in request.stream():
            if chunk:
                raise HTTPException(400, {"code": "malformed_request"})
    return version


def _capability_flags(request: Request, user: object, *, version: int = 1) -> dict:
    # ?version=2 was already validated on the outer route; strip query params so
    # sibling capability helpers keep enforcing clean queries on their own endpoints.
    flags_request = Request({**request.scope, "query_string": b""}) if version == 2 else request
    return {
        "agents": agent_capabilities(flags_request, user),
        "account": account_capabilities(flags_request, user),
        "credentials": credential_capabilities(flags_request, user),
    }


@router.get("/{vault}/display")
async def display(vault: str, request: Request, user: AgentsReadOwner, service: Service):
    version = await _empty_read(request, allow_version_2=True)
    flags = _capability_flags(request, user, version=version)
    if version == 2:
        return await run_in_threadpool(_invoke, lambda: service.display_v2(user.uid, vault, flags))
    return await run_in_threadpool(_invoke, lambda: service.display(user.uid, vault, flags))


@router.get("/{vault}/summary")
async def summary(vault: str, request: Request, user: AgentsReadOwner, service: Service):
    version = await _empty_read(request, allow_version_2=True)
    if version == 2:
        result = await run_in_threadpool(_invoke, lambda: service.summary_v2(user.uid, vault))
    else:
        result = await run_in_threadpool(_invoke, lambda: service.summary(user.uid, vault))
    if type(result) is dict and "capabilities" not in result:
        result = {
            **result,
            "capabilities": {
                **_capability_flags(request, user, version=version),
                "providerSlots": {"enabled": provider_slots_enabled() and uid_allowed(user.uid)},
            },
        }
    return result


@router.get("/{vault}/chatgpt/work-events")
async def work_events(vault: str, request: Request, user: AgentsReadOwner, service: Service):
    await _empty_read(request)
    return await run_in_threadpool(_invoke, lambda: service.work_subscription(user.uid, vault))


@router.post("/{vault}/activation-contexts/query")
async def activation_contexts_batch(
    vault: str, request: Request, user: AgentsReadOwner, service: Service
):
    _invoke(lambda: control_transport(request))
    value = await body(request, {"contractVersion", "profile", "providers"}, max_bytes=4096)
    return await run_in_threadpool(
        _invoke, lambda: service.activation_contexts_batch(user.uid, vault, value)
    )


@router.get("/{vault}/{provider}")
def state(vault: str, provider: str, request: Request, user: AgentsReadOwner, service: Service):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.state(user.uid, vault, provider))


@router.get("/{vault}/{provider}/operations/{operation}")
def receipt(
    vault: str,
    provider: str,
    operation: str,
    request: Request,
    user: AgentsReadOwner,
    service: Service,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.receipt(user.uid, vault, provider, operation))


@router.post("/{vault}/{provider}/commands", status_code=201)
async def command(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: Service
):
    _invoke(lambda: control_transport(request, operation=True))

    def require_enabled():
        if not provider_slots_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")

    _invoke(require_enabled)
    value = await body(request, {"contractVersion", "command"}, max_bytes=140000)
    return await run_in_threadpool(
        _invoke,
        lambda: service.command(
            user.uid, vault, provider, value["command"], request.headers["idempotency-key"]
        ),
    )


@router.post("/{vault}/{provider}/direct-enroll", status_code=201)
async def direct_enroll(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: Service
):
    _invoke(lambda: control_transport(request, operation=True))

    def require_enabled():
        if not provider_slots_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")

    _invoke(require_enabled)
    value = await body(request, {"contractVersion", "command"}, max_bytes=180000)
    cmd = value["command"]
    catalogue = None
    if (
        isinstance(cmd, dict)
        and isinstance(cmd.get("resourceConsent"), dict)
        and "sourceStates" not in cmd["resourceConsent"]
    ):
        from .catalogue import CatalogueService, get_sources

        catalogue = CatalogueService(VaultService(get_store()), get_sources())
    return await run_in_threadpool(
        _invoke,
        lambda: service.enroll_direct_provider_slot(
            user.uid,
            vault,
            provider,
            cmd,
            request.headers["idempotency-key"],
            catalogue=catalogue,
        ),
    )


@router.put("/{vault}/{provider}/server-sealed-keys")
async def put_server_sealed_keys(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: Service
):
    _invoke(lambda: control_transport(request))

    def require_enabled():
        if not provider_slots_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")

    _invoke(require_enabled)
    value = await body(
        request,
        {"contractVersion", "envelope"},
        optional_fields=("serverWrappingKey",),
        max_bytes=32768,
    )
    return await run_in_threadpool(
        _invoke,
        lambda: service.set_server_sealed_keys(
            user.uid,
            vault,
            provider,
            value["envelope"],
            server_wrapping_key=value.get("serverWrappingKey"),
        ),
    )


@router.delete("/{vault}/{provider}/server-sealed-keys")
async def remove_server_sealed_keys(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: Service
):
    _invoke(lambda: control_transport(request))

    def require_enabled():
        if not provider_slots_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")

    _invoke(require_enabled)
    return await run_in_threadpool(
        _invoke, lambda: service.delete_server_sealed_keys(user.uid, vault, provider)
    )


@router.put("/{vault}/{provider}/route-preference")
async def put_route_preference(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: Service
):
    _invoke(lambda: control_transport(request))

    def require_enabled():
        if not provider_slots_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")

    _invoke(require_enabled)
    value = await body(request, {"contractVersion", "preferredRoute"}, max_bytes=4096)
    return await run_in_threadpool(
        _invoke,
        lambda: service.set_route_preference(user.uid, vault, provider, value["preferredRoute"]),
    )
