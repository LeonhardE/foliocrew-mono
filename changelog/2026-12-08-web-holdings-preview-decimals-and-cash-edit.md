# Fix holdings preview decimals and add cash balance editing

Date: 2026-12-08

## Summary

Fixed excessive decimal places shown for unit costs and monetary amounts in the holdings edit/import review preview, and added manual cash balance editing per account and currency.

## Changes

- Added `formatFixedAmount`, `inputSignedDecimal`, `editCash`, and cash change tracking in `holdingsChanges` inside [holdings-facts.ts](apps/web/lib/holdings-facts.ts), using `BigInt` half-even rounding and preserving untouched unknown (`null`) currency balances.
- Added `stageCashEdit` in [useHoldingsWorkspace.ts](apps/web/components/useHoldingsWorkspace.ts) sharing the guarded manual-edit staging flow with `stagePositionEdit`.
- Added the `CashEditor` dialog in [HoldingsEditor.tsx](apps/web/components/HoldingsEditor.tsx) and styles in [ResourcesPanel.module.css](apps/web/components/ResourcesPanel.module.css) to add, update (including negative margin debit balances), or remove per-currency cash balances per account.
- Formatted preview unit costs, cash balances, reported market values, and summary totals consistently to 2 decimal places (0 for JPY amounts) in [ResourcesPanel.tsx](apps/web/components/ResourcesPanel.tsx), while keeping exact share quantities.
- Added an "Update cash" action button in [ResourcesPanel.tsx](apps/web/components/ResourcesPanel.tsx) and an inline edit button on the cash bar in [HoldingsValuation.tsx](apps/web/components/HoldingsValuation.tsx), plus synchronized i18n strings in `en.json`, `zh.json`, and `zh-Hant.json`.
- Added tests covering `formatFixedAmount`, `inputSignedDecimal`, `editCash`, `CashEditor`, `stageCashEdit`, preview rounding, and cash edit triggers.
- Replaced the plain top-left checking-session text in [WorkspaceShell.tsx](apps/web/components/WorkspaceShell.tsx) and [globals.css](apps/web/app/globals.css) with a full-screen centered loading spinner while preserving screen-reader status text (`account.checking`) and `nav.invitationRequired`.

## Validation

- Ran `npm run format:web`, `npm run security:scan`, `npm run lint` (`typecheck:web`, `lint:api`, `lint:infra`), `npm run test:contracts`, `npm run test:infra`, `npm run test:ci`, and `npm run format:check`; all passed.
- Ran `node --test` on `holdings-facts.test.cjs`, `holdings-editor.test.cjs`, `holdings-valuation.test.cjs`, `holdings-workspace.test.cjs`, `holdings-csv.test.cjs`, `resource-publication.test.cjs`, `catalogue-demand.test.cjs`, `auth-provider.test.cjs`, and `resource-library-interactions.test.cjs` (344 tests passed).
- Verified `en.json` / `zh.json` / `zh-Hant.json` key parity, ICU compilation, and `ResourcesPanel.tsx` preview decimal rounding and cash edit UI gating via ESM `import("next-intl")` (local sandbox Node is `v20.12.2`; full `npm run test:web` runs on Node `>= 24.12.0` in CI).
- Ran `node --test apps/web/tests/full-flow-workspace.test.cjs apps/web/tests/workspace-resource-session.test.cjs` (and re-ran `npm run format:check` and `npm run typecheck:web`) after adding the full-screen checking-session spinner.
