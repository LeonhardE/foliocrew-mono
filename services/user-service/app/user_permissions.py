"""Authoritative fine-grained user permissions, directory reconciliation, and internal queries."""

import asyncio
import hmac
import os
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from threading import Lock
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from firebase_admin import auth as firebase_auth
from google.cloud import firestore
from starlette.concurrency import run_in_threadpool

from folioview_shared.auth import CurrentUser, _get_firebase_app, require_google_user
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads
from folioview_shared.firestore import BoundedTransaction
from folioview_shared.http import PrivateRoute
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    ACTION_READ,
    PERM_MANAGE_USERS,
    PERM_UNLIMITED_GEMINI_QUOTA,
    RESOURCE_PROFILE,
    InvalidPermissionError,
    PermissionCheckUnavailable,
    PermissionSnapshot,
    can_manage_users,
    default_owner_permissions,
    has_permission,
    has_unlimited_gemini_quota,
    normalize_permissions,
    parse_permission,
)

PERMISSIONS = "user_permissions"
MEMBERS = "user_workspace_members"
DIRECTORY_PAGE_SIZE = 50
AUTH_DIRECTORY_CACHE_TTL = 60.0
MAX_AUTH_DIRECTORY_USERS = 2_000
MAX_PERMISSION_UPDATE_BYTES = 512
REGISTRATION_SOURCES = frozenset({"admin", "invited", "pre_invitation"})

_OWNER_ID = re.compile(r"[0-9a-f]{64}", re.ASCII)
_NO_STORE = {"Cache-Control": "no-store"}
_MAX_REVISION = 1_000_000_000

_auth_directory_lock = Lock()
_auth_directory_cache: dict[str, tuple[float, dict[str, "VerifiedGoogleAccount"]]] = {}


@dataclass(frozen=True)
class VerifiedGoogleAccount:
    """Sanitized verified Google account projection from Firebase Auth."""

    owner_subject: str
    email: str
    display_name: str | None
    google_subject: str
    created_at: int | None
    last_sign_in_at: int | None


def configured_admin_uid() -> str:
    """Return FOLIOCREW_INVITATION_ADMIN_UID when invitation administration is enabled."""
    if os.environ.get("FOLIOCREW_INVITATIONS_ENABLED") != "1":
        return ""
    return os.environ.get("FOLIOCREW_INVITATION_ADMIN_UID", "").strip()


def configured_admin_owner() -> str | None:
    """Return owner_key(admin_uid) when admin administration is configured."""
    uid = configured_admin_uid()
    return owner_key(uid) if uid else None


def is_admin_uid(uid: str) -> bool:
    """Return True when ``uid`` matches the configured administrator UID."""
    admin_uid = configured_admin_uid()
    return (
        bool(admin_uid)
        and isinstance(uid, str)
        and hmac.compare_digest(admin_uid.encode(), uid.encode())
    )


def is_admin_owner(owner_subject: str) -> bool:
    """Return True when ``owner_subject`` matches the configured administrator owner hash."""
    admin_owner = configured_admin_owner()
    return (
        bool(admin_owner)
        and isinstance(owner_subject, str)
        and hmac.compare_digest(admin_owner.encode(), owner_subject.encode())
    )


def _checked_storage_target() -> tuple[str, str]:
    project = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
    database = os.environ.get("FIRESTORE_DATABASE", "").strip()
    if (
        not project
        or database != "user-data"
        or (
            "K_SERVICE" in os.environ
            and (
                os.environ.get("FIRESTORE_EMULATOR_HOST")
                or os.environ.get("FIREBASE_AUTH_EMULATOR_HOST")
            )
        )
    ):
        raise HTTPException(503, "Permission storage is unavailable.", headers=_NO_STORE)
    return project, database


def _sanitize_display_name(raw: object) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = "".join(ch for ch in raw if ord(ch) >= 32 and ord(ch) != 127)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return None
    return cleaned[:120]


def _ms_to_seconds(value: object) -> int | None:
    if type(value) is not int or value <= 0:
        return None
    return value // 1000


def _valid_ascii_email(value: object) -> str | None:
    if not isinstance(value, str) or not value.isascii():
        return None
    normalized = value.strip().lower()
    if (
        not 3 <= len(normalized) <= 254
        or "@" not in normalized
        or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in normalized)
    ):
        return None
    local, _, domain = normalized.partition("@")
    if not local or not domain or "." not in domain:
        return None
    return normalized


