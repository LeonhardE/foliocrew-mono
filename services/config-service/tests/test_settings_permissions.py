"""Tests for Config settings read and write permission enforcement."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app.main import app
from app.permissions import (
    PermissionQueryClient,
    clear_permission_client_cache,
    get_permission_client,
    resolve_owner_permissions,
)
from app.preferences import SQLitePreferencesStore, get_preferences_store
from folioview_shared.auth import CurrentUser, require_google_user
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.identity import owner_key
from folioview_shared.permissions import PermissionCheckUnavailable, default_owner_permissions

UID = "settings-permission-owner"


def _iter_api_routes():
    for item in app.routes:
        if isinstance(item, APIRoute):
            yield item
        elif hasattr(item, "effective_candidates"):
            for candidate in item.effective_candidates():
                if hasattr(candidate, "dependant") and hasattr(candidate, "path"):
                    yield candidate


def _iter_dep_callables(dependant) -> list[object]:
    found: list[object] = []
    if dependant is None:
        return found
    if dependant.call is not None:
        found.append(dependant.call)
    for child in dependant.dependencies:
        found.extend(_iter_dep_callables(child))
    return found


class SettingsPermissionTests(unittest.TestCase):
    def setUp(self):
        clear_permission_client_cache()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.store = SQLitePreferencesStore(str(Path(self.tmpdir.name) / "preferences.sqlite3"))
        self.owner = owner_key(UID)
        self.origin = "https://user-api.example.run.app"
        self.granted_by_owner: dict[str, list[str]] = {
            self.owner: list(default_owner_permissions(self.owner))
        }
        self.perm_status = 200
        self.perm_calls = 0

        def perm_transport(url, headers, body_bytes, timeout):
            self.perm_calls += 1
            if self.perm_status != 200:
                return self.perm_status, {"X-FolioView-Contract": CONTRACT_VERSION}, b"{}"
            payload = json.loads(body_bytes.decode("utf-8"))
            target_owner = payload["ownerSubject"]
            return (
                200,
                {
                    "X-FolioView-Contract": CONTRACT_VERSION,
                    "Content-Type": "application/json",
                },
                json.dumps(
                    {
                        "contractVersion": CONTRACT_VERSION,
                        "ownerSubject": target_owner,
                        "permissions": self.granted_by_owner.get(target_owner, []),
                        "revision": self.perm_calls,
                        "effectiveAt": 1700000000,
                    }
                ).encode("utf-8"),
            )

        self.perm_client = PermissionQueryClient(
            self.origin,
            token_factory=lambda _aud: "hdr.payload.sig",
            transport=perm_transport,
            ttl_seconds=30.0,
        )
        app.dependency_overrides[get_preferences_store] = lambda: self.store
        app.dependency_overrides[require_google_user] = lambda: CurrentUser(
            uid=UID, email=None, displayName=None, photoURL=None
        )
        self.enterContext(patch.dict(os.environ, {"USER_PERMISSION_ORIGIN": self.origin}))
        self.enterContext(
            patch("app.permissions.get_permission_client", return_value=self.perm_client)
        )
        self.addCleanup(lambda: app.dependency_overrides.pop(get_preferences_store, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(require_google_user, None))
        self.addCleanup(clear_permission_client_cache)
        self.client = self.enterContext(TestClient(app))

    def _request_all(self, *, write_versions=(0, 0, 0)):
        ui_v, cur_v, lang_v = write_versions
        gets = (
            ("GET /api/v1/preferences", self.client.get("/api/v1/preferences")),
            ("GET /api/v2/preferences", self.client.get("/api/v2/preferences")),
            ("GET /api/v2/preferences/currency", self.client.get("/api/v2/preferences/currency")),
            ("GET /api/v2/preferences/language", self.client.get("/api/v2/preferences/language")),
        )
        puts = (
            (
                "PUT /api/v1/preferences",
                self.client.put(
                    "/api/v1/preferences",
                    json={
                        "theme": "dark",
                        "language": "zh",
                        "defaultChartRange": "1y",
                        "expectedVersion": ui_v,
                    },
                ),
            ),
            (
                "PUT /api/v2/preferences/currency",
                self.client.put(
                    "/api/v2/preferences/currency",
                    json={"defaultPortfolioCurrency": "CAD", "expectedVersion": cur_v},
                ),
            ),
            (
                "PUT /api/v2/preferences/language",
                self.client.put(
                    "/api/v2/preferences/language",
                    json={"language": "zh-Hant", "expectedVersion": lang_v},
                ),
            ),
        )
        return gets, puts

    def test_all_preference_routes_declare_expected_settings_permission_actions(self):
        expected = {
            ("GET", "/api/v1/preferences"): "read",
            ("PUT", "/api/v1/preferences"): "write",
            ("GET", "/api/v2/preferences"): "read",
            ("GET", "/api/v2/preferences/currency"): "read",
            ("PUT", "/api/v2/preferences/currency"): "write",
            ("GET", "/api/v2/preferences/language"): "read",
            ("PUT", "/api/v2/preferences/language"): "write",
        }
        app.openapi()
        observed: dict[tuple[str, str], str] = {}
        for route in _iter_api_routes():
            if route.path == "/health":
                continue
            deps = _iter_dep_callables(route.dependant)
            perm_deps = [
                dep
                for dep in deps
                if getattr(dep, "_config_permission_resource", None) == "settings"
            ]
            self.assertEqual(
                len(perm_deps), 1, msg=f"Missing settings permission guard on {route.path}"
            )
            action = getattr(perm_deps[0], "_config_permission_action", None)
            for method in route.methods or ():
                if method in {"GET", "PUT", "POST", "DELETE", "PATCH"}:
                    observed[(method, route.path)] = action
        self.assertEqual(observed, expected)

    def test_write_permission_allows_all_reads_and_writes(self):
        self.granted_by_owner[self.owner] = [f"write:settings:{self.owner}"]
        gets, puts = self._request_all()
        for label, response in (*gets, *puts):
            self.assertEqual(response.status_code, 200, msg=label)
            self.assertEqual(response.headers.get("cache-control"), "no-store", msg=label)

    def test_read_only_permission_allows_gets_and_denies_puts_with_403(self):
        self.granted_by_owner[self.owner] = [f"read:settings:{self.owner}"]
        gets, puts = self._request_all()
        for label, response in gets:
            self.assertEqual(response.status_code, 200, msg=label)
        for label, response in puts:
            self.assertEqual(response.status_code, 403, msg=label)
            self.assertEqual(response.headers.get("cache-control"), "no-store", msg=label)
            self.assertEqual(response.json()["detail"], {"code": "insufficient_scope"}, msg=label)

    def test_missing_or_cross_resource_permission_returns_403_across_all_routes(self):
        for perms in ([], [f"write:holdings:{self.owner}"]):
            self.perm_client.invalidate()
            self.granted_by_owner[self.owner] = perms
            gets, puts = self._request_all()
            for label, response in (*gets, *puts):
                self.assertEqual(response.status_code, 403, msg=f"{label} with {perms}")
                self.assertEqual(response.headers.get("cache-control"), "no-store", msg=label)
                self.assertEqual(response.json()["detail"], {"code": "insufficient_scope"})

    def test_authority_unavailable_returns_503_fail_closed(self):
        self.perm_client.invalidate()
        self.perm_status = 503
        gets, puts = self._request_all()
        for label, response in (*gets, *puts):
            self.assertEqual(response.status_code, 503, msg=label)
            self.assertEqual(response.headers.get("cache-control"), "no-store", msg=label)
            self.assertEqual(
                response.json()["detail"], {"code": "authorization_unavailable"}, msg=label
            )


class StagedRolloutConfigurationTests(unittest.TestCase):
    def setUp(self):
        clear_permission_client_cache()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.store = SQLitePreferencesStore(str(Path(self.tmpdir.name) / "preferences.sqlite3"))
        app.dependency_overrides[get_preferences_store] = lambda: self.store
        app.dependency_overrides[require_google_user] = lambda: CurrentUser(
            uid=UID, email=None, displayName=None, photoURL=None
        )
        self.addCleanup(lambda: app.dependency_overrides.pop(get_preferences_store, None))
        self.addCleanup(lambda: app.dependency_overrides.pop(require_google_user, None))
        self.addCleanup(clear_permission_client_cache)

    def test_staged_rollout_allows_unconfigured_origin_even_under_cloud_run(self):
        with patch.dict(os.environ, {"K_SERVICE": "config-api"}, clear=True):
            self.assertIsNone(get_permission_client())
            self.assertEqual(
                resolve_owner_permissions(owner_key(UID)),
                default_owner_permissions(owner_key(UID), is_admin=False),
            )
            with TestClient(app) as client:
                response = client.get("/api/v2/preferences")
        self.assertEqual(response.status_code, 200)

    def test_enforce_flag_without_origin_fails_closed_with_503(self):
        with patch.dict(
            os.environ,
            {"K_SERVICE": "config-api", "FOLIOCREW_ENFORCE_PERMISSIONS": "1"},
            clear=True,
        ):
            with self.assertRaises(PermissionCheckUnavailable):
                get_permission_client()
            with TestClient(app) as client:
                response = client.get("/api/v2/preferences")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers.get("cache-control"), "no-store")
        self.assertEqual(response.json()["detail"], {"code": "authorization_unavailable"})
