"""Exercise the branded edge through actual Hub HTTP and MCP entry points."""

import json
import os
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient

from app.agent_client_assets import FILES, VERSION
from app.main import app
from app.native_origin import BRAND_ORIGIN, PROOF_HEADER, PROOF_VERSION
from app.store import SQLiteHubStore
from folioview_shared.encrypted.jsonutil import b64url_encode

PRIMARY = "https://synthetic-run.example"
PROTECTED = "/.well-known/oauth-protected-resource/mcp/v3"
MCP = "/mcp/v3"


class BrandedNativeOriginTests(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        store = SQLiteHubStore(Path(scratch) / "scope.sqlite3")
        self.key = Ed25519PrivateKey.generate()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HUB_NATIVE_EDGE_PUBLIC_KEY": b64url_encode(
                        self.key.public_key().public_bytes_raw()
                    ),
                    "HUB_OAUTH_ENABLED": "1",
                    "HUB_OAUTH_ISSUER": PRIMARY,
                    "HUB_OAUTH_CONSENT_URL": PRIMARY + "/oauth/consent",
                    "HUB_OAUTH_CLIENTS_JSON": json.dumps(
                        [
                            {
                                "provider": "chatgpt",
                                "clientId": "synthetic_client",
                                "redirectUris": ["https://owner.example/callback"],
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
                    "HUB_PERSISTENT_EXECUTION_ENABLED": "1",
                    "HUB_AGENT_OWNER_URL": "https://owner.example/agents",
                    "CORS_ORIGINS": "https://owner.example",
                },
            )
        )
        self.enterContext(patch("app.native_transport_routes.get_store", return_value=store))
        self.client = self.enterContext(TestClient(app, base_url=PRIMARY))

    def proof(self, method, target, *, origin=None, offset=0):
        stamp = str(int(time.time()) + offset)
        payload = json.dumps(
            [PROOF_VERSION, stamp, PRIMARY, BRAND_ORIGIN, method, target, origin],
            separators=(",", ":"),
        ).encode()
        return {PROOF_HEADER.decode(): stamp + "." + b64url_encode(self.key.sign(payload))}

    def test_each_discovery_challenge_and_account_config_uses_its_own_origin(self):
        for origin, headers in (
            (PRIMARY, {}),
            (BRAND_ORIGIN, self.proof("GET", PROTECTED)),
        ):
            response = self.client.get(PROTECTED, headers=headers)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["resource"], origin + MCP)
            self.assertEqual(response.json()["resource_name"], "Foliocrew")
            self.assertEqual(
                response.json()["authorization_servers"], [origin + "/oauth/persistent"]
            )
            challenge = self.client.post(
                MCP, headers=self.proof("POST", MCP) if origin == BRAND_ORIGIN else {}
            )
            self.assertEqual(challenge.status_code, 401)
            self.assertIn(origin + PROTECTED, challenge.headers["www-authenticate"])
            path = "/agent/v3/account/config"
            config = self.client.get(
                path, headers=self.proof("GET", path) if origin == BRAND_ORIGIN else {}
            )
            self.assertEqual(config.status_code, 200)
            self.assertEqual(config.json()["issuer"], origin)
        self.assertEqual(self.client.get(PROTECTED).json()["resource"], PRIMARY + MCP)

    def test_token_rejection_diagnostics_only_record_issuer_reason_and_presence(self):
        path = "/oauth/persistent/token"
        logger = "uvicorn.error.hub_native_oauth"
        form = {
            "grant_type": "refresh_token",
            "client_id": "synthetic_client",
            "refresh_token": "private-test-value",
        }
        with self.assertLogs(logger, level="WARNING") as captured:
            for data, expected in (
                ({**form, "resource": "wrong-test-value"}, "invalid_target"),
                (form, "invalid_grant"),
                ({**form, "client_id": "unknown-client"}, "invalid_client"),
            ):
                response = self.client.post(path, headers=self.proof("POST", path), data=data)
                self.assertEqual(response.json()["error"], expected)
            bad = self.client.post(
                path,
                headers={
                    **self.proof("POST", path),
                    "content-type": "application/x-www-form-urlencoded",
                },
                content=b"resource=redacted-one&resource=redacted-two",
            )
            self.assertEqual(bad.json()["error"], "invalid_request")
            primary = self.client.post(path, data=form)
            self.assertEqual(primary.json()["error"], "invalid_target")
        prefix = "Native OAuth token rejected "
        self.assertEqual(
            [r.getMessage() for r in captured.records],
            [
                prefix + "issuer=branded reason=invalid_target resource=present",
                prefix + "issuer=branded reason=invalid_grant resource=omitted",
                prefix + "issuer=branded reason=invalid_client resource=omitted",
                prefix + "issuer=branded reason=invalid_request resource=unparsed",
                prefix + "issuer=primary reason=invalid_target resource=omitted",
            ],
        )

    def test_token_rejection_is_emitted_with_production_server_logging(self):
        # Configure the server in a fresh process so its handlers and levels cannot
        # be affected by assertLogs or by other tests in this process.
        script = textwrap.dedent("""
            import logging
            import uvicorn

            uvicorn.Config("app.main:app", access_log=False)
            from test_native_origin import BrandedNativeOriginTests, BRAND_ORIGIN, MCP

            case = BrandedNativeOriginTests()
            try:
                case.setUp()
                ordinary_logger = logging.getLogger("app.native_transport_routes")
                assert not ordinary_logger.isEnabledFor(logging.WARNING)
                path = "/oauth/persistent/token"
                form = {"grant_type": "refresh_token", "resource": BRAND_ORIGIN + MCP}
                response = case.client.post(path, headers=case.proof("POST", path), data=form)
                assert response.status_code == 400 and response.json()["error"] == "invalid_request"
                response = case.client.post(path, data=form)
                assert response.status_code == 400 and response.json()["error"] == "invalid_target"
            finally:
                case.doCleanups()
        """)
        env = {
            **os.environ,
            "PYTHONPATH": os.pathsep.join(str(Path(p).resolve()) for p in sys.path),
        }
        child = subprocess.run(
            [sys.executable, "-c", script],
            capture_output=True,
            text=True,
            env=env,
            timeout=20,
            check=True,
        )
        messages = [
            line.split("Native OAuth token rejected ", 1)[1]
            for line in child.stderr.splitlines()
            if "Native OAuth token rejected " in line
        ]
        self.assertEqual(
            messages,
            [
                "issuer=branded reason=invalid_request resource=present",
                "issuer=primary reason=invalid_target resource=present",
            ],
        )

    def test_missing_replayed_or_modified_proof_cannot_choose_branded_origin(self):
        for path, headers in (
            (PROTECTED, {"host": "mcp.foliocrew.app"}),
            (PROTECTED + "?changed=1", self.proof("GET", PROTECTED)),
            (PROTECTED, self.proof("POST", PROTECTED)),
            (PROTECTED, self.proof("GET", PROTECTED, offset=-31)),
            (PROTECTED, {**self.proof("GET", PROTECTED), "origin": BRAND_ORIGIN}),
        ):
            response = self.client.get(path, headers=headers)
            self.assertEqual(response.status_code, 403)
            self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(
            self.client.get("/health", headers=self.proof("GET", "/health")).status_code, 404
        )
        with patch.dict(os.environ, {"HUB_NATIVE_EDGE_PUBLIC_KEY": ""}):
            self.assertEqual(
                self.client.get(PROTECTED, headers=self.proof("GET", PROTECTED)).status_code, 403
            )
            self.assertEqual(self.client.get(PROTECTED).status_code, 200)

    def test_latest_client_and_previous_pin_download_through_verified_edge(self):
        for version in ("1.3.1", "1.3.2", "1.3.3", VERSION):
            for asset in FILES:
                path = f"/agent/v3/client/{version}/{asset}"
                with self.subTest(path=path):
                    branded = self.client.get(path, headers=self.proof("GET", path))
                    self.assertEqual(branded.status_code, 200)
                    direct = self.client.get(path)
                    self.assertEqual(direct.status_code, 200)
                    self.assertEqual(branded.content, direct.content)
        unknown = "/agent/v3/client/1.3.5/client.mjs"
        self.assertEqual(
            self.client.get(unknown, headers=self.proof("GET", unknown)).status_code, 404
        )
        path = f"/agent/v3/client/{VERSION}/client.mjs"
        self.assertEqual(self.client.post(path, headers=self.proof("POST", path)).status_code, 404)

    def test_branded_options_preflight_allows_only_mcp_v4_flow(self):
        valid_path = "/api/v4/mcp-authorizations/v4_request_" + ("x" * 43) + "/pending"
        ok = self.client.options(
            valid_path,
            headers={
                **self.proof("OPTIONS", valid_path, origin="https://owner.example"),
                "origin": "https://owner.example",
                "access-control-request-method": "POST",
                "access-control-request-headers": "authorization,content-type,x-folioview-contract",
            },
        )
        self.assertEqual(ok.status_code, 204)
        self.assertEqual(ok.headers["access-control-allow-origin"], "https://owner.example")
        self.assertEqual(ok.headers["access-control-allow-credentials"], "true")
        self.assertEqual(ok.headers["cache-control"], "no-store")

        self.assertEqual(
            self.client.options(
                valid_path,
                headers={
                    "origin": "https://owner.example",
                    "access-control-request-method": "POST",
                    "host": "mcp.foliocrew.app",
                },
            ).status_code,
            403,
        )
        for non_flow_path in ("/mcp/v4", "/oauth/v4/token"):
            resp = self.client.options(
                non_flow_path,
                headers={
                    **self.proof("OPTIONS", non_flow_path, origin="https://owner.example"),
                    "origin": "https://owner.example",
                    "access-control-request-method": "POST",
                },
            )
            self.assertEqual(resp.status_code, 404)
