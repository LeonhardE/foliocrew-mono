"""Opt-in, expiring, synthetic MCP resource for real connector interoperability checks."""

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import time
from contextlib import AsyncExitStack, asynccontextmanager
from contextvars import ContextVar

from starlette.concurrency import run_in_threadpool
from starlette.responses import Response, StreamingResponse

from .native_origin import BRAND_ORIGIN
from .store import document_path

LOG = logging.getLogger("uvicorn.error.hub_subscription_trial")
URI = "foliocrew-test://subscription/signal"
STREAM_SECONDS = 45  # Complete responses before the 60-second Hub proxy timeout.
TOOL = "read_test_signal"
VERSIONS = {"2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"}
METHODS = {
    "initialize",
    "server/discover",
    "notifications/initialized",
    "ping",
    "tools/list",
    "tools/call",
    "resources/list",
    "resources/templates/list",
    "resources/read",
    "resources/subscribe",
    "resources/unsubscribe",
    "subscriptions/listen",
}
OBSERVATION = ContextVar("trial_native_handshake", default=None)


def known(value, allowed):
    return value if isinstance(value, str) and value in allowed else "other"


def observe_principal(connection_id):
    entry = OBSERVATION.get()
    if entry is not None and hmac.compare_digest(
        hashlib.sha256(connection_id.encode()).hexdigest(), entry["expected"]
    ):
        entry["matched"] = True


