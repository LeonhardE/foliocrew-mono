"""Conservative Vertex AI Gemini trial executor with atomic 5/user + 60/global monthly ledger."""

from __future__ import annotations

import logging
import os
import re
from datetime import UTC, datetime

from folioview_shared.encrypted.errors import ContractError
from folioview_shared.identity import owner_key

from .byok_credentials import pinned_json_request
from .errors import HubDomainError
from .permissions import has_owner_unlimited_gemini_quota
from .store import document_path

_LOCATION_PATTERN = re.compile(r"^[a-z0-9-]{4,40}\Z")
_GROUNDED_TIMEOUT_SECONDS = 35
_FALLBACK_TIMEOUT_SECONDS = 15
logger = logging.getLogger(__name__)
_UVICORN_LOGGER = logging.getLogger("uvicorn.error.hub_gemini_trial")


def gemini_generation_config(model: str, *, max_output_tokens: int = 8192) -> dict:
    """Build Gemini generationConfig while capping Gemini 3/4 thinking latency."""
    cfg: dict[str, object] = {"maxOutputTokens": max_output_tokens}
    lowered = (model or "").strip().lower()
    if lowered.startswith(("gemini-4", "gemini-3")):
        cfg["thinkingConfig"] = {"thinkingLevel": "LOW"}
    return cfg


def trial_enabled() -> bool:
    return os.getenv("HUB_GEMINI_TRIAL_ENABLED") == "1"


