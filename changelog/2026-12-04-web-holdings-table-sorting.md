# Add column sorting to holdings valuation table

Date: 2026-12-04

## Summary

Allow clicking any of the 7 data column headers in the holdings valuation table to sort positions in ascending or descending order using exact decimal comparison while keeping missing values at the bottom.

## Changes

- Added `HoldingsSortKey`, `HoldingsSortDirection`, `HoldingsSort`, `toggleHoldingsSort`, `compareDecimalStrings`, and `sortAccountPositions` in [holdings-valuation.ts](../apps/web/lib/holdings-valuation.ts).
- Updated [HoldingsValuation.tsx](../apps/web/components/HoldingsValuation.tsx) and [HoldingsValuation.module.css](../apps/web/components/HoldingsValuation.module.css) so Security, Market value, Unrealized gain/loss, Weight, Quantity, Native/Broker price, and Unit cost column headers render accessible `aria-sort` toggle buttons (`↑`/`↓`/`↕`), while leaving the Edit action column non-sortable.
- Added unit and component render tests in [holdings-valuation.test.cjs](../apps/web/tests/holdings-valuation.test.cjs).

## Validation

- Ran `node --test apps/web/tests/holdings-valuation.test.cjs`, `npm run typecheck:web`, `npm run format:check:web`, and `npm run security:scan`.
