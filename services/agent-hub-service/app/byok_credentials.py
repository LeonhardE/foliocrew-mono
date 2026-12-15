"""Four-provider Cloud KMS envelope-sealed personal API Key vault and live model discovery."""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import re
import socket
import ssl
from contextlib import contextmanager
from http.client import HTTPSConnection
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import b64url_decode, b64url_encode, canonical_json
from folioview_shared.encrypted.provider_connections import PROVIDERS, provider_slot_id
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.task_center import assignment_id
from folioview_shared.identity import owner_key

from .errors import HubDomainError
from .native_transport import NativeConnectionOwnerService
from .provider_connections import (
    api_key_path,
    route_pref_path,
    sealed_keys_path,
    stored_slot,
)
from .store import (
    StoreUnavailable,
    document_path,
    private_resource_writer_fence_path,
    require_legacy_archive_reader,
)
from .tasks import _index
from .user_vault_authority import scoped_user_vaults
from .vaults import _current, identifier

PROVIDER_API_HOSTS = {
    "gemini": "generativelanguage.googleapis.com",
    "claude": "api.anthropic.com",
    "chatgpt": "api.openai.com",
    "muse": "api.meta.ai",
}

_KMS_KEY_PATTERN = re.compile(
    r"projects/[A-Za-z0-9_-]+/locations/[A-Za-z0-9_-]+/keyRings/[A-Za-z0-9_-]+/cryptoKeys/[A-Za-z0-9_-]+(?:/cryptoKeyVersions/[1-9][0-9]*)?\Z"
)
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
_LOCAL_TEST_KEK = hashlib.sha256(b"folioview-local-unit-test-byok-envelope-kek-v1").digest()

_PRIORITY_MODELS = {
    "gemini": (
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-4-argon",
        "gemini-4-hydrogen",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
    ),
    "claude": (
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
        "claude-opus-4-5",
        "claude-sonnet-4-5",
    ),
    "chatgpt": (
        "gpt-6.2-astra",
        "gpt-6.2-sol",
        "gpt-6.1-terra",
        "gpt-6-luna",
        "gpt-5.4",
        "gpt-5",
    ),
    "muse": (
        "Muse Spark",
        "Muse Wonder",
        "Muse Ember",
        "muse-spark",
        "muse-wonder",
        "muse-ember",
    ),
}

_SECRET_REDACTION_PATTERNS = (
    re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE),
    re.compile(r"(x-api-key|x-goog-api-key)\s*[:=]\s*\S+", re.IGNORECASE),
)


def byok_dispatch_enabled() -> bool:
    return os.getenv("HUB_BYOK_DISPATCH_ENABLED") == "1"


def _production_mode() -> bool:
    return (
        "K_SERVICE" in os.environ
        or os.getenv("AGENT_HUB_STORE_BACKEND", "").strip().lower() == "firestore"
        or os.getenv("HUB_BYOK_REQUIRE_KMS") == "1"
    )


def _configured_kms_key_name() -> str:
    value = os.getenv("HUB_BYOK_KMS_KEY_NAME", "").strip()
    if value and _KMS_KEY_PATTERN.fullmatch(value) is None:
        raise ContractError("authorization_unavailable")
    return value


def redact_secret_text(value: object, *, secret: str | None = None) -> str:
    """Strip any secret token or vendor auth header from diagnostics."""
    if not isinstance(value, str):
        return ""
    cleaned = value
    if secret and len(secret) >= 6:
        cleaned = cleaned.replace(secret, "[REDACTED]")
    for pattern in _SECRET_REDACTION_PATTERNS:
        cleaned = pattern.sub("[REDACTED]", cleaned)
    return cleaned[:240]


def validate_api_key_format(api_key: object) -> str:
    if type(api_key) is not str or not 12 <= len(api_key) <= 512:
        raise ContractError("malformed_request")
    if any(ord(ch) <= 32 or ord(ch) == 127 for ch in api_key):
        raise ContractError("malformed_request")
    return api_key


def _masked_key_hint(api_key: str) -> str:
    return f"••••{api_key[-4:]}"


