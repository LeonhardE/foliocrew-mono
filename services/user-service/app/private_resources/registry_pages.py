"""Immutable verified registry entries and bounded, fixed-target recovery pages."""

import copy
import hashlib
import time
from collections import OrderedDict
from threading import Lock
from typing import Literal

from google.cloud import firestore

from folioview_shared.encrypted.authority import RegistryCertificateMemo, verify_registry
from folioview_shared.encrypted.constants import CONTRACT_VERSION, MAX_REGISTRY_BYTES
from folioview_shared.encrypted.crypto import verify_jws
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.encrypted.private_resources import (
    MAX_REGISTRY_PAGE_BYTES,
    PrivateRegistryCursor,
)
from folioview_shared.encrypted.schema import validate_schema
from folioview_shared.firestore import BoundedTransaction
from folioview_shared.identity import owner_key

from ..firestore_reads import read_documents
from ..resources import FirestoreUserResourceStore, ResourceUnavailable, SQLiteUserResourceStore
from .legacy_baselines import store_cache_key
from .recovery import ClosedModel, Identifier, RecoveryHeads, RegistryHead

PROFILE = "folioview.owner-registry-page.v1"
ORIGINAL_HEAD_PROFILE = "folioview.owner-original-registry-head.v1"
COLLECTION = "user_private_registry_history"
MAX_ENTRY_BYTES = MAX_REGISTRY_BYTES + 1024
MAX_PAGE_ENTRIES = 4
HISTORY_READ_BATCH_SIZE = 64
_MAX_VERIFIED_SUCCESSOR_CACHE = 256
_VERIFIED_SUCCESSOR_CACHE: OrderedDict[tuple, object] = OrderedDict()
_VERIFIED_SUCCESSOR_LOCK = Lock()
_MAX_HISTORY_ENTRY_CACHE = 1024
_HISTORY_ENTRY_CACHE: OrderedDict[tuple, dict] = OrderedDict()
_HISTORY_ENTRY_LOCK = Lock()


def clear_history_cache():
    with _HISTORY_ENTRY_LOCK:
        _HISTORY_ENTRY_CACHE.clear()
    with _VERIFIED_SUCCESSOR_LOCK:
        _VERIFIED_SUCCESSOR_CACHE.clear()


def evict_history_cache(store, owner, vault=None):
    target_store = store_cache_key(store)
    with _HISTORY_ENTRY_LOCK:
        stale = [
            key
            for key in _HISTORY_ENTRY_CACHE
            if key[0] == target_store and key[1] == owner and (vault is None or key[2] == vault)
        ]
        for key in stale:
            _HISTORY_ENTRY_CACHE.pop(key, None)
    with _VERIFIED_SUCCESSOR_LOCK:
        stale = [
            key
            for key in _VERIFIED_SUCCESSOR_CACHE
            if key[0] == owner and (vault is None or key[1] == vault)
        ]
        for key in stale:
            _VERIFIED_SUCCESSOR_CACHE.pop(key, None)


class RegistryPageRequest(ClosedModel):
    contractVersion: Literal[CONTRACT_VERSION]
    profile: Literal[PROFILE]
    ownerSubject: Identifier
    vaultId: Identifier
    base: RegistryHead | None
    target: RegistryHead


class OriginalRegistryHeadRequest(ClosedModel):
    contractVersion: Literal[CONTRACT_VERSION]
    profile: Literal[ORIGINAL_HEAD_PROFILE]
    ownerSubject: Identifier
    vaultId: Identifier
    target: RegistryHead


def _index(owner, vault, epoch, sequence):
    return hashlib.sha256(canonical_json([owner, vault, epoch, sequence])).hexdigest()


