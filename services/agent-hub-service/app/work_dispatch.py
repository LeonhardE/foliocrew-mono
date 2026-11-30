"""Durable, idempotent notifications for ChatGPT's private task executor."""

import hashlib
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.task_center import scheduled_occurrence

from . import work_events
from .agent_rollout import owner_allowed
from .store import document_path, private_resource_writer_fence_path


def job_path(owner, vault, task, key):
    return document_path("hub_work_dispatch", owner, vault, task, key)


def next_slot(definition, now):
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


def stage(unit, assignment, kind, trigger, at, expires):
    owner, vault, task = (assignment[k] for k in ("ownerSubject", "vaultId", "taskId"))
    key = "schedule" if kind == "scheduled" else trigger
    path = job_path(owner, vault, task, key)
    unit.put(
        path,
        {
            "ownerSubject": owner,
            "vaultId": vault,
            "taskId": task,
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
        },
    )


def schedule(unit, definition, assignment, now):
    if not work_events.configured():
        return
    owner, vault, task = (definition[k] for k in ("ownerSubject", "vaultId", "taskId"))
    path = job_path(owner, vault, task, "schedule")
    if assignment and assignment["provider"] != "chatgpt":
        return
    due = next_slot(definition, now) if assignment and assignment["status"] == "active" else None
    if due:
        stage(
            unit,
            assignment,
            "scheduled",
            due["baseTriggerId"],
            due["scheduledAt"],
            due["scheduledAt"] + definition["schedule"]["graceMinutes"] * 60 + 59,
        )
    elif unit.get(path):
        unit.delete(path)


def manual(unit, assignments, receipt):
    if work_events.configured():
        for assignment in assignments:
            if assignment["provider"] == "chatgpt":
                stage(
                    unit,
                    assignment,
                    "manual",
                    receipt["requestId"],
                    receipt["acceptedAt"],
                    receipt["expiresAt"],
                )


def enroll(unit, principal, now):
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


def reconcile(unit, path, row, now):
    from folioview_shared.encrypted.task_center import assignment_id

    from .provider_connections import stored_slot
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


def complete(unit, path, row, definition, assignment, now):
    if row["kind"] == "scheduled" and definition and assignment:
        schedule(unit, definition, assignment, max(row["expiresAt"] + 1, now))
    else:
        unit.delete(path)


def authorized(unit, row, now):
    from .manual_intents import _intent, _summary
    from .persistent_agents import require_managed_credential, stored_identity
    from .provider_connections import require_provider_current
    from .task_center import current_assignment
    from .tasks import _index

    owner, vault, task = (row[k] for k in ("ownerSubject", "vaultId", "taskId"))
    conn_id = row["credential"]["connectionId"]
    conn = unit.get(document_path("hub_oauth_connections", owner, conn_id))
    if (
        not conn
        or conn.get("status") != "active"
        or conn.get("transportStatus") != "active"
        or conn.get("provider") != "chatgpt"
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
    scope = _index(unit, owner, vault)["tasks"].get(task)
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
    if row["kind"] == "manual":
        intent = _intent(unit, owner, vault, task, row["triggerId"])
        view = _summary(unit, owner, vault, task, intent, now)
        if not any(
            e["stage"] == "waiting" and e["assignmentId"] == assignment["assignmentId"]
            for e in view["snapshot"]["executors"]
        ):
            return None
    route_key = work_events.route_path(owner, vault, conn_id)
    route = unit.get(route_key)
    if route and (route["authorizationId"] != conn["authorizationId"] or route["expiresAt"] <= now):
        route = None
    return definition, assignment, route_key, route


def dispatch(store, path, *, clock=time.time, send=work_events.send_callback):
    def claim(unit):
        now = int(clock())
        row = unit.get(path)
        if not row or row["dueAt"] > now:
            return None
        if row["kind"] == "enrollment":
            reconcile(unit, path, row, now)
            return None
        binding = authorized(unit, row, now)
        if not binding:
            unit.delete(path)
            return None
        definition, assignment, route_key, route = binding
        if not route or row["expiresAt"] < now or row["attempts"] >= 5:
            complete(unit, path, row, definition, assignment, now)
            return None
        packet = work_events.unseal(route_key, route["sealed"])
        claimed = {**row, "dueAt": now + 45, "attempts": row["attempts"] + 1}
        unit.put(path, claimed)
        return claimed, route, route_key, packet

    claim_result = store.transact(claim)
    if not claim_result:
        return
    row, route, route_key, packet = claim_result
    now = int(clock())
    event = (
        "evt_"
        + hashlib.sha256(
            canonical_json([str(path), row["triggerId"], row["assignmentVersion"], route["id"]])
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
        callback_status, _ = send(packet["target"], keys, route["id"], event, body, now)
    except (OSError, ValueError):
        pass
    status = callback_status or 503
    if os.getenv("HUB_LOG_RUN_CHECKPOINTS") == "1":
        # A scheduler 200 only confirms the drain. Capture the actual callback response separately.
        tag = hashlib.sha256(row["triggerId"].encode("utf-8")).hexdigest()[:20]
        logging.getLogger("uvicorn.error.hub_run_checkpoint").info(
            "work_callback kind=%s tag=%s attempt=%d status=%s",
            row["kind"],
            tag,
            row["attempts"],
            callback_status if callback_status is not None else "transport_error",
        )

    def finish(unit):
        if unit.get(path) != row:
            return
        latest = unit.get(route_key)
        same_route = latest == route
        if status == 410 and same_route:
            unit.delete(route_key)
        if same_route and (200 <= status < 300 or status in {410, 413}):
            from .task_center import assigned_row, definition_row

            args = (unit, row["ownerSubject"], row["vaultId"], row["taskId"])
            definition = definition_row(*args)
            assignment = assigned_row(*args, row["assignmentId"])
            complete(
                unit,
                path,
                row,
                definition and definition["definition"],
                assignment and assignment["assignment"],
                int(clock()),
            )
        else:
            unit.put(path, {**row, "dueAt": int(clock()) + min(120, 5 * 2 ** row["attempts"])})

    store.transact(finish)


def drain(store):
    paths = store.due_work(int(time.time()))
    if not paths:
        return {"processed": 0, "failed": 0}

    def deliver(path):
        try:
            dispatch(store, path)
            return True
        except Exception:
            # Keep the durable entry for the next tick. Never log callback credentials.
            return False

    with ThreadPoolExecutor(max_workers=4) as pool:
        outcomes = list(pool.map(deliver, paths))
    return {"processed": len(outcomes), "failed": outcomes.count(False)}
