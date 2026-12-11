"""Compact 8-tool /mcp/v4 Streamable HTTP boundary over K_token-bound OAuth 2.1."""

import asyncio
import json
import logging
from contextlib import AsyncExitStack, asynccontextmanager
from urllib.parse import urlsplit

from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from folioview_shared.encrypted.constants import MAX_HTTP_WRITE_BYTES, MAX_READ_BYTES
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads

from . import mcp_v4_routes, work_events
from .mcp_transport import failure, protocol_response
from .mcp_v4_oauth import MCP_V4_SCOPE
from .mcp_v4_orchestration import McpV4Service
from .native_origin import branded_native_request

BODY_READ_TIMEOUT_SECONDS = 5
SERVER_INSTRUCTIONS = (
    "Foliocrew /mcp/v4 server. To run due tasks (for prompts like 'Run my due Foliocrew tasks', "
    "'运行我的 Foliocrew 待办', or '執行我的 Foliocrew 待辦'), call list_due_runs, begin_task_run, "
    "read_task_inputs, then submit_task_report on the same runId. Orchestration tools require "
    "task_orchestrate; surface needs_owner_consent approvalUrl and conversational_pickup waiting "
    "status verbatim without claiming background wake succeeded unless wakeStatus is dispatched."
)

TOOL_SPECS = (
    (
        "list_due_runs",
        "List pending manual or due scheduled runs (supports zh/zh-Hant/en pickup phrases).",
        {"type": "object", "properties": {}, "additionalProperties": False},
        True,
        True,
    ),
    (
        "begin_task_run",
        "Idempotently claim a due manual or scheduled run and advance it to running.",
        {
            "type": "object",
            "properties": {
                "taskId": {"type": "string"},
                "triggerId": {"type": "string"},
                "kind": {"type": "string", "enum": ["manual", "scheduled"]},
            },
            "required": ["taskId", "triggerId", "kind"],
            "additionalProperties": False,
        },
        False,
        True,
    ),
    (
        "read_task_inputs",
        "Decrypt task instructions and authorized holdings/watchlist/YouTube inputs in RAM.",
        {
            "type": "object",
            "properties": {"runId": {"type": "string"}},
            "required": ["runId"],
            "additionalProperties": False,
        },
        True,
        True,
    ),
    (
        "submit_task_report",
        "Encrypt and submit a Markdown report (HTTPS links only) directly to Owner keys on runId.",
        {
            "type": "object",
            "properties": {
                "runId": {"type": "string"},
                "title": {"type": "string"},
                "markdown": {"type": "string"},
                "summary": {"type": "string"},
                "citations": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": {"type": "string"},
                            "url": {"type": "string"},
                        },
                        "required": ["url"],
                    },
                },
                "limitations": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["runId", "title", "markdown"],
            "additionalProperties": False,
        },
        False,
        True,
    ),
    (
        "get_workspace_context",
        "List 4 providers (dispatchMode, tracks, availableModels, Gemini trial) and resources.",
        {"type": "object", "properties": {}, "additionalProperties": False},
        True,
        True,
    ),
    (
        "list_tasks",
        "List active tasks, schedules, assigned executors (route/modelId), and consent blocks.",
        {"type": "object", "properties": {}, "additionalProperties": False},
        True,
        True,
    ),
    (
        "save_task",
        "Create, update, or 30-day trash a task (blocks unconsented holdings).",
        {
            "type": "object",
            "properties": {
                "taskId": {"type": "string"},
                "action": {"type": "string", "enum": ["upsert", "trash"]},
                "name": {"type": "string"},
                "instructions": {"type": "string"},
                "template": {"type": "string", "enum": ["brief", "custom"]},
                "language": {"type": "string", "enum": ["en", "zh", "zh-Hant"]},
                "schedule": {"type": ["object", "null"]},
                "resourceBindings": {"type": "array", "items": {"type": "object"}},
                "executors": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "provider": {
                                "type": "string",
                                "enum": ["claude", "gemini", "chatgpt", "muse"],
                            },
                            "executionRoute": {
                                "type": "string",
                                "enum": ["mcp", "api_key", "platform_trial"],
                            },
                            "modelId": {"type": "string"},
                        },
                        "required": ["provider"],
                    },
                },
            },
            "additionalProperties": False,
        },
        False,
        False,
    ),
    (
        "trigger_task_run",
        "Trigger a task run across executors with optional routeOverrides/modelOverrides.",
        {
            "type": "object",
            "properties": {
                "taskId": {"type": "string"},
                "providers": {"type": "array", "items": {"type": "string"}},
                "routeOverrides": {"type": "object"},
                "modelOverrides": {"type": "object"},
            },
            "required": ["taskId"],
            "additionalProperties": False,
        },
        False,
        False,
    ),
)


