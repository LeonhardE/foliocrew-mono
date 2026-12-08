"""Single-pass batch task activation endpoint (`activate-batch`)."""

from folioview_shared.encrypted.batch_activation import (
    TASK_CENTER_BATCH_ACTIVATION_PROFILE,
    validate_batch_activation_request,
    validate_batch_activation_response,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.persistent_content import inspect_persistent_carrier
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.identity import owner_key

from .manual_intents import manual_history
from .persistent_agents import snapshot
from .preparations import KINDS, source_versions_for_write
from .provider_connections import remove_server_sealed_keys, upsert_server_sealed_keys
from .resource_consents import ResourceConsentService
from .task_center import task_metadata
from .task_center_readiness import read_task_readiness
from .task_detail import PROFILE as DETAIL_PROFILE
from .task_lifecycle import require_visible


def _collect_required_kinds_and_validate(service, owner, vault, task, checked, *, user_scope):
    has_task_publication = False
    kinds: set[str] = set()
    if checked["setRules"] is not None:
        _, rules_payload = _signed_parts(checked["setRules"]["command"])
        if rules_payload.get("action") != "set_rules":
            raise ContractError("malformed_request")
    for removal in checked["removeAssignments"]:
        _, rm_payload = _signed_parts(removal["command"])
        if rm_payload.get("action") != "remove_assignment":
            raise ContractError("malformed_request")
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

    rules_receipt = None
    if checked["setRules"] is not None:
        item = checked["setRules"]
        rules_receipt = service.command(
            uid, vault, task, item["command"], item["operationId"], user_scope=effective_scope
        )

    removed_receipts = []
    reassigned_providers = {entry["provider"] for entry in checked["providers"]}
    for item in checked["removeAssignments"]:
        receipt = service.command(
            uid, vault, task, item["command"], item["operationId"], user_scope=effective_scope
        )
        removed_receipts.append(
            {
                "operationId": item["operationId"],
                "assignmentId": receipt["assignment"]["assignmentId"],
                "receipt": receipt,
            }
        )
        removed_provider = receipt["assignment"]["provider"]
        if item["deleteServerSealedKeys"] and removed_provider not in reassigned_providers:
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
        consent_receipt = None
        if entry["resourceConsent"] is not None:
            rc = entry["resourceConsent"]
            consent_receipt = consent_service.command(
                uid,
                vault,
                conn,
                rc["command"],
                rc["operationId"],
                revoke=False,
                user_scope=effective_scope,
                prefetched_sources=prefetched_sources,
            )
        assignment_receipt = None
        if entry["setAssignment"] is not None:
            sa = entry["setAssignment"]
            assignment_receipt = service.command(
                uid,
                vault,
                task,
                sa["command"],
                sa["operationId"],
                user_scope=effective_scope,
            )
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
                "consentReceipt": consent_receipt,
                "publicationReceipts": publication_receipts,
                "assignmentReceipt": assignment_receipt,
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

    def read_fresh_detail(unit):
        from .task_center import definition_row

        row_owner, _, _, meta = service._owner_task(
            unit, uid, vault, task, user_scope=effective_scope
        )
        require_visible(unit, row_owner, vault, task)
        state = service._state(unit, row_owner, vault, task, meta)
        row = definition_row(unit, row_owner, vault, task)
        return {
            "contractVersion": CONTRACT_VERSION,
            "profile": DETAIL_PROFILE,
            "state": state,
            "manual": manual_history(unit, row_owner, vault, task, service.now),
            "readiness": read_task_readiness(
                unit, row_owner, vault, task, state, definition_entry=row
            ),
        }

    detail = service.store.transact(read_fresh_detail)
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
