# 2026-12-01 — Sync authorized watchlists after save

## Summary

- Extended the shared Markets/Resources watchlist editor (`useWatchlist`, `watchlist.ts`, `AuthProvider.tsx`) to opt in to User Service's `?includeRevision=true` contract (`#568`) while staying backward-compatible with legacy unversioned responses.
- Extended `PersistentExperienceController`, `VaultCore`, `BrowserEncryptedStorage`, and `EncryptedVaultSession` to verify `response.revision === item.revision` on revisioned watchlist reads, keep legacy stable operation IDs intact, and sync updated watchlists across active continuing (`current_and_future`) Agent grants.
- Carried locked-Market watchlist edits in-tab until the same owner unlocks the workspace, then persisted the revision pointer with the vault and exposed localized sync status & retry controls in Resources (`en`, `zh`, `zh-Hant`).
- Updated `apps/web/docs/workspace.md` and added unit and workspace integration tests covering revision opt-in, legacy fallback, owner worker verification, superseded publication recovery, and Market-to-Resources unlock handoff.
