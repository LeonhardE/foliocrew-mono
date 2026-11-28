"""Exercise the transferred registry head and immutable checkpoint write together."""

import copy
import unittest
from unittest.mock import patch

import test_registry_transition as fixture

from app.private_resources import registry_pages
from app.private_resources.authority_cutover import UserAuthorityCutover
from app.private_resources.authority_views import PrivateAuthorityViews
from app.private_resources.registry_updates import (
    REGISTRY_UPDATE_PROFILE,
    RegistryUpdate,
    RegistryUpdates,
)
from app.private_resources.source_registrations import current_registry
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import verify_jws
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.private_resources import PRIVATE_AUTHORITY_PROFILE


class RegistryUpdateTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixture.RegistryTransitionTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.cutover = UserAuthorityCutover(self.fixture.store)
        self.fixture.stage_frozen_scope()
        installed = self.fixture.stage_transferred_authority()
        first = self.fixture.packet["firstBundle"]
        checkpoint = verify_jws(
            first["checkpoint"], self.fixture.vault["rootJwk"], typ="fv-control+jws"
        )
        self.bundle = {
            **first,
            "checkpoint": self.fixture.sign(
                {
                    **checkpoint,
                    "registrySequence": checkpoint["registrySequence"] + 1,
                    "previousDigest": installed["registryStart"]["checkpointDigest"],
                    "issuedAt": 1001,
                }
            ),
        }
        self.request = RegistryUpdate(
            contractVersion=CONTRACT_VERSION,
            profile=REGISTRY_UPDATE_PROFILE,
            ownerSubject=fixture.OWNER,
            vaultId=fixture.VAULT,
            operationId="synthetic_registry_update_0001",
            expectedVaultVersion=installed["nextVaultVersion"],
            registryBundle=self.bundle,
        )
        self.writer = RegistryUpdates(self.fixture.store, clock=lambda: 1001)

    def test_same_root_advances_once_and_the_live_view_contains_the_new_checkpoint(self):
        receipt = self.writer.update(fixture.UID, self.request)
        self.assertEqual(receipt["vaultVersion"], self.request.expectedVaultVersion + 1)
        self.assertEqual(self.writer.update(fixture.UID, self.request), receipt)
        lookup = PrivateAuthorityViews(self.fixture.store).lookup(
            fixture.UID,
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": PRIVATE_AUTHORITY_PROFILE,
                "consumer": "hub",
                "ownerSubject": fixture.OWNER,
                "vaultId": fixture.VAULT,
                "sourceId": None,
                "minimumRegistryEpoch": 2,
                "nonce": "synthetic_registry_update_lookup",
            },
            now=1001,
        )["authority"]
        self.assertEqual(lookup["registry"], receipt["registry"])
        self.assertEqual(lookup["registryHistory"][-1], self.bundle)
        self.assertEqual(lookup["registry"]["registryEpoch"], 2)
        with self.assertRaisesRegex(ContractError, "idempotency_conflict"):
            self.writer.update(
                fixture.UID, self.request.model_copy(update={"expectedVaultVersion": 3})
            )
        with self.assertRaisesRegex(ContractError, "version_conflict"):
            self.writer.update(
                fixture.UID,
                self.request.model_copy(update={"operationId": "synthetic_registry_update_0002"}),
            )

    def test_old_bundle_and_foreign_scope_do_not_change_the_current_head(self):
        before = self.fixture.heads.read(fixture.OWNER)
        with self.assertRaisesRegex(ContractError, "insufficient_scope"):
            self.writer.update("unrelated-synthetic-owner", self.request)
        before_handover = self.fixture.vault["registryHistory"][-1]
        with self.assertRaises(ContractError):
            self.writer.update(
                fixture.UID, self.request.model_copy(update={"registryBundle": before_handover})
            )
        self.assertEqual(self.fixture.heads.read(fixture.OWNER), before)

    def test_authority_verifies_a_history_across_internal_batch_boundaries(self):
        bundles = [self.fixture.packet["firstBundle"]]
        request = self.request
        root = self.fixture.vault["rootJwk"]
        for offset in range(13):
            receipt = self.writer.update(fixture.UID, request)
            bundles.append(request.registryBundle)
            checkpoint = verify_jws(
                request.registryBundle["checkpoint"], root, typ="fv-control+jws"
            )
            next_checkpoint = {
                **checkpoint,
                "registrySequence": checkpoint["registrySequence"] + 1,
                "previousDigest": receipt["registry"]["checkpointDigest"],
            }
            request = request.model_copy(
                update={
                    "operationId": f"synthetic_history_batch_{offset:04d}",
                    "expectedVaultVersion": receipt["vaultVersion"],
                    "registryBundle": {
                        **request.registryBundle,
                        "checkpoint": self.fixture.sign(next_checkpoint),
                    },
                }
            )
        history = self.cutover.verifier.history
        with (
            patch.object(history, "_entries", wraps=history._entries) as read,
            patch.object(
                registry_pages, "verify_registry", wraps=registry_pages.verify_registry
            ) as verify,
        ):
            evidence, registry, verified = current_registry(
                self.cutover, fixture.UID, fixture.VAULT, 1001
            )
        self.assertEqual(verify.call_count, 13)
        self.assertTrue(all(call.kwargs["previous"] is not None for call in verify.call_args_list))
        self.assertEqual(verified, bundles)
        self.assertEqual(evidence["registry"], receipt["registry"])
        self.assertEqual(registry.checkpoint_digest, receipt["registry"]["checkpointDigest"])
        self.assertEqual([len(call.args[2]) for call in read.call_args_list], [12, 1])

    def test_corrupt_successor_fails_as_unavailable_without_exposing_a_partial_chain(self):
        self.writer.update(fixture.UID, self.request)
        history = self.cutover.verifier.history
        entries = history._entries

        def corrupted(*args):
            rows = copy.deepcopy(entries(*args))
            signature = rows[0]["bundle"]["checkpoint"]["signature"]
            rows[0]["bundle"]["checkpoint"]["signature"] = (
                "A" if signature[0] != "A" else "B"
            ) + signature[1:]
            return rows

        with (
            patch.object(history, "_entries", side_effect=corrupted),
            self.assertRaisesRegex(ContractError, "authorization_unavailable"),
        ):
            current_registry(self.cutover, fixture.UID, fixture.VAULT, 1001)
