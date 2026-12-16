"""Idempotent User-service backfill for workspace member directory and default permissions."""

import argparse
import hashlib
import json
import os
import re
import sys
import time
from collections import Counter
from collections.abc import Iterable

import firebase_admin
from firebase_admin import auth as firebase_auth
from google.cloud import firestore

from folioview_shared.firestore import BoundedTransaction
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    PERM_MANAGE_USERS,
    default_owner_permissions,
    is_owner_subject,
    normalize_permissions,
)

from .user_permissions import (
    MAX_AUTH_DIRECTORY_USERS,
    MEMBERS,
    PERMISSIONS,
    VerifiedGoogleAccount,
    extract_verified_google_user,
)

_PROJECT_ID = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", re.ASCII)
_GMAIL_ADDRESS = re.compile(r"[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com", re.ASCII)
_INVITATIONS = "user_workspace_invitations"


def _invitation_doc_id(email: str) -> str:
    return hashlib.sha256(email.encode("ascii")).hexdigest()


def _iter_firebase_auth_users(project: str) -> list[object]:
    app = firebase_admin.initialize_app(options={"projectId": project, "httpTimeout": 15})
    records: list[object] = []
    page = firebase_auth.list_users(max_results=1000, app=app)
    while page is not None:
        for record in page.users:
            records.append(record)
            if len(records) >= MAX_AUTH_DIRECTORY_USERS:
                return records
        if not page.has_next_page:
            break
        page = page.get_next_page()
    return records


def _plan_member_update(
    account: VerifiedGoogleAccount,
    member_doc: dict | None,
    *,
    is_admin: bool,
    joined_invitation_id: str | None,
    now: int,
) -> tuple[str, str, dict | None]:
    if is_admin:
        registration_source = "admin"
    elif (member_doc or {}).get("registrationSource") in ("invited", "pre_invitation"):
        registration_source = member_doc["registrationSource"]
    elif (member_doc or {}).get("invitationId") or joined_invitation_id is not None:
        registration_source = "invited"
    else:
        registration_source = "pre_invitation"

    if member_doc is None:
        joined_at = account.created_at or now
        desired = {
            "googleSubject": account.google_subject,
            "state": "active",
            "email": account.email,
            "registrationSource": registration_source,
            "joinedAt": joined_at,
            "lastSignInAt": account.last_sign_in_at or joined_at,
            "updatedAt": now,
        }
        if account.display_name is not None:
            desired["displayName"] = account.display_name
        if joined_invitation_id is not None and not is_admin:
            desired["invitationId"] = joined_invitation_id
        return registration_source, "create", desired

    desired = dict(member_doc)
    if not desired.get("googleSubject"):
        desired["googleSubject"] = account.google_subject
    if not desired.get("state"):
        desired["state"] = "active"
    desired["email"] = account.email
    desired["registrationSource"] = registration_source
    if not desired.get("joinedAt"):
        desired["joinedAt"] = account.created_at or now
    if account.display_name is not None:
        desired["displayName"] = account.display_name
    if joined_invitation_id is not None and not is_admin and not desired.get("invitationId"):
        desired["invitationId"] = joined_invitation_id

    existing_last_sign_in = desired.get("lastSignInAt")
    candidates = [
        value
        for value in (existing_last_sign_in, account.last_sign_in_at)
        if type(value) is int and value > 0
    ]
    if candidates:
        desired["lastSignInAt"] = max(candidates)

    before_cmp = {k: v for k, v in member_doc.items() if k != "updatedAt"}
    after_cmp = {k: v for k, v in desired.items() if k != "updatedAt"}
    if before_cmp == after_cmp:
        return registration_source, "unchanged", None
    desired["updatedAt"] = now
    return registration_source, "update", desired


def _plan_permission_update(
    owner: str,
    perm_doc: dict | None,
    *,
    is_admin: bool,
    now: int,
) -> tuple[str, dict | None]:
    if perm_doc is None:
        desired_scopes = list(default_owner_permissions(owner, is_admin=is_admin))
        return "create", {
            "ownerSubject": owner,
            "permissions": desired_scopes,
            "revision": 1,
            "seededAt": now,
            "updatedAt": now,
            "updatedBy": "system:backfill",
        }

    # Never overwrite existing unlimited:gemini_quota:* or customized owner resource scopes.
    raw_scopes = perm_doc.get("permissions")
    existing = normalize_permissions(raw_scopes) if type(raw_scopes) is list else ()
    adjusted = [scope for scope in existing if scope != PERM_MANAGE_USERS]
    if is_admin:
        adjusted.append(PERM_MANAGE_USERS)
    target_scopes = list(normalize_permissions(adjusted))
    revision = perm_doc.get("revision")
    needs_update = (
        perm_doc.get("ownerSubject") != owner
        or raw_scopes != target_scopes
        or type(revision) is not int
        or revision < 1
    )
    if not needs_update:
        return "unchanged", None
    next_revision = (revision if type(revision) is int and revision >= 0 else 0) + 1
    seeded_at = perm_doc.get("seededAt")
    return "update", {
        "ownerSubject": owner,
        "permissions": target_scopes,
        "revision": next_revision,
        "seededAt": seeded_at if type(seeded_at) is int and seeded_at > 0 else now,
        "updatedAt": now,
        "updatedBy": "system:backfill",
    }


