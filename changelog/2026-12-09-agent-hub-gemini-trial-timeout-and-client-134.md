# Harden Gemini Trial Timeout Fallback and Release Agent Client 1.3.4

Date: 2026-12-09

## Summary

Fixes two backend blockers observed in production telemetry and agent activation logs:

1. Scheduled Gemini Starter Trial runs (`gemini-4-hydrogen` with Google Search grounding) could time out at 45 seconds inside the 55-second scheduler window without triggering ungrounded fallback or emitting diagnostic logs, causing all 5 retry attempts to exhaust silently and refund quota.
2. The personal host client (`agent-client` `1.3.3`) bundled stale shared workspace schemas that rejected `KeyCertificate` entries containing the `task_orchestrate` capability with `invalid_schema` during ChatGPT `/mcp/v3` local activation.

## Changes

- Split `invoke_vertex_gemini` request timeouts in `services/agent-hub-service/app/gemini_trial_executor.py` into a `32s` grounded search budget and an `18s` ungrounded fallback budget, catch `(TimeoutError, OSError)` to log `grounded_timeout`, and append an explicit no-search limitation notice when falling back after a timeout.
- Added search-batching guidance in `services/agent-hub-service/app/byok_executor.py` for multi-symbol tasks.
- Raised `byok_scheduled` claim leases in `services/agent-hub-service/app/provider_dispatch.py` from `45s` to `120s` to prevent overlapping scheduler minutes from preempting in-flight executions.
- Required `kmsWrappedServerKey` presence when reporting `hasServerSealedKeys` in `services/agent-hub-service/app/provider_connections.py`.
- Archived `1.3.3` byte-for-byte under `services/agent-hub-service/agent-client/releases/1.3.3/`, rebuilt and released `agent-client` `1.3.4` against current `packages/encrypted-workspace` schemas (`4 MiB` asset cap in `agent_client_assets.py`), admitted `1.3.4` in `native_origin.py` for branded edge downloads, and updated `native_credentials.py`, `docs/agent-client.md`, and backend regression tests.

## Validation

- Ran `npm run check` from repository root (formatting, typecheck, lint, contract tests, web tests, Python service tests, infra tests, and CI script tests).
