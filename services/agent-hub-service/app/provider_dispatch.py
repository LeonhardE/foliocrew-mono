"""Unified durable dispatcher across Muse, ChatGPT, Claude, and Gemini."""

from __future__ import annotations

import hashlib
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.provider_connections import PROVIDERS
from folioview_shared.encrypted.task_center import scheduled_occurrence

from . import claude_routine_trigger, gemini_trial_executor, work_events
from .agent_rollout import owner_allowed
from .byok_credentials import byok_dispatch_enabled
from .errors import HubDomainError
from .permissions import has_owner_unlimited_gemini_quota
from .provider_connections import (
    api_key_path,
    route_pref_path,
    sealed_keys_path,
    stored_slot,
    webhook_path,
)
from .store import StoreUnavailable, document_path, private_resource_writer_fence_path

_TERMINAL_CONTRACT_ERRORS = frozenset(
    {
        "authorization_unavailable",
        "insufficient_scope",
        "key_authorization_required",
        "malformed_request",
        "not_found",
        "version_conflict",
    }
)
_TERMINAL_DOMAIN_ERRORS = frozenset(
    {"api_key_invalid", "gemini_trial_exhausted", "paid_tier_required"}
)


def scheduler_enabled() -> bool:
    return (
        work_events.configured()
        or byok_dispatch_enabled()
        or gemini_trial_executor.trial_enabled()
        or claude_routine_trigger.claude_routine_enabled()
    )


def job_key(kind: str, trigger_id: str, provider: str | None = None) -> str:
    base = "schedule" if kind == "scheduled" else trigger_id
    if provider is None or provider == "chatgpt":
        return base
    if kind == "scheduled":
        return f"schedule:{provider}"
    return f"{trigger_id}:{provider}"


def job_path(owner: str, vault: str, task: str, key: str):
    return document_path("hub_work_dispatch", owner, vault, task, key)


def next_slot(definition: dict, now: int):
    rule = definition["schedule"]
    if definition["status"] != "active" or not rule:
        return None
    zone = ZoneInfo(rule["timeZone"])
    first = datetime.fromtimestamp(max(now, rule["effectiveFrom"]), zone).date()
    for offset in range(-1, 9):
        day = first + timedelta(days=offset)
        wall = datetime.fromisoformat(day.isoformat() + "T" + rule["localTime"]).replace(
            tzinfo=zone
        )
        at = int(wall.timestamp())
        due = scheduled_occurrence(definition, local_date=day.isoformat(), now=max(now, at))
        if due:
            return due
    return None


def resolve_execution_route(
    unit,
    owner: str,
    vault: str,
    provider: str,
    assignment: dict,
    *,
    manual_route: str | None = None,
    manual_model_id: str | None = None,
    now: int | None = None,
    unlimited_gemini: bool = False,
) -> tuple[str | None, str | None]:
    """Resolve route & modelId with manual -> task -> wallet-safe connection precedence."""
    if provider not in PROVIDERS:
        return None, None
    cid = assignment["credential"]["connectionId"]
    conn = unit.get(document_path("hub_oauth_connections", owner, cid))
    has_mcp = bool(
        conn
        and conn.get("status") == "active"
        and conn.get("transportStatus") == "active"
        and conn.get("vaultId") == vault
        and conn.get("provider") == provider
        and conn.get("transportKind") in {"persistent_runtime", "mcp_v4"}
    )
    api_row = unit.get(api_key_path(owner, vault, provider)) or {}
    has_api = bool(api_row.get("configured"))
    pref_row = unit.get(route_pref_path(owner, vault, provider)) or {}
    explicit_pref = pref_row.get("preferredRoute")
    slot_row = stored_slot(unit, owner, vault, provider)
    current = None if slot_row is None else slot_row["slot"].get("currentCredential")
    if current is None:
        slot_conn = None
    elif current.get("connectionId") == cid:
        slot_conn = conn
    else:
        slot_conn = unit.get(document_path("hub_oauth_connections", owner, current["connectionId"]))
    has_slot = current is not None and slot_conn is not None and slot_conn.get("status") == "active"
    has_trial = bool(provider == "gemini" and has_slot and gemini_trial_executor.trial_enabled())
    effective_now = int(time.time()) if now is None else now
    trial_quota = (
        gemini_trial_executor.quota_status(unit, owner, effective_now, unlimited=unlimited_gemini)
        if has_trial
        else None
    )
    has_trial_quota = bool(
        trial_quota is not None and (trial_quota["unlimited"] or trial_quota["remainingRuns"] > 0)
    )

    if manual_route is not None:
        route = manual_route
    elif assignment.get("executionRoute") is not None:
        route = assignment["executionRoute"]
    elif explicit_pref == "mcp" and has_mcp:
        route = "mcp"
    elif explicit_pref == "api_key" and has_api:
        route = "api_key"
    elif explicit_pref == "platform_trial" and provider == "gemini" and has_slot:
        route = "platform_trial"
    elif has_mcp:
        # Wallet-safe default: keep MCP active whenever both /mcp/v4 and API Key exist.
        route = "mcp"
    elif has_trial_quota:
        # Wallet-safe default: consume free Gemini platform trial quota before personal API key.
        route = "platform_trial"
    elif has_api:
        route = "api_key"
    elif has_trial:
        route = "platform_trial"
    else:
        route = None

    if (
        manual_route is None
        and route == "platform_trial"
        and provider == "gemini"
        and not has_trial_quota
        and has_api
        and byok_dispatch_enabled()
    ):
        route = "api_key"

    if route == "api_key":
        model_id = manual_model_id or assignment.get("modelId") or api_row.get("defaultModelId")
    elif route == "platform_trial":
        model_id = (
            manual_model_id or assignment.get("modelId") or gemini_trial_executor.trial_model()
        )
    else:
        model_id = None
    return route, model_id


