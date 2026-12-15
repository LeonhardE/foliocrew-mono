"""Owner trash review and resumable, request-driven retirement of expired copies."""

from bisect import bisect_right

from folioview_shared.encrypted.budgets import check_read_response
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.identity import owner_key

from .store import StoreUnavailable, document_path
from .task_center import _iso_utc, definition_row, task_path
from .task_center_results import TaskCenterResultService
from .task_erasure import PHASES, _advance_step, erased_key
from .task_lifecycle import lifecycle_index
from .tasks import _index, _response


class TaskLifecycleService(TaskCenterResultService):
    def command(self, uid, vault, task, signed, operation, *, user_scope=None):
        receipt = super().command(uid, vault, task, signed, operation, user_scope=user_scope)
        if (receipt.get("definition") or {}).get("status") == "purged":
            self.store.transact(
                lambda unit: maintain_task(unit, owner_key(uid), vault, task, self.now())
            )
        return receipt

    def trash(self, uid, vault, *, cursor=None):
        if cursor is not None:
            from folioview_shared.encrypted.schema import validate_schema

            validate_schema("Identifier", cursor)
        user_scope = self.user_vaults.read(uid, vault)

        def read(unit):
            owner = owner_key(uid)
            v, _ = self._vault_registry(unit, owner, vault, user_scope)
            index = _index(unit, owner, vault)
            items = []
            states = lifecycle_index(unit, owner, vault)["tasks"]
            ids = sorted(t for t, status in states.items() if status != "active")
            # A previous page may have been permanently erased in the meantime.
            start = 0 if cursor is None else bisect_right(ids, cursor)
            chosen = ids[start : start + 10]
            consumed = 0
            for task in chosen:
                status = states[task]
                if status == "active":
                    consumed += 1
                    continue
                row = definition_row(unit, owner, vault, task)
                d = row["definition"]
                cleanup = row.get("cleanup", {})
                expired = status == "purged" or self.now() >= d["purgeAfter"]
                owner_meta = index["tasks"].get(task)
                envelope = None
                orch_record = None
                if not expired:
                    if owner_meta is not None:
                        envelope = _response(unit, owner, v, task, owner_meta["taskVersion"])
                    else:
                        orch_row = unit.get(
                            document_path("hub_agent_orchestrated_tasks", owner, vault, task)
                        )
                        if orch_row is not None:
                            if (
                                orch_row.get("ownerSubject") != owner
                                or orch_row.get("vaultId") != vault
                            ):
                                raise StoreUnavailable
                            orch_record = {
                                "taskId": task,
                                "vaultId": vault,
                                "taskVersion": orch_row["taskVersion"],
                                "executionEpoch": orch_row["executionEpoch"],
                                "status": orch_row["status"],
                                "resourceBindings": orch_row.get("resourceBindings", []),
                                "envelopeFingerprint": signing_input_fingerprint(
                                    orch_row["carrier"]["proof"]
                                ),
                                "pendingConsentAssignments": (
                                    orch_row.get("pendingConsentAssignments") or {}
                                ),
                                "carrier": orch_row["carrier"],
                                "ownerTaskExists": False,
                                "createdAt": _iso_utc(orch_row["createdAt"]),
                                "updatedAt": _iso_utc(orch_row["updatedAt"]),
                            }
                item = {
                    "taskId": task,
                    "definition": d,
                    "canRestore": status == "trashed" and not expired,
                    "cleanupState": "review_required"
                    if cleanup.get("format") == 2
                    and cleanup.get("phase") == len(PHASES)
                    and cleanup.get("unresolved")
                    else "pending",
                    "envelope": envelope,
                }
                if orch_record is not None:
                    item["orchestratedTask"] = orch_record
                candidate_payload = {
                    "contractVersion": CONTRACT_VERSION,
                    "items": [*items, item],
                    "nextCursor": task,
                }
                try:
                    check_read_response(candidate_payload)
                except ContractError:
                    if items:
                        break
                    raise
                items.append(item)
                consumed += 1
            return {
                "contractVersion": CONTRACT_VERSION,
                "items": items,
                "nextCursor": chosen[consumed - 1] if start + consumed < len(ids) else None,
            }

        return self.store.transact(read)

    def maintenance(self, uid, vault, task):
        user_scope = self.user_vaults.read(uid, vault)

        def write(unit):
            from .vaults import identifier

            identifier(task)
            owner = owner_key(uid)
            self._vault_registry(unit, owner, vault, user_scope)
            return maintain_task(unit, owner, vault, task, self.now())

        return self.store.transact(write)


def maintain_task(unit, owner, vault, task, now):
    fence = unit.get(erased_key(owner, vault, task))
    if fence is not None:
        review = fence.get("reviewRequired", False)
        return {
            "contractVersion": CONTRACT_VERSION,
            "complete": not review,
            "reviewRequired": review,
            "phase": len(PHASES),
        }
    row = definition_row(unit, owner, vault, task)
    if row is None:
        raise ContractError("not_found")
    d = row["definition"]
    if d["status"] != "purged" and (d["status"] != "trashed" or now < d["purgeAfter"]):
        raise ContractError("version_conflict")
    prev = row.get("cleanup", {})
    initial_phase = prev.get("phase", 0) if prev.get("format") == 2 else 0
    state, did_work = _advance_step(unit, owner, vault, task, row)
    if initial_phase >= 1:
        # Coalesce consecutive empty table scans without skipping phase 0.
        for _ in range(5):
            phase = state["phase"]
            if (
                did_work
                or phase >= len(PHASES)
                or type(PHASES[phase]) is not tuple
                or state["after"] is not None
            ):
                break
            state, did_work = _advance_step(unit, owner, vault, task, {**row, "cleanup": state})
    done = state["phase"] == len(PHASES)
    if not done:
        unit.put(task_path(owner, vault, task), {**row, "cleanup": state})
    return {
        "contractVersion": CONTRACT_VERSION,
        "complete": done and not state["unresolved"],
        "reviewRequired": done and state["unresolved"],
        "phase": state["phase"],
    }
