"""Deliver invitations and admin alerts through the configured, domain-scoped mail account."""

import http.client
import json
import os
import re
from datetime import UTC, datetime

INVITATION_FROM = "Foliocrew <invites@foliocrew.app>"
INVITATION_LINK = "https://hub.foliocrew.app/"


class DeliveryUnconfirmed(Exception):
    """The provider did not confirm the delivery request."""


def _resolve_origin() -> tuple[str, bool]:
    staging_origin = os.environ.get("FOLIOCREW_INVITATION_STAGING_ORIGIN")
    if staging_origin is None:
        return INVITATION_LINK, False
    project = os.environ.get("FIREBASE_PROJECT_ID", "")
    if (
        not re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", project)
        or staging_origin != f"https://{project}.web.app"
    ):
        raise DeliveryUnconfirmed
    return staging_origin + "/", True


def _send_resend_email(key: str, message: dict, delivery_key: str) -> str:
    connection = http.client.HTTPSConnection("api.resend.com", timeout=8)
    try:
        connection.request(
            "POST",
            "/emails",
            json.dumps(message, ensure_ascii=True).encode(),
            {
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
                "Idempotency-Key": delivery_key,
            },
        )
        response = connection.getresponse()
        if response.status != 200:
            raise DeliveryUnconfirmed
        raw = response.read(4097)
        if len(raw) > 4096:
            raise DeliveryUnconfirmed
        data = json.loads(raw)
        message_id = data.get("id") if isinstance(data, dict) else None
        if not isinstance(message_id, str) or not 1 <= len(message_id) <= 128:
            raise DeliveryUnconfirmed
        return message_id
    except (ValueError, OSError, http.client.HTTPException) as error:
        raise DeliveryUnconfirmed from error
    finally:
        connection.close()


def send_invitation(email: str, delivery_key: str) -> str:
    key = os.environ.get("FOLIOCREW_INVITATION_MAIL_KEY")
    if not key:
        raise DeliveryUnconfirmed
    link, is_staging = _resolve_origin()
    subject = "You’re invited to Foliocrew"
    text = "You’ve been invited to the Foliocrew workspace."
    if is_staging:
        subject = "[Staging] " + subject
        text = "This is a test invitation to the Foliocrew staging workspace."
    message = {
        "from": INVITATION_FROM,
        "to": [email],
        "subject": subject,
        "text": f"{text} Open {link} and sign in with the Google account that received this email.",
    }
    return _send_resend_email(key, message, delivery_key)


def send_invitation_request_alert(
    admin_email: str, requester_email: str, note: str, requested_at: int, delivery_key: str
) -> str:
    """Notify the workspace administrator of a new invitation request."""
    key = os.environ.get("FOLIOCREW_INVITATION_MAIL_KEY")
    if not key or not admin_email:
        raise DeliveryUnconfirmed
    base_link, is_staging = _resolve_origin()
    settings_link = base_link + "settings"
    prefix = "[Staging] " if is_staging else ""
    subject = f"{prefix}New Foliocrew invitation request: {requester_email}"
    requested_utc = datetime.fromtimestamp(requested_at, tz=UTC).strftime("%Y-%m-%d %H:%M:%S UTC")
    rendered_note = note if note else "(none)"
    text = (
        f"A visitor requested access to the Foliocrew workspace.\n\n"
        f"Gmail: {requester_email}\n"
        f"Requested at: {requested_utc}\n"
        f"Note: {rendered_note}\n\n"
        "Review and approve or dismiss this request in "
        f"Settings -> User management: {settings_link}"
    )
    message = {
        "from": INVITATION_FROM,
        "to": [admin_email],
        "subject": subject,
        "text": text,
    }
    return _send_resend_email(key, message, delivery_key)
