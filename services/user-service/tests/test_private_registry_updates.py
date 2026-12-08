"""Exercise the transferred registry head and immutable checkpoint write together."""

import copy
import unittest
from unittest.mock import patch

import test_registry_transition as fixture
from jwcrypto import jwk

from app.private_resources import registry_pages
from app.private_resources.authority_cutover import UserAuthorityCutover
from app.private_resources.authority_views import PrivateAuthorityViews
from app.private_resources.registry_updates import (
    REGISTRY_UPDATE_PROFILE,
    RegistryUpdate,
    RegistryUpdates,
)
from app.private_resources.source_registrations import current_registry
from folioview_shared.encrypted.constants import (
    CONTRACT_VERSION,
    MAX_READ_BYTES,
    MAX_STORED_DOCUMENT_BYTES,
)
from folioview_shared.encrypted.crypto import jwk_thumbprint, verify_jws
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.private_resources import PRIVATE_AUTHORITY_PROFILE
from folioview_shared.encrypted.reference_history_v2 import (
    TRANSPORT_HISTORY_FORMAT,
    decode_transport_history,
)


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
        for offset in range(registry_pages.HISTORY_READ_BATCH_SIZE + 1):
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
        self.assertEqual(verify.call_count, registry_pages.HISTORY_READ_BATCH_SIZE + 1)
        self.assertTrue(all(call.kwargs["previous"] is not None for call in verify.call_args_list))
        self.assertEqual(verified, bundles)
        self.assertEqual(evidence["registry"], receipt["registry"])
        self.assertEqual(registry.checkpoint_digest, receipt["registry"]["checkpointDigest"])
        self.assertEqual(
            [len(call.args[2]) for call in read.call_args_list],
            [registry_pages.HISTORY_READ_BATCH_SIZE, 1],
        )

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

    def test_registry_advance_and_compact_reads_support_expanded_history_over_1mib(self):
        root = self.fixture.vault["rootJwk"]
        first = self.fixture.packet["firstBundle"]
        entries = copy.deepcopy(first["entries"])
        for index in range(18):
            for suffix, role in (("sig", "agent_sig"), ("enc", "agent_enc")):
                pub = jwk.JWK.generate(kty="EC", crv="P-256").export(
                    private_key=False, as_dict=True
                )
                kid = jwk_thumbprint(pub)
                cert = {
                    "contractVersion": CONTRACT_VERSION,
                    "artifactType": "key_certificate",
                    "ownerSubject": fixture.OWNER,
                    "vaultId": fixture.VAULT,
                    "certificateId": f"synthetic_agent_{index}_{suffix}",
                    "keyId": kid,
                    "issuerKeyId": self.fixture.vault["rootKeyId"],
                    "publicJwk": pub,
                    "role": role,
                    "principalId": f"agent_{index}",
                    "connectionId": f"conn_{index}",
                    "keyEpoch": 1,
                    "notBefore": 200,
                    "expiresAt": 2000,
                    "capabilities": (
                        ["run_request", "result_write", "task_orchestrate"]
                        if role == "agent_sig"
                        else []
                    ),
                }
                entries.append({"certificate": self.fixture.sign(cert), "active": True})
        descriptions = []
        for entry in entries:
            payload = verify_jws(entry["certificate"], root, typ="fv-control+jws")
            descriptions.append(
                {
                    "certificateId": payload["certificateId"],
                    "payloadDigest": fixture.digest(payload),
                    "active": entry["active"],
                }
            )
        descriptions.sort(key=lambda row: row["certificateId"])
        entries_digest = fixture.digest(descriptions)

        checkpoint = verify_jws(first["checkpoint"], root, typ="fv-control+jws")
        previous_digest = checkpoint.get("previousDigest")
        sequence = checkpoint["registrySequence"]
        vault_version = self.request.expectedVaultVersion
        previous_digest = self.fixture.heads.read(fixture.OWNER)["registry"]["checkpointDigest"]

        bundles = [first]
        for step in range(28):
            sequence += 1
            next_cp = {
                **checkpoint,
                "registrySequence": sequence,
                "previousDigest": previous_digest,
                "entriesDigest": entries_digest,
                "issuedAt": 1001,
            }
            next_bundle = {
                "contractVersion": CONTRACT_VERSION,
                "checkpoint": self.fixture.sign(next_cp),
                "entries": copy.deepcopy(entries),
            }
            req = RegistryUpdate(
                contractVersion=CONTRACT_VERSION,
                profile=REGISTRY_UPDATE_PROFILE,
                ownerSubject=fixture.OWNER,
                vaultId=fixture.VAULT,
                operationId=f"synthetic_large_advance_{step:04d}",
                expectedVaultVersion=vault_version,
                registryBundle=next_bundle,
            )
            receipt = self.writer.update(fixture.UID, req)
            bundles.append(next_bundle)
            vault_version = receipt["vaultVersion"]
            previous_digest = receipt["registry"]["checkpointDigest"]

        self.assertGreater(len(canonical_json(bundles)), MAX_READ_BYTES)
        viewer = PrivateAuthorityViews(self.fixture.store)
        lookup_req = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PRIVATE_AUTHORITY_PROFILE,
            "consumer": "hub",
            "ownerSubject": fixture.OWNER,
            "vaultId": fixture.VAULT,
            "sourceId": None,
            "minimumRegistryEpoch": 2,
            "nonce": "synthetic_large_history_read_01",
        }
        with self.assertRaisesRegex(ContractError, "payload_too_large"):
            viewer.lookup(fixture.UID, lookup_req, now=1001)
        with self.assertRaisesRegex(ContractError, "payload_too_large"):
            viewer.owner_current(fixture.UID, lookup_req["nonce"], now=1001)

        compact_lookup = viewer.lookup(fixture.UID, lookup_req, now=1001, compact_history=True)
        self.assertEqual(
            compact_lookup["authority"]["registryHistory"]["format"], TRANSPORT_HISTORY_FORMAT
        )
        self.assertLessEqual(len(canonical_json(compact_lookup)), MAX_READ_BYTES)
        self.assertEqual(
            decode_transport_history(compact_lookup["authority"]["registryHistory"]), bundles
        )

        compact_owner = viewer.owner_current(
            fixture.UID, lookup_req["nonce"], now=1001, compact_history=True
        )
        self.assertEqual(
            compact_owner["vault"]["registryHistory"]["format"], TRANSPORT_HISTORY_FORMAT
        )
        self.assertLessEqual(len(canonical_json(compact_owner)), MAX_READ_BYTES)
        self.assertEqual(
            decode_transport_history(compact_owner["vault"]["registryHistory"]), bundles
        )

        # Oversized compact encoding still fails closed with payload_too_large.
        next_cp = {
            **checkpoint,
            "registrySequence": sequence + 1,
            "previousDigest": previous_digest,
            "entriesDigest": entries_digest,
            "issuedAt": 1001,
        }
        next_bundle = {
            "contractVersion": CONTRACT_VERSION,
            "checkpoint": self.fixture.sign(next_cp),
            "entries": copy.deepcopy(entries),
        }
        oversized_req = RegistryUpdate(
            contractVersion=CONTRACT_VERSION,
            profile=REGISTRY_UPDATE_PROFILE,
            ownerSubject=fixture.OWNER,
            vaultId=fixture.VAULT,
            operationId="synthetic_large_advance_oversized",
            expectedVaultVersion=vault_version,
            registryBundle=next_bundle,
        )
        with (
            patch(
                "app.private_resources.registry_updates.encode_transport_history",
                return_value={"oversized": "x" * (MAX_STORED_DOCUMENT_BYTES - 65_000)},
            ),
            self.assertRaisesRegex(ContractError, "payload_too_large"),
        ):
            self.writer.update(fixture.UID, oversized_req)
