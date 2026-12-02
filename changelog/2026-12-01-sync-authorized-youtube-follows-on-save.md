# 2026-12-01 — Sync authorized YouTube follows after save

## Summary

- Extended the workspace post-save Agent sync path in `apps/web` from holdings snapshots to YouTube channel follows (`channel_follows`) while preserving `e1cf2ea` permanent-deletion fences and `#621`/`#623` receipt-reuse publication semantics.
- Staged only a local revision pointer (`revision` + `confirmed`) in `BrowserEncryptedStorage` before mutating follows so interrupted writes or locked sessions recover cleanly on unlock without carrying stale payloads across revisions or epochs.
- Shared a single revision-verified `GET /api/v1/channel-follows` read across all active Agent connections holding continuing (`current_and_future`) grants, including newly emptied follow lists and superseded publication recovery.
- Added localized syncing/synced/pending + retry status messaging in `en`, `zh`, and `zh-Hant`, plus unit tests covering owner worker verification, controller sync/recovery, resource library save callbacks, and encrypted storage resume semantics.
