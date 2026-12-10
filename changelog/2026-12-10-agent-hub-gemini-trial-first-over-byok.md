# Prefer Gemini Platform Free Trial Quota Before Personal API Key

Date: 2026-12-10

## Summary

Ensures Gemini automatically uses available monthly platform free trial quota before falling back to a user's personal Gemini API key across agent summary, task orchestration defaults, and scheduled dispatch—while still honoring explicit `api_key` overrides.

## Changes

- Updated `ProviderConnectionService._v2_provider_extras` and `_snapshot` in `services/agent-hub-service/app/provider_connections.py` so `tracks.platformTrial` remains available when a personal Gemini API key is configured and `preferredRoute` defaults to `"platform_trial"` whenever remaining trial quota is positive (`> 0`), automatically falling back to `"api_key"` when exhausted.
- Updated `provider_dispatch.resolve_execution_route` and `dispatch` (`services/agent-hub-service/app/provider_dispatch.py`), `ByokExecutor.execute_scheduled` (`services/agent-hub-service/app/byok_executor.py`), and `mcp_v4_orchestration` (`services/agent-hub-service/app/mcp_v4_orchestration.py`) to prioritize `"platform_trial"` when quota remains and seamlessly fall back to `"api_key"` when monthly free trial quota is exhausted.
- Added unit tests covering dual-configured Gemini quota preference, explicit `api_key` override preservation, and automatic scheduled fallback upon exhaustion in `services/agent-hub-service/tests/test_provider_connection_v2.py` and `services/agent-hub-service/tests/test_provider_dispatch.py`.

## Validation

- Ran `test_provider_connection_v2.py`, `test_provider_dispatch.py`, `test_byok_and_gemini_trial_executors.py`, `npm run lint:api`, `npm run format:check:api`, and Prettier on the changelog (with full Node 24 `npm run check` and CodeQL verified via CI).
