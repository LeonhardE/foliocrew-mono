"""Tests for FND-021 batch task activation, context query, and readiness contracts."""

import copy
import subprocess
import unittest
from pathlib import Path

from jwcrypto import jwk

from folioview_shared.encrypted import task_center
from folioview_shared.encrypted.batch_activation import (
    EXECUTOR_READINESS_PROFILE,
    PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
    READINESS_AUTHORITY,
    TASK_CENTER_BATCH_ACTIVATION_PROFILE,
    evaluate_executor_readiness_ack,
    validate_activation_context_batch_request,
    validate_activation_context_batch_response,
    validate_batch_activation_request,
    validate_batch_activation_response,
    validate_executor_readiness_ack,
    validate_executor_readiness_ack_request,
    validate_executor_readiness_state,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import jwk_thumbprint, sign_jws
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.provider_connections import provider_slot_id
from folioview_shared.encrypted.sealed_agent_keys import seal_server_agent_keys

REPO_ROOT = Path(__file__).resolve().parents[3]


def _sample_carrier(sig_key, sig_priv, sig_kid):
    pub = {field: sig_priv[field] for field in ("kty", "crv", "x", "y")}
    proof = sign_jws({"synthetic": "carrier"}, sig_key, typ="fv-control+jws")
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": "folioview.persistent-content.v1",
        "proof": proof,
        "jwe": {
            "protected": "eyJhbGciOiJFQ0RILUVTK0EyNTZLVyIsImVuYyI6IkEyNTZHQ00ifQ",
            "aad": "e30",
            "iv": "AAAAAAAAAAAAAAAA",
            "ciphertext": "Zm9v",
            "tag": "AAAAAAAAAAAAAAAAAAAAAA",
            "recipients": [
                {
                    "header": {"kid": sig_kid, "epk": pub},
                    "encrypted_key": "A" * 54,
                }
            ],
        },
    }


def _jwk_pair():
    key = jwk.JWK.generate(kty="EC", crv="P-256")
    priv = key.export(private_key=True, as_dict=True)
    private_jwk = {field: priv[field] for field in ("kty", "crv", "x", "y", "d")}
    public_jwk = {field: priv[field] for field in ("kty", "crv", "x", "y")}
    return key, private_jwk, jwk_thumbprint(public_jwk)


