"""Identity, stock watchlists and manual channel follows, independent of Market."""

import os
from typing import Annotated

from fastapi import Depends

from folioview_shared.auth import CurrentUser, require_google_user, warm_firebase_app
from folioview_shared.http import create_app
from folioview_shared.warmup import make_startup_lifespan

from .channel_follows import router as channel_follows_router
from .fx_follows import router as fx_follows_router
from .permission_internal import configured_permission_callers
from .permission_internal import router as internal_permissions_router
from .private_resources.api import (
    HUB_AUTHORITY_PATH,
    configured_owner_proxy,
)
from .private_resources.api import (
    internal as private_resource_internal_router,
)
from .private_resources.api import (
    router as private_resources_router,
)
from .resource_api import V2MetadataErrors, configured_verifier
from .resource_api import internal as metadata_router
from .resource_api import public as initialization_router
from .resources import get_resource_store
from .user_permissions import (
    permissions_router,
    require_user_permission,
    user_management_router,
)
from .watchlist import router as watchlist_router
from .workspace_invitations import internal as invitation_admission_router
from .workspace_invitations import require_workspace_member
from .workspace_invitations import router as workspace_invitations_router


def _warm_store() -> bool:
    backend = (
        (os.getenv("USER_STORE_BACKEND") or os.getenv("MARKET_CACHE_BACKEND") or "").strip().lower()
    )
    if "K_SERVICE" not in os.environ and backend != "firestore":
        return False
    get_resource_store()
    return True


def _warm_callers() -> bool:
    warmed = False
    proxy_aud = os.getenv("USER_PRIVATE_OWNER_AUDIENCE", "")
    proxy_callers = os.getenv("USER_PRIVATE_OWNER_WEB_CALLER", "")
    if proxy_aud and proxy_callers:
        configured_owner_proxy(proxy_aud, proxy_callers).warm()
        warmed = True
    svc_aud = os.getenv("USER_SERVICE_AUDIENCE", "")
    issuer = os.getenv("USER_DELEGATION_ISSUER", "")
    hub_callers = os.getenv("USER_TRUSTED_HUB_CALLERS", "")
    deleg_aud = os.getenv("USER_DELEGATION_AUDIENCE", "")
    if svc_aud and deleg_aud and issuer and hub_callers:
        verifier = configured_verifier((svc_aud, deleg_aud, issuer, hub_callers))
        verifier._caller.warm()
        verifier._keys.warm()
        warmed = True
    if os.getenv("USER_PRIVATE_AUTHORITY_READS") == "true" and svc_aud and issuer and hub_callers:
        auth_verifier = configured_verifier(
            (svc_aud, svc_aud + HUB_AUTHORITY_PATH, issuer, hub_callers),
            HUB_AUTHORITY_PATH,
        )
        auth_verifier._caller.warm()
        auth_verifier._keys.warm()
        warmed = True
    portfolio_caller = os.getenv("USER_PRIVATE_PORTFOLIO_CALLER", "")
    permission_callers = os.getenv("USER_TRUSTED_PERMISSION_CALLERS", "")
    if svc_aud and (hub_callers or portfolio_caller or permission_callers):
        configured_permission_callers(
            svc_aud, hub_callers, portfolio_caller, permission_callers
        ).warm()
        warmed = True
    return warmed


app = create_app(
    "FolioView User API",
    private=True,
    methods=("GET", "PUT", "DELETE", "POST"),
    private_prefixes=("/api/", "/internal/"),
    lifespan=make_startup_lifespan(
        lambda: warm_firebase_app(),
        lambda: _warm_store(),
        lambda: _warm_callers(),
    ),
)
app.add_middleware(V2MetadataErrors)
workspace_access = [Depends(require_workspace_member)]
app.include_router(watchlist_router, dependencies=workspace_access)
app.include_router(channel_follows_router, dependencies=workspace_access)
app.include_router(fx_follows_router, dependencies=workspace_access)
app.include_router(initialization_router, dependencies=workspace_access)
app.include_router(metadata_router)
app.include_router(private_resources_router, dependencies=workspace_access)
app.include_router(private_resource_internal_router)
app.include_router(permissions_router, dependencies=workspace_access)
app.include_router(user_management_router)
app.include_router(internal_permissions_router)
app.include_router(workspace_invitations_router)
app.include_router(invitation_admission_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "user"}


@app.get(
    "/api/v1/me",
    response_model=CurrentUser,
    dependencies=[*workspace_access, Depends(require_user_permission("read", "profile"))],
)
def current_user(user: Annotated[CurrentUser, Depends(require_google_user)]) -> CurrentUser:
    return user
