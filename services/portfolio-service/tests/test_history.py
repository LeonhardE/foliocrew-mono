"""Bounded snapshot history metadata pagination without returning ciphertext."""

import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import test_routes as route_fixtures
from fixtures import OTHER_UID, SOURCE, UID, HoldingsFixture
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from google.cloud.firestore_v1._helpers import encode_dict
from google.cloud.firestore_v1.types import Document, RunQueryResponse
from test_firestore_store import MemoryRpc

from app.history import MAX_HISTORY_BODY_BYTES, PROFILE, read_history
from app.holdings import PortfolioService
from app.store import FirestorePortfolioStore, SQLitePortfolioStore, StoreUnavailable, document_path
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.identity import owner_key


class HistoryMemoryRpc(MemoryRpc):
    def run_query(self, **kwargs):
        self.record("run_query", kwargs)
        request = kwargs["request"]
        query = request["structured_query"]
        collection = query.from_[0].collection_id
        filters = {
            f.field_filter.field.field_path: (
                f.field_filter.op,
                f.field_filter.value,
            )
            for f in query.where.composite_filter.filters
        }
        owner = filters["ownerSubject"][1].string_value
        source = filters["sourceId"][1].string_value
        before = int(filters["revision"][1].integer_value) if "revision" in filters else None
        limit = query.limit
        matches = []
        prefix = f"projects/synthetic-portfolio/databases/portfolio/documents/{collection}/"
        for name, row in self.documents.items():
            if not name.startswith(prefix):
                continue
            if row.get("ownerSubject") != owner or row.get("sourceId") != source:
                continue
            if before is not None and not row.get("revision", 0) < before:
                continue
            matches.append((name, row))
        matches.sort(key=lambda item: item[1]["revision"], reverse=True)
        selected = matches[:limit]
        if not selected:
            return iter([RunQueryResponse(done=True)])
        return iter(
            RunQueryResponse(document=Document(name=name, fields=encode_dict(copy.deepcopy(row))))
            for name, row in selected
        )