def stage(
    unit,
    assignment: dict,
    kind: str,
    trigger: str,
    at: int,
    expires: int,
    *,
    execution_route: str | None = None,
    model_id: str | None = None,
):
    owner, vault, task = (assignment[k] for k in ("ownerSubject", "vaultId", "taskId"))
    provider = assignment["provider"]
    key = job_key(kind, trigger, provider)
    path = job_path(owner, vault, task, key)
    row = {
        "ownerSubject": owner,
        "vaultId": vault,
        "taskId": task,
        "provider": provider,
        "assignmentId": assignment["assignmentId"],
        "credential": assignment["credential"],
        "assignmentVersion": assignment["assignmentVersion"],
        "authorityFingerprint": assignment["authorityFingerprint"],
        "kind": kind,
        "triggerId": trigger,
        "at": at,
        "dueAt": at,
        "expiresAt": expires,
        "attempts": 0,
    }
    if execution_route is not None:
        row["executionRoute"] = execution_route
    if model_id is not None:
        row["modelId"] = model_id
    unit.put(path, row)
    return path


def _scheduled_dispatch_ready(
    unit, owner: str, vault: str, provider: str, route: str | None
) -> bool:
    if route == "mcp":
        if provider == "chatgpt":
            return work_events.configured()
        if provider == "claude":
            if not claude_routine_trigger.claude_routine_enabled():
                return False
            wh = unit.get(webhook_path(owner, vault, "claude"))
            return bool(wh and wh.get("configured") and wh.get("status") == "active")
        return False
    if route == "api_key":
        return byok_dispatch_enabled()
    if route == "platform_trial":
        return provider == "gemini" and gemini_trial_executor.trial_enabled()
    return False


def schedule(
    unit,
    definition: dict,
    assignment: dict | None,
    now: int,
    *,
    unlimited_gemini: bool = False,
):
    if not assignment:
        return
    owner, vault, task = (definition[k] for k in ("ownerSubject", "vaultId", "taskId"))
    provider = assignment["provider"]
    path = job_path(owner, vault, task, job_key("scheduled", "", provider))
    if (
        not scheduler_enabled()
        or definition["status"] != "active"
        or assignment["status"] != "active"
    ):
        if unit.get(path) is not None:
            unit.delete(path)
        return
    due = next_slot(definition, now)
    route, model_id = resolve_execution_route(
        unit, owner, vault, provider, assignment, now=now, unlimited_gemini=unlimited_gemini
    )
    if due and _scheduled_dispatch_ready(unit, owner, vault, provider, route):
        stage(
            unit,
            assignment,
            "scheduled",
            due["baseTriggerId"],
            due["scheduledAt"],
            due["scheduledAt"] + definition["schedule"]["graceMinutes"] * 60 + 59,
            execution_route=route,
            model_id=model_id,
        )
    elif unit.get(path) is not None:
        unit.delete(path)


