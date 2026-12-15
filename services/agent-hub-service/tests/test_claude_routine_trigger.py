"""Tests for Claude Pro/Max Routine /fire trigger parsing, routes, and graceful downgrade."""

import base64
import json
import os
import unittest
from unittest.mock import patch

import test_mcp_v4_server as mcp_v4_cases
from fastapi.testclient import TestClient
from fixtures import UID

from app import provider_dispatch
from app.api import require_owner
from app.byok_routes import get_claude_routine_trigger, provider_byok_router
from app.claude_routine_trigger import (
    CLAUDE_FIRE_HOST,
    ClaudeRoutineTriggerService,
    fire_claude_routine,
    parse_claude_routine_input,
    unseal_claude_trigger,
)
from app.persistent_publications import authority_path
from app.provider_connection_routes import get_provider_service
from app.provider_connection_routes import router as provider_connection_router
from app.provider_connections import ProviderConnectionService, webhook_path
from app.store import document_path
from app.task_center import assignment_path, task_path
from app.tasks import TaskService
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.task_center import (
    assignment_id,
    plan_assignment,
    plan_task_rules,
    scheduled_occurrence,
)

ROUTINE_ID = "rt_01AbCdEfGhIjKlMnOpQrStUvWx"
CLAUDE_FIRE_URL = f"https://{CLAUDE_FIRE_HOST}/v1/claude_code/routines/{ROUTINE_ID}/fire"


def _synthetic_claude_token(suffix: str = "01") -> str:
    return "sk-" + "ant-oat01-" + f"synthetic_routine_token_{suffix}_abcdef"


class ClaudeRoutineTriggerTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {}))
        self.v4 = mcp_v4_cases.McpV4ServerTests()
        self.v4.setUp()
        self.addCleanup(self.v4.doCleanups)
        self.store = self.v4.store
        self.fx = self.v4.fx
        self.f = self.v4.f
        self.callback_key = base64.b64encode(b"k" * 32).decode("ascii")
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HUB_PERSISTENT_EXECUTION_ENABLED": "1",
                    "HUB_CHATGPT_WORK_EVENTS_ENABLED": "1",
                    "HUB_CLAUDE_ROUTINE_ENABLED": "1",
                    "HUB_WORK_CALLBACK_KEY": self.callback_key,
                },
            )
        )
        self.v4.mcp_app.include_router(provider_byok_router)
        self.v4.mcp_app.include_router(provider_connection_router)

    def _headers(self):
        return {"X-FolioView-Contract": CONTRACT_VERSION}

    def test_curl_parser_and_strict_host_pinning(self):
        token = _synthetic_claude_token("parser")
        curl = (
            f"curl -X POST \\\n"
            f"  '{CLAUDE_FIRE_URL}' \\\n"
            f"  -H 'anthropic-version: 2023-06-01' \\\n"
            f"  --header='Authorization: Bearer {token}' \\\n"
            f'  -d \'{{"text":"test"}}\''
        )
        url, rid, parsed_token = parse_claude_routine_input(curl_command=curl)
        self.assertEqual((url, rid, parsed_token), (CLAUDE_FIRE_URL, ROUTINE_ID, token))

        pair_url, pair_rid, pair_token = parse_claude_routine_input(
            url=CLAUDE_FIRE_URL, token=token
        )
        self.assertEqual((pair_url, pair_rid, pair_token), (CLAUDE_FIRE_URL, ROUTINE_ID, token))

        for bad in (
            {"curl_command": curl, "url": CLAUDE_FIRE_URL, "token": token},
            {
                "url": f"https://evil.example/{CLAUDE_FIRE_HOST}/v1/claude_code/routines/{ROUTINE_ID}/fire",
                "token": token,
            },
            {"url": CLAUDE_FIRE_URL + "?redirect=https://evil.example", "token": token},
            {"url": CLAUDE_FIRE_URL + "#frag", "token": token},
            {"url": f"https://{CLAUDE_FIRE_HOST}/v1/messages", "token": token},
            {"url": CLAUDE_FIRE_URL, "token": "not_an_oat01_token_value"},
        ):
            with self.assertRaises(ContractError):
                parse_claude_routine_input(**bad)

        captured = []

        def fake_transport(host, method, path, headers, body_bytes, timeout):
            captured.append((host, method, path, headers, json.loads(body_bytes.decode("utf-8"))))
            return 200, {"ok": True}

        status, _ = fire_claude_routine(
            CLAUDE_FIRE_URL,
            token,
            task_id="task_wake_only",
            trigger_id="trig_wake_01",
            kind="scheduled",
            transport=fake_transport,
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(captured), 1)
        host, method, path, headers, body = captured[0]
        self.assertEqual(host, CLAUDE_FIRE_HOST)
        self.assertEqual(method, "POST")
        self.assertEqual(path, f"/v1/claude_code/routines/{ROUTINE_ID}/fire")
        self.assertEqual(headers["anthropic-beta"], "experimental-cc-routine-2026-04-01")
        self.assertEqual(
            (body["taskId"], body["triggerId"], body["kind"]),
            ("task_wake_only", "trig_wake_01", "scheduled"),
        )
        self.assertNotIn("holdings", body)

    def test_routes_write_only_sealing_and_graceful_429_401_downgrade_auto_restore(self):
        conn_info = self.v4.connect_provider(
            "https://claude.ai/api/mcp/auth_callback", "claude_trigger"
        )
        prov_svc = ProviderConnectionService(
            self.store,
            audience=mcp_v4_cases.PRIMARY,
            client_ids=[conn_info["clientId"]],
            clock=lambda: self.fx.now,
        )
        trigger_svc = ClaudeRoutineTriggerService(self.store, clock=lambda: self.fx.now)
        self.v4.mcp_app.dependency_overrides[get_claude_routine_trigger] = lambda: trigger_svc
        self.v4.mcp_app.dependency_overrides[get_provider_service] = lambda: prov_svc
        self.v4.mcp_app.dependency_overrides[require_owner] = lambda: type(
            "OwnerUser", (), {"uid": UID}
        )()

        # Schedule an active Claude MCP task using the real connected Claude slot
        summary_init = prov_svc.summary_v2(UID, self.f.vault)
        claude_slot = summary_init["providers"]["claude"]["slot"]
        slot_id = claude_slot["slotId"]
        cred_ref = claude_slot["currentCredential"]

        from folioview_shared.encrypted.crypto import _signed_parts
        from folioview_shared.encrypted.envelope import parse_carrier

        task_id = "task_claude_sched_01"
        body = self.f.task_body(task=task_id, resources=[])
        carrier = parse_carrier(body["envelope"], contract_header=CONTRACT_VERSION)
        _, msg = _signed_parts(carrier["signedObject"])
        TaskService(self.store, self.v4.catalogue, clock=lambda: self.fx.now).create(
            UID, body, msg["context"]["stableOperationId"], self.f.kid("device_sig")
        )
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
                "stableOperationId": "claude_rules_op_0000000001",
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
        aid = assignment_id(self.f.owner, self.f.vault, task_id, slot_id)
        ident_row = self.store.transact(
            lambda u: u.get(
                document_path(
                    "hub_agent_identities",
                    self.f.owner,
                    self.f.vault,
                    cred_ref["connectionId"],
                )
            )
        )
        assign_ctrl = self.f.sign(
            {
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
                "stableOperationId": "claude_assign_op_000000001",
                "expectedDefinitionVersion": planned_def["definitionVersion"],
                "expectedAssignmentVersion": 0,
                "assignmentId": aid,
                "schedule": None,
                "assignment": {
                    "slotId": slot_id,
                    "provider": "claude",
                    "slotGeneration": claude_slot["slotGeneration"],
                    "credential": cred_ref,
                    "agentId": conn_info["agentId"],
                    "authorityFingerprint": "a" * 64,
                    "executionRoute": "mcp",
                },
                "intent": None,
                "taskVersion": 1,
                "executionEpoch": 1,
            },
            "device_sig",
        )
        planned_assign = plan_assignment(
            assign_ctrl,
            registry=self.f.registry,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            task_id=task_id,
            current_definition=planned_def,
            current_assignment=None,
            current_slot=claude_slot,
            current_identity=ident_row["identity"],
            now=self.fx.now,
        )

        def write_task(unit):
            unit.put(authority_path(self.f.owner, self.f.vault, task_id), {"taskCenter": True})
            unit.put(
                task_path(self.f.owner, self.f.vault, task_id),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": [aid],
                    "legacyHead": None,
                },
            )
            unit.put(
                assignment_path(self.f.owner, self.f.vault, task_id, aid),
                {"assignment": planned_assign, "control": assign_ctrl},
            )

        self.store.transact(write_task)

        token_a = _synthetic_claude_token("alpha")
        token_b = _synthetic_claude_token("bravo")

        with TestClient(self.v4.mcp_app, base_url=mcp_v4_cases.PRIMARY) as client:
            save = client.put(
                f"/api/v3/provider-connections/{self.f.vault}/claude/routine-trigger",
                headers=self._headers(),
                json={
                    "contractVersion": CONTRACT_VERSION,
                    "curlCommand": f"curl '{CLAUDE_FIRE_URL}' -H 'Authorization: Bearer {token_a}'",
                },
            )
            self.assertEqual(save.status_code, 200, save.text)
            saved_body = save.json()
            self.assertTrue(saved_body["configured"])
            self.assertEqual(saved_body["autoWakeStatus"], "active")
            self.assertEqual(saved_body["routineId"], ROUTINE_ID)
            self.assertEqual(saved_body["tokenHint"], f"••••{token_a[-4:]}")
            self.assertNotIn(token_a, save.text)
            self.assertNotIn(CLAUDE_FIRE_URL, save.text)

            raw_row = self.store.transact(
                lambda u: u.get(webhook_path(self.f.owner, self.f.vault, "claude"))
            )
            self.assertIsNotNone(raw_row)
            self.assertNotIn(token_a, json.dumps(raw_row))
            unsealed = unseal_claude_trigger(
                webhook_path(self.f.owner, self.f.vault, "claude"),
                raw_row["sealed"],
                routine_id=ROUTINE_ID,
            )
            self.assertEqual(unsealed["token"], token_a)

            summary_active = client.get(
                f"/api/v3/provider-connections/{self.f.vault}/summary?version=2",
                headers=self._headers(),
            ).json()
            claude_proj = summary_active["providers"]["claude"]
            self.assertEqual(claude_proj["dispatchMode"], "auto_wake")
            self.assertEqual(claude_proj["autoWakeStatus"], "active")
            self.assertTrue(claude_proj["tracks"]["mcp"])
            self.assertNotIn(token_a, json.dumps(claude_proj))

            # Advance time to due window and simulate 429 Pro rate limit
            occ = scheduled_occurrence(planned_def, local_date="1970-01-01", now=1210)
            self.fx.now = occ["scheduledAt"] + 10
            job = provider_dispatch.job_path(
                self.f.owner,
                self.f.vault,
                task_id,
                provider_dispatch.job_key("scheduled", "", "claude"),
            )
            self.assertIn(job, self.store.due_work(self.fx.now))

            res_429 = provider_dispatch.dispatch(
                self.store,
                job,
                clock=lambda: self.fx.now,
                fire_claude=lambda *a, **kw: (429, {"error": "rate_limit_exceeded"}),
            )
            self.assertEqual(res_429["outcome"], "quota_limited")
            self.assertEqual(self.store.due_work(self.fx.now), [])

            summary_429 = client.get(
                f"/api/v3/provider-connections/{self.f.vault}/summary?version=2",
                headers=self._headers(),
            ).json()["providers"]["claude"]
            self.assertEqual(summary_429["autoWakeStatus"], "quota_limited")
            self.assertEqual(summary_429["dispatchMode"], "conversational_pickup")
            self.assertTrue(summary_429["tracks"]["mcp"])

            # Auto-restore on valid save, then verify 401 -> needs_relink without dropping MCP
            re_save = client.put(
                f"/api/v3/provider-connections/{self.f.vault}/claude/routine-trigger",
                headers=self._headers(),
                json={
                    "contractVersion": CONTRACT_VERSION,
                    "url": CLAUDE_FIRE_URL,
                    "token": token_b,
                },
            )
            self.assertEqual(re_save.status_code, 200)
            self.assertEqual(re_save.json()["autoWakeStatus"], "active")

            # Seed an active waiting manual intent and stage its Claude wake job
            from app.manual_intents import intent_path, queue_path

            req_id = "op_manual_claude_401_00001"
            manual_ctrl = self.f.sign(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": "folioview.task-center.v1",
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "artifactType": "task_center_control",
                    "action": "manual_intent",
                    "rootKeyId": self.f.root_id,
                    "deviceSigningKeyId": self.f.kid("device_sig"),
                    "registrySequence": self.f.registry.registry_sequence,
                    "checkpointDigest": self.f.registry.checkpoint_digest,
                    "keyEpoch": self.f.registry.key_epoch,
                    "issuedAt": self.fx.now,
                    "stableOperationId": req_id,
                    "expectedDefinitionVersion": planned_def["definitionVersion"],
                    "expectedAssignmentVersion": None,
                    "assignmentId": None,
                    "schedule": None,
                    "assignment": None,
                    "intent": {
                        "expiresAt": self.fx.now + 600,
                        "assignments": [
                            {
                                "assignmentId": aid,
                                "assignmentVersion": planned_assign["assignmentVersion"],
                            }
                        ],
                    },
                    "taskVersion": 1,
                    "executionEpoch": 1,
                },
                "device_sig",
            )
            receipt_m = {
                "contractVersion": CONTRACT_VERSION,
                "requestId": req_id,
                "taskId": task_id,
                "fingerprint": "c" * 64,
                "acceptedAt": self.fx.now,
                "expiresAt": self.fx.now + 600,
                "dispatchSupported": True,
                "continuation": "open_agent",
                "nativeScheduleAttested": False,
            }
            from app.task_center import center_reference

            def stage_manual_401(unit):
                unit.put(
                    intent_path(self.f.owner, self.f.vault, task_id, req_id),
                    {
                        "taskId": task_id,
                        "requestId": req_id,
                        "control": manual_ctrl,
                        "fingerprint": "c" * 64,
                        "createdAt": self.fx.now,
                        "expiresAt": self.fx.now + 600,
                        "assignments": [planned_assign],
                        "bindings": {aid: center_reference(planned_def, planned_assign)},
                        "progress": {
                            aid: {
                                "stage": "waiting",
                                "claimedAt": None,
                                "runId": None,
                                "resultId": None,
                            }
                        },
                        "cancelled": False,
                        "receipt": receipt_m,
                    },
                )
                unit.put(queue_path(self.f.owner, self.f.vault, task_id), {"ids": [req_id]})
                return provider_dispatch.manual(unit, [planned_assign], receipt_m)

            (m_job,) = self.store.transact(stage_manual_401)
            res_401 = provider_dispatch.dispatch(
                self.store,
                m_job,
                clock=lambda: self.fx.now,
                fire_claude=lambda *a, **kw: (401, {"error": "unauthorized"}),
            )
            self.assertEqual(res_401["outcome"], "needs_relink")
            status_401 = client.get(
                f"/api/v3/provider-connections/{self.f.vault}/claude/routine-trigger",
                headers=self._headers(),
            ).json()
            self.assertEqual(status_401["autoWakeStatus"], "needs_relink")
            self.assertEqual(status_401["lastErrorCode"], "http_401")

            # Renew connection expiry check passes; /mcp/v4 connection remains active
            conn_doc = self.store.transact(
                lambda u: u.get(
                    document_path("hub_oauth_connections", self.f.owner, conn_info["connectionId"])
                )
            )
            self.assertEqual(conn_doc["status"], "active")

            delete_res = client.delete(
                f"/api/v3/provider-connections/{self.f.vault}/claude/routine-trigger",
                headers=self._headers(),
            )
            self.assertEqual(delete_res.status_code, 200)
            self.assertFalse(delete_res.json()["configured"])
