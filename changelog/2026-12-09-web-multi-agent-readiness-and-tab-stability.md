# Improve Multi-Agent Readiness Flow, Reconnected-Slot Sync, and Tab-Return Stability

Date: 2026-12-09

## Summary

Improves multi-agent scheduling clarity, reconnected slot visibility, and Task Center stability across tab switches and route navigation:

1. **Claude & Multi-Agent Readiness UX**: Clarified Pro/Max Routine auto-wake (Option 1 with styled "Open Claude Routines" button at Step 1 and inline `curl` trigger input at Step 2) alongside Free/conversational pickup (Option 2 with explicit timing guidance, one-click "Queue test run & copy phrase", and styled "Open Claude" button). Also exposed "Queue test run & copy phrase" on Muse/pickup/ChatGPT manual fallback cards, cleaned up `/mcp/v4` Muse and ChatGPT Work prompts, and replaced the hardcoded ChatGPT Work hint in "Request a run" with a conditional provider-accurate hint.
2. **Reconnected Slot Sync (`currentAssignment === false`)**: Exposed `supersededAssignments` in `useTaskCenter` and `computeExecutorReadiness` (`sync_updated_connection`) so providers reauthorized in Agents are surfaced in "Next steps checklist" with one-click synchronization and preserved when opening Settings.
3. **Stale-While-Revalidate on Tab Return & Route Switch**: Extended `useTaskCenter` tab-return cache freshness to the 30-minute `hasFreshWorkspaceDisplay` window and preserved warm verified task records during background refreshes in `useTaskCenter` and `useTasks` without flashing blocking spinners.

## Changes

- `apps/web/components/useTaskCenter.ts`: Added 30-minute `tabReturn` cache checks on `visibilitychange` for `load()` and `readHistory()`, preserved warm records without `detailLoading` flicker during `!force` background refreshes, and computed `supersededAssignments`.
- `apps/web/components/useTasks.ts`: Avoided toggling `loading: true` during warm background task-list refreshes.
- `apps/web/components/TasksPanel.tsx`: Included `supersededAssignments` in `needsAgents`.
- `apps/web/lib/task-execution-helpers.ts` & `apps/web/lib/persistent-experience-controller.ts`: Added `sync_updated_connection` readiness action and forwarded `allowReassign` on `approveTask`.
- `apps/web/components/TaskCenterPanel.tsx` & `apps/web/components/TaskCenterPanel.module.css`: Styled `.buttonLink`, split Claude Option 1/Option 2 cards, added `syncSupersededProvider` and `startTestRunAndCopyPhrase`, hid redundant `/mcp/v4` Muse boilerplate, and made the "Request a run" hint conditional.
- `apps/web/components/PersistentAgentsPanel.tsx` & `apps/web/messages/{zh,zh-Hant,en}.json`: Added trilingual UI copy and concise `/mcp/v4` ChatGPT Work drawer copy (`workSubscriptionPromptV4`).
- Updated regression tests in `apps/web/tests/{four-provider-agents-ui,four-provider-task-center,task-center-hook,task-readiness-checklist}.test.cjs`.

## Validation

- Ran `npm run format:web`, `npm run typecheck:web`, `npm run format:check`, `npm run security:scan`, `npm run build:web`, and unit tests; full `npm run check` runs in CI.
