"""MCP v4 compact 8-tool execution loop and bidirectional orchestration service."""

from __future__ import annotations

import hashlib
import json
import os
from contextlib import contextmanager
from datetime import datetime, timedelta
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from jwcrypto import jwe

from folioview_shared.encrypted.constants import (
    CONTRACT_VERSION,
    MAX_CARRIER_BYTES,
    MAX_CONTEXT_BYTES,
    PRIVATE_BYTE_LIMITS,
)
from folioview_shared.encrypted.crypto import (
    _private_key,
    _public_key,
    _signed_parts,
    sign_jws,
    verify_jws,
)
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
from folioview_shared.encrypted.private import _task as validate_task_plaintext
from folioview_shared.encrypted.reference_history_v2 import snapshot_registry_history
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.sealed_agent_keys import unseal_token_agent_keys
from folioview_shared.encrypted.task_center import (
    TASK_CENTER_PROFILE,
    TrustedScheduleSource,
    assignment_id,
    assignment_trigger_id,
    bind_task_run,
    missing_orchestration_consents,
    require_assignment_current,
    scheduled_occurrence,
    verify_agent_orchestration_control,
)

from . import gemini_trial_executor, provider_dispatch, work_events
from .agent_rollout import admitted_users_enabled, owner_allowed
from .manual_intents import (
    MAX_PENDING,
    _active,
    _intent,
    _queue,
    _summary,
    fence_manuals,
    intent_path,
    queue_path,
)
from .oauth_config import PROVIDERS
from .permissions import has_owner_unlimited_gemini_quota
from .persistent_agents import require_managed_credential, snapshot, stored_identity
from .persistent_execution import PersistentExecutionService, run_path, stored_run
from .persistent_plans import observe_execution
from .persistent_publications import (
    authority_path,
    source_path,
    stored_authority,
    stored_publication,
)
from .persistent_results import PersistentResultService, result_id, result_path, stored_result
from .preparations import source_versions
from .provider_connections import (
    ProviderConnectionService,
    api_key_path,
    require_provider_current,
    route_pref_path,
    sealed_keys_path,
    stored_slot,
    webhook_path,
)
from .resource_consents import stored_consent
from .store import document_path, private_resource_writer_fence_path, require_legacy_private_writer
from .task_center import (
    assigned_row,
    center_reference,
    definition_row,
    enrolled,
    matching_scheduled_occurrence,
    preparation_path,
    scheduled_base_id,
    trigger_path,
)
from .task_center_results import append_task_result
from .task_lifecycle import lifecycle_index, lifecycle_path, require_visible
from .tasks import _head, _index
from .vaults import _current, _selection

ORCH_JWE_HEADER = {
    "alg": "ECDH-ES+A256KW",
    "enc": "A256GCM",
    "typ": "fv-mcp-v4-task+jwe",
    "cty": "application/json",
}
_JWE_ALGS = ["ECDH-ES+A256KW", "A256GCM"]
_TRIGGER_TASK_WINDOW = 600
_TRIGGER_TASK_LIMIT = 6
_TRIGGER_OWNER_WINDOW = 3600
_TRIGGER_OWNER_LIMIT = 20
_TRASH_SECONDS = 30 * 24 * 60 * 60
_MANUAL_INTENT_SECONDS = 600
_RUN_WINDOW_SECONDS = 7200
_PICKUP_PHRASES = {
    "en": "Run my due Foliocrew tasks",
    "zh": "运行我的 Foliocrew 待办",
    "zh-Hant": "執行我的 Foliocrew 待辦",
}


def orchestrated_index_path(owner: str, vault: str) -> str:
    return document_path("hub_agent_orchestrated_tasks", owner, vault)


def orchestrated_task_path(owner: str, vault: str, task_id: str) -> str:
    return document_path("hub_agent_orchestrated_tasks", owner, vault, task_id)


def orchestration_limit_path(owner: str, scope: str, target: str) -> str:
    return document_path("hub_mcp_v4_orchestration_limits", owner, scope, target)


def _digest(value: object) -> str:
    return hashlib.sha256(canonical_json(value)).hexdigest()


def _op_id(prefix: str, seed: object) -> str:
    return f"{prefix}_{_digest(seed)[:40]}"


def _owner_ui_origin(consent_url: str) -> str:
    owner_url = os.getenv("HUB_AGENT_OWNER_URL", "").strip()
    parsed = urlsplit(owner_url or consent_url)
    return f"{parsed.scheme}://{parsed.netloc}"


def _wipe_jwk(jwk_dict: object) -> None:
    if isinstance(jwk_dict, dict):
        for k in list(jwk_dict):
            jwk_dict[k] = ""
        jwk_dict.clear()


@contextmanager
def _ephemeral_agent_keys(
    unit,
    principal,
    *,
    expected_signing_kid: str | None = None,
    expected_encryption_kid: str | None = None,
):
    """Unseal tokenSealedAgentKeys transiently in request RAM and wipe private JWKs on exit."""
    sk_row = unit.get(
        sealed_keys_path(principal.owner_subject, principal.vault_id, principal.provider)
    )
    if (
        not isinstance(sk_row, dict)
        or sk_row.get("credentialFingerprint") != principal.credential_fingerprint
        or sk_row.get("tokenSealedAgentKeys") is None
    ):
        raise ContractError("key_authorization_required")
    unsealed = None
    try:
        unsealed = unseal_token_agent_keys(
            sk_row["tokenSealedAgentKeys"],
            wrapping_key=principal.token_key,
            owner_subject=principal.owner_subject,
            vault_id=principal.vault_id,
            connection_id=principal.connection_id,
            credential_fingerprint=principal.credential_fingerprint,
        )
        if (
            expected_signing_kid is not None
            and unsealed["agentSigningKeyId"] != expected_signing_kid
        ) or (
            expected_encryption_kid is not None
            and unsealed["agentEncryptionKeyId"] != expected_encryption_kid
        ):
            raise ContractError("key_authorization_required")
        yield unsealed
    finally:
        if isinstance(unsealed, dict):
            _wipe_jwk(unsealed.get("agentSigningPrivateJwk"))
            _wipe_jwk(unsealed.get("agentEncryptionPrivateJwk"))
            unsealed.clear()


def _seal_orchestrated_task_carrier(
    task_payload: dict,
    recipient_public_keys: dict[str, dict],
    *,
    context: dict,
    signing_jwk: dict,
    signing_kid: str,
) -> dict:
    message = jwe.JWE(
        canonical_json(task_payload),
        protected=canonical_json(ORCH_JWE_HEADER).decode(),
        aad=canonical_json(context),
        algs=_JWE_ALGS,
    )
    for kid in sorted(recipient_public_keys):
        message.add_recipient(_public_key(recipient_public_keys[kid]), header={"kid": kid})
    encrypted = strict_json_loads(message.serialize(compact=False), max_bytes=MAX_CARRIER_BYTES)
    if "recipients" not in encrypted:
        encrypted["recipients"] = [
            {"header": encrypted.pop("header"), "encrypted_key": encrypted.pop("encrypted_key")}
        ]
    proof = sign_jws(
        {
            "contractVersion": CONTRACT_VERSION,
            "profile": TASK_CENTER_PROFILE,
            "artifactType": "agent_orchestrated_task",
            "context": context,
            "ciphertextDigest": _digest(encrypted),
        },
        _private_key(signing_jwk),
        typ="fv-control+jws",
    )
    return {"proof": proof, "jwe": encrypted, "context": context}


def _open_orchestrated_task_carrier(
    stored_row: dict,
    *,
    registry,
    encryption_kid: str,
    encryption_jwk: dict,
    now: int,
) -> dict:
    carrier = stored_row["carrier"]
    context = carrier["context"]
    header, _ = _signed_parts(carrier["proof"], max_bytes=MAX_CONTEXT_BYTES * 2)
    cert = registry.cert(
        header.get("kid", ""),
        role="agent_sig",
        connection_id=context.get("callerConnectionId"),
        now=context["issuedAt"],
    )
    if "task_orchestrate" not in cert["capabilities"]:
        raise ContractError("key_authorization_required")
    payload = verify_jws(
        carrier["proof"], cert["publicJwk"], typ="fv-control+jws", expected_kid=cert["keyId"]
    )
    if payload.get("ciphertextDigest") != _digest(carrier["jwe"]):
        raise ContractError("recipient_binding_mismatch")
    if encryption_kid not in {r["header"]["kid"] for r in carrier["jwe"]["recipients"]}:
        raise ContractError("insufficient_scope")
    try:
        msg = jwe.JWE(algs=_JWE_ALGS)
        msg.deserialize(json.dumps(carrier["jwe"]))
        msg.decrypt(_private_key(encryption_jwk))
        return strict_json_loads(msg.payload, max_bytes=PRIVATE_BYTE_LIMITS["task"])
    except Exception:
        raise ContractError("decryption_failed") from None


def _default_output_spec(language: str = "en") -> dict:
    return {
        "label": "standard",
        "sections": [{"sectionId": "overview", "title": "Overview", "instructions": ""}],
        "language": "zh" if language in {"zh", "zh-Hant"} else "en",
        "verbosity": "standard",
    }


