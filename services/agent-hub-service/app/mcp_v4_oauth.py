"""Allowlisted RFC 7591 DCR, single-hop merged consent, and K_token-bound OAuth 2.1 for /mcp/v4.

Zero bytes of K_token are persisted in Firestore or written to logs; only
SHA-256 digests of full opaque tokens are stored, while K_token rides inside the
returned OAuth token family across refresh_token rotations and is verified
transitively via the full-token hash.
"""

import base64
import hashlib
import os
import re
import secrets
import time
from dataclasses import dataclass
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from folioview_shared.encrypted.agent_credentials import (
    AGENT_CREDENTIAL_PROFILE,
    approve_credential,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts, signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import b64url_decode, b64url_encode, canonical_json
from folioview_shared.encrypted.persistent_agents import (
    initial_agent_identity,
    validate_persistent_schema,
    verify_agent_identity_binding,
)
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    prepare_provider_activation,
    provider_slot_id,
    validate_provider_connection_schema,
)
from folioview_shared.encrypted.resource_consents import validate_resource_consent_schema
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.sealed_agent_keys import (
    validate_server_sealed_agent_keys,
    validate_token_sealed_agent_keys,
)
from folioview_shared.identity import owner_key

from .agent_rollout import (
    WORKSPACE_ADMISSION,
    admitted_users_enabled,
    owner_allowed,
    require_owner_enrollment,
)
from .native_origin import BRAND_ORIGIN, branded_native_request
from .native_transport import (
    USER_AUTHORITY_TRANSITION,
    NativeConnectionOwnerService,
    configured_native_vaults,
)
from .oauth import (
    AUTHORIZATION_CODE_SECONDS,
    MAX_CONNECTIONS,
    PENDING_SECONDS,
    OAuthFailure,
    _copy,
    _random,
    _row,
)
from .oauth_config import OAuthConfig, digest, https_url
from .persistent_agents import (
    identity_path,
    linked_connection,
    snapshot,
    stored_identity,
)
from .preparations import source_versions
from .provider_connections import (
    ProviderConnectionService,
    _activation_slot,
    require_provider_current,
    sealed_keys_path,
    slot_path,
    stored_slot,
)
from .provider_connections import (
    operation_path as slot_operation_path,
)
from .store import (
    StoreUnavailable,
    document_path,
    private_resource_writer_fence_path,
    require_legacy_private_writer,
)
from .vaults import _current, identifier

MCP_V4_PROFILE = "folioview.mcp-v4-oauth.v1"
MCP_V4_SCOPE = "mcp:v4"
SUPPORTED_LOCALES = ("zh", "zh-Hant", "en")
ACCESS_TTL_SECONDS = 600
REFRESH_IDLE_SECONDS = 180 * 86400
DCR_POOL_MAX = 256
PENDING_POOL_MAX = 64

_SEGMENT_RE = re.compile(r"[A-Za-z0-9_-]{43,128}\Z")
_KEY_PART_RE = re.compile(r"[A-Za-z0-9_-]{43}\Z")
_CLIENT_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z")
_LOCALE_LIST_RE = re.compile(
    r"[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*(?: [A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*){0,7}\Z"
)
_GEMINI_SUFFIX_RE = re.compile(r"[A-Za-z0-9._~/-]{1,256}\Z")

OFFICIAL_EXACT_REDIRECTS = {
    "https://claude.ai/api/mcp/auth_callback": "claude",
    "https://claude.com/api/mcp/auth_callback": "claude",
    "https://vertexaisearch.cloud.google.com/oauth-redirect": "gemini",
    "https://chatgpt.com/connector_platform_oauth_redirect": "chatgpt",
    "https://platform.openai.com/apps-manage/oauth": "chatgpt",
    "https://muse.ai/oauth/callback": "muse",
    "https://www.muse.ai/oauth/callback": "muse",
    "https://poppy.muse.ai/oauth/callback": "muse",
    "https://agent.meta.ai/api/hatch/oauth/callback": "muse",
}
GEMINI_REDIRECT_PREFIX = "https://oauth-redirect.googleusercontent.com/r/"


def infer_provider_for_redirect_uri(uri: str) -> str:
    """Validate callback URI against official 4-provider allowlist and infer provider."""
    try:
        parsed = https_url(uri)
    except ValueError:
        raise OAuthFailure("invalid_redirect_uri") from None
    if parsed.query or ".." in parsed.path or "//" in parsed.path:
        raise OAuthFailure("invalid_redirect_uri")
    exact = OFFICIAL_EXACT_REDIRECTS.get(uri)
    if exact is not None:
        return exact
    if uri.startswith(GEMINI_REDIRECT_PREFIX):
        suffix = uri[len(GEMINI_REDIRECT_PREFIX) :]
        if _GEMINI_SUFFIX_RE.fullmatch(suffix) is not None and not suffix.startswith("/"):
            return "gemini"
    raise OAuthFailure("invalid_redirect_uri")


def normalize_ui_locales(raw: object) -> str | None:
    """Resolve bounded OIDC ui_locales to 'zh' | 'zh-Hant' | 'en', or None if omitted/other."""
    if raw is None or raw == "":
        return None
    if type(raw) is not str or len(raw) > 128 or _LOCALE_LIST_RE.fullmatch(raw) is None:
        raise OAuthFailure("invalid_request")
    for tag in raw.split(" "):
        lower = tag.lower()
        if lower in {"zh-hant", "zh-tw", "zh-hk", "zh-mo"} or lower.startswith("zh-hant-"):
            return "zh-Hant"
        if lower == "zh" or lower in {"zh-hans", "zh-cn", "zh-sg"} or lower.startswith("zh-hans-"):
            return "zh"
        if lower == "en" or lower.startswith("en-"):
            return "en"
    return None


@dataclass(frozen=True)
class McpV4Config:
    base: OAuthConfig
    base_origin: str
    consent_url: str

    @property
    def issuer(self) -> str:
        return self.base_origin + "/oauth/v4"

    @property
    def resource(self) -> str:
        return self.base_origin + "/mcp/v4"

    @property
    def audience(self) -> str:
        return self.base_origin


