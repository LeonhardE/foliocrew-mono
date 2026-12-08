# Add bounded snapshot history query endpoint to Portfolio service

Date: 2026-12-08

## Summary

Added `POST /api/v3/holdings/sources/{sourceId}/history/query` to `services/portfolio-service` so the owner can page through immutable snapshot receipt metadata in descending revision order without returning ciphertext carriers or plaintext holdings.

## Changes

- Added `snapshot_history_page` to `SQLiteTransaction` and `FirestoreTransaction` in `services/portfolio-service/app/store.py` matching the `(ownerSubject ASC, sourceId ASC, revision DESC)` composite index.
- Added `services/portfolio-service/app/history.py` (`folioview.holdings-history.v1`) with strict closed request/response validation, owner/vault/lifecycle checks (allowing retained `disconnected` history while hiding `deleted` and pending-delete sources), cross-row revision continuity checks, and `check_read_response` budget enforcement.
- Registered `history_router` in `services/portfolio-service/app/main.py` and documented the route in `services/portfolio-service/README.md`.
- Updated `services/portfolio-service/tests/test_service_boundary.py` and added unit + Firestore SDK query tests in `services/portfolio-service/tests/test_history.py`.

## Validation

- Ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service portfolio-service`.
- Ran `npm run security:scan`, `npm run lint:api`, `npm run test:ci`, and `npm run format:check`.
