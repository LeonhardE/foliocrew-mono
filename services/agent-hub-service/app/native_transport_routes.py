"""Separate native account OAuth and same-origin, cookie-bound owner consent."""

import logging
import os
import re
import secrets
from typing import Annotated
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.http import PrivateRoute

from .agent_rollout import uid_allowed
from .api import _invoke, body
from .native_origin import branded_native_request, native_oauth_configuration
from .native_transport import PROFILE, SCOPE, NativeTransportService
from .oauth import PENDING_SECONDS
from .oauth_config import OAuthConfig
from .oauth_routes import (
    AUTHORIZE_FIELDS,
    PRIVATE,
    REVOKE_FIELDS,
    TOKEN_FIELDS,
    OAuthRoute,
    _pairs,
    _protocol,
)
from .permissions import AgentsReadOwner, AgentsWriteOwner
from .persistent_routes import control_transport
from .store import get_store

COOKIE = "fv_native_oauth_flow"
SCOPED_COOKIE = "fc_native_oauth_flow"
COOKIE_PATH = "/api/v2/persistent-account-authorizations"
router = APIRouter(route_class=OAuthRoute)
owner_router = APIRouter(prefix=COOKIE_PATH, route_class=PrivateRoute)


def _native_transport(*, branded=None):
    def configured():
        if os.getenv("HUB_PERSISTENT_TRANSPORT_ENABLED") != "1":
            raise ContractError("authorization_unavailable")
        config, primary_issuer = native_oauth_configuration(branded=branded)
        return NativeTransportService(get_store(), config, primary_issuer=primary_issuer)

    return _invoke(configured)


def get_native_transport():
    return _native_transport()


def get_branded_native_transport():
    return _native_transport(branded=True)


Service = Annotated[NativeTransportService, Depends(get_native_transport)]


def native_browser(request, service):
    parsed = urlsplit(service.config.consent_url)
    if request.headers.getlist("origin") != [f"{parsed.scheme}://{parsed.netloc}"]:
        raise ContractError("insufficient_scope")
    found = {}
    for raw in request.headers.getlist("cookie"):
        for part in raw.split(";"):
            key, separator, value = part.strip().partition("=")
            if separator and key in (COOKIE, SCOPED_COOKIE):
                if key in found or re.fullmatch(r"[A-Za-z0-9_-]{43}", value) is None:
                    raise ContractError("insufficient_scope")
                found[key] = value
    if not found:
        raise ContractError("insufficient_scope")
    # A scoped flow may overlap an existing legacy window in the same browser.
    return found.get(SCOPED_COOKIE) or found[COOKIE]


@router.get("/.well-known/oauth-authorization-server/oauth/persistent")
def metadata(service: Service):
    return JSONResponse(service.metadata(), headers=PRIVATE)


@router.get("/.well-known/oauth-protected-resource/mcp/v3")
def protected_metadata(service: Service):
    return JSONResponse(service.protected_metadata(), headers=PRIVATE)


@router.get("/oauth/persistent/authorize")
async def authorize(request: Request, service: Service):
    values = _pairs(request.scope["query_string"], AUTHORIZE_FIELDS | {"ui_locales"})
    browser = secrets.token_urlsafe(32)
    ident = await run_in_threadpool(service.authorize, values, browser)
    response = RedirectResponse(
        service.config.consent_url + "?" + urlencode({"request": ident}),
        status_code=303,
        headers=PRIVATE,
    )
    scoped = os.getenv("HUB_NATIVE_SCOPED_CONSENT_COOKIES_ENABLED") == "1"
    response.set_cookie(
        SCOPED_COOKIE if scoped else COOKIE,
        browser,
        max_age=PENDING_SECONDS,
        httponly=True,
        secure=True,
        samesite="lax",
        path=COOKIE_PATH + "/" + ident if scoped else COOKIE_PATH,
    )
    return response


def _log_token_rejection(code, has_resource):
    allowed = {
        "invalid_target",
        "invalid_grant",
        "invalid_client",
        "invalid_request",
        "invalid_scope",
        "unauthorized_client",
        "unsupported_grant_type",
        "temporarily_unavailable",
    }
    reason = code if isinstance(code, str) and code in allowed else "other"
    resource = {None: "unparsed", True: "present", False: "omitted"}[has_resource]
    issuer = "branded" if branded_native_request() else "primary"
    logging.getLogger("uvicorn.error.hub_native_oauth").warning(
        "Native OAuth token rejected issuer=%s reason=%s resource=%s", issuer, reason, resource
    )


@router.post("/oauth/persistent/token")
async def token(request: Request, service: Service):
    return await _protocol(
        request,
        service,
        "token",
        TOKEN_FIELDS,
        on_rejection=_log_token_rejection,
    )


@router.post("/oauth/persistent/revoke")
async def revoke(request: Request, service: Service):
    return await _protocol(request, service, "revoke", REVOKE_FIELDS)


@owner_router.get("/capabilities")
def capabilities(request: Request, user: AgentsReadOwner):
    _invoke(lambda: control_transport(request))

    def configured():
        if (
            os.getenv("HUB_PERSISTENT_TRANSPORT_ENABLED") != "1"
            or os.getenv("HUB_AGENT_OWNED_CREDENTIALS_ENABLED") != "1"
            or not uid_allowed(user.uid)
        ):
            return False
        OAuthConfig.environment()
        return True

    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": PROFILE,
        "accountLinkEnabled": _invoke(configured),
        "scope": SCOPE,
        "runtimeReady": False,
    }


@owner_router.post("/{request_id}/pending")
async def browser_pending(
    request_id: str, request: Request, user: AgentsReadOwner, service: Service
):
    # The browser sends Origin on this closed POST, bound to the Owner and cookie.
    _invoke(lambda: control_transport(request))
    cookie = _invoke(lambda: native_browser(request, service))
    await body(request, {"contractVersion"}, max_bytes=4096)
    return await run_in_threadpool(_invoke, lambda: service.pending(user.uid, request_id, cookie))


@owner_router.post("/{request_id}/approvals")
async def approve(request_id: str, request: Request, user: AgentsWriteOwner, service: Service):
    _invoke(lambda: control_transport(request))
    cookie = _invoke(lambda: native_browser(request, service))
    value = await body(request, {"contractVersion", "vaultId"}, max_bytes=4096)
    callback = await run_in_threadpool(
        _invoke, lambda: service.approve(user.uid, request_id, cookie, value["vaultId"])
    )
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": PROFILE,
        "redirectTo": callback,
    }


def get_native_connections():
    from .native_transport import NativeConnectionOwnerService

    return NativeConnectionOwnerService(get_store())


Connections = Annotated[object, Depends(get_native_connections)]
connections_router = APIRouter(prefix="/api/v2/persistent-connections", route_class=PrivateRoute)


@connections_router.get("")
def connections(request: Request, user: AgentsReadOwner, service: Connections):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.native_connections(user.uid))


@connections_router.post("/{connection_id}/revocations")
async def disconnect(
    connection_id: str, request: Request, user: AgentsWriteOwner, service: Connections
):
    _invoke(lambda: control_transport(request))
    await body(request, {"contractVersion"}, max_bytes=4096)
    return await run_in_threadpool(
        _invoke, lambda: service.native_disconnect(user.uid, connection_id)
    )
