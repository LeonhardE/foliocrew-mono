"""Owner-managed Gmail invitations and retry-safe delivery in User Service."""

import asyncio
import hashlib
import os
import re
import time
from collections.abc import Callable
from functools import lru_cache
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from google.cloud import firestore
from pydantic import RootModel
from starlette.concurrency import run_in_threadpool

from folioview_shared.auth import CurrentUser, require_google_user
from folioview_shared.encrypted import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import strict_json_loads
from folioview_shared.firestore import BoundedTransaction
from folioview_shared.http import PrivateRoute
from folioview_shared.identity import owner_key
from folioview_shared.permissions import (
    PERM_MANAGE_USERS,
    default_owner_permissions,
    normalize_permissions,
)

from .private_resources.api import _require_private_workload, require_owner_proxy
from .resource_api import ResourceRoute, body
from .user_permissions import (
    PERMISSIONS,
    _valid_ascii_email,
    is_admin_uid,
    require_manage_users,
)
from .workspace_invitation_requests import (
    RATE_KEY,
    InvitationRequestStore,
    RequestRateLimited,
    sanitize_request_note,
    serialize_request,
    submit_invitation_request,
)
from .workspace_invite_delivery import DeliveryUnconfirmed, send_invitation

INVITATIONS = "user_workspace_invitations"
MEMBERS = "user_workspace_members"
PAGE_SIZE = 50
INVITATION_LIFETIME = 7 * 24 * 60 * 60
DELIVERY_RETRY_LIFETIME = 23 * 60 * 60
DELIVERY_LEASE = 30
EMAIL = re.compile(r"[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com", re.ASCII)
INVITATION_ID = re.compile(r"[0-9a-f]{64}", re.ASCII)
REVISION = re.compile(r"[0-9a-f]{32}", re.ASCII)
router = APIRouter(prefix="/api/v1/workspace-invitations", route_class=PrivateRoute)
internal = APIRouter(prefix="/internal/v2/workspace-invitations", route_class=ResourceRoute)
User = Annotated[CurrentUser, Depends(require_google_user)]


def gmail_address(value: object) -> str:
    if isinstance(value, str) and value.isascii() and len(value) <= 74:
        email = value.strip().lower()
        if EMAIL.fullmatch(email):
            return email
    raise HTTPException(422, "Enter the account’s primary Gmail address.")


def invitation_id(email: str) -> str:
    return hashlib.sha256(email.encode("ascii")).hexdigest()


def can_manage_invitations(user: CurrentUser) -> bool:
    return is_admin_uid(user.uid)


Admin = Annotated[CurrentUser, Depends(require_manage_users)]


def _checked_id(value: str) -> str:
    if not INVITATION_ID.fullmatch(value):
        raise HTTPException(404, "Invitation unavailable.")
    return value


def _serialize(row: dict, now: int) -> dict:
    status = row["status"]
    if status in ("sending", "send_failed", "invited") and row["expiresAt"] <= now:
        status = "expired"
    return {
        "id": invitation_id(row["email"]),
        "revision": row["deliveryKey"].removeprefix("workspace-invite/"),
        "email": row["email"],
        "status": status,
        "updatedAt": row["updatedAt"],
        "expiresAt": row["expiresAt"],
        "canRetry": status in ("send_failed", "sending")
        and row["leaseUntil"] <= now < row["deliveryStartedAt"] + DELIVERY_RETRY_LIFETIME,
        "canRevoke": status in ("send_failed", "sending", "invited"),
    }