@dataclass(frozen=True)
class McpV4Principal:
    owner_uid: str
    owner_subject: str
    vault_id: str
    provider: str
    connection_id: str
    authorization_id: str
    client_id: str
    slot_id: str
    slot_generation: int
    credential_fingerprint: str
    expires_at: int
    token_key: bytes


@dataclass(frozen=True)
class _ResolvedClient:
    client_id: str
    provider: str
    redirects: tuple[str, ...]
    method: str
    secret_hash: str | None


def _mcp_v4_config(*, branded: bool | None = None) -> McpV4Config:
    base = OAuthConfig.environment()
    if branded is None:
        branded = branded_native_request()
    if branded:
        if base.issuer == BRAND_ORIGIN:
            raise ContractError("authorization_unavailable")
        base_origin = BRAND_ORIGIN
    else:
        base_origin = base.issuer
    owner_url = os.getenv("HUB_AGENT_OWNER_URL", "").strip()
    if owner_url:
        try:
            parsed = https_url(owner_url)
            if parsed.query:
                raise ValueError
        except ValueError:
            raise ContractError("authorization_unavailable") from None
        consent_url = owner_url
    else:
        consent_url = base.consent_url
    return McpV4Config(base=base, base_origin=base_origin, consent_url=consent_url)


def _split_k_token(opaque: str) -> tuple[str, str, bytes]:
    if type(opaque) is not str or "." not in opaque or len(opaque) > 256:
        raise OAuthFailure("invalid_grant")
    prefix, k_b64 = opaque.split(".", 1)
    if _SEGMENT_RE.fullmatch(prefix) is None or _KEY_PART_RE.fullmatch(k_b64) is None:
        raise OAuthFailure("invalid_grant")
    try:
        raw = b64url_decode(k_b64, exact_bytes=32)
    except ContractError:
        raise OAuthFailure("invalid_grant") from None
    if b64url_encode(raw) != k_b64:
        raise OAuthFailure("invalid_grant")
    return prefix, k_b64, raw


def _pkce_challenge(verifier: str) -> str:
    if (
        type(verifier) is not str
        or not 43 <= len(verifier) <= 128
        or re.fullmatch(r"[A-Za-z0-9._~-]{43,128}\Z", verifier) is None
    ):
        raise OAuthFailure("invalid_grant")
    return b64url_encode(hashlib.sha256(verifier.encode("ascii")).digest())


def _basic_auth(headers: dict[str, str]) -> tuple[str, str] | None:
    auth = headers.get("Authorization")
    if auth is None:
        return None
    if not auth.startswith("Basic ") or len(auth) > 4096:
        raise OAuthFailure("invalid_client", 401)
    try:
        decoded = base64.b64decode(auth[6:].encode("ascii"), validate=True).decode("utf-8")
    except Exception:
        raise OAuthFailure("invalid_client", 401) from None
    client_id, sep, secret = decoded.partition(":")
    if not sep or not client_id or not secret:
        raise OAuthFailure("invalid_client", 401)
    return client_id, secret


def _dcr_pool(unit) -> dict:
    path = document_path("hub_mcp_v4_oauth_clients", "pool")
    row = unit.get(path)
    if row is None:
        return {"entries": {}}
    if (
        type(row) is not dict
        or set(row) != {"entries"}
        or type(row["entries"]) is not dict
        or len(row["entries"]) > DCR_POOL_MAX
    ):
        raise StoreUnavailable
    return row


