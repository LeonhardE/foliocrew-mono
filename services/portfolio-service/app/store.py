"""Bounded, atomic storage for ciphertext and trusted public authority replicas."""

import copy
import hashlib
import os
import sqlite3
from contextlib import closing
from functools import lru_cache
from pathlib import Path

from folioview_shared.encrypted.budgets import check_document_budget
from folioview_shared.encrypted.constants import MAX_READ_BYTES, MAX_STORED_DOCUMENT_BYTES
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.encrypted.reference_history import (
    decode_reference_history,
    encode_reference_history,
)
from folioview_shared.encrypted.reference_history_v2 import (
    MAX_EXPANDED_HISTORY_BYTES,
    STORAGE_HISTORY_V2_FORMAT,
    decode_storage_history_v2,
    encode_storage_history_v2,
)

COLLECTIONS = frozenset(
    {
        "portfolio_authorities",
        "portfolio_heads",
        "portfolio_snapshots",
        "portfolio_snapshot_notes",
        "portfolio_operations",
        "portfolio_source_states",
        "portfolio_source_mutations",
        "portfolio_upload_cancellations",
        "portfolio_erasure_generation",
    }
)
MAX_BATCH_DOCUMENTS = 30
ACCOUNT_COLLECTIONS = tuple(sorted(COLLECTIONS - {"portfolio_erasure_generation"}))
SOURCE_HISTORY_COLLECTIONS = (
    "portfolio_snapshots",
    "portfolio_snapshot_notes",
    "portfolio_operations",
    "portfolio_source_mutations",
)
_TRANSFER_HISTORY_FORMAT = "folioview.portfolio-authority-history.segments.v1"
_HISTORY_PER_SEGMENT = 32
_MAX_HISTORY_SEGMENTS = 4
_MAX_EXPANDED_V2_ROW_BYTES = MAX_STORED_DOCUMENT_BYTES + MAX_EXPANDED_HISTORY_BYTES


class StoreUnavailable(RuntimeError):
    def __init__(self):
        super().__init__("Portfolio storage is temporarily unavailable.")


def _batch_paths(paths):
    if (
        type(paths) is not list
        or not 1 <= len(paths) <= MAX_BATCH_DOCUMENTS
        or any(type(path) is not str for path in paths)
        or len(set(paths)) != len(paths)
    ):
        raise StoreUnavailable
    return paths


def document_id(*parts: str) -> str:
    return hashlib.sha256(canonical_json(list(parts))).hexdigest()


def document_path(collection: str, *parts: str) -> str:
    if collection not in COLLECTIONS:
        raise ValueError("Invalid Portfolio collection.")
    return f"{collection}/{document_id(*parts)}"


def _history_row(path: str) -> bool:
    return path.split("/", 1)[0] == "portfolio_authorities"


def _history_budget(value: dict) -> int:
    # Allocate the existing read ceiling across the complete expanded row.
    # Keep non-history data under its original storage bound as well.
    remainder = len(canonical_json({**value, "registryHistory": []})) - 2
    if remainder > MAX_STORED_DOCUMENT_BYTES or remainder >= MAX_READ_BYTES:
        raise ContractError("payload_too_large")
    return MAX_READ_BYTES - remainder


def _decode_transfer_history(value, budget):
    if value.keys() != {"format", "segments"} or type(value["segments"]) is not list:
        raise StoreUnavailable
    segments = value["segments"]
    if not 1 <= len(segments) <= _MAX_HISTORY_SEGMENTS:
        raise StoreUnavailable
    result = []
    for index, segment in enumerate(segments):
        remaining = budget if not result else budget - len(canonical_json(result)) + 1
        decoded = decode_reference_history(segment, max_expanded_bytes=remaining)
        if index < len(segments) - 1 and len(decoded) != _HISTORY_PER_SEGMENT:
            raise StoreUnavailable
        result.extend(decoded)
    if len(canonical_json(result)) > budget:
        raise StoreUnavailable
    return result


