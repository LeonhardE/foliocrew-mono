"""Tests for BYOK manual/scheduled runs, trilingual prompts, and Gemini 3/60 trial."""

import hashlib
import json
import os
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import test_persistent_identity_store as identities
from fastapi.testclient import TestClient
from fixtures import OTHER_UID, UID
from jwcrypto import jwe

from app.api import require_owner
from app.byok_credentials import (
    PROVIDER_API_HOSTS,
    ByokCipher,
    ByokCredentialService,
    _check_pinned_host,
)
from app.byok_executor import ByokExecutor
from app.byok_routes import get_byok_credentials, get_byok_executor
from app.gemini_trial_executor import (
    extract_gemini_text,
    gemini_generation_config,
    invoke_vertex_gemini,
    quota_status,
    reserve_trial_run,
    user_monthly_limit,
    vertex_host,
)
from app.main import app
from app.manual_intents import ManualOwnerService, intent_path, queue_path
from app.provider_connection_routes import get_provider_service
from app.provider_connections import ProviderConnectionService, sealed_keys_path
from app.resource_consents import ResourceConsentService
from app.store import SQLiteHubStore, document_path, private_resource_writer_fence_path
from app.task_center import assignment_path, center_reference, preparation_path, task_path
from app.task_center_routes import get_owner_center
from app.tasks import TaskService
from app.user_vault_authority import CurrentUserVault
from app.vaults import _current
from folioview_shared.encrypted.agent_credentials import AGENT_CREDENTIAL_PROFILE
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _private_key, _signed_parts, signing_input_fingerprint
from folioview_shared.encrypted.envelope import parse_carrier
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.persistent_content import (
    BINDING_FIELDS,
    CONTENT_PROFILE,
    seal_persistent_content,
)
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    provider_review_digest,
    provider_slot_id,
)
from folioview_shared.encrypted.sealed_agent_keys import seal_server_agent_keys
from folioview_shared.encrypted.task_center import (
    assignment_id,
    plan_assignment,
    plan_task_rules,
    scheduled_occurrence,
)
from folioview_shared.identity import owner_key

PRIMARY = "https://synthetic-hub.example"


def _private_jwk(key) -> dict:
    exported = key.export(private_key=True, as_dict=True)
    return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}


