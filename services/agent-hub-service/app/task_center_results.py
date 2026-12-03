"""Bounded, metadata-only task history over persistent result stores.

Enrollment captures a legacy page boundary. One query examines at most one old
page, so sparse legacy tasks remain pageable without unbounded scans or workers.
Old actors stay historical; no assignment or scheduler provenance is invented.
"""

from folioview_shared.encrypted.budgets import check_read_response
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import (
    b64url_decode,
    b64url_encode,
    canonical_json,
    strict_json_loads,
)
from folioview_shared.encrypted.local_report_import import (
    LOCAL_REPORT_IMPORT_PROFILE,
    LOCAL_REPORT_IMPORT_PROVIDER,
    LOCAL_REPORT_IMPORT_TRIGGER_KIND,
    inspect_local_report_import_carrier,
    validate_local_report_import_schema,
    verify_local_report_import_carrier,
)
from folioview_shared.encrypted.persistent_content import digest
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.task_center import TASK_CENTER_PROFILE, validate_task_center_schema
from folioview_shared.identity import owner_key

from .persistent_results import PAGE_SIZE, PersistentResultService, result_path, stored_result
from .store import StoreUnavailable, document_path, require_legacy_private_writer
from .task_center import TaskCenterOwnerService, definition_row, preparation_path, scheduled_base_id
from .tasks import _head, _index
from .vaults import _selection


def index_path(owner, vault, task):
    return document_path("hub_center_result_indexes", owner, vault, task)


def page_path(owner, vault, task, page):
    return document_path("hub_center_result_pages", owner, vault, task, page)


def local_import_path(owner, vault, result):
    return document_path("hub_local_report_imports", owner, vault, result)


def local_import_content_path(owner, vault, result):
    return document_path("hub_local_report_import_content", owner, vault, result)


def local_import_operation_path(owner, vault, task, operation):
    return document_path("hub_local_report_import_operations", owner, vault, task, operation)


def byok_result_path(owner, vault, result):
    return document_path("hub_byok_results", owner, vault, result)


def append_task_result(unit, owner, vault, task, result):
    path = index_path(owner, vault, task)
    head = unit.get(path)
    page = None if head is None else stored_page(unit, owner, vault, task, head["pageId"])
    if page is None or len(page["resultIds"]) == PAGE_SIZE:
        ident = "ctidx_" + digest([owner, vault, task, result])
        if unit.get(page_path(owner, vault, task, ident)) is not None:
            raise StoreUnavailable
        page = {
            "pageId": ident,
            "previous": None if head is None else head["pageId"],
            "resultIds": [],
        }
    if result in page["resultIds"]:
        raise StoreUnavailable
    page = {**page, "resultIds": [*page["resultIds"], result]}
    unit.put(page_path(owner, vault, task, page["pageId"]), page)
    unit.put(path, {"pageId": page["pageId"]})


def append_result(unit, binding, result):
    owner, vault, task = (binding[k] for k in ("ownerSubject", "vaultId", "taskId"))
    append_task_result(unit, owner, vault, task, result)


def stored_page(unit, owner, vault, task, ident):
    import re

    if type(ident) is not str or re.fullmatch(r"ctidx_[a-f0-9]{64}", ident) is None:
        raise ContractError("unsupported_query")
    page = unit.get(page_path(owner, vault, task, ident))
    if page is None:
        raise ContractError("not_found")
    if (
        set(page) != {"pageId", "previous", "resultIds"}
        or page["pageId"] != ident
        or type(page["resultIds"]) is not list
        or not 1 <= len(page["resultIds"]) <= PAGE_SIZE
        or len(set(page["resultIds"])) != len(page["resultIds"])
        or page["previous"] == ident
    ):
        raise StoreUnavailable
    return page


def validate_attribution(value, context):
    value = validate_task_center_schema("CenterRunBinding", value)
    if any(
        value[k] != context[k]
        for k in ("ownerSubject", "vaultId", "taskId", "runId", "manifestFingerprint")
    ):
        raise StoreUnavailable
    if value["credential"]["connectionId"] != context["connectionId"]:
        raise StoreUnavailable
    return value


def _scheduled_preparation_path(binding):
    if (
        binding is not None
        and binding["trigger"]["kind"] == "legacy_unknown"
        and scheduled_base_id(binding["trigger"]["baseTriggerId"])
    ):
        return preparation_path(
            binding["ownerSubject"],
            binding["vaultId"],
            binding["taskId"],
            binding["assignmentId"],
            binding["trigger"]["baseTriggerId"],
        )
    return None


