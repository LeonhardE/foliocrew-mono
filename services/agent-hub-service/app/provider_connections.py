"""Reviewed unique-provider cutover in the existing Hub transaction/store.

No automatic account migration, permission union, content rewrite or scheduling.
The write gate is independent of permanent fences on already installed slots.
"""

import copy
import secrets

from folioview_shared.encrypted.agent_credentials import (
    AGENT_CREDENTIAL_PROFILE,
    approve_credential,
)
from folioview_shared.encrypted.batch_activation import (
    PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
    validate_activation_context_batch_request,
    validate_activation_context_batch_response,
)
from folioview_shared.encrypted.budgets import check_read_response
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts, signing_input_fingerprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json
from folioview_shared.encrypted.persistent_agents import (
    initial_agent_identity,
    validate_persistent_schema,
    verify_agent_identity_binding,
)
from folioview_shared.encrypted.provider_connections import (
    PROVIDER_CONNECTION_PROFILE,
    PROVIDERS,
    check_provider_operation_replay,
    prepare_provider_activation,
    prepare_provider_disconnect,
    provider_slot_id,
    require_current_provider_credential,
    validate_provider_connection_schema,
    validate_provider_slot,
)
from folioview_shared.encrypted.resource_consents import (
    RESOURCE_CONSENT_PROFILE,
    approve_resource_consent,
    validate_resource_consent_schema,
)
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.encrypted.sealed_agent_keys import validate_server_sealed_agent_keys
from folioview_shared.encrypted.task_center import EXECUTION_ROUTES
from folioview_shared.identity import owner_key

from .agent_credentials import AgentCredentialService
from .fences import fence_path, require_current_bindings
from .native_transport import USER_AUTHORITY_TRANSITION, NativeConnectionOwnerService
from .oauth import MAX_CONNECTIONS, prune_revoked_connection_ids
from .persistent_agents import (
    identity_history_path,
    identity_path,
    linked_connection,
    snapshot,
    stored_identity,
)
from .preparations import source_versions
from .resource_consents import ResourceConsentService
from .store import (
    StoreUnavailable,
    document_path,
    private_resource_writer_fence_path,
    require_legacy_archive_reader,
    require_legacy_private_writer,
)
from .vaults import _current, _response, identifier

SUMMARY_PROFILE = "folioview.provider-connection-summary.v1"
DISPLAY_PROFILE = "folioview.provider-connection-display.v1"
ALL_PROVIDERS = ("muse", "chatgpt", "claude", "gemini")
LEGACY_PROVIDERS = ("muse", "chatgpt")
MAX_EXPIRES_SECONDS = 180 * 86400


def _provider_projection(row, records, blockers):
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": PROVIDER_CONNECTION_PROFILE,
        "slot": None if row is None else row["slot"],
        "retainedSelections": [] if row is None else row["retainedSelections"],
        "retirementCandidates": [r["reference"] for r in records],
        "legacyBlockers": blockers,
        "requiresFreshGrants": True,
    }


def slot_path(owner, provider):
    return document_path("hub_provider_slots", owner, provider_slot_id(owner, provider))


def operation_path(owner, vault, provider, operation):
    validate_schema("OperationIdentifier", operation)
    return document_path("hub_provider_slot_operations", owner, vault, provider, operation)


def sealed_keys_path(owner, vault, provider):
    identifier(vault)
    return document_path(
        "hub_provider_sealed_keys", owner, vault, provider_slot_id(owner, provider)
    )


def route_pref_path(owner, vault, provider):
    identifier(vault)
    return document_path(
        "hub_provider_route_prefs", owner, vault, provider_slot_id(owner, provider)
    )


def api_key_path(owner, vault, provider):
    identifier(vault)
    return document_path("hub_provider_api_keys", owner, vault, provider_slot_id(owner, provider))


def webhook_path(owner, vault, provider):
    identifier(vault)
    return document_path("hub_provider_webhooks", owner, vault, provider_slot_id(owner, provider))


def command_identity(command):
    """JWS signature variants keep identity; opaque activation/review stay exact."""
    value = snapshot(command)
    value["approval"] = signing_input_fingerprint(value["approval"])
    child = value.get("credential")
    if type(child) is dict:
        for field in ("binding", "approval"):
            if field in child:
                child[field] = signing_input_fingerprint(child[field])
    return canonical_json(value)


def stored_slot(unit, owner, vault, provider):
    row = unit.get(slot_path(owner, provider))
    if row is None:
        return None
    if type(row) is dict and type(row.get("slot")) is dict and row["slot"].get("vaultId") != vault:
        raise ContractError("version_conflict")
    try:
        if type(row) is not dict or set(row) != {"slot", "retainedSelections", "operationId"}:
            raise StoreUnavailable
        validate_provider_slot(row["slot"], owner_subject=owner, vault_id=vault, provider=provider)
        validate_schema("OperationIdentifier", row["operationId"])
        if type(row["retainedSelections"]) is not list or len(row["retainedSelections"]) > 100:
            raise StoreUnavailable
        for selection in row["retainedSelections"]:
            validate_provider_connection_schema("ProviderTaskSelection", selection)
    except (ContractError, KeyError, TypeError):
        raise StoreUnavailable from None
    return row


def _activation_slot(unit, owner, row, records, transition):
    if row is None or transition is None:
        return row
    slot = row["slot"]
    current = slot["currentCredential"]
    if current is None:
        return {**row, "retainedSelections": []}
    if any(entry["reference"] == current for entry in records):
        return row
    previous = unit.get(document_path("hub_oauth_connections", owner, current["connectionId"]))
    if previous is None or any(
        previous.get(key) != expected
        for key, expected in (
            ("ownerSubject", owner),
            ("vaultId", slot["vaultId"]),
            ("provider", slot["provider"]),
            ("connectionId", current["connectionId"]),
            ("clientId", current["clientId"]),
        )
    ):
        raise StoreUnavailable
    if previous.get("status") != "revoked":
        return None
    # An unlinked account cannot contribute active grants. Keep the slot's
    # version and last credential so the new approval still compares exactly.
    return {**row, "slot": {**slot, "currentCredential": None}, "retainedSelections": []}


def require_provider_current(unit, owner, vault, connection, conn, row, now):
    """No extra read for unmigrated connections; installed markers never fail open."""
    marker = conn.get("providerSlotId")
    if marker is None:
        return
    if marker != provider_slot_id(owner, conn["provider"]):
        raise StoreUnavailable
    current = stored_slot(unit, owner, vault, conn["provider"])
    if current is None or "credentialLease" not in row:
        raise StoreUnavailable
    require_current_provider_credential(
        current["slot"],
        row["credentialLease"],
        identity=row["identity"],
        owner_subject=owner,
        vault_id=vault,
        provider=conn["provider"],
        audience=row["credentialLease"]["audience"],
        now=now,
    )


class _ReadSnapshot:
    """Prefetch independent display reads in this same transaction only."""

    def __init__(self, unit, paths):
        self.unit = unit
        self.rows = unit.get_many(list(dict.fromkeys(paths))) if paths else {}

    def prefetch(self, paths):
        missing = [path for path in dict.fromkeys(paths) if path not in self.rows]
        if missing:
            self.rows.update(self.unit.get_many(missing))

    def get(self, path):
        return copy.deepcopy(self.rows[path]) if path in self.rows else self.unit.get(path)

    def get_many(self, paths, *, field_paths=None):
        if field_paths is not None:
            return self.unit.get_many(paths, field_paths=field_paths)
        missing = [path for path in paths if path not in self.rows]
        values = self.unit.get_many(missing) if missing else {}
        return {
            path: copy.deepcopy(self.rows[path] if path in self.rows else values[path])
            for path in paths
        }

    def __getattr__(self, name):
        return getattr(self.unit, name)


