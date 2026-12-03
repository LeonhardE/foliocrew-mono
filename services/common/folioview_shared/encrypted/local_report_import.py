"""Owner-encrypted manual local report import contract (ChatGPT Free fallback).

Encrypts pasted local reports directly to Owner device_enc + recovery_enc keys
under provider='chatgpt' and triggerKind='manual_local_import', never using
agent_enc recipients or server plaintext storage.
"""

from __future__ import annotations

import copy
import hashlib
import json
from dataclasses import dataclass
from functools import lru_cache
from importlib.resources import files

from jsonschema import Draft202012Validator
from jwcrypto import jwe

from .authority import VerifiedRegistry
from .constants import (
    CONTRACT_VERSION,
    MAX_CARRIER_BYTES,
    MAX_CONTEXT_BYTES,
    PRIVATE_BYTE_LIMITS,
)
from .crypto import (
    _private_key,
    _public_key,
    _signed_parts,
    sign_jws,
    signing_input_fingerprint,
    verify_jws,
)
from .errors import ContractError
from .jsonutil import b64url_decode, canonical_json, strict_json_loads
from .private import _result
from .schema import load_schema, validate_schema

LOCAL_REPORT_IMPORT_PROFILE = "folioview.local-report-import.v1"
LOCAL_REPORT_IMPORT_PROVIDER = "chatgpt"
LOCAL_REPORT_IMPORT_TRIGGER_KIND = "manual_local_import"
LOCAL_IMPORT_JWE_HEADER = {
    "alg": "ECDH-ES+A256KW",
    "enc": "A256GCM",
    "typ": "fv-local-import+jwe",
    "cty": "application/json",
}
_ALGORITHMS = ["ECDH-ES+A256KW", "A256GCM"]
_SCHEMAS = frozenset(
    {
        "LocalReportImportRecipient",
        "LocalReportImportContext",
        "LocalReportImportProofPayload",
        "LocalReportImportCarrier",
        "LocalReportImportPrivatePayload",
        "LocalReportImportAttribution",
    }
)


def _digest(value: object) -> str:
    return hashlib.sha256(canonical_json(value)).hexdigest()


@lru_cache(maxsize=1)
def _document():
    document = json.loads(files(__package__).joinpath("local_report_import.json").read_text())
    legacy = load_schema("Identifier")["$defs"]
    if set(document["$defs"]) & set(legacy):
        raise RuntimeError("Local report import schema name collision")
    document["$defs"] = {**legacy, **document["$defs"]}
    Draft202012Validator.check_schema(document)
    return document


def load_local_report_import_schema(name: str) -> dict:
    if type(name) is not str or name not in _SCHEMAS:
        raise ContractError("malformed_request")
    document = copy.deepcopy(_document())
    document["$ref"] = "#/$defs/" + name
    return document


@lru_cache(maxsize=8)
def _validator(name: str) -> Draft202012Validator:
    return Draft202012Validator(load_local_report_import_schema(name))


def validate_local_report_import_schema(name: str, value: object) -> dict:
    try:
        maximum = (
            MAX_CARRIER_BYTES
            if name == "LocalReportImportCarrier"
            else (
                PRIVATE_BYTE_LIMITS["result_revision"]
                if name == "LocalReportImportPrivatePayload"
                else MAX_CONTEXT_BYTES
            )
        )
        if len(canonical_json(value)) > maximum:
            raise ContractError("payload_too_large")
        if next(_validator(name).iter_errors(value), None) is not None:
            raise ContractError("malformed_request")
        return strict_json_loads(canonical_json(value), max_bytes=maximum)
    except ContractError:
        raise
    except (TypeError, ValueError, RecursionError):
        raise ContractError("malformed_request") from None


def local_import_result_id(
    owner_subject: str, vault_id: str, task_id: str, stable_operation_id: str
) -> str:
    validate_schema("Identifier", owner_subject)
    validate_schema("Identifier", vault_id)
    validate_schema("Identifier", task_id)
    validate_schema("OperationIdentifier", stable_operation_id)
    return "lresult_" + _digest([owner_subject, vault_id, task_id, stable_operation_id])


