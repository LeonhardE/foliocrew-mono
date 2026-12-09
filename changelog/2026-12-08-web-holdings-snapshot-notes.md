# 2026-12-08 — Web encrypted per-snapshot edit notes

- Added client and server contracts for encrypted per-snapshot holdings notes (`apps/web/lib/holdings-history.ts`, `apps/web/lib/server/portfolio-owner.ts`, `apps/web/components/AuthProvider.tsx`).
- Implemented `SnapshotNoteOwner` (`apps/web/lib/encrypted-snapshot-notes.ts`) and wired `sealSnapshotNote` / `openSnapshotNotes` into the Web Worker (`encrypted-core.ts`, `encrypted-vault-engine.ts`, `encrypted-vault.ts`, `useHoldingsWorkspace.ts`) using device JWS signing and owner JWE encryption bound to source ref, snapshot ID, revision, and source epoch.
- Updated `useHoldingsHistory.ts`, `HoldingsHistoryPanel.tsx`, `ResourcesPanel.tsx`, and `en`/`zh`/`zh-Hant` translations to load, display, create, edit, and clear encrypted edit notes both in history view and during preview save, with corresponding unit and crypto tests.
