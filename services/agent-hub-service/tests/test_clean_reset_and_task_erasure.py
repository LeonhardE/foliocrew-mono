"""Tests for full-track disconnect, connection ID pruning, and complete task erasure (HUB-048)."""

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import test_persistent_identity_store as identities
from fixtures import UID

from app.byok_credentials import ByokCredentialService
from app.byok_executor import byok_result_content_path, byok_result_operation_path, byok_result_path
from app.mcp_v4_orchestration import (
    orchestrated_index_path,
    orchestrated_task_path,
    orchestration_limit_path,
)
from app.native_transport import NativeConnectionOwnerService
from app.oauth import MAX_CONNECTIONS, prune_revoked_connection_ids
from app.provider_connections import (
    ProviderConnectionService,
    api_key_path,
    route_pref_path,
    sealed_keys_path,
    slot_path,
    webhook_path,
)
from app.provider_dispatch import job_key, job_path, resolve_execution_route
from app.store import SQLiteHubStore, document_path
from app.task_center import task_path
from app.task_center_results import (
    append_task_result,
    index_path,
    local_import_content_path,
    local_import_operation_path,
    local_import_path,
    page_path,
)
from app.task_lifecycle import lifecycle_path
from app.task_lifecycle_service import TaskLifecycleService
from app.tasks import TaskService
from app.vaults import _current
from folioview_shared.encrypted.agent_credentials import AGENT_CREDENTIAL_PROFILE
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    provider_review_digest,
    provider_slot_id,
)
from folioview_shared.encrypted.task_center import plan_task_lifecycle, plan_task_rules

PRIMARY = "https://synthetic-hub.example"


