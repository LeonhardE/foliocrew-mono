"""Dual-envelope HKDF-SHA256 + AES-256-GCM slot key sealing helpers.

Neither envelope embeds its wrapping key (K_token or KMS DEK). Consumers must
independently authenticate the caller, slot, and registry before unsealing
keys transiently in request-scoped RAM.
"""

from __future__ import annotations

import copy
import json
import os
from functools import lru_cache
from importlib.resources import files

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from jsonschema import Draft202012Validator

from .constants import CONTRACT_VERSION
from .crypto import _private_key, jwk_thumbprint
from .errors import ContractError
from .jsonutil import b64url_decode, b64url_encode, canonical_json, strict_json_loads
from .provider_connections import provider_slot_id
from .schema import load_schema, validate_schema

TOKEN_SEALED_AGENT_KEYS_PROFILE = "folioview.token-sealed-agent-keys.v1"
SERVER_SEALED_AGENT_KEYS_PROFILE = "folioview.server-sealed-agent-keys.v1"
SEALED_AGENT_KEYS_KDF = "HKDF-SHA256"
SEALED_AGENT_KEYS_CIPHER = "AES-256-GCM"
_MAX_SEALED_BYTES = 16_384
_SCHEMAS = frozenset(
    {
        "SealedPrivateJWK",
        "SealedAgentKeysPayload",
        "TokenSealedAgentKeysEnvelope",
        "ServerSealedAgentKeysEnvelope",
    }
)


@lru_cache(maxsize=1)
def _document():
    document = json.loads(files(__package__).joinpath("sealed_agent_keys.json").read_text())
    legacy = load_schema("Identifier")["$defs"]
    if set(document["$defs"]) & set(legacy):
        raise RuntimeError("Sealed agent keys schema name collision")
    document["$defs"] = {**legacy, **document["$defs"]}
    Draft202012Validator.check_schema(document)
    return document


def load_sealed_agent_keys_schema(name: str) -> dict:
    if type(name) is not str or name not in _SCHEMAS:
        raise ContractError("malformed_request")
    document = copy.deepcopy(_document())
    document["$ref"] = "#/$defs/" + name
    return document


@lru_cache(maxsize=8)
def _validator(name: str) -> Draft202012Validator:
    return Draft202012Validator(load_sealed_agent_keys_schema(name))


def validate_sealed_agent_keys_schema(name: str, value: object) -> dict:
    try:
        if len(canonical_json(value)) > _MAX_SEALED_BYTES:
            raise ContractError("payload_too_large")
        if next(_validator(name).iter_errors(value), None) is not None:
            raise ContractError("malformed_request")
        return copy.deepcopy(value)
    except ContractError:
        raise
    except (TypeError, ValueError, RecursionError):
        raise ContractError("malformed_request") from None


def _require_wrapping_key(wrapping_key: object) -> bytes:
    if type(wrapping_key) is not bytes or len(wrapping_key) != 32:
        raise ContractError("untrusted_key")
    return wrapping_key


def _validate_private_jwk(jwk_dict: dict, expected_kid: str) -> dict:
    key = _private_key(jwk_dict)
    public = {k: jwk_dict[k] for k in ("kty", "crv", "x", "y")}
    if jwk_thumbprint(public) != expected_kid or key.thumbprint() != expected_kid:
        raise ContractError("recipient_binding_mismatch")
    return copy.deepcopy(jwk_dict)


def _validate_payload(payload: object) -> dict:
    checked = validate_sealed_agent_keys_schema("SealedAgentKeysPayload", payload)
    if checked["agentSigningKeyId"] == checked["agentEncryptionKeyId"]:
        raise ContractError("recipient_binding_mismatch")
    _validate_private_jwk(checked["agentSigningPrivateJwk"], checked["agentSigningKeyId"])
    _validate_private_jwk(checked["agentEncryptionPrivateJwk"], checked["agentEncryptionKeyId"])
    return checked


