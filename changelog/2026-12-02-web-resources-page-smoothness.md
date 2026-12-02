# Web: Resources Page Direct Directory, Valuation & Tab Smoothness (WEB-045)

Date: 2026-12-02

## Summary

Eliminates redundant Hub catalogue calls, sequential unlock metadata/sync waterfalls, dynamic chunk stalls, workspace remounting, and fresh-cache busy flashes when loading or navigating the Resources page.

## Changes

- Added `directory/read` (`PRIVATE_DIRECTORY_PROFILE`) route validation, selected-owner binding, nonce verification, and response schema checks in `apps/web/lib/user-recovery-route.ts` and `apps/web/lib/server/user-recovery.ts`.
- Added `PrivateDirectory` parsing and `directoryAsCatalogue` adaptation in `apps/web/lib/resource-library.ts`, and wired `apps/web/components/useResourceLibrary.ts`, `apps/web/components/ResourcesPanel.tsx`, and `apps/web/components/HoldingsSourceBar.tsx` so multi-source and zero-source transferred vaults read the User directory first while keeping `userAuthority.sources` available immediately and upgrading to Hub `/api/v2/resources/catalogue` on demand.
- Updated `apps/web/components/useHoldingsWorkspace.ts` to allow `readSaved` on initial unlock to use `displayVault` for the combined Portfolio view endpoint when writable and clean.
- Replaced lazy `next/dynamic` loading of `HoldingsValuation` with a static import and stabilized `<Workspace key>` across initial source resolution in `apps/web/components/ResourcesPanel.tsx`.
- Kept visited library tabs mounted with `hidden` in `apps/web/components/ResourceLibrary.tsx` and `apps/web/components/ResourceLibrary.module.css` while preserving zero eager `/channel-follows` requests.
- Short-circuited fresh valuation cache hits before setting `busy: true` in `apps/web/components/useHoldingsValuation.ts` and refined the initial loading label in `apps/web/components/HoldingsValuation.tsx`.

## Validation

- Ran `node --test apps/web/tests/user-recovery.test.cjs apps/web/tests/catalogue-demand.test.cjs apps/web/tests/holdings-workspace.test.cjs apps/web/tests/holdings-valuation.test.cjs apps/web/tests/resources-panel.test.cjs apps/web/tests/resource-library-ui.test.cjs apps/web/tests/resource-library-interactions.test.cjs apps/web/tests/resource-publication.test.cjs`, `npm run check`, and `npm run build:web` with Node 24.