class ByokAndGeminiTrialExecutorTests(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.store = SQLiteHubStore(Path(scratch) / "byok_exec.sqlite3")
        self.fx = identities.PersistentAgentTests()
        self.fx.make_store = lambda: self.store
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.f = self.fx.f
        self.catalogue = SimpleNamespace(
            read=lambda uid: {
                "groups": [
                    {
                        "items": [
                            {
                                "ref": self.f.resource,
                                "state": "active",
                                "sourceEpoch": 1,
                                "revision": 1,
                            }
                        ]
                    }
                ]
            }
        )
        self.tasks = TaskService(self.store, self.catalogue, clock=lambda: self.fx.now)
        self.env = {
            "HUB_OAUTH_ENABLED": "1",
            "HUB_OAUTH_ISSUER": PRIMARY,
            "HUB_OAUTH_CONSENT_URL": PRIMARY + "/oauth/consent",
            "HUB_OAUTH_CLIENTS_JSON": json.dumps(
                [
                    {
                        "provider": "muse",
                        "clientId": "muse_client",
                        "redirectUris": ["https://muse.ai/oauth/callback"],
                        "tokenEndpointAuthMethod": "none",
                        "secretSha256": None,
                    }
                ]
            ),
            "HUB_PERSISTENT_TRANSPORT_ENABLED": "1",
            "HUB_PERSISTENT_MCP_ENABLED": "1",
            "HUB_PERSISTENT_PUBLICATIONS_ENABLED": "1",
            "HUB_PERSISTENT_EXECUTION_ENABLED": "1",
            "HUB_AGENT_OWNED_CREDENTIALS_ENABLED": "1",
            "HUB_PERSISTENT_RESOURCE_CONSENTS_ENABLED": "1",
            "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
            "HUB_TASK_CENTER_ENABLED": "1",
            "HUB_BYOK_DISPATCH_ENABLED": "1",
            "HUB_GEMINI_TRIAL_ENABLED": "1",
            "HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT": "3",
            "HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT": "60",
            "HUB_VERTEX_AI_PROJECT": "foliocrew-test-project",
            "HUB_VERTEX_AI_LOCATION": "northamerica-northeast1",
        }
        self.enterContext(patch.dict(os.environ, self.env))
        self.calls = []
        self.search_unsupported = False
        self.provider_service = ProviderConnectionService(
            self.store,
            audience=PRIMARY,
            client_ids=["muse_client"],
            clock=lambda: self.fx.now,
        )
        self.byok_creds = ByokCredentialService(
            self.store, clock=lambda: self.fx.now, transport=self._mock_transport
        )
        self.byok_exec = ByokExecutor(
            self.store,
            clock=lambda: self.fx.now,
            transport=self._mock_transport,
            token_provider=lambda: "synthetic_vertex_access_token",
            catalogue_factory=lambda: self.catalogue,
        )
        self.owner_center = ManualOwnerService(self.store, clock=lambda: self.fx.now)
        app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=UID)
        app.dependency_overrides[get_provider_service] = lambda: self.provider_service
        app.dependency_overrides[get_byok_credentials] = lambda: self.byok_creds
        app.dependency_overrides[get_byok_executor] = lambda: self.byok_exec
        app.dependency_overrides[get_owner_center] = lambda: self.owner_center
        self.addCleanup(lambda: app.dependency_overrides.pop(require_owner, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_provider_service, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_byok_credentials, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_byok_executor, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_owner_center, None))
        self.client = self.enterContext(TestClient(app, base_url=PRIMARY))
        self.headers = {"X-FolioView-Contract": CONTRACT_VERSION}

    def _mock_transport(self, host, method, path, headers, body_bytes, timeout):
        payload = json.loads(body_bytes.decode("utf-8")) if body_bytes else {}
        self.calls.append((host, method, path, payload))
        if method == "GET" and path.endswith("/models"):
            if host == PROVIDER_API_HOSTS["gemini"]:
                return 200, {
                    "models": [
                        {
                            "name": "models/gemini-4-carbon",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/gemini-4-hydrogen",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                    ]
                }
            if host == PROVIDER_API_HOSTS["claude"]:
                return 200, {"data": [{"id": "claude-opus-5-5"}, {"id": "claude-sonnet-5-5"}]}
            if host == PROVIDER_API_HOSTS["chatgpt"]:
                return 200, {"data": [{"id": "gpt-6.2-astra"}, {"id": "gpt-6.2-sol"}]}
            return 200, {
                "data": [
                    {"id": "muse-spark", "display_name": "Muse Spark"},
                    {"id": "muse-wonder", "display_name": "Muse Wonder"},
                ]
            }
        if method == "POST":
            if "tools" in payload and self.search_unsupported:
                return 400, {"error": {"message": "search tool unsupported"}}
            if host == vertex_host():
                return 200, {
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    {
                                        "text": "## Vertex 试用分析\n当前组合结构稳健，参考 [SEC](https://sec.example/report)."
                                    }
                                ]
                            }
                        }
                    ]
                }
            if host == PROVIDER_API_HOSTS["gemini"]:
                if payload.get("contents", [{}])[0].get("parts", [{}])[0].get("text") == "ping":
                    return 200, {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
                return 200, {
                    "candidates": [
                        {"content": {"parts": [{"text": "## Gemini 繁体報告\n繁體中文結論完成。"}]}}
                    ]
                }
            if host == PROVIDER_API_HOSTS["claude"]:
                return 200, {
                    "content": [{"type": "text", "text": "## Claude Brief\nClaude analysis ok."}]
                }
            if host == PROVIDER_API_HOSTS["chatgpt"]:
                return 200, {"output_text": "## GPT Brief\nOpenAI analysis ok."}
            if host == PROVIDER_API_HOSTS["muse"]:
                return 200, {
                    "choices": [{"message": {"content": "## Muse Brief\nMuse analysis ok."}}]
                }
        return 404, {}

    def enroll_slot(self, provider: str, *, with_kms_server_keys: bool = False) -> dict:
        client_id = f"direct_{provider}"
        connection_id = f"exec_conn_{provider}_01"
        sig_name = f"exec_{provider}_sig"
        enc_name = f"exec_{provider}_enc"
        agent_id = f"exec_agent_{provider}"
        self.fx.now += 1
        self.f.add_key(sig_name, "agent_sig", agent_id, connection_id)
        self.f.add_key(enc_name, "agent_enc", agent_id, connection_id)
        bundle = self.f.make_bundle(previous=self.f.registry, issued_at=self.fx.now)
        registry = self.f.verify(bundle, previous=self.f.registry, now=self.fx.now)
        version = self.store.transact(
            lambda u: _current(u, self.f.owner, self.fx.now, self.f.vault)[0]["version"]
        )
        self.fx.vaults.update_registry(
            UID,
            self.f.vault,
            {
                "contractVersion": CONTRACT_VERSION,
                "expectedVersion": version,
                "registryBundle": bundle,
            },
            f"exec_registry_update_{provider}_{self.fx.now:08d}",
        )
        self.f.bundle, self.f.registry = bundle, registry

        op_id = f"exec_enroll_op_{provider}_{self.fx.now:08d}"
        setup_intent_id = f"exec_setup_id_{provider}_{self.fx.now:08d}"
        bind_payload = {
            **self.fx.payload,
            "connectionId": connection_id,
            "clientId": client_id,
            "agentId": agent_id,
            "agentSigningKeyId": self.f.kid(sig_name),
            "agentEncryptionKeyId": self.f.kid(enc_name),
            "stableOperationId": op_id,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
        }
        binding = self.f.sign(bind_payload)
        cred_payload = {
            **bind_payload,
            "artifactType": "agent_credential_approve",
            "profile": AGENT_CREDENTIAL_PROFILE,
            "bindingFingerprint": signing_input_fingerprint(binding),
            "generation": 1,
            "previousCredentialFingerprint": None,
            "setupIntentId": setup_intent_id,
            "audience": PRIMARY,
            "expiresAt": self.fx.now + 2000,
        }
        cred_approval = self.f.sign(cred_payload, "device_sig")
        cred_fp = signing_input_fingerprint(cred_approval)
        state = self.provider_service.state(UID, self.f.vault, provider)
        review = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": provider_slot_id(self.f.owner, provider),
            "retiredCredentials": state["retirementCandidates"],
            "tasks": [],
        }
        slot = state["slot"]
        approval_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": review["slotId"],
            "artifactType": "provider_connection_update",
            "action": "activate",
            "rootKeyId": self.f.root_id,
            "expectedSlotVersion": slot["slotVersion"] if slot else 0,
            "expectedSlotGeneration": slot["slotGeneration"] if slot else 0,
            "previousCredentialFingerprint": slot["lastCredential"]["credentialFingerprint"]
            if slot
            else None,
            "candidateCredentialFingerprint": cred_fp,
            "reviewDigest": provider_review_digest(review),
            "setupIntentId": setup_intent_id,
            "deviceSigningKeyId": self.f.kid("device_sig"),
            "stableOperationId": op_id,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
        }
        cmd = {
            "approval": self.f.sign(approval_payload),
            "review": review,
            "credential": {"binding": binding, "approval": cred_approval},
        }
        if with_kms_server_keys:
            dek = secrets.token_bytes(32)
            env = seal_server_agent_keys(
                {
                    "privateSchemaVersion": 1,
                    "agentSigningKeyId": self.f.kid(sig_name),
                    "agentSigningPrivateJwk": _private_jwk(self.f.keys[sig_name]),
                    "agentEncryptionKeyId": self.f.kid(enc_name),
                    "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[enc_name]),
                },
                wrapping_key=dek,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                provider=provider,
                slot_id=review["slotId"],
                credential_fingerprint=cred_fp,
            )
            cipher = ByokCipher()
            kms_wrapped = cipher.seal_secret(
                dek,
                aad_bytes=cipher.server_wrapping_aad(
                    owner_subject=self.f.owner,
                    vault_id=self.f.vault,
                    provider=provider,
                    slot_id=review["slotId"],
                    credential_fingerprint=cred_fp,
                ),
            )
            cmd["serverSealedAgentKeys"] = env
            self.provider_service.enroll_direct_provider_slot(
                UID, self.f.vault, provider, cmd, op_id
            )

            def attach_kms(unit):
                path = sealed_keys_path(self.f.owner, self.f.vault, provider)
                row = unit.get(path)
                unit.put(path, {**row, "kmsWrappedServerKey": kms_wrapped})

            self.store.transact(attach_kms)
        else:
            self.provider_service.enroll_direct_provider_slot(
                UID, self.f.vault, provider, cmd, op_id
            )
        return {
            "connectionId": connection_id,
            "slotId": review["slotId"],
            "credFp": cred_fp,
            "agentId": agent_id,
            "clientId": client_id,
            "sigName": sig_name,
            "encName": enc_name,
        }

    def create_owner_task(self, task_id: str, resources=None) -> dict:
        selected = [{"ref": self.f.resource, "sourceEpoch": 1}] if resources is None else resources
        body = self.f.task_body(task=task_id, resources=selected)
        carrier = parse_carrier(body["envelope"], contract_header=CONTRACT_VERSION)
        _, message = _signed_parts(carrier["signedObject"])
        op_id = message["context"]["stableOperationId"]
        self.tasks.create(UID, body, op_id, self.f.kid("device_sig"))
        return body

    def test_manual_live_byok_across_all_four_providers_overrides_locale_and_zero_trial_spend(self):
        self.create_owner_task("task_manual_byok_01")
        for prov, secret in (
            ("gemini", "synthetic_gemini_exec_key_01"),
            ("claude", "synthetic_claude_exec_key_01"),
            ("chatgpt", "synthetic_openai_exec_key_01"),
            ("muse", "synthetic_muse_exec_key_01"),
        ):
            self.enroll_slot(prov, with_kms_server_keys=False)
            self.byok_creds.bind_key(UID, self.f.vault, prov, secret)

        # Manual live Gemini run overriding to gemini-4-hydrogen & zh-Hant,
        # without any serverSealedAgentKeys in storage, and 0 Vertex trial deduction!
        op_id = "manual_byok_gemini_op_0001"
        run_res = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_manual_byok_01/byok-run",
            headers={**self.headers, "Idempotency-Key": op_id},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "api_key",
                "modelId": "gemini-4-hydrogen",
                "locale": "zh-Hant",
                "taskPlaintext": {"name": "台積電深度分析", "goal": "分析台積電護城河"},
                "inputs": [{"kind": "watchlist", "items": [{"symbol": "TSM"}]}],
            },
        )
        self.assertEqual(run_res.status_code, 201, run_res.text)
        receipt = run_res.json()
        self.assertEqual(receipt["modelId"], "gemini-4-hydrogen")
        self.assertEqual(receipt["language"], "zh-Hant")
        self.assertEqual(receipt["executionRoute"], "api_key")

        # Verify search tool fallback works cleanly when a model returns 400 for search tool
        self.search_unsupported = True
        for prov in ("claude", "chatgpt", "muse"):
            r = self.client.post(
                f"/api/v3/task-center/{self.f.vault}/tasks/task_manual_byok_01/byok-run",
                headers={**self.headers, "Idempotency-Key": f"manual_byok_{prov}_00001"},
                json={
                    "contractVersion": CONTRACT_VERSION,
                    "provider": prov,
                    "executionRoute": "api_key",
                    "locale": "en",
                    "taskPlaintext": {"name": f"{prov} Note", "goal": "Summarize portfolio."},
                    "inputs": [],
                },
            )
            self.assertEqual(r.status_code, 201, r.text)
            self.assertEqual(r.json()["provider"], prov)

        # Zero serverSealedAgentKeys were ever stored for any of the 4 providers
        def verify_zero_custody(unit):
            for prov in ("gemini", "claude", "chatgpt", "muse"):
                self.assertIsNone(unit.get(sealed_keys_path(self.f.owner, self.f.vault, prov)))

        self.store.transact(verify_zero_custody)

        # Personal BYOK deduced ZERO from Gemini 3/60 platform trial
        q = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(q.status_code, 200)
        self.assertEqual(q.json()["userUsed"], 0)
        self.assertEqual(q.json()["globalUsed"], 0)
        self.assertEqual(q.json()["remainingRuns"], 3)

        # Idempotent replay returns identical receipt without extra provider call
        calls_before = len(self.calls)
        replay = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_manual_byok_01/byok-run",
            headers={**self.headers, "Idempotency-Key": op_id},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "api_key",
                "modelId": "gemini-4-hydrogen",
                "locale": "zh-Hant",
                "taskPlaintext": {"name": "台積電深度分析", "goal": "分析台積電護城河"},
                "inputs": [{"kind": "watchlist", "items": [{"symbol": "TSM"}]}],
            },
        )
        self.assertEqual(replay.status_code, 201)
        self.assertEqual(replay.json(), receipt)
        self.assertEqual(len(self.calls), calls_before)

        # Owner can read and decrypt bresult_... using device_enc private key,
        # and results/query projects it with executionRoute & modelId
        read_b = self.client.get(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_manual_byok_01/byok-results/{receipt['resultId']}",
            headers=self.headers,
        )
        self.assertEqual(read_b.status_code, 200, read_b.text)
        msg = jwe.JWE(algs=["ECDH-ES+A256KW", "A256GCM"])
        msg.deserialize(json.dumps(read_b.json()["envelope"]))
        msg.decrypt(_private_key(self.f.keys["device_enc"]))
        decrypted = json.loads(msg.payload.decode("utf-8"))
        self.assertIn("繁體中文結論完成", decrypted["sections"][0]["markdown"])

        list_res = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_manual_byok_01/results/query",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "request": {"limit": 10, "cursor": None}},
        )
        self.assertEqual(list_res.status_code, 200, list_res.text)
        items = list_res.json()["items"]
        self.assertEqual(len(items), 4)
        self.assertTrue(all(i["kind"] == "byok" for i in items))

    def test_scheduled_byok_using_kms_wrapped_server_keys(self):
        info = self.enroll_slot("muse", with_kms_server_keys=True)
        self.byok_creds.bind_key(UID, self.f.vault, "muse", "synthetic_muse_sched_key_01")
        self.create_owner_task("task_sched_muse_01", resources=[])
        sched = {
            "frequency": "daily",
            "days": [],
            "timeZone": "UTC",
            "localTime": "00:00",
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
                "taskId": "task_sched_muse_01",
                "artifactType": "task_center_control",
                "action": "set_rules",
                "rootKeyId": self.f.root_id,
                "deviceSigningKeyId": self.f.kid("device_sig"),
                "registrySequence": self.f.registry.registry_sequence,
                "checkpointDigest": self.f.registry.checkpoint_digest,
                "keyEpoch": self.f.registry.key_epoch,
                "issuedAt": self.fx.now,
                "stableOperationId": "sched_rules_operation_000001",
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
            task_id="task_sched_muse_01",
            task_version=1,
            execution_epoch=1,
            current_definition=None,
            now=self.fx.now,
        )
        aid = assignment_id(self.f.owner, self.f.vault, "task_sched_muse_01", info["slotId"])
        slot = self.provider_service.state(UID, self.f.vault, "muse")["slot"]
        assign_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": self.f.owner,
                "vaultId": self.f.vault,
                "taskId": "task_sched_muse_01",
                "artifactType": "task_center_control",
                "action": "set_assignment",
                "rootKeyId": self.f.root_id,
                "deviceSigningKeyId": self.f.kid("device_sig"),
                "registrySequence": self.f.registry.registry_sequence,
                "checkpointDigest": self.f.registry.checkpoint_digest,
                "keyEpoch": self.f.registry.key_epoch,
                "issuedAt": self.fx.now,
                "stableOperationId": "sched_assign_operation_000001",
                "expectedDefinitionVersion": 1,
                "expectedAssignmentVersion": 0,
                "assignmentId": aid,
                "schedule": None,
                "assignment": {
                    "slotId": info["slotId"],
                    "provider": "muse",
                    "slotGeneration": slot["slotGeneration"],
                    "credential": slot["currentCredential"],
                    "agentId": info["agentId"],
                    "authorityFingerprint": "a" * 64,
                    "executionRoute": "api_key",
                    "modelId": "muse-wonder",
                },
                "intent": None,
                "taskVersion": 1,
                "executionEpoch": 1,
            },
            "device_sig",
        )
        # Verify planned_def & assignment write directly to center store
        ident_row = self.store.transact(
            lambda u: u.get(
                document_path(
                    "hub_agent_identities", self.f.owner, self.f.vault, info["connectionId"]
                )
            )
        )
        planned_assign = plan_assignment(
            assign_ctrl,
            registry=self.f.registry,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            task_id="task_sched_muse_01",
            current_definition=planned_def,
            current_assignment=None,
            current_slot=slot,
            current_identity=ident_row["identity"],
            now=self.fx.now,
        )

        def seed_center(unit):
            unit.put(
                task_path(self.f.owner, self.f.vault, "task_sched_muse_01"),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": [aid],
                    "legacyHead": None,
                },
            )
            unit.put(
                assignment_path(self.f.owner, self.f.vault, "task_sched_muse_01", aid),
                {"assignment": planned_assign, "control": assign_ctrl},
            )

        self.store.transact(seed_center)
        from datetime import UTC, datetime

        occ_day = datetime.fromtimestamp(self.fx.now, UTC).date().isoformat()
        planned_def["schedule"]["effectiveFrom"] = max(0, self.fx.now - 1800)
        self.store.transact(
            lambda u: u.put(
                task_path(self.f.owner, self.f.vault, "task_sched_muse_01"),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": [aid],
                    "legacyHead": None,
                },
            )
        )
        occ = scheduled_occurrence(planned_def, local_date=occ_day, now=self.fx.now)
        self.assertIsNotNone(occ)
        receipt = self.byok_exec.execute_scheduled(
            self.f.owner,
            self.f.vault,
            "muse",
            "task_sched_muse_01",
            occ["baseTriggerId"],
            task_plaintext_override={"name": "Scheduled Muse", "goal": "Morning scan"},
        )
        self.assertEqual(receipt["modelId"], "muse-wonder")
        self.assertEqual(receipt["triggerKind"], "scheduled")
        self.assertEqual(receipt["executionRoute"], "api_key")

    def test_concurrent_gemini_3_of_60_kill_switch_zeroes_every_user(self):
        # 25 distinct owners each attempt 3 concurrent trial reservations (= 75 attempts).
        # Exactly 60 must succeed globally, 15 must raise gemini_trial_exhausted,
        # and a 26th fresh owner immediately observes remainingRuns == 0 and fails.
        owners = [owner_key(f"concurrent-trial-user-{idx:02d}") for idx in range(25)]
        attempts = [owner for owner in owners for _ in range(3)]
        now = self.fx.now

        def attempt(owner):
            try:
                reserve_trial_run(self.store, owner, now)
                return "ok"
            except Exception as exc:
                return getattr(exc, "code", type(exc).__name__)

        with ThreadPoolExecutor(max_workers=16) as pool:
            results = list(pool.map(attempt, attempts))

        self.assertEqual(results.count("ok"), 60)
        self.assertEqual(results.count("gemini_trial_exhausted"), 15)

        fresh_owner = owner_key(OTHER_UID)
        q = self.store.transact(lambda u: quota_status(u, fresh_owner, now))
        self.assertEqual(q["globalUsed"], 60)
        self.assertEqual(q["remainingRuns"], 0)
        self.assertTrue(q["globalExhausted"])

        # Confirm /summary?version=2 also reflects 0 remaining trial runs for fresh user
        summary = self.provider_service.summary_v2(UID, self.f.vault)
        self.assertEqual(summary["geminiTrial"]["remainingRuns"], 0)
        self.assertTrue(summary["geminiTrial"]["globalExhausted"])
        # Re-enroll fresh slot & confirm 26th fresh user is blocked cleanly
        self.create_owner_task("task_trial_exhausted_01")
        self.assertEqual(attempt(owner_key("user-26-fresh")), "gemini_trial_exhausted")
        q_http = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/trial-quota",
            headers=self.headers,
        )
        self.assertEqual(q_http.status_code, 200)
        self.assertEqual(q_http.json()["remainingRuns"], 0)
        self.assertTrue(q_http.json()["globalExhausted"])

    def test_manual_vertex_platform_trial_success_then_per_user_three_run_limit(self):
        self.enroll_slot("gemini", with_kms_server_keys=False)
        self.create_owner_task("task_vertex_trial_01")
        for idx in range(3):
            res = self.client.post(
                f"/api/v3/task-center/{self.f.vault}/tasks/task_vertex_trial_01/byok-run",
                headers={**self.headers, "Idempotency-Key": f"vertex_trial_manual_op_{idx:04d}"},
                json={
                    "contractVersion": CONTRACT_VERSION,
                    "provider": "gemini",
                    "executionRoute": "platform_trial",
                    "locale": "zh",
                    "taskPlaintext": {"name": "试用总结", "goal": "分析组合风控"},
                    "inputs": [],
                },
            )
            self.assertEqual(res.status_code, 201, res.text)
            self.assertEqual(res.json()["executionRoute"], "platform_trial")
            self.assertEqual(res.json()["modelId"], "gemini-4-hydrogen")
            self.assertEqual(res.json()["language"], "zh")

        # 4th monthly attempt fails cleanly with 429 gemini_trial_exhausted
        fourth = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/task_vertex_trial_01/byok-run",
            headers={**self.headers, "Idempotency-Key": "vertex_trial_manual_op_0003"},
            json={
                "contractVersion": CONTRACT_VERSION,
                "provider": "gemini",
                "executionRoute": "platform_trial",
                "locale": "zh",
                "taskPlaintext": {"name": "试用总结", "goal": "分析组合风控"},
                "inputs": [],
            },
        )
        self.assertEqual(fourth.status_code, 429, fourth.text)
        self.assertEqual(fourth.json()["error"]["code"], "gemini_trial_exhausted")

        # Summary v2 exposes userUsed == 3 and remainingRuns == 0
        v2 = self.provider_service.summary_v2(UID, self.f.vault)
        self.assertEqual(v2["geminiTrial"]["userUsed"], 3)
        self.assertEqual(v2["geminiTrial"]["remainingRuns"], 0)

    def test_vertex_global_location_uses_unprefixed_aiplatform_host_and_pins_host(self):
        self.assertEqual(
            _check_pinned_host("aiplatform.googleapis.com"),
            "aiplatform.googleapis.com",
        )
        with self.assertRaises(ContractError):
            _check_pinned_host("aiplatform.googleapis.com.evil.example")
        captured = []

        def transport(host, method, path, headers, payload_bytes, timeout):
            captured.append((host, method, path))
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Global OK\nDone."}]}}]}
            ).encode("utf-8")

        with patch.dict(
            os.environ,
            {
                "HUB_VERTEX_AI_LOCATION": "global",
                "HUB_VERTEX_AI_PROJECT": "financial-analysis-512202",
                "HUB_GEMINI_TRIAL_MODEL": "gemini-4-hydrogen",
            },
            clear=False,
        ):
            self.assertEqual(vertex_host(), "aiplatform.googleapis.com")
            text, model = invoke_vertex_gemini(
                system_prompt="Be concise.",
                user_prompt="Analyze portfolio.",
                transport=transport,
                token_provider=lambda: "synthetic-vertex-token",
            )
        self.assertEqual(model, "gemini-4-hydrogen")
        self.assertIn("Global OK", text)
        self.assertEqual(
            captured,
            [
                (
                    "aiplatform.googleapis.com",
                    "POST",
                    "/v1/projects/financial-analysis-512202/locations/global/publishers/google/models/gemini-4-hydrogen:generateContent",
                )
            ],
        )

    def test_extract_gemini_text_skips_thought_parts(self):
        body = {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {"text": "Internal chain of thought", "thought": True},
                            {"text": "Final answer line 1."},
                            {"text": "Final answer line 2."},
                        ]
                    }
                }
            ]
        }
        self.assertEqual(
            extract_gemini_text(body),
            "Final answer line 1.\nFinal answer line 2.",
        )
        thought_only = {
            "candidates": [{"content": {"parts": [{"text": "Only reasoning", "thought": True}]}}]
        }
        with self.assertRaises(ContractError):
            extract_gemini_text(thought_only)

    def test_vertex_gemini_retries_without_google_search_on_503_or_empty_grounded(self):
        attempts = []

        def transport_503(host, method, path, headers, payload_bytes, timeout):
            payload = json.loads(payload_bytes.decode("utf-8"))
            attempts.append("tools" in payload)
            self.assertEqual(payload["generationConfig"]["maxOutputTokens"], 8192)
            if len(attempts) == 1:
                return 503, b'{"error":{"code":503,"status":"UNAVAILABLE"}}'
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Fallback OK"}]}}]}
            ).encode("utf-8")

        with patch.dict(
            os.environ,
            {
                "HUB_VERTEX_AI_LOCATION": "global",
                "HUB_VERTEX_AI_PROJECT": "financial-analysis-512202",
                "HUB_GEMINI_TRIAL_MODEL": "gemini-4-hydrogen",
            },
            clear=False,
        ):
            text, model = invoke_vertex_gemini(
                system_prompt="Be concise.",
                user_prompt="Summarize.",
                transport=transport_503,
                token_provider=lambda: "synthetic-vertex-token",
            )
        self.assertEqual(model, "gemini-4-hydrogen")
        self.assertEqual(text, "## Fallback OK")
        self.assertEqual(attempts, [True, False])

        empty_attempts = []

        def transport_empty_then_ok(host, method, path, headers, payload_bytes, timeout):
            payload = json.loads(payload_bytes.decode("utf-8"))
            empty_attempts.append("tools" in payload)
            if len(empty_attempts) == 1:
                return 200, json.dumps(
                    {
                        "candidates": [
                            {
                                "finishReason": "MAX_TOKENS",
                                "content": {"parts": [{"text": "thinking...", "thought": True}]},
                            }
                        ]
                    }
                ).encode("utf-8")
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Ungrounded OK"}]}}]}
            ).encode("utf-8")

        with patch.dict(
            os.environ,
            {
                "HUB_VERTEX_AI_LOCATION": "global",
                "HUB_VERTEX_AI_PROJECT": "financial-analysis-512202",
                "HUB_GEMINI_TRIAL_MODEL": "gemini-4-hydrogen",
            },
            clear=False,
        ):
            text2, _ = invoke_vertex_gemini(
                system_prompt="Be concise.",
                user_prompt="Summarize.",
                transport=transport_empty_then_ok,
                token_provider=lambda: "synthetic-vertex-token",
            )
        self.assertEqual(text2, "## Ungrounded OK")
        self.assertEqual(empty_attempts, [True, False])

    def test_manual_platform_trial_refunds_quota_on_vertex_failure(self):
        self.enroll_slot("gemini", with_kms_server_keys=False)
        self.create_owner_task("task_trial_refund")
        owner = owner_key(UID)

        def always_fail(host, method, path, headers, payload_bytes, timeout):
            return 503, b'{"error":{"code":503,"status":"UNAVAILABLE"}}'

        executor = ByokExecutor(
            self.store,
            transport=always_fail,
            clock=lambda: self.fx.now,
            token_provider=lambda: "synthetic-vertex-token",
            catalogue_factory=lambda: self.catalogue,
        )
        with patch.dict(
            os.environ,
            {
                "HUB_BYOK_DISPATCH_ENABLED": "1",
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_VERTEX_AI_PROJECT": "test-project",
                "HUB_VERTEX_AI_LOCATION": "global",
            },
            clear=False,
        ):
            with self.assertRaises(ContractError):
                executor.execute_manual_live(
                    UID,
                    self.f.vault,
                    "task_trial_refund",
                    "gemini",
                    "op_trial_refund_123456789012345678",
                    execution_route="platform_trial",
                    locale="zh-Hant",
                    task_plaintext={"name": "Trial Fail", "goal": "Check refund"},
                )

        q = self.store.transact(lambda u: quota_status(u, owner, self.fx.now))
        self.assertEqual(q["userUsed"], 0)
        self.assertEqual(q["globalUsed"], 0)
        self.assertEqual(q["remainingRuns"], 3)

    def test_manual_byok_run_refreshes_user_vault_scope_after_slow_llm_call(self):
        self.enroll_slot("gemini", with_kms_server_keys=False)
        self.create_owner_task("task_slow_vault_refresh")
        owner = owner_key(UID)
        now = [self.fx.now]
        fence = {"state": "transferred", "epoch": 2}
        self.store.transact(lambda u: u.put(private_resource_writer_fence_path(owner), fence))
        read_calls = 0

        class SlowWindowUserVaults:
            def read(vault_self, uid, vault, **kwargs):
                nonlocal read_calls
                read_calls += 1
                vault_row, registry = self.store.transact(
                    lambda u: _current(u, owner, now[0], vault)
                )
                return CurrentUserVault(
                    vault_row,
                    SimpleNamespace(registry=registry),
                    dict(fence),
                    now[0] + 8.0,
                )

        def slow_vertex(host, method, path, headers, payload_bytes, timeout):
            now[0] += 10
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Slow Vertex OK\nDone."}]}}]}
            ).encode("utf-8")

        executor = ByokExecutor(
            self.store,
            transport=slow_vertex,
            clock=lambda: now[0],
            token_provider=lambda: "synthetic-vertex-token",
            catalogue_factory=lambda: self.catalogue,
            user_vaults=SlowWindowUserVaults(),
        )
        with patch.dict(
            os.environ,
            {
                "HUB_BYOK_DISPATCH_ENABLED": "1",
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_VERTEX_AI_PROJECT": "test-project",
                "HUB_VERTEX_AI_LOCATION": "global",
            },
            clear=False,
        ):
            receipt = executor.execute_manual_live(
                UID,
                self.f.vault,
                "task_slow_vault_refresh",
                "gemini",
                "op_slow_vault_refresh_1234567890",
                execution_route="platform_trial",
                locale="en",
                task_plaintext={"name": "Slow Trial", "goal": "Verify post-LLM vault refresh"},
            )

        self.assertEqual(receipt["language"], "en")
        self.assertEqual(read_calls, 2)
        q = self.store.transact(lambda u: quota_status(u, owner, now[0]))
        self.assertEqual(q["userUsed"], 1)
        self.assertEqual(q["remainingRuns"], 2)

    def test_execute_scheduled_manual_kind_with_transferred_vault_and_float_clock(self):
        info = self.enroll_slot("gemini", with_kms_server_keys=True)
        task_id = "task_sched_manual_01"
        self.create_owner_task(task_id, resources=[])
        owner = owner_key(UID)
        now = [self.fx.now]
        fence = {"state": "transferred", "epoch": 2}
        read_calls = 0

        class SlowWindowUserVaults:
            def read(vault_self, uid, vault, **kwargs):
                nonlocal read_calls
                read_calls += 1
                vault_row, registry = self.store.transact(
                    lambda u: _current(u, owner, now[0], vault)
                )
                return CurrentUserVault(
                    vault_row,
                    SimpleNamespace(registry=registry),
                    dict(fence),
                    now[0] + 8.0,
                )

        rules_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": owner,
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
                "stableOperationId": "sched_manual_rules_op_0001",
                "expectedDefinitionVersion": 0,
                "expectedAssignmentVersion": None,
                "assignmentId": None,
                "schedule": None,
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
            owner_subject=owner,
            vault_id=self.f.vault,
            task_id=task_id,
            task_version=1,
            execution_epoch=1,
            current_definition=None,
            now=self.fx.now,
        )
        aid = assignment_id(owner, self.f.vault, task_id, info["slotId"])
        slot = self.provider_service.state(UID, self.f.vault, "gemini")["slot"]
        assign_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": owner,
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
                "stableOperationId": "sched_manual_assign_op_0001",
                "expectedDefinitionVersion": 1,
                "expectedAssignmentVersion": 0,
                "assignmentId": aid,
                "schedule": None,
                "assignment": {
                    "slotId": info["slotId"],
                    "provider": "gemini",
                    "slotGeneration": slot["slotGeneration"],
                    "credential": slot["currentCredential"],
                    "agentId": info["agentId"],
                    "authorityFingerprint": "a" * 64,
                    "executionRoute": "platform_trial",
                    "modelId": None,
                },
                "intent": None,
                "taskVersion": 1,
                "executionEpoch": 1,
            },
            "device_sig",
        )
        ident_row = self.store.transact(
            lambda u: u.get(
                document_path("hub_agent_identities", owner, self.f.vault, info["connectionId"])
            )
        )
        planned_assign = plan_assignment(
            assign_ctrl,
            registry=self.f.registry,
            owner_subject=owner,
            vault_id=self.f.vault,
            task_id=task_id,
            current_definition=planned_def,
            current_assignment=None,
            current_slot=slot,
            current_identity=ident_row["identity"],
            now=self.fx.now,
        )
        req_id = "op_sched_manual_trial_0001"
        manual_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": owner,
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
            "fingerprint": "d" * 64,
            "acceptedAt": self.fx.now,
            "expiresAt": self.fx.now + 600,
            "dispatchSupported": True,
            "continuation": "open_agent",
            "nativeScheduleAttested": False,
        }

        def seed_center_and_intent(unit):
            unit.put(
                task_path(owner, self.f.vault, task_id),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": [aid],
                    "legacyHead": None,
                },
            )
            unit.put(
                assignment_path(owner, self.f.vault, task_id, aid),
                {"assignment": planned_assign, "control": assign_ctrl},
            )
            unit.put(
                intent_path(owner, self.f.vault, task_id, req_id),
                {
                    "taskId": task_id,
                    "requestId": req_id,
                    "control": manual_ctrl,
                    "fingerprint": "d" * 64,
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
            unit.put(queue_path(owner, self.f.vault, task_id), {"ids": [req_id]})

        self.store.transact(seed_center_and_intent)
        self.store.transact(lambda u: u.put(private_resource_writer_fence_path(owner), fence))

        def slow_vertex(host, method, path, headers, payload_bytes, timeout):
            now[0] += 10
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Manual Vertex OK\nDone."}]}}]}
            ).encode("utf-8")

        executor = ByokExecutor(
            self.store,
            transport=slow_vertex,
            clock=lambda: float(now[0]) + 0.5,
            token_provider=lambda: "synthetic-vertex-token",
            catalogue_factory=lambda: self.catalogue,
            user_vaults=SlowWindowUserVaults(),
        )
        receipt = executor.execute_scheduled(
            owner,
            self.f.vault,
            "gemini",
            task_id,
            req_id,
            kind="manual",
            execution_route="platform_trial",
            locale="en",
            task_plaintext_override={
                "name": "Scheduled Manual Trial",
                "goal": "Verify transferred vault + float clock",
            },
        )
        self.assertEqual(receipt["executionRoute"], "platform_trial")
        self.assertEqual(receipt["triggerKind"], "manual")
        self.assertTrue(receipt["resultId"].startswith("bresult_"))
        self.assertEqual(read_calls, 2)
        q = self.store.transact(lambda u: quota_status(u, owner, now[0]))
        self.assertEqual(q["userUsed"], 1)
        self.assertEqual(q["globalUsed"], 1)
        intent_row = self.store.transact(
            lambda u: u.get(intent_path(owner, self.f.vault, task_id, req_id))
        )
        self.assertEqual(intent_row["progress"][aid]["stage"], "result_received")
        self.assertEqual(intent_row["progress"][aid]["resultId"], receipt["resultId"])

    def test_execute_scheduled_with_resources_commits_under_firestore_buffered_tx(self):
        info = self.enroll_slot("gemini", with_kms_server_keys=True)
        task_id = "task_sched_buffered_tx_01"
        owner = owner_key(UID)

        ident_row = self.store.transact(
            lambda u: u.get(
                document_path("hub_agent_identities", owner, self.f.vault, info["connectionId"])
            )
        )
        ident = ident_row["identity"]

        consent_op = "op_buffered_consent_0001"
        consent_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": "folioview.persistent-resource-consent.v1",
            "ownerSubject": owner,
            "vaultId": self.f.vault,
            "rootKeyId": self.f.root_id,
            "connectionId": info["connectionId"],
            "agentId": info["agentId"],
            "clientId": info["clientId"],
            "identityEpoch": 1,
            "agentSigningKeyId": self.f.kid(info["sigName"]),
            "agentEncryptionKeyId": self.f.kid(info["encName"]),
            "bindingFingerprint": ident["bindingFingerprint"],
            "consentId": "consent_buffered_tx_01",
            "purpose": "analysis",
            "authorKeyId": self.f.root_id,
            "stableOperationId": consent_op,
            "expectedVersion": 0,
            "expectedConsentDigest": None,
            "issuedAt": self.fx.now,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "artifactType": "persistent_resource_approval",
            "resources": [
                {
                    "permissionId": "perm_buffered_tx_01",
                    "ref": self.f.resource,
                    "sourceEpoch": 1,
                    "fromRevision": 1,
                    "versionPolicy": "current_and_future",
                    "selectedHistory": [],
                    "expectedPermissionEpoch": 0,
                }
            ],
        }
        ResourceConsentService(self.store, self.catalogue, clock=lambda: self.fx.now).command(
            UID,
            self.f.vault,
            info["connectionId"],
            self.f.sign(consent_payload, "root"),
            consent_op,
        )

        pub_op = "op_buffered_source_pub_0001"
        obj_id = self.f.resource["resourceId"]
        obj_type = (
            "holdings_snapshot" if self.f.resource["kind"] == "holdings" else "watchlist_evidence"
        )
        recipients = sorted(
            [
                {"keyId": self.f.kid(info["encName"]), "role": "agent_enc"},
                {"keyId": self.f.kid("recovery_enc"), "role": "recovery_enc"},
            ],
            key=lambda r: r["keyId"],
        )
        pub_ctx = {
            "contractVersion": CONTRACT_VERSION,
            "profile": CONTENT_PROFILE,
            **{k: ident[k] for k in BINDING_FIELDS},
            "objectType": obj_type,
            "purpose": "analysis",
            "objectId": obj_id,
            "revision": 1,
            "expectedRevision": 0,
            "ref": self.f.resource,
            "sourceEpoch": 1,
            "sourceRevision": 1,
            "permissionId": "perm_buffered_tx_01",
            "permissionEpoch": 1,
            "ownerEnvelopeFingerprint": "3" * 64,
            "recipients": recipients,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
            "stableOperationId": pub_op,
        }
        pub_payload = {
            "privateSchemaVersion": 1,
            "profile": CONTENT_PROFILE,
            "objectId": obj_id,
            "objectType": obj_type,
            "revision": 1,
            "payload": {
                "state": "ready",
                "coverage": {"state": "complete", "issues": []},
                "sourceAsOf": None,
                "fetchedAt": "2026-12-03T10:00:00Z",
                "freshness": "unknown",
                "data": (
                    {
                        "kind": "holdings",
                        "accounts": [],
                        "excludedAssets": [],
                        "snapshotId": obj_id,
                    }
                    if self.f.resource["kind"] == "holdings"
                    else {"kind": "watchlist", "items": [{"symbol": "NVDA", "name": "NVIDIA"}]}
                ),
            },
        }
        pub_carrier = seal_persistent_content(
            pub_payload,
            {
                self.f.kid(info["encName"]): self.f.certificates[info["encName"]]["publicJwk"],
                self.f.kid("recovery_enc"): self.f.certificates["recovery_enc"]["publicJwk"],
            },
            context=pub_ctx,
            signing_private_key=self.f.root,
        )
        pub_fp = signing_input_fingerprint(pub_carrier["proof"])

        def seed_pub_and_orchestrated(unit):
            unit.put(
                document_path("hub_persistent_publications", owner, self.f.vault, pub_op),
                {
                    "context": pub_ctx,
                    "carrierJson": canonical_json(pub_carrier).decode(),
                    "fingerprint": pub_fp,
                    "receipt": {
                        "contractVersion": CONTRACT_VERSION,
                        "profile": CONTENT_PROFILE,
                        "publicationId": pub_op,
                        "fingerprint": pub_fp,
                        "context": pub_ctx,
                    },
                },
            )
            unit.put(
                document_path(
                    "hub_persistent_source_publications",
                    owner,
                    self.f.vault,
                    info["connectionId"],
                    hashlib.sha256(canonical_json(self.f.resource)).hexdigest(),
                ),
                {"publicationId": pub_op, "fingerprint": pub_fp},
            )
            unit.put(
                document_path("hub_agent_orchestrated_tasks", owner, self.f.vault, task_id),
                {
                    "ownerSubject": owner,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "taskVersion": 1,
                    "executionEpoch": 1,
                    "status": "active",
                    "name": "Buffered Tx Trial Task",
                    "instructions": "Summarize authorized watchlist symbols only.",
                    "publicationId": "op_buffered_task_pub_0001",
                    "resourceBindings": [{"ref": self.f.resource, "sourceEpoch": 1}],
                },
            )

        self.store.transact(seed_pub_and_orchestrated)

        rules_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": owner,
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
                "stableOperationId": "sched_buf_rules_op_0001",
                "expectedDefinitionVersion": 0,
                "expectedAssignmentVersion": None,
                "assignmentId": None,
                "schedule": None,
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
            owner_subject=owner,
            vault_id=self.f.vault,
            task_id=task_id,
            task_version=1,
            execution_epoch=1,
            current_definition=None,
            now=self.fx.now,
        )
        aid = assignment_id(owner, self.f.vault, task_id, info["slotId"])
        slot = self.provider_service.state(UID, self.f.vault, "gemini")["slot"]
        assign_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": owner,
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
                "stableOperationId": "sched_buf_assign_op_0001",
                "expectedDefinitionVersion": 1,
                "expectedAssignmentVersion": 0,
                "assignmentId": aid,
                "schedule": None,
                "assignment": {
                    "slotId": info["slotId"],
                    "provider": "gemini",
                    "slotGeneration": slot["slotGeneration"],
                    "credential": slot["currentCredential"],
                    "agentId": info["agentId"],
                    "authorityFingerprint": "a" * 64,
                    "executionRoute": "platform_trial",
                    "modelId": None,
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
            owner_subject=owner,
            vault_id=self.f.vault,
            task_id=task_id,
            current_definition=planned_def,
            current_assignment=None,
            current_slot=slot,
            current_identity=ident,
            now=self.fx.now,
        )
        req_id = "op_sched_buf_trial_0001"
        manual_ctrl = self.f.sign(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.task-center.v1",
                "ownerSubject": owner,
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
            "fingerprint": "d" * 64,
            "acceptedAt": self.fx.now,
            "expiresAt": self.fx.now + 600,
            "dispatchSupported": True,
            "continuation": "open_agent",
            "nativeScheduleAttested": False,
        }

        def seed_center_and_intent(unit):
            unit.put(
                task_path(owner, self.f.vault, task_id),
                {
                    "definition": planned_def,
                    "control": rules_ctrl,
                    "assignmentIds": [aid],
                    "legacyHead": None,
                },
            )
            unit.put(
                assignment_path(owner, self.f.vault, task_id, aid),
                {"assignment": planned_assign, "control": assign_ctrl},
            )
            unit.put(
                intent_path(owner, self.f.vault, task_id, req_id),
                {
                    "taskId": task_id,
                    "requestId": req_id,
                    "control": manual_ctrl,
                    "fingerprint": "d" * 64,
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
            unit.put(queue_path(owner, self.f.vault, task_id), {"ids": [req_id]})

        self.store.transact(seed_center_and_intent)

        class BufferedTx:
            def __init__(tx_self, inner):
                tx_self._inner = inner
                tx_self._pending = []

            def get(tx_self, path):
                return tx_self._inner.get(path)

            def get_many(tx_self, paths, *, field_paths=None):
                return tx_self._inner.get_many(paths, field_paths=field_paths)

            def put(tx_self, path, value):
                tx_self._pending.append((path, value))

            def delete(tx_self, path):
                tx_self._pending.append((path, None))

            def flush(tx_self):
                written = [p for p, _ in tx_self._pending]
                self.assertEqual(len(written), len(set(written)), f"Duplicate writes: {written}")
                for path, value in tx_self._pending:
                    if value is None:
                        tx_self._inner.delete(path)
                    else:
                        tx_self._inner.put(path, value)

        class BufferedTxStore:
            def __init__(store_self, inner):
                store_self._inner = inner

            def transact(store_self, callback):
                def run(unit):
                    tx = BufferedTx(unit)
                    res = callback(tx)
                    tx.flush()
                    return res

                return store_self._inner.transact(run)

        def mock_vertex(host, method, path, headers, payload_bytes, timeout):
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Watchlist Summary\n- OK"}]}}]}
            ).encode("utf-8")

        executor = ByokExecutor(
            BufferedTxStore(self.store),
            transport=mock_vertex,
            clock=lambda: self.fx.now,
            token_provider=lambda: "synthetic-vertex-token",
            catalogue_factory=lambda: self.catalogue,
        )
        receipt = executor.execute_scheduled(
            owner,
            self.f.vault,
            "gemini",
            task_id,
            req_id,
            kind="manual",
            execution_route="platform_trial",
            locale="zh",
            task_plaintext_override={
                "name": "Buffered Tx Trial Task",
                "goal": "Summarize authorized watchlist symbols only.",
            },
        )
        self.assertEqual(receipt["executionRoute"], "platform_trial")
        self.assertTrue(receipt["resultId"].startswith("presult_"))
        prep_row = self.store.transact(
            lambda u: u.get(
                preparation_path(owner, self.f.vault, task_id, aid, req_id, kind="manual")
            )
        )
        self.assertEqual(prep_row["stage"], "result_received")
        self.assertEqual(prep_row["resultId"], receipt["resultId"])
        intent_row = self.store.transact(
            lambda u: u.get(intent_path(owner, self.f.vault, task_id, req_id))
        )
        self.assertEqual(intent_row["progress"][aid]["stage"], "result_received")
        self.assertIsNotNone(intent_row["progress"][aid]["claimedAt"])
        self.assertEqual(intent_row["progress"][aid]["runId"], receipt["runId"])
        self.assertEqual(intent_row["progress"][aid]["resultId"], receipt["resultId"])
        q = self.store.transact(lambda u: quota_status(u, owner, self.fx.now))
        self.assertEqual(q["userUsed"], 1)
        self.assertEqual(q["globalUsed"], 1)

    def test_default_gemini_trial_user_monthly_limit_is_5(self):
        env_without_override = dict(os.environ)
        env_without_override.pop("HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT", None)
        with patch.dict(os.environ, env_without_override, clear=True):
            self.assertEqual(user_monthly_limit(), 5)
            q = self.store.transact(lambda u: quota_status(u, owner_key(UID), self.fx.now))
            self.assertEqual(q["userLimit"], 5)
            self.assertEqual(q["remainingRuns"], 5)

    def test_gemini_trial_grounded_timeout_logs_and_completes_via_ungrounded_fallback(self):
        calls = []

        def timeout_once_transport(host, method, path, headers, body_bytes, timeout):
            payload = json.loads(body_bytes.decode("utf-8"))
            calls.append((timeout, payload))
            if len(calls) == 1:
                raise TimeoutError("timed out")
            return 200, {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": (
                                        "## Watchlist Summary\n"
                                        "- Limitations: real-time web search unavailable."
                                    )
                                }
                            ]
                        }
                    }
                ]
            }

        with self.assertLogs("app.gemini_trial_executor", level="WARNING") as logs:
            text, used_model = invoke_vertex_gemini(
                system_prompt="Analyze watchlist symbols.",
                user_prompt="Symbols: AMD, AAPL",
                transport=timeout_once_transport,
                token_provider=lambda: "synthetic_vertex_token",
            )
        self.assertEqual(used_model, "gemini-4-hydrogen")
        self.assertIn("Watchlist Summary", text)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][0], 35)
        self.assertEqual(
            calls[0][1]["generationConfig"]["thinkingConfig"], {"thinkingLevel": "LOW"}
        )
        self.assertIn("tools", calls[0][1])
        self.assertEqual(calls[1][0], 15)
        self.assertNotIn("tools", calls[1][1])
        self.assertIn(
            "Live web search timed out",
            calls[1][1]["systemInstruction"]["parts"][0]["text"],
        )
        self.assertTrue(any("grounded_timeout" in line for line in logs.output))

    def test_gemini_generation_config_sets_low_thinking_for_gemini_3_and_4(self):
        self.assertEqual(
            gemini_generation_config("gemini-4-hydrogen"),
            {"maxOutputTokens": 8192, "thinkingConfig": {"thinkingLevel": "LOW"}},
        )
        self.assertEqual(
            gemini_generation_config("gemini-3.1-pro", max_output_tokens=4096),
            {"maxOutputTokens": 4096, "thinkingConfig": {"thinkingLevel": "LOW"}},
        )
        self.assertEqual(
            gemini_generation_config("gemini-2.5-pro", max_output_tokens=4096),
            {"maxOutputTokens": 4096},
        )

    def test_gemini_trial_dual_timeout_maps_to_source_unavailable_and_refunds_quota(self):
        self.enroll_slot("gemini", with_kms_server_keys=False)
        self.create_owner_task("task_dual_timeout")
        owner = owner_key(UID)

        def always_timeout(host, method, path, headers, payload_bytes, timeout):
            raise TimeoutError("timed out")

        executor = ByokExecutor(
            self.store,
            transport=always_timeout,
            clock=lambda: self.fx.now,
            token_provider=lambda: "synthetic-vertex-token",
            catalogue_factory=lambda: self.catalogue,
        )
        with (
            patch.dict(
                os.environ,
                {
                    "HUB_BYOK_DISPATCH_ENABLED": "1",
                    "HUB_GEMINI_TRIAL_ENABLED": "1",
                    "HUB_VERTEX_AI_PROJECT": "test-project",
                    "HUB_VERTEX_AI_LOCATION": "global",
                },
                clear=False,
            ),
            self.assertLogs("uvicorn.error.hub_gemini_trial", level="WARNING") as logs,
        ):
            with self.assertRaises(ContractError) as ctx:
                executor.execute_manual_live(
                    UID,
                    self.f.vault,
                    "task_dual_timeout",
                    "gemini",
                    "op_dual_timeout_1234567890123456",
                    execution_route="platform_trial",
                    locale="zh",
                    task_plaintext={"name": "Trial Timeout", "goal": "Check dual timeout"},
                )
        self.assertEqual(ctx.exception.code, "source_unavailable")
        self.assertTrue(any("grounded_timeout" in line for line in logs.output))
        self.assertTrue(any("final_timeout" in line for line in logs.output))
        q = self.store.transact(lambda u: quota_status(u, owner, self.fx.now))
        self.assertEqual(q["userUsed"], 0)
        self.assertEqual(q["globalUsed"], 0)

    def test_get_byok_result_omits_oversized_registry_history_within_read_budget(self):
        self.enroll_slot("gemini", with_kms_server_keys=False)
        self.create_owner_task("task_byok_large_history")
        owner = owner_key(UID)
        fence = {"state": "transferred", "epoch": 2}
        self.store.transact(lambda u: u.put(private_resource_writer_fence_path(owner), fence))

        def ok_vertex(host, method, path, headers, payload_bytes, timeout):
            return 200, json.dumps(
                {"candidates": [{"content": {"parts": [{"text": "## Watchlist OK\nAMD clean."}]}}]}
            ).encode("utf-8")

        base_vault_row, registry = self.store.transact(
            lambda u: _current(u, owner, self.fx.now, self.f.vault)
        )
        oversized_history = list(base_vault_row["registryHistory"]) + [
            {"syntheticPadding": "x" * 600_000},
            {"syntheticPadding": "y" * 600_000},
        ]

        class OversizedHistoryUserVaults:
            def read(vault_self, uid, vault, **kwargs):
                row = {**base_vault_row, "registryHistory": oversized_history}
                return CurrentUserVault(
                    row,
                    SimpleNamespace(registry=registry),
                    dict(fence),
                    self.fx.now + 30.0,
                )

        executor = ByokExecutor(
            self.store,
            transport=ok_vertex,
            clock=lambda: self.fx.now,
            token_provider=lambda: "synthetic-vertex-token",
            catalogue_factory=lambda: self.catalogue,
            user_vaults=OversizedHistoryUserVaults(),
        )
        with patch.dict(
            os.environ,
            {
                "HUB_BYOK_DISPATCH_ENABLED": "1",
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_VERTEX_AI_PROJECT": "test-project",
                "HUB_VERTEX_AI_LOCATION": "global",
            },
            clear=False,
        ):
            receipt = executor.execute_manual_live(
                UID,
                self.f.vault,
                "task_byok_large_history",
                "gemini",
                "op_large_hist_123456789012345678",
                execution_route="platform_trial",
                locale="zh",
                task_plaintext={"name": "Large History", "goal": "Verify read budget"},
            )
        record = executor.get_byok_result(
            UID, self.f.vault, "task_byok_large_history", receipt["resultId"]
        )
        self.assertEqual(record["registryHistory"], [])
        msg = jwe.JWE(algs=["ECDH-ES+A256KW", "A256GCM"])
        msg.deserialize(json.dumps(record["envelope"]))
        msg.decrypt(_private_key(self.f.keys["device_enc"]))
        decrypted = json.loads(msg.payload.decode("utf-8"))
        self.assertIn("AMD clean.", decrypted["sections"][0]["markdown"])
