"""Tests for user permission authority, directory reconciliation, endpoint guards, and backfill."""

import json
import os
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from app import account_erasure as erasure
from app import backfill_user_permissions as backfill
from app import permission_internal as internal_perm
from app import user_permissions as perms
from app import workspace_invitations as invites
from app.main import app
from app.private_resources.api import (
    owner_directory,
    owner_display_names,
    owner_recovery_store,
    require_owner_proxy,
)
from app.resources import SQLiteUserResourceStore, get_resource_store
from app.watchlist import SQLiteWatchlistStore, get_watchlist_store
from folioview_shared import auth
from folioview_shared.encrypted import CONTRACT_VERSION
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    PERM_MANAGE_USERS,
    PERM_UNLIMITED_GEMINI_QUOTA,
    PermissionQueryClient,
    default_owner_permissions,
    normalize_permissions,
)
from folioview_shared.service_identity import (
    IdentityVerificationUnavailable,
    InvalidIdentityToken,
    UntrustedServiceCaller,
)

ADMIN_UID = "admin-uid-001"
INVITED_UID = "invited-uid-002"
PRE_UID = "pre-invite-uid-003"
OUTSIDER_UID = "outsider-uid-004"

ADMIN_OWNER = owner_key(ADMIN_UID)
INVITED_OWNER = owner_key(INVITED_UID)
PRE_OWNER = owner_key(PRE_UID)
OUTSIDER_OWNER = owner_key(OUTSIDER_UID)

BEARER = {"Authorization": "Bearer verified-id-token"}
NOW = 1_800_000_000


def auth_record(
    uid: str,
    email: str,
    *,
    google_uid: str | None = None,
    display_name: str | None = None,
    email_verified: bool = True,
    disabled: bool = False,
    provider_id: str = "google.com",
    created_ms: int = 1_700_000_000_000,
    last_sign_in_ms: int = 1_750_000_000_000,
):
    return SimpleNamespace(
        uid=uid,
        email=email,
        display_name=display_name,
        email_verified=email_verified,
        disabled=disabled,
        provider_data=[
            SimpleNamespace(
                provider_id=provider_id,
                uid=google_uid or f"google-{uid}",
                email=email,
                display_name=display_name,
            )
        ],
        user_metadata=SimpleNamespace(
            creation_timestamp=created_ms,
            last_sign_in_timestamp=last_sign_in_ms,
        ),
    )


class _FakeSnapshot:
    def __init__(self, doc_id: str, value: dict | None):
        self.id = doc_id
        self._value = deepcopy(value)
        self.exists = value is not None

    def to_dict(self):
        return deepcopy(self._value)


class _FakeDocumentRef:
    def __init__(self, collection: "_FakeCollection", doc_id: str):
        self._collection = collection
        self.id = doc_id

    def get(self, transaction=None, **_kwargs):
        return _FakeSnapshot(self.id, self._collection.docs.get(self.id))


class _FakeQuery:
    def __init__(self, docs: dict[str, dict]):
        self._docs = docs
        self._limit: int | None = None

    def order_by(self, _field):
        return self

    def limit(self, value: int):
        self._limit = value
        return self

    def stream(self, **_kwargs):
        keys = sorted(self._docs)
        if self._limit is not None:
            keys = keys[: self._limit]
        return [_FakeSnapshot(key, self._docs[key]) for key in keys]


class _FakeCollection:
    def __init__(self, store: dict[str, dict]):
        self.docs = store

    def document(self, doc_id: str) -> _FakeDocumentRef:
        return _FakeDocumentRef(self, doc_id)

    def order_by(self, field: str) -> _FakeQuery:
        return _FakeQuery(self.docs).order_by(field)


class _FakeTransaction:
    def set(self, reference: _FakeDocumentRef, data: dict) -> None:
        reference._collection.docs[reference.id] = deepcopy(data)


class _FakeFirestoreClient:
    def __init__(self):
        self.collections: dict[str, dict[str, dict]] = {}

    def collection(self, name: str) -> _FakeCollection:
        return _FakeCollection(self.collections.setdefault(name, {}))

    def close(self) -> None:
        return None


