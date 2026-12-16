"""Stateless live-decrypted manual & on-demand scheduled BYOK / Vertex trial executors."""

from __future__ import annotations

import hashlib
import json
import logging

from jwcrypto import jwe

from folioview_shared.encrypted.budgets import check_read_response
from folioview_shared.encrypted.constants import CONTRACT_VERSION, MAX_CARRIER_BYTES
from folioview_shared.encrypted.crypto import _public_key
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.encrypted.persistent_content import (
    BINDING_FIELDS,
    CONTENT_PROFILE,
    PersistentEnvelopeExpectation,
    open_persistent_content,
    persistent_manifest_fingerprint,
    persistent_run_id,
    seal_persistent_content,
    validate_persistent_manifest,
    verify_persistent_carrier,
)
from folioview_shared.encrypted.private import _result as validate_result_plaintext
from folioview_shared.encrypted.provider_connections import PROVIDERS
from folioview_shared.encrypted.reference_history_v2 import snapshot_registry_history
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.sealed_agent_keys import unseal_server_agent_keys
from folioview_shared.encrypted.task_center import (
    TrustedScheduleSource,
    assignment_id,
    assignment_trigger_id,
    bind_task_run,
)
from folioview_shared.identity import owner_key

from .byok_credentials import (
    PROVIDER_API_HOSTS,
    ByokCipher,
    _extract_error_message,
    _map_upstream_failure,
    _wipe_bytearray,
    byok_dispatch_enabled,
    pinned_json_request,
)
from .errors import HubDomainError
from .gemini_trial_executor import (
    _FALLBACK_TIMEOUT_SECONDS,
    _GROUNDED_TIMEOUT_SECONDS,
    extract_gemini_text,
    gemini_generation_config,
    invoke_vertex_gemini,
    quota_status,
    release_trial_run,
    reserve_trial_run,
    trial_enabled,
)
from .native_transport import NativeConnectionOwnerService
from .permissions import has_owner_unlimited_gemini_quota
from .persistent_agents import snapshot, stored_identity
from .persistent_execution import PersistentExecutionService, run_path
from .persistent_plans import observe_execution
from .persistent_publications import stored_authority, stored_publication
from .persistent_results import PersistentResultService, result_path, stored_result
from .persistent_results import result_id as persistent_result_id
from .preparations import source_versions
from .provider_connections import (
    api_key_path,
    route_pref_path,
    sealed_keys_path,
    stored_slot,
)
from .store import (
    StoreUnavailable,
    document_path,
    require_legacy_archive_reader,
    require_legacy_private_writer,
)
from .task_center import (
    assigned_row,
    center_reference,
    definition_row,
    matching_scheduled_occurrence,
    preparation_path,
    scheduled_base_id,
    trigger_path,
)
from .task_center_results import append_task_result
from .task_lifecycle import require_visible
from .tasks import _head, _index
from .user_vault_authority import scoped_user_vaults
from .vaults import _current, _selection, identifier

BYOK_RESULT_PROFILE = "folioview.byok-result.v1"
_BYOK_JWE_HEADER = {
    "alg": "ECDH-ES+A256KW",
    "enc": "A256GCM",
    "typ": "fv-byok-result+jwe",
    "cty": "application/json",
}
_JWE_ALGS = ["ECDH-ES+A256KW", "A256GCM"]

_LOCALE_DIRECTIVES = {
    "zh": (
        "IMPORTANT: Write the entire analysis report strictly in Simplified Chinese (简体中文). "
        "Do NOT mix in Traditional Chinese characters."
    ),
    "zh-Hant": (
        "IMPORTANT: Write the entire analysis report strictly in Traditional Chinese (繁體中文). "
        "Do NOT switch to Simplified Chinese characters."
    ),
    "en": "IMPORTANT: Write the entire analysis report in clear, concise English.",
}


def byok_result_path(owner: str, vault: str, result_id: str) -> str:
    return document_path("hub_byok_results", owner, vault, result_id)


def byok_result_content_path(owner: str, vault: str, result_id: str) -> str:
    return document_path("hub_byok_result_content", owner, vault, result_id)


def byok_result_operation_path(owner: str, vault: str, task_id: str, operation_id: str) -> str:
    return document_path("hub_byok_result_operations", owner, vault, task_id, operation_id)


def _digest(value: object) -> str:
    return hashlib.sha256(canonical_json(value)).hexdigest()


def _op_id(prefix: str, seed: object) -> str:
    return f"{prefix}_{_digest(seed)[:40]}"


def _wipe_jwk(jwk_dict: object) -> None:
    if isinstance(jwk_dict, dict):
        for k in list(jwk_dict):
            jwk_dict[k] = ""
        jwk_dict.clear()


logger = logging.getLogger(__name__)


def _safe_release_trial(store, owner: str, trial_info: dict | None, now: int) -> None:
    if not trial_info:
        return
    month = str(trial_info.get("month") or "")
    if not month:
        return
    try:
        release_trial_run(store, owner, month, now, unlimited=bool(trial_info.get("unlimited")))
    except Exception:
        logger.warning("gemini_trial_release_failed month=%s", month)


def resolve_language(locale: str | None, task_obj: dict | None = None) -> str:
    if locale in _LOCALE_DIRECTIVES:
        return locale
    if isinstance(task_obj, dict):
        spec = task_obj.get("outputSpec")
        if isinstance(spec, dict) and spec.get("language") in _LOCALE_DIRECTIVES:
            return spec["language"]
    return "en"


def build_trilingual_prompts(
    task_obj: dict, inputs: list | tuple, *, locale: str | None = None
) -> tuple[str, str, str]:
    language = resolve_language(locale, task_obj)
    directive = _LOCALE_DIRECTIVES[language]
    system_prompt = (
        "You are a financial analysis assistant. Output clean Markdown only. "
        "Use HTTPS links only, and do NOT emit HTML tags, script tags, or javascript links. "
        "When using web search across multiple symbols or topics, batch queries into 1-2 combined "
        "searches and write a focused, well-structured report. " + directive
    )
    name = str(task_obj.get("name") or "Analysis Task").strip()
    goal = str(task_obj.get("goal") or task_obj.get("instructions") or "").strip()
    input_json = json.dumps(list(inputs), ensure_ascii=False, separators=(",", ":"))
    user_prompt = (
        f"Task: {name}\n\nInstructions:\n{goal}\n\n"
        f"Authorized Context Inputs (JSON):\n{input_json}\n\n"
        f"Response Language Requirement: {directive}"
    )
    return language, system_prompt, user_prompt