def _token_aad(
    *, owner_subject: str, vault_id: str, connection_id: str, credential_fingerprint: str
) -> dict:
    validate_schema("Identifier", owner_subject)
    validate_schema("Identifier", vault_id)
    validate_schema("Identifier", connection_id)
    validate_schema("Digest", credential_fingerprint)
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": TOKEN_SEALED_AGENT_KEYS_PROFILE,
        "ownerSubject": owner_subject,
        "vaultId": vault_id,
        "connectionId": connection_id,
        "credentialFingerprint": credential_fingerprint,
    }


def _server_aad(
    *,
    owner_subject: str,
    vault_id: str,
    provider: str,
    slot_id: str,
    credential_fingerprint: str,
) -> dict:
    expected_slot = provider_slot_id(owner_subject, provider)
    validate_schema("Identifier", vault_id)
    validate_schema("Identifier", slot_id)
    validate_schema("Digest", credential_fingerprint)
    if slot_id != expected_slot:
        raise ContractError("recipient_binding_mismatch")
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": SERVER_SEALED_AGENT_KEYS_PROFILE,
        "ownerSubject": owner_subject,
        "vaultId": vault_id,
        "provider": provider,
        "slotId": slot_id,
        "credentialFingerprint": credential_fingerprint,
    }


def _derive_key(wrapping_key: bytes, salt: bytes, profile: str) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        info=profile.encode("utf-8"),
    ).derive(wrapping_key)


def _seal(payload: object, *, wrapping_key: object, aad: dict, schema_name: str) -> dict:
    key_bytes = _require_wrapping_key(wrapping_key)
    checked = _validate_payload(payload)
    salt = os.urandom(32)
    iv = os.urandom(12)
    derived = _derive_key(key_bytes, salt, aad["profile"])
    ct_and_tag = AESGCM(derived).encrypt(iv, canonical_json(checked), canonical_json(aad))
    envelope = {
        **aad,
        "kdf": SEALED_AGENT_KEYS_KDF,
        "cipher": SEALED_AGENT_KEYS_CIPHER,
        "salt": b64url_encode(salt),
        "iv": b64url_encode(iv),
        "ciphertext": b64url_encode(ct_and_tag[:-16]),
        "tag": b64url_encode(ct_and_tag[-16:]),
    }
    return validate_sealed_agent_keys_schema(schema_name, envelope)


def _unseal(envelope: object, *, wrapping_key: object, aad: dict, schema_name: str) -> dict:
    key_bytes = _require_wrapping_key(wrapping_key)
    checked = validate_sealed_agent_keys_schema(schema_name, envelope)
    if any(checked[field] != expected for field, expected in aad.items()):
        raise ContractError("recipient_binding_mismatch")
    salt = b64url_decode(checked["salt"], exact_bytes=32)
    iv = b64url_decode(checked["iv"], exact_bytes=12)
    ciphertext = b64url_decode(checked["ciphertext"], max_bytes=_MAX_SEALED_BYTES)
    tag = b64url_decode(checked["tag"], exact_bytes=16)
    derived = _derive_key(key_bytes, salt, aad["profile"])
    try:
        plaintext = AESGCM(derived).decrypt(iv, ciphertext + tag, canonical_json(aad))
        decoded = strict_json_loads(plaintext, max_bytes=_MAX_SEALED_BYTES)
        if canonical_json(decoded) != plaintext:
            raise ContractError("decryption_failed")
        return _validate_payload(decoded)
    except ContractError:
        raise
    except Exception:
        raise ContractError("decryption_failed") from None


def validate_token_sealed_agent_keys(
    envelope: object,
    *,
    owner_subject: str,
    vault_id: str,
    connection_id: str,
    credential_fingerprint: str,
) -> dict:
    """Validate structure and exact connection binding of a token-sealed slot key envelope."""
    aad = _token_aad(
        owner_subject=owner_subject,
        vault_id=vault_id,
        connection_id=connection_id,
        credential_fingerprint=credential_fingerprint,
    )
    checked = validate_sealed_agent_keys_schema("TokenSealedAgentKeysEnvelope", envelope)
    if any(checked[field] != expected for field, expected in aad.items()):
        raise ContractError("recipient_binding_mismatch")
    b64url_decode(checked["salt"], exact_bytes=32)
    b64url_decode(checked["iv"], exact_bytes=12)
    b64url_decode(checked["ciphertext"], max_bytes=_MAX_SEALED_BYTES)
    b64url_decode(checked["tag"], exact_bytes=16)
    return checked