def validate_local_report_import_context(value: object) -> dict:
    context = validate_local_report_import_schema("LocalReportImportContext", value)
    expected_id = local_import_result_id(
        context["ownerSubject"],
        context["vaultId"],
        context["taskId"],
        context["stableOperationId"],
    )
    if context["objectId"] != expected_id:
        raise ContractError("recipient_binding_mismatch")
    recipients = context["recipients"]
    ids = [r["keyId"] for r in recipients]
    if ids != sorted(set(ids)):
        raise ContractError("recipient_binding_mismatch")
    roles = {r["role"] for r in recipients}
    if roles != {"device_enc", "recovery_enc"}:
        raise ContractError("recipient_binding_mismatch")
    return context


def validate_local_report_import_private(value: object, *, context: dict) -> dict:
    try:
        checked_context = validate_local_report_import_context(context)
        wrapped = validate_local_report_import_schema("LocalReportImportPrivatePayload", value)
        if wrapped["objectId"] != checked_context["objectId"]:
            raise ContractError("private_schema_invalid")
        if len(canonical_json(wrapped)) > PRIVATE_BYTE_LIMITS["result_revision"]:
            raise ContractError("private_schema_invalid")
        _result(wrapped["payload"])
        return wrapped
    except (ContractError, KeyError, TypeError, ValueError):
        raise ContractError("private_schema_invalid") from None


def validate_local_report_import_jwe(encrypted: object, *, context: dict) -> dict:
    checked_context = validate_local_report_import_context(context)
    validate_schema("JWE", encrypted)
    if (
        strict_json_loads(b64url_decode(encrypted["protected"], max_bytes=1024), max_bytes=1024)
        != LOCAL_IMPORT_JWE_HEADER
    ):
        raise ContractError("unsupported_profile")
    if b64url_decode(encrypted["aad"], max_bytes=MAX_CONTEXT_BYTES) != canonical_json(
        checked_context
    ):
        raise ContractError("recipient_binding_mismatch")
    b64url_decode(encrypted["iv"], exact_bytes=12)
    b64url_decode(encrypted["tag"], exact_bytes=16)
    b64url_decode(encrypted["ciphertext"], max_bytes=PRIVATE_BYTE_LIMITS["result_revision"])
    if [r["header"]["kid"] for r in encrypted["recipients"]] != [
        r["keyId"] for r in checked_context["recipients"]
    ]:
        raise ContractError("recipient_binding_mismatch")
    for recipient in encrypted["recipients"]:
        _public_key(recipient["header"]["epk"])
        b64url_decode(recipient["encrypted_key"], exact_bytes=40)
    return copy.deepcopy(encrypted)


