## Summary

- Added the encrypted Holdings Edit History page (`/resources/history`) and placed an "Edit history" ("编辑记录") entry button beside "Add position" and "Update cash" inside `ResourcesPanel`, without adding a top-level sidebar menu item.

## Scope (`web`)

- Registered `resourcesHistory` (`/resources/history`) in `apps/web/lib/workspace-routes.ts`, `apps/web/app/(workspace)/resources/history/page.tsx`, `apps/web/components/WorkspacePanels.tsx`, `apps/web/components/WorkspaceSidebar.tsx`, and `apps/web/components/WorkspaceShell.tsx` so navigating between Holdings and Edit History preserves the unlocked in-memory session and highlights `Resources` in the sidebar.
- Added `HoldingsHistoryPanel.tsx` and `HoldingsHistoryPanel.module.css` displaying paginated revision timelines, action classification badges, manual/CSV filters, 2-decimal diff formatting, on-demand snapshot tables, multi-source switching, and graceful lock/error/undecryptable states.
- Synchronized `resources.history` translations across `en.json`, `zh.json`, and `zh-Hant.json`.
- Added unit and navigation tests in `holdings-history-panel.test.cjs`, `workspace-resource-session.test.cjs`, `workspace-sidebar.test.cjs`, and `workspace-panel-helpers.cjs`.

## Verification

- Verified with `npm run typecheck:web`, `npm run lint`, `npm run format:check`, `npm run security:scan`, targeted Node tests, and full CI `test:web` + `build:web`.