class InvitationStore:
    def __init__(self, client):
        self.client = client
        self.collection = client.collection(INVITATIONS)

    def change(self, key: str, transform: Callable):
        reference = self.collection.document(key)

        @firestore.transactional
        def update(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            replacement, result = transform(row)
            if replacement is not None:
                transaction.set(reference, replacement)
            return result

        return update(BoundedTransaction(self.client, max_attempts=2))

    def delete_closed(self, key: str, revision: str, now: int) -> None:
        reference = self.collection.document(key)

        @firestore.transactional
        def operation(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            if row is None:
                return
            current = _serialize(row, now)
            if current["revision"] != revision or current["status"] not in ("revoked", "expired"):
                raise HTTPException(409, "Only the current closed invitation can be deleted.")
            transaction.delete(reference)

        operation(BoundedTransaction(self.client, max_attempts=2))

    def list(self, after: str | None) -> list[dict]:
        query = self.collection.order_by("__name__").limit(PAGE_SIZE + 1)
        if after is not None:
            query = query.start_after({"__name__": self.collection.document(after)})
        return [item.to_dict() for item in query.stream(retry=None, timeout=4)]

    def get(self, key: str) -> dict | None:
        return self.collection.document(key).get(retry=None, timeout=4).to_dict()

    def admit(self, uid: str, google_subject: str, email: str, now: int, *, bind: bool) -> bool:
        owner = owner_key(uid)
        membership = self.client.collection(MEMBERS).document(owner)
        invitation = self.collection.document(invitation_id(email))
        perm_ref = self.client.collection(PERMISSIONS).document(owner)

        @firestore.transactional
        def operation(transaction):
            refs = (membership, invitation, perm_ref) if bind else (membership, invitation)
            docs = [
                ref.get(transaction=transaction, retry=None, timeout=2).to_dict() for ref in refs
            ]
            member, invite = docs[0], docs[1]
            perm_doc = docs[2] if bind else None
            admitted = admission_allowed(member, invite, google_subject, now)
            if admitted and bind:
                if member is None:
                    transaction.set(
                        membership,
                        {
                            "googleSubject": google_subject,
                            "state": "active",
                            "joinedAt": now,
                            "invitationId": invitation.id,
                            "email": email,
                            "registrationSource": "invited",
                            "lastSignInAt": now,
                            "updatedAt": now,
                        },
                    )
                    transaction.set(
                        invitation,
                        {
                            **invite,
                            "status": "joined",
                            "updatedAt": now,
                            "joinedOwner": membership.id,
                            "joinedGoogleSubject": google_subject,
                        },
                    )
                else:
                    existing_source = member.get("registrationSource")
                    if existing_source not in ("invited", "pre_invitation"):
                        existing_source = (
                            "invited" if member.get("invitationId") else "pre_invitation"
                        )
                    updated_member = {
                        **member,
                        "email": email,
                        "registrationSource": existing_source,
                        "lastSignInAt": now,
                        "updatedAt": now,
                    }
                    if "joinedAt" not in updated_member:
                        updated_member["joinedAt"] = now
                    transaction.set(membership, updated_member)

                if perm_doc is None:
                    transaction.set(
                        perm_ref,
                        {
                            "ownerSubject": owner,
                            "permissions": list(default_owner_permissions(owner, is_admin=False)),
                            "revision": 1,
                            "seededAt": now,
                            "updatedAt": now,
                            "updatedBy": "system:bind",
                        },
                    )
            return admitted

        return operation(BoundedTransaction(self.client, max_attempts=2))

    def admit_admin(self, uid: str, google_subject: str, email: str, now: int) -> None:
        owner = owner_key(uid)
        membership = self.client.collection(MEMBERS).document(owner)
        perm_ref = self.client.collection(PERMISSIONS).document(owner)

        @firestore.transactional
        def operation(transaction):
            member, perm_doc = [
                ref.get(transaction=transaction, retry=None, timeout=2).to_dict()
                for ref in (membership, perm_ref)
            ]
            updated_member = {
                **(member or {}),
                "googleSubject": google_subject,
                "state": "active",
                "email": email,
                "registrationSource": "admin",
                "joinedAt": (member or {}).get("joinedAt", now),
                "lastSignInAt": now,
                "updatedAt": now,
            }
            transaction.set(membership, updated_member)

            if perm_doc is None:
                transaction.set(
                    perm_ref,
                    {
                        "ownerSubject": owner,
                        "permissions": list(default_owner_permissions(owner, is_admin=True)),
                        "revision": 1,
                        "seededAt": now,
                        "updatedAt": now,
                        "updatedBy": "system:bind",
                    },
                )
            else:
                existing = normalize_permissions(perm_doc.get("permissions", ()))
                if PERM_MANAGE_USERS not in existing:
                    next_perms = normalize_permissions((*existing, PERM_MANAGE_USERS))
                    revision = int(perm_doc.get("revision", 0)) + 1
                    transaction.set(
                        perm_ref,
                        {
                            "ownerSubject": owner,
                            "permissions": list(next_perms),
                            "revision": revision,
                            "seededAt": int(perm_doc.get("seededAt", now)),
                            "updatedAt": now,
                            "updatedBy": "system:bind",
                        },
                    )

        operation(BoundedTransaction(self.client, max_attempts=2))

    def has_membership(self, uid: str) -> bool:
        member = (
            self.client.collection(MEMBERS)
            .document(owner_key(uid))
            .get(retry=None, timeout=2)
            .to_dict()
        )
        return member is not None and member["state"] == "active"


def admission_allowed(member, invitation, google_subject: str, now: int) -> bool:
    if member is not None:
        return member["state"] == "active" and member["googleSubject"] == google_subject
    return (
        invitation is not None
        and invitation["status"] == "invited"
        and invitation["expiresAt"] > now
    )


@lru_cache(maxsize=2)
def _store(project: str, database: str) -> InvitationStore:
    return InvitationStore(firestore.Client(project=project, database=database))


@lru_cache(maxsize=2)
def _request_store(project: str, database: str) -> InvitationRequestStore:
    return InvitationRequestStore(firestore.Client(project=project, database=database))


def _checked_storage_target() -> tuple[str, str]:
    project = os.environ.get("FIREBASE_PROJECT_ID", "")
    database = os.environ.get("FIRESTORE_DATABASE", "")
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
        raise HTTPException(503, "Invitation storage is unavailable.")
    return project, database


def get_invitation_store() -> InvitationStore:
    return _store(*_checked_storage_target())


def get_invitation_request_store() -> InvitationRequestStore:
    return _request_store(*_checked_storage_target())


_DEFAULT_REQUEST_STORE_DEP = get_invitation_request_store
Store = Annotated[InvitationStore, Depends(get_invitation_store)]
RequestStore = Annotated[InvitationRequestStore, Depends(get_invitation_request_store)]


def _resolve_request_store(
    request: Request, store: InvitationStore
) -> InvitationRequestStore | None:
    override = request.app.dependency_overrides.get(_DEFAULT_REQUEST_STORE_DEP)
    if override is not None:
        return override()
    if get_invitation_request_store is not _DEFAULT_REQUEST_STORE_DEP:
        return get_invitation_request_store()
    if hasattr(store, "client"):
        return InvitationRequestStore(store.client)
    return None


def start_delivery(
    row: dict | None, email: str | None, now: int, lease: str, replace_revision: str | None = None
):
    if row is None and email is None:
        raise HTTPException(404, "Invitation unavailable.")
    if row is None and replace_revision is not None:
        raise HTTPException(409, "Invitation has changed. Refresh the list.")
    if row is not None:
        current = _serialize(row, now)
        if email is None:
            if current["revision"] != replace_revision or not current["canRetry"]:
                return None, (row, False)
            replacement = {
                **row,
                "status": "sending",
                "lease": lease,
                "leaseUntil": now + DELIVERY_LEASE,
                "updatedAt": now,
            }
            return replacement, (replacement, True)
        if current["revision"] != replace_revision or current["status"] not in (
            "expired",
            "revoked",
        ):
            return None, (row, False)
    replacement = {
        "email": email,
        "status": "sending",
        "deliveryKey": f"workspace-invite/{lease}",
        "deliveryStartedAt": now,
        "lease": lease,
        "leaseUntil": now + DELIVERY_LEASE,
        "expiresAt": now + INVITATION_LIFETIME,
        "updatedAt": now,
    }
    return replacement, (replacement, True)


def finish_delivery(
    row: dict | None, delivery_key: str, lease: str, message_id: str | None, now: int
):
    if row is None:
        raise HTTPException(404, "Invitation unavailable.")
    if row["deliveryKey"] != delivery_key:
        return None, row
    if message_id and not row.get("providerMessageId"):
        # All retries of this invitation use the same provider idempotency key.
        replacement = {**row, "providerMessageId": message_id}
        if row["status"] in ("sending", "send_failed"):
            replacement.update(status="invited", leaseUntil=now, updatedAt=now)
    elif message_id is None and row["status"] == "sending" and row["lease"] == lease:
        replacement = {**row, "status": "send_failed", "leaseUntil": now, "updatedAt": now}
    else:
        return None, row
    return replacement, replacement


def deliver(
    store: InvitationStore, key: str, email: str | None = None, replace_revision: str | None = None
) -> dict:
    if not os.environ.get("FOLIOCREW_INVITATION_MAIL_KEY"):
        raise HTTPException(503, "Invitation delivery is unavailable.")
    lease = uuid4().hex
    now = int(time.time())
    row, started = store.change(
        key, lambda before: start_delivery(before, email, now, lease, replace_revision)
    )
    if started:
        delivery_key = row["deliveryKey"]
        try:
            message_id = send_invitation(row["email"], delivery_key)
        except DeliveryUnconfirmed:
            message_id = None
        now = int(time.time())
        row = store.change(
            key, lambda before: finish_delivery(before, delivery_key, lease, message_id, now)
        )
    return _serialize(row, now)


def revoke(row: dict | None, now: int, revision: str):
    if row is None:
        raise HTTPException(404, "Invitation unavailable.")
    current = _serialize(row, now)
    if current["revision"] != revision or not current["canRevoke"]:
        return None, row
    replacement = {**row, "status": "revoked", "updatedAt": now}
    return replacement, replacement


@router.get("/capability")
def invitation_capability(user: User):
    return {"canManageInvitations": can_manage_invitations(user)}


@router.get("")
def list_invitations(admin: Admin, store: Store, after: str | None = None):
    rows = store.list(_checked_id(after) if after is not None else None)
    now = int(time.time())
    items = [_serialize(row, now) for row in rows[:PAGE_SIZE]]
    return {"items": items, "nextCursor": items[-1]["id"] if len(rows) > PAGE_SIZE else None}


async def read_invitation_request(request: Request) -> tuple[str, str | None]:
    if (
        request.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "application/json"
    ):
        raise HTTPException(415, "Expected JSON.")
    raw = bytearray()
    try:
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if len(raw) + len(chunk) > 512:
                    raise HTTPException(413, "Invitation request is too large.")
                raw.extend(chunk)
        payload = strict_json_loads(bytes(raw), max_bytes=512)
    except (ContractError, TimeoutError, ValueError) as error:
        raise HTTPException(422, "Invalid invitation request.") from error
    if type(payload) is not dict or set(payload) not in ({"email"}, {"email", "replaceRevision"}):
        raise HTTPException(422, "Invalid invitation request.")
    revision = payload.get("replaceRevision")
    if "replaceRevision" in payload and (
        not isinstance(revision, str) or not REVISION.fullmatch(revision)
    ):
        raise HTTPException(422, "Invalid invitation revision.")
    return gmail_address(payload["email"]), revision


@router.post("")
async def create_invitation(request: Request, admin: Admin, store: Store):
    email, revision = await read_invitation_request(request)
    result = await run_in_threadpool(deliver, store, invitation_id(email), email, revision)
    if result["status"] in ("invited", "sending"):
        req_store = _resolve_request_store(request, store)
        if req_store is not None:
            await run_in_threadpool(
                req_store.mark_approved_if_pending, result["id"], int(time.time())
            )
    return result


@router.get("/requests")
def list_invitation_requests(admin: Admin, req_store: RequestStore, after: str | None = None):
    rows = req_store.list_requests(_checked_id(after) if after is not None else None)
    items = [serialize_request(row) for row in rows[:PAGE_SIZE]]
    return {"items": items, "nextCursor": items[-1]["id"] if len(rows) > PAGE_SIZE else None}


@router.post("/requests/{key}/{revision}/approve")
async def approve_invitation_request(
    key: str,
    revision: str,
    admin: Admin,
    store: Store,
    req_store: RequestStore,
):
    checked_key = _checked_id(key)
    if not REVISION.fullmatch(revision):
        raise HTTPException(404, "Invitation request unavailable.")
    req_row = await run_in_threadpool(req_store.get_request, checked_key)
    if req_row is None:
        raise HTTPException(404, "Invitation request unavailable.")
    if req_row.get("revision") != revision or req_row.get("status") != "pending":
        raise HTTPException(409, "Invitation request has changed. Refresh the list.")
    existing = await run_in_threadpool(store.get, checked_key)
    now = int(time.time())
    replace_revision = None
    retry_revision = None
    if existing is not None:
        current = _serialize(existing, now)
        if current["status"] in ("expired", "revoked"):
            replace_revision = current["revision"]
        elif current["canRetry"]:
            retry_revision = current["revision"]
    if retry_revision is not None:
        invitation = await run_in_threadpool(deliver, store, checked_key, None, retry_revision)
    else:
        invitation = await run_in_threadpool(
            deliver, store, checked_key, req_row["email"], replace_revision
        )
    updated_request = await run_in_threadpool(
        req_store.mark_status, checked_key, revision, "approved", int(time.time())
    )
    return {"request": serialize_request(updated_request), "invitation": invitation}


@router.post("/requests/{key}/{revision}/dismiss")
def dismiss_invitation_request(
    key: str,
    revision: str,
    admin: Admin,
    req_store: RequestStore,
):
    checked_key = _checked_id(key)
    if not REVISION.fullmatch(revision):
        raise HTTPException(404, "Invitation request unavailable.")
    updated = req_store.mark_status(checked_key, revision, "dismissed", int(time.time()))
    return serialize_request(updated)


@router.delete("/requests/{key}/{revision}", status_code=204)
def delete_closed_invitation_request(
    key: str,
    revision: str,
    admin: Admin,
    req_store: RequestStore,
):
    checked_key = _checked_id(key)
    if not REVISION.fullmatch(revision):
        raise HTTPException(404, "Invitation request unavailable.")
    req_store.delete_closed_request(checked_key, revision)
    return Response(status_code=204)


@router.post("/{key}/{revision}/retry")
def retry_invitation(key: str, revision: str, admin: Admin, store: Store):
    if not REVISION.fullmatch(revision):
        raise HTTPException(404, "Invitation unavailable.")
    return deliver(store, _checked_id(key), replace_revision=revision)


@router.post("/{key}/{revision}/revoke")
def revoke_invitation(key: str, revision: str, admin: Admin, store: Store):
    if not REVISION.fullmatch(revision):
        raise HTTPException(404, "Invitation unavailable.")
    now = int(time.time())
    return _serialize(store.change(_checked_id(key), lambda row: revoke(row, now, revision)), now)


@router.delete("/{key}/{revision}", status_code=204)
def delete_closed_invitation(key: str, revision: str, admin: Admin, store: Store):
    if not REVISION.fullmatch(revision):
        raise HTTPException(404, "Invitation unavailable.")
    store.delete_closed(_checked_id(key), revision, int(time.time()))
    return Response(status_code=204)


@router.get("/workspace-access")
def workspace_access(user: User):
    configured = os.environ.get("FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED") == "1"
    return {
        "restricted": configured,
        "admitted": not configured
        or can_manage_invitations(user)
        or get_invitation_store().has_membership(user.uid),
    }


def require_workspace_member(user: User) -> None:
    if not workspace_access(user)["admitted"]:
        raise HTTPException(403, "A workspace invitation is required.")


@internal.post("/requests")
async def receive_invitation_request(request: Request, response: Response):
    if (
        os.environ.get("FOLIOCREW_INVITATIONS_ENABLED") != "1"
        or os.environ.get("FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED") != "1"
    ):
        raise ContractError("not_found")
    require_owner_proxy(request)
    payload = (await body(request, RootModel[dict[str, object]], maximum=3072)).root
    keys = set(payload)
    if (
        keys
        not in (
            {"contractVersion", "email", "rateKey"},
            {"contractVersion", "email", "note", "rateKey"},
        )
        or payload["contractVersion"] != CONTRACT_VERSION
        or not isinstance(payload["rateKey"], str)
        or not RATE_KEY.fullmatch(payload["rateKey"])
    ):
        raise ContractError("invalid_envelope")
    try:
        email = gmail_address(payload["email"])
    except HTTPException:
        raise ContractError("invalid_envelope") from None
    note = sanitize_request_note(payload.get("note"))
    req_store = get_invitation_request_store()
    try:
        await run_in_threadpool(
            submit_invitation_request, req_store, email, note, payload["rateKey"]
        )
    except RequestRateLimited:
        return JSONResponse(
            status_code=429,
            content={"code": "rate_limited"},
            headers={"Cache-Control": "no-store", "X-FolioView-Contract": CONTRACT_VERSION},
        )
    return JSONResponse(
        status_code=202,
        content={"accepted": True},
        headers={"Cache-Control": "no-store", "X-FolioView-Contract": CONTRACT_VERSION},
    )


@internal.post("/{action}")
async def assess_sign_in(request: Request, response: Response, action: Literal["check", "bind"]):
    if os.environ.get("FOLIOCREW_INVITATIONS_ENABLED") != "1":
        raise ContractError("not_found")
    _require_private_workload(
        request,
        header="authorization",
        audience_env="USER_SERVICE_AUDIENCE",
        caller_env="USER_INVITATION_AUTH_CALLER",
    )
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-FolioView-Contract"] = CONTRACT_VERSION
    event = (await body(request, RootModel[dict[str, object]], maximum=1024)).root
    if (
        set(event) != {"contractVersion", "uid", "email", "emailVerified", "provider", "subject"}
        or event["contractVersion"] != CONTRACT_VERSION
        or event["provider"] != "google.com"
        or event["emailVerified"] is not True
        or any(
            not isinstance(event[field], str)
            or not 1 <= len(event[field]) <= 128
            or not event[field].isascii()
            or any(character.isspace() for character in event[field])
            for field in ("uid", "subject")
        )
    ):
        raise ContractError("insufficient_scope")
    user = CurrentUser(uid=event["uid"], email=None, displayName=None, photoURL=None)
    if can_manage_invitations(user):
        if action == "bind":
            admin_email = _valid_ascii_email(event["email"])
            if admin_email is None:
                raise ContractError("insufficient_scope")
            store = get_invitation_store()
            if hasattr(store, "admit_admin"):
                await run_in_threadpool(
                    store.admit_admin,
                    user.uid,
                    event["subject"],
                    admin_email,
                    int(time.time()),
                )
        return {"admitted": True}
    try:
        email = gmail_address(event["email"])
    except HTTPException:
        raise ContractError("insufficient_scope") from None
    admitted = await run_in_threadpool(
        get_invitation_store().admit,
        user.uid,
        event["subject"],
        email,
        int(time.time()),
        bind=action == "bind",
    )
    return {"admitted": admitted}
