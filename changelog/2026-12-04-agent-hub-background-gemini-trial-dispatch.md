# Agent Hub background Gemini trial dispatch on transferred vaults

Date: 2026-12-04

## Summary

Fixes background Gemini `platform_trial` auto-wake dispatch triggered via `McpV4Service.trigger_task_run`, supporting transferred `UserVaultScope` verification, orchestrated task carrier decryption, float `clock()` values, and accurate `auto_wake` vs `conversational_pickup` reporting.

## Changes

- `services/agent-hub-service/app/byok_executor.py`: accept `(int, float)` clocks cleanly in `now()`, support `kind="manual"` in `execute_scheduled`, read and refresh `UserVaultScope` across slow provider calls, verify manual intents, decrypt orchestrated task carriers, wire default `CatalogueService` when `catalogue_factory` is omitted, and update manual intent progress for zero-resource commits.
- `services/agent-hub-service/app/provider_dispatch.py`: include orchestrated task IDs during schedule reconciliation, stage `platform_trial` Gemini manual jobs when `allow_platform_trial=True` with valid KMS-sealed server agent keys, recognize orchestrated task metadata in `authorized()`, and forward `kind` and `user_vaults` into `ByokExecutor.execute_scheduled`.
- `services/agent-hub-service/app/mcp_v4_orchestration.py`: gate `auto_wake` / `dispatched` status on verified `gemini` `platform_trial` availability plus sealed server agent keys, and propagate `allow_platform_trial=True`, `catalogue_factory`, and `user_vaults` into background dispatch.
- `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py` and `services/agent-hub-service/tests/test_mcp_v4_server.py`: added regression tests covering manual-kind background Gemini `platform_trial` execution on transferred vaults and cross-agent orchestration with Muse fallback.

## Validation

- Ran `test_mcp_v4_server`, `test_byok_and_gemini_trial_executors`, and `test_provider_dispatch` in `services/market-data-service/.venv/bin/python`.
- Ran `npm run lint:api`, `npm run format:check:api`, Prettier on the changelog record, and `npm run security:scan`.
