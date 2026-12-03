# Support Vertex AI global endpoint host for Gemini starter trial

Date: 2026-12-03

## Summary

Live Vertex AI probing confirmed `gemini-4-hydrogen` is served on Vertex AI's `global` endpoint (`aiplatform.googleapis.com`) rather than regional `northamerica-northeast1-aiplatform.googleapis.com`. Updating `gemini_trial_executor.py` and the SSRF outbound host pattern in `byok_credentials.py` lets `HUB_VERTEX_AI_LOCATION="global"` route requests to `aiplatform.googleapis.com` without relaxing host pinning.

## Changes

- Added `vertex_host()` in `services/agent-hub-service/app/gemini_trial_executor.py` returning `aiplatform.googleapis.com` when `location == "global"` and `{location}-aiplatform.googleapis.com` for regional endpoints.
- Updated `_VERTEX_HOST_PATTERN` in `services/agent-hub-service/app/byok_credentials.py` to admit `aiplatform.googleapis.com` alongside regional `*-aiplatform.googleapis.com` hosts while rejecting look-alike domains.
- Added unit tests in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py`.

## Validation

- Verified `agent-hub-service` unit tests, `npm run format:check:web`, `npm run lint`, and `npm run security:scan`.
