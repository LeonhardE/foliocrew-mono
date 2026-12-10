# Changelog Entry

- Date: 2026-12-09
- Scope: `web`
- Title: Use combined view query and verified cache in holdings save
- Related PRs: Pending

## Summary

Reduced the serial network round-trips required to save holdings and cash edits in
`apps/web/components/useHoldingsWorkspace.ts` from ~16 requests to ~4 requests on clean saves while
preserving E2EE authority, scope-fence, and optimistic-concurrency guarantees.

## Changes

- Extracted shared `queryHoldingsView` and `openVerifiedSnapshot` helpers in
  `apps/web/components/useHoldingsWorkspace.ts` for reuse across `readSaved` and `save`.
- Updated `save()` to probe `POST /api/v3/holdings/sources/{sourceId}/view/query` (when eligible
  without pending mutations or outboxes), reuse verified in-memory `displayCache` snapshots or the
  returned encrypted view snapshot for pre-write `scope_change_requires_fence` checks, and pass the
  verified vault and fast-view eligibility to post-save `readSaved`.
- Preserved automatic fallback to `GET /sources -> authority-sync -> GET /sources` when `view/query`
  reports `sync_required` or a pending mutation/outbox is present.
- Added regression tests in `apps/web/tests/holdings-workspace.test.cjs` covering the 4-request
  save flow, cache reuse, `scope_change_requires_fence`, `version_conflict`, `sync_required`
  fallback, and hidden outbox recovery.
