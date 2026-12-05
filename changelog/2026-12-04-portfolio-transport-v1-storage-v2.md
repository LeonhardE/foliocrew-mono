# Support transport-v1 and storage-v2 authority history in portfolio-service

Date: 2026-12-04

## Summary

Send `X-FolioView-History-Encoding: folioview.reference-history.transport.v1` and decode `transport.v1` responses on `user-service` authority reads in `portfolio-service`, and enable `folioview.reference-history.storage.v2` persistence for `portfolio_authorities` documents whose expanded `registryHistory` exceeds the 1 MiB `storage.v1` ceiling.

## Changes

- Added opt-in `X-FolioView-History-Encoding` header support for `UserAuthorityClient` requests and decoded `folioview.reference-history.transport.v1` histories via `decode_transport_history` in [authority_sync.py](../services/portfolio-service/app/authority_sync.py).
- Added `folioview.reference-history.storage.v2` read/write support for oversized `portfolio_authorities` rows in [store.py](../services/portfolio-service/app/store.py) while retaining `storage.v1` / segmented encoding for existing histories.
- Added unit tests covering `transport.v1` user authority sync and `storage.v2` SQLite/Firestore persistence above 1 MiB expanded history in [test_authority_sync.py](../services/portfolio-service/tests/test_authority_sync.py) and [test_reference_history_reads.py](../services/portfolio-service/tests/test_reference_history_reads.py).

## Validation

- Ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service portfolio-service`, `npm run lint:api`, `npm run format:check:api`, `npm run format:check:web`, and `npm run security:scan`.
