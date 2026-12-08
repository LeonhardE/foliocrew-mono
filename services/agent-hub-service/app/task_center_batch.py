"""Single-pass batch task activation endpoint (`activate-batch`)."""

import copy

from folioview_shared.encrypted.batch_activation import (
    TASK_CENTER_BATCH_ACTIVATION_PROFILE,
    validate_batch_activation_request,
    validate_batch_activation_response,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts, signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.persistent_content import inspect_persistent_carrier
from folioview_shared.encrypted.provider_connections import PROVIDERS
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.task_center import (
    TASK_CENTER_PROFILE,
    plan_assignment,
    plan_task_rules,
)
from folioview_shared.identity import owner_key

from .byok_credentials import reconcile_all_server_sealed_keys
from .manual_intents import intent_path, manual_history, queue_path
from .persistent_agents import identity_path, snapshot
from .persistent_publications import authority_path, stored_authority
from .persistent_results import PersistentResultService
from .preparations import KINDS, source_versions_for_write
from .provider_connections import (
    api_key_path,
    remove_server_sealed_keys,
    route_pref_path,
    sealed_keys_path,
    slot_path,
    stored_slot,
    upsert_server_sealed_keys,
    webhook_path,
)
from .provider_dispatch import job_key, job_path, schedule_task
from .resource_consents import ResourceConsentService
from .store import document_path, private_resource_writer_fence_path
from .task_center import (
    assigned_row,
    assignment_path,
    definition_row,
    task_metadata,
    task_path,
)
from .task_center_readiness import read_task_readiness, readiness_path
from .task_detail import PROFILE as DETAIL_PROFILE
from .task_lifecycle import require_visible


def _collect_required_kinds_and_validate(service, owner, vault, task, checked, *, user_scope):
    has_task_publication = False
    kinds: set[str] = set()
    if checked["setRules"] is not None:
        _, rules_payload = _signed_parts(checked["setRules"]["command"])
        if rules_payload.get("action") != "set_rules":
            raise ContractError("malformed_request")
        if rules_payload.get("stableOperationId") != checked["setRules"]["operationId"]:
            raise ContractError("recipient_binding_mismatch")
    for removal in checked["removeAssignments"]:
        _, rm_payload = _signed_parts(removal["command"])
        if rm_payload.get("action") != "remove_assignment":
            raise ContractError("malformed_request")
        if rm_payload.get("stableOperationId") != removal["operationId"]:
            raise ContractError("recipient_binding_mismatch")
    for entry in checked["providers"]:
        provider = entry["provider"]
        conn = entry["connectionId"]
        if entry["resourceConsent"] is not None:
            _, rc_payload = _signed_parts(entry["resourceConsent"]["command"])
            if rc_payload.get("connectionId") != conn:
                raise ContractError("recipient_binding_mismatch")
            for selected in rc_payload.get("resources", ()):
                if type(selected) is dict and type(selected.get("ref")) is dict:
                    kind = selected["ref"].get("kind")
                    if type(kind) is str:
                        kinds.add(kind)
        if entry["setAssignment"] is not None:
            _, sa_payload = _signed_parts(entry["setAssignment"]["command"])
            if sa_payload.get("action") != "set_assignment":
                raise ContractError("malformed_request")
            if sa_payload.get("stableOperationId") != entry["setAssignment"]["operationId"]:
                raise ContractError("recipient_binding_mismatch")
            target = sa_payload.get("assignment")
            if type(target) is not dict or target.get("provider") != provider:
                raise ContractError("recipient_binding_mismatch")
        for pub in entry["publications"]:
            _, ctx = inspect_persistent_carrier(pub["carrier"])
            if ctx.get("connectionId") != conn:
                raise ContractError("recipient_binding_mismatch")
            if pub["kind"] == "task":
                if ctx.get("objectType") != "task" or ctx.get("taskId") != task:
                    raise ContractError("recipient_binding_mismatch")
                has_task_publication = True
            else:
                if ctx.get("objectType") != KINDS.get(ctx.get("ref", {}).get("kind")):
                    raise ContractError("recipient_binding_mismatch")
                kinds.add(ctx["ref"]["kind"])
    if has_task_publication:

        def read_bindings(unit):
            service._vault_registry(unit, owner, vault, user_scope)
            require_visible(unit, owner, vault, task)
            meta = task_metadata(unit, owner, vault, task)
            return {b["ref"]["kind"] for b in meta["resourceBindings"]}

        kinds.update(service.store.transact(read_bindings))
    return frozenset(kinds)


def _apply_batch_controls(service, uid, owner, vault, task, checked, *, effective_scope):
    """Apply set_rules, remove_assignment, and set_assignment in a single store transaction."""
    has_rules = checked["setRules"] is not None
    has_removals = bool(checked["removeAssignments"])
    has_assignments = any(entry["setAssignment"] is not None for entry in checked["providers"])
    if not has_rules and not has_removals and not has_assignments:
        return None, [], {}

    rule_item = checked["setRules"]
    removal_items = []
    for item in checked["removeAssignments"]:
        _, rm_payload = _signed_parts(item["command"])
        removal_items.append((item, rm_payload, signing_input_fingerprint(item["command"])))

    assign_items = []
    for entry in checked["providers"]:
        sa = entry["setAssignment"]
        if sa is None:
            continue
        _, sa_payload = _signed_parts(sa["command"])
        assign_items.append((entry, sa, sa_payload, signing_input_fingerprint(sa["command"])))

    rule_fp = None if rule_item is None else signing_input_fingerprint(rule_item["command"])
    all_ops = [
        *([] if rule_item is None else [rule_item["operationId"]]),
        *(item["operationId"] for item, _, _ in removal_items),
        *(sa["operationId"] for _, sa, _, _ in assign_items),
    ]
    agent_path = document_path("hub_agent_orchestrated_tasks", owner, vault, task)

    def write(unit):
        phase1_paths = [
            private_resource_writer_fence_path(owner),
            document_path("hub_task_indexes", owner, vault),
            agent_path,
            document_path("hub_center_lifecycle", owner, vault),
            task_path(owner, vault, task),
            document_path("hub_persistent_result_indexes", owner, vault),
            document_path("hub_oauth_owners", owner),
            authority_path(owner, vault, task),
            *(document_path("hub_center_operations", owner, vault, op_id) for op_id in all_ops),
            *(slot_path(owner, p) for p in PROVIDERS),
            *(api_key_path(owner, vault, p) for p in PROVIDERS),
            *(route_pref_path(owner, vault, p) for p in PROVIDERS),
            webhook_path(owner, vault, "claude"),
            *(job_path(owner, vault, task, job_key("scheduled", "", p)) for p in PROVIDERS),
        ]
        if effective_scope is None:
            phase1_paths.append(document_path("hub_vaults", owner))
        unit.get_many(list(dict.fromkeys(phase1_paths)))

        _, _, registry, meta = service._owner_task(
            unit, uid, vault, task, user_scope=effective_scope
        )
        current_row = definition_row(unit, owner, vault, task)

        phase2_paths = []
        if current_row is None:
            ahead = unit.get(authority_path(owner, vault, task))
            if type(ahead) is dict and isinstance(ahead.get("publicationId"), str):
                phase2_paths.append(
                    document_path(
                        "hub_persistent_publications", owner, vault, ahead["publicationId"]
                    )
                )
            head = unit.get(document_path("hub_persistent_result_indexes", owner, vault))
            if type(head) is dict and isinstance(head.get("pageId"), str):
                phase2_paths.append(
                    document_path("hub_persistent_result_pages", owner, vault, head["pageId"])
                )
        else:
            for aid in current_row["assignmentIds"]:
                phase2_paths.append(assignment_path(owner, vault, task, aid))
        for _, rm_payload, _ in removal_items:
            ident = rm_payload.get("assignmentId")
            if isinstance(ident, str):
                phase2_paths.append(assignment_path(owner, vault, task, ident))
        for _, _, sa_payload, _ in assign_items:
            ident = sa_payload.get("assignmentId")
            if isinstance(ident, str):
                phase2_paths.append(assignment_path(owner, vault, task, ident))
            target = sa_payload.get("assignment")
            target_provider = target.get("provider") if type(target) is dict else None
            if target_provider in PROVIDERS:
                slotrow = stored_slot(unit, owner, vault, target_provider)
                if slotrow is not None and slotrow["slot"]["currentCredential"] is not None:
                    cid = slotrow["slot"]["currentCredential"]["connectionId"]
                    phase2_paths.append(document_path("hub_oauth_connections", owner, cid))
                    phase2_paths.append(identity_path(owner, vault, cid))
        if phase2_paths:
            unit.get_many(list(dict.fromkeys(phase2_paths)))

        assignments_map = {}
        extra_conn_paths = []
        if current_row is not None:
            for aid in current_row["assignmentIds"]:
                arow = assigned_row(unit, owner, vault, task, aid)
                assignments_map[aid] = copy.deepcopy(arow)
                if arow is not None:
                    cid = arow["assignment"]["credential"]["connectionId"]
                    extra_conn_paths.append(document_path("hub_oauth_connections", owner, cid))
        if extra_conn_paths:
            unit.get_many(list(dict.fromkeys(extra_conn_paths)))

        # Read any legacy row/authority/agent_row before any writes occur.
        now = service.now()
        agent_row = unit.get(agent_path)
        agent_row_dirty = False
        row = copy.deepcopy(current_row)
        row_dirty = False
        queued_puts = []

        def check_cleanup():
            if row is not None and row.get("cleanup", {}).get("format") == 2:
                raise ContractError("version_conflict")

        def make_receipt(operation_id, fp, definition, assigned):
            return {
                "contractVersion": CONTRACT_VERSION,
                "profile": TASK_CENTER_PROFILE,
                "taskId": task,
                "operationId": operation_id,
                "fingerprint": fp,
                "definition": copy.deepcopy(definition),
                "assignment": copy.deepcopy(assigned),
                "requiresFreshDelivery": assigned is not None and assigned["status"] == "active",
                "nativeScheduleAttested": False,
            }

        rules_receipt = None
        if rule_item is not None:
            op_id = rule_item["operationId"]
            op_doc_path = document_path("hub_center_operations", owner, vault, op_id)
            old = unit.get(op_doc_path)
            if old is not None:
                if old.get("cancelled") or old["fingerprint"] != rule_fp or old["taskId"] != task:
                    raise ContractError("idempotency_conflict")
                rules_receipt = old["receipt"]
            else:
                check_cleanup()
                definition = plan_task_rules(
                    rule_item["command"],
                    registry=registry,
                    owner_subject=owner,
                    vault_id=vault,
                    task_id=task,
                    current_definition=None if row is None else row["definition"],
                    now=now,
                    task_version=meta["taskVersion"],
                    execution_epoch=meta["executionEpoch"],
                )
                if row is None:
                    old_authority = stored_authority(unit, owner, vault, task)
                    head = unit.get(document_path("hub_persistent_result_indexes", owner, vault))
                    legacy = None
                    if head is not None:
                        page = PersistentResultService._page(
                            service, unit, owner, vault, head["pageId"]
                        )
                        legacy = {"pageId": page["pageId"], "before": len(page["resultIds"])}
                    row = {
                        "definition": definition,
                        "control": rule_item["command"],
                        "assignmentIds": [],
                        "legacyHead": legacy,
                    }
                    if old_authority is not None:
                        queued_puts.append(
                            (
                                authority_path(
                                    owner, vault, task, old_authority["context"]["connectionId"]
                                ),
                                old_authority,
                            )
                        )
                    queued_puts.append((authority_path(owner, vault, task), {"taskCenter": True}))
                else:
                    row = {**row, "definition": definition, "control": rule_item["command"]}
                row_dirty = True
                rules_receipt = make_receipt(op_id, rule_fp, definition, None)
                queued_puts.append(
                    (
                        op_doc_path,
                        {"taskId": task, "fingerprint": rule_fp, "receipt": rules_receipt},
                    )
                )

        removed_receipts = []
        for item, rm_payload, rm_fp in removal_items:
            op_id = item["operationId"]
            op_doc_path = document_path("hub_center_operations", owner, vault, op_id)
            old = unit.get(op_doc_path)
            if old is not None:
                if old.get("cancelled") or old["fingerprint"] != rm_fp or old["taskId"] != task:
                    raise ContractError("idempotency_conflict")
                receipt = old["receipt"]
            else:
                if meta["status"] != "active":
                    raise ContractError("key_authorization_required")
                check_cleanup()
                definition = None if row is None else row["definition"]
                if (
                    definition is None
                    or definition["status"] != "active"
                    or (definition["taskVersion"], definition["executionEpoch"])
                    != (meta["taskVersion"], meta["executionEpoch"])
                ):
                    raise ContractError("version_conflict")
                ident = rm_payload.get("assignmentId")
                validate_schema("Identifier", ident)
                previous = assignments_map.get(ident)
                if previous is None and ident not in assignments_map:
                    previous = assigned_row(unit, owner, vault, task, ident)
                assigned = plan_assignment(
                    item["command"],
                    registry=registry,
                    owner_subject=owner,
                    vault_id=vault,
                    task_id=task,
                    current_definition=definition,
                    now=now,
                    current_assignment=None if previous is None else previous["assignment"],
                    current_slot=None,
                    current_identity=None,
                    remove=True,
                )
                ids = sorted(set([*row["assignmentIds"], assigned["assignmentId"]]))
                if len(ids) > 32:
                    raise ContractError("version_conflict")
                row = {**row, "assignmentIds": ids}
                row_dirty = True
                stored_assign = {"assignment": assigned, "control": item["command"]}
                assignments_map[assigned["assignmentId"]] = stored_assign
                queued_puts.append(
                    (assignment_path(owner, vault, task, assigned["assignmentId"]), stored_assign)
                )
                receipt = make_receipt(op_id, rm_fp, definition, assigned)
                queued_puts.append(
                    (op_doc_path, {"taskId": task, "fingerprint": rm_fp, "receipt": receipt})
                )
            removed_receipts.append(
                {
                    "operationId": op_id,
                    "assignmentId": receipt["assignment"]["assignmentId"],
                    "receipt": receipt,
                }
            )

        assignment_receipts = {}
        for entry, sa, sa_payload, sa_fp in assign_items:
            provider = entry["provider"]
            op_id = sa["operationId"]
            op_doc_path = document_path("hub_center_operations", owner, vault, op_id)
            old = unit.get(op_doc_path)
            if old is not None:
                if old.get("cancelled") or old["fingerprint"] != sa_fp or old["taskId"] != task:
                    raise ContractError("idempotency_conflict")
                assignment_receipts[provider] = old["receipt"]
                continue
            if meta["status"] != "active":
                raise ContractError("key_authorization_required")
            check_cleanup()
            definition = None if row is None else row["definition"]
            if (
                definition is None
                or definition["status"] != "active"
                or (definition["taskVersion"], definition["executionEpoch"])
                != (meta["taskVersion"], meta["executionEpoch"])
            ):
                raise ContractError("version_conflict")
            ident = sa_payload.get("assignmentId")
            validate_schema("Identifier", ident)
            previous = assignments_map.get(ident)
            if previous is None and ident not in assignments_map:
                previous = assigned_row(unit, owner, vault, task, ident)
            target = sa_payload.get("assignment")
            if type(target) is not dict or target.get("provider") not in PROVIDERS:
                raise ContractError("malformed_request")
            slotrow = stored_slot(unit, owner, vault, target["provider"])
            if slotrow is None or slotrow["slot"]["currentCredential"] is None:
                raise ContractError("key_authorization_required")
            slot = slotrow["slot"]
            connection = slot["currentCredential"]["connectionId"]
            _, _, _, _, identity = service.live(
                unit, uid, vault, connection, user_scope=effective_scope
            )
            assigned = plan_assignment(
                sa["command"],
                registry=registry,
                owner_subject=owner,
                vault_id=vault,
                task_id=task,
                current_definition=definition,
                now=now,
                current_assignment=None if previous is None else previous["assignment"],
                current_slot=slot,
                current_identity=identity,
                remove=False,
            )
            ids = sorted(set([*row["assignmentIds"], assigned["assignmentId"]]))
            if len(ids) > 32:
                raise ContractError("version_conflict")
            row = {**row, "assignmentIds": ids}
            row_dirty = True
            stored_assign = {"assignment": assigned, "control": sa["command"]}
            assignments_map[assigned["assignmentId"]] = stored_assign
            queued_puts.append(
                (assignment_path(owner, vault, task, assigned["assignmentId"]), stored_assign)
            )
            if agent_row is not None:
                pending = agent_row.get("pendingConsentAssignments") or {}
                prov = assigned["provider"]
                if prov in pending:
                    remaining = {k: v for k, v in pending.items() if k != prov}
                    agent_row = {
                        **agent_row,
                        "pendingConsentAssignments": remaining,
                        "updatedAt": now,
                    }
                    agent_row_dirty = True
            receipt = make_receipt(op_id, sa_fp, definition, assigned)
            queued_puts.append(
                (op_doc_path, {"taskId": task, "fingerprint": sa_fp, "receipt": receipt})
            )
            assignment_receipts[provider] = receipt

        if queued_puts or row_dirty or agent_row_dirty:
            active_map = {
                aid: rec["assignment"] for aid, rec in assignments_map.items() if rec is not None
            }
            schedule_task(
                unit,
                owner,
                vault,
                task,
                row["definition"],
                row["assignmentIds"],
                now,
                assignments_by_id=active_map,
            )
            if agent_row_dirty and agent_row is not None:
                unit.put(agent_path, agent_row)
            if row_dirty and row is not None:
                unit.put(task_path(owner, vault, task), row)
            for path, value in queued_puts:
                unit.put(path, value)

        return snapshot(rules_receipt), snapshot(removed_receipts), snapshot(assignment_receipts)

    return service.store.transact(write)


def activate_task_batch(
    service,
    uid,
    vault,
    task,
    request_payload,
    idempotency_key,
    *,
    provider_service=None,
):
    """Apply rules, removals, consents, assignments, publications, and sealed keys in one flow."""
    for value in (vault, task):
        validate_schema("Identifier", value)
    validate_schema("OperationIdentifier", idempotency_key)
    checked = validate_batch_activation_request(request_payload)
    owner = owner_key(uid)
    user_scope = service.user_vaults.read(uid, vault)
    required_kinds = _collect_required_kinds_and_validate(
        service, owner, vault, task, checked, user_scope=user_scope
    )
    needs_sources = bool(required_kinds) and any(
        entry["resourceConsent"] is not None or bool(entry["publications"])
        for entry in checked["providers"]
    )
    if needs_sources:
        prefetched_sources, verified_scope, used_task_write = source_versions_for_write(
            service.catalogue,
            uid,
            verified_scope=user_scope,
            required_kinds=required_kinds,
            skip_after_scope_read=("holdings" not in required_kinds),
        )
        effective_scope = (
            verified_scope if used_task_write and user_scope is not None else user_scope
        )
    else:
        prefetched_sources = {}
        effective_scope = user_scope

    consent_service = ResourceConsentService(
        service.store,
        catalogue=service.catalogue,
        clock=service.clock,
        user_vaults=service.user_vaults,
    )

    consent_receipts = {}
    for entry in checked["providers"]:
        provider = entry["provider"]
        conn = entry["connectionId"]
        if entry["resourceConsent"] is not None:
            rc = entry["resourceConsent"]
            consent_receipts[provider] = consent_service.command(
                uid,
                vault,
                conn,
                rc["command"],
                rc["operationId"],
                revoke=False,
                user_scope=effective_scope,
                prefetched_sources=prefetched_sources,
            )

    rules_receipt, removed_receipts, assignment_receipts = _apply_batch_controls(
        service,
        uid,
        owner,
        vault,
        task,
        checked,
        effective_scope=effective_scope,
    )

    reassigned_providers = {entry["provider"] for entry in checked["providers"]}
    for rm_item, rm_receipt_entry in zip(
        checked["removeAssignments"], removed_receipts, strict=True
    ):
        removed_provider = rm_receipt_entry["receipt"]["assignment"]["provider"]
        if rm_item["deleteServerSealedKeys"] and removed_provider not in reassigned_providers:
            if provider_service is not None:
                provider_service.delete_server_sealed_keys(
                    uid, vault, removed_provider, user_scope=effective_scope
                )
            else:
                remove_server_sealed_keys(
                    service.store,
                    now=service.now,
                    user_vaults=service.user_vaults,
                    uid=uid,
                    vault=vault,
                    provider=removed_provider,
                    user_scope=effective_scope,
                )

    provider_results = []
    for entry in checked["providers"]:
        provider = entry["provider"]
        conn = entry["connectionId"]
        publication_receipts = []
        for pub in entry["publications"]:
            pub_receipt = service.publish(
                uid,
                vault,
                conn,
                pub["carrier"],
                pub["operationId"],
                resolve_resource=pub["resolveResource"],
                user_scope=effective_scope,
                prefetched_sources=prefetched_sources,
            )
            publication_receipts.append(
                {
                    "operationId": pub["operationId"],
                    "kind": pub["kind"],
                    "receipt": pub_receipt,
                }
            )
        provider_results.append(
            {
                "entry": entry,
                "provider": provider,
                "connectionId": conn,
                "consentReceipt": consent_receipts.get(provider),
                "publicationReceipts": publication_receipts,
                "assignmentReceipt": assignment_receipts.get(provider),
            }
        )

    provider_receipts = []
    for item in provider_results:
        entry = item["entry"]
        provider = item["provider"]
        sealed_intent = entry["serverSealedAgentKeys"]
        sealed_status = "unchanged"
        if sealed_intent is not None:
            if sealed_intent["action"] == "upsert":
                if provider_service is not None:
                    provider_service.set_server_sealed_keys(
                        uid,
                        vault,
                        provider,
                        sealed_intent["envelope"],
                        server_wrapping_key=sealed_intent.get("serverWrappingKey"),
                        user_scope=effective_scope,
                    )
                else:
                    upsert_server_sealed_keys(
                        service.store,
                        now=service.now,
                        user_vaults=service.user_vaults,
                        uid=uid,
                        vault=vault,
                        provider=provider,
                        envelope=sealed_intent["envelope"],
                        server_wrapping_key=sealed_intent.get("serverWrappingKey"),
                        user_scope=effective_scope,
                    )
                sealed_status = "upserted"
            else:
                if provider_service is not None:
                    provider_service.delete_server_sealed_keys(
                        uid, vault, provider, user_scope=effective_scope
                    )
                else:
                    remove_server_sealed_keys(
                        service.store,
                        now=service.now,
                        user_vaults=service.user_vaults,
                        uid=uid,
                        vault=vault,
                        provider=provider,
                        user_scope=effective_scope,
                    )
                sealed_status = "deleted"
        provider_receipts.append(
            {
                "provider": provider,
                "connectionId": item["connectionId"],
                "consentReceipt": item["consentReceipt"],
                "publicationReceipts": item["publicationReceipts"],
                "assignmentReceipt": item["assignmentReceipt"],
                "serverSealedKeysStatus": sealed_status,
            }
        )

    upserted_providers = frozenset(
        item["provider"]
        for item in checked["providers"]
        if (item["serverSealedAgentKeys"] or {}).get("action") == "upsert"
    )

    def reconcile_and_read_detail(unit):
        base_paths = [
            private_resource_writer_fence_path(owner),
            document_path("hub_task_indexes", owner, vault),
            document_path("hub_agent_orchestrated_tasks", owner, vault, task),
            document_path("hub_agent_orchestrated_tasks", owner, vault),
            document_path("hub_center_lifecycle", owner, vault),
            task_path(owner, vault, task),
            authority_path(owner, vault, task),
            queue_path(owner, vault, task),
            *(sealed_keys_path(owner, vault, p) for p in PROVIDERS),
            *(slot_path(owner, p) for p in PROVIDERS),
            *(api_key_path(owner, vault, p) for p in PROVIDERS),
            *(route_pref_path(owner, vault, p) for p in PROVIDERS),
        ]
        if effective_scope is None:
            base_paths.append(document_path("hub_vaults", owner))
        unit.get_many(list(dict.fromkeys(base_paths)))

        row_owner, _, _, meta = service._owner_task(
            unit, uid, vault, task, user_scope=effective_scope
        )
        require_visible(unit, row_owner, vault, task)
        row = definition_row(unit, row_owner, vault, task)

        detail_paths = []
        queue_doc = unit.get(queue_path(row_owner, vault, task))
        if type(queue_doc) is dict and type(queue_doc.get("ids")) is list:
            for req_id in queue_doc["ids"]:
                if isinstance(req_id, str):
                    detail_paths.append(intent_path(row_owner, vault, task, req_id))
        aids = () if row is None else tuple(row.get("assignmentIds", ()))
        for aid in aids:
            detail_paths.append(assignment_path(row_owner, vault, task, aid))
            detail_paths.append(readiness_path(row_owner, vault, task, aid))
            detail_paths.append(document_path("hub_center_plans", row_owner, vault, task, aid))
        if detail_paths:
            unit.get_many(list(dict.fromkeys(detail_paths)))

        conn_paths = []
        for aid in aids:
            arow = assigned_row(unit, row_owner, vault, task, aid)
            if arow is not None:
                cid = arow["assignment"]["credential"]["connectionId"]
                conn_paths.append(document_path("hub_oauth_connections", row_owner, cid))
                conn_paths.append(identity_path(row_owner, vault, cid))
                conn_paths.append(authority_path(row_owner, vault, task, cid))
        if conn_paths:
            conn_rows = unit.get_many(list(dict.fromkeys(conn_paths)))
            pub_paths = []
            for p, val in conn_rows.items():
                if (
                    "/hub_persistent_task_authorities/" in p
                    and type(val) is dict
                    and isinstance(val.get("publicationId"), str)
                ):
                    pub_paths.append(
                        document_path(
                            "hub_persistent_publications", row_owner, vault, val["publicationId"]
                        )
                    )
            if pub_paths:
                unit.get_many(list(dict.fromkeys(pub_paths)))

        state = service._state(unit, row_owner, vault, task, meta)
        detail = {
            "contractVersion": CONTRACT_VERSION,
            "profile": DETAIL_PROFILE,
            "state": state,
            "manual": manual_history(unit, row_owner, vault, task, service.now),
            "readiness": read_task_readiness(
                unit, row_owner, vault, task, state, definition_entry=row
            ),
        }
        # Reconcile server-sealed keys after building detail from pre-fetched state.
        reconcile_all_server_sealed_keys(
            unit, row_owner, vault, exclude_providers=upserted_providers
        )
        return detail

    detail = service.store.transact(reconcile_and_read_detail)
    return validate_batch_activation_response(
        snapshot(
            {
                "contractVersion": CONTRACT_VERSION,
                "profile": TASK_CENTER_BATCH_ACTIVATION_PROFILE,
                "rulesReceipt": rules_receipt,
                "removedAssignmentReceipts": removed_receipts,
                "providerReceipts": provider_receipts,
                "detail": detail,
            }
        )
    )
