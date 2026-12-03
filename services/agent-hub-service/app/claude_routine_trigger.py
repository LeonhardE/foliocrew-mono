"""Claude Pro/Max Routine /fire webhook parser, sealed trigger store, and graceful downgrade."""

from __future__ import annotations

import base64
import hashlib
import os
import re
import shlex
import time
from urllib.parse import urlsplit

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.identity import owner_key

from . import work_events
from .byok_credentials import pinned_json_request
from .native_transport import NativeConnectionOwnerService
from .provider_connections import stored_slot, webhook_path
from .store import (
    document_path,
    private_resource_writer_fence_path,
    require_legacy_archive_reader,
)
from .user_vault_authority import scoped_user_vaults
from .vaults import _current, identifier

CLAUDE_FIRE_HOST = "api.anthropic.com"
CLAUDE_FIRE_PATH_RE = re.compile(r"^/v1/claude_code/routines/([A-Za-z0-9_-]{4,128})/fire\Z")
CLAUDE_TOKEN_RE = re.compile(r"^sk-ant-oat01-[A-Za-z0-9_-]{12,256}\Z")
_ANTHROPIC_VERSION = "2023-06-01"
_ANTHROPIC_ROUTINE_BETA = "experimental-cc-routine-2026-04-01"
_LINE_CONTINUATION_RE = re.compile(r"\\\r?\n")


def claude_routine_enabled() -> bool:
    flag = os.getenv("HUB_CLAUDE_ROUTINE_ENABLED")
    if flag == "1":
        return True
    if flag == "0":
        return False
    return work_events.configured()


def _validate_url(url: object) -> tuple[str, str]:
    if (
        type(url) is not str
        or not 1 <= len(url) <= 512
        or not url.isascii()
        or any(ord(ch) <= 32 or ord(ch) == 127 or ch == "\\" for ch in url)
    ):
        raise ContractError("malformed_request")
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.netloc not in {CLAUDE_FIRE_HOST, CLAUDE_FIRE_HOST + ":443"}
        or parsed.query
        or parsed.fragment
    ):
        raise ContractError("malformed_request")
    matched = CLAUDE_FIRE_PATH_RE.fullmatch(parsed.path)
    if matched is None:
        raise ContractError("malformed_request")
    routine_id = matched.group(1)
    canonical_url = f"https://{CLAUDE_FIRE_HOST}/v1/claude_code/routines/{routine_id}/fire"
    return canonical_url, routine_id


def _validate_token(token: object) -> str:
    if type(token) is not str or CLAUDE_TOKEN_RE.fullmatch(token) is None:
        raise ContractError("malformed_request")
    return token


def _extract_from_curl(snippet: str) -> tuple[str, str]:
    if type(snippet) is not str or not 10 <= len(snippet) <= 4096:
        raise ContractError("malformed_request")
    normalized = _LINE_CONTINUATION_RE.sub(" ", snippet).strip()
    try:
        tokens = shlex.split(normalized, posix=True)
    except ValueError:
        raise ContractError("malformed_request") from None
    found_url: str | None = None
    found_token: str | None = None
    idx = 0
    while idx < len(tokens):
        tok = tokens[idx]
        if tok in {"-H", "--header"}:
            if idx + 1 >= len(tokens):
                raise ContractError("malformed_request")
            header_val = tokens[idx + 1]
            idx += 2
        elif tok.startswith("--header="):
            header_val = tok.split("=", 1)[1]
            idx += 1
        elif tok.startswith("-H") and len(tok) > 2:
            header_val = tok[2:].strip()
            idx += 1
        else:
            header_val = None
            idx += 1
            if tok.startswith("https://") and found_url is None:
                parsed = urlsplit(tok)
                if (
                    parsed.netloc in {CLAUDE_FIRE_HOST, CLAUDE_FIRE_HOST + ":443"}
                    and CLAUDE_FIRE_PATH_RE.fullmatch(parsed.path) is not None
                ):
                    found_url = tok
            elif tok.startswith("sk-ant-oat01-") and found_token is None:
                found_token = tok
            continue

        if ":" in header_val:
            hname, hval = header_val.split(":", 1)
            if hname.strip().lower() == "authorization":
                parts = hval.strip().split(None, 1)
                if len(parts) == 2 and parts[0].lower() == "bearer":
                    found_token = parts[1].strip()
    if found_url is None or found_token is None:
        raise ContractError("malformed_request")
    return found_url, found_token


def parse_claude_routine_input(
    *,
    curl_command: str | None = None,
    url: str | None = None,
    token: str | None = None,
) -> tuple[str, str, str]:
    """Parse pasted Anthropic Routine curl or URL+token and strictly pin host & token shape."""
    has_curl = curl_command is not None
    has_pair = url is not None or token is not None
    if has_curl == has_pair:
        raise ContractError("malformed_request")
    if has_curl:
        raw_url, raw_token = _extract_from_curl(curl_command or "")
    else:
        raw_url, raw_token = url, token
    canonical_url, routine_id = _validate_url(raw_url)
    validated_token = _validate_token(raw_token)
    return canonical_url, routine_id, validated_token


