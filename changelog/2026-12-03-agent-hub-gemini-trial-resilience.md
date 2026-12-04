# Refund failed Gemini trial reservations and harden Vertex fallback

Date: 2026-12-03

## Summary

Live VAL-019 testing showed that failed Vertex AI Gemini trial calls (`HTTP 503` / `source_unavailable`) left the pre-reserved monthly trial counter decremented in `hub_gemini_trial_usage` without saving a task result, and did not retry without `google_search` grounding or filter out `thought: true` reasoning parts.

## Changes

- Added `release_trial_run` in `services/agent-hub-service/app/gemini_trial_executor.py` to atomically refund both per-user and global monthly counters if execution, validation, or result persistence raises after reservation.
- Updated `ByokExecutor` (`services/agent-hub-service/app/byok_executor.py`) with `_invoke_with_trial_guard` and refund guards around `_build_validated_result` / transaction commit in both `execute_manual_live` and `execute_scheduled`.
- Hardened `extract_gemini_text` and `invoke_vertex_gemini` (`gemini_trial_executor.py`) to exclude `thought: true` reasoning parts, raise `maxOutputTokens` to `8192`, log non-PII diagnostic metadata on Vertex failures, and fall back to an ungrounded request when the grounded request returns `400`/`500`/`502`/`503` or empty answer text.
- Added unit tests in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py`.

## Validation

- Formatted Python and Markdown files and ran `pytest services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py`, `npm run format:check`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan`.
