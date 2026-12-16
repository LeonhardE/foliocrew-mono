"""Tests for Portfolio holdings read/write/query permission enforcement."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from fixtures import OPERATION, SOURCE, UID, HoldingsFixture

from app.api import get_service
from app.holdings import PortfolioService
from app.main import app
from app.owner_view import _owner_selection
from app.permissions import (
    PermissionQueryClient,
    clear_permission_client_cache,
    resolve_owner_permissions,
)
from app.store import SQLitePortfolioStore
from folioview_shared.auth import CurrentUser, require_google_user
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.identity import owner_key
from folioview_shared.permissions import PermissionCheckUnavailable, default_owner_permissions


class HoldingsPermissionTests(unittest.TestCase):
    def setUp(self):
        clear_permission_client_cache()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.store = SQLitePortfolioStore(Path(self.tmpdir.name) / "portfolio.sqlite3")
        self.service = PortfolioService(self.store, clock=lambda: 1000)
        self.owner = owner_key(UID)
        self.origin = "https://user-api.example.run.app"
        self.clock_now = [1000.0]
        self.granted_by_owner: dict[str, list[str]] = {
            self.owner: list(default_owner_permissions(self.owner))
        }
        self.perm_status = 200
        self.perm_calls = 0

        def perm_transport(url, headers, body_bytes, timeout):
            self.perm_calls += 1
            if self.perm_status != 200:
                return self.perm_status, {"X-FolioView-Contract": CONTRACT_VERSION}, b"{}"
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
                        "revision": self.perm_calls,
                        "effectiveAt": 1700000000,
                    }
                ).encode("utf-8"),
            )

        self.perm_client = PermissionQueryClient(
            self.origin,
            token_factory=lambda _aud: "hdr.payload.sig",
            transport=perm_transport,
            ttl_seconds=30.0,
            clock=lambda: self.clock_now[0],
        )

        self.fixture = HoldingsFixture()
        self.fixture.install(self.service)
        self.headers = {"X-FolioView-Contract": CONTRACT_VERSION}
        self.snapshot_id = "snapshot_perm_0001"
        self.fixture.write(self.service, snapshot=self.snapshot_id, revision=1, operation=OPERATION)

        app.dependency_overrides[get_service] = lambda: self.service
        app.dependency_overrides[require_google_user] = lambda: CurrentUser(
            uid=UID, email=None, displayName=None, photoURL=None
        )
        self.enterContext(patch.dict(os.environ, {"PORTFOLIO_USER_PERMISSION_ORIGIN": self.origin}))
        self.enterContext(
            patch("app.permissions.get_permission_client", return_value=self.perm_client)
        )
        self.addCleanup(lambda: app.dependency_overrides.pop(get_service, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(require_google_user, None))
        self.addCleanup(clear_permission_client_cache)
        self.client = self.enterContext(TestClient(app))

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

    def test_all_owner_routes_declare_explicit_holdings_permission(self):
        app.openapi()
        missing = []
        bindings = {}
        owner_count = 0
        for route in self._iter_api_routes():
            calls = self._dep_callables(route)
            if require_google_user not in calls:
                continue
            owner_count += 1
            perm_calls = [c for c in calls if hasattr(c, "_portfolio_permission_action")]
            if not perm_calls:
                missing.append(route.path)
            else:
                for method in route.methods or ("GET",):
                    bindings[(method, route.path)] = (
                        perm_calls[0]._portfolio_permission_action,
                        perm_calls[0]._portfolio_permission_resource,
                    )
        self.assertGreaterEqual(owner_count, 16)
        self.assertEqual(missing, [])
        self.assertEqual(
            bindings[("GET", "/api/v2/holdings/sources/{source_id}")], ("read", "holdings")
        )
        self.assertEqual(
            bindings[("POST", "/api/v3/holdings/sources/{source_id}/view/query")],
            ("read", "holdings"),
        )
        self.assertEqual(
            bindings[("POST", "/api/v3/holdings/sources/{source_id}/history/query")],
            ("read", "holdings"),
        )
        self.assertEqual(
            bindings[("POST", "/api/v3/holdings/sources/{source_id}/notes/query")],
            ("read", "holdings"),
        )
        self.assertEqual(
            bindings[("GET", "/api/v2/holdings/sources/{source_id}/snapshots/{snapshot_id}")],
            ("read", "holdings"),
        )
        self.assertEqual(
            bindings[("PUT", "/api/v2/holdings/sources/{source_id}/snapshots/{snapshot_id}")],
            ("write", "holdings"),
        )
        self.assertEqual(
            bindings[("PUT", "/api/v3/holdings/sources/{source_id}/snapshots/{snapshot_id}/note")],
            ("write", "holdings"),
        )
        self.assertEqual(
            bindings[("POST", "/api/v2/holdings/sources/{source_id}/mutations/{action}")],
            ("write", "holdings"),
        )
        self.assertEqual(
            bindings[("POST", "/api/v2/holdings/sources/{source_id}/authority-sync")],
            ("write", "holdings"),
        )
        self.assertEqual(
            bindings[("POST", "/api/v2/holdings/sources/{source_id}/operation-cancellations")],
            ("write", "holdings"),
        )
        self.assertEqual(
            bindings[
                (
                    "POST",
                    "/api/v2/holdings/sources/{source_id}/mutations/{operation_id}/synchronize",
                )
            ],
            ("write", "holdings"),
        )
        self.assertEqual(
            bindings[
                (
                    "POST",
                    "/api/v2/holdings/sources/{source_id}/operations/{operation_id}/synchronize-revision",
                )
            ],
            ("write", "holdings"),
        )

    def _expected_view_preconditions(self) -> dict:
        return {
            "vaultId": self.fixture.vault,
            "rootJwk": self.fixture.root_public,
            "rootKeyId": self.fixture.registry.root_key_id,
            "registrySequence": self.fixture.registry.registry_sequence,
            "checkpointDigest": self.fixture.registry.checkpoint_digest,
            "keyEpoch": self.fixture.registry.key_epoch,
            "resourceRef": self.fixture.resource,
            "sourceEpoch": 1,
            "recipientKeyIds": _owner_selection(self.fixture.registry, 1000)[1],
        }

    def _check_reads(self, expected_status: int) -> None:
        r_meta = self.client.get(f"/api/v2/holdings/sources/{SOURCE}", headers=self.headers)
        self.assertEqual(r_meta.status_code, expected_status, r_meta.text)

        r_view = self.client.post(
            f"/api/v3/holdings/sources/{SOURCE}/view/query",
            headers=self.headers,
            json={
                "contractVersion": CONTRACT_VERSION,
                "expected": self._expected_view_preconditions(),
            },
        )
        self.assertEqual(r_view.status_code, expected_status, r_view.text)

        r_hist = self.client.post(
            f"/api/v3/holdings/sources/{SOURCE}/history/query",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "beforeRevision": None, "limit": 5},
        )
        self.assertEqual(r_hist.status_code, expected_status, r_hist.text)

        r_notes = self.client.post(
            f"/api/v3/holdings/sources/{SOURCE}/notes/query",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "snapshotIds": [self.snapshot_id]},
        )
        self.assertEqual(r_notes.status_code, expected_status, r_notes.text)

    def _assert_writes_denied(self) -> None:
        write_calls = (
            ("PUT", f"/api/v2/holdings/sources/{SOURCE}/snapshots/snap_new_0002", {}),
            ("PUT", f"/api/v3/holdings/sources/{SOURCE}/snapshots/{self.snapshot_id}/note", {}),
            ("POST", f"/api/v2/holdings/sources/{SOURCE}/mutations/fence", {}),
            ("POST", f"/api/v2/holdings/sources/{SOURCE}/authority-sync", {}),
            ("POST", f"/api/v2/holdings/sources/{SOURCE}/operation-cancellations", {}),
            ("POST", f"/api/v2/holdings/sources/{SOURCE}/mutations/op_01/synchronize", {}),
            (
                "POST",
                f"/api/v2/holdings/sources/{SOURCE}/operations/op_01/synchronize-revision",
                {},
            ),
        )
        for method, path, body in write_calls:
            resp = self.client.request(method, path, headers=self.headers, json=body)
            self.assertEqual(resp.status_code, 403, f"{method} {path}: {resp.text}")
            self.assertEqual(resp.json()["error"]["code"], "insufficient_scope")

    def test_write_implies_read_read_blocks_writes_and_missing_denies_all(self):
        # 1. Default write:holdings allows GETs, POST .../query, and reaches write handlers
        self._check_reads(200)
        next_op = "synthetic_operation_000002"
        next_carrier, _ = self.fixture.message(
            snapshot="snapshot_perm_0002", revision=2, operation=next_op
        )
        write_ok = self.client.put(
            f"/api/v2/holdings/sources/{SOURCE}/snapshots/snapshot_perm_0002",
            headers={
                **self.headers,
                "Idempotency-Key": next_op,
                "X-FolioView-Author-Key": self.fixture.kid("device_sig"),
            },
            json={
                "contractVersion": CONTRACT_VERSION,
                "expectedRevision": 1,
                "carrier": next_carrier,
            },
        )
        self.assertEqual(write_ok.status_code, 200, write_ok.text)

        # 2. Read-only holdings grants GET and all 3 POST .../query routes, refuses all writes (403)
        self.granted_by_owner[self.owner] = [f"read:holdings:{self.owner}"]
        self.perm_client.invalidate()
        self._check_reads(200)
        self._assert_writes_denied()

        # 3. Cross-resource scope (write:vault) and empty permissions deny reads & writes
        for scopes in ([f"write:vault:{self.owner}"], []):
            self.granted_by_owner[self.owner] = scopes
            self.perm_client.invalidate()
            r = self.client.get(f"/api/v2/holdings/sources/{SOURCE}", headers=self.headers)
            self.assertEqual(r.status_code, 403)
            self.assertEqual(r.json()["error"]["code"], "insufficient_scope")
            self._assert_writes_denied()

    def test_fail_closed_when_permission_authority_unavailable(self):
        self.perm_status = 503
        self.perm_client.invalidate()
        res = self.client.get(f"/api/v2/holdings/sources/{SOURCE}", headers=self.headers)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(res.json()["error"]["code"], "authorization_unavailable")

        clear_permission_client_cache()
        with patch.dict(
            os.environ,
            {
                "K_SERVICE": "portfolio-api",
                "PORTFOLIO_USER_AUTHORITY_ORIGIN": "",
                "PORTFOLIO_USER_PERMISSION_ORIGIN": "",
            },
        ):
            with self.assertRaises(PermissionCheckUnavailable):
                resolve_owner_permissions(self.owner)
