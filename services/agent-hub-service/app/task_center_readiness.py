"""Owner-only version-bound checklist readiness state (`hub_center_readiness`).

Readiness acknowledgments use `authority="owner_checklist_ack"` strictly as Owner UI
guidance and are never read by Agent execution, TaskAuthority, or dispatch fences.
"""

from folioview_shared.encrypted.batch_activation import (
    EXECUTOR_READINESS_PROFILE,
    READINESS_AUTHORITY,
    evaluate_executor_readiness_ack,
    validate_executor_readiness_ack,
    validate_executor_readiness_ack_request,
    validate_executor_readiness_state,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.schema import validate_schema

from .store import StoreUnavailable, document_path
from .task_lifecycle import require_visible


def readiness_path(owner, vault, task, assignment_id):
    return document_path("hub_center_readiness", owner, vault, task, assignment_id)


def read_task_readiness(unit, owner, vault, task, state, *, definition_entry=None, overrides=None):
    """Build live version-checked readiness state for a task without touching execution fences."""
    active_definition = None
    rules_entry = state.get("rules")
    if isinstance(rules_entry, dict) and isinstance(rules_entry.get("definition"), dict):
        active_definition = rules_entry["definition"]
    elif definition_entry is not None and isinstance(definition_entry.get("definition"), dict):
        active_definition = definition_entry["definition"]
    assignments_by_id = {}
    for entry in state.get("assignments", ()):
        assignment = entry["assignment"]
        if active_definition is not None and active_definition.get("status") == "active":
            assignment = {
                **assignment,
                "taskVersion": active_definition["taskVersion"],
                "executionEpoch": active_definition["executionEpoch"],
                "ruleVersion": active_definition["ruleVersion"],
            }
        assignments_by_id[assignment["assignmentId"]] = assignment
    raw_ids = list(assignments_by_id)
    if definition_entry is not None:
        for ident in definition_entry.get("assignmentIds", ()):
            if ident not in assignments_by_id:
                raw_ids.append(ident)
    items = []
    if raw_ids:
        paths = [readiness_path(owner, vault, task, ident) for ident in raw_ids]
        fetch_paths = paths if overrides is None else [p for p in paths if p not in overrides]
        rows = unit.get_many(fetch_paths) if fetch_paths else {}
        for ident, path in zip(raw_ids, paths, strict=True):
            row = overrides[path] if overrides is not None and path in overrides else rows.get(path)
            if row is None:
                continue
            try:
                ack = validate_executor_readiness_ack(row)
                if (ack["vaultId"], ack["taskId"], ack["assignmentId"]) != (vault, task, ident):
                    raise StoreUnavailable
                evaluation = evaluate_executor_readiness_ack(ack, assignments_by_id.get(ident))
            except ContractError:
                raise StoreUnavailable from None
            items.append(
                {
                    "ack": ack,
                    "stale": evaluation["stale"],
                    "staleReasons": evaluation["staleReasons"],
                }
            )
    return validate_executor_readiness_state(
        {
            "contractVersion": CONTRACT_VERSION,
            "profile": EXECUTOR_READINESS_PROFILE,
            "taskId": task,
            "items": items,
        }
    )


def readiness_state(service, uid, vault, task):
    for ident in (vault, task):
        validate_schema("Identifier", ident)
    user_scope = service.user_vaults.read(uid, vault)

    def read(unit):
        from .task_center import definition_row

        owner, _, _, meta = service._owner_task(unit, uid, vault, task, user_scope=user_scope)
        require_visible(unit, owner, vault, task)
        state = service._state(unit, owner, vault, task, meta)
        row = definition_row(unit, owner, vault, task)
        return read_task_readiness(unit, owner, vault, task, state, definition_entry=row)

    return service.store.transact(read)


def ack_readiness(service, uid, vault, task, payload):
    for ident in (vault, task):
        validate_schema("Identifier", ident)
    checked = validate_executor_readiness_ack_request(payload)
    user_scope = service.user_vaults.read(uid, vault)

    def write(unit):
        from .task_center import assigned_row, definition_row

        owner, _, _, meta = service._owner_task(unit, uid, vault, task, user_scope=user_scope)
        require_visible(unit, owner, vault, task)
        if meta["status"] != "active":
            raise ContractError("key_authorization_required")
        row = definition_row(unit, owner, vault, task)
        if row is None or row["definition"]["status"] != "active":
            raise ContractError("not_found")
        assignment_id = checked["assignmentId"]
        assigned = assigned_row(unit, owner, vault, task, assignment_id)
        if assigned is None or assignment_id not in row["assignmentIds"]:
            raise ContractError("not_found")
        assignment = assigned["assignment"]
        if assignment["provider"] != checked["provider"]:
            raise ContractError("recipient_binding_mismatch")
        if assignment["status"] != "active":
            raise ContractError("version_conflict")
        live_route = (
            assignment["executionRoute"] if assignment.get("executionRoute") is not None else "mcp"
        )
        live_connection = assignment["credential"]["connectionId"]
        live_definition = row["definition"]
        if (
            live_definition["taskVersion"],
            live_definition["executionEpoch"],
            live_definition["ruleVersion"],
            assignment["taskVersion"],
            assignment["executionEpoch"],
            assignment["ruleVersion"],
            assignment["assignmentVersion"],
            live_route,
            live_connection,
        ) != (
            checked["confirmedTaskVersion"],
            checked["confirmedExecutionEpoch"],
            checked["confirmedRuleVersion"],
            checked["confirmedTaskVersion"],
            checked["confirmedExecutionEpoch"],
            checked["confirmedRuleVersion"],
            checked["confirmedAssignmentVersion"],
            checked["confirmedRoute"],
            checked["confirmedConnectionId"],
        ):
            raise ContractError("version_conflict")
        ack = validate_executor_readiness_ack(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": EXECUTOR_READINESS_PROFILE,
                "vaultId": vault,
                "taskId": task,
                "assignmentId": assignment_id,
                "provider": checked["provider"],
                "confirmedTaskVersion": checked["confirmedTaskVersion"],
                "confirmedExecutionEpoch": checked["confirmedExecutionEpoch"],
                "confirmedRuleVersion": checked["confirmedRuleVersion"],
                "confirmedAssignmentVersion": checked["confirmedAssignmentVersion"],
                "confirmedRoute": checked["confirmedRoute"],
                "confirmedConnectionId": checked["confirmedConnectionId"],
                "confirmationKind": checked["confirmationKind"],
                "confirmedAt": int(service.now()),
                "authority": READINESS_AUTHORITY,
            }
        )
        target_path = readiness_path(owner, vault, task, assignment_id)
        state = service._state(unit, owner, vault, task, meta)
        result = read_task_readiness(
            unit,
            owner,
            vault,
            task,
            state,
            definition_entry=row,
            overrides={target_path: ack},
        )
        unit.put(target_path, ack)
        return result

    return service.store.transact(write)


def delete_readiness(service, uid, vault, task, assignment_id):
    for ident in (vault, task, assignment_id):
        validate_schema("Identifier", ident)
    user_scope = service.user_vaults.read(uid, vault)

    def write(unit):
        from .task_center import definition_row

        owner, _, _, meta = service._owner_task(unit, uid, vault, task, user_scope=user_scope)
        require_visible(unit, owner, vault, task)
        target_path = readiness_path(owner, vault, task, assignment_id)
        state = service._state(unit, owner, vault, task, meta)
        row = definition_row(unit, owner, vault, task)
        result = read_task_readiness(
            unit,
            owner,
            vault,
            task,
            state,
            definition_entry=row,
            overrides={target_path: None},
        )
        unit.delete(target_path)
        return result

    return service.store.transact(write)