class CleanResetAndTaskErasureTests(unittest.TestCase):
    def setUp(self):
        self.env = {
            "HUB_PERSISTENT_TRANSPORT_ENABLED": "1",
            "HUB_PERSISTENT_MCP_ENABLED": "1",
            "HUB_PERSISTENT_PUBLICATIONS_ENABLED": "1",
            "HUB_PERSISTENT_EXECUTION_ENABLED": "1",
            "HUB_AGENT_OWNED_CREDENTIALS_ENABLED": "1",
            "HUB_PERSISTENT_RESOURCE_CONSENTS_ENABLED": "1",
            "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
            "HUB_TASK_CENTER_ENABLED": "1",
            "HUB_BYOK_DISPATCH_ENABLED": "1",
            "HUB_GEMINI_FREE_TRIAL_ENABLED": "1",
        }
        self.enterContext(patch.dict(os.environ, self.env))
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(scratch) / "hub_reset.sqlite3"
        self.store = SQLiteHubStore(self.db_path)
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
        self.providers = ProviderConnectionService(
            self.store,
            audience=PRIMARY,
            client_ids=["direct_chatgpt", "direct_claude", "direct_gemini", "direct_muse"],
            clock=lambda: self.fx.now,
        )
        self.native = NativeConnectionOwnerService(self.store, clock=lambda: self.fx.now)
        self.byok = ByokCredentialService(self.store, clock=lambda: self.fx.now)
        self.tasks = TaskService(self.store, self.catalogue, clock=lambda: self.fx.now)
        self.lifecycle = TaskLifecycleService(self.store, self.catalogue, clock=lambda: self.fx.now)

    def _enroll_direct(self, provider: str, *, connection_id: str | None = None) -> str:
        conn_id = connection_id or f"direct_conn_{provider}_{self.fx.now:06d}"
        client_id = f"direct_{provider}"
        sig_name = f"sig_{conn_id}"
        enc_name = f"enc_{conn_id}"
        agent_id = f"agent_{provider}_01"
        self.fx.now += 1
        self.f.add_key(sig_name, "agent_sig", agent_id, conn_id)
        self.f.add_key(enc_name, "agent_enc", agent_id, conn_id)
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
            f"reg_up_{conn_id}",
        )
        self.f.bundle, self.f.registry = bundle, registry

        op_id = f"enroll_op_{conn_id}"
        setup_intent_id = f"setup_{conn_id}"
        bind_payload = {
            **self.fx.payload,
            "connectionId": conn_id,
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
            "expiresAt": self.fx.now + 3600,
        }
        cred_approval = self.f.sign(cred_payload, "device_sig")
        state = self.providers.state(UID, self.f.vault, provider)
        slot = state["slot"]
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
        slot_approval = self.f.sign(
            {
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
                "previousCredentialFingerprint": (
                    slot["lastCredential"]["credentialFingerprint"] if slot else None
                ),
                "candidateCredentialFingerprint": signing_input_fingerprint(cred_approval),
                "reviewDigest": provider_review_digest(review),
                "setupIntentId": setup_intent_id,
                "stableOperationId": op_id,
                "registrySequence": self.f.registry.registry_sequence,
                "checkpointDigest": self.f.registry.checkpoint_digest,
                "keyEpoch": self.f.registry.key_epoch,
                "issuedAt": self.fx.now,
                "deviceSigningKeyId": self.f.kid("device_sig"),
            },
            "device_sig",
        )
        self.providers.enroll_direct_provider_slot(
            UID,
            self.f.vault,
            provider,
            {
                "approval": slot_approval,
                "review": review,
                "credential": {"binding": binding, "approval": cred_approval},
            },
            op_id,
            catalogue=self.catalogue,
        )
        return conn_id

    def test_native_disconnect_mcp_v4_and_direct_slot_clean_all_tracks(self):
        claude_conn = self._enroll_direct("claude", connection_id="mcp_v4_claude_conn_01")
        sched_job = job_path(
            self.f.owner, self.f.vault, "task_dummy", job_key("scheduled", "", "claude")
        )

        def seed_mcp_v4_extras(unit):
            unit.put(
                document_path("hub_task_indexes", self.f.owner, self.f.vault),
                self._task_index_doc("task_dummy"),
            )
            cpath = document_path("hub_oauth_connections", self.f.owner, claude_conn)
            conn = unit.get(cpath)
            unit.put(cpath, {**conn, "transportKind": "mcp_v4", "clientId": "mcp_claude_client"})
            srow = unit.get(slot_path(self.f.owner, "claude"))
            unit.put(
                sealed_keys_path(self.f.owner, self.f.vault, "claude"),
                {
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "provider": "claude",
                    "slotId": provider_slot_id(self.f.owner, "claude"),
                    "connectionId": claude_conn,
                    "credentialFingerprint": srow["slot"]["currentCredential"][
                        "credentialFingerprint"
                    ],
                    "tokenSealedAgentKeys": {"sealed": True},
                    "serverSealedAgentKeys": None,
                },
            )
            unit.put(
                route_pref_path(self.f.owner, self.f.vault, "claude"),
                {"provider": "claude", "preferredRoute": "mcp", "updatedAt": self.fx.now},
            )
            unit.put(
                webhook_path(self.f.owner, self.f.vault, "claude"),
                {"configured": True, "status": "active"},
            )
            unit.put(
                sched_job,
                {
                    "taskId": "task_dummy",
                    "provider": "claude",
                    "executionRoute": "mcp",
                    "dueAt": self.fx.now + 60,
                },
            )

        self.store.transact(seed_mcp_v4_extras)
        res = self.native.native_disconnect(UID, claude_conn)
        self.assertEqual(res["connection"]["status"], "revoked")

        def verify_claude_cleaned(unit):
            conn = unit.get(document_path("hub_oauth_connections", self.f.owner, claude_conn))
            self.assertEqual(conn["status"], "revoked")
            self.assertEqual(conn["transportStatus"], "revoked")
            srow = unit.get(slot_path(self.f.owner, "claude"))
            self.assertIsNone(srow["slot"]["currentCredential"])
            self.assertIsNotNone(srow["slot"]["lastCredential"])
            self.assertIsNone(unit.get(sealed_keys_path(self.f.owner, self.f.vault, "claude")))
            self.assertIsNone(unit.get(route_pref_path(self.f.owner, self.f.vault, "claude")))
            self.assertIsNone(unit.get(webhook_path(self.f.owner, self.f.vault, "claude")))
            self.assertIsNone(unit.get(sched_job))

        self.store.transact(verify_claude_cleaned)

        # Gemini direct_slot with platform_trial preference disconnects cleanly too
        gem_conn = self._enroll_direct("gemini", connection_id="direct_conn_gemini_01")
        gem_job = job_path(
            self.f.owner, self.f.vault, "task_gem", job_key("scheduled", "", "gemini")
        )
        self.store.transact(
            lambda u: [
                u.put(
                    document_path("hub_task_indexes", self.f.owner, self.f.vault),
                    self._task_index_doc("task_gem"),
                ),
                u.put(
                    route_pref_path(self.f.owner, self.f.vault, "gemini"),
                    {
                        "provider": "gemini",
                        "preferredRoute": "platform_trial",
                        "updatedAt": self.fx.now,
                    },
                ),
                u.put(
                    gem_job,
                    {
                        "taskId": "task_gem",
                        "provider": "gemini",
                        "executionRoute": "platform_trial",
                        "dueAt": self.fx.now + 60,
                    },
                ),
            ]
        )
        v2_before = self.providers._snapshot(UID, self.f.vault, version=2)["providers"]["gemini"]
        self.assertTrue(v2_before["tracks"]["platformTrial"])
        self.native.native_disconnect(UID, gem_conn)
        v2_after = self.providers._snapshot(UID, self.f.vault, version=2)["providers"]["gemini"]
        self.assertFalse(v2_after["tracks"]["platformTrial"])
        self.assertIsNone(v2_after["preferredRoute"])
        self.assertIsNone(v2_after["slot"]["currentCredential"])
        self.assertIsNone(self.store.transact(lambda u: u.get(gem_job)))
        route, _ = self.store.transact(
            lambda u: resolve_execution_route(
                u,
                self.f.owner,
                self.f.vault,
                "gemini",
                {"credential": {"connectionId": gem_conn}},
                now=self.fx.now,
            )
        )
        self.assertIsNone(route)
        # Clean re-enrollment succeeds after disconnect
        re_conn = self._enroll_direct("gemini", connection_id="direct_conn_gemini_02")
        self.assertEqual(
            self.providers.state(UID, self.f.vault, "gemini")["slot"]["currentCredential"][
                "connectionId"
            ],
            re_conn,
        )

    def test_delete_byok_key_auto_revokes_empty_direct_slot_unless_gemini_trial(self):
        chatgpt_conn = self._enroll_direct("chatgpt", connection_id="direct_conn_chatgpt_byok")
        self.store.transact(
            lambda u: u.put(
                api_key_path(self.f.owner, self.f.vault, "chatgpt"),
                {
                    "configured": True,
                    "keyHint": "....0001",
                    "fingerprint": "f" * 64,
                    "encryptionScheme": "synthetic-kms-v1",
                    "ciphertext": "enc",
                },
            )
        )
        self.byok.delete_key(UID, self.f.vault, "chatgpt")
        self.assertEqual(
            self.store.transact(
                lambda u: u.get(document_path("hub_oauth_connections", self.f.owner, chatgpt_conn))[
                    "status"
                ]
            ),
            "revoked",
        )
        self.assertIsNone(
            self.store.transact(lambda u: u.get(slot_path(self.f.owner, "chatgpt")))["slot"][
                "currentCredential"
            ]
        )

        # Gemini with platform_trial preference keeps its direct_slot active on delete_key
        gem_conn = self._enroll_direct("gemini", connection_id="direct_conn_gemini_trial")
        self.store.transact(
            lambda u: [
                u.put(
                    api_key_path(self.f.owner, self.f.vault, "gemini"),
                    {
                        "configured": True,
                        "keyHint": "....0002",
                        "fingerprint": "g" * 64,
                        "encryptionScheme": "synthetic-kms-v1",
                        "ciphertext": "enc",
                    },
                ),
                u.put(
                    route_pref_path(self.f.owner, self.f.vault, "gemini"),
                    {
                        "provider": "gemini",
                        "preferredRoute": "platform_trial",
                        "updatedAt": self.fx.now,
                    },
                ),
            ]
        )
        self.byok.delete_key(UID, self.f.vault, "gemini")
        self.assertEqual(
            self.store.transact(
                lambda u: u.get(document_path("hub_oauth_connections", self.f.owner, gem_conn))[
                    "status"
                ]
            ),
            "active",
        )

    def test_prune_revoked_connection_ids_prevents_32_connection_saturation(self):
        pinned_id = self._enroll_direct("muse", connection_id="conn_pinned_active_00")

        def seed_32(unit):
            owner_path = document_path("hub_oauth_owners", self.f.owner)
            owner_doc = unit.get(owner_path)
            ids = list(owner_doc["connectionIds"])
            while len(ids) < MAX_CONNECTIONS:
                cid = f"conn_revoked_{len(ids):02d}"
                ids.append(cid)
                unit.put(
                    document_path("hub_oauth_connections", self.f.owner, cid),
                    {
                        "ownerSubject": self.f.owner,
                        "vaultId": self.f.vault,
                        "provider": "chatgpt",
                        "clientId": "direct_chatgpt",
                        "connectionId": cid,
                        "status": "revoked",
                        "transportStatus": "revoked",
                        "transportKind": "direct_slot",
                    },
                )
            unit.put(owner_path, {**owner_doc, "connectionIds": ids})

        self.store.transact(seed_32)
        new_conn = self._enroll_direct("chatgpt", connection_id="conn_new_after_32")

        def verify(unit):
            ids = unit.get(document_path("hub_oauth_owners", self.f.owner))["connectionIds"]
            self.assertLessEqual(len(ids), MAX_CONNECTIONS)
            self.assertIn(pinned_id, ids)
            self.assertIn(new_conn, ids)
            self.assertNotIn("conn_revoked_01", ids)

        self.store.transact(verify)

        # If all 32 entries are active (not revoked), pruning must NOT evict and still refuses > 32
        def make_all_active(unit):
            owner_doc = unit.get(document_path("hub_oauth_owners", self.f.owner))
            for cid in owner_doc["connectionIds"]:
                cpath = document_path("hub_oauth_connections", self.f.owner, cid)
                row = unit.get(cpath)
                if row is not None:
                    unit.put(cpath, {**row, "status": "active", "transportStatus": "active"})
            return prune_revoked_connection_ids(unit, self.f.owner, owner_doc)

        self.assertFalse(self.store.transact(make_all_active))
        with self.assertRaises(ContractError):
            self._enroll_direct("claude", connection_id="conn_over_limit_33")

    def _task_index_doc(self, task_id: str) -> dict:
        return {
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "version": 1,
            "tasks": {
                task_id: {
                    "contractVersion": CONTRACT_VERSION,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "taskVersion": 1,
                    "executionEpoch": 1,
                    "status": "active",
                    "resourceBindings": [],
                    "objectRevision": 1,
                    "deliveryRevision": 1,
                    "envelopeFingerprint": "a" * 64,
                    "keyEpoch": self.f.registry.key_epoch,
                    "createdAt": "1970-01-01T00:16:40Z",
                    "updatedAt": "1970-01-01T00:16:40Z",
                }
            },
            "cursors": {},
        }

    def _task_definition_row(
        self, task_id: str, *, status: str, purge_after: int | None = None
    ) -> dict:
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
                "stableOperationId": f"rules_op_{task_id}_0001",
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
        definition = plan_task_rules(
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
        control = rules_ctrl
        if status in {"trashed", "purged"}:
            trash_ctrl = self.f.sign(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": "folioview.task-center.v1",
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "artifactType": "task_center_control",
                    "action": "trash",
                    "rootKeyId": self.f.root_id,
                    "deviceSigningKeyId": self.f.kid("device_sig"),
                    "registrySequence": self.f.registry.registry_sequence,
                    "checkpointDigest": self.f.registry.checkpoint_digest,
                    "keyEpoch": self.f.registry.key_epoch,
                    "issuedAt": self.fx.now,
                    "stableOperationId": f"trash_op_{task_id}_0001",
                    "expectedDefinitionVersion": definition["definitionVersion"],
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
            definition = plan_task_lifecycle(
                trash_ctrl,
                action="trash",
                registry=self.f.registry,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                task_id=task_id,
                current_definition=definition,
                now=self.fx.now,
            )
            control = trash_ctrl
            if status == "purged":
                purge_ctrl = self.f.sign(
                    {
                        "contractVersion": CONTRACT_VERSION,
                        "profile": "folioview.task-center.v1",
                        "ownerSubject": self.f.owner,
                        "vaultId": self.f.vault,
                        "taskId": task_id,
                        "artifactType": "task_center_control",
                        "action": "purge",
                        "rootKeyId": self.f.root_id,
                        "deviceSigningKeyId": self.f.kid("device_sig"),
                        "registrySequence": self.f.registry.registry_sequence,
                        "checkpointDigest": self.f.registry.checkpoint_digest,
                        "keyEpoch": self.f.registry.key_epoch,
                        "issuedAt": self.fx.now,
                        "stableOperationId": f"purge_op_{task_id}_0001",
                        "expectedDefinitionVersion": definition["definitionVersion"],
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
                definition = plan_task_lifecycle(
                    purge_ctrl,
                    action="purge",
                    registry=self.f.registry,
                    owner_subject=self.f.owner,
                    vault_id=self.f.vault,
                    task_id=task_id,
                    current_definition=definition,
                    now=self.fx.now,
                )
                control = purge_ctrl
        if purge_after is not None:
            definition["purgeAfter"] = purge_after
        return {
            "definition": definition,
            "control": control,
            "assignmentIds": [],
            "legacyHead": None,
        }

    def test_full_erasure_removes_byok_results_local_imports_and_orchestrated_tasks(self):
        # Part 1: Owner task with bresult_* and lresult_*
        task_id = "task_clean_erase_01"
        owner_task_row = self._task_definition_row(task_id, status="purged")
        b_id, b_op = "bresult_test_01", "byok_op_test_01"
        l_id, l_op = "lresult_test_01", "local_op_test_01"

        def seed_owner_task(unit):
            unit.put(
                document_path("hub_task_indexes", self.f.owner, self.f.vault),
                self._task_index_doc(task_id),
            )
            unit.put(
                document_path("hub_task_versions", self.f.owner, self.f.vault, task_id, "1"),
                {
                    "contractVersion": CONTRACT_VERSION,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "taskVersion": 1,
                    "executionEpoch": 1,
                    "status": "active",
                    "resourceBindings": [],
                    "envelope": {"mock": True},
                    "createdAt": self.fx.now,
                    "updatedAt": self.fx.now,
                },
            )
            unit.put(task_path(self.f.owner, self.f.vault, task_id), owner_task_row)
            unit.put(
                lifecycle_path(self.f.owner, self.f.vault),
                {"version": 1, "tasks": {task_id: "purged"}},
            )
            append_task_result(unit, self.f.owner, self.f.vault, task_id, b_id)
            append_task_result(unit, self.f.owner, self.f.vault, task_id, l_id)
            unit.put(
                byok_result_path(self.f.owner, self.f.vault, b_id),
                {"receipt": {"stableOperationId": b_op}},
            )
            unit.put(byok_result_content_path(self.f.owner, self.f.vault, b_id), {"jwe": {}})
            unit.put(
                byok_result_operation_path(self.f.owner, self.f.vault, task_id, b_op),
                {"done": True},
            )
            unit.put(
                local_import_path(self.f.owner, self.f.vault, l_id),
                {"receipt": {"stableOperationId": l_op}},
            )
            unit.put(
                local_import_content_path(self.f.owner, self.f.vault, l_id), {"carrierJson": "{}"}
            )
            unit.put(
                local_import_operation_path(self.f.owner, self.f.vault, task_id, l_op),
                {"done": True},
            )

        self.store.transact(seed_owner_task)
        head_before = self.store.transact(
            lambda u: u.get(index_path(self.f.owner, self.f.vault, task_id))["pageId"]
        )
        # Phase 0 never completes on the first maintenance call
        first = self.lifecycle.maintenance(UID, self.f.vault, task_id)
        self.assertFalse(first["complete"])
        calls = 1
        while not first["complete"] and calls < 20:
            first = self.lifecycle.maintenance(UID, self.f.vault, task_id)
            calls += 1
        self.assertTrue(first["complete"])
        self.assertLess(calls, 15)

        def verify_results_erased(unit):
            for path in (
                index_path(self.f.owner, self.f.vault, task_id),
                page_path(self.f.owner, self.f.vault, task_id, head_before),
                byok_result_path(self.f.owner, self.f.vault, b_id),
                byok_result_content_path(self.f.owner, self.f.vault, b_id),
                byok_result_operation_path(self.f.owner, self.f.vault, task_id, b_op),
                local_import_path(self.f.owner, self.f.vault, l_id),
                local_import_content_path(self.f.owner, self.f.vault, l_id),
                local_import_operation_path(self.f.owner, self.f.vault, task_id, l_op),
            ):
                self.assertIsNone(unit.get(path), f"Expected deleted: {path}")

        self.store.transact(verify_results_erased)

        # Part 2: Agent-orchestrated task (no hub_task_indexes entry) in trash & complete erasure
        orch_id = "task_orch_erase_01"
        orch_task_row = self._task_definition_row(orch_id, status="trashed")
        orch_purge_after = orch_task_row["definition"]["purgeAfter"]
        proof_jws = self.f.sign({"taskId": orch_id}, "device_sig")

        def seed_orchestrated(unit):
            unit.put(
                orchestrated_index_path(self.f.owner, self.f.vault),
                {"version": 1, "taskIds": [orch_id]},
            )
            unit.put(
                orchestrated_task_path(self.f.owner, self.f.vault, orch_id),
                {
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "taskVersion": 1,
                    "executionEpoch": 1,
                    "status": "trashed",
                    "resourceBindings": [],
                    "pendingConsentAssignments": {},
                    "carrier": {"proof": proof_jws, "jwe": {}},
                    "createdAt": self.fx.now,
                    "updatedAt": self.fx.now,
                },
            )
            unit.put(
                orchestration_limit_path(self.f.owner, "task", orch_id),
                {"count": 1},
            )
            unit.put(
                task_path(self.f.owner, self.f.vault, orch_id),
                orch_task_row,
            )
            unit.put(
                lifecycle_path(self.f.owner, self.f.vault),
                {"version": 2, "tasks": {orch_id: "trashed"}},
            )

        self.store.transact(seed_orchestrated)
        trash_page = self.lifecycle.trash(UID, self.f.vault)
        self.assertEqual(len(trash_page["items"]), 1)
        self.assertIsNone(trash_page["items"][0]["envelope"])
        self.assertEqual(trash_page["items"][0]["orchestratedTask"]["taskId"], orch_id)

        self.fx.now = orch_purge_after + 1
        for _ in range(20):
            prog = self.lifecycle.maintenance(UID, self.f.vault, orch_id)
            if prog["complete"]:
                break
        self.assertTrue(prog["complete"])
        self.assertEqual(self.lifecycle.trash(UID, self.f.vault)["items"], [])
        self.store.transact(
            lambda u: [
                self.assertIsNone(u.get(orchestrated_index_path(self.f.owner, self.f.vault))),
                self.assertIsNone(
                    u.get(orchestrated_task_path(self.f.owner, self.f.vault, orch_id))
                ),
                self.assertIsNone(u.get(orchestration_limit_path(self.f.owner, "task", orch_id))),
            ]
        )
