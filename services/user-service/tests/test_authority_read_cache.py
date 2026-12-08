"""Tests for USR-009 immutable baseline & registry history LRU caches and live mutable checks."""

import unittest
from unittest.mock import patch

import test_registry_transition as fixture
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from test_firestore_batch_reads import MemoryRpc

from app.firestore_reads import read_documents
from app.private_resources.authority_cutover import (
    HANDOVERS,
    UserAuthorityCutover,
    _index,
    clear_verified_start_cache,
)
from app.private_resources.authority_views import PrivateAuthorityViews
from app.private_resources.legacy_baselines import COLLECTION as BASELINES
from app.private_resources.legacy_baselines import LegacyVaultBaselines, clear_baseline_cache
from app.private_resources.recovery import COLLECTION as HEADS
from app.private_resources.registry_pages import COLLECTION as HISTORY
from app.private_resources.registry_pages import (
    HISTORY_READ_BATCH_SIZE,
    RegistryHistory,
    clear_history_cache,
)
from app.private_resources.registry_updates import (
    REGISTRY_UPDATE_PROFILE,
    RegistryUpdate,
    RegistryUpdates,
)
from app.private_resources.report_sources import HOLDINGS_FENCES, holdings_fence_key
from app.private_resources.source_invalidations import SOURCE_INDEX
from app.resources import FirestoreUserResourceStore
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import verify_jws
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.private_resources import (
    PRIVATE_AUTHORITY_PROFILE,
    source_index_digest,
)


