# Fix Superseded ChatGPT Sync Button and Pending-Summary Readiness Flash

Date: 2026-12-09

## Summary

Fixes two UI readiness issues discovered during live Chrome verification of the Task Center checklist:

1. `"Sync new connection"` (`sync_updated_connection`) on a reconnected superseded ChatGPT assignment remained disabled because `useWorkSubscription` returns `work.state === "checking"` when no active ChatGPT assignment is bound yet, and `isBusyItem` blocked all ChatGPT items instead of only `enable_chatgpt_work`.
2. While `provider-connections/summary?version=2` was still loading (`connectionsPending === true`), `geminiTrial` being `null` briefly flashed a red `0/5` exhaustion warning and briefly rendered legacy `/mcp/v3` Muse and ChatGPT Free fallback sections before settling.

## Changes

- `apps/web/components/TaskCenterPanel.tsx`: Scoped `work.state === "checking"` disabled gating to `item.actionKind === "enable_chatgpt_work"`, gated `sync_updated_connection` on `runConnectionsPending`, preserved superseded ChatGPT assignments in `hasChatGptPaidOrMcp`, and avoided rendering legacy `museInstructions` / `freeFallback` sections while connections are still loading.
- `apps/web/lib/task-execution-helpers.ts`: Guarded `isGeminiTrialBlocked` on `!connectionsPending` and omitted premature `0` remaining counts while `connectionsPending && !geminiTrial`.
- `apps/web/tests/task-readiness-checklist.test.cjs` & `apps/web/tests/four-provider-task-center.test.cjs`: Added regression coverage for `workState: "checking"` on `sync_updated_connection` and `connectionsPending: true` with `geminiTrial: null`.

## Validation

- Ran `npm run format:web`, `npm run typecheck:web`, `npm run format:check`, `npm run security:scan`, `npm run build:web`, and unit tests; full `npm run check` runs in CI.