def _verify_assignment_consent(
    unit,
    *,
    defn: dict,
    assignment: dict,
    slot: dict,
    bindings: list,
    owner: str,
    vault: str,
    cid: str,
    ident_row: dict,
    registry,
    now: int,
) -> None:
    require_assignment_current(
        defn, assignment, slot, authority_fingerprint=assignment["authorityFingerprint"]
    )
    consent_row = stored_consent(unit, owner, vault, cid)
    if missing_orchestration_consents(
        bindings,
        target_consent=None if consent_row is None else consent_row["consent"],
        target_identity=ident_row["identity"],
        registry=registry,
        now=now,
    ):
        raise ContractError("insufficient_scope")


def _split_markdown_sections(markdown: str) -> list[dict]:
    if not isinstance(markdown, str) or not markdown.strip():
        raise ContractError("malformed_request")
    chunk_limit = 16000
    sections = []
    remaining = markdown
    idx = 1
    while remaining:
        sections.append({"sectionId": f"section_{idx}", "markdown": remaining[:chunk_limit]})
        remaining = remaining[chunk_limit:]
        idx += 1
        if len(sections) > 8:
            raise ContractError("payload_too_large")
    return sections


def _build_orchestration_control(
    *,
    registry,
    owner: str,
    vault: str,
    task_id: str,
    caller_connection_id: str,
    caller_agent_id: str,
    signing_kid: str,
    signing_jwk: dict,
    action: str,
    expected_definition_version: int,
    task_version: int,
    execution_epoch: int,
    now: int,
    schedule: dict | None = None,
    assignment: dict | None = None,
    assignment_id_val: str | None = None,
    expected_assignment_version: int | None = None,
    resource_bindings: list | None = None,
    intent: dict | None = None,
    operation_id: str | None = None,
) -> dict:
    op_id = operation_id or _op_id(
        "m4ctrl",
        [
            owner,
            vault,
            task_id,
            action,
            expected_definition_version,
            expected_assignment_version,
            now,
        ],
    )
    payload = {
        "contractVersion": CONTRACT_VERSION,
        "profile": TASK_CENTER_PROFILE,
        "ownerSubject": owner,
        "vaultId": vault,
        "taskId": task_id,
        "artifactType": "task_center_agent_orchestration",
        "rootKeyId": registry.root_key_id,
        "connectionId": caller_connection_id,
        "agentId": caller_agent_id,
        "agentSigningKeyId": signing_kid,
        "stableOperationId": op_id,
        "action": action,
        "taskVersion": task_version,
        "executionEpoch": execution_epoch,
        "expectedDefinitionVersion": expected_definition_version,
        "registrySequence": registry.registry_sequence,
        "checkpointDigest": registry.checkpoint_digest,
        "keyEpoch": registry.key_epoch,
        "issuedAt": now,
        "schedule": schedule,
        "assignment": assignment,
        "assignmentId": assignment_id_val,
        "expectedAssignmentVersion": expected_assignment_version,
        "resourceBindings": resource_bindings,
        "intent": intent,
    }
    return sign_jws(payload, _private_key(signing_jwk), typ="fv-control+jws")


def _workspace_resources(vault_row: dict) -> list[dict]:
    """Normalize legacy hub_vaults and transferred User-authority source entries."""
    resources = []
    for entry in vault_row.get("sources", []):
        if "binding" in entry:
            if entry.get("state") != "active":
                continue
            binding = entry["binding"]
            ref = binding["ref"]
            epoch = binding.get("sourceEpoch", 1)
        else:
            ref = entry["resourceRef"]
            epoch = entry.get("sourceEpoch", 1)
        resources.append({"ref": ref, "kind": ref["kind"], "sourceEpoch": epoch})
    return resources


