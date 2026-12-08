"""Encrypted per-snapshot edit notes without touching immutable snapshot envelopes."""

import re
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from folioview_shared.auth import CurrentUser, require_google_user
from folioview_shared.encrypted.budgets import check_read_response
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import canonical_json, strict_json_loads
from folioview_shared.http import PrivateRoute
from folioview_shared.identity import owner_key

from .api import _invoke, _read_json, _transport, get_service
from .holdings import (
    PortfolioService,
    _current_authority,
    _identifier,
    _positive,
    _ReadSnapshot,
)
from .lifecycle import source_state, state_path
from .store import StoreUnavailable, document_path

NOTE_PROFILE = "folioview.holdings-snapshot-note.v1"
NOTES_LIST_PROFILE = "folioview.holdings-snapshot-notes.v1"
MAX_NOTES_QUERY_BODY_BYTES = 4_096
MAX_NOTE_WRITE_BODY_BYTES = 12_288
MAX_NOTE_CARRIER_BYTES = 8_192
MAX_NOTES_QUERY_IDS = 20
_B64URL = re.compile(r"[A-Za-z0-9_-]+\Z")
_SIGNED_FIELDS = frozenset({"protected", "payload", "signature"})
_NOTE_DOC_FIELDS = frozenset(
    {
        "ownerSubject",
        "sourceId",
        "snapshotId",
        "revision",
        "sourceEpoch",
        "vaultId",
        "resourceRef",
        "noteCarrierJson",
        "updatedAt",
    }
)

router = APIRouter(prefix="/api/v3/holdings/sources", route_class=PrivateRoute)
Owner = Annotated[CurrentUser, Depends(require_google_user)]
Service = Annotated[PortfolioService, Depends(get_service)]


