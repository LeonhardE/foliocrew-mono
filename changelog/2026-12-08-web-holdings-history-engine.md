# Add holdings history BFF proxy and client E2EE engine

Date: 2026-12-08

## Summary

Added the frontend BFF route validation and client-side E2EE snapshot history decryption/diff engine backing the upcoming `/resources/history` page.

## Changes

- Added `apps/web/lib/holdings-history.ts` (`folioview.holdings-history.v1`) with strict closed request/response validation, revision edit-type classification (`initial_import`, `initial_manual`, `csv_replace`, `csv_merge`, `position_edit`, `cash_edit`, `mixed_edit`, `no_content_change`), adjacent `previousSnapshot` chain link verification, change summary helpers, per-entry error mapping (`undecryptable` vs `error`), and bounded concurrency execution.
- Updated `apps/web/lib/server/portfolio-owner.ts` and `apps/web/components/AuthProvider.tsx` to admit and validate `POST /api/v3/holdings/sources/{sourceId}/history/query`.
- Added `apps/web/components/useHoldingsHistory.ts` with `pageSize + 1` boundary baseline diffing, `workspace.content` cache seeding, bounded 4-way concurrent decryption, lock/source-switch cache clearing, and `AbortController` race cancellation.
- Added `apps/web/tests/holdings-history.test.cjs`, `apps/web/tests/holdings-history-helpers.cjs`, and `apps/web/tests/use-holdings-history.test.cjs`, and extended `portfolio-owner.test.cjs`, `auth-provider.test.cjs`, and test helper resolvers.

## Validation

- Ran `npm run format:web`, `npm run typecheck:web`, targeted `node --test` suites, `npm run security:scan`, and `npm run format:check`.