def _encode_transfer_history(value, budget):
    if (
        type(value) is not list
        or not 1 <= len(value) <= _HISTORY_PER_SEGMENT * _MAX_HISTORY_SEGMENTS
    ):
        raise ContractError("malformed_request")
    if len(canonical_json(value)) > budget:
        raise ContractError("payload_too_large")
    return {
        "format": _TRANSFER_HISTORY_FORMAT,
        "segments": [
            encode_reference_history(
                value[start : start + _HISTORY_PER_SEGMENT], max_expanded_bytes=budget
            )
            for start in range(0, len(value), _HISTORY_PER_SEGMENT)
        ],
    }


def _read_document(value: dict, *, path: str) -> dict:
    """Expand bounded legacy or referenced storage without changing authority.

    Only the existing unindexed history field may use canonical bytes. Physical
    JSON/SDK documents retain their 768 KiB ceiling; expanded authority rows fit
    the existing 1 MiB read ceiling. Complete signature and lifecycle checks run
    on the restored arrays at their normal callers, including after batch reads.
    """
    try:
        if _history_row(path) and isinstance(value.get("registryHistory"), bytes):
            payload = value["registryHistory"]
            history = strict_json_loads(payload, max_bytes=MAX_STORED_DOCUMENT_BYTES)
            if canonical_json(history) != payload:
                raise StoreUnavailable
            value = {**value, "registryHistory": history}
        physical = canonical_json(value)
        if len(physical) > MAX_STORED_DOCUMENT_BYTES:
            raise ContractError("payload_too_large")
        if _history_row(path) and "registryHistory" in value:
            # Validate references before canonical JSON can normalize 0.0 to 0.
            history = value["registryHistory"]
            if type(history) is dict and history.get("format") == STORAGE_HISTORY_V2_FORMAT:
                remainder = len(canonical_json({**value, "registryHistory": []})) - 2
                if remainder > MAX_STORED_DOCUMENT_BYTES:
                    raise ContractError("payload_too_large")
                v2_budget = min(MAX_EXPANDED_HISTORY_BYTES, _MAX_EXPANDED_V2_ROW_BYTES - remainder)
                expanded = decode_storage_history_v2(history, max_expanded_bytes=v2_budget)
                value = {**value, "registryHistory": expanded}
                if len(canonical_json(value)) > _MAX_EXPANDED_V2_ROW_BYTES:
                    raise ContractError("payload_too_large")
            else:
                budget = _history_budget(value)
                if type(history) is dict and history.get("format") == _TRANSFER_HISTORY_FORMAT:
                    if (
                        path.split("/", 1)[0] != "portfolio_authorities"
                        or "registryStart" not in value
                    ):
                        raise StoreUnavailable
                    expanded = _decode_transfer_history(history, budget)
                else:
                    expanded = decode_reference_history(history, max_expanded_bytes=budget)
                value = {**value, "registryHistory": expanded}
                if len(canonical_json(value)) > MAX_READ_BYTES:
                    raise ContractError("payload_too_large")
        # Preserve numeric types for the authority schema's own integer checks.
        # Canonical JSON is a byte-accounting tool, not a trusted normalization.
        return copy.deepcopy(value)
    except ContractError:
        raise StoreUnavailable from None


def _firestore_document(value: dict, *, path: str) -> dict:
    if _history_row(path) and type(value.get("registryHistory")) in (list, dict):
        return {**value, "registryHistory": canonical_json(value["registryHistory"])}
    return value


