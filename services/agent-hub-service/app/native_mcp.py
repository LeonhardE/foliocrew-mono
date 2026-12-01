"""Bootstrap-only MCP v3; financial APIs remain current Agent PoP endpoints."""

import asyncio
import json
import logging
import os
from contextlib import AsyncExitStack, asynccontextmanager
from urllib.parse import urlsplit

from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from folioview_shared.encrypted.constants import (
    MAX_HTTP_WRITE_BYTES,
    MAX_READ_BYTES,
)
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads

from . import work_events
from .mcp_transport import failure, protocol_response
from .native_origin import TRIAL_QUERY, branded_native_request
from .native_subscription_trial import (
    OBSERVATION,
    VERSIONS,
    SubscriptionTrial,
    known,
    observe_principal,
)
from .native_transport import SCOPE
from .native_transport_routes import get_native_transport as get_native_service

BODY_READ_TIMEOUT_SECONDS = 5


def enabled():
    return all(
        os.getenv(flag) == "1"
        for flag in (
            "HUB_PERSISTENT_TRANSPORT_ENABLED",
            "HUB_PERSISTENT_MCP_ENABLED",
            "HUB_AGENT_OWNED_CREDENTIALS_ENABLED",
        )
    )


def create_native_server(oauth):
    from mcp.server import MCPServer
    from mcp.server.auth.middleware.auth_context import get_access_token
    from mcp.server.auth.provider import AccessToken
    from mcp.server.auth.settings import AuthSettings
    from mcp.server.transport_security import TransportSecuritySettings
    from mcp_types import CallToolResult, TextContent, Tool, ToolAnnotations

    from .helper_assets import _owner_origins
    from .native_credentials import CONNECTION_INSTRUCTIONS, NativeCredentialService

    if not enabled():
        raise ContractError("authorization_unavailable")
    owner_url = os.getenv("HUB_AGENT_OWNER_URL", "")
    if urlsplit(owner_url).scheme + "://" + urlsplit(owner_url).netloc not in _owner_origins():
        raise ContractError("authorization_unavailable")
    domain = NativeCredentialService(oauth, owner_url=owner_url)

    class Verifier:
        async def verify_token(self, token):
            try:
                p = await run_in_threadpool(oauth.authenticate, token)
                observe_principal(p.connection_id)
                discovery = work_events.DISCOVERY.get()
                if discovery is not None:
                    discovery["enabled"] = work_events.enabled_for(oauth, p.client_id)
                return AccessToken(
                    token=token,
                    client_id=p.client_id,
                    scopes=[SCOPE],
                    expires_at=p.expires_at,
                    resource=oauth.config.resource,
                    subject=p.connection_id + ":" + p.authorization_id,
                    claims={"iss": oauth.config.issuer},
                )
            except Exception:
                return None

    class NativeServer(MCPServer):
        async def list_tools(self):
            return [
                Tool(
                    name=name,
                    description=description,
                    input_schema=schema,
                    annotations=ToolAnnotations(
                        read_only_hint=name in {"agent_connection", "agent_activation"},
                        destructive_hint=False,
                        idempotent_hint=name != "prepare_agent_authorization",
                        open_world_hint=False,
                    ),
                )
                for name, description, schema in [
                    (
                        "agent_connection",
                        (
                            "Inspect this preregistered Agent connection. Credentials live "
                            "in the Agent "
                            "private directory. Missing/expired/rejected credentials "
                            "require user "
                            "reauthorization; never recreate them silently. OAuth grants no "
                            "financial access."
                        ),
                        {"type": "object", "properties": {}, "additionalProperties": False},
                    ),
                    (
                        "prepare_agent_authorization",
                        (
                            "Only for explicit connection or reauthorization: create a "
                            "10-minute pairing "
                            "intent. Run the reviewed local credential helper, submit only "
                            "its encrypted "
                            "public offer, then show the user its authorization link. "
                            "Private keys stay "
                            "local. A failed setup preserves the current connection."
                        ),
                        {"type": "object", "properties": {}, "additionalProperties": False},
                    ),
                    (
                        "submit_agent_offer",
                        (
                            "Submit the reviewed local helper's opaque encrypted public-key "
                            "offer. Do not "
                            "transcribe or upload private keys. This cannot activate keys "
                            "without the Owner's "
                            "signed approval."
                        ),
                        {
                            "type": "object",
                            "properties": {
                                "setupIntentId": {"type": "string"},
                                "offer": {
                                    "type": "object",
                                    "properties": {
                                        "version": {"const": 1},
                                        "iv": {"type": "string"},
                                        "ciphertext": {"type": "string"},
                                    },
                                    "required": ["version", "iv", "ciphertext"],
                                    "additionalProperties": False,
                                },
                            },
                            "required": ["setupIntentId", "offer"],
                            "additionalProperties": False,
                        },
                    ),
                    (
                        "agent_activation",
                        (
                            "Get the opaque Owner-encrypted activation for this "
                            "connection's setup. Pass it "
                            "to the same local helper; it validates the trusted Root anchor "
                            "before activating "
                            "the locally saved keys. Never treats a platform receipt as a "
                            "native scheduled "
                            "task."
                        ),
                        {
                            "type": "object",
                            "properties": {"setupIntentId": {"type": "string"}},
                            "required": ["setupIntentId"],
                            "additionalProperties": False,
                        },
                    ),
                ]
            ]

        async def call_tool(self, name, arguments, context=None):
            try:
                auth = get_access_token()
                if auth is None:
                    raise ContractError("invalid_token")
                if name == "agent_connection" and arguments == {}:
                    value = await run_in_threadpool(domain.inspect, auth.token)
                elif name == "prepare_agent_authorization" and arguments == {}:
                    value = await run_in_threadpool(domain.prepare, auth.token)
                elif (
                    name == "submit_agent_offer"
                    and type(arguments) is dict
                    and set(arguments) == {"setupIntentId", "offer"}
                ):
                    value = await run_in_threadpool(
                        domain.offer, auth.token, arguments["setupIntentId"], arguments["offer"]
                    )
                elif (
                    name == "agent_activation"
                    and type(arguments) is dict
                    and set(arguments) == {"setupIntentId"}
                ):
                    value = await run_in_threadpool(
                        domain.activation, auth.token, arguments["setupIntentId"]
                    )
                else:
                    raise ContractError("malformed_request")
                return CallToolResult(
                    content=[TextContent(type="text", text="Runtime connection response.")],
                    structured_content=value,
                    is_error=False,
                )
            except Exception as error:
                return CallToolResult(
                    content=[TextContent(type="text", text=failure(error))], is_error=True
                )

        async def read_resource(self, uri, context=None):
            # No financial resource or bearer-returning resource templates exist.
            raise ValueError("Unsupported resource.")

    server = NativeServer(
        "Foliocrew personal Agent connection",
        instructions=CONNECTION_INSTRUCTIONS,
        token_verifier=Verifier(),
        auth=AuthSettings(
            issuer_url=oauth.config.issuer,
            resource_server_url=oauth.config.resource,
            required_scopes=[SCOPE],
            validate_token_resource=True,
        ),
        extensions=[work_events.sdk_extension(oauth)] if work_events.configured() else [],
        subscriptions=False,
        log_level="CRITICAL",
    )
    logging.getLogger("mcp").setLevel(logging.CRITICAL)
    origin = oauth.config.base.issuer
    application = server.streamable_http_app(
        streamable_http_path="/v3",
        json_response=True,
        stateless_http=True,
        max_request_body_size=MAX_HTTP_WRITE_BYTES,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=[urlsplit(origin).netloc],
            allowed_origins=[origin],
        ),
    )
    return server, application


