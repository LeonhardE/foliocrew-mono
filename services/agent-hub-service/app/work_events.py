"""ChatGPT Work notifications. A subscription grants no financial execution authority."""

import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import socket
import ssl
from contextvars import ContextVar
from datetime import UTC, datetime
from http.client import HTTPSConnection
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads

from .native_transport import NativeUnit
from .store import document_path

EVENT = "foliocrew.task_due"
HOST = "connectors.api.openai.com"
DISCOVERY = ContextVar("work_discovery", default=None)
MAX_TTL = 7 * 86400
FIELDS = {
    "taskId": {"type": "string"},
    "triggerId": {"type": "string"},
    "kind": {"type": "string", "enum": ["manual", "scheduled"]},
}
DEFINITION = {
    "name": EVENT,
    "description": (
        "Run the specified Foliocrew task on this connected private Agent host. "
        "For manual events use pendingManual and beginManual with the supplied triggerId as "
        "requestId. For scheduled events use dueAssigned and beginAssigned with that "
        "baseTriggerId. Wait for the claim command to finish. If its response is lost, retry "
        "beginAssigned once with the same taskId and baseTriggerId to recover the original run. "
        "Honor explicit access or assignment errors. If already completed, verify its receipt. "
        "Otherwise verify the current assignment, call input for every frozen "
        "publicationId returned by begin to read the latest authorized inputs, "
        "complete the requested analysis (including external research if required), "
        "submit the completed report on the original run without submitting a stub, "
        "and verify its receipt."
    ),
    "delivery": ["webhook"],
    "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    "payloadSchema": {
        "type": "object",
        "properties": FIELDS,
        "required": list(FIELDS),
        "additionalProperties": False,
    },
}
DEFINITION_V4 = {
    "name": EVENT,
    "description": (
        "Run the specified due Foliocrew MCP v4 task. "
        "Call begin_task_run with the event's taskId, triggerId, and kind ('manual' or "
        "'scheduled') (or list_due_runs if recovery is needed), then call read_task_inputs with "
        "runId to read the task instructions and every authorized input. Complete the requested "
        "analysis (including any external research), encrypt and submit the full Markdown report "
        "on that same runId via submit_task_report (never submit a receipt-only stub, and keep "
        "raw holdings details out of chat replies). Honor explicit access or assignment errors, "
        "and skip already-completed duplicate events."
    ),
    "delivery": ["webhook"],
    "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    "payloadSchema": {
        "type": "object",
        "properties": FIELDS,
        "required": list(FIELDS),
        "additionalProperties": False,
    },
}


def configured():
    return os.getenv("HUB_CHATGPT_WORK_EVENTS_ENABLED") == "1"