def _pending_pool(unit, now: int) -> dict:
    path = document_path("hub_mcp_v4_oauth_pending", "pool")
    row = unit.get(path)
    if row is None:
        return {"window": now // 3600, "count": 0, "entries": {}}
    if (
        type(row) is not dict
        or set(row) != {"window", "count", "entries"}
        or type(row["entries"]) is not dict
        or len(row["entries"]) > PENDING_POOL_MAX
        or type(row["count"]) is not int
    ):
        raise StoreUnavailable
    if row["window"] != now // 3600:
        row["window"], row["count"] = now // 3600, 0
    row["entries"] = {k: v for k, v in row["entries"].items() if v["expiresAt"] > now}
    return row


class McpV4OAuthService:
    """Unified /mcp/v4 OAuth 2.1, allowlisted DCR, and K_token-bound token-family service."""

    def __init__(self, store, *, clock=time.time, branded: bool | None = None, user_vaults=None):
        self.store = store
        self.clock = clock
        self.config = _mcp_v4_config(branded=branded)
        self.user_vaults = user_vaults or configured_native_vaults(store)

    def now(self) -> int:
        value = self.clock()
        if type(value) not in (int, float) or not 0 <= value <= 253402300799:
            raise StoreUnavailable
        return int(value)

    def metadata(self) -> dict:
        return {
            "issuer": self.config.issuer,
            "authorization_endpoint": self.config.issuer + "/authorize",
            "token_endpoint": self.config.issuer + "/token",
            "revocation_endpoint": self.config.issuer + "/revoke",
            "registration_endpoint": self.config.issuer + "/register",
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "token_endpoint_auth_methods_supported": [
                "none",
                "client_secret_basic",
                "client_secret_post",
            ],
            "revocation_endpoint_auth_methods_supported": [
                "none",
                "client_secret_basic",
                "client_secret_post",
            ],
            "code_challenge_methods_supported": ["S256"],
            "scopes_supported": [MCP_V4_SCOPE],
            "ui_locales_supported": list(SUPPORTED_LOCALES),
            "authorization_response_iss_parameter_supported": True,
        }

    def protected_metadata(self) -> dict:
        return {
            "resource": self.config.resource,
            "resource_name": "Foliocrew",
            "authorization_servers": [self.config.issuer],
            "scopes_supported": [MCP_V4_SCOPE],
            "bearer_methods_supported": ["header"],
        }

    def _resolve_client(self, unit, client_id: object) -> _ResolvedClient | None:
        if type(client_id) is not str or _CLIENT_ID_RE.fullmatch(client_id) is None:
            return None
        for static in self.config.base.clients:
            if static.client_id == client_id:
                return _ResolvedClient(
                    client_id=static.client_id,
                    provider=static.provider,
                    redirects=static.redirects,
                    method=static.method,
                    secret_hash=static.secret_hash,
                )
        pool = _dcr_pool(unit)
        entry = pool["entries"].get(client_id)
        if entry is None:
            return None
        return _ResolvedClient(
            client_id=entry["clientId"],
            provider=entry["provider"],
            redirects=tuple(entry["redirectUris"]),
            method=entry["tokenEndpointAuthMethod"],
            secret_hash=entry["secretSha256"],
        )

    def _authenticate_client(self, unit, form: dict, headers: dict[str, str]) -> _ResolvedClient:
        basic = _basic_auth(headers)
        form_id = form.get("client_id")
        form_secret = form.get("client_secret")
        if basic is not None and form_id is not None and form_id != basic[0]:
            raise OAuthFailure("invalid_client", 401)
        client_id = basic[0] if basic is not None else form_id
        client = self._resolve_client(unit, client_id)
        if client is None:
            raise OAuthFailure("invalid_client", 401)
        if client.method == "client_secret_basic":
            if (
                form_secret is not None
                or basic is None
                or not client.secret_hash
                or not secrets.compare_digest(client.secret_hash, digest(basic[1]))
            ):
                raise OAuthFailure("invalid_client", 401)
        elif client.method == "client_secret_post":
            if (
                basic is not None
                or type(form_secret) is not str
                or not form_secret
                or not client.secret_hash
                or not secrets.compare_digest(client.secret_hash, digest(form_secret))
            ):
                raise OAuthFailure("invalid_client", 401)
        elif basic is not None or form_secret is not None:
            raise OAuthFailure("invalid_client", 401)
        return client

    def register_client(self, payload: object) -> dict:
        if type(payload) is not dict or len(canonical_json(payload)) > 8192:
            raise OAuthFailure("invalid_client_metadata")
        if "redirect_uris" not in payload:
            raise OAuthFailure("invalid_client_metadata")
        redirects = payload["redirect_uris"]
        if (
            type(redirects) is not list
            or not 1 <= len(redirects) <= 4
            or any(type(uri) is not str for uri in redirects)
            or len(set(redirects)) != len(redirects)
        ):
            raise OAuthFailure("invalid_redirect_uri")
        providers = {infer_provider_for_redirect_uri(uri) for uri in redirects}
        if len(providers) != 1:
            raise OAuthFailure("invalid_redirect_uri")
        provider = next(iter(providers))
        method = payload.get("token_endpoint_auth_method", "none")
        if method not in {"none", "client_secret_basic", "client_secret_post"}:
            raise OAuthFailure("invalid_client_metadata")
        grants = payload.get("grant_types", ["authorization_code", "refresh_token"])
        if (
            type(grants) is not list
            or not grants
            or not set(grants) <= {"authorization_code", "refresh_token"}
            or "authorization_code" not in grants
        ):
            raise OAuthFailure("invalid_client_metadata")
        responses = payload.get("response_types", ["code"])
        if responses != ["code"]:
            raise OAuthFailure("invalid_client_metadata")
        scope = payload.get("scope")
        if scope is not None and (type(scope) is not str or len(scope) > 256):
            raise OAuthFailure("invalid_client_metadata")
        client_name = payload.get("client_name")
        if client_name is not None:
            if (
                type(client_name) is not str
                or not 1 <= len(client_name) <= 128
                or any(ord(c) < 32 or ord(c) == 127 for c in client_name)
            ):
                raise OAuthFailure("invalid_client_metadata")

        now = self.now()
        client_id = _random("dcr_")
        client_secret = (
            _random("dcs_") if method in {"client_secret_basic", "client_secret_post"} else None
        )
        secret_hash = None if client_secret is None else digest(client_secret)

        def write(unit):
            pool = _dcr_pool(unit)
            entries = dict(pool["entries"])
            while len(entries) >= DCR_POOL_MAX:
                oldest = min(entries, key=lambda key: entries[key].get("createdAt", 0))
                entries.pop(oldest)
            entries[client_id] = {
                "ownerSubject": None,
                "clientId": client_id,
                "provider": provider,
                "redirectUris": list(redirects),
                "tokenEndpointAuthMethod": method,
                "secretSha256": secret_hash,
                "clientName": client_name,
                "createdAt": now,
            }
            unit.put(document_path("hub_mcp_v4_oauth_clients", "pool"), {"entries": entries})

        self.store.transact(write)
        response = {
            "client_id": client_id,
            "client_id_issued_at": now,
            "redirect_uris": list(redirects),
            "token_endpoint_auth_method": method,
            "grant_types": list(grants),
            "response_types": ["code"],
            "scope": MCP_V4_SCOPE,
            "provider": provider,
        }
        if client_name is not None:
            response["client_name"] = client_name
        if client_secret is not None:
            response["client_secret"] = client_secret
            response["client_secret_expires_at"] = 0
        return response

    def authorize(self, params: dict, browser: str) -> tuple[str, str | None]:
        allowed = {
            "response_type",
            "client_id",
            "redirect_uri",
            "scope",
            "state",
            "code_challenge",
            "code_challenge_method",
            "resource",
            "ui_locales",
        }
        if (
            type(params) is not dict
            or not set(params) <= allowed
            or not {
                "response_type",
                "client_id",
                "redirect_uri",
                "state",
                "code_challenge",
                "code_challenge_method",
            }
            <= set(params)
            or params.get("response_type") != "code"
            or ("resource" in params and params["resource"] != self.config.resource)
            or params.get("code_challenge_method") != "S256"
            or type(params.get("code_challenge")) is not str
            or _KEY_PART_RE.fullmatch(params["code_challenge"]) is None
            or type(params.get("state")) is not str
            or not 16 <= len(params["state"]) <= 1024
            or _KEY_PART_RE.fullmatch(browser or "") is None
        ):
            raise OAuthFailure("invalid_request")
        raw_scope = params.get("scope")
        if raw_scope not in {None, ""} and (
            type(raw_scope) is not str or set(raw_scope.split()) != {MCP_V4_SCOPE}
        ):
            raise OAuthFailure("invalid_scope")
        locale = normalize_ui_locales(params.get("ui_locales"))
        stored_params = {k: v for k, v in _copy(params).items() if k != "ui_locales"}
        stored_params["resource"] = self.config.resource
        stored_params["scope"] = MCP_V4_SCOPE
        request_id = _random("v4_request_")

        def create(unit):
            now = self.now()
            client = self._resolve_client(unit, params["client_id"])
            if client is None or params["redirect_uri"] not in client.redirects:
                raise OAuthFailure("invalid_request")
            pool = _pending_pool(unit, now)
            if len(pool["entries"]) >= PENDING_POOL_MAX or pool["count"] >= 256:
                raise OAuthFailure("temporarily_unavailable", 503)
            pool["count"] += 1
            pool["entries"][request_id] = {
                "params": stored_params,
                "provider": client.provider,
                "locale": locale,
                "browserHash": digest(browser),
                "ownerSubject": None,
                "connectionId": _random("connection_"),
                "authorizationId": _random("authorization_"),
                "expiresAt": now + PENDING_SECONDS,
                "status": "pending",
                "callback": None,
            }
            unit.put(document_path("hub_mcp_v4_oauth_pending", "pool"), pool)

        self.store.transact(create)
        return request_id, locale

    def _pending_entry(
        self, unit, uid: str, request_id: str, browser: str
    ) -> tuple[str, dict, dict]:
        owner = owner_key(uid)
        require_owner_enrollment(owner)
        now = self.now()
        pool = _pending_pool(unit, now)
        row = pool["entries"].get(request_id)
        if (
            row is None
            or row["expiresAt"] <= now
            or row["params"]["resource"] != self.config.resource
            or not secrets.compare_digest(row["browserHash"], digest(browser))
            or row["ownerSubject"] not in (None, owner)
        ):
            raise ContractError("not_found")
        return owner, pool, row

    def pending(self, uid: str, request_id: str, browser: str) -> dict:
        def read(unit):
            owner, _, row = self._pending_entry(unit, uid, request_id, browser)
            vault_row = unit.get(document_path("hub_vaults", owner))
            vault_id = None if vault_row is None else vault_row["vaultId"]
            provider = row["provider"]
            slot_id = provider_slot_id(owner, provider)
            current_slot = None
            retired = []
            if vault_id is not None:
                user_scope = (
                    self.user_vaults.read(uid, vault_id)
                    if owner == self.user_vaults.owner
                    else None
                )
                transition = (
                    None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
                )
                service = ProviderConnectionService(
                    self.store,
                    audience=self.config.audience,
                    client_ids=[c.client_id for c in self.config.base.clients],
                    clock=self.clock,
                    user_vaults=self.user_vaults,
                )
                stored = stored_slot(unit, owner, vault_id, provider)
                records, _ = service.inventory(
                    unit, owner, vault_id, provider, stored, batch=True, transition=transition
                )
                scoped = _activation_slot(unit, owner, stored, records, transition)
                current_slot = None if scoped is None else scoped["slot"]
                retired = [r["reference"] for r in records]
            return {
                "contractVersion": CONTRACT_VERSION,
                "profile": MCP_V4_PROFILE,
                "requestId": request_id,
                "clientId": row["params"]["client_id"],
                "connectionId": row["connectionId"],
                "provider": provider,
                "slotId": slot_id,
                "scope": MCP_V4_SCOPE,
                "locale": row["locale"],
                "status": row["status"],
                "expiresAt": row["expiresAt"],
                "vaultId": vault_id,
                "audience": self.config.audience,
                "resource": self.config.resource,
                "currentSlot": current_slot,
                "retirementCandidates": retired,
            }

        return self.store.transact(read)

    @staticmethod
    def _callback_key(browser: str, k_token: bytes, request_id: str) -> bytes:
        return HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=request_id.encode("utf-8"),
            info=b"folioview.mcp-v4-callback.v1",
        ).derive(browser.encode("ascii") + b"\0" + k_token)

    def complete(
        self,
        uid: str,
        request_id: str,
        browser: str,
        payload: object,
        operation_id: str,
        *,
        catalogue=None,
    ) -> dict:
        """Single-hop consent: install slot, agent keys, tokenSealedAgentKeys, and issue code."""
        validate_schema("OperationIdentifier", operation_id)
        if (
            type(payload) is not dict
            or not {"vaultId", "slotCommand", "tokenSealedAgentKeys", "tokenKey"} <= set(payload)
            or not set(payload)
            <= {
                "vaultId",
                "slotCommand",
                "tokenSealedAgentKeys",
                "tokenKey",
                "serverSealedAgentKeys",
                "resourceConsent",
            }
            or len(canonical_json(payload)) > 196608
        ):
            raise ContractError("malformed_request")
        vault_id = payload["vaultId"]
        identifier(vault_id)
        if (
            type(payload["tokenKey"]) is not str
            or _KEY_PART_RE.fullmatch(payload["tokenKey"]) is None
        ):
            raise ContractError("malformed_request")
        k_token = b64url_decode(payload["tokenKey"], exact_bytes=32)
        k_b64 = b64url_encode(k_token)
        if k_b64 != payload["tokenKey"]:
            raise ContractError("malformed_request")
        slot_cmd = payload["slotCommand"]
        if (
            type(slot_cmd) is not dict
            or set(slot_cmd) != {"approval", "review", "credential"}
            or type(slot_cmd["credential"]) is not dict
            or set(slot_cmd["credential"]) != {"binding", "approval"}
        ):
            raise ContractError("malformed_request")
        _, approval_payload = _signed_parts(slot_cmd["approval"])
        approval_payload = validate_provider_connection_schema(
            "ProviderSlotApproval", approval_payload
        )
        if approval_payload["action"] != "activate":
            raise ContractError("malformed_request")
        if approval_payload["stableOperationId"] != operation_id:
            raise ContractError("recipient_binding_mismatch")

        owner = owner_key(uid)
        consent_spec = payload.get("resourceConsent")
        consent_sources = []
        if consent_spec is not None:
            if (
                type(consent_spec) is not dict
                or not {"command", "operationId"} <= set(consent_spec)
                or not set(consent_spec) <= {"command", "operationId", "sourceStates"}
            ):
                raise ContractError("malformed_request")
            _, cp = _signed_parts(consent_spec["command"])
            validate_resource_consent_schema("PersistentResourceApprovalPayload", cp)
            if catalogue is not None:
                observed = source_versions(catalogue, uid)
                for selected in cp["resources"]:
                    source = observed.get(canonical_json(selected["ref"]))
                    if source is None:
                        raise ContractError("source_unavailable")
                    consent_sources.append(
                        {
                            "ownerSubject": owner,
                            "vaultId": vault_id,
                            "ref": source["ref"],
                            "sourceEpoch": source["sourceEpoch"],
                            "currentRevision": source["revision"],
                            "state": "active",
                        }
                    )
            else:
                raw_states = consent_spec.get("sourceStates") or []
                if type(raw_states) is not list or len(raw_states) > 10:
                    raise ContractError("malformed_request")
                consent_sources = [
                    validate_resource_consent_schema("ConsentSourceState", s) for s in raw_states
                ]

        user_scope = (
            self.user_vaults.read(uid, vault_id) if owner == self.user_vaults.owner else None
        )
        transition = (
            None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
        )
        family_id = _random("v4f_")
        aad = canonical_json([MCP_V4_PROFILE, owner, request_id])

        def write(unit):
            now = self.now()
            owner_id, pool, pending = self._pending_entry(unit, uid, request_id, browser)
            provider = pending["provider"]
            connection = pending["connectionId"]
            slot_id = provider_slot_id(owner_id, provider)
            op_doc_path = slot_operation_path(owner_id, vault_id, provider, operation_id)
            if pending["status"] == "approved":
                saved = pending["callback"]
                try:
                    callback = (
                        AESGCM(self._callback_key(browser, k_token, request_id))
                        .decrypt(
                            b64url_decode(saved["iv"], exact_bytes=12),
                            b64url_decode(saved["ciphertext"], max_bytes=8192),
                            aad,
                        )
                        .decode()
                    )
                except Exception:
                    raise ContractError("idempotency_conflict") from None
                (code,) = parse_qs(urlsplit(callback).query).get("code", ())
                saved_code = _row(unit, "hub_mcp_v4_oauth_codes", digest(code))
                conn = _row(unit, "hub_oauth_connections", owner_id, connection)
                slot_row = stored_slot(unit, owner_id, vault_id, provider)
                if (
                    not saved_code
                    or saved_code["used"]
                    or saved_code["expiresAt"] <= now
                    or not conn
                    or conn["authorizationId"] != pending["authorizationId"]
                    or slot_row is None
                ):
                    raise ContractError("not_found")
                return {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": MCP_V4_PROFILE,
                    "redirectTo": callback,
                    "provider": provider,
                    "slot": slot_row["slot"],
                    "connectionId": connection,
                }

            existing_op = unit.get(op_doc_path)
            if existing_op is not None:
                raise ContractError("idempotency_conflict")

            if user_scope is None:
                require_legacy_private_writer(unit, owner_id)
                vault_row, registry = _current(unit, owner_id, now, vault_id)
            else:
                user_scope.require_current(unit, now)
                vault_row = None
                registry = user_scope.cursor.registry

            service = ProviderConnectionService(
                self.store,
                audience=self.config.audience,
                client_ids=[c.client_id for c in self.config.base.clients],
                clock=self.clock,
                user_vaults=self.user_vaults,
            )
            current = stored_slot(unit, owner_id, vault_id, provider)
            legacy, blockers = service.inventory(
                unit, owner_id, vault_id, provider, current, transition=transition
            )
            scoped_current = _activation_slot(unit, owner_id, current, legacy, transition)
            if blockers or (current is not None and scoped_current is None):
                raise ContractError("version_conflict")
            slot = None if scoped_current is None else scoped_current["slot"]

            review = validate_provider_connection_schema(
                "ProviderConnectionReview", slot_cmd["review"]
            )
            service._review_tasks(unit, owner_id, vault_id, review)
            validate_schema("SignedObject", slot_cmd["credential"]["binding"])
            validate_schema("SignedObject", slot_cmd["credential"]["approval"])
            _, cred_payload = _signed_parts(slot_cmd["credential"]["approval"])
            cred_payload = validate_persistent_schema("AgentCredentialApproval", cred_payload)
            if (
                approval_payload["provider"] != provider
                or approval_payload["slotId"] != slot_id
                or cred_payload["connectionId"] != connection
                or cred_payload["clientId"] != pending["params"]["client_id"]
                or cred_payload["stableOperationId"] != operation_id
                or cred_payload["setupIntentId"] != approval_payload["setupIntentId"]
                or cred_payload["audience"] != self.config.audience
            ):
                raise ContractError("recipient_binding_mismatch")

            index = NativeConnectionOwnerService(self.store, clock=self.clock)._owner(unit, uid)
            if connection not in index["connectionIds"]:
                from .oauth import prune_revoked_connection_ids

                prune_revoked_connection_ids(unit, owner_id, index, keep=(connection,))
            if (
                connection not in index["connectionIds"]
                and len(index["connectionIds"]) >= MAX_CONNECTIONS
            ):
                raise ContractError("version_conflict")

            binding = verify_agent_identity_binding(
                slot_cmd["credential"]["binding"],
                registry=registry,
                owner_subject=owner_id,
                vault_id=vault_id,
                connection_id=connection,
                agent_id=cred_payload["agentId"],
                client_id=cred_payload["clientId"],
                now=now,
            )
            identity = initial_agent_identity(binding)
            lease = approve_credential(
                slot_cmd["credential"]["approval"],
                registry=registry,
                identity=identity,
                current_lease=None,
                setup_intent_id=cred_payload["setupIntentId"],
                audience=self.config.audience,
                now=now,
            )
            token_sealed = validate_token_sealed_agent_keys(
                payload["tokenSealedAgentKeys"],
                owner_subject=owner_id,
                vault_id=vault_id,
                connection_id=connection,
                credential_fingerprint=lease["credentialFingerprint"],
            )
            server_sealed = payload.get("serverSealedAgentKeys")
            if server_sealed is not None:
                server_sealed = validate_server_sealed_agent_keys(
                    server_sealed,
                    owner_subject=owner_id,
                    vault_id=vault_id,
                    provider=provider,
                    slot_id=slot_id,
                    credential_fingerprint=lease["credentialFingerprint"],
                )
            plan = prepare_provider_activation(
                slot_cmd["approval"],
                registry=registry,
                owner_subject=owner_id,
                vault_id=vault_id,
                provider=provider,
                current_slot=slot,
                now=now,
                candidate_lease=lease,
                candidate_identity=identity,
                audience=self.config.audience,
                review=review,
                legacy_credentials=legacy,
            )
            for prior in plan.retire:
                old_conn_id = prior["connectionId"]
                if old_conn_id == connection:
                    continue
                old = linked_connection(unit, owner_id, vault_id, old_conn_id)
                if provider == "chatgpt":
                    from .work_events import route_path

                    unit.delete(route_path(owner_id, vault_id, old_conn_id))
                unit.put(
                    document_path("hub_oauth_connections", owner_id, old_conn_id),
                    {**old, "status": "revoked", "providerSlotId": slot_id},
                )
            conn_record = {
                "ownerSubject": owner_id,
                "vaultId": vault_id,
                "provider": provider,
                "clientId": cred_payload["clientId"],
                "connectionId": connection,
                "authorizationCount": 1,
                "authorizationId": pending["authorizationId"],
                "authorizedAt": now,
                "expiresAt": now + REFRESH_IDLE_SECONDS,
                "approvedScopes": [MCP_V4_SCOPE],
                "grants": {},
                "status": "active",
                "transportKind": "mcp_v4",
                "transportStatus": "awaiting_exchange",
                "nativeResource": self.config.resource,
                "credentialMode": "agent_owned",
                "providerSlotId": slot_id,
            }
            if transition is not None:
                conn_record[USER_AUTHORITY_TRANSITION] = transition
            if admitted_users_enabled():
                conn_record[WORKSPACE_ADMISSION] = True
            if connection not in index["connectionIds"]:
                index["connectionIds"].append(connection)
                unit.put(document_path("hub_oauth_owners", owner_id), index)
            unit.put(document_path("hub_oauth_connections", owner_id, connection), conn_record)

            cred_row = {
                "identity": identity,
                "binding": snapshot(slot_cmd["credential"]["binding"]),
                "revocation": None,
                "operationCount": 1,
                "credentialLease": lease,
                "credentialApproval": snapshot(slot_cmd["credential"]["approval"]),
            }
            cred_receipt = {
                "contractVersion": CONTRACT_VERSION,
                "profile": AGENT_CREDENTIAL_PROFILE,
                "operationId": operation_id,
                "fingerprint": signing_input_fingerprint(slot_cmd["credential"]["approval"]),
                "identity": identity,
                "binding": cred_row["binding"],
                "lease": lease,
                "approval": cred_row["credentialApproval"],
            }
            from .credential_restoration import write_lineage

            write_lineage(unit, owner_id, vault_id, connection, cred_row, None)
            unit.put(identity_path(owner_id, vault_id, connection), cred_row)
            if consent_spec is not None:
                service._apply_inline_consent(
                    unit,
                    owner=owner_id,
                    vault=vault_id,
                    vault_row=vault_row,
                    registry=registry,
                    connection=connection,
                    client_id=cred_payload["clientId"],
                    identity=identity,
                    user_scope=user_scope,
                    consent_spec=consent_spec,
                    sources=consent_sources,
                    now=now,
                )
            unit.put(
                sealed_keys_path(owner_id, vault_id, provider),
                {
                    "ownerSubject": owner_id,
                    "vaultId": vault_id,
                    "provider": provider,
                    "slotId": slot_id,
                    "connectionId": connection,
                    "credentialFingerprint": lease["credentialFingerprint"],
                    "tokenSealedAgentKeys": token_sealed,
                    "serverSealedAgentKeys": server_sealed,
                },
            )
            slot_receipt = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROVIDER_CONNECTION_PROFILE,
                "slot": plan.slot,
                "operation": plan.operation,
                "credentialReceipt": cred_receipt,
                "retainedSelections": list(plan.tasks),
                "requiresFreshGrants": True,
            }
            unit.put(
                slot_path(owner_id, provider),
                {
                    "slot": plan.slot,
                    "retainedSelections": list(plan.tasks),
                    "operationId": operation_id,
                },
            )
            unit.put(
                op_doc_path,
                {
                    "command": {
                        "approval": snapshot(slot_cmd["approval"]),
                        "review": snapshot(review),
                        "credential": snapshot(slot_cmd["credential"]),
                    },
                    "operation": plan.operation,
                    "receipt": snapshot(slot_receipt),
                },
            )

            # Issue authorization code embedding K_token only inside the client return URL;
            # store only digest(code) in Firestore.
            raw_code = _random("v4c_")
            code = f"{raw_code}.{k_b64}"
            code_record = {
                "ownerSubject": owner_id,
                "vaultId": vault_id,
                "provider": provider,
                "connectionId": connection,
                "authorizationId": pending["authorizationId"],
                "familyId": family_id,
                "client_id": pending["params"]["client_id"],
                "redirect_uri": pending["params"]["redirect_uri"],
                "scope": MCP_V4_SCOPE,
                "code_challenge": pending["params"]["code_challenge"],
                "code_challenge_method": "S256",
                "resource": self.config.resource,
                "slotId": plan.slot["slotId"],
                "slotGeneration": plan.slot["slotGeneration"],
                "credentialFingerprint": lease["credentialFingerprint"],
                "expiresAt": now + AUTHORIZATION_CODE_SECONDS,
                "used": False,
            }
            if transition is not None:
                code_record[USER_AUTHORITY_TRANSITION] = transition
            unit.put(document_path("hub_mcp_v4_oauth_codes", digest(code)), code_record)

            u = urlsplit(pending["params"]["redirect_uri"])
            query = [
                ("code", code),
                ("state", pending["params"]["state"]),
                ("iss", self.config.issuer),
            ]
            callback = urlunsplit((u.scheme, u.netloc, u.path, urlencode(query), ""))
            iv = secrets.token_bytes(12)
            pending.update(
                status="approved",
                ownerSubject=owner_id,
                callback={
                    "iv": b64url_encode(iv),
                    "ciphertext": b64url_encode(
                        AESGCM(self._callback_key(browser, k_token, request_id)).encrypt(
                            iv, callback.encode(), aad
                        )
                    ),
                },
            )
            unit.put(document_path("hub_mcp_v4_oauth_pending", "pool"), pool)
            return {
                "contractVersion": CONTRACT_VERSION,
                "profile": MCP_V4_PROFILE,
                "redirectTo": callback,
                "provider": provider,
                "slot": plan.slot,
                "connectionId": connection,
            }

        return self.store.transact(write)

    def _context_active(self, unit, row: dict) -> bool:
        owner = row["ownerSubject"]
        conn = _row(unit, "hub_oauth_connections", owner, row["connectionId"])
        if conn is None:
            return False
        authority = row.get(USER_AUTHORITY_TRANSITION)
        fence = unit.get(private_resource_writer_fence_path(owner))
        if fence is None:
            if authority is not None:
                return False
        elif (
            self.user_vaults.owner != owner
            or fence.get("state") != "transferred"
            or fence.get("ownerSubject") != owner
            or fence.get("vaultId") != row["vaultId"]
            or fence.get("writerEpoch") != 2
            or fence.get("transitionFingerprint") != authority
        ):
            return False
        return bool(
            owner_allowed(owner, connection=conn)
            and conn.get("transportKind") == "mcp_v4"
            and conn.get("nativeResource") == self.config.resource
            and conn.get("ownerSubject") == owner
            and conn.get("vaultId") == row["vaultId"]
            and conn.get("provider") == row["provider"]
            and conn.get("connectionId") == row["connectionId"]
            and conn.get("authorizationId") == row["authorizationId"]
            and conn.get(USER_AUTHORITY_TRANSITION) == authority
            and conn.get("status") == "active"
            and conn.get("approvedScopes") == [MCP_V4_SCOPE]
            and conn.get("grants") == {}
        )

    def _revoke_family(self, unit, family_id: str, *, disconnect: bool = False) -> None:
        family = _row(unit, "hub_mcp_v4_oauth_families", family_id)
        if family is None:
            return
        family["revoked"] = True
        unit.put(document_path("hub_mcp_v4_oauth_families", family_id), family)
        owner = family["ownerSubject"]
        conn = _row(unit, "hub_oauth_connections", owner, family["connectionId"])
        if conn is not None and conn.get("authorizationId") == family["authorizationId"]:
            if disconnect:
                conn["status"] = "revoked"
                conn["transportStatus"] = "revoked"
                sk_path = sealed_keys_path(owner, family["vaultId"], family["provider"])
                sk = unit.get(sk_path)
                if sk is not None and sk.get("connectionId") == family["connectionId"]:
                    if sk.get("serverSealedAgentKeys") is None:
                        unit.delete(sk_path)
                    else:
                        unit.put(sk_path, {**sk, "tokenSealedAgentKeys": None})
            else:
                conn["transportStatus"] = "reauth_required"
            unit.put(document_path("hub_oauth_connections", owner, family["connectionId"]), conn)

    def protocol(self, form: dict, headers: dict[str, str], endpoint: str):
        if endpoint not in {"token", "revoke"} or type(form) is not dict:
            raise OAuthFailure("invalid_request")
        private_headers = {
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
            "Referrer-Policy": "no-referrer",
        }
        if endpoint == "token":
            if "resource" not in form:
                form = {**form, "resource": self.config.resource}
            if form.get("resource") != self.config.resource:
                raise OAuthFailure("invalid_target")
            grant_type = form.get("grant_type")
            if grant_type == "authorization_code":
                required = {"grant_type", "resource", "code", "redirect_uri", "code_verifier"}
                optional = {"client_id", "client_secret"}
            elif grant_type == "refresh_token":
                required = {"grant_type", "resource", "refresh_token"}
                optional = {"client_id", "client_secret", "scope"}
            else:
                raise OAuthFailure("unsupported_grant_type")
            if not required <= set(form) or set(form) - required - optional:
                raise OAuthFailure("invalid_request")
            if "scope" in form and form["scope"] != MCP_V4_SCOPE:
                raise OAuthFailure("invalid_scope")
        else:
            if "token" not in form or set(form) - {
                "client_id",
                "client_secret",
                "token",
                "token_type_hint",
                "resource",
            }:
                raise OAuthFailure("invalid_request")
            if "resource" in form and form["resource"] != self.config.resource:
                raise OAuthFailure("invalid_target")

        def run(unit):
            now = self.now()
            client = self._authenticate_client(unit, form, headers)
            if endpoint == "revoke":
                token_str = form.get("token", "")
                for coll, kind in (
                    ("hub_mcp_v4_oauth_refresh", "refresh"),
                    ("hub_mcp_v4_oauth_access", "access"),
                ):
                    row = _row(unit, coll, digest(token_str))
                    if row is not None and row["client_id"] == client.client_id:
                        self._revoke_family(unit, row["familyId"], disconnect=(kind == "refresh"))
                        if kind == "access":
                            row["revoked"] = True
                            unit.put(document_path(coll, digest(token_str)), row)
                return 200, {}, private_headers

            grant_type = form["grant_type"]
            if grant_type == "authorization_code":
                code = form["code"]
                _, k_b64, _ = _split_k_token(code)
                code_hash = digest(code)
                row = _row(unit, "hub_mcp_v4_oauth_codes", code_hash)
                if row is None or row["client_id"] != client.client_id:
                    raise OAuthFailure("invalid_grant")
                if row["used"]:
                    self._revoke_family(unit, row["familyId"])
                    return (400, {"error": "invalid_grant"}, private_headers)
                if (
                    row["expiresAt"] <= now
                    or row["redirect_uri"] != form["redirect_uri"]
                    or row["resource"] != form["resource"]
                    or _pkce_challenge(form["code_verifier"]) != row["code_challenge"]
                    or not self._context_active(unit, row)
                ):
                    raise OAuthFailure("invalid_grant")
                row["used"] = True
                unit.put(document_path("hub_mcp_v4_oauth_codes", code_hash), row)
                family_id = row["familyId"]
                base_context = {
                    "ownerSubject": row["ownerSubject"],
                    "vaultId": row["vaultId"],
                    "provider": row["provider"],
                    "connectionId": row["connectionId"],
                    "authorizationId": row["authorizationId"],
                    "slotId": row["slotId"],
                    "slotGeneration": row["slotGeneration"],
                    "credentialFingerprint": row["credentialFingerprint"],
                    "familyId": family_id,
                }
                if USER_AUTHORITY_TRANSITION in row:
                    base_context[USER_AUTHORITY_TRANSITION] = row[USER_AUTHORITY_TRANSITION]
                prev_family = _row(unit, "hub_mcp_v4_oauth_families", family_id)
                if prev_family is not None:
                    raise OAuthFailure("invalid_grant")
                issued_count = 1
            else:
                refresh_token = form["refresh_token"]
                _, k_b64, _ = _split_k_token(refresh_token)
                refresh_hash = digest(refresh_token)
                row = _row(unit, "hub_mcp_v4_oauth_refresh", refresh_hash)
                if row is None or row["client_id"] != client.client_id:
                    raise OAuthFailure("invalid_grant")
                if row["used"] or row["revoked"]:
                    self._revoke_family(unit, row["familyId"])
                    return (400, {"error": "invalid_grant"}, private_headers)
                family = _row(unit, "hub_mcp_v4_oauth_families", row["familyId"])
                if (
                    family is None
                    or family["revoked"]
                    or family["expiresAt"] <= now
                    or family["currentRefreshHash"] != refresh_hash
                    or row["expiresAt"] <= now
                    or row["resource"] != form["resource"]
                    or not self._context_active(unit, row)
                ):
                    raise OAuthFailure("invalid_grant")
                row["used"] = True
                unit.put(document_path("hub_mcp_v4_oauth_refresh", refresh_hash), row)
                family_id = row["familyId"]
                base_context = {
                    "ownerSubject": row["ownerSubject"],
                    "vaultId": row["vaultId"],
                    "provider": row["provider"],
                    "connectionId": row["connectionId"],
                    "authorizationId": row["authorizationId"],
                    "slotId": row["slotId"],
                    "slotGeneration": row["slotGeneration"],
                    "credentialFingerprint": row["credentialFingerprint"],
                    "familyId": family_id,
                }
                if USER_AUTHORITY_TRANSITION in row:
                    base_context[USER_AUTHORITY_TRANSITION] = row[USER_AUTHORITY_TRANSITION]
                issued_count = family["issuedCount"] + 1

            new_access = f"{_random('v4a_')}.{k_b64}"
            new_refresh = f"{_random('v4r_')}.{k_b64}"
            deadline = now + REFRESH_IDLE_SECONDS
            family_doc = {
                **base_context,
                "expiresAt": deadline,
                "revoked": False,
                "issuedCount": issued_count,
                "currentRefreshHash": digest(new_refresh),
            }
            token_row = {
                **base_context,
                "client_id": client.client_id,
                "scope": MCP_V4_SCOPE,
                "resource": self.config.resource,
                "revoked": False,
                "expiresAt": now + ACCESS_TTL_SECONDS,
            }
            refresh_row = {
                **token_row,
                "expiresAt": deadline,
                "used": False,
            }
            for coll, raw_tok, doc in (
                ("hub_mcp_v4_oauth_access", new_access, token_row),
                ("hub_mcp_v4_oauth_refresh", new_refresh, refresh_row),
            ):
                tok_hash = digest(raw_tok)
                if _row(unit, coll, tok_hash) is not None:
                    raise StoreUnavailable
                unit.put(document_path(coll, tok_hash), doc)
            unit.put(document_path("hub_mcp_v4_oauth_families", family_id), family_doc)
            conn = _row(
                unit,
                "hub_oauth_connections",
                base_context["ownerSubject"],
                base_context["connectionId"],
            )
            conn["expiresAt"] = deadline
            conn["transportStatus"] = "active"
            unit.put(
                document_path(
                    "hub_oauth_connections",
                    base_context["ownerSubject"],
                    base_context["connectionId"],
                ),
                conn,
            )
            return (
                200,
                {
                    "token_type": "Bearer",
                    "access_token": new_access,
                    "refresh_token": new_refresh,
                    "expires_in": ACCESS_TTL_SECONDS,
                    "scope": MCP_V4_SCOPE,
                },
                private_headers,
            )

        return self.store.transact(run)

    def authenticate(self, access_token: str) -> McpV4Principal:
        try:
            _, _, k_token = _split_k_token(access_token)
        except OAuthFailure:
            raise OAuthFailure("invalid_token", 401) from None
        tok_hash = digest(access_token)

        def read(unit):
            now = self.now()
            row = _row(unit, "hub_mcp_v4_oauth_access", tok_hash)
            if (
                row is None
                or row["revoked"]
                or row["expiresAt"] <= now
                or row["resource"] != self.config.resource
                or row["scope"] != MCP_V4_SCOPE
            ):
                raise OAuthFailure("invalid_token", 401)
            family = _row(unit, "hub_mcp_v4_oauth_families", row["familyId"])
            if (
                family is None
                or family["revoked"]
                or family["expiresAt"] <= now
                or family.get(USER_AUTHORITY_TRANSITION) != row.get(USER_AUTHORITY_TRANSITION)
                or not self._context_active(unit, row)
            ):
                raise OAuthFailure("invalid_token", 401)
            owner_id = row["ownerSubject"]
            owner_doc = unit.get(document_path("hub_oauth_owners", owner_id))
            if owner_doc is None or owner_key(owner_doc["ownerUid"]) != owner_id:
                raise StoreUnavailable
            conn = _row(unit, "hub_oauth_connections", owner_id, row["connectionId"])
            if conn is None or row["client_id"] != conn["clientId"]:
                raise OAuthFailure("invalid_token", 401)
            ident_row = stored_identity(unit, owner_id, row["vaultId"], row["connectionId"])
            if ident_row is None or "credentialLease" not in ident_row:
                raise OAuthFailure("invalid_token", 401)
            try:
                require_provider_current(
                    unit, owner_id, row["vaultId"], row["connectionId"], conn, ident_row, now
                )
            except ContractError:
                raise OAuthFailure("invalid_token", 401) from None
            return McpV4Principal(
                owner_uid=owner_doc["ownerUid"],
                owner_subject=owner_id,
                vault_id=row["vaultId"],
                provider=row["provider"],
                connection_id=row["connectionId"],
                authorization_id=row["authorizationId"],
                client_id=row["client_id"],
                slot_id=row["slotId"],
                slot_generation=row["slotGeneration"],
                credential_fingerprint=row["credentialFingerprint"],
                expires_at=row["expiresAt"],
                token_key=k_token,
            )

        return self.store.transact(read)