class UserPermissionsApiTests(unittest.TestCase):
    def setUp(self):
        perms.clear_auth_directory_cache()
        self.db = _FakeFirestoreClient()
        self.perm_store = perms.PermissionStore(self.db)
        self.invite_store = invites.InvitationStore(self.db)
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = str(Path(self.tmpdir.name) / "user.sqlite3")
        self.watchlist_store = SQLiteWatchlistStore(db_path)
        self.resource_store = SQLiteUserResourceStore(db_path)

        self.auth_records = [
            auth_record(
                ADMIN_UID,
                "Admin@Gmail.Com",
                display_name="Workspace Admin",
                created_ms=1_650_000_000_000,
                last_sign_in_ms=1_790_000_000_000,
            ),
            auth_record(
                INVITED_UID,
                "invited@gmail.com",
                display_name="Invited Analyst",
                created_ms=1_710_000_000_000,
                last_sign_in_ms=1_780_000_000_000,
            ),
            auth_record(
                PRE_UID,
                "legacy.early@gmail.com",
                display_name="Early Historical User",
                created_ms=1_600_000_000_000,
                last_sign_in_ms=1_770_000_000_000,
            ),
            # Disabled / password-only records must be ignored.
            auth_record("disabled-uid", "disabled@gmail.com", disabled=True),
            auth_record("password-uid", "pw@gmail.com", provider_id="password"),
        ]

        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "FIREBASE_PROJECT_ID": "test-financial-analysis",
                    "FIRESTORE_DATABASE": "user-data",
                    "FOLIOCREW_INVITATIONS_ENABLED": "1",
                    "FOLIOCREW_INVITATION_ADMIN_UID": ADMIN_UID,
                    "FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED": "1",
                    "USER_SERVICE_AUDIENCE": "https://user-api-123456.northamerica-northeast2.run.app",
                    "USER_TRUSTED_HUB_CALLERS": json.dumps(
                        {"111": "hub@p.iam.gserviceaccount.com"}
                    ),
                    "USER_PRIVATE_PORTFOLIO_CALLER": json.dumps(
                        {"222": "portfolio@p.iam.gserviceaccount.com"}
                    ),
                    "USER_TRUSTED_PERMISSION_CALLERS": json.dumps(
                        {"333": "config@p.iam.gserviceaccount.com"}
                    ),
                },
                clear=True,
            )
        )
        self.enterContext(
            patch.dict(
                app.dependency_overrides,
                {
                    perms.get_permission_store: lambda: self.perm_store,
                    invites.get_invitation_store: lambda: self.invite_store,
                    get_watchlist_store: lambda: self.watchlist_store,
                    get_resource_store: lambda: self.resource_store,
                },
            )
        )
        self.enterContext(patch.object(invites, "get_invitation_store", lambda: self.invite_store))
        self.enterContext(patch.object(perms.firestore, "transactional", side_effect=lambda fn: fn))
        self.enterContext(
            patch.object(
                perms, "BoundedTransaction", side_effect=lambda *_a, **_kw: _FakeTransaction()
            )
        )
        self.enterContext(
            patch.object(invites.firestore, "transactional", side_effect=lambda fn: fn)
        )
        self.enterContext(
            patch.object(
                invites, "BoundedTransaction", side_effect=lambda *_a, **_kw: _FakeTransaction()
            )
        )
        self.enterContext(
            patch.object(backfill.firestore, "transactional", side_effect=lambda fn: fn)
        )
        self.enterContext(
            patch.object(
                backfill, "BoundedTransaction", side_effect=lambda *_a, **_kw: _FakeTransaction()
            )
        )
        self.enterContext(
            patch.object(
                auth.firebase_admin,
                "get_app",
                return_value=SimpleNamespace(project_id="test-financial-analysis"),
            )
        )
        self.verify_token = self.enterContext(
            patch.object(
                auth.auth,
                "verify_id_token",
                return_value={
                    "uid": ADMIN_UID,
                    "email": "admin@gmail.com",
                    "firebase": {"sign_in_provider": "google.com"},
                },
            )
        )
        self.list_users_mock = self.enterContext(
            patch.object(
                perms.firebase_auth,
                "list_users",
                side_effect=lambda **_kw: SimpleNamespace(
                    users=list(self.auth_records), has_next_page=False
                ),
            )
        )
        self.enterContext(
            patch.object(perms, "time", SimpleNamespace(time=lambda: NOW, monotonic=lambda: 100.0))
        )
        self.client = self.enterContext(TestClient(app))

    def _seed_member_and_permissions(
        self,
        uid: str,
        email: str,
        permissions: list[str] | tuple[str, ...],
        *,
        revision: int = 1,
        source: str = "invited",
        invitation_id: str | None = None,
    ):
        owner = owner_key(uid)
        member = {
            "googleSubject": f"google-{uid}",
            "state": "active",
            "email": email,
            "registrationSource": source,
            "joinedAt": NOW - 100,
            "lastSignInAt": NOW - 10,
            "updatedAt": NOW - 10,
        }
        if invitation_id:
            member["invitationId"] = invitation_id
        self.db.collection(perms.MEMBERS).docs[owner] = member
        self.db.collection(perms.PERMISSIONS).docs[owner] = {
            "ownerSubject": owner,
            "permissions": list(permissions),
            "revision": revision,
            "seededAt": NOW - 100,
            "updatedAt": NOW - 10,
            "updatedBy": "system:test",
        }

    def test_permissions_me_enforces_profile_read_and_returns_canonical_snapshot(self):
        self._seed_member_and_permissions(
            INVITED_UID,
            "invited@gmail.com",
            list(default_owner_permissions(INVITED_OWNER, is_admin=False)),
            revision=3,
        )
        self.verify_token.return_value["uid"] = INVITED_UID

        res = self.client.get("/api/v1/permissions/me", headers=BEARER)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.headers["cache-control"], "no-store")
        body = res.json()
        self.assertEqual(body["ownerSubject"], INVITED_OWNER)
        self.assertEqual(body["revision"], 3)
        self.assertEqual(body["permissions"], list(default_owner_permissions(INVITED_OWNER)))

        # Removing profile permission must deny both /api/v1/me and /api/v1/permissions/me.
        self.db.collection(perms.PERMISSIONS).docs[INVITED_OWNER]["permissions"] = []
        self.assertEqual(self.client.get("/api/v1/permissions/me", headers=BEARER).status_code, 403)
        self.assertEqual(self.client.get("/api/v1/me", headers=BEARER).status_code, 403)

        # Granting read-only profile:owner restores read access.
        self.db.collection(perms.PERMISSIONS).docs[INVITED_OWNER]["permissions"] = [
            f"read:profile:{INVITED_OWNER}"
        ]
        self.assertEqual(self.client.get("/api/v1/permissions/me", headers=BEARER).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/me", headers=BEARER).status_code, 200)

    def test_watchlists_and_vault_routes_enforce_explicit_read_vs_write_and_fail_closed(self):
        # Active member with read:watchlists only
        self._seed_member_and_permissions(
            INVITED_UID,
            "invited@gmail.com",
            [f"read:watchlists:{INVITED_OWNER}", f"read:vault:{INVITED_OWNER}"],
            revision=2,
        )
        self.verify_token.return_value["uid"] = INVITED_UID

        # Watchlists read allowed; all watchlists mutations denied with 403.
        self.assertEqual(self.client.get("/api/v1/watchlist", headers=BEARER).status_code, 200)
        self.assertEqual(
            self.client.get("/api/v1/channel-follows", headers=BEARER).status_code, 200
        )
        self.assertEqual(self.client.get("/api/v1/fx-follows", headers=BEARER).status_code, 200)

        self.assertEqual(self.client.put("/api/v1/watchlist/AAPL", headers=BEARER).status_code, 403)
        self.assertEqual(
            self.client.delete("/api/v1/watchlist/AAPL", headers=BEARER).status_code, 403
        )
        self.assertEqual(
            self.client.put("/api/v1/channel-follows", headers=BEARER, json={}).status_code, 403
        )
        self.assertEqual(
            self.client.put("/api/v1/fx-follows", headers=BEARER, json={}).status_code, 403
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/resource-initializations", headers=BEARER, json={}
            ).status_code,
            403,
        )

        # No watchlists permission at all denies reads too.
        self.db.collection(perms.PERMISSIONS).docs[INVITED_OWNER]["permissions"] = []
        self.assertEqual(self.client.get("/api/v1/watchlist", headers=BEARER).status_code, 403)
        self.assertEqual(
            self.client.get("/api/v1/channel-follows", headers=BEARER).status_code, 403
        )
        self.assertEqual(self.client.get("/api/v1/fx-follows", headers=BEARER).status_code, 403)

        # Vault explicit read vs write POST routes:
        # With read:vault, read handler executes past permission check (reaches body -> 422);
        # write handler is blocked at 403 BEFORE body/store.
        self.db.collection(perms.PERMISSIONS).docs[INVITED_OWNER]["permissions"] = [
            f"read:vault:{INVITED_OWNER}"
        ]
        self.enterContext(
            patch.dict(
                app.dependency_overrides,
                {
                    owner_recovery_store: lambda: SimpleNamespace(),
                    owner_directory: lambda: SimpleNamespace(),
                    owner_display_names: lambda: SimpleNamespace(),
                    require_owner_proxy: lambda: None,
                },
            )
        )
        vault_read = self.client.post(
            "/api/v3/private-resources/vaults/v1/recovery-evidence", headers=BEARER, json={}
        )
        self.assertEqual(vault_read.status_code, 422, vault_read.text)
        dir_read = self.client.post(
            "/api/v3/private-resources/vaults/v1/directory/read", headers=BEARER, json={}
        )
        self.assertEqual(dir_read.status_code, 422, dir_read.text)
        for write_path in (
            "/api/v3/private-resources/vaults/v1/display-names/write",
            "/api/v3/private-resources/vaults/v1/archive-lifecycle/advance",
            "/api/v3/private-resources/vaults/v1/archive-lifecycle/removal",
            "/api/v3/private-resources/vaults/v1/holdings-sources/src1",
            "/api/v3/private-resources/vaults/v1/key-renewals/apply",
            "/api/v3/private-resources/vaults/v1/registry/advance",
        ):
            with self.subTest(write_path=write_path):
                self.assertEqual(
                    self.client.post(write_path, headers=BEARER, json={}).status_code, 403
                )

        # Storage failure must fail closed with 503.
        with patch.object(self.perm_store, "get_permission_doc", side_effect=RuntimeError("boom")):
            self.assertEqual(self.client.get("/api/v1/watchlist", headers=BEARER).status_code, 503)

    def test_directory_reconciles_all_users_and_paginates_without_raw_uids(self):
        # Pre-seed invited member with invitationId & pre-invitation user unpersisted in Firestore.
        inv_id = invites.invitation_id("invited@gmail.com")
        self._seed_member_and_permissions(
            INVITED_UID,
            "invited@gmail.com",
            default_owner_permissions(INVITED_OWNER),
            revision=2,
            source="invited",
            invitation_id=inv_id,
        )

        # Non-admin denied with 403 and list_users never called.
        self.verify_token.return_value["uid"] = INVITED_UID
        self.assertEqual(
            self.client.get("/api/v1/user-management/users", headers=BEARER).status_code, 403
        )
        self.list_users_mock.assert_not_called()

        # Admin gets reconciled directory covering admin + invited + pre_invitation.
        self.verify_token.return_value["uid"] = ADMIN_UID
        res = self.client.get("/api/v1/user-management/users", headers=BEARER)
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertIsNone(data["nextCursor"])
        items = {item["ownerSubject"]: item for item in data["items"]}
        self.assertEqual(set(items), {ADMIN_OWNER, INVITED_OWNER, PRE_OWNER})

        admin_row = items[ADMIN_OWNER]
        self.assertTrue(admin_row["isAdmin"])
        self.assertTrue(admin_row["isCurrentUser"])
        self.assertEqual(admin_row["registrationSource"], "admin")
        self.assertEqual(admin_row["email"], "admin@gmail.com")
        self.assertTrue(admin_row["unlimitedGeminiQuota"])

        invited_row = items[INVITED_OWNER]
        self.assertFalse(invited_row["isAdmin"])
        self.assertFalse(invited_row["isCurrentUser"])
        self.assertEqual(invited_row["registrationSource"], "invited")
        self.assertFalse(invited_row["unlimitedGeminiQuota"])

        pre_row = items[PRE_OWNER]
        self.assertEqual(pre_row["registrationSource"], "pre_invitation")
        self.assertEqual(pre_row["email"], "legacy.early@gmail.com")
        self.assertEqual(pre_row["permissionRevision"], 0)
        self.assertFalse(pre_row["unlimitedGeminiQuota"])

        serialized = res.text
        for raw_uid in (ADMIN_UID, INVITED_UID, PRE_UID):
            self.assertNotIn(raw_uid, serialized)
        self.assertNotIn("googleSubject", serialized)

        # Cached within TTL unless refresh=true.
        self.assertEqual(
            self.client.get("/api/v1/user-management/users", headers=BEARER).status_code, 200
        )
        self.assertEqual(self.list_users_mock.call_count, 1)
        self.assertEqual(
            self.client.get(
                "/api/v1/user-management/users?refresh=true", headers=BEARER
            ).status_code,
            200,
        )
        self.assertEqual(self.list_users_mock.call_count, 2)

        # Pagination via after cursor.
        ordered = sorted(items)
        page2 = self.client.get(f"/api/v1/user-management/users?after={ordered[1]}", headers=BEARER)
        self.assertEqual(page2.status_code, 200)
        self.assertEqual([item["ownerSubject"] for item in page2.json()["items"]], [ordered[2]])

        # Firebase Auth listing failure returns 503.
        self.list_users_mock.side_effect = RuntimeError("auth down")
        self.assertEqual(
            self.client.get(
                "/api/v1/user-management/users?refresh=true", headers=BEARER
            ).status_code,
            503,
        )

    def test_admin_can_toggle_unlimited_gemini_for_any_user_including_self(self):
        self.verify_token.return_value["uid"] = ADMIN_UID

        # Grant unlimited:gemini_quota:* on pre-invitation user (rev 0 -> 1) and seed member row.
        grant_pre = self.client.put(
            f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
            headers=BEARER,
            json={"expectedRevision": 0, "unlimitedGeminiQuota": True},
        )
        self.assertEqual(grant_pre.status_code, 200, grant_pre.text)
        self.assertEqual(
            grant_pre.json(),
            {
                "ownerSubject": PRE_OWNER,
                "unlimitedGeminiQuota": True,
                "permissionRevision": 1,
                "updatedAt": NOW,
            },
        )
        stored_pre = self.db.collection(perms.PERMISSIONS).docs[PRE_OWNER]["permissions"]
        self.assertIn(PERM_UNLIMITED_GEMINI_QUOTA, stored_pre)
        self.assertNotIn(PERM_MANAGE_USERS, stored_pre)
        self.assertEqual(
            self.db.collection(perms.MEMBERS).docs[PRE_OWNER]["registrationSource"],
            "pre_invitation",
        )

        # Stale expectedRevision returns 409.
        stale = self.client.put(
            f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
            headers=BEARER,
            json={"expectedRevision": 0, "unlimitedGeminiQuota": False},
        )
        self.assertEqual(stale.status_code, 409)

        # Admin toggles OFF unlimited_gemini_quota on own account while keeping manage:users:*.
        admin_off = self.client.put(
            f"/api/v1/user-management/users/{ADMIN_OWNER}/permissions",
            headers=BEARER,
            json={"expectedRevision": 0, "unlimitedGeminiQuota": False},
        )
        self.assertEqual(admin_off.status_code, 200, admin_off.text)
        self.assertFalse(admin_off.json()["unlimitedGeminiQuota"])
        self.assertEqual(admin_off.json()["permissionRevision"], 1)
        admin_scopes = self.db.collection(perms.PERMISSIONS).docs[ADMIN_OWNER]["permissions"]
        self.assertIn(PERM_MANAGE_USERS, admin_scopes)
        self.assertNotIn(PERM_UNLIMITED_GEMINI_QUOTA, admin_scopes)

        # Toggle admin's unlimited:gemini_quota:* back ON (revision 1 -> 2).
        admin_on = self.client.put(
            f"/api/v1/user-management/users/{ADMIN_OWNER}/permissions",
            headers=BEARER,
            json={"expectedRevision": 1, "unlimitedGeminiQuota": True},
        )
        self.assertEqual(admin_on.status_code, 200)
        self.assertTrue(admin_on.json()["unlimitedGeminiQuota"])
        self.assertEqual(admin_on.json()["permissionRevision"], 2)

        # Validation & auth guards.
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{OUTSIDER_OWNER}/permissions",
                headers=BEARER,
                json={"expectedRevision": 0, "unlimitedGeminiQuota": True},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.put(
                "/api/v1/user-management/users/not-a-hash/permissions",
                headers=BEARER,
                json={"expectedRevision": 0, "unlimitedGeminiQuota": True},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
                headers=BEARER,
                json={
                    "expectedRevision": 1,
                    "unlimitedGeminiQuota": True,
                    "manageUsers": True,
                },
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
                headers=BEARER,
                json={"expectedRevision": True, "unlimitedGeminiQuota": True},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
                headers=BEARER,
                content=b"{}",
            ).status_code,
            415,
        )

        self.verify_token.return_value["uid"] = INVITED_UID
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
                headers=BEARER,
                json={"expectedRevision": 1, "unlimitedGeminiQuota": False},
            ).status_code,
            403,
        )

    def test_internal_permission_query_roundtrip_and_security_boundaries(self):
        internal_perm.configured_permission_callers.cache_clear()
        self._seed_member_and_permissions(
            INVITED_UID,
            "invited@gmail.com",
            [*default_owner_permissions(INVITED_OWNER), PERM_UNLIMITED_GEMINI_QUOTA],
            revision=4,
        )
        body_req = {"contractVersion": CONTRACT_VERSION, "ownerSubject": INVITED_OWNER}
        v2_headers = {
            "Authorization": "Bearer workload-jwt",
            "X-FolioView-Contract": CONTRACT_VERSION,
        }

        verifier = Mock()
        with patch.object(internal_perm, "configured_permission_callers", return_value=verifier):
            # Round-trip using shared PermissionQueryClient against FastAPI TestClient!
            def transport(url: str, headers: dict, body_bytes: bytes, _timeout: float):
                path = "/" + url.split("://", 1)[1].split("/", 1)[1]
                resp = self.client.post(path, headers=dict(headers), content=body_bytes)
                return resp.status_code, dict(resp.headers), resp.content

            query_client = PermissionQueryClient(
                "https://user-api-123456.northamerica-northeast2.run.app",
                token_factory=lambda _aud: "hdr.payload.sig",
                transport=transport,
                ttl_seconds=0,
            )
            snapshot = query_client.get_permissions(INVITED_OWNER)
            self.assertEqual(snapshot.owner_subject, INVITED_OWNER)
            self.assertEqual(snapshot.revision, 4)
            self.assertIn(PERM_UNLIMITED_GEMINI_QUOTA, snapshot.permissions)

            # Unadmitted / unknown owner fails closed with empty permissions & revision 0.
            outsider = query_client.get_permissions(OUTSIDER_OWNER)
            self.assertEqual(outsider.permissions, ())
            self.assertEqual(outsider.revision, 0)

            # Reject query string, delegation header, bad contract, malformed body.
            self.assertEqual(
                self.client.post(
                    "/internal/v2/permissions/query?extra=1", headers=v2_headers, json=body_req
                ).status_code,
                400,
            )
            self.assertEqual(
                self.client.post(
                    "/internal/v2/permissions/query",
                    headers={**v2_headers, "X-FolioView-Delegation": "deleg"},
                    json=body_req,
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.post(
                    "/internal/v2/permissions/query",
                    headers={"Authorization": "Bearer workload-jwt"},
                    json=body_req,
                ).status_code,
                400,
            )

            # Auth verifier errors map to exact closed status codes.
            verifier.verify.side_effect = InvalidIdentityToken()
            self.assertEqual(
                self.client.post(
                    "/internal/v2/permissions/query", headers=v2_headers, json=body_req
                ).status_code,
                401,
            )
            verifier.verify.side_effect = UntrustedServiceCaller()
            self.assertEqual(
                self.client.post(
                    "/internal/v2/permissions/query", headers=v2_headers, json=body_req
                ).status_code,
                403,
            )
            verifier.verify.side_effect = IdentityVerificationUnavailable()
            self.assertEqual(
                self.client.post(
                    "/internal/v2/permissions/query", headers=v2_headers, json=body_req
                ).status_code,
                503,
            )

        # Allowlist merges hub + portfolio + permission callers and rejects conflicts.
        internal_perm.configured_permission_callers.cache_clear()
        merged = internal_perm.configured_permission_callers(
            os.environ["USER_SERVICE_AUDIENCE"],
            os.environ["USER_TRUSTED_HUB_CALLERS"],
            os.environ["USER_PRIVATE_PORTFOLIO_CALLER"],
            os.environ["USER_TRUSTED_PERMISSION_CALLERS"],
        )
        self.assertEqual(
            dict(merged._allowed_callers),
            {
                "111": "hub@p.iam.gserviceaccount.com",
                "222": "portfolio@p.iam.gserviceaccount.com",
                "333": "config@p.iam.gserviceaccount.com",
            },
        )
        with self.assertRaises(internal_perm.ContractError):
            internal_perm.configured_permission_callers(
                os.environ["USER_SERVICE_AUDIENCE"],
                json.dumps({"111": "hub@p.iam.gserviceaccount.com"}),
                json.dumps({"111": "other@p.iam.gserviceaccount.com"}),
                "",
            )

    def test_sign_in_bind_seeds_once_and_preserves_toggled_unlimited_quota(self):
        headers = {"Authorization": "Bearer workload-jwt", "X-FolioView-Contract": CONTRACT_VERSION}
        admin_event = {
            "contractVersion": CONTRACT_VERSION,
            "uid": ADMIN_UID,
            "email": "Admin@Gmail.Com",
            "emailVerified": True,
            "provider": "google.com",
            "subject": "google-admin-1",
        }
        invite_email = "invited@gmail.com"
        self.db.collection(invites.INVITATIONS).docs[invites.invitation_id(invite_email)] = {
            "email": invite_email,
            "status": "invited",
            "expiresAt": NOW + 3600,
        }
        invited_event = {
            "contractVersion": CONTRACT_VERSION,
            "uid": INVITED_UID,
            "email": invite_email,
            "emailVerified": True,
            "provider": "google.com",
            "subject": f"google-{INVITED_UID}",
        }

        with patch.object(invites, "_require_private_workload", return_value=None):
            # Admin first bind seeds manage:users:* and unlimited:gemini_quota:*.
            self.assertEqual(
                self.client.post(
                    "/internal/v2/workspace-invitations/bind", headers=headers, json=admin_event
                ).json(),
                {"admitted": True},
            )
            self.assertEqual(
                self.db.collection(perms.MEMBERS).docs[ADMIN_OWNER]["registrationSource"], "admin"
            )
            self.assertIn(
                PERM_UNLIMITED_GEMINI_QUOTA,
                self.db.collection(perms.PERMISSIONS).docs[ADMIN_OWNER]["permissions"],
            )

            # Admin dynamically turns OFF unlimited:gemini_quota:* on self.
            self.verify_token.return_value["uid"] = ADMIN_UID
            toggle = self.client.put(
                f"/api/v1/user-management/users/{ADMIN_OWNER}/permissions",
                headers=BEARER,
                json={"expectedRevision": 1, "unlimitedGeminiQuota": False},
            )
            self.assertEqual(toggle.status_code, 200)

            # Second admin /bind must NEVER overwrite toggled-off unlimited_gemini_quota!
            self.assertEqual(
                self.client.post(
                    "/internal/v2/workspace-invitations/bind", headers=headers, json=admin_event
                ).json(),
                {"admitted": True},
            )
            admin_perms_after = self.db.collection(perms.PERMISSIONS).docs[ADMIN_OWNER]
            self.assertNotIn(PERM_UNLIMITED_GEMINI_QUOTA, admin_perms_after["permissions"])
            self.assertIn(PERM_MANAGE_USERS, admin_perms_after["permissions"])

            # Invited user first bind creates enriched member doc + 7 default permissions.
            self.assertEqual(
                self.client.post(
                    "/internal/v2/workspace-invitations/bind", headers=headers, json=invited_event
                ).json(),
                {"admitted": True},
            )
            self.assertEqual(
                self.db.collection(perms.MEMBERS).docs[INVITED_OWNER]["registrationSource"],
                "invited",
            )
            self.assertEqual(
                self.db.collection(perms.PERMISSIONS).docs[INVITED_OWNER]["permissions"],
                list(default_owner_permissions(INVITED_OWNER)),
            )

            # Grant unlimited_gemini_quota to invited user, then verify re-bind preserves it.
            self.assertEqual(
                self.client.put(
                    f"/api/v1/user-management/users/{INVITED_OWNER}/permissions",
                    headers=BEARER,
                    json={"expectedRevision": 1, "unlimitedGeminiQuota": True},
                ).status_code,
                200,
            )
            self.assertEqual(
                self.client.post(
                    "/internal/v2/workspace-invitations/bind", headers=headers, json=invited_event
                ).json(),
                {"admitted": True},
            )
            self.assertIn(
                PERM_UNLIMITED_GEMINI_QUOTA,
                self.db.collection(perms.PERMISSIONS).docs[INVITED_OWNER]["permissions"],
            )

    def test_backfill_is_idempotent_preserves_unlimited_flags_and_redacts_output(self):
        # Pre-seed an older invited member doc lacking email/registrationSource & no permission doc.
        inv_id = invites.invitation_id("invited@gmail.com")
        self.db.collection(invites.INVITATIONS).docs[inv_id] = {
            "email": "invited@gmail.com",
            "status": "joined",
            "expiresAt": NOW + 3600,
        }
        self.db.collection(perms.MEMBERS).docs[INVITED_OWNER] = {
            "googleSubject": f"google-{INVITED_UID}",
            "state": "active",
            "joinedAt": NOW - 500,
            "invitationId": inv_id,
        }

        dry = backfill.backfill_users(
            self.auth_records, self.db, admin_owner_subject=ADMIN_OWNER, apply=False, now=NOW
        )
        self.assertEqual(dry["mode"], "dry_run")
        self.assertEqual(dry["scannedAuthUsers"], 5)
        self.assertEqual(dry["eligibleGoogleUsers"], 3)
        self.assertEqual(dry["skippedAuthAccounts"], 2)
        self.assertEqual(dry["bySource"], {"admin": 1, "invited": 1, "pre_invitation": 1})
        self.assertEqual(dry["membersCreated"], 2)
        self.assertEqual(dry["membersUpdated"], 1)
        self.assertEqual(dry["permissionsCreated"], 3)
        self.assertEqual(dry["pendingWrites"], 6)
        self.assertEqual(self.db.collection(perms.PERMISSIONS).docs, {})

        # Apply writes.
        applied = backfill.backfill_users(
            self.auth_records, self.db, admin_owner_subject=ADMIN_OWNER, apply=True, now=NOW
        )
        self.assertEqual(applied["mode"], "apply")
        self.assertEqual(applied["pendingWrites"], 6)

        # Second dry-run immediately reports zero pending changes.
        second_dry = backfill.backfill_users(
            self.auth_records, self.db, admin_owner_subject=ADMIN_OWNER, apply=False, now=NOW + 10
        )
        self.assertEqual(second_dry["pendingWrites"], 0)
        self.assertEqual(second_dry["membersUnchanged"], 3)
        self.assertEqual(second_dry["permissionsUnchanged"], 3)

        # Admin toggles unlimited OFF on admin and ON on pre_invitation; backfill preserves both!
        self.verify_token.return_value["uid"] = ADMIN_UID
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{ADMIN_OWNER}/permissions",
                headers=BEARER,
                json={"expectedRevision": 1, "unlimitedGeminiQuota": False},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.put(
                f"/api/v1/user-management/users/{PRE_OWNER}/permissions",
                headers=BEARER,
                json={"expectedRevision": 1, "unlimitedGeminiQuota": True},
            ).status_code,
            200,
        )
        listed = self.client.get("/api/v1/user-management/users", headers=BEARER).json()
        pre_listed = next(row for row in listed["items"] if row["ownerSubject"] == PRE_OWNER)
        self.assertEqual(pre_listed["joinedAt"], 1_600_000_000)
        reapplied = backfill.backfill_users(
            self.auth_records, self.db, admin_owner_subject=ADMIN_OWNER, apply=True, now=NOW + 20
        )
        self.assertEqual(reapplied["pendingWrites"], 0)
        self.assertNotIn(
            PERM_UNLIMITED_GEMINI_QUOTA,
            self.db.collection(perms.PERMISSIONS).docs[ADMIN_OWNER]["permissions"],
        )
        self.assertIn(
            PERM_UNLIMITED_GEMINI_QUOTA,
            self.db.collection(perms.PERMISSIONS).docs[PRE_OWNER]["permissions"],
        )

        # Strip manage:users:* improperly from non-admin and restore on admin during backfill.
        self.db.collection(perms.PERMISSIONS).docs[PRE_OWNER]["permissions"] = (
            normalize_permissions([*default_owner_permissions(PRE_OWNER), PERM_MANAGE_USERS])
        )
        repaired = backfill.backfill_users(
            self.auth_records, self.db, admin_owner_subject=ADMIN_OWNER, apply=True, now=NOW + 30
        )
        self.assertEqual(repaired["permissionsUpdated"], 1)
        self.assertNotIn(
            PERM_MANAGE_USERS,
            self.db.collection(perms.PERMISSIONS).docs[PRE_OWNER]["permissions"],
        )

        # Summary must contain zero raw UIDs or email addresses.
        serialized = json.dumps(applied)
        for pii in (ADMIN_UID, INVITED_UID, PRE_UID, "admin@gmail.com", "invited@gmail.com"):
            self.assertNotIn(pii, serialized)

        # Fails closed if admin is missing from verified Firebase Auth records.
        with self.assertRaises(ValueError):
            backfill.backfill_users(
                self.auth_records,
                self.db,
                admin_owner_subject=OUTSIDER_OWNER,
                apply=False,
                now=NOW,
            )

    def test_account_erasure_includes_and_removes_user_permissions(self):
        subject = erasure.Subject(INVITED_UID, "invited@gmail.com", f"google-{INVITED_UID}")
        self.assertIn((perms.PERMISSIONS, INVITED_OWNER), erasure.fixed_keys(subject))

        with tempfile.TemporaryDirectory() as directory:
            db_file = Path(directory) / "erase.sqlite"
            SQLiteWatchlistStore(str(db_file)).change(
                subject.uid,
                "AAPL",
                {
                    "symbol": "AAPL",
                    "name": "Apple",
                    "instrumentType": "stock",
                    "currency": "USD",
                    "addedAt": "2026-10-20T10:00:00Z",
                },
            )
            import sqlite3
            from contextlib import closing

            with closing(sqlite3.connect(db_file)) as conn, conn:
                conn.execute(
                    f"CREATE TABLE {perms.PERMISSIONS} (owner TEXT PRIMARY KEY, value TEXT)"
                )
                conn.execute(
                    f"INSERT INTO {perms.PERMISSIONS} VALUES (?, ?)",
                    (INVITED_OWNER, json.dumps({"permissions": []})),
                )
            removed = erasure.sqlite_erasure(db_file, subject, apply=True)
            self.assertEqual(removed.get(perms.PERMISSIONS), 1)
            self.assertEqual(erasure.sqlite_erasure(db_file, subject, apply=False), {})


if __name__ == "__main__":
    unittest.main()