def extract_verified_google_user(record: object) -> VerifiedGoogleAccount | None:
    """Validate a Firebase Auth user record as a verified single-Google-provider account."""
    uid = getattr(record, "uid", None)
    if (
        getattr(record, "disabled", False)
        or getattr(record, "email_verified", False) is not True
        or not isinstance(uid, str)
        or not 1 <= len(uid) <= 128
        or not uid.isascii()
        or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in uid)
    ):
        return None
    email = _valid_ascii_email(getattr(record, "email", None))
    if email is None:
        return None
    providers = getattr(record, "provider_data", None) or ()
    google = [p for p in providers if getattr(p, "provider_id", None) == "google.com"]
    if len(google) != 1:
        return None
    google_uid = getattr(google[0], "uid", None)
    google_email = _valid_ascii_email(getattr(google[0], "email", None))
    if (
        not isinstance(google_uid, str)
        or not 1 <= len(google_uid) <= 128
        or not google_uid.isascii()
        or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in google_uid)
        or google_email != email
    ):
        return None

    display_name = _sanitize_display_name(getattr(record, "display_name", None))
    if display_name is None:
        display_name = _sanitize_display_name(getattr(google[0], "display_name", None))
    metadata = getattr(record, "user_metadata", None)
    created_at = _ms_to_seconds(getattr(metadata, "creation_timestamp", None))
    last_sign_in_at = _ms_to_seconds(getattr(metadata, "last_sign_in_timestamp", None))
    return VerifiedGoogleAccount(
        owner_subject=owner_key(uid),
        email=email,
        display_name=display_name,
        google_subject=google_uid,
        created_at=created_at,
        last_sign_in_at=last_sign_in_at,
    )


def clear_auth_directory_cache() -> None:
    """Clear the cached Firebase Auth user directory."""
    with _auth_directory_lock:
        _auth_directory_cache.clear()


def list_verified_google_users(*, refresh: bool = False) -> dict[str, VerifiedGoogleAccount]:
    """List verified Google accounts from Firebase Auth with short-TTL caching."""
    project = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
    if not project:
        raise HTTPException(503, "User directory is temporarily unavailable.", headers=_NO_STORE)
    now_mono = time.monotonic()
    if not refresh:
        with _auth_directory_lock:
            cached = _auth_directory_cache.get(project)
            if cached is not None and cached[0] > now_mono:
                return dict(cached[1])
    try:
        app = _get_firebase_app()
        users: dict[str, VerifiedGoogleAccount] = {}
        page = firebase_auth.list_users(max_results=1000, app=app)
        scanned = 0
        while page is not None:
            for record in page.users:
                scanned += 1
                if scanned > MAX_AUTH_DIRECTORY_USERS:
                    break
                extracted = extract_verified_google_user(record)
                if extracted is not None:
                    users[extracted.owner_subject] = extracted
            if scanned >= MAX_AUTH_DIRECTORY_USERS or not page.has_next_page:
                break
            page = page.get_next_page()
    except Exception as error:
        raise HTTPException(
            503, "User directory is temporarily unavailable.", headers=_NO_STORE
        ) from error

    with _auth_directory_lock:
        _auth_directory_cache[project] = (
            time.monotonic() + AUTH_DIRECTORY_CACHE_TTL,
            dict(users),
        )
    return users


