# Preserve task executionRoute across lazy agent-summary hydration

Date: 2026-12-04

## Summary

Fix a race condition in `TaskCenterPanel` where opening the task `Settings` wizard while `persistent.loaded === false` initialized `taskRoutes.gemini` to `"mcp"`, hiding Step 3's scheduled risk confirmation, overwriting Gemini's `"platform_trial"` assignment route to `"mcp"`, and skipping `uploadServerSealedKeys`.

## Changes

- Updated `defaultExecutionRoute` in `apps/web/lib/task-execution-helpers.ts` to preserve `configuredRoute` when `resolveAvailableRoutes` returns empty (`persistent` unloaded).
- Updated `resolvedTaskRoute` and `Settings` tab initialization in `apps/web/components/TaskCenterPanel.tsx` to gate `groupByProvider` lookups on `persistent?.loaded`, preserve `assigned?.executionRoute` prior to hydration, and self-heal unsupported stale routes once loaded.
- Added unit tests in `apps/web/tests/four-provider-task-center.test.cjs` covering empty-track preservation, lazy-load transition on a scheduled Gemini `platform_trial` task, and self-healing a stale `"mcp"` assignment back to `"platform_trial"`.

## Validation

- Ran Prettier check, `node --test` on `four-provider-task-center.test.cjs`, `four-provider-agents-ui.test.cjs`, `task-center-owner-proxy.test.cjs`, and `provider-owner-proxy.test.cjs`, and `npm run lint`.
