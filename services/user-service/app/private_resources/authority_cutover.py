"""Read and verify the committed User vault authority and recorded migration proof."""

import copy
import hashlib
import os
from collections import OrderedDict
from threading import Lock
from typing import Literal

from google.cloud import firestore
from pydantic import ValidationError

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.encrypted.private_resources import (
    MAX_REGISTRY_PAGE_BYTES,
    verify_private_registry_transition,
)
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.firestore import BoundedTransaction
from folioview_shared.identity import owner_key

from ..firestore_reads import read_documents
from ..resources import FirestoreUserResourceStore, ResourceUnavailable, SQLiteUserResourceStore
from .legacy_baselines import store_cache_key
from .recovery import COLLECTION as HEADS
from .recovery import (
    ClosedModel,
    CurrentHead,
    Digest,
    EpochSeconds,
    Identifier,
    KeyId,
    OperationId,
    RegistryHead,
    Version,
)
from .registry_pages import COLLECTION as HISTORY
from .registry_pages import _index
from .registry_transition import UserRegistryTransition
from .report_sources import HOLDINGS_FENCES
from .source_invalidations import INVALIDATION_RECEIPTS, SOURCE_INDEX

WITNESSES = "user_private_handover_witnesses"
HANDOVERS = "user_private_handover_receipts"
ARCHIVE_RECORDS = "user_private_archive_records"
_BYTES_FIELDS = {HEADS: "view", HISTORY: "entry", HANDOVERS: "record", ARCHIVE_RECORDS: "record"}
_MAX_VERIFIED_START_CACHE = 128
_VERIFIED_START_CACHE: OrderedDict[tuple, tuple] = OrderedDict()
_VERIFIED_START_LOCK = Lock()


def clear_verified_start_cache():
    with _VERIFIED_START_LOCK:
        _VERIFIED_START_CACHE.clear()


def evict_verified_start_cache(store, owner, vault=None):
    target_store = store_cache_key(store)
    with _VERIFIED_START_LOCK:
        stale = [
            key
            for key in _VERIFIED_START_CACHE
            if key[0] == target_store and key[1] == owner and (vault is None or key[2] == vault)
        ]
        for key in stale:
            _VERIFIED_START_CACHE.pop(key, None)


class FrozenScope(ClosedModel):
    ownerSubject: Digest
    vaultId: Identifier
    rootKeyId: KeyId
    freezeId: OperationId
    writerEpoch: Literal[2]
    baselineDigest: Digest
    operationsDigest: Digest
    tombstonesDigest: Digest
    activeLegacyAgents: EpochSeconds
    unsettledLegacyOperations: EpochSeconds


class CutoverReceipt(ClosedModel):
    ownerSubject: Digest
    vaultId: Identifier
    baselineDigest: Digest
    rootKeyId: KeyId
    operationId: OperationId
    transitionFingerprint: Digest
    nextVaultVersion: Version
    registryStart: RegistryHead
    writerEpoch: Literal[2]


def _witness(raw, owner, vault):
    if raw is None:
        raise ContractError("source_unavailable")
    try:
        value = FrozenScope.model_validate(raw)
    except ValidationError:
        raise ContractError("authorization_unavailable") from None
    if (
        (value.ownerSubject, value.vaultId) != (owner, vault)
        or value.activeLegacyAgents
        or value.unsettledLegacyOperations
    ):
        raise ContractError("source_unavailable")
    return value


