"""Unit tests for folioview_shared.permissions."""

import asyncio
import json
import os
import unittest
from importlib.util import find_spec
from typing import Annotated
from unittest.mock import patch

from folioview_shared import permissions
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.identity import owner_key

OWNER_A = owner_key("firebase-uid-alpha")
OWNER_B = owner_key("firebase-uid-bravo")
VALID_JWT = "header.payload.signature"


class _FakeClock:
    def __init__(self, now: float = 100.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _json_response(
    owner_subject: str,
    perms: list[str],
    *,
    revision: int = 1,
    effective_at: int = 1_765_840_000,
    contract: str = CONTRACT_VERSION,
    extra: dict | None = None,
) -> tuple[int, dict[str, str], bytes]:
    body = {
        "contractVersion": CONTRACT_VERSION,
        "ownerSubject": owner_subject,
        "permissions": perms,
        "revision": revision,
        "effectiveAt": effective_at,
        **(extra or {}),
    }
    return (
        200,
        {
            "Content-Type": "application/json; charset=utf-8",
            "X-FolioView-Contract": contract,
            "Content-Encoding": "identity",
        },
        json.dumps(body).encode("utf-8"),
    )


class PermissionGrammarAndNormalizationTests(unittest.TestCase):
    def test_parse_valid_scopes(self) -> None:
        for scope in (
            f"read:profile:{OWNER_A}",
            f"write:watchlists:{OWNER_A}",
            f"write:settings:{OWNER_A}",
            f"read:holdings:{OWNER_A}",
            f"write:vault:{OWNER_A}",
            f"read:tasks:{OWNER_A}",
            f"write:agents:{OWNER_A}",
            "read:holdings:*",
            "write:tasks:*",
            "read:users:*",
            permissions.PERM_MANAGE_USERS,
            permissions.PERM_UNLIMITED_GEMINI_QUOTA,
        ):
            parsed = permissions.parse_permission(scope)
            self.assertEqual(parsed.format(), scope)

    def test_parse_rejects_malformed_and_unsupported_scopes(self) -> None:
        invalid_scopes = (
            "",
            None,
            123,
            f"read:holdings:{OWNER_A.upper()}",
            f"read:holdings:{OWNER_A[:-1]}",
            "read:holdings:not-an-owner",
            f"delete:holdings:{OWNER_A}",
            f"manage:holdings:{OWNER_A}",
            f"read:unknown:{OWNER_A}",
            "write:users:*",
            f"manage:users:{OWNER_A}",
            f"unlimited:gemini_quota:{OWNER_A}",
            "read:gemini_quota:*",
            f"read:profile:{OWNER_A}:extra",
            f" read:profile:{OWNER_A}",
            f"read:profile:{OWNER_A}\n",
        )
        for scope in invalid_scopes:
            with self.subTest(scope=scope), self.assertRaises(permissions.InvalidPermissionError):
                permissions.parse_permission(scope)

    def test_normalize_collapses_read_when_write_present(self) -> None:
        raw = [
            f"read:holdings:{OWNER_A}",
            f"write:holdings:{OWNER_A}",
            f"read:holdings:{OWNER_A}",
            f"read:settings:{OWNER_A}",
            "read:users:*",
            permissions.PERM_MANAGE_USERS,
        ]
        normalized = permissions.normalize_permissions(raw)
        self.assertEqual(
            normalized,
            (
                permissions.PERM_MANAGE_USERS,
                f"read:settings:{OWNER_A}",
                f"write:holdings:{OWNER_A}",
            ),
        )

    def test_normalize_wildcard_precedence(self) -> None:
        self.assertEqual(
            permissions.normalize_permissions(
                [
                    "write:holdings:*",
                    "read:holdings:*",
                    f"read:holdings:{OWNER_A}",
                    f"write:holdings:{OWNER_A}",
                ]
            ),
            ("write:holdings:*",),
        )
        self.assertEqual(
            permissions.normalize_permissions(
                [
                    "read:holdings:*",
                    f"read:holdings:{OWNER_A}",
                    f"write:holdings:{OWNER_A}",
                ]
            ),
            ("read:holdings:*", f"write:holdings:{OWNER_A}"),
        )

    def test_normalize_rejects_raw_string_and_excess_items(self) -> None:
        with self.assertRaises(permissions.InvalidPermissionError):
            permissions.normalize_permissions(f"read:profile:{OWNER_A}")  # type: ignore[arg-type]
        too_many = [
            f"read:profile:{OWNER_A}" for _ in range(permissions.MAX_RAW_PERMISSION_INPUTS + 1)
        ]
        with self.assertRaises(permissions.InvalidPermissionError):
            permissions.normalize_permissions(too_many)

    def test_default_owner_permissions(self) -> None:
        regular = permissions.default_owner_permissions(OWNER_A)
        self.assertEqual(
            regular,
            (
                f"write:agents:{OWNER_A}",
                f"write:holdings:{OWNER_A}",
                f"write:profile:{OWNER_A}",
                f"write:settings:{OWNER_A}",
                f"write:tasks:{OWNER_A}",
                f"write:vault:{OWNER_A}",
                f"write:watchlists:{OWNER_A}",
            ),
        )
        self.assertFalse(permissions.can_manage_users(regular))
        self.assertFalse(permissions.has_unlimited_gemini_quota(regular))

        admin = permissions.default_owner_permissions(OWNER_A, is_admin=True)
        self.assertEqual(len(admin), 9)
        self.assertTrue(permissions.can_manage_users(admin))
        self.assertTrue(permissions.has_unlimited_gemini_quota(admin))


class PermissionEvaluationTests(unittest.TestCase):
    def test_write_implies_read_and_read_does_not_imply_write(self) -> None:
        granted = (f"write:holdings:{OWNER_A}", f"read:settings:{OWNER_A}")

        self.assertTrue(permissions.has_permission(granted, "read", "holdings", OWNER_A))
        self.assertTrue(permissions.has_permission(granted, "write", "holdings", OWNER_A))
        self.assertTrue(permissions.has_permission(granted, "read", "settings", OWNER_A))
        self.assertFalse(permissions.has_permission(granted, "write", "settings", OWNER_A))
        self.assertFalse(permissions.has_permission(granted, "read", "tasks", OWNER_A))
        self.assertFalse(permissions.has_permission(granted, "write", "tasks", OWNER_A))

    def test_cross_owner_isolation_and_uid_helper(self) -> None:
        granted = (f"write:holdings:{OWNER_A}",)
        self.assertTrue(
            permissions.has_owner_permission(granted, "write", "holdings", "firebase-uid-alpha")
        )
        self.assertFalse(
            permissions.has_owner_permission(granted, "read", "holdings", "firebase-uid-bravo")
        )
        self.assertFalse(permissions.has_permission(granted, "read", "holdings", OWNER_B))

    def test_special_permissions_hierarchy(self) -> None:
        self.assertTrue(
            permissions.has_permission((permissions.PERM_MANAGE_USERS,), "read", "users", "*")
        )
        self.assertTrue(
            permissions.has_permission((permissions.PERM_MANAGE_USERS,), "manage", "users", "*")
        )
        self.assertTrue(permissions.has_permission(("read:users:*",), "read", "users", "*"))
        self.assertFalse(permissions.has_permission(("read:users:*",), "manage", "users", "*"))
        self.assertTrue(
            permissions.has_permission(
                (permissions.PERM_UNLIMITED_GEMINI_QUOTA,), "unlimited", "gemini_quota", "*"
            )
        )
        self.assertFalse(permissions.has_permission((), "unlimited", "gemini_quota", "*"))


class OriginValidationTests(unittest.TestCase):
    def test_valid_and_invalid_origins(self) -> None:
        self.assertEqual(
            permissions.validate_permission_origin(
                "https://user-api-123456.northamerica-northeast2.run.app"
            ),
            "https://user-api-123456.northamerica-northeast2.run.app",
        )
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(
                permissions.validate_permission_origin("http://localhost:8001"),
                "http://localhost:8001",
            )
        with patch.dict(os.environ, {"K_SERVICE": "config-api"}, clear=True):
            with self.assertRaises(permissions.InvalidPermissionError):
                permissions.validate_permission_origin("http://localhost:8001")

        for bad in (
            "",
            "http://user-api.example.com",
            "https://user-api.example.com/",
            "https://user-api.example.com/internal",
            "https://user-api.example.com?x=1",
            "https://user:pass@user-api.example.com",
            "https://user-api.example.com:8443",
        ):
            with self.subTest(bad=bad), self.assertRaises(permissions.InvalidPermissionError):
                permissions.validate_permission_origin(bad)


class PermissionQueryClientTests(unittest.TestCase):
    def test_query_normalizes_caches_and_respects_max_age_and_lru(self) -> None:
        clock = _FakeClock()
        calls: list[tuple[str, dict[str, str], dict]] = []

        def transport(url, headers, body, timeout):
            payload = json.loads(body.decode("utf-8"))
            calls.append((url, dict(headers), payload))
            owner = payload["ownerSubject"]
            return _json_response(
                owner,
                [f"read:holdings:{owner}", f"write:holdings:{owner}", "unlimited:gemini_quota:*"],
                revision=len(calls),
            )

        client = permissions.PermissionQueryClient(
            "https://user-api-123456.northamerica-northeast2.run.app",
            token_factory=lambda aud: VALID_JWT,
            transport=transport,
            ttl_seconds=30.0,
            max_entries=2,
            clock=clock,
        )

        snap1 = client.get_permissions(OWNER_A)
        self.assertEqual(
            snap1.permissions,
            (permissions.PERM_UNLIMITED_GEMINI_QUOTA, f"write:holdings:{OWNER_A}"),
        )
        self.assertEqual(len(calls), 1)
        url, hdrs, body = calls[0]
        self.assertEqual(
            url,
            "https://user-api-123456.northamerica-northeast2.run.app/internal/v2/permissions/query",
        )
        self.assertEqual(hdrs["Authorization"], f"Bearer {VALID_JWT}")
        self.assertEqual(hdrs["X-FolioView-Contract"], CONTRACT_VERSION)
        self.assertEqual(hdrs["Accept-Encoding"], "identity")
        self.assertEqual(body, {"contractVersion": CONTRACT_VERSION, "ownerSubject": OWNER_A})

        # Cached within 30s TTL
        clock.advance(10.0)
        snap2 = client.get_permissions(OWNER_A)
        self.assertEqual(snap2, snap1)
        self.assertEqual(len(calls), 1)

        # Fresh check with max_age=5.0 bypasses 10s-old cache
        snap3 = client.get_permissions(OWNER_A, max_age=5.0)
        self.assertEqual(snap3.revision, 2)
        self.assertEqual(len(calls), 2)

        # max_age=0 forces immediate refresh
        snap4 = client.get_permissions(OWNER_A, max_age=0.0)
        self.assertEqual(snap4.revision, 3)
        self.assertEqual(len(calls), 3)

        # LRU eviction with max_entries=2
        owner_c = owner_key("firebase-uid-charlie")
        client.get_permissions(OWNER_B)
        client.get_permissions(owner_c)
        self.assertEqual(len(calls), 5)
        client.get_permissions(OWNER_A)  # OWNER_A was evicted
        self.assertEqual(len(calls), 6)

        # Explicit invalidation
        client.invalidate(OWNER_A)
        client.get_permissions(OWNER_A)
        self.assertEqual(len(calls), 7)

    def test_check_and_require_semantics(self) -> None:
        client = permissions.PermissionQueryClient(
            "https://user-api-123456.northamerica-northeast2.run.app",
            token_factory=lambda _aud: VALID_JWT,
            transport=lambda _u, _h, _b, _t: _json_response(OWNER_A, [f"read:holdings:{OWNER_A}"]),
        )
        self.assertTrue(client.check(OWNER_A, "read", "holdings"))
        self.assertFalse(client.check(OWNER_A, "write", "holdings"))
        client.require(OWNER_A, "read", "holdings")
        with self.assertRaises(permissions.PermissionDeniedError):
            client.require(OWNER_A, "write", "holdings")

    def test_fail_closed_on_invalid_responses_and_transport_errors(self) -> None:
        bad_responses = [
            (
                500,
                {"X-FolioView-Contract": CONTRACT_VERSION, "Content-Type": "application/json"},
                b"{}",
            ),
            (
                200,
                {"X-FolioView-Contract": "wrong", "Content-Type": "application/json"},
                _json_response(OWNER_A, [])[2],
            ),
            (
                200,
                {"X-FolioView-Contract": CONTRACT_VERSION, "Content-Type": "text/plain"},
                _json_response(OWNER_A, [])[2],
            ),
            (
                200,
                {
                    "X-FolioView-Contract": CONTRACT_VERSION,
                    "Content-Type": "application/json",
                    "Content-Encoding": "gzip",
                },
                _json_response(OWNER_A, [])[2],
            ),
            _json_response(OWNER_B, []),  # mismatched ownerSubject
            _json_response(OWNER_A, [], extra={"unexpected": 1}),
            _json_response(OWNER_A, ["bad:scope"]),
            (
                200,
                {"X-FolioView-Contract": CONTRACT_VERSION, "Content-Type": "application/json"},
                b"x" * (permissions.MAX_PERMISSION_RESPONSE_BYTES + 1),
            ),
        ]
        for idx, resp in enumerate(bad_responses):
            with self.subTest(idx=idx):
                client = permissions.PermissionQueryClient(
                    "https://user-api-123456.northamerica-northeast2.run.app",
                    token_factory=lambda _aud: VALID_JWT,
                    transport=lambda _u, _h, _b, _t, r=resp: r,
                    ttl_seconds=0,
                )
                with self.assertRaises(permissions.PermissionCheckUnavailable):
                    client.get_permissions(OWNER_A)

        def boom(*_args):
            raise OSError("network down")

        client = permissions.PermissionQueryClient(
            "https://user-api-123456.northamerica-northeast2.run.app",
            token_factory=lambda _aud: VALID_JWT,
            transport=boom,
        )
        with self.assertRaises(permissions.PermissionCheckUnavailable):
            client.get_permissions(OWNER_A)

        bad_token_client = permissions.PermissionQueryClient(
            "https://user-api-123456.northamerica-northeast2.run.app",
            token_factory=lambda _aud: "not-a-jwt",
            transport=lambda *_a: _json_response(OWNER_A, []),
        )
        with self.assertRaises(permissions.PermissionCheckUnavailable):
            bad_token_client.get_permissions(OWNER_A)


@unittest.skipIf(find_spec("fastapi") is None, "FastAPI required for dependency checks")
class DirectFastAPIPermissionDependencyTests(unittest.TestCase):
    def test_dependency_validates_configuration_eagerly(self) -> None:
        with self.assertRaises(permissions.InvalidPermissionError):
            permissions.make_permission_dependency(
                "delete", "holdings", resolver=lambda _o: (), user_dependency=lambda: None
            )

    def test_dependency_callable_direct_enforcement(self) -> None:
        from fastapi import HTTPException

        from folioview_shared.auth import CurrentUser

        user = CurrentUser(
            uid="firebase-uid-alpha", email="a@gmail.com", displayName="A", photoURL=None
        )
        dep_read = permissions.require_owner_permission(
            "read",
            "holdings",
            resolver=lambda _o: (f"read:holdings:{OWNER_A}",),
            user_dependency=lambda: user,
        )
        self.assertEqual(asyncio.run(dep_read(user)).uid, user.uid)

        dep_write = permissions.require_owner_permission(
            "write",
            "holdings",
            resolver=lambda _o: (f"read:holdings:{OWNER_A}",),
            user_dependency=lambda: user,
        )
        with self.assertRaises(HTTPException) as denied:
            asyncio.run(dep_write(user))
        self.assertEqual(denied.exception.status_code, 403)
        self.assertEqual(denied.exception.headers, {"Cache-Control": "no-store"})

        def broken_resolver(_owner: str):
            raise permissions.PermissionCheckUnavailable("down")

        dep_unavailable = permissions.require_owner_permission(
            "read",
            "holdings",
            resolver=broken_resolver,
            user_dependency=lambda: user,
        )
        with self.assertRaises(HTTPException) as unavailable:
            asyncio.run(dep_unavailable(user))
        self.assertEqual(unavailable.exception.status_code, 503)
        self.assertEqual(unavailable.exception.headers, {"Cache-Control": "no-store"})


@unittest.skipIf(
    find_spec("fastapi") is None or find_spec("httpx") is None,
    "FastAPI and httpx required for TestClient checks",
)
class FastAPIPermissionDependencyTests(unittest.TestCase):
    def test_make_permission_dependency_enforces_read_write_and_503(self) -> None:
        from fastapi import Depends, FastAPI
        from fastapi.testclient import TestClient

        from folioview_shared.auth import CurrentUser

        user = CurrentUser(
            uid="firebase-uid-alpha", email="a@gmail.com", displayName="A", photoURL=None
        )
        current_perms: list[str] = [f"read:holdings:{OWNER_A}"]
        fail_unavailable = False

        def resolve(_owner: str):
            if fail_unavailable:
                raise permissions.PermissionCheckUnavailable("down")
            return current_perms

        app = FastAPI()

        @app.get("/read")
        def read_route(
            principal: Annotated[
                CurrentUser,
                Depends(
                    permissions.require_owner_permission(
                        "read", "holdings", resolver=resolve, user_dependency=lambda: user
                    )
                ),
            ],
        ):
            return {"uid": principal.uid}

        @app.post("/write")
        def write_route(
            principal: Annotated[
                CurrentUser,
                Depends(
                    permissions.require_owner_permission(
                        "write", "holdings", resolver=resolve, user_dependency=lambda: user
                    )
                ),
            ],
        ):
            return {"uid": principal.uid}

        with TestClient(app) as client:
            self.assertEqual(client.get("/read").status_code, 200)
            denied = client.post("/write")
            self.assertEqual(denied.status_code, 403)
            self.assertEqual(denied.headers.get("cache-control"), "no-store")

            current_perms[:] = [f"write:holdings:{OWNER_A}"]
            self.assertEqual(client.get("/read").status_code, 200)
            self.assertEqual(client.post("/write").status_code, 200)

            current_perms.clear()
            self.assertEqual(client.get("/read").status_code, 403)

            fail_unavailable = True
            unavailable = client.get("/read")
            self.assertEqual(unavailable.status_code, 503)
            self.assertEqual(unavailable.headers.get("cache-control"), "no-store")


if __name__ == "__main__":
    unittest.main()