class AuthorityReadCacheTests(unittest.TestCase):
    def setUp(self):
        clear_baseline_cache()
        clear_history_cache()
        clear_verified_start_cache()
        self.addCleanup(clear_baseline_cache)
        self.addCleanup(clear_history_cache)
        self.addCleanup(clear_verified_start_cache)
        self.sample = fixture.RegistryTransitionTests()
        self.sample.setUp()
        self.addCleanup(self.sample.doCleanups)
        self.store = self.sample.store
        self.cutover = UserAuthorityCutover(self.store)
        self.sample.stage_frozen_scope()
        self.sample.stage_transferred_authority()
        self._last_bundle = self.sample.packet["firstBundle"]
        self._step_counter = 0
        self.request = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PRIVATE_AUTHORITY_PROFILE,
            "consumer": "hub",
            "ownerSubject": fixture.OWNER,
            "vaultId": fixture.VAULT,
            "sourceId": None,
            "minimumRegistryEpoch": 2,
            "nonce": "synthetic_cache_read_0001",
        }

    def _stage_successors(self, count: int, issued_at: int = 1001):
        root = self.sample.vault["rootJwk"]
        prev_bundle = self._last_bundle
        head_data = self.sample.heads.read(fixture.OWNER)
        prev_head = head_data["registry"]
        vault_version = head_data["vaultVersion"]
        bundles = []
        for _ in range(count):
            self._step_counter += 1
            prev_cp = verify_jws(prev_bundle["checkpoint"], root, typ="fv-control+jws")
            next_bundle = {
                **prev_bundle,
                "checkpoint": self.sample.sign(
                    {
                        **prev_cp,
                        "registrySequence": prev_cp["registrySequence"] + 1,
                        "previousDigest": prev_head["checkpointDigest"],
                        "issuedAt": issued_at,
                    }
                ),
            }
            RegistryUpdates(self.store, clock=lambda ts=issued_at: ts).update(
                fixture.UID,
                RegistryUpdate(
                    contractVersion=CONTRACT_VERSION,
                    profile=REGISTRY_UPDATE_PROFILE,
                    ownerSubject=fixture.OWNER,
                    vaultId=fixture.VAULT,
                    operationId=f"synthetic_cache_step_{self._step_counter:04d}",
                    expectedVaultVersion=vault_version,
                    registryBundle=next_bundle,
                ),
            )
            head_data = self.sample.heads.read(fixture.OWNER)
            prev_bundle = next_bundle
            prev_head = head_data["registry"]
            vault_version = head_data["vaultVersion"]
            bundles.append(next_bundle)
        self._last_bundle = prev_bundle
        return bundles

    def _firestore_clone(self):
        client = firestore.Client(
            project="synthetic-user", database="user-data", credentials=AnonymousCredentials()
        )
        self.addCleanup(client.close)
        rpc = MemoryRpc(client)
        client._firestore_api_internal = rpc
        with patch("app.resources.firestore.Client", return_value=client):
            store = FirestoreUserResourceStore("synthetic-user", "user-data")

        owner = fixture.OWNER
        head_data = self.sample.heads.read(owner)
        start = head_data["registryStart"]
        target = head_data["registry"]
        baseline_digest = head_data["handover"]["baselineDigest"]
        baseline_key = self.cutover.verifier.baselines._key(owner, fixture.VAULT, baseline_digest)

        def doc_path(collection, key):
            return client.collection(collection).document(key)._document_path

        with self.store.connection() as db:
            rpc.documents[doc_path(HANDOVERS, owner)] = {
                "record": db.execute(f"SELECT value FROM {HANDOVERS} WHERE owner=?", (owner,))
                .fetchone()[0]
                .encode()
            }
            rpc.documents[doc_path(HEADS, owner)] = {
                "view": db.execute(f"SELECT value FROM {HEADS} WHERE owner=?", (owner,))
                .fetchone()[0]
                .encode()
            }
            rpc.documents[doc_path(SOURCE_INDEX, owner)] = {
                "ownerSubject": owner,
                "vaultId": fixture.VAULT,
                "entries": [],
            }
            for seq in range(start["registrySequence"], target["registrySequence"] + 1):
                h_key = _index(owner, fixture.VAULT, start["registryEpoch"], seq)
                row = db.execute(f"SELECT value FROM {HISTORY} WHERE entry=?", (h_key,)).fetchone()[
                    0
                ]
                rpc.documents[doc_path(HISTORY, h_key)] = {"entry": row.encode()}
            baseline_row = db.execute(
                f"SELECT body FROM {BASELINES} WHERE key=?", (baseline_key,)
            ).fetchone()[0]
            rpc.documents[doc_path(BASELINES, baseline_key)] = {
                "body": baseline_row.encode() if isinstance(baseline_row, str) else baseline_row
            }
        return store, rpc, doc_path, baseline_key

    def test_firestore_cold_read_batches_up_to_64_and_warm_hits_only_one_batch(self):
        self.assertEqual(HISTORY_READ_BATCH_SIZE, 64)
        self._stage_successors(20, issued_at=1001)
        store, rpc, _, _ = self._firestore_clone()
        viewer = PrivateAuthorityViews(store)

        # First lookup: 1 batch for heads + 1 start history read + 1 batch for 20 successors.
        rpc.calls.clear()
        cold = viewer.lookup(fixture.UID, self.request, now=1001)
        cold_gets = [len(kw["request"]["documents"]) for kind, kw in rpc.calls if kind == "get"]
        self.assertEqual(cold_gets, [3, 1, 20])
        self.assertEqual(len(cold["authority"]["registryHistory"]), 21)

        # Warm lookup: only 1 Firestore batch for mutable heads/source_index, 0 history reads.
        rpc.calls.clear()
        warm_lookup = viewer.lookup(fixture.UID, self.request, now=1001)
        warm_lookup_gets = [
            len(kw["request"]["documents"]) for kind, kw in rpc.calls if kind == "get"
        ]
        self.assertEqual(warm_lookup_gets, [3])
        self.assertEqual(warm_lookup, cold)

        # First owner_current after warm lookup: 1 batch for heads + 1 read for baseline.
        rpc.calls.clear()
        first_owner = viewer.owner_current(fixture.UID, self.request["nonce"], now=1001)
        first_owner_gets = [
            len(kw["request"]["documents"]) for kind, kw in rpc.calls if kind == "get"
        ]
        self.assertEqual(first_owner_gets, [3, 1])

        # Second owner_current: baseline + verified_start + history hit cache -> 1 Firestore batch.
        rpc.calls.clear()
        warm_owner = viewer.owner_current(fixture.UID, self.request["nonce"], now=1001)
        warm_owner_gets = [
            len(kw["request"]["documents"]) for kind, kw in rpc.calls if kind == "get"
        ]
        self.assertEqual(warm_owner_gets, [3])
        self.assertEqual(warm_owner, first_owner)

        # Standalone read_documents honors the raised maximum=64 ceiling and rejects 65.
        with self.assertRaises(ValueError):
            read_documents(store.client, None, [], maximum=65)

    def test_incremental_advance_fetches_only_new_sequence_and_matches_uncached(self):
        self._stage_successors(3, issued_at=1001)
        viewer = PrivateAuthorityViews(self.store)
        viewer.lookup(fixture.UID, self.request, now=1005)

        # Advance by 1 more checkpoint while cache is warm.
        self._stage_successors(1, issued_at=1002)
        history = viewer.cutover.verifier.history
        original_entries = history._entries
        fetched_batches = []

        def tracked_entries(this, scope, epoch, sequences):
            fetched_batches.append(list(sequences))
            return original_entries(scope, epoch, sequences)

        with patch.object(RegistryHistory, "_entries", autospec=True, side_effect=tracked_entries):
            with patch.object(self.store, "connection", wraps=self.store.connection) as conn_spy:
                warm_result = viewer.lookup(fixture.UID, self.request, now=1005)
        # Live heads read + verified_start snapshot + 1 missing history seq (seq 6).
        self.assertLessEqual(conn_spy.call_count, 3)
        clear_history_cache()
        clear_verified_start_cache()
        uncached_result = viewer.lookup(fixture.UID, self.request, now=1005)
        self.assertEqual(warm_result, uncached_result)
        self.assertEqual(len(warm_result["authority"]["registryHistory"]), 5)
        self.assertEqual(fetched_batches, [[6]])

    def test_mutable_fences_clock_bounds_erasure_and_store_isolation(self):
        # Clone to Firestore before mutating SQLite HEADS/SOURCE_INDEX or erasing baseline.
        store_b, _, _, _ = self._firestore_clone()
        self._stage_successors(1, issued_at=1005)
        viewer = PrivateAuthorityViews(self.store)
        # Warm cache at valid wall time 1006.
        viewer.lookup(fixture.UID, self.request, now=1006)

        # Earlier request clock than checkpoint issuedAt (1005) must still fail closed on cache hit.
        with self.assertRaisesRegex(ContractError, "registry_conflict"):
            viewer.lookup(fixture.UID, self.request, now=1004)

        # Holdings fence revocation/state change takes effect immediately on the very next read.
        source = "synthetic_holdings_live"
        ref = {
            "kind": "holdings",
            "sourceService": "portfolio",
            "resourceId": source,
            "incarnation": "inc_live_1",
        }
        binding = {"ref": ref, "sourceEpoch": 1}
        entries = [{"binding": binding, "state": "active"}]
        scope = {"ownerSubject": fixture.OWNER, "vaultId": fixture.VAULT}
        head = self.sample.heads.read(fixture.OWNER)
        f_key = holdings_fence_key(fixture.OWNER, fixture.VAULT, source)
        with self.store.connection() as db:
            db.execute(
                f"INSERT OR REPLACE INTO {HEADS} VALUES (?, ?)",
                (
                    fixture.OWNER,
                    canonical_json(
                        {**head, "sourcesDigest": source_index_digest(entries)}
                    ).decode(),
                ),
            )
            db.execute(
                f"INSERT OR REPLACE INTO {SOURCE_INDEX} VALUES (?, ?)",
                (fixture.OWNER, canonical_json({**scope, "entries": entries}).decode()),
            )
            db.execute(
                f"INSERT OR REPLACE INTO {HOLDINGS_FENCES} VALUES (?, ?)",
                (
                    f_key,
                    canonical_json(
                        {**scope, "binding": binding, "state": "eligible", "currentRevision": 1}
                    ).decode(),
                ),
            )
        p_req = {**self.request, "consumer": "portfolio", "sourceId": source}
        with patch(
            "app.private_resources.authority_views._recipient_keys",
            return_value=(["writer_A"], ["recipient_A", "recovery_A"]),
        ):
            self.assertEqual(
                viewer.lookup(fixture.UID, p_req, now=1006)["authority"]["sourceId"],
                source,
            )
            with self.store.connection() as db:
                db.execute(
                    f"UPDATE {HOLDINGS_FENCES} SET value=? WHERE owner=?",
                    (
                        canonical_json(
                            {**scope, "binding": binding, "state": "revoking", "currentRevision": 1}
                        ).decode(),
                        f_key,
                    ),
                )
            with self.assertRaisesRegex(ContractError, "source_unavailable"):
                viewer.lookup(fixture.UID, p_req, now=1006)

        # Erasing archived baseline evicts cached baseline bytes immediately.
        baselines = LegacyVaultBaselines(self.store)
        digest = head["handover"]["baselineDigest"]
        self.assertIsNotNone(baselines.read(fixture.OWNER, fixture.VAULT, digest))
        self.assertEqual(
            baselines.erase_archives(
                fixture.OWNER, fixture.VAULT, self.sample.vault["rootKeyId"], apply=True
            ),
            1,
        )
        self.assertIsNone(baselines.read(fixture.OWNER, fixture.VAULT, digest))

        # Separate Firestore stores never share caches: warm store_b, then check empty store_c.
        self.assertEqual(
            PrivateAuthorityViews(store_b).lookup(fixture.UID, self.request, now=1006)["authority"][
                "vaultId"
            ],
            fixture.VAULT,
        )
        client_c = firestore.Client(
            project="synthetic-user", database="user-data", credentials=AnonymousCredentials()
        )
        self.addCleanup(client_c.close)
        rpc_c = MemoryRpc(client_c)
        client_c._firestore_api_internal = rpc_c
        with patch("app.resources.firestore.Client", return_value=client_c):
            store_c = FirestoreUserResourceStore("synthetic-user", "user-data")
        with self.assertRaisesRegex(ContractError, "not_found"):
            PrivateAuthorityViews(store_c).lookup(fixture.UID, self.request, now=1006)
