"""Owner-encrypted ChatGPT Free local report import API tests."""

import copy
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient
from fixtures import BOOT, OTHER_UID, UID
from test_encrypted_schema import report_content
from test_tasks import TaskFixture

from app.api import require_owner
from app.main import app
from app.manual_intents import ManualOwnerService
from app.store import SQLiteHubStore
from app.task_center_routes import get_owner_center
from app.tasks import TaskService
from app.vaults import VaultService
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.local_report_import import (
    LOCAL_REPORT_IMPORT_PROFILE,
    LOCAL_REPORT_IMPORT_PROVIDER,
    LOCAL_REPORT_IMPORT_TRIGGER_KIND,
    local_import_result_id,
    open_local_report_import,
    seal_local_report_import,
)
from folioview_shared.encrypted.task_center import TASK_CENTER_PROFILE

OWNER_ORIGIN = "https://owner.example"


class LocalReportImportRouteTests(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.store = SQLiteHubStore(Path(scratch) / "local_import.sqlite3")
        self.now = 1000
        self.f = TaskFixture()
        self.vaults = VaultService(self.store, clock=lambda: self.now)
        self.vaults.bootstrap(UID, self.f.bootstrap(), BOOT)
        self.current_uid = UID
        self.task_id = "task_chatgpt_free_import_01"

        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HUB_TASK_CENTER_ENABLED": "1",
                    "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
                    "HUB_AGENT_OWNED_CREDENTIALS_ENABLED": "1",
                    "HUB_PERSISTENT_TRANSPORT_ENABLED": "1",
                    "HUB_PERSISTENT_PUBLICATIONS_ENABLED": "1",
                    "HUB_AGENT_OWNER_URL": OWNER_ORIGIN + "/agents",
                    "CORS_ORIGINS": OWNER_ORIGIN,
                },
            )
        )
        self.enterContext(patch("app.task_center_routes.get_store", return_value=self.store))
        app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=self.current_uid)
        self.addCleanup(lambda: app.dependency_overrides.pop(require_owner, None))

        self.owner_service = ManualOwnerService(self.store, clock=lambda: self.now)
        app.dependency_overrides[get_owner_center] = lambda: self.owner_service
        self.addCleanup(lambda: app.dependency_overrides.pop(get_owner_center, None))
        self.client = self.enterContext(TestClient(app, base_url="https://hub.example"))

        # Create a standalone Owner task with 0 agents connected
        task_service = TaskService(self.store, clock=lambda: self.now)
        op_id = "op_create_free_task_0001"
        task_service.create(
            UID,
            self.f.body(task=self.task_id, operation=op_id),
            op_id,
            self.f.kid("device_sig"),
        )

    def headers(self, operation=None):
        result = {"X-FolioView-Contract": CONTRACT_VERSION, "Origin": OWNER_ORIGIN}
        if operation is not None:
            result["Idempotency-Key"] = operation
        return result

    def build_carrier(self, operation="local_import_operation_0001", report=None):
        recipients = sorted(
            [
                {"keyId": self.f.kid("device_enc"), "role": "device_enc"},
                {"keyId": self.f.kid("recovery_enc"), "role": "recovery_enc"},
            ],
            key=lambda r: r["keyId"],
        )
        recipient_keys = {
            self.f.kid("device_enc"): self.f.certificates["device_enc"]["publicJwk"],
            self.f.kid("recovery_enc"): self.f.certificates["recovery_enc"]["publicJwk"],
        }
        ctx = {
            "contractVersion": CONTRACT_VERSION,
            "profile": LOCAL_REPORT_IMPORT_PROFILE,
            "objectType": "result_revision",
            "purpose": "local_report_import",
            "provider": LOCAL_REPORT_IMPORT_PROVIDER,
            "triggerKind": LOCAL_REPORT_IMPORT_TRIGGER_KIND,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "taskId": self.task_id,
            "taskVersion": 1,
            "executionEpoch": 1,
            "objectId": local_import_result_id(self.f.owner, self.f.vault, self.task_id, operation),
            "revision": 1,
            "expectedRevision": 0,
            "rootKeyId": self.f.root_id,
            "deviceSigningKeyId": self.f.kid("device_sig"),
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "stableOperationId": operation,
            "issuedAt": self.now,
            "recipients": recipients,
        }
        carrier = seal_local_report_import(
            report_content() if report is None else report,
            recipient_keys,
            context=ctx,
            device_signing_private_key=self.f.keys["device_sig"],
        )
        return carrier, ctx

    def test_zero_agent_local_import_round_trip_results_query_and_idempotency(self):
        op_id = "local_import_operation_0001"
        carrier, ctx = self.build_carrier(op_id)
        post_url = f"/api/v3/task-center/{self.f.vault}/tasks/{self.task_id}/local-report-import"

        res = self.client.post(
            post_url,
            headers=self.headers(op_id),
            json={"contractVersion": CONTRACT_VERSION, "envelope": carrier},
        )
        self.assertEqual(res.status_code, 201, res.text)
        body = res.json()
        self.assertEqual(body["resultId"], ctx["objectId"])
        self.assertEqual(body["provider"], "chatgpt")
        self.assertEqual(body["triggerKind"], "manual_local_import")

        # Exact idempotent replay returns identical receipt
        replay = self.client.post(
            post_url,
            headers=self.headers(op_id),
            json={"contractVersion": CONTRACT_VERSION, "envelope": carrier},
        )
        self.assertEqual(replay.status_code, 201, replay.text)
        self.assertEqual(replay.json(), body)

        # Tampered JWE ciphertext fails carrier signature/digest check with 422
        tampered = copy.deepcopy(carrier)
        tampered["jwe"]["ciphertext"] = "A" + tampered["jwe"]["ciphertext"][1:]
        tampered_res = self.client.post(
            post_url,
            headers=self.headers(op_id),
            json={"contractVersion": CONTRACT_VERSION, "envelope": tampered},
        )
        self.assertEqual(tampered_res.status_code, 422)

        # Reusing operationId with a different signed report fails with 409 idempotency_conflict
        changed_carrier, _ = self.build_carrier(
            op_id, report={**report_content(), "title": "Changed Report"}
        )
        conflict = self.client.post(
            post_url,
            headers=self.headers(op_id),
            json={"contractVersion": CONTRACT_VERSION, "envelope": changed_carrier},
        )
        self.assertEqual(conflict.status_code, 409)

        # Query task results works even with 0 connected agents / no hub_center_tasks enrollment
        listed = self.client.post(
            f"/api/v3/task-center/{self.f.vault}/tasks/{self.task_id}/results/query",
            headers=self.headers(),
            json={"contractVersion": CONTRACT_VERSION, "request": {"limit": 10, "cursor": None}},
        )
        self.assertEqual(listed.status_code, 200, listed.text)
        items = listed.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["kind"], "local_import")
        self.assertEqual(items[0]["triggerKind"], "manual_local_import")
        self.assertEqual(items[0]["actor"]["provider"], "chatgpt")
        self.assertEqual(listed.json()["profile"], TASK_CENTER_PROFILE)

        # Fetch encrypted envelope and decrypt locally via device_enc & recovery_enc
        fetched = self.client.get(
            f"/api/v3/task-center/{self.f.vault}/tasks/{self.task_id}/local-report-imports/{body['resultId']}",
            headers=self.headers(),
        )
        self.assertEqual(fetched.status_code, 200, fetched.text)
        opened = open_local_report_import(
            fetched.json()["envelope"], self.f.keys["device_enc"], context=ctx
        )
        self.assertEqual(opened["title"], report_content()["title"])

        # Cross-user access is denied
        self.current_uid = OTHER_UID
        denied = self.client.get(
            f"/api/v3/task-center/{self.f.vault}/tasks/{self.task_id}/local-report-imports/{body['resultId']}",
            headers=self.headers(),
        )
        self.assertEqual(denied.status_code, 404)
