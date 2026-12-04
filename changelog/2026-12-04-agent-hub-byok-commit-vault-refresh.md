# Refresh user vault authority before manual BYOK commit

Date: 2026-12-04

## Summary

Live VAL-019 testing showed that manual Vertex AI Gemini trial calls taking longer than `UserVaultAuthority._READ_WINDOW` (`8.0s`) expired the pre-LLM `CurrentUserVault` snapshot and failed in `commit()` with `HTTP 503 source_unavailable` (and `release_trial_run` refunded the reservation).

## Changes

- Updated `ByokExecutor.execute_manual_live` in `services/agent-hub-service/app/byok_executor.py` to refresh `self.user_vaults.read(uid, vault)` immediately before entering the final `commit` transaction, guarded by the existing trial-reservation refund handler.
- Added `test_manual_byok_run_refreshes_user_vault_scope_after_slow_llm_call` in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py`.

## Validation

- Formatted Python and Markdown files and ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service agent-hub-service --jobs 4`, `npm run format:check`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan`.
