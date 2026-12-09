"""Tests for invitation request intake, quotas, admin alerts, approval, and erasure."""

import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import account_erasure as erasure
from app import workspace_invitation_requests as reqs
from app import workspace_invitations as invites
from app import workspace_invite_delivery as delivery
from app.invitation_erasure import InvitationReviewRequired
from app.main import app
from app.workspace_invite_delivery import DeliveryUnconfirmed
from folioview_shared import auth
from folioview_shared.encrypted import CONTRACT_VERSION

API = "/api/v1/workspace-invitations"
REQUESTS_API = f"{API}/requests"
INTERNAL_REQUESTS = "/internal/v2/workspace-invitations/requests"
ADMIN = "test-admin-uid"
ADMIN_EMAIL = "owner.admin@gmail.com"
REQUESTER_EMAIL = "visitor.requester@gmail.com"
RATE_KEY = "a" * 64
BEARER = {"Authorization": "Bearer test-id-token"}
NOW = 1_800_000_000


class MemoryCombinedStore:
    def __init__(self):
        self.invites = {}
        self.members = {}
        self.requests = {}
        self.client_quotas = {}
        self.daily_quotas = {}
        self.lock = Lock()

    # InvitationStore interface
    def change(self, key, transform):
        with self.lock:
            row, result = transform(deepcopy(self.invites.get(key)))
            if row is not None:
                self.invites[key] = deepcopy(row)
        return result

    def get(self, key):
        with self.lock:
            return deepcopy(self.invites.get(key))

    def list(self, after):
        with self.lock:
            return [
                deepcopy(self.invites[key])
                for key in sorted(self.invites)
                if after is None or key > after
            ]

    def has_membership(self, uid):
        return self.members.get(uid, {}).get("state") == "active"

    # InvitationRequestStore interface
    def consume_client_quota(self, rate_key, now):
        bucket = (now // 3600, rate_key)
        with self.lock:
            count = self.client_quotas.get(bucket, 0)
            if count >= reqs.REQUEST_RATE_LIMIT_PER_HOUR:
                raise reqs.RequestRateLimited
            self.client_quotas[bucket] = count + 1

    def consume_daily_alert_quota(self, now):
        day = datetime.fromtimestamp(now, tz=UTC).strftime("%Y-%m-%d")
        with self.lock:
            count = self.daily_quotas.get(day, 0)
            if count >= reqs.REQUEST_DAILY_ADMIN_ALERT_CAP:
                return False
            self.daily_quotas[day] = count + 1
            return True

    def upsert_request(self, email, note, now, revision):
        key = invites.invitation_id(email)
        with self.lock:
            invite = self.invites.get(key)
            if invite is not None and (
                invite.get("status") == "joined"
                or (
                    invite.get("status") in ("sending", "invited")
                    and int(invite.get("expiresAt", 0)) > now
                )
            ):
                return None, False
            existing = self.requests.get(key)
            if existing is not None:
                status = existing.get("status")
                last_notified = int(existing.get("lastNotifiedAt", 0))
                updated_at = int(existing.get("updatedAt", 0))
                if status == "dismissed" and now - updated_at < reqs.REQUEST_NOTIFY_COOLDOWN:
                    return deepcopy(existing), False
                if status == "pending":
                    within_cooldown = (
                        last_notified > 0 and (now - last_notified) < reqs.REQUEST_NOTIFY_COOLDOWN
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
                    self.requests[key] = deepcopy(replacement)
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
            self.requests[key] = deepcopy(replacement)
            return replacement, True

    def record_notification_outcome(self, key, delivery_key, status, message_id, now):
        with self.lock:
            row = self.requests.get(key)
            if row is None or row.get("adminDeliveryKey") != delivery_key:
                return
            row["notificationStatus"] = status
            row["updatedAt"] = now
            if status == "notified" and message_id:
                row["lastNotifiedAt"] = now
                row["adminProviderMessageId"] = message_id

    def list_requests(self, after):
        with self.lock:
            return [
                deepcopy(self.requests[key])
                for key in sorted(self.requests)
                if after is None or key > after
            ]

    def get_request(self, key):
        with self.lock:
            return deepcopy(self.requests.get(key))

    def mark_status(self, key, revision, target_status, now):
        with self.lock:
            row = self.requests.get(key)
            if row is None:
                raise HTTPException(404, "Invitation request unavailable.")
            if row["revision"] != revision or row["status"] != "pending":
                raise HTTPException(409, "Invitation request has changed. Refresh the list.")
            row["status"] = target_status
            row["updatedAt"] = now
            return deepcopy(row)

    def mark_approved_if_pending(self, key, now):
        with self.lock:
            row = self.requests.get(key)
            if row is not None and row.get("status") == "pending":
                row["status"] = "approved"
                row["updatedAt"] = now

    def delete_closed_request(self, key, revision):
        with self.lock:
            row = self.requests.get(key)
            if row is None:
                return
            if row["revision"] != revision or row["status"] not in ("approved", "dismissed"):
                raise HTTPException(
                    409, "Only the current closed invitation request can be deleted."
                )
            del self.requests[key]


class WorkspaceInvitationRequestDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "FIREBASE_PROJECT_ID": "fixture-invite-staging",
                    "FOLIOCREW_INVITATION_MAIL_KEY": "mock-provider-credential",
                },
                clear=True,
            )
        )
        self.transport = self.enterContext(patch.object(delivery.http.client, "HTTPSConnection"))
        result = self.transport.return_value.getresponse.return_value
        result.status = 200
        result.read.return_value = b'{"id":"alert-msg-1"}'

    def test_admin_alert_email_contains_requester_note_and_settings_link(self):
        message_id = delivery.send_invitation_request_alert(
            ADMIN_EMAIL, REQUESTER_EMAIL, "Interested in portfolio analysis", NOW, "req-key-1"
        )
        self.assertEqual(message_id, "alert-msg-1")
        self.transport.assert_called_once_with("api.resend.com", timeout=8)
        request = self.transport.return_value.request.call_args.args
        self.assertEqual(request[:2], ("POST", "/emails"))
        self.assertEqual(request[3]["Idempotency-Key"], "req-key-1")
        payload = json.loads(request[2])
        self.assertEqual(payload["from"], delivery.INVITATION_FROM)
        self.assertEqual(payload["to"], [ADMIN_EMAIL])
        self.assertIn(REQUESTER_EMAIL, payload["subject"])
        self.assertIn("https://hub.foliocrew.app/settings", payload["text"])
        self.assertIn("Interested in portfolio analysis", payload["text"])
        self.assertIn("UTC", payload["text"])

    def test_staging_alert_uses_staging_prefix_and_rejects_mismatched_origin(self):
        os.environ["FOLIOCREW_INVITATION_STAGING_ORIGIN"] = "https://fixture-invite-staging.web.app"
        delivery.send_invitation_request_alert(ADMIN_EMAIL, REQUESTER_EMAIL, "", NOW, "req-key-2")
        payload = json.loads(self.transport.return_value.request.call_args.args[2])
        self.assertTrue(payload["subject"].startswith("[Staging] "))
        self.assertIn("https://fixture-invite-staging.web.app/settings", payload["text"])
        self.assertIn("(none)", payload["text"])

        os.environ["FOLIOCREW_INVITATION_STAGING_ORIGIN"] = "https://evil.example.test"
        with self.assertRaises(DeliveryUnconfirmed):
            delivery.send_invitation_request_alert(
                ADMIN_EMAIL, REQUESTER_EMAIL, "", NOW, "req-key-3"
            )


