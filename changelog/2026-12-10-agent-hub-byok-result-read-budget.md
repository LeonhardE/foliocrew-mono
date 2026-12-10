# Omit Expanded Registry History from BYOK Result Reads

Date: 2026-12-10

## Summary

Fixes `HTTP 413` (`payload_too_large`) errors when opening BYOK or Gemini Starter Trial reports on vaults whose expanded key-registry history exceeds the `1 MiB` HTTP read budget.

## Changes

- Updated `ByokExecutor.get_byok_result` in `services/agent-hub-service/app/byok_executor.py` to return `"registryHistory": []` instead of echoing the full expanded `vault_row["registryHistory"]` (which exceeds `MAX_READ_BYTES` after multiple connection rotations and is unused when decrypting owner-recipient `folioview.byok-result.v1` JWE envelopes).
- Added a regression test in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py` verifying that `get_byok_result` stays well within `MAX_READ_BYTES` and decrypts cleanly even when `vault_row["registryHistory"]` exceeds `1 MiB`.

## Validation

- Ran `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py`, `npm run lint:api`, `npm run format:check:api`, and Prettier on the changelog (with full `npm run check` and CodeQL verified via CI).