def utc(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def route_path(owner, vault, connection):
    return document_path("hub_work_subscriptions", owner, vault, connection)


def wrapping_key():
    try:
        raw = base64.b64decode(os.environ["HUB_WORK_CALLBACK_KEY"], validate=True)
        if len(raw) == 32:
            return AESGCM(raw)
    except (KeyError, ValueError):
        pass
    raise RuntimeError("Work callback protection unavailable")


def seal(path, packet):
    nonce = os.urandom(12)
    cipher = wrapping_key().encrypt(nonce, canonical_json(packet), path.encode())
    return base64.b64encode(nonce + cipher).decode()


def unseal(path, sealed):
    raw = base64.b64decode(sealed, validate=True)
    return strict_json_loads(
        wrapping_key().decrypt(raw[:12], raw[12:], path.encode()), max_bytes=8192
    )


def callback_url(target):
    if (
        not isinstance(target, str)
        or len(target) > 2048
        or not target.isascii()
        or any(ord(c) <= 32 or ord(c) == 127 or c == "\\" for c in target)
    ):
        raise ValueError("invalid_callback")
    url = urlsplit(target)
    if (
        url.scheme != "https"
        or url.netloc not in (HOST, HOST + ":443")
        or not url.path.startswith("/")
        or url.fragment
    ):
        raise ValueError("invalid_callback")
    return url


class WorkConnection(HTTPSConnection):
    def connect(self):
        addresses = socket.getaddrinfo(HOST, 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
        for info in addresses:
            addr = ipaddress.ip_address(info[4][0])
            addr = getattr(addr, "ipv4_mapped", None) or addr
            if not addr.is_global or addr.is_multicast or addr.is_reserved:
                raise ValueError("invalid_callback")
        if not addresses:
            raise OSError("no_callback_address")
        family, kind, proto, _, sockaddr = addresses[0]
        raw = socket.socket(family, kind, proto)
        try:
            raw.settimeout(self.timeout)
            raw.connect(sockaddr)
            context = ssl.create_default_context()
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            self.sock = context.wrap_socket(raw, server_hostname=HOST)
        except BaseException:
            raw.close()
            raise


def signing_key(secret):
    if not isinstance(secret, str) or len(secret) > 100 or not secret.startswith("whsec_"):
        raise ValueError("invalid_secret")
    value = secret[6:]
    raw = base64.b64decode(value + "=" * (-len(value) % 4), validate=True)
    if not 24 <= len(raw) <= 64:
        raise ValueError("invalid_secret")
    return raw


def send_callback(target, keys, subscription, event_id, packet, now):
    url = callback_url(target)
    body = canonical_json(packet)
    signed = f"{event_id}.{now}.".encode() + body
    signatures = [
        base64.b64encode(hmac.digest(signing_key(key), signed, "sha256")).decode() for key in keys
    ]
    headers = {
        "Content-Type": "application/json",
        "webhook-id": event_id,
        "webhook-timestamp": str(now),
        "X-MCP-Subscription-Id": subscription,
        "webhook-signature": " ".join("v1," + sig for sig in signatures),
    }
    conn = WorkConnection(HOST, timeout=5)
    try:
        conn.request("POST", url.path + ("?" + url.query if url.query else ""), body, headers)
        response = conn.getresponse()
        return response.status, response.read(8193) if 200 <= response.status < 300 else b""
    finally:
        conn.close()


def enabled_for(native, client_id):
    if not configured():
        return False
    config = getattr(native, "config", None)
    clients = getattr(config, "clients", None)
    if clients is not None:
        return any(c.provider == "chatgpt" and c.client_id == client_id for c in clients)
    base = getattr(config, "base", None)
    if base is not None and any(
        c.provider == "chatgpt" and c.client_id == client_id for c in base.clients
    ):
        return True
    resolver = getattr(native, "_resolve_client", None)
    if callable(resolver):
        resolved = native.store.transact(lambda unit: resolver(unit, client_id))
        return resolved is not None and resolved.provider == "chatgpt"
    return False


def sdk_extension(oauth, *, definition=None):
    from mcp.server.auth.middleware.auth_context import get_access_token
    from mcp.server.extension import Extension, MethodBinding
    from mcp.shared.exceptions import MCPError
    from mcp_types import RequestParams
    from pydantic import ConfigDict
    from starlette.concurrency import run_in_threadpool

    class EventParams(RequestParams):
        model_config = ConfigDict(extra="forbid", populate_by_name=True)
        name: str | None = None
        arguments: dict | None = None
        delivery: dict | None = None
        cursor: str | None = None
        ttlMs: int | None = None

    service = WorkEvents(oauth, definition=definition)

    def handler(method):
        async def run(ctx, params):
            auth = get_access_token()
            if auth is None or not enabled_for(oauth, auth.client_id):
                raise MCPError(-32601, "Method not found")
            try:
                result = await run_in_threadpool(
                    service.apply,
                    method,
                    auth.token,
                    params.model_dump(by_alias=True, exclude_unset=True, exclude={"meta"}),
                )
            except (ConnectionError, OSError):
                raise MCPError(-32015, "Callback verification failed") from None
            except ValueError:
                raise MCPError(-32602, "Invalid subscription") from None
            return result

        return run

    class EventsExtension(Extension):
        identifier = "app.foliocrew/work-events"

        def methods(self):
            return [
                MethodBinding(method, EventParams, handler(method))
                for method in ("events/list", "events/subscribe", "events/unsubscribe")
            ]

    return EventsExtension()


class WorkEvents:
    def __init__(self, native, callback=send_callback, *, definition=None):
        self.native, self.callback = native, callback
        self.definition = (
            definition
            if definition is not None
            else (DEFINITION if hasattr(native, "principal") else DEFINITION_V4)
        )

    def principal(self, unit, token, *, preflight=None):
        if hasattr(self.native, "principal"):
            p = self.native.principal(NativeUnit(unit, self.native.config.resource), token)
            if not any(
                c.provider == "chatgpt" and c.client_id == p.client_id
                for c in self.native.config.clients
            ):
                raise PermissionError("wrong_provider")
            return p
        p = preflight if preflight is not None else self.native.authenticate(token)
        if getattr(p, "provider", None) != "chatgpt":
            raise PermissionError("wrong_provider")
        conn = unit.get(document_path("hub_oauth_connections", p.owner_subject, p.connection_id))
        if (
            conn is None
            or conn.get("status") != "active"
            or conn.get("authorizationId") != p.authorization_id
        ):
            raise PermissionError("invalid_token")
        return p

    def apply(self, method, token, params):
        if not configured():
            raise PermissionError("disabled")
        store = self.native.store
        preflight = None if hasattr(self.native, "principal") else self.native.authenticate(token)

        def context(unit):
            p = self.principal(unit, token, preflight=preflight)
            path = route_path(p.owner_subject, p.vault_id, p.connection_id)
            return p, path, unit.get(path)

        principal, path, old = store.transact(context)
        if method == "events/list":
            return {"events": [self.definition]}
        if method not in {"events/subscribe", "events/unsubscribe"}:
            raise ValueError("invalid_method")
        if (
            params.get("name") != EVENT
            or params.get("arguments") not in (None, {})
            or params.get("cursor") is not None
        ):
            raise ValueError("invalid_event")
        delivery = params.get("delivery")
        if type(delivery) is not dict or delivery.get("mode") != "webhook":
            raise ValueError("invalid_delivery")
        target = delivery.get("url")
        callback_url(target)
        auth = principal.authorization_id
        ident = (
            "sub_" + hashlib.sha256(canonical_json([str(path), auth, target, EVENT])).hexdigest()
        )

        def current(unit):
            p, _, row = context(unit)
            if p.authorization_id != auth or row != old:
                raise ValueError("subscription_changed")

        if method == "events/unsubscribe":
            if old and old["id"] == ident:

                def remove(unit):
                    current(unit)
                    unit.delete(path)

                store.transact(remove)
            return {}
        secret = delivery.get("secret")
        signing_key(secret)
        ttl = params.get("ttlMs")
        if ttl is not None and (type(ttl) is not int or ttl < 1):
            raise ValueError("invalid_ttl")
        now = self.native.now()
        expires = now + (MAX_TTL if ttl is None else min(MAX_TTL, max(1, ttl // 1000)))
        previous = None
        if old and old["authorizationId"] == auth and old["expiresAt"] > now:
            if old["id"] != ident:
                raise ValueError("already_subscribed")
            previous = unseal(path, old["sealed"])
        if not (previous and previous["secret"] == secret and old["verifiedAt"] + 300 > now):
            challenge = secrets.token_urlsafe(32)
            status, data = self.callback(
                target,
                [secret],
                ident,
                "msg_" + secrets.token_urlsafe(24),
                {"type": "verification", "challenge": challenge},
                now,
            )
            if not 200 <= status < 300 or len(data) > 8192:
                raise ConnectionError("challenge_failed")
            try:
                reply = json.loads(data)
            except (UnicodeError, ValueError):
                raise ConnectionError("challenge_failed") from None
            if (
                not isinstance(reply, dict)
                or not isinstance(reply.get("challenge"), str)
                or not hmac.compare_digest(reply["challenge"].encode(), challenge.encode())
            ):
                raise ConnectionError("challenge_failed")
            verified = now
        else:
            verified = old["verifiedAt"]
        packet = {"target": target, "secret": secret}
        if previous and previous["secret"] != secret:
            packet.update(previous=previous["secret"], rotateUntil=now + 300)
        elif previous and previous.get("rotateUntil", 0) > now:
            packet.update(previous=previous["previous"], rotateUntil=previous["rotateUntil"])
        sealed = seal(path, packet)

        def save(unit):
            current(unit)
            if previous is None:
                from .work_dispatch import enroll

                enroll(unit, principal, now)
            unit.put(
                path,
                {
                    "id": ident,
                    "ownerSubject": principal.owner_subject,
                    "vaultId": principal.vault_id,
                    "connectionId": principal.connection_id,
                    "authorizationId": auth,
                    "expiresAt": expires,
                    "verifiedAt": verified,
                    "sealed": sealed,
                },
            )

        store.transact(save)
        return {"id": ident, "refreshBefore": utc(expires), "cursor": None, "truncated": False}
