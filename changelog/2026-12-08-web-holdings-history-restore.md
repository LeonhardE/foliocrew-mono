## Summary

- Added the "Restore this version" ("恢复到此版本") action to `/resources/history` (`HIST-5`) so users can preview any previous encrypted revision as an edit against their current head and confirm saving it as revision `N+1`.

## Scope (`web`)

- Added `restoreHoldings` to `apps/web/lib/holdings-facts.ts` to produce schema-valid `folioview.holdings-facts.v2` snapshots (`editKind: "edit"`, `previousSnapshot` bound to the current head, preserving `importSnapshot` provenance and checking `version_conflict`).
- Added and exported `stageRestoreEdit` in `apps/web/components/useHoldingsWorkspace.ts` via `stageManualEdit`.
- Updated `apps/web/components/HoldingsHistoryPanel.tsx` and `apps/web/messages/{en,zh,zh-Hant}.json` to show "Restore this version" on older ready entries, navigate back to Holdings to review the diff preview when staged, or display localized inline guidance when already matching current holdings or blocked by an active unsaved preview.
- Added unit tests in `apps/web/tests/holdings-facts.test.cjs` and `apps/web/tests/holdings-history-panel.test.cjs`.

## Verification

- Verified with `npm run typecheck:web`, `npm run lint`, `npm run format:check`, `npm run security:scan`, targeted Node tests, and full CI `test:web` + `build:web`.
