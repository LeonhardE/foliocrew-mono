"""Encrypted per-snapshot edit notes without modifying immutable snapshot envelopes."""

import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import test_routes as route_fixtures
from cancellation_fixtures import CancellationFixture
from fixtures import OTHER_UID, SOURCE, UID, HoldingsFixture
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from test_firestore_store import MemoryRpc

from app.erasure import purge_source
from app.holdings import PortfolioService
from app.notes import (
    MAX_NOTE_CARRIER_BYTES,
    NOTE_PROFILE,
    NOTES_LIST_PROFILE,
    read_notes,
    write_note,
)
from app.store import FirestorePortfolioStore, SQLitePortfolioStore
from folioview_shared.encrypted.constants import CONTRACT_VERSION


def _carrier(tag: str = "a") -> dict:
    return {
        "protected": f"prot_{tag}",
        "payload": f"payload_{tag}",
        "signature": f"sig_{tag}",
    }


class SnapshotNotesTests(unittest.TestCase):
    assert_private = route_fixtures.HoldingsRouteTests.assert_private

    def setUp(self):
        route_fixtures.HoldingsRouteTests.setUp(self)
        self.headers = {
            key: value
            for key, value in self.headers.items()
            if key not in {"X-FolioView-Author-Key", "Idempotency-Key"}
        }
        self.query_url = f"/api/v3/holdings/sources/{SOURCE}/notes/query"

    def write_revisions(self, service, count: int, fixture=None):
        fixture = fixture or self.fixture
        for revision in range(1, count + 1):
            fixture.write(
                service,
                snapshot=f"snapshot_{revision}",
                revision=revision,
                operation=f"synthetic_operation_{revision:06d}",
            )

    def put_note(self, snapshot_id: str, note_carrier, *, headers=None, url=None, body=None):
        payload = (
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": NOTE_PROFILE,
                "noteCarrier": note_carrier,
            }
            if body is None
            else body
        )
        return self.client.put(
            url or f"/api/v3/holdings/sources/{SOURCE}/snapshots/{snapshot_id}/note",
            headers=self.headers if headers is None else headers,
            json=payload,
        )

    def query_notes(self, snapshot_ids, *, headers=None, url=None, body=None):
        payload = (
            {"contractVersion": CONTRACT_VERSION, "snapshotIds": snapshot_ids}
            if body is None
            else body
        )
        return self.client.post(
            url or self.query_url,
            headers=self.headers if headers is None else headers,
            json=payload,
        )

    def test_put_update_batch_query_preserve_order_and_clear_note(self):
        self.write_revisions(self.service, 3)

        put1 = self.put_note("snapshot_1", _carrier("v1"))
        self.assert_private(put1, 200)
        body1 = put1.json()
        self.assertEqual(body1["profile"], NOTE_PROFILE)
        self.assertEqual(body1["snapshotId"], "snapshot_1")
        self.assertEqual(body1["revision"], 1)
        self.assertEqual(body1["noteCarrier"], _carrier("v1"))
        self.assertEqual(body1["updatedAt"], "1970-01-01T00:16:40Z")

        put2 = self.put_note("snapshot_2", _carrier("v2_initial"))
        self.assert_private(put2, 200)
        put2_updated = self.put_note("snapshot_2", _carrier("v2_edited"))
        self.assert_private(put2_updated, 200)

        queried = self.query_notes(["snapshot_2", "snapshot_3", "snapshot_1"])
        self.assert_private(queried, 200)
        qbody = queried.json()
        self.assertEqual(qbody["profile"], NOTES_LIST_PROFILE)
        self.assertEqual(qbody["vaultId"], self.fixture.vault)
        self.assertEqual(qbody["sourceId"], SOURCE)
        self.assertEqual(qbody["resourceRef"], self.fixture.resource)
        self.assertEqual(
            qbody["items"],
            [
                {
                    "snapshotId": "snapshot_2",
                    "revision": 2,
                    "sourceEpoch": 1,
                    "noteCarrier": _carrier("v2_edited"),
                    "updatedAt": "1970-01-01T00:16:40Z",
                },
                {
                    "snapshotId": "snapshot_1",
                    "revision": 1,
                    "sourceEpoch": 1,
                    "noteCarrier": _carrier("v1"),
                    "updatedAt": "1970-01-01T00:16:40Z",
                },
            ],
        )

        cleared = self.put_note("snapshot_1", None)
        self.assert_private(cleared, 200)
        cbody = cleared.json()
        self.assertIsNone(cbody["noteCarrier"])
        self.assertIsNone(cbody["updatedAt"])

        after_clear = self.query_notes(["snapshot_1", "snapshot_2"])
        self.assert_private(after_clear, 200)
        self.assertEqual(
            [item["snapshotId"] for item in after_clear.json()["items"]], ["snapshot_2"]
        )

    def test_disconnected_source_allows_notes_and_deleted_or_missing_returns_404(self):
        self.write_revisions(self.service, 2)
        self.assert_private(self.put_note("snapshot_1", _carrier("before")), 200)

        # Missing snapshot -> 404.
        missing = self.put_note("snapshot_999", _carrier("missing"))
        self.assert_private(missing, 404)
        self.assertEqual(missing.json()["error"]["code"], "not_found")

        # Disconnected source still permits reading and annotating existing snapshots.
        self.fixture.mutate(self.service, action="disconnect")
        self.fixture.ack(self.service)
        self.assert_private(self.put_note("snapshot_2", _carrier("disconnected")), 200)
        self.assertEqual(
            len(self.query_notes(["snapshot_1", "snapshot_2"]).json()["items"]),
            2,
        )

        # Deleted source -> 404 on both query and write.
        self.fixture.mutate(
            self.service,
            action="delete",
            version=3,
            epoch=2,
            operation="synthetic_delete_op_000001",
        )
        deleted_write = self.put_note("snapshot_1", _carrier("deleted"))
        self.assert_private(deleted_write, 404)
        self.assertEqual(deleted_write.json()["error"]["code"], "not_found")

        deleted_query = self.query_notes(["snapshot_1"])
        self.assert_private(deleted_query, 404)
        self.assertEqual(deleted_query.json()["error"]["code"], "not_found")

    def test_cross_owner_isolation_keeps_owner_b_notes_isolated(self):
        self.write_revisions(self.service, 1)
        self.assert_private(self.put_note("snapshot_1", _carrier("owner_a")), 200)

        other = HoldingsFixture(OTHER_UID, source=SOURCE)
        other.install(self.service)
        other.write(
            self.service,
            snapshot="other_snap_1",
            revision=1,
            operation="other_owner_operation_000001",
        )
        other_headers = {**self.headers, "Authorization": "Bearer synthetic-B"}

        # Owner B cannot annotate Owner A's snapshotId (only present in Owner A).
        self.assert_private(
            self.put_note("snapshot_1", _carrier("owner_b"), headers=other_headers),
            404,
        )
        # Owner B querying snapshot_1 returns no Owner A notes.
        res = self.query_notes(["snapshot_1"], headers=other_headers)
        self.assert_private(res, 200)
        self.assertEqual(res.json()["items"], [])

    def test_rejects_query_strings_forbidden_headers_wrong_content_type_and_bad_bodies(self):
        self.write_revisions(self.service, 1)

        # Query string rejected.
        self.assert_private(self.query_notes(["snapshot_1"], url=self.query_url + "?a=1"), 400)
        self.assert_private(
            self.put_note(
                "snapshot_1",
                _carrier(),
                url=f"/api/v3/holdings/sources/{SOURCE}/snapshots/snapshot_1/note?a=1",
            ),
            400,
        )

        # Forbidden delegation / author headers rejected.
        for header in (
            "X-FolioView-Delegation",
            "X-FolioView-Authority-Delegation",
            "X-FolioView-Author-Key",
            "Idempotency-Key",
        ):
            self.assert_private(
                self.query_notes(["snapshot_1"], headers={**self.headers, header: "forged"}),
                400,
            )
            self.assert_private(
                self.put_note("snapshot_1", _carrier(), headers={**self.headers, header: "forged"}),
                400,
            )

        # Wrong content-type -> 415.
        bad_ct = self.client.post(
            self.query_url,
            headers={**self.headers, "Content-Type": "text/plain"},
            content=b"{}",
        )
        self.assert_private(bad_ct, 415)

        # Bad query bodies.
        for body in (
            {"contractVersion": CONTRACT_VERSION, "snapshotIds": []},
            {
                "contractVersion": CONTRACT_VERSION,
                "snapshotIds": [f"snap_{i}" for i in range(21)],
            },
            {"contractVersion": CONTRACT_VERSION, "snapshotIds": ["snapshot_1", "snapshot_1"]},
            {"contractVersion": CONTRACT_VERSION, "snapshotIds": ["snapshot_1"], "extra": 1},
        ):
            self.assert_private(self.query_notes(None, body=body), 400)

        # Malformed carrier -> 400; oversized carrier -> 413.
        for bad_carrier in (
            {"protected": "a", "payload": "b"},
            {"protected": "a", "payload": "b", "signature": "not valid!"},
        ):
            self.assert_private(self.put_note("snapshot_1", bad_carrier), 400)

        oversized = {
            "protected": "a",
            "payload": "B" * (MAX_NOTE_CARRIER_BYTES + 1),
            "signature": "c",
        }
        self.assert_private(self.put_note("snapshot_1", oversized), 413)

    def test_firestore_store_round_trip(self):
        client = firestore.Client(
            project="synthetic-portfolio",
            database="portfolio",
            credentials=AnonymousCredentials(),
        )
        self.addCleanup(client.close)
        rpc = MemoryRpc(client)
        client._firestore_api_internal = rpc
        store = FirestorePortfolioStore("synthetic-portfolio", "portfolio", client=client)
        fs_service = PortfolioService(store, clock=lambda: 1000)
        fixture = HoldingsFixture(UID)
        fixture.install(fs_service)
        fixture.write(
            fs_service,
            snapshot="snapshot_1",
            revision=1,
            operation="synthetic_operation_000001",
        )

        written = write_note(fs_service, UID, SOURCE, "snapshot_1", note_carrier=_carrier("fs"))
        self.assertEqual(written["noteCarrier"], _carrier("fs"))
        listed = read_notes(fs_service, UID, SOURCE, snapshot_ids=["snapshot_1"])
        self.assertEqual(len(listed["items"]), 1)
        self.assertEqual(listed["items"][0]["noteCarrier"], _carrier("fs"))

    def test_source_erasure_removes_stored_snapshot_notes(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = SQLitePortfolioStore(Path(tmp) / "portfolio.sqlite3")
            service = PortfolioService(store, clock=lambda: 1000)
            fixture = CancellationFixture()
            fixture.install(service)
            fixture.write(
                service,
                snapshot="snapshot_1",
                revision=1,
                operation="synthetic_erase_op_000001",
            )
            write_note(service, UID, SOURCE, "snapshot_1", note_carrier=_carrier("erase_me"))

            other = HoldingsFixture(OTHER_UID, source=SOURCE)
            other.install(service)
            other.write(
                service,
                snapshot="snapshot_1",
                revision=1,
                operation="synthetic_other_op_000001",
            )
            write_note(service, OTHER_UID, SOURCE, "snapshot_1", note_carrier=_carrier("keep_me"))

            fixture.mutate(service, action="delete")
            fixture.ack(service)
            purge_source(store, fixture.owner, SOURCE, now=1001)

            with closing(sqlite3.connect(store.path)) as raw:
                erased_notes = raw.execute(
                    "SELECT count(*) FROM portfolio_documents "
                    "WHERE path LIKE 'portfolio_snapshot_notes/%' "
                    "AND json_extract(body, '$.ownerSubject') = ?",
                    (fixture.owner,),
                ).fetchone()[0]
                kept_notes = raw.execute(
                    "SELECT count(*) FROM portfolio_documents "
                    "WHERE path LIKE 'portfolio_snapshot_notes/%' "
                    "AND json_extract(body, '$.ownerSubject') = ?",
                    (other.owner,),
                ).fetchone()[0]
            self.assertEqual(erased_notes, 0)
            self.assertEqual(kept_notes, 1)