class UserAuthorityCutover:
    """Access the signed registry start retained by the completed authority transfer."""

    def __init__(self, store):
        self.store = store
        self.verifier = UserRegistryTransition(store)
        if isinstance(store, SQLiteUserResourceStore):
            with store.connection() as db:
                for collection in (
                    WITNESSES,
                    HANDOVERS,
                    SOURCE_INDEX,
                    INVALIDATION_RECEIPTS,
                    HOLDINGS_FENCES,
                ):
                    db.execute(
                        f"CREATE TABLE IF NOT EXISTS {collection} "
                        "(owner TEXT PRIMARY KEY, value TEXT NOT NULL)"
                    )

    def _named_store(self):
        if not isinstance(self.store, (SQLiteUserResourceStore, FirestoreUserResourceStore)):
            raise ContractError("authorization_unavailable")
        if isinstance(self.store, FirestoreUserResourceStore):
            if self.store.client._database != "user-data":
                raise ContractError("authorization_unavailable")
        elif "K_SERVICE" in os.environ:
            raise ContractError("authorization_unavailable")

    def read_start(self, uid, vault, nonce, *, now, allow_deleted=False):
        evidence, _ = self.verified_start(uid, vault, nonce, now=now, allow_deleted=allow_deleted)
        return evidence

    def verified_start(
        self, uid, vault, nonce, *, now, allow_deleted=False, prefetched=None, use_cache=False
    ):
        validate_schema("OperationIdentifier", nonce)
        self._named_store()
        owner = owner_key(uid)
        store_key = store_cache_key(self.store) if use_cache else None

        def build_reply(head, first, root_jwk, first_bundle, stored):
            reply = {
                "contractVersion": CONTRACT_VERSION,
                "profile": "folioview.owner-registry-start-evidence.v1",
                "nonce": nonce,
                "ownerSubject": owner,
                "vaultId": vault,
                "rootKeyId": head.rootKeyId,
                "vaultVersion": head.vaultVersion,
                "archive": head.archive.model_dump(),
                "registry": head.registry.model_dump(),
                "registryStart": first,
                "sourcesDigest": head.sourcesDigest,
                "rootJwk": root_jwk,
                "signedTransition": stored["signedTransition"],
                "firstBundle": first_bundle,
            }
            if len(canonical_json(reply)) > MAX_REGISTRY_PAGE_BYTES:
                raise ContractError("payload_too_large")
            return reply

        def snapshot(read, _create):
            stored, raw_head = (
                prefetched if prefetched is not None else read(((HANDOVERS, owner), (HEADS, owner)))
            )
            if stored is None or raw_head is None:
                raise ContractError("not_found")
            receipt, head = self._installed(stored, raw_head, owner, vault)
            if head.archive.state != "active" and not (
                allow_deleted and head.archive.state == "deleted"
            ):
                raise ContractError("key_authorization_required")
            first = receipt.registryStart.model_dump()
            cache_key = None
            if use_cache:
                transition_digest = hashlib.sha256(
                    canonical_json(stored["signedTransition"])
                ).hexdigest()
                cache_key = (
                    store_key,
                    owner,
                    vault,
                    receipt.baselineDigest,
                    head.rootKeyId,
                    first["registryEpoch"],
                    first["registrySequence"],
                    transition_digest,
                )
                with _VERIFIED_START_LOCK:
                    cached = _VERIFIED_START_CACHE.get(cache_key)
                    if cached is not None:
                        _VERIFIED_START_CACHE.move_to_end(cache_key)
                if (
                    cached is not None
                    and not isinstance(now, bool)
                    and type(now) is int
                    and now >= cached[3]
                ):
                    root_jwk, first_bundle, accepted, _ = cached
                    return (
                        build_reply(
                            head,
                            first,
                            copy.deepcopy(root_jwk),
                            copy.deepcopy(first_bundle),
                            stored,
                        ),
                        accepted,
                    )
            key = _index(owner, vault, first["registryEpoch"], first["registrySequence"])
            entry = read(((HISTORY, key),))[0]
            if (
                entry is None
                or entry.keys() != {"head", "bundle", "rootJwk"}
                or entry["head"] != first
            ):
                raise ContractError("authorization_unavailable")
            accepted = verify_private_registry_transition(
                stored["signedTransition"],
                first_bundle=entry["bundle"],
                root_jwk=entry["rootJwk"],
                owner_subject=owner,
                vault_id=vault,
                pinned_root_key_id=head.rootKeyId,
                authenticated_start=first,
                previous=None,
                now=now,
            )
            if accepted.head() != first:
                raise ContractError("registry_conflict")
            if use_cache and cache_key is not None:
                _, transition_payload = _signed_parts(stored["signedTransition"])
                min_valid_now = max(accepted.registry.issued_at, transition_payload["issuedAt"])
                with _VERIFIED_START_LOCK:
                    _VERIFIED_START_CACHE[cache_key] = (
                        copy.deepcopy(entry["rootJwk"]),
                        copy.deepcopy(entry["bundle"]),
                        accepted,
                        min_valid_now,
                    )
                    _VERIFIED_START_CACHE.move_to_end(cache_key)
                    while len(_VERIFIED_START_CACHE) > _MAX_VERIFIED_START_CACHE:
                        _VERIFIED_START_CACHE.popitem(last=False)
            return build_reply(head, first, entry["rootJwk"], entry["bundle"], stored), accepted

        try:
            return self._transaction(snapshot, writes=False)
        except ContractError:
            raise
        except ResourceUnavailable as error:
            if isinstance(error.__cause__, ContractError):
                raise error.__cause__ from None
            raise ContractError("authorization_unavailable") from None
        except (ValidationError, ValueError):
            raise ContractError("authorization_unavailable") from None

    @staticmethod
    def _installed(saved, head, owner, vault):
        if (
            type(saved) is not dict
            or saved.keys() != {"packetDigest", "freezeId", "signedTransition", "receipt"}
            or type(saved["receipt"]) is not dict
        ):
            raise ContractError("authorization_unavailable")
        receipt = CutoverReceipt.model_validate(saved["receipt"])
        live = CurrentHead.model_validate(head)
        handover = live.handover
        if (
            (receipt.ownerSubject, receipt.vaultId) != (owner, vault)
            or (live.ownerSubject, live.vaultId) != (owner, vault)
            or live.rootKeyId != receipt.rootKeyId
            or handover is None
            or handover.operationId != receipt.operationId
            or handover.baselineDigest != receipt.baselineDigest
            or handover.writerEpoch != receipt.writerEpoch
            or live.registry.registryEpoch < receipt.registryStart.registryEpoch
            or live.vaultVersion < receipt.nextVaultVersion
        ):
            raise ContractError("version_conflict")
        return receipt, live

    def _read(self, cells):
        if isinstance(self.store, SQLiteUserResourceStore):
            with self.store.connection() as db:
                return self._read_sqlite(db, cells)
        return self._read_firestore(None, cells)

    @staticmethod
    def _read_sqlite(db, cells):
        values = []
        for table, key in cells:
            column = "entry" if table == HISTORY else "owner"
            row = db.execute(f"SELECT value FROM {table} WHERE {column}=?", (key,)).fetchone()
            values.append(strict_json_loads(row[0]) if row else None)
        return values

    def _references(self, cells):
        return [self.store.client.collection(table).document(key) for table, key in cells]

    def _read_firestore(self, txn, cells):
        values = []
        for start in range(0, len(cells), 13):
            chunk = cells[start : start + 13]
            rows = read_documents(self.store.client, txn, self._references(chunk), maximum=13)
            for (table, _), row in zip(chunk, rows, strict=True):
                field = _BYTES_FIELDS.get(table)
                if row is not None and field is not None:
                    if row.keys() != {field} or type(row[field]) is not bytes:
                        raise ContractError("authorization_unavailable")
                    row = strict_json_loads(row[field])
                values.append(row)
        return values

    def _transaction(self, callback, *, writes, replace=()):
        if isinstance(self.store, SQLiteUserResourceStore):
            with self.store.connection() as db:
                db.execute("BEGIN IMMEDIATE" if writes else "BEGIN")

                def create(values):
                    for (table, key), value in values.items():
                        if (table, key) in replace:
                            changed = db.execute(
                                f"UPDATE {table} SET value=? WHERE owner=?",
                                (canonical_json(value).decode(), key),
                            )
                            if changed.rowcount != 1:
                                raise ContractError("version_conflict")
                            continue
                        db.execute(
                            f"INSERT INTO {table} VALUES (?, ?)",
                            (key, canonical_json(value).decode()),
                        )

                return callback(lambda cells: self._read_sqlite(db, cells), create)

        if not writes:

            def forbid_writes(_values):
                raise ContractError("authorization_unavailable")

            return callback(lambda cells: self._read_firestore(None, cells), forbid_writes)

        @firestore.transactional
        def run(transaction):
            def create(values):
                for cell, ref in zip(values, self._references(values), strict=True):
                    field = _BYTES_FIELDS.get(cell[0])
                    body = values[cell]
                    write = transaction.update if cell in replace else transaction.create
                    write(ref, {field: canonical_json(body)} if field else body)

            return callback(lambda cells: self._read_firestore(transaction, cells), create)

        return run(BoundedTransaction(self.store.client, max_attempts=3))
