"""Read only the transferred User scope and the requested Portfolio incarnation."""

import unittest
from unittest.mock import Mock, patch

import test_registry_transition as fixture
from fastapi.testclient import TestClient
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from test_firestore_batch_reads import MemoryRpc

from app.main import _warm_callers, _warm_store, app
from app.private_resources import registry_pages
from app.private_resources.api import (
    HUB_ARCHIVE_RETIREMENT_PATH,
    HUB_AUTHORITY_PATH,
    PORTFOLIO_AUTHORITY_PATH,
    live_authority_views,
    owner_current_vault,
    require_google_user,
    require_owner_proxy,
)
from app.private_resources.authority_cutover import (
    HANDOVERS,
    UserAuthorityCutover,
    _index,
)
from app.private_resources.authority_views import OWNER_CURRENT_PROFILE, PrivateAuthorityViews
from app.private_resources.directory import PrivateResourceDirectory
from app.private_resources.legacy_baselines import COLLECTION as BASELINES
from app.private_resources.recovery import COLLECTION as HEADS
from app.private_resources.registry_pages import COLLECTION as HISTORY
from app.private_resources.registry_updates import (
    REGISTRY_UPDATE_PROFILE,
    RegistryUpdate,
    RegistryUpdates,
)
from app.private_resources.report_sources import HOLDINGS_FENCES, holdings_fence_key
from app.private_resources.source_invalidations import SOURCE_INDEX, SourceInvalidations
from app.resources import FirestoreUserResourceStore
from folioview_shared.encrypted.authority import verify_registry
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import verify_jws
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.private_resources import (
    PRIVATE_AUTHORITY_PROFILE,
    source_index_digest,
)
from folioview_shared.encrypted.reference_history_v2 import (
    TRANSPORT_HISTORY_FORMAT,
    decode_transport_history,
)