def seal_local_report_import(
    result_content: dict,
    recipient_public_keys: dict[str, dict],
    *,
    context: dict,
    device_signing_private_key,
) -> dict:
    """Trusted Owner client primitive for encrypting a locally pasted ChatGPT report."""
    checked_context = validate_local_report_import_context(context)
    wrapped = validate_local_report_import_private(
        {
            "privateSchemaVersion": 1,
            "profile": LOCAL_REPORT_IMPORT_PROFILE,
            "objectId": checked_context["objectId"],
            "objectType": "result_revision",
            "revision": 1,
            "payload": result_content,
        },
        context=checked_context,
    )
    expected_ids = [r["keyId"] for r in checked_context["recipients"]]
    if set(recipient_public_keys) != set(expected_ids):
        raise ContractError("recipient_binding_mismatch")
    signing = _private_key(device_signing_private_key)
    if signing.thumbprint() != checked_context["deviceSigningKeyId"]:
        raise ContractError("key_authorization_required")
    try:
        message = jwe.JWE(
            canonical_json(wrapped),
            protected=canonical_json(LOCAL_IMPORT_JWE_HEADER).decode(),
            aad=canonical_json(checked_context),
            algs=_ALGORITHMS,
        )
        for kid in expected_ids:
            key = _public_key(recipient_public_keys[kid])
            if key.thumbprint() != kid:
                raise ContractError("recipient_binding_mismatch")
            message.add_recipient(key, header={"kid": kid})
        encrypted = strict_json_loads(message.serialize(compact=False), max_bytes=MAX_CARRIER_BYTES)
        if "recipients" not in encrypted:
            encrypted["recipients"] = [
                {"header": encrypted.pop("header"), "encrypted_key": encrypted.pop("encrypted_key")}
            ]
    except ContractError:
        raise
    except Exception:
        raise ContractError("invalid_envelope") from None
    validate_local_report_import_jwe(encrypted, context=checked_context)
    proof = sign_jws(
        {
            "contractVersion": CONTRACT_VERSION,
            "profile": LOCAL_REPORT_IMPORT_PROFILE,
            "artifactType": "local_report_import",
            "context": checked_context,
            "ciphertextDigest": _digest(encrypted),
        },
        signing,
        typ="fv-control+jws",
    )
    return validate_local_report_import_schema(
        "LocalReportImportCarrier",
        {
            "contractVersion": CONTRACT_VERSION,
            "profile": LOCAL_REPORT_IMPORT_PROFILE,
            "proof": proof,
            "jwe": encrypted,
        },
    )


def inspect_local_report_import_carrier(value: object) -> tuple[dict, dict]:
    """Detached structural parse only; does not verify signer or registry state."""
    carrier = validate_local_report_import_schema("LocalReportImportCarrier", value)
    _, payload = _signed_parts(carrier["proof"], max_bytes=MAX_CONTEXT_BYTES * 4)
    proof_payload = validate_local_report_import_schema("LocalReportImportProofPayload", payload)
    context = validate_local_report_import_context(proof_payload["context"])
    if proof_payload["ciphertextDigest"] != _digest(carrier["jwe"]):
        raise ContractError("recipient_binding_mismatch")
    validate_local_report_import_jwe(carrier["jwe"], context=context)
    return carrier, context


@dataclass(frozen=True)
class VerifiedLocalReportImport:
    _carrier: bytes
    _context: bytes
    fingerprint: str
    _attribution: bytes

    @property
    def carrier(self) -> dict:
        return strict_json_loads(self._carrier, max_bytes=MAX_CARRIER_BYTES)

    @property
    def context(self) -> dict:
        return strict_json_loads(self._context, max_bytes=MAX_CONTEXT_BYTES)

    @property
    def attribution(self) -> dict:
        return strict_json_loads(self._attribution, max_bytes=MAX_CONTEXT_BYTES)


