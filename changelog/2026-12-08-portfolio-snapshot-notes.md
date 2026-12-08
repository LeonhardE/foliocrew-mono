## Summary

- Added owner-only encrypted per-snapshot Edit Note endpoints (`HIST-6b`) to `portfolio-service` so edit notes can be queried and saved separately without mutating immutable snapshot ciphertexts or receipts.

## Scope (`portfolio`)

- Added `portfolio_snapshot_notes` to `COLLECTIONS` and `SOURCE_HISTORY_COLLECTIONS` in `services/portfolio-service/app/store.py` so notes are covered by source purge and account erasure.
- Added `services/portfolio-service/app/notes.py` exposing `POST /api/v3/holdings/sources/{source_id}/notes/query` (`folioview.holdings-snapshot-notes.v1`) and `PUT /api/v3/holdings/sources/{source_id}/snapshots/{snapshot_id}/note` (`folioview.holdings-snapshot-note.v1`), wired via `app/main.py`.
- Updated `services/portfolio-service/README.md`, `tests/test_service_boundary.py`, and added unit, Firestore store, isolation, and erasure tests in `tests/test_notes.py`.

## Verification

- Verified with `python3 scripts/test_services.py --service portfolio-service`, `npm run lint:api`, `npm run format:check`, and `npm run security:scan`.
