"""End-to-end tests for compact 8-tool /mcp/v4 Streamable HTTP server and orchestration."""

import hashlib
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import asynccontextmanager, closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx2
import test_persistent_identity_store as identities
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fixtures import UID
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

from app.api import require_owner
from app.byok_credentials import ByokCipher
from app.catalogue import failure as catalogue_failure
from app.catalogue import item as catalogue_item
from app.manual_intents import ManualOwnerService, intent_path
from app.mcp_v4_oauth import McpV4OAuthService
from app.mcp_v4_orchestration import McpV4Service, _workspace_resources
from app.mcp_v4_routes import get_mcp_v4_oauth
from app.mcp_v4_routes import owner_router as mcp_v4_owner_router
from app.mcp_v4_routes import router as mcp_v4_router
from app.mcp_v4_server import install_mcp_v4, serialized_tool_catalog
from app.persistent_agents import stored_identity
from app.persistent_results import PersistentOwnerResultService
from app.provider_connections import api_key_path, sealed_keys_path, stored_slot
from app.resource_consents import ResourceConsentService
from app.store import SQLiteHubStore, document_path, private_resource_writer_fence_path
from app.task_center_routes import get_owner_center
from app.task_center_routes import owner_router as task_center_owner_router
from app.user_vault_authority import CurrentUserVault
from app.vaults import _current
from folioview_shared.encrypted.agent_credentials import AGENT_CREDENTIAL_PROFILE
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.jsonutil import b64url_decode, b64url_encode, canonical_json
from folioview_shared.encrypted.persistent_content import (
    BINDING_FIELDS,
    CONTENT_PROFILE,
    digest,
    open_persistent_content,
    seal_persistent_content,
)
from folioview_shared.encrypted.private_resources import PrivateRegistryCursor
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    provider_review_digest,
)
from folioview_shared.encrypted.resource_consents import RESOURCE_CONSENT_PROFILE
from folioview_shared.encrypted.sealed_agent_keys import (
    seal_server_agent_keys,
    seal_token_agent_keys,
)
from folioview_shared.encrypted.task_center import TASK_CENTER_PROFILE, assignment_id

PRIMARY = "https://synthetic-hub.example"
OWNER_ORIGIN = "https://owner.example"
OWNER_AGENTS = OWNER_ORIGIN + "/agents"


def _s256(verifier: str) -> str:
    return b64url_encode(hashlib.sha256(verifier.encode("ascii")).digest())


def _private_jwk(key) -> dict:
    exported = key.export(private_key=True, as_dict=True)
    return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}


