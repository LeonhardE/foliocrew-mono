"""Isolated invitation request intake, anti-abuse quotas, and admin alerting."""

import hashlib
import os
import re
import time
from datetime import UTC, datetime
from threading import Lock
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from firebase_admin import auth as firebase_auth
from google.cloud import firestore

from folioview_shared.auth import _get_firebase_app
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.firestore import BoundedTransaction

from .workspace_invite_delivery import DeliveryUnconfirmed, send_invitation_request_alert

INVITATIONS = "user_workspace_invitations"
INVITATION_REQUESTS = "user_workspace_invitation_requests"
INVITATION_REQUEST_QUOTAS = "user_workspace_invitation_request_quotas"
PAGE_SIZE = 50
REQUEST_NOTE_MAX_LEN = 280
REQUEST_RATE_LIMIT_PER_HOUR = 3
REQUEST_NOTIFY_COOLDOWN = 7 * 24 * 60 * 60
REQUEST_DAILY_ADMIN_ALERT_CAP = 20
ADMIN_EMAIL_CACHE_TTL = 15 * 60
RATE_KEY = re.compile(r"[0-9a-f]{64}", re.ASCII)
REQUEST_STATUSES = ("pending", "approved", "dismissed")
NOTIFICATION_STATUSES = ("pending", "notified", "notify_failed", "cap_reached")

_admin_email_lock = Lock()
_admin_email_cache: dict[tuple[str, str], tuple[str, float]] = {}


class RequestRateLimited(Exception):
    """The caller exceeded the hourly request quota."""


def _invitation_id(email: str) -> str:
    return hashlib.sha256(email.encode("ascii")).hexdigest()


def clear_admin_email_cache() -> None:
    """Clear the cached administrator email address."""
    with _admin_email_lock:
        _admin_email_cache.clear()


def sanitize_request_note(value: object) -> str:
    """Validate and normalize an optional plain-text requester note."""
    if value is None:
        return ""
    if not isinstance(value, str) or len(value) > 560:
        raise ContractError("invalid_envelope")
    normalized = value.replace("\r\n", "\n").replace("\r", "\n")
    if any(
        (ord(char) < 32 and char not in ("\n", "\t")) or ord(char) == 127 for char in normalized
    ):
        raise ContractError("invalid_envelope")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in normalized.split("\n")]
    cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    if len(cleaned) > REQUEST_NOTE_MAX_LEN:
        raise ContractError("invalid_envelope")
    return cleaned


def resolve_admin_email() -> str | None:
    """Resolve and cache the verified Google email of FOLIOCREW_INVITATION_ADMIN_UID."""
    admin_uid = os.environ.get("FOLIOCREW_INVITATION_ADMIN_UID", "").strip()
    project = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
    if not admin_uid or not project:
        return None
    cache_key = (project, admin_uid)
    now_mono = time.monotonic()
    with _admin_email_lock:
        cached = _admin_email_cache.get(cache_key)
        if cached is not None and cached[1] > now_mono:
            return cached[0]
    try:
        app = _get_firebase_app()
        record = firebase_auth.get_user(admin_uid, app=app)
    except Exception:
        return None
    email = getattr(record, "email", None)
    google = [
        provider
        for provider in (getattr(record, "provider_data", None) or ())
        if getattr(provider, "provider_id", None) == "google.com"
    ]
    if (
        getattr(record, "disabled", False)
        or getattr(record, "email_verified", False) is not True
        or not isinstance(email, str)
        or not email.isascii()
        or not 1 <= len(email) <= 254
        or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in email)
        or len(google) != 1
        or (getattr(google[0], "email", None) or "").lower() != email.lower()
    ):
        return None
    resolved = email.strip().lower()
    with _admin_email_lock:
        _admin_email_cache[cache_key] = (resolved, time.monotonic() + ADMIN_EMAIL_CACHE_TTL)
    return resolved


