# Verify executionRoute and modelId in taskCenterState

Date: 2026-12-03

## Summary

`PersistentOwner.taskCenterState` in `apps/web/lib/encrypted-persistent.ts` previously omitted `executionRoute` and `modelId` when reconstructing the signed `set_assignment` comparison target, causing client-side task detail verification (`POST /api/v3/task-center/{vault}/tasks/{task}/detail/query`) to reject multi-track assignments such as `platform_trial` or `api_key` with explicit `modelId`. Including optional `executionRoute` and `modelId` fields when present aligns state verification with `prepareTaskCenterControl` and backend signatures.

## Changes

- Updated `PersistentOwner.taskCenterState` in `apps/web/lib/encrypted-persistent.ts` to include `executionRoute` and `modelId` in the signed `set_assignment` comparison target whenever defined.
- Added a regression unit test in `apps/web/tests/four-provider-task-center.test.cjs` covering valid `platform_trial` and `api_key` + `modelId` assignments as well as route/model tampering rejection.

## Validation

- Ran `node --test apps/web/tests/four-provider-task-center.test.cjs`, `npm run security:scan`, `npm run lint`, `npm run test:contracts`, and `npm run format:check` (full `test:web` suite runs on Node >= 24.12.0 in CI).