class WorkspaceInvitationRequestAdminEmailResolutionTests(unittest.TestCase):
    def setUp(self):
        reqs.clear_admin_email_cache()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "FIREBASE_PROJECT_ID": "test-financial-analysis",
                    "FOLIOCREW_INVITATION_ADMIN_UID": ADMIN,
                },
                clear=True,
            )
        )
        self.enterContext(
            patch.object(
                reqs,
                "_get_firebase_app",
                return_value=SimpleNamespace(project_id="test-financial-analysis"),
            )
        )

    def test_resolves_verified_google_admin_email_and_caches_within_ttl(self):
        record = SimpleNamespace(
            disabled=False,
            email_verified=True,
            email="Owner.Admin@Gmail.Com",
            provider_data=[SimpleNamespace(provider_id="google.com", email=ADMIN_EMAIL)],
        )
        with patch.object(reqs.firebase_auth, "get_user", return_value=record) as get_user:
            self.assertEqual(reqs.resolve_admin_email(), ADMIN_EMAIL)
            self.assertEqual(reqs.resolve_admin_email(), ADMIN_EMAIL)
            get_user.assert_called_once_with(ADMIN, app=reqs._get_firebase_app())

    def test_rejects_disabled_unverified_or_non_google_admin_record(self):
        bad_records = [
            SimpleNamespace(
                disabled=True,
                email_verified=True,
                email=ADMIN_EMAIL,
                provider_data=[SimpleNamespace(provider_id="google.com", email=ADMIN_EMAIL)],
            ),
            SimpleNamespace(
                disabled=False,
                email_verified=False,
                email=ADMIN_EMAIL,
                provider_data=[SimpleNamespace(provider_id="google.com", email=ADMIN_EMAIL)],
            ),
            SimpleNamespace(
                disabled=False,
                email_verified=True,
                email=ADMIN_EMAIL,
                provider_data=[SimpleNamespace(provider_id="password", email=ADMIN_EMAIL)],
            ),
            SimpleNamespace(
                disabled=False,
                email_verified=True,
                email=ADMIN_EMAIL,
                provider_data=[SimpleNamespace(provider_id="google.com", email="other@gmail.com")],
            ),
        ]
        for record in bad_records:
            reqs.clear_admin_email_cache()
            with patch.object(reqs.firebase_auth, "get_user", return_value=record):
                self.assertIsNone(reqs.resolve_admin_email())