def serialized_tool_catalog() -> list[dict]:
    return [
        {"name": name, "description": desc, "inputSchema": schema}
        for name, desc, schema, _, _ in TOOL_SPECS
    ]


def create_mcp_v4_server(oauth, *, catalogue_factory=None):
    from mcp.server import MCPServer
    from mcp.server.auth.middleware.auth_context import get_access_token
    from mcp.server.auth.provider import AccessToken
    from mcp.server.auth.settings import AuthSettings
    from mcp.server.transport_security import TransportSecuritySettings
    from mcp_types import CallToolResult, TextContent, Tool, ToolAnnotations

    if not mcp_v4_routes.mcp_v4_enabled():
        raise ContractError("authorization_unavailable")

    service = McpV4Service(oauth, catalogue_factory=catalogue_factory)

    class Verifier:
        async def verify_token(self, token):
            try:
                p = await run_in_threadpool(oauth.authenticate, token)
                discovery = work_events.DISCOVERY.get()
                if discovery is not None:
                    discovery["enabled"] = work_events.enabled_for(oauth, p.client_id)
                return AccessToken(
                    token=token,
                    client_id=p.client_id,
                    scopes=[MCP_V4_SCOPE],
                    expires_at=p.expires_at,
                    resource=oauth.config.resource,
                    subject=f"{p.connection_id}:{p.authorization_id}",
                    claims={"iss": oauth.config.issuer, "provider": p.provider},
                )
            except Exception:
                return None

    class McpV4Server(MCPServer):
        async def list_tools(self):
            return [
                Tool(
                    name=name,
                    description=description,
                    input_schema=schema,
                    annotations=ToolAnnotations(
                        read_only_hint=read_only,
                        destructive_hint=False,
                        idempotent_hint=idempotent,
                        open_world_hint=False,
                    ),
                )
                for name, description, schema, read_only, idempotent in TOOL_SPECS
            ]

        async def call_tool(self, name, arguments, context=None):
            try:
                auth = get_access_token()
                if auth is None:
                    raise ContractError("invalid_token")
                args = {} if arguments is None else arguments
                if type(args) is not dict:
                    raise ContractError("malformed_request")
                if name == "list_due_runs" and args == {}:
                    value = await run_in_threadpool(service.list_due_runs, auth.token)
                elif name == "begin_task_run" and set(args) == {"taskId", "triggerId", "kind"}:
                    value = await run_in_threadpool(
                        service.begin_task_run,
                        auth.token,
                        args["taskId"],
                        args["triggerId"],
                        args["kind"],
                    )
                elif name == "read_task_inputs" and set(args) == {"runId"}:
                    value = await run_in_threadpool(
                        service.read_task_inputs, auth.token, args["runId"]
                    )
                elif name == "submit_task_report" and {"runId", "title", "markdown"} <= set(args):
                    if set(args) - {
                        "runId",
                        "title",
                        "markdown",
                        "summary",
                        "citations",
                        "limitations",
                    }:
                        raise ContractError("malformed_request")
                    value = await run_in_threadpool(
                        lambda: service.submit_task_report(
                            auth.token,
                            args["runId"],
                            title=args["title"],
                            markdown=args["markdown"],
                            summary=args.get("summary"),
                            citations=args.get("citations"),
                            limitations=args.get("limitations"),
                        )
                    )
                elif name == "get_workspace_context" and args == {}:
                    value = await run_in_threadpool(service.get_workspace_context, auth.token)
                elif name == "list_tasks" and args == {}:
                    value = await run_in_threadpool(service.list_tasks, auth.token)
                elif name == "save_task":
                    allowed = {
                        "taskId",
                        "action",
                        "name",
                        "instructions",
                        "template",
                        "language",
                        "schedule",
                        "resourceBindings",
                        "executors",
                    }
                    if set(args) - allowed:
                        raise ContractError("malformed_request")
                    value = await run_in_threadpool(service.save_task, auth.token, args)
                elif name == "trigger_task_run" and "taskId" in args:
                    if set(args) - {"taskId", "providers", "routeOverrides", "modelOverrides"}:
                        raise ContractError("malformed_request")
                    value = await run_in_threadpool(service.trigger_task_run, auth.token, args)
                else:
                    raise ContractError("malformed_request")
                return CallToolResult(
                    content=[
                        TextContent(type="text", text=json.dumps(value, separators=(",", ":")))
                    ],
                    structured_content=value,
                    is_error=False,
                )
            except Exception as error:
                return CallToolResult(
                    content=[TextContent(type="text", text=failure(error))], is_error=True
                )

        async def read_resource(self, uri, context=None):
            raise ValueError("Unsupported resource.")

    server = McpV4Server(
        "Foliocrew Multi-Agent MCP v4",
        instructions=SERVER_INSTRUCTIONS,
        token_verifier=Verifier(),
        auth=AuthSettings(
            issuer_url=oauth.config.issuer,
            resource_server_url=oauth.config.resource,
            required_scopes=[MCP_V4_SCOPE],
            validate_token_resource=True,
        ),
        extensions=[work_events.sdk_extension(oauth, definition=work_events.DEFINITION_V4)]
        if work_events.configured()
        else [],
        subscriptions=False,
        log_level="CRITICAL",
    )
    logging.getLogger("mcp").setLevel(logging.CRITICAL)
    origin = oauth.config.base_origin
    application = server.streamable_http_app(
        streamable_http_path="/v4",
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


class McpV4Boundary:
    """Closed Streamable HTTP boundary for /mcp/v4 enforcing host, Bearer, and byte limits."""

    def __init__(self, factory=mcp_v4_routes.get_mcp_v4_oauth, *, catalogue_factory=None):
        self.factory = factory
        self.catalogue_factory = catalogue_factory
        self.application = None
        self.issuer_origin = None

    @asynccontextmanager
    async def lifespan(self):
        if not mcp_v4_routes.mcp_v4_enabled():
            yield
            return
        try:
            oauth = self.factory()
            server, application = create_mcp_v4_server(
                oauth, catalogue_factory=self.catalogue_factory
            )
        except Exception:
            yield
            return
        async with AsyncExitStack() as stack:
            await stack.enter_async_context(server.session_manager.run())
            self.application = application
            self.issuer_origin = oauth.config.base_origin
            try:
                yield
            finally:
                self.application = None
                self.issuer_origin = None

    async def __call__(self, scope, receive, send):
        async def reject(code: str, status: int):
            headers = {"Cache-Control": "no-store"}
            if status == 401 and self.issuer_origin:
                headers["WWW-Authenticate"] = (
                    'Bearer resource_metadata="'
                    + self.issuer_origin
                    + '/.well-known/oauth-protected-resource/mcp/v4"'
                )
            await JSONResponse({"error": code}, status_code=status, headers=headers)(
                scope, receive, send
            )

        if scope["type"] != "http":
            return
        if scope["path"] != "/mcp/v4":
            await reject("not_found", 404)
            return
        if (
            not mcp_v4_routes.mcp_v4_enabled()
            or self.application is None
            or self.issuer_origin is None
        ):
            await reject("authorization_unavailable", 503)
            return
        headers = {}
        for name, value in scope["headers"]:
            headers.setdefault(name.lower(), []).append(value.decode("latin-1"))
        host = urlsplit(self.issuer_origin).netloc
        if headers.get(b"host") != [host] or (
            b"origin" in headers and headers[b"origin"] != [self.issuer_origin]
        ):
            await reject("invalid_origin", 403)
            return
        if scope.get("query_string", b"") or any(
            h in headers for h in (b"x-folioview-delegation", b"x-serverless-authorization")
        ):
            await reject("malformed_request", 400)
            return
        auth = headers.get(b"authorization", [])
        if len(auth) != 1 or not auth[0].startswith("Bearer ") or auth[0].count(" ") != 1:
            await reject("invalid_token", 401)
            return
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
            strict_json_loads(bytes(body), max_bytes=MAX_HTTP_WRITE_BYTES)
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
                        await reject("payload_too_large", 413)
                    else:
                        try:
                            outgoing = protocol_response(response_body)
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

        await self.application(child, replay, no_store)


def install_mcp_v4(
    app,
    *,
    factory=mcp_v4_routes.get_mcp_v4_oauth,
    branded_factory=None,
    catalogue_factory=None,
):
    boundary = McpV4Boundary(factory, catalogue_factory=catalogue_factory)
    branded = (
        McpV4Boundary(branded_factory, catalogue_factory=catalogue_factory)
        if branded_factory is not None
        else None
    )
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
        "/mcp/v4",
        Dispatch() if branded is not None else boundary,
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
        include_in_schema=False,
    )
    return boundary
