# Improve Task Center manual run dialog, state retention, and polling

Date: 2026-12-02

## Summary

Improve the Task Center manual-run experience and update the copied Muse manual
prompt so Muse automatically verifies and upgrades older local clients without
reauthorization.

## Changes

- Fix close button alignment inside `ReportDialog` headers in
  `apps/web/components/WorkspaceFeedback.module.css` so `.panel button` rules no
  longer offset the `×` icon.
- Preserve open progress dialog state across view and browser-tab transitions in
  `apps/web/components/TaskCenterPanel.tsx`, closing the `<dialog>` only visually
  when inactive and clearing only when switching tasks or closing explicitly.
- Skip unnecessary task-detail invalidation/reloads in `apps/web/components/useTaskCenter.ts`
  for `manual_intent` and `cancel`, preventing UI flashes and duplicate `GET` requests.
- Throttle `GET .../manual` polling (`20 s` while waiting, `10 s` while running,
  `60 s` on task summary), trigger an immediate poll on returning to the visible tab,
  and add an explicit `Refresh status` action inside the progress dialog.
- Update `taskCenter.museManualPrompt` across `zh`, `en`, and `zh-Hant` message
  bundles to check `agent_connection` and SHA-256-verified client upgrades first.

## Validation

- Run targeted `task-center-hook.test.cjs` and `task-center-ui.test.cjs`.
- Run `npm run check` and `npm run build:web` with Node 24.
