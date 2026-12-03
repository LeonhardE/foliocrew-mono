"""Tests for four-provider Cloud KMS BYOK vault, SSRF pinning, model discovery, and auto-wipe."""

import json
import os
import secrets
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import test_persistent_identity_store as identities
from fastapi.testclient import TestClient
from fixtures import UID

from app.api import require_owner
from app.byok_credentials import (
    PROVIDER_API_HOSTS,
    ByokCipher,
    ByokCredentialService,
    PinnedHTTPSConnection,
    pinned_json_request,
    reconcile_server_sealed_keys,
)
from app.byok_routes import get_byok_credentials
from app.main import app
from app.provider_connection_routes import get_provider_service
from app.provider_connections import (
    ProviderConnectionService,
    api_key_path,
    route_pref_path,
    sealed_keys_path,
)
from app.store import SQLiteHubStore, document_path
from app.tasks import TaskService
from app.vaults import _current
from folioview_shared.encrypted.agent_credentials import AGENT_CREDENTIAL_PROFILE
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    provider_review_digest,
    provider_slot_id,
)
from folioview_shared.encrypted.sealed_agent_keys import (
    seal_server_agent_keys,
    seal_token_agent_keys,
)

PRIMARY = "https://synthetic-hub.example"


def _private_jwk(key) -> dict:
    exported = key.export(private_key=True, as_dict=True)
    return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}