def _int_env(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        parsed = int(raw)
        if parsed < 0:
            raise ValueError
        return parsed
    except ValueError:
        raise ContractError("authorization_unavailable") from None


def user_monthly_limit() -> int:
    return _int_env("HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT", 5)


def global_monthly_limit() -> int:
    return _int_env("HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT", 60)


def trial_model() -> str:
    value = os.getenv("HUB_GEMINI_TRIAL_MODEL", "gemini-4-hydrogen").strip()
    return value or "gemini-4-hydrogen"


def vertex_location() -> str:
    value = os.getenv("HUB_VERTEX_AI_LOCATION", "northamerica-northeast1").strip()
    if not value:
        value = "northamerica-northeast1"
    if _LOCATION_PATTERN.fullmatch(value) is None:
        raise ContractError("authorization_unavailable")
    return value


def vertex_host(location: str | None = None) -> str:
    loc = location or vertex_location()
    if _LOCATION_PATTERN.fullmatch(loc) is None:
        raise ContractError("authorization_unavailable")
    if loc == "global":
        return "aiplatform.googleapis.com"
    return f"{loc}-aiplatform.googleapis.com"


def vertex_project() -> str:
    value = (
        os.getenv("HUB_VERTEX_AI_PROJECT", "").strip()
        or os.getenv("GOOGLE_CLOUD_PROJECT", "").strip()
    )
    if not value:
        raise ContractError("authorization_unavailable")
    return value


def month_key(now: int) -> str:
    return datetime.fromtimestamp(now, UTC).strftime("%Y-%m")


def trial_usage_path(month: str) -> str:
    return document_path("hub_gemini_trial_usage", month)


def quota_status(unit, owner: str, now: int, *, unlimited: bool = False) -> dict:
    """Compute effective monthly free quota: global exhaustion zeroes non-unlimited users."""
    month = month_key(now)
    row = unit.get(trial_usage_path(month)) or {}
    u_limit = user_monthly_limit()
    g_limit = global_monthly_limit()
    user_map = row.get("userUsed") if isinstance(row.get("userUsed"), dict) else {}
    user_used = int(user_map.get(owner, 0) or 0)
    global_used = int(row.get("globalUsed", 0) or 0)
    user_remaining = max(0, u_limit - user_used)
    global_remaining = max(0, g_limit - global_used)
    is_unlimited = bool(unlimited)
    remaining = max(1, u_limit) if is_unlimited else min(user_remaining, global_remaining)
    return {
        "enabled": trial_enabled(),
        "month": month,
        "model": trial_model(),
        "userLimit": u_limit,
        "userUsed": user_used,
        "globalLimit": g_limit,
        "globalUsed": global_used,
        "remainingRuns": remaining,
        "exhausted": False if is_unlimited else remaining <= 0,
        "globalExhausted": False if is_unlimited else global_remaining <= 0,
        "unlimited": is_unlimited,
    }


def owner_trial_quota(store, uid: str, now: int) -> dict:
    owner = owner_key(uid)
    unlimited = has_owner_unlimited_gemini_quota(owner)
    return store.transact(lambda unit: quota_status(unit, owner, now, unlimited=unlimited))


def reserve_trial_run(store, owner: str, now: int, *, unlimited: bool = False) -> dict:
    """Atomically reserve one trial slot, isolating unlimited runs from the 60/mo pool."""
    if not trial_enabled():
        raise ContractError("authorization_unavailable")
    month = month_key(now)
    path = trial_usage_path(month)
    u_limit = user_monthly_limit()
    g_limit = global_monthly_limit()
    model = trial_model()
    is_unlimited = bool(unlimited)

    def write(unit):
        row = unit.get(path) or {"month": month, "globalUsed": 0, "userUsed": {}, "updatedAt": now}
        user_map = dict(row.get("userUsed") or {})
        user_used = int(user_map.get(owner, 0) or 0)
        global_used = int(row.get("globalUsed", 0) or 0)
        if is_unlimited:
            unlimited_map = dict(row.get("unlimitedUserUsed") or {})
            unlimited_user_used = int(unlimited_map.get(owner, 0) or 0) + 1
            unlimited_map[owner] = unlimited_user_used
            unlimited_global_used = int(row.get("unlimitedGlobalUsed", 0) or 0) + 1
            unit.put(
                path,
                {
                    **row,
                    "month": month,
                    "globalUsed": global_used,
                    "userUsed": user_map,
                    "unlimitedGlobalUsed": unlimited_global_used,
                    "unlimitedUserUsed": unlimited_map,
                    "updatedAt": now,
                },
            )
            return {
                "month": month,
                "model": model,
                "userLimit": u_limit,
                "userUsed": user_used,
                "globalLimit": g_limit,
                "globalUsed": global_used,
                "remainingRuns": max(1, u_limit),
                "unlimited": True,
            }
        if user_used >= u_limit or global_used >= g_limit:
            raise HubDomainError("gemini_trial_exhausted")
        user_map[owner] = user_used + 1
        global_used += 1
        unit.put(
            path,
            {
                **row,
                "month": month,
                "globalUsed": global_used,
                "userUsed": user_map,
                "updatedAt": now,
            },
        )
        remaining = min(max(0, u_limit - user_map[owner]), max(0, g_limit - global_used))
        return {
            "month": month,
            "model": model,
            "userLimit": u_limit,
            "userUsed": user_map[owner],
            "globalLimit": g_limit,
            "globalUsed": global_used,
            "remainingRuns": remaining,
            "unlimited": False,
        }

    return store.transact(write)


def release_trial_run(store, owner: str, month: str, now: int, *, unlimited: bool = False) -> None:
    """Atomically refund one reserved trial slot when execution or commit fails."""
    if not owner or not month:
        return
    path = trial_usage_path(month)
    is_unlimited = bool(unlimited)

    def write(unit):
        row = unit.get(path)
        if not isinstance(row, dict):
            return
        if is_unlimited:
            unlimited_map = dict(row.get("unlimitedUserUsed") or {})
            prev_user = int(unlimited_map.get(owner, 0) or 0)
            prev_global = int(row.get("unlimitedGlobalUsed", 0) or 0)
            if prev_user <= 0 and prev_global <= 0:
                return
            if prev_user > 0:
                unlimited_map[owner] = prev_user - 1
            next_global = max(0, prev_global - 1) if prev_global > 0 else 0
            unit.put(
                path,
                {
                    **row,
                    "month": month,
                    "unlimitedGlobalUsed": next_global,
                    "unlimitedUserUsed": unlimited_map,
                    "updatedAt": now,
                },
            )
            return
        user_map = dict(row.get("userUsed") or {})
        prev_user = int(user_map.get(owner, 0) or 0)
        prev_global = int(row.get("globalUsed", 0) or 0)
        if prev_user <= 0 and prev_global <= 0:
            return
        if prev_user > 0:
            user_map[owner] = prev_user - 1
        next_global = max(0, prev_global - 1) if prev_global > 0 else 0
        unit.put(
            path,
            {
                **row,
                "month": month,
                "globalUsed": next_global,
                "userUsed": user_map,
                "updatedAt": now,
            },
        )

    store.transact(write)


def _default_vertex_token() -> str:
    import google.auth
    from google.auth.transport.requests import Request as GoogleAuthRequest

    credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    credentials.refresh(GoogleAuthRequest())
    if not credentials.token:
        raise ContractError("authorization_unavailable")
    return credentials.token


def extract_gemini_text(body: object) -> str:
    if not isinstance(body, dict):
        raise ContractError("source_unavailable")
    candidates = body.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        raise ContractError("source_unavailable")
    parts = ((candidates[0] or {}).get("content") or {}).get("parts") or []
    chunks = [
        p.get("text", "")
        for p in parts
        if isinstance(p, dict) and p.get("thought") is not True and isinstance(p.get("text"), str)
    ]
    text = "\n".join(c for c in chunks if c).strip()
    if not text:
        raise ContractError("source_unavailable")
    return text


def _log_vertex_issue(model: str, attempt: str, status: int, body: object) -> None:
    """Log non-PII diagnostic metadata when Vertex AI returns an error or empty candidate."""
    if isinstance(body, dict):
        candidates = body.get("candidates")
        cand_count = len(candidates) if isinstance(candidates, list) else 0
        first = candidates[0] if cand_count and isinstance(candidates[0], dict) else {}
        finish_reason = first.get("finishReason")
        block_reason = (body.get("promptFeedback") or {}).get("blockReason")
        usage = body.get("usageMetadata") if isinstance(body.get("usageMetadata"), dict) else {}
        err = body.get("error") if isinstance(body.get("error"), dict) else {}
        err_status = err.get("status") or err.get("code")
        for log in (logger, _UVICORN_LOGGER):
            log.warning(
                "vertex_gemini_issue model=%s attempt=%s status=%s candidates=%s "
                "finishReason=%s blockReason=%s promptTokens=%s candidatesTokens=%s "
                "thoughtsTokens=%s errorStatus=%s",
                model,
                attempt,
                status,
                cand_count,
                finish_reason,
                block_reason,
                usage.get("promptTokenCount"),
                usage.get("candidatesTokenCount"),
                usage.get("thoughtsTokenCount"),
                err_status,
            )
    else:
        for log in (logger, _UVICORN_LOGGER):
            log.warning(
                "vertex_gemini_issue model=%s attempt=%s status=%s bodyType=%s",
                model,
                attempt,
                status,
                type(body).__name__,
            )


def invoke_vertex_gemini(
    *,
    system_prompt: str,
    user_prompt: str,
    model_id: str | None = None,
    transport=None,
    token_provider=None,
) -> tuple[str, str]:
    """Execute a Vertex AI Gemini generation call with Google Search & safe fallback."""
    location = vertex_location()
    project = vertex_project()
    model = model_id or trial_model()
    host = vertex_host(location)
    path = (
        f"/v1/projects/{project}/locations/{location}"
        f"/publishers/google/models/{model}:generateContent"
    )
    token = token_provider() if token_provider is not None else _default_vertex_token()
    headers = {"Authorization": f"Bearer {token}"}
    base_payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": gemini_generation_config(model, max_output_tokens=8192),
    }
    retry_reason: str | None = None
    try:
        status, body = pinned_json_request(
            host,
            "POST",
            path,
            headers,
            {**base_payload, "tools": [{"google_search": {}}]},
            timeout=_GROUNDED_TIMEOUT_SECONDS,
            transport=transport,
        )
    except (TimeoutError, OSError) as err:
        retry_reason = "grounded_timeout"
        status, body = 504, type(err).__name__
    else:
        if status == 200:
            try:
                return extract_gemini_text(body), model
            except ContractError:
                retry_reason = "grounded_empty"
        elif status in {400, 500, 502, 503}:
            retry_reason = "grounded_retry"

    if retry_reason is not None:
        _log_vertex_issue(model, retry_reason, status, body)
        fallback_gen_cfg = dict(base_payload["generationConfig"])
        if status == 400 and "thinking" in str(body).lower():
            fallback_gen_cfg.pop("thinkingConfig", None)
        fallback_payload = {**base_payload, "generationConfig": fallback_gen_cfg}
        if retry_reason == "grounded_timeout":
            fallback_payload = {
                **fallback_payload,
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
                fallback_payload,
                timeout=_FALLBACK_TIMEOUT_SECONDS,
                transport=transport,
            )
        except (TimeoutError, OSError) as err:
            _log_vertex_issue(model, "final_timeout", 504, type(err).__name__)
            raise ContractError("source_unavailable") from None

    if status == 429:
        raise HubDomainError("rate_limited")
    if status in {401, 403}:
        raise ContractError("authorization_unavailable")
    if status != 200:
        _log_vertex_issue(model, "final_error", status, body)
        raise ContractError("source_unavailable")
    try:
        return extract_gemini_text(body), model
    except ContractError:
        _log_vertex_issue(model, "final_empty", status, body)
        raise