def validate_server_sealed_agent_keys(
    envelope: object,
    *,
    owner_subject: str,
    vault_id: str,
    provider: str,
    slot_id: str,
    credential_fingerprint: str,
) -> dict:
    """Validate structure and exact slot binding of a server-sealed slot key envelope."""
    aad = _server_aad(
        owner_subject=owner_subject,
        vault_id=vault_id,
        provider=provider,
        slot_id=slot_id,
        credential_fingerprint=credential_fingerprint,
    )
    checked = validate_sealed_agent_keys_schema("ServerSealedAgentKeysEnvelope", envelope)
    if any(checked[field] != expected for field, expected in aad.items()):
        raise ContractError("recipient_binding_mismatch")
    b64url_decode(checked["salt"], exact_bytes=32)
    b64url_decode(checked["iv"], exact_bytes=12)
    b64url_decode(checked["ciphertext"], max_bytes=_MAX_SEALED_BYTES)
    b64url_decode(checked["tag"], exact_bytes=16)
    return checked


def seal_token_agent_keys(
    payload: object,
    *,
    wrapping_key: bytes,
    owner_subject: str,
    vault_id: str,
    connection_id: str,
    credential_fingerprint: str,
) -> dict:
    """Seal per-connection agent private keys under a 256-bit token-family key."""
    aad = _token_aad(
        owner_subject=owner_subject,
        vault_id=vault_id,
        connection_id=connection_id,
        credential_fingerprint=credential_fingerprint,
    )
    return _seal(
        payload,
        wrapping_key=wrapping_key,
        aad=aad,
        schema_name="TokenSealedAgentKeysEnvelope",
    )


def unseal_token_agent_keys(
    envelope: object,
    *,
    wrapping_key: bytes,
    owner_subject: str,
    vault_id: str,
    connection_id: str,
    credential_fingerprint: str,
) -> dict:
    """Unseal per-connection agent private keys and verify payload key thumbprints."""
    aad = _token_aad(
        owner_subject=owner_subject,
        vault_id=vault_id,
        connection_id=connection_id,
        credential_fingerprint=credential_fingerprint,
    )
    return _unseal(
        envelope,
        wrapping_key=wrapping_key,
        aad=aad,
        schema_name="TokenSealedAgentKeysEnvelope",
    )


def seal_server_agent_keys(
    payload: object,
    *,
    wrapping_key: bytes,
    owner_subject: str,
    vault_id: str,
    provider: str,
    slot_id: str,
    credential_fingerprint: str,
) -> dict:
    """Seal slot agent private keys under a 256-bit DEK for scheduled BYOK/trial runs."""
    aad = _server_aad(
        owner_subject=owner_subject,
        vault_id=vault_id,
        provider=provider,
        slot_id=slot_id,
        credential_fingerprint=credential_fingerprint,
    )
    return _seal(
        payload,
        wrapping_key=wrapping_key,
        aad=aad,
        schema_name="ServerSealedAgentKeysEnvelope",
    )


def unseal_server_agent_keys(
    envelope: object,
    *,
    wrapping_key: bytes,
    owner_subject: str,
    vault_id: str,
    provider: str,
    slot_id: str,
    credential_fingerprint: str,
) -> dict:
    """Unseal slot agent private keys and verify payload key thumbprints."""
    aad = _server_aad(
        owner_subject=owner_subject,
        vault_id=vault_id,
        provider=provider,
        slot_id=slot_id,
        credential_fingerprint=credential_fingerprint,
    )
    return _unseal(
        envelope,
        wrapping_key=wrapping_key,
        aad=aad,
        schema_name="ServerSealedAgentKeysEnvelope",
    )