def _iso_utc(timestamp: int) -> str:
    return datetime.fromtimestamp(timestamp, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _signed_note_carrier(value, *, stored: bool = False) -> dict:
    if (
        type(value) is not dict
        or set(value) != _SIGNED_FIELDS
        or any(
            type(value[key]) is not str or not _B64URL.match(value[key]) for key in _SIGNED_FIELDS
        )
    ):
        raise StoreUnavailable if stored else ContractError("malformed_request")
    encoded_len = len(canonical_json(value))
    if encoded_len > MAX_NOTE_CARRIER_BYTES:
        raise StoreUnavailable if stored else ContractError("payload_too_large")
    return value


def notes_query(value, source: str) -> list[str]:
    _identifier(source)
    if (
        type(value) is not dict
        or set(value) != {"contractVersion", "snapshotIds"}
        or value["contractVersion"] != CONTRACT_VERSION
    ):
        raise ContractError("malformed_request")
    snapshot_ids = value["snapshotIds"]
    if type(snapshot_ids) is not list or not 1 <= len(snapshot_ids) <= MAX_NOTES_QUERY_IDS:
        raise ContractError("malformed_request")
    seen: set[str] = set()
    for sid in snapshot_ids:
        _identifier(sid)
        if sid in seen:
            raise ContractError("malformed_request")
        seen.add(sid)
    return snapshot_ids


def note_write(value, source: str, snapshot_id: str) -> dict | None:
    _identifier(source)
    _identifier(snapshot_id)
    if (
        type(value) is not dict
        or set(value) != {"contractVersion", "profile", "noteCarrier"}
        or value["contractVersion"] != CONTRACT_VERSION
        or value["profile"] != NOTE_PROFILE
    ):
        raise ContractError("malformed_request")
    carrier = value["noteCarrier"]
    if carrier is None:
        return None
    return _signed_note_carrier(carrier)


def _check_headers(request: Request) -> None:
    _transport(request)
    for name in (
        "x-folioview-delegation",
        "x-folioview-authority-delegation",
        "x-folioview-author-key",
        "idempotency-key",
    ):
        if request.headers.getlist(name):
            raise ContractError("malformed_request")


def read_notes(
    service: PortfolioService, uid: str, source: str, *, snapshot_ids: list[str]
) -> dict:
    _identifier(source)
    if (
        type(snapshot_ids) is not list
        or not 1 <= len(snapshot_ids) <= MAX_NOTES_QUERY_IDS
        or len(set(snapshot_ids)) != len(snapshot_ids)
    ):
        raise ContractError("malformed_request")
    for sid in snapshot_ids:
        _identifier(sid)
    owner = owner_key(uid)

    def read(unit):
        now = service.now()
        auth_path = document_path("portfolio_authorities", owner, source)
        lifecycle_path = state_path(owner, source)
        note_paths = [
            document_path("portfolio_snapshot_notes", owner, source, sid) for sid in snapshot_ids
        ]
        paths = [auth_path, lifecycle_path, *note_paths]
        view = _ReadSnapshot(unit, unit.get_many(paths))
        authority = _current_authority(view, owner, source, now)
        service._owner_history(view, authority)
        lifecycle = source_state(view, authority)
        if lifecycle["state"] == "deleted":
            raise ContractError("not_found")
        items = []
        for sid, note_path in zip(snapshot_ids, note_paths, strict=True):
            row = view.get(note_path)
            if row is None:
                continue
            if (
                type(row) is not dict
                or set(row) != _NOTE_DOC_FIELDS
                or row["ownerSubject"] != owner
                or row["sourceId"] != source
                or row["snapshotId"] != sid
                or row["vaultId"] != authority.document["vaultId"]
                or row["resourceRef"] != authority.document["resourceRef"]
                or type(row["noteCarrierJson"]) is not str
                or type(row["updatedAt"]) is not str
            ):
                raise StoreUnavailable
            try:
                _positive(row["revision"])
                _positive(row["sourceEpoch"])
                parsed_carrier = strict_json_loads(
                    row["noteCarrierJson"].encode(), max_bytes=MAX_NOTE_CARRIER_BYTES
                )
            except ContractError:
                raise StoreUnavailable from None
            carrier = _signed_note_carrier(parsed_carrier, stored=True)
            items.append(
                {
                    "snapshotId": sid,
                    "revision": row["revision"],
                    "sourceEpoch": row["sourceEpoch"],
                    "noteCarrier": carrier,
                    "updatedAt": row["updatedAt"],
                }
            )
        result = {
            "contractVersion": CONTRACT_VERSION,
            "profile": NOTES_LIST_PROFILE,
            "vaultId": authority.document["vaultId"],
            "sourceId": source,
            "resourceRef": authority.document["resourceRef"],
            "items": items,
        }
        check_read_response(result)
        return result

    return service.store.transact(read)


def write_note(
    service: PortfolioService,
    uid: str,
    source: str,
    snapshot_id: str,
    *,
    note_carrier: dict | None,
) -> dict:
    _identifier(source)
    _identifier(snapshot_id)
    if note_carrier is not None:
        _signed_note_carrier(note_carrier)
    owner = owner_key(uid)

    def write(unit):
        now = service.now()
        auth_path = document_path("portfolio_authorities", owner, source)
        lifecycle_path = state_path(owner, source)
        snapshot_path = document_path("portfolio_snapshots", owner, source, snapshot_id)
        view = _ReadSnapshot(unit, unit.get_many([auth_path, lifecycle_path, snapshot_path]))
        authority = _current_authority(view, owner, source, now)
        service._owner_history(view, authority)
        lifecycle = source_state(view, authority)
        if lifecycle["state"] == "deleted":
            raise ContractError("not_found")
        snapshot_doc = view.get(snapshot_path)
        if snapshot_doc is None:
            raise ContractError("not_found")
        revision = snapshot_doc.get("revision")
        source_epoch = snapshot_doc.get("sourceEpoch")
        if (
            snapshot_doc.get("ownerSubject") != owner
            or snapshot_doc.get("sourceId") != source
            or snapshot_doc.get("snapshotId") != snapshot_id
            or type(revision) is not int
            or revision < 1
            or type(source_epoch) is not int
            or source_epoch < 1
        ):
            raise StoreUnavailable
        note_path = document_path("portfolio_snapshot_notes", owner, source, snapshot_id)
        vault_id = authority.document["vaultId"]
        resource_ref = authority.document["resourceRef"]
        if note_carrier is None:
            unit.delete(note_path)
            result = {
                "contractVersion": CONTRACT_VERSION,
                "profile": NOTE_PROFILE,
                "vaultId": vault_id,
                "sourceId": source,
                "resourceRef": resource_ref,
                "snapshotId": snapshot_id,
                "revision": revision,
                "sourceEpoch": source_epoch,
                "noteCarrier": None,
                "updatedAt": None,
            }
            check_read_response(result)
            return result
        updated_at = _iso_utc(now)
        unit.put(
            note_path,
            {
                "ownerSubject": owner,
                "sourceId": source,
                "snapshotId": snapshot_id,
                "revision": revision,
                "sourceEpoch": source_epoch,
                "vaultId": vault_id,
                "resourceRef": resource_ref,
                "noteCarrierJson": canonical_json(note_carrier).decode(),
                "updatedAt": updated_at,
            },
        )
        result = {
            "contractVersion": CONTRACT_VERSION,
            "profile": NOTE_PROFILE,
            "vaultId": vault_id,
            "sourceId": source,
            "resourceRef": resource_ref,
            "snapshotId": snapshot_id,
            "revision": revision,
            "sourceEpoch": source_epoch,
            "noteCarrier": note_carrier,
            "updatedAt": updated_at,
        }
        check_read_response(result)
        return result

    return service.store.transact(write)


@router.post("/{source_id}/notes/query")
async def owner_notes_query(source_id: str, request: Request, user: Owner, service: Service):
    _invoke(lambda: _check_headers(request))
    if request.headers.getlist("content-type") != ["application/json"]:
        raise HTTPException(415, {"code": "unsupported_media_type"})
    value = await _read_json(request, max_bytes=MAX_NOTES_QUERY_BODY_BYTES)
    snapshot_ids = _invoke(lambda: notes_query(value, source_id))
    return await run_in_threadpool(
        _invoke, lambda: read_notes(service, user.uid, source_id, snapshot_ids=snapshot_ids)
    )


@router.put("/{source_id}/snapshots/{snapshot_id}/note")
async def owner_note_write(
    source_id: str, snapshot_id: str, request: Request, user: Owner, service: Service
):
    _invoke(lambda: _check_headers(request))
    if request.headers.getlist("content-type") != ["application/json"]:
        raise HTTPException(415, {"code": "unsupported_media_type"})
    value = await _read_json(request, max_bytes=MAX_NOTE_WRITE_BODY_BYTES)
    note_carrier = _invoke(lambda: note_write(value, source_id, snapshot_id))
    return await run_in_threadpool(
        _invoke,
        lambda: write_note(service, user.uid, source_id, snapshot_id, note_carrier=note_carrier),
    )
