"""Batch task activation, zero-holdings discovery skipping, and version-bound readiness."""

import json
import os
import unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch

import test_catalogue as catalogues
import test_persistent_publications as publications
import test_persistent_resource_store as consents
import test_provider_slot_store as providers
from fastapi.testclient import TestClient
from fixtures import UID
from test_oauth import TASK
from test_persistent_content import PersistentContentFixture
from test_persistent_identity_store import CONNECTION

from app.account_legacy_paths import recover_paths
from app.api import require_owner
from app.catalogue import CatalogueService
from app.main import app
from app.manual_intents import ManualOwnerService
from app.persistent_agents import stored_identity
from app.provider_connections import ProviderConnectionService, sealed_keys_path
from app.store import document_path
from app.task_detail import read_task_detail
from app.task_retention_worker import process_due
from app.tasks import TaskService
from folioview_shared.encrypted.batch_activation import (
    EXECUTOR_READINESS_PROFILE,
    PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
    TASK_CENTER_BATCH_ACTIVATION_PROFILE,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts, signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.persistent_content import BINDING_FIELDS, seal_persistent_content
from folioview_shared.encrypted.provider_connections import provider_review_digest, provider_slot_id
from folioview_shared.encrypted.sealed_agent_keys import seal_server_agent_keys
from folioview_shared.encrypted.task_center import TASK_CENTER_PROFILE, assignment_id


class BatchActivationAndReadinessTests(unittest.TestCase):
    def setUp(self):
        self.pf = providers.ProviderConnectionTests()
        self.pf.setUp()
        self.addCleanup(self.pf.doCleanups)
        self.f, self.store = self.pf.f, self.pf.store
        self.fx = consents.ResourceConsentStoreTests()
        self.fx.store, self.fx.f = self.store, self.f
        self.fx.serial = 0
        self.serial = 0

        # Enroll 2 providers cleanly (muse and chatgpt), leaving claude/gemini unconnected.
        credential, op2, self.second = self.pf.pending_second_connection()

        def second_provider(unit):
            path = document_path("hub_oauth_connections", self.f.owner, self.second)
            unit.put(path, {**unit.get(path), "provider": "chatgpt"})

        self.store.transact(second_provider)
        packet, op = self.pf.packet()
        self.muse_slot = self.pf.apply(packet, op)["slot"]
        state = self.pf.service.state(UID, self.f.vault, "chatgpt")
        packet, op = self.pf.packet(credential, op2, state=state)
        packet["review"].update(
            provider="chatgpt", slotId=provider_slot_id(self.f.owner, "chatgpt")
        )
        _, payload = _signed_parts(packet["approval"])
        payload.update(
            provider="chatgpt",
            slotId=provider_slot_id(self.f.owner, "chatgpt"),
            reviewDigest=provider_review_digest(packet["review"]),
        )
        packet["approval"] = self.f.sign(payload)
        self.chatgpt_slot = self.pf.service.command(UID, self.f.vault, "chatgpt", packet, op)[
            "slot"
        ]
        self.fx.now = self.pf.fx.fx.now

        self.watchlist_ref = {
            "kind": "watchlist",
            "sourceService": "user",
            "resourceId": "watchlist_default",
            "incarnation": "inc_user",
        }
        self.catalogue = consents.Catalogue([self.f.resource, self.watchlist_ref])
        self.catalogue.revision = 1
        self.p = publications.PublicationTests()
        self.p.fx, self.p.f, self.p.serial = self.fx, self.f, 0
        self.owner = ManualOwnerService(self.store, self.catalogue, clock=lambda: self.fx.now)
        self.providers_svc = ProviderConnectionService(
            self.store,
            audience="https://synthetic-hub.example",
            client_ids=[self.pf.fx.conn["clientId"]],
            clock=lambda: self.fx.now,
            user_vaults=self.owner.user_vaults,
        )
        self.tasks = TaskService(self.store, self.catalogue, clock=lambda: self.fx.now)

    def _sign_control(
        self,
        action,
        *,
        definition=None,
        slot=None,
        identity=None,
        fingerprint=None,
        assignment=None,
        schedule=None,
        task=TASK,
        **changes,
    ):
        self.serial += 1
        op = f"batch_owner_operation_{self.serial:04d}"
        value = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "taskId": task,
            "taskVersion": 1,
            "executionEpoch": 1,
            "artifactType": "task_center_control",
            "action": action,
            "rootKeyId": self.f.root_id,
            "deviceSigningKeyId": self.f.kid("device_sig"),
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
            "stableOperationId": op,
            "expectedDefinitionVersion": 0
            if definition is None
            else definition["definitionVersion"],
            "expectedAssignmentVersion": None,
            "assignmentId": None,
            "schedule": schedule,
            "assignment": None,
            "intent": None,
        }
        if action in {"set_assignment", "remove_assignment"}:
            value.update(
                assignmentId=assignment_id(self.f.owner, self.f.vault, task, slot["slotId"]),
                expectedAssignmentVersion=0
                if assignment is None
                else assignment["assignmentVersion"],
            )
        if action == "set_assignment":
            value["assignment"] = {
                "slotId": slot["slotId"],
                "provider": slot["provider"],
                "slotGeneration": slot["slotGeneration"],
                "credential": slot["currentCredential"],
                "agentId": identity["agentId"],
                "authorityFingerprint": fingerprint,
            }
        value.update(changes)
        return op, self.f.sign(value)

    def _task_carrier(self, connection, identity, task_fp):
        self.serial += 1
        op = f"batch_publication_op_{self.serial:04d}"
        self.f.identity = identity
        self.f.client = identity["clientId"]
        c = PersistentContentFixture.content_context(self.f, "task")
        c.update(
            issuedAt=self.fx.now,
            registrySequence=self.f.registry.registry_sequence,
            checkpointDigest=self.f.registry.checkpoint_digest,
            stableOperationId=op,
            taskId=TASK,
            objectId=TASK,
            taskVersion=1,
            executionEpoch=1,
            ownerTaskFingerprint=task_fp,
            expectedAuthorityVersion=0,
            expectedAuthorityDigest=None,
            authorityVersion=1,
            resourceBindings=[{"ref": self.watchlist_ref, "sourceEpoch": 1}],
        )
        c.update({k: identity[k] for k in BINDING_FIELDS})
        c["recipients"] = sorted(
            [
                {**r, "keyId": identity["agentEncryptionKeyId"]} if r["role"] == "agent_enc" else r
                for r in c["recipients"]
            ],
            key=lambda r: r["keyId"],
        )
        val = PersistentContentFixture.private_content(self.f, c)
        keys = PersistentContentFixture.public_keys(self.f, c)
        carrier = seal_persistent_content(val, keys, context=c, signing_private_key=self.f.root)
        return op, carrier, signing_input_fingerprint(carrier["proof"])

    def test_zero_holdings_discovery_skips_portfolio_and_kms(self):
        fx = catalogues.CatalogueTests()
        fx.setUpClass()
        fx.setUp()
        self.addCleanup(fx.doCleanups)
        cat = CatalogueService(fx.vaults, fx.sources)
        user_only = cat.read(UID, required_kinds={"watchlist"})
        self.assertEqual(
            [call[1] for call in fx.calls],
            [catalogues.USER + "/internal/v2/resources/catalogue"],
        )
        self.assertEqual(len(fx.token_calls), 1)
        self.assertEqual(
            [g["kind"] for g in user_only["groups"]],
            ["holdings", "watchlist", "channel_follows"],
        )

        # Empty required_kinds makes 0 HTTP calls and 0 KMS/token calls.
        fx.calls.clear()
        fx.token_calls.clear()
        discover_empty = fx.sources.discover(UID, [], required_kinds=set())
        self.assertEqual(discover_empty, {"user": {}, "portfolio": []})
        self.assertEqual(fx.calls, [])
        self.assertEqual(fx.token_calls, [])

    def test_activation_contexts_batch_and_single_pass_activate_batch_and_readiness(self):
        # Create a watchlist-only task (0 holdings) so activate-batch skips portfolio discovery.
        body = self.f.task_body(resources=[{"ref": self.watchlist_ref, "sourceEpoch": 1}])
        task_fp = signing_input_fingerprint(body["envelope"]["signedObject"])
        self.tasks.create(UID, body, "synthetic_oauth_task_create_1", self.f.kid("device_sig"))

        # Check batched activation-contexts/query across 4 providers (2 connected, 2 unconnected).
        ctx_batch = self.providers_svc.activation_contexts_batch(
            UID,
            self.f.vault,
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
                "providers": ["muse", "chatgpt", "claude", "gemini"],
            },
        )
        self.assertEqual(ctx_batch["profile"], PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE)
        by_provider = {item["provider"]: item for item in ctx_batch["items"]}
        self.assertEqual(by_provider["muse"]["connectionId"], CONNECTION)
        self.assertEqual(by_provider["chatgpt"]["connectionId"], self.second)
        self.assertIsNone(by_provider["claude"]["connectionId"])
        self.assertIsNone(by_provider["gemini"]["connectionId"])

        muse_identity = self.store.transact(
            lambda u: stored_identity(u, self.f.owner, self.f.vault, CONNECTION)
        )["identity"]
        gpt_identity = self.store.transact(
            lambda u: stored_identity(u, self.f.owner, self.f.vault, self.second)
        )["identity"]

        schedule = {
            "frequency": "daily",
            "days": [],
            "localTime": "09:00",
            "timeZone": "America/Toronto",
            "effectiveFrom": self.fx.now,
            "graceMinutes": 60,
            "dstGap": "skip",
            "dstFold": "first",
        }
        rules_op, rules_cmd = self._sign_control("set_rules", schedule=schedule)
        projected_def = {
            "taskVersion": 1,
            "executionEpoch": 1,
            "ruleVersion": 1,
            "lifecycleEpoch": 1,
            "definitionVersion": 1,
        }

        muse_pub_op, muse_carrier, muse_task_fp = self._task_carrier(
            CONNECTION, muse_identity, task_fp
        )
        gpt_pub_op, gpt_carrier, gpt_task_fp = self._task_carrier(
            self.second, gpt_identity, task_fp
        )
        muse_assign_op, muse_assign_cmd = self._sign_control(
            "set_assignment",
            definition=projected_def,
            slot=self.muse_slot,
            identity=muse_identity,
            fingerprint=muse_task_fp,
        )
        gpt_assign_op, gpt_assign_cmd = self._sign_control(
            "set_assignment",
            definition=projected_def,
            slot=self.chatgpt_slot,
            identity=gpt_identity,
            fingerprint=gpt_task_fp,
        )
        wrap_key = os.urandom(32)
        from folioview_shared.encrypted.jsonutil import b64url_encode

        def _private_jwk(key) -> dict:
            exported = key.export(private_key=True, as_dict=True)
            return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}

        server_env = seal_server_agent_keys(
            {
                "privateSchemaVersion": 1,
                "agentSigningKeyId": self.f.kid("A1_sig"),
                "agentSigningPrivateJwk": _private_jwk(self.f.keys["A1_sig"]),
                "agentEncryptionKeyId": self.f.kid("A1_enc"),
                "agentEncryptionPrivateJwk": _private_jwk(self.f.keys["A1_enc"]),
            },
            wrapping_key=wrap_key,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            provider="muse",
            slot_id=self.muse_slot["slotId"],
            credential_fingerprint=self.muse_slot["currentCredential"]["credentialFingerprint"],
        )

        # Spy on catalogue.read to confirm 1 scoped source read (no holdings lookup).
        read_calls = []
        orig_read = self.catalogue.read

        def spy_read(uid, **kwargs):
            read_calls.append(kwargs)
            return orig_read(uid)

        self.catalogue.read = spy_read

        batch_request = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
            "setRules": {"operationId": rules_op, "command": rules_cmd},
            "removeAssignments": [],
            "providers": [
                {
                    "provider": "muse",
                    "connectionId": CONNECTION,
                    "resourceConsent": None,
                    "publications": [
                        {
                            "kind": "task",
                            "operationId": muse_pub_op,
                            "carrier": muse_carrier,
                            "resolveResource": False,
                        }
                    ],
                    "setAssignment": {"operationId": muse_assign_op, "command": muse_assign_cmd},
                    "serverSealedAgentKeys": {
                        "action": "upsert",
                        "envelope": server_env,
                        "serverWrappingKey": b64url_encode(wrap_key),
                    },
                },
                {
                    "provider": "chatgpt",
                    "connectionId": self.second,
                    "resourceConsent": None,
                    "publications": [
                        {
                            "kind": "task",
                            "operationId": gpt_pub_op,
                            "carrier": gpt_carrier,
                            "resolveResource": False,
                        }
                    ],
                    "setAssignment": {"operationId": gpt_assign_op, "command": gpt_assign_cmd},
                    "serverSealedAgentKeys": None,
                },
            ],
        }
        batch_resp = self.owner.activate_batch(
            UID, self.f.vault, TASK, batch_request, "activate_batch_operation_0001"
        )
        self.assertEqual(batch_resp["profile"], TASK_CENTER_BATCH_ACTIVATION_PROFILE)
        self.assertEqual(len(read_calls), 1)
        self.assertEqual(read_calls[0].get("required_kinds"), frozenset({"watchlist"}))
        self.assertEqual(len(batch_resp["providerReceipts"]), 2)
        self.assertEqual(batch_resp["providerReceipts"][0]["serverSealedKeysStatus"], "upserted")
        self.assertIsNotNone(
            self.store.transact(
                lambda u: u.get(sealed_keys_path(self.f.owner, self.f.vault, "muse"))
            )
        )
        self.assertEqual(len(batch_resp["detail"]["state"]["assignments"]), 2)
        self.assertEqual(batch_resp["detail"]["readiness"]["items"], [])

        # Exact replay returns identical receipts without failing on version CAS.
        replay = self.owner.activate_batch(
            UID, self.f.vault, TASK, batch_request, "activate_batch_operation_0002"
        )
        self.assertEqual(replay["rulesReceipt"], batch_resp["rulesReceipt"])

        # Readiness ack, detail/query(includeReadiness=True), staleness, delete, purge cleanup.
        muse_aid = batch_resp["providerReceipts"][0]["assignmentReceipt"]["assignment"][
            "assignmentId"
        ]
        ack_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": EXECUTOR_READINESS_PROFILE,
            "assignmentId": muse_aid,
            "provider": "muse",
            "confirmedTaskVersion": 1,
            "confirmedExecutionEpoch": 1,
            "confirmedRuleVersion": 1,
            "confirmedAssignmentVersion": 1,
            "confirmedRoute": "mcp",
            "confirmedConnectionId": CONNECTION,
            "confirmationKind": "external_schedule",
        }
        # Stale version ack must fail closed with version_conflict.
        with self.assertRaises(ContractError) as err:
            self.owner.ack_readiness(
                UID, self.f.vault, TASK, {**ack_payload, "confirmedRuleVersion": 2}
            )
        self.assertEqual(err.exception.code, "version_conflict")

        readiness = self.owner.ack_readiness(UID, self.f.vault, TASK, ack_payload)
        self.assertEqual(len(readiness["items"]), 1)
        self.assertFalse(readiness["items"][0]["stale"])

        detail = read_task_detail(
            self.owner,
            UID,
            self.f.vault,
            TASK,
            {
                "contractVersion": CONTRACT_VERSION,
                "includePacket": False,
                "includeAttribution": False,
                "includeManual": True,
                "includeReadiness": True,
            },
        )
        self.assertEqual(len(detail["readiness"]["items"]), 1)
        self.assertFalse(detail["readiness"]["items"][0]["stale"])

        # Schedule edit bumps ruleVersion -> stored readiness ack flips to stale=["rule_version"].
        next_op, next_rules = self._sign_control(
            "set_rules",
            definition=batch_resp["rulesReceipt"]["definition"],
            schedule={
                "frequency": "daily",
                "days": [],
                "localTime": "10:15",
                "timeZone": "America/Toronto",
                "effectiveFrom": self.fx.now,
                "graceMinutes": 60,
                "dstGap": "skip",
                "dstFold": "first",
            },
        )
        self.owner.command(UID, self.f.vault, TASK, next_rules, next_op)
        stale_readiness = self.owner.readiness_state(UID, self.f.vault, TASK)
        self.assertEqual(stale_readiness["items"][0]["stale"], True)
        self.assertEqual(stale_readiness["items"][0]["staleReasons"], ["rule_version"])

        # Delete readiness clears it cleanly.
        cleared = self.owner.delete_readiness(UID, self.f.vault, TASK, muse_aid)
        self.assertEqual(cleared["items"], [])

        # Re-assign under ruleVersion=2, re-confirm readiness, then purge -> readiness cleared.
        updated_state = self.owner.state(UID, self.f.vault, TASK)
        updated_def = updated_state["rules"]["definition"]
        cur_muse_assign = next(
            row["assignment"]
            for row in updated_state["assignments"]
            if row["assignment"]["assignmentId"] == muse_aid
        )
        reassign_op, reassign_cmd = self._sign_control(
            "set_assignment",
            definition=updated_def,
            slot=self.muse_slot,
            identity=muse_identity,
            fingerprint=muse_task_fp,
            assignment=cur_muse_assign,
        )
        self.owner.command(UID, self.f.vault, TASK, reassign_cmd, reassign_op)
        self.owner.ack_readiness(
            UID,
            self.f.vault,
            TASK,
            {
                **ack_payload,
                "confirmedRuleVersion": 2,
                "confirmedAssignmentVersion": cur_muse_assign["assignmentVersion"] + 1,
            },
        )
        self.assertIsNotNone(
            self.store.transact(
                lambda u: u.get(
                    document_path(
                        "hub_center_readiness", self.f.owner, self.f.vault, TASK, muse_aid
                    )
                )
            )
        )

        # Warm multi-provider schedule edit via activate-batch commits in <= 2 store transactions.
        warm_state = self.owner.state(UID, self.f.vault, TASK)
        warm_def = warm_state["rules"]["definition"]
        warm_rule_op, warm_rule_cmd = self._sign_control(
            "set_rules",
            definition=warm_def,
            schedule={
                "frequency": "daily",
                "days": [],
                "localTime": "10:30",
                "timeZone": "America/Toronto",
                "effectiveFrom": self.fx.now,
                "graceMinutes": 60,
                "dstGap": "skip",
                "dstFold": "first",
            },
        )
        projected_warm = {
            **warm_def,
            "definitionVersion": warm_def["definitionVersion"] + 1,
            "ruleVersion": warm_def["ruleVersion"] + 1,
        }
        warm_muse_cur = next(
            row["assignment"]
            for row in warm_state["assignments"]
            if row["assignment"]["provider"] == "muse"
        )
        warm_gpt_cur = next(
            row["assignment"]
            for row in warm_state["assignments"]
            if row["assignment"]["provider"] == "chatgpt"
        )
        warm_muse_op, warm_muse_cmd = self._sign_control(
            "set_assignment",
            definition=projected_warm,
            slot=self.muse_slot,
            identity=muse_identity,
            fingerprint=muse_task_fp,
            assignment=warm_muse_cur,
        )
        warm_gpt_op, warm_gpt_cmd = self._sign_control(
            "set_assignment",
            definition=projected_warm,
            slot=self.chatgpt_slot,
            identity=gpt_identity,
            fingerprint=gpt_task_fp,
            assignment=warm_gpt_cur,
        )
        warm_req = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
            "setRules": {"operationId": warm_rule_op, "command": warm_rule_cmd},
            "removeAssignments": [],
            "providers": [
                {
                    "provider": "muse",
                    "connectionId": CONNECTION,
                    "resourceConsent": None,
                    "publications": [],
                    "setAssignment": {"operationId": warm_muse_op, "command": warm_muse_cmd},
                    "serverSealedAgentKeys": None,
                },
                {
                    "provider": "chatgpt",
                    "connectionId": self.second,
                    "resourceConsent": None,
                    "publications": [],
                    "setAssignment": {"operationId": warm_gpt_op, "command": warm_gpt_cmd},
                    "serverSealedAgentKeys": None,
                },
            ],
        }
        tx_count = 0
        orig_transact = self.store.transact

        def counting_transact(fn):
            nonlocal tx_count
            tx_count += 1
            return orig_transact(fn)

        with patch.object(self.store, "transact", side_effect=counting_transact):
            warm_resp = self.owner.activate_batch(
                UID, self.f.vault, TASK, warm_req, "activate_batch_operation_warm_1"
            )
        self.assertLessEqual(tx_count, 2)
        self.assertEqual(warm_resp["rulesReceipt"]["definition"]["schedule"]["localTime"], "10:30")
        self.assertTrue(warm_resp["detail"]["readiness"]["items"][0]["stale"])

        cur_def = self.owner.state(UID, self.f.vault, TASK)["rules"]["definition"]
        trash_op, trash_cmd = self._sign_control("trash", definition=cur_def)
        cur_def = self.owner.command(UID, self.f.vault, TASK, trash_cmd, trash_op)["definition"]
        result = process_due(self.store, apply=True, clock=lambda: cur_def["purgeAfter"])
        self.assertEqual(result["completed"], 1)
        with closing(self.store.connect()) as db:
            self.assertEqual(
                db.execute(
                    "SELECT count(*) FROM hub_documents WHERE path LIKE ?",
                    ("hub_center_readiness/%",),
                ).fetchone(),
                (0,),
            )

    def test_account_legacy_paths_recovers_hub_center_readiness(self):
        fake_snap = SimpleNamespace(
            reference=SimpleNamespace(parent=SimpleNamespace(id="hub_center_tasks")),
            to_dict=lambda: {
                "definition": {"taskId": TASK, "vaultId": self.f.vault},
                "assignmentIds": ["assign_01"],
            },
        )
        recovered = recover_paths(
            {
                str(document_path("hub_center_tasks", self.f.owner, self.f.vault, TASK)): (
                    self.f.owner,
                    fake_snap,
                )
            },
            {},
            {},
        )
        self.assertIn(
            str(
                document_path("hub_center_readiness", self.f.owner, self.f.vault, TASK, "assign_01")
            ),
            recovered,
        )

    def test_batch_route_and_readiness_http_endpoints(self):
        body = self.f.task_body(resources=[{"ref": self.watchlist_ref, "sourceEpoch": 1}])
        task_fp = signing_input_fingerprint(body["envelope"]["signedObject"])
        self.tasks.create(UID, body, "synthetic_oauth_task_create_1", self.f.kid("device_sig"))
        muse_identity = self.store.transact(
            lambda u: stored_identity(u, self.f.owner, self.f.vault, CONNECTION)
        )["identity"]
        rules_op, rules_cmd = self._sign_control("set_rules", schedule=None)
        projected_def = {
            "taskVersion": 1,
            "executionEpoch": 1,
            "ruleVersion": 1,
            "lifecycleEpoch": 1,
            "definitionVersion": 1,
        }
        pub_op, carrier, pub_fp = self._task_carrier(CONNECTION, muse_identity, task_fp)
        assign_op, assign_cmd = self._sign_control(
            "set_assignment",
            definition=projected_def,
            slot=self.muse_slot,
            identity=muse_identity,
            fingerprint=pub_fp,
        )
        batch_body = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
            "setRules": {"operationId": rules_op, "command": rules_cmd},
            "removeAssignments": [],
            "providers": [
                {
                    "provider": "muse",
                    "connectionId": CONNECTION,
                    "resourceConsent": None,
                    "publications": [
                        {
                            "kind": "task",
                            "operationId": pub_op,
                            "carrier": carrier,
                            "resolveResource": False,
                        }
                    ],
                    "setAssignment": {"operationId": assign_op, "command": assign_cmd},
                    "serverSealedAgentKeys": None,
                }
            ],
        }
        env = {
            "HUB_OAUTH_ENABLED": "1",
            "HUB_OAUTH_ISSUER": "https://synthetic-hub.example",
            "HUB_OAUTH_CONSENT_URL": "https://synthetic-hub.example/oauth/consent",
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
        }
        headers = {"X-FolioView-Contract": CONTRACT_VERSION}
        write_headers = {**headers, "Idempotency-Key": "http_batch_operation_0001"}
        with (
            patch.dict(os.environ, env),
            patch("app.provider_connection_routes.uid_allowed", return_value=True),
            patch("app.task_center_routes.uid_allowed", return_value=True),
        ):
            app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=UID)
            self.addCleanup(lambda: app.dependency_overrides.pop(require_owner, None))
            from app.provider_connection_routes import get_provider_service
            from app.task_center_routes import get_owner_center

            app.dependency_overrides[get_provider_service] = lambda: self.providers_svc
            app.dependency_overrides[get_owner_center] = lambda: self.owner
            self.addCleanup(lambda: app.dependency_overrides.pop(get_provider_service, None))
            self.addCleanup(lambda: app.dependency_overrides.pop(get_owner_center, None))
            client = TestClient(app, base_url="https://synthetic-hub.example")
            resp = client.post(
                f"/api/v3/provider-connections/{self.f.vault}/activation-contexts/query",
                headers=headers,
                json={
                    "contractVersion": CONTRACT_VERSION,
                    "profile": PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
                    "providers": ["muse", "claude"],
                },
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            self.assertEqual(len(resp.json()["items"]), 2)

            with patch.dict(os.environ, {"HUB_TASK_CENTER_ENABLED": "0"}):
                gated = client.post(
                    f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/activate-batch",
                    headers=write_headers,
                    json=batch_body,
                )
                self.assertEqual(gated.status_code, 503)

            activated = client.post(
                f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/activate-batch",
                headers=write_headers,
                json=batch_body,
            )
            self.assertEqual(activated.status_code, 201, activated.text)
            aid = activated.json()["providerReceipts"][0]["assignmentReceipt"]["assignment"][
                "assignmentId"
            ]

            ack_payload = {
                "contractVersion": CONTRACT_VERSION,
                "profile": EXECUTOR_READINESS_PROFILE,
                "assignmentId": aid,
                "provider": "muse",
                "confirmedTaskVersion": 1,
                "confirmedExecutionEpoch": 1,
                "confirmedRuleVersion": 1,
                "confirmedAssignmentVersion": 1,
                "confirmedRoute": "mcp",
                "confirmedConnectionId": CONNECTION,
                "confirmationKind": "conversational_pickup",
            }
            with patch.dict(os.environ, {"HUB_TASK_CENTER_ENABLED": "0"}):
                gated_ack = client.post(
                    f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/readiness",
                    headers=headers,
                    json=ack_payload,
                )
                self.assertEqual(gated_ack.status_code, 503)

            posted = client.post(
                f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/readiness",
                headers=headers,
                json=ack_payload,
            )
            self.assertEqual(posted.status_code, 200, posted.text)
            self.assertEqual(len(posted.json()["items"]), 1)

            fetched = client.get(
                f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/readiness", headers=headers
            )
            self.assertEqual(fetched.status_code, 200)
            self.assertEqual(fetched.json(), posted.json())

            detail = client.post(
                f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/detail/query",
                headers=headers,
                json={
                    "contractVersion": CONTRACT_VERSION,
                    "includePacket": False,
                    "includeAttribution": False,
                    "includeManual": True,
                    "includeReadiness": True,
                },
            )
            self.assertEqual(detail.status_code, 200, detail.text)
            self.assertEqual(detail.json()["readiness"], posted.json())

            deleted = client.delete(
                f"/api/v3/task-center/{self.f.vault}/tasks/{TASK}/readiness/{aid}",
                headers=headers,
            )
            self.assertEqual(deleted.status_code, 200, deleted.text)
            self.assertEqual(deleted.json()["items"], [])

    def test_ack_and_delete_readiness_under_deferred_firestore_tx_writes(self):
        import copy

        body = self.f.task_body(resources=[{"ref": self.watchlist_ref, "sourceEpoch": 1}])
        task_fp = signing_input_fingerprint(body["envelope"]["signedObject"])
        self.tasks.create(UID, body, "synthetic_oauth_task_create_1", self.f.kid("device_sig"))
        muse_identity = self.store.transact(
            lambda u: stored_identity(u, self.f.owner, self.f.vault, CONNECTION)
        )["identity"]
        rules_op, rules_cmd = self._sign_control("set_rules", schedule=None)
        projected_def = {
            "taskVersion": 1,
            "executionEpoch": 1,
            "ruleVersion": 1,
            "lifecycleEpoch": 1,
            "definitionVersion": 1,
        }
        pub_op, carrier, pub_fp = self._task_carrier(CONNECTION, muse_identity, task_fp)
        assign_op, assign_cmd = self._sign_control(
            "set_assignment",
            definition=projected_def,
            slot=self.muse_slot,
            identity=muse_identity,
            fingerprint=pub_fp,
        )
        batch_body = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
            "setRules": {"operationId": rules_op, "command": rules_cmd},
            "removeAssignments": [],
            "providers": [
                {
                    "provider": "muse",
                    "connectionId": CONNECTION,
                    "resourceConsent": None,
                    "publications": [
                        {
                            "kind": "task",
                            "operationId": pub_op,
                            "carrier": carrier,
                            "resolveResource": False,
                        }
                    ],
                    "setAssignment": {"operationId": assign_op, "command": assign_cmd},
                    "serverSealedAgentKeys": None,
                }
            ],
        }
        batch_out = self.owner.activate_batch(
            UID, self.f.vault, TASK, batch_body, "batch_op_deferred_tx_0001"
        )
        aid = batch_out["providerReceipts"][0]["assignmentReceipt"]["assignment"]["assignmentId"]

        orig_transact = self.store.transact

        class DeferredTxUnit:
            def __init__(self, inner):
                self._inner = inner
                self._wrote = False
                self._ops = []

            def __getattr__(self, name):
                return getattr(self._inner, name)

            def get(self, path):
                if self._wrote:
                    raise AssertionError(f"Firestore transaction read after write: {path}")
                return self._inner.get(path)

            def get_many(self, paths, *, field_paths=None):
                if self._wrote:
                    raise AssertionError(f"Firestore transaction get_many after write: {paths}")
                return self._inner.get_many(paths, field_paths=field_paths)

            def put(self, path, value):
                self._wrote = True
                self._ops.append(("put", path, copy.deepcopy(value)))

            def delete(self, path):
                self._wrote = True
                self._ops.append(("delete", path, None))

            def flush(self):
                for kind, path, val in self._ops:
                    if kind == "put":
                        self._inner.put(path, val)
                    else:
                        self._inner.delete(path)

        def deferred_transact(fn):
            def wrapped(inner_unit):
                proxy = DeferredTxUnit(inner_unit)
                out = fn(proxy)
                proxy.flush()
                return out

            return orig_transact(wrapped)

        ack_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": EXECUTOR_READINESS_PROFILE,
            "assignmentId": aid,
            "provider": "muse",
            "confirmedTaskVersion": 1,
            "confirmedExecutionEpoch": 1,
            "confirmedRuleVersion": 1,
            "confirmedAssignmentVersion": 1,
            "confirmedRoute": "mcp",
            "confirmedConnectionId": CONNECTION,
            "confirmationKind": "external_schedule",
        }
        with patch.object(self.store, "transact", side_effect=deferred_transact):
            posted = self.owner.ack_readiness(UID, self.f.vault, TASK, ack_payload)
        self.assertEqual(len(posted["items"]), 1)
        self.assertFalse(posted["items"][0]["stale"])
        self.assertEqual(posted["items"][0]["ack"]["assignmentId"], aid)
        self.assertEqual(self.owner.readiness_state(UID, self.f.vault, TASK), posted)

        with patch.object(self.store, "transact", side_effect=deferred_transact):
            cleared = self.owner.delete_readiness(UID, self.f.vault, TASK, aid)
        self.assertEqual(cleared["items"], [])
        self.assertEqual(self.owner.readiness_state(UID, self.f.vault, TASK)["items"], [])