def schedule_task(
    unit,
    owner: str,
    vault: str,
    task_id: str,
    definition: dict,
    assignment_ids: list[str] | tuple[str, ...],
    now: int,
    *,
    updated_assignment: dict | None = None,
    assignments_by_id: dict[str, dict] | None = None,
    unlimited_gemini: bool = False,
) -> None:
    from .provider_connections import slot_path
    from .task_center import assigned_row, assignment_path

    prefetch_paths = [
        *(slot_path(owner, p) for p in PROVIDERS),
        *(api_key_path(owner, vault, p) for p in PROVIDERS),
        *(route_pref_path(owner, vault, p) for p in PROVIDERS),
        webhook_path(owner, vault, "claude"),
        *(job_path(owner, vault, task_id, job_key("scheduled", "", p)) for p in PROVIDERS),
    ]
    missing_aids = [
        aid
        for aid in assignment_ids
        if (updated_assignment is None or aid != updated_assignment["assignmentId"])
        and (assignments_by_id is None or aid not in assignments_by_id)
    ]
    for aid in missing_aids:
        prefetch_paths.append(assignment_path(owner, vault, task_id, aid))
    if updated_assignment is not None:
        cid = updated_assignment.get("credential", {}).get("connectionId")
        if isinstance(cid, str):
            prefetch_paths.append(document_path("hub_oauth_connections", owner, cid))
    if assignments_by_id is not None:
        for assigned in assignments_by_id.values():
            cid = (
                assigned.get("credential", {}).get("connectionId")
                if isinstance(assigned, dict)
                else None
            )
            if isinstance(cid, str):
                prefetch_paths.append(document_path("hub_oauth_connections", owner, cid))
    unit.get_many(list(dict.fromkeys(prefetch_paths)))
    if missing_aids:
        conn_paths = []
        for aid in missing_aids:
            arow = assigned_row(unit, owner, vault, task_id, aid)
            cid = (
                arow["assignment"].get("credential", {}).get("connectionId")
                if isinstance(arow, dict)
                else None
            )
            if isinstance(cid, str):
                conn_paths.append(document_path("hub_oauth_connections", owner, cid))
        if conn_paths:
            unit.get_many(list(dict.fromkeys(conn_paths)))

    active_providers: set[str] = set()
    seen_ids: set[str] = set()
    if updated_assignment is not None:
        schedule(unit, definition, updated_assignment, now, unlimited_gemini=unlimited_gemini)
        if updated_assignment.get("status") == "active":
            active_providers.add(updated_assignment["provider"])
        seen_ids.add(updated_assignment["assignmentId"])
    for aid in assignment_ids:
        if aid in seen_ids:
            continue
        if assignments_by_id is not None and aid in assignments_by_id:
            assigned = assignments_by_id[aid]
        else:
            arow = assigned_row(unit, owner, vault, task_id, aid)
            if arow is None:
                continue
            assigned = arow["assignment"]
        schedule(unit, definition, assigned, now, unlimited_gemini=unlimited_gemini)
        if assigned.get("status") == "active":
            active_providers.add(assigned["provider"])
    for provider in PROVIDERS:
        if provider not in active_providers or definition["status"] != "active":
            path = job_path(owner, vault, task_id, job_key("scheduled", "", provider))
            if unit.get(path) is not None:
                unit.delete(path)


def reconcile_provider_schedules(unit, owner: str, vault: str, provider: str, now: int) -> None:
    """Reconcile due scheduled dispatch entries across active tasks for one provider."""
    from folioview_shared.encrypted.provider_connections import provider_slot_id
    from folioview_shared.encrypted.task_center import assignment_id

    from .task_center import _orchestrated_task_metadata, assigned_row, definition_row
    from .tasks import _index

    slot = stored_slot(unit, owner, vault, provider)
    slot_id = provider_slot_id(owner, provider) if slot is None else slot["slot"]["slotId"]
    tasks = _index(unit, owner, vault)["tasks"]
    orch_idx = unit.get(document_path("hub_agent_orchestrated_tasks", owner, vault)) or {}
    all_task_ids = list(dict.fromkeys([*tasks.keys(), *orch_idx.get("taskIds", [])]))

    for task_id in all_task_ids:
        meta = tasks.get(task_id) or _orchestrated_task_metadata(unit, owner, vault, task_id)
        if not meta or meta.get("status") != "active":
            path = job_path(owner, vault, task_id, job_key("scheduled", "", provider))
            if unit.get(path) is not None:
                unit.delete(path)
            continue
        drow = definition_row(unit, owner, vault, task_id)
        if drow is None:
            continue
        aid = assignment_id(owner, vault, task_id, slot_id)
        arow = assigned_row(unit, owner, vault, task_id, aid)
        if arow is not None:
            schedule(unit, drow["definition"], arow["assignment"], now)
        else:
            path = job_path(owner, vault, task_id, job_key("scheduled", "", provider))
            if unit.get(path) is not None:
                unit.delete(path)


