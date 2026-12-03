# Unified multi-provider dispatch and Claude /fire webhook adapter (`HUB-046`)

Date: 2026-12-03

## Summary

Implements EPIC-012 / `HUB-046` in `services/agent-hub-service/`: generalizes the existing 1-minute scheduler dispatcher from `work_dispatch.py` into `provider_dispatch.py` across `muse`, `chatgpt`, `claude`, and `gemini`, adds the Claude Pro/Max Routine `/fire` wake adapter (`claude_routine_trigger.py`) with graceful downgrade and auto-restore, and extends `work_events` support cleanly to `/mcp/v4`.

## Changes

- **Unified Four-Provider Dispatcher (`app/provider_dispatch.py`, `app/work_dispatch.py`, `app/api.py`)**
  - Generalized `work_dispatch.py` into `provider_dispatch.py` reusing `/internal/v2/chatgpt-work/dispatch` with zero new Cloud Scheduler jobs.
  - Preserved backward-compatible ChatGPT job keys (`schedule`, `{triggerId}`) while scoping `muse`, `claude`, and `gemini` keys cleanly (`schedule:{provider}`, `{triggerId}:{provider}`), and updated `app/task_erasure.py` `_belongs` attribution for multi-provider dispatch paths.
  - Enforced strict route precedence (`manualIntent.executionRoute -> assignment.executionRoute -> connection.preferredRoute -> wallet-safe default "mcp" when both /mcp/v4 and API Key exist -> api_key -> platform_trial`) alongside per-task/per-run `modelId` forwarding across scheduled `api_key`, scheduled Gemini `platform_trial` (`gemini_trial_exhausted` terminal completion without retry loops), ChatGPT Work Events, and Claude `/fire`.
  - Kept Owner `/manual` intents strictly MCP wake-only so live manual BYOK `"Run now"` executes via `/byok-run` without persisting `serverSealedAgentKeys`.
- **Claude Routine `/fire` Adapter & Graceful Downgrade (`app/claude_routine_trigger.py`, `app/byok_routes.py`, `app/provider_connections.py`)**
  - Added `GET`/`PUT`/`DELETE /api/v3/provider-connections/{vault}/claude/routine-trigger` accepting pasted `curl` snippets or explicit URL+token, pinning outbound URLs strictly to `https://api.anthropic.com/v1/claude_code/routines/{id}/fire`, validating `sk-ant-oat01-...` tokens, sealing with `AES-256-GCM` (`HUB_WORK_CALLBACK_KEY`), and sending wake-only `taskId`/`triggerId`/`kind` metadata.
  - Applied graceful downgrade on `401`/`402`/`403` (`needs_relink`) and `429` (`quota_limited`)—keeping `/mcp/v4` connected while updating `?version=2` `autoWakeStatus` and falling back to `conversational_pickup` without retry loops, and auto-restoring on saving a valid trigger.
- **Orchestration & `/mcp/v4` Events Compatibility (`app/mcp_v4_orchestration.py`, `app/work_events.py`, `app/mcp_v4_server.py`, `app/task_center.py`, `app/manual_intents.py`, `app/task_center_routes.py`, `app/byok_credentials.py`)**
  - Fixed webhook path lookups to use `webhook_path(owner, vault, provider)`, reconciled multi-provider schedules across bind/delete/route-toggle/task save/trash, and mounted ChatGPT `io.modelcontextprotocol/events` onto `/mcp/v4` when configured.

## Validation

- Added `tests/test_claude_routine_trigger.py`, `tests/test_provider_dispatch.py`, and updated `tests/test_service_boundary.py`.
- Ran `npm run format:api`, `npm run lint`, `npm run format:check`, `npm run security:scan`, `npm run test:infra`, `npm run test:ci`, and the pure-Python `agent-hub-service` test suite.