class NativeMCPBoundary:
    def __init__(self, factory=get_native_service):
        self.factory, self.application, self.issuer = factory, None, None
        self.trial = None

    @asynccontextmanager
    async def lifespan(self):
        if not enabled():
            yield
            return
        try:
            oauth = self.factory()
            server, application = create_native_server(oauth)
        except Exception:
            # Misconfiguration cannot make health depend on Firebase/ADC.
            yield
            return
        async with AsyncExitStack() as stack:
            await stack.enter_async_context(server.session_manager.run())
            self.application, self.issuer = application, oauth.config.base.issuer
            self.trial = SubscriptionTrial.from_environment(self.issuer, oauth.store)
            if self.trial is not None:
                await stack.enter_async_context(self.trial.lifespan())
            try:
                yield
            finally:
                self.application, self.issuer, self.trial = None, None, None

    async def __call__(self, scope, receive, send):
        async def reject(code, status):
            headers = {"Cache-Control": "no-store"}
            if status == 401 and self.issuer:
                headers["WWW-Authenticate"] = (
                    'Bearer resource_metadata="'
                    + self.issuer
                    + '/.well-known/oauth-protected-resource/mcp/v3"'
                )
            await JSONResponse({"error": code}, status_code=status, headers=headers)(
                scope, receive, send
            )

        if scope["type"] != "http":
            return
        # Mounted SDK metadata aliases and old transports are intentionally absent.
        if scope["path"] != "/mcp/v3":
            await reject("not_found", 404)
            return
        if not enabled() or self.application is None:
            await reject("authorization_unavailable", 503)
            return
        headers = {}
        for name, value in scope["headers"]:
            headers.setdefault(name.lower(), []).append(value.decode("latin-1"))
        host = urlsplit(self.issuer).netloc
        if headers.get(b"host") != [host] or (
            b"origin" in headers and headers[b"origin"] != [self.issuer]
        ):
            await reject("invalid_origin", 403)
            return
        query = scope.get("query_string", b"")
        trial = self.trial if query == TRIAL_QUERY and branded_native_request() else None
        if (query and trial is None) or any(
            h in headers for h in (b"x-folioview-delegation", b"x-serverless-authorization")
        ):
            await reject("malformed_request", 400)
            return
        auth = headers.get(b"authorization", [])
        if trial is not None and (len(auth) != 1 or not trial.accepts(auth[0])):
            await reject("invalid_trial", 403)
            return
        if len(auth) != 1 or not auth[0].startswith("Bearer ") or auth[0].count(" ") != 1:
            await reject("invalid_token", 401)
            return
        if trial is not None and scope["method"] in {"GET", "DELETE"}:
            await trial.legacy_transport(scope, receive, send)
            return
        # The ordinary bootstrap has no SSE listener or DELETE session.
        if scope["method"] != "POST":
            await reject("method_not_allowed", 405)
            return
        if headers.get(b"content-type") not in (
            ["application/json"],
            ["application/json; charset=utf-8"],
        ):
            await reject("malformed_request", 415)
            return
        if b"content-encoding" in headers or len(headers.get(b"content-length", [])) > 1:
            await reject("malformed_request", 400)
            return
        body = bytearray()
        try:
            async with asyncio.timeout(BODY_READ_TIMEOUT_SECONDS):
                while True:
                    message = await receive()
                    if message["type"] != "http.request":
                        return
                    chunk = message.get("body", b"")
                    if len(chunk) > MAX_HTTP_WRITE_BYTES - len(body):
                        raise ContractError("payload_too_large")
                    body.extend(chunk)
                    if not message.get("more_body", False):
                        break
        except TimeoutError:
            await reject("malformed_request", 400)
            return
        except ContractError:
            await reject("payload_too_large", 413)
            return
        declared = headers.get(b"content-length")
        if declared is not None and (
            len(declared[0]) > 8
            or not declared[0].isascii()
            or not declared[0].isdigit()
            or int(declared[0]) != len(body)
        ):
            await reject("malformed_request", 400)
            return
        try:
            payload = strict_json_loads(bytes(body), max_bytes=MAX_HTTP_WRITE_BYTES)
        except ContractError:
            await reject("malformed_request", 400)
            return
        delivered = False

        async def replay():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            return await receive()

        child = {**scope, "root_path": scope.get("root_path", "") + "/mcp"}
        if trial is not None:
            await trial.serve(child, replay, send, payload)
            return

        response_start, response_body, overflow = None, bytearray(), False

        async def no_store(message):
            nonlocal response_start, overflow
            if message["type"] == "http.response.start":
                message["headers"] = [
                    (k, v) for k, v in message.get("headers", []) if k.lower() != b"cache-control"
                ] + [(b"cache-control", b"no-store")]
                response_start = message
            elif message["type"] == "http.response.body":
                if not overflow:
                    response_body.extend(message.get("body", b""))
                    if len(response_body) > MAX_READ_BYTES:
                        overflow = True
                        response_body.clear()
                if not message.get("more_body", False):
                    if overflow:
                        # Bound the ACTUAL MCP wrapper, including echoed IDs and
                        # JSON escaped resource text. Never send a partial packet.
                        await reject("payload_too_large", 413)
                    else:
                        try:
                            outgoing = protocol_response(response_body)
                            discovery = work_events.DISCOVERY.get()
                            if discovery and discovery.get("enabled") and outgoing:
                                message = json.loads(outgoing)
                                caps = message.get("result", {}).get("capabilities")
                                if isinstance(caps, dict):
                                    caps["events"] = {}
                                    outgoing = json.dumps(message, separators=(",", ":")).encode()
                        except ContractError:
                            await reject("authorization_unavailable", 503)
                            return
                        response_start["headers"] = [
                            (k, v)
                            for k, v in response_start["headers"]
                            if k.lower() != b"content-length"
                        ] + [(b"content-length", str(len(outgoing)).encode())]
                        await send(response_start)
                        await send({"type": "http.response.body", "body": outgoing})

        if (
            work_events.configured()
            and isinstance(payload, dict)
            and payload.get("method") in {"initialize", "server/discover"}
        ):
            tag = work_events.DISCOVERY.set({})
            try:
                await self.application(child, replay, no_store)
            finally:
                work_events.DISCOVERY.reset(tag)
            return

        if self.trial is not None and self.trial.active() and self.trial.observed:
            method, version = self.trial.metadata(scope, payload)
            entry = {"expected": self.trial.observed, "matched": False}
            tag = OBSERVATION.set(entry)
            try:
                await self.application(child, replay, no_store)
                if entry["matched"]:
                    selected = "other"
                    if method == "initialize" and response_body and not overflow:
                        try:
                            response = strict_json_loads(
                                bytes(response_body), max_bytes=MAX_READ_BYTES
                            )
                            result = response.get("result") if isinstance(response, dict) else None
                            if isinstance(result, dict):
                                selected = known(result.get("protocolVersion"), VERSIONS)
                        except ContractError:
                            pass
                    logging.getLogger("uvicorn.error.hub_subscription_trial").info(
                        "Native trial observation method=%s requested=%s negotiated=%s status=%s",
                        method,
                        version,
                        selected,
                        response_start["status"] if response_start else 0,
                    )
            finally:
                OBSERVATION.reset(tag)
        else:
            await self.application(child, replay, no_store)


def install_native_mcp(app, *, factory=get_native_service, branded_factory=None):
    boundary = NativeMCPBoundary(factory)
    branded = NativeMCPBoundary(branded_factory) if branded_factory is not None else None
    previous = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(host):
        async with previous(host), boundary.lifespan():
            if branded is None:
                yield
            else:
                async with branded.lifespan():
                    yield

    class Dispatch:
        async def __call__(self, scope, receive, send):
            selected = branded if branded_native_request() else boundary
            await selected(scope, receive, send)

    app.router.lifespan_context = lifespan
    app.add_route(
        "/mcp/v3",
        Dispatch() if branded is not None else boundary,
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
        include_in_schema=False,
    )
    return boundary