def _seal_aad(path: str, routine_id: str) -> bytes:
    return canonical_json(["claude_routine_fire", str(path), routine_id])


def seal_claude_trigger(path: str, *, url: str, token: str, routine_id: str) -> str:
    canonical_url, parsed_id = _validate_url(url)
    if parsed_id != routine_id:
        raise ContractError("malformed_request")
    _validate_token(token)
    try:
        key = work_events.wrapping_key()
    except RuntimeError:
        raise ContractError("authorization_unavailable") from None
    nonce = os.urandom(12)
    payload = canonical_json({"url": canonical_url, "token": token})
    cipher = key.encrypt(nonce, payload, _seal_aad(path, routine_id))
    return base64.b64encode(nonce + cipher).decode("ascii")


def unseal_claude_trigger(path: str, sealed: str, *, routine_id: str) -> dict[str, str]:
    from folioview_shared.encrypted.jsonutil import strict_json_loads

    if type(sealed) is not str:
        raise ContractError("decryption_failed")
    try:
        key = work_events.wrapping_key()
    except RuntimeError:
        raise ContractError("authorization_unavailable") from None
    try:
        raw = base64.b64decode(sealed, validate=True)
        if len(raw) <= 28:
            raise ContractError("decryption_failed")
        decrypted = key.decrypt(raw[:12], raw[12:], _seal_aad(path, routine_id))
        packet = strict_json_loads(decrypted, max_bytes=4096)
    except Exception:
        raise ContractError("decryption_failed") from None
    if not isinstance(packet, dict) or set(packet) != {"url", "token"}:
        raise ContractError("decryption_failed")
    canonical_url, parsed_id = _validate_url(packet["url"])
    if parsed_id != routine_id:
        raise ContractError("decryption_failed")
    validated_token = _validate_token(packet["token"])
    return {"url": canonical_url, "token": validated_token, "routineId": routine_id}


