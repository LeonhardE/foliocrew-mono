# Fix holdings save false version conflict after authority-sync and surface preview errors

Date: 2026-12-08

## Summary

Fixed a bug where saving a holdings or cash edit could fail with a false `version_conflict` immediately after `useHoldingsWorkspace.save()` executed its own `authority-sync` call, and surfaced save errors directly above the preview confirmation button so errors cannot fall below the fold.

## Changes

- Returned `{ sourceEpoch, authorityVersion }` from `sync()` in `apps/web/components/useHoldingsWorkspace.ts`.
- Updated `useHoldingsWorkspace.save()` to verify `beforeAuthorityVersion === base.authorityVersion` before `authority-sync`, and after `authority-sync` allow `currentMetadata.authorityVersion === synced.authorityVersion` (provided `synced.authorityVersion >= base.authorityVersion` and snapshot/revision/epoch/state remain unchanged), while continuing to fail closed on any external concurrent authority change.
- Rendered the single `role="alert"` error block inside `<section className={styles.preview}>` directly above the confirmation controls in `apps/web/components/ResourcesPanel.tsx` when a preview is active (instead of only below the preview section).
- Added regression tests in `apps/web/tests/holdings-workspace.test.cjs` and `apps/web/tests/resources-panel.test.cjs`.

## Validation

- Ran `npm run check` across repository security scan, lint/typecheck, contracts, web unit tests, service suites, infra/CI tests, and formatting checks.