class BatchActivationContractTests(unittest.TestCase):
    def setUp(self):
        self.owner = "owner_A"
        self.vault = "vault_A"
        self.task = "task_A"

    def test_activation_context_batch_contracts_are_closed_and_unique(self):
        request = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
            "providers": ["muse", "chatgpt", "claude", "gemini"],
        }
        self.assertEqual(validate_activation_context_batch_request(request), request)
        with self.assertRaises(ContractError):
            validate_activation_context_batch_request({**request, "providers": ["muse", "muse"]})
        with self.assertRaises(ContractError):
            validate_activation_context_batch_request({**request, "extra": True})

        slot_id = provider_slot_id(self.owner, "chatgpt")
        item = {
            "provider": "chatgpt",
            "connectionId": "conn_chatgpt_1",
            "slot": {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.provider-connection-slot.v1",
                "ownerSubject": self.owner,
                "vaultId": self.vault,
                "provider": "chatgpt",
                "slotId": slot_id,
                "slotVersion": 1,
                "slotGeneration": 1,
                "currentCredential": {
                    "connectionId": "conn_chatgpt_1",
                    "clientId": "chatgpt_web",
                    "credentialGeneration": 1,
                    "credentialFingerprint": "a" * 64,
                },
                "lastCredential": {
                    "connectionId": "conn_chatgpt_1",
                    "clientId": "chatgpt_web",
                    "credentialGeneration": 1,
                    "credentialFingerprint": "a" * 64,
                },
            },
            "identityState": {"ok": True},
            "resourceState": {"consent": None, "operations": []},
            "receipts": [],
            "publishedResources": [],
        }
        response = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
            "items": [item],
        }
        self.assertEqual(validate_activation_context_batch_response(response), response)
        with self.assertRaises(ContractError):
            validate_activation_context_batch_response({**response, "items": [item, item]})

    def test_batch_activation_request_and_response_validation(self):
        sig_key, sig_priv, sig_kid = _jwk_pair()
        _, enc_priv, enc_kid = _jwk_pair()
        cmd = sign_jws({"action": "set_rules"}, sig_key, typ="fv-control+jws")
        envelope = seal_server_agent_keys(
            {
                "privateSchemaVersion": 1,
                "agentSigningKeyId": sig_kid,
                "agentEncryptionKeyId": enc_kid,
                "agentSigningPrivateJwk": sig_priv,
                "agentEncryptionPrivateJwk": enc_priv,
            },
            wrapping_key=b"\x01" * 32,
            owner_subject=self.owner,
            vault_id=self.vault,
            provider="gemini",
            slot_id=provider_slot_id(self.owner, "gemini"),
            credential_fingerprint="d" * 64,
        )
        carrier = _sample_carrier(sig_key, sig_priv, sig_kid)
        request = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
            "setRules": {"operationId": "batch_rules_op_0000000001", "command": cmd},
            "removeAssignments": [
                {
                    "operationId": "batch_remove_op_000000001",
                    "command": cmd,
                    "deleteServerSealedKeys": True,
                }
            ],
            "providers": [
                {
                    "provider": "gemini",
                    "connectionId": "conn_gemini_1",
                    "resourceConsent": {
                        "operationId": "batch_consent_op_0000001",
                        "command": cmd,
                    },
                    "publications": [
                        {
                            "kind": "task",
                            "operationId": "batch_pub_op_00000000001",
                            "carrier": carrier,
                            "resolveResource": False,
                        }
                    ],
                    "setAssignment": {
                        "operationId": "batch_assign_op_00000001",
                        "command": cmd,
                    },
                    "serverSealedAgentKeys": {"action": "upsert", "envelope": envelope},
                }
            ],
        }
        self.assertEqual(validate_batch_activation_request(request), request)

        with self.assertRaises(ContractError):
            validate_batch_activation_request(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
                    "setRules": None,
                    "removeAssignments": [],
                    "providers": [],
                }
            )
        dup_op = copy.deepcopy(request)
        dup_op["removeAssignments"][0]["operationId"] = "batch_rules_op_0000000001"
        with self.assertRaises(ContractError):
            validate_batch_activation_request(dup_op)

        response = {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
            "rulesReceipt": {"operationId": "batch_rules_op_0000000001"},
            "removedAssignmentReceipts": [
                {
                    "operationId": "batch_remove_op_000000001",
                    "assignmentId": "assign_old_1",
                    "receipt": {},
                }
            ],
            "providerReceipts": [
                {
                    "provider": "gemini",
                    "connectionId": "conn_gemini_1",
                    "consentReceipt": {"operationId": "batch_consent_op_0000001"},
                    "publicationReceipts": [
                        {
                            "operationId": "batch_pub_op_00000000001",
                            "kind": "task",
                            "receipt": {},
                        }
                    ],
                    "assignmentReceipt": {"assignment": {"assignmentId": "assign_new_1"}},
                    "serverSealedKeysStatus": "upserted",
                }
            ],
            "detail": {"state": {"taskId": self.task}},
        }
        self.assertEqual(validate_batch_activation_response(response), response)

    def test_executor_readiness_isolation_and_staleness(self):
        self.assertNotIn("owner_checklist_ack", dir(task_center))
        ack_req = {
            "contractVersion": CONTRACT_VERSION,
            "profile": EXECUTOR_READINESS_PROFILE,
            "assignmentId": "assignment_muse_1",
            "provider": "muse",
            "confirmedTaskVersion": 1,
            "confirmedExecutionEpoch": 1,
            "confirmedRuleVersion": 2,
            "confirmedAssignmentVersion": 1,
            "confirmedRoute": "mcp",
            "confirmedConnectionId": "conn_muse_1",
            "confirmationKind": "external_schedule",
        }
        self.assertEqual(validate_executor_readiness_ack_request(ack_req), ack_req)
        with self.assertRaises(ContractError):
            validate_executor_readiness_ack_request({**ack_req, "confirmedRoute": "platform_trial"})
        with self.assertRaises(ContractError):
            validate_executor_readiness_ack_request({**ack_req, "extra": 1})

        ack = {
            **ack_req,
            "vaultId": self.vault,
            "taskId": self.task,
            "confirmedAt": 1700000000,
            "authority": READINESS_AUTHORITY,
        }
        self.assertEqual(validate_executor_readiness_ack(ack), ack)
        with self.assertRaises(ContractError):
            validate_executor_readiness_ack({**ack, "authority": "task_grant"})

        assignment = {
            "assignmentId": "assignment_muse_1",
            "provider": "muse",
            "status": "active",
            "taskVersion": 1,
            "executionEpoch": 1,
            "ruleVersion": 2,
            "assignmentVersion": 1,
            "executionRoute": "mcp",
            "credential": {"connectionId": "conn_muse_1"},
        }
        self.assertEqual(
            evaluate_executor_readiness_ack(ack, assignment), {"stale": False, "staleReasons": []}
        )
        self.assertEqual(
            evaluate_executor_readiness_ack(ack, {**assignment, "taskVersion": 2}),
            {"stale": True, "staleReasons": ["task_version"]},
        )
        self.assertEqual(
            evaluate_executor_readiness_ack(
                ack, {**assignment, "executionEpoch": 2, "ruleVersion": 3}
            ),
            {"stale": True, "staleReasons": ["execution_epoch", "rule_version"]},
        )
        self.assertEqual(
            evaluate_executor_readiness_ack(
                ack,
                {
                    **assignment,
                    "assignmentVersion": 2,
                    "executionRoute": "api_key",
                    "credential": {"connectionId": "conn_muse_2"},
                },
            ),
            {"stale": True, "staleReasons": ["assignment_version", "route", "connection"]},
        )
        self.assertEqual(
            evaluate_executor_readiness_ack(ack, None),
            {"stale": True, "staleReasons": ["assignment_inactive"]},
        )

        state = {
            "contractVersion": CONTRACT_VERSION,
            "profile": EXECUTOR_READINESS_PROFILE,
            "taskId": self.task,
            "items": [{"ack": ack, "stale": False, "staleReasons": []}],
        }
        self.assertEqual(validate_executor_readiness_state(state), state)

    def test_node_contract_tests_and_integrity_pass(self):
        result = subprocess.run(
            ["node", "--test", "packages/encrypted-workspace/tests/batch-activation.test.mjs"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
