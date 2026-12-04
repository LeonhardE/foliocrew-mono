# Preload agent connections before approving pending task consent

Date: 2026-12-04

## Summary

Ensures `TaskCenterView` requests agent connection discovery whenever a pending resource consent banner is visible so one-click approval never skips providers or triggers a false-positive notice while `persistent.views` is still unloaded.

## Changes

- Moved `selectedOrchestrated` and `pendingConsent` computation above the `onRunAgentsChange` effect in `apps/web/components/TaskCenterPanel.tsx` and included `pendingConsentVisible` in `onRunAgentsChange`.
- Disabled the one-click consent approval button while agent connections are still loading (`runConnectionsPending`) and threw `connection_unavailable` instead of showing a success notice if no target provider connection matched.
- Added regression checks in `apps/web/tests/four-provider-task-center.test.cjs`.

## Validation

- Ran `npx prettier --check`, `npm run lint`, `npm run security:scan`, and unit tests `apps/web/tests/four-provider-task-center.test.cjs` and `apps/web/tests/task-center-owner-proxy.test.cjs`.