def serialize_request(row: dict) -> dict:
    """Return the sanitized admin-facing view of an invitation request."""
    return {
        "id": _invitation_id(row["email"]),
        "revision": row["revision"],
        "email": row["email"],
        "note": row.get("note", ""),
        "status": row["status"],
        "notificationStatus": row.get("notificationStatus", "pending"),
        "requestCount": int(row.get("requestCount", 1)),
        "createdAt": int(row["createdAt"]),
        "updatedAt": int(row["updatedAt"]),
    }


class InvitationRequestStore:
    """Firestore-backed store for untrusted invitation requests and anti-abuse quotas."""

    def __init__(self, client):
        self.client = client
        self.requests = client.collection(INVITATION_REQUESTS)
        self.invitations = client.collection(INVITATIONS)
        self.quotas = client.collection(INVITATION_REQUEST_QUOTAS)

    def _increment_bounded_quota(self, doc_id: str, limit: int, expires_at: int, now: int) -> bool:
        reference = self.quotas.document(doc_id)

        @firestore.transactional
        def operation(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            count = int(row.get("count", 0)) if row is not None else 0
            if count >= limit:
                return False
            transaction.set(
                reference,
                {
                    "count": count + 1,
                    "updatedAt": now,
                    "expiresAt": expires_at,
                },
            )
            return True

        return operation(BoundedTransaction(self.client, max_attempts=2))

    def consume_client_quota(self, rate_key: str, now: int) -> None:
        hour_bucket = now // 3600
        allowed = self._increment_bounded_quota(
            f"client_{hour_bucket}_{rate_key}",
            REQUEST_RATE_LIMIT_PER_HOUR,
            (hour_bucket + 2) * 3600,
            now,
        )
        if not allowed:
            raise RequestRateLimited

    def consume_daily_alert_quota(self, now: int) -> bool:
        utc_day = datetime.fromtimestamp(now, tz=UTC).strftime("%Y-%m-%d")
        return self._increment_bounded_quota(
            f"day_{utc_day}",
            REQUEST_DAILY_ADMIN_ALERT_CAP,
            now + 48 * 3600,
            now,
        )

    def upsert_request(
        self, email: str, note: str, now: int, revision: str
    ) -> tuple[dict | None, bool]:
        key = _invitation_id(email)
        invite_ref = self.invitations.document(key)
        request_ref = self.requests.document(key)

        @firestore.transactional
        def operation(transaction):
            invite, existing = [
                ref.get(transaction=transaction, retry=None, timeout=4).to_dict()
                for ref in (invite_ref, request_ref)
            ]
            if invite is not None and (
                invite.get("status") == "joined"
                or (
                    invite.get("status") in ("sending", "invited")
                    and int(invite.get("expiresAt", 0)) > now
                )
            ):
                return None, False

            if existing is not None:
                status = existing.get("status")
                last_notified = int(existing.get("lastNotifiedAt", 0))
                updated_at = int(existing.get("updatedAt", 0))
                if status == "dismissed" and now - updated_at < REQUEST_NOTIFY_COOLDOWN:
                    return existing, False
                if status == "pending":
                    within_cooldown = (
                        last_notified > 0 and (now - last_notified) < REQUEST_NOTIFY_COOLDOWN
                    )
                    recent_attempt = (
                        existing.get("notificationStatus") in ("notify_failed", "cap_reached")
                        and (now - updated_at) < 300
                    )
                    should_notify = not within_cooldown and not recent_attempt
                    replacement = {
                        **existing,
                        "note": note if note else existing.get("note", ""),
                        "requestCount": int(existing.get("requestCount", 1)) + 1,
                        "updatedAt": now,
                    }
                    if should_notify:
                        replacement["adminDeliveryKey"] = f"workspace-invite-request/{revision}"
                        replacement["notificationStatus"] = "pending"
                    transaction.set(request_ref, replacement)
                    return replacement, should_notify

            replacement = {
                "email": email,
                "note": note,
                "status": "pending",
                "revision": revision,
                "createdAt": now,
                "updatedAt": now,
                "requestCount": 1,
                "lastNotifiedAt": 0,
                "notificationStatus": "pending",
                "adminDeliveryKey": f"workspace-invite-request/{revision}",
            }
            transaction.set(request_ref, replacement)
            return replacement, True

        return operation(BoundedTransaction(self.client, max_attempts=2))

    def record_notification_outcome(
        self, key: str, delivery_key: str, status: str, message_id: str | None, now: int
    ) -> None:
        reference = self.requests.document(key)

        @firestore.transactional
        def operation(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            if row is None or row.get("adminDeliveryKey") != delivery_key:
                return
            replacement = {**row, "notificationStatus": status, "updatedAt": now}
            if status == "notified" and message_id:
                replacement["lastNotifiedAt"] = now
                replacement["adminProviderMessageId"] = message_id
            transaction.set(reference, replacement)

        operation(BoundedTransaction(self.client, max_attempts=2))

    def list_requests(self, after: str | None) -> list[dict]:
        query = self.requests.order_by("__name__").limit(PAGE_SIZE + 1)
        if after is not None:
            query = query.start_after({"__name__": self.requests.document(after)})
        return [item.to_dict() for item in query.stream(retry=None, timeout=4)]

    def get_request(self, key: str) -> dict | None:
        return self.requests.document(key).get(retry=None, timeout=4).to_dict()

    def mark_status(
        self, key: str, revision: str, target_status: Literal["approved", "dismissed"], now: int
    ) -> dict:
        reference = self.requests.document(key)

        @firestore.transactional
        def operation(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            if row is None:
                raise HTTPException(404, "Invitation request unavailable.")
            if row["revision"] != revision or row["status"] != "pending":
                raise HTTPException(409, "Invitation request has changed. Refresh the list.")
            replacement = {**row, "status": target_status, "updatedAt": now}
            transaction.set(reference, replacement)
            return replacement

        return operation(BoundedTransaction(self.client, max_attempts=2))

    def mark_approved_if_pending(self, key: str, now: int) -> None:
        reference = self.requests.document(key)

        @firestore.transactional
        def operation(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            if row is None or row.get("status") != "pending":
                return
            transaction.set(reference, {**row, "status": "approved", "updatedAt": now})

        operation(BoundedTransaction(self.client, max_attempts=2))

    def delete_closed_request(self, key: str, revision: str) -> None:
        reference = self.requests.document(key)

        @firestore.transactional
        def operation(transaction):
            row = reference.get(transaction=transaction, retry=None, timeout=4).to_dict()
            if row is None:
                return
            if row["revision"] != revision or row["status"] not in ("approved", "dismissed"):
                raise HTTPException(
                    409, "Only the current closed invitation request can be deleted."
                )
            transaction.delete(reference)

        operation(BoundedTransaction(self.client, max_attempts=2))


def submit_invitation_request(
    store: InvitationRequestStore, email: str, note: str, rate_key: str
) -> None:
    """Accept an unauthenticated invitation request with anti-abuse & zero-enumeration guards."""
    now = int(time.time())
    store.consume_client_quota(rate_key, now)
    row, should_notify = store.upsert_request(email, note, now, uuid4().hex)
    if row is None or not should_notify:
        return
    key = _invitation_id(email)
    delivery_key = row["adminDeliveryKey"]
    if not store.consume_daily_alert_quota(now):
        store.record_notification_outcome(key, delivery_key, "cap_reached", None, int(time.time()))
        return
    admin_email = resolve_admin_email()
    if not admin_email:
        store.record_notification_outcome(
            key, delivery_key, "notify_failed", None, int(time.time())
        )
        return
    try:
        message_id = send_invitation_request_alert(
            admin_email,
            row["email"],
            row.get("note", ""),
            int(row["createdAt"]),
            delivery_key,
        )
    except DeliveryUnconfirmed:
        message_id = None
    outcome = "notified" if message_id else "notify_failed"
    store.record_notification_outcome(key, delivery_key, outcome, message_id, int(time.time()))
