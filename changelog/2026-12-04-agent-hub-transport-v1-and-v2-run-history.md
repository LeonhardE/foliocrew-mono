# Support transport-v1 authority history and storage-v2 run snapshots in agent-hub-service

Date: 2026-12-04

## Summary

Decode `folioview.reference-history.transport.v1` responses from `user-service` authority reads, spill oversized persistent run snapshots to `folioview.reference-history.storage.v2` while keeping vault documents on `storage.v1`, and add opt-in `X-FolioView-History-Encoding` support on owner persistent result reads.

## Changes

- Sent `X-FolioView-History-Encoding: folioview.reference-history.transport.v1` and decoded `transport.v1` authority histories in [user_vault_authority.py](../services/agent-hub-service/app/user_vault_authority.py).
- Enabled `storage.v2` encoding in [store.py](../services/agent-hub-service/app/store.py) strictly for `hub_persistent_runs` whose expanded history exceeds `storage.v1` capacity, and switched run snapshot copies in [persistent_execution.py](../services/agent-hub-service/app/persistent_execution.py), [mcp_v4_orchestration.py](../services/agent-hub-service/app/mcp_v4_orchestration.py), and [byok_executor.py](../services/agent-hub-service/app/byok_executor.py) to `snapshot_registry_history`.
- Added opt-in `X-FolioView-History-Encoding` compact encoding to `GET /api/v2/persistent-results/{vault_id}/{result_id}` in [persistent_result_routes.py](../services/agent-hub-service/app/persistent_result_routes.py) and [persistent_results.py](../services/agent-hub-service/app/persistent_results.py).
- Pinned `opentelemetry-api>=1.30,<1.46` in [requirements.txt](../services/agent-hub-service/requirements.txt) for compatibility with `fastapi` native telemetry.
- Added unit tests in [test_user_vault_authority.py](../services/agent-hub-service/tests/test_user_vault_authority.py), [test_reference_history_v2_readers.py](../services/agent-hub-service/tests/test_reference_history_v2_readers.py), [test_persistent_results.py](../services/agent-hub-service/tests/test_persistent_results.py), and [test_persistent_result_routes.py](../services/agent-hub-service/tests/test_persistent_result_routes.py).

## Validation

- Ran `services/agent-hub-service` tests (`scripts/test_services.py --service agent-hub-service --jobs 4`), `npm run lint`, `npm run format:check`, and `npm run security:scan`.