def manual(
    unit,
    assignments: list[dict] | tuple[dict, ...],
    receipt: dict,
    *,
    intent_assignments: list[dict] | tuple[dict, ...] | None = None,
    route_overrides: dict[str, str] | None = None,
    model_overrides: dict[str, str] | None = None,
    allow_platform_trial: bool = False,
    unlimited_gemini: bool = False,
) -> list[str]:
    """Stage wake jobs for manual MCP auto-wake providers (plus agent-triggered Gemini trial)."""
    staged: list[str] = []
    if not scheduler_enabled():
        return staged
    by_aid = {
        r["assignmentId"]: r
        for r in (intent_assignments or ())
        if isinstance(r, dict) and isinstance(r.get("assignmentId"), str)
    }
    for assignment in assignments:
        owner, vault, _task = (assignment[k] for k in ("ownerSubject", "vaultId", "taskId"))
        provider = assignment["provider"]
        ov = by_aid.get(assignment["assignmentId"], {})
        manual_route = (route_overrides or {}).get(provider) or ov.get("executionRoute")
        manual_model = (model_overrides or {}).get(provider) or ov.get("modelId")
        route, _ = resolve_execution_route(
            unit,
            owner,
            vault,
            provider,
            assignment,
            manual_route=manual_route,
            manual_model_id=manual_model,
            unlimited_gemini=unlimited_gemini,
        )
        if (
            allow_platform_trial
            and route == "platform_trial"
            and provider == "gemini"
            and gemini_trial_executor.trial_enabled()
        ):
            sk_row = unit.get(sealed_keys_path(owner, vault, "gemini"))
            cred_fp = assignment["credential"]["credentialFingerprint"]
            if (
                sk_row
                and sk_row.get("serverSealedAgentKeys")
                and sk_row.get("kmsWrappedServerKey")
                and sk_row.get("credentialFingerprint") == cred_fp
            ):
                staged.append(
                    stage(
                        unit,
                        assignment,
                        "manual",
                        receipt["requestId"],
                        receipt["acceptedAt"],
                        receipt["expiresAt"],
                        execution_route="platform_trial",
                    )
                )
            continue
        if route != "mcp":
            continue
        if provider == "chatgpt" and work_events.configured():
            staged.append(
                stage(
                    unit,
                    assignment,
                    "manual",
                    receipt["requestId"],
                    receipt["acceptedAt"],
                    receipt["expiresAt"],
                    execution_route="mcp",
                )
            )
        elif provider == "claude" and claude_routine_trigger.claude_routine_enabled():
            wh = unit.get(webhook_path(owner, vault, "claude"))
            if wh and wh.get("configured") and wh.get("status") == "active":
                staged.append(
                    stage(
                        unit,
                        assignment,
                        "manual",
                        receipt["requestId"],
                        receipt["acceptedAt"],
                        receipt["expiresAt"],
                        execution_route="mcp",
                    )
                )
    return staged


def enroll(unit, principal, now: int):
    # Reconcile previously saved schedules in the worker, outside the OAuth round-trip.
    owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id
    path = document_path("hub_work_dispatch", owner, vault, "enrollment", cid)
    unit.put(
        path,
        {
            "kind": "enrollment",
            "ownerSubject": owner,
            "vaultId": vault,
            "connectionId": cid,
            "authorizationId": principal.authorization_id,
            "dueAt": now,
        },
    )