def stored_document(value: dict, *, path: str, project: str, database: str) -> dict:
    """Account for the exact SDK Document, not a JSON-only size estimate.

    No client, credentials or RPC is constructed. Ciphertext is one JSON string,
    rather than a deeply indexed map. Deployment must exempt that opaque field
    from indexing before private content is enabled.
    """
    from google.cloud.firestore_v1._helpers import encode_dict
    from google.cloud.firestore_v1.types import Document

    history_row = _history_row(path) and "registryHistory" in value
    data = strict_json_loads(
        canonical_json(value),
        max_bytes=_MAX_EXPANDED_V2_ROW_BYTES if history_row else MAX_STORED_DOCUMENT_BYTES,
    )
    if history_row:
        # Normal service writers still provide every original signed bundle.
        # Reference storage neither installs an authority nor skips its checks.
        history, budget = data["registryHistory"], _history_budget(data)
        if type(history) is not list:
            raise ContractError("malformed_request")
        if len(canonical_json(history)) <= budget:
            if path.split("/", 1)[0] == "portfolio_authorities" and "registryStart" in data:
                data["registryHistory"] = _encode_transfer_history(history, budget)
            else:
                data["registryHistory"] = encode_reference_history(
                    history, max_expanded_bytes=budget
                )
        else:
            remainder = MAX_READ_BYTES - budget
            v2_budget = min(MAX_EXPANDED_HISTORY_BYTES, _MAX_EXPANDED_V2_ROW_BYTES - remainder)
            data["registryHistory"] = encode_storage_history_v2(
                history, max_expanded_bytes=v2_budget
            )
    name = f"projects/{project}/databases/{database}/documents/{path}"
    encoded = Document(
        name=name, fields=encode_dict(_firestore_document(data, path=path))
    )._pb.SerializeToString()
    check_document_budget(data, encoded_document=encoded)
    return data


def _history_page_args(owner: str, source: str, before_revision: int | None, limit: int) -> None:
    if not owner or not source or type(limit) is not int or not 1 <= limit <= 21:
        raise StoreUnavailable
    if before_revision is not None and (type(before_revision) is not int or before_revision < 1):
        raise StoreUnavailable


class SQLiteTransaction:
    def __init__(self, connection, store):
        self.connection = connection
        self.store = store

    def get(self, path: str) -> dict | None:
        row = self.connection.execute(
            "SELECT body FROM portfolio_documents WHERE path = ?", (path,)
        ).fetchone()
        if row is None:
            return None
        try:
            value = strict_json_loads(row[0], max_bytes=MAX_STORED_DOCUMENT_BYTES)
        except ContractError:
            raise StoreUnavailable from None
        if type(value) is not dict:
            raise StoreUnavailable
        return _read_document(value, path=path)

    def put(self, path: str, value: dict) -> None:
        data = stored_document(
            value, path=path, project=self.store.project, database=self.store.database
        )
        self.connection.execute(
            "INSERT INTO portfolio_documents(path, body) VALUES (?, ?) "
            "ON CONFLICT(path) DO UPDATE SET body = excluded.body",
            (path, canonical_json(data).decode()),
        )

    def delete(self, path):
        self.connection.execute("DELETE FROM portfolio_documents WHERE path = ?", (path,))

    def erasure_page(self, collection, *, owner=None, source=None, limit=8, after=None):
        if owner is None and source is None and collection == "portfolio_source_states":
            condition, values = "json_extract(body, '$.state') = 'deleted'", ()
        elif collection in SOURCE_HISTORY_COLLECTIONS and owner and source:
            condition = (
                "json_extract(body, '$.ownerSubject') = ? AND json_extract(body, '$.sourceId') = ?"
            )
            values = (owner, source)
        elif collection in ACCOUNT_COLLECTIONS and owner and source is None:
            condition, values = "json_extract(body, '$.ownerSubject') = ?", (owner,)
        else:
            raise StoreUnavailable
        rows = self.connection.execute(
            "SELECT path, json_extract(body, '$.ownerSubject'), json_extract(body, '$.sourceId') "
            "FROM portfolio_documents WHERE path > ? AND path < ? AND "
            + condition
            + " ORDER BY path LIMIT ?",
            (after or collection + "/", collection + "0", *values, limit),
        )
        return list(rows)

    def snapshot_history_page(
        self, owner: str, source: str, *, before_revision: int | None = None, limit: int = 10
    ) -> list[dict]:
        _history_page_args(owner, source, before_revision, limit)
        condition = (
            "json_extract(body, '$.ownerSubject') = ? AND json_extract(body, '$.sourceId') = ?"
        )
        values: list[object] = [owner, source]
        if before_revision is not None:
            condition += " AND json_extract(body, '$.revision') < ?"
            values.append(before_revision)
        rows = self.connection.execute(
            "SELECT path, body FROM portfolio_documents WHERE path > ? AND path < ? AND "
            + condition
            + " ORDER BY json_extract(body, '$.revision') DESC LIMIT ?",
            ("portfolio_snapshots/", "portfolio_snapshots0", *values, limit),
        ).fetchall()
        result = []
        for path, body in rows:
            try:
                value = strict_json_loads(body, max_bytes=MAX_STORED_DOCUMENT_BYTES)
            except ContractError:
                raise StoreUnavailable from None
            if type(value) is not dict:
                raise StoreUnavailable
            result.append(_read_document(value, path=path))
        return result

    def get_many(self, paths: list[str]) -> dict:
        _batch_paths(paths)
        result = dict.fromkeys(paths)
        placeholders = ",".join("?" for _ in paths)
        for path, body in self.connection.execute(
            f"SELECT path, body FROM portfolio_documents WHERE path IN ({placeholders})", paths
        ):
            try:
                value = strict_json_loads(body, max_bytes=MAX_STORED_DOCUMENT_BYTES)
                if type(value) is not dict:
                    raise StoreUnavailable
                result[path] = _read_document(value, path=path)
            except ContractError:
                raise StoreUnavailable from None
        return result


