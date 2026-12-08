"""Batch task activation, batched activation-context, and readiness checklist contracts.

Checklist readiness acknowledgments (`folioview.executor-readiness.v1`,
`authority="owner_checklist_ack"`) are purely Owner UX metadata and MUST remain
isolated from cryptographic `TaskAuthority` signatures and execution fences.
"""

from __future__ import annotations

import copy
import json
from functools import lru_cache
from importlib.resources import files

from jsonschema import Draft202012Validator

from .constants import MAX_CONTROL_BYTES
from .errors import ContractError
from .jsonutil import canonical_json
from .provider_connections import load_provider_connection_schema
from .schema import load_schema
from .sealed_agent_keys import load_sealed_agent_keys_schema
from .task_center import load_task_center_schema

TASK_CENTER_BATCH_ACTIVATION_PROFILE = "folioview.task-center-batch-activation.v1"
PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE = "folioview.persistent-activation-context-batch.v1"
EXECUTOR_READINESS_PROFILE = "folioview.executor-readiness.v1"
READINESS_CONFIRMATION_KINDS = frozenset({"external_schedule", "conversational_pickup"})
READINESS_AUTHORITY = "owner_checklist_ack"
READINESS_STALE_REASONS = (
    "task_version",
    "execution_epoch",
    "rule_version",
    "assignment_version",
    "route",
    "connection",
    "assignment_inactive",
)
MAX_BATCH_ACTIVATION_BYTES = 1_572_864

_SCHEMAS = frozenset(
    {
        "ActivationContextBatchRequest",
        "ActivationContextBatchItem",
        "ActivationContextBatchResponse",
        "BatchSignedCommand",
        "BatchRemoveAssignmentItem",
        "BatchPublicationItem",
        "BatchServerSealedKeysIntent",
        "BatchProviderActivationEntry",
        "TaskCenterBatchActivationRequest",
        "BatchRemovedAssignmentReceipt",
        "BatchPublicationReceipt",
        "BatchProviderActivationReceipt",
        "TaskCenterBatchActivationResponse",
        "ExecutorReadinessAckRequest",
        "ExecutorReadinessAck",
        "ExecutorReadinessEntry",
        "ExecutorReadinessState",
    }
)


@lru_cache(maxsize=1)
def _document() -> dict:
    document = json.loads(files(__package__).joinpath("batch_activation.json").read_text())
    merged: dict = {}
    sources = (
        load_schema("Identifier")["$defs"],
        load_provider_connection_schema("ProviderConnectionSlot")["$defs"],
        load_sealed_agent_keys_schema("ServerSealedAgentKeysEnvelope")["$defs"],
        load_task_center_schema("CenterSchedule")["$defs"],
        json.loads(files(__package__).joinpath("persistent_content.json").read_text())["$defs"],
    )
    for defs in sources:
        for name, definition in defs.items():
            if name in merged:
                if merged[name] != definition:
                    raise RuntimeError(f"Batch activation external schema collision: {name}")
            else:
                merged[name] = definition
    overlap = set(document["$defs"]) & set(merged)
    if overlap:
        raise RuntimeError(f"Batch activation schema collision: {sorted(overlap)}")
    document["$defs"] = {**merged, **document["$defs"]}
    Draft202012Validator.check_schema(document)
    return document


def load_batch_activation_schema(name: str) -> dict:
    """Return an independent Draft 2020-12 schema for a batch activation or readiness DTO."""
    if type(name) is not str or name not in _SCHEMAS:
        raise ContractError("malformed_request")
    document = copy.deepcopy(_document())
    document["$ref"] = "#/$defs/" + name
    return document


@lru_cache(maxsize=24)
def _validator(name: str) -> Draft202012Validator:
    return Draft202012Validator(load_batch_activation_schema(name))


def validate_batch_activation_schema(
    name: str, value: object, *, max_bytes: int = MAX_CONTROL_BYTES
) -> dict:
    """Validate a closed batch-activation or readiness schema within bounded canonical bytes."""
    try:
        if len(canonical_json(value)) > max_bytes:
            raise ContractError("payload_too_large")
        if next(_validator(name).iter_errors(value), None) is not None:
            raise ContractError("malformed_request")
        return copy.deepcopy(value)
    except ContractError:
        raise
    except (TypeError, ValueError, RecursionError):
        raise ContractError("malformed_request") from None


def _require_unique(values, *, code="malformed_request"):
    seen = set()
    for item in values:
        if item in seen:
            raise ContractError(code)
        seen.add(item)


def _require_valid_provider_route(provider: str, route: str) -> None:
    if route == "platform_trial" and provider != "gemini":
        raise ContractError("malformed_request")