def reconcile(unit, path, row, now: int):
    from folioview_shared.encrypted.task_center import assignment_id

    from .task_center import assigned_row, definition_row
    from .tasks import _index

    owner, vault, cid = (row[k] for k in ("ownerSubject", "vaultId", "connectionId"))
    slot = stored_slot(unit, owner, vault, "chatgpt")
    route = unit.get(work_events.route_path(owner, vault, cid))
    credential = slot and slot["slot"]["currentCredential"]
    if (
        route
        and route["authorizationId"] == row["authorizationId"]
        and route["expiresAt"] > now
        and credential
        and credential["connectionId"] == cid
    ):
        for task, meta in _index(unit, owner, vault)["tasks"].items():
            if meta["status"] != "active" or unit.get(job_path(owner, vault, task, "schedule")):
                continue
            definition = definition_row(unit, owner, vault, task)
            if not definition or not definition["definition"]["schedule"]:
                continue
            aid = assignment_id(owner, vault, task, slot["slot"]["slotId"])
            assigned = assigned_row(unit, owner, vault, task, aid)
            if assigned and assigned["assignment"]["credential"] == credential:
                schedule(unit, definition["definition"], assigned["assignment"], now)
    unit.delete(path)


def complete(
    unit,
    path,
    row,
    definition,
    assignment,
    now: int,
    *,
    unlimited_gemini: bool = False,
):
    if row["kind"] == "scheduled" and definition and assignment:
        schedule(
            unit,
            definition,
            assignment,
            max(row["expiresAt"] + 1, now),
            unlimited_gemini=unlimited_gemini,
        )
    else:
        unit.delete(path)


def authorized(unit, row: dict, now: int, *, unlimited_gemini: bool = False):
    from .manual_intents import _intent, _summary
    from .persistent_agents import require_managed_credential, stored_identity
    from .provider_connections import require_provider_current
    from .task_center import current_assignment
    from .tasks import _index

    owner, vault, task = (row[k] for k in ("ownerSubject", "vaultId", "taskId"))
    conn_id = row["credential"]["connectionId"]
    conn = unit.get(document_path("hub_oauth_connections", owner, conn_id))
    expected_provider = row.get("provider") or "chatgpt"
    if (
        not conn
        or conn.get("status") != "active"
        or conn.get("transportStatus") != "active"
        or conn.get("provider") != expected_provider
        or expected_provider not in PROVIDERS
        or conn["expiresAt"] <= now
        or conn.get("vaultId") != vault
        or not owner_allowed(owner, connection=conn)
    ):
        return None
    fence = unit.get(private_resource_writer_fence_path(owner))
    transition = conn.get("userAuthorityTransition")
    if (fence is None and transition is not None) or (
        fence is not None
        and (
            fence.get("state") != "transferred"
            or fence.get("ownerSubject") != owner
            or fence.get("vaultId") != vault
            or fence.get("writerEpoch") != 2
            or not transition
            or fence.get("transitionFingerprint") != transition
        )
    ):
        return None
    from .task_center import _orchestrated_task_metadata

    scope = _index(unit, owner, vault)["tasks"].get(task) or _orchestrated_task_metadata(
        unit, owner, vault, task
    )
    if not scope or scope["status"] != "active":
        return None
    try:
        identity = stored_identity(unit, owner, vault, conn_id)
        if not identity or not identity.get("credentialLease"):
            return None
        require_managed_credential(identity, now=now, connection=conn)
        require_provider_current(unit, owner, vault, conn_id, conn, identity, now)
        current = current_assignment(unit, owner, vault, task, conn_id, row["authorityFingerprint"])
    except ContractError:
        return None
    if not current:
        return None
    definition, assignment, _ = current
    if (
        assignment["credential"] != row["credential"]
        or assignment["assignmentId"] != row["assignmentId"]
        or assignment["assignmentVersion"] != row["assignmentVersion"]
        or any(scope[k] != definition[k] for k in ("taskVersion", "executionEpoch"))
    ):
        return None
    manual_route = None
    manual_model = None
    if row["kind"] == "manual":
        intent = _intent(unit, owner, vault, task, row["triggerId"])
        view = _summary(unit, owner, vault, task, intent, now)
        if not any(
            e["stage"] == "waiting" and e["assignmentId"] == assignment["assignmentId"]
            for e in view["snapshot"]["executors"]
        ):
            return None
        manual_route = row.get("executionRoute") or (intent.get("routeOverrides") or {}).get(
            expected_provider
        )
        manual_model = row.get("modelId") or (intent.get("modelOverrides") or {}).get(
            expected_provider
        )
    route, model_id = resolve_execution_route(
        unit,
        owner,
        vault,
        expected_provider,
        assignment,
        manual_route=manual_route,
        manual_model_id=manual_model,
        now=now,
        unlimited_gemini=unlimited_gemini,
    )
    return definition, assignment, conn, route, model_id