class McpV4ServerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(scratch) / "mcp_v4_server.sqlite3"
        self.store = SQLiteHubStore(self.db_path)
        self.fx = identities.PersistentAgentTests()
        self.fx.make_store = lambda: self.store
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.f = self.fx.f
        created_holdings = self.fx.vaults.create_source(
            UID,
            self.f.vault,
            "holdings_A",
            self.f.control("holdings_A", "create_holdings_source_0001"),
            "create_holdings_source_0001",
            self.f.kid("device_sig"),
        )
        self.holdings_ref = created_holdings["source"]["resourceRef"]
        self.watchlist_ref = {
            "kind": "watchlist",
            "sourceService": "user",
            "resourceId": "watchlist_A",
            "incarnation": "inc_w1",
        }

        self.catalogue = SimpleNamespace(
            read=lambda uid: {
                "groups": [
                    {
                        "items": [
                            {
                                "ref": self.holdings_ref,
                                "state": "active",
                                "sourceEpoch": 1,
                                "revision": 2,
                            },
                            {
                                "ref": self.watchlist_ref,
                                "state": "active",
                                "sourceEpoch": 1,
                                "revision": 2,
                            },
                        ]
                    }
                ]
            }
        )

        self.env = {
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
            "HUB_PERSISTENT_PUBLICATIONS_ENABLED": "1",
            "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
            "HUB_TASK_CENTER_ENABLED": "1",
            "HUB_AGENT_OWNER_URL": OWNER_AGENTS,
            "CORS_ORIGINS": OWNER_ORIGIN,
        }
        self.enterContext(patch.dict(os.environ, self.env))
        self.enterContext(patch("app.mcp_v4_routes.get_store", return_value=self.store))
        self.enterContext(
            patch(
                "mcp.server.auth.middleware.bearer_auth.time",
                SimpleNamespace(time=lambda: self.fx.now),
            )
        )

        self.oauth = McpV4OAuthService(self.store, clock=lambda: self.fx.now)
        self.mcp_app = FastAPI()
        self.mcp_app.include_router(mcp_v4_router)
        self.mcp_app.include_router(mcp_v4_owner_router)
        self.mcp_app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=UID)
        self.mcp_app.dependency_overrides[get_mcp_v4_oauth] = lambda: self.oauth
        self.boundary = install_mcp_v4(
            self.mcp_app,
            factory=lambda: self.oauth,
            catalogue_factory=lambda: self.catalogue,
        )

    def _add_v4_keys(self, connection_id: str, client_id: str, name: str, *, orchestrate: bool):
        sig = f"{name}_sig"
        enc = f"{name}_enc"
        agent_id = f"agent_{name}"
        self.fx.now += 1
        sig_cert = self.f.add_key(sig, "agent_sig", agent_id, connection_id)
        if orchestrate:
            sig_cert["capabilities"] = ["run_request", "result_write", "task_orchestrate"]
        self.f.add_key(enc, "agent_enc", agent_id, connection_id)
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
            f"v4_srv_reg_{name}_{self.fx.now}",
        )
        self.f.bundle, self.f.registry = bundle, registry
        return agent_id, sig, enc

    def connect_provider(
        self,
        redirect_uri: str,
        name: str,
        *,
        orchestrate: bool = True,
        consent_refs: list | None = None,
        before_complete=None,
    ) -> dict:
        with TestClient(self.mcp_app, base_url=PRIMARY, follow_redirects=False) as http:
            reg = http.post(
                "/oauth/v4/register",
                json={
                    "redirect_uris": [redirect_uri],
                    "client_name": f"Client {name}",
                    "token_endpoint_auth_method": "none",
                },
            )
            self.assertEqual(reg.status_code, 201, reg.text)
            client_id = reg.json()["client_id"]
            verifier = f"verifier_{name}_" + "v" * 40
            auth = http.get(
                "/oauth/v4/authorize",
                params={
                    "response_type": "code",
                    "client_id": client_id,
                    "redirect_uri": redirect_uri,
                    "state": f"state_{name}_" + "s" * 12,
                    "code_challenge": _s256(verifier),
                    "code_challenge_method": "S256",
                    "resource": PRIMARY + "/mcp/v4",
                },
            )
            self.assertEqual(auth.status_code, 303, auth.text)
            request_id = parse_qs(urlsplit(auth.headers["location"]).query)["mcpV4Request"][0]
            headers = {
                "X-FolioView-Contract": CONTRACT_VERSION,
                "Origin": OWNER_ORIGIN,
            }
            pend = http.post(
                f"/api/v4/mcp-authorizations/{request_id}/pending",
                headers=headers,
                json={"contractVersion": CONTRACT_VERSION},
            )
            self.assertEqual(pend.status_code, 200, pend.text)
            pending = pend.json()
            agent_id, sig_name, enc_name = self._add_v4_keys(
                pending["connectionId"], client_id, name, orchestrate=orchestrate
            )
            if before_complete is not None:
                before_complete()
            self.fx.now += 1
            op_id = f"op_complete_{name}_{self.fx.now:08d}"
            setup_id = f"setup_intent_{name}_{self.fx.now:08d}"
            k_token = hashlib.sha256(f"k_token_{name}_{self.fx.now}".encode()).digest()

            bind_payload = {
                **self.fx.payload,
                "connectionId": pending["connectionId"],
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
                "setupIntentId": setup_id,
                "audience": PRIMARY,
                "expiresAt": self.fx.now + 3000,
            }
            cred_approval = self.f.sign(cred_payload, "device_sig")
            cred_fp = signing_input_fingerprint(cred_approval)
            slot = pending["currentSlot"]
            review = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROVIDER_CONNECTION_PROFILE,
                "ownerSubject": self.f.owner,
                "vaultId": self.f.vault,
                "provider": pending["provider"],
                "slotId": pending["slotId"],
                "retiredCredentials": pending["retirementCandidates"],
                "tasks": [],
            }
            slot_payload = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROVIDER_CONNECTION_PROFILE,
                "ownerSubject": self.f.owner,
                "vaultId": self.f.vault,
                "provider": pending["provider"],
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
                "setupIntentId": setup_id,
                "deviceSigningKeyId": self.f.kid("device_sig"),
                "stableOperationId": op_id,
                "registrySequence": self.f.registry.registry_sequence,
                "checkpointDigest": self.f.registry.checkpoint_digest,
                "keyEpoch": self.f.registry.key_epoch,
                "issuedAt": self.fx.now,
            }
            sealed_tok = seal_token_agent_keys(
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
                connection_id=pending["connectionId"],
                credential_fingerprint=cred_fp,
            )
            payload = {
                "vaultId": self.f.vault,
                "slotCommand": {
                    "approval": self.f.sign(slot_payload),
                    "review": review,
                    "credential": {"binding": binding, "approval": cred_approval},
                },
                "tokenSealedAgentKeys": sealed_tok,
                "tokenKey": b64url_encode(k_token),
            }
            if consent_refs is not None:
                consent_op = f"consent_operation_{op_id[-12:]}"
                consent_payload = {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": RESOURCE_CONSENT_PROFILE,
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "rootKeyId": self.f.root_id,
                    "connectionId": pending["connectionId"],
                    "agentId": agent_id,
                    "clientId": client_id,
                    "identityEpoch": 1,
                    "agentSigningKeyId": self.f.kid(sig_name),
                    "agentEncryptionKeyId": self.f.kid(enc_name),
                    "bindingFingerprint": signing_input_fingerprint(binding),
                    "consentId": f"consent_{name}_01",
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
                            "permissionId": f"perm_{ref['kind']}_{name}",
                            "ref": ref,
                            "sourceEpoch": 1,
                            "fromRevision": 2,
                            "versionPolicy": "current_and_future",
                            "selectedHistory": [],
                            "expectedPermissionEpoch": 0,
                        }
                        for ref in consent_refs
                    ],
                }
                payload["resourceConsent"] = {
                    "operationId": consent_op,
                    "command": self.f.sign(consent_payload, "root"),
                    "sourceStates": [
                        {
                            "ownerSubject": self.f.owner,
                            "vaultId": self.f.vault,
                            "ref": ref,
                            "sourceEpoch": 1,
                            "currentRevision": 2,
                            "state": "active",
                        }
                        for ref in consent_refs
                    ],
                }

            done = http.post(
                f"/api/v4/mcp-authorizations/{request_id}/complete",
                headers={**headers, "Idempotency-Key": op_id},
                json={"contractVersion": CONTRACT_VERSION, "payload": payload},
            )
            self.assertEqual(done.status_code, 200, done.text)
            code = parse_qs(urlsplit(done.json()["redirectTo"]).query)["code"][0]
            tok = http.post(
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
            return {
                **tok.json(),
                "connectionId": pending["connectionId"],
                "provider": pending["provider"],
                "agentId": agent_id,
                "clientId": client_id,
                "sigName": sig_name,
                "encName": enc_name,
                "kToken": k_token,
                "name": name,
            }

    def publish_resource_for_connection(self, info: dict, ref: dict, data: dict) -> None:
        cid = info["connectionId"]
        self.fx.now += 1
        op_id = f"res_pub_{cid}_{ref['kind']}_{self.fx.now:08d}"
        obj_id = ref["resourceId"]
        recipients = sorted(
            [
                {"keyId": self.f.kid(info["encName"]), "role": "agent_enc"},
                {"keyId": self.f.kid("recovery_enc"), "role": "recovery_enc"},
            ],
            key=lambda r: r["keyId"],
        )
        obj_type = "holdings_snapshot" if ref["kind"] == "holdings" else "watchlist_evidence"
        ident = self.store.transact(
            lambda u: stored_identity(u, self.f.owner, self.f.vault, cid)["identity"]
        )
        ctx = {
            "contractVersion": CONTRACT_VERSION,
            "profile": CONTENT_PROFILE,
            **{k: ident[k] for k in BINDING_FIELDS},
            "objectType": obj_type,
            "purpose": "analysis",
            "objectId": obj_id,
            "revision": 2,
            "expectedRevision": 1,
            "ref": ref,
            "sourceEpoch": 1,
            "sourceRevision": 2,
            "permissionId": f"perm_{ref['kind']}_{info['name']}",
            "permissionEpoch": 1,
            "ownerEnvelopeFingerprint": "3" * 64,
            "recipients": recipients,
            "registrySequence": self.f.registry.registry_sequence,
            "checkpointDigest": self.f.registry.checkpoint_digest,
            "keyEpoch": self.f.registry.key_epoch,
            "issuedAt": self.fx.now,
            "stableOperationId": op_id,
        }
        payload = {
            "privateSchemaVersion": 1,
            "profile": CONTENT_PROFILE,
            "objectId": obj_id,
            "objectType": obj_type,
            "revision": 2,
            "payload": {
                "state": "ready",
                "coverage": {"state": "complete", "issues": []},
                "sourceAsOf": None,
                "fetchedAt": "2026-12-03T10:00:00Z",
                "freshness": "unknown",
                "data": data if ref["kind"] != "holdings" else {**data, "snapshotId": obj_id},
            },
        }
        carrier = seal_persistent_content(
            payload,
            {
                self.f.kid(info["encName"]): self.f.certificates[info["encName"]]["publicJwk"],
                self.f.kid("recovery_enc"): self.f.certificates["recovery_enc"]["publicJwk"],
            },
            context=ctx,
            signing_private_key=self.f.root,
        )
        fp = signing_input_fingerprint(carrier["proof"])

        def write_pub(unit):
            unit.put(
                document_path("hub_persistent_publications", self.f.owner, self.f.vault, op_id),
                {
                    "context": ctx,
                    "carrierJson": canonical_json(carrier).decode(),
                    "fingerprint": fp,
                    "receipt": {
                        "contractVersion": CONTRACT_VERSION,
                        "profile": CONTENT_PROFILE,
                        "publicationId": op_id,
                        "fingerprint": fp,
                        "context": ctx,
                    },
                },
            )
            unit.put(
                document_path(
                    "hub_persistent_source_publications",
                    self.f.owner,
                    self.f.vault,
                    cid,
                    digest(ref),
                ),
                {"publicationId": op_id, "fingerprint": fp},
            )

        self.store.transact(write_pub)

    @asynccontextmanager
    async def mcp_client(self, access_token: str):
        async with self.mcp_app.router.lifespan_context(self.mcp_app):
            async with httpx2.AsyncClient(
                transport=httpx2.ASGITransport(app=self.mcp_app),
                headers={"Authorization": f"Bearer {access_token}"},
            ) as http:
                async with Client(
                    streamable_http_client(PRIMARY + "/mcp/v4", http_client=http)
                ) as client:
                    yield client

    async def test_schema_budget_401_challenge_and_full_execution_orchestration_flow(self):
        # 1. Verify strict < 1,200 token schema budget across serialized 8-tool catalog
        catalog_bytes = len(json.dumps(serialized_tool_catalog(), separators=(",", ":")))
        self.assertLess(catalog_bytes / 4.0, 1200)
        self.assertEqual(len(serialized_tool_catalog()), 8)

        # 2. Unauthenticated /mcp/v4 returns 401 pointing at /mcp/v4 protected resource metadata
        async with self.mcp_app.router.lifespan_context(self.mcp_app):
            async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.mcp_app)) as anon:
                unauth = await anon.post(PRIMARY + "/mcp/v4", json={})
        self.assertEqual(unauth.status_code, 401)
        self.assertIn(
            f'resource_metadata="{PRIMARY}/.well-known/oauth-protected-resource/mcp/v4"',
            unauth.headers["www-authenticate"],
        )

        # 3. Connect Claude (holdings+watchlist), Gemini (watchlist only), Muse (no orchestrate)
        claude = self.connect_provider(
            "https://claude.ai/api/mcp/auth_callback",
            "claude_main",
            orchestrate=True,
            consent_refs=[self.holdings_ref, self.watchlist_ref],
        )
        self.connect_provider(
            "https://oauth-redirect.googleusercontent.com/r/gemini-app",
            "gemini_main",
            orchestrate=True,
            consent_refs=[self.watchlist_ref],
        )
        muse = self.connect_provider(
            "https://muse.ai/oauth/callback",
            "muse_main",
            orchestrate=False,
            consent_refs=[self.watchlist_ref],
        )

        self.publish_resource_for_connection(
            claude,
            self.holdings_ref,
            {"kind": "holdings", "accounts": [], "excludedAssets": []},
        )
        self.publish_resource_for_connection(
            claude,
            self.watchlist_ref,
            {
                "kind": "watchlist",
                "items": [
                    {
                        "symbol": "AAPL",
                        "name": "Apple",
                        "instrumentType": "stock",
                        "currency": "USD",
                        "addedAt": "2026-12-03T10:00:00Z",
                    }
                ],
            },
        )

        # 4. Muse without task_orchestrate cannot call orchestration tools
        async with self.mcp_client(muse["access_token"]) as client:
            tools = await client.list_tools()
            self.assertEqual(
                [t.name for t in tools.tools],
                [
                    "list_due_runs",
                    "begin_task_run",
                    "read_task_inputs",
                    "submit_task_report",
                    "get_workspace_context",
                    "list_tasks",
                    "save_task",
                    "trigger_task_run",
                ],
            )
            denied_ctx = await client.call_tool("get_workspace_context", {})
            self.assertTrue(denied_ctx.is_error)
            self.assertEqual(denied_ctx.content[0].text, "insufficient_scope")

        # 5. Claude orchestrates: inspect context, hit consent fence on Gemini holdings,
        # save task, trigger across Claude + Muse, run full 4-tool execution loop!
        bindings = [
            {"ref": self.holdings_ref, "sourceEpoch": 1},
            {"ref": self.watchlist_ref, "sourceEpoch": 1},
        ]
        async with self.mcp_client(claude["access_token"]) as client:
            ctx_res = await client.call_tool("get_workspace_context", {})
            self.assertFalse(ctx_res.is_error, ctx_res.content[0].text)
            self.assertEqual(
                set(ctx_res.structured_content["providers"]),
                {"muse", "chatgpt", "claude", "gemini"},
            )

            # purge must be rejected cleanly
            purge_res = await client.call_tool(
                "save_task", {"taskId": "task_bad", "action": "purge"}
            )
            self.assertTrue(purge_res.is_error)

            # save_task with Claude (consented) and Gemini (missing holdings consent)
            save_res = await client.call_tool(
                "save_task",
                {
                    "taskId": "task_orch_holdings_01",
                    "name": "Portfolio Risk Audit",
                    "instructions": "Analyze holdings and watchlist exposure.",
                    "template": "brief",
                    "resourceBindings": bindings,
                    "executors": [
                        {"provider": "claude"},
                        {"provider": "gemini"},
                    ],
                },
            )
            self.assertFalse(save_res.is_error, save_res.content[0].text)
            saved = save_res.structured_content
            self.assertEqual(saved["status"], "needs_owner_consent")
            self.assertEqual(saved["assignedProviders"], ["claude"])
            self.assertEqual(len(saved["blockedProviders"]), 1)
            self.assertEqual(saved["blockedProviders"][0]["provider"], "gemini")
            self.assertIn("/tasks#task/task_orch_holdings_01", saved["approvalUrl"])

            listed = await client.call_tool("list_tasks", {})
            self.assertEqual(len(listed.structured_content["tasks"]), 1)
            self.assertEqual(listed.structured_content["tasks"][0]["name"], "Portfolio Risk Audit")
            self.assertEqual(
                listed.structured_content["tasks"][0]["pendingConsentAssignments"], ["gemini"]
            )

            # Create watchlist-only task for Claude (dual MCP+API) and Muse (MCP only)
            def add_claude_api_key(unit):
                unit.put(
                    api_key_path(self.f.owner, self.f.vault, "claude"),
                    {
                        "ownerSubject": self.f.owner,
                        "keyCiphertext": "encrypted_stub",
                        "keyHint": "••••1234",
                        "availableModels": ["claude-opus-5-5", "claude-sonnet-5-5"],
                        "defaultModelId": "claude-sonnet-5-5",
                    },
                )

            self.store.transact(add_claude_api_key)

            save2 = await client.call_tool(
                "save_task",
                {
                    "taskId": "task_watch_multi_01",
                    "name": "Watchlist Multi Agent",
                    "instructions": "Summarize AAPL news.",
                    "template": "custom",
                    "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                    "executors": [{"provider": "claude"}, {"provider": "muse"}],
                },
            )
            self.assertFalse(save2.is_error, save2.content[0].text)
            self.assertEqual(save2.structured_content["status"], "saved")

            # trigger_task_run: Claude defaults to mcp; Muse reports waiting_pickup
            trig = await client.call_tool("trigger_task_run", {"taskId": "task_watch_multi_01"})
            self.assertFalse(trig.is_error, trig.content[0].text)
            trig_data = trig.structured_content
            self.assertEqual(trig_data["status"], "triggered")
            by_prov = {p["provider"]: p for p in trig_data["providers"]}
            self.assertEqual(by_prov["claude"]["executionRoute"], "mcp")
            self.assertEqual(by_prov["muse"]["dispatchMode"], "conversational_pickup")
            self.assertEqual(by_prov["muse"]["wakeStatus"], "waiting_pickup")

            # Concurrency fence blocks duplicate trigger while active
            dup_trig = await client.call_tool("trigger_task_run", {"taskId": "task_watch_multi_01"})
            self.assertTrue(dup_trig.is_error)
            self.assertEqual(dup_trig.content[0].text, "version_conflict")

            # Full execution loop: list_due_runs -> begin -> read_task_inputs -> submit
            due = await client.call_tool("list_due_runs", {})
            self.assertFalse(due.is_error, due.content[0].text)
            self.assertEqual(len(due.structured_content["dueRuns"]), 1)
            run_item = due.structured_content["dueRuns"][0]
            self.assertEqual(run_item["taskId"], "task_watch_multi_01")

            begun = await client.call_tool(
                "begin_task_run",
                {
                    "taskId": run_item["taskId"],
                    "triggerId": run_item["triggerId"],
                    "kind": run_item["kind"],
                },
            )
            self.assertFalse(begun.is_error, begun.content[0].text)
            run_id = begun.structured_content["runId"]

            # Idempotent begin retry
            begun_retry = await client.call_tool(
                "begin_task_run",
                {
                    "taskId": run_item["taskId"],
                    "triggerId": run_item["triggerId"],
                    "kind": run_item["kind"],
                },
            )
            self.assertFalse(begun_retry.is_error)
            self.assertEqual(begun_retry.structured_content["runId"], run_id)

            inputs = await client.call_tool("read_task_inputs", {"runId": run_id})
            self.assertFalse(inputs.is_error, inputs.content[0].text)
            in_data = inputs.structured_content
            self.assertEqual(in_data["task"]["name"], "Watchlist Multi Agent")
            self.assertEqual(in_data["inputs"][0]["data"]["items"][0]["symbol"], "AAPL")

            # Unsafe Markdown / HTML is rejected before encryption
            bad_submit = await client.call_tool(
                "submit_task_report",
                {
                    "runId": run_id,
                    "title": "Unsafe",
                    "markdown": "<script>alert(1)</script> [bad](javascript:alert(1))",
                },
            )
            self.assertTrue(bad_submit.is_error)
            self.assertIn(
                bad_submit.content[0].text, {"malformed_request", "private_schema_invalid"}
            )

            # Clean Markdown submits & encrypts in RAM to Owner keys
            good_md = "## AAPL Summary\nAAPL looks steady per [filing](https://sec.example/aapl)."
            submitted = await client.call_tool(
                "submit_task_report",
                {
                    "runId": run_id,
                    "title": "AAPL Summary",
                    "markdown": good_md,
                    "citations": [{"title": "SEC", "url": "https://sec.example/aapl"}],
                    "limitations": ["Public snapshot only."],
                },
            )
            self.assertFalse(submitted.is_error, submitted.content[0].text)
            result_id = submitted.structured_content["resultId"]

            # Idempotent identical retry returns same resultId
            sub_retry = await client.call_tool(
                "submit_task_report",
                {
                    "runId": run_id,
                    "title": "AAPL Summary",
                    "markdown": good_md,
                    "citations": [{"title": "SEC", "url": "https://sec.example/aapl"}],
                    "limitations": ["Public snapshot only."],
                },
            )
            self.assertFalse(sub_retry.is_error)
            self.assertEqual(sub_retry.structured_content["resultId"], result_id)

            # Owner can decrypt report using device_enc private key
            owner_results = PersistentOwnerResultService(self.store, clock=lambda: self.fx.now)
            fetched = owner_results.owner_get(UID, self.f.vault, result_id)
            decrypted = open_persistent_content(
                fetched["envelope"]["jwe"],
                self.f.keys["device_enc"],
                context=json.loads(
                    b64url_decode(fetched["envelope"]["jwe"]["aad"]).decode("utf-8")
                ),
            )
            self.assertEqual(decrypted["payload"]["title"], "AAPL Summary")
            self.assertIn(
                "https://sec.example/aapl", decrypted["payload"]["sections"][0]["markdown"]
            )

            # Verify save_task trash moves task to 30-day trash
            trashed = await client.call_tool(
                "save_task", {"taskId": "task_orch_holdings_01", "action": "trash"}
            )
            self.assertFalse(trashed.is_error, trashed.content[0].text)
            self.assertEqual(trashed.structured_content["status"], "trashed")

            # Verify per-run routeOverrides/modelOverrides & sliding-window rate limit (6/10m)
            save_api = await client.call_tool(
                "save_task",
                {
                    "taskId": "task_api_override_01",
                    "name": "API Override Task",
                    "instructions": "Analyze AAPL catalyst.",
                    "template": "brief",
                    "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                    "executors": [{"provider": "claude"}],
                },
            )
            self.assertFalse(save_api.is_error, save_api.content[0].text)
            trig_api = await client.call_tool(
                "trigger_task_run",
                {
                    "taskId": "task_api_override_01",
                    "routeOverrides": {"claude": "api_key"},
                    "modelOverrides": {"claude": "claude-opus-5-5"},
                },
            )
            self.assertFalse(trig_api.is_error, trig_api.content[0].text)
            api_prov = trig_api.structured_content["providers"][0]
            self.assertEqual(api_prov["executionRoute"], "api_key")
            self.assertEqual(api_prov["modelId"], "claude-opus-5-5")
            self.assertEqual(api_prov["dispatchMode"], "auto_wake")
            self.assertEqual(api_prov["wakeStatus"], "dispatched")

            # API-routed run must NOT be exposed to MCP pull loop
            due_after_api = await client.call_tool("list_due_runs", {})
            self.assertFalse(due_after_api.is_error, due_after_api.content[0].text)
            self.assertFalse(
                any(
                    r["taskId"] == "task_api_override_01"
                    for r in due_after_api.structured_content["dueRuns"]
                )
            )

            # Invalid routeOverride is rejected
            bad_route = await client.call_tool(
                "trigger_task_run",
                {
                    "taskId": "task_watch_multi_01",
                    "routeOverrides": {"claude": "bogus_route"},
                },
            )
            self.assertTrue(bad_route.is_error)
            self.assertEqual(bad_route.content[0].text, "malformed_request")

            # Sliding-window rate limit: 6 triggers/10min per task -> 7th fails
            save_rate = await client.call_tool(
                "save_task",
                {
                    "taskId": "task_rate_limit_01",
                    "name": "Rate Limit Task",
                    "instructions": "Check rate limit.",
                    "template": "brief",
                    "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                    "executors": [{"provider": "claude"}],
                },
            )
            self.assertFalse(save_rate.is_error, save_rate.content[0].text)
            for idx in range(6):
                tr = await client.call_tool("trigger_task_run", {"taskId": "task_rate_limit_01"})
                self.assertFalse(tr.is_error, tr.content[0].text)
                b_res = await client.call_tool(
                    "begin_task_run",
                    {
                        "taskId": "task_rate_limit_01",
                        "triggerId": tr.structured_content["requestId"],
                        "kind": "manual",
                    },
                )
                self.assertFalse(b_res.is_error, b_res.content[0].text)
                s_res = await client.call_tool(
                    "submit_task_report",
                    {
                        "runId": b_res.structured_content["runId"],
                        "title": f"Rate Run {idx}",
                        "markdown": f"Clean rate check {idx}.",
                    },
                )
                self.assertFalse(s_res.is_error, s_res.content[0].text)
            tr_7 = await client.call_tool("trigger_task_run", {"taskId": "task_rate_limit_01"})
            self.assertTrue(tr_7.is_error)
            self.assertEqual(tr_7.content[0].text, "version_conflict")

        # Confirm zero K_token persisted anywhere in SQLite
        k_b64 = b64url_encode(claude["kToken"])
        with closing(sqlite3.connect(self.db_path)) as conn:
            dumped = "\n".join(
                row[1] for row in conn.execute("SELECT path, body FROM hub_documents")
            )
        self.assertNotIn(k_b64, dumped)

    def test_workspace_resources_and_transferred_user_authority_context(self):
        retired_ref = {
            "kind": "holdings",
            "sourceService": "portfolio",
            "resourceId": "holdings_retired",
            "incarnation": "inc_retired",
        }
        self.assertEqual(
            _workspace_resources(
                {
                    "sources": [
                        {"resourceRef": self.holdings_ref, "sourceEpoch": 3},
                        {
                            "state": "active",
                            "binding": {"ref": self.watchlist_ref, "sourceEpoch": 2},
                        },
                        {"state": "erased", "binding": {"ref": retired_ref, "sourceEpoch": 1}},
                    ]
                }
            ),
            [
                {"ref": self.holdings_ref, "kind": "holdings", "sourceEpoch": 3},
                {"ref": self.watchlist_ref, "kind": "watchlist", "sourceEpoch": 2},
            ],
        )

        marker = {
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "state": "transferred",
            "writerEpoch": 2,
            "transitionFingerprint": "d" * 64,
        }

        def activate_transferred_authority():
            vault_row, registry = self.store.transact(
                lambda u: _current(u, self.f.owner, self.fx.now, self.f.vault)
            )
            self.store.transact(
                lambda u: u.put(private_resource_writer_fence_path(self.f.owner), marker)
            )
            transferred_authority = {
                **vault_row,
                "sources": [
                    {"state": "active", "binding": {"ref": self.holdings_ref, "sourceEpoch": 4}},
                    {"state": "erased", "binding": {"ref": retired_ref, "sourceEpoch": 1}},
                ],
            }
            proof = CurrentUserVault(
                transferred_authority,
                PrivateRegistryCursor(registry, 2),
                marker,
                self.fx.now + 60,
            )

            class TransferredUserVaults:
                owner = self.f.owner

                def read(vault_self, uid, vault, **kwargs):
                    return proof

            self.oauth.user_vaults = TransferredUserVaults()

        claude = self.connect_provider(
            "https://claude.ai/api/mcp/auth_callback",
            "claude_transferred",
            orchestrate=True,
            consent_refs=[self.watchlist_ref],
            before_complete=activate_transferred_authority,
        )
        svc = McpV4Service(self.oauth, catalogue_factory=lambda: self.catalogue)
        ctx = svc.get_workspace_context(claude["access_token"])
        self.assertEqual(ctx["vaultId"], self.f.vault)
        self.assertEqual(ctx["callingProvider"], "claude")
        self.assertEqual(
            ctx["resources"],
            [{"ref": self.holdings_ref, "kind": "holdings", "sourceEpoch": 4}],
        )

    async def test_owner_orchestrated_tasks_read_approve_assignment_and_execute(self):
        claude = self.connect_provider(
            "https://claude.ai/api/mcp/auth_callback",
            "claude_orch_owner",
            orchestrate=True,
            consent_refs=None,
        )
        task_id = "task_agent_watch_01"
        async with self.mcp_client(claude["access_token"]) as client:
            save_res = await client.call_tool(
                "save_task",
                {
                    "taskId": task_id,
                    "name": "Agent Watchlist Check",
                    "instructions": "Summarize AAPL watchlist trends.",
                    "template": "brief",
                    "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                    "executors": [{"provider": "claude"}],
                },
            )
            self.assertFalse(save_res.is_error, save_res.content[0].text)
            saved = save_res.structured_content
            self.assertEqual(saved["status"], "needs_owner_consent")
            self.assertEqual(saved["assignedProviders"], [])

        owner_app = FastAPI()
        owner_app.include_router(task_center_owner_router)
        owner_app.dependency_overrides[require_owner] = lambda: SimpleNamespace(uid=UID)
        owner_app.dependency_overrides[get_owner_center] = lambda: ManualOwnerService(
            self.store, clock=lambda: self.fx.now
        )
        headers = {"X-FolioView-Contract": CONTRACT_VERSION}
        with patch.dict(
            os.environ,
            {
                "HUB_TASK_CENTER_ENABLED": "1",
                "HUB_PERSISTENT_EXECUTION_ENABLED": "1",
                "HUB_PERSISTENT_RESULTS_ENABLED": "1",
                "HUB_PERSISTENT_PUBLICATIONS_ENABLED": "1",
                "HUB_PROVIDER_CONNECTION_SLOTS_ENABLED": "1",
                "HUB_AGENT_OWNED_ALLOWED_OWNER_SUBJECTS_JSON": json.dumps([self.f.owner]),
            },
        ):
            with TestClient(owner_app, base_url=OWNER_ORIGIN) as owner_http:
                listed = owner_http.get(
                    f"/api/v3/task-center/{self.f.vault}/orchestrated-tasks",
                    headers=headers,
                )
                self.assertEqual(listed.status_code, 200, listed.text)
                items = listed.json()["items"]
                self.assertEqual(len(items), 1)
                item = items[0]
                self.assertEqual(item["taskId"], task_id)
                self.assertFalse(item["ownerTaskExists"])
                self.assertIn("claude", item["pendingConsentAssignments"])

                detail = owner_http.get(
                    f"/api/v3/task-center/{self.f.vault}/tasks/{task_id}",
                    headers=headers,
                )
                self.assertEqual(detail.status_code, 200, detail.text)
                self.assertEqual(detail.json()["taskId"], task_id)
                self.assertEqual(detail.json()["assignments"], [])

                # Owner grants watchlist ResourceConsent, publishes watchlist, and sets assignment.
                self.fx.now += 1
                ident = self.store.transact(
                    lambda u: stored_identity(
                        u, self.f.owner, self.f.vault, claude["connectionId"]
                    )["identity"]
                )
                consent_op = f"consent_orch_operation_{self.fx.now:08d}"
                binding_fp = ident["bindingFingerprint"]
                consent_payload = {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": RESOURCE_CONSENT_PROFILE,
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "rootKeyId": self.f.root_id,
                    "connectionId": claude["connectionId"],
                    "agentId": ident["agentId"],
                    "clientId": ident["clientId"],
                    "identityEpoch": ident["identityEpoch"],
                    "agentSigningKeyId": ident["agentSigningKeyId"],
                    "agentEncryptionKeyId": ident["agentEncryptionKeyId"],
                    "bindingFingerprint": binding_fp,
                    "consentId": "consent_orch_watch_01",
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
                            "permissionId": "perm_watchlist_claude_orch_owner",
                            "ref": self.watchlist_ref,
                            "sourceEpoch": 1,
                            "fromRevision": 2,
                            "versionPolicy": "current_and_future",
                            "selectedHistory": [],
                            "expectedPermissionEpoch": 0,
                        }
                    ],
                }
                ResourceConsentService(
                    self.store, self.catalogue, clock=lambda: self.fx.now
                ).command(
                    UID,
                    self.f.vault,
                    claude["connectionId"],
                    self.f.sign(consent_payload, "root"),
                    consent_op,
                )
                self.publish_resource_for_connection(
                    claude,
                    self.watchlist_ref,
                    {
                        "kind": "watchlist",
                        "items": [
                            {
                                "symbol": "AAPL",
                                "name": "Apple",
                                "instrumentType": "stock",
                                "currency": "USD",
                                "addedAt": "2026-12-03T10:00:00Z",
                            }
                        ],
                    },
                )
                ctx_res = owner_http.get(
                    f"/api/v3/task-center/{self.f.vault}/tasks/{task_id}",
                    headers=headers,
                )
                defn = ctx_res.json()["rules"]["definition"]
                from app.provider_connections import stored_slot

                slot = self.store.transact(
                    lambda u: stored_slot(u, self.f.owner, self.f.vault, "claude")
                )["slot"]
                assign_op = f"assign_orch_operation_{self.fx.now:08d}"
                aid = assignment_id(self.f.owner, self.f.vault, task_id, slot["slotId"])
                assign_payload = {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": TASK_CENTER_PROFILE,
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "taskId": task_id,
                    "taskVersion": defn["taskVersion"],
                    "executionEpoch": defn["executionEpoch"],
                    "artifactType": "task_center_control",
                    "action": "set_assignment",
                    "rootKeyId": self.f.root_id,
                    "deviceSigningKeyId": self.f.kid("device_sig"),
                    "registrySequence": self.f.registry.registry_sequence,
                    "checkpointDigest": self.f.registry.checkpoint_digest,
                    "keyEpoch": self.f.registry.key_epoch,
                    "issuedAt": self.fx.now,
                    "stableOperationId": assign_op,
                    "expectedDefinitionVersion": defn["definitionVersion"],
                    "expectedAssignmentVersion": 0,
                    "assignmentId": aid,
                    "schedule": None,
                    "assignment": {
                        "slotId": slot["slotId"],
                        "provider": "claude",
                        "slotGeneration": slot["slotGeneration"],
                        "credential": slot["currentCredential"],
                        "agentId": ident["agentId"],
                        "authorityFingerprint": item["envelopeFingerprint"],
                    },
                    "intent": None,
                }
                assigned_resp = owner_http.post(
                    f"/api/v3/task-center/{self.f.vault}/tasks/{task_id}/commands",
                    headers={**headers, "Idempotency-Key": assign_op},
                    json={
                        "contractVersion": CONTRACT_VERSION,
                        "command": self.f.sign(assign_payload),
                    },
                )
                self.assertEqual(assigned_resp.status_code, 201, assigned_resp.text)

                after_list = owner_http.get(
                    f"/api/v3/task-center/{self.f.vault}/orchestrated-tasks",
                    headers=headers,
                )
                self.assertEqual(after_list.status_code, 200)
                self.assertEqual(after_list.json()["items"][0]["pendingConsentAssignments"], {})

                async with self.mcp_client(claude["access_token"]) as client:
                    trig = await client.call_tool("trigger_task_run", {"taskId": task_id})
                    self.assertFalse(trig.is_error, trig.content[0].text)
                    due = await client.call_tool("list_due_runs", {})
                    self.assertFalse(due.is_error, due.content[0].text)
                    due_item = next(
                        r for r in due.structured_content["dueRuns"] if r["taskId"] == task_id
                    )
                    begun = await client.call_tool(
                        "begin_task_run",
                        {
                            "taskId": task_id,
                            "triggerId": due_item["triggerId"],
                            "kind": "manual",
                        },
                    )
                    self.assertFalse(begun.is_error, begun.content[0].text)
                    inputs = await client.call_tool(
                        "read_task_inputs", {"runId": begun.structured_content["runId"]}
                    )
                    self.assertFalse(inputs.is_error, inputs.content[0].text)
                    self.assertEqual(
                        inputs.structured_content["task"]["name"], "Agent Watchlist Check"
                    )
                    rep = await client.call_tool(
                        "submit_task_report",
                        {
                            "runId": begun.structured_content["runId"],
                            "title": "Watchlist Check Report",
                            "markdown": "## Summary\nAAPL watched.",
                        },
                    )
                    self.assertFalse(rep.is_error, rep.content[0].text)
                    result_id = rep.structured_content["resultId"]

                results = owner_http.post(
                    f"/api/v3/task-center/{self.f.vault}/tasks/{task_id}/results/query",
                    headers=headers,
                    json={
                        "contractVersion": CONTRACT_VERSION,
                        "request": {"limit": 10, "cursor": None},
                    },
                )
                self.assertEqual(results.status_code, 200, results.text)
                self.assertEqual(results.json()["items"][0]["metadata"]["resultId"], result_id)

    async def test_default_catalogue_wires_vault_service_and_runs_execution_loop(self):
        claude = self.connect_provider(
            "https://claude.ai/api/mcp/auth_callback",
            "claude_default_cat",
            orchestrate=True,
            consent_refs=[self.watchlist_ref],
        )
        self.publish_resource_for_connection(
            claude,
            self.watchlist_ref,
            {
                "kind": "watchlist",
                "items": [
                    {
                        "symbol": "AAPL",
                        "name": "Apple",
                        "instrumentType": "stock",
                        "currency": "USD",
                        "addedAt": "2026-12-03T10:00:00Z",
                    }
                ],
            },
        )
        sources = SimpleNamespace(
            clock=lambda: float(self.fx.now),
            discover=lambda uid, before_sources, deadline=None: {
                "portfolio": [],
                "user": {
                    "watchlist": catalogue_item(
                        self.watchlist_ref, state="active", revision=2, epoch=1
                    ),
                    "channel_follows": catalogue_failure(),
                },
            },
        )
        # Replicate production wiring where catalogue_factory is omitted (None).
        svc = McpV4Service(self.oauth)
        with patch("app.catalogue.get_sources", return_value=sources):
            cat = svc._catalogue()
            self.assertIs(cat.user_vaults, self.oauth.user_vaults)
            self.assertIs(cat.vaults.store, self.store)

            saved = svc.save_task(
                claude["access_token"],
                {
                    "taskId": "task_default_cat_01",
                    "name": "Default Catalogue Loop",
                    "instructions": "Summarize AAPL watchlist.",
                    "template": "brief",
                    "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                    "executors": [{"provider": "claude"}],
                },
            )
            self.assertEqual(saved["status"], "saved")

            trig = svc.trigger_task_run(claude["access_token"], {"taskId": "task_default_cat_01"})
            self.assertEqual(trig["status"], "triggered")

            due = svc.list_due_runs(claude["access_token"])
            due_item = next(r for r in due["dueRuns"] if r["taskId"] == "task_default_cat_01")
            begun = svc.begin_task_run(
                claude["access_token"],
                due_item["taskId"],
                due_item["triggerId"],
                due_item["kind"],
            )
            self.assertEqual(begun["state"], "ready")

            inputs = svc.read_task_inputs(claude["access_token"], begun["runId"])
            self.assertEqual(inputs["task"]["name"], "Default Catalogue Loop")
            self.assertEqual(inputs["inputs"][0]["data"]["items"][0]["symbol"], "AAPL")

            rep = svc.submit_task_report(
                claude["access_token"],
                begun["runId"],
                title="Watchlist Default Catalogue Report",
                markdown="## Summary\nAAPL active.",
            )
            self.assertEqual(rep["status"], "submitted")

    def test_trigger_gemini_platform_trial_dispatches_and_marks_waiting_when_unsealed(self):
        # Part (a): Unsealed Gemini platform_trial reports conversational_pickup / waiting_pickup
        claude = self.connect_provider(
            "https://claude.ai/api/mcp/auth_callback",
            "claude_orch",
            orchestrate=True,
            consent_refs=[self.watchlist_ref],
        )
        gemini = self.connect_provider(
            "https://oauth-redirect.googleusercontent.com/r/gemini-app",
            "gemini_exec",
            orchestrate=False,
            consent_refs=[self.watchlist_ref],
        )
        svc = McpV4Service(self.oauth, catalogue_factory=lambda: self.catalogue)

        with patch.dict(
            os.environ,
            {
                "HUB_BYOK_DISPATCH_ENABLED": "1",
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_VERTEX_AI_PROJECT": "test-project",
                "HUB_VERTEX_AI_LOCATION": "global",
            },
            clear=False,
        ):
            saved_unsealed = svc.save_task(
                claude["access_token"],
                {
                    "taskId": "task_gemini_unsealed_01",
                    "name": "Unsealed Gemini Trial",
                    "instructions": "Run AAPL watchlist review.",
                    "template": "brief",
                    "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                    "executors": [{"provider": "gemini", "executionRoute": "platform_trial"}],
                },
            )
            self.assertEqual(saved_unsealed["status"], "saved")
            trig_unsealed = svc.trigger_task_run(
                claude["access_token"], {"taskId": "task_gemini_unsealed_01"}
            )
            self.assertEqual(trig_unsealed["status"], "triggered")
            gem_unsealed = next(p for p in trig_unsealed["providers"] if p["provider"] == "gemini")
            self.assertEqual(gem_unsealed["executionRoute"], "platform_trial")
            self.assertEqual(gem_unsealed["dispatchMode"], "conversational_pickup")
            self.assertEqual(gem_unsealed["wakeStatus"], "waiting_pickup")

            # Confirm platform_trial tasks do not leak into MCP list_due_runs
            gem_due = svc.list_due_runs(gemini["access_token"])
            self.assertEqual(gem_due["dueRuns"], [])

    def test_trigger_gemini_platform_trial_auto_wakes_on_transferred_vault(self):
        import secrets

        marker = {
            "ownerSubject": self.f.owner,
            "vaultId": self.f.vault,
            "state": "transferred",
            "writerEpoch": 2,
            "transitionFingerprint": "d" * 64,
        }

        proof_holder: list[CurrentUserVault] = []

        class DynamicTransferredUserVaults:
            owner = self.f.owner

            def read(vault_self, uid, vault=None, **kwargs):
                return proof_holder[0]

        def sync_transferred_authority():
            vault_row, registry = self.store.transact(
                lambda u: _current(u, self.f.owner, self.fx.now, self.f.vault)
            )
            self.store.transact(
                lambda u: u.put(private_resource_writer_fence_path(self.f.owner), marker)
            )
            transferred_authority = {
                **vault_row,
                "vaultVersion": vault_row["version"],
                "registry": self.f.bundle,
                "sourcesDigest": vault_row.get("sourcesDigest", "0" * 64),
                "sources": [
                    {
                        "state": "active",
                        "binding": {"ref": self.watchlist_ref, "sourceEpoch": 1},
                    }
                ],
            }
            proof_holder[:] = [
                CurrentUserVault(
                    transferred_authority,
                    PrivateRegistryCursor(registry, 2),
                    marker,
                    float(self.fx.now) + 60.0,
                )
            ]
            self.oauth.user_vaults = DynamicTransferredUserVaults()

        sync_transferred_authority()
        with (
            patch("app.vaults.require_legacy_private_writer"),
            patch("app.vaults.require_legacy_archive_reader"),
        ):
            gemini = self.connect_provider(
                "https://oauth-redirect.googleusercontent.com/r/gemini-app",
                "gemini_exec",
                orchestrate=False,
                consent_refs=[self.watchlist_ref],
                before_complete=sync_transferred_authority,
            )
            muse = self.connect_provider(
                "https://muse.ai/oauth/callback",
                "muse_exec",
                orchestrate=False,
                consent_refs=[self.watchlist_ref],
                before_complete=sync_transferred_authority,
            )
            claude_bg = self.connect_provider(
                "https://claude.ai/api/mcp/auth_callback",
                "claude_orch_transferred",
                orchestrate=True,
                consent_refs=[self.watchlist_ref],
                before_complete=sync_transferred_authority,
            )

        gemini_slot = self.store.transact(
            lambda u: stored_slot(u, self.f.owner, self.f.vault, "gemini")["slot"]
        )
        muse_slot = self.store.transact(
            lambda u: stored_slot(u, self.f.owner, self.f.vault, "muse")["slot"]
        )
        dek = secrets.token_bytes(32)
        env = seal_server_agent_keys(
            {
                "privateSchemaVersion": 1,
                "agentSigningKeyId": self.f.kid(gemini["sigName"]),
                "agentSigningPrivateJwk": _private_jwk(self.f.keys[gemini["sigName"]]),
                "agentEncryptionKeyId": self.f.kid(gemini["encName"]),
                "agentEncryptionPrivateJwk": _private_jwk(self.f.keys[gemini["encName"]]),
            },
            wrapping_key=dek,
            owner_subject=self.f.owner,
            vault_id=self.f.vault,
            provider="gemini",
            slot_id=gemini_slot["slotId"],
            credential_fingerprint=gemini_slot["currentCredential"]["credentialFingerprint"],
        )
        cipher = ByokCipher()
        kms_wrapped = cipher.seal_secret(
            dek,
            aad_bytes=cipher.server_wrapping_aad(
                owner_subject=self.f.owner,
                vault_id=self.f.vault,
                provider="gemini",
                slot_id=gemini_slot["slotId"],
                credential_fingerprint=gemini_slot["currentCredential"]["credentialFingerprint"],
            ),
        )
        self.store.transact(
            lambda u: u.put(
                sealed_keys_path(self.f.owner, self.f.vault, "gemini"),
                {
                    "ownerSubject": self.f.owner,
                    "vaultId": self.f.vault,
                    "provider": "gemini",
                    "slotId": gemini_slot["slotId"],
                    "credentialFingerprint": gemini_slot["currentCredential"][
                        "credentialFingerprint"
                    ],
                    "serverSealedAgentKeys": env,
                    "kmsWrappedServerKey": kms_wrapped,
                },
            )
        )
        self.publish_resource_for_connection(
            gemini,
            self.watchlist_ref,
            {
                "kind": "watchlist",
                "items": [
                    {
                        "symbol": "AAPL",
                        "name": "Apple",
                        "instrumentType": "stock",
                        "currency": "USD",
                        "addedAt": "2026-12-03T10:00:00Z",
                    }
                ],
            },
        )
        oauth_bg = McpV4OAuthService(
            self.store,
            clock=lambda: float(self.fx.now) + 0.25,
            user_vaults=self.oauth.user_vaults,
        )
        svc_bg = McpV4Service(oauth_bg)
        sources = SimpleNamespace(
            clock=lambda: float(self.fx.now),
            discover=lambda uid, before_sources, deadline=None: {
                "portfolio": [],
                "user": {
                    "watchlist": catalogue_item(
                        self.watchlist_ref, state="active", revision=2, epoch=1
                    ),
                    "channel_follows": catalogue_failure(),
                },
            },
        )

        with patch.dict(
            os.environ,
            {
                "HUB_BYOK_DISPATCH_ENABLED": "1",
                "HUB_GEMINI_TRIAL_ENABLED": "1",
                "HUB_VERTEX_AI_PROJECT": "test-project",
                "HUB_VERTEX_AI_LOCATION": "global",
            },
            clear=False,
        ):
            with patch("app.catalogue.get_sources", return_value=sources):
                saved_bg = svc_bg.save_task(
                    claude_bg["access_token"],
                    {
                        "taskId": "task_gemini_bg_muse_01",
                        "name": "Cross-Agent Watchlist Brief",
                        "instructions": "Analyze AAPL watchlist catalysts.",
                        "template": "brief",
                        "schedule": {
                            "frequency": "daily",
                            "days": [],
                            "timeZone": "UTC",
                            "localTime": "09:00",
                            "effectiveFrom": self.fx.now,
                            "graceMinutes": 180,
                            "dstGap": "skip",
                            "dstFold": "first",
                        },
                        "resourceBindings": [{"ref": self.watchlist_ref, "sourceEpoch": 1}],
                        "executors": [
                            {"provider": "gemini", "executionRoute": "platform_trial"},
                            {"provider": "muse", "executionRoute": "mcp"},
                        ],
                    },
                )
                self.assertEqual(saved_bg["status"], "saved")

                vertex_calls = []

                def fake_vertex(
                    *, system_prompt, user_prompt, model_id, transport=None, token_provider=None
                ):
                    vertex_calls.append(
                        {"system": system_prompt, "user": user_prompt, "model": model_id}
                    )
                    return "## Cross-Agent Gemini Result\nAAPL catalyst check complete.", model_id

                with patch("app.byok_executor.invoke_vertex_gemini", side_effect=fake_vertex):
                    trig_bg = svc_bg.trigger_task_run(
                        claude_bg["access_token"], {"taskId": "task_gemini_bg_muse_01"}
                    )

            self.assertEqual(trig_bg["status"], "triggered")
            by_prov = {p["provider"]: p for p in trig_bg["providers"]}
            self.assertEqual(by_prov["gemini"]["dispatchMode"], "auto_wake")
            self.assertEqual(by_prov["gemini"]["wakeStatus"], "dispatched")
            self.assertEqual(by_prov["muse"]["dispatchMode"], "conversational_pickup")
            self.assertEqual(by_prov["muse"]["wakeStatus"], "waiting_pickup")
            self.assertEqual(len(vertex_calls), 1)
            self.assertIn("Cross-Agent Watchlist Brief", vertex_calls[0]["user"])
            self.assertIn("AAPL", vertex_calls[0]["user"])

            intent_row = self.store.transact(
                lambda u: u.get(
                    intent_path(
                        self.f.owner,
                        self.f.vault,
                        "task_gemini_bg_muse_01",
                        trig_bg["requestId"],
                    )
                )
            )
            gem_aid = assignment_id(
                self.f.owner, self.f.vault, "task_gemini_bg_muse_01", gemini_slot["slotId"]
            )
            muse_aid = assignment_id(
                self.f.owner, self.f.vault, "task_gemini_bg_muse_01", muse_slot["slotId"]
            )
            self.assertEqual(intent_row["progress"][gem_aid]["stage"], "result_received")
            self.assertEqual(intent_row["progress"][muse_aid]["stage"], "waiting")
            res_id = intent_row["progress"][gem_aid]["resultId"]
            owner_results = PersistentOwnerResultService(
                self.store, clock=lambda: self.fx.now, user_vaults=self.oauth.user_vaults
            )
            fetched = owner_results.owner_get(UID, self.f.vault, res_id)
            decrypted = open_persistent_content(
                fetched["envelope"]["jwe"],
                self.f.keys["device_enc"],
                context=json.loads(
                    b64url_decode(fetched["envelope"]["jwe"]["aad"]).decode("utf-8")
                ),
            )
            self.assertEqual(decrypted["payload"]["title"], "Cross-Agent Watchlist Brief")
            self.assertIn(
                "AAPL catalyst check complete", decrypted["payload"]["sections"][0]["markdown"]
            )
            self.assertEqual(muse["provider"], "muse")
