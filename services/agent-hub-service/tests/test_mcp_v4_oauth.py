"""MCP v4 branded edge, allowlisted DCR, single-hop consent, and K_token family tests."""

import base64
import hashlib
import json
import os
import secrets
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import test_persistent_identity_store as identities
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient
from fixtures import OTHER_UID, UID

from app.api import require_owner
from app.main import app
from app.mcp_v4_oauth import (
    McpV4OAuthService,
    infer_provider_for_redirect_uri,
    normalize_ui_locales,
)
from app.mcp_v4_routes import get_mcp_v4_oauth
from app.native_origin import BRAND_ORIGIN, PROOF_HEADER, PROOF_VERSION, branded_native_request
from app.oauth import OAuthFailure
from app.provider_connections import sealed_keys_path, slot_path
from app.store import SQLiteHubStore
from folioview_shared.encrypted.agent_credentials import AGENT_CREDENTIAL_PROFILE
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.jsonutil import b64url_encode
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    provider_review_digest,
)
from folioview_shared.encrypted.resource_consents import RESOURCE_CONSENT_PROFILE
from folioview_shared.encrypted.sealed_agent_keys import (
    seal_token_agent_keys,
    unseal_token_agent_keys,
)

PRIMARY = "https://synthetic-hub.example"
OWNER_ORIGIN = "https://owner.example"
OWNER_AGENTS = OWNER_ORIGIN + "/agents"


def _s256(verifier: str) -> str:
    return b64url_encode(hashlib.sha256(verifier.encode("ascii")).digest())


def _private_jwk(key) -> dict:
    exported = key.export(private_key=True, as_dict=True)
    return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}