class WorkspaceInvitationRequestApiTests(unittest.TestCase):
    def setUp(self):
        reqs.clear_admin_email_cache()
        self.now = NOW
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "FOLIOCREW_INVITATIONS_ENABLED": "1",
                    "FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED": "1",
                    "FOLIOCREW_INVITATION_ADMIN_UID": ADMIN,
                    "FOLIOCREW_INVITATION_MAIL_KEY": "mock-provider-credential",
                    "FIREBASE_PROJECT_ID": "test-financial-analysis",
                },
                clear=True,
            )
        )
        self.store = MemoryCombinedStore()
        self.store_lookup = Mock(return_value=self.store)
        self.enterContext(
            patch.dict(
                app.dependency_overrides,
                {
                    invites.get_invitation_store: lambda: self.store_lookup(),
                    invites.get_invitation_request_store: lambda: self.store_lookup(),
                },
            )
        )
        self.enterContext(patch.object(invites, "get_invitation_store", self.store_lookup))
        self.enterContext(patch.object(invites, "get_invitation_request_store", self.store_lookup))
        self.enterContext(
            patch.object(
                auth.firebase_admin,
                "get_app",
                return_value=SimpleNamespace(project_id="test-financial-analysis"),
            )
        )
        self.claims = self.enterContext(
            patch.object(
                auth.auth,
                "verify_id_token",
                return_value={"uid": ADMIN, "firebase": {"sign_in_provider": "google.com"}},
            )
        )
        self.clock = self.enterContext(
            patch.object(invites, "time", SimpleNamespace(time=lambda: self.now))
        )
        self.req_clock = self.enterContext(
            patch.object(
                reqs, "time", SimpleNamespace(time=lambda: self.now, monotonic=lambda: 100.0)
            )
        )
        self.proxy_auth = self.enterContext(patch.object(invites, "require_owner_proxy"))
        self.resolve_admin = self.enterContext(
            patch.object(reqs, "resolve_admin_email", return_value=ADMIN_EMAIL)
        )
        self.send_invite = self.enterContext(
            patch.object(invites, "send_invitation", return_value="invite-msg-1")
        )
        self.send_alert = self.enterContext(
            patch.object(reqs, "send_invitation_request_alert", return_value="alert-msg-1")
        )
        self.client = self.enterContext(TestClient(app))

    def post_internal_request(self, body=None, headers=None):
        payload = (
            {
                "contractVersion": CONTRACT_VERSION,
                "email": REQUESTER_EMAIL,
                "note": "Track personal US holdings",
                "rateKey": RATE_KEY,
            }
            if body is None
            else body
        )
        return self.client.post(
            INTERNAL_REQUESTS,
            headers={"X-FolioView-Contract": CONTRACT_VERSION, **(headers or {})},
            json=payload,
        )

    def test_internal_intake_gates_disabled_unauthenticated_and_malformed_requests(self):
        self.proxy_auth.side_effect = invites.ContractError("invalid_token")
        denied = self.post_internal_request()
        self.assertEqual(denied.status_code, 401)
        self.store_lookup.assert_not_called()

        self.proxy_auth.side_effect = None
        os.environ["FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED"] = "0"
        self.assertEqual(self.post_internal_request().status_code, 404)
        os.environ["FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED"] = "1"

        bad_payloads = [
            {
                "contractVersion": CONTRACT_VERSION,
                "email": "alias+1@gmail.com",
                "rateKey": RATE_KEY,
            },
            {"contractVersion": CONTRACT_VERSION, "email": "user@example.com", "rateKey": RATE_KEY},
            {"contractVersion": CONTRACT_VERSION, "email": REQUESTER_EMAIL, "rateKey": "short"},
            {
                "contractVersion": CONTRACT_VERSION,
                "email": REQUESTER_EMAIL,
                "note": "x" * 281,
                "rateKey": RATE_KEY,
            },
            {
                "contractVersion": CONTRACT_VERSION,
                "email": REQUESTER_EMAIL,
                "note": "bad\x00note",
                "rateKey": RATE_KEY,
            },
            {
                "contractVersion": CONTRACT_VERSION,
                "email": REQUESTER_EMAIL,
                "rateKey": RATE_KEY,
                "extra": True,
            },
        ]
        for bad in bad_payloads:
            with self.subTest(bad=bad):
                self.assertEqual(self.post_internal_request(bad).status_code, 422)
        self.send_alert.assert_not_called()

    def test_intake_persists_request_notifies_admin_and_avoids_enumeration(self):
        response = self.post_internal_request()
        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json(), {"accepted": True})
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.store.invites, {})
        self.send_alert.assert_called_once()
        key = invites.invitation_id(REQUESTER_EMAIL)
        self.assertEqual(self.store.requests[key]["status"], "pending")
        self.assertEqual(self.store.requests[key]["notificationStatus"], "notified")

        # Duplicate submission within 7-day cooldown does not resend email.
        self.assertEqual(
            self.post_internal_request(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "email": REQUESTER_EMAIL,
                    "note": "Updated note",
                    "rateKey": "b" * 64,
                }
            ).status_code,
            202,
        )
        self.assertEqual(self.send_alert.call_count, 1)
        self.assertEqual(self.store.requests[key]["requestCount"], 2)
        self.assertEqual(self.store.requests[key]["note"], "Updated note")

        # Already invited/joined email yields identical 202 with zero writes/emails.
        joined_email = "already.member@gmail.com"
        self.store.invites[invites.invitation_id(joined_email)] = {
            "email": joined_email,
            "status": "joined",
            "expiresAt": self.now + 1000,
        }
        joined_reply = self.post_internal_request(
            {
                "contractVersion": CONTRACT_VERSION,
                "email": joined_email,
                "rateKey": "c" * 64,
            }
        )
        self.assertEqual(joined_reply.status_code, 202)
        self.assertEqual(joined_reply.json(), {"accepted": True})
        self.assertNotIn(invites.invitation_id(joined_email), self.store.requests)
        self.assertEqual(self.send_alert.call_count, 1)

    def test_max_cjk_note_envelope_accepted(self):
        cjk_note = "中" * 280
        cjk_email = "cjk.requester@gmail.com"
        cjk_response = self.post_internal_request(
            {
                "contractVersion": CONTRACT_VERSION,
                "email": cjk_email,
                "note": cjk_note,
                "rateKey": RATE_KEY,
            }
        )
        self.assertEqual(cjk_response.status_code, 202)
        self.assertEqual(cjk_response.json(), {"accepted": True})
        self.assertEqual(self.store.requests[invites.invitation_id(cjk_email)]["note"], cjk_note)

    def test_rate_limit_daily_cap_and_alert_delivery_failure_resilience(self):
        for i in range(reqs.REQUEST_RATE_LIMIT_PER_HOUR):
            res = self.post_internal_request(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "email": f"user{i}@gmail.com",
                    "rateKey": RATE_KEY,
                }
            )
            self.assertEqual(res.status_code, 202)
        limited = self.post_internal_request(
            {
                "contractVersion": CONTRACT_VERSION,
                "email": "user.blocked@gmail.com",
                "rateKey": RATE_KEY,
            }
        )
        self.assertEqual(limited.status_code, 429)
        self.assertEqual(limited.json(), {"code": "rate_limited"})
        self.assertEqual(limited.headers["x-folioview-contract"], CONTRACT_VERSION)

        # Daily cap reached: still persists pending request cleanly.
        day = datetime.fromtimestamp(self.now, tz=UTC).strftime("%Y-%m-%d")
        self.store.daily_quotas[day] = reqs.REQUEST_DAILY_ADMIN_ALERT_CAP
        capped = self.post_internal_request(
            {
                "contractVersion": CONTRACT_VERSION,
                "email": "capped.user@gmail.com",
                "rateKey": "d" * 64,
            }
        )
        self.assertEqual(capped.status_code, 202)
        capped_row = self.store.requests[invites.invitation_id("capped.user@gmail.com")]
        self.assertEqual(capped_row["status"], "pending")
        self.assertEqual(capped_row["notificationStatus"], "cap_reached")

        # Resend failure: still persists pending request with notify_failed.
        self.store.daily_quotas[day] = 0
        self.send_alert.side_effect = DeliveryUnconfirmed
        failed_mail = self.post_internal_request(
            {
                "contractVersion": CONTRACT_VERSION,
                "email": "delivery.fail@gmail.com",
                "rateKey": "e" * 64,
            }
        )
        self.assertEqual(failed_mail.status_code, 202)
        failed_row = self.store.requests[invites.invitation_id("delivery.fail@gmail.com")]
        self.assertEqual(failed_row["status"], "pending")
        self.assertEqual(failed_row["notificationStatus"], "notify_failed")

    def test_admin_list_approve_dismiss_delete_and_manual_invite_sync(self):
        self.assertEqual(self.post_internal_request().status_code, 202)
        key = invites.invitation_id(REQUESTER_EMAIL)

        # Non-admin denied across all admin routes.
        self.claims.return_value["uid"] = "ordinary-member"
        self.assertEqual(self.client.get(REQUESTS_API, headers=BEARER).status_code, 403)
        rev = self.store.requests[key]["revision"]
        self.assertEqual(
            self.client.post(f"{REQUESTS_API}/{key}/{rev}/approve", headers=BEARER).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(f"{REQUESTS_API}/{key}/{rev}/dismiss", headers=BEARER).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete(f"{REQUESTS_API}/{key}/{rev}", headers=BEARER).status_code, 403
        )

        # Admin list omits internal delivery/message identifiers.
        self.claims.return_value["uid"] = ADMIN
        listed = self.client.get(REQUESTS_API, headers=BEARER)
        self.assertEqual(listed.status_code, 200)
        items = listed.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["email"], REQUESTER_EMAIL)
        self.assertNotIn("adminProviderMessageId", items[0])
        self.assertNotIn("adminDeliveryKey", items[0])

        # Cannot delete while still pending.
        self.assertEqual(
            self.client.delete(f"{REQUESTS_API}/{key}/{rev}", headers=BEARER).status_code, 409
        )

        # Seed an old expired invitation for the same email to verify approve replaces it.
        self.store.invites[key] = {
            "email": REQUESTER_EMAIL,
            "status": "invited",
            "deliveryKey": "workspace-invite/" + "f" * 32,
            "deliveryStartedAt": self.now - 900_000,
            "lease": "f" * 32,
            "leaseUntil": self.now - 900_000,
            "expiresAt": self.now - 10,
            "updatedAt": self.now - 900_000,
        }
        approved = self.client.post(f"{REQUESTS_API}/{key}/{rev}/approve", headers=BEARER)
        self.assertEqual(approved.status_code, 200, approved.text)
        body = approved.json()
        self.assertEqual(body["request"]["status"], "approved")
        self.assertEqual(body["invitation"]["status"], "invited")
        self.send_invite.assert_called_once()

        # Cannot dismiss after already approved.
        self.assertEqual(
            self.client.post(f"{REQUESTS_API}/{key}/{rev}/dismiss", headers=BEARER).status_code,
            409,
        )
        # Can delete closed approved request.
        self.assertEqual(
            self.client.delete(f"{REQUESTS_API}/{key}/{rev}", headers=BEARER).status_code, 204
        )
        self.assertNotIn(key, self.store.requests)

        # Manual invitation auto-approves matching pending request.
        other_email = "manual.match@gmail.com"
        self.assertEqual(
            self.post_internal_request(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "email": other_email,
                    "rateKey": "f" * 64,
                }
            ).status_code,
            202,
        )
        other_key = invites.invitation_id(other_email)
        self.assertEqual(self.store.requests[other_key]["status"], "pending")
        created = self.client.post(API, headers=BEARER, json={"email": other_email})
        self.assertEqual(created.status_code, 200)
        self.assertEqual(self.store.requests[other_key]["status"], "approved")


