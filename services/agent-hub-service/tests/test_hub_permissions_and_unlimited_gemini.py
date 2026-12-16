"""Tests for Hub owner permission enforcement and pool-isolated unlimited Gemini quota."""

from __future__ import annotations

import json
import os
import unittest
from unittest.mock import patch

from fastapi.routing import APIRoute
from test_routes import UID

from app.api import get_service, require_owner
from app.gemini_trial_executor import month_key, reserve_trial_run, trial_usage_path, vertex_host
from app.main import app
from app.permissions import (
    PermissionQueryClient,
    clear_permission_client_cache,
    resolve_owner_permissions,
)
from app.task_overview import TaskOverviewService, get_overview
from app.tasks import get_task_service
from app.vaults import VaultService
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    PERM_UNLIMITED_GEMINI_QUOTA,
    PermissionCheckUnavailable,
    default_owner_permissions,
)


class _PermissionHarnessMixin:
    def _init_base_and_permissions(self) -> None:
        from test_byok_and_gemini_trial_executors import ByokAndGeminiTrialExecutorTests

        self.base = ByokAndGeminiTrialExecutorTests(
            "test_default_gemini_trial_user_monthly_limit_is_5"
        )
        self.base.setUp()
        self.addCleanup(self.base.doCleanups)
        self.store = self.base.store
        self.fx = self.base.fx
        self.f = self.base.f
        self.tasks = self.base.tasks
        self.provider_service = self.base.provider_service
        self.byok_creds = self.base.byok_creds
        self.byok_exec = self.base.byok_exec
        self.client = self.base.client
        self.headers = self.base.headers

        clear_permission_client_cache()
        self.owner = owner_key(UID)
        self.perm_origin = "https://user-api.example.run.app"
        self.clock_now = [1000.0]
        self.granted_by_owner: dict[str, list[str]] = {
            self.owner: list(default_owner_permissions(self.owner))
        }
        self.perm_query_status = 200
        self.perm_query_calls = 0

        def perm_transport(url, headers, body_bytes, timeout):
            self.perm_query_calls += 1
            if self.perm_query_status != 200:
                return self.perm_query_status, {"X-FolioView-Contract": CONTRACT_VERSION}, b"{}"
            payload = json.loads(body_bytes.decode("utf-8"))
            target_owner = payload["ownerSubject"]
            return (
                200,
                {
                    "X-FolioView-Contract": CONTRACT_VERSION,
                    "Content-Type": "application/json",
                },
                json.dumps(
                    {
                        "contractVersion": CONTRACT_VERSION,
                        "ownerSubject": target_owner,
                        "permissions": self.granted_by_owner.get(target_owner, []),
                        "revision": self.perm_query_calls,
                        "effectiveAt": 1700000000,
                    }
                ).encode("utf-8"),
            )

        self.perm_client = PermissionQueryClient(
            self.perm_origin,
            token_factory=lambda _aud: "hdr.payload.sig",
            transport=perm_transport,
            ttl_seconds=30.0,
            clock=lambda: self.clock_now[0],
        )
        self.enterContext(patch.dict(os.environ, {"HUB_USER_ORIGIN": self.perm_origin}))
        self.enterContext(
            patch("app.permissions.get_permission_client", return_value=self.perm_client)
        )
        self.addCleanup(clear_permission_client_cache)