class AuthorityViewTests(unittest.TestCase):
    def setUp(self):
        self.sample = fixture.RegistryTransitionTests()
        self.sample.setUp()
        self.addCleanup(self.sample.doCleanups)
        self.store = self.sample.store
        self.cutover = UserAuthorityCutover(self.store)
        self.sample.stage_frozen_scope()
        self.sample.stage_transferred_authority()
        self.viewer = PrivateAuthorityViews(self.store)
        self.request = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PRIVATE_AUTHORITY_PROFILE,
            "consumer": "hub",
            "ownerSubject": fixture.OWNER,
            "vaultId": fixture.VAULT,
            "sourceId": None,
            "minimumRegistryEpoch": 2,
            "nonce": "synthetic_live_authority_read_01",
        }

    def test_hub_receives_transferred_root_and_only_current_source_index(self):
        with self.assertRaisesRegex(ContractError, "insufficient_scope"):
            self.viewer.lookup("another-owner", self.request, now=1000)
        with self.assertRaisesRegex(ContractError, "rollback_detected"):
            self.viewer.lookup(fixture.UID, {**self.request, "minimumRegistryEpoch": 3}, now=1000)

        output = self.viewer.lookup(fixture.UID, self.request, now=1000)
        self.assertEqual(output["nonce"], self.request["nonce"])
        authority = output["authority"]
        self.assertEqual(authority["registry"]["registryEpoch"], 2)
        self.assertEqual(authority["registryHistory"], [self.sample.packet["firstBundle"]])
        self.assertEqual(authority["sources"], [])
        self.assertNotIn("ciphertext", authority)
        self.assertNotIn("devices", authority)

    def test_owner_cold_read_returns_authenticated_current_epoch_and_the_original_archive(self):
        nonce = self.request["nonce"]
        result = self.viewer.owner_current(fixture.UID, nonce, now=1000)
        self.assertEqual(result["profile"], OWNER_CURRENT_PROFILE)
        self.assertEqual((result["ownerSubject"], result["nonce"]), (fixture.OWNER, nonce))
        self.assertEqual(result["vault"]["archive"], self.sample.vault["archive"])
        self.assertEqual(result["vault"]["rootKeyId"], self.sample.vault["rootKeyId"])
        self.assertEqual(result["vault"]["registryHistory"], [self.sample.packet["firstBundle"]])
        self.assertEqual(
            result["proof"]["signedTransition"], self.sample.packet["signedTransition"]
        )
        self.assertEqual(result["proof"]["registry"]["registryEpoch"], 2)
        self.assertEqual(result["proof"]["sources"], [])
        with self.assertRaisesRegex(ContractError, "not_found"):
            self.viewer.owner_current("unrelated-synthetic-owner", nonce, now=1000)

    def test_portfolio_selected_incarnation_is_unavailable_after_invalidation(self):
        source = "synthetic_holdings"
        ref = {
            "kind": "holdings",
            "sourceService": "portfolio",
            "resourceId": source,
            "incarnation": "synthetic_incarnation",
        }
        binding = {"ref": ref, "sourceEpoch": 1}
        entries = [{"binding": binding, "state": "active"}]
        scope = {"ownerSubject": fixture.OWNER, "vaultId": fixture.VAULT}
        request = {**self.request, "consumer": "portfolio", "sourceId": source}
        head = self.sample.heads.read(fixture.OWNER)
        key = holdings_fence_key(fixture.OWNER, fixture.VAULT, source)
        with self.store.connection() as db:
            for table, ident, value in (
                (HEADS, fixture.OWNER, {**head, "sourcesDigest": source_index_digest(entries)}),
                (SOURCE_INDEX, fixture.OWNER, {**scope, "entries": entries}),
                (
                    HOLDINGS_FENCES,
                    key,
                    {**scope, "binding": binding, "state": "eligible", "currentRevision": 0},
                ),
            ):
                db.execute(
                    f"INSERT OR REPLACE INTO {table} VALUES (?, ?)",
                    (ident, canonical_json(value).decode()),
                )
        with patch(
            "app.private_resources.authority_views._recipient_keys",
            return_value=(["writer_A"], ["recipient_A", "recovery_A"]),
        ):
            output = self.viewer.lookup(fixture.UID, request, now=1000)
            self.assertEqual(output["authority"]["resourceRef"], ref)
            self.assertEqual(output["authority"]["sourceEpoch"], 1)
            self.assertNotIn("sources", output["authority"])
        directory = PrivateResourceDirectory(self.store)
        before = directory.read(fixture.UID, fixture.VAULT, request["nonce"])
        self.assertEqual(before["holdings"], [{**binding, "state": "active", "revision": 0}])
        self.assertEqual(before["registry"]["registryEpoch"], 2)
        self.assertEqual(
            {item["kind"] for item in before["lists"]}, {"watchlist", "channel_follows"}
        )
        self.assertTrue(all(item["state"] == "uninitialized" for item in before["lists"]))
        with self.assertRaisesRegex(ContractError, "not_found"):
            directory.read("unrelated-synthetic-owner", fixture.VAULT, request["nonce"])
        SourceInvalidations(self.store, clock=lambda: 1000).invalidate(
            {
                "contractVersion": CONTRACT_VERSION,
                "ownerSubject": fixture.OWNER,
                "mutationId": "synthetic_source_delete_000001",
                "ref": ref,
                "expectedSourceEpoch": 1,
                "newSourceEpoch": 2,
                "reason": "deleted",
            }
        )
        with self.assertRaisesRegex(ContractError, "source_unavailable"):
            self.viewer.lookup(fixture.UID, request, now=1000)
        after = directory.read(fixture.UID, fixture.VAULT, request["nonce"])
        self.assertEqual(after["holdings"], [])
        self.assertEqual(after["sourcesDigest"], source_index_digest([]))

    def test_production_authority_read_confines_authenticated_owner(self):
        verifier = Mock()
        verifier.verify_private_authority_read.return_value = fixture.UID
        headers = {
            "Authorization": "Bearer synthetic_workload",
            "X-FolioView-Delegation": "synthetic_delegation",
            "X-FolioView-Contract": CONTRACT_VERSION,
        }
        expected_owner = self.request["ownerSubject"]
        with (
            TestClient(app) as client,
            patch("app.private_resources.api.time.time", return_value=1000),
            patch("app.private_resources.api.configured_verifier", return_value=verifier),
            patch.object(self.viewer.cutover, "_named_store"),
            patch.dict(app.dependency_overrides, {live_authority_views: lambda: self.viewer}),
        ):
            for configured, status in (
                (None, 503),
                ("*", 503),
                ("0" * 64, 404),
                (expected_owner, 200),
            ):
                environment = {"K_SERVICE": "synthetic-user"}
                if configured is not None:
                    environment["USER_PRIVATE_SELECTED_OWNER"] = configured
                with self.subTest(status=status), patch.dict("os.environ", environment, clear=True):
                    response = client.post(HUB_AUTHORITY_PATH, headers=headers, json=self.request)
                    self.assertEqual(response.status_code, status, response.text)
                    self.assertEqual(response.headers["cache-control"], "no-store")

    def test_each_route_limits_delegation_to_its_fixed_consumer_and_audience(self):
        verifier = Mock()
        verifier.verify_private_authority_read.return_value = fixture.UID
        headers = {
            "Authorization": "Bearer synthetic_workload",
            "X-FolioView-Delegation": "synthetic_delegation",
            "X-FolioView-Contract": CONTRACT_VERSION,
        }
        with (
            TestClient(app) as client,
            patch("app.private_resources.api.time.time", return_value=1000),
            patch("app.private_resources.api.configured_verifier", return_value=verifier) as config,
        ):
            with patch.dict("os.environ", {"USER_PRIVATE_AUTHORITY_READS": "false"}):
                response = client.post(HUB_AUTHORITY_PATH, headers=headers, json=self.request)
                self.assertEqual(response.status_code, 404)
            with patch.dict(app.dependency_overrides, {live_authority_views: lambda: self.viewer}):
                response = client.post(HUB_AUTHORITY_PATH, headers=headers, json=self.request)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.headers["cache-control"], "no-store")
                self.assertEqual(
                    verifier.verify_private_authority_read.call_args.kwargs["consumer"], "hub"
                )
                self.assertEqual(config.call_args.args[1], HUB_AUTHORITY_PATH)
                response = client.post(
                    HUB_ARCHIVE_RETIREMENT_PATH, headers=headers, json=self.request
                )
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(config.call_args.args[1], HUB_ARCHIVE_RETIREMENT_PATH)
                self.assertIsNone(response.json()["retirement"])
                self.assertEqual(response.json()["nonce"], self.request["nonce"])
                for changes in (
                    {"consumer": "portfolio"},
                    {"sourceId": "different"},
                    {"ownerSubject": "0" * 64},
                ):
                    self.assertNotEqual(
                        client.post(
                            HUB_ARCHIVE_RETIREMENT_PATH,
                            headers=headers,
                            json={**self.request, **changes},
                        ).status_code,
                        200,
                    )
                response = client.post(
                    PORTFOLIO_AUTHORITY_PATH,
                    headers=headers,
                    json={**self.request, "consumer": "portfolio", "sourceId": "missing_holdings"},
                )
                self.assertEqual(response.status_code, 404, response.text)
                self.assertEqual(
                    verifier.verify_private_authority_read.call_args.kwargs["consumer"], "portfolio"
                )
                self.assertEqual(config.call_args.args[1], PORTFOLIO_AUTHORITY_PATH)

    def test_firestore_authority_reads_use_transaction_free_batches_and_single_head_read(self):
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
        history_key = _index(
            owner, fixture.VAULT, start["registryEpoch"], start["registrySequence"]
        )
        baseline_digest = head_data["handover"]["baselineDigest"]
        baseline_key = self.cutover.verifier.baselines._key(owner, fixture.VAULT, baseline_digest)
        with self.store.connection() as db:
            handover_row = db.execute(
                f"SELECT value FROM {HANDOVERS} WHERE owner=?", (owner,)
            ).fetchone()[0]
            head_row = db.execute(f"SELECT value FROM {HEADS} WHERE owner=?", (owner,)).fetchone()[
                0
            ]
            source_index_row = {
                "ownerSubject": owner,
                "vaultId": fixture.VAULT,
                "entries": [],
            }
            history_row = db.execute(
                f"SELECT value FROM {HISTORY} WHERE entry=?", (history_key,)
            ).fetchone()[0]
            baseline_row = db.execute(
                f"SELECT body FROM {BASELINES} WHERE key=?", (baseline_key,)
            ).fetchone()[0]

        def doc_path(collection, key):
            return client.collection(collection).document(key)._document_path

        rpc.documents[doc_path(HANDOVERS, owner)] = {"record": handover_row.encode()}
        rpc.documents[doc_path(HEADS, owner)] = {"view": head_row.encode()}
        rpc.documents[doc_path(SOURCE_INDEX, owner)] = source_index_row
        rpc.documents[doc_path(HISTORY, history_key)] = {"entry": history_row.encode()}
        rpc.documents[doc_path(BASELINES, baseline_key)] = {
            "body": baseline_row.encode() if isinstance(baseline_row, str) else baseline_row
        }

        viewer = PrivateAuthorityViews(store)
        rpc.calls.clear()
        looked_up = viewer.lookup(fixture.UID, self.request, now=1000)
        self.assertEqual(looked_up["authority"]["vaultId"], fixture.VAULT)
        self.assertEqual(sum(kind == "begin" for kind, _ in rpc.calls), 0)
        self.assertEqual(sum(kind == "commit" for kind, _ in rpc.calls), 0)
        lookup_docs = [
            doc for kind, kw in rpc.calls if kind == "get" for doc in kw["request"]["documents"]
        ]
        self.assertEqual(lookup_docs.count(doc_path(HEADS, owner)), 1)
        self.assertEqual(sum(kind == "get" for kind, _ in rpc.calls), 2)

        rpc.calls.clear()
        current = viewer.owner_current(fixture.UID, self.request["nonce"], now=1000)
        self.assertEqual(current["vault"]["vaultId"], fixture.VAULT)
        self.assertEqual(sum(kind == "begin" for kind, _ in rpc.calls), 0)
        self.assertEqual(sum(kind == "commit" for kind, _ in rpc.calls), 0)
        current_docs = [
            doc for kind, kw in rpc.calls if kind == "get" for doc in kw["request"]["documents"]
        ]
        self.assertEqual(current_docs.count(doc_path(HEADS, owner)), 1)

    def test_immutable_successor_cache_reuses_static_verification_but_never_masks_mutations(self):
        root = self.sample.vault["rootJwk"]
        head_data = self.sample.heads.read(fixture.OWNER)
        first_bundle = self.sample.packet["firstBundle"]
        first_checkpoint = verify_jws(first_bundle["checkpoint"], root, typ="fv-control+jws")
        next_bundle = {
            **first_bundle,
            "checkpoint": self.sample.sign(
                {
                    **first_checkpoint,
                    "registrySequence": first_checkpoint["registrySequence"] + 1,
                    "previousDigest": head_data["registryStart"]["checkpointDigest"],
                    "issuedAt": 1001,
                }
            ),
        }
        writer = RegistryUpdates(self.store, clock=lambda: 1001)
        writer.update(
            fixture.UID,
            RegistryUpdate(
                contractVersion=CONTRACT_VERSION,
                profile=REGISTRY_UPDATE_PROFILE,
                ownerSubject=fixture.OWNER,
                vaultId=fixture.VAULT,
                operationId="synthetic_cache_advance_0001",
                expectedVaultVersion=head_data["vaultVersion"],
                registryBundle=next_bundle,
            ),
        )
        with patch.object(registry_pages, "verify_registry", wraps=verify_registry) as verify:
            first = self.viewer.lookup(fixture.UID, self.request, now=1001)
            second = self.viewer.lookup(fixture.UID, self.request, now=1001)
        self.assertEqual(first, second)
        # First call verifies the newly staged successor; repeat read hits immutable LRU cache.
        self.assertEqual(verify.call_count, 1)

        # Request clock before the checkpoint issuedAt is still rejected on cache hit.
        with self.assertRaisesRegex(ContractError, "registry_conflict"):
            self.viewer.lookup(fixture.UID, self.request, now=1000)

        # Mutated sourceDigest / head mismatch fails closed immediately.
        head = self.sample.heads.read(fixture.OWNER)
        with self.store.connection() as db:
            db.execute(
                f"UPDATE {HEADS} SET value=? WHERE owner=?",
                (canonical_json({**head, "sourcesDigest": "0" * 64}).decode(), fixture.OWNER),
            )
        with self.assertRaisesRegex(ContractError, "version_conflict"):
            self.viewer.lookup(fixture.UID, self.request, now=1001)

    def test_opt_in_transport_v1_history_encoding_header_on_authority_and_owner_current(self):
        verifier = Mock()
        verifier.verify_private_authority_read.return_value = fixture.UID
        internal_headers = {
            "Authorization": "Bearer synthetic_workload",
            "X-FolioView-Delegation": "synthetic_delegation",
            "X-FolioView-Contract": CONTRACT_VERSION,
        }
        expected_owner = self.request["ownerSubject"]
        with (
            TestClient(app) as client,
            patch("app.private_resources.api.time.time", return_value=1000),
            patch("app.private_resources.api.configured_verifier", return_value=verifier),
            patch.object(self.viewer.cutover, "_named_store"),
            patch.dict(
                app.dependency_overrides,
                {
                    live_authority_views: lambda: self.viewer,
                },
            ),
            patch.dict("os.environ", {"USER_PRIVATE_SELECTED_OWNER": expected_owner}, clear=False),
        ):
            raw_resp = client.post(HUB_AUTHORITY_PATH, headers=internal_headers, json=self.request)
            self.assertEqual(raw_resp.status_code, 200, raw_resp.text)
            raw_history = raw_resp.json()["authority"]["registryHistory"]
            self.assertIsInstance(raw_history, list)

            compact_headers = {
                **internal_headers,
                "X-FolioView-History-Encoding": TRANSPORT_HISTORY_FORMAT,
            }
            compact_resp = client.post(
                HUB_AUTHORITY_PATH,
                headers=compact_headers,
                json=self.request,
            )
            self.assertEqual(compact_resp.status_code, 200, compact_resp.text)
            compact_history = compact_resp.json()["authority"]["registryHistory"]
            self.assertIsInstance(compact_history, dict)
            self.assertEqual(compact_history["format"], TRANSPORT_HISTORY_FORMAT)
            self.assertEqual(decode_transport_history(compact_history), raw_history)

            bad_resp = client.post(
                HUB_AUTHORITY_PATH,
                headers={**internal_headers, "X-FolioView-History-Encoding": "unsupported.v1"},
                json=self.request,
            )
            self.assertEqual(bad_resp.status_code, 400)
            self.assertEqual(bad_resp.json()["error"]["code"], "malformed_request")

            owner_body = {
                "contractVersion": CONTRACT_VERSION,
                "profile": OWNER_CURRENT_PROFILE,
                "ownerSubject": expected_owner,
                "nonce": self.request["nonce"],
            }
            with patch.dict(
                app.dependency_overrides,
                {
                    owner_current_vault: lambda: self.viewer,
                    require_owner_proxy: lambda: None,
                    require_google_user: lambda: Mock(uid=fixture.UID),
                },
            ):
                raw_owner = client.post(
                    "/api/v3/private-resources/vaults/current/read",
                    json=owner_body,
                )
                self.assertEqual(raw_owner.status_code, 200, raw_owner.text)
                self.assertEqual(raw_owner.json()["vault"]["registryHistory"], raw_history)
                compact_owner = client.post(
                    "/api/v3/private-resources/vaults/current/read",
                    headers={"X-FolioView-History-Encoding": TRANSPORT_HISTORY_FORMAT},
                    json=owner_body,
                )
                self.assertEqual(compact_owner.status_code, 200, compact_owner.text)
                self.assertEqual(
                    decode_transport_history(compact_owner.json()["vault"]["registryHistory"]),
                    raw_history,
                )


