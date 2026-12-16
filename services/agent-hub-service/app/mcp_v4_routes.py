"""HTTP adaptation for /oauth/v4 discovery, DCR, OAuth 2.1, and single-hop owner consent."""

import asyncio
import logging
import os
import re
import secrets
from typing import Annotated
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.concurrency import run_in_threadpool
from starlette.responses import Response

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads
from folioview_shared.http import PrivateRoute

from .agent_rollout import uid_allowed
from .api import _invoke, body
from .mcp_v4_oauth import MCP_V4_PROFILE, MCP_V4_SCOPE, McpV4OAuthService
from .native_origin import MCP_V4_FLOW, branded_native_request
from .oauth import PENDING_SECONDS, OAuthFailure
from .oauth_config import OAuthConfig, https_url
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
from .vaults import VaultService

COOKIE = "fc_mcp_v4_oauth_flow"
COOKIE_PATH = "/api/v4/mcp-authorizations"

_CORS_ALLOW_HEADERS = frozenset(
    {"authorization", "content-type", "x-folioview-contract", "idempotency-key"}
)
_CORS_ALLOW_HEADERS_VALUE = "Authorization, Content-Type, X-FolioView-Contract, Idempotency-Key"


def _v4_consent_origin() -> str | None:
    try:
        owner_url = os.getenv("HUB_AGENT_OWNER_URL", "").strip()
        if owner_url:
            parsed = https_url(owner_url)
            if parsed.query:
                return None
            return f"{parsed.scheme}://{parsed.netloc}"
        parsed = urlsplit(OAuthConfig.environment().consent_url)
        if not parsed.scheme or not parsed.netloc:
            return None
        return f"{parsed.scheme}://{parsed.netloc}"
    except (ValueError, ContractError):
        return None


def _vary_with_origin(existing_headers: list[bytes]) -> bytes:
    seen: list[str] = []
    lowered: set[str] = set()
    for raw in existing_headers:
        for part in raw.decode("latin-1").split(","):
            token = part.strip()
            if token and token.lower() not in lowered:
                seen.append(token)
                lowered.add(token.lower())
    if "origin" not in lowered:
        seen.append("Origin")
    return ", ".join(seen).encode("ascii")