class PermissionStore:
    """Firestore-backed authoritative permission and member directory store."""

    def __init__(self, client):
        self.client = client
        self.permissions = client.collection(PERMISSIONS)
        self.members = client.collection(MEMBERS)

    def get_permission_doc(self, owner_subject: str) -> dict | None:
        return self.permissions.document(owner_subject).get(retry=None, timeout=4).to_dict()

    def get_member_doc(self, owner_subject: str) -> dict | None:
        return self.members.document(owner_subject).get(retry=None, timeout=4).to_dict()

    def resolve_snapshot(
        self, owner_subject: str, *, allow_unrestricted_fallback: bool = False
    ) -> PermissionSnapshot:
        """Resolve an owner's effective canonical permissions without overwriting stored flags."""
        now = int(time.time())
        target_is_admin = is_admin_owner(owner_subject)
        doc = self.get_permission_doc(owner_subject)
        if doc is not None:
            if (
                doc.get("ownerSubject", owner_subject) != owner_subject
                or type(doc.get("permissions")) is not list
                or type(doc.get("revision")) is not int
                or doc["revision"] < 0
            ):
                raise PermissionCheckUnavailable("Stored permission record is invalid.")
            normalized = normalize_permissions(doc["permissions"])
            if target_is_admin and PERM_MANAGE_USERS not in normalized:
                normalized = normalize_permissions((*normalized, PERM_MANAGE_USERS))
            return PermissionSnapshot(
                owner_subject=owner_subject,
                permissions=normalized,
                revision=doc["revision"],
                effective_at=now,
            )

        if target_is_admin:
            return PermissionSnapshot(
                owner_subject=owner_subject,
                permissions=default_owner_permissions(owner_subject, is_admin=True),
                revision=0,
                effective_at=now,
            )

        member = self.get_member_doc(owner_subject)
        if member is not None and member.get("state") == "active":
            return PermissionSnapshot(
                owner_subject=owner_subject,
                permissions=default_owner_permissions(owner_subject, is_admin=False),
                revision=0,
                effective_at=now,
            )

        if (
            allow_unrestricted_fallback
            and os.environ.get("FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED") != "1"
        ):
            return PermissionSnapshot(
                owner_subject=owner_subject,
                permissions=default_owner_permissions(owner_subject, is_admin=False),
                revision=0,
                effective_at=now,
            )

        return PermissionSnapshot(
            owner_subject=owner_subject,
            permissions=(),
            revision=0,
            effective_at=now,
        )

    def list_all_members(self) -> dict[str, dict]:
        query = self.members.order_by("__name__").limit(MAX_AUTH_DIRECTORY_USERS)
        return {doc.id: doc.to_dict() for doc in query.stream(retry=None, timeout=4)}

    def list_all_permissions(self) -> dict[str, dict]:
        query = self.permissions.order_by("__name__").limit(MAX_AUTH_DIRECTORY_USERS)
        return {doc.id: doc.to_dict() for doc in query.stream(retry=None, timeout=4)}

    def update_unlimited_gemini_quota(
        self,
        owner_subject: str,
        *,
        expected_revision: int,
        unlimited_gemini_quota: bool,
        actor_owner: str,
        now: int,
        auth_account: VerifiedGoogleAccount | None = None,
    ) -> dict:
        """Atomically grant or revoke unlimited:gemini_quota:* with optimistic concurrency."""
        perm_ref = self.permissions.document(owner_subject)
        member_ref = self.members.document(owner_subject)

        @firestore.transactional
        def operation(transaction):
            perm_doc, member_doc = [
                ref.get(transaction=transaction, retry=None, timeout=4).to_dict()
                for ref in (perm_ref, member_ref)
            ]
            target_is_admin = is_admin_owner(owner_subject)
            if (
                perm_doc is None
                and member_doc is None
                and auth_account is None
                and not target_is_admin
            ):
                raise HTTPException(404, "User not found.", headers=_NO_STORE)
            current_revision = int(perm_doc["revision"]) if perm_doc is not None else 0
            if current_revision != expected_revision:
                raise HTTPException(
                    409, "User permissions have changed. Refresh the list.", headers=_NO_STORE
                )
            if perm_doc is not None:
                existing = normalize_permissions(perm_doc["permissions"])
            else:
                existing = default_owner_permissions(owner_subject, is_admin=target_is_admin)

            updated = [
                scope
                for scope in existing
                if scope not in (PERM_UNLIMITED_GEMINI_QUOTA, PERM_MANAGE_USERS)
            ]
            if unlimited_gemini_quota:
                updated.append(PERM_UNLIMITED_GEMINI_QUOTA)
            if target_is_admin:
                updated.append(PERM_MANAGE_USERS)
            next_perms = normalize_permissions(updated)

            if perm_doc is not None and next_perms == existing:
                next_revision = current_revision
                updated_at = int(perm_doc.get("updatedAt", now))
            else:
                next_revision = current_revision + 1
                updated_at = now
                seeded_at = int(perm_doc.get("seededAt", now)) if perm_doc is not None else now
                transaction.set(
                    perm_ref,
                    {
                        "ownerSubject": owner_subject,
                        "permissions": list(next_perms),
                        "revision": next_revision,
                        "seededAt": seeded_at,
                        "updatedAt": updated_at,
                        "updatedBy": actor_owner,
                    },
                )

            if member_doc is None and auth_account is not None:
                joined_at = auth_account.created_at or now
                member_row = {
                    "googleSubject": auth_account.google_subject,
                    "state": "active",
                    "email": auth_account.email,
                    "registrationSource": "admin" if target_is_admin else "pre_invitation",
                    "joinedAt": joined_at,
                    "lastSignInAt": auth_account.last_sign_in_at or joined_at,
                    "updatedAt": now,
                }
                if auth_account.display_name is not None:
                    member_row["displayName"] = auth_account.display_name
                transaction.set(member_ref, member_row)

            return {
                "ownerSubject": owner_subject,
                "unlimitedGeminiQuota": has_unlimited_gemini_quota(next_perms),
                "permissionRevision": next_revision,
                "updatedAt": updated_at,
            }

        return operation(BoundedTransaction(self.client, max_attempts=2))


