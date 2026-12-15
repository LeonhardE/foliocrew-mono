"""Tests for unified multi-provider dispatch, route precedence, BYOK, and trial caps."""

import base64
import os
import unittest
from unittest.mock import patch

import httpx2
import test_byok_and_gemini_trial_executors as exec_cases
import test_mcp_v4_server as mcp_v4_cases
from fastapi.testclient import TestClient
from fixtures import UID

from app import provider_dispatch, work_events
from app.api import work_verifier
from app.byok_credentials import PROVIDER_API_HOSTS
from app.claude_routine_trigger import CLAUDE_FIRE_HOST
from app.main import app as main_app
from app.persistent_publications import authority_path
from app.provider_connections import route_pref_path
from app.store import document_path
from app.task_center import assignment_path, task_path
from app.task_erasure import _belongs
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.task_center import (
    assignment_id,
    plan_assignment,
    plan_task_rules,
    scheduled_occurrence,
)

ROUTINE_ID = "rt_DispatchTestRoutine0001"
CLAUDE_FIRE_URL = f"https://{CLAUDE_FIRE_HOST}/v1/claude_code/routines/{ROUTINE_ID}/fire"


def _synthetic_claude_token() -> str:
    return "sk-" + "ant-oat01-" + "synthetic_dispatch_token_12345"


def _synthetic_api_key(provider: str) -> str:
    return f"synthetic_{provider}_api_key_9999012345"


class ProviderDispatchTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {}))
        self.exec_fx = exec_cases.ByokAndGeminiTrialExecutorTests()
        self.exec_fx.setUp()
        self.addCleanup(self.exec_fx.doCleanups)
        self.store = self.exec_fx.store
        self.fx = self.exec_fx.fx
        self.f = self.exec_fx.f
        self.callback_key = base64.b64encode(b"w" * 32).decode("ascii")
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HUB_CHATGPT_WORK_EVENTS_ENABLED": "1",
                    "HUB_CLAUDE_ROUTINE_ENABLED": "1",
                    "HUB_WORK_CALLBACK_KEY": self.callback_key,
                },
            )
        )

    def _sign_schedule_and_assignment(
        self,
        task_id: str,
        provider: str,
        info: dict,
        *,
        op_prefix: str,
        execution_route: str | None = None,
        model_id: str | None = None,
        planned_def: dict | None = None,
    ) -> tuple[dict, dict, str]:
        if planned_def is None:
            sched = {
                "frequency": "daily",
                "days": [],
                "timeZone": "UTC",
                "localTime": "00:20",
                "effectiveFrom": self.fx.now,
                "graceMinutes": 180,
                "dstGap": "skip",
                "dstFold": "first",
            }
            rules_ctrl = self.f.sign(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": "folioview.task-center.v1",
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "artifactType": "task_center_control",
                    "action": "set_rules",
                    "rootKeyId": self.f.root_id,
                    "deviceSigningKeyId": self.f.kid("device_sig"),
                    "registrySequence": self.f.registry.registry_sequence,
                    "checkpointDigest": self.f.registry.checkpoint_digest,
                    "keyEpoch": self.f.registry.key_epoch,
                    "issuedAt": self.fx.now,
                    "stableOperationId": f"{op_prefix}_rules_000000000001",
                    "expectedDefinitionVersion": 0,
                    "expectedAssignmentVersion": None,
                    "assignmentId": None,
                    "schedule": sched,
                    "assignment": None,
                    "intent": None,
                    "taskVersion": 1,
                    "executionEpoch": 1,
                },
                "device_sig",
            )
            planned_def = plan_task_rules(
                rules_ctrl,
                registry=self.f.registry,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                task_id=task_id,
                task_version=1,
                execution_epoch=1,
                current_definition=None,
                now=self.fx.now,
            )
        else:
            rules_ctrl = None
        aid = assignment_id(self.f.owner, self.f.vault, task_id, info["slotId"])
        slot = self.exec_fx.provider_service.state(UID, self.f.vault, provider)["slot"]
        ident_row = self.store.transact(
            lambda u: u.get(
                document_path(
                    "hub_agent_identities", self.f.owner, self.f.vault, info["connectionId"]
                )
            )
        )
        auth_fp = "b" * 64
        assign_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": "folioview.task-center.v1",
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "taskId": task_id,
            "artifactType": "task_center_control",
            "action": "set_assignment",
            "rootKeyId": self.f.root_id,
            "deviceSigningKeyId": self.f.kid("device_sig"),
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
            "stableOperationId": f"{op_prefix}_assign_{provider}_00000001",
            "expectedDefinitionVersion": planned_def["definitionVersion"],
            "expectedAssignmentVersion": 0,
            "assignmentId": aid,
            "schedule": None,
            "assignment": {
                "slotId": info["slotId"],
                "provider": provider,
                "slotGeneration": slot["slotGeneration"],
                "credential": slot["currentCredential"],
                "agentId": info["agentId"],
                "authorityFingerprint": auth_fp,
                **({"executionRoute": execution_route} if execution_route else {}),
                **({"modelId": model_id} if model_id else {}),
            },
            "intent": None,
            "taskVersion": 1,
            "executionEpoch": 1,
        }
        assign_ctrl = self.f.sign(assign_payload, "device_sig")
        planned_assign = plan_assignment(
            assign_ctrl,
            registry=self.f.registry,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            task_id=task_id,
            current_definition=planned_def,
            current_assignment=None,
            current_slot=slot,
            current_identity=ident_row["identity"],
            now=self.fx.now,
        )
        return planned_def, rules_ctrl, planned_assign, assign_ctrl, aid

    def test_route_precedence_manual_task_connection_wallet_safe_default(self):
        info = self.exec_fx.enroll_slot("muse", with_kms_server_keys=True)
        self.exec_fx.byok_creds.bind_key(
            UID,
            self.f.vault,
            "muse",
            _synthetic_api_key("muse"),
            default_model_id="muse-spark",
        )

        # Mark muse connection as mcp_v4 with tokenSealedAgentKeys so BOTH MCP + BYOK are active
        def make_dual_track(unit):
            cpath = document_path("hub_oauth_connections", self.f.owner, info["connectionId"])
            conn = unit.get(cpath)
            unit.put(cpath, {**conn, "transportKind": "mcp_v4"})

        self.store.transact(make_dual_track)
        self.exec_fx.create_owner_task("task_prec_01", resources=[])
        planned_def, _rules_ctrl, base_assign, _assign_ctrl, _ = self._sign_schedule_and_assignment(
            "task_prec_01", "muse", info, op_prefix="prec"
        )

        def check_precedence(unit):
            # 1. Both mcp_v4 + BYOK active -> MUST default to "mcp" (wallet-safe!)
            self.assertEqual(
                provider_dispatch.resolve_execution_route(
                    unit, self.f.owner, self.f.vault, "muse", base_assign
                ),
                ("mcp", None),
            )

            # 2. Connection preferredRoute="api_key" selects api_key + defaultModelId
            unit.put(
                route_pref_path(self.f.owner, self.f.vault, "muse"),
                {
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "provider": "muse",
                    "slotId": info["slotId"],
                    "preferredRoute": "api_key",
                },
            )
            self.assertEqual(
                provider_dispatch.resolve_execution_route(
                    unit, self.f.owner, self.f.vault, "muse", base_assign
                ),
                ("api_key", "muse-spark"),
            )

            # 3. Task assignment executionRoute="mcp" overrides connection preferredRoute
            task_mcp = {**base_assign, "executionRoute": "mcp"}
            self.assertEqual(
                provider_dispatch.resolve_execution_route(
                    unit, self.f.owner, self.f.vault, "muse", task_mcp
                ),
                ("mcp", None),
            )

            # 4. Manual override beats task assignment and forwards manual modelId
            self.assertEqual(
                provider_dispatch.resolve_execution_route(
                    unit,
                    self.f.owner,
                    self.f.vault,
                    "muse",
                    task_mcp,
                    manual_route="api_key",
                    manual_model_id="muse-wonder",
                ),
                ("api_key", "muse-wonder"),
            )

        self.store.transact(check_precedence)

    def test_scheduled_byok_gemini_trial_exhaustion_and_task_erasure_belongs(self):
        # 1. Muse scheduled BYOK with serverSealedAgentKeys & explicit model override
        m_info = self.exec_fx.enroll_slot("muse", with_kms_server_keys=True)
        self.exec_fx.byok_creds.bind_key(
            UID,
            self.f.vault,
            "muse",
            _synthetic_api_key("muse"),
            default_model_id="muse-spark",
        )
        # 2. Gemini scheduled platform_trial
        g_info = self.exec_fx.enroll_slot("gemini", with_kms_server_keys=True)

        task_id = "task_dispatch_multi_01"
        self.exec_fx.create_owner_task(task_id, resources=[])
        planned_def, rules_ctrl, m_assign, m_ctrl, m_aid = self._sign_schedule_and_assignment(
            task_id,
            "muse",
            m_info,
            op_prefix="multi",
            execution_route="api_key",
            model_id="muse-wonder",
        )
        _, _, g_assign, g_ctrl, g_aid = self._sign_schedule_and_assignment(
            task_id,
            "gemini",
            g_info,
            op_prefix="multi",
            execution_route="platform_trial",
            planned_def=planned_def,
        )

        # Store task definition + assignments + orchestrated task plaintext for scheduled BYOK/trial
        def seed_task(unit):
            unit.put(authority_path(self.f.owner, self.f.vault, task_id), {"taskCenter": True})
            unit.put(
                task_path(self.f.owner, self.f.vault, task_id),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": sorted([m_aid, g_aid]),
                    "legacyHead": None,
                },
            )
            unit.put(
                assignment_path(self.f.owner, self.f.vault, task_id, m_aid),
                {"assignment": m_assign, "control": m_ctrl},
            )
            unit.put(
                assignment_path(self.f.owner, self.f.vault, task_id, g_aid),
                {"assignment": g_assign, "control": g_ctrl},
            )
            unit.put(
                document_path("hub_agent_orchestrated_tasks", self.f.owner, self.f.vault, task_id),
                {
                    "taskId": task_id,
                    "ownerSubject": self.f.owner,
                    "status": "active",
                    "name": "Muse + Gemini Trial Daily",
                    "instructions": "Compare AI semiconductor moat.",
                    "language": "en",
                    "resourceBindings": [],
                },
            )
            provider_dispatch.schedule_task(
                unit,
                self.f.owner,
                self.f.vault,
                task_id,
                planned_def,
                [m_aid, g_aid],
                self.fx.now,
            )

        self.store.transact(seed_task)

        occ = scheduled_occurrence(planned_def, local_date="1970-01-01", now=1210)
        self.fx.now = occ["scheduledAt"] + 10
        due_paths = self.store.due_work(self.fx.now)
        self.assertEqual(len(due_paths), 2)
        for p in due_paths:
            row = self.store.transact(lambda u, p=p: u.get(p))
            self.assertTrue(
                _belongs(None, "hub_work_dispatch", p, row, self.f.owner, self.f.vault, task_id)
            )

        drained = provider_dispatch.drain(
            self.store,
            clock=lambda: self.fx.now,
            byok_executor_factory=lambda: self.exec_fx.byok_exec,
        )
        self.assertEqual(drained, {"processed": 2, "failed": 0})
        muse_posts = [
            c for c in self.exec_fx.calls if c[0] == PROVIDER_API_HOSTS["muse"] and c[1] == "POST"
        ]
        self.assertEqual(len(muse_posts), 1)
        self.assertEqual(muse_posts[0][3]["model"], "muse-wonder")
        self.assertEqual(self.store.due_work(self.fx.now), [])

        # Owner /manual must NEVER stage server-side BYOK or platform_trial jobs!
        staged_manual = self.store.transact(
            lambda u: provider_dispatch.manual(
                u,
                [m_assign, g_assign],
                {
                    "contractVersion": CONTRACT_VERSION,
                    "requestId": "req_no_byok_stage_01",
                    "taskId": task_id,
                    "acceptedAt": self.fx.now,
                    "expiresAt": self.fx.now + 900,
                },
            )
        )
        self.assertEqual(staged_manual, [])

        # When Gemini global pool is exhausted (1/1 used), trial completes with 0 retries
        task2_id = "task_dispatch_trial_exhausted"
        self.exec_fx.create_owner_task(task2_id, resources=[])
        with patch.dict(os.environ, {"HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT": "1"}):
            t2_rules = self.f.sign(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": "folioview.task-center.v1",
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "taskId": task2_id,
                    "artifactType": "task_center_control",
                    "action": "set_rules",
                    "rootKeyId": self.f.root_id,
                    "deviceSigningKeyId": self.f.kid("device_sig"),
                    "registrySequence": self.f.registry.registry_sequence,
                    "checkpointDigest": self.f.registry.checkpoint_digest,
                    "keyEpoch": self.f.registry.key_epoch,
                    "issuedAt": self.fx.now,
                    "stableOperationId": "exh_rules_op_0000000000001",
                    "expectedDefinitionVersion": 0,
                    "expectedAssignmentVersion": None,
                    "assignmentId": None,
                    "schedule": {
                        "frequency": "daily",
                        "days": [],
                        "timeZone": "UTC",
                        "localTime": "00:25",
                        "effectiveFrom": self.fx.now,
                        "graceMinutes": 180,
                        "dstGap": "skip",
                        "dstFold": "first",
                    },
                    "assignment": None,
                    "intent": None,
                    "taskVersion": 1,
                    "executionEpoch": 1,
                },
                "device_sig",
            )
            pdef2 = plan_task_rules(
                t2_rules,
                registry=self.f.registry,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                task_id=task2_id,
                task_version=1,
                execution_epoch=1,
                current_definition=None,
                now=self.fx.now,
            )
            _, _, g2_assign, g2_ctrl, g2_aid = self._sign_schedule_and_assignment(
                task2_id,
                "gemini",
                g_info,
                op_prefix="exh",
                execution_route="platform_trial",
                planned_def=pdef2,
            )

            def seed_task2(unit):
                unit.put(authority_path(self.f.owner, self.f.vault, task2_id), {"taskCenter": True})
                unit.put(
                    task_path(self.f.owner, self.f.vault, task2_id),
                    {
                        "definition": pdef2,
                        "control": t2_rules,
                        "assignmentIds": [g2_aid],
                        "legacyHead": None,
                    },
                )
                unit.put(
                    assignment_path(self.f.owner, self.f.vault, task2_id, g2_aid),
                    {"assignment": g2_assign, "control": g2_ctrl},
                )
                provider_dispatch.schedule_task(
                    unit, self.f.owner, self.f.vault, task2_id, pdef2, [g2_aid], self.fx.now
                )

            self.store.transact(seed_task2)
            self.fx.now = 1510  # 1970-01-01T00:25:10Z
            g_job = provider_dispatch.job_path(
                self.f.owner,
                self.f.vault,
                task2_id,
                provider_dispatch.job_key("scheduled", "", "gemini"),
            )
            self.assertIn(g_job, self.store.due_work(self.fx.now))
            calls_before = len(self.exec_fx.calls)
            out = provider_dispatch.dispatch(
                self.store,
                g_job,
                clock=lambda: self.fx.now,
                byok_executor_factory=lambda: self.exec_fx.byok_exec,
            )
            self.assertIsNone(out)
            self.assertEqual(len(self.exec_fx.calls), calls_before)
            self.assertNotIn(g_job, self.store.due_work(self.fx.now))

    def test_scheduled_byok_and_trial_claims_hold_120s_lease_against_overlap(self):
        g_info = self.exec_fx.enroll_slot("gemini", with_kms_server_keys=True)
        task_id = "task_dispatch_lease_01"
        self.exec_fx.create_owner_task(task_id, resources=[])
        planned_def, rules_ctrl, g_assign, g_ctrl, g_aid = self._sign_schedule_and_assignment(
            task_id,
            "gemini",
            g_info,
            op_prefix="lease",
            execution_route="platform_trial",
        )

        def seed(unit):
            unit.put(authority_path(self.f.owner, self.f.vault, task_id), {"taskCenter": True})
            unit.put(
                task_path(self.f.owner, self.f.vault, task_id),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": [g_aid],
                    "legacyHead": None,
                },
            )
            unit.put(
                assignment_path(self.f.owner, self.f.vault, task_id, g_aid),
                {"assignment": g_assign, "control": g_ctrl},
            )
            provider_dispatch.schedule_task(
                unit, self.f.owner, self.f.vault, task_id, planned_def, [g_aid], self.fx.now
            )

        self.store.transact(seed)
        self.fx.now = 1510
        g_job = provider_dispatch.job_path(
            self.f.owner,
            self.f.vault,
            task_id,
            provider_dispatch.job_key("scheduled", "", "gemini"),
        )
        observed_lease = {}

        class SlowExecutor:
            def execute_scheduled(self_inner, *args, **kwargs):
                row = self.store.transact(lambda u: u.get(g_job))
                observed_lease["dueAt"] = row["dueAt"]
                raise OSError("transient")

        out = provider_dispatch.dispatch(
            self.store,
            g_job,
            clock=lambda: self.fx.now,
            byok_executor_factory=lambda: SlowExecutor(),
        )
        self.assertEqual(out["outcome"], "transient_error")
        self.assertEqual(observed_lease["dueAt"], 1510 + 120)

    def test_internal_scheduler_gate_uses_unified_scheduler_enabled(self):
        aud = "https://hub.example"
        with (
            patch.dict(
                os.environ,
                {
                    "HUB_CHATGPT_WORK_EVENTS_ENABLED": "0",
                    "HUB_BYOK_DISPATCH_ENABLED": "1",
                    "HUB_GEMINI_TRIAL_ENABLED": "0",
                    "HUB_CLAUDE_ROUTINE_ENABLED": "0",
                    "HUB_SERVICE_AUDIENCE": aud,
                    "HUB_WORK_SCHEDULER_SUBJECT": "12345",
                    "HUB_WORK_SCHEDULER_EMAIL": "sched@example.iam.gserviceaccount.com",
                },
            ),
            TestClient(main_app) as client,
        ):
            res = client.post(
                "/internal/v2/chatgpt-work/dispatch",
                headers={"X-FolioView-Contract": CONTRACT_VERSION},
                json={"contractVersion": CONTRACT_VERSION},
            )
            self.assertEqual(res.status_code, 401)
            self.assertEqual(
                work_verifier(aud, "12345", "sched@example.iam.gserviceaccount.com")._audience,
                aud + "/internal/v2/chatgpt-work/dispatch",
            )

    def test_gemini_trial_first_with_api_key_fallback_on_exhaustion(self):
        from app.gemini_trial_executor import month_key, trial_usage_path

        g_info = self.exec_fx.enroll_slot("gemini", with_kms_server_keys=True)
        self.exec_fx.byok_creds.bind_key(
            UID,
            self.f.vault,
            "gemini",
            _synthetic_api_key("gemini"),
            default_model_id="gemini-4-carbon",
        )
        task_id = "task_gemini_trial_first_01"
        self.exec_fx.create_owner_task(task_id, resources=[])
        planned_def, rules_ctrl, g_assign, g_ctrl, g_aid = self._sign_schedule_and_assignment(
            task_id,
            "gemini",
            g_info,
            op_prefix="tfirst",
            execution_route=None,
        )

        # 1. With free trial quota remaining, Gemini defaults to platform_trial even with API key.
        with patch.dict(
            os.environ,
            {
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT": "5",
                "HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT": "60",
            },
        ):
            self.store.transact(
                lambda u: self.assertEqual(
                    provider_dispatch.resolve_execution_route(
                        u, self.f.owner, self.f.vault, "gemini", g_assign, now=self.fx.now
                    ),
                    ("platform_trial", "gemini-4-hydrogen"),
                )
            )
            # Explicit manual override to api_key still uses api_key + defaultModelId.
            self.store.transact(
                lambda u: self.assertEqual(
                    provider_dispatch.resolve_execution_route(
                        u,
                        self.f.owner,
                        self.f.vault,
                        "gemini",
                        g_assign,
                        manual_route="api_key",
                        now=self.fx.now,
                    ),
                    ("api_key", "gemini-4-carbon"),
                )
            )

            # 2. Seed scheduled assignment on platform_trial, exhaust quota -> fallback api_key.
            trial_assign = {**g_assign, "executionRoute": "platform_trial"}
            month = month_key(self.fx.now)

            def seed_exhausted(unit):
                unit.put(authority_path(self.f.owner, self.f.vault, task_id), {"taskCenter": True})
                unit.put(
                    task_path(self.f.owner, self.f.vault, task_id),
                    {
                        "definition": planned_def,
                        "control": rules_ctrl,
                        "assignmentIds": [g_aid],
                        "legacyHead": None,
                    },
                )
                unit.put(
                    assignment_path(self.f.owner, self.f.vault, task_id, g_aid),
                    {"assignment": trial_assign, "control": g_ctrl},
                )
                unit.put(
                    document_path(
                        "hub_agent_orchestrated_tasks", self.f.owner, self.f.vault, task_id
                    ),
                    {
                        "taskId": task_id,
                        "ownerSubject": self.f.owner,
                        "status": "active",
                        "name": "Gemini Fallback Check",
                        "instructions": "Summarize NVDA.",
                        "language": "en",
                        "resourceBindings": [],
                    },
                )
                provider_dispatch.schedule_task(
                    unit, self.f.owner, self.f.vault, task_id, planned_def, [g_aid], self.fx.now
                )
                unit.put(
                    trial_usage_path(month),
                    {"month": month, "globalUsed": 5, "userUsed": {self.f.owner: 5}},
                )

            self.store.transact(seed_exhausted)
            self.fx.now = 1510
            g_job = provider_dispatch.job_path(
                self.f.owner,
                self.f.vault,
                task_id,
                provider_dispatch.job_key("scheduled", "", "gemini"),
            )
            calls_before = len(self.exec_fx.calls)
            out = provider_dispatch.dispatch(
                self.store,
                g_job,
                clock=lambda: self.fx.now,
                byok_executor_factory=lambda: self.exec_fx.byok_exec,
            )
            self.assertEqual(out["outcome"], "ok")
            self.assertEqual(out["route"], "api_key")
            self.assertEqual(len(self.exec_fx.calls), calls_before + 1)


