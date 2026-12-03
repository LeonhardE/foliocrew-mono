"""Durable public Agent identities; transport expiry never erases owner consent.

Enrollment remains explicitly gated until trusted first pairing is available.
No bearer, execution authority or private key is stored or issued here.
"""

import math
import time

from folioview_shared.encrypted.agent_credentials import (
    CREDENTIAL_BINDING_FIELDS,
    credential_status,
    require_current_credential,
)
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts, signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.encrypted.persistent_agents import (
    PERSISTENT_AGENT_PROFILE,
    initial_agent_identity,
    revoke_agent_identity,
    validate_persistent_schema,
    verify_agent_identity_binding,
)
from folioview_shared.encrypted.provider_connections import PROVIDERS
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.identity import owner_key

from .native_transport import USER_AUTHORITY_TRANSITION
from .oauth import MAX_CONNECTIONS, _row
from .store import (
    StoreUnavailable,
    document_path,
    private_resource_writer_fence_path,
    require_legacy_private_writer,
)
from .user_vault_authority import scoped_user_vaults
from .vaults import _current, identifier

MAX_IDENTITY_OPERATIONS = 2  # One enrollment and one terminal revocation.
_FIELDS = {"identity", "binding", "revocation", "operationCount"}
_MANAGED_FIELDS = _FIELDS | {"credentialLease", "credentialApproval"}
_BINDING = (
    "ownerSubject",
    "vaultId",
    "rootKeyId",
    "connectionId",
    "agentId",
    "clientId",
    "agentSigningKeyId",
    "agentEncryptionKeyId",
)


def snapshot(value):
    return strict_json_loads(canonical_json(value))


def identity_path(owner, vault, connection):
    return document_path("hub_agent_identities", owner, vault, connection)


def operation_path(owner, vault, operation):
    return document_path("hub_agent_identity_operations", owner, vault, operation)


def identity_history_path(owner, vault, connection, fingerprint):
    validate_schema("Digest", fingerprint)
    return document_path("hub_agent_identity_history", owner, vault, connection, fingerprint)


def require_managed_credential(row, *, now, audience=None, connection=None):
    """A disabled enrollment gate cannot undo an existing credential fence."""
    lease = row.get("credentialLease")
    if connection is not None:
        if connection.get("credentialMode") == "agent_owned" and lease is None:
            raise StoreUnavailable
        if lease is not None and connection.get("credentialMode") != "agent_owned":
            raise StoreUnavailable
    if lease is not None:
        from .agent_rollout import require_owner_allowed

        require_owner_allowed(row["identity"]["ownerSubject"], connection=connection)
        require_current_credential(
            lease, identity=row["identity"], audience=audience or lease["audience"], now=now
        )
    return row["identity"]


def stored_identity(unit, owner, vault, connection, *, binding_fingerprint=None):
    row = unit.get(identity_path(owner, vault, connection))
    if binding_fingerprint is not None:
        validate_schema("Digest", binding_fingerprint)
        if row is None or row.get("identity", {}).get("bindingFingerprint") != binding_fingerprint:
            history = unit.get(identity_history_path(owner, vault, connection, binding_fingerprint))
            if history is None:
                return None
            if type(history) is not dict or set(history) != {"record", "supersededAt"}:
                raise StoreUnavailable
            if type(history["supersededAt"]) is not int or history["supersededAt"] < 0:
                raise StoreUnavailable
            row = history["record"]
    if row is None:
        return None
    try:
        if type(row) is not dict or set(row) not in (_FIELDS, _MANAGED_FIELDS):
            raise StoreUnavailable
        identity = validate_persistent_schema("PersistentAgentIdentity", row["identity"])
        validate_schema("SignedObject", row["binding"])
        _, binding = _signed_parts(row["binding"])
        validate_persistent_schema("PersistentAgentBindingPayload", binding)
        if (
            identity["ownerSubject"] != owner
            or identity["vaultId"] != vault
            or identity["connectionId"] != connection
            or identity["bindingFingerprint"] != signing_input_fingerprint(row["binding"])
            or any(identity[k] != binding[k] for k in _BINDING)
            or identity["registeredAt"] != binding["issuedAt"]
            or binding["identityEpoch"] != 1
            or type(row["operationCount"]) is not int
        ):
            raise StoreUnavailable
        if set(row) == _MANAGED_FIELDS:
            lease = validate_persistent_schema("AgentCredentialLease", row["credentialLease"])
            validate_schema("SignedObject", row["credentialApproval"])
            _, approval = _signed_parts(row["credentialApproval"])
            validate_persistent_schema("AgentCredentialApproval", approval)
            credential_status(lease, now=lease["issuedAt"])
            if (
                lease["credentialFingerprint"]
                != signing_input_fingerprint(row["credentialApproval"])
                or any(
                    lease[k] != approval[k]
                    for k in lease
                    if k not in {"status", "credentialFingerprint"}
                )
                or any(
                    lease[k] != binding[k]
                    for k in CREDENTIAL_BINDING_FIELDS
                    if k != "bindingFingerprint"
                )
                or lease["bindingFingerprint"] != identity["bindingFingerprint"]
                or lease["issuedAt"] < identity["registeredAt"]
                or lease["status"] != identity["status"]
            ):
                raise StoreUnavailable
        if (
            binding_fingerprint is not None
            and identity["bindingFingerprint"] != binding_fingerprint
        ):
            raise StoreUnavailable
        if identity["status"] == "active":
            if (
                identity["identityEpoch"] != 1
                or row["revocation"] is not None
                or row["operationCount"] != 1
            ):
                raise StoreUnavailable
        else:
            validate_schema("SignedObject", row["revocation"])
            _, revoked = _signed_parts(row["revocation"])
            validate_persistent_schema("PersistentAgentRevocationPayload", revoked)
            if (
                identity["identityEpoch"] != 2
                or row["operationCount"] != MAX_IDENTITY_OPERATIONS
                or any(revoked[k] != identity[k] for k in _BINDING)
                or revoked["identityEpoch"] != 1
                or revoked["bindingFingerprint"] != identity["bindingFingerprint"]
                or identity["revokedAt"] < max(identity["registeredAt"], revoked["issuedAt"])
            ):
                raise StoreUnavailable
    except (ContractError, KeyError, TypeError):
        raise StoreUnavailable from None
    return row