class McpV4CorsMiddleware:
    """Scoped credentialed CORS handling strictly for the MCP v4 single-hop browser flow."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or MCP_V4_FLOW.fullmatch(scope["path"]) is None:
            await self.app(scope, receive, send)
            return
        headers: dict[str, list[str]] = {}
        for name, value in scope.get("headers", ()):
            headers.setdefault(name.decode("latin-1").lower(), []).append(value.decode("latin-1"))
        expected_origin = _v4_consent_origin()
        origins = headers.get("origin", [])
        origin_matches = expected_origin is not None and origins == [expected_origin]
        method = scope.get("method", "")
        if method == "OPTIONS":
            req_methods = headers.get("access-control-request-method", [])
            req_headers = [
                token.strip().lower()
                for raw in headers.get("access-control-request-headers", [])
                for token in raw.split(",")
                if token.strip()
            ]
            if (
                origin_matches
                and req_methods == ["POST"]
                and all(token in _CORS_ALLOW_HEADERS for token in req_headers)
            ):
                await Response(
                    status_code=204,
                    headers={
                        "Access-Control-Allow-Origin": expected_origin,
                        "Access-Control-Allow-Credentials": "true",
                        "Access-Control-Allow-Methods": "POST",
                        "Access-Control-Allow-Headers": _CORS_ALLOW_HEADERS_VALUE,
                        "Access-Control-Max-Age": "600",
                        "Vary": (
                            "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
                        ),
                        "Cache-Control": "no-store",
                    },
                )(scope, receive, send)
                return
            await Response(
                status_code=403,
                headers={"Cache-Control": "no-store", "Vary": "Origin"},
            )(scope, receive, send)
            return

        if method != "POST":
            await self.app(scope, receive, send)
            return

        async def send_with_cors(message):
            if message["type"] == "http.response.start":
                raw_headers = list(message.get("headers", []))
                vary_headers = [v for k, v in raw_headers if k.lower() == b"vary"]
                filtered = [
                    (k, v)
                    for k, v in raw_headers
                    if k.lower()
                    not in {
                        b"access-control-allow-origin",
                        b"access-control-allow-credentials",
                        b"vary",
                    }
                ]
                if origin_matches:
                    assert expected_origin is not None
                    filtered.append(
                        (b"access-control-allow-origin", expected_origin.encode("ascii"))
                    )
                    filtered.append((b"access-control-allow-credentials", b"true"))
                    filtered.append((b"vary", _vary_with_origin(vary_headers)))
                elif vary_headers:
                    for v in vary_headers:
                        filtered.append((b"vary", v))
                message = {**message, "headers": filtered}
            await send(message)

        await self.app(scope, receive, send_with_cors)


router = APIRouter(route_class=OAuthRoute)
owner_router = APIRouter(prefix=COOKIE_PATH, route_class=PrivateRoute)


def mcp_v4_enabled() -> bool:
    return (
        os.getenv("HUB_OAUTH_ENABLED") == "1"
        and os.getenv("HUB_PERSISTENT_TRANSPORT_ENABLED") == "1"
        and os.getenv("HUB_AGENT_OWNED_CREDENTIALS_ENABLED") == "1"
        and os.getenv("HUB_MCP_V4_DISABLED") != "1"
    )


def _mcp_v4_service(*, branded: bool | None = None) -> McpV4OAuthService:
    def configured():
        if not mcp_v4_enabled():
            raise ContractError("authorization_unavailable")
        OAuthConfig.environment()
        return McpV4OAuthService(get_store(), branded=branded)

    return _invoke(configured)


def get_mcp_v4_oauth() -> McpV4OAuthService:
    return _mcp_v4_service()


def get_branded_mcp_v4_oauth() -> McpV4OAuthService:
    return _mcp_v4_service(branded=True)


Service = Annotated[McpV4OAuthService, Depends(get_mcp_v4_oauth)]


def _v4_browser(request: Request, service: McpV4OAuthService) -> str:
    parsed = urlsplit(service.config.consent_url)
    expected_origin = f"{parsed.scheme}://{parsed.netloc}"
    if request.headers.getlist("origin") != [expected_origin]:
        raise ContractError("insufficient_scope")
    found = []
    for raw in request.headers.getlist("cookie"):
        for part in raw.split(";"):
            key, separator, value = part.strip().partition("=")
            if separator and key == COOKIE:
                if re.fullmatch(r"[A-Za-z0-9_-]{43}", value) is None:
                    raise ContractError("insufficient_scope")
                found.append(value)
    if len(found) != 1:
        raise ContractError("insufficient_scope")
    return found[0]


async def _json_register(request: Request) -> dict:
    if request.query_params or len(request.headers.getlist("content-type")) != 1:
        raise OAuthFailure("invalid_client_metadata")
    if request.headers["content-type"].split(";", 1)[0].lower() != "application/json":
        raise OAuthFailure("invalid_client_metadata")
    raw = bytearray()
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if len(chunk) > 8192 - len(raw):
                    raise OAuthFailure("invalid_client_metadata")
                raw.extend(chunk)
        value = strict_json_loads(bytes(raw), max_bytes=8192)
    except (TimeoutError, ContractError):
        raise OAuthFailure("invalid_client_metadata") from None
    if type(value) is not dict:
        raise OAuthFailure("invalid_client_metadata")
    return value


@router.get("/.well-known/oauth-authorization-server/oauth/v4")
def metadata(service: Service):
    return JSONResponse(service.metadata(), headers=PRIVATE)


@router.get("/.well-known/oauth-protected-resource/mcp/v4")
def protected_metadata(service: Service):
    return JSONResponse(service.protected_metadata(), headers=PRIVATE)


@router.post("/oauth/v4/register", status_code=201)
async def register(request: Request, service: Service):
    payload: object | None = None
    try:
        payload = await _json_register(request)
        created = await run_in_threadpool(service.register_client, payload)
        return JSONResponse(created, status_code=201, headers=PRIVATE)
    except OAuthFailure as failure:
        if isinstance(payload, dict):
            keys = ",".join(sorted(str(k) for k in list(payload)[:20]))
            method = payload.get("token_endpoint_auth_method")
            redirects = payload.get("redirect_uris")
            logging.getLogger("uvicorn.error.hub_mcp_v4_oauth").warning(
                "MCP v4 DCR rejected error=%s keys=%s authMethod=%s redirectCount=%s",
                failure.code,
                keys,
                method if isinstance(method, str) else type(method).__name__,
                len(redirects) if isinstance(redirects, list) else None,
            )
        else:
            logging.getLogger("uvicorn.error.hub_mcp_v4_oauth").warning(
                "MCP v4 DCR rejected error=%s payloadType=%s",
                failure.code,
                type(payload).__name__,
            )
        raise


@router.get("/oauth/v4/authorize")
async def authorize(request: Request, service: Service):
    try:
        values = _pairs(request.scope["query_string"], AUTHORIZE_FIELDS | {"ui_locales"})
        browser = secrets.token_urlsafe(32)
        request_id, locale = await run_in_threadpool(service.authorize, values, browser)
    except OAuthFailure as failure:
        logging.getLogger("uvicorn.error.hub_mcp_v4_oauth").warning(
            "MCP v4 authorize rejected error=%s queryKeys=%s",
            failure.code,
            ",".join(sorted(str(k) for k in request.query_params.keys())[:20]),
        )
        raise
    query = {"mcpV4Request": request_id}
    if locale is not None:
        query["locale"] = locale
    response = RedirectResponse(
        service.config.consent_url + "?" + urlencode(query),
        status_code=303,
        headers=PRIVATE,
    )
    consent_origin = (
        f"{urlsplit(service.config.consent_url).scheme}://"
        f"{urlsplit(service.config.consent_url).netloc}"
    )
    issuer_origin = (
        f"{urlsplit(service.config.issuer).scheme}://{urlsplit(service.config.issuer).netloc}"
    )
    cross_origin = consent_origin != issuer_origin
    response.set_cookie(
        COOKIE,
        browser,
        max_age=PENDING_SECONDS,
        httponly=True,
        secure=True,
        samesite="none" if cross_origin else "lax",
        path=COOKIE_PATH,
    )
    return response


def _log_v4_token_rejection(code, has_resource):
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
    logging.getLogger("uvicorn.error.hub_mcp_v4_oauth").warning(
        "MCP v4 OAuth token rejected issuer=%s reason=%s resource=%s", issuer, reason, resource
    )


@router.post("/oauth/v4/token")
async def token(request: Request, service: Service):
    return await _protocol(
        request,
        service,
        "token",
        TOKEN_FIELDS | {"client_secret"},
        on_rejection=_log_v4_token_rejection,
    )


@router.post("/oauth/v4/revoke")
async def revoke(request: Request, service: Service):
    return await _protocol(request, service, "revoke", REVOKE_FIELDS | {"client_secret"})


@owner_router.get("/capabilities")
def capabilities(request: Request, user: AgentsReadOwner):
    _invoke(lambda: control_transport(request))

    def configured():
        if not mcp_v4_enabled() or not uid_allowed(user.uid):
            return False
        OAuthConfig.environment()
        return True

    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": MCP_V4_PROFILE,
        "enabled": _invoke(configured),
        "scope": MCP_V4_SCOPE,
    }


@owner_router.post("/{request_id}/pending")
async def pending(request_id: str, request: Request, user: AgentsReadOwner, service: Service):
    _invoke(lambda: control_transport(request))
    browser = _invoke(lambda: _v4_browser(request, service))
    await body(request, {"contractVersion"}, max_bytes=4096)
    return await run_in_threadpool(_invoke, lambda: service.pending(user.uid, request_id, browser))


@owner_router.post("/{request_id}/complete")
async def complete(request_id: str, request: Request, user: AgentsWriteOwner, service: Service):
    _invoke(lambda: control_transport(request, operation=True))
    browser = _invoke(lambda: _v4_browser(request, service))
    value = await body(request, {"contractVersion", "payload"}, max_bytes=204800)
    payload = value["payload"]
    catalogue = None
    if (
        isinstance(payload, dict)
        and isinstance(payload.get("resourceConsent"), dict)
        and "sourceStates" not in payload["resourceConsent"]
    ):
        from .catalogue import CatalogueService, get_sources

        catalogue = CatalogueService(VaultService(get_store()), get_sources())
    result = await run_in_threadpool(
        _invoke,
        lambda: service.complete(
            user.uid,
            request_id,
            browser,
            payload,
            request.headers["idempotency-key"],
            catalogue=catalogue,
        ),
    )
    response = JSONResponse(result, headers=PRIVATE)
    consent_origin = (
        f"{urlsplit(service.config.consent_url).scheme}://"
        f"{urlsplit(service.config.consent_url).netloc}"
    )
    issuer_origin = (
        f"{urlsplit(service.config.issuer).scheme}://{urlsplit(service.config.issuer).netloc}"
    )
    response.delete_cookie(
        COOKIE,
        path=COOKIE_PATH,
        secure=True,
        samesite="none" if consent_origin != issuer_origin else "lax",
    )
    return response
