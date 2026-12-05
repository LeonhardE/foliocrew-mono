# Hide shared Gemini monthly pool counter from Web UI

Date: 2026-12-05

## Summary

Hide the platform-wide shared Gemini monthly trial pool counter (`geminiTrialGlobalPool`) from the Gemini provider card in `PersistentAgentsPanel` so users only see their own remaining monthly free trial runs, while retaining all backend and client-side global-pool kill-switch enforcement and the exhaustion notice when the global cap is reached.

## Changes

- Removed the `geminiTrialGlobalPool` paragraph from `apps/web/components/PersistentAgentsPanel.tsx`, keeping `geminiTrialQuota`, `geminiTrialGlobalExhausted`, `effectiveTrialRemaining`, and `isGeminiTrialBlocked` gating unchanged.
- Removed the now-unused `geminiTrialGlobalPool` message key from `apps/web/messages/en.json`, `apps/web/messages/zh.json`, and `apps/web/messages/zh-Hant.json`.
- Updated `apps/web/tests/four-provider-agents-ui.test.cjs` to assert that `Shared monthly free pool` is not rendered while global-exhaustion blocking still zeroes displayed runs and surfaces the exhaustion notice.

## Validation

- Ran `node --test apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/four-provider-task-center.test.cjs`, `npm run typecheck:web`, Prettier check, and `npm run security:scan`.