class UserStartupWarmupTests(unittest.TestCase):
    def test_startup_lifespan_warms_dependencies_and_survives_failures(self):
        with (
            patch("app.main.warm_firebase_app", side_effect=RuntimeError("boom")) as firebase_warm,
            patch("app.main._warm_store", side_effect=RuntimeError("boom")) as store_warm,
            patch("app.main._warm_callers", side_effect=RuntimeError("boom")) as callers_warm,
            TestClient(app) as client,
        ):
            response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        firebase_warm.assert_called_once_with()
        store_warm.assert_called_once_with()
        callers_warm.assert_called_once_with()

    def test_warmup_gates(self):
        with (
            patch.dict("os.environ", {"USER_STORE_BACKEND": "sqlite"}, clear=True),
            patch("app.main.get_resource_store") as get_store,
        ):
            self.assertFalse(_warm_store())
            self.assertFalse(_warm_callers())
        get_store.assert_not_called()

        proxy = Mock()
        verifier = type(
            "Verifier",
            (),
            {"_caller": Mock(), "_keys": Mock()},
        )()
        with (
            patch.dict(
                "os.environ",
                {
                    "USER_STORE_BACKEND": "firestore",
                    "USER_PRIVATE_OWNER_AUDIENCE": "https://user-api-12345.us-central1.run.app",
                    "USER_PRIVATE_OWNER_WEB_CALLER": '{"1":"web@example.iam.gserviceaccount.com"}',
                    "USER_SERVICE_AUDIENCE": "https://user.example.invalid",
                    "USER_DELEGATION_AUDIENCE": "https://user.example.invalid/internal/v2",
                    "USER_DELEGATION_ISSUER": "https://hub.example.invalid",
                    "USER_TRUSTED_HUB_CALLERS": '{"1":"hub@example.iam.gserviceaccount.com"}',
                    "USER_PRIVATE_AUTHORITY_READS": "true",
                },
                clear=True,
            ),
            patch("app.main.get_resource_store", return_value=object()) as get_store,
            patch("app.main.configured_owner_proxy", return_value=proxy),
            patch("app.main.configured_verifier", return_value=verifier),
        ):
            self.assertTrue(_warm_store())
            self.assertTrue(_warm_callers())
        get_store.assert_called_once_with()
        proxy.warm.assert_called_once_with()
        self.assertEqual(verifier._caller.warm.call_count, 2)
        self.assertEqual(verifier._keys.warm.call_count, 2)
