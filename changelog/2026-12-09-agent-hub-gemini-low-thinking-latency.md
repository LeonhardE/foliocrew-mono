# Cap Gemini 4 Thinking Level to Prevent Starter Trial Timeouts

Date: 2026-12-09

## Summary

Fixes live production `503` timeouts on Gemini Starter Trial (`gemini-4-hydrogen`) runs caused by Vertex AI defaulting to `HIGH` thinking tokens alongside live Google Search grounding.

## Changes

- Added `gemini_generation_config` in `services/agent-hub-service/app/gemini_trial_executor.py` to set `thinkingConfig: {"thinkingLevel": "LOW"}` for Gemini 3 and Gemini 4 models, keeping total latency within the 55-second scheduler window.
- Adjusted `invoke_vertex_gemini` budgets to `35s` grounded + `15s` ungrounded fallback, wrapped the fallback request in `(TimeoutError, OSError)` handling (`source_unavailable`), stripped `thinkingConfig` cleanly if an upstream `400` rejects thinking settings, and mirrored `_log_vertex_issue` diagnostics to `uvicorn.error.hub_gemini_trial` so warnings appear in Cloud Run logs.
- Updated personal Gemini BYOK calls in `services/agent-hub-service/app/byok_executor.py` to share `gemini_generation_config` and the `35s`/`15s` timeout + fallback behavior.
- Added unit tests for `gemini_generation_config`, `LOW` thinking payload injection, dual-timeout `source_unavailable` mapping, and trial quota refund in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py`.

## Validation

- Ran `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py` and `scripts/ci/secret_scan.py` (and `npm run check` via CI).