class SQLitePortfolioStore:
    def __init__(self, path: str, *, project="local-portfolio", database="portfolio"):
        self.path = str(path)
        self.project = project
        self.database = database
        if self.path == ":memory:":
            raise ValueError("Use a private file for transactional local storage.")
        Path(self.path).parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with closing(self.connect()) as connection:
            connection.execute(
                "CREATE TABLE IF NOT EXISTS portfolio_documents "
                "(path TEXT PRIMARY KEY, body TEXT NOT NULL)"
            )
        Path(self.path).chmod(0o600)

    def connect(self):
        connection = sqlite3.connect(self.path, timeout=4, isolation_level=None)
        connection.execute("PRAGMA secure_delete = ON")
        return connection

    def get(self, path):
        with closing(self.connect()) as connection:
            return SQLiteTransaction(connection, self).get(path)

    def read_snapshot(self, callback):
        with closing(self.connect()) as connection:
            try:
                connection.execute("BEGIN")
                return callback(SQLiteTransaction(connection, self))
            finally:
                if connection.in_transaction:
                    connection.rollback()

    def transact(self, callback):
        with closing(self.connect()) as connection:
            try:
                connection.execute("BEGIN IMMEDIATE")
                result = callback(SQLiteTransaction(connection, self))
                connection.commit()
                return result
            except Exception:
                connection.rollback()
                raise