def _result_trigger_kind(binding, result_id, preparation):
    if binding is None:
        return "legacy_unknown"
    kind = binding["trigger"]["kind"]
    if kind == "legacy_unknown" and preparation:
        occurrence = preparation.get("scheduledOccurrence")
        if (
            isinstance(occurrence, dict)
            and occurrence.get("baseTriggerId") == binding["trigger"]["baseTriggerId"]
            and type(occurrence.get("scheduledAt")) is int
            and type(preparation.get("createdAt")) is int
            and 0 <= occurrence["scheduledAt"] <= preparation["createdAt"]
            and preparation.get("triggerId") == binding["triggerId"]
            and preparation.get("runId") == binding["runId"]
            and preparation.get("resultId") == result_id
            and preparation.get("stage") == "result_received"
        ):
            return "scheduled"
    return kind


class _Batch:
    def __init__(self, rows):
        self.rows = rows

    def get(self, path):
        return self.rows[path]


def _history_page(items, following):
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": TASK_CENTER_PROFILE,
        "items": items,
        "nextCursor": following,
        "total": None,
        "historyScanPending": following is not None,
        "ordering": "new_assignments_then_legacy",
        "nativeScheduleAttested": False,
    }


def stored_local_import(unit, owner, vault, result):
    row = unit.get(local_import_path(owner, vault, result))
    if row is None:
        raise ContractError("not_found")
    try:
        if (
            type(row) is not dict
            or set(row)
            != {
                "ownerSubject",
                "vaultId",
                "taskId",
                "metadata",
                "context",
                "attribution",
                "fingerprint",
                "receipt",
            }
            or row["ownerSubject"] != owner
            or row["vaultId"] != vault
        ):
            raise StoreUnavailable
        validate_schema("Digest", row["fingerprint"])
        attrib = validate_local_report_import_schema(
            "LocalReportImportAttribution", row["attribution"]
        )
        if (
            attrib["ownerSubject"],
            attrib["vaultId"],
            attrib["taskId"],
            attrib["resultId"],
            attrib["envelopeFingerprint"],
        ) != (owner, vault, row["taskId"], result, row["fingerprint"]):
            raise StoreUnavailable
        meta = row["metadata"]
        if meta["resultId"] != result or meta["taskId"] != row["taskId"]:
            raise StoreUnavailable
    except (ContractError, KeyError, TypeError):
        raise StoreUnavailable from None
    return row


