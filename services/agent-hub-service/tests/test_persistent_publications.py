"""Synthetic Root publications enforce live producer, policy and authority CAS."""

import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import test_persistent_identity_store as identities
import test_persistent_resource_store as consents
from fixtures import OTHER_UID, UID
from test_oauth import TASK
from test_persistent_content import PersistentContentFixture

from app.fences import FenceService
from app.native_transport import USER_AUTHORITY_TRANSITION
from app.persistent_publications import PersistentPublicationService
from app.store import document_path, private_resource_writer_fence_path
from app.tasks import TaskService
from app.user_vault_authority import CurrentUserVault, ScopedUserVaults
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.persistent_content import digest, seal_persistent_content


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.fx = consents.ResourceConsentStoreTests()
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.f = self.fx.f
        self.f.identity = self.fx.identity
        self.f.client = self.fx.conn["clientId"]
        self.fx.catalogue.revision = 1
        self.fx.apply(self.fx.command(resources=[self.fx.proposal(floor=1)]))
        self.service = PersistentPublicationService(
            self.fx.store, self.fx.catalogue, clock=lambda: self.fx.now
        )
        self.tasks = TaskService(self.fx.store, self.fx.catalogue, clock=lambda: self.fx.now)
        self.serial = 0

    def context(self, kind="holdings_snapshot", **changes):
        self.serial += 1
        c = PersistentContentFixture.content_context(self.f, kind)
        c.update(
            registrySequence=self.f.registry.registry_sequence,
            checkpointDigest=self.f.registry.checkpoint_digest,
            stableOperationId=f"synthetic_publication_{self.serial:04d}",
        )
        if kind != "task":
            c.update(objectId=self.f.resource["resourceId"], permissionEpoch=1)
        else:
            state = self.service.task_state(UID, self.f.vault, TASK)["authority"]
            c.update(
                taskId=TASK,
                objectId=TASK,
                ownerTaskFingerprint=self.task_fingerprint,
                expectedAuthorityVersion=0
                if state is None
                else state["context"]["authorityVersion"],
                expectedAuthorityDigest=None if state is None else digest(state),
                authorityVersion=1 if state is None else state["context"]["authorityVersion"] + 1,
            )
        c.update(changes)
        return c

    def seal(self, c, *, signer="root"):
        value = PersistentContentFixture.private_content(self.f, c)
        if c["objectType"] != "task":
            value["payload"]["data"]["snapshotId"] = c["objectId"]
        keys = PersistentContentFixture.public_keys(self.f, c)
        return seal_persistent_content(
            value,
            keys,
            context=c,
            signing_private_key=self.f.root if signer == "root" else self.f.keys[signer],
        )

    def publish(self, c, carrier=None, uid=UID):
        return self.service.publish(
            uid,
            self.f.vault,
            identities.CONNECTION,
            carrier or self.seal(c),
            c["stableOperationId"],
        )

    def create_task(self):
        value = self.f.task_body(resources=[{"ref": self.f.resource, "sourceEpoch": 1}])
        self.task_fingerprint = signing_input_fingerprint(value["envelope"]["signedObject"])
        self.tasks.create(UID, value, "synthetic_oauth_task_create_1", self.f.kid("device_sig"))

    def rejects(self, code, action):
        self.fx.rejects(code, action)

    def test_resealed_resource_resolves_original_only_for_the_same_scope_and_revision(self):
        c = self.context()
        original = self.seal(c)

        def resolve(context, carrier):
            return self.service.publish(
                UID,
                self.f.vault,
                identities.CONNECTION,
                carrier,
                context["stableOperationId"],
                resolve_resource=True,
            )

        first = resolve(c, original)
        recovered = resolve(c, self.seal(c))
        self.assertEqual(recovered, {**first, "envelope": original})
        changed = {**c, "ownerEnvelopeFingerprint": "f" * 64}
        self.rejects("idempotency_conflict", lambda: resolve(changed, self.seal(changed)))
        self.rejects("idempotency_conflict", lambda: self.publish(c, self.seal(c)))
        self.create_task()
        task = self.context("task")
        self.rejects("recipient_binding_mismatch", lambda: resolve(task, self.seal(task)))

    def test_exact_retry_after_transport_expiry_and_source_outage_uses_original_ciphertext(self):
        c = self.context()
        carrier = self.seal(c)
        first = self.publish(c, carrier)
        self.fx.now = 1400
        self.fx.catalogue.unavailable = True
        self.assertEqual(self.publish(c, carrier), first)
        receipt = self.service.receipt(
            UID, self.f.vault, identities.CONNECTION, c["stableOperationId"]
        )
        self.assertEqual(receipt.pop("envelope"), carrier)
        self.assertEqual(receipt, first)
        self.rejects("idempotency_conflict", lambda: self.publish(c, self.seal(c)))

    def test_current_user_fences_new_controls_and_preserves_their_exact_receipts(self):
        owner, vault = self.f.owner, self.f.vault
        account = identities.CONNECTION
        marker = {
            "ownerSubject": owner,
            "vaultId": vault,
            "state": "transferred",
            "writerEpoch": 2,
            "transitionFingerprint": "d" * 64,
        }
        path = private_resource_writer_fence_path(owner)
        connection = document_path("hub_oauth_connections", owner, account)

        def install(unit):
            record = unit.get(connection)
            unit.put(path, marker)
            unit.put(
                connection, {**record, USER_AUTHORITY_TRANSITION: marker["transitionFingerprint"]}
            )

        self.fx.store.transact(install)
        refs = [self.fx.a, self.fx.b]
        core = {
            "ownerSubject": owner,
            "vaultId": vault,
            "vaultVersion": 18,
            "rootJwk": self.f.root_public,
        }

        def authority(eligible):
            return CurrentUserVault(
                {
                    **core,
                    "sources": [
                        {"binding": {"ref": ref, "sourceEpoch": 1}, "state": "active"}
                        for ref in eligible
                    ],
                },
                SimpleNamespace(registry=self.f.registry),
                marker,
                self.fx.now + 8,
            )

        client = Mock()
        client.read.return_value = authority(refs)
        scopes = ScopedUserVaults(self.fx.store, owner=owner, client=client)
        self.fx.service.user_vaults = scopes
        self.service.user_vaults = scopes
        with patch(
            "app.resource_consents.require_current_bindings",
            side_effect=AssertionError("legacy source"),
        ):
            approval = self.fx.command(
                resources=[self.fx.proposal(ref=refs[1], ident="permission_B", floor=1)]
            )
            approved = self.fx.apply(approval)
            publication = self.context()
            carrier = self.seal(publication)
            self.fx.catalogue.callback = lambda: setattr(
                client.read, "return_value", authority(refs[1:])
            )
            self.rejects("version_conflict", lambda: self.publish(publication, carrier))
            client.read.return_value = authority(refs)
            committed = self.publish(publication, carrier)

        client.read.side_effect = ContractError("source_unavailable")
        self.assertEqual(self.fx.apply(approval), approved)
        self.assertEqual(self.publish(publication, carrier), committed)

    def test_new_source_versions_reuse_policy_and_skip_missing_revisions(self):
        first = self.publish(self.context())
        policy = self.fx.state()["consent"]
        self.fx.catalogue.revision = 4
        newer = self.publish(self.context(revision=4, expectedRevision=3, sourceRevision=4))
        self.assertEqual(newer["context"]["permissionEpoch"], first["context"]["permissionEpoch"])
        self.assertEqual(policy, self.fx.state()["consent"])

    def test_future_or_stale_source_cannot_be_published(self):
        self.rejects(
            "source_unavailable",
            lambda: self.publish(self.context(revision=2, expectedRevision=1, sourceRevision=2)),
        )
        self.fx.catalogue.revision = 3
        self.rejects("source_unavailable", lambda: self.publish(self.context()))

    def test_revocation_during_source_rpc_wins_publication(self):
        self.fx.catalogue.callback = lambda: self.fx.apply(
            self.fx.command(targets=[self.fx.revoke_target()]), revoke=True
        )
        self.rejects("insufficient_scope", lambda: self.publish(self.context()))

    def test_source_invalidation_during_rpc_wins_even_if_catalogue_is_stale(self):
        self.fx.catalogue.callback = lambda: FenceService(
            self.fx.store, clock=lambda: 1000
        ).invalidate(
            {
                "contractVersion": self.f.base("control_command")["contractVersion"],
                "ownerSubject": self.f.owner,
                "mutationId": "synthetic_publication_delete_01",
                "ref": self.f.resource,
                "expectedSourceEpoch": 1,
                "newSourceEpoch": 2,
                "reason": "deleted",
            },
            source_service="portfolio",
        )
        self.rejects("version_conflict", lambda: self.publish(self.context()))

    def test_device_or_agent_cannot_publish_root_authorized_input(self):
        c = self.context()
        for signer in ("device_sig", "A1_sig"):
            # Build a structurally valid proof with the wrong signer.
            from folioview_shared.encrypted.crypto import _signed_parts, sign_jws

            carrier = self.seal(c)
            _, payload = _signed_parts(carrier["proof"])
            carrier["proof"] = sign_jws(payload, self.f.keys[signer], typ="fv-control+jws")
            self.rejects("invalid_signature", lambda carrier=carrier: self.publish(c, carrier))

    def test_other_owner_cannot_read_or_replace_operation(self):
        c = self.context()
        self.publish(c)
        self.rejects("not_found", lambda: self.publish(c, uid=OTHER_UID))
        self.rejects(
            "not_found",
            lambda: self.service.receipt(
                OTHER_UID, self.f.vault, identities.CONNECTION, c["stableOperationId"]
            ),
        )

    def test_task_authority_is_exact_current_head_and_cas_not_a_new_namespace(self):
        self.create_task()
        c = self.context("task")
        first = self.publish(c)
        self.assertEqual(first["context"]["taskId"], TASK)
        state = self.service.task_state(UID, self.f.vault, TASK)["authority"]
        c2 = self.context("task")
        self.publish(c2)
        self.assertEqual(
            self.service.task_state(UID, self.f.vault, TASK)["authority"]["context"][
                "authorityVersion"
            ],
            2,
        )
        c3 = self.context("task", authorityId="reset_attempt")
        self.rejects("version_conflict", lambda: self.publish(c3))
        self.rejects(
            "version_conflict",
            lambda: self.publish({**c2, "stableOperationId": "synthetic_stale_task_cas_01"}),
        )
        self.assertEqual(state["fingerprint"], first["fingerprint"])

    def test_task_version_or_owner_fingerprint_cannot_be_substituted(self):
        self.create_task()
        for change in (
            {"ownerTaskFingerprint": "f" * 64},
            {"executionEpoch": 2},
            {"taskVersion": 2, "revision": 2, "expectedRevision": 1},
        ):
            c = self.context("task", **change)
            self.rejects("recipient_binding_mismatch", lambda c=c: self.publish(c))

    def test_returned_receipt_is_detached_and_contains_no_plaintext(self):
        c = self.context()
        result = self.publish(c)
        self.assertNotIn("Synthetic", canonical_json(result).decode())
        result["context"]["permissionEpoch"] = 999
        self.assertEqual(
            self.service.receipt(UID, self.f.vault, identities.CONNECTION, c["stableOperationId"])[
                "context"
            ]["permissionEpoch"],
            1,
        )

    def test_activation_context_batches_receipts_and_verified_published_resource_metadata(self):
        c = self.context()
        receipt = self.publish(c)
        ctx = self.service.activation_context(UID, self.f.vault, identities.CONNECTION)
        self.assertEqual(ctx["profile"], "folioview.persistent-activation-context.v1")
        self.assertEqual(ctx["identityState"]["identity"]["connectionId"], identities.CONNECTION)
        self.assertEqual(len(ctx["receipts"]), 1)
        self.assertEqual(ctx["receipts"][0]["operationId"], ctx["resourceState"]["operations"][0])
        self.assertEqual(ctx["publishedResources"], [receipt])
        self.assertNotIn("envelope", ctx["publishedResources"][0])

        # Tampered head fails closed instead of returning forged metadata.
        from app.persistent_publications import source_path
        from app.store import StoreUnavailable

        head_path = source_path(self.f.owner, self.f.vault, identities.CONNECTION, self.f.resource)
        self.fx.store.transact(
            lambda unit: unit.put(head_path, {**unit.get(head_path), "fingerprint": "f" * 64})
        )
        with self.assertRaises(StoreUnavailable):
            self.service.activation_context(UID, self.f.vault, identities.CONNECTION)

        # Missing identity rejects cleanly with not_found.
        self.rejects(
            "not_found",
            lambda: self.service.activation_context(UID, self.f.vault, "missing_connection"),
        )
