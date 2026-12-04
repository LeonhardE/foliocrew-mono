# Support transport-v1 history encoding in user-service

Date: 2026-12-04

## Summary

Allow transferred Owner vault registry advances and authority reads to serve `folioview.reference-history.transport.v1` compact registry history on explicit opt-in via `X-FolioView-History-Encoding`, unblocking vaults whose expanded `registryHistory` approaches or exceeds the 1 MiB expanded wire ceiling without changing `MAX_READ_BYTES` or storage formats.

## Changes

- Added opt-in `X-FolioView-History-Encoding: folioview.reference-history.transport.v1` support on `POST /api/v3/private-resources/vaults/current/read` and internal authority read routes (`hub-authority/read`, `hub-archive-retirement/read`, `portfolio-authority/read`) in [api.py](../services/user-service/app/private_resources/api.py) and [authority_views.py](../services/user-service/app/private_resources/authority_views.py).
- Extracted `check_history_advance_budget` in [registry_updates.py](../services/user-service/app/private_resources/registry_updates.py) and reused it in [key_renewals.py](../services/user-service/app/private_resources/key_renewals.py) so histories above `MAX_READ_BYTES - 65_536` are admitted when within 32 bundles and compactable within `MAX_STORED_DOCUMENT_BYTES - 65_536`.
- Added unit and route tests in [test_private_authority_views.py](../services/user-service/tests/test_private_authority_views.py) and [test_private_registry_updates.py](../services/user-service/tests/test_private_registry_updates.py).
- Pinned `opentelemetry-api>=1.30,<1.46` in [requirements.txt](../services/user-service/requirements.txt) for compatibility with `fastapi` native telemetry (`_logs.get_logger` positional signature).

## Validation

- Ran `services/user-service` unit tests (`test_private_authority_views.py`, `test_private_registry_updates.py`, `test_private_key_renewals.py`, and full service test suite), `npm run format:check`, `npm run lint`, and `npm run security:scan`.