def upsert_server_sealed_keys(
    store,
    *,
    now,
    user_vaults,
    uid,
    vault,
    provider,
    envelope,
    server_wrapping_key: str | None = None,
    user_scope=None,
):
    """Store or replace on-demand serverSealedAgentKeys on an active provider slot."""
    from folioview_shared.encrypted.jsonutil import b64url_decode

    owner = owner_key(uid)
    identifier(vault)
    slot_id = provider_slot_id(owner, provider)
    wrapping_bytes = None
    if server_wrapping_key is not None:
        wrapping_bytes = b64url_decode(server_wrapping_key, exact_bytes=32)
    scope = user_scope if user_scope is not None else user_vaults.read(uid, vault)

    def write(unit):
        from .byok_credentials import ByokCipher

        ts = now()
        if scope is None:
            require_legacy_archive_reader(unit, owner)
            _current(unit, owner, ts, vault)
        else:
            scope.require_current(unit, ts)
        row = stored_slot(unit, owner, vault, provider)
        current = None if row is None else row["slot"]["currentCredential"]
        if current is None:
            raise ContractError("not_found")
        validated = validate_server_sealed_agent_keys(
            envelope,
            owner_subject=owner,
            vault_id=vault,
            provider=provider,
            slot_id=slot_id,
            credential_fingerprint=current["credentialFingerprint"],
        )
        sk_path = sealed_keys_path(owner, vault, provider)
        existing = unit.get(sk_path)
        token_env = (
            existing.get("tokenSealedAgentKeys")
            if existing
            and existing.get("credentialFingerprint") == current["credentialFingerprint"]
            and existing.get("connectionId") == current["connectionId"]
            else None
        )
        kms_wrapped = None
        if wrapping_bytes is not None:
            cipher = ByokCipher()
            kms_wrapped = cipher.seal_secret(
                wrapping_bytes,
                aad_bytes=cipher.server_wrapping_aad(
                    owner_subject=owner,
                    vault_id=vault,
                    provider=provider,
                    slot_id=slot_id,
                    credential_fingerprint=current["credentialFingerprint"],
                ),
            )
        elif (
            existing
            and existing.get("credentialFingerprint") == current["credentialFingerprint"]
            and existing.get("connectionId") == current["connectionId"]
        ):
            kms_wrapped = existing.get("kmsWrappedServerKey")
        doc = {
            "ownerSubject": owner,
            "vaultId": vault,
            "provider": provider,
            "slotId": slot_id,
            "connectionId": current["connectionId"],
            "credentialFingerprint": current["credentialFingerprint"],
            "tokenSealedAgentKeys": token_env,
            "serverSealedAgentKeys": validated,
            **({"kmsWrappedServerKey": kms_wrapped} if kms_wrapped is not None else {}),
        }
        unit.put(sk_path, doc)
        return {
            "contractVersion": CONTRACT_VERSION,
            "provider": provider,
            "slotId": slot_id,
            "hasTokenSealedKeys": token_env is not None,
            "hasServerSealedKeys": True,
        }

    return store.transact(write)


def remove_server_sealed_keys(
    store,
    *,
    now,
    user_vaults,
    uid,
    vault,
    provider,
    user_scope=None,
):
    """Remove serverSealedAgentKeys cleanly without disturbing tokenSealedAgentKeys."""
    owner = owner_key(uid)
    identifier(vault)
    slot_id = provider_slot_id(owner, provider)
    scope = user_scope if user_scope is not None else user_vaults.read(uid, vault)

    def write(unit):
        ts = now()
        if scope is None:
            require_legacy_archive_reader(unit, owner)
            _current(unit, owner, ts, vault)
        else:
            scope.require_current(unit, ts)
        sk_path = sealed_keys_path(owner, vault, provider)
        existing = unit.get(sk_path)
        token_env = None if existing is None else existing.get("tokenSealedAgentKeys")
        if existing is not None:
            if token_env is None:
                unit.delete(sk_path)
            else:
                unit.put(
                    sk_path,
                    {**existing, "serverSealedAgentKeys": None, "kmsWrappedServerKey": None},
                )
        return {
            "contractVersion": CONTRACT_VERSION,
            "provider": provider,
            "slotId": slot_id,
            "hasTokenSealedKeys": token_env is not None,
            "hasServerSealedKeys": False,
        }

    return store.transact(write)