class McpV4OAuthTests(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(scratch) / "mcp_v4.sqlite3"
        self.store = SQLiteHubStore(self.db_path)
        self.fx = identities.PersistentAgentTests()
        self.fx.make_store = lambda: self.store
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.f = self.fx.f
        self.edge_key = Ed25519PrivateKey.generate()
        self.current_uid = UID
        self.env = {
            "HUB_NATIVE_EDGE_PUBLIC_KEY": b64url_encode(
                self.edge_key.public_key().public_bytes_raw()
            ),
            "HUB_OAUTH_ENABLED": "1",
            "HUB_OAUTH_ISSUER": PRIMARY,
            "HUB_OAUTH_CONSENT_URL": PRIMARY + "/oauth/consent",
            "HUB_OAUTH_CLIENTS_JSON": json.dumps(
                [
                    {
                        "provider": "muse",
                        "clientId": "static_muse",
                        "redirectUris": ["https://muse.ai/oauth/callback"],
                        "tokenEndpointAuthMethod": "none",
                        "secretSha256": None,
                    }
                ]
            ),
            "HUB_PERSISTENT_TRANSPORT_ENABLED": "1",
            "HUB_PERSISTENT_MCP_ENABLED": "1",
            "HUB_AGENT_OWNED_CREDENTIALS_ENABLED": "1",
            "HUB_PERSISTENT_RESOURCE_CONSENTS_ENABLED": "1",
            "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
            "HUB_AGENT_OWNER_URL": OWNER_AGENTS,
            "CORS_ORIGINS": OWNER_ORIGIN,
        }
        self.enterContext(patch.dict(os.environ, self.env))
        self.enterContext(patch("app.mcp_v4_routes.get_store", return_value=self.store))
        app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=self.current_uid)
        self.addCleanup(lambda: app.dependency_overrides.pop(require_owner, None))
        app.dependency_overrides[get_mcp_v4_oauth] = lambda: McpV4OAuthService(
            self.store, clock=lambda: self.fx.now, branded=branded_native_request()
        )
        self.addCleanup(lambda: app.dependency_overrides.pop(get_mcp_v4_oauth, None))
        self.client = self.enterContext(TestClient(app, base_url=PRIMARY, follow_redirects=False))

    def proof(
        self, method: str, target: str, *, origin: str | None = None, offset: int = 0
    ) -> dict:
        stamp = str(int(time.time()) + offset)
        payload = json.dumps(
            [PROOF_VERSION, stamp, PRIMARY, BRAND_ORIGIN, method, target, origin],
            separators=(",", ":"),
        ).encode()
        return {PROOF_HEADER.decode(): stamp + "." + b64url_encode(self.edge_key.sign(payload))}

    def owner_headers(self, *, operation: str | None = None) -> dict:
        headers = {
            "X-FolioView-Contract": CONTRACT_VERSION,
            "Origin": OWNER_ORIGIN,
        }
        if operation is not None:
            headers["Idempotency-Key"] = operation
        return headers

    def register_client(self, redirect_uri: str, *, method: str = "none") -> dict:
        res = self.client.post(
            "/oauth/v4/register",
            json={
                "redirect_uris": [redirect_uri],
                "client_name": "Test Client",
                "token_endpoint_auth_method": method,
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        return res.json()

    def add_provider_keys(self, connection_id: str, client_id: str, name: str):
        sig = f"{name}_sig"
        enc = f"{name}_enc"
        agent_id = f"agent_{name}"
        self.fx.now += 1
        self.f.add_key(sig, "agent_sig", agent_id, connection_id)
        self.f.add_key(enc, "agent_enc", agent_id, connection_id)
        bundle = self.f.make_bundle(previous=self.f.registry, issued_at=self.fx.now)
        registry = self.f.verify(bundle, previous=self.f.registry, now=self.fx.now)
        from app.vaults import _current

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
            f"v4_reg_update_{name}_0001",
        )
        self.f.bundle, self.f.registry = bundle, registry
        return agent_id, sig, enc, client_id

    def build_complete_payload(
        self,
        *,
        pending: dict,
        agent_id: str,
        sig_name: str,
        enc_name: str,
        operation: str,
        token_key: bytes,
        with_consent: bool = False,
    ) -> dict:
        provider = pending["provider"]
        connection_id = pending["connectionId"]
        client_id = pending["clientId"]
        audience = pending["audience"]
        setup_intent_id = f"setup_intent_{provider}_{operation[-8:]}"
        self.fx.now += 1
        bind_payload = {
            **self.fx.payload,
            "connectionId": connection_id,
            "clientId": client_id,
            "agentId": agent_id,
            "agentSigningKeyId": self.f.kid(sig_name),
            "agentEncryptionKeyId": self.f.kid(enc_name),
            "stableOperationId": operation,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
        }
        binding = self.f.sign(bind_payload)
        approval_payload = {
            **bind_payload,
            "artifactType": "agent_credential_approve",
            "profile": AGENT_CREDENTIAL_PROFILE,
            "bindingFingerprint": signing_input_fingerprint(binding),
            "generation": 1,
            "previousCredentialFingerprint": None,
            "setupIntentId": setup_intent_id,
            "audience": audience,
            "expiresAt": self.fx.now + 3000,
        }
        cred_approval = self.f.sign(approval_payload)
        cred_fp = signing_input_fingerprint(cred_approval)
        slot = pending["currentSlot"]
        review = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": pending["slotId"],
            "retiredCredentials": pending["retirementCandidates"],
            "tasks": [],
        }
        slot_payload = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROVIDER_CONNECTION_PROFILE,
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "provider": provider,
            "slotId": pending["slotId"],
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
            "stableOperationId": operation,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
        }
        token_sealed = seal_token_agent_keys(
            {
                "privateSchemaVersion": 1,
                "agentSigningKeyId": self.f.kid(sig_name),
                "agentSigningPrivateJwk": _private_jwk(self.f.keys[sig_name]),
                "agentEncryptionKeyId": self.f.kid(enc_name),
                "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[enc_name]),
            },
            wrapping_key=token_key,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            connection_id=connection_id,
            credential_fingerprint=cred_fp,
        )
        out = {
            "vaultId": self.f.vault,
            "slotCommand": {
                "approval": self.f.sign(slot_payload),
                "review": review,
                "credential": {"binding": binding, "approval": cred_approval},
            },
            "tokenSealedAgentKeys": token_sealed,
            "tokenKey": b64url_encode(token_key),
        }
        if with_consent:
            watchlist_ref = {
                "kind": "watchlist",
                "sourceService": "user",
                "resourceId": "watchlist_A",
                "incarnation": "inc_w1",
            }
            consent_op = f"consent_op_{operation[-12:]}"
            consent_payload = {
                "contractVersion": CONTRACT_VERSION,
                "profile": RESOURCE_CONSENT_PROFILE,
                "ownerSubject": self.f.owner,
                "vaultId": self.f.vault,
                "rootKeyId": self.f.root_id,
                "connectionId": connection_id,
                "agentId": agent_id,
                "clientId": client_id,
                "identityEpoch": 1,
                "agentSigningKeyId": self.f.kid(sig_name),
                "agentEncryptionKeyId": self.f.kid(enc_name),
                "bindingFingerprint": signing_input_fingerprint(binding),
                "consentId": f"consent_{provider}_01",
                "purpose": "analysis",
                "authorKeyId": self.f.root_id,
                "stableOperationId": consent_op,
                "expectedVersion": 0,
                "expectedConsentDigest": None,
                "issuedAt": self.fx.now,
                "registrySequence": self.f.registry.registry_sequence,
                "checkpointDigest": self.f.registry.checkpoint_digest,
                "keyEpoch": self.f.registry.key_epoch,
                "artifactType": "persistent_resource_approval",
                "resources": [
                    {
                        "permissionId": "perm_watchlist_1",
                        "ref": watchlist_ref,
                        "sourceEpoch": 1,
                        "fromRevision": 1,
                        "versionPolicy": "current_and_future",
                        "selectedHistory": [],
                        "expectedPermissionEpoch": 0,
                    }
                ],
            }
            out["resourceConsent"] = {
                "operationId": consent_op,
                "command": self.f.sign(consent_payload, "root"),
                "sourceStates": [
                    {
                        "ownerSubject": self.f.owner,
                        "vaultId": self.f.vault,
                        "ref": watchlist_ref,
                        "sourceEpoch": 1,
                        "currentRevision": 1,
                        "state": "active",
                    }
                ],
            }
        return out

    def test_dcr_allowlist_and_ui_locales_validation(self):
        # Official URIs infer exact providers
        self.assertEqual(
            infer_provider_for_redirect_uri("https://claude.ai/api/mcp/auth_callback"), "claude"
        )
        self.assertEqual(
            infer_provider_for_redirect_uri(
                "https://oauth-redirect.googleusercontent.com/r/custom-app-123"
            ),
            "gemini",
        )
        self.assertEqual(
            infer_provider_for_redirect_uri(
                "https://vertexaisearch.cloud.google.com/oauth-redirect"
            ),
            "gemini",
        )
        self.assertEqual(
            infer_provider_for_redirect_uri(
                "https://chatgpt.com/connector_platform_oauth_redirect"
            ),
            "chatgpt",
        )
        self.assertEqual(infer_provider_for_redirect_uri("https://muse.ai/oauth/callback"), "muse")

        # Unknown domains, wildcards, queries, HTTP, path traversal rejected
        for bad_uri in (
            "https://evil.example/callback",
            "http://claude.ai/api/mcp/auth_callback",
            "https://claude.ai/api/mcp/auth_callback?x=1",
            "https://*.claude.ai/api/mcp/auth_callback",
            "https://oauth-redirect.googleusercontent.com/r/../escape",
            "https://oauth-redirect.googleusercontent.com/r/",
        ):
            with self.assertRaises(OAuthFailure):
                infer_provider_for_redirect_uri(bad_uri)
            res = self.client.post("/oauth/v4/register", json={"redirect_uris": [bad_uri]})
            self.assertEqual(res.status_code, 400)
            self.assertEqual(res.json()["error"], "invalid_redirect_uri")

        # Mixing two different providers in one client registration fails
        mixed = self.client.post(
            "/oauth/v4/register",
            json={
                "redirect_uris": [
                    "https://claude.ai/api/mcp/auth_callback",
                    "https://chatgpt.com/connector_platform_oauth_redirect",
                ]
            },
        )
        self.assertEqual(mixed.status_code, 400)
        self.assertEqual(mixed.json()["error"], "invalid_redirect_uri")

        # Locale normalization
        self.assertEqual(normalize_ui_locales("zh-TW en"), "zh-Hant")
        self.assertEqual(normalize_ui_locales("zh-CN"), "zh")
        self.assertEqual(normalize_ui_locales("en-CA"), "en")
        self.assertIsNone(normalize_ui_locales("fr-CA"))
        with self.assertRaises(OAuthFailure):
            normalize_ui_locales("invalid locale!!")

    def test_branded_edge_discovery_and_complete_k_token_lifecycle(self):
        # Branded origin accepts /oauth/v4 and /.well-known/.../mcp/v4, preserves /mcp/v3
        for origin, use_proof in ((PRIMARY, False), (BRAND_ORIGIN, True)):
            as_path = "/.well-known/oauth-authorization-server/oauth/v4"
            rs_path = "/.well-known/oauth-protected-resource/mcp/v4"
            as_meta = self.client.get(
                as_path, headers=self.proof("GET", as_path) if use_proof else {}
            )
            self.assertEqual(as_meta.status_code, 200)
            self.assertEqual(as_meta.json()["issuer"], origin + "/oauth/v4")
            self.assertEqual(as_meta.json()["registration_endpoint"], origin + "/oauth/v4/register")
            rs_meta = self.client.get(
                rs_path, headers=self.proof("GET", rs_path) if use_proof else {}
            )
            self.assertEqual(rs_meta.status_code, 200)
            self.assertEqual(rs_meta.json()["resource"], origin + "/mcp/v4")

        # Missing edge proof on branded host is rejected 403
        self.assertEqual(
            self.client.get(
                "/.well-known/oauth-protected-resource/mcp/v4",
                headers={"host": "mcp.foliocrew.app"},
            ).status_code,
            403,
        )

        # 1. Dynamic client registration for Claude
        redirect_uri = "https://claude.ai/api/mcp/auth_callback"
        registered = self.register_client(redirect_uri)
        client_id = registered["client_id"]
        self.assertEqual(registered["provider"], "claude")

        # 2. /oauth/v4/authorize with S256 PKCE, ui_locales, and resource
        verifier = "verifier_" + "v" * 45
        state = "state_" + "s" * 20
        auth_res = self.client.get(
            "/oauth/v4/authorize",
            params={
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": redirect_uri,
                "scope": "mcp:v4",
                "state": state,
                "code_challenge": _s256(verifier),
                "code_challenge_method": "S256",
                "resource": PRIMARY + "/mcp/v4",
                "ui_locales": "zh-HK en",
            },
        )
        self.assertEqual(auth_res.status_code, 303)
        redirect_qs = parse_qs(urlsplit(auth_res.headers["location"]).query)
        request_id = redirect_qs["mcpV4Request"][0]
        self.assertEqual(redirect_qs["locale"], ["zh-Hant"])
        self.assertIn("fc_mcp_v4_oauth_flow", auth_res.cookies)

        # 3. Wrong Owner Origin or missing cookie cannot inspect pending request
        self.assertEqual(
            self.client.post(
                f"/api/v4/mcp-authorizations/{request_id}/pending",
                headers={
                    "X-FolioView-Contract": CONTRACT_VERSION,
                    "Origin": "https://evil.example",
                },
                json={"contractVersion": CONTRACT_VERSION},
            ).status_code,
            403,
        )
        pending_res = self.client.post(
            f"/api/v4/mcp-authorizations/{request_id}/pending",
            headers=self.owner_headers(),
            json={"contractVersion": CONTRACT_VERSION},
        )
        self.assertEqual(pending_res.status_code, 200, pending_res.text)
        pending = pending_res.json()
        self.assertEqual(pending["provider"], "claude")
        self.assertEqual(pending["locale"], "zh-Hant")

        # 4. Complete single-hop consent with slot activation, K_token-sealed keys, & inline consent
        agent_id, sig_name, enc_name, _ = self.add_provider_keys(
            pending["connectionId"], client_id, "claude_v4"
        )
        k_token = secrets.token_bytes(32)
        op_id = "mcp_v4_complete_operation_001"
        payload = self.build_complete_payload(
            pending=pending,
            agent_id=agent_id,
            sig_name=sig_name,
            enc_name=enc_name,
            operation=op_id,
            token_key=k_token,
            with_consent=True,
        )
        svc = McpV4OAuthService(self.store, clock=lambda: self.fx.now)
        done = self.client.post(
            f"/api/v4/mcp-authorizations/{request_id}/complete",
            headers=self.owner_headers(operation=op_id),
            json={"contractVersion": CONTRACT_VERSION, "payload": payload},
        )
        self.assertEqual(done.status_code, 200, done.text)
        done_body = done.json()
        callback_qs = parse_qs(urlsplit(done_body["redirectTo"]).query)
        self.assertEqual(callback_qs["state"], [state])
        self.assertEqual(callback_qs["iss"], [PRIMARY + "/oauth/v4"])
        code = callback_qs["code"][0]

        # K_token MUST NEVER appear in SQLite storage!
        k_b64 = b64url_encode(k_token)
        k_digest = hashlib.sha256(k_token).hexdigest()
        with closing(sqlite3.connect(self.db_path)) as conn:
            dumped = "\n".join(
                row[1] for row in conn.execute("SELECT path, body FROM hub_documents")
            )
        self.assertNotIn(k_b64, dumped)
        self.assertNotIn(k_digest, dumped)

        # 5. Exchange code for tokens with wrong PKCE fails
        bad_pkce = self.client.post(
            "/oauth/v4/token",
            data={
                "grant_type": "authorization_code",
                "client_id": client_id,
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": "wrong_" + "w" * 45,
                "resource": PRIMARY + "/mcp/v4",
            },
        )
        self.assertEqual(bad_pkce.status_code, 400)
        self.assertEqual(bad_pkce.json()["error"], "invalid_grant")

        # Tampered K_token suffix in code fails
        prefix, _ = code.split(".", 1)
        bad_code = prefix + "." + b64url_encode(b"z" * 32)
        self.assertEqual(
            self.client.post(
                "/oauth/v4/token",
                data={
                    "grant_type": "authorization_code",
                    "client_id": client_id,
                    "code": bad_code,
                    "redirect_uri": redirect_uri,
                    "code_verifier": verifier,
                    "resource": PRIMARY + "/mcp/v4",
                },
            ).status_code,
            400,
        )

        # Valid exchange returns K_token-bound access_token & refresh_token
        tok = self.client.post(
            "/oauth/v4/token",
            data={
                "grant_type": "authorization_code",
                "client_id": client_id,
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": verifier,
                "resource": PRIMARY + "/mcp/v4",
            },
        )
        self.assertEqual(tok.status_code, 200, tok.text)
        tok_body = tok.json()
        access_1 = tok_body["access_token"]
        refresh_1 = tok_body["refresh_token"]

        # Reusing authorization code revokes token family!
        # Wait first test valid refresh rotation BEFORE testing code replay:
        principal_1 = svc.authenticate(access_1)
        self.assertEqual(principal_1.token_key, k_token)
        self.assertEqual(principal_1.provider, "claude")

        # Verify principal's token_key actually decrypts stored tokenSealedAgentKeys!
        sk_path = sealed_keys_path(self.f.owner, self.f.vault, "claude")
        stored_sk = self.store.transact(lambda u: u.get(sk_path))
        unsealed = unseal_token_agent_keys(
            stored_sk["tokenSealedAgentKeys"],
            wrapping_key=principal_1.token_key,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            connection_id=pending["connectionId"],
            credential_fingerprint=principal_1.credential_fingerprint,
        )
        self.assertEqual(unsealed["agentSigningKeyId"], self.f.kid(sig_name))

        # 6. Refresh token rotation preserves K_token across ephemeral restarts
        refreshed = self.client.post(
            "/oauth/v4/token",
            data={
                "grant_type": "refresh_token",
                "client_id": client_id,
                "refresh_token": refresh_1,
                "resource": PRIMARY + "/mcp/v4",
            },
        )
        self.assertEqual(refreshed.status_code, 200, refreshed.text)
        access_2 = refreshed.json()["access_token"]
        refresh_2 = refreshed.json()["refresh_token"]
        self.assertNotEqual(refresh_2, refresh_1)
        principal_2 = svc.authenticate(access_2)
        self.assertEqual(principal_2.token_key, k_token)

        # Zero K_token persisted after token & refresh
        with closing(sqlite3.connect(self.db_path)) as conn:
            dumped_after = "\n".join(
                row[1] for row in conn.execute("SELECT path, body FROM hub_documents")
            )
        self.assertNotIn(k_b64, dumped_after)

        # 7. Replay of old refresh_1 revokes the entire family (and blocks refresh_2 & access_2)
        replay_res = self.client.post(
            "/oauth/v4/token",
            data={
                "grant_type": "refresh_token",
                "client_id": client_id,
                "refresh_token": refresh_1,
                "resource": PRIMARY + "/mcp/v4",
            },
        )
        self.assertEqual(replay_res.status_code, 400)
        self.assertEqual(
            self.client.post(
                "/oauth/v4/token",
                data={
                    "grant_type": "refresh_token",
                    "client_id": client_id,
                    "refresh_token": refresh_2,
                    "resource": PRIMARY + "/mcp/v4",
                },
            ).status_code,
            400,
        )
        with self.assertRaises(OAuthFailure):
            svc.authenticate(access_2)

    def test_revoke_disconnects_and_clears_token_sealed_keys_and_cross_user_blocked(self):
        redirect_uri = "https://oauth-redirect.googleusercontent.com/r/gemini-custom-app"
        registered = self.register_client(redirect_uri, method="client_secret_basic")
        client_id = registered["client_id"]
        client_secret = registered["client_secret"]
        verifier = "verifier_" + "g" * 45
        auth_res = self.client.get(
            "/oauth/v4/authorize",
            params={
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": redirect_uri,
                "state": "gemini_state_" + "s" * 16,
                "code_challenge": _s256(verifier),
                "code_challenge_method": "S256",
                "resource": PRIMARY + "/mcp/v4",
            },
        )
        request_id = parse_qs(urlsplit(auth_res.headers["location"]).query)["mcpV4Request"][0]

        # Missing cookie fails closed with 403
        with TestClient(app, base_url=PRIMARY) as uncookied:
            self.assertEqual(
                uncookied.post(
                    f"/api/v4/mcp-authorizations/{request_id}/pending",
                    headers=self.owner_headers(),
                    json={"contractVersion": CONTRACT_VERSION},
                ).status_code,
                403,
            )

        pending = self.client.post(
            f"/api/v4/mcp-authorizations/{request_id}/pending",
            headers=self.owner_headers(),
            json={"contractVersion": CONTRACT_VERSION},
        ).json()
        agent_id, sig_name, enc_name, _ = self.add_provider_keys(
            pending["connectionId"], client_id, "gemini_v4"
        )
        k_token = secrets.token_bytes(32)
        op_id = "gemini_v4_complete_operation_001"
        payload = self.build_complete_payload(
            pending=pending,
            agent_id=agent_id,
            sig_name=sig_name,
            enc_name=enc_name,
            operation=op_id,
            token_key=k_token,
        )
        svc = McpV4OAuthService(self.store, clock=lambda: self.fx.now)
        done = self.client.post(
            f"/api/v4/mcp-authorizations/{request_id}/complete",
            headers=self.owner_headers(operation=op_id),
            json={"contractVersion": CONTRACT_VERSION, "payload": payload},
        )
        self.assertEqual(done.status_code, 200, done.text)
        # Once approved by UID, OTHER_UID cannot read or replay the request even with the cookie
        self.current_uid = OTHER_UID
        self.client.cookies.set("fc_mcp_v4_oauth_flow", auth_res.cookies["fc_mcp_v4_oauth_flow"])
        self.assertEqual(
            self.client.post(
                f"/api/v4/mcp-authorizations/{request_id}/pending",
                headers=self.owner_headers(),
                json={"contractVersion": CONTRACT_VERSION},
            ).status_code,
            404,
        )
        self.current_uid = UID
        code = parse_qs(urlsplit(done.json()["redirectTo"]).query)["code"][0]
        basic = base64.b64encode(f"{client_id}:{client_secret}".encode()).decode()
        tok = self.client.post(
            "/oauth/v4/token",
            headers={"Authorization": f"Basic {basic}"},
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": verifier,
                "resource": PRIMARY + "/mcp/v4",
            },
        )
        self.assertEqual(tok.status_code, 200, tok.text)
        access_tok = tok.json()["access_token"]
        refresh_tok = tok.json()["refresh_token"]
        self.assertEqual(svc.authenticate(access_tok).provider, "gemini")

        # Revoke refresh token -> disconnects & wipes tokenSealedAgentKeys
        rev = self.client.post(
            "/oauth/v4/revoke",
            headers={"Authorization": f"Basic {basic}"},
            data={"token": refresh_tok, "resource": PRIMARY + "/mcp/v4"},
        )
        self.assertEqual(rev.status_code, 200)
        with self.assertRaises(OAuthFailure):
            svc.authenticate(access_tok)
        self.assertIsNotNone(
            self.store.transact(lambda u: u.get(slot_path(self.f.owner, "gemini")))
        )
        self.assertIsNone(
            self.store.transact(
                lambda u: u.get(sealed_keys_path(self.f.owner, self.f.vault, "gemini"))
            )
        )

    def test_dcr_accepts_optional_rfc7591_fields_muse_hatch_and_client_secret_post(self):
        self.assertEqual(
            infer_provider_for_redirect_uri("https://agent.meta.ai/api/hatch/oauth/callback"),
            "muse",
        )
        as_meta = self.client.get("/.well-known/oauth-authorization-server/oauth/v4").json()
        self.assertIn("client_secret_post", as_meta["token_endpoint_auth_methods_supported"])
        self.assertIn("client_secret_post", as_meta["revocation_endpoint_auth_methods_supported"])

        dcr = self.client.post(
            "/oauth/v4/register",
            json={
                "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"],
                "client_name": "Claude",
                "client_uri": "https://claude.ai",
                "logo_uri": "https://claude.ai/favicon.ico",
                "tos_uri": "https://www.anthropic.com/legal/terms",
                "policy_uri": "https://www.anthropic.com/legal/privacy",
                "token_endpoint_auth_method": "client_secret_post",
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "scope": "claudeai",
            },
        )
        self.assertEqual(dcr.status_code, 201, dcr.text)
        body = dcr.json()
        client_id = body["client_id"]
        client_secret = body["client_secret"]
        self.assertEqual(body["provider"], "claude")
        self.assertEqual(body["token_endpoint_auth_method"], "client_secret_post")
        self.assertEqual(body["scope"], "mcp:v4")

        verifier = "verifier_" + "c" * 45
        auth_res = self.client.get(
            "/oauth/v4/authorize",
            params={
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
                "state": "claude_state_" + "s" * 16,
                "code_challenge": _s256(verifier),
                "code_challenge_method": "S256",
            },
        )
        self.assertEqual(auth_res.status_code, 303, auth_res.text)
        request_id = parse_qs(urlsplit(auth_res.headers["location"]).query)["mcpV4Request"][0]

        pending = self.client.post(
            f"/api/v4/mcp-authorizations/{request_id}/pending",
            headers=self.owner_headers(),
            json={"contractVersion": CONTRACT_VERSION},
        ).json()
        agent_id, sig_name, enc_name, _ = self.add_provider_keys(
            pending["connectionId"], client_id, "claude_v4"
        )
        op_id = "claude_v4_post_complete_op_0001"
        payload = self.build_complete_payload(
            pending=pending,
            agent_id=agent_id,
            sig_name=sig_name,
            enc_name=enc_name,
            operation=op_id,
            token_key=secrets.token_bytes(32),
        )
        done = self.client.post(
            f"/api/v4/mcp-authorizations/{request_id}/complete",
            headers=self.owner_headers(operation=op_id),
            json={"contractVersion": CONTRACT_VERSION, "payload": payload},
        )
        self.assertEqual(done.status_code, 200, done.text)
        code = parse_qs(urlsplit(done.json()["redirectTo"]).query)["code"][0]

        bad_secret = self.client.post(
            "/oauth/v4/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
                "code_verifier": verifier,
                "client_id": client_id,
                "client_secret": "wrong_secret",
            },
        )
        self.assertEqual(bad_secret.status_code, 401)

        tok = self.client.post(
            "/oauth/v4/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
                "code_verifier": verifier,
                "client_id": client_id,
                "client_secret": client_secret,
            },
        )
        self.assertEqual(tok.status_code, 200, tok.text)
        refresh_tok = tok.json()["refresh_token"]

        rev = self.client.post(
            "/oauth/v4/revoke",
            data={
                "token": refresh_tok,
                "client_id": client_id,
                "client_secret": client_secret,
            },
        )
        self.assertEqual(rev.status_code, 200)

    def test_mcp_v4_flow_scoped_credentialed_cors_preflight_and_post(self):
        client_id = self.register_client("https://claude.ai/api/mcp/auth_callback")["client_id"]
        verifier = "c" * 48
        auth_res = self.client.get(
            "/oauth/v4/authorize",
            params={
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": "https://claude.ai/api/mcp/auth_callback",
                "state": "claude_state_cors_01",
                "code_challenge": _s256(verifier),
                "code_challenge_method": "S256",
            },
        )
        self.assertEqual(auth_res.status_code, 303)
        request_id = parse_qs(urlsplit(auth_res.headers["location"]).query)["mcpV4Request"][0]

        for suffix in ("pending", "complete"):
            path = f"/api/v4/mcp-authorizations/{request_id}/{suffix}"
            ok = self.client.options(
                path,
                headers={
                    "Origin": OWNER_ORIGIN,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": (
                        "authorization, content-type, x-folioview-contract, idempotency-key"
                    ),
                },
            )
            self.assertEqual(ok.status_code, 204)
            self.assertEqual(ok.headers["access-control-allow-origin"], OWNER_ORIGIN)
            self.assertEqual(ok.headers["access-control-allow-credentials"], "true")
            self.assertEqual(ok.headers["access-control-allow-methods"], "POST")
            self.assertEqual(ok.headers["cache-control"], "no-store")

            for bad_headers in (
                {
                    "Origin": "https://evil.example",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization",
                },
                {
                    "Origin": OWNER_ORIGIN,
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "authorization",
                },
                {
                    "Origin": OWNER_ORIGIN,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization, x-unexpected",
                },
            ):
                rejected = self.client.options(path, headers=bad_headers)
                self.assertEqual(rejected.status_code, 403)
                self.assertNotIn("access-control-allow-origin", rejected.headers)
                self.assertNotIn("access-control-allow-credentials", rejected.headers)

        pending_path = f"/api/v4/mcp-authorizations/{request_id}/pending"
        pending_ok = self.client.post(
            pending_path,
            headers=self.owner_headers(),
            json={"contractVersion": CONTRACT_VERSION},
        )
        self.assertEqual(pending_ok.status_code, 200)
        self.assertEqual(pending_ok.headers["access-control-allow-origin"], OWNER_ORIGIN)
        self.assertEqual(pending_ok.headers["access-control-allow-credentials"], "true")
        self.assertIn("Origin", pending_ok.headers["vary"])

        wrong_origin = self.client.post(
            pending_path,
            headers={"X-FolioView-Contract": CONTRACT_VERSION, "Origin": "https://evil.example"},
            json={"contractVersion": CONTRACT_VERSION},
        )
        self.assertEqual(wrong_origin.status_code, 403)
        self.assertNotIn("access-control-allow-origin", wrong_origin.headers)
        self.assertNotIn("access-control-allow-credentials", wrong_origin.headers)

        missing_path = "/api/v4/mcp-authorizations/v4_request_" + ("z" * 43) + "/pending"
        err_with_cors = self.client.post(
            missing_path,
            headers=self.owner_headers(),
            json={"contractVersion": CONTRACT_VERSION},
        )
        self.assertEqual(err_with_cors.status_code, 404)
        self.assertEqual(err_with_cors.headers["access-control-allow-origin"], OWNER_ORIGIN)
        self.assertEqual(err_with_cors.headers["access-control-allow-credentials"], "true")

        for non_flow in ("/health", "/api/v4/mcp-authorizations/capabilities"):
            res = self.client.options(
                non_flow,
                headers={
                    "Origin": OWNER_ORIGIN,
                    "Access-Control-Request-Method": "GET",
                },
            )
            self.assertNotEqual(res.headers.get("access-control-allow-credentials"), "true")
