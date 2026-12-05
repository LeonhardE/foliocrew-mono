# Avoid phantom unknown cash balances in holdings display and CSV import

Date: 2026-12-05

## Summary

Prevent accounts with reported cash in one currency and securities in another from displaying a misleading phantom `—` cash balance or triggering the partial-cash valuation warning when no cash row existed for that currency in the broker CSV.

## Changes

- Updated [holdings-csv.ts](../apps/web/lib/holdings-csv.ts) so accounts that already report verified cash rows do not synthesize `cashBalance: null` placeholders for unexported security currencies (while still flagging explicitly unverified cash rows and accounts with zero verified cash rows).
- Added `reportedCashSummary` in [holdings-valuation.ts](../apps/web/lib/holdings-valuation.ts) and updated [HoldingsValuation.tsx](../apps/web/components/HoldingsValuation.tsx) to hide all-null cash currencies in the summary footer and show `cashValuationPartial` / `subtotalWithCash` only when a reported cash balance cannot be FX-converted.
- Refined `cashValuationPartial` and `cashHelp` strings in [en.json](../apps/web/messages/en.json), [zh.json](../apps/web/messages/zh.json), and [zh-Hant.json](../apps/web/messages/zh-Hant.json).
- Added unit and UI render tests in [holdings-csv.test.cjs](../apps/web/tests/holdings-csv.test.cjs) and [holdings-valuation.test.cjs](../apps/web/tests/holdings-valuation.test.cjs).

## Validation

- Ran `node --test apps/web/tests/holdings-csv.test.cjs`, `node --test apps/web/tests/holdings-valuation.test.cjs`, `node --test apps/web/tests/resources-panel.test.cjs`, `npm run typecheck:web`, `npx prettier --check`, and `npm run security:scan`.