class ProviderConnectionService(AgentCredentialService):
    def inventory(self, unit, owner, vault, provider, current, *, batch=False, transition=None):
        index = unit.get(document_path("hub_oauth_owners", owner))
        if index is None or index.get("ownerSubject") != owner:
            raise ContractError("not_found")
        ids = index.get("connectionIds")
        if type(ids) is not list or len(ids) > MAX_CONNECTIONS or len(set(ids)) != len(ids):
            raise StoreUnavailable
        records, blockers = [], []
        last = None if current is None else current["slot"]["currentCredential"]
        for connection in ids:
            identifier(connection)
        if batch and ids:
            unit = _ReadSnapshot(
                unit,
                [document_path("hub_oauth_connections", owner, connection) for connection in ids],
            )
        candidates = []
        for connection in ids:
            conn = unit.get(document_path("hub_oauth_connections", owner, connection))
            if (
                conn is None
                or conn.get("ownerSubject") != owner
                or conn.get("connectionId") != connection
            ):
                raise StoreUnavailable
            if conn.get("provider") != provider or (
                transition is not None
                and (
                    conn.get("status") != "active"
                    or conn.get(USER_AUTHORITY_TRANSITION) != transition
                )
            ):
                continue
            retain_current = last is not None and last["connectionId"] == connection
            if conn.get("status") != "active" and not retain_current:
                continue
            if conn.get("vaultId") != vault:
                blockers.append(connection)
                continue
            candidates.append(connection)
        if batch and candidates:
            unit = _ReadSnapshot(
                unit, [identity_path(owner, vault, connection) for connection in candidates]
            )
        for connection in candidates:
            linked_connection(unit, owner, vault, connection)
            row = stored_identity(unit, owner, vault, connection)
            if row is None:
                continue  # Native bootstrap without an identity is not content authority.
            if "credentialLease" not in row:
                blockers.append(
                    connection
                )  # Explicit existing disconnect/regrant, never synthetic leases.
                continue
            lease = row["credentialLease"]
            records.append(
                {
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "provider": provider,
                    "reference": {
                        "connectionId": connection,
                        "clientId": lease["clientId"],
                        "credentialGeneration": lease["generation"],
                        "credentialFingerprint": lease["credentialFingerprint"],
                    },
                }
            )
        return sorted(records, key=lambda r: r["reference"]["connectionId"]), sorted(blockers)

    def work_subscription(self, uid, vault):
        from . import work_events
        from .persistent_agents import require_managed_credential

        identifier(vault)
        owner = owner_key(uid)
        scope = self.user_vaults.read(uid, vault)

        def read(unit):
            now = self.now()
            if scope is None:
                require_legacy_archive_reader(unit, owner)
                _current(unit, owner, now, vault)
            else:
                scope.require_current(unit, now)
            status = {
                "contractVersion": CONTRACT_VERSION,
                "state": "unavailable",
                "connectionId": None,
            }
            if not work_events.configured():
                return status
            slot = stored_slot(unit, owner, vault, "chatgpt")
            ref = slot and slot["slot"]["currentCredential"]
            if not ref:
                return status
            cid = ref["connectionId"]
            conn = unit.get(document_path("hub_oauth_connections", owner, cid))
            if (
                not conn
                or conn.get("vaultId") != vault
                or conn.get("provider") != "chatgpt"
                or conn.get("status") != "active"
                or conn.get("transportStatus") != "active"
                or conn.get("expiresAt", 0) <= now
                or (
                    scope
                    and conn.get(USER_AUTHORITY_TRANSITION)
                    != scope.writer_fence["transitionFingerprint"]
                )
            ):
                return status
            identity = stored_identity(unit, owner, vault, cid)
            if not identity or not identity.get("credentialLease"):
                return status
            try:
                require_managed_credential(identity, now=now, connection=conn)
                require_provider_current(unit, owner, vault, cid, conn, identity, now)
            except ContractError:
                return status
            route = unit.get(work_events.route_path(owner, vault, cid))
            ready = (
                route
                and route["authorizationId"] == conn["authorizationId"]
                and route["expiresAt"] > now
            )
            return {
                **status,
                "connectionId": cid,
                "state": "ready" if ready else "needs_subscription",
            }

        return self.store.transact(read)

    def activation_contexts_batch(self, uid, vault, request_payload):
        """Return batched slot + activation-context state for 1..4 providers in one transaction."""
        identifier(vault)
        checked = validate_activation_context_batch_request(request_payload)
        providers = checked["providers"]
        owner = owner_key(uid)
        user_scope = self.user_vaults.read(uid, vault)
        transition = (
            None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
        )

        def read(unit):
            now = self.now()
            initial_paths = [
                private_resource_writer_fence_path(owner),
                document_path("hub_oauth_owners", owner),
                *(slot_path(owner, provider) for provider in providers),
            ]
            if user_scope is None:
                initial_paths.append(document_path("hub_vaults", owner))
            unit = _ReadSnapshot(unit, initial_paths)
            if user_scope is None:
                if (
                    owner == self.user_vaults.owner
                    and unit.get(private_resource_writer_fence_path(owner)) is not None
                ):
                    raise ContractError("source_unavailable")
                require_legacy_archive_reader(unit, owner)
                _current(unit, owner, now, vault)
            else:
                user_scope.require_current(unit, now)
            native = NativeConnectionOwnerService(self.store, clock=self.clock)
            index = native._owner(unit, uid)
            owner_ids = set(index["connectionIds"])
            slots = {}
            active_connections = {}
            for provider in providers:
                slot_row = stored_slot(unit, owner, vault, provider)
                slots[provider] = slot_row
                current = None if slot_row is None else slot_row["slot"].get("currentCredential")
                if current is not None and current["connectionId"] in owner_ids:
                    active_connections[provider] = current["connectionId"]
            if active_connections:
                from .persistent_publications import publication_path, source_path
                from .resource_consents import consent_path
                from .resource_consents import operation_path as consent_op_path

                conn_paths = [
                    document_path("hub_oauth_connections", owner, cid)
                    for cid in active_connections.values()
                ]
                id_paths = [identity_path(owner, vault, cid) for cid in active_connections.values()]
                unit.prefetch([*conn_paths, *id_paths])

                c_paths = []
                for cid in active_connections.values():
                    id_row = unit.get(identity_path(owner, vault, cid))
                    if type(id_row) is not dict:
                        continue
                    bf = None
                    if "credentialLease" in id_row and type(id_row.get("identity")) is dict:
                        bf = id_row["identity"].get("bindingFingerprint")
                    try:
                        c_paths.append(consent_path(owner, vault, cid, bf))
                    except ContractError:
                        continue
                if c_paths:
                    unit.prefetch(c_paths)
                    child_paths = []
                    head_paths = []
                    for cid, cpath in zip(active_connections.values(), c_paths, strict=False):
                        crow = unit.get(cpath)
                        if type(crow) is not dict:
                            continue
                        ops = crow.get("operations")
                        if type(ops) is list:
                            for op in ops:
                                if isinstance(op, str):
                                    child_paths.append(consent_op_path(owner, vault, op))
                        consent_obj = crow.get("consent")
                        perms = (
                            consent_obj.get("permissions") if type(consent_obj) is dict else None
                        )
                        if type(perms) is list:
                            for perm in perms:
                                if (
                                    type(perm) is dict
                                    and perm.get("status") == "active"
                                    and type(perm.get("ref")) is dict
                                ):
                                    try:
                                        hp = source_path(owner, vault, cid, perm["ref"])
                                        fp = fence_path(owner, perm["ref"])
                                    except (ContractError, KeyError, TypeError):
                                        continue
                                    head_paths.append(hp)
                                    child_paths.append(hp)
                                    child_paths.append(fp)
                    if child_paths:
                        unit.prefetch(child_paths)
                        pub_paths = []
                        for hp in head_paths:
                            hrow = unit.get(hp)
                            if type(hrow) is dict and isinstance(hrow.get("publicationId"), str):
                                pub_paths.append(
                                    publication_path(owner, vault, hrow["publicationId"])
                                )
                        if pub_paths:
                            unit.prefetch(pub_paths)
            consent_reader = ResourceConsentService(
                self.store,
                clock=self.clock,
                user_vaults=self.user_vaults,
            )
            items = []
            for provider in providers:
                slot_row = slots[provider]
                slot = None if slot_row is None else slot_row["slot"]
                cid = active_connections.get(provider)
                conn = (
                    None
                    if cid is None
                    else unit.get(document_path("hub_oauth_connections", owner, cid))
                )
                if (
                    slot is None
                    or cid is None
                    or conn is None
                    or conn.get("ownerSubject") != owner
                    or conn.get("vaultId") != vault
                    or conn.get("provider") != provider
                    or (
                        transition is not None and conn.get(USER_AUTHORITY_TRANSITION) != transition
                    )
                ):
                    items.append(
                        {
                            "provider": provider,
                            "connectionId": None,
                            "slot": slot if cid is None else None,
                            "identityState": None,
                            "resourceState": None,
                            "receipts": [],
                            "publishedResources": [],
                        }
                    )
                    continue
                if stored_identity(unit, owner, vault, cid) is None:
                    items.append(
                        {
                            "provider": provider,
                            "connectionId": None,
                            "slot": slot,
                            "identityState": None,
                            "resourceState": None,
                            "receipts": [],
                            "publishedResources": [],
                        }
                    )
                    continue
                payload = consent_reader._activation_context_for_conn(unit, owner, vault, cid, conn)
                items.append(
                    {
                        "provider": provider,
                        "connectionId": cid,
                        "slot": slot,
                        **payload,
                    }
                )
            return validate_activation_context_batch_response(
                {
                    "contractVersion": CONTRACT_VERSION,
                    "profile": PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
                    "items": items,
                }
            )

        return self.store.transact(read)

    def state(self, uid, vault, provider):
        owner = owner_key(uid)
        provider_slot_id(owner, provider)
        identifier(vault)
        user_scope = self.user_vaults.read(uid, vault)
        transition = (
            None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
        )

        def read(unit):
            unit = _ReadSnapshot(
                unit,
                [
                    private_resource_writer_fence_path(owner),
                    slot_path(owner, provider),
                    document_path("hub_oauth_owners", owner),
                ]
                + ([document_path("hub_vaults", owner)] if user_scope is None else []),
            )
            if user_scope is None:
                require_legacy_archive_reader(unit, owner)
                _current(unit, owner, self.now(), vault)
            else:
                user_scope.require_current(unit, self.now())
            return self._provider_state(
                unit, owner, vault, provider, transition=transition, for_activation=True
            )

        return self.store.transact(read)

    def _provider_state(
        self, unit, owner, vault, provider, *, transition=None, for_activation=False
    ):
        row = stored_slot(unit, owner, vault, provider)
        records, blockers = self.inventory(
            unit, owner, vault, provider, row, batch=True, transition=transition
        )
        if for_activation:
            row = _activation_slot(unit, owner, row, records, transition)
        elif transition is not None and row is not None:
            current = row["slot"]["currentCredential"]
            if current is not None and not any(entry["reference"] == current for entry in records):
                row = None
            elif current is None:
                row = {**row, "retainedSelections": []}
        return _provider_projection(row, records, blockers)

    def summary(self, uid, vault):
        return self._snapshot(uid, vault, version=1)

    def summary_v2(self, uid, vault):
        return self._snapshot(uid, vault, version=2)

    def display(self, uid, vault, capabilities):
        return self._snapshot(uid, vault, capabilities=capabilities, version=1)

    def display_v2(self, uid, vault, capabilities):
        return self._snapshot(uid, vault, capabilities=capabilities, version=2)

    def _v2_provider_extras(
        self,
        unit,
        owner,
        vault,
        provider,
        projection,
        conn,
        work_status,
        *,
        gemini_trial: dict | None = None,
    ):
        sealed_row = unit.get(sealed_keys_path(owner, vault, provider)) or {}
        api_key_row = unit.get(api_key_path(owner, vault, provider)) or {}
        webhook_row = unit.get(webhook_path(owner, vault, provider)) or {}
        route_pref_row = unit.get(route_pref_path(owner, vault, provider)) or {}
        slot = projection.get("slot")
        current = None if slot is None else slot.get("currentCredential")
        slot_active = current is not None and conn is not None and conn.get("status") == "active"
        current_fp = None if not slot_active else current.get("credentialFingerprint")
        has_token_keys = (
            slot_active
            and isinstance(sealed_row.get("tokenSealedAgentKeys"), dict)
            and sealed_row.get("credentialFingerprint") == current_fp
            and sealed_row.get("connectionId") == current.get("connectionId")
        )
        has_server_keys = (
            slot_active
            and isinstance(sealed_row.get("serverSealedAgentKeys"), dict)
            and bool(sealed_row.get("kmsWrappedServerKey"))
            and sealed_row.get("credentialFingerprint") == current_fp
        )
        has_mcp = slot_active and conn.get("transportKind") in {"persistent_runtime", "mcp_v4"}
        has_api_key = bool(api_key_row.get("configured"))
        trial_enabled = bool(gemini_trial and gemini_trial.get("enabled"))
        has_platform_trial = bool(
            provider == "gemini"
            and slot_active
            and not has_mcp
            and (not has_api_key or trial_enabled)
        )
        has_trial_quota = bool(
            has_platform_trial
            and trial_enabled
            and (
                bool(gemini_trial.get("unlimited"))
                or int(gemini_trial.get("remainingRuns", 0) or 0) > 0
            )
        )
        webhook_active = bool(
            has_mcp and webhook_row.get("configured") and webhook_row.get("status") == "active"
        )
        chatgpt_auto = provider == "chatgpt" and work_status.get("state") == "ready"
        auto_wake_status = None
        if provider == "claude":
            auto_wake_status = webhook_row.get("autoWakeStatus") or webhook_row.get("status")
        elif provider == "chatgpt":
            if chatgpt_auto:
                auto_wake_status = "active"
            elif has_mcp:
                auto_wake_status = "needs_subscription"
        elif has_api_key or has_platform_trial:
            auto_wake_status = "active"

        if has_api_key or chatgpt_auto or webhook_active or has_platform_trial:
            dispatch_mode = "auto_wake"
        elif has_mcp:
            dispatch_mode = "conversational_pickup"
        else:
            dispatch_mode = "unconnected"

        explicit_pref = route_pref_row.get("preferredRoute")
        preferred_route = None
        if explicit_pref == "mcp" and has_mcp:
            preferred_route = "mcp"
        elif explicit_pref == "api_key" and has_api_key:
            preferred_route = "api_key"
        elif explicit_pref == "platform_trial" and provider == "gemini" and slot_active:
            if has_trial_quota or not has_api_key:
                preferred_route = "platform_trial"
            else:
                preferred_route = "api_key"
        elif has_mcp:
            # Wallet-safe default: keep MCP active whenever both MCP and personal API key exist.
            preferred_route = "mcp"
        elif has_trial_quota:
            # Wallet-safe default: use free Gemini platform trial quota before personal API key.
            preferred_route = "platform_trial"
        elif has_api_key:
            preferred_route = "api_key"
        elif has_platform_trial:
            preferred_route = "platform_trial"

        available_models = list(api_key_row.get("availableModels") or [])
        default_model_id = api_key_row.get("defaultModelId")
        api_key_projection = {
            "configured": has_api_key,
            "keyHint": api_key_row.get("keyHint"),
            "fingerprint": api_key_row.get("fingerprint"),
            "encryptionScheme": api_key_row.get("encryptionScheme"),
            "availableModels": available_models,
            "defaultModelId": default_model_id,
            "paidTierConfirmed": api_key_row.get("paidTierConfirmed"),
            "modelsUpdatedAt": api_key_row.get("modelsUpdatedAt"),
            "updatedAt": api_key_row.get("updatedAt"),
        }
        routine_trigger = None
        if provider == "claude":
            from .claude_routine_trigger import ClaudeRoutineTriggerService

            routine_trigger = ClaudeRoutineTriggerService.public_view(webhook_row)
        return {
            **projection,
            "dispatchMode": dispatch_mode,
            "autoWakeStatus": auto_wake_status,
            "preferredRoute": preferred_route,
            "availableModels": available_models,
            "defaultModelId": default_model_id,
            "tracks": {
                "mcp": has_mcp,
                "apiKey": has_api_key,
                "platformTrial": has_platform_trial,
                "hasTokenSealedKeys": has_token_keys,
                "hasServerSealedKeys": has_server_keys,
            },
            "apiKey": api_key_projection,
            **({"routineTrigger": routine_trigger} if routine_trigger is not None else {}),
        }

    def _snapshot(self, uid, vault, *, capabilities=None, version=1):
        """One read-only transaction; no task/content scan or cross-request cache."""
        if version not in {1, 2}:
            raise ContractError("malformed_request")
        identifier(vault)
        owner = owner_key(uid)
        native = NativeConnectionOwnerService(self.store, clock=self.clock)
        user_scope = self.user_vaults.read(uid, vault)
        transition = (
            None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
        )
        target_providers = ALL_PROVIDERS if version == 2 else LEGACY_PROVIDERS
        unlimited_gemini = False
        if version == 2:
            from .gemini_trial_executor import trial_enabled
            from .permissions import has_owner_unlimited_gemini_quota

            if trial_enabled():
                unlimited_gemini = has_owner_unlimited_gemini_quota(owner)

        def read(unit):
            from . import work_events
            from .persistent_agents import require_managed_credential

            work_configured = work_events.configured()
            now = self.now()
            initial_paths = [
                document_path("hub_oauth_owners", owner),
                *(slot_path(owner, provider) for provider in target_providers),
            ]
            if version == 2:
                from .gemini_trial_executor import month_key, trial_usage_path

                initial_paths.append(trial_usage_path(month_key(now)))
                for provider in ALL_PROVIDERS:
                    initial_paths.extend(
                        [
                            sealed_keys_path(owner, vault, provider),
                            route_pref_path(owner, vault, provider),
                            api_key_path(owner, vault, provider),
                            webhook_path(owner, vault, provider),
                        ]
                    )
            if user_scope is None:
                initial_paths.extend(
                    [document_path("hub_vaults", owner), private_resource_writer_fence_path(owner)]
                )
            unit = _ReadSnapshot(unit, initial_paths)
            if user_scope is None:
                if (
                    owner == self.user_vaults.owner
                    and unit.get(private_resource_writer_fence_path(owner)) is not None
                ):
                    raise ContractError("source_unavailable")
                require_legacy_archive_reader(unit, owner)
                vault_row, _ = _current(unit, owner, now, vault)
            else:
                user_scope.require_current(unit, now)
                vault_row = None
                if capabilities is not None:
                    return {
                        "contractVersion": CONTRACT_VERSION,
                        "profile": DISPLAY_PROFILE,
                        "vaultId": vault,
                        "mode": "separate",
                        "vaultResponse": None,
                        "summary": None,
                        "capabilities": capabilities,
                    }
            index = native._owner(unit, uid)
            ids = index["connectionIds"]
            for connection in ids:
                identifier(connection)
            if len(set(ids)) != len(ids):
                raise StoreUnavailable
            unit = _ReadSnapshot(
                unit,
                [document_path("hub_oauth_connections", owner, connection) for connection in ids]
                + (
                    [fence_path(owner, source["resourceRef"]) for source in vault_row["sources"]]
                    if capabilities is not None
                    else []
                ),
            )
            slots = {
                provider: stored_slot(unit, owner, vault, provider) for provider in target_providers
            }
            allowed_transports = (
                {"persistent_runtime", "mcp_v4", "direct_slot"}
                if version == 2
                else {"persistent_runtime"}
            )
            connections, candidates, conn_by_id = [], [], {}
            for connection in ids:
                conn = unit.get(document_path("hub_oauth_connections", owner, connection))
                if (
                    conn is None
                    or conn.get("ownerSubject") != owner
                    or conn.get("connectionId") != connection
                    or conn.get("provider") not in PROVIDERS
                    or conn.get("status") not in {"active", "revoked"}
                ):
                    raise StoreUnavailable
                conn_by_id[connection] = conn
                if conn["provider"] not in slots:
                    continue
                if transition is not None and (
                    conn.get("status") != "active"
                    or conn.get(USER_AUTHORITY_TRANSITION) != transition
                ):
                    continue
                if conn.get("transportKind") in allowed_transports:
                    connections.append(native._view(conn))
                slot = slots[conn["provider"]]
                current = None if slot is None else slot["slot"]["currentCredential"]
                if conn.get("vaultId") == vault and (
                    conn["status"] == "active"
                    or (current is not None and current["connectionId"] == connection)
                ):
                    candidates.append(connection)
            chatgpt_slot = slots["chatgpt"]
            chatgpt_ref = chatgpt_slot and chatgpt_slot["slot"]["currentCredential"]
            extra_route_paths = []
            chatgpt_cid = None
            if work_configured and chatgpt_ref:
                cid = chatgpt_ref["connectionId"]
                conn = conn_by_id.get(cid) or unit.get(
                    document_path("hub_oauth_connections", owner, cid)
                )
                if (
                    conn
                    and conn.get("vaultId") == vault
                    and conn.get("provider") == "chatgpt"
                    and conn.get("status") == "active"
                    and conn.get("transportStatus") == "active"
                    and conn.get("expiresAt", 0) > now
                    and (not transition or conn.get(USER_AUTHORITY_TRANSITION) == transition)
                ):
                    chatgpt_cid = cid
                    extra_route_paths.append(work_events.route_path(owner, vault, cid))
            unit = _ReadSnapshot(
                unit, [identity_path(owner, vault, c) for c in candidates] + extra_route_paths
            )
            providers = {
                provider: (
                    self._provider_state(unit, owner, vault, provider, transition=transition)
                    if ids
                    else _provider_projection(None, [], [])
                )
                for provider in target_providers
            }
            if not ids and any(slots.values()):
                raise StoreUnavailable
            credentials = []
            for connection in connections:
                if connection["status"] != "active" or connection["vaultId"] != vault:
                    continue
                slot = providers[connection["provider"]]["slot"]
                ref = None if slot is None else slot["currentCredential"]
                if slot is not None and (
                    ref is None
                    or ref["connectionId"] != connection["connectionId"]
                    or ref["clientId"] != connection["clientId"]
                ):
                    continue
                conn = linked_connection(unit, owner, vault, connection["connectionId"])
                state = self._credential_state(unit, owner, vault, connection["connectionId"], conn)
                if slot is not None:
                    lease = state["lease"]
                    if lease is None or any(
                        ref[key] != lease[field]
                        for key, field in (
                            ("connectionId", "connectionId"),
                            ("clientId", "clientId"),
                            ("credentialGeneration", "generation"),
                            ("credentialFingerprint", "credentialFingerprint"),
                        )
                    ):
                        raise StoreUnavailable
                credentials.append(
                    {
                        "connectionId": connection["connectionId"],
                        "state": state,
                    }
                )
            work_status = {
                "contractVersion": CONTRACT_VERSION,
                "state": "unavailable",
                "connectionId": None,
            }
            if work_configured and chatgpt_cid is not None:
                conn = unit.get(document_path("hub_oauth_connections", owner, chatgpt_cid))
                identity = stored_identity(unit, owner, vault, chatgpt_cid)
                if identity and identity.get("credentialLease"):
                    try:
                        require_managed_credential(identity, now=now, connection=conn)
                        require_provider_current(
                            unit, owner, vault, chatgpt_cid, conn, identity, now
                        )
                    except ContractError:
                        pass
                    else:
                        route = unit.get(work_events.route_path(owner, vault, chatgpt_cid))
                        ready = (
                            route
                            and route["authorizationId"] == conn["authorizationId"]
                            and route["expiresAt"] > now
                        )
                        work_status = {
                            **work_status,
                            "connectionId": chatgpt_cid,
                            "state": "ready" if ready else "needs_subscription",
                        }
            gemini_trial_quota = None
            if version == 2:
                from .gemini_trial_executor import quota_status

                gemini_trial_quota = quota_status(unit, owner, now, unlimited=unlimited_gemini)
                for provider in target_providers:
                    slot = providers[provider]["slot"]
                    ref = None if slot is None else slot["currentCredential"]
                    active_conn = None if ref is None else conn_by_id.get(ref["connectionId"])
                    providers[provider] = self._v2_provider_extras(
                        unit,
                        owner,
                        vault,
                        provider,
                        providers[provider],
                        active_conn,
                        work_status,
                        gemini_trial=gemini_trial_quota if provider == "gemini" else None,
                    )
            result = {
                "contractVersion": CONTRACT_VERSION,
                "profile": SUMMARY_PROFILE,
                "vaultId": vault,
                "connections": connections,
                "providers": providers,
                "credentials": credentials,
                "workEvents": work_status,
            }
            if version == 2:
                result["summaryVersion"] = 2
                result["geminiTrial"] = gemini_trial_quota
            check_read_response(result)
            if capabilities is None:
                return result
            combined = {
                "contractVersion": CONTRACT_VERSION,
                "profile": DISPLAY_PROFILE,
                "vaultId": vault,
                "mode": "complete",
                "vaultResponse": _response(vault_row, unit),
                "summary": result,
                "capabilities": capabilities,
            }
            try:
                check_read_response(combined)
            except ContractError as error:
                if error.code != "payload_too_large":
                    raise
                # Legal large histories/credentials keep their existing separate
                # bounded reads. This is a transport hint, never partial success.
                combined.update(mode="separate", vaultResponse=None, summary=None)
                check_read_response(combined)
            return combined

        return self.store.transact(read)

    def _receipt(self, saved, owner, vault, provider, operation):
        try:
            if type(saved) is not dict or set(saved) != {"command", "operation", "receipt"}:
                raise StoreUnavailable
            result = saved["receipt"]
            fingerprint = signing_input_fingerprint(saved["command"]["approval"])
            check_provider_operation_replay(
                saved["operation"],
                owner_subject=owner,
                vault_id=vault,
                provider=provider,
                stable_operation_id=operation,
                fingerprint=fingerprint,
            )
            validate_provider_slot(
                result["slot"], owner_subject=owner, vault_id=vault, provider=provider
            )
            if (
                result["operation"] != saved["operation"]
                or result["slot"]["slotVersion"] != saved["operation"]["slotVersion"]
            ):
                raise StoreUnavailable
            return snapshot(result)
        except (ContractError, KeyError, TypeError):
            raise StoreUnavailable from None

    def receipt(self, uid, vault, provider, operation):
        owner = owner_key(uid)
        provider_slot_id(owner, provider)
        path = operation_path(owner, vault, provider, operation)

        def read(unit):
            _current(unit, owner, self.now(), vault)
            saved = unit.get(path)
            if saved is None:
                raise ContractError("not_found")
            return self._receipt(saved, owner, vault, provider, operation)

        return self.store.transact(read)

    def _review_tasks(self, unit, owner, vault, review):
        from .persistent_publications import authority_head, stored_authority
        from .tasks import _head, _index

        if not review["tasks"]:
            return
        index = _index(unit, owner, vault)
        old_connections = {r["connectionId"] for r in review["retiredCredentials"]}
        for selection in review["tasks"]:
            head = _head(unit, owner, vault, selection["taskId"], index)
            if authority_head(unit, owner, vault, selection["taskId"]) == {"taskCenter": True}:
                matches = []
                for connection in sorted(old_connections):
                    candidate = stored_authority(
                        unit, owner, vault, selection["taskId"], connection
                    )
                    if (
                        candidate is not None
                        and candidate["fingerprint"] == selection["grantFingerprint"]
                    ):
                        matches.append(candidate)
                if len(matches) != 1:
                    raise ContractError("version_conflict")
                authority = matches[0]
            else:
                authority = stored_authority(unit, owner, vault, selection["taskId"])
            if head is None or authority is None:
                raise ContractError("version_conflict")
            meta, c = head["metadata"], authority["context"]
            if (
                meta["status"] != "active"
                or meta["taskVersion"] != selection["taskVersion"]
                or meta["executionEpoch"] != selection["executionEpoch"]
                or c["taskVersion"] != selection["taskVersion"]
                or c["executionEpoch"] != selection["executionEpoch"]
                or authority["fingerprint"] != selection["grantFingerprint"]
                or c["connectionId"] not in old_connections
                or not set(selection["resourceIds"])
                <= {b["ref"]["resourceId"] for b in meta["resourceBindings"]}
            ):
                raise ContractError("version_conflict")

    def command(self, uid, vault, provider, command, operation):
        from .agent_rollout import require_owner_enrollment

        owner = owner_key(uid)
        require_owner_enrollment(owner)
        identifier(vault)
        provider_slot_id(owner, provider)
        validate_schema("OperationIdentifier", operation)
        if (
            type(command) is not dict
            or set(command) not in ({"approval"}, {"approval", "review", "credential"})
            or len(canonical_json(command)) > 131072
        ):
            raise ContractError("malformed_request")
        _, payload = _signed_parts(command["approval"])
        payload = validate_provider_connection_schema("ProviderSlotApproval", payload)
        if payload["stableOperationId"] != operation:
            raise ContractError("recipient_binding_mismatch")
        activate = payload["action"] == "activate"
        if activate != ("credential" in command):
            raise ContractError("malformed_request")
        path = operation_path(owner, vault, provider, operation)

        def replay(saved):
            if command_identity(saved["command"]) != command_identity(command):
                raise ContractError("idempotency_conflict")
            return self._receipt(saved, owner, vault, provider, operation)

        user_scope = None
        if owner == self.user_vaults.owner:
            saved = self.store.transact(lambda unit: unit.get(path))
            if saved is not None:
                return replay(saved)
            user_scope = self.user_vaults.read(uid, vault)
        transition = (
            None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
        )

        def write(unit):
            saved = unit.get(path)
            if saved is not None:
                return replay(saved)
            _, registry = self._authority_registry(unit, owner, vault, user_scope)
            current = stored_slot(unit, owner, vault, provider)
            if activate:
                legacy, blockers = self.inventory(
                    unit, owner, vault, provider, current, transition=transition
                )
                scoped_current = _activation_slot(unit, owner, current, legacy, transition)
                if blockers or (current is not None and scoped_current is None):
                    raise ContractError("version_conflict")
                current = scoped_current
            slot = None if current is None else current["slot"]
            args = dict(
                registry=registry,
                owner_subject=owner,
                vault_id=vault,
                provider=provider,
                current_slot=slot,
                now=self.now(),
            )
            credential = None
            if activate:
                review = validate_provider_connection_schema(
                    "ProviderConnectionReview", command["review"]
                )
                self._review_tasks(unit, owner, vault, review)
                child = command["credential"]
                if type(child) is not dict or set(child) not in (
                    {"binding", "approval"},
                    {"binding", "approval", "activation"},
                ):
                    raise ContractError("malformed_request")
                _, credential_payload = _signed_parts(child["approval"])
                credential_payload = validate_persistent_schema(
                    "AgentCredentialApproval", credential_payload
                )
                connection = credential_payload.get("connectionId")
                conn = linked_connection(unit, owner, vault, connection)
                if (
                    conn["provider"] != provider
                    or credential_payload.get("stableOperationId") != operation
                ):
                    raise ContractError("recipient_binding_mismatch")
                credential = AgentCredentialService(
                    self.store,
                    audience=self.audience,
                    client_ids=self.client_ids,
                    clock=self.clock,
                    user_vaults=self.user_vaults,
                ).command(
                    uid,
                    vault,
                    connection,
                    command["credential"],
                    operation,
                    _unit=unit,
                    _user_scope=user_scope,
                )
                plan = prepare_provider_activation(
                    command["approval"],
                    **args,
                    candidate_lease=credential["lease"],
                    candidate_identity=credential["identity"],
                    audience=self._connection_audience(conn),
                    review=review,
                    legacy_credentials=legacy,
                )
            else:
                plan = prepare_provider_disconnect(command["approval"], **args)
                if unit.get(sealed_keys_path(owner, vault, provider)) is not None:
                    unit.delete(sealed_keys_path(owner, vault, provider))
            marker = provider_slot_id(owner, provider)
            for prior in plan.retire:
                old_connection = prior["connectionId"]
                if (
                    credential is not None
                    and old_connection == credential["identity"]["connectionId"]
                ):
                    continue
                old = linked_connection(unit, owner, vault, old_connection)
                if provider == "chatgpt":
                    from .work_events import route_path

                    unit.delete(route_path(owner, vault, old_connection))
                unit.put(
                    document_path("hub_oauth_connections", owner, old_connection),
                    {**old, "status": "revoked", "providerSlotId": marker},
                )
            if credential is not None:
                unit.put(
                    document_path("hub_oauth_connections", owner, connection),
                    {
                        **{k: v for k, v in conn.items() if k != "predecessorConnectionId"},
                        "credentialMode": "agent_owned",
                        "providerSlotId": marker,
                    },
                )
            result = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROVIDER_CONNECTION_PROFILE,
                "slot": plan.slot,
                "operation": plan.operation,
                "credentialReceipt": credential,
                "retainedSelections": list(plan.tasks),
                "requiresFreshGrants": True,
            }
            unit.put(
                slot_path(owner, provider),
                {
                    "slot": plan.slot,
                    "retainedSelections": list(plan.tasks),
                    "operationId": operation,
                },
            )
            unit.put(
                path,
                {
                    "command": snapshot(command),
                    "operation": plan.operation,
                    "receipt": snapshot(result),
                },
            )
            return snapshot(result)

        return self.store.transact(write)

    def _apply_inline_consent(
        self,
        unit,
        *,
        owner,
        vault,
        vault_row,
        registry,
        connection,
        client_id,
        identity,
        user_scope,
        consent_spec,
        sources,
        now,
    ):
        from .resource_consents import (
            MAX_CONSENT_APPROVALS,
            consent_path,
            stored_consent,
        )
        from .resource_consents import (
            operation_path as consent_op_path,
        )

        signed = consent_spec["command"]
        consent_op_id = consent_spec["operationId"]
        validate_schema("OperationIdentifier", consent_op_id)
        validate_schema("SignedObject", signed)
        _, consent_payload = _signed_parts(signed)
        validate_resource_consent_schema("PersistentResourceApprovalPayload", consent_payload)
        if consent_payload["stableOperationId"] != consent_op_id:
            raise ContractError("recipient_binding_mismatch")
        consent_fp = signing_input_fingerprint(signed)
        op_doc_path = consent_op_path(owner, vault, consent_op_id)
        if unit.get(op_doc_path) is not None:
            raise ContractError("idempotency_conflict")
        current = stored_consent(unit, owner, vault, connection)
        if current is not None and current["approvalCount"] >= MAX_CONSENT_APPROVALS:
            raise ContractError("version_conflict")
        root_jwk = (
            vault_row["rootJwk"] if vault_row is not None else user_scope.authority["rootJwk"]
        )
        policy = approve_resource_consent(
            signed,
            current_consent=None if current is None else current["consent"],
            current_identity=identity,
            source_states=sources,
            registry=registry,
            root_jwk=root_jwk,
            owner_subject=owner,
            vault_id=vault,
            connection_id=connection,
            client_id=client_id,
            consent_id=consent_payload["consentId"],
            now=now,
        )
        if user_scope is None:
            require_current_bindings(
                unit, owner, [{"ref": s["ref"], "sourceEpoch": s["sourceEpoch"]} for s in sources]
            )
        else:
            active = {
                canonical_json(row["binding"])
                for row in user_scope.authority["sources"]
                if row["state"] == "active"
            }
            if any(
                s["ref"]["kind"] == "holdings"
                and canonical_json({"ref": s["ref"], "sourceEpoch": s["sourceEpoch"]}) not in active
                for s in sources
            ):
                raise ContractError("version_conflict")
        operations = ([] if current is None else current["operations"]) + [consent_op_id]
        receipt = {
            "contractVersion": CONTRACT_VERSION,
            "profile": RESOURCE_CONSENT_PROFILE,
            "operationId": consent_op_id,
            "fingerprint": consent_fp,
            "priorDigest": consent_payload["expectedConsentDigest"],
            "consent": policy,
        }
        unit.put(
            consent_path(owner, vault, connection, identity["bindingFingerprint"]),
            {
                "consent": policy,
                "operations": operations,
                "approvalCount": (0 if current is None else current["approvalCount"]) + 1,
                "revocationCount": 0 if current is None else current["revocationCount"],
            },
        )
        unit.put(
            op_doc_path,
            {
                "ownerSubject": owner,
                "vaultId": vault,
                "connectionId": connection,
                "operationId": consent_op_id,
                "fingerprint": consent_fp,
                "command": snapshot(signed),
                "sourceStates": sources,
                "receipt": receipt,
            },
        )
        return receipt

    def enroll_direct_provider_slot(
        self, uid, vault, provider, command, operation, *, catalogue=None
    ):
        """Zero-redirect standalone slot enrollment for any of the four providers."""
        from .agent_rollout import (
            WORKSPACE_ADMISSION,
            admitted_users_enabled,
            require_owner_enrollment,
        )
        from .credential_restoration import write_lineage
        from .native_transport import REFRESH_IDLE_SECONDS

        owner = owner_key(uid)
        require_owner_enrollment(owner)
        identifier(vault)
        slot_id = provider_slot_id(owner, provider)
        validate_schema("OperationIdentifier", operation)
        if (
            type(command) is not dict
            or not {"approval", "review", "credential"} <= set(command)
            or not set(command)
            <= {
                "approval",
                "review",
                "credential",
                "serverSealedAgentKeys",
                "resourceConsent",
            }
            or len(canonical_json(command)) > 163840
        ):
            raise ContractError("malformed_request")
        _, approval_payload = _signed_parts(command["approval"])
        approval_payload = validate_provider_connection_schema(
            "ProviderSlotApproval", approval_payload
        )
        if approval_payload["action"] != "activate":
            raise ContractError("malformed_request")
        if (
            approval_payload["stableOperationId"] != operation
            or approval_payload["provider"] != provider
            or approval_payload["slotId"] != slot_id
        ):
            raise ContractError("recipient_binding_mismatch")
        path = operation_path(owner, vault, provider, operation)

        def replay(saved):
            saved_cmd = snapshot(saved["command"])
            if command_identity(
                {k: saved_cmd[k] for k in ("approval", "review", "credential")}
            ) != command_identity({k: command[k] for k in ("approval", "review", "credential")}):
                raise ContractError("idempotency_conflict")
            if saved_cmd.get("serverSealedAgentKeys") != command.get(
                "serverSealedAgentKeys"
            ) or saved_cmd.get("resourceConsent") != command.get("resourceConsent"):
                raise ContractError("idempotency_conflict")
            return self._receipt(saved, owner, vault, provider, operation)

        user_scope = None
        if owner == self.user_vaults.owner:
            saved = self.store.transact(lambda unit: unit.get(path))
            if saved is not None:
                return replay(saved)
            user_scope = self.user_vaults.read(uid, vault)
        transition = (
            None if user_scope is None else user_scope.writer_fence["transitionFingerprint"]
        )
        consent_spec = command.get("resourceConsent")
        consent_sources = []
        if consent_spec is not None:
            if (
                type(consent_spec) is not dict
                or not {"command", "operationId"} <= set(consent_spec)
                or not set(consent_spec) <= {"command", "operationId", "sourceStates"}
            ):
                raise ContractError("malformed_request")
            _, cp = _signed_parts(consent_spec["command"])
            validate_resource_consent_schema("PersistentResourceApprovalPayload", cp)
            if catalogue is not None:
                observed = source_versions(catalogue, uid)
                for selected in cp["resources"]:
                    source = observed.get(canonical_json(selected["ref"]))
                    if source is None:
                        raise ContractError("source_unavailable")
                    consent_sources.append(
                        {
                            "ownerSubject": owner,
                            "vaultId": vault,
                            "ref": source["ref"],
                            "sourceEpoch": source["sourceEpoch"],
                            "currentRevision": source["revision"],
                            "state": "active",
                        }
                    )
            else:
                raw_states = consent_spec.get("sourceStates") or []
                if type(raw_states) is not list or len(raw_states) > 10:
                    raise ContractError("malformed_request")
                consent_sources = [
                    validate_resource_consent_schema("ConsentSourceState", s) for s in raw_states
                ]

        def write(unit):
            saved = unit.get(path)
            if saved is not None:
                return replay(saved)
            now = self.now()
            vault_row, registry = self._authority_registry(unit, owner, vault, user_scope)
            if user_scope is None:
                require_legacy_private_writer(unit, owner)
            current = stored_slot(unit, owner, vault, provider)
            legacy, blockers = self.inventory(
                unit, owner, vault, provider, current, transition=transition
            )
            scoped_current = _activation_slot(unit, owner, current, legacy, transition)
            if blockers or (current is not None and scoped_current is None):
                raise ContractError("version_conflict")
            current = scoped_current
            slot = None if current is None else current["slot"]
            review = validate_provider_connection_schema(
                "ProviderConnectionReview", command["review"]
            )
            self._review_tasks(unit, owner, vault, review)
            child = command["credential"]
            if type(child) is not dict or set(child) != {"binding", "approval"}:
                raise ContractError("malformed_request")
            validate_schema("SignedObject", child["binding"])
            validate_schema("SignedObject", child["approval"])
            _, cred_payload = _signed_parts(child["approval"])
            cred_payload = validate_persistent_schema("AgentCredentialApproval", cred_payload)
            connection = cred_payload["connectionId"]
            client_id = cred_payload["clientId"]
            if (
                client_id != f"direct_{provider}"
                or cred_payload["stableOperationId"] != operation
                or cred_payload["setupIntentId"] != approval_payload["setupIntentId"]
                or cred_payload["audience"] != self.audience
            ):
                raise ContractError("recipient_binding_mismatch")
            native = NativeConnectionOwnerService(self.store, clock=self.clock)
            index = native._owner(unit, uid)
            if connection not in index["connectionIds"]:
                prune_revoked_connection_ids(unit, owner, index, keep=(connection,))
            if (
                connection not in index["connectionIds"]
                and len(index["connectionIds"]) >= MAX_CONNECTIONS
            ):
                raise ContractError("version_conflict")
            existing_conn = unit.get(document_path("hub_oauth_connections", owner, connection))
            if existing_conn is not None and (
                existing_conn.get("ownerSubject") != owner
                or existing_conn.get("vaultId") != vault
                or existing_conn.get("provider") != provider
                or existing_conn.get("clientId") != client_id
            ):
                raise StoreUnavailable
            binding = verify_agent_identity_binding(
                child["binding"],
                registry=registry,
                owner_subject=owner,
                vault_id=vault,
                connection_id=connection,
                agent_id=cred_payload["agentId"],
                client_id=client_id,
                now=now,
            )
            identity = initial_agent_identity(binding)
            current_identity_row = stored_identity(unit, owner, vault, connection)
            old_lease = (
                None
                if current_identity_row is None
                else current_identity_row.get("credentialLease")
            )
            lease = approve_credential(
                child["approval"],
                registry=registry,
                identity=identity,
                current_lease=old_lease,
                setup_intent_id=cred_payload["setupIntentId"],
                audience=self.audience,
                now=now,
            )
            server_sealed = command.get("serverSealedAgentKeys")
            if server_sealed is not None:
                server_sealed = validate_server_sealed_agent_keys(
                    server_sealed,
                    owner_subject=owner,
                    vault_id=vault,
                    provider=provider,
                    slot_id=slot_id,
                    credential_fingerprint=lease["credentialFingerprint"],
                )
            plan = prepare_provider_activation(
                command["approval"],
                registry=registry,
                owner_subject=owner,
                vault_id=vault,
                provider=provider,
                current_slot=slot,
                now=now,
                candidate_lease=lease,
                candidate_identity=identity,
                audience=self.audience,
                review=review,
                legacy_credentials=legacy,
            )
            for prior in plan.retire:
                old_connection = prior["connectionId"]
                if old_connection == connection:
                    continue
                old = linked_connection(unit, owner, vault, old_connection)
                if provider == "chatgpt":
                    from .work_events import route_path

                    unit.delete(route_path(owner, vault, old_connection))
                unit.put(
                    document_path("hub_oauth_connections", owner, old_connection),
                    {**old, "status": "revoked", "providerSlotId": slot_id},
                )
            conn_record = {
                "ownerSubject": owner,
                "vaultId": vault,
                "provider": provider,
                "clientId": client_id,
                "connectionId": connection,
                "authorizationCount": 1
                if existing_conn is None
                else existing_conn["authorizationCount"] + 1,
                "authorizationId": f"direct_auth_{secrets.token_urlsafe(24)}",
                "authorizedAt": now,
                "expiresAt": now + REFRESH_IDLE_SECONDS,
                "approvedScopes": [],
                "grants": {},
                "status": "active",
                "transportKind": "direct_slot",
                "transportStatus": "active",
                "credentialMode": "agent_owned",
                "providerSlotId": slot_id,
            }
            if transition is not None:
                conn_record[USER_AUTHORITY_TRANSITION] = transition
            if admitted_users_enabled():
                conn_record[WORKSPACE_ADMISSION] = True
            if connection not in index["connectionIds"]:
                index["connectionIds"].append(connection)
                unit.put(document_path("hub_oauth_owners", owner), index)
            unit.put(document_path("hub_oauth_connections", owner, connection), conn_record)
            if current_identity_row is not None:
                history = identity_history_path(
                    owner, vault, connection, current_identity_row["identity"]["bindingFingerprint"]
                )
                if unit.get(history) is None:
                    unit.put(
                        history,
                        {"record": snapshot(current_identity_row), "supersededAt": now},
                    )
            cred_row = {
                "identity": identity,
                "binding": snapshot(child["binding"]),
                "revocation": None,
                "operationCount": 1,
                "credentialLease": lease,
                "credentialApproval": snapshot(child["approval"]),
            }
            cred_receipt = {
                "contractVersion": CONTRACT_VERSION,
                "profile": AGENT_CREDENTIAL_PROFILE,
                "operationId": operation,
                "fingerprint": signing_input_fingerprint(child["approval"]),
                "identity": identity,
                "binding": cred_row["binding"],
                "lease": lease,
                "approval": cred_row["credentialApproval"],
            }
            write_lineage(unit, owner, vault, connection, cred_row, current_identity_row)
            unit.put(identity_path(owner, vault, connection), cred_row)
            consent_receipt = None
            if consent_spec is not None:
                consent_receipt = self._apply_inline_consent(
                    unit,
                    owner=owner,
                    vault=vault,
                    vault_row=vault_row,
                    registry=registry,
                    connection=connection,
                    client_id=client_id,
                    identity=identity,
                    user_scope=user_scope,
                    consent_spec=consent_spec,
                    sources=consent_sources,
                    now=now,
                )
            sk_path = sealed_keys_path(owner, vault, provider)
            existing_sk = unit.get(sk_path)
            if server_sealed is not None:
                token_env = (
                    existing_sk.get("tokenSealedAgentKeys")
                    if existing_sk
                    and existing_sk.get("credentialFingerprint") == lease["credentialFingerprint"]
                    and existing_sk.get("connectionId") == connection
                    else None
                )
                unit.put(
                    sk_path,
                    {
                        "ownerSubject": owner,
                        "vaultId": vault,
                        "provider": provider,
                        "slotId": slot_id,
                        "connectionId": connection,
                        "credentialFingerprint": lease["credentialFingerprint"],
                        "tokenSealedAgentKeys": token_env,
                        "serverSealedAgentKeys": server_sealed,
                    },
                )
            elif existing_sk is not None and (
                existing_sk.get("credentialFingerprint") != lease["credentialFingerprint"]
                or existing_sk.get("connectionId") != connection
            ):
                unit.delete(sk_path)
            result = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROVIDER_CONNECTION_PROFILE,
                "slot": plan.slot,
                "operation": plan.operation,
                "credentialReceipt": cred_receipt,
                "retainedSelections": list(plan.tasks),
                "requiresFreshGrants": True,
            }
            if consent_receipt is not None:
                result["consentReceipt"] = consent_receipt
            unit.put(
                slot_path(owner, provider),
                {
                    "slot": plan.slot,
                    "retainedSelections": list(plan.tasks),
                    "operationId": operation,
                },
            )
            unit.put(
                path,
                {
                    "command": snapshot(command),
                    "operation": plan.operation,
                    "receipt": snapshot(
                        {
                            "contractVersion": CONTRACT_VERSION,
                            "profile": PROVIDER_CONNECTION_PROFILE,
                            "slot": plan.slot,
                            "operation": plan.operation,
                            "credentialReceipt": cred_receipt,
                            "retainedSelections": list(plan.tasks),
                            "requiresFreshGrants": True,
                        }
                    ),
                },
            )
            return snapshot(result)

        return self.store.transact(write)

    def set_server_sealed_keys(
        self,
        uid,
        vault,
        provider,
        envelope,
        *,
        server_wrapping_key: str | None = None,
        user_scope=None,
    ):
        """Store or replace on-demand serverSealedAgentKeys on an active provider slot."""
        return upsert_server_sealed_keys(
            self.store,
            now=self.now,
            user_vaults=self.user_vaults,
            uid=uid,
            vault=vault,
            provider=provider,
            envelope=envelope,
            server_wrapping_key=server_wrapping_key,
            user_scope=user_scope,
        )

    def delete_server_sealed_keys(self, uid, vault, provider, *, user_scope=None):
        """Remove serverSealedAgentKeys cleanly without disturbing tokenSealedAgentKeys."""
        return remove_server_sealed_keys(
            self.store,
            now=self.now,
            user_vaults=self.user_vaults,
            uid=uid,
            vault=vault,
            provider=provider,
            user_scope=user_scope,
        )

    def set_route_preference(self, uid, vault, provider, preferred_route):
        """Persist explicit default executionRoute preference (mcp vs api_key vs platform_trial)."""
        owner = owner_key(uid)
        identifier(vault)
        slot_id = provider_slot_id(owner, provider)
        if type(preferred_route) is not str or preferred_route not in EXECUTION_ROUTES:
            raise ContractError("malformed_request")
        if preferred_route == "platform_trial" and provider != "gemini":
            raise ContractError("malformed_request")
        user_scope = self.user_vaults.read(uid, vault)

        def write(unit):
            from .byok_credentials import reconcile_server_sealed_keys
            from .provider_dispatch import reconcile_provider_schedules

            now = self.now()
            if user_scope is None:
                require_legacy_archive_reader(unit, owner)
                _current(unit, owner, now, vault)
            else:
                user_scope.require_current(unit, now)
            unit.put(
                route_pref_path(owner, vault, provider),
                {
                    "ownerSubject": owner,
                    "vaultId": vault,
                    "provider": provider,
                    "slotId": slot_id,
                    "preferredRoute": preferred_route,
                },
            )
            reconcile_server_sealed_keys(unit, owner, vault, provider)
            reconcile_provider_schedules(unit, owner, vault, provider, now)
            return {
                "contractVersion": CONTRACT_VERSION,
                "provider": provider,
                "slotId": slot_id,
                "preferredRoute": preferred_route,
            }

        return self.store.transact(write)