@lru_cache(maxsize=2)
def _permission_store(project: str, database: str) -> PermissionStore:
    return PermissionStore(firestore.Client(project=project, database=database))


def get_permission_store() -> PermissionStore:
    return _permission_store(*_checked_storage_target())


_DEFAULT_PERMISSION_STORE_DEP = get_permission_store


def _has_store_override(request: Request) -> bool:
    return (
        request.app.dependency_overrides.get(_DEFAULT_PERMISSION_STORE_DEP) is not None
        or get_permission_store is not _DEFAULT_PERMISSION_STORE_DEP
    )


def _resolve_permission_store(request: Request, *, required: bool) -> PermissionStore | None:
    override = request.app.dependency_overrides.get(_DEFAULT_PERMISSION_STORE_DEP)
    if override is not None:
        return override()
    if get_permission_store is not _DEFAULT_PERMISSION_STORE_DEP:
        return get_permission_store()
    if (
        required
        or "K_SERVICE" in os.environ
        or os.environ.get("FIRESTORE_DATABASE") == "user-data"
        or os.environ.get("FOLIOCREW_ENFORCE_PERMISSIONS") == "1"
    ):
        return get_permission_store()
    return None


def resolve_request_permissions(
    request: Request, owner_subject: str, *, strict_store: bool = False
) -> PermissionSnapshot:
    """Resolve effective caller permissions, failing closed with 503 when authority fails."""
    has_override = _has_store_override(request)
    store = _resolve_permission_store(request, required=strict_store)
    if store is None:
        return PermissionSnapshot(
            owner_subject=owner_subject,
            permissions=default_owner_permissions(
                owner_subject, is_admin=is_admin_owner(owner_subject)
            ),
            revision=0,
            effective_at=int(time.time()),
        )
    allow_fallback = not strict_store and not has_override
    try:
        return store.resolve_snapshot(owner_subject, allow_unrestricted_fallback=allow_fallback)
    except HTTPException:
        raise
    except (PermissionCheckUnavailable, InvalidPermissionError) as error:
        raise HTTPException(
            503, detail="Authorization is temporarily unavailable.", headers=_NO_STORE
        ) from error
    except Exception as error:
        raise HTTPException(
            503, detail="Authorization is temporarily unavailable.", headers=_NO_STORE
        ) from error


def require_user_permission(action: str, resource: str, *, target: str | None = None):
    """Build a FastAPI dependency enforcing ``action:resource:target`` via User's own store."""
    placeholder = ("0" * 64) if target is None else target
    parse_permission(f"{action}:{resource}:{placeholder}")

    async def _enforce(
        request: Request,
        user: Annotated[CurrentUser, Depends(require_google_user)],
    ) -> CurrentUser:
        owner = owner_key(user.uid)
        effective_target = owner if target is None else target
        snapshot = await run_in_threadpool(resolve_request_permissions, request, owner)
        if not has_permission(snapshot.permissions, action, resource, effective_target):
            raise HTTPException(403, detail="Insufficient permissions.", headers=_NO_STORE)
        return user

    return _enforce


async def require_manage_users(
    request: Request,
    user: Annotated[CurrentUser, Depends(require_google_user)],
) -> CurrentUser:
    """Enforce manage:users:* with immediate admin UID gate before touching storage."""
    if not is_admin_uid(user.uid):
        raise HTTPException(403, detail="User administration is unavailable.", headers=_NO_STORE)
    snapshot = await run_in_threadpool(resolve_request_permissions, request, owner_key(user.uid))
    if not can_manage_users(snapshot.permissions):
        raise HTTPException(403, detail="Insufficient permissions.", headers=_NO_STORE)
    return user