def validate_activation_context_batch_request(value: object) -> dict:
    """Validate a 1..4 provider activation-contexts query request."""
    checked = validate_batch_activation_schema("ActivationContextBatchRequest", value)
    _require_unique(checked["providers"])
    return checked


def validate_activation_context_batch_response(value: object) -> dict:
    """Validate a 1..4 provider activation-contexts query response."""
    checked = validate_batch_activation_schema(
        "ActivationContextBatchResponse", value, max_bytes=MAX_BATCH_ACTIVATION_BYTES
    )
    _require_unique(item["provider"] for item in checked["items"])
    return checked


def validate_batch_activation_request(value: object) -> dict:
    """Validate a multi-provider batch task-activation request."""
    checked = validate_batch_activation_schema(
        "TaskCenterBatchActivationRequest", value, max_bytes=MAX_BATCH_ACTIVATION_BYTES
    )
    if (
        checked["setRules"] is None
        and not checked["removeAssignments"]
        and not checked["providers"]
    ):
        raise ContractError("malformed_request")
    _require_unique(entry["provider"] for entry in checked["providers"])
    operation_ids = []
    if checked["setRules"] is not None:
        operation_ids.append(checked["setRules"]["operationId"])
    for item in checked["removeAssignments"]:
        operation_ids.append(item["operationId"])
    for entry in checked["providers"]:
        if entry["resourceConsent"] is not None:
            operation_ids.append(entry["resourceConsent"]["operationId"])
        for pub in entry["publications"]:
            operation_ids.append(pub["operationId"])
        if entry["setAssignment"] is not None:
            operation_ids.append(entry["setAssignment"]["operationId"])
    _require_unique(operation_ids)
    return checked


def validate_batch_activation_response(value: object) -> dict:
    """Validate a multi-provider batch task-activation response."""
    checked = validate_batch_activation_schema(
        "TaskCenterBatchActivationResponse", value, max_bytes=MAX_BATCH_ACTIVATION_BYTES
    )
    _require_unique(entry["provider"] for entry in checked["providerReceipts"])
    return checked


def validate_executor_readiness_ack_request(value: object) -> dict:
    """Validate an Owner checklist confirmation payload before storing an ack."""
    checked = validate_batch_activation_schema("ExecutorReadinessAckRequest", value)
    _require_valid_provider_route(checked["provider"], checked["confirmedRoute"])
    return checked


def validate_executor_readiness_ack(value: object) -> dict:
    """Validate a stored version-bound Owner readiness acknowledgment record."""
    checked = validate_batch_activation_schema("ExecutorReadinessAck", value)
    _require_valid_provider_route(checked["provider"], checked["confirmedRoute"])
    if checked["authority"] != READINESS_AUTHORITY:
        raise ContractError("malformed_request")
    return checked


def validate_executor_readiness_state(value: object) -> dict:
    """Validate the per-task Owner checklist readiness state DTO."""
    checked = validate_batch_activation_schema(
        "ExecutorReadinessState", value, max_bytes=MAX_BATCH_ACTIVATION_BYTES
    )
    _require_unique(entry["ack"]["assignmentId"] for entry in checked["items"])
    for entry in checked["items"]:
        ack = entry["ack"]
        if ack["taskId"] != checked["taskId"]:
            raise ContractError("recipient_binding_mismatch")
        _require_valid_provider_route(ack["provider"], ack["confirmedRoute"])
    return checked


def evaluate_executor_readiness_ack(ack: object, current_assignment: object) -> dict:
    """Compute whether a stored checklist ack is still valid for the live assignment."""
    checked = validate_executor_readiness_ack(ack)
    if current_assignment is None or current_assignment.get("status") != "active":
        return {"stale": True, "staleReasons": ["assignment_inactive"]}
    if (
        current_assignment.get("assignmentId") != checked["assignmentId"]
        or current_assignment.get("provider") != checked["provider"]
    ):
        raise ContractError("recipient_binding_mismatch")
    reasons: list[str] = []
    if current_assignment.get("taskVersion") != checked["confirmedTaskVersion"]:
        reasons.append("task_version")
    if current_assignment.get("executionEpoch") != checked["confirmedExecutionEpoch"]:
        reasons.append("execution_epoch")
    if current_assignment.get("ruleVersion") != checked["confirmedRuleVersion"]:
        reasons.append("rule_version")
    if current_assignment.get("assignmentVersion") != checked["confirmedAssignmentVersion"]:
        reasons.append("assignment_version")
    live_route = current_assignment.get("executionRoute")
    if (live_route if live_route is not None else "mcp") != checked["confirmedRoute"]:
        reasons.append("route")
    credential = current_assignment.get("credential")
    if not isinstance(credential, dict) or (
        credential.get("connectionId") != checked["confirmedConnectionId"]
    ):
        reasons.append("connection")
    return {"stale": bool(reasons), "staleReasons": reasons}