def resolve_model_id(
    manual_model_id: str | None,
    assignment_model_id: str | None,
    api_key_row: dict | None,
) -> str:
    """Resolve model via manualOverride -> assignment.modelId -> connection.defaultModelId."""
    chosen = manual_model_id or assignment_model_id or (api_key_row or {}).get("defaultModelId")
    if type(chosen) is not str or not chosen.strip():
        raise ContractError("malformed_request")
    chosen = chosen.strip()
    if len(chosen) > 128:
        raise ContractError("malformed_request")
    models = (api_key_row or {}).get("availableModels") or []
    matched = next((m for m in models if isinstance(m, dict) and m.get("modelId") == chosen), None)
    if matched is not None and matched.get("status") == "paid_tier_required":
        raise HubDomainError("paid_tier_required")
    return chosen


def _split_markdown_sections(markdown: str) -> list[dict]:
    if not isinstance(markdown, str) or not markdown.strip():
        raise ContractError("source_unavailable")
    chunk_limit = 16000
    sections = []
    remaining = markdown.strip()
    idx = 1
    while remaining:
        sections.append({"sectionId": f"section_{idx}", "markdown": remaining[:chunk_limit]})
        remaining = remaining[chunk_limit:]
        idx += 1
        if len(sections) > 8:
            sections = sections[:8]
            break
    return sections


def _build_validated_result(
    *,
    title: str,
    markdown: str,
    provider: str,
    execution_route: str,
    model_id: str,
) -> dict:
    clean_title = (title or f"{provider.title()} Analysis").strip()[:160] or "Analysis Report"
    sections = _split_markdown_sections(markdown)
    first_line = next((line.strip() for line in markdown.splitlines() if line.strip()), clean_title)
    summary = first_line.lstrip("# ").strip()[:600] or clean_title
    payload = validate_schema(
        "ResultContent",
        {
            "title": clean_title,
            "summary": summary,
            "sections": sections,
            "citations": [],
            "limitations": [f"Generated via {provider} ({execution_route}: {model_id})."],
        },
    )
    validate_result_plaintext(payload)
    return payload


def _seal_owner_jwe(
    result_payload: dict,
    recipient_public_keys: dict[str, dict],
    *,
    aad_context: dict,
) -> dict:
    message = jwe.JWE(
        canonical_json(result_payload),
        protected=canonical_json(_BYOK_JWE_HEADER).decode("utf-8"),
        aad=canonical_json(aad_context),
        algs=_JWE_ALGS,
    )
    for kid in sorted(recipient_public_keys):
        message.add_recipient(_public_key(recipient_public_keys[kid]), header={"kid": kid})
    encrypted = strict_json_loads(message.serialize(compact=False), max_bytes=MAX_CARRIER_BYTES)
    if "recipients" not in encrypted:
        encrypted["recipients"] = [
            {"header": encrypted.pop("header"), "encrypted_key": encrypted.pop("encrypted_key")}
        ]
    return encrypted


def _extract_claude_text(body: object) -> str:
    if not isinstance(body, dict):
        raise ContractError("source_unavailable")
    blocks = body.get("content")
    if not isinstance(blocks, list):
        raise ContractError("source_unavailable")
    texts = [
        b.get("text", "")
        for b in blocks
        if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)
    ]
    out = "\n".join(t for t in texts if t).strip()
    if not out:
        raise ContractError("source_unavailable")
    return out


def _extract_openai_text(body: object) -> str:
    if not isinstance(body, dict):
        raise ContractError("source_unavailable")
    if isinstance(body.get("output_text"), str) and body["output_text"].strip():
        return body["output_text"].strip()
    outputs = body.get("output")
    if isinstance(outputs, list):
        chunks = []
        for item in outputs:
            if not isinstance(item, dict):
                continue
            for content in item.get("content") or ():
                if isinstance(content, dict) and isinstance(content.get("text"), str):
                    chunks.append(content["text"])
        joined = "\n".join(c for c in chunks if c).strip()
        if joined:
            return joined
    choices = body.get("choices")
    if isinstance(choices, list) and choices:
        msg = (choices[0].get("message") or {}).get("content")
        if isinstance(msg, str) and msg.strip():
            return msg.strip()
    raise ContractError("source_unavailable")


def _extract_muse_text(body: object) -> str:
    if not isinstance(body, dict):
        raise ContractError("source_unavailable")
    choices = body.get("choices")
    if isinstance(choices, list) and choices:
        msg = (choices[0].get("message") or {}).get("content")
        if isinstance(msg, str) and msg.strip():
            return msg.strip()
    return _extract_openai_text(body)