class HubOwnerPermissionTests(_PermissionHarnessMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self._init_base_and_permissions()
        self.vault_service = VaultService(self.store, clock=lambda: self.fx.now)
        self.overview_service = TaskOverviewService(self.store, clock=lambda: self.fx.now)
        app.dependency_overrides[get_service] = lambda: self.vault_service
        app.dependency_overrides[get_overview] = lambda: self.overview_service
        app.dependency_overrides[get_task_service] = lambda: self.tasks
        self.addCleanup(lambda: app.dependency_overrides.pop(get_service, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_overview, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_task_service, None))

    @staticmethod
    def _dep_callables(route) -> list[object]:
        found = []
        queue = list(route.dependant.dependencies)
        while queue:
            dep = queue.pop(0)
            if dep.call is not None:
                found.append(dep.call)
            queue.extend(dep.dependencies)
        return found

    @staticmethod
    def _iter_api_routes():
        for item in app.routes:
            if isinstance(item, APIRoute):
                yield item
            elif hasattr(item, "effective_candidates"):
                for candidate in item.effective_candidates():
                    if hasattr(candidate, "dependant") and hasattr(candidate, "path"):
                        yield candidate

    def test_all_owner_routes_declare_explicit_permission_dependency(self):
        app.openapi()
        missing = []
        query_routes = {}
        owner_route_count = 0
        for route in self._iter_api_routes():
            calls = self._dep_callables(route)
            if require_owner not in calls:
                continue
            owner_route_count += 1
            perm_calls = [c for c in calls if hasattr(c, "_hub_permission_action")]
            if not perm_calls:
                missing.append((sorted(getattr(route, "methods", None) or ()), route.path))
            else:
                query_routes[route.path] = (
                    perm_calls[0]._hub_permission_action,
                    perm_calls[0]._hub_permission_resource,
                )
        self.assertGreaterEqual(owner_route_count, 75)
        self.assertEqual(missing, [])
        self.assertEqual(query_routes["/api/v3/tasks/{vault}/overview/query"], ("read", "tasks"))
        self.assertEqual(query_routes["/api/v2/tasks/packets/query"], ("read", "tasks"))
        self.assertEqual(query_routes["/api/v3/task-center/{vault}/trash/query"], ("read", "tasks"))
        self.assertEqual(
            query_routes["/api/v3/task-center/{vault}/tasks/{task}/detail/query"],
            ("read", "tasks"),
        )
        self.assertEqual(
            query_routes["/api/v3/task-center/{vault}/tasks/{task}/results/query"],
            ("read", "tasks"),
        )
        self.assertEqual(
            query_routes["/api/v3/task-center/{vault}/tasks/{task}/progress/query"],
            ("read", "tasks"),
        )
        self.assertEqual(
            query_routes["/api/v3/provider-connections/{vault}/activation-contexts/query"],
            ("read", "agents"),
        )
        self.assertEqual(
            query_routes["/api/v2/vaults/{vault_id}/archive-deletion-checks"],
            ("read", "vault"),
        )

    def test_read_write_implication_and_cross_resource_isolation(self):
        # 1. Read-only scopes across vault/tasks/agents allow GET & POST .../query, block writes
        self.granted_by_owner[self.owner] = [
            f"read:vault:{self.owner}",
            f"read:tasks:{self.owner}",
            f"read:agents:{self.owner}",
        ]
        self.perm_client.invalidate()

        res_vault = self.client.get("/api/v2/vaults/current", headers=self.headers)
        self.assertEqual(res_vault.status_code, 200, res_vault.text)

        res_overview = self.client.post(
            f"/api/v3/tasks/{self.f.vault}/overview/query",
            headers=self.headers,
            json={
                "contractVersion": CONTRACT_VERSION,
                "knownPacketVersions": [],
                "packetLimit": 4,
            },
        )
        self.assertEqual(res_overview.status_code, 200, res_overview.text)

        res_trial = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(res_trial.status_code, 200, res_trial.text)

        for method, path, body in (
            ("POST", "/api/v2/vaults", {"contractVersion": CONTRACT_VERSION}),
            ("POST", "/api/v2/tasks", {"contractVersion": CONTRACT_VERSION}),
            (
                "PUT",
                f"/api/v3/provider-connections/{self.f.vault}/gemini/route-preference",
                {"contractVersion": CONTRACT_VERSION, "preferredRoute": "api_key"},
            ),
        ):
            r = self.client.request(method, path, headers=self.headers, json=body)
            self.assertEqual(r.status_code, 403, f"{method} {path}: {r.text}")
            self.assertEqual(r.json()["error"]["code"], "insufficient_scope")

        # 2. Cross-resource isolation: write:vault only cannot read tasks or agents
        self.granted_by_owner[self.owner] = [f"write:vault:{self.owner}"]
        self.perm_client.invalidate()
        self.assertEqual(
            self.client.get("/api/v2/vaults/current", headers=self.headers).status_code, 200
        )
        r_tasks = self.client.get("/api/v2/tasks", headers=self.headers)
        self.assertEqual(r_tasks.status_code, 403)
        self.assertEqual(r_tasks.json()["error"]["code"], "insufficient_scope")
        r_agents = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(r_agents.status_code, 403)
        self.assertEqual(r_agents.json()["error"]["code"], "insufficient_scope")

        # 3. Empty permissions rejected across every resource
        self.granted_by_owner[self.owner] = []
        self.perm_client.invalidate()
        self.assertEqual(
            self.client.get("/api/v2/vaults/current", headers=self.headers).status_code, 403
        )

    def test_fail_closed_when_permission_authority_unavailable(self):
        self.perm_query_status = 503
        self.perm_client.invalidate()
        res = self.client.get("/api/v2/vaults/current", headers=self.headers)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(res.json()["error"]["code"], "authorization_unavailable")

        clear_permission_client_cache()
        with patch.dict(os.environ, {"K_SERVICE": "agent-hub-api", "HUB_USER_ORIGIN": ""}):
            with self.assertRaises(PermissionCheckUnavailable):
                resolve_owner_permissions(self.owner)


class UnlimitedGeminiQuotaTests(_PermissionHarnessMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self._init_base_and_permissions()
        self.fail_vertex = False
        orig_transport = self.base._mock_transport

        def transport_with_fault(host, method, path, headers, body_bytes, timeout):
            if method == "POST" and host == vertex_host() and self.fail_vertex:
                return 503, {"error": {"message": "vertex temporarily unavailable"}}
            return orig_transport(host, method, path, headers, body_bytes, timeout)

        self.byok_creds.transport = transport_with_fault
        self.byok_exec.transport = transport_with_fault

    def _exhaust_regular_pool(self):
        month = month_key(self.fx.now)
        other_owner = owner_key("other-regular-pool-user")
        self.store.transact(
            lambda u: u.put(
                trial_usage_path(month),
                {
                    "month": month,
                    "globalUsed": 60,
                    "userUsed": {self.owner: 3, other_owner: 57},
                    "updatedAt": self.fx.now,
                },
            )
        )

    def test_unlimited_bypass_pool_isolation_refund_and_dynamic_revoke(self):
        scheduled_info = self.base.enroll_slot("gemini", with_kms_server_keys=True)
        self.byok_creds.bind_key(
            UID,
            self.f.vault,
            "gemini",
            "synthetic_gemini_api_key_9999012345",
            default_model_id="gemini-4-carbon",
        )
        self.base.create_owner_task("task_unlimited_gemini_01")
        self._exhaust_regular_pool()
        month = month_key(self.fx.now)

        # 1. Before grant: exhausted regular pool -> unlimited=False, preferred=api_key, 429
        q_before = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(q_before.status_code, 200, q_before.text)
        self.assertFalse(q_before.json()["unlimited"])
        self.assertTrue(q_before.json()["exhausted"])
        self.assertTrue(q_before.json()["globalExhausted"])
        self.assertEqual(q_before.json()["remainingRuns"], 0)

        s_before = self.provider_service.summary_v2(UID, self.f.vault)
        self.assertFalse(s_before["geminiTrial"]["unlimited"])
        self.assertEqual(s_before["providers"]["gemini"]["preferredRoute"], "api_key")

        blocked_op = "trial_run_operation_0001"
        blocked = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_unlimited_gemini_01/byok-run",
            headers={**self.headers, "Idempotency-Key": blocked_op},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "platform_trial",
                "taskPlaintext": {"name": "Blocked", "goal": "Check cap"},
                "inputs": [],
            },
        )
        self.assertEqual(blocked.status_code, 429, blocked.text)
        self.assertEqual(blocked.json()["error"]["code"], "gemini_trial_exhausted")

        # 2. Grant unlimited:gemini_quota:* and advance clock > 5s TTL
        self.granted_by_owner[self.owner] = [
            *default_owner_permissions(self.owner),
            PERM_UNLIMITED_GEMINI_QUOTA,
        ]
        self.clock_now[0] += 6.0

        q_after = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(q_after.status_code, 200)
        self.assertTrue(q_after.json()["unlimited"])
        self.assertFalse(q_after.json()["exhausted"])
        self.assertFalse(q_after.json()["globalExhausted"])
        self.assertGreater(q_after.json()["remainingRuns"], 0)

        # Even with personal API key bound, unlimited holder gets platform_trial as preferredRoute
        s_after = self.provider_service.summary_v2(UID, self.f.vault)
        self.assertTrue(s_after["geminiTrial"]["unlimited"])
        self.assertEqual(s_after["providers"]["gemini"]["preferredRoute"], "platform_trial")

        # 3. Manual platform_trial run succeeds despite 60/60 + 3/3 exhaustion and isolates counters
        success_op = "trial_run_operation_0002"
        ok_run = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_unlimited_gemini_01/byok-run",
            headers={**self.headers, "Idempotency-Key": success_op},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "platform_trial",
                "locale": "en",
                "taskPlaintext": {"name": "Unlimited Run", "goal": "Analyze holdings"},
                "inputs": [],
            },
        )
        self.assertEqual(ok_run.status_code, 201, ok_run.text)
        doc = self.store.transact(lambda u: u.get(trial_usage_path(month)))
        self.assertEqual(doc["globalUsed"], 60)
        self.assertEqual(doc["userUsed"][self.owner], 3)
        self.assertEqual(doc["unlimitedGlobalUsed"], 1)
        self.assertEqual(doc["unlimitedUserUsed"][self.owner], 1)

        # 4. Failed Vertex call for unlimited user refunds ONLY unlimited counters, not regular pool
        self.fail_vertex = True
        failed_op = "trial_run_operation_0003"
        failed_run = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_unlimited_gemini_01/byok-run",
            headers={**self.headers, "Idempotency-Key": failed_op},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "platform_trial",
                "taskPlaintext": {"name": "Refund Check", "goal": "Verify refund"},
                "inputs": [],
            },
        )
        self.assertGreaterEqual(failed_run.status_code, 500)
        doc_after_fail = self.store.transact(lambda u: u.get(trial_usage_path(month)))
        self.assertEqual(doc_after_fail["globalUsed"], 60)
        self.assertEqual(doc_after_fail["userUsed"][self.owner], 3)
        self.assertEqual(doc_after_fail["unlimitedGlobalUsed"], 1)
        self.assertEqual(doc_after_fail["unlimitedUserUsed"][self.owner], 1)
        self.fail_vertex = False

        # 5. Regular user write must NOT overwrite existing unlimited audit counters
        fresh_owner = owner_key("fresh-non-unlimited-owner")
        self.granted_by_owner[fresh_owner] = list(default_owner_permissions(fresh_owner))
        self.store.transact(
            lambda u: u.put(
                trial_usage_path(month),
                {**doc_after_fail, "globalUsed": 59},
            )
        )
        reserve_trial_run(self.store, fresh_owner, self.fx.now, unlimited=False)
        doc_after_regular = self.store.transact(lambda u: u.get(trial_usage_path(month)))
        self.assertEqual(doc_after_regular["globalUsed"], 60)
        self.assertEqual(doc_after_regular["unlimitedGlobalUsed"], 1)
        self.assertEqual(doc_after_regular["unlimitedUserUsed"][self.owner], 1)

        # 6. Scheduled/background execution check with regular pool exhausted
        from app import provider_dispatch

        assignment = {
            "provider": "gemini",
            "credential": {"connectionId": scheduled_info["connectionId"]},
        }
        self.store.transact(
            lambda u: self.assertEqual(
                provider_dispatch.resolve_execution_route(
                    u,
                    self.owner,
                    self.f.vault,
                    "gemini",
                    assignment,
                    now=self.fx.now,
                    unlimited_gemini=True,
                ),
                ("platform_trial", "gemini-4-hydrogen"),
            )
        )

        # 7. Dynamic revoke: remove unlimited permission + advance clock > 5s TTL
        self.granted_by_owner[self.owner] = list(default_owner_permissions(self.owner))
        self.clock_now[0] += 6.0
        revoked_q = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(revoked_q.status_code, 200)
        self.assertFalse(revoked_q.json()["unlimited"])
        self.assertEqual(revoked_q.json()["remainingRuns"], 0)
        revoked_op = "trial_run_operation_0004"
        revoked_run = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_unlimited_gemini_01/byok-run",
            headers={**self.headers, "Idempotency-Key": revoked_op},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "platform_trial",
                "taskPlaintext": {"name": "Revoked", "goal": "Verify block"},
                "inputs": [],
            },
        )
        self.assertEqual(revoked_run.status_code, 429)
        self.assertEqual(revoked_run.json()["error"]["code"], "gemini_trial_exhausted")