Admin = Annotated[CurrentUser, Depends(require_manage_users)]
User = Annotated[CurrentUser, Depends(require_google_user)]


permissions_router = APIRouter(
    prefix="/api/v1/permissions", tags=["permissions"], route_class=PrivateRoute
)
user_management_router = APIRouter(
    prefix="/api/v1/user-management", tags=["user-management"], route_class=PrivateRoute
)


@permissions_router.get("/me")
async def get_my_permissions(request: Request, user: User) -> dict:
    owner = owner_key(user.uid)
    snapshot = await run_in_threadpool(resolve_request_permissions, request, owner)
    if not has_permission(snapshot.permissions, ACTION_READ, RESOURCE_PROFILE, owner):
        raise HTTPException(403, detail="Insufficient permissions.", headers=_NO_STORE)
    return {
        "ownerSubject": snapshot.owner_subject,
        "permissions": list(snapshot.permissions),
        "revision": snapshot.revision,
    }


def _checked_owner_param(
    value: str, *, status_code: int = 404, detail: str = "User not found."
) -> str:
    if not isinstance(value, str) or not _OWNER_ID.fullmatch(value):
        raise HTTPException(status_code, detail, headers=_NO_STORE)
    return value


def _max_optional_int(*values: object) -> int | None:
    ints = [int(v) for v in values if type(v) is int and v > 0]
    return max(ints) if ints else None


def _first_optional_int(*values: object) -> int | None:
    for v in values:
        if type(v) is int and v > 0:
            return int(v)
    return None


def _reconcile_directory_row(
    owner: str,
    *,
    caller_owner: str,
    auth_account: VerifiedGoogleAccount | None,
    member: dict | None,
    perm: dict | None,
) -> dict | None:
    target_is_admin = is_admin_owner(owner)
    member_active = member is not None and member.get("state") == "active"
    if auth_account is None and not target_is_admin and not member_active:
        return None

    email = (
        auth_account.email
        if auth_account is not None
        else _valid_ascii_email((member or {}).get("email"))
    )
    if email is None:
        return None
    display_name = (
        auth_account.display_name
        if auth_account is not None and auth_account.display_name is not None
        else _sanitize_display_name((member or {}).get("displayName"))
    )

    if target_is_admin:
        registration_source = "admin"
    else:
        raw_source = (member or {}).get("registrationSource")
        if raw_source in ("invited", "pre_invitation"):
            registration_source = raw_source
        elif member is not None and member.get("invitationId"):
            registration_source = "invited"
        else:
            registration_source = "pre_invitation"

    if member is not None and isinstance(member.get("state"), str):
        state = member["state"]
    else:
        state = "active"

    joined_at = _first_optional_int(
        (member or {}).get("joinedAt"),
        auth_account.created_at if auth_account is not None else None,
        (perm or {}).get("seededAt"),
    )
    last_sign_in_at = _max_optional_int(
        (member or {}).get("lastSignInAt"),
        auth_account.last_sign_in_at if auth_account is not None else None,
    )
    updated_at = _max_optional_int(
        (perm or {}).get("updatedAt"),
        (member or {}).get("updatedAt"),
        joined_at,
    )

    if perm is not None and type(perm.get("permissions")) is list:
        try:
            normalized = normalize_permissions(perm["permissions"])
        except InvalidPermissionError:
            normalized = ()
        if target_is_admin and PERM_MANAGE_USERS not in normalized:
            normalized = normalize_permissions((*normalized, PERM_MANAGE_USERS))
        revision = int(perm.get("revision", 0))
    else:
        normalized = default_owner_permissions(owner, is_admin=target_is_admin)
        revision = 0

    return {
        "ownerSubject": owner,
        "email": email,
        "displayName": display_name,
        "isAdmin": target_is_admin,
        "isCurrentUser": owner == caller_owner,
        "registrationSource": registration_source,
        "state": state,
        "joinedAt": joined_at,
        "lastSignInAt": last_sign_in_at,
        "updatedAt": updated_at,
        "permissionRevision": revision,
        "unlimitedGeminiQuota": has_unlimited_gemini_quota(normalized),
    }


