# Display dynamic Gemini trial monthly limit in task routes

Date: 2026-12-06

## Summary

Replace the hardcoded `/3` monthly trial ceiling in `taskCenter.routes.platform_trial` with a dynamic `{limit}` parameter driven by `geminiTrial.userLimit` (falling back to `5`), fixing the mismatch (`5/3`) shown in Task settings and Run Now selectors after raising the per-user monthly limit from 3 to 5.

## Changes

- Replaced hardcoded `/3` with `/{limit}` in `taskCenter.routes.platform_trial` across `apps/web/messages/en.json`, `apps/web/messages/zh.json`, and `apps/web/messages/zh-Hant.json`.
- Passed `limit: persistent?.geminiTrial?.userLimit ?? 5` at both `routes.platform_trial` render sites (Task Settings Step 2 and Run Now dialog) in `apps/web/components/TaskCenterPanel.tsx`.
- Updated `apps/web/tests/four-provider-task-center.test.cjs` to assert dynamic `userLimit` rendering (`4/5` in Run Now dialog and `5/5` in Task Settings Step 2).

## Validation

- Ran `node --test apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/four-provider-task-center.test.cjs`, `npm run typecheck:web`, Prettier check, and secret scan in the isolated PR worktree.
