"""Direct four-provider slot enrollment, dual-envelope coexistence, and ?version=2 summary."""

import json
import os
import secrets
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import test_persistent_identity_store as identities
from fastapi.testclient import TestClient
from fixtures import UID

from app.api import require_owner
from app.main import app
from app.provider_connections import ProviderConnectionService, sealed_keys_path
from app.store import SQLiteHubStore
from app.vaults import _current
from folioview_shared.encrypted.agent_credentials import AGENT_CREDENTIAL_PROFILE
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    provider_review_digest,
    provider_slot_id,
)
from folioview_shared.encrypted.sealed_agent_keys import (
    seal_server_agent_keys,
    seal_token_agent_keys,
    unseal_server_agent_keys,
)

PRIMARY = "https://synthetic-hub.example"


def _private_jwk(key) -> dict:
    exported = key.export(private_key=True, as_dict=True)
    return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}


class ProviderConnectionV2Tests(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.store = SQLiteHubStore(Path(scratch) / "v2_slots.sqlite3")
        self.fx = identities.PersistentAgentTests()
        self.fx.make_store = lambda: self.store
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.f = self.fx.f
        self.env = {
            "HUB_OAUTH_ENABLED": "1",
            "HUB_OAUTH_ISSUER": PRIMARY,
            "HUB_OAUTH_CONSENT_URL": PRIMARY + "/oauth/consent",
            "HUB_OAUTH_CLIENTS_JSON": json.dumps(
                [
                    {
                        "provider": "muse",
                        "clientId": "muse_client",
                        "redirectUris": ["https://muse.ai/oauth/callback"],
                        "tokenEndpointAuthMethod": "none",
                        "secretSha256": None,
                    }
                ]
            ),
            "HUB_PERSISTENT_TRANSPORT_ENABLED": "1",
            "HUB_PERSISTENT_MCP_ENABLED": "1",
            "HUB_PERSISTENT_PUBLICATIONS_ENABLED": "1",
            "HUB_PERSISTENT_EXECUTION_ENABLED": "1",
            "HUB_AGENT_OWNED_CREDENTIALS_ENABLED": "1",
            "HUB_PERSISTENT_RESOURCE_CONSENTS_ENABLED": "1",
            "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
        }
        self.enterContext(patch.dict(os.environ, self.env))
        self.service = ProviderConnectionService(
            self.store,
            audience=PRIMARY,
            client_ids=["muse_client"],
            clock=lambda: self.fx.now,
        )
        app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=UID)
        self.addCleanup(lambda: app.dependency_overrides.pop(require_owner, None))
        from app.provider_connection_routes import get_provider_service

        app.dependency_overrides[get_provider_service] = lambda: self.service
        self.addCleanup(lambda: app.dependency_overrides.pop(get_provider_service, None))
        self.client = self.enterContext(TestClient(app, base_url=PRIMARY))
        self.headers = {"X-FolioView-Contract": CONTRACT_VERSION}

    def enroll_packet(self, provider: str, *, with_server_keys: bool = False):
        client_id = f"direct_{provider}"
        connection_id = f"direct_conn_{provider}_01"
        sig_name = f"direct_{provider}_sig"
        enc_name = f"direct_{provider}_enc"
        agent_id = f"direct_agent_{provider}"
        self.fx.now += 1
        self.f.add_key(sig_name, "agent_sig", agent_id, connection_id)
        self.f.add_key(enc_name, "agent_enc", agent_id, connection_id)
        bundle = self.f.make_bundle(previous=self.f.registry, issued_at=self.fx.now)
        registry = self.f.verify(bundle, previous=self.f.registry, now=self.fx.now)
        version = self.store.transact(
            lambda u: _current(u, self.f.owner, self.fx.now, self.f.vault)[0]["version"]
        )
        self.fx.vaults.update_registry(
            UID,
            self.f.vault,
            {
                "contractVersion": CONTRACT_VERSION,
                "expectedVersion": version,
                "registryBundle": bundle,
            },
            f"v2_reg_update_{provider}_0001",
        )
        self.f.bundle, self.f.registry = bundle, registry

        op_id = f"direct_enroll_{provider}_operation_001"
        setup_intent_id = f"direct_setup_{provider}_00001"
        bind_payload = {
            **self.fx.payload,
            "connectionId": connection_id,
            "clientId": client_id,
            "agentId": agent_id,
            "agentSigningKeyId": self.f.kid(sig_name),
            "agentEncryptionKeyId": self.f.kid(enc_name),
            "stableOperationId": op_id,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
        }
        binding = self.f.sign(bind_payload)
        cred_approval_payload = {
            **bind_payload,
            "artifactType": "agent_credential_approve",
            "profile": AGENT_CREDENTIAL_PROFILE,
            "bindingFingerprint": signing_input_fingerprint(binding),
            "generation": 1,
            "previousCredentialFingerprint": None,
            "setupIntentId": setup_intent_id,
            "audience": PRIMARY,
            "expiresAt": self.fx.now + 3000,
        }
        cred_approval = self.f.sign(cred_approval_payload)
        cred_fp = signing_input_fingerprint(cred_approval)
        slot_id = provider_slot_id(self.f.owner, provider)
        state = self.service.state(UID, self.f.vault, provider)
        old_slot = state["slot"]
        review = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": slot_id,
            "retiredCredentials": state["retirementCandidates"],
            "tasks": [],
        }
        slot_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": slot_id,
            "artifactType": "provider_connection_update",
            "action": "activate",
            "rootKeyId": self.f.root_id,
            "expectedSlotVersion": old_slot["slotVersion"] if old_slot else 0,
            "expectedSlotGeneration": old_slot["slotGeneration"] if old_slot else 0,
            "previousCredentialFingerprint": old_slot["lastCredential"]["credentialFingerprint"]
            if old_slot
            else None,
            "candidateCredentialFingerprint": cred_fp,
            "reviewDigest": provider_review_digest(review),
            "setupIntentId": setup_intent_id,
            "deviceSigningKeyId": self.f.kid("device_sig"),
            "stableOperationId": op_id,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
        }
        packet = {
            "approval": self.f.sign(slot_payload),
            "review": review,
            "credential": {"binding": binding, "approval": cred_approval},
        }
        dek = secrets.token_bytes(32)
        if with_server_keys:
            packet["serverSealedAgentKeys"] = seal_server_agent_keys(
                {
                    "privateSchemaVersion": 1,
                    "agentSigningKeyId": self.f.kid(sig_name),
                    "agentSigningPrivateJwk": _private_jwk(self.f.keys[sig_name]),
                    "agentEncryptionKeyId": self.f.kid(enc_name),
                    "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[enc_name]),
                },
                wrapping_key=dek,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                provider=provider,
                slot_id=slot_id,
                credential_fingerprint=cred_fp,
            )
        return packet, op_id, sig_name, enc_name, cred_fp, dek

    def test_direct_enroll_four_providers_dual_envelope_and_backward_compatible_summary(self):
        # Unversioned capabilities and summary keep strictly ["muse", "chatgpt"]
        caps_v1 = self.client.get("/api/v3/provider-connections/capabilities", headers=self.headers)
        self.assertEqual(caps_v1.status_code, 200)
        self.assertEqual(caps_v1.json()["providers"], ["muse", "chatgpt"])

        caps_v2 = self.client.get(
            "/api/v3/provider-connections/capabilities?version=2", headers=self.headers
        )
        self.assertEqual(caps_v2.status_code, 200)
        self.assertEqual(caps_v2.json()["providers"], ["muse", "chatgpt", "claude", "gemini"])
        self.assertEqual(caps_v2.json()["summaryVersion"], 2)

        # Enroll Gemini directly without serverSealedAgentKeys (initial API key / trial bind)
        gem_pkt, gem_op, gem_sig, gem_enc, gem_fp, gem_dek = self.enroll_packet(
            "gemini", with_server_keys=False
        )
        res = self.client.post(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/direct-enroll",
            headers={**self.headers, "Idempotency-Key": gem_op},
            json={"contractVersion": CONTRACT_VERSION, "command": gem_pkt},
        )
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(res.json()["slot"]["provider"], "gemini")

        # Enroll Claude with direct packet
        cla_pkt, cla_op, _, _, _, _ = self.enroll_packet("claude", with_server_keys=False)
        res_c = self.client.post(
            f"/api/v3/provider-connections/{self.f.vault}/claude/direct-enroll",
            headers={**self.headers, "Idempotency-Key": cla_op},
            json={"contractVersion": CONTRACT_VERSION, "command": cla_pkt},
        )
        self.assertEqual(res_c.status_code, 201, res_c.text)

        # Unversioned summary MUST NOT crash or leak claude/gemini even after they are enrolled
        v1_sum = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/summary", headers=self.headers
        )
        self.assertEqual(v1_sum.status_code, 200, v1_sum.text)
        self.assertEqual(set(v1_sum.json()["providers"]), {"muse", "chatgpt"})
        self.assertNotIn("summaryVersion", v1_sum.json())

        # Version 2 summary projects all 4 providers, dispatchMode, and tracks
        v2_sum = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/summary?version=2", headers=self.headers
        )
        self.assertEqual(v2_sum.status_code, 200, v2_sum.text)
        v2_body = v2_sum.json()
        self.assertEqual(v2_body["summaryVersion"], 2)
        self.assertEqual(set(v2_body["providers"]), {"muse", "chatgpt", "claude", "gemini"})
        self.assertTrue(v2_body["providers"]["gemini"]["tracks"]["platformTrial"])
        self.assertFalse(v2_body["providers"]["gemini"]["tracks"]["hasServerSealedKeys"])
        self.assertEqual(v2_body["providers"]["gemini"]["dispatchMode"], "auto_wake")
        self.assertEqual(v2_body["providers"]["gemini"]["preferredRoute"], "platform_trial")

        # Upload serverSealedAgentKeys on demand & verify unseal + coexistence with token keys
        slot_id = provider_slot_id(self.f.owner, "gemini")
        server_env = seal_server_agent_keys(
            {
                "privateSchemaVersion": 1,
                "agentSigningKeyId": self.f.kid(gem_sig),
                "agentSigningPrivateJwk": _private_jwk(self.f.keys[gem_sig]),
                "agentEncryptionKeyId": self.f.kid(gem_enc),
                "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[gem_enc]),
            },
            wrapping_key=gem_dek,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            provider="gemini",
            slot_id=slot_id,
            credential_fingerprint=gem_fp,
        )
        # Simulate pre-existing tokenSealedAgentKeys on the same slot & credentialFingerprint
        token_env = seal_token_agent_keys(
            {
                "privateSchemaVersion": 1,
                "agentSigningKeyId": self.f.kid(gem_sig),
                "agentSigningPrivateJwk": _private_jwk(self.f.keys[gem_sig]),
                "agentEncryptionKeyId": self.f.kid(enc_name := gem_enc),
                "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[enc_name]),
            },
            wrapping_key=secrets.token_bytes(32),
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            connection_id=res.json()["slot"]["currentCredential"]["connectionId"],
            credential_fingerprint=gem_fp,
        )
        self.store.transact(
            lambda u: u.put(
                sealed_keys_path(self.f.owner, self.f.vault, "gemini"),
                {
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "provider": "gemini",
                    "slotId": slot_id,
                    "connectionId": res.json()["slot"]["currentCredential"]["connectionId"],
                    "credentialFingerprint": gem_fp,
                    "tokenSealedAgentKeys": token_env,
                    "serverSealedAgentKeys": None,
                },
            )
        )
        put_sk = self.client.put(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/server-sealed-keys",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "envelope": server_env},
        )
        self.assertEqual(put_sk.status_code, 200, put_sk.text)
        self.assertTrue(put_sk.json()["hasTokenSealedKeys"])
        self.assertTrue(put_sk.json()["hasServerSealedKeys"])

        saved_sk = self.store.transact(
            lambda u: u.get(sealed_keys_path(self.f.owner, self.f.vault, "gemini"))
        )
        unsealed = unseal_server_agent_keys(
            saved_sk["serverSealedAgentKeys"],
            wrapping_key=gem_dek,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            provider="gemini",
            slot_id=slot_id,
            credential_fingerprint=gem_fp,
        )
        self.assertEqual(unsealed["agentSigningKeyId"], self.f.kid(gem_sig))

        # Deleting serverSealedAgentKeys preserves tokenSealedAgentKeys cleanly
        del_sk = self.client.delete(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/server-sealed-keys",
            headers=self.headers,
        )
        self.assertEqual(del_sk.status_code, 200)
        self.assertTrue(del_sk.json()["hasTokenSealedKeys"])
        self.assertFalse(del_sk.json()["hasServerSealedKeys"])

        # Route preference rejects platform_trial for non-gemini
        bad_pref = self.client.put(
            f"/api/v3/provider-connections/{self.f.vault}/claude/route-preference",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "preferredRoute": "platform_trial"},
        )
        self.assertEqual(bad_pref.status_code, 400)

        # Wallet-safe default when BOTH mcp and apiKey are active on one slot -> "mcp"
        from app.provider_connections import api_key_path
        from app.store import document_path

        cid = res.json()["slot"]["currentCredential"]["connectionId"]
        self.store.transact(
            lambda u: (
                u.put(
                    document_path("hub_oauth_connections", self.f.owner, cid),
                    {
                        **u.get(document_path("hub_oauth_connections", self.f.owner, cid)),
                        "transportKind": "mcp_v4",
                    },
                ),
                u.put(
                    api_key_path(self.f.owner, self.f.vault, "gemini"),
                    {
                        "ownerSubject": self.f.owner,
                        "configured": True,
                        "keyHint": "••••1234",
                        "availableModels": ["gemini-4-carbon", "gemini-4-hydrogen"],
                        "defaultModelId": "gemini-4-carbon",
                        "paidTierConfirmed": True,
                    },
                ),
            )
        )
        dual_sum = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/summary?version=2", headers=self.headers
        ).json()
        self.assertTrue(dual_sum["providers"]["gemini"]["tracks"]["mcp"])
        self.assertTrue(dual_sum["providers"]["gemini"]["tracks"]["apiKey"])
        self.assertEqual(dual_sum["providers"]["gemini"]["preferredRoute"], "mcp")

        # Unsupported query parameter must still fail with 400
        self.assertEqual(
            self.client.get(
                f"/api/v3/provider-connections/{self.f.vault}/summary?version=2&owner=other",
                headers=self.headers,
            ).status_code,
            400,
        )

    def test_gemini_prefers_platform_trial_over_api_key_until_exhausted(self):
        from app.gemini_trial_executor import month_key, trial_usage_path
        from app.provider_connections import api_key_path, route_pref_path

        gem_pkt, gem_op, _, _, _, _ = self.enroll_packet("gemini", with_server_keys=False)
        res = self.client.post(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/direct-enroll",
            headers={**self.headers, "Idempotency-Key": gem_op},
            json={"contractVersion": CONTRACT_VERSION, "command": gem_pkt},
        )
        self.assertEqual(res.status_code, 201, res.text)

        self.store.transact(
            lambda u: u.put(
                api_key_path(self.f.owner, self.f.vault, "gemini"),
                {
                    "ownerSubject": self.f.owner,
                    "configured": True,
                    "keyHint": "••••9876",
                    "availableModels": ["gemini-4-carbon", "gemini-4-hydrogen"],
                    "defaultModelId": "gemini-4-carbon",
                    "paidTierConfirmed": True,
                },
            )
        )

        with patch.dict(
            os.environ,
            {
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT": "5",
                "HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT": "60",
            },
        ):
            # Both platformTrial and apiKey are exposed; free trial quota (>0) wins default route.
            summary = self.client.get(
                f"/api/v3/provider-connections/{self.f.vault}/summary?version=2",
                headers=self.headers,
            ).json()
            gem = summary["providers"]["gemini"]
            self.assertTrue(gem["tracks"]["apiKey"])
            self.assertTrue(gem["tracks"]["platformTrial"])
            self.assertEqual(gem["preferredRoute"], "platform_trial")

            # Explicit api_key preference still overrides default.
            set_api = self.client.put(
                f"/api/v3/provider-connections/{self.f.vault}/gemini/route-preference",
                headers=self.headers,
                json={"contractVersion": CONTRACT_VERSION, "preferredRoute": "api_key"},
            )
            self.assertEqual(set_api.status_code, 200)
            self.assertEqual(
                self.client.get(
                    f"/api/v3/provider-connections/{self.f.vault}/summary?version=2",
                    headers=self.headers,
                ).json()["providers"]["gemini"]["preferredRoute"],
                "api_key",
            )

            # Reset explicit preference and exhaust monthly trial quota -> falls back to api_key.
            month = month_key(self.fx.now)
            self.store.transact(
                lambda u: (
                    u.delete(route_pref_path(self.f.owner, self.f.vault, "gemini")),
                    u.put(
                        trial_usage_path(month),
                        {"month": month, "globalUsed": 5, "userUsed": {self.f.owner: 5}},
                    ),
                )
            )
            fallback = self.client.get(
                f"/api/v3/provider-connections/{self.f.vault}/summary?version=2",
                headers=self.headers,
            ).json()["providers"]["gemini"]
            self.assertTrue(fallback["tracks"]["platformTrial"])
            self.assertTrue(fallback["tracks"]["apiKey"])
            self.assertEqual(fallback["preferredRoute"], "api_key")