class TaskCenterResultService(TaskCenterOwnerService):
    def _resolve_owner_task(self, unit, uid, vault, task, *, user_scope):
        for value in (vault, task):
            validate_schema("Identifier", value)
        owner = owner_key(uid)
        v, registry = self._vault_registry(unit, owner, vault, user_scope)
        head = _head(unit, owner, vault, task, _index(unit, owner, vault))
        if head is not None:
            return owner, v, registry, head["metadata"]
        agent_task = unit.get(document_path("hub_agent_orchestrated_tasks", owner, vault, task))
        if agent_task is not None and agent_task.get("ownerSubject") == owner:
            return owner, v, registry, agent_task
        raise ContractError("not_found")

    def import_local_report(self, uid, vault, task, envelope, operation):
        for value in (vault, task):
            validate_schema("Identifier", value)
        validate_schema("OperationIdentifier", operation)
        carrier, pre_context = inspect_local_report_import_carrier(envelope)
        if pre_context["stableOperationId"] != operation:
            raise ContractError("recipient_binding_mismatch")
        fingerprint = signing_input_fingerprint(carrier["proof"])
        user_scope = self.user_vaults.read(uid, vault)

        def write(unit):
            owner = owner_key(uid)
            if user_scope is None:
                require_legacy_private_writer(unit, owner)
            else:
                user_scope.require_current(unit, self.now())
            _, v, registry, meta = self._resolve_owner_task(
                unit, uid, vault, task, user_scope=user_scope
            )
            op_path = local_import_operation_path(owner, vault, task, operation)
            old_op = unit.get(op_path)
            if old_op is not None:
                if old_op.get("taskId") != task or old_op.get("fingerprint") != fingerprint:
                    raise ContractError("idempotency_conflict")
                return old_op["receipt"]
            from .task_lifecycle import require_visible

            require_visible(unit, owner, vault, task)
            if meta.get("status") != "active":
                raise ContractError("version_conflict")
            now = self.now()
            _, recipients = _selection(registry, now)
            verified = verify_local_report_import_carrier(
                carrier,
                registry=registry,
                owner_subject=owner,
                vault_id=vault,
                task_id=task,
                task_version=meta["taskVersion"],
                execution_epoch=meta["executionEpoch"],
                recipient_key_ids=recipients,
                now=now,
                purpose="new_import",
            )
            result_id = verified.context["objectId"]
            if unit.get(local_import_path(owner, vault, result_id)) is not None:
                raise ContractError("idempotency_conflict")
            received_at = verified.context["issuedAt"]
            receipt = {
                "contractVersion": CONTRACT_VERSION,
                "profile": LOCAL_REPORT_IMPORT_PROFILE,
                "resultId": result_id,
                "taskId": task,
                "taskVersion": meta["taskVersion"],
                "executionEpoch": meta["executionEpoch"],
                "provider": LOCAL_REPORT_IMPORT_PROVIDER,
                "triggerKind": LOCAL_REPORT_IMPORT_TRIGGER_KIND,
                "stableOperationId": operation,
                "fingerprint": verified.fingerprint,
                "receivedAt": received_at,
            }
            metadata = {
                "resultId": result_id,
                "taskId": task,
                "runId": None,
                "connectionId": None,
                "provider": LOCAL_REPORT_IMPORT_PROVIDER,
                "triggerKind": LOCAL_REPORT_IMPORT_TRIGGER_KIND,
                "receivedAt": received_at,
                "stateVersion": 0,
                "read": False,
                "starred": False,
                "archived": False,
            }
            append_task_result(unit, owner, vault, task, result_id)
            unit.put(
                local_import_path(owner, vault, result_id),
                {
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "taskId": task,
                    "metadata": metadata,
                    "context": verified.context,
                    "attribution": verified.attribution,
                    "fingerprint": verified.fingerprint,
                    "receipt": receipt,
                },
            )
            unit.put(
                local_import_content_path(owner, vault, result_id),
                {
                    "ownerSubject": owner,
                    "carrierJson": canonical_json(verified.carrier).decode(),
                },
            )
            unit.put(
                op_path,
                {
                    "ownerSubject": owner,
                    "taskId": task,
                    "resultId": result_id,
                    "fingerprint": verified.fingerprint,
                    "receipt": receipt,
                },
            )
            return receipt

        return self.store.transact(write)

    def get_local_report_import(self, uid, vault, task, result_id):
        for value in (vault, task, result_id):
            validate_schema("Identifier", value)
        user_scope = self.user_vaults.read(uid, vault)

        def read(unit):
            owner, v, _, _ = self._resolve_owner_task(unit, uid, vault, task, user_scope=user_scope)
            from .task_lifecycle import require_visible

            require_visible(unit, owner, vault, task)
            row = stored_local_import(unit, owner, vault, result_id)
            if row["taskId"] != task:
                raise ContractError("not_found")
            blob = unit.get(local_import_content_path(owner, vault, result_id))
            if blob is None or "carrierJson" not in blob:
                raise StoreUnavailable
            carrier = strict_json_loads(blob["carrierJson"], max_bytes=524288)
            response = {
                "contractVersion": CONTRACT_VERSION,
                "profile": LOCAL_REPORT_IMPORT_PROFILE,
                "metadata": row["metadata"],
                "receipt": row["receipt"],
                "attribution": row["attribution"],
                "envelope": carrier,
                "rootJwk": v["rootJwk"],
                "registryHistory": v["registryHistory"],
            }
            check_read_response(response)
            return response

        return self.store.transact(read)

    def results(self, uid, vault, task, request):
        if type(request) is not dict or set(request) != {"limit", "cursor"}:
            raise ContractError("malformed_request")
        limit, cursor = request["limit"], request["cursor"]
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ContractError("malformed_request")
        selected = None
        if cursor is not None:
            if type(cursor) is not str or len(cursor) > 4096:
                raise ContractError("unsupported_query")
            try:
                selected = strict_json_loads(b64url_decode(cursor), max_bytes=3072)
                if set(selected) != {"scope", "phase", "page", "before"} or selected[
                    "phase"
                ] not in {"current", "legacy", "foreground"}:
                    raise ValueError
            except (ContractError, ValueError, TypeError):
                raise ContractError("unsupported_query") from None
        user_scope = self.user_vaults.read(uid, vault)

        def read(unit):
            owner, *_ = self._resolve_owner_task(unit, uid, vault, task, user_scope=user_scope)
            from .task_lifecycle import require_visible

            require_visible(unit, owner, vault, task)
            row = definition_row(unit, owner, vault, task)
            scope = digest([owner, vault, task])

            def encode(phase, page, before):
                return b64url_encode(
                    canonical_json({"scope": scope, "phase": phase, "page": page, "before": before})
                )

            if selected is not None and selected["scope"] != scope:
                raise ContractError("unsupported_query")
            legacy = None if row is None else row["legacyHead"]
            head = unit.get(index_path(owner, vault, task)) if selected is None else None
            if row is None and head is None and selected is None:
                raise ContractError("not_found")
            if selected is None:
                if head is not None:
                    phase, ident, before = "current", head["pageId"], None
                elif legacy is not None:
                    phase, ident, before = "legacy", legacy["pageId"], legacy["before"]
                else:
                    return _history_page([], None)
            else:
                phase, ident, before = (selected[k] for k in ("phase", "page", "before"))
            if phase == "foreground":
                # A previously issued terminal cursor must not read the retired inbox.
                if before is not None or (ident is not None and type(ident) is not str):
                    raise ContractError("unsupported_query")
                return _history_page([], None)
            page = (
                stored_page(unit, owner, vault, task, ident)
                if phase == "current"
                else PersistentResultService._page(self, unit, owner, vault, ident)
            )
            before = len(page["resultIds"]) if before is None else before
            if type(before) is not int or not 1 <= before <= len(page["resultIds"]):
                raise ContractError("unsupported_query")
            if (
                phase == "legacy"
                and legacy is not None
                and ident == legacy["pageId"]
                and before > legacy["before"]
            ):
                raise ContractError("unsupported_query")
            begin = max(0, before - limit)
            ids = [r for r in reversed(page["resultIds"][begin:before]) if r is not None]
            local_ids = [r for r in ids if r.startswith("lresult_")]
            byok_ids = [r for r in ids if r.startswith("bresult_")]
            persistent_ids = [r for r in ids if not r.startswith(("lresult_", "bresult_"))]
            batch = _Batch(
                unit.get_many(
                    [result_path(owner, vault, r) for r in persistent_ids]
                    + [local_import_path(owner, vault, r) for r in local_ids]
                    + [byok_result_path(owner, vault, r) for r in byok_ids]
                )
            )
            records = []
            local_records = {}
            byok_records = {}
            preparations = {}
            for ident in ids:
                if ident.startswith("lresult_"):
                    imported = stored_local_import(batch, owner, vault, ident)
                    if imported["taskId"] != task:
                        if phase == "current":
                            raise StoreUnavailable
                        continue
                    local_records[ident] = imported
                    continue
                if ident.startswith("bresult_"):
                    from .byok_executor import stored_byok_result

                    byok_row = stored_byok_result(batch, owner, vault, ident)
                    if byok_row["taskId"] != task:
                        if phase == "current":
                            raise StoreUnavailable
                        continue
                    byok_records[ident] = byok_row
                    continue
                result = stored_result(batch, owner, vault, ident)
                if result["metadata"]["taskId"] != task:
                    if phase == "current":
                        raise StoreUnavailable
                    continue
                records.append((ident, result))
                path = _scheduled_preparation_path(result.get("taskCenter"))
                if path is not None:
                    preparations[ident] = path
            verified_slots = (
                unit.get_many(tuple(dict.fromkeys(preparations.values()))) if preparations else {}
            )
            items = []
            by_persistent = dict(records)
            for ident in ids:
                if ident in local_records:
                    imported = local_records[ident]
                    items.append(
                        {
                            "kind": "local_import",
                            "metadata": imported["metadata"],
                            "actor": {
                                "provider": LOCAL_REPORT_IMPORT_PROVIDER,
                                "deviceSigningKeyId": imported["context"]["deviceSigningKeyId"],
                            },
                            "attribution": imported["attribution"],
                            "triggerKind": LOCAL_REPORT_IMPORT_TRIGGER_KIND,
                        }
                    )
                    continue
                if ident in byok_records:
                    byok_row = byok_records[ident]
                    bmeta = byok_row["metadata"]
                    items.append(
                        {
                            "kind": "byok",
                            "metadata": bmeta,
                            "actor": {
                                "provider": bmeta["provider"],
                                "executionRoute": bmeta["executionRoute"],
                                "modelId": bmeta["modelId"],
                            },
                            "attribution": byok_row["context"],
                            "triggerKind": bmeta["triggerKind"],
                        }
                    )
                    continue
                result = by_persistent.get(ident)
                if result is None:
                    continue
                meta, c = result["metadata"], result["context"]
                binding = result.get("taskCenter")
                items.append(
                    {
                        "kind": "persistent",
                        "metadata": meta,
                        "actor": {
                            "connectionId": c["connectionId"],
                            "agentId": c["agentId"],
                            "clientId": c["clientId"],
                        },
                        "attribution": binding,
                        "triggerKind": _result_trigger_kind(
                            binding,
                            meta["resultId"],
                            verified_slots.get(preparations.get(meta["resultId"])),
                        ),
                    }
                )
            if begin:
                following = encode(phase, page["pageId"], begin)
            elif page["previous"] is not None:
                following = encode(phase, page["previous"], None)
            elif phase == "current" and legacy is not None:
                following = encode("legacy", legacy["pageId"], legacy["before"])
            else:
                following = None
            return _history_page(items, following)

        return self.store.transact(read)