class ByokCredentialsTests(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(scratch) / "byok.sqlite3"
        self.store = SQLiteHubStore(self.db_path)
        self.fx = identities.PersistentAgentTests()
        self.fx.make_store = lambda: self.store
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.f = self.fx.f
        self.catalogue = SimpleNamespace(
            read=lambda uid: {
                "groups": [
                    {
                        "items": [
                            {
                                "ref": self.f.resource,
                                "state": "active",
                                "sourceEpoch": 1,
                                "revision": 1,
                            }
                        ]
                    }
                ]
            }
        )
        self.tasks = TaskService(self.store, self.catalogue, clock=lambda: self.fx.now)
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
            "HUB_TASK_CENTER_ENABLED": "1",
            "HUB_BYOK_DISPATCH_ENABLED": "1",
        }
        self.enterContext(patch.dict(os.environ, self.env))
        self.requests = []
        self.gemini_paid_tier = False
        self.provider_service = ProviderConnectionService(
            self.store,
            audience=PRIMARY,
            client_ids=["muse_client"],
            clock=lambda: self.fx.now,
        )
        self.byok_service = ByokCredentialService(
            self.store, clock=lambda: self.fx.now, transport=self._mock_transport
        )
        app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=UID)
        app.dependency_overrides[get_provider_service] = lambda: self.provider_service
        app.dependency_overrides[get_byok_credentials] = lambda: self.byok_service
        self.addCleanup(lambda: app.dependency_overrides.pop(require_owner, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_provider_service, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(get_byok_credentials, None))
        self.client = self.enterContext(TestClient(app, base_url=PRIMARY))
        self.headers = {"X-FolioView-Contract": CONTRACT_VERSION}

    def _mock_transport(self, host, method, path, headers, body_bytes, timeout):
        self.requests.append((host, method, path, headers))
        if host == PROVIDER_API_HOSTS["gemini"]:
            if headers.get("x-goog-api-key") == "invalid_gemini_key_value":
                return 401, {"error": {"message": "API key not valid"}}
            if method == "GET" and path == "/v1beta/models":
                return 200, {
                    "models": [
                        {
                            "name": "models/text-embedding-004",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                        {
                            "name": "models/gemini-4-hydrogen",
                            "displayName": "Gemini 4 Hydrogen",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/gemini-4-carbon",
                            "displayName": "Gemini 4 Carbon",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/gemini-4-neon",
                            "displayName": "Gemini 4 Neon",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                    ]
                }
            if method == "POST" and "gemini-4-carbon:generateContent" in path:
                if self.gemini_paid_tier:
                    return 200, {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
                return 429, {"error": {"message": "Quota exceeded: free_tier limit: 0"}}
        if host == PROVIDER_API_HOSTS["claude"] and method == "GET" and path == "/v1/models":
            return 200, {
                "data": [
                    {"id": "claude-haiku-5-5", "display_name": "Claude Haiku 5.5"},
                    {"id": "claude-opus-5-5", "display_name": "Claude Opus 5.5"},
                    {"id": "claude-sonnet-5-5", "display_name": "Claude Sonnet 5.5"},
                ]
            }
        if host == PROVIDER_API_HOSTS["chatgpt"] and method == "GET" and path == "/v1/models":
            return 200, {
                "data": [
                    {"id": "text-embedding-3-large"},
                    {"id": "gpt-6.2-sol"},
                    {"id": "gpt-6.2-astra"},
                ]
            }
        if host == PROVIDER_API_HOSTS["muse"] and method == "GET" and path == "/v1/models":
            return 200, {
                "data": [
                    {"id": "Muse Ember", "display_name": "Muse Ember"},
                    {"id": "Muse Spark", "display_name": "Muse Spark"},
                ]
            }
        return 404, {}

    def enroll_slot(
        self,
        provider: str,
        *,
        with_server_keys: bool = False,
        with_token_keys: bool = False,
    ) -> dict:
        client_id = f"direct_{provider}"
        connection_id = f"direct_conn_{provider}_01"
        sig_name = f"byok_{provider}_sig"
        enc_name = f"byok_{provider}_enc"
        agent_id = f"agent_{provider}_01"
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
            f"byok_registry_update_{provider}_{self.fx.now:08d}",
        )
        self.f.bundle, self.f.registry = bundle, registry

        op_id = f"byok_enroll_op_{provider}_{self.fx.now:08d}"
        setup_intent_id = f"byok_setup_id_{provider}_{self.fx.now:08d}"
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
        cred_payload = {
            **bind_payload,
            "artifactType": "agent_credential_approve",
            "profile": AGENT_CREDENTIAL_PROFILE,
            "bindingFingerprint": signing_input_fingerprint(binding),
            "generation": 1,
            "previousCredentialFingerprint": None,
            "setupIntentId": setup_intent_id,
            "audience": PRIMARY,
            "expiresAt": self.fx.now + 2000,
        }
        cred_approval = self.f.sign(cred_payload, "device_sig")
        cred_fp = signing_input_fingerprint(cred_approval)
        state = self.provider_service.state(UID, self.f.vault, provider)
        review = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": provider_slot_id(self.f.owner, provider),
            "retiredCredentials": state["retirementCandidates"],
            "tasks": [],
        }
        slot = state["slot"]
        approval_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": review["slotId"],
            "artifactType": "provider_connection_update",
            "action": "activate",
            "rootKeyId": self.f.root_id,
            "expectedSlotVersion": slot["slotVersion"] if slot else 0,
            "expectedSlotGeneration": slot["slotGeneration"] if slot else 0,
            "previousCredentialFingerprint": slot["lastCredential"]["credentialFingerprint"]
            if slot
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
        cmd = {
            "approval": self.f.sign(approval_payload),
            "review": review,
            "credential": {"binding": binding, "approval": cred_approval},
        }
        if with_server_keys:
            dek = secrets.token_bytes(32)
            cmd["serverSealedAgentKeys"] = seal_server_agent_keys(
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
                slot_id=review["slotId"],
                credential_fingerprint=cred_fp,
            )
        self.provider_service.enroll_direct_provider_slot(UID, self.f.vault, provider, cmd, op_id)
        if with_token_keys:
            k_token = secrets.token_bytes(32)
            tok_env = seal_token_agent_keys(
                {
                    "privateSchemaVersion": 1,
                    "agentSigningKeyId": self.f.kid(sig_name),
                    "agentSigningPrivateJwk": _private_jwk(self.f.keys[sig_name]),
                    "agentEncryptionKeyId": self.f.kid(enc_name),
                    "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[enc_name]),
                },
                wrapping_key=k_token,
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                connection_id=connection_id,
                credential_fingerprint=cred_fp,
            )

            def add_tok(unit):
                path = sealed_keys_path(self.f.owner, self.f.vault, provider)
                row = unit.get(path) or {
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "provider": provider,
                    "slotId": review["slotId"],
                    "connectionId": connection_id,
                    "credentialFingerprint": cred_fp,
                    "serverSealedAgentKeys": None,
                }
                unit.put(path, {**row, "tokenSealedAgentKeys": tok_env})

            self.store.transact(add_tok)
        return {"connectionId": connection_id, "slotId": review["slotId"], "credFp": cred_fp}

    def test_kms_aad_binding_production_gate_and_ssrf_host_pinning(self):
        # 1. Production mode refuses BYOK writes when HUB_BYOK_KMS_KEY_NAME is unset
        cipher = ByokCipher()
        aad = cipher.api_key_aad(
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            provider="gemini",
            slot_id=provider_slot_id(self.f.owner, "gemini"),
            key_version=1,
        )
        with patch.dict(os.environ, {"HUB_BYOK_REQUIRE_KMS": "1", "HUB_BYOK_KMS_KEY_NAME": ""}):
            with self.assertRaises(ContractError) as ctx:
                cipher.seal_secret("synthetic_gemini_secret_1234", aad_bytes=aad)
            self.assertEqual(ctx.exception.code, "authorization_unavailable")

        # 2. Sealed DEK refuses cross-provider or tampered AAD
        sealed = cipher.seal_secret("synthetic_gemini_secret_1234", aad_bytes=aad)
        wrong_aad = cipher.api_key_aad(
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            provider="claude",
            slot_id=provider_slot_id(self.f.owner, "claude"),
            key_version=1,
        )
        with self.assertRaises(ContractError) as ctx2:
            with cipher.unseal_secret(sealed, aad_bytes=wrong_aad):
                pass
        self.assertEqual(ctx2.exception.code, "decryption_failed")

        # 3. SSRF protection blocks unpinned hosts, non-root paths, and private/link-local IPs
        with self.assertRaises(ContractError):
            pinned_json_request("evil.internal.example", "GET", "/v1/models", {})
        with self.assertRaises(ContractError):
            pinned_json_request("api.openai.com", "GET", "https://evil.com/v1/models", {})
        for blocked_ip in ("169.254.169.254", "127.0.0.1"):
            with patch(
                "socket.getaddrinfo",
                return_value=[(2, 1, 6, "", (blocked_ip, 443))],
            ):
                with self.assertRaises(ContractError) as ip_ctx:
                    PinnedHTTPSConnection("api.openai.com").connect()
                self.assertEqual(ip_ctx.exception.code, "recipient_binding_mismatch")

        # 4. Cloud KMS envelope encryption wrap/unwrap + CRC32C path
        import google_crc32c
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        test_kek = os.urandom(32)
        kms_name = (
            "projects/test-proj/locations/northamerica-northeast1/keyRings/hub/cryptoKeys/byok"
        )

        class FakeKMSClient:
            def encrypt(self, *, request, timeout, retry):
                iv = b"0123456789ab"
                ct = iv + AESGCM(test_kek).encrypt(
                    iv, request["plaintext"], request["additional_authenticated_data"]
                )
                return SimpleNamespace(
                    ciphertext=ct,
                    ciphertext_crc32c=google_crc32c.value(ct),
                    verified_plaintext_crc32c=True,
                    verified_additional_authenticated_data_crc32c=True,
                )

            def decrypt(self, *, request, timeout, retry):
                raw = request["ciphertext"]
                pt = AESGCM(test_kek).decrypt(
                    raw[:12], raw[12:], request["additional_authenticated_data"]
                )
                return SimpleNamespace(
                    plaintext=pt,
                    plaintext_crc32c=google_crc32c.value(pt),
                )

        kms_cipher = ByokCipher(kms_client=FakeKMSClient())
        with patch.dict(os.environ, {"HUB_BYOK_KMS_KEY_NAME": kms_name}):
            kms_env = kms_cipher.seal_secret("synthetic_kms_secret_0001", aad_bytes=aad)
            self.assertEqual(kms_env["encryptionScheme"], "gcp_kms_aes256gcm_v1")
            with kms_cipher.unseal_secret(kms_env, aad_bytes=aad) as raw_back:
                self.assertEqual(raw_back.decode("utf-8"), "synthetic_kms_secret_0001")

    def test_four_provider_bind_write_only_gemini_probe_and_physical_erasure(self):
        for prov in ("gemini", "claude", "chatgpt", "muse"):
            self.enroll_slot(
                prov, with_server_keys=(prov == "claude"), with_token_keys=(prov == "claude")
            )

        # Caller-supplied baseUrl must be rejected cleanly by closed schema
        bad_url = self.client.put(
            f"/api/v3/provider-connections/{self.f.vault}/chatgpt/byok",
            headers=self.headers,
            json={
                "contractVersion": CONTRACT_VERSION,
                "apiKey": "synthetic_openai_key_0001",
                "baseUrl": "https://attacker.example/v1",
            },
        )
        self.assertEqual(bad_url.status_code, 400)

        # Gemini Free Tier key binding prioritizes models & marks carbon/neon as paid_tier_required
        gem_secret = "synthetic_gemini_free_secret_9876"
        res_gem = self.client.put(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/byok",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "apiKey": gem_secret},
        )
        self.assertEqual(res_gem.status_code, 200, res_gem.text)
        gem_data = res_gem.json()
        self.assertEqual(gem_data["keyHint"], "••••9876")
        self.assertEqual(gem_data["defaultModelId"], "gemini-4-hydrogen")
        self.assertFalse(gem_data["paidTierConfirmed"])
        statuses = {m["modelId"]: m["status"] for m in gem_data["availableModels"]}
        self.assertEqual(statuses["gemini-4-carbon"], "paid_tier_required")
        self.assertEqual(statuses["gemini-4-hydrogen"], "available")
        self.assertNotIn("text-embedding-004", statuses)

        # Selecting paid_tier_required model fails with closed 402 paid_tier_required
        bad_default = self.client.patch(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/byok/default-model",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "modelId": "gemini-4-carbon"},
        )
        self.assertEqual(bad_default.status_code, 402)
        self.assertEqual(bad_default.json()["error"]["code"], "paid_tier_required")

        # Upgrade Gemini key to Paid Tier -> refresh-models unlocks carbon
        self.gemini_paid_tier = True
        refreshed = self.client.post(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/byok/refresh-models",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION},
        )
        self.assertEqual(refreshed.status_code, 200, refreshed.text)
        self.assertTrue(refreshed.json()["paidTierConfirmed"])
        set_carbon = self.client.patch(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/byok/default-model",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "modelId": "gemini-4-carbon"},
        )
        self.assertEqual(set_carbon.status_code, 200)
        self.assertEqual(set_carbon.json()["defaultModelId"], "gemini-4-carbon")

        # Bind Claude (dual MCP+API preserves wallet-safe "mcp" default), ChatGPT, and Muse
        for prov, secret, expected_top in (
            ("claude", "synthetic_claude_key_abcd", "claude-opus-5-5"),
            ("chatgpt", "synthetic_openai_key_efgh", "gpt-6.2-astra"),
            ("muse", "synthetic_muse_key_ijkl", "Muse Spark"),
        ):
            r = self.client.put(
                f"/api/v3/provider-connections/{self.f.vault}/{prov}/byok",
                headers=self.headers,
                json={"contractVersion": CONTRACT_VERSION, "apiKey": secret},
            )
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.json()["defaultModelId"], expected_top)

        # Verify wallet-safe "mcp" preferredRoute persisted for dual-track Claude
        claude_pref = self.store.transact(
            lambda u: u.get(route_pref_path(self.f.owner, self.f.vault, "claude"))
        )
        self.assertEqual(claude_pref["preferredRoute"], "mcp")

        # Verify GET returns only masked keyHint and NEVER stores/leaks plaintext secret in SQLite
        get_gem = self.client.get(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/byok",
            headers=self.headers,
        )
        self.assertEqual(get_gem.status_code, 200)
        self.assertNotIn(gem_secret, get_gem.text)
        with closing(sqlite3.connect(self.db_path)) as conn:
            dumped = "\n".join(row[0] for row in conn.execute("SELECT body FROM hub_documents"))
        self.assertNotIn(gem_secret, dumped)
        self.assertNotIn("synthetic_claude_key_abcd", dumped)

        # Invalid Gemini key emits closed 401 api_key_invalid without echoing secret
        bad_bind = self.client.put(
            f"/api/v3/provider-connections/{self.f.vault}/gemini/byok",
            headers=self.headers,
            json={"contractVersion": CONTRACT_VERSION, "apiKey": "invalid_gemini_key_value"},
        )
        self.assertEqual(bad_bind.status_code, 401)
        self.assertEqual(bad_bind.json()["error"]["code"], "api_key_invalid")
        self.assertNotIn("invalid_gemini_key_value", bad_bind.text)

        # Delete Claude API key: physically deletes api_key doc AND serverSealedAgentKeys
        # while preserving tokenSealedAgentKeys for /mcp/v4!
        deleted = self.client.delete(
            f"/api/v3/provider-connections/{self.f.vault}/claude/byok",
            headers=self.headers,
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertFalse(deleted.json()["configured"])

        def check_deleted(unit):
            self.assertIsNone(unit.get(api_key_path(self.f.owner, self.f.vault, "claude")))
            sk = unit.get(sealed_keys_path(self.f.owner, self.f.vault, "claude"))
            self.assertIsNotNone(sk["tokenSealedAgentKeys"])
            self.assertIsNone(sk["serverSealedAgentKeys"])

        self.store.transact(check_deleted)

    def test_reconcile_server_sealed_keys_auto_wipes_when_no_scheduled_byok_remains(self):
        info = self.enroll_slot("openai" if False else "chatgpt", with_server_keys=True)
        task_id = "task_sched_byok_wipe"
        self.store.transact(
            lambda u: u.put(
                document_path("hub_center_tasks", self.f.owner, self.f.vault, task_id),
                {
                    "definition": {
                        "ownerSubject": self.f.owner,
                        "vaultId": self.f.vault,
                        "taskId": task_id,
                        "taskVersion": 1,
                        "executionEpoch": 1,
                        "ruleVersion": 1,
                        "lifecycleEpoch": 1,
                        "definitionVersion": 1,
                        "status": "active",
                        "schedule": None,
                        "deletedAt": None,
                        "purgeAfter": None,
                    },
                    "control": {},
                    "assignmentIds": [],
                    "legacyHead": None,
                },
            )
        )
        wiped = self.store.transact(
            lambda u: reconcile_server_sealed_keys(u, self.f.owner, self.f.vault, "chatgpt")
        )
        self.assertTrue(wiped)
        sk = self.store.transact(
            lambda u: u.get(sealed_keys_path(self.f.owner, self.f.vault, "chatgpt"))
        )
        self.assertIsNone(sk)
        self.assertIsNotNone(info)