class SubscriptionTrial:
    def active(self):
        return self.start <= time.time() < self.end

    @classmethod
    def from_environment(cls, origin, store):
        if origin != BRAND_ORIGIN:
            return None
        key_hash = os.getenv("HUB_SUBSCRIPTION_TRIAL_SHA256", "")
        try:
            start, signal, end = (
                int(os.environ["HUB_SUBSCRIPTION_TRIAL_" + field])
                for field in ("START", "SIGNAL", "END")
            )
        except (KeyError, ValueError):
            return None
        if not re.fullmatch("[0-9a-f]{64}", key_hash) or not (
            start < signal < end <= start + 3600 and start <= time.time() < end
        ):
            return None
        return cls(store, key_hash, start, signal, end)

    def __init__(self, store, key_hash, start, signal, end):
        from mcp.server.lowlevel.server import Server
        from mcp.server.subscriptions import InMemorySubscriptionBus, ListenHandler
        from mcp.server.transport_security import TransportSecuritySettings
        from mcp_types import (
            CallToolResult,
            EmptyResult,
            ListResourcesResult,
            ListResourceTemplatesResult,
            ListToolsResult,
            ReadResourceResult,
            Resource,
            TextContent,
            TextResourceContents,
            Tool,
            ToolAnnotations,
        )

        self.store, self.key_hash = store, key_hash
        self.start, self.signal, self.end = start, signal, end
        self.observed = os.getenv("HUB_SUBSCRIPTION_TRIAL_OBSERVE_SHA256", "")
        self.path = document_path("hub_subscription_trials", "legacy-connection")
        self.listeners = 0
        self.bus = InMemorySubscriptionBus()
        self.modern_listeners = set()

        async def modern(ctx, params):
            if len(self.modern_listeners) >= 2:
                raise ValueError("Test stream limit reached")
            handler = ListenHandler(self.bus, max_subscriptions=1, max_buffered_events=2)
            self.modern_listeners.add(handler)
            timer = asyncio.get_running_loop().call_later(
                min(STREAM_SECONDS, max(0, self.end - time.time())), handler.close
            )
            try:
                return await handler(ctx, params)
            finally:
                timer.cancel()
                self.modern_listeners.discard(handler)

        async def list_resources(ctx, params):
            return ListResourcesResult(
                resources=[Resource(uri=URI, name="Public test signal", mime_type="text/plain")]
            )

        async def list_templates(ctx, params):
            return ListResourceTemplatesResult(resource_templates=[])

        async def read(ctx, params):
            self.require_resource(params.uri)
            return ReadResourceResult(
                contents=[TextResourceContents(uri=URI, mime_type="text/plain", text=self.value())]
            )

        async def list_tools(ctx, params):
            return ListToolsResult(
                tools=[
                    Tool(
                        name=TOOL,
                        description="Read the public synthetic connection test signal.",
                        input_schema={
                            "type": "object",
                            "properties": {},
                            "additionalProperties": False,
                        },
                        annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False),
                    )
                ]
            )

        async def call(ctx, params):
            if params.name != TOOL or params.arguments not in ({}, None):
                raise ValueError("Unknown test tool or arguments")
            return CallToolResult(content=[TextContent(type="text", text=self.value())])

        async def subscribe(ctx, params):
            self.require_resource(params.uri)
            await self.legacy_state("subscribe")
            LOG.info("Subscription trial legacy subscription accepted")
            return EmptyResult()

        async def unsubscribe(ctx, params):
            self.require_resource(params.uri)
            await self.legacy_state("delete")
            LOG.info("Subscription trial legacy subscription removed")
            return EmptyResult()

        self.server = Server(
            "Foliocrew synthetic signal",
            version="1",
            on_list_tools=list_tools,
            on_call_tool=call,
            on_list_resources=list_resources,
            on_list_resource_templates=list_templates,
            on_read_resource=read,
            on_subscribe_resource=subscribe,
            on_unsubscribe_resource=unsubscribe,
            on_subscriptions_listen=modern,
        )
        # The SDK supports JSON for short calls and SSE for a modern listen request.
        security = TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=["mcp.foliocrew.app"],
            allowed_origins=[BRAND_ORIGIN],
        )
        opts = dict(
            streamable_http_path="/v3",
            stateless_http=True,
            transport_security=security,
            max_request_body_size=8192,
        )
        self.short_app = self.server.streamable_http_app(**opts, json_response=True)
        self.short_manager = self.server.session_manager
        self.stream_app = self.server.streamable_http_app(**opts, json_response=False)
        self.stream_manager = self.server.session_manager

    def close_streams(self):
        for handler in list(self.modern_listeners):
            handler.close()

    def accepts(self, header):
        if not self.active() or not re.fullmatch(r"Bearer [A-Za-z0-9_-]{43}", header):
            return False
        return hmac.compare_digest(hashlib.sha256(header[7:].encode()).hexdigest(), self.key_hash)

    def require_resource(self, uri):
        if str(uri) != URI:
            raise ValueError("Unknown test resource")

    def value(self):
        return "signal-1" if time.time() >= self.signal else "waiting"

    @asynccontextmanager
    async def lifespan(self):
        from mcp.shared.subscriptions import ResourceUpdated

        async def publish():
            if time.time() < self.signal:
                await asyncio.sleep(max(0, self.signal - time.time()))
                await self.bus.publish(ResourceUpdated(uri=URI))
            await asyncio.sleep(max(0, self.end - time.time()))
            self.close_streams()
            try:
                await self.legacy_state("delete")
            except Exception:
                LOG.warning("Subscription trial legacy expiry cleanup unavailable")

        async with AsyncExitStack() as stack:
            await stack.enter_async_context(self.short_manager.run())
            await stack.enter_async_context(self.stream_manager.run())
            async with asyncio.TaskGroup() as group:
                task = group.create_task(publish())
                try:
                    yield
                finally:
                    task.cancel()
                    self.close_streams()

    async def legacy_state(self, action):
        # One known document across replicas; one synthetic principal, no account records.
        # Fence an older revision's cleanup by trial start so it cannot remove a newer trial.
        def update(unit):
            row = unit.get(self.path)
            mine = row and row.get("start") == self.start and row.get("trial") == self.key_hash
            if action == "subscribe" and not mine:
                if row and row.get("start", 0) >= self.start:
                    raise ValueError("Expired trial")
                unit.put(
                    self.path,
                    {
                        "start": self.start,
                        "trial": self.key_hash,
                        "beforeSignal": time.time() < self.signal,
                        "sent": False,
                    },
                )
            elif action == "delete" and mine:
                unit.delete(self.path)
            elif action == "signal" and mine and row["beforeSignal"] and not row["sent"]:
                unit.put(self.path, {**row, "sent": True})
                return True
            return False

        return await run_in_threadpool(self.store.transact, update)

    async def legacy_transport(self, scope, receive, send):
        if scope["method"] == "DELETE":
            await self.legacy_state("delete")
            await Response(status_code=204, headers={"Cache-Control": "no-store"})(
                scope, receive, send
            )
            return
        if b"text/event-stream" not in dict(scope["headers"]).get(b"accept", b""):
            await Response(status_code=406)(scope, receive, send)
            return
        if self.listeners >= 2:
            await Response(status_code=429)(scope, receive, send)
            return

        async def events():
            yield b": connected\n\n"
            deadline = min(self.end, time.time() + STREAM_SECONDS)
            signal_or_close = min(self.signal, deadline)
            while time.time() < signal_or_close:
                await asyncio.sleep(min(15, max(0, signal_or_close - time.time())))
                yield b": keepalive\n\n"
            if self.signal <= time.time() < deadline and await self.legacy_state("signal"):
                event = {
                    "jsonrpc": "2.0",
                    "method": "notifications/resources/updated",
                    "params": {"uri": URI},
                }
                yield b"event: message\ndata: " + json.dumps(event).encode() + b"\n\n"
                LOG.info("Subscription trial legacy signal sent")
            while time.time() < deadline:
                await asyncio.sleep(min(15, max(0, deadline - time.time())))
                yield b": keepalive\n\n"

        self.listeners += 1
        LOG.info("Subscription trial legacy event stream opened")
        try:
            await StreamingResponse(
                events(), media_type="text/event-stream", headers={"Cache-Control": "no-store"}
            )(scope, receive, send)
        finally:
            self.listeners -= 1
            LOG.info("Subscription trial legacy event stream closed")

    def metadata(self, scope, message):
        params = message.get("params") if isinstance(message, dict) else None
        version = dict(scope["headers"]).get(b"mcp-protocol-version", b"").decode("latin-1")
        if isinstance(params, dict):
            version = params.get("protocolVersion", version)
        method = message.get("method") if isinstance(message, dict) else None
        return known(method, METHODS), known(version, VERSIONS)

    async def serve(self, scope, receive, send, message):
        method, version = self.metadata(scope, message)
        LOG.info("Subscription trial request method=%s version=%s", method, version)
        # Drop the trial credential and query before entering the isolated SDK server.
        child = {
            **scope,
            "query_string": b"",
            "headers": [(k, v) for k, v in scope["headers"] if k.lower() != b"authorization"],
        }
        streaming = method == "subscriptions/listen"

        async def outgoing(frame):
            if frame["type"] == "http.response.start":
                frame = {
                    **frame,
                    "headers": [
                        (k, v) for k, v in frame["headers"] if k.lower() != b"cache-control"
                    ]
                    + [(b"cache-control", b"no-store")],
                }
            await send(frame)
            if streaming and frame["type"] == "http.response.body":
                for line in frame.get("body", b"").splitlines():
                    if not line.startswith(b"data: {"):
                        continue
                    packet = json.loads(line[6:])
                    event = packet.get("method")
                    params = packet.get("params", {})
                    if event == "notifications/subscriptions/acknowledged":
                        resource = URI in params.get("notifications", {}).get(
                            "resourceSubscriptions", []
                        )
                        LOG.info(
                            "Subscription trial modern listen acknowledged resource=%s", resource
                        )
                    if event == "notifications/resources/updated" and params.get("uri") == URI:
                        LOG.info("Subscription trial modern signal sent")

        try:
            await (self.stream_app if streaming else self.short_app)(child, receive, outgoing)
        finally:
            if streaming:
                LOG.info("Subscription trial modern listen ended")