def invoke_provider_model(
    provider: str,
    api_key: str,
    *,
    model_id: str,
    system_prompt: str,
    user_prompt: str,
    transport=None,
) -> str:
    """Call the pinned official vendor API with official web search & graceful fallback."""
    if provider not in PROVIDERS:
        raise ContractError("malformed_request")
    host = PROVIDER_API_HOSTS[provider]
    if provider == "gemini":
        path = f"/v1beta/models/{model_id}:generateContent"
        headers = {"x-goog-api-key": api_key}
        base = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": gemini_generation_config(model_id, max_output_tokens=4096),
        }
        try:
            status, body = pinned_json_request(
                host,
                "POST",
                path,
                headers,
                {**base, "tools": [{"google_search": {}}]},
                timeout=_GROUNDED_TIMEOUT_SECONDS,
                transport=transport,
            )
            grounded_timed_out = False
        except (TimeoutError, OSError):
            status, body = 504, {}
            grounded_timed_out = True
        if grounded_timed_out or (
            status in {400, 500, 502, 503} and "api key" not in _extract_error_message(body)
        ):
            fallback_gen_cfg = dict(base["generationConfig"])
            if status == 400 and "thinking" in _extract_error_message(body):
                fallback_gen_cfg.pop("thinkingConfig", None)
            fallback_base = {**base, "generationConfig": fallback_gen_cfg}
            if grounded_timed_out:
                fallback_base = {
                    **fallback_base,
                    "systemInstruction": {
                        "parts": [
                            {
                                "text": (
                                    system_prompt
                                    + "\n\nNote: Live web search timed out during this run. "
                                    "State clearly in Limitations that real-time web search was "
                                    "unavailable, and analyze strictly from the provided inputs "
                                    "without fabricating current prices or news."
                                )
                            }
                        ]
                    },
                }
            try:
                status, body = pinned_json_request(
                    host,
                    "POST",
                    path,
                    headers,
                    fallback_base,
                    timeout=_FALLBACK_TIMEOUT_SECONDS,
                    transport=transport,
                )
            except (TimeoutError, OSError):
                raise ContractError("source_unavailable") from None
        if status != 200:
            _map_upstream_failure(provider, status, body)
        return extract_gemini_text(body)

    if provider == "claude":
        path = "/v1/messages"
        headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        base = {
            "model": model_id,
            "max_tokens": 4096,
            "system": system_prompt,
            "messages": [{"role": "user", "content": user_prompt}],
        }
        status, body = pinned_json_request(
            host,
            "POST",
            path,
            headers,
            {
                **base,
                "tools": [{"type": "web_search_20250305", "name": "web_search", "max_uses": 3}],
            },
            timeout=45,
            transport=transport,
        )
        if status == 400:
            status, body = pinned_json_request(
                host, "POST", path, headers, base, timeout=45, transport=transport
            )
        if status != 200:
            _map_upstream_failure(provider, status, body)
        return _extract_claude_text(body)

    if provider == "chatgpt":
        path = "/v1/responses"
        headers = {"Authorization": f"Bearer {api_key}"}
        base = {
            "model": model_id,
            "instructions": system_prompt,
            "input": user_prompt,
        }
        status, body = pinned_json_request(
            host,
            "POST",
            path,
            headers,
            {**base, "tools": [{"type": "web_search"}]},
            timeout=45,
            transport=transport,
        )
        if status == 400:
            status, body = pinned_json_request(
                host, "POST", path, headers, base, timeout=45, transport=transport
            )
        if status != 200:
            _map_upstream_failure(provider, status, body)
        return _extract_openai_text(body)

    # provider == "muse"
    path = "/v1/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}"}
    base = {
        "model": model_id,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    status, body = pinned_json_request(
        host,
        "POST",
        path,
        headers,
        {**base, "tools": [{"type": "web_search"}]},
        timeout=45,
        transport=transport,
    )
    if status == 400:
        status, body = pinned_json_request(
            host, "POST", path, headers, base, timeout=45, transport=transport
        )
    if status != 200:
        _map_upstream_failure(provider, status, body)
    return _extract_muse_text(body)


def stored_byok_result(unit, owner: str, vault: str, result_id: str) -> dict:
    row = unit.get(byok_result_path(owner, vault, result_id))
    if row is None:
        raise ContractError("not_found")
    try:
        if (
            type(row) is not dict
            or row.get("ownerSubject") != owner
            or row.get("vaultId") != vault
            or row.get("resultId") != result_id
        ):
            raise StoreUnavailable
    except (TypeError, KeyError):
        raise StoreUnavailable from None
    return row


class ByokExecutor:
    """Executes manual live-decrypted BYOK/trial runs and on-demand scheduled runs."""

    def __init__(
        self,
        store,
        *,
        clock=None,
        cipher: ByokCipher | None = None,
        transport=None,
        token_provider=None,
        catalogue_factory=None,
        user_vaults=None,
    ):
        import time

        self.store = store
        self.clock = clock or (lambda: int(time.time()))
        self.cipher = cipher or ByokCipher()
        self.transport = transport
        self.token_provider = token_provider
        self._catalogue_factory = catalogue_factory
        self.user_vaults = user_vaults if user_vaults is not None else scoped_user_vaults(store)

    def now(self) -> int:
        value = self.clock()
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
            raise StoreUnavailable
        return int(value)

    def _vault_and_task(self, unit, uid: str, vault: str, task_id: str, user_scope, *, write: bool):
        owner = owner_key(uid)
        now = self.now()
        if user_scope is None:
            if write:
                require_legacy_private_writer(unit, owner)
            else:
                require_legacy_archive_reader(unit, owner)
            vault_row, registry = _current(unit, owner, now, vault)
        else:
            user_scope.require_current(unit, now)
            vault_row = user_scope.authority
            registry = user_scope.cursor.registry
        NativeConnectionOwnerService(self.store, clock=self.clock)._owner(unit, uid)
        require_visible(unit, owner, vault, task_id)
        head = _head(unit, owner, vault, task_id, _index(unit, owner, vault))
        if head is not None:
            meta = head["metadata"]
        else:
            agent_row = unit.get(
                document_path("hub_agent_orchestrated_tasks", owner, vault, task_id)
            )
            if agent_row is None or agent_row.get("ownerSubject") != owner:
                raise ContractError("not_found")
            meta = agent_row
        if meta.get("status") != "active":
            raise ContractError("version_conflict")
        return owner, now, vault_row, registry, meta

    def _invoke_with_trial_guard(
        self,
        *,
        owner: str,
        vault: str,
        provider: str,
        route: str,
        model_id: str | None,
        api_row: dict | None,
        sys_prompt: str,
        usr_prompt: str,
        now: int,
        unlimited_gemini: bool | None = None,
    ) -> tuple[str, str, dict | None]:
        """Execute provider inference or platform trial while refunding trial quota on failure."""
        if route == "platform_trial":
            is_unlimited = (
                has_owner_unlimited_gemini_quota(owner)
                if unlimited_gemini is None
                else bool(unlimited_gemini)
            )
            trial_info = reserve_trial_run(self.store, owner, now, unlimited=is_unlimited)
            try:
                markdown, used_model = invoke_vertex_gemini(
                    system_prompt=sys_prompt,
                    user_prompt=usr_prompt,
                    model_id=trial_info["model"],
                    transport=self.transport,
                    token_provider=self.token_provider,
                )
            except Exception:
                _safe_release_trial(self.store, owner, trial_info, self.now())
                raise
            return markdown, used_model, trial_info
        aad = self.cipher.api_key_aad(
            owner_subject=owner,
            vault_id=vault,
            provider=provider,
            slot_id=api_row["slotId"],
            key_version=api_row["keyVersion"],
        )
        with self.cipher.unseal_secret(api_row, aad_bytes=aad) as key_bytes:
            markdown = invoke_provider_model(
                provider,
                key_bytes.decode("utf-8"),
                model_id=model_id,
                system_prompt=sys_prompt,
                user_prompt=usr_prompt,
                transport=self.transport,
            )
        return markdown, model_id, None

    def execute_manual_live(
        self,
        uid: str,
        vault: str,
        task_id: str,
        provider: str,
        operation_id: str,
        *,
        execution_route: str = "api_key",
        model_id: str | None = None,
        locale: str | None = None,
        task_plaintext: dict,
        inputs: list | tuple = (),
    ) -> dict:
        """Stateless live-decrypted manual BYOK / Gemini trial execution."""
        identifier(vault)
        identifier(task_id)
        validate_schema("OperationIdentifier", operation_id)
        if type(provider) is not str or provider not in PROVIDERS:
            raise ContractError("malformed_request")
        if execution_route not in {"api_key", "platform_trial"}:
            raise ContractError("malformed_request")
        if execution_route == "platform_trial" and provider != "gemini":
            raise ContractError("malformed_request")
        if execution_route == "api_key" and not byok_dispatch_enabled():
            raise ContractError("authorization_unavailable")
        if execution_route == "platform_trial" and not trial_enabled():
            raise ContractError("authorization_unavailable")
        if type(task_plaintext) is not dict or type(inputs) not in (list, tuple):
            raise ContractError("malformed_request")
        if model_id is not None and (type(model_id) is not str or not 1 <= len(model_id) <= 128):
            raise ContractError("malformed_request")

        req_fp = _digest(
            [provider, execution_route, model_id, locale, task_plaintext, list(inputs)]
        )
        user_scope = self.user_vaults.read(uid, vault)

        def check_and_load(unit):
            owner, now, _, _, meta = self._vault_and_task(
                unit, uid, vault, task_id, user_scope, write=False
            )
            op_path = byok_result_operation_path(owner, vault, task_id, operation_id)
            old_op = unit.get(op_path)
            if old_op is not None:
                if old_op.get("fingerprint") != req_fp:
                    raise ContractError("idempotency_conflict")
                return ("replay", old_op["receipt"], None, None, None)

            slot_row = stored_slot(unit, owner, vault, provider)
            if slot_row is None or slot_row["slot"]["currentCredential"] is None:
                raise ContractError("key_authorization_required")
            slot = slot_row["slot"]
            aid = assignment_id(owner, vault, task_id, slot["slotId"])
            assigned = assigned_row(unit, owner, vault, task_id, aid)
            assignment_model = None if assigned is None else assigned["assignment"].get("modelId")
            api_row = None
            resolved_model = model_id
            if execution_route == "api_key":
                api_row = unit.get(api_key_path(owner, vault, provider))
                if not api_row or not api_row.get("configured"):
                    raise ContractError("key_authorization_required")
                resolved_model = resolve_model_id(model_id, assignment_model, api_row)
            return ("run", owner, now, api_row, resolved_model)

        mode, first, now, api_row, resolved_model = self.store.transact(check_and_load)
        if mode == "replay":
            return first

        owner = first
        language, sys_prompt, usr_prompt = build_trilingual_prompts(
            task_plaintext, list(inputs), locale=locale
        )
        markdown, used_model, trial_info = self._invoke_with_trial_guard(
            owner=owner,
            vault=vault,
            provider=provider,
            route=execution_route,
            model_id=resolved_model,
            api_row=api_row,
            sys_prompt=sys_prompt,
            usr_prompt=usr_prompt,
            now=now,
        )

        task_title = str(task_plaintext.get("name") or f"{provider.title()} Analysis")
        try:
            result_payload = _build_validated_result(
                title=task_title,
                markdown=markdown,
                provider=provider,
                execution_route=execution_route,
                model_id=used_model,
            )
            commit_user_scope = self.user_vaults.read(uid, vault)
        except Exception:
            _safe_release_trial(self.store, owner, trial_info, self.now())
            raise

        def commit(unit):
            _, commit_now, _, registry, meta = self._vault_and_task(
                unit, uid, vault, task_id, commit_user_scope, write=True
            )
            op_path = byok_result_operation_path(owner, vault, task_id, operation_id)
            old_op = unit.get(op_path)
            if old_op is not None:
                if old_op.get("fingerprint") != req_fp:
                    raise ContractError("idempotency_conflict")
                return old_op["receipt"]

            result_id = "bresult_" + _digest([owner, vault, task_id, operation_id])
            if unit.get(byok_result_path(owner, vault, result_id)) is not None:
                raise ContractError("idempotency_conflict")

            _, recipient_kids = _selection(registry, commit_now)
            recipient_pub_keys = {
                kid: registry.cert(kid, connection_id=None, now=commit_now)["publicJwk"]
                for kid in sorted(recipient_kids)
            }
            aad_context = {
                "contractVersion": CONTRACT_VERSION,
                "profile": BYOK_RESULT_PROFILE,
                "ownerSubject": owner,
                "vaultId": vault,
                "taskId": task_id,
                "taskVersion": meta["taskVersion"],
                "executionEpoch": meta["executionEpoch"],
                "resultId": result_id,
                "provider": provider,
                "executionRoute": execution_route,
                "modelId": used_model,
                "language": language,
                "triggerKind": "manual",
                "stableOperationId": operation_id,
                "receivedAt": commit_now,
                "recipients": sorted(recipient_pub_keys),
            }
            jwe_envelope = _seal_owner_jwe(
                result_payload, recipient_pub_keys, aad_context=aad_context
            )
            receipt = {
                "contractVersion": CONTRACT_VERSION,
                "profile": BYOK_RESULT_PROFILE,
                "resultId": result_id,
                "taskId": task_id,
                "taskVersion": meta["taskVersion"],
                "executionEpoch": meta["executionEpoch"],
                "provider": provider,
                "executionRoute": execution_route,
                "modelId": used_model,
                "language": language,
                "triggerKind": "manual",
                "stableOperationId": operation_id,
                "receivedAt": commit_now,
            }
            metadata = {
                "resultId": result_id,
                "taskId": task_id,
                "runId": None,
                "connectionId": None,
                "provider": provider,
                "executionRoute": execution_route,
                "modelId": used_model,
                "triggerKind": "manual",
                "receivedAt": commit_now,
                "stateVersion": 0,
                "read": False,
                "starred": False,
                "archived": False,
            }
            append_task_result(unit, owner, vault, task_id, result_id)
            unit.put(
                byok_result_path(owner, vault, result_id),
                {
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "taskId": task_id,
                    "resultId": result_id,
                    "metadata": metadata,
                    "context": aad_context,
                    "receipt": receipt,
                },
            )
            unit.put(
                byok_result_content_path(owner, vault, result_id),
                {"ownerSubject": owner, "jwe": jwe_envelope},
            )
            unit.put(
                op_path,
                {
                    "ownerSubject": owner,
                    "taskId": task_id,
                    "resultId": result_id,
                    "fingerprint": req_fp,
                    "receipt": receipt,
                },
            )
            return receipt

        try:
            return self.store.transact(commit)
        except Exception:
            _safe_release_trial(self.store, owner, trial_info, self.now())
            raise

    def get_byok_result(self, uid: str, vault: str, task_id: str, result_id: str) -> dict:
        identifier(vault)
        identifier(task_id)
        identifier(result_id)
        user_scope = self.user_vaults.read(uid, vault)

        def read(unit):
            owner, _, vault_row, _, _ = self._vault_and_task(
                unit, uid, vault, task_id, user_scope, write=False
            )
            row = stored_byok_result(unit, owner, vault, result_id)
            if row["taskId"] != task_id:
                raise ContractError("not_found")
            blob = unit.get(byok_result_content_path(owner, vault, result_id))
            if blob is None or "jwe" not in blob:
                raise StoreUnavailable
            response = {
                "contractVersion": CONTRACT_VERSION,
                "profile": BYOK_RESULT_PROFILE,
                "metadata": row["metadata"],
                "receipt": row["receipt"],
                "context": row["context"],
                "envelope": blob["jwe"],
                "rootJwk": vault_row["rootJwk"],
                "registryHistory": [],
            }
            check_read_response(response)
            return response

        return self.store.transact(read)

    def execute_scheduled(
        self,
        owner: str,
        vault: str,
        provider: str,
        task_id: str,
        trigger_id: str,
        *,
        kind: str = "scheduled",
        execution_route: str | None = None,
        model_id: str | None = None,
        locale: str | None = None,
        task_plaintext_override: dict | None = None,
    ) -> dict:
        """Scheduled / triggered BYOK & Vertex trial execution using KMS-unsealed keys."""
        identifier(vault)
        identifier(task_id)
        validate_schema("OperationIdentifier", trigger_id)
        if kind not in {"scheduled", "manual"}:
            raise ContractError("malformed_request")
        if kind == "scheduled" and not scheduled_base_id(trigger_id):
            raise ContractError("malformed_request")
        if type(provider) is not str or provider not in PROVIDERS:
            raise ContractError("malformed_request")

        def lookup_uid(unit):
            owner_idx = unit.get(document_path("hub_oauth_owners", owner))
            if owner_idx is None or type(owner_idx.get("ownerUid")) is not str:
                raise ContractError("not_found")
            return owner_idx["ownerUid"]

        owner_uid = self.store.transact(lookup_uid)
        initial_user_scope = self.user_vaults.read(owner_uid, vault)
        unlimited_gemini = (
            has_owner_unlimited_gemini_quota(owner)
            if provider == "gemini" and trial_enabled()
            else False
        )

        def load_inputs(unit):
            now = self.now()
            if initial_user_scope is None:
                vault_row, registry = _current(unit, owner, now, vault)
            else:
                initial_user_scope.require_current(unit, now)
                vault_row = initial_user_scope.authority
                registry = initial_user_scope.cursor.registry
            require_visible(unit, owner, vault, task_id)
            def_row = definition_row(unit, owner, vault, task_id)
            slot_row = stored_slot(unit, owner, vault, provider)
            if def_row is None or slot_row is None or slot_row["slot"]["currentCredential"] is None:
                raise ContractError("key_authorization_required")
            defn = def_row["definition"]
            slot = slot_row["slot"]
            if defn["status"] != "active" or (kind == "scheduled" and defn["schedule"] is None):
                raise ContractError("version_conflict")
            aid = assignment_id(owner, vault, task_id, slot["slotId"])
            arow = assigned_row(unit, owner, vault, task_id, aid)
            if arow is None or arow["assignment"]["status"] != "active":
                raise ContractError("insufficient_scope")
            assignment = arow["assignment"]
            cid = assignment["credential"]["connectionId"]
            ident_row = stored_identity(unit, owner, vault, cid)
            if ident_row is None:
                raise ContractError("key_authorization_required")

            api_row = unit.get(api_key_path(owner, vault, provider))
            pref_row = unit.get(route_pref_path(owner, vault, provider))
            has_api = bool(api_row and api_row.get("configured"))
            quota = (
                quota_status(unit, owner, now, unlimited=unlimited_gemini)
                if provider == "gemini" and trial_enabled()
                else None
            )
            trial_has_quota = bool(
                quota is not None and (quota["unlimited"] or quota["remainingRuns"] > 0)
            )
            route = (
                execution_route
                or assignment.get("executionRoute")
                or (pref_row.get("preferredRoute") if pref_row else None)
            )
            if route is None:
                if trial_has_quota:
                    route = "platform_trial"
                elif has_api:
                    route = "api_key"
                elif provider == "gemini":
                    route = "platform_trial"
                else:
                    route = "api_key"
            if (
                execution_route is None
                and route == "platform_trial"
                and provider == "gemini"
                and not trial_has_quota
                and has_api
                and byok_dispatch_enabled()
            ):
                route = "api_key"
            if route not in {"api_key", "platform_trial"}:
                raise ContractError("malformed_request")
            if route == "platform_trial" and provider != "gemini":
                raise ContractError("malformed_request")
            if route == "api_key" and not byok_dispatch_enabled():
                raise ContractError("authorization_unavailable")
            if route == "platform_trial" and not trial_enabled():
                raise ContractError("authorization_unavailable")

            resolved_model = (
                None
                if route == "platform_trial"
                else resolve_model_id(model_id, assignment.get("modelId"), api_row)
            )
            if route == "api_key" and not has_api:
                raise ContractError("key_authorization_required")

            sk_row = unit.get(sealed_keys_path(owner, vault, provider))
            if (
                not sk_row
                or not sk_row.get("serverSealedAgentKeys")
                or not sk_row.get("kmsWrappedServerKey")
                or sk_row.get("credentialFingerprint")
                != slot["currentCredential"]["credentialFingerprint"]
            ):
                raise ContractError("key_authorization_required")

            # Check existing preparation / run idempotency
            trigger = assignment_trigger_id(assignment, trigger_id, kind=kind)
            run_id = persistent_run_id(
                owner_subject=owner, vault_id=vault, task_id=task_id, trigger_id=trigger
            )
            existing_run = unit.get(run_path(owner, vault, run_id))
            if existing_run is not None and existing_run.get("resultId"):
                row = stored_result(unit, owner, vault, existing_run["resultId"])
                return ("replay", row["receipt"], None)

            scheduled_occ = None
            manual_control = None
            if kind == "scheduled":
                scheduled_occ = matching_scheduled_occurrence(defn, trigger_id, now=now)
                if scheduled_occ is None:
                    raise ContractError("version_conflict")
            else:
                from .manual_intents import _intent, _verified

                intent_row = _intent(unit, owner, vault, task_id, trigger_id)
                state = intent_row["progress"].get(aid)
                if (
                    intent_row["cancelled"]
                    or state is None
                    or state["stage"] != "waiting"
                    or intent_row["bindings"].get(aid) != center_reference(defn, assignment)
                ):
                    raise ContractError("version_conflict")
                manual_control = _verified(
                    unit,
                    owner,
                    vault,
                    task_id,
                    intent_row,
                    defn,
                    now,
                    vault_row=vault_row,
                    registry=registry,
                )

            head = _head(unit, owner, vault, task_id, _index(unit, owner, vault))
            agent_task_row = unit.get(
                document_path("hub_agent_orchestrated_tasks", owner, vault, task_id)
            )
            meta = head["metadata"] if head is not None else agent_task_row
            if meta is None or meta.get("status") != "active":
                raise ContractError("version_conflict")
            bindings = meta.get("resourceBindings", [])

            return (
                "ready",
                {
                    "uid": owner_uid,
                    "now": now,
                    "vault_row": vault_row,
                    "registry": registry,
                    "defn": defn,
                    "slot": slot,
                    "assignment": assignment,
                    "identity_row": ident_row,
                    "meta": meta,
                    "bindings": bindings,
                    "agent_task_row": agent_task_row,
                    "api_row": api_row,
                    "sk_row": sk_row,
                    "route": route,
                    "model_id": resolved_model,
                    "scheduled_occ": scheduled_occ,
                    "manual_control": manual_control,
                    "trigger": trigger,
                    "run_id": run_id,
                },
                None,
            )

        status, ctx, _ = self.store.transact(load_inputs)
        if status == "replay":
            return ctx

        # Decrypt inputs in RAM with serverSealedAgentKeys and invoke provider / Vertex trial
        unsealed_keys = None
        wrapping_buf = None
        dec_inputs = []
        task_plain = task_plaintext_override
        if self._catalogue_factory is not None:
            catalogue = self._catalogue_factory()
        else:
            from .catalogue import CatalogueService, get_sources
            from .vaults import VaultService

            catalogue = CatalogueService(
                VaultService(self.store, clock=self.clock),
                get_sources(),
                user_vaults=self.user_vaults,
            )
        sources = source_versions(catalogue, ctx["uid"]) if ctx["bindings"] else {}

        try:
            sk_row = ctx["sk_row"]
            wrap_aad = self.cipher.server_wrapping_aad(
                owner_subject=owner,
                vault_id=vault,
                provider=provider,
                slot_id=ctx["slot"]["slotId"],
                credential_fingerprint=ctx["slot"]["currentCredential"]["credentialFingerprint"],
            )
            with self.cipher.unseal_secret(
                sk_row["kmsWrappedServerKey"], aad_bytes=wrap_aad
            ) as wk_bytes:
                wrapping_buf = bytearray(wk_bytes)
                unsealed_keys = unseal_server_agent_keys(
                    sk_row["serverSealedAgentKeys"],
                    wrapping_key=bytes(wrapping_buf),
                    owner_subject=owner,
                    vault_id=vault,
                    provider=provider,
                    slot_id=ctx["slot"]["slotId"],
                    credential_fingerprint=ctx["slot"]["currentCredential"][
                        "credentialFingerprint"
                    ],
                )
            _wipe_bytearray(wrapping_buf)
            wrapping_buf = None

            enc_jwk = unsealed_keys["agentEncryptionPrivateJwk"]
            exec_service = PersistentExecutionService(
                self.store,
                catalogue,
                audience="https://agent-hub.internal",
                client_ids=[ctx["assignment"]["credential"]["clientId"]],
                managed_only=True,
                clock=self.clock,
                user_vaults=self.user_vaults,
            )

            def decrypt_scope(unit):
                nonlocal task_plain
                cid = ctx["assignment"]["credential"]["connectionId"]
                identity = ctx["identity_row"]["identity"]
                if task_plain is None and ctx["agent_task_row"] is None:
                    authority = stored_authority(unit, owner, vault, task_id, cid)
                    if authority is None:
                        raise ContractError("version_conflict")
                    carrier, task_ctx = exec_service.publication(
                        unit,
                        owner,
                        vault,
                        cid,
                        identity,
                        ctx["registry"],
                        ctx["vault_row"]["rootJwk"],
                        authority["publicationId"],
                    )
                    task_plain = open_persistent_content(carrier["jwe"], enc_jwk, context=task_ctx)[
                        "payload"
                    ]
                elif (
                    task_plain is None
                    and isinstance(ctx["agent_task_row"], dict)
                    and "carrier" in ctx["agent_task_row"]
                ):
                    from .mcp_v4_orchestration import _open_orchestrated_task_carrier

                    task_plain = _open_orchestrated_task_carrier(
                        ctx["agent_task_row"],
                        registry=ctx["registry"],
                        encryption_kid=identity["agentEncryptionKeyId"],
                        encryption_jwk=enc_jwk,
                        now=ctx["now"],
                    )
                if task_plain is None:
                    stub = ctx["agent_task_row"] if isinstance(ctx["agent_task_row"], dict) else {}
                    task_plain = {
                        "name": stub.get("name") or f"Scheduled Task {task_id}",
                        "goal": stub.get("instructions") or "Run scheduled task.",
                    }

                frozen_inputs = []
                input_data = []
                for b in sorted(ctx["bindings"], key=lambda item: canonical_json(item["ref"])):
                    current = sources.get(canonical_json(b["ref"]))
                    pub_head = unit.get(
                        document_path(
                            "hub_persistent_source_publications",
                            owner,
                            vault,
                            cid,
                            hashlib.sha256(canonical_json(b["ref"])).hexdigest(),
                        )
                    )
                    if pub_head is None or current is None:
                        raise ContractError("source_unavailable")
                    src_carrier, src_ctx = exec_service.publication(
                        unit,
                        owner,
                        vault,
                        cid,
                        identity,
                        ctx["registry"],
                        ctx["vault_row"]["rootJwk"],
                        pub_head["publicationId"],
                        sources=sources,
                        user_scope=initial_user_scope,
                    )
                    src_plain = open_persistent_content(
                        src_carrier["jwe"], enc_jwk, context=src_ctx
                    )["payload"]
                    pub_row = stored_publication(unit, owner, vault, pub_head["publicationId"])
                    frozen_inputs.append(
                        {
                            "publicationId": pub_head["publicationId"],
                            "publicationFingerprint": pub_row["fingerprint"],
                            **{
                                k: src_ctx[k]
                                for k in (
                                    "ref",
                                    "sourceEpoch",
                                    "sourceRevision",
                                    "permissionId",
                                    "permissionEpoch",
                                    "objectId",
                                )
                            },
                        }
                    )
                    input_data.append(
                        {
                            "ref": b["ref"],
                            "kind": b["ref"]["kind"],
                            "sourceRevision": src_ctx["sourceRevision"],
                            "data": src_plain["data"],
                        }
                    )
                return frozen_inputs, input_data

            frozen_inputs, dec_inputs = self.store.transact(decrypt_scope)

            language, sys_prompt, usr_prompt = build_trilingual_prompts(
                task_plain, dec_inputs, locale=locale
            )
            route = ctx["route"]
            markdown, used_model, trial_info = self._invoke_with_trial_guard(
                owner=owner,
                vault=vault,
                provider=provider,
                route=route,
                model_id=ctx["model_id"],
                api_row=ctx["api_row"],
                sys_prompt=sys_prompt,
                usr_prompt=usr_prompt,
                now=ctx["now"],
                unlimited_gemini=unlimited_gemini,
            )

            try:
                result_payload = _build_validated_result(
                    title=str(task_plain.get("name") or f"{provider.title()} Scheduled Report"),
                    markdown=markdown,
                    provider=provider,
                    execution_route=route,
                    model_id=used_model,
                )
            except Exception:
                _safe_release_trial(self.store, owner, trial_info, self.now())
                raise

            sig_jwk = unsealed_keys["agentSigningPrivateJwk"]
            identity = ctx["identity_row"]["identity"]
            defn = ctx["defn"]
            a = ctx["assignment"]
            slot = ctx["slot"]
            cid = a["credential"]["connectionId"]

            # Refresh transferred authority after the slow external LLM call.
            commit_user_scope = (
                self.user_vaults.read(ctx["uid"], vault) if initial_user_scope is not None else None
            )

            def commit_scheduled(unit):
                now = self.now()
                if commit_user_scope is None:
                    vault_row, registry = _current(unit, owner, now, vault)
                else:
                    commit_user_scope.require_current(unit, now)
                    vault_row = commit_user_scope.authority
                    registry = commit_user_scope.cursor.registry
                run_id = ctx["run_id"]
                existing_run = unit.get(run_path(owner, vault, run_id))
                if existing_run is not None and existing_run.get("resultId"):
                    return stored_result(unit, owner, vault, existing_run["resultId"])["receipt"]

                _, owner_recipients = _selection(registry, now)
                owner_recipients = sorted(owner_recipients)
                recipient_entries = []
                recipient_pub_keys = {}
                for kid in owner_recipients:
                    cert = registry.cert(kid, connection_id=None, now=now)
                    recipient_entries.append({"keyId": kid, "role": cert["role"]})
                    recipient_pub_keys[kid] = cert["publicJwk"]

                op_id = _op_id("byoksched", [owner, vault, task_id, ctx["trigger"]])
                if frozen_inputs:
                    auth_fp = a["authorityFingerprint"]
                    authority = stored_authority(unit, owner, vault, task_id, cid)
                    pub_id = (
                        authority["publicationId"]
                        if authority is not None
                        else ctx["meta"]["publicationId"]
                    )
                    manifest = validate_persistent_manifest(
                        {
                            "contractVersion": CONTRACT_VERSION,
                            "profile": CONTENT_PROFILE,
                            "purpose": "analysis",
                            **{k: identity[k] for k in BINDING_FIELDS},
                            "taskId": task_id,
                            "taskVersion": ctx["meta"]["taskVersion"],
                            "executionEpoch": ctx["meta"]["executionEpoch"],
                            "authorityId": a["authorityId"] if "authorityId" in a else auth_fp,
                            "authorityVersion": a["assignmentVersion"],
                            "resultPolicy": "owner_inbox",
                            "runId": run_id,
                            "stableOperationId": op_id,
                            "triggerId": ctx["trigger"],
                            "taskPublicationId": pub_id,
                            "taskPublicationFingerprint": auth_fp,
                            "createdAt": now,
                            "expiresAt": now + 7200,
                            "inputs": frozen_inputs,
                        }
                    )
                    scheduled_source = (
                        TrustedScheduleSource(
                            event_id=op_id,
                            fingerprint=ctx["scheduled_occ"]["sourceFingerprint"],
                            assignment_id=a["assignmentId"],
                            assignment_version=a["assignmentVersion"],
                            base_trigger_id=trigger_id,
                        )
                        if kind == "scheduled"
                        else None
                    )
                    binding = bind_task_run(
                        defn,
                        a,
                        slot,
                        manifest,
                        base_trigger_id=trigger_id,
                        kind=kind,
                        manual_intent=ctx["manual_control"],
                        scheduled_source=scheduled_source,
                        execution_route=route,
                        model_id=used_model,
                    )
                    res_id = persistent_result_id(owner, vault, run_id)
                    context = {
                        "contractVersion": CONTRACT_VERSION,
                        "profile": CONTENT_PROFILE,
                        **{k: identity[k] for k in BINDING_FIELDS},
                        "objectType": "result_revision",
                        "purpose": "save_report",
                        "objectId": res_id,
                        "revision": 1,
                        "expectedRevision": 0,
                        "taskId": manifest["taskId"],
                        "taskVersion": manifest["taskVersion"],
                        "executionEpoch": manifest["executionEpoch"],
                        "authorityId": manifest["authorityId"],
                        "authorityVersion": manifest["authorityVersion"],
                        "runId": run_id,
                        "manifestFingerprint": persistent_manifest_fingerprint(manifest),
                        "recipients": recipient_entries,
                        "registrySequence": registry.registry_sequence,
                        "checkpointDigest": registry.checkpoint_digest,
                        "keyEpoch": registry.key_epoch,
                        "issuedAt": now,
                        "stableOperationId": op_id,
                    }
                    private_payload = {
                        "privateSchemaVersion": 1,
                        "profile": CONTENT_PROFILE,
                        "objectId": res_id,
                        "objectType": "result_revision",
                        "revision": 1,
                        "payload": result_payload,
                    }
                    carrier = seal_persistent_content(
                        private_payload,
                        recipient_pub_keys,
                        context=context,
                        signing_private_key=sig_jwk,
                    )
                    verified = verify_persistent_carrier(
                        carrier,
                        registry=registry,
                        root_jwk=vault_row["rootJwk"],
                        current_identity=identity,
                        expectation=PersistentEnvelopeExpectation(
                            owner,
                            vault,
                            cid,
                            identity["clientId"],
                            "result_revision",
                            res_id,
                            1,
                            tuple(owner_recipients),
                            {
                                **{
                                    k: manifest[k]
                                    for k in (
                                        "taskId",
                                        "taskVersion",
                                        "executionEpoch",
                                        "authorityId",
                                        "authorityVersion",
                                        "runId",
                                    )
                                },
                                "manifestFingerprint": context["manifestFingerprint"],
                            },
                        ),
                        now=now,
                    )
                    receipt = {
                        "contractVersion": CONTRACT_VERSION,
                        "profile": CONTENT_PROFILE,
                        "resultId": res_id,
                        "runId": run_id,
                        "taskId": task_id,
                        "connectionId": cid,
                        "revision": 1,
                        "publicationId": op_id,
                        "fingerprint": verified.fingerprint,
                        "manifestFingerprint": context["manifestFingerprint"],
                        "receivedAt": now,
                    }
                    meta = {
                        "resultId": res_id,
                        "taskId": task_id,
                        "runId": run_id,
                        "connectionId": cid,
                        "receivedAt": now,
                        "stateVersion": 0,
                        "read": False,
                        "starred": False,
                        "archived": False,
                    }
                    p_path = preparation_path(
                        owner, vault, task_id, a["assignmentId"], trigger_id, kind=kind
                    )
                    unit.put(
                        p_path,
                        {
                            "request": snapshot(
                                {
                                    "taskId": task_id,
                                    "baseTriggerId": trigger_id,
                                    "operationId": op_id,
                                    "binding": center_reference(defn, a),
                                    "taskPublicationFingerprint": auth_fp,
                                    **({"manualIntentId": trigger_id} if kind == "manual" else {}),
                                }
                            ),
                            "triggerId": ctx["trigger"],
                            "createdAt": now,
                            "runId": run_id,
                            "resultId": res_id,
                            "stage": "result_received",
                            "kind": kind,
                            **(
                                {"scheduledOccurrence": ctx["scheduled_occ"]}
                                if ctx["scheduled_occ"]
                                else {}
                            ),
                        },
                    )
                    unit.put(
                        trigger_path(owner, vault, task_id, ctx["trigger"]),
                        {
                            "assignmentId": a["assignmentId"],
                            "baseTriggerId": trigger_id,
                            "kind": kind,
                        },
                    )
                    unit.put(
                        run_path(owner, vault, run_id),
                        {
                            "manifestJson": canonical_json(manifest).decode(),
                            "manifestFingerprint": context["manifestFingerprint"],
                            "intentDigest": _digest([task_id, op_id]),
                            "ownerUid": ctx["uid"],
                            "state": "submitted",
                            "resultId": res_id,
                            "identity": snapshot(identity),
                            "registryHistory": snapshot_registry_history(
                                vault_row["registryHistory"]
                            ),
                            "taskCenter": binding,
                        },
                    )
                    PersistentResultService(
                        self.store,
                        catalogue,
                        audience="https://agent-hub.internal",
                        client_ids=[a["credential"]["clientId"]],
                        managed_only=True,
                        clock=self.clock,
                        user_vaults=self.user_vaults,
                    )._append(unit, owner, vault, res_id)
                    append_task_result(unit, owner, vault, task_id, res_id)
                    if kind == "manual":
                        from .manual_intents import observe_manual_result

                        observe_manual_result(unit, binding, res_id, claimed_at=now)
                    unit.put(
                        result_path(owner, vault, res_id),
                        {
                            "taskCenter": binding,
                            "metadata": meta,
                            "context": verified.context,
                            "fingerprint": verified.fingerprint,
                            "receipt": receipt,
                        },
                    )
                    unit.put(
                        document_path("hub_persistent_result_content", owner, vault, res_id),
                        {"carrierJson": canonical_json(verified.carrier).decode()},
                    )
                    observe_execution(unit, manifest, result_id=res_id, received_at=now)
                    return {**receipt, "executionRoute": route, "modelId": used_model}

                # Prompt-only 0-resource task: seal cleanly to Owner keys
                res_id = "bresult_" + _digest([owner, vault, task_id, op_id])
                aad_context = {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": BYOK_RESULT_PROFILE,
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "taskId": task_id,
                    "taskVersion": ctx["meta"]["taskVersion"],
                    "executionEpoch": ctx["meta"]["executionEpoch"],
                    "resultId": res_id,
                    "provider": provider,
                    "executionRoute": route,
                    "modelId": used_model,
                    "language": language,
                    "triggerKind": kind,
                    "stableOperationId": op_id,
                    "receivedAt": now,
                    "recipients": sorted(recipient_pub_keys),
                }
                jwe_envelope = _seal_owner_jwe(
                    result_payload, recipient_pub_keys, aad_context=aad_context
                )
                receipt = {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": BYOK_RESULT_PROFILE,
                    "resultId": res_id,
                    "taskId": task_id,
                    "taskVersion": ctx["meta"]["taskVersion"],
                    "executionEpoch": ctx["meta"]["executionEpoch"],
                    "provider": provider,
                    "executionRoute": route,
                    "modelId": used_model,
                    "language": language,
                    "triggerKind": kind,
                    "stableOperationId": op_id,
                    "receivedAt": now,
                }
                metadata = {
                    "resultId": res_id,
                    "taskId": task_id,
                    "runId": None,
                    "connectionId": cid,
                    "provider": provider,
                    "executionRoute": route,
                    "modelId": used_model,
                    "triggerKind": kind,
                    "receivedAt": now,
                    "stateVersion": 0,
                    "read": False,
                    "starred": False,
                    "archived": False,
                }
                append_task_result(unit, owner, vault, task_id, res_id)
                unit.put(
                    byok_result_path(owner, vault, res_id),
                    {
                        "ownerSubject": owner,
                        "vaultId": vault,
                        "taskId": task_id,
                        "resultId": res_id,
                        "metadata": metadata,
                        "context": aad_context,
                        "receipt": receipt,
                    },
                )
                unit.put(
                    byok_result_content_path(owner, vault, res_id),
                    {"ownerSubject": owner, "jwe": jwe_envelope},
                )
                if kind == "manual":
                    from .manual_intents import _intent, intent_path

                    intent_row = _intent(unit, owner, vault, task_id, trigger_id)
                    aid = a["assignmentId"]
                    st = intent_row["progress"][aid]
                    unit.put(
                        intent_path(owner, vault, task_id, trigger_id),
                        {
                            **intent_row,
                            "progress": {
                                **intent_row["progress"],
                                aid: {
                                    **st,
                                    "claimedAt": st["claimedAt"] or now,
                                    "stage": "result_received",
                                    "resultId": res_id,
                                },
                            },
                        },
                    )
                return receipt

            try:
                return self.store.transact(commit_scheduled)
            except Exception:
                _safe_release_trial(self.store, owner, trial_info, self.now())
                raise
        finally:
            _wipe_bytearray(wrapping_buf)
            if isinstance(unsealed_keys, dict):
                _wipe_jwk(unsealed_keys.get("agentSigningPrivateJwk"))
                _wipe_jwk(unsealed_keys.get("agentEncryptionPrivateJwk"))
                unsealed_keys.clear()