class RegistryHistory:
    def __init__(self, heads: RecoveryHeads):
        self.heads = heads
        self.store = heads.store

    def _collection(self):
        if not isinstance(self.store, FirestoreUserResourceStore):
            raise ContractError("authorization_unavailable")
        return self.store.client.collection(COLLECTION)

    @staticmethod
    def _entry(raw, sequence):
        if not isinstance(raw, (str, bytes)):
            raise ContractError("authorization_unavailable")
        try:
            value = strict_json_loads(raw, max_bytes=MAX_ENTRY_BYTES)
            if type(value) is not dict or value.keys() != {"head", "bundle", "rootJwk"}:
                raise ValueError
            head = RegistryHead.model_validate(value["head"]).model_dump()
            if head["registrySequence"] != sequence:
                raise ValueError
            return value
        except (ContractError, ValueError):
            raise ContractError("authorization_unavailable") from None

    def stage(self, bundle: dict, *, root_jwk: dict, cursor: PrivateRegistryCursor):
        """Stage a bundle after its complete chain or signed transition is verified."""
        registry = cursor.registry
        validate_schema("PublicJWK", root_jwk)
        verified = verify_registry(
            bundle,
            root_jwk=root_jwk,
            pinned_root_key_id=registry.root_key_id,
            owner_subject=registry.owner_subject,
            vault_id=registry.vault_id,
            root_epoch=registry.root_epoch,
            now=registry.issued_at,
        )
        if PrivateRegistryCursor(verified, cursor.registry_epoch).head() != cursor.head():
            raise ContractError("registry_conflict")
        key = _index(
            registry.owner_subject,
            registry.vault_id,
            cursor.registry_epoch,
            registry.registry_sequence,
        )
        body = canonical_json({"head": cursor.head(), "bundle": bundle, "rootJwk": root_jwk})
        if len(body) > MAX_ENTRY_BYTES:
            raise ContractError("payload_too_large")
        if isinstance(self.store, SQLiteUserResourceStore):
            with self.store.connection() as db:
                db.execute(
                    f"CREATE TABLE IF NOT EXISTS {COLLECTION} "
                    "(entry TEXT PRIMARY KEY, value TEXT NOT NULL)"
                )
                db.execute("BEGIN IMMEDIATE")
                previous = db.execute(
                    f"SELECT value FROM {COLLECTION} WHERE entry=?", (key,)
                ).fetchone()
                identical = previous is None or previous[0] == body.decode()
                if previous is None:
                    db.execute(
                        f"INSERT INTO {COLLECTION}(entry,value) VALUES (?,?)", (key, body.decode())
                    )
            if not identical:
                raise ContractError("registry_conflict")
            return

        reference = self._collection().document(key)

        @firestore.transactional
        def write(transaction):
            current = reference.get(transaction=transaction, timeout=4, retry=None)
            if not current.exists:
                transaction.set(reference, {"entry": body})
            elif current.to_dict() != {"entry": body}:
                raise ContractError("registry_conflict")

        write(BoundedTransaction(self.store.client, max_attempts=2))

    def _entries(self, scope, epoch, sequences):
        seq_list = list(sequences)
        if not seq_list:
            return []
        keys = [_index(scope["ownerSubject"], scope["vaultId"], epoch, n) for n in seq_list]
        if isinstance(self.store, SQLiteUserResourceStore):
            placeholders = ", ".join("?" for _ in keys)
            try:
                with self.store.connection() as db:
                    found = dict(
                        db.execute(
                            f"SELECT entry,value FROM {COLLECTION} WHERE entry IN ({placeholders})",
                            keys,
                        )
                    )
            except ResourceUnavailable:
                raise ContractError("authorization_unavailable") from None
            values = [found.get(key) for key in keys]
        else:
            collection = self._collection()
            docs = read_documents(
                self.store.client,
                None,
                [collection.document(key) for key in keys],
                maximum=HISTORY_READ_BATCH_SIZE,
            )
            values = [
                doc["entry"] if type(doc) is dict and doc.keys() == {"entry"} else None
                for doc in docs
            ]
        return [self._entry(raw, sequence) for raw, sequence in zip(values, seq_list, strict=True)]

    def _entries_cached(self, scope, epoch, sequences):
        seq_list = list(sequences)
        if not seq_list:
            return []
        store_key = store_cache_key(self.store)
        resolved = {}
        with _HISTORY_ENTRY_LOCK:
            for sequence in seq_list:
                cache_key = (
                    store_key,
                    scope["ownerSubject"],
                    scope["vaultId"],
                    epoch,
                    sequence,
                )
                cached = _HISTORY_ENTRY_CACHE.get(cache_key)
                if cached is not None:
                    _HISTORY_ENTRY_CACHE.move_to_end(cache_key)
                    resolved[sequence] = copy.deepcopy(cached)
        missing = [sequence for sequence in seq_list if sequence not in resolved]
        if missing:
            fetched = self._entries(scope, epoch, missing)
            with _HISTORY_ENTRY_LOCK:
                for sequence, entry in zip(missing, fetched, strict=True):
                    cache_key = (
                        store_key,
                        scope["ownerSubject"],
                        scope["vaultId"],
                        epoch,
                        sequence,
                    )
                    _HISTORY_ENTRY_CACHE[cache_key] = copy.deepcopy(entry)
                    _HISTORY_ENTRY_CACHE.move_to_end(cache_key)
                    while len(_HISTORY_ENTRY_CACHE) > _MAX_HISTORY_ENTRY_CACHE:
                        _HISTORY_ENTRY_CACHE.popitem(last=False)
            for sequence, entry in zip(missing, fetched, strict=True):
                resolved[sequence] = entry
        return [resolved[sequence] for sequence in seq_list]

    @staticmethod
    def _verify_entry(entry, scope, epoch, memo, *, now, previous=None):
        registry = verify_registry(
            entry["bundle"],
            root_jwk=entry["rootJwk"],
            pinned_root_key_id=scope["rootKeyId"],
            owner_subject=scope["ownerSubject"],
            vault_id=scope["vaultId"],
            previous=previous,
            now=now,
            signature_memo=memo,
        )
        if PrivateRegistryCursor(registry, epoch).head() != entry["head"]:
            raise ContractError("authorization_unavailable")
        return registry

    def _read(self, scope, epoch, sequences, *, memo=None):
        entries = self._entries(scope, epoch, sequences)
        memo = memo if memo is not None else RegistryCertificateMemo()
        try:
            for entry in entries:
                self._verify_entry(entry, scope, epoch, memo, now=int(time.time()))
        except ContractError:
            raise ContractError("authorization_unavailable") from None
        return entries

    def successors(self, scope, start, target_sequence, root, now, *, use_cache=False):
        """Read every signed successor against its predecessor and exact stored head."""
        registry = start.registry
        epoch = start.registry_epoch
        memo = RegistryCertificateMemo()
        bundles = []
        wall_time = int(time.time())
        for first in range(
            registry.registry_sequence + 1, target_sequence + 1, HISTORY_READ_BATCH_SIZE
        ):
            numbers = range(first, min(target_sequence + 1, first + HISTORY_READ_BATCH_SIZE))
            batch = (
                self._entries_cached(scope, epoch, numbers)
                if use_cache
                else self._entries(scope, epoch, numbers)
            )
            for entry in batch:
                if entry["rootJwk"] != root:
                    raise ContractError("authorization_unavailable")
                try:
                    if use_cache:
                        registry = self._verify_successor_cached(
                            entry,
                            scope,
                            epoch,
                            memo,
                            root=root,
                            previous=registry,
                            now=min(now, wall_time),
                        )
                    else:
                        registry = self._verify_entry(
                            entry, scope, epoch, memo, previous=registry, now=min(now, wall_time)
                        )
                except ContractError:
                    # Preserve the distinction between a corrupt storage row and a valid
                    # checkpoint that conflicts with its predecessor or the request time.
                    try:
                        self._verify_entry(entry, scope, epoch, memo, now=wall_time)
                    except ContractError:
                        raise ContractError("authorization_unavailable") from None
                    raise
                bundles.append(entry["bundle"])
        return registry, bundles

    @classmethod
    def _verify_successor_cached(cls, entry, scope, epoch, memo, *, root, previous, now):
        if isinstance(now, bool) or type(now) is not int or now < 0:
            raise ContractError("malformed_request")
        entry_digest = hashlib.sha256(canonical_json(entry)).hexdigest()
        root_digest = hashlib.sha256(canonical_json(root)).hexdigest()
        cache_key = (
            scope["ownerSubject"],
            scope["vaultId"],
            scope["rootKeyId"],
            epoch,
            entry["head"]["registrySequence"],
            entry_digest,
            root_digest,
            previous.root_epoch,
            previous.registry_sequence,
            previous.checkpoint_digest,
            previous.issued_at,
        )
        with _VERIFIED_SUCCESSOR_LOCK:
            cached = _VERIFIED_SUCCESSOR_CACHE.get(cache_key)
            if cached is not None:
                _VERIFIED_SUCCESSOR_CACHE.move_to_end(cache_key)
        if cached is not None:
            if cached.issued_at > now:
                raise ContractError("registry_conflict")
            return cached
        verified = cls._verify_entry(entry, scope, epoch, memo, previous=previous, now=now)
        with _VERIFIED_SUCCESSOR_LOCK:
            _VERIFIED_SUCCESSOR_CACHE[cache_key] = verified
            _VERIFIED_SUCCESSOR_CACHE.move_to_end(cache_key)
            while len(_VERIFIED_SUCCESSOR_CACHE) > _MAX_VERIFIED_SUCCESSOR_CACHE:
                _VERIFIED_SUCCESSOR_CACHE.popitem(last=False)
        return verified

    def _require_original_target(self, uid, vault, head, target):
        if (
            head.get("handover") is None
            or head["archive"]["state"] != "active"
            or target["registryEpoch"] != 1
            or (head["registryStart"] or {}).get("registryEpoch") != 2
        ):
            raise ContractError("registry_conflict")
        from .authority_cutover import UserAuthorityCutover

        proof = UserAuthorityCutover(self.store).read_start(
            uid, vault, "original_registry_target_page", now=int(time.time())
        )
        if (
            proof["rootKeyId"] != head["rootKeyId"]
            or proof["registryStart"] != head["registryStart"]
            or proof["archive"] != head["archive"]
        ):
            raise ContractError("registry_conflict")
        transition = verify_jws(
            proof["signedTransition"],
            proof["rootJwk"],
            typ="fv-control+jws",
            expected_kid=head["rootKeyId"],
        )
        if transition["previousHead"] != target:
            raise ContractError("registry_conflict")

    def page(self, uid: str, vault: str, request: RegistryPageRequest):
        owner = owner_key(uid)
        if request.ownerSubject != owner or request.vaultId != vault:
            raise ContractError("not_found")
        head = self.heads.read(owner)
        if head is None or head["ownerSubject"] != owner or head["vaultId"] != vault:
            raise ContractError("not_found")
        target = request.target.model_dump()
        if target != head["registry"]:
            self._require_original_target(uid, vault, head, target)
        epoch = request.target.registryEpoch
        base = request.base
        if (base is None and epoch != 1) or (
            base is not None
            and (
                base.registryEpoch != epoch
                or base.registrySequence >= request.target.registrySequence
            )
        ):
            raise ContractError("registry_conflict")
        start = 1 if base is None else base.registrySequence + 1
        tail = min(
            request.target.registrySequence, start + MAX_PAGE_ENTRIES - 1 - int(base is not None)
        )
        sequences = list(range(start, tail + 1))
        if base is not None:
            sequences.insert(0, base.registrySequence)
        entries = self._read(head, epoch, sequences)
        if base is not None and entries.pop(0)["head"] != base.model_dump():
            raise ContractError("registry_conflict")

        page = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROFILE,
            "ownerSubject": owner,
            "vaultId": vault,
            "rootKeyId": head["rootKeyId"],
            "base": base.model_dump() if base is not None else None,
            "target": target,
            "bundles": [],
        }
        for entry in entries:
            current = entry["head"]
            if (
                current["registryEpoch"] != epoch
                or current["keyEpoch"] > request.target.keyEpoch
                or (
                    current["registrySequence"] == request.target.registrySequence
                    and current != target
                )
            ):
                raise ContractError("authorization_unavailable")
            page["bundles"].append(entry["bundle"])
            if len(canonical_json(page)) > MAX_REGISTRY_PAGE_BYTES:
                page["bundles"].pop()
                break
        if not page["bundles"]:
            raise ContractError("payload_too_large")
        return page

    def original_head(self, uid: str, vault: str, request: OriginalRegistryHeadRequest):
        owner = owner_key(uid)
        if request.ownerSubject != owner or request.vaultId != vault:
            raise ContractError("not_found")
        head = self.heads.read(owner)
        if head is None or head["ownerSubject"] != owner or head["vaultId"] != vault:
            raise ContractError("not_found")
        target = request.target.model_dump()
        self._require_original_target(uid, vault, head, target)
        [entry] = self._read(head, 1, [request.target.registrySequence])
        if entry["head"] != target:
            raise ContractError("registry_conflict")
        return {
            "contractVersion": CONTRACT_VERSION,
            "profile": ORIGINAL_HEAD_PROFILE,
            "ownerSubject": owner,
            "vaultId": vault,
            "rootKeyId": head["rootKeyId"],
            "target": target,
            "bundle": entry["bundle"],
        }