class McpV4WorkEventsTests(unittest.IsolatedAsyncioTestCase):
    async def test_mcp_v4_exposes_chatgpt_work_events_when_configured(self):
        with patch.dict(
            os.environ,
            {
                "HUB_CHATGPT_WORK_EVENTS_ENABLED": "1",
                "HUB_WORK_CALLBACK_KEY": base64.b64encode(b"x" * 32).decode("ascii"),
            },
        ):
            fx = mcp_v4_cases.McpV4ServerTests()
            fx.setUp()
            self.addCleanup(fx.doCleanups)
            tok = fx.connect_provider(
                "https://chatgpt.com/connector_platform_oauth_redirect", "chatgpt_ev"
            )
            async with fx.mcp_app.router.lifespan_context(fx.mcp_app):
                async with httpx2.AsyncClient(
                    transport=httpx2.ASGITransport(app=fx.mcp_app),
                    base_url=mcp_v4_cases.PRIMARY,
                ) as http:
                    res = await http.post(
                        "/mcp/v4",
                        headers={
                            "host": "synthetic-hub.example",
                            "authorization": "Bearer " + tok["access_token"],
                            "accept": "application/json, text/event-stream",
                            "mcp-method": "events/list",
                            "mcp-protocol-version": "2026-07-28",
                        },
                        json={
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "events/list",
                            "params": {
                                "_meta": {
                                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                                    "io.modelcontextprotocol/clientCapabilities": {},
                                }
                            },
                        },
                    )
                    self.assertEqual(res.status_code, 200, res.text)
                    events = res.json()["result"]["events"]
                    self.assertEqual(events, [work_events.DEFINITION_V4])
                    desc = events[0]["description"]
                    for v4_tool in ("begin_task_run", "read_task_inputs", "submit_task_report"):
                        self.assertIn(v4_tool, desc)
                    for legacy_token in (
                        "pendingManual",
                        "beginManual",
                        "dueAssigned",
                        "beginAssigned",
                        "publicationId",
                    ):
                        self.assertNotIn(legacy_token, desc)