def _token_fingerprint(token: str, *, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", token.encode("utf-8"), salt, 600_000).hex()


def fire_claude_routine(
    url: str,
    token: str,
    *,
    task_id: str,
    trigger_id: str,
    kind: str,
    transport=None,
) -> tuple[int, dict | str]:
    """Send wake-only metadata to Claude Code Routine /fire with strict host pinning."""
    if kind not in {"manual", "scheduled"}:
        raise ContractError("malformed_request")
    canonical_url, _ = _validate_url(url)
    validated_token = _validate_token(token)
    parsed = urlsplit(canonical_url)
    wake_text = (
        f"Run due Foliocrew MCP task {task_id} ({kind}, triggerId={trigger_id}). "
        "Use begin_task_run, read_task_inputs, and submit_task_report on the same runId."
    )
    payload = {
        "text": wake_text,
        "taskId": task_id,
        "triggerId": trigger_id,
        "kind": kind,
    }
    headers = {
        "Authorization": f"Bearer {validated_token}",
        "anthropic-version": _ANTHROPIC_VERSION,
        "anthropic-beta": _ANTHROPIC_ROUTINE_BETA,
    }
    return pinned_json_request(
        CLAUDE_FIRE_HOST,
        "POST",
        parsed.path,
        headers,
        payload,
        timeout=10,
        transport=transport,
    )


def record_claude_fire_outcome(unit, owner: str, vault: str, status_code: int, now: int) -> str:
    """Apply graceful Pro/Max downgrade on 401/402/403/429 without disconnecting /mcp/v4."""
    path = webhook_path(owner, vault, "claude")
    row = unit.get(path)
    if not isinstance(row, dict):
        return "missing"
    if 200 <= status_code < 300:
        unit.put(
            path,
            {
                **row,
                "active": True,
                "status": "active",
                "autoWakeStatus": "active",
                "lastErrorCode": None,
                "lastErrorAt": None,
                "updatedAt": now,
            },
        )
        return "ok"
    if status_code in {401, 402, 403}:
        unit.put(
            path,
            {
                **row,
                "active": False,
                "status": "needs_relink",
                "autoWakeStatus": "needs_relink",
                "lastErrorCode": f"http_{status_code}",
                "lastErrorAt": now,
                "updatedAt": now,
            },
        )
        return "needs_relink"
    if status_code == 429:
        unit.put(
            path,
            {
                **row,
                "active": False,
                "status": "quota_limited",
                "autoWakeStatus": "quota_limited",
                "lastErrorCode": "http_429",
                "lastErrorAt": now,
                "updatedAt": now,
            },
        )
        return "quota_limited"
    return "retry"


class ClaudeRoutineTriggerService:
    """Owner CRUD and status projection for Claude Pro/Max /fire wake triggers."""

    def __init__(self, store, *, clock=time.time, user_vaults=None):
        self.store = store
        self.now = lambda: int(clock())
        self.user_vaults = user_vaults or scoped_user_vaults(store)

    def _require_vault_access(self, unit, uid: str, vault: str, user_scope, *, write: bool) -> str:
        owner = owner_key(uid)
        now = self.now()
        if user_scope is None:
            require_legacy_archive_reader(unit, owner)
            _current(unit, owner, now, vault)
        else:
            user_scope.require_current(unit, now)
        NativeConnectionOwnerService(self.store, clock=self.now)._owner(unit, uid)
        if (
            unit.get(private_resource_writer_fence_path(owner)) is not None
            and user_scope is None
            and write
        ):
            raise ContractError("authorization_unavailable")
        return owner

    @staticmethod
    def public_view(row: dict | None) -> dict:
        if not isinstance(row, dict) or not row.get("configured"):
            return {
                "contractVersion": CONTRACT_VERSION,
                "provider": "claude",
                "configured": False,
                "autoWakeStatus": None,
                "routineId": None,
                "tokenHint": None,
                "fingerprint": None,
                "lastErrorCode": None,
                "lastErrorAt": None,
                "updatedAt": None,
            }
        return {
            "contractVersion": CONTRACT_VERSION,
            "provider": "claude",
            "configured": True,
            "autoWakeStatus": row.get("autoWakeStatus") or row.get("status") or "active",
            "routineId": row.get("routineId"),
            "tokenHint": row.get("tokenHint"),
            "fingerprint": row.get("fingerprint"),
            "lastErrorCode": row.get("lastErrorCode"),
            "lastErrorAt": row.get("lastErrorAt"),
            "updatedAt": row.get("updatedAt"),
        }

    def get_status(self, uid: str, vault: str) -> dict:
        identifier(vault)
        user_scope = self.user_vaults.read(uid, vault)

        def read(unit):
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=False)
            return self.public_view(unit.get(webhook_path(owner, vault, "claude")))

        return self.store.transact(read)

    def save_trigger(
        self,
        uid: str,
        vault: str,
        *,
        curl_command: str | None = None,
        url: str | None = None,
        token: str | None = None,
    ) -> dict:
        if not claude_routine_enabled():
            raise ContractError("authorization_unavailable")
        identifier(vault)
        canonical_url, routine_id, validated_token = parse_claude_routine_input(
            curl_command=curl_command, url=url, token=token
        )
        user_scope = self.user_vaults.read(uid, vault)
        token_hint = f"••••{validated_token[-4:]}"

        def write(unit):
            from .provider_dispatch import reconcile_provider_schedules

            now = self.now()
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=True)
            slot_row = stored_slot(unit, owner, vault, "claude")
            current = None if slot_row is None else slot_row["slot"].get("currentCredential")
            if slot_row is None or current is None:
                raise ContractError("key_authorization_required")
            conn = unit.get(document_path("hub_oauth_connections", owner, current["connectionId"]))
            if (
                conn is None
                or conn.get("status") != "active"
                or conn.get("provider") != "claude"
                or conn.get("transportKind") not in {"persistent_runtime", "mcp_v4"}
            ):
                raise ContractError("key_authorization_required")
            path = webhook_path(owner, vault, "claude")
            sealed = seal_claude_trigger(
                path, url=canonical_url, token=validated_token, routine_id=routine_id
            )
            fp = _token_fingerprint(validated_token, salt=_seal_aad(path, routine_id))
            record = {
                "ownerSubject": owner,
                "vaultId": vault,
                "provider": "claude",
                "configured": True,
                "active": True,
                "status": "active",
                "autoWakeStatus": "active",
                "routineId": routine_id,
                "tokenHint": token_hint,
                "fingerprint": fp,
                "lastErrorCode": None,
                "lastErrorAt": None,
                "sealed": sealed,
                "updatedAt": now,
            }
            unit.put(path, record)
            reconcile_provider_schedules(unit, owner, vault, "claude", now)
            return self.public_view(record)

        return self.store.transact(write)

    def delete_trigger(self, uid: str, vault: str) -> dict:
        identifier(vault)
        user_scope = self.user_vaults.read(uid, vault)

        def write(unit):
            from .provider_dispatch import reconcile_provider_schedules

            now = self.now()
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=True)
            path = webhook_path(owner, vault, "claude")
            if unit.get(path) is not None:
                unit.delete(path)
            reconcile_provider_schedules(unit, owner, vault, "claude", now)
            return {
                "contractVersion": CONTRACT_VERSION,
                "provider": "claude",
                "configured": False,
                "autoWakeStatus": None,
                "deleted": True,
            }

        return self.store.transact(write)