class FirestoreTransaction:
    def __init__(self, transaction, store):
        self.transaction = transaction
        self.store = store
        self.pending = []
        self._reads = {}
        self._read_bytes = 0

    def _remember(self, values):
        for path, value in values.items():
            if path in self._reads or len(self._reads) >= 128:
                continue
            size = len(canonical_json(value))
            if self._read_bytes + size <= 8 * 1024 * 1024:
                self._reads[path] = copy.deepcopy(value)
                self._read_bytes += size

    def get(self, path: str) -> dict | None:
        if path in self._reads:
            return copy.deepcopy(self._reads[path])
        row = self.store.client.document(path).get(
            transaction=self.transaction, timeout=4, retry=None
        )
        value = None
        if row.exists:
            value = row.to_dict()
            if type(value) is not dict:
                raise StoreUnavailable
            value = _read_document(value, path=path)
        self._remember({path: value})
        return value

    def put(self, path: str, value: dict) -> None:
        data = stored_document(
            value, path=path, project=self.store.project, database=self.store.database
        )
        self.pending.append((path, _firestore_document(data, path=path)))

    def delete(self, path):
        self.pending.append((path, None))

    def erasure_page(self, collection, *, owner=None, source=None, limit=8, after=None):
        from google.cloud.firestore_v1.base_query import FieldFilter

        query = self.store.client.collection(collection)
        if owner is None and source is None and collection == "portfolio_source_states":
            query = query.where(filter=FieldFilter("state", "==", "deleted"))
        elif collection in SOURCE_HISTORY_COLLECTIONS and owner and source:
            query = query.where(filter=FieldFilter("ownerSubject", "==", owner)).where(
                filter=FieldFilter("sourceId", "==", source)
            )
        elif collection in ACCOUNT_COLLECTIONS and owner and source is None:
            query = query.where(filter=FieldFilter("ownerSubject", "==", owner))
        else:
            raise StoreUnavailable
        query = query.select(["ownerSubject", "sourceId"]).order_by("__name__").limit(limit)
        if after:
            query = query.start_after({"__name__": self.store.client.document(after)})
        return [
            (row.reference.path, row.get("ownerSubject"), row.to_dict().get("sourceId"))
            for row in query.stream(transaction=self.transaction, timeout=4, retry=None)
        ]

    def snapshot_history_page(
        self, owner: str, source: str, *, before_revision: int | None = None, limit: int = 10
    ) -> list[dict]:
        from google.cloud import firestore
        from google.cloud.firestore_v1.base_query import FieldFilter

        _history_page_args(owner, source, before_revision, limit)
        query = (
            self.store.client.collection("portfolio_snapshots")
            .where(filter=FieldFilter("ownerSubject", "==", owner))
            .where(filter=FieldFilter("sourceId", "==", source))
        )
        if before_revision is not None:
            query = query.where(filter=FieldFilter("revision", "<", before_revision))
        query = query.order_by("revision", direction=firestore.Query.DESCENDING).limit(limit)
        result = []
        for row in query.stream(transaction=self.transaction, timeout=4, retry=None):
            value = row.to_dict()
            if type(value) is not dict:
                raise StoreUnavailable
            result.append(_read_document(value, path=row.reference.path))
        return result

    def get_many(self, paths: list[str]) -> dict:
        _batch_paths(paths)
        result = {path: copy.deepcopy(self._reads.get(path)) for path in paths}
        missing = [path for path in paths if path not in self._reads]
        if not missing:
            return result
        seen = set()
        rows = self.store.client.get_all(
            [self.store.client.document(path) for path in missing],
            transaction=self.transaction,
            timeout=4,
            retry=None,
        )
        for row in rows:
            path = row.reference.path
            if path not in missing or path in seen:
                raise StoreUnavailable
            seen.add(path)
            if row.exists:
                value = row.to_dict()
                if type(value) is not dict:
                    raise StoreUnavailable
                result[path] = _read_document(value, path=path)
        if len(seen) != len(missing):
            raise StoreUnavailable
        self._remember({path: result[path] for path in missing})
        return result

    def flush(self):
        for path, data in self.pending:
            reference = self.store.client.document(path)
            if data is None:
                self.transaction.delete(reference)
            else:
                self.transaction.set(reference, data)


class FirestorePortfolioStore:
    def __init__(self, project: str, database: str, *, client=None):
        from google.cloud import firestore

        if not project or not database or database == "(default)":
            raise StoreUnavailable
        self.project = project
        self.database = database
        self.client = (
            client if client is not None else firestore.Client(project=project, database=database)
        )

    def get(self, path):
        # A strong single-document read needs no begin/commit round trips.
        return FirestoreTransaction(None, self).get(path)

    def read_snapshot(self, callback):
        # A read-only discovery snapshot executes as a single BatchGet without begin/commit RPCs.
        return callback(FirestoreTransaction(None, self))

    def transact(self, callback):
        from google.cloud import firestore

        from folioview_shared.firestore import BoundedTransaction

        @firestore.transactional
        def run(transaction):
            unit = FirestoreTransaction(transaction, self)
            result = callback(unit)
            unit.flush()
            return result

        return run(BoundedTransaction(self.client, max_attempts=3))


@lru_cache(maxsize=1)
def get_store():
    """Load only for authenticated private requests, never process health."""
    cloud = "K_SERVICE" in os.environ
    backend = os.getenv("PORTFOLIO_STORE_BACKEND", "firestore" if cloud else "sqlite")
    if cloud and (backend != "firestore" or "FIRESTORE_EMULATOR_HOST" in os.environ):
        raise StoreUnavailable
    if backend == "firestore":
        return FirestorePortfolioStore(
            os.getenv("FIREBASE_PROJECT_ID", "").strip(),
            os.getenv("FIRESTORE_DATABASE", "").strip(),
        )
    if backend == "sqlite":
        return SQLitePortfolioStore(
            os.getenv("PORTFOLIO_DB_PATH", "/tmp/folioview/portfolio.sqlite3"),
        )
    raise StoreUnavailable