def backfill_users(
    auth_records: Iterable[object],
    client,
    *,
    admin_owner_subject: str,
    apply: bool,
    now: int | None = None,
) -> dict:
    """Idempotently backfill ``user_workspace_members`` and ``user_permissions``."""
    if not is_owner_subject(admin_owner_subject):
        raise ValueError("admin_owner_subject must be a 64-character lowercase hex SHA-256 digest.")

    effective_now = int(time.time()) if now is None else int(now)
    accounts: dict[str, VerifiedGoogleAccount] = {}
    scanned = 0
    skipped = 0
    for record in auth_records:
        scanned += 1
        extracted = extract_verified_google_user(record)
        if extracted is None:
            skipped += 1
            continue
        accounts[extracted.owner_subject] = extracted

    if admin_owner_subject not in accounts:
        raise ValueError(
            "Administrator owner subject was not found among verified Google Firebase Auth users."
        )

    members_col = client.collection(MEMBERS)
    perms_col = client.collection(PERMISSIONS)
    invites_col = client.collection(_INVITATIONS)

    by_source: Counter[str] = Counter()
    member_counts: Counter[str] = Counter()
    perm_counts: Counter[str] = Counter()

    for owner in sorted(accounts):
        account = accounts[owner]
        is_admin = owner == admin_owner_subject
        member_ref = members_col.document(owner)
        perm_ref = perms_col.document(owner)
        invite_ref = (
            invites_col.document(_invitation_doc_id(account.email))
            if not is_admin and _GMAIL_ADDRESS.fullmatch(account.email)
            else None
        )

        @firestore.transactional
        def sync_owner(
            transaction,
            *,
            _owner=owner,
            _account=account,
            _is_admin=is_admin,
            _member_ref=member_ref,
            _perm_ref=perm_ref,
            _invite_ref=invite_ref,
        ):
            member_doc = _member_ref.get(transaction=transaction, retry=None, timeout=4).to_dict()
            perm_doc = _perm_ref.get(transaction=transaction, retry=None, timeout=4).to_dict()
            invite_doc = (
                _invite_ref.get(transaction=transaction, retry=None, timeout=4).to_dict()
                if _invite_ref is not None
                else None
            )
            joined_invite_id = (
                _invite_ref.id
                if invite_doc is not None and invite_doc.get("status") == "joined"
                else None
            )
            source, m_action, next_member = _plan_member_update(
                _account,
                member_doc,
                is_admin=_is_admin,
                joined_invitation_id=joined_invite_id,
                now=effective_now,
            )
            p_action, next_perm = _plan_permission_update(
                _owner,
                perm_doc,
                is_admin=_is_admin,
                now=effective_now,
            )
            if apply:
                if next_member is not None:
                    transaction.set(_member_ref, next_member)
                if next_perm is not None:
                    transaction.set(_perm_ref, next_perm)
            return source, m_action, p_action

        source, m_action, p_action = sync_owner(BoundedTransaction(client, max_attempts=2))
        by_source[source] += 1
        member_counts[m_action] += 1
        perm_counts[p_action] += 1

    pending_writes = (
        member_counts["create"]
        + member_counts["update"]
        + perm_counts["create"]
        + perm_counts["update"]
    )
    return {
        "database": "user-data",
        "mode": "apply" if apply else "dry_run",
        "scannedAuthUsers": scanned,
        "eligibleGoogleUsers": len(accounts),
        "skippedAuthAccounts": skipped,
        "bySource": {
            "admin": by_source["admin"],
            "invited": by_source["invited"],
            "pre_invitation": by_source["pre_invitation"],
        },
        "membersCreated": member_counts["create"],
        "membersUpdated": member_counts["update"],
        "membersUnchanged": member_counts["unchanged"],
        "permissionsCreated": perm_counts["create"],
        "permissionsUpdated": perm_counts["update"],
        "permissionsUnchanged": perm_counts["unchanged"],
        "pendingWrites": pending_writes,
    }


def _resolve_admin_owner_subject(args) -> str:
    uid = args.admin_uid or os.getenv("FOLIOCREW_INVITATION_ADMIN_UID", "").strip()
    if args.admin_owner_subject and not is_owner_subject(args.admin_owner_subject):
        raise ValueError("Invalid --admin-owner-subject; expected 64 lowercase hex characters.")
    if args.admin_owner_subject and uid:
        if owner_key(uid) != args.admin_owner_subject:
            raise ValueError("--admin-owner-subject conflicts with --admin-uid / env admin UID.")
        return args.admin_owner_subject
    if args.admin_owner_subject:
        return args.admin_owner_subject
    if uid:
        return owner_key(uid)
    raise ValueError(
        "Provide --admin-owner-subject, --admin-uid, or FOLIOCREW_INVITATION_ADMIN_UID."
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--database", required=True, choices=["user-data"])
    parser.add_argument("--admin-owner-subject")
    parser.add_argument("--admin-uid")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    if not _PROJECT_ID.fullmatch(args.project):
        parser.error("Invalid GCP project ID.")
    if os.getenv("FIRESTORE_EMULATOR_HOST") or os.getenv("FIREBASE_AUTH_EMULATOR_HOST"):
        parser.error("Refusing to run user permission backfill against emulators.")

    admin_owner_subject = _resolve_admin_owner_subject(args)
    records = _iter_firebase_auth_users(args.project)
    client = firestore.Client(project=args.project, database=args.database)
    try:
        summary = backfill_users(
            records,
            client,
            admin_owner_subject=admin_owner_subject,
            apply=args.apply,
        )
    finally:
        client.close()
    print(json.dumps(summary, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"User permission backfill failed: {type(error).__name__}")