class McpV4Service:
    """Domain backend for the 8 compact /mcp/v4 execution and orchestration tools."""

    def __init__(self, oauth, *, catalogue_factory=None):
        self.oauth = oauth
        self.store = oauth.store
        self.clock = oauth.clock
        self.user_vaults = oauth.user_vaults
        self._catalogue_factory = catalogue_factory

    def now(self) -> int:
        return self.oauth.now()

    def _catalogue(self):
        if self._catalogue_factory is not None:
            return self._catalogue_factory()
        from .catalogue import CatalogueService, get_sources
        from .vaults import VaultService

        return CatalogueService(
            VaultService(self.store, clock=self.clock),
            get_sources(),
            user_vaults=self.user_vaults,
        )

    def _provider_service(self) -> ProviderConnectionService:
        return ProviderConnectionService(
            self.store,
            audience=self.oauth.config.audience,
            client_ids=[c.client_id for c in self.oauth.config.base.clients],
            clock=self.clock,
            user_vaults=self.user_vaults,
        )

    def _exec_service(self, catalogue) -> PersistentExecutionService:
        return PersistentExecutionService(
            self.store,
            catalogue,
            audience=self.oauth.config.audience,
            client_ids=[c.client_id for c in self.oauth.config.base.clients],
            managed_only=True,
            clock=self.clock,
            user_vaults=self.user_vaults,
        )

    def _result_service(self, catalogue) -> PersistentResultService:
        return PersistentResultService(
            self.store,
            catalogue,
            audience=self.oauth.config.audience,
            client_ids=[c.client_id for c in self.oauth.config.base.clients],
            managed_only=True,
            clock=self.clock,
            user_vaults=self.user_vaults,
        )

    def _context_and_registry(self, unit, principal, *, write: bool = False):
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id
        now = self.now()
        user_scope = self.user_vaults.read(principal.owner_uid, vault)
        if user_scope is None:
            if write:
                require_legacy_private_writer(unit, owner)
            elif (
                owner == self.user_vaults.owner
                and unit.get(private_resource_writer_fence_path(owner)) is not None
            ):
                raise ContractError("source_unavailable")
            vault_row, registry = _current(unit, owner, now, vault)
        else:
            user_scope.require_current(unit, now)
            vault_row = user_scope.authority
            registry = user_scope.cursor.registry
        conn = unit.get(document_path("hub_oauth_connections", owner, cid))
        if (
            conn is None
            or conn.get("status") != "active"
            or conn.get("transportStatus") != "active"
            or conn.get("vaultId") != vault
            or not (
                owner_allowed(owner)
                or (admitted_users_enabled() and owner_allowed(owner, connection=conn))
            )
        ):
            raise ContractError("key_authorization_required")
        ident_row = stored_identity(unit, owner, vault, cid)
        if ident_row is None or "credentialLease" not in ident_row:
            raise ContractError("key_authorization_required")
        require_managed_credential(ident_row, now=now, connection=conn)
        require_provider_current(unit, owner, vault, cid, conn, ident_row, now)
        return now, user_scope, vault_row, registry, conn, ident_row

    def _require_orchestrate(self, registry, ident_row, cid: str, now: int) -> dict:
        cert = registry.cert(
            ident_row["identity"]["agentSigningKeyId"],
            role="agent_sig",
            connection_id=cid,
            now=now,
        )
        if "task_orchestrate" not in cert["capabilities"]:
            raise ContractError("insufficient_scope")
        return cert

    def _task_meta(self, unit, owner: str, vault: str, task_id: str) -> tuple[dict, dict | None]:
        owner_head = _head(unit, owner, vault, task_id, _index(unit, owner, vault))
        agent_row = unit.get(orchestrated_task_path(owner, vault, task_id))
        if owner_head is not None:
            return owner_head["metadata"], None
        if agent_row is not None and agent_row.get("ownerSubject") == owner:
            return agent_row, agent_row
        raise ContractError("not_found")

    def _all_task_ids(self, unit, owner: str, vault: str) -> list[str]:
        owner_ids = list(_index(unit, owner, vault)["tasks"])
        orch_idx = unit.get(orchestrated_index_path(owner, vault))
        orch_ids = [] if orch_idx is None else list(orch_idx.get("taskIds", []))
        return list(dict.fromkeys([*owner_ids, *orch_ids]))

    # ------------------------------------------------------------------
    # Execution Loop Tools (1-4)
    # ------------------------------------------------------------------

    def list_due_runs(self, token: str) -> dict:
        principal = self.oauth.authenticate(token)
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id

        def read(unit):
            now, _, _, _, _, _ = self._context_and_registry(unit, principal)
            states = lifecycle_index(unit, owner, vault)["tasks"]
            slot_row = stored_slot(unit, owner, vault, principal.provider)
            due_runs = []
            blocked_consent = []
            slot_id = None if slot_row is None else slot_row["slot"]["slotId"]
            for tid in self._all_task_ids(unit, owner, vault):
                if states.get(tid, "active") != "active":
                    continue
                def_row = definition_row(unit, owner, vault, tid)
                if def_row is None or def_row["definition"]["status"] != "active":
                    continue
                defn = def_row["definition"]
                agent_row = unit.get(orchestrated_task_path(owner, vault, tid))
                if agent_row and principal.provider in (
                    agent_row.get("pendingConsentAssignments") or {}
                ):
                    origin_url = _owner_ui_origin(self.oauth.config.consent_url)
                    blocked_consent.append(
                        {
                            "taskId": tid,
                            "status": "needs_owner_consent",
                            "approvalUrl": f"{origin_url}/tasks#task/{tid}",
                        }
                    )
                    continue
                if slot_id is None:
                    continue
                ident = assignment_id(owner, vault, tid, slot_id)
                assigned = assigned_row(unit, owner, vault, tid, ident)
                if (
                    assigned is None
                    or assigned["assignment"]["status"] != "active"
                    or assigned["assignment"]["credential"]["connectionId"] != cid
                ):
                    continue
                a = assigned["assignment"]
                # 1. Pending manual intents
                for rid in _queue(unit, owner, vault, tid)["ids"]:
                    row = _intent(unit, owner, vault, tid, rid)
                    summary = _summary(unit, owner, vault, tid, row, now)
                    exec_entry = next(
                        (p for p in summary["snapshot"]["executors"] if p["assignmentId"] == ident),
                        None,
                    )
                    st = row["progress"].get(ident)
                    route = (row.get("routeOverrides") or {}).get(
                        principal.provider, a.get("executionRoute") or "mcp"
                    )
                    if (
                        exec_entry is not None
                        and exec_entry["stage"] == "waiting"
                        and st is not None
                        and _active(st, row["expiresAt"], now)
                        and st["stage"] == "waiting"
                        and route == "mcp"
                    ):
                        due_runs.append(
                            {
                                "taskId": tid,
                                "triggerId": rid,
                                "kind": "manual",
                                "expiresAt": row["expiresAt"],
                                "status": "due",
                                "claimed": st["claimedAt"] is not None,
                                "modelId": (row.get("modelOverrides") or {}).get(
                                    principal.provider, a.get("modelId")
                                ),
                            }
                        )
                # 2. Due scheduled occurrence (default mcp unless task pinned to api_key/trial)
                sched_route = a.get("executionRoute") or "mcp"
                if defn["schedule"] is not None and sched_route == "mcp":
                    zone = ZoneInfo(defn["schedule"]["timeZone"])
                    today = datetime.fromtimestamp(now, zone).date()
                    for offset in (0, 1):
                        occ = scheduled_occurrence(
                            defn, local_date=(today - timedelta(days=offset)).isoformat(), now=now
                        )
                        if occ is None:
                            continue
                        deadline = occ["scheduledAt"] + defn["schedule"]["graceMinutes"] * 60 + 59
                        if not occ["scheduledAt"] <= now <= deadline:
                            continue
                        prep = unit.get(
                            preparation_path(
                                owner, vault, tid, ident, occ["baseTriggerId"], kind="scheduled"
                            )
                        )
                        if prep is None:
                            prep = unit.get(
                                preparation_path(owner, vault, tid, ident, occ["baseTriggerId"])
                            )
                        if prep is not None and prep.get("stage") in {"result_received", "running"}:
                            continue
                        due_runs.append(
                            {
                                "taskId": tid,
                                "triggerId": occ["baseTriggerId"],
                                "kind": "scheduled",
                                "scheduledAt": occ["scheduledAt"],
                                "expiresAt": deadline,
                                "status": "due",
                                "modelId": a.get("modelId"),
                            }
                        )
            return {
                "provider": principal.provider,
                "connectionId": cid,
                "dueRuns": due_runs,
                "pendingConsentAssignments": blocked_consent,
                "pickupPhrases": _PICKUP_PHRASES,
            }

        return self.store.transact(read)

    def begin_task_run(self, token: str, task_id: str, trigger_id: str, kind: str) -> dict:
        principal = self.oauth.authenticate(token)
        validate_schema("Identifier", task_id)
        validate_schema("OperationIdentifier", trigger_id)
        if kind not in {"manual", "scheduled"}:
            raise ContractError("malformed_request")
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id

        catalogue = self._catalogue()
        exec_service = self._exec_service(catalogue)

        def check_sources_needed(unit):
            _, _, _, _, _, _ = self._context_and_registry(unit, principal)
            meta, agent_row = self._task_meta(unit, owner, vault, task_id)
            bindings = meta.get("resourceBindings", [])
            return bool(bindings), principal.owner_uid

        has_bindings, uid = self.store.transact(check_sources_needed)
        sources = source_versions(catalogue, uid) if has_bindings else {}

        def write(unit):
            now, user_scope, vault_row, registry, conn, ident_row = self._context_and_registry(
                unit, principal, write=True
            )
            require_visible(unit, owner, vault, task_id)
            meta, agent_row = self._task_meta(unit, owner, vault, task_id)
            if meta.get("status") != "active":
                raise ContractError("key_authorization_required")
            def_row = definition_row(unit, owner, vault, task_id)
            if def_row is None or def_row["definition"]["status"] != "active":
                raise ContractError("version_conflict")
            defn = def_row["definition"]
            slot_row = stored_slot(unit, owner, vault, principal.provider)
            if slot_row is None:
                raise ContractError("insufficient_scope")
            slot = slot_row["slot"]
            ident = assignment_id(owner, vault, task_id, slot["slotId"])
            assigned = assigned_row(unit, owner, vault, task_id, ident)
            if (
                assigned is None
                or assigned["assignment"]["status"] != "active"
                or assigned["assignment"]["credential"]["connectionId"] != cid
            ):
                raise ContractError("insufficient_scope")
            a = assigned["assignment"]
            auth_fp = a["authorityFingerprint"]

            # Compute canonical triggerId & runId
            trigger = assignment_trigger_id(a, trigger_id, kind=kind)
            run_id = persistent_run_id(
                owner_subject=owner, vault_id=vault, task_id=task_id, trigger_id=trigger
            )

            # Idempotent retry if run already exists
            existing_run_row = unit.get(run_path(owner, vault, run_id))
            if existing_run_row is not None:
                rrow, manifest = stored_run(unit, owner, vault, run_id)
                if manifest["connectionId"] != cid:
                    raise ContractError("idempotency_conflict")
                return {
                    "runId": run_id,
                    "taskId": task_id,
                    "triggerId": trigger,
                    "baseTriggerId": trigger_id,
                    "kind": kind,
                    "state": rrow["state"],
                    "resultId": rrow["resultId"],
                    "expiresAt": manifest["expiresAt"],
                    "manifestFingerprint": rrow["manifestFingerprint"],
                }

            # Verify trigger admissibility
            manual_control = None
            scheduled_occ = None
            if kind == "manual":
                from .manual_intents import _verified

                row = _intent(unit, owner, vault, task_id, trigger_id)
                state = row["progress"].get(ident)
                if (
                    row["cancelled"]
                    or state is None
                    or state["stage"] != "waiting"
                    or row["bindings"].get(ident) != center_reference(defn, a)
                ):
                    raise ContractError("version_conflict")
                manual_control = _verified(
                    unit,
                    owner,
                    vault,
                    task_id,
                    row,
                    defn,
                    now,
                    vault_row=vault_row,
                    registry=registry,
                )
                # Ensure preparation row has claimedAt set
                if state["claimedAt"] is None:
                    row = {
                        **row,
                        "progress": {**row["progress"], ident: {**state, "claimedAt": now}},
                    }
                    unit.put(intent_path(owner, vault, task_id, trigger_id), row)
            else:
                if not scheduled_base_id(trigger_id):
                    raise ContractError("malformed_request")
                scheduled_occ = matching_scheduled_occurrence(defn, trigger_id, now=now)
                if scheduled_occ is None:
                    raise ContractError("version_conflict")
                deadline = scheduled_occ["scheduledAt"] + defn["schedule"]["graceMinutes"] * 60 + 59
                if not scheduled_occ["scheduledAt"] <= now <= deadline:
                    raise ContractError("version_conflict")

            # Verify current consent for all resource bindings
            bindings = meta.get("resourceBindings", [])
            if agent_row is not None:
                _verify_assignment_consent(
                    unit,
                    defn=defn,
                    assignment=a,
                    slot=slot,
                    bindings=bindings,
                    owner=owner,
                    vault=vault,
                    cid=cid,
                    ident_row=ident_row,
                    registry=registry,
                    now=now,
                )
                pub_id = agent_row["publicationId"]
            else:
                authority = stored_authority(unit, owner, vault, task_id, cid)
                if authority is None or authority["fingerprint"] != auth_fp:
                    raise ContractError("version_conflict")
                pub_id = authority["publicationId"]
                _, pub_c = exec_service.publication(
                    unit,
                    owner,
                    vault,
                    cid,
                    ident_row["identity"],
                    registry,
                    vault_row["rootJwk"],
                    pub_id,
                )
                bindings = pub_c["resourceBindings"]

            # Freeze authorized inputs when bindings exist
            inputs = []
            for b in sorted(bindings, key=lambda item: canonical_json(item["ref"])):
                current = sources.get(canonical_json(b["ref"]))
                head = unit.get(source_path(owner, vault, cid, b["ref"]))
                if head is None or current is None:
                    raise ContractError("source_unavailable")
                _, src_c = exec_service.publication(
                    unit,
                    owner,
                    vault,
                    cid,
                    ident_row["identity"],
                    registry,
                    vault_row["rootJwk"],
                    head["publicationId"],
                    sources=sources,
                    user_scope=user_scope,
                )
                if (src_c["sourceRevision"], src_c["sourceEpoch"]) != (
                    current["revision"],
                    b["sourceEpoch"],
                ):
                    raise ContractError("source_unavailable")
                pub_row = stored_publication(unit, owner, vault, head["publicationId"])
                inputs.append(
                    {
                        "publicationId": head["publicationId"],
                        "publicationFingerprint": pub_row["fingerprint"],
                        **{
                            k: src_c[k]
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

            op_id = _op_id("m4run", [owner, vault, task_id, trigger])
            manifest = {
                "contractVersion": CONTRACT_VERSION,
                "profile": CONTENT_PROFILE,
                "purpose": "analysis",
                **{k: ident_row["identity"][k] for k in BINDING_FIELDS},
                "taskId": task_id,
                "taskVersion": meta["taskVersion"],
                "executionEpoch": meta["executionEpoch"],
                "authorityId": a["authorityId"] if "authorityId" in a else auth_fp,
                "authorityVersion": a["assignmentVersion"],
                "resultPolicy": "owner_inbox",
                "runId": run_id,
                "stableOperationId": op_id,
                "triggerId": trigger,
                "taskPublicationId": pub_id,
                "taskPublicationFingerprint": auth_fp,
                "createdAt": now,
                "expiresAt": now + _RUN_WINDOW_SECONDS,
                "inputs": inputs,
            }
            validate_persistent_manifest(manifest)

            prep_req = {
                "taskId": task_id,
                "baseTriggerId": trigger_id,
                "operationId": op_id,
                "binding": center_reference(defn, a),
                "taskPublicationFingerprint": auth_fp,
                **({"manualIntentId": trigger_id} if kind == "manual" else {}),
            }
            p_path = preparation_path(owner, vault, task_id, ident, trigger_id, kind=kind)
            unit.put(
                p_path,
                {
                    "request": snapshot(prep_req),
                    "triggerId": trigger,
                    "createdAt": now,
                    "runId": run_id,
                    "resultId": None,
                    "stage": "running",
                    "kind": kind,
                    **({"scheduledOccurrence": scheduled_occ} if scheduled_occ else {}),
                },
            )
            unit.put(
                trigger_path(owner, vault, task_id, trigger),
                {"assignmentId": ident, "baseTriggerId": trigger_id, "kind": kind},
            )
            if kind == "manual":
                row = _intent(unit, owner, vault, task_id, trigger_id)
                st = row["progress"][ident]
                unit.put(
                    intent_path(owner, vault, task_id, trigger_id),
                    {
                        **row,
                        "progress": {
                            **row["progress"],
                            ident: {
                                **st,
                                "stage": "running",
                                "runId": run_id,
                                "runExpiresAt": manifest["expiresAt"],
                            },
                        },
                    },
                )
            scheduled_source = (
                TrustedScheduleSource(
                    event_id=op_id,
                    fingerprint=scheduled_occ["sourceFingerprint"],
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
                manual_intent=manual_control,
                scheduled_source=scheduled_source,
            )
            exec_service.quota(unit, owner, cid)
            run_row = {
                "manifestJson": canonical_json(manifest).decode(),
                "manifestFingerprint": persistent_manifest_fingerprint(manifest),
                "intentDigest": _digest(prep_req),
                "ownerUid": uid,
                "state": "ready",
                "resultId": None,
                "identity": snapshot(ident_row["identity"]),
                "registryHistory": snapshot_registry_history(vault_row["registryHistory"]),
                "taskCenter": binding,
            }
            observe_execution(unit, manifest)
            unit.put(run_path(owner, vault, run_id), run_row)
            return {
                "runId": run_id,
                "taskId": task_id,
                "triggerId": trigger,
                "baseTriggerId": trigger_id,
                "kind": kind,
                "state": "ready",
                "resultId": None,
                "expiresAt": manifest["expiresAt"],
                "manifestFingerprint": run_row["manifestFingerprint"],
            }

        return self.store.transact(write)

    def read_task_inputs(self, token: str, run_id: str) -> dict:
        principal = self.oauth.authenticate(token)
        validate_schema("Identifier", run_id)
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id
        catalogue = self._catalogue()
        exec_service = self._exec_service(catalogue)
        sources = source_versions(catalogue, principal.owner_uid)

        def read(unit):
            now, user_scope, vault_row, registry, _, ident_row = self._context_and_registry(
                unit, principal
            )
            run_row, manifest = stored_run(unit, owner, vault, run_id)
            if (
                manifest["connectionId"] != cid
                or not manifest["createdAt"] <= now < manifest["expiresAt"]
            ):
                raise ContractError("version_conflict")
            binding = run_row.get("taskCenter")
            if binding is None:
                raise ContractError("version_conflict")
            task_id = manifest["taskId"]
            require_visible(unit, owner, vault, task_id)
            meta, agent_row = self._task_meta(unit, owner, vault, task_id)
            def_row = definition_row(unit, owner, vault, task_id)
            slot_row = stored_slot(unit, owner, vault, principal.provider)
            if def_row is None or slot_row is None:
                raise ContractError("insufficient_scope")
            assigned = assigned_row(unit, owner, vault, task_id, binding["assignmentId"])
            if assigned is None:
                raise ContractError("insufficient_scope")
            _verify_assignment_consent(
                unit,
                defn=def_row["definition"],
                assignment=assigned["assignment"],
                slot=slot_row["slot"],
                bindings=meta.get("resourceBindings", []),
                owner=owner,
                vault=vault,
                cid=cid,
                ident_row=ident_row,
                registry=registry,
                now=now,
            )

            enc_kid = ident_row["identity"]["agentEncryptionKeyId"]
            sig_kid = ident_row["identity"]["agentSigningKeyId"]
            with _ephemeral_agent_keys(
                unit, principal, expected_signing_kid=sig_kid, expected_encryption_kid=enc_kid
            ) as keys:
                enc_jwk = keys["agentEncryptionPrivateJwk"]
                if agent_row is not None:
                    task_plaintext = _open_orchestrated_task_carrier(
                        agent_row,
                        registry=registry,
                        encryption_kid=enc_kid,
                        encryption_jwk=enc_jwk,
                        now=now,
                    )
                else:
                    carrier, task_ctx = exec_service.publication(
                        unit,
                        owner,
                        vault,
                        cid,
                        ident_row["identity"],
                        registry,
                        vault_row["rootJwk"],
                        manifest["taskPublicationId"],
                    )
                    task_plaintext = open_persistent_content(
                        carrier["jwe"], enc_jwk, context=task_ctx
                    )["payload"]
                decrypted_inputs = []
                for item in manifest["inputs"]:
                    head = unit.get(source_path(owner, vault, cid, item["ref"]))
                    if head is None or head["publicationId"] != item["publicationId"]:
                        raise ContractError("source_unavailable")
                    src_carrier, src_ctx = exec_service.publication(
                        unit,
                        owner,
                        vault,
                        cid,
                        ident_row["identity"],
                        registry,
                        vault_row["rootJwk"],
                        item["publicationId"],
                        sources=sources,
                        user_scope=user_scope,
                    )
                    src_plain = open_persistent_content(
                        src_carrier["jwe"], enc_jwk, context=src_ctx
                    )["payload"]
                    decrypted_inputs.append(
                        {
                            "ref": item["ref"],
                            "kind": item["ref"]["kind"],
                            "sourceRevision": item["sourceRevision"],
                            "data": src_plain["data"],
                        }
                    )
            return {
                "runId": run_id,
                "taskId": task_id,
                "triggerId": manifest["triggerId"],
                "expiresAt": manifest["expiresAt"],
                "task": task_plaintext,
                "inputs": decrypted_inputs,
            }

        return self.store.transact(read)

    def submit_task_report(
        self,
        token: str,
        run_id: str,
        *,
        title: str,
        markdown: str,
        summary: str | None = None,
        citations: list | None = None,
        limitations: list | None = None,
    ) -> dict:
        principal = self.oauth.authenticate(token)
        validate_schema("Identifier", run_id)
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 160:
            raise ContractError("malformed_request")
        sections = _split_markdown_sections(markdown)
        summary_text = (summary or markdown.strip().splitlines()[0] or title).strip()[:600]
        if not summary_text:
            summary_text = title.strip()[:600]
        norm_citations = []
        for idx, item in enumerate(citations or (), start=1):
            if not isinstance(item, dict):
                raise ContractError("malformed_request")
            norm_citations.append(
                {
                    "citationId": item.get("citationId", f"cit_{idx}"),
                    "title": str(item.get("title", "Source"))[:180],
                    "url": item["url"],
                    "provenance": "agent_provided",
                    "publishedAt": item.get("publishedAt"),
                }
            )
        norm_limitations = [str(x)[:500] for x in (limitations or ()) if str(x).strip()]
        result_payload = validate_schema(
            "ResultContent",
            {
                "title": title.strip()[:160],
                "summary": summary_text,
                "sections": sections,
                "citations": norm_citations,
                "limitations": norm_limitations,
            },
        )
        validate_result_plaintext(result_payload)
        operation_id = _op_id("m4sub", [run_id, result_payload])
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id

        catalogue = self._catalogue()
        sources = source_versions(catalogue, principal.owner_uid)

        def write(unit):
            now, user_scope, vault_row, registry, _, ident_row = self._context_and_registry(
                unit, principal, write=True
            )
            run_row, manifest = stored_run(unit, owner, vault, run_id)
            if manifest["connectionId"] != cid:
                raise ContractError("key_authorization_required")
            task_id = manifest["taskId"]
            require_visible(unit, owner, vault, task_id)

            op_doc = document_path(
                "hub_persistent_result_operations", owner, vault, cid, operation_id
            )
            existing_op = unit.get(op_doc)
            if existing_op is not None:
                row = stored_result(unit, owner, vault, existing_op["resultId"])
                return {
                    "resultId": row["receipt"]["resultId"],
                    "runId": run_id,
                    "taskId": task_id,
                    "receivedAt": row["receipt"]["receivedAt"],
                    "status": "submitted",
                }
            if run_row["state"] != "ready":
                raise ContractError("initial_result_exists")
            if not manifest["createdAt"] <= now < manifest["expiresAt"]:
                raise ContractError("key_authorization_required")

            # Verify frozen source revisions remain permitted at commit time
            if manifest["inputs"]:
                exec_service = self._exec_service(catalogue)
                for item in manifest["inputs"]:
                    current = sources.get(canonical_json(item["ref"]))
                    head = unit.get(source_path(owner, vault, cid, item["ref"]))
                    if head is None or current is None:
                        raise ContractError("source_unavailable")
                    exec_service.publication(
                        unit,
                        owner,
                        vault,
                        cid,
                        ident_row["identity"],
                        registry,
                        vault_row["rootJwk"],
                        head["publicationId"],
                        sources=sources,
                        user_scope=user_scope,
                    )

            ident = result_id(owner, vault, run_id)
            if unit.get(result_path(owner, vault, ident)) is not None:
                raise ContractError("initial_result_exists")

            _, owner_recipients = _selection(registry, now)
            owner_recipients = sorted(owner_recipients)
            recipient_entries = []
            recipient_pub_keys = {}
            for kid in owner_recipients:
                cert = registry.cert(kid, connection_id=None, now=now)
                recipient_entries.append({"keyId": kid, "role": cert["role"]})
                recipient_pub_keys[kid] = cert["publicJwk"]

            identity = ident_row["identity"]
            context = {
                "contractVersion": CONTRACT_VERSION,
                "profile": CONTENT_PROFILE,
                **{k: identity[k] for k in BINDING_FIELDS},
                "objectType": "result_revision",
                "purpose": "save_report",
                "objectId": ident,
                "revision": 1,
                "expectedRevision": 0,
                "taskId": manifest["taskId"],
                "taskVersion": manifest["taskVersion"],
                "executionEpoch": manifest["executionEpoch"],
                "authorityId": manifest["authorityId"],
                "authorityVersion": manifest["authorityVersion"],
                "runId": run_id,
                "manifestFingerprint": run_row["manifestFingerprint"],
                "recipients": recipient_entries,
                "registrySequence": registry.registry_sequence,
                "checkpointDigest": registry.checkpoint_digest,
                "keyEpoch": registry.key_epoch,
                "issuedAt": now,
                "stableOperationId": operation_id,
            }
            private_payload = {
                "privateSchemaVersion": 1,
                "profile": CONTENT_PROFILE,
                "objectId": ident,
                "objectType": "result_revision",
                "revision": 1,
                "payload": result_payload,
            }
            sig_kid = identity["agentSigningKeyId"]
            enc_kid = identity["agentEncryptionKeyId"]
            with _ephemeral_agent_keys(
                unit, principal, expected_signing_kid=sig_kid, expected_encryption_kid=enc_kid
            ) as keys:
                carrier = seal_persistent_content(
                    private_payload,
                    recipient_pub_keys,
                    context=context,
                    signing_private_key=keys["agentSigningPrivateJwk"],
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
                    ident,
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
                        "manifestFingerprint": run_row["manifestFingerprint"],
                    },
                ),
                now=now,
            )
            receipt = {
                "contractVersion": CONTRACT_VERSION,
                "profile": CONTENT_PROFILE,
                "resultId": ident,
                "runId": run_id,
                "taskId": task_id,
                "connectionId": cid,
                "revision": 1,
                "publicationId": operation_id,
                "fingerprint": verified.fingerprint,
                "manifestFingerprint": run_row["manifestFingerprint"],
                "receivedAt": now,
            }
            meta = {
                "resultId": ident,
                "taskId": task_id,
                "runId": run_id,
                "connectionId": cid,
                "receivedAt": now,
                "stateVersion": 0,
                "read": False,
                "starred": False,
                "archived": False,
            }
            self._result_service(catalogue)._append(unit, owner, vault, ident)
            append_task_result(unit, owner, vault, task_id, ident)
            if "taskCenter" in run_row:
                from .task_center import observe_center_result

                observe_center_result(unit, run_row["taskCenter"], ident)
            unit.put(
                result_path(owner, vault, ident),
                {
                    **({"taskCenter": run_row["taskCenter"]} if "taskCenter" in run_row else {}),
                    "metadata": meta,
                    "context": verified.context,
                    "fingerprint": verified.fingerprint,
                    "receipt": receipt,
                },
            )
            unit.put(
                document_path("hub_persistent_result_content", owner, vault, ident),
                {"carrierJson": canonical_json(verified.carrier).decode()},
            )
            unit.put(
                op_doc, {"runId": run_id, "resultId": ident, "fingerprint": verified.fingerprint}
            )
            observe_execution(unit, manifest, result_id=ident, received_at=now)
            run_row = {**run_row, "state": "submitted", "resultId": ident}
            unit.put(run_path(owner, vault, run_id), run_row)
            return {
                "resultId": ident,
                "runId": run_id,
                "taskId": task_id,
                "receivedAt": now,
                "status": "submitted",
            }

        return self.store.transact(write)

    # ------------------------------------------------------------------
    # Bidirectional Orchestration Tools (5-8, gated by task_orchestrate)
    # ------------------------------------------------------------------

    def get_workspace_context(self, token: str) -> dict:
        principal = self.oauth.authenticate(token)
        vault, cid = principal.vault_id, principal.connection_id

        def check_perm(unit):
            now, _, vault_row, registry, _, ident_row = self._context_and_registry(unit, principal)
            self._require_orchestrate(registry, ident_row, cid, now)
            return vault_row

        vault_row = self.store.transact(check_perm)
        summary = self._provider_service().summary_v2(principal.owner_uid, vault)
        return {
            "vaultId": vault,
            "callingProvider": principal.provider,
            "providers": summary["providers"],
            "resources": _workspace_resources(vault_row),
            "geminiTrial": summary.get("geminiTrial", {"available": False}),
            "pickupPhrases": _PICKUP_PHRASES,
        }

    def list_tasks(self, token: str) -> dict:
        principal = self.oauth.authenticate(token)
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id

        def read(unit):
            now, _, vault_row, registry, _, ident_row = self._context_and_registry(unit, principal)
            self._require_orchestrate(registry, ident_row, cid, now)
            states = lifecycle_index(unit, owner, vault)["tasks"]
            tasks = []
            enc_kid = ident_row["identity"]["agentEncryptionKeyId"]
            sig_kid = ident_row["identity"]["agentSigningKeyId"]
            for tid in self._all_task_ids(unit, owner, vault):
                if states.get(tid, "active") != "active":
                    continue
                meta, agent_row = self._task_meta(unit, owner, vault, tid)
                if meta.get("status") != "active":
                    continue
                def_row = definition_row(unit, owner, vault, tid)
                executors = []
                if def_row is not None:
                    for aid in def_row["assignmentIds"]:
                        arow = assigned_row(unit, owner, vault, tid, aid)
                        if arow is None or arow["assignment"]["status"] != "active":
                            continue
                        a = arow["assignment"]
                        executors.append(
                            {
                                "provider": a["provider"],
                                "assignmentId": aid,
                                "executionRoute": a.get("executionRoute") or "mcp",
                                "modelId": a.get("modelId"),
                            }
                        )
                name = None
                if agent_row is not None:
                    try:
                        with _ephemeral_agent_keys(
                            unit,
                            principal,
                            expected_signing_kid=sig_kid,
                            expected_encryption_kid=enc_kid,
                        ) as keys:
                            dec = _open_orchestrated_task_carrier(
                                agent_row,
                                registry=registry,
                                encryption_kid=enc_kid,
                                encryption_jwk=keys["agentEncryptionPrivateJwk"],
                                now=now,
                            )
                            name = dec.get("name")
                    except ContractError:
                        name = None
                tasks.append(
                    {
                        "taskId": tid,
                        "name": name,
                        "taskVersion": meta["taskVersion"],
                        "executionEpoch": meta["executionEpoch"],
                        "schedule": None if def_row is None else def_row["definition"]["schedule"],
                        "executors": executors,
                        "pendingConsentAssignments": list(
                            (agent_row or {}).get("pendingConsentAssignments", {}).keys()
                        ),
                        "resourceBindings": meta.get("resourceBindings", []),
                    }
                )
            return {"vaultId": vault, "tasks": tasks}

        return self.store.transact(read)

    def save_task(self, token: str, args: dict) -> dict:
        principal = self.oauth.authenticate(token)
        if not isinstance(args, dict):
            raise ContractError("malformed_request")
        action = args.get("action", "upsert")
        if action not in {"upsert", "trash"}:
            raise ContractError("malformed_request")
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id
        unlimited_gemini = (
            has_owner_unlimited_gemini_quota(owner)
            if action == "upsert" and gemini_trial_executor.trial_enabled()
            else False
        )

        def write(unit):
            now, _, vault_row, registry, _, ident_row = self._context_and_registry(
                unit, principal, write=True
            )
            self._require_orchestrate(registry, ident_row, cid, now)
            caller_sig_kid = ident_row["identity"]["agentSigningKeyId"]
            caller_enc_kid = ident_row["identity"]["agentEncryptionKeyId"]
            caller_agent_id = ident_row["identity"]["agentId"]

            task_id = args.get("taskId")
            if action == "trash":
                if not isinstance(task_id, str):
                    raise ContractError("malformed_request")
                validate_schema("Identifier", task_id)
                require_visible(unit, owner, vault, task_id)
                def_row = definition_row(unit, owner, vault, task_id)
                meta, agent_row = self._task_meta(unit, owner, vault, task_id)
                if def_row is None:
                    raise ContractError("not_found")
                current_def = def_row["definition"]
                with _ephemeral_agent_keys(
                    unit,
                    principal,
                    expected_signing_kid=caller_sig_kid,
                    expected_encryption_kid=caller_enc_kid,
                ) as keys:
                    ctrl = _build_orchestration_control(
                        registry=registry,
                        owner=owner,
                        vault=vault,
                        task_id=task_id,
                        caller_connection_id=cid,
                        caller_agent_id=caller_agent_id,
                        signing_kid=caller_sig_kid,
                        signing_jwk=keys["agentSigningPrivateJwk"],
                        action="trash",
                        expected_definition_version=current_def["definitionVersion"],
                        task_version=current_def["taskVersion"],
                        execution_epoch=current_def["executionEpoch"],
                        now=now,
                    )
                verified = verify_agent_orchestration_control(
                    ctrl,
                    registry=registry,
                    owner_subject=owner,
                    vault_id=vault,
                    task_id=task_id,
                    caller_connection_id=cid,
                    caller_agent_id=caller_agent_id,
                    action="trash",
                    current_definition=current_def,
                    now=now,
                )
                planned_def = verified.planned_definition
                fence_manuals(unit, owner, vault, task_id)
                controls = [*def_row.get("lifecycleControls", []), ctrl]
                unit.put(
                    document_path("hub_center_tasks", owner, vault, task_id),
                    {**def_row, "definition": planned_def, "lifecycleControls": controls},
                )
                l_idx = lifecycle_index(unit, owner, vault)
                l_idx["tasks"][task_id] = "trashed"
                l_idx["version"] += 1
                unit.put(lifecycle_path(owner, vault), l_idx)
                if agent_row is not None:
                    unit.put(
                        orchestrated_task_path(owner, vault, task_id),
                        {**agent_row, "status": "trashed", "updatedAt": now},
                    )
                for prov in PROVIDERS:
                    sched_job = provider_dispatch.job_path(
                        owner, vault, task_id, provider_dispatch.job_key("scheduled", "", prov)
                    )
                    if unit.get(sched_job) is not None:
                        unit.delete(sched_job)
                from .byok_credentials import reconcile_server_sealed_keys

                for prov in PROVIDERS:
                    reconcile_server_sealed_keys(unit, owner, vault, prov)
                return {
                    "taskId": task_id,
                    "status": "trashed",
                    "deletedAt": planned_def["deletedAt"],
                    "purgeAfter": planned_def["purgeAfter"],
                }

            # action == "upsert"
            if task_id is None:
                task_id = "task_" + hashlib.sha256(os.urandom(16)).hexdigest()[:24]
            else:
                validate_schema("Identifier", task_id)
            name = args.get("name")
            instructions = args.get("instructions")
            template = args.get("template", "custom")
            if (
                not isinstance(name, str)
                or not 1 <= len(name.strip()) <= 80
                or not isinstance(instructions, str)
                or not 1 <= len(instructions.strip()) <= 2000
                or template not in {"brief", "custom"}
            ):
                raise ContractError("malformed_request")
            schedule = args.get("schedule")
            resource_bindings = args.get("resourceBindings") or []
            if type(resource_bindings) is not list:
                raise ContractError("malformed_request")
            validated_bindings = [validate_schema("ResourceBinding", b) for b in resource_bindings]
            executors_in = args.get("executors")
            if executors_in is None:
                executors_in = [{"provider": principal.provider}]
            if not isinstance(executors_in, list) or len(executors_in) > 4:
                raise ContractError("malformed_request")

            # Verify existing state if updating
            existing_def_row = definition_row(unit, owner, vault, task_id)
            existing_def = None if existing_def_row is None else existing_def_row["definition"]
            existing_agent = unit.get(orchestrated_task_path(owner, vault, task_id))
            if existing_def is None and _head(
                unit, owner, vault, task_id, _index(unit, owner, vault)
            ):
                raise ContractError("version_conflict")
            if existing_def is not None and existing_def["status"] != "active":
                raise ContractError("version_conflict")
            tv = 1 if existing_def is None else existing_def["taskVersion"]
            ee = 1 if existing_def is None else existing_def["executionEpoch"]
            expected_def_ver = 0 if existing_def is None else existing_def["definitionVersion"]

            # Inspect each target executor for connection + consent fences
            active_executors = []
            blocked_executors = {}
            recipient_pub_keys = {}
            _, owner_kids = _selection(registry, now)
            for kid in owner_kids:
                recipient_pub_keys[kid] = registry.cert(kid, connection_id=None, now=now)[
                    "publicJwk"
                ]
            # Always include caller's own agent_enc if active so caller can list/read
            caller_enc_cert = registry.cert(
                caller_enc_kid, role="agent_enc", connection_id=cid, now=now
            )
            recipient_pub_keys[caller_enc_kid] = caller_enc_cert["publicJwk"]

            seen_providers = set()
            for item in executors_in:
                if not isinstance(item, dict):
                    raise ContractError("malformed_request")
                prov = item.get("provider")
                if prov not in PROVIDERS or prov in seen_providers:
                    raise ContractError("malformed_request")
                seen_providers.add(prov)
                slot_row = stored_slot(unit, owner, vault, prov)
                if slot_row is None or slot_row["slot"]["currentCredential"] is None:
                    raise ContractError("key_authorization_required")
                slot = slot_row["slot"]
                target_cid = slot["currentCredential"]["connectionId"]
                target_ident = stored_identity(unit, owner, vault, target_cid)
                if target_ident is None:
                    raise ContractError("key_authorization_required")
                target_consent_row = stored_consent(unit, owner, vault, target_cid)
                target_consent = (
                    None if target_consent_row is None else target_consent_row["consent"]
                )

                # Determine wallet-safe default route if omitted
                route = item.get("executionRoute")
                if route is None:
                    sk_row = unit.get(sealed_keys_path(owner, vault, prov))
                    api_row = unit.get(api_key_path(owner, vault, prov))
                    pref_row = unit.get(route_pref_path(owner, vault, prov))
                    has_mcp = bool(sk_row and sk_row.get("tokenSealedAgentKeys"))
                    has_api = bool(api_row and api_row.get("keyCiphertext"))
                    has_trial_quota = False
                    if prov == "gemini":
                        trial_q = (
                            gemini_trial_executor.quota_status(
                                unit, owner, now, unlimited=unlimited_gemini
                            )
                            if gemini_trial_executor.trial_enabled()
                            else None
                        )
                        has_trial_quota = bool(
                            trial_q is not None
                            and (trial_q["unlimited"] or trial_q["remainingRuns"] > 0)
                        )
                    if has_mcp and has_api:
                        route = "mcp"
                    elif pref_row and pref_row.get("preferredRoute"):
                        route = pref_row["preferredRoute"]
                    elif has_mcp:
                        route = "mcp"
                    elif has_trial_quota:
                        route = "platform_trial"
                    elif has_api:
                        route = "api_key"
                    elif prov == "gemini":
                        route = "platform_trial"
                    else:
                        route = "mcp"

                missing = missing_orchestration_consents(
                    validated_bindings,
                    target_consent=target_consent,
                    target_identity=target_ident["identity"],
                    registry=registry,
                    now=now,
                )
                if missing:
                    origin_url = _owner_ui_origin(self.oauth.config.consent_url)
                    blocked_executors[prov] = {
                        "provider": prov,
                        "status": "needs_owner_consent",
                        "missingRefs": [m["ref"] for m in missing],
                        "executionRoute": route,
                        "modelId": item.get("modelId"),
                        "approvalUrl": f"{origin_url}/tasks#task/{task_id}",
                    }
                    continue
                target_enc_kid = target_ident["identity"]["agentEncryptionKeyId"]
                recipient_pub_keys[target_enc_kid] = registry.cert(
                    target_enc_kid, role="agent_enc", connection_id=target_cid, now=now
                )["publicJwk"]
                active_executors.append(
                    {
                        "provider": prov,
                        "slot": slot,
                        "identity": target_ident,
                        "consent": target_consent,
                        "executionRoute": route,
                        "modelId": item.get("modelId"),
                    }
                )

            task_payload = validate_schema(
                "TaskContent",
                {
                    "name": name.strip()[:80],
                    "template": template,
                    "goal": instructions.strip()[:2000],
                    "inputPolicy": {
                        "allowPartial": False,
                        "allowUnknownAsOf": False,
                        "maxFetchedAgeSeconds": 86400,
                    },
                    "outputSpec": _default_output_spec(str(args.get("language", "en"))),
                    "deliveryExpectation": None,
                },
            )
            validate_task_plaintext(task_payload, {"resourceBindings": validated_bindings})
            pub_op_id = _op_id("m4pub", [owner, vault, task_id, expected_def_ver + 1, now])

            with _ephemeral_agent_keys(
                unit,
                principal,
                expected_signing_kid=caller_sig_kid,
                expected_encryption_kid=caller_enc_kid,
            ) as keys:
                sig_jwk = keys["agentSigningPrivateJwk"]
                rules_ctrl = _build_orchestration_control(
                    registry=registry,
                    owner=owner,
                    vault=vault,
                    task_id=task_id,
                    caller_connection_id=cid,
                    caller_agent_id=caller_agent_id,
                    signing_kid=caller_sig_kid,
                    signing_jwk=sig_jwk,
                    action="set_rules",
                    expected_definition_version=expected_def_ver,
                    task_version=tv,
                    execution_epoch=ee,
                    now=now,
                    schedule=schedule,
                    resource_bindings=validated_bindings or None,
                )
                rules_verified = verify_agent_orchestration_control(
                    rules_ctrl,
                    registry=registry,
                    owner_subject=owner,
                    vault_id=vault,
                    task_id=task_id,
                    caller_connection_id=cid,
                    caller_agent_id=caller_agent_id,
                    action="set_rules",
                    current_definition=existing_def,
                    now=now,
                    task_version=tv,
                    execution_epoch=ee,
                )
                planned_def = rules_verified.planned_definition
                assignment_ids = (
                    [] if existing_def_row is None else list(existing_def_row["assignmentIds"])
                )
                new_assignments = []
                for ex in active_executors:
                    aid = assignment_id(owner, vault, task_id, ex["slot"]["slotId"])
                    prev_a = assigned_row(unit, owner, vault, task_id, aid)
                    prev_assign = None if prev_a is None else prev_a["assignment"]
                    exp_assign_ver = 0 if prev_assign is None else prev_assign["assignmentVersion"]
                    target_obj = {
                        "slotId": ex["slot"]["slotId"],
                        "slotGeneration": ex["slot"]["slotGeneration"],
                        "provider": ex["provider"],
                        "credential": ex["slot"]["currentCredential"],
                        "agentId": ex["identity"]["identity"]["agentId"],
                        "authorityFingerprint": _digest(
                            [pub_op_id, ex["provider"], validated_bindings]
                        ),
                        "executionRoute": ex["executionRoute"],
                        **({"modelId": ex["modelId"]} if ex.get("modelId") else {}),
                    }
                    assign_ctrl = _build_orchestration_control(
                        registry=registry,
                        owner=owner,
                        vault=vault,
                        task_id=task_id,
                        caller_connection_id=cid,
                        caller_agent_id=caller_agent_id,
                        signing_kid=caller_sig_kid,
                        signing_jwk=sig_jwk,
                        action="set_assignment",
                        expected_definition_version=planned_def["definitionVersion"],
                        task_version=tv,
                        execution_epoch=ee,
                        now=now,
                        assignment=target_obj,
                        assignment_id_val=aid,
                        expected_assignment_version=exp_assign_ver,
                        resource_bindings=validated_bindings or None,
                    )
                    assign_verified = verify_agent_orchestration_control(
                        assign_ctrl,
                        registry=registry,
                        owner_subject=owner,
                        vault_id=vault,
                        task_id=task_id,
                        caller_connection_id=cid,
                        caller_agent_id=caller_agent_id,
                        action="set_assignment",
                        current_definition=planned_def,
                        now=now,
                        current_assignment=prev_assign,
                        target_slot=ex["slot"],
                        target_identity=ex["identity"]["identity"],
                        target_consent=ex["consent"],
                    )
                    unit.put(
                        document_path("hub_center_assignments", owner, vault, task_id, aid),
                        {"assignment": assign_verified.planned_assignment, "control": assign_ctrl},
                    )
                    if aid not in assignment_ids:
                        assignment_ids.append(aid)
                    new_assignments.append(assign_verified.planned_assignment)

                # If an executor was explicitly requested and blocked by consent, remove any active
                # assignment for it so it cannot run with unconsented bindings!
                for prov in blocked_executors:
                    srow = stored_slot(unit, owner, vault, prov)
                    if srow is not None:
                        aid = assignment_id(owner, vault, task_id, srow["slot"]["slotId"])
                        prev_a = assigned_row(unit, owner, vault, task_id, aid)
                        if prev_a is not None and prev_a["assignment"]["status"] == "active":
                            rm_ctrl = _build_orchestration_control(
                                registry=registry,
                                owner=owner,
                                vault=vault,
                                task_id=task_id,
                                caller_connection_id=cid,
                                caller_agent_id=caller_agent_id,
                                signing_kid=caller_sig_kid,
                                signing_jwk=sig_jwk,
                                action="remove_assignment",
                                expected_definition_version=planned_def["definitionVersion"],
                                task_version=tv,
                                execution_epoch=ee,
                                now=now,
                                assignment_id_val=aid,
                                expected_assignment_version=prev_a["assignment"][
                                    "assignmentVersion"
                                ],
                            )
                            rm_ver = verify_agent_orchestration_control(
                                rm_ctrl,
                                registry=registry,
                                owner_subject=owner,
                                vault_id=vault,
                                task_id=task_id,
                                caller_connection_id=cid,
                                caller_agent_id=caller_agent_id,
                                action="remove_assignment",
                                current_definition=planned_def,
                                now=now,
                                current_assignment=prev_a["assignment"],
                            )
                            unit.put(
                                document_path("hub_center_assignments", owner, vault, task_id, aid),
                                {"assignment": rm_ver.planned_assignment, "control": rm_ctrl},
                            )

                carrier_ctx = {
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "taskId": task_id,
                    "taskVersion": tv,
                    "executionEpoch": ee,
                    "callerConnectionId": cid,
                    "issuedAt": now,
                    "recipients": sorted(recipient_pub_keys),
                }
                carrier = _seal_orchestrated_task_carrier(
                    task_payload,
                    recipient_pub_keys,
                    context=carrier_ctx,
                    signing_jwk=sig_jwk,
                    signing_kid=caller_sig_kid,
                )

            assignment_ids = sorted(set(assignment_ids))
            def_record = {
                "definition": planned_def,
                "control": rules_ctrl,
                "assignmentIds": assignment_ids,
                "legacyHead": None if existing_def_row is None else existing_def_row["legacyHead"],
            }
            if existing_def_row and "lifecycleControls" in existing_def_row:
                def_record["lifecycleControls"] = existing_def_row["lifecycleControls"]
            unit.put(document_path("hub_center_tasks", owner, vault, task_id), def_record)
            if not enrolled(unit, owner, vault, task_id):
                unit.put(authority_path(owner, vault, task_id), {"taskCenter": True})
            unit.put(
                orchestrated_task_path(owner, vault, task_id),
                {
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "taskId": task_id,
                    "taskVersion": tv,
                    "executionEpoch": ee,
                    "publicationId": pub_op_id,
                    "status": "active",
                    "resourceBindings": validated_bindings,
                    "pendingConsentAssignments": blocked_executors,
                    "carrier": carrier,
                    "createdAt": existing_agent["createdAt"] if existing_agent else now,
                    "updatedAt": now,
                },
            )
            orch_idx = unit.get(orchestrated_index_path(owner, vault)) or {
                "ownerSubject": owner,
                "vaultId": vault,
                "taskIds": [],
            }
            if task_id not in orch_idx["taskIds"]:
                unit.put(
                    orchestrated_index_path(owner, vault),
                    {**orch_idx, "taskIds": [*orch_idx["taskIds"], task_id]},
                )
            provider_dispatch.schedule_task(
                unit,
                owner,
                vault,
                task_id,
                planned_def,
                [a["assignmentId"] for a in new_assignments],
                now,
                unlimited_gemini=unlimited_gemini,
            )
            from .byok_credentials import reconcile_server_sealed_keys

            for prov in PROVIDERS:
                reconcile_server_sealed_keys(unit, owner, vault, prov)
            status_out = "needs_owner_consent" if blocked_executors else "saved"
            origin_url = _owner_ui_origin(self.oauth.config.consent_url)
            approval_extra = (
                {"approvalUrl": f"{origin_url}/tasks#task/{task_id}"} if blocked_executors else {}
            )
            return {
                "taskId": task_id,
                "status": status_out,
                "taskVersion": tv,
                "executionEpoch": ee,
                "definitionVersion": planned_def["definitionVersion"],
                "assignedProviders": [a["provider"] for a in new_assignments],
                "blockedProviders": list(blocked_executors.values()),
                **approval_extra,
            }

        return self.store.transact(write)

    def _enforce_rate_limits(self, unit, owner: str, task_id: str, now: int) -> None:
        for scope, target, window, limit in (
            ("task", task_id, _TRIGGER_TASK_WINDOW, _TRIGGER_TASK_LIMIT),
            ("owner", owner, _TRIGGER_OWNER_WINDOW, _TRIGGER_OWNER_LIMIT),
        ):
            path = orchestration_limit_path(owner, scope, target)
            row = unit.get(path) or {"ownerSubject": owner, "timestamps": []}
            kept = [ts for ts in row.get("timestamps", []) if ts > now - window]
            if len(kept) >= limit:
                raise ContractError("version_conflict")
            unit.put(path, {"ownerSubject": owner, "timestamps": [*kept, now]})

    def trigger_task_run(self, token: str, args: dict) -> dict:
        principal = self.oauth.authenticate(token)
        if not isinstance(args, dict) or not isinstance(args.get("taskId"), str):
            raise ContractError("malformed_request")
        task_id = args["taskId"]
        validate_schema("Identifier", task_id)
        providers_filter = args.get("providers")
        route_overrides = args.get("routeOverrides") or {}
        model_overrides = args.get("modelOverrides") or {}
        if (
            (providers_filter is not None and not isinstance(providers_filter, list))
            or not isinstance(route_overrides, dict)
            or not isinstance(model_overrides, dict)
            or any(r not in {"mcp", "api_key", "platform_trial"} for r in route_overrides.values())
        ):
            raise ContractError("malformed_request")
        owner, vault, cid = principal.owner_subject, principal.vault_id, principal.connection_id
        unlimited_gemini = (
            has_owner_unlimited_gemini_quota(owner)
            if gemini_trial_executor.trial_enabled()
            else False
        )

        def write(unit):
            now, _, _, registry, _, ident_row = self._context_and_registry(
                unit, principal, write=True
            )
            self._require_orchestrate(registry, ident_row, cid, now)
            require_visible(unit, owner, vault, task_id)
            meta, agent_row = self._task_meta(unit, owner, vault, task_id)
            def_row = definition_row(unit, owner, vault, task_id)
            if meta.get("status") != "active" or def_row is None:
                raise ContractError("version_conflict")
            defn = def_row["definition"]
            if defn["status"] != "active":
                raise ContractError("version_conflict")

            pending_blocked = (agent_row or {}).get("pendingConsentAssignments") or {}
            target_assignments = []
            blocked_results = []
            for aid in def_row["assignmentIds"]:
                arow = assigned_row(unit, owner, vault, task_id, aid)
                if arow is None or arow["assignment"]["status"] != "active":
                    continue
                a = arow["assignment"]
                if providers_filter is not None and a["provider"] not in providers_filter:
                    continue
                target_assignments.append(a)
            for prov, info in pending_blocked.items():
                if providers_filter is None or prov in providers_filter:
                    blocked_results.append(
                        {
                            "provider": prov,
                            "status": "needs_owner_consent",
                            "wakeStatus": "needs_owner_consent",
                            "approvalUrl": info["approvalUrl"],
                        }
                    )
            if not target_assignments:
                if blocked_results:
                    return {
                        "taskId": task_id,
                        "status": "needs_owner_consent",
                        "providers": blocked_results,
                    }
                raise ContractError("not_found")

            # Concurrency fence against active waiting/running manual intents
            queue = _queue(unit, owner, vault, task_id)
            target_ids = {a["assignmentId"] for a in target_assignments}
            active_requests = []
            for rid in queue["ids"]:
                prev = _intent(unit, owner, vault, task_id, rid)
                summary = _summary(unit, owner, vault, task_id, prev, now)
                if any(
                    e["stage"] in {"waiting", "running", "awaiting_confirmation"}
                    for e in summary["snapshot"]["executors"]
                ):
                    active_requests.append(rid)
                for ex in summary["snapshot"]["executors"]:
                    if ex["assignmentId"] in target_ids and ex["stage"] in {
                        "waiting",
                        "running",
                        "awaiting_confirmation",
                    }:
                        raise ContractError("version_conflict")
            if len(active_requests) >= MAX_PENDING:
                raise ContractError("version_conflict")

            self._enforce_rate_limits(unit, owner, task_id, now)

            # Resolve routes, models, and dispatchMode per target executor
            resolved_route = {}
            resolved_model = {}
            provider_feedback = []
            intent_assignments = []
            for a in sorted(target_assignments, key=lambda x: x["assignmentId"]):
                prov = a["provider"]
                wh_row = unit.get(webhook_path(owner, vault, prov))
                route, model_id = provider_dispatch.resolve_execution_route(
                    unit,
                    owner,
                    vault,
                    prov,
                    a,
                    manual_route=route_overrides.get(prov),
                    manual_model_id=model_overrides.get(prov),
                    unlimited_gemini=unlimited_gemini,
                )
                if route is None:
                    route = "mcp"
                resolved_route[prov] = route
                if model_id is not None:
                    resolved_model[prov] = model_id
                intent_assignments.append(
                    {
                        "assignmentId": a["assignmentId"],
                        "assignmentVersion": a["assignmentVersion"],
                        "executionRoute": route,
                        **({"modelId": model_id} if model_id else {}),
                    }
                )
                auto_wake = False
                if route == "api_key":
                    auto_wake = True
                elif route == "platform_trial":
                    from . import gemini_trial_executor

                    sk_row = unit.get(sealed_keys_path(owner, vault, prov))
                    cred_fp = a["credential"]["credentialFingerprint"]
                    has_sealed = bool(
                        sk_row
                        and sk_row.get("serverSealedAgentKeys")
                        and sk_row.get("kmsWrappedServerKey")
                        and sk_row.get("credentialFingerprint") == cred_fp
                    )
                    auto_wake = bool(
                        has_sealed and prov == "gemini" and gemini_trial_executor.trial_enabled()
                    )
                else:
                    auto_wake = bool(
                        wh_row and wh_row.get("configured") and wh_row.get("status") == "active"
                    )
                if not auto_wake and prov == "chatgpt" and work_events.configured():
                    work_route = unit.get(
                        work_events.route_path(owner, vault, a["credential"]["connectionId"])
                    )
                    if work_route and work_route["expiresAt"] > now:
                        auto_wake = True
                dispatch_mode = "auto_wake" if auto_wake else "conversational_pickup"
                wake_status = "dispatched" if auto_wake else "waiting_pickup"
                provider_feedback.append(
                    {
                        "provider": prov,
                        "assignmentId": a["assignmentId"],
                        "executionRoute": route,
                        "modelId": model_id,
                        "dispatchMode": dispatch_mode,
                        "wakeStatus": wake_status,
                    }
                )

            request_id = _op_id(
                "m4trig", [owner, vault, task_id, now, sorted(target_ids), os.urandom(16).hex()]
            )
            expires_at = now + _MANUAL_INTENT_SECONDS
            intent_target = {"expiresAt": expires_at, "assignments": intent_assignments}
            caller_sig_kid = ident_row["identity"]["agentSigningKeyId"]
            caller_enc_kid = ident_row["identity"]["agentEncryptionKeyId"]
            caller_agent_id = ident_row["identity"]["agentId"]
            with _ephemeral_agent_keys(
                unit,
                principal,
                expected_signing_kid=caller_sig_kid,
                expected_encryption_kid=caller_enc_kid,
            ) as keys:
                ctrl = _build_orchestration_control(
                    registry=registry,
                    owner=owner,
                    vault=vault,
                    task_id=task_id,
                    caller_connection_id=cid,
                    caller_agent_id=caller_agent_id,
                    signing_kid=caller_sig_kid,
                    signing_jwk=keys["agentSigningPrivateJwk"],
                    action="manual_intent",
                    expected_definition_version=defn["definitionVersion"],
                    task_version=defn["taskVersion"],
                    execution_epoch=defn["executionEpoch"],
                    now=now,
                    intent=intent_target,
                    operation_id=request_id,
                )
            verified = verify_agent_orchestration_control(
                ctrl,
                registry=registry,
                owner_subject=owner,
                vault_id=vault,
                task_id=task_id,
                caller_connection_id=cid,
                caller_agent_id=caller_agent_id,
                action="manual_intent",
                current_definition=defn,
                now=now,
                target_assignments=target_assignments,
            )
            receipt = {
                "contractVersion": CONTRACT_VERSION,
                "requestId": request_id,
                "taskId": task_id,
                "fingerprint": verified.fingerprint,
                "acceptedAt": now,
                "expiresAt": expires_at,
                "dispatchSupported": any(
                    p["dispatchMode"] == "auto_wake" for p in provider_feedback
                ),
                "continuation": "open_agent",
                "nativeScheduleAttested": False,
            }
            stored = {
                "taskId": task_id,
                "requestId": request_id,
                "control": ctrl,
                "controlKind": "agent_orchestration",
                "fingerprint": verified.fingerprint,
                "createdAt": now,
                "expiresAt": expires_at,
                "assignments": target_assignments,
                "bindings": {
                    a["assignmentId"]: center_reference(defn, a) for a in target_assignments
                },
                "progress": {
                    a["assignmentId"]: {
                        "stage": "waiting",
                        "claimedAt": None,
                        "runId": None,
                        "resultId": None,
                    }
                    for a in target_assignments
                },
                "routeOverrides": resolved_route,
                "modelOverrides": resolved_model,
                "cancelled": False,
                "receipt": receipt,
            }
            staged_jobs = provider_dispatch.manual(
                unit,
                target_assignments,
                receipt,
                route_overrides=route_overrides,
                model_overrides=model_overrides,
                allow_platform_trial=True,
                unlimited_gemini=unlimited_gemini,
            )
            unit.put(intent_path(owner, vault, task_id, request_id), stored)
            unit.put(queue_path(owner, vault, task_id), {"ids": [*active_requests, request_id]})
            return {
                "taskId": task_id,
                "requestId": request_id,
                "expiresAt": expires_at,
                "status": "needs_owner_consent"
                if blocked_results and not provider_feedback
                else "triggered",
                "providers": [*provider_feedback, *blocked_results],
                "_stagedWakePaths": staged_jobs,
            }

        result = self.store.transact(write)
        for job in result.pop("_stagedWakePaths", ()):
            provider_dispatch.dispatch(
                self.store,
                job,
                clock=self.clock,
                catalogue_factory=self._catalogue,
                user_vaults=self.user_vaults,
            )
        return result
