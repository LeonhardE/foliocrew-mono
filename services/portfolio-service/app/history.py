"""Bounded owner snapshot history metadata pagination without returning ciphertext."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from folioview_shared.auth import CurrentUser, require_google_user
from folioview_shared.encrypted.budgets import check_read_response
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.http import PrivateRoute
from folioview_shared.identity import owner_key

from .api import _invoke, _read_json, _transport, get_service
from .holdings import (
    PortfolioService,
    _current_authority,
    _head,
    _identifier,
    _positive,
    _ReadSnapshot,
    _receipt,
)
from .lifecycle import state_path
from .store import StoreUnavailable, document_path

PROFILE = "folioview.holdings-history.v1"
MAX_HISTORY_BODY_BYTES = 1_024
MAX_HISTORY_LIMIT = 20
router = APIRouter(prefix="/api/v3/holdings/sources", route_class=PrivateRoute)
Owner = Annotated[CurrentUser, Depends(require_google_user)]
Service = Annotated[PortfolioService, Depends(get_service)]


def history_query(value, source: str) -> tuple[int | None, int]:
    _identifier(source)
    if (
        type(value) is not dict
        or set(value) != {"contractVersion", "beforeRevision", "limit"}
        or value["contractVersion"] != CONTRACT_VERSION
    ):
        raise ContractError("malformed_request")
    before = value["beforeRevision"]
    if before is not None:
        _positive(before)
    limit = value["limit"]
    if type(limit) is not int or not 1 <= limit <= MAX_HISTORY_LIMIT:
        raise ContractError("malformed_request")
    return before, limit


def _history_item(
    row: dict, *, authority, head: dict, before_revision: int | None, previous_revision: int | None
) -> dict:
    owner = authority.document["ownerSubject"]
    source = authority.document["sourceId"]
    if row.get("ownerSubject") != owner or row.get("sourceId") != source:
        raise StoreUnavailable
    snapshot_id = row.get("snapshotId")
    try:
        _identifier(snapshot_id)
        receipt = _receipt(row.get("receipt"), owner=owner, source=source, snapshot=snapshot_id)
    except ContractError:
        raise StoreUnavailable from None
    revision = row.get("revision")
    source_epoch = row.get("sourceEpoch")
    if (
        type(revision) is not int
        or not 1 <= revision <= head["revision"]
        or (previous_revision is not None and revision >= previous_revision)
        or (before_revision is not None and revision >= before_revision)
        or type(source_epoch) is not int
        or not 1 <= source_epoch <= authority.document["sourceEpoch"]
        or receipt["vaultId"] != authority.document["vaultId"]
        or receipt["resourceRef"] != authority.document["resourceRef"]
        or receipt["revision"] != revision
        or receipt["sourceEpoch"] != source_epoch
        or receipt["envelopeFingerprint"] != row.get("fingerprint")
    ):
        raise StoreUnavailable
    return {
        "snapshotId": snapshot_id,
        "revision": revision,
        "sourceEpoch": source_epoch,
        "stableOperationId": receipt["stableOperationId"],
        "envelopeFingerprint": receipt["envelopeFingerprint"],
        "snapshotPath": receipt["snapshotPath"],
        "storedAt": receipt["storedAt"],
    }


def read_history(
    service: PortfolioService,
    uid: str,
    source: str,
    *,
    before_revision: int | None,
    limit: int,
) -> dict:
    _identifier(source)
    if type(limit) is not int or not 1 <= limit <= MAX_HISTORY_LIMIT:
        raise ContractError("malformed_request")
    if before_revision is not None:
        _positive(before_revision)
    owner = owner_key(uid)

    def read(unit):
        now = service.now()
        paths = [
            document_path("portfolio_authorities", owner, source),
            document_path("portfolio_heads", owner, source),
            state_path(owner, source),
        ]
        view = _ReadSnapshot(unit, unit.get_many(paths))
        authority = _current_authority(view, owner, source, now)
        service._owner_history(view, authority)
        head = _head(view, owner, source)
        if (
            head.get("sourceEpoch") is not None
            and head["sourceEpoch"] > authority.document["sourceEpoch"]
        ):
            raise StoreUnavailable
        if head["revision"] == 0:
            result = {
                "contractVersion": CONTRACT_VERSION,
                "profile": PROFILE,
                "vaultId": authority.document["vaultId"],
                "sourceId": source,
                "resourceRef": authority.document["resourceRef"],
                "currentRevision": 0,
                "items": [],
                "nextBeforeRevision": None,
            }
            check_read_response(result)
            return result
        rows = unit.snapshot_history_page(
            owner, source, before_revision=before_revision, limit=limit + 1
        )
        has_more = len(rows) > limit
        items = []
        previous_revision = None
        for row in rows[:limit]:
            item = _history_item(
                row,
                authority=authority,
                head=head,
                before_revision=before_revision,
                previous_revision=previous_revision,
            )
            previous_revision = item["revision"]
            items.append(item)
        if before_revision is None and (
            not items
            or items[0]["revision"] != head["revision"]
            or items[0]["snapshotId"] != head["snapshotId"]
        ):
            raise StoreUnavailable
        result = {
            "contractVersion": CONTRACT_VERSION,
            "profile": PROFILE,
            "vaultId": authority.document["vaultId"],
            "sourceId": source,
            "resourceRef": authority.document["resourceRef"],
            "currentRevision": head["revision"],
            "items": items,
            "nextBeforeRevision": items[-1]["revision"] if has_more and items else None,
        }
        check_read_response(result)
        return result

    return service.store.transact(read)


@router.post("/{source_id}/history/query")
async def owner_history(source_id: str, request: Request, user: Owner, service: Service):
    _invoke(lambda: _transport(request))
    for name in (
        "x-folioview-delegation",
        "x-folioview-authority-delegation",
        "x-folioview-author-key",
        "idempotency-key",
    ):
        if request.headers.getlist(name):
            raise HTTPException(400, {"code": "malformed_request"})
    if request.headers.getlist("content-type") != ["application/json"]:
        raise HTTPException(415, {"code": "unsupported_media_type"})
    value = await _read_json(request, max_bytes=MAX_HISTORY_BODY_BYTES)
    before_revision, limit = _invoke(lambda: history_query(value, source_id))
    return await run_in_threadpool(
        _invoke,
        lambda: read_history(
            service, user.uid, source_id, before_revision=before_revision, limit=limit
        ),
    )