def linked_connection(unit, owner, vault, connection, *, active=False):
    """Trust the owner-indexed original OAuth record, never just a client ID."""
    conn = _row(unit, "hub_oauth_connections", owner, connection)
    if conn is None:
        raise ContractError("not_found")
    index = _row(unit, "hub_oauth_owners", owner)
    if (
        conn.get("ownerSubject") != owner
        or conn.get("vaultId") != vault
        or conn.get("connectionId") != connection
        or conn.get("provider") not in PROVIDERS
        or conn.get("status") not in {"active", "revoked"}
        or index is None
        or index.get("ownerSubject") != owner
        or type(index.get("connectionIds")) is not list
        or len(index["connectionIds"]) > MAX_CONNECTIONS
        or connection not in index["connectionIds"]
    ):
        raise StoreUnavailable
    identifier(conn.get("clientId"))
    # OAuth's absolute transport expiry is deliberately not identity revocation.
    # The existing OAuth verifier still enforces it for all legacy access.
    if active and conn["status"] != "active":
        raise ContractError("key_authorization_required")
    return conn


class PersistentAgentService:
    def __init__(self, store, *, client_ids=(), clock=time.time, user_vaults=None):
        self.store, self.client_ids, self.clock = store, frozenset(client_ids), clock
        self.user_vaults = user_vaults if user_vaults is not None else scoped_user_vaults(store)

    def now(self):
        value = self.clock()
        if (
            type(value) not in {float, int}
            or not math.isfinite(value)
            or not 0 <= value <= 253402300799
        ):
            raise StoreUnavailable
        return int(value)

    def _vault_registry(self, unit, owner, vault_id, user_scope):
        if user_scope is None:
            if (
                owner == self.user_vaults.owner
                and unit.get(private_resource_writer_fence_path(owner)) is not None
            ):
                raise ContractError("source_unavailable")
            return _current(unit, owner, self.now(), vault_id)
        user_scope.require_current(unit, self.now())
        authority = user_scope.authority
        if (authority["ownerSubject"], authority["vaultId"]) != (owner, vault_id):
            raise ContractError("source_unavailable")
        return {**authority, "version": authority["vaultVersion"]}, user_scope.cursor.registry

    def _context(self, unit, uid, vault_id, connection, *, active=False, user_scope=None):
        owner = owner_key(uid)
        vault, registry = self._vault_registry(unit, owner, vault_id, user_scope)
        conn = linked_connection(unit, owner, vault_id, connection, active=active)
        if (
            user_scope is not None
            and conn.get(USER_AUTHORITY_TRANSITION)
            != user_scope.writer_fence["transitionFingerprint"]
        ):
            raise ContractError("key_authorization_required")
        return owner, vault, registry, conn

    def _receipt_owner(self, unit, uid, vault_id, connection):
        owner = owner_key(uid)
        if owner == self.user_vaults.owner:
            # A receipt was committed by the original authority. Its exact
            # stored operation and the Owner connection index bind this read.
            linked_connection(unit, owner, vault_id, connection)
        else:
            self._context(unit, uid, vault_id, connection)
        return owner

    def state(self, uid, vault_id, connection):
        identifier(vault_id)
        identifier(connection)
        user_scope = self.user_vaults.read(uid, vault_id)

        def read(unit):
            owner, _, _, conn = self._context(
                unit, uid, vault_id, connection, user_scope=user_scope
            )
            row = stored_identity(unit, owner, vault_id, connection)
            return {
                "contractVersion": CONTRACT_VERSION,
                "profile": PERSISTENT_AGENT_PROFILE,
                "identity": None if row is None else row["identity"],
                "binding": None if row is None else row["binding"],
                "revocation": None if row is None else row["revocation"],
                "connectionRevoked": conn["status"] == "revoked",
            }

        return self.store.transact(read)

    def receipt(self, uid, vault_id, connection, operation):
        for value in (vault_id, connection):
            identifier(value)
        validate_schema("OperationIdentifier", operation)

        def read(unit):
            owner = self._receipt_owner(unit, uid, vault_id, connection)
            saved = unit.get(operation_path(owner, vault_id, operation))
            if saved is None or saved["connectionId"] != connection:
                raise ContractError("not_found")
            return self._receipt(saved, owner, vault_id, connection, operation)

        return self.store.transact(read)

    def _receipt(self, saved, owner, vault, connection, operation):
        try:
            if type(saved) is not dict or set(saved) != {
                "ownerSubject",
                "vaultId",
                "connectionId",
                "operationId",
                "fingerprint",
                "command",
                "receipt",
            }:
                raise StoreUnavailable
            if (
                saved["ownerSubject"],
                saved["vaultId"],
                saved["connectionId"],
                saved["operationId"],
            ) != (owner, vault, connection, operation):
                raise StoreUnavailable
            if saved["fingerprint"] != signing_input_fingerprint(saved["command"]):
                raise StoreUnavailable
            result = saved["receipt"]
            if type(result) is not dict or set(result) != {
                "contractVersion",
                "profile",
                "operationId",
                "fingerprint",
                "identity",
            }:
                raise StoreUnavailable
            if (
                result["contractVersion"] != CONTRACT_VERSION
                or result["profile"] != PERSISTENT_AGENT_PROFILE
                or result["operationId"] != operation
                or result["fingerprint"] != saved["fingerprint"]
            ):
                raise StoreUnavailable
            identity = validate_persistent_schema("PersistentAgentIdentity", result["identity"])
            if (identity["ownerSubject"], identity["vaultId"], identity["connectionId"]) != (
                owner,
                vault,
                connection,
            ):
                raise StoreUnavailable
            return result
        except (ContractError, KeyError, TypeError):
            raise StoreUnavailable from None

    def command(self, uid, vault_id, connection, signed, operation, *, revoke=False):
        for value in (vault_id, connection):
            identifier(value)
        validate_schema("OperationIdentifier", operation)
        validate_schema("SignedObject", signed)
        _, payload = _signed_parts(signed)
        validate_persistent_schema(
            "PersistentAgentRevocationPayload" if revoke else "PersistentAgentBindingPayload",
            payload,
        )
        if payload["stableOperationId"] != operation:
            raise ContractError("recipient_binding_mismatch")
        fingerprint = signing_input_fingerprint(signed)

        def write(unit):
            owner, _, registry, conn = self._context(unit, uid, vault_id, connection)
            path = operation_path(owner, vault_id, operation)
            saved = unit.get(path)
            if saved is not None:
                # A retry returns the immutable original receipt, never reapplies
                # an old enrollment, even after revocation or command expiry.
                if saved.get("connectionId") != connection:
                    raise ContractError("idempotency_conflict")
                result = self._receipt(saved, owner, vault_id, connection, operation)
                if saved["fingerprint"] != fingerprint:
                    raise ContractError("idempotency_conflict")
                return result
            current = stored_identity(unit, owner, vault_id, connection)
            context = {
                "registry": registry,
                "owner_subject": owner,
                "vault_id": vault_id,
                "connection_id": connection,
                "client_id": conn["clientId"],
                "now": self.now(),
            }
            if revoke:
                if current is None:
                    raise ContractError("not_found")
                identity = revoke_agent_identity(
                    signed, current_identity=current["identity"], **context
                )
                row = {
                    **current,
                    "identity": identity,
                    "revocation": snapshot(signed),
                    "operationCount": 2,
                }
                if "credentialLease" in row:
                    row["credentialLease"] = {**row["credentialLease"], "status": "revoked"}
            else:
                from .provider_connections import slot_path

                require_legacy_private_writer(unit, owner)
                if unit.get(slot_path(owner, conn["provider"])) is not None:
                    raise ContractError("version_conflict")
                if conn.get("credentialMode") == "agent_owned":
                    raise ContractError("version_conflict")
                if conn["status"] != "active" or conn["clientId"] not in self.client_ids:
                    raise ContractError("key_authorization_required")
                verified = verify_agent_identity_binding(
                    signed, agent_id=payload["agentId"], **context
                )
                identity = initial_agent_identity(
                    verified, current_identity=None if current is None else current["identity"]
                )
                row = {
                    "identity": identity,
                    "binding": snapshot(signed),
                    "revocation": None,
                    "operationCount": 1,
                }
            result = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PERSISTENT_AGENT_PROFILE,
                "operationId": operation,
                "fingerprint": fingerprint,
                "identity": identity,
            }
            unit.put(identity_path(owner, vault_id, connection), row)
            unit.put(
                path,
                {
                    "ownerSubject": owner,
                    "vaultId": vault_id,
                    "connectionId": connection,
                    "operationId": operation,
                    "fingerprint": fingerprint,
                    "command": snapshot(signed),
                    "receipt": result,
                },
            )
            return result

        return self.store.transact(write)
