"""Real legacy HTTP requests and modern SDK traffic on the isolated branded trial."""

import hashlib
import json
import os
import secrets
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import test_native_mcp as ordinary
import test_native_origin as ingress
from test_native_origin import MCP

from app.native_origin import BRAND_ORIGIN, TRIAL_QUERY
from app.native_subscription_trial import (
    OBSERVATION,
    TOOL,
    URI,
    SubscriptionTrial,
    observe_principal,
)
from app.store import SQLiteHubStore

TRIAL = MCP + "?" + TRIAL_QUERY.decode()


class BrandedTrialTests(unittest.TestCase):
    def setUp(self):
        self.key = secrets.token_urlsafe(32)
        now = int(time.time())
        self.settings = {
            "HUB_SUBSCRIPTION_TRIAL_SHA256": hashlib.sha256(self.key.encode()).hexdigest(),
            "HUB_SUBSCRIPTION_TRIAL_START": str(now - 10),
            "HUB_SUBSCRIPTION_TRIAL_SIGNAL": str(now + 60),
            "HUB_SUBSCRIPTION_TRIAL_END": str(now + 90),
        }
        self.enterContext(patch.dict(os.environ, self.settings))
        self.fixture = ingress.BrandedNativeOriginTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.client = self.fixture.client

    def rpc(self, method, params=None, *, version="2025-11-25", path=TRIAL, key=None, proof=True):
        headers = {
            "accept": "application/json, text/event-stream",
            "mcp-protocol-version": version,
            "authorization": "Bearer " + (self.key if key is None else key),
        }
        if version == "2026-07-28":
            headers["mcp-method"] = method
            params = {
                **(params or {}),
                "_meta": {
                    "io.modelcontextprotocol/protocolVersion": version,
                    "io.modelcontextprotocol/clientCapabilities": {},
                },
            }
        if proof:
            headers.update(self.fixture.proof("POST", path))
        return self.client.post(
            path,
            headers=headers,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": method,
                **({"params": params} if params is not None else {}),
            },
        )

    def test_legacy_client_discovers_signal_subscribes_and_releases(self):
        for version in ("2025-11-25", "2025-06-18", "2025-03-26"):
            resp = self.rpc(
                "initialize",
                {
                    "protocolVersion": version,
                    "capabilities": {},
                    "clientInfo": {"name": "synthetic-client", "version": "1"},
                },
                version=version,
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            self.assertEqual(resp.json()["result"]["protocolVersion"], version)
            self.assertTrue(resp.json()["result"]["capabilities"]["resources"]["subscribe"])
        resources = self.rpc("resources/list").json()["result"]["resources"]
        self.assertEqual([r["uri"] for r in resources], [URI])
        self.assertEqual(
            [t["name"] for t in self.rpc("tools/list").json()["result"]["tools"]], [TOOL]
        )
        self.assertEqual(
            self.rpc("resources/read", {"uri": URI}).json()["result"]["contents"][0]["text"],
            "waiting",
        )
        self.assertIn("error", self.rpc("resources/subscribe", {"uri": "test://unknown"}).json())
        self.assertIn("result", self.rpc("resources/subscribe", {"uri": URI}).json())
        self.assertIn("result", self.rpc("resources/unsubscribe", {"uri": URI}).json())
        headers = {**self.fixture.proof("DELETE", TRIAL), "authorization": "Bearer " + self.key}
        self.assertEqual(self.client.delete(TRIAL, headers=headers).status_code, 204)

    def test_modern_http_discovers_capability_and_acknowledges_the_exact_resource(self):
        modern = "2026-07-28"
        discovery = self.rpc("server/discover", version=modern)
        self.assertEqual(discovery.status_code, 200, discovery.text)
        self.assertTrue(discovery.json()["result"]["capabilities"]["resources"]["subscribe"])
        with patch("app.native_subscription_trial.STREAM_SECONDS", 0.15):
            response = self.rpc(
                "subscriptions/listen",
                {"notifications": {"resourceSubscriptions": [URI]}},
                version=modern,
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("text/event-stream", response.headers["content-type"])
        messages = [
            json.loads(line[6:])
            for line in response.text.splitlines()
            if line.startswith("data: {")
        ]
        self.assertEqual(messages[0]["method"], "notifications/subscriptions/acknowledged")
        self.assertEqual(messages[0]["params"]["notifications"]["resourceSubscriptions"], [URI])

    def test_trial_needs_signed_exact_query_matching_key_and_time(self):
        for suffix in ("&other=1", "&trial=resource-subscriptions"):
            self.assertGreaterEqual(self.rpc("tools/list", path=TRIAL + suffix).status_code, 400)
        self.assertGreaterEqual(self.rpc("tools/list", proof=False).status_code, 400)
        self.assertEqual(self.rpc("tools/list", key="z" * 43).status_code, 403)
        self.assertEqual(self.rpc("tools/list", path=MCP).status_code, 401)
        for verb in ("GET", "DELETE"):
            self.assertGreaterEqual(
                self.client.request(verb, MCP, headers=self.fixture.proof(verb, MCP)).status_code,
                400,
            )
        with patch.dict(os.environ, {"HUB_SUBSCRIPTION_TRIAL_END": "1"}):
            self.assertIsNone(SubscriptionTrial.from_environment(BRAND_ORIGIN, None))
        for target in ("private-user", "other-user"):
            record = {"expected": hashlib.sha256(b"private-user").hexdigest(), "matched": False}
            tag = OBSERVATION.set(record)
            try:
                observe_principal(target)
                self.assertEqual(record["matched"], target == "private-user")
            finally:
                OBSERVATION.reset(tag)


class TrialStreamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.store = SQLiteHubStore(Path(temporary) / "test.db")
        now = time.time()
        self.trial = SubscriptionTrial(self.store, "a" * 64, now - 1, now + 0.4, now + 2)

    async def test_normal_oauth_observation_keeps_tools_and_is_scoped_to_one_connection(self):
        fixture = ordinary.NativeMCPTests()
        # The inherited OAuth fixture must restore patches on this test’s active runner.
        fixture.addCleanup = self.addCleanup
        fixture.setUp()
        connection = fixture.oauth.authenticate(fixture.token).connection_id
        self.trial.observed = hashlib.sha256(connection.encode()).hexdigest()
        self.trial.end += 30
        logger = "uvicorn.error.hub_subscription_trial"
        with patch.object(SubscriptionTrial, "from_environment", return_value=self.trial):
            with self.assertLogs(logger, "INFO") as logs:
                async with fixture.client("legacy") as client:
                    names = {t.name for t in (await client.list_tools()).tools}
            self.assertEqual(
                names,
                {
                    "agent_connection",
                    "prepare_agent_authorization",
                    "submit_agent_offer",
                    "agent_activation",
                },
            )
            self.assertTrue(any("method=tools/list" in event for event in logs.output))
            self.assertTrue(
                any(
                    "method=initialize" in event and "negotiated=2025-" in event
                    for event in logs.output
                )
            )
        other = SubscriptionTrial(
            self.store, self.trial.key_hash, self.trial.start, self.trial.signal, self.trial.end
        )
        other.observed = hashlib.sha256(b"other").hexdigest()
        with patch.object(SubscriptionTrial, "from_environment", return_value=other):
            with self.assertNoLogs(logger, "INFO"):
                async with fixture.client("legacy") as client:
                    await client.list_tools()

    async def test_no_update_without_a_listener_or_when_registered_after_signal(self):
        self.assertFalse(await self.trial.legacy_state("signal"))
        self.trial.signal = time.time() - 1
        await self.trial.legacy_state("subscribe")
        self.assertFalse(await self.trial.legacy_state("signal"))
        await self.trial.legacy_state("delete")

    async def test_legacy_get_delivers_only_after_explicit_subscribe_across_instances(self):
        import asyncio

        secondary = SubscriptionTrial(
            self.store, self.trial.key_hash, self.trial.start, self.trial.signal, self.trial.end
        )
        await self.trial.legacy_state("subscribe")
        scope = {
            "type": "http",
            "method": "GET",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "headers": [(b"accept", b"text/event-stream")],
        }
        disconnect = asyncio.Event()
        chunks = []

        async def receive():
            await disconnect.wait()
            return {"type": "http.disconnect"}

        async def send(frame):
            chunk = frame.get("body", b"")
            if chunk.startswith(b"event: "):
                chunks.append(json.loads(chunk.split(b"data: ")[1]))
                disconnect.set()

        await asyncio.wait_for(secondary.legacy_transport(scope, receive, send), timeout=2)
        self.assertEqual(
            chunks,
            [
                {
                    "jsonrpc": "2.0",
                    "method": "notifications/resources/updated",
                    "params": {"uri": URI},
                }
            ],
        )
        self.assertFalse(await self.trial.legacy_state("signal"))
        await self.trial.legacy_state("delete")
        self.assertIsNone(self.store.transact(lambda unit: unit.get(self.trial.path)))

    async def test_modern_subscription_emits_fixed_signal(self):
        import asyncio

        from mcp import Client
        from mcp.shared.subscriptions import ResourceUpdated

        async with self.trial.lifespan(), Client(self.trial.server) as client:
            async with client.listen(resource_subscriptions=[URI]) as queue:
                async with asyncio.timeout(3):
                    notification = await anext(aiter(queue))
                self.assertIsInstance(notification, ResourceUpdated)
                self.assertEqual(notification.uri, URI)