class SnapshotHistoryTests(unittest.TestCase):
    assert_private = route_fixtures.HoldingsRouteTests.assert_private

    def setUp(self):
        route_fixtures.HoldingsRouteTests.setUp(self)
        self.headers = {
            key: value
            for key, value in self.headers.items()
            if key not in {"X-FolioView-Author-Key", "Idempotency-Key"}
        }
        self.url = f"/api/v3/holdings/sources/{SOURCE}/history/query"

    def query(self, *, before_revision=None, limit=10, body=None, headers=None, url=None):
        payload = (
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": before_revision, "limit": limit}
            if body is None
            else body
        )
        return self.client.post(
            url or self.url,
            headers=self.headers if headers is None else headers,
            json=payload,
        )

    def write_revisions(self, service, count: int, fixture=None):
        fixture = fixture or self.fixture
        receipts = []
        for revision in range(1, count + 1):
            receipts.append(
                fixture.write(
                    service,
                    snapshot=f"snapshot_{revision}",
                    revision=revision,
                    operation=f"synthetic_operation_{revision:06d}",
                )
            )
        return receipts

    def expected_item(self, receipt: dict) -> dict:
        return {
            "snapshotId": receipt["snapshotId"],
            "revision": receipt["revision"],
            "sourceEpoch": receipt["sourceEpoch"],
            "stableOperationId": receipt["stableOperationId"],
            "envelopeFingerprint": receipt["envelopeFingerprint"],
            "snapshotPath": receipt["snapshotPath"],
            "storedAt": receipt["storedAt"],
        }

    def test_empty_source_returns_empty_page_without_snapshot_queries(self):
        with patch.object(self.service.store, "transact", wraps=self.service.store.transact):
            response = self.query(limit=5)
        self.assert_private(response, 200)
        self.assertEqual(
            response.json(),
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROFILE,
                "vaultId": self.fixture.vault,
                "sourceId": SOURCE,
                "resourceRef": self.fixture.resource,
                "currentRevision": 0,
                "items": [],
                "nextBeforeRevision": None,
            },
        )

    def test_multi_revision_pagination_returns_public_receipts_only_in_descending_order(self):
        receipts = self.write_revisions(self.service, 5)
        other = HoldingsFixture(OTHER_UID, source=SOURCE)
        other.install(self.service)
        other.write(
            self.service, snapshot="other_1", revision=1, operation="other_owner_operation_000001"
        )

        page1 = self.query(limit=2)
        self.assert_private(page1, 200)
        body1 = page1.json()
        self.assertEqual(body1["currentRevision"], 5)
        self.assertEqual(body1["nextBeforeRevision"], 4)
        self.assertEqual(
            body1["items"],
            [self.expected_item(receipts[4]), self.expected_item(receipts[3])],
        )
        for forbidden in ("carrier", "carrierJson", "keyProofs"):
            self.assertNotIn(forbidden, page1.text)

        page2 = self.query(before_revision=4, limit=2)
        self.assert_private(page2, 200)
        body2 = page2.json()
        self.assertEqual(body2["currentRevision"], 5)
        self.assertEqual(body2["nextBeforeRevision"], 2)
        self.assertEqual(
            body2["items"],
            [self.expected_item(receipts[2]), self.expected_item(receipts[1])],
        )

        page3 = self.query(before_revision=2, limit=2)
        self.assert_private(page3, 200)
        body3 = page3.json()
        self.assertEqual(body3["currentRevision"], 5)
        self.assertIsNone(body3["nextBeforeRevision"])
        self.assertEqual(body3["items"], [self.expected_item(receipts[0])])

        page4 = self.query(before_revision=1, limit=2)
        self.assert_private(page4, 200)
        self.assertEqual(page4.json()["items"], [])
        self.assertIsNone(page4.json()["nextBeforeRevision"])

    def test_disconnected_remains_readable_while_deleted_locked_and_other_owner_fail_closed(self):
        receipts = self.write_revisions(self.service, 2)
        self.assert_private(
            self.query(headers={**self.headers, "Authorization": "Bearer synthetic-B"}),
            503,
        )

        self.fixture.mutate(self.service, action="disconnect", operation="synthetic_disconnect_01")
        self.fixture.ack(self.service, operation="synthetic_disconnect_01", epoch=2)
        disconnected = self.query(limit=10)
        self.assert_private(disconnected, 200)
        self.assertEqual(
            disconnected.json()["items"],
            [self.expected_item(receipts[1]), self.expected_item(receipts[0])],
        )

        self.fixture.install(self.service, version=3, active=False, epoch=2)
        self.assert_private(self.query(limit=10), 403)

        self.fixture.install(self.service, version=4, active=True, epoch=2)
        self.fixture.mutate(
            self.service, action="delete", operation="synthetic_delete_000001", version=5, epoch=2
        )
        self.assert_private(self.query(limit=10), 404)

    def test_strict_transport_and_payload_validation(self):
        self.write_revisions(self.service, 1)
        self.assert_private(self.query(url=self.url + "?beforeRevision=2"), 400)
        self.assert_private(
            self.client.post(
                self.url,
                headers={**self.headers, "Content-Type": "text/plain"},
                content="{}",
            ),
            415,
        )
        for header in (
            "X-FolioView-Delegation",
            "X-FolioView-Authority-Delegation",
            "X-FolioView-Author-Key",
            "Idempotency-Key",
        ):
            self.assert_private(self.query(headers={**self.headers, header: "x" * 43}), 400)
        self.assert_private(
            self.client.post(
                self.url,
                headers={**self.headers, "Content-Type": "application/json"},
                content="x" * (MAX_HISTORY_BODY_BYTES + 1),
            ),
            413,
        )
        for bad_body in (
            {},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": None},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": None, "limit": 5, "extra": 1},
            {"contractVersion": "wrong", "beforeRevision": None, "limit": 5},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": 0, "limit": 5},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": "2", "limit": 5},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": True, "limit": 5},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": None, "limit": 0},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": None, "limit": 21},
            {"contractVersion": CONTRACT_VERSION, "beforeRevision": None, "limit": True},
        ):
            with self.subTest(bad_body=bad_body):
                self.assert_private(self.query(body=bad_body), 400)

    def test_corrupted_snapshot_history_storage_fails_closed(self):
        self.write_revisions(self.service, 2)
        owner = owner_key(UID)
        path2 = document_path("portfolio_snapshots", owner, SOURCE, "snapshot_2")
        with self.assertRaises(StoreUnavailable):
            self.service.store.transact(
                lambda unit: unit.put(
                    path2,
                    {**unit.get(path2), "fingerprint": "0" * 64},
                )
            ) or read_history(self.service, UID, SOURCE, before_revision=None, limit=10)
        # Restore fingerprint mismatches at HTTP boundary -> 503
        self.assert_private(self.query(limit=10), 503)

    def test_head_mismatch_when_first_page_missing_latest_fails_closed(self):
        tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(tmpdir.cleanup)
        store = SQLitePortfolioStore(Path(tmpdir.name) / "history.sqlite3")
        service = PortfolioService(store, clock=lambda: 1000)
        self.fixture.install(service)
        self.write_revisions(service, 2)
        owner = owner_key(UID)
        snap2 = document_path("portfolio_snapshots", owner, SOURCE, "snapshot_2")
        store.transact(lambda unit: unit.delete(snap2))
        with self.assertRaises(StoreUnavailable):
            read_history(service, UID, SOURCE, before_revision=None, limit=10)

    def test_real_firestore_sdk_query_uses_composite_index_shape_and_writes_nothing(self):
        client = firestore.Client(
            project="synthetic-portfolio", database="portfolio", credentials=AnonymousCredentials()
        )
        self.addCleanup(client.close)
        rpc = HistoryMemoryRpc(client)
        client._firestore_api_internal = rpc
        service = PortfolioService(
            FirestorePortfolioStore("synthetic-portfolio", "portfolio", client=client),
            clock=lambda: 1000,
        )
        self.fixture.install(service)
        receipts = self.write_revisions(service, 3)
        rpc.calls.clear()

        result = read_history(service, UID, SOURCE, before_revision=3, limit=2)
        self.assertEqual(result["currentRevision"], 3)
        self.assertEqual(
            result["items"], [self.expected_item(receipts[1]), self.expected_item(receipts[0])]
        )
        self.assertIsNone(result["nextBeforeRevision"])
        self.assertEqual(result["items"][0]["revision"], 2)

        queries = [
            kw["request"]["structured_query"] for kind, kw in rpc.calls if kind == "run_query"
        ]
        self.assertEqual(len(queries), 1)
        structured = queries[0]
        self.assertEqual(structured.from_[0].collection_id, "portfolio_snapshots")
        self.assertEqual(structured.limit, 3)  # limit + 1
        self.assertEqual(structured.order_by[0].field.field_path, "revision")
        self.assertEqual(structured.order_by[0].direction, 2)  # DESCENDING
        self.assertTrue(
            all(not kw["request"]["writes"] for kind, kw in rpc.calls if kind == "commit")
        )
