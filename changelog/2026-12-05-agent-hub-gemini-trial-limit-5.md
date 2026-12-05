# Raise default Gemini trial user monthly limit to 5

Date: 2026-12-05

## Summary

Increase the default per-user monthly Vertex AI Gemini starter trial ceiling in `agent-hub-service` from `3` runs to `5` runs while keeping the global monthly kill-switch (`60`) and environment override support intact.

## Changes

- Updated `user_monthly_limit()` default in `services/agent-hub-service/app/gemini_trial_executor.py` from `3` to `5` and aligned module docstrings.
- Added `test_default_gemini_trial_user_monthly_limit_is_5` in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py` to assert the default per-user ceiling and `quota_status` response when `HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT` is unset.

## Validation

- Ran `test_byok_and_gemini_trial_executors.py`, `test_provider_dispatch.py`, and `test_mcp_v4_server.py` (22 tests passed), `npm run lint:api`, `npm run format:check:api`, Prettier check, and `npm run security:scan`.