class InvitationRequestErasureTests(unittest.TestCase):
    def test_sqlite_erasure_removes_matching_request_and_rejects_mismatched_key(self):
        target = erasure.Subject("uid-1", REQUESTER_EMAIL, "google-1")
        other_email = "someone.else@gmail.com"
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / "user.sqlite"
            with closing(sqlite3.connect(db_path)) as db, db:
                db.execute(
                    f"CREATE TABLE {reqs.INVITATION_REQUESTS} (owner TEXT PRIMARY KEY, value TEXT)"
                )
                db.execute(
                    f"INSERT INTO {reqs.INVITATION_REQUESTS} VALUES (?, ?)",
                    (
                        invites.invitation_id(REQUESTER_EMAIL),
                        json.dumps({"email": REQUESTER_EMAIL}),
                    ),
                )
                db.execute(
                    f"INSERT INTO {reqs.INVITATION_REQUESTS} VALUES (?, ?)",
                    (invites.invitation_id(other_email), json.dumps({"email": other_email})),
                )
            self.assertEqual(
                erasure.sqlite_erasure(db_path, target, apply=True),
                {reqs.INVITATION_REQUESTS: 1},
            )
            self.assertEqual(erasure.sqlite_erasure(db_path, target), {})
            with closing(sqlite3.connect(db_path)) as db:
                remaining = db.execute(f"SELECT owner FROM {reqs.INVITATION_REQUESTS}").fetchall()
                self.assertEqual(remaining, [(invites.invitation_id(other_email),)])

                # Corrupted key/email mapping must block with InvitationReviewRequired.
                db.execute(
                    f"INSERT INTO {reqs.INVITATION_REQUESTS} VALUES (?, ?)",
                    ("bad-key", json.dumps({"email": REQUESTER_EMAIL})),
                )
                db.commit()
            with self.assertRaises(InvitationReviewRequired):
                erasure.sqlite_erasure(db_path, target)

    def test_firestore_invitation_requests_and_delivery_refs(self):
        target = erasure.Subject("uid-1", REQUESTER_EMAIL, "google-1")
        key = invites.invitation_id(REQUESTER_EMAIL)
        doc_ref = Mock()
        snap = SimpleNamespace(
            exists=True,
            id=key,
            update_time="t1",
            reference=doc_ref,
            to_dict=lambda: {"email": REQUESTER_EMAIL, "adminProviderMessageId": "alert-ref-42"},
        )
        doc_ref.get.return_value = snap
        req_col = Mock()
        req_col.document.return_value = doc_ref
        inv_col = Mock()
        inv_col.document.return_value.get.return_value = SimpleNamespace(exists=False)
        stream_mock = inv_col.where.return_value.select.return_value.order_by.return_value
        stream_mock.limit.return_value.stream.return_value = []
        client = Mock()
        client.collection.side_effect = lambda name: (
            req_col if name == reqs.INVITATION_REQUESTS else inv_col
        )

        matched = list(erasure.firestore_invitation_requests(client, target))
        self.assertEqual(len(matched), 1)
        self.assertEqual(erasure.delivery_refs(client, target), ["alert-ref-42"])


if __name__ == "__main__":
    unittest.main()