def verify_local_report_import_carrier(
    value: object,
    *,
    registry: VerifiedRegistry,
    owner_subject: str,
    vault_id: str,
    task_id: str,
    task_version: int,
    execution_epoch: int,
    recipient_key_ids: tuple[str, ...] | list[str],
    now: int,
    purpose: str = "new_import",
) -> VerifiedLocalReportImport:
    """Verify Owner-signed local report import carrier under current or historical registry."""
    if type(now) is not int or now < 0:
        raise ContractError("malformed_request")
    if not isinstance(registry, VerifiedRegistry) or purpose not in {"new_import", "owner_history"}:
        raise ContractError("key_authorization_required")
    validate_schema("Identifier", owner_subject)
    validate_schema("Identifier", vault_id)
    validate_schema("Identifier", task_id)
    if (
        type(task_version) is not int
        or task_version < 1
        or type(execution_epoch) is not int
        or execution_epoch < 1
    ):
        raise ContractError("malformed_request")
    carrier, context = inspect_local_report_import_carrier(value)
    if (
        registry.owner_subject != owner_subject
        or registry.vault_id != vault_id
        or context["ownerSubject"] != owner_subject
        or context["vaultId"] != vault_id
        or context["rootKeyId"] != registry.root_key_id
        or context["taskId"] != task_id
        or context["taskVersion"] != task_version
        or context["executionEpoch"] != execution_epoch
        or [r["keyId"] for r in context["recipients"]] != list(recipient_key_ids)
    ):
        raise ContractError("recipient_binding_mismatch")
    if (
        registry.checkpoint_history.get(context["registrySequence"]) != context["checkpointDigest"]
        or context["keyEpoch"] > registry.key_epoch
    ):
        raise ContractError("registry_conflict")
    if context["issuedAt"] > now:
        raise ContractError("key_authorization_required")
    if purpose == "new_import" and (
        context["registrySequence"] != registry.registry_sequence
        or context["checkpointDigest"] != registry.checkpoint_digest
        or context["keyEpoch"] != registry.key_epoch
        or context["issuedAt"] < max(registry.issued_at, now - 300)
    ):
        raise ContractError("registry_conflict")
    when = context["issuedAt"] if purpose == "owner_history" else now
    device = registry.cert(
        context["deviceSigningKeyId"], role="device_sig", connection_id=None, now=when
    )
    if "object_write" not in device["capabilities"] or context["issuedAt"] < device["notBefore"]:
        raise ContractError("key_authorization_required")
    for recipient in context["recipients"]:
        registry.cert(recipient["keyId"], role=recipient["role"], connection_id=None, now=when)
    proof_payload = verify_jws(
        carrier["proof"],
        device["publicJwk"],
        typ="fv-control+jws",
        expected_kid=device["keyId"],
    )
    validate_local_report_import_schema("LocalReportImportProofPayload", proof_payload)
    if proof_payload["ciphertextDigest"] != _digest(carrier["jwe"]):
        raise ContractError("recipient_binding_mismatch")
    fingerprint = signing_input_fingerprint(carrier["proof"])
    attribution = validate_local_report_import_schema(
        "LocalReportImportAttribution",
        {
            "contractVersion": CONTRACT_VERSION,
            "profile": LOCAL_REPORT_IMPORT_PROFILE,
            "ownerSubject": owner_subject,
            "vaultId": vault_id,
            "taskId": task_id,
            "taskVersion": task_version,
            "executionEpoch": execution_epoch,
            "resultId": context["objectId"],
            "provider": LOCAL_REPORT_IMPORT_PROVIDER,
            "triggerKind": LOCAL_REPORT_IMPORT_TRIGGER_KIND,
            "stableOperationId": context["stableOperationId"],
            "deviceSigningKeyId": context["deviceSigningKeyId"],
            "envelopeFingerprint": fingerprint,
            "importedAt": context["issuedAt"],
        },
    )
    return VerifiedLocalReportImport(
        canonical_json(carrier),
        canonical_json(context),
        fingerprint,
        canonical_json(attribution),
    )


def open_local_report_import(encrypted_or_carrier: dict, private_key, *, context: dict) -> dict:
    """Decrypt a verified local report import with an Owner device_enc or recovery_enc key."""
    checked_context = validate_local_report_import_context(context)
    encrypted = (
        encrypted_or_carrier["jwe"]
        if type(encrypted_or_carrier) is dict and "jwe" in encrypted_or_carrier
        else encrypted_or_carrier
    )
    validate_local_report_import_jwe(encrypted, context=checked_context)
    key = _private_key(private_key)
    if key.thumbprint() not in {r["keyId"] for r in checked_context["recipients"]}:
        raise ContractError("decryption_failed")
    try:
        message = jwe.JWE(algs=_ALGORITHMS)
        message.deserialize(json.dumps(encrypted))
        message.decrypt(key)
        wrapped = strict_json_loads(
            message.payload, max_bytes=PRIVATE_BYTE_LIMITS["result_revision"]
        )
    except Exception:
        raise ContractError("decryption_failed") from None
    return validate_local_report_import_private(wrapped, context=checked_context)["payload"]
