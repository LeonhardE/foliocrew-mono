"""Real SDK and OAuth discovery, subscription renewal, and signed task dispatch."""

import base64
import json
import os
import secrets
import unittest
from dataclasses import replace
from unittest.mock import patch
from urllib.parse import urlsplit

import httpx2
import test_manual_intents as manual_cases
import test_native_mcp as mcp_cases
from test_oauth import CLIENT, TASK

from app import work_dispatch, work_events
from app.oauth_config import Client
from app.store import document_path


def flags():
    return patch.dict(
        os.environ,
        {
            "HUB_CHATGPT_WORK_EVENTS_ENABLED": "1",
            "HUB_WORK_CALLBACK_KEY": base64.b64encode(os.urandom(32)).decode(),
        },
    )


def signing_secret():
    return "whsec_" + base64.b64encode(secrets.token_bytes(32)).decode()


class WorkOAuthTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(flags())
        self.fx = mcp_cases.NativeMCPTests()
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        original = self.fx.oauth.authenticate(self.fx.token)

        def choose_work(unit):
            path = document_path(
                "hub_oauth_connections", original.owner_subject, original.connection_id
            )
            unit.put(path, {**unit.get(path), "provider": "chatgpt"})

        self.fx.oauth.store.transact(choose_work)
        old = self.fx.oauth.config.base
        client = old.clients[0]
        work = Client(CLIENT, client.redirects, provider="chatgpt")
        self.fx.oauth.config = replace(self.fx.oauth.config, base=replace(old, clients=(work,)))

    async def test_sdk_discovers_events_and_lists_schema(self):
        async with self.fx.sdk_requests():
            async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.fx.app)) as http:

                async def rpc(method, params, *, error=None):
                    version = "2026-07-28"
                    response = await http.post(
                        self.fx.oauth.config.resource,
                        headers={
                            "host": urlsplit(self.fx.oauth.config.resource).netloc,
                            "authorization": "Bearer " + self.fx.token,
                            "accept": "application/json, text/event-stream",
                            "mcp-method": method,
                            "mcp-protocol-version": version,
                        },
                        json={
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": method,
                            "params": {
                                "_meta": {
                                    "io.modelcontextprotocol/protocolVersion": version,
                                    "io.modelcontextprotocol/clientCapabilities": {},
                                },
                                **params,
                            },
                        },
                    )
                    self.assertEqual(
                        response.status_code, 400 if error is not None else 200, response.text
                    )
                    if error is not None:
                        self.assertEqual(response.json()["error"]["code"], error)
                        return None
                    self.assertIn("result", response.json(), response.text)
                    return response.json()["result"]

                self.assertIn("events", (await rpc("server/discover", {}))["capabilities"])
                self.assertEqual((await rpc("events/list", {}))["events"], [work_events.DEFINITION])
                self.assertIn(
                    "call input for every frozen publicationId",
                    work_events.DEFINITION["description"],
                )
                self.assertIn(
                    "without submitting a stub",
                    work_events.DEFINITION["description"],
                )

                await rpc("events/subscribe", {"name": "unrelated"}, error=-32602)

    def test_challenge_renewal_rotation_revoke_and_no_callback_disclosure(self):
        service = self.fx.oauth
        calls = []

        def verify(url, keys, sub, event, body, now):
            calls.append((sub, event))
            return 200, json.dumps({"challenge": body["challenge"]}).encode()

        handler = work_events.WorkEvents(service, callback=verify)
        token = self.fx.token
        target = "https://connectors.api.openai.com/example"
        delivery = {"mode": "webhook", "url": target, "secret": signing_secret()}
        params = {"name": work_events.EVENT, "delivery": delivery}
        first = handler.apply("events/subscribe", token, params)
        self.assertEqual(handler.apply("events/subscribe", token, params), first)
        self.assertEqual(len(calls), 1)
        p = service.authenticate(token)
        path = work_events.route_path(p.owner_subject, p.vault_id, p.connection_id)

        def read():
            return service.store.transact(lambda u: u.get(path))

        self.assertNotIn(delivery["secret"], str(read()))
        self.assertNotIn(target, str(read()))
        old = delivery["secret"]
        delivery["secret"] = signing_secret()
        self.assertEqual(handler.apply("events/subscribe", token, params)["id"], first["id"])
        self.assertEqual(work_events.unseal(path, read()["sealed"])["previous"], old)
        with self.assertRaises(ValueError):
            handler.apply(
                "events/subscribe",
                token,
                {**params, "delivery": {**delivery, "url": "https://example.com/path"}},
            )
        handler.apply("events/unsubscribe", token, params)
        handler.apply("events/unsubscribe", token, params)
        self.assertIsNone(read())


class WorkDispatchTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(flags())
        self.manual = manual_cases.ManualIntentTests()
        self.manual.setUp()
        self.addCleanup(self.manual.doCleanups)
        self.fx = self.manual.fx
        self.fx.use(self.fx.second)
        self.store = self.fx.store
        self.now = self.fx.fx.now
        conn = self.fx.fx.conn
        self.path = work_events.route_path(self.fx.f.owner, self.fx.f.vault, self.fx.second)

        def bind(unit):
            key = document_path("hub_oauth_connections", self.fx.f.owner, self.fx.second)
            unit.put(key, {**conn, "transportStatus": "active", "expiresAt": self.now + 86400})
            unit.put(
                self.path,
                {
                    "id": "test_subscription",
                    "authorizationId": conn["authorizationId"],
                    "expiresAt": self.now + 10000,
                    "ownerSubject": self.fx.f.owner,
                    "sealed": work_events.seal(
                        self.path,
                        {
                            "target": "https://connectors.api.openai.com/test",
                            "secret": signing_secret(),
                        },
                    ),
                },
            )

        self.store.transact(bind)

    def test_readiness_tracks_active_subscription(self):
        from fixtures import UID
        from test_oauth import ISSUER

        from app.provider_connections import ProviderConnectionService

        service = ProviderConnectionService(self.store, audience=ISSUER, clock=lambda: self.now)

        def state():
            return service.work_subscription(UID, self.fx.f.vault)

        self.assertEqual((state()["state"], state()["connectionId"]), ("ready", self.fx.second))
        self.store.transact(lambda u: u.delete(self.path))
        self.assertEqual(state()["state"], "needs_subscription")
        with patch.dict(os.environ, {"HUB_CHATGPT_WORK_EVENTS_ENABLED": "0"}):
            self.assertEqual(state()["state"], "unavailable")

    def test_manual_retries_same_original_event_and_run(self):
        request = self.manual.create()["requestId"]
        events = []

        def deliver(url, keys, subscription, event, body, now):
            events.append((event, body))
            return (503 if len(events) == 1 else 200), b""

        jobs = self.store.due_work(self.now)
        self.assertEqual(len(jobs), 1)
        with (
            patch.dict(os.environ, {"HUB_LOG_RUN_CHECKPOINTS": "1"}),
            self.assertLogs("uvicorn.error.hub_run_checkpoint", level="INFO") as logs,
        ):
            work_dispatch.dispatch(self.store, jobs[0], clock=lambda: self.now, send=deliver)
            self.assertEqual(self.store.due_work(self.now), [])
            work_dispatch.dispatch(self.store, jobs[0], clock=lambda: self.now + 20, send=deliver)
        self.assertEqual(len(logs.output), 2)
        for line, outcome in zip(
            logs.output, ("attempt=1 status=503", "attempt=2 status=200"), strict=True
        ):
            self.assertRegex(line, rf"work_callback kind=manual tag=[a-f0-9]{{20}} {outcome}$")
            self.assertNotIn(request, line)
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0], events[1])
        self.assertEqual(
            events[0][1]["data"], {"kind": "manual", "taskId": TASK, "triggerId": request}
        )
        self.assertEqual(self.store.due_work(self.now + 80), [])
        run = self.manual.begin(request)
        self.assertEqual(run["manifest"]["taskId"], TASK)
        self.assertTrue(self.fx.submit(run)["resultId"])

    def test_signed_schedule_uses_original_occurrence_and_returns_to_same_task(self):
        fx = self.fx
        fx.definition = fx.control(
            "set_rules",
            schedule={
                "frequency": "daily",
                "days": [],
                "localTime": "19:17",
                "timeZone": "America/Toronto",
                "graceMinutes": 5,
                "effectiveFrom": self.now,
                "dstGap": "skip",
                "dstFold": "first",
            },
        )["definition"]
        fx.assignments[fx.second] = fx.control(
            "set_assignment",
            fingerprint=fx.authorities[fx.second]["fingerprint"],
            assignment=fx.assignments[fx.second],
        )["assignment"]
        # Simulate an active schedule saved before this connection enrolled for events.
        from types import SimpleNamespace

        principal = SimpleNamespace(
            owner_subject=fx.f.owner,
            vault_id=fx.f.vault,
            connection_id=fx.second,
            authorization_id=fx.fx.conn["authorizationId"],
        )

        def enroll(unit):
            unit.delete(work_dispatch.job_path(fx.f.owner, fx.f.vault, TASK, "schedule"))
            work_dispatch.enroll(unit, principal, self.now)

        self.store.transact(enroll)
        (enrollment,) = self.store.due_work(self.now)
        work_dispatch.dispatch(
            self.store, enrollment, clock=lambda: self.now, send=lambda *args: self.fail()
        )
        self.assertFalse(self.store.due_work(self.now))
        fx.fx.now = 1034
        (job,) = self.store.due_work(fx.fx.now)
        events = []

        def deliver(url, keys, sub, ident, packet, now):
            events.append(packet["data"])
            return 200, b""

        work_dispatch.dispatch(self.store, job, clock=lambda: fx.fx.now, send=deliver)
        self.assertFalse(self.store.due_work(fx.fx.now))
        (event,) = events
        self.assertEqual((event["kind"], event["taskId"]), ("scheduled", TASK))
        run = fx.begin(event["triggerId"])
        self.assertEqual(run["manifest"]["taskId"], TASK)
        self.assertTrue(fx.submit(run)["resultId"])
        next_job = self.store.transact(lambda u: u.get(job))
        self.assertEqual(next_job["dueAt"], 1020 + 86400)

    def test_revoked_subscription_does_not_send(self):
        self.manual.create()
        (job,) = self.store.due_work(self.now)
        self.store.transact(lambda unit: unit.delete(self.path))
        work_dispatch.dispatch(self.store, job, clock=lambda: self.now, send=lambda *a: self.fail())
        self.assertEqual(self.store.due_work(self.now), [])

    def test_cancelled_request_does_not_send(self):
        from fixtures import UID

        req = self.manual.create()["requestId"]
        self.manual.owner.cancel_manual(UID, self.fx.f.vault, TASK, req)
        (job,) = self.store.due_work(self.now)
        work_dispatch.dispatch(self.store, job, clock=lambda: self.now, send=lambda *a: self.fail())
        self.assertFalse(self.store.due_work(self.now))


class SchedulerIdentityTests(unittest.TestCase):
    def test_tick_requires_a_signed_service_token_for_its_exact_audience(self):
        from fastapi.testclient import TestClient

        from app.api import work_verifier
        from app.main import app
        from folioview_shared.encrypted.constants import CONTRACT_VERSION

        aud = "https://hub.example"
        subject = "123456"
        email = "scheduler@example.iam.gserviceaccount.com"
        with (
            flags(),
            patch.dict(
                os.environ,
                {
                    "HUB_SERVICE_AUDIENCE": aud,
                    "HUB_WORK_SCHEDULER_SUBJECT": subject,
                    "HUB_WORK_SCHEDULER_EMAIL": email,
                },
            ),
            TestClient(app) as client,
        ):
            response = client.post(
                "/internal/v2/chatgpt-work/dispatch",
                headers={"X-FolioView-Contract": CONTRACT_VERSION},
                json={"contractVersion": CONTRACT_VERSION},
            )
            self.assertEqual(response.status_code, 401)
            self.assertEqual(
                work_verifier(aud, subject, email)._audience,
                aud + "/internal/v2/chatgpt-work/dispatch",
            )