def _load_directory(
    store: PermissionStore,
    caller_owner: str,
    *,
    after: str | None,
    refresh: bool,
) -> dict:
    auth_users = list_verified_google_users(refresh=refresh)
    members = store.list_all_members()
    perms = store.list_all_permissions()
    owners = sorted(set(auth_users) | set(members) | set(perms))

    rows: list[dict] = []
    for owner in owners:
        if after is not None and owner <= after:
            continue
        item = _reconcile_directory_row(
            owner,
            caller_owner=caller_owner,
            auth_account=auth_users.get(owner),
            member=members.get(owner),
            perm=perms.get(owner),
        )
        if item is not None:
            rows.append(item)
            if len(rows) > DIRECTORY_PAGE_SIZE:
                break

    page = rows[:DIRECTORY_PAGE_SIZE]
    return {
        "items": page,
        "nextCursor": page[-1]["ownerSubject"] if len(rows) > DIRECTORY_PAGE_SIZE else None,
    }


@user_management_router.get("/users")
async def list_managed_users(
    request: Request,
    admin: Admin,
    after: str | None = None,
    refresh: bool = False,
) -> dict:
    checked_after = (
        _checked_owner_param(after, status_code=422, detail="Invalid cursor.")
        if after is not None
        else None
    )
    store = _resolve_permission_store(request, required=True)
    caller_owner = owner_key(admin.uid)
    return await run_in_threadpool(
        _load_directory, store, caller_owner, after=checked_after, refresh=refresh
    )


async def _read_permission_update(request: Request) -> tuple[int, bool]:
    if (
        request.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "application/json"
    ):
        raise HTTPException(415, "Expected JSON.", headers=_NO_STORE)
    raw = bytearray()
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if len(raw) + len(chunk) > MAX_PERMISSION_UPDATE_BYTES:
                    raise HTTPException(413, "Permission update is too large.", headers=_NO_STORE)
                raw.extend(chunk)
        payload = strict_json_loads(bytes(raw), max_bytes=MAX_PERMISSION_UPDATE_BYTES)
    except HTTPException:
        raise
    except TimeoutError as error:
        raise HTTPException(408, "The request body took too long.", headers=_NO_STORE) from error
    except (ContractError, ValueError) as error:
        raise HTTPException(422, "Invalid permission update request.", headers=_NO_STORE) from error

    if (
        type(payload) is not dict
        or set(payload) != {"expectedRevision", "unlimitedGeminiQuota"}
        or type(payload["expectedRevision"]) is not int
        or not 0 <= payload["expectedRevision"] <= _MAX_REVISION
        or type(payload["unlimitedGeminiQuota"]) is not bool
    ):
        raise HTTPException(422, "Invalid permission update request.", headers=_NO_STORE)
    return payload["expectedRevision"], payload["unlimitedGeminiQuota"]


def _apply_unlimited_update(
    store: PermissionStore,
    owner: str,
    *,
    expected_revision: int,
    unlimited_gemini_quota: bool,
    actor_owner: str,
) -> dict:
    member_doc = store.get_member_doc(owner)
    auth_account: VerifiedGoogleAccount | None = None
    if member_doc is None:
        perm_doc = store.get_permission_doc(owner)
        if perm_doc is None and not is_admin_owner(owner):
            auth_account = list_verified_google_users().get(owner)
        else:
            try:
                auth_account = list_verified_google_users().get(owner)
            except HTTPException:
                auth_account = None
    return store.update_unlimited_gemini_quota(
        owner,
        expected_revision=expected_revision,
        unlimited_gemini_quota=unlimited_gemini_quota,
        actor_owner=actor_owner,
        now=int(time.time()),
        auth_account=auth_account,
    )


@user_management_router.put("/users/{owner}/permissions")
async def update_user_permissions(
    owner: str,
    request: Request,
    admin: Admin,
) -> dict:
    checked_owner = _checked_owner_param(owner)
    expected_revision, unlimited_gemini_quota = await _read_permission_update(request)
    store = _resolve_permission_store(request, required=True)
    return await run_in_threadpool(
        _apply_unlimited_update,
        store,
        checked_owner,
        expected_revision=expected_revision,
        unlimited_gemini_quota=unlimited_gemini_quota,
        actor_owner=owner_key(admin.uid),
    )
