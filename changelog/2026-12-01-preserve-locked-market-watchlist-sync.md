# 2026-12-01 — Recover locked Market watchlist updates across reloads

## Summary

- Added an owner- and vault-pinned locked-Market watchlist sync hint in `BrowserEncryptedStorage` and `EncryptedVaultSession` (`stageLockedWatchlistAgentSync` / `recoverWatchlistAgentSync`) with zero additional Market HTTP requests.
- Preserved acknowledged Market watchlist revisions across reloads (and when the workspace locks mid-save) only when a matching active local vault pin exists and no archive deletion/change is active; browsers without a local pin keep the pending update in-tab only.
- Merged and cleared the locked hint atomically on unlock of the same owner's matching vault so the normal sync flow rechecks the latest server revision and active continuing Agent grants without losing concurrent updates.
- Updated `apps/web/docs/workspace.md` and added workspace & storage tests covering reload recovery, cross-vault isolation, mid-save lock, and deleted/mismatched vault pins.
