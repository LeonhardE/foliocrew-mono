# Pre-delete and post-disconnect agent schedule cleanup guidance

Date: 2026-12-15

## Summary

Added explicit trilingual guidance in the Task Center delete dialog and Agent Management disconnect cards so users know when they must also cancel native scheduled tasks or remove old custom connectors on Muse, Claude, or ChatGPT, fixed unlinking of historical incomplete OAuth pairing connections, and eliminated the redundant post-trash `/detail/query` `404` request.

## Changes

- Added context-aware external schedule cleanup guidance inside `ReportDialog#delete-task` (`TaskCenterPanel.tsx`), including 1-click copyable cancel-schedule prompts (`无需调用 Foliocrew 连接器工具`) and direct outbound provider links for Muse and Claude scheduled tasks, automatic-stop reassurance for ChatGPT Work and cloud-managed BYOK/Trial schedules, and subtle reminders for manual Muse/Claude tasks.
- Updated `remove()` in `TaskCenterPanel.tsx` and `send()` in `useTaskCenter.ts` to skip post-trash `/detail/query` refreshes.
- Added post-revoke external cleanup banners on `PersistentAgentsPanel.tsx` (`muse`, `claude`, `chatgpt`) backed by `usePersistentWorkspace.ts`'s `disconnect` completion return value, and enabled the `"Unlink account"` CTA for uncredentialed `accountStep` connections left in `group.history` when `group.current` is null.
- Added full trilingual copy across `apps/web/messages/{en,zh,zh-Hant}.json` and unit test coverage across `four-provider-task-center.test.cjs`, `task-center-hook.test.cjs`, and `four-provider-agents-ui.test.cjs`.

## Validation

- Ran `node --test` on `four-provider-task-center.test.cjs`, `four-provider-agents-ui.test.cjs`, `persistent-experience-ui.test.cjs`, `task-center-ui.test.cjs`, and `task-center-hook.test.cjs`, plus `npm run typecheck:web`, `npm run build:web`, `npx prettier --check`, and `npm run security:scan`.
