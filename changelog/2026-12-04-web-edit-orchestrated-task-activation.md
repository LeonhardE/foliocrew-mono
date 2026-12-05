# Activate agent-orchestrated tasks cleanly in TaskCenterPanel editor

Date: 2026-12-04

## Summary

Fix `TaskCenterPanel` editing confirmation (`确认并保存` / `Confirm & save`) on agent-orchestrated tasks created via MCP v4 `save_task` (`ownerTaskExists === false`), which previously requested the legacy `/api/v2/tasks/{taskId}` endpoint (`404 Not Found`) instead of using `approveOrchestratedTask` and skipped `uploadServerSealedKeys`.

## Changes

- Updated `configure()` in `apps/web/components/TaskCenterPanel.tsx` to detect `isOrchestratedOnly = Boolean(selectedOrchestrated && !selectedOrchestrated.ownerTaskExists)` (skipping legacy `/api/v2/persistent-content/.../authority` and `/api/v2/tasks/{taskId}` reads), route activation through `controller.approveOrchestratedTask` with a shared `syncAssignment` helper, upload/reconcile `serverSealedAgentKeys` for scheduled `platform_trial`/`api_key` assignments, and refresh `model.reloadOrchestratedTasks` after confirmation.
- Added a regression test in `apps/web/tests/four-provider-task-center.test.cjs` verifying scheduled `muse` (`mcp`) + `gemini` (`platform_trial`) orchestrated-only tasks confirm cleanly without calling `approveTask` and upload Gemini's server-sealed keys.

## Validation

- Ran `node --test apps/web/tests/four-provider-task-center.test.cjs apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/task-center-owner-proxy.test.cjs apps/web/tests/provider-owner-proxy.test.cjs`, `npm run lint`, `npm run test:contracts`, `npm run format:check`, and `npm run security:scan`.