def _log_checkpoint(kind: str, trigger_id: str, attempts: int, outcome: str) -> None:
    if os.getenv("HUB_LOG_RUN_CHECKPOINTS") != "1":
        return
    tag = hashlib.sha256(trigger_id.encode("utf-8")).hexdigest()[:20]
    logging.getLogger("uvicorn.error.hub_run_checkpoint").info(
        "work_callback kind=%s tag=%s attempt=%d status=%s",
        kind,
        tag,
        attempts,
        outcome,
    )


def dispatch(
    store,
    path: str,
    *,
    clock=time.time,
    send=work_events.send_callback,
    fire_claude=claude_routine_trigger.fire_claude_routine,
    byok_executor_factory=None,
    catalogue_factory=None,
    user_vaults=None,
):
    """Claim one due dispatch item atomically and deliver via its resolved route."""

    peek = store.transact(lambda u: u.get(path))
    if not peek:
        return None
    unlimited_gemini = (
        has_owner_unlimited_gemini_quota(peek["ownerSubject"])
        if peek.get("provider") == "gemini"
        and peek.get("kind") in {"scheduled", "manual"}
        and gemini_trial_executor.trial_enabled()
        else False
    )

    def claim(unit):
        now = int(clock())
        row = unit.get(path)
        if not row or row["dueAt"] > now:
            return None
        if row["kind"] == "enrollment":
            reconcile(unit, path, row, now)
            return None
        binding = authorized(unit, row, now, unlimited_gemini=unlimited_gemini)
        if not binding:
            unit.delete(path)
            return None
        definition, assignment, conn, route, model_id = binding
        if row["expiresAt"] < now or row["attempts"] >= 5:
            complete(unit, path, row, definition, assignment, now)
            return None

        owner, vault, _task = (row[k] for k in ("ownerSubject", "vaultId", "taskId"))
        provider = assignment["provider"]
        conn_id = assignment["credential"]["connectionId"]

        if route == "mcp" and provider == "chatgpt":
            route_key = work_events.route_path(owner, vault, conn_id)
            route_doc = unit.get(route_key)
            if (
                not work_events.configured()
                or not route_doc
                or route_doc["authorizationId"] != conn["authorizationId"]
                or route_doc["expiresAt"] <= now
            ):
                complete(unit, path, row, definition, assignment, now)
                return None
            packet = work_events.unseal(route_key, route_doc["sealed"])
            claimed = {**row, "dueAt": now + 45, "attempts": row["attempts"] + 1}
            unit.put(path, claimed)
            return (
                "chatgpt_work",
                claimed,
                route,
                model_id,
                route_key,
                route_doc,
                packet,
                definition,
            )

        if route == "mcp" and provider == "claude":
            wh_key = webhook_path(owner, vault, "claude")
            wh_doc = unit.get(wh_key)
            if (
                not claude_routine_trigger.claude_routine_enabled()
                or not wh_doc
                or not wh_doc.get("configured")
                or wh_doc.get("status") != "active"
            ):
                complete(unit, path, row, definition, assignment, now)
                return None
            packet = claude_routine_trigger.unseal_claude_trigger(
                wh_key, wh_doc["sealed"], routine_id=wh_doc["routineId"]
            )
            claimed = {**row, "dueAt": now + 45, "attempts": row["attempts"] + 1}
            unit.put(path, claimed)
            return ("claude_fire", claimed, route, model_id, wh_key, wh_doc, packet, definition)

        if route == "api_key" and row["kind"] == "scheduled" and byok_dispatch_enabled():
            api_row = unit.get(api_key_path(owner, vault, provider))
            sk_row = unit.get(sealed_keys_path(owner, vault, provider))
            cred_fp = assignment["credential"]["credentialFingerprint"]
            if (
                not api_row
                or not api_row.get("configured")
                or not sk_row
                or not sk_row.get("serverSealedAgentKeys")
                or not sk_row.get("kmsWrappedServerKey")
                or sk_row.get("credentialFingerprint") != cred_fp
            ):
                complete(unit, path, row, definition, assignment, now)
                return None
            claimed = {**row, "dueAt": now + 120, "attempts": row["attempts"] + 1}
            unit.put(path, claimed)
            return ("byok_scheduled", claimed, route, model_id, None, None, None, definition)

        if (
            route == "platform_trial"
            and row["kind"] in {"scheduled", "manual"}
            and provider == "gemini"
            and gemini_trial_executor.trial_enabled()
        ):
            sk_row = unit.get(sealed_keys_path(owner, vault, "gemini"))
            cred_fp = assignment["credential"]["credentialFingerprint"]
            if (
                not sk_row
                or not sk_row.get("serverSealedAgentKeys")
                or not sk_row.get("kmsWrappedServerKey")
                or sk_row.get("credentialFingerprint") != cred_fp
            ):
                complete(unit, path, row, definition, assignment, now)
                return None
            quota = gemini_trial_executor.quota_status(unit, owner, now, unlimited=unlimited_gemini)
            if not quota["unlimited"] and quota["remainingRuns"] <= 0:
                api_row = unit.get(api_key_path(owner, vault, "gemini"))
                if (
                    row["kind"] == "scheduled"
                    and byok_dispatch_enabled()
                    and api_row
                    and api_row.get("configured")
                ):
                    fallback_model = assignment.get("modelId") or api_row.get("defaultModelId")
                    claimed = {**row, "dueAt": now + 120, "attempts": row["attempts"] + 1}
                    unit.put(path, claimed)
                    return (
                        "byok_scheduled",
                        claimed,
                        "api_key",
                        fallback_model,
                        None,
                        None,
                        None,
                        definition,
                    )
                _log_checkpoint(
                    row["kind"], row["triggerId"], row["attempts"] + 1, "gemini_trial_exhausted"
                )
                complete(unit, path, row, definition, assignment, now)
                return None
            claimed = {**row, "dueAt": now + 120, "attempts": row["attempts"] + 1}
            unit.put(path, claimed)
            return ("byok_scheduled", claimed, route, model_id, None, None, None, definition)

        complete(unit, path, row, definition, assignment, now)
        return None

    claim_result = store.transact(claim)
    if not claim_result:
        return None

    mode, row, route, model_id, target_key, target_doc, packet, definition = claim_result
    now = int(clock())
    provider = row.get("provider") or "chatgpt"

    if mode == "chatgpt_work":
        event = (
            "evt_"
            + hashlib.sha256(
                canonical_json(
                    [str(path), row["triggerId"], row["assignmentVersion"], target_doc["id"]]
                )
            ).hexdigest()
        )
        data = {k: row[k] for k in ("taskId", "triggerId", "kind")}
        body = {
            "eventId": event,
            "name": work_events.EVENT,
            "timestamp": work_events.utc(row["at"]),
            "data": data,
            "cursor": None,
        }
        keys = [packet["secret"]]
        if packet.get("rotateUntil", 0) > now:
            keys.append(packet["previous"])
        callback_status = None
        try:
            callback_status, _ = send(packet["target"], keys, target_doc["id"], event, body, now)
        except (OSError, ValueError):
            pass
        status = callback_status or 503
        _log_checkpoint(
            row["kind"],
            row["triggerId"],
            row["attempts"],
            str(callback_status) if callback_status is not None else "transport_error",
        )

        def finish_chatgpt(unit):
            if unit.get(path) != row:
                return
            latest = unit.get(target_key)
            same_route = latest == target_doc
            if status == 410 and same_route:
                unit.delete(target_key)
            if same_route and (200 <= status < 300 or status in {410, 413}):
                from .task_center import assigned_row, definition_row

                args = (unit, row["ownerSubject"], row["vaultId"], row["taskId"])
                cur_def = definition_row(*args)
                cur_assign = assigned_row(*args, row["assignmentId"])
                complete(
                    unit,
                    path,
                    row,
                    cur_def and cur_def["definition"],
                    cur_assign and cur_assign["assignment"],
                    int(clock()),
                )
            else:
                unit.put(
                    path,
                    {**row, "dueAt": int(clock()) + min(120, 5 * 2 ** row["attempts"])},
                )

        store.transact(finish_chatgpt)
        return {"mode": mode, "provider": "chatgpt", "status": status}

    if mode == "claude_fire":
        fire_status = None
        try:
            fire_status, _ = fire_claude(
                packet["url"],
                packet["token"],
                task_id=row["taskId"],
                trigger_id=row["triggerId"],
                kind=row["kind"],
            )
        except (OSError, ValueError, ContractError):
            pass
        status = fire_status or 503
        _log_checkpoint(
            row["kind"],
            row["triggerId"],
            row["attempts"],
            f"claude_{fire_status}" if fire_status is not None else "claude_transport_error",
        )

        def finish_claude(unit):
            if unit.get(path) != row:
                return None
            latest = unit.get(target_key)
            same_trigger = (
                latest is not None
                and target_doc is not None
                and latest.get("routineId") == target_doc.get("routineId")
                and latest.get("fingerprint") == target_doc.get("fingerprint")
            )
            outcome = "missing"
            if same_trigger:
                outcome = claude_routine_trigger.record_claude_fire_outcome(
                    unit, row["ownerSubject"], row["vaultId"], status, int(clock())
                )
            if (
                same_trigger and outcome in {"ok", "needs_relink", "quota_limited"}
            ) or not same_trigger:
                from .task_center import assigned_row, definition_row

                args = (unit, row["ownerSubject"], row["vaultId"], row["taskId"])
                cur_def = definition_row(*args)
                cur_assign = assigned_row(*args, row["assignmentId"])
                complete(
                    unit,
                    path,
                    row,
                    cur_def and cur_def["definition"],
                    cur_assign and cur_assign["assignment"],
                    int(clock()),
                )
            else:
                unit.put(
                    path,
                    {**row, "dueAt": int(clock()) + min(120, 5 * 2 ** row["attempts"])},
                )
            return outcome

        outcome = store.transact(finish_claude)
        return {"mode": mode, "provider": "claude", "status": status, "outcome": outcome}

    # mode == "byok_scheduled"
    from .byok_executor import ByokExecutor

    executor = (
        byok_executor_factory()
        if byok_executor_factory is not None
        else ByokExecutor(
            store, clock=clock, catalogue_factory=catalogue_factory, user_vaults=user_vaults
        )
    )
    done = False
    outcome = "ok"
    try:
        executor.execute_scheduled(
            row["ownerSubject"],
            row["vaultId"],
            provider,
            row["taskId"],
            row["triggerId"],
            kind=row["kind"],
            execution_route=route,
            model_id=model_id,
            locale=definition.get("language") if isinstance(definition, dict) else None,
        )
        done = True
    except HubDomainError as err:
        outcome = err.code
        if err.code in _TERMINAL_DOMAIN_ERRORS:
            done = True
    except ContractError as err:
        outcome = err.code
        if err.code in _TERMINAL_CONTRACT_ERRORS:
            done = True
    except (OSError, StoreUnavailable):
        outcome = "transient_error"

    _log_checkpoint(row["kind"], row["triggerId"], row["attempts"], f"{provider}_{outcome}")

    def finish_byok(unit):
        if unit.get(path) != row:
            return
        if done:
            from .task_center import assigned_row, definition_row

            args = (unit, row["ownerSubject"], row["vaultId"], row["taskId"])
            cur_def = definition_row(*args)
            cur_assign = assigned_row(*args, row["assignmentId"])
            complete(
                unit,
                path,
                row,
                cur_def and cur_def["definition"],
                cur_assign and cur_assign["assignment"],
                int(clock()),
            )
        else:
            unit.put(
                path,
                {**row, "dueAt": int(clock()) + min(120, 5 * 2 ** row["attempts"])},
            )

    store.transact(finish_byok)
    return {
        "mode": mode,
        "provider": provider,
        "route": route,
        "modelId": model_id,
        "outcome": outcome,
    }


def drain(
    store,
    *,
    clock=time.time,
    send=work_events.send_callback,
    fire_claude=claude_routine_trigger.fire_claude_routine,
    byok_executor_factory=None,
    catalogue_factory=None,
):
    paths = store.due_work(int(clock()))
    if not paths:
        return {"processed": 0, "failed": 0}

    def deliver(path):
        try:
            dispatch(
                store,
                path,
                clock=clock,
                send=send,
                fire_claude=fire_claude,
                byok_executor_factory=byok_executor_factory,
                catalogue_factory=catalogue_factory,
            )
            return True
        except Exception:
            # Keep the durable entry for the next tick. Never log callback or API credentials.
            return False

    with ThreadPoolExecutor(max_workers=4) as pool:
        outcomes = list(pool.map(deliver, paths))
    return {"processed": len(outcomes), "failed": outcomes.count(False)}
