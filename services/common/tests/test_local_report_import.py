"""Owner-encrypted manual local report import tests and Python/Node interop."""

import copy
import json
import shutil
import subprocess
import unittest
from pathlib import Path

from test_encrypted_authority import AuthorityFixture
from test_encrypted_schema import report_content

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.local_report_import import (
    LOCAL_REPORT_IMPORT_PROFILE,
    LOCAL_REPORT_IMPORT_PROVIDER,
    LOCAL_REPORT_IMPORT_TRIGGER_KIND,
    local_import_result_id,
    open_local_report_import,
    seal_local_report_import,
    verify_local_report_import_carrier,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
CORE_MJS = REPO_ROOT / "packages/encrypted-workspace/dist/core.mjs"


class LocalReportImportTests(unittest.TestCase):
    def setUp(self):
        self.f = AuthorityFixture()
        self.operation = "local_import_operation_0001"
        self.recipients = [
            {"keyId": kid, "role": role}
            for kid, role in sorted(
                (
                    (self.f.kid("device_enc"), "device_enc"),
                    (self.f.kid("recovery_enc"), "recovery_enc"),
                ),
                key=lambda row: row[0],
            )
        ]
        self.recipient_keys = {
            self.f.kid("device_enc"): self.f.certificates["device_enc"]["publicJwk"],
            self.f.kid("recovery_enc"): self.f.certificates["recovery_enc"]["publicJwk"],
        }
        self.context = {
            "contractVersion": CONTRACT_VERSION,
            "profile": LOCAL_REPORT_IMPORT_PROFILE,
            "objectType": "result_revision",
            "purpose": "local_report_import",
            "provider": LOCAL_REPORT_IMPORT_PROVIDER,
            "triggerKind": LOCAL_REPORT_IMPORT_TRIGGER_KIND,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "taskId": "task_free_chatgpt",
            "taskVersion": 2,
            "executionEpoch": 1,
            "objectId": local_import_result_id(
                self.f.owner, self.f.vault, "task_free_chatgpt", self.operation
            ),
            "revision": 1,
            "expectedRevision": 0,
            "rootKeyId": self.f.root_id,
            "deviceSigningKeyId": self.f.kid("device_sig"),
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "stableOperationId": self.operation,
            "issuedAt": 1000,
            "recipients": self.recipients,
        }
        self.report = report_content()

    def seal(self, report=None, context=None, recipients=None, signer="device_sig"):
        return seal_local_report_import(
            self.report if report is None else report,
            self.recipient_keys if recipients is None else recipients,
            context=self.context if context is None else context,
            device_signing_private_key=self.f.keys[signer],
        )

    def test_owner_encrypted_import_verifies_attributes_and_decrypts_for_device_and_recovery(self):
        carrier = self.seal()
        verified = verify_local_report_import_carrier(
            carrier,
            registry=self.f.registry,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            task_id="task_free_chatgpt",
            task_version=2,
            execution_epoch=1,
            recipient_key_ids=[r["keyId"] for r in self.recipients],
            now=1000,
        )
        self.assertEqual(verified.attribution["provider"], "chatgpt")
        self.assertEqual(verified.attribution["triggerKind"], "manual_local_import")
        self.assertEqual(verified.attribution["resultId"], self.context["objectId"])
        for role in ("device_enc", "recovery_enc"):
            self.assertEqual(
                open_local_report_import(carrier, self.f.keys[role], context=verified.context),
                self.report,
            )

        # Historical owner reads still verify after a later registry rotation
        next_bundle = self.f.make_bundle(
            previous=self.f.registry, revoked=("A1_sig",), issued_at=1200
        )
        later = self.f.verify(next_bundle, previous=self.f.registry, now=1500)
        historical = verify_local_report_import_carrier(
            carrier,
            registry=later,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            task_id="task_free_chatgpt",
            task_version=2,
            execution_epoch=1,
            recipient_key_ids=[r["keyId"] for r in self.recipients],
            now=1500,
            purpose="owner_history",
        )
        self.assertEqual(historical.fingerprint, verified.fingerprint)

    def test_agent_recipients_agent_signers_unsafe_markdown_and_tampering_are_rejected(self):
        # Agent recipients are never allowed on Owner local imports
        with self.assertRaises(ContractError):
            self.seal(
                context={
                    **self.context,
                    "recipients": sorted(
                        [*self.recipients, {"keyId": self.f.kid("A1_enc"), "role": "agent_enc"}],
                        key=lambda row: row["keyId"],
                    ),
                },
                recipients={
                    **self.recipient_keys,
                    self.f.kid("A1_enc"): self.f.certificates["A1_enc"]["publicJwk"],
                },
            )

        # Agent signer cannot verify as an Owner device_sig local report import
        agent_signed_carrier = self.seal(
            context={**self.context, "deviceSigningKeyId": self.f.kid("A1_sig")},
            signer="A1_sig",
        )
        with self.assertRaises(ContractError):
            verify_local_report_import_carrier(
                agent_signed_carrier,
                registry=self.f.registry,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                task_id="task_free_chatgpt",
                task_version=2,
                execution_epoch=1,
                recipient_key_ids=[r["keyId"] for r in self.recipients],
                now=1000,
            )

        # Unsafe HTML / image / non-HTTPS links are rejected before encryption
        for bad_markdown in (
            "<script>alert(1)</script>",
            "![img](https://example.com/a.png)",
            "[bad](http://example.com/report)",
        ):
            bad_report = copy.deepcopy(self.report)
            bad_report["sections"][0]["markdown"] = bad_markdown
            with self.assertRaises(ContractError):
                self.seal(report=bad_report)

        carrier = self.seal()
        tampered = copy.deepcopy(carrier)
        ct = tampered["jwe"]["ciphertext"]
        tampered["jwe"]["ciphertext"] = ("B" if ct[0] == "A" else "A") + ct[1:]
        with self.assertRaises(ContractError):
            verify_local_report_import_carrier(
                tampered,
                registry=self.f.registry,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                task_id="task_free_chatgpt",
                task_version=2,
                execution_epoch=1,
                recipient_key_ids=[r["keyId"] for r in self.recipients],
                now=1000,
            )

        with self.assertRaises(ContractError):
            open_local_report_import(carrier, self.f.keys["A1_enc"], context=self.context)

    def test_bidirectional_python_node_local_report_import_interoperability(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for cross-language interop verification.")
        py_carrier = self.seal()
        script = """
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  Registry,
  keyId,
  sealLocalReportImport,
  verifyLocalReportImportCarrier,
  openLocalReportImport,
} from "__CORE_MJS__";

const input = JSON.parse(readFileSync(0, "utf8"));
const reg = await new Registry({
  rootJwk: input.rootPublicJwk,
  rootKeyId: await keyId(input.rootPublicJwk),
  ownerSubject: input.context.ownerSubject,
  vaultId: input.context.vaultId,
  rootEpoch: 1,
  registrySequence: 1,
  checkpointDigest: input.context.checkpointDigest,
}).load([input.bundle], 1000);

const verifiedPy = await verifyLocalReportImportCarrier(input.pyCarrier, {
  registry: reg,
  expected: {
    ownerSubject: input.context.ownerSubject,
    vaultId: input.context.vaultId,
    taskId: input.context.taskId,
    taskVersion: input.context.taskVersion,
    executionEpoch: input.context.executionEpoch,
    recipientKeyIds: input.context.recipients.map((r) => r.keyId),
  },
  now: 1000,
});
assert.equal(verifiedPy.attribution.provider, "chatgpt");
assert.equal(verifiedPy.attribution.triggerKind, "manual_local_import");

const deviceEncKey = await crypto.subtle.importKey(
  "jwk",
  input.deviceEncPrivateJwk,
  { name: "ECDH", namedCurve: "P-256" },
  false,
  ["deriveBits"],
);
assert.deepEqual(
  await openLocalReportImport(input.pyCarrier, deviceEncKey, verifiedPy.context),
  input.report,
);

const deviceSigKey = await crypto.subtle.importKey(
  "jwk",
  input.deviceSigPrivateJwk,
  { name: "ECDSA", namedCurve: "P-256" },
  false,
  ["sign"],
);
const nodeCarrier = await sealLocalReportImport(
  input.report,
  input.context,
  input.recipientPublicKeys,
  deviceSigKey,
);
process.stdout.write(JSON.stringify({ nodeCarrier }));
""".replace("__CORE_MJS__", CORE_MJS.as_posix())
        result = subprocess.run(
            [node, "--input-type=module", "-e", script],
            input=json.dumps(
                {
                    "rootPublicJwk": self.f.root_public,
                    "bundle": self.f.bundle,
                    "context": self.context,
                    "report": self.report,
                    "pyCarrier": py_carrier,
                    "recipientPublicKeys": self.recipient_keys,
                    "deviceSigPrivateJwk": self.f.keys["device_sig"].export(
                        private_key=True, as_dict=True
                    ),
                    "deviceEncPrivateJwk": self.f.keys["device_enc"].export(
                        private_key=True, as_dict=True
                    ),
                }
            ),
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        node_carrier = json.loads(result.stdout)["nodeCarrier"]
        verified_node = verify_local_report_import_carrier(
            node_carrier,
            registry=self.f.registry,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            task_id="task_free_chatgpt",
            task_version=2,
            execution_epoch=1,
            recipient_key_ids=[r["keyId"] for r in self.recipients],
            now=1000,
        )
        self.assertEqual(verified_node.attribution["triggerKind"], "manual_local_import")
        self.assertEqual(
            open_local_report_import(
                node_carrier, self.f.keys["recovery_enc"], context=verified_node.context
            ),
            self.report,
        )


if __name__ == "__main__":
    unittest.main()