def _key_fingerprint(api_key: str, *, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", api_key.encode("utf-8"), salt, 600_000).hex()


def _wipe_bytearray(buf: bytearray | None) -> None:
    if isinstance(buf, bytearray):
        for idx in range(len(buf)):
            buf[idx] = 0
        buf.clear()


def _assert_global_addresses(host: str) -> list:
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    if not addresses:
        raise OSError("no_provider_address")
    for info in addresses:
        addr = ipaddress.ip_address(info[4][0])
        addr = getattr(addr, "ipv4_mapped", None) or addr
        if not addr.is_global or addr.is_multicast or addr.is_reserved:
            raise ContractError("recipient_binding_mismatch")
    return addresses


class PinnedHTTPSConnection(HTTPSConnection):
    """SSRF-pinned TLS >= 1.2 connection accepting only global IPs for the pinned host."""

    def __init__(self, host: str, *, timeout: int = 20):
        super().__init__(host, port=443, timeout=timeout)
        self._pinned_host = host

    def connect(self):
        addresses = _assert_global_addresses(self._pinned_host)
        family, kind, proto, _, sockaddr = addresses[0]
        raw = socket.socket(family, kind, proto)
        try:
            raw.settimeout(self.timeout)
            raw.connect(sockaddr)
            context = ssl.create_default_context()
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            self.sock = context.wrap_socket(raw, server_hostname=self._pinned_host)
        except BaseException:
            raw.close()
            raise


_ALLOWED_OUTBOUND_HOSTS = frozenset(PROVIDER_API_HOSTS.values())
_VERTEX_HOST_PATTERN = re.compile(r"^(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com\Z")


def _check_pinned_host(host: str) -> str:
    if type(host) is not str or (
        host not in _ALLOWED_OUTBOUND_HOSTS and _VERTEX_HOST_PATTERN.fullmatch(host) is None
    ):
        raise ContractError("recipient_binding_mismatch")
    return host


def pinned_json_request(
    host: str,
    method: str,
    path: str,
    headers: dict[str, str],
    body: dict | None = None,
    *,
    timeout: int = 20,
    transport=None,
) -> tuple[int, dict | str]:
    """Perform a single SSRF-pinned HTTPS JSON call without following redirects."""
    target_host = _check_pinned_host(host)
    parsed = urlsplit(path)
    if (
        parsed.scheme
        or parsed.netloc
        or not parsed.path.startswith("/")
        or "://" in path
        or "\\" in path
    ):
        raise ContractError("malformed_request")
    payload_bytes = b"" if body is None else json.dumps(body).encode("utf-8")
    req_headers = {"Accept": "application/json", **headers}
    if body is not None:
        req_headers["Content-Type"] = "application/json"

    if transport is not None:
        status, raw = transport(target_host, method, path, req_headers, payload_bytes, timeout)
    else:
        conn = PinnedHTTPSConnection(target_host, timeout=timeout)
        try:
            conn.request(
                method, path, body=payload_bytes if body is not None else None, headers=req_headers
            )
            response = conn.getresponse()
            status = response.status
            raw = response.read(_MAX_RESPONSE_BYTES + 1)
            if len(raw) > _MAX_RESPONSE_BYTES:
                raise ContractError("payload_too_large")
        finally:
            conn.close()

    if isinstance(raw, dict):
        return status, raw
    if isinstance(raw, (bytes, bytearray)):
        text = bytes(raw).decode("utf-8", errors="replace")
    else:
        text = str(raw)
    if not text.strip():
        return status, {}
    try:
        decoded = json.loads(text)
    except ValueError:
        return status, text
    return status, decoded


class ByokCipher:
    """Envelope-seal API keys and server wrapping keys with GCP Cloud KMS + AES-256-GCM."""

    def __init__(self, kms_client=None):
        self._kms_client = kms_client

    def _get_kms_client(self):
        if self._kms_client is None:
            from google.cloud import kms_v1

            self._kms_client = kms_v1.KeyManagementServiceClient()
        return self._kms_client

    def _require_key_name(self) -> tuple[bool, str]:
        key_name = _configured_kms_key_name()
        if _production_mode() or self._kms_client is not None:
            if not key_name:
                raise ContractError("authorization_unavailable")
            return True, key_name
        if key_name:
            return True, key_name
        return False, ""

    def _wrap_dek(self, dek: bytes, aad_bytes: bytes, *, kms_key_name: str, use_kms: bool) -> str:
        if use_kms:
            import google_crc32c

            client = self._get_kms_client()
            resp = client.encrypt(
                request={
                    "name": kms_key_name,
                    "plaintext": dek,
                    "plaintext_crc32c": google_crc32c.value(dek),
                    "additional_authenticated_data": aad_bytes,
                    "additional_authenticated_data_crc32c": google_crc32c.value(aad_bytes),
                },
                timeout=5,
                retry=None,
            )
            ct = bytes(resp.ciphertext)
            if (
                not getattr(resp, "verified_plaintext_crc32c", True)
                or not getattr(resp, "verified_additional_authenticated_data_crc32c", True)
                or google_crc32c.value(ct) != int(resp.ciphertext_crc32c)
            ):
                raise ContractError("authorization_unavailable")
            return b64url_encode(ct)
        iv = os.urandom(12)
        wrapped = AESGCM(_LOCAL_TEST_KEK).encrypt(iv, dek, aad_bytes)
        return b64url_encode(iv + wrapped)

    def _unwrap_dek(
        self, wrapped_b64: str, aad_bytes: bytes, *, kms_key_name: str, use_kms: bool
    ) -> bytearray:
        raw = b64url_decode(wrapped_b64, max_bytes=4096)
        if use_kms:
            import google_crc32c

            client = self._get_kms_client()
            resp = client.decrypt(
                request={
                    "name": kms_key_name,
                    "ciphertext": raw,
                    "ciphertext_crc32c": google_crc32c.value(raw),
                    "additional_authenticated_data": aad_bytes,
                    "additional_authenticated_data_crc32c": google_crc32c.value(aad_bytes),
                },
                timeout=5,
                retry=None,
            )
            pt = bytearray(resp.plaintext)
            if len(pt) != 32 or google_crc32c.value(bytes(pt)) != int(resp.plaintext_crc32c):
                _wipe_bytearray(pt)
                raise ContractError("decryption_failed")
            return pt
        if len(raw) <= 28:
            raise ContractError("decryption_failed")
        iv, body = raw[:12], raw[12:]
        try:
            return bytearray(AESGCM(_LOCAL_TEST_KEK).decrypt(iv, body, aad_bytes))
        except Exception:
            raise ContractError("decryption_failed") from None

    @staticmethod
    def api_key_aad(
        *, owner_subject: str, vault_id: str, provider: str, slot_id: str, key_version: int
    ) -> bytes:
        return canonical_json(
            {
                "purpose": "folioview.byok-api-key.v1",
                "ownerSubject": owner_subject,
                "vaultId": vault_id,
                "provider": provider,
                "slotId": slot_id,
                "keyVersion": key_version,
            }
        )

    @staticmethod
    def server_wrapping_aad(
        *,
        owner_subject: str,
        vault_id: str,
        provider: str,
        slot_id: str,
        credential_fingerprint: str,
    ) -> bytes:
        return canonical_json(
            {
                "purpose": "folioview.server-wrapping-key.v1",
                "ownerSubject": owner_subject,
                "vaultId": vault_id,
                "provider": provider,
                "slotId": slot_id,
                "credentialFingerprint": credential_fingerprint,
            }
        )

    def seal_secret(self, plaintext: str | bytes, *, aad_bytes: bytes) -> dict:
        use_kms, kms_key_name = self._require_key_name()
        secret_bytes = plaintext.encode("utf-8") if isinstance(plaintext, str) else plaintext
        dek = bytearray(os.urandom(32))
        iv = os.urandom(12)
        try:
            wrapped_dek = self._wrap_dek(
                bytes(dek), aad_bytes, kms_key_name=kms_key_name, use_kms=use_kms
            )
            ciphertext = AESGCM(bytes(dek)).encrypt(iv, secret_bytes, aad_bytes)
        finally:
            _wipe_bytearray(dek)
        return {
            "encryptionScheme": "gcp_kms_aes256gcm_v1" if use_kms else "local_test_aes256gcm_v1",
            "kmsKeyName": kms_key_name if use_kms else None,
            "wrappedDek": wrapped_dek,
            "iv": b64url_encode(iv),
            "ciphertext": b64url_encode(ciphertext),
        }

    @contextmanager
    def unseal_secret(self, envelope: dict, *, aad_bytes: bytes):
        scheme = envelope.get("encryptionScheme")
        if scheme not in {"gcp_kms_aes256gcm_v1", "local_test_aes256gcm_v1"}:
            raise ContractError("decryption_failed")
        if _production_mode() and scheme != "gcp_kms_aes256gcm_v1":
            raise ContractError("authorization_unavailable")
        use_kms = scheme == "gcp_kms_aes256gcm_v1"
        kms_key_name = envelope.get("kmsKeyName") or _configured_kms_key_name()
        if use_kms and not kms_key_name:
            raise ContractError("authorization_unavailable")
        iv = b64url_decode(envelope["iv"], exact_bytes=12)
        ciphertext = b64url_decode(envelope["ciphertext"], max_bytes=8192)
        dek = None
        plaintext = None
        try:
            dek = self._unwrap_dek(
                envelope["wrappedDek"], aad_bytes, kms_key_name=kms_key_name, use_kms=use_kms
            )
            try:
                plaintext = bytearray(AESGCM(bytes(dek)).decrypt(iv, ciphertext, aad_bytes))
            except Exception:
                raise ContractError("decryption_failed") from None
            yield bytes(plaintext)
        finally:
            _wipe_bytearray(dek)
            _wipe_bytearray(plaintext)


def _model_rank(provider: str, model_id: str) -> tuple[int, str]:
    priorities = _PRIORITY_MODELS.get(provider, ())
    lowered = model_id.lower()
    for idx, name in enumerate(priorities):
        if model_id == name or lowered == name.lower():
            return idx, lowered
    for idx, name in enumerate(priorities):
        if lowered.startswith(name.lower()):
            return idx + len(priorities), lowered
    return len(priorities) * 2, lowered


def _is_generation_model(provider: str, model_id: str, item: dict) -> bool:
    lowered = model_id.lower()
    if provider == "gemini":
        methods = item.get("supportedGenerationMethods")
        if isinstance(methods, list) and "generateContent" not in methods:
            return False
        blocked = ("embedding", "imagen", "veo", "aqa", "lyria", "robotics", "tts")
        return not any(word in lowered for word in blocked)
    blocked = (
        "embedding",
        "moderation",
        "whisper",
        "tts",
        "dall-e",
        "image",
        "audio",
        "realtime",
        "sora",
        "transcribe",
    )
    if any(word in lowered for word in blocked):
        return False
    if provider == "chatgpt":
        if lowered.endswith("-instruct"):
            return False
        return any(prefix in lowered for prefix in ("gpt-", "o1", "o3", "o4", "chatgpt"))
    return True


def _extract_error_message(body: object) -> str:
    if isinstance(body, dict):
        err = body.get("error")
        if isinstance(err, dict):
            return str(err.get("message") or err.get("status") or "").lower()
        return str(body.get("message") or body).lower()
    if isinstance(body, str):
        return body.lower()
    return ""


def _map_upstream_failure(provider: str, status: int, body: object) -> None:
    msg = _extract_error_message(body)
    if status == 401:
        raise HubDomainError("api_key_invalid")
    if status == 402:
        raise HubDomainError("paid_tier_required")
    if status == 403:
        if provider == "gemini" and ("billing" in msg or "paid" in msg or "tier" in msg):
            raise HubDomainError("paid_tier_required")
        raise HubDomainError("api_key_invalid")
    if status == 400 and (
        "api key not valid" in msg or "api_key_invalid" in msg or "invalid api key" in msg
    ):
        raise HubDomainError("api_key_invalid")
    if status == 429:
        if provider == "gemini" and ("limit: 0" in msg or "free_tier" in msg or "billing" in msg):
            raise HubDomainError("paid_tier_required")
        raise HubDomainError("rate_limited")
    if status >= 500:
        raise ContractError("source_unavailable")
    raise ContractError("malformed_request")


def discover_provider_models(
    provider: str, api_key: str, *, transport=None
) -> tuple[list[dict], bool]:
    """Query the official vendor /models endpoint and probe Gemini tier availability."""
    if provider not in PROVIDERS:
        raise ContractError("malformed_request")
    host = PROVIDER_API_HOSTS[provider]
    if provider == "gemini":
        path = "/v1beta/models"
        headers = {"x-goog-api-key": api_key}
    elif provider == "claude":
        path = "/v1/models"
        headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
    else:
        path = "/v1/models"
        headers = {"Authorization": f"Bearer {api_key}"}

    status, body = pinned_json_request(host, "GET", path, headers, transport=transport)
    if status != 200 or not isinstance(body, dict):
        _map_upstream_failure(provider, status, body)

    raw_items = (
        body.get("models") if provider == "gemini" else body.get("data") or body.get("models")
    )
    if not isinstance(raw_items, list):
        raise ContractError("source_unavailable")

    discovered = []
    seen = set()
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        raw_id = item.get("name") if provider == "gemini" else (item.get("id") or item.get("name"))
        if not isinstance(raw_id, str) or not raw_id.strip():
            continue
        model_id = raw_id[7:] if provider == "gemini" and raw_id.startswith("models/") else raw_id
        model_id = model_id.strip()
        if model_id in seen or not _is_generation_model(provider, model_id, item):
            continue
        seen.add(model_id)
        display_name = item.get("displayName") or item.get("display_name") or model_id
        discovered.append(
            {
                "modelId": model_id,
                "displayName": str(display_name)[:120],
                "status": "available",
                "supportsWebSearch": provider in {"gemini", "claude", "chatgpt", "muse"},
            }
        )

    discovered.sort(key=lambda m: _model_rank(provider, m["modelId"]))

    paid_tier_confirmed = True
    if provider == "gemini" and discovered:
        probe_candidates = [
            m["modelId"]
            for m in discovered
            if any(tag in m["modelId"].lower() for tag in ("carbon", "neon", "argon", "-pro"))
        ]
        if probe_candidates:
            probe_model = probe_candidates[0]
            p_status, p_body = pinned_json_request(
                host,
                "POST",
                f"/v1beta/models/{probe_model}:generateContent",
                {"x-goog-api-key": api_key},
                {
                    "contents": [{"parts": [{"text": "ping"}]}],
                    "generationConfig": {"maxOutputTokens": 1},
                },
                transport=transport,
            )
            if p_status == 200:
                paid_tier_confirmed = True
            elif p_status == 401 or (
                p_status == 400 and "api key" in _extract_error_message(p_body)
            ):
                raise HubDomainError("api_key_invalid")
            elif p_status in {400, 402, 403, 429}:
                p_msg = _extract_error_message(p_body)
                if (
                    p_status in {402, 403}
                    or "limit: 0" in p_msg
                    or "free_tier" in p_msg
                    or "billing" in p_msg
                    or "paid" in p_msg
                ):
                    paid_tier_confirmed = False
                    for entry in discovered:
                        if any(
                            tag in entry["modelId"].lower()
                            for tag in ("carbon", "neon", "argon", "-pro")
                        ):
                            entry["status"] = "paid_tier_required"
                elif p_status == 429:
                    raise HubDomainError("rate_limited")

    return discovered, paid_tier_confirmed


def _pick_default_model(models: list[dict], requested: str | None) -> str | None:
    if requested is not None:
        matched = next((m for m in models if m["modelId"] == requested), None)
        if matched is None:
            raise ContractError("malformed_request")
        if matched["status"] == "paid_tier_required":
            raise HubDomainError("paid_tier_required")
        return matched["modelId"]
    available = next((m["modelId"] for m in models if m["status"] == "available"), None)
    return available or (models[0]["modelId"] if models else None)


def _prefetch_reconcile_rows(unit, owner: str, vault: str, providers: tuple[str, ...]) -> None:
    """Batch-read all task and assignment rows needed by server-sealed-key reconciliation."""
    owner_tids = list(_index(unit, owner, vault)["tasks"])
    orch_idx = unit.get(document_path("hub_agent_orchestrated_tasks", owner, vault))
    orch_tids = [] if orch_idx is None else list(orch_idx.get("taskIds", []))
    all_tids = list(dict.fromkeys([*owner_tids, *orch_tids]))
    lc_row = unit.get(document_path("hub_center_lifecycle", owner, vault))
    lc_states = {} if lc_row is None else dict(lc_row.get("tasks", {}))
    active_tids = [tid for tid in all_tids if lc_states.get(tid, "active") == "active"]
    if not active_tids:
        return
    def_paths = [document_path("hub_center_tasks", owner, vault, tid) for tid in active_tids]
    defs = unit.get_many(def_paths)
    assign_paths = []
    slot_ids = [provider_slot_id(owner, provider) for provider in providers]
    for tid, def_path in zip(active_tids, def_paths, strict=True):
        def_row = defs.get(def_path)
        if def_row is None:
            continue
        defn = def_row["definition"]
        if defn.get("status") != "active" or defn.get("schedule") is None:
            continue
        for slot_id in slot_ids:
            aid = assignment_id(owner, vault, tid, slot_id)
            assign_paths.append(document_path("hub_center_assignments", owner, vault, tid, aid))
    if assign_paths:
        unit.get_many(list(dict.fromkeys(assign_paths)))


def reconcile_all_server_sealed_keys(
    unit, owner: str, vault: str, *, exclude_providers: frozenset[str] = frozenset()
) -> None:
    """Reconcile providers' serverSealedAgentKeys with all reads batched before writes."""
    sk_paths = [sealed_keys_path(owner, vault, provider) for provider in PROVIDERS]
    sk_rows = unit.get_many(sk_paths)
    active_providers = tuple(
        provider
        for provider, path in zip(PROVIDERS, sk_paths, strict=True)
        if provider not in exclude_providers
        and sk_rows.get(path) is not None
        and (
            sk_rows[path].get("serverSealedAgentKeys") is not None
            or sk_rows[path].get("kmsWrappedServerKey") is not None
        )
    )
    if not active_providers:
        return
    meta_paths = [
        document_path("hub_task_indexes", owner, vault),
        document_path("hub_agent_orchestrated_tasks", owner, vault),
        document_path("hub_center_lifecycle", owner, vault),
        *(api_key_path(owner, vault, provider) for provider in active_providers),
        *(route_pref_path(owner, vault, provider) for provider in active_providers),
    ]
    unit.get_many(meta_paths)
    _prefetch_reconcile_rows(unit, owner, vault, active_providers)
    for provider in active_providers:
        reconcile_server_sealed_keys(unit, owner, vault, provider, prefetch=False)


def reconcile_server_sealed_keys(
    unit, owner: str, vault: str, provider: str, *, prefetch: bool = True
) -> bool:
    """Physically remove serverSealedAgentKeys when no scheduled api_key/trial task remains."""
    sk_path = sealed_keys_path(owner, vault, provider)
    sk_row = unit.get(sk_path)
    if sk_row is None or (
        sk_row.get("serverSealedAgentKeys") is None and sk_row.get("kmsWrappedServerKey") is None
    ):
        return False

    if prefetch:
        unit.get_many(
            [
                document_path("hub_task_indexes", owner, vault),
                document_path("hub_agent_orchestrated_tasks", owner, vault),
                document_path("hub_center_lifecycle", owner, vault),
                api_key_path(owner, vault, provider),
                route_pref_path(owner, vault, provider),
            ]
        )
        _prefetch_reconcile_rows(unit, owner, vault, (provider,))

    slot_id = provider_slot_id(owner, provider)
    owner_tids = list(_index(unit, owner, vault)["tasks"])
    orch_idx = unit.get(document_path("hub_agent_orchestrated_tasks", owner, vault))
    orch_tids = [] if orch_idx is None else list(orch_idx.get("taskIds", []))
    all_tids = list(dict.fromkeys([*owner_tids, *orch_tids]))

    lc_row = unit.get(document_path("hub_center_lifecycle", owner, vault))
    lc_states = {} if lc_row is None else dict(lc_row.get("tasks", {}))
    api_row = unit.get(api_key_path(owner, vault, provider)) or {}
    pref_row = unit.get(route_pref_path(owner, vault, provider)) or {}
    has_api = bool(api_row.get("configured"))
    has_mcp = sk_row.get("tokenSealedAgentKeys") is not None
    explicit_pref = pref_row.get("preferredRoute")

    still_needed = False
    for tid in all_tids:
        if lc_states.get(tid, "active") != "active":
            continue
        def_row = unit.get(document_path("hub_center_tasks", owner, vault, tid))
        if def_row is None:
            continue
        defn = def_row["definition"]
        if defn.get("status") != "active" or defn.get("schedule") is None:
            continue
        aid = assignment_id(owner, vault, tid, slot_id)
        arow = unit.get(document_path("hub_center_assignments", owner, vault, tid, aid))
        if arow is None or arow["assignment"].get("status") != "active":
            continue
        a = arow["assignment"]
        route = a.get("executionRoute")
        if route is None:
            if explicit_pref == "api_key" and has_api:
                route = "api_key"
            elif explicit_pref == "platform_trial" and provider == "gemini":
                route = "platform_trial"
            elif explicit_pref == "mcp" and has_mcp:
                route = "mcp"
            elif has_mcp:
                route = "mcp"
            elif has_api:
                route = "api_key"
            elif provider == "gemini":
                route = "platform_trial"
        if (route == "api_key" and has_api) or (route == "platform_trial" and provider == "gemini"):
            still_needed = True
            break

    if still_needed:
        return False

    if sk_row.get("tokenSealedAgentKeys") is None:
        unit.delete(sk_path)
    else:
        unit.put(
            sk_path,
            {
                **sk_row,
                "serverSealedAgentKeys": None,
                "kmsWrappedServerKey": None,
            },
        )
    return True


class ByokCredentialService:
    """Owner-authenticated KMS-sealed API Key management & model discovery."""

    def __init__(
        self,
        store,
        *,
        clock=None,
        cipher: ByokCipher | None = None,
        transport=None,
        user_vaults=None,
    ):
        import time

        self.store = store
        self.clock = clock or (lambda: int(time.time()))
        self.cipher = cipher or ByokCipher()
        self.transport = transport
        self.user_vaults = user_vaults if user_vaults is not None else scoped_user_vaults(store)

    def now(self) -> int:
        value = self.clock()
        if type(value) is not int or value < 0:
            raise StoreUnavailable
        return value

    def _check_provider(self, provider: str) -> str:
        if type(provider) is not str or provider not in PROVIDERS:
            raise ContractError("malformed_request")
        return provider

    def _require_vault_access(self, unit, uid: str, vault: str, user_scope, *, write: bool) -> str:
        owner = owner_key(uid)
        now = self.now()
        if user_scope is None:
            require_legacy_archive_reader(unit, owner)
            _current(unit, owner, now, vault)
        else:
            user_scope.require_current(unit, now)
        NativeConnectionOwnerService(self.store, clock=self.clock)._owner(unit, uid)
        if (
            unit.get(private_resource_writer_fence_path(owner)) is not None
            and user_scope is None
            and write
        ):
            raise ContractError("authorization_unavailable")
        return owner

    @staticmethod
    def _public_view(provider: str, row: dict | None) -> dict:
        if not row or not row.get("configured"):
            return {
                "contractVersion": CONTRACT_VERSION,
                "provider": provider,
                "configured": False,
                "keyHint": None,
                "fingerprint": None,
                "encryptionScheme": None,
                "keyVersion": 0,
                "availableModels": [],
                "defaultModelId": None,
                "paidTierConfirmed": None,
                "modelsUpdatedAt": None,
                "updatedAt": None,
            }
        return {
            "contractVersion": CONTRACT_VERSION,
            "provider": provider,
            "configured": True,
            "keyHint": row.get("keyHint"),
            "fingerprint": row.get("fingerprint"),
            "encryptionScheme": row.get("encryptionScheme"),
            "keyVersion": row.get("keyVersion", 1),
            "availableModels": list(row.get("availableModels") or []),
            "defaultModelId": row.get("defaultModelId"),
            "paidTierConfirmed": row.get("paidTierConfirmed"),
            "modelsUpdatedAt": row.get("modelsUpdatedAt"),
            "updatedAt": row.get("updatedAt"),
        }

    def get_status(self, uid: str, vault: str, provider: str) -> dict:
        identifier(vault)
        self._check_provider(provider)
        user_scope = self.user_vaults.read(uid, vault)

        def read(unit):
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=False)
            row = unit.get(api_key_path(owner, vault, provider))
            return self._public_view(provider, row)

        return self.store.transact(read)

    def bind_key(
        self,
        uid: str,
        vault: str,
        provider: str,
        api_key: str,
        *,
        default_model_id: str | None = None,
    ) -> dict:
        identifier(vault)
        self._check_provider(provider)
        raw_key = validate_api_key_format(api_key)
        if default_model_id is not None:
            validate_schema("Identifier", default_model_id) if "/" not in default_model_id else None
            if type(default_model_id) is not str or not 1 <= len(default_model_id) <= 128:
                raise ContractError("malformed_request")
        user_scope = self.user_vaults.read(uid, vault)

        def check_pre(unit):
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=True)
            slot_row = stored_slot(unit, owner, vault, provider)
            if slot_row is None or slot_row["slot"]["currentCredential"] is None:
                raise ContractError("key_authorization_required")
            existing = unit.get(api_key_path(owner, vault, provider)) or {}
            next_version = int(existing.get("keyVersion", 0) or 0) + 1
            return owner, slot_row["slot"]["slotId"], next_version, existing

        owner, slot_id, key_version, existing = self.store.transact(check_pre)

        models, paid_tier_confirmed = discover_provider_models(
            provider, raw_key, transport=self.transport
        )
        chosen_default = _pick_default_model(models, default_model_id)
        aad = self.cipher.api_key_aad(
            owner_subject=owner,
            vault_id=vault,
            provider=provider,
            slot_id=slot_id,
            key_version=key_version,
        )
        sealed = self.cipher.seal_secret(raw_key, aad_bytes=aad)
        hint = _masked_key_hint(raw_key)
        fp = _key_fingerprint(raw_key, salt=aad)

        def write(unit):
            now = self.now()
            self._require_vault_access(unit, uid, vault, user_scope, write=True)
            slot_row = stored_slot(unit, owner, vault, provider)
            if slot_row is None or slot_row["slot"]["currentCredential"] is None:
                raise ContractError("key_authorization_required")
            record = {
                "ownerSubject": owner,
                "vaultId": vault,
                "provider": provider,
                "slotId": slot_id,
                "configured": True,
                "keyHint": hint,
                "fingerprint": fp,
                "keyVersion": key_version,
                **sealed,
                "availableModels": models,
                "defaultModelId": chosen_default,
                "paidTierConfirmed": paid_tier_confirmed,
                "modelsUpdatedAt": now,
                "createdAt": existing.get("createdAt") or now,
                "updatedAt": now,
            }
            unit.put(api_key_path(owner, vault, provider), record)
            # Wallet-safe default: if /mcp/v4 is active and user had not explicitly chosen
            # a route yet, preserve "mcp" as default so binding an API key never auto-bills.
            sk_row = unit.get(sealed_keys_path(owner, vault, provider))
            pref = unit.get(route_pref_path(owner, vault, provider))
            if sk_row and sk_row.get("tokenSealedAgentKeys") and pref is None:
                unit.put(
                    route_pref_path(owner, vault, provider),
                    {
                        "ownerSubject": owner,
                        "vaultId": vault,
                        "provider": provider,
                        "slotId": slot_id,
                        "preferredRoute": "mcp",
                    },
                )
            from .provider_dispatch import reconcile_provider_schedules

            reconcile_provider_schedules(unit, owner, vault, provider, now)
            return self._public_view(provider, record)

        return self.store.transact(write)

    def refresh_models(self, uid: str, vault: str, provider: str) -> dict:
        identifier(vault)
        self._check_provider(provider)
        user_scope = self.user_vaults.read(uid, vault)

        def load(unit):
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=False)
            row = unit.get(api_key_path(owner, vault, provider))
            if not row or not row.get("configured"):
                raise ContractError("not_found")
            return owner, row

        owner, row = self.store.transact(load)
        aad = self.cipher.api_key_aad(
            owner_subject=owner,
            vault_id=vault,
            provider=provider,
            slot_id=row["slotId"],
            key_version=row["keyVersion"],
        )
        with self.cipher.unseal_secret(row, aad_bytes=aad) as key_bytes:
            models, paid_tier_confirmed = discover_provider_models(
                provider, key_bytes.decode("utf-8"), transport=self.transport
            )

        def write(unit):
            now = self.now()
            self._require_vault_access(unit, uid, vault, user_scope, write=True)
            current = unit.get(api_key_path(owner, vault, provider))
            if not current or current.get("keyVersion") != row["keyVersion"]:
                raise ContractError("version_conflict")
            current_default = current.get("defaultModelId")
            still_ok = any(
                m["modelId"] == current_default and m["status"] == "available" for m in models
            )
            next_default = current_default if still_ok else _pick_default_model(models, None)
            updated = {
                **current,
                "availableModels": models,
                "defaultModelId": next_default,
                "paidTierConfirmed": paid_tier_confirmed,
                "modelsUpdatedAt": now,
                "updatedAt": now,
            }
            unit.put(api_key_path(owner, vault, provider), updated)
            return self._public_view(provider, updated)

        return self.store.transact(write)

    def set_default_model(self, uid: str, vault: str, provider: str, model_id: str) -> dict:
        identifier(vault)
        self._check_provider(provider)
        if type(model_id) is not str or not 1 <= len(model_id) <= 128:
            raise ContractError("malformed_request")
        user_scope = self.user_vaults.read(uid, vault)

        def write(unit):
            now = self.now()
            owner = self._require_vault_access(unit, uid, vault, user_scope, write=True)
            row = unit.get(api_key_path(owner, vault, provider))
            if not row or not row.get("configured"):
                raise ContractError("not_found")
            chosen = _pick_default_model(row.get("availableModels") or [], model_id)
            updated = {**row, "defaultModelId": chosen, "updatedAt": now}
            unit.put(api_key_path(owner, vault, provider), updated)
            return self._public_view(provider, updated)

        return self.store.transact(write)

    def delete_key(self, uid: str, vault: str, provider: str) -> dict:
        identifier(vault)
        self._check_provider(provider)
        user_scope = self.user_vaults.read(uid, vault)

        def write(unit):
            from .provider_connections import slot_path, stored_slot
            from .provider_dispatch import job_key, job_path, reconcile_provider_schedules
            from .tasks import _index

            owner = self._require_vault_access(unit, uid, vault, user_scope, write=True)
            path = api_key_path(owner, vault, provider)
            pref_path = route_pref_path(owner, vault, provider)
            sk_path = sealed_keys_path(owner, vault, provider)

            existing_key = unit.get(path)
            pref = unit.get(pref_path)
            slot_doc = stored_slot(unit, owner, vault, provider)
            sk_doc = unit.get(sk_path)
            current_cred = None if slot_doc is None else slot_doc["slot"].get("currentCredential")
            conn_path = (
                None
                if current_cred is None
                else document_path("hub_oauth_connections", owner, current_cred["connectionId"])
            )
            slot_conn = None if conn_path is None else unit.get(conn_path)
            auto_revoke = bool(
                slot_conn is not None
                and slot_conn.get("status") == "active"
                and slot_conn.get("transportKind") == "direct_slot"
                and not (sk_doc and sk_doc.get("tokenSealedAgentKeys") is not None)
                and not (
                    provider == "gemini" and pref and pref.get("preferredRoute") == "platform_trial"
                )
            )
            existing_jobs = {}
            if auto_revoke:
                task_idx = _index(unit, owner, vault)["tasks"]
                orch_idx = (
                    unit.get(document_path("hub_agent_orchestrated_tasks", owner, vault)) or {}
                )
                all_tids = list(dict.fromkeys([*task_idx.keys(), *orch_idx.get("taskIds", [])]))
                if all_tids:
                    existing_jobs = unit.get_many(
                        [
                            job_path(owner, vault, tid, job_key("scheduled", "", provider))
                            for tid in all_tids
                        ]
                    )

            if existing_key is not None:
                unit.delete(path)
            if pref and pref.get("preferredRoute") == "api_key":
                unit.delete(pref_path)

            if auto_revoke:
                if sk_doc is not None:
                    unit.delete(sk_path)
                unit.put(
                    conn_path, {**slot_conn, "status": "revoked", "transportStatus": "revoked"}
                )
                next_slot = {
                    **slot_doc["slot"],
                    "slotVersion": slot_doc["slot"]["slotVersion"] + 1,
                    "currentCredential": None,
                }
                unit.put(slot_path(owner, provider), {**slot_doc, "slot": next_slot})
                for jpath, jrow in existing_jobs.items():
                    if jrow is not None:
                        unit.delete(jpath)
            else:
                reconcile_server_sealed_keys(unit, owner, vault, provider)
                reconcile_provider_schedules(unit, owner, vault, provider, self.now())
            return self._public_view(provider, None)

        return self.store.transact(write)
