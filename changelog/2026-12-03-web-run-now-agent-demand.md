# Load Agent connections and trial quota for Task Run Now

Date: 2026-12-03

## Summary

When opening the **Request a run** dialog on a saved task directly from `/tasks` without first visiting `/agents`, `TasksPanel` only requested `persistent` Agent connections during task editing or creation (`needsAgents`), leaving `persistent.views`, `persistent.providerStates`, and `persistent.geminiTrial` unloaded. As a result, `"Gemini 执行通道"` rendered an empty `<select>` (`routes = []`) and fell back to `"mcp"` on submission instead of `"platform_trial"`.

## Changes

- Updated `TasksPanel` (`apps/web/components/TasksPanel.tsx`) to keep `needsAgents` active whenever `TaskCenterView` signals active run-dialog or execution demand (`onRunAgentsChange`), without fetching the resource catalogue unnecessarily.
- Updated `TaskCenterView` (`apps/web/components/TaskCenterPanel.tsx`) to emit `onRunAgentsChange`, show a loading state while `persistent` is loading (`loaded === false && !loadError`) instead of rendering an empty route `<select>`, guard route `<select>` rendering on `routes.length > 0`, and call `persistent.refreshGeminiTrialQuota()` after `platform_trial` execution.
- Added regression tests in `apps/web/tests/task-agent-demand.test.cjs` and `apps/web/tests/four-provider-task-center.test.cjs`.

## Validation

- Ran `npm run format:check`, `node --test apps/web/tests/task-agent-demand.test.cjs`, `node --test apps/web/tests/four-provider-task-center.test.cjs`, `node --test apps/web/tests/task-center-ui.test.cjs`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan` locally (full `test:web` suite runs on Node >= 24.12.0 in CI).
