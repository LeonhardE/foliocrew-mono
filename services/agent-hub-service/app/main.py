"""Opaque owner vault archives and bounded public authority; agent workflows stay closed."""

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI

from folioview_shared.http import create_app
from folioview_shared.warmup import run_startup_warmup

from .account_assets import router as account_assets_router
from .agent_client_assets import router as agent_client_router
from .agent_credential_routes import router as agent_credential_router
from .api import internal_router, owner_router, public_router
from .byok_routes import provider_byok_router, task_byok_router
from .catalogue import close_shared_clients
from .catalogue import router as catalogue_router
from .errors import HubErrors
from .mcp_v4_routes import McpV4CorsMiddleware, get_branded_mcp_v4_oauth
from .mcp_v4_routes import owner_router as mcp_v4_owner_router
from .mcp_v4_routes import router as mcp_v4_router
from .mcp_v4_server import install_mcp_v4
from .native_mcp import install_native_mcp
from .native_origin import AgentEdgeIngress
from .native_transport_routes import connections_router as native_connections_router
from .native_transport_routes import get_branded_native_transport
from .native_transport_routes import owner_router as native_transport_owner_router
from .native_transport_routes import router as native_transport_router
from .permissions import clear_permission_client_cache
from .persistent_execution_routes import router as persistent_execution_router
from .persistent_plan_routes import agent_router as persistent_plan_agent_router
from .persistent_plan_routes import owner_router as persistent_plan_owner_router
from .persistent_publication_routes import router as persistent_publication_router
from .persistent_result_routes import agent_router as persistent_result_agent_router
from .persistent_result_routes import owner_router as persistent_result_owner_router
from .persistent_routes import router as persistent_owner_router
from .private_display_name_routes import router as private_display_name_router
from .provider_connection_routes import router as provider_connection_router
from .resource_display import router as resource_display_router
from .signing import get_signer
from .store import get_store
from .task_center_routes import agent_router as task_center_agent_router
from .task_center_routes import owner_router as task_center_owner_router
from .task_overview import router as task_overview_router
from .tasks import router as tasks_router
from .user_vault_authority import close_shared_async_clients


def _warm_firebase() -> bool:
    if not os.getenv("FIREBASE_PROJECT_ID", "").strip():
        return False
    from folioview_shared.auth import warm_firebase_app

    return warm_firebase_app()


def _warm_store() -> bool:
    backend = os.getenv("AGENT_HUB_STORE_BACKEND", "").strip().lower()
    if "K_SERVICE" not in os.environ and backend != "firestore":
        return False
    get_store()
    return True


def _warm_signer() -> bool:
    if not os.getenv("HUB_KMS_SIGNING_KEY_VERSION", "").strip():
        return False
    return get_signer().warm()


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    await asyncio.to_thread(
        run_startup_warmup,
        lambda: _warm_firebase(),
        lambda: _warm_store(),
        lambda: _warm_signer(),
    )
    try:
        yield
    finally:
        close_shared_clients()
        clear_permission_client_cache()
        await close_shared_async_clients()


app = create_app(
    "Foliocrew Agent Hub API",
    private=True,
    methods=("GET", "POST", "PUT", "PATCH", "DELETE"),
    description="Passkey-sealed owner archive and signed public directory. No content decryption.",
    private_prefixes=(
        "/api",
        "/internal",
        "/mcp",
        "/oauth",
        "/.well-known",
        "/connectors",
        "/agent",
    ),
    lifespan=_lifespan,
)
app.include_router(owner_router)
app.include_router(internal_router)
app.include_router(public_router)
app.include_router(catalogue_router)
app.include_router(resource_display_router)
app.include_router(tasks_router)
app.include_router(persistent_owner_router)
app.include_router(agent_credential_router)
app.include_router(provider_byok_router)
app.include_router(provider_connection_router)
app.include_router(private_display_name_router)
app.include_router(task_byok_router)
app.include_router(task_center_owner_router)
app.include_router(task_overview_router)
app.include_router(task_center_agent_router)
app.include_router(agent_client_router)
app.include_router(account_assets_router)
app.include_router(persistent_publication_router)
app.include_router(persistent_execution_router)
app.include_router(persistent_plan_agent_router)
app.include_router(persistent_plan_owner_router)
app.include_router(persistent_result_agent_router)
app.include_router(persistent_result_owner_router)
app.include_router(native_transport_router)
app.include_router(native_transport_owner_router)
app.include_router(native_connections_router)
app.include_router(mcp_v4_router)
app.include_router(mcp_v4_owner_router)
app.add_middleware(HubErrors)
app.add_middleware(McpV4CorsMiddleware)
app.add_middleware(AgentEdgeIngress)
install_native_mcp(app, branded_factory=get_branded_native_transport)
install_mcp_v4(app, branded_factory=get_branded_mcp_v4_oauth)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "agent-hub"}
