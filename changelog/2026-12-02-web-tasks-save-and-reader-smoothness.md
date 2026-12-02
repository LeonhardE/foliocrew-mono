# Web: Smooth Task Saves, Schedule Updates, and Result Opening (WEB-046)

Date: 2026-12-02

## Summary

Removes unnecessary dirty markings, redundant pre- and post-command GETs, read-only overview invalidations, duplicate task visibility reads when opening results, sequential resource-operation receipt reads, and duplicate unchanged resource publications.

## Changes

- Updated `apps/web/components/useTasks.ts` to compare `setForm` and `setBindings` semantically against the opened/saved baseline so reverting edits clears `dirty`, and to reuse `authorityStartedAt` verification timestamps when opening tasks in `userAuthority` mode regardless of `bundledVault` status.
- Updated `apps/web/components/useTaskResults.ts` to stop invalidating the task overview cache on read-only result reads and to remove redundant `GET /api/v2/tasks/{taskId}` checks because Hub's persistent-result endpoint already enforces task visibility.
- Updated `apps/web/components/useTaskCenter.ts` and `apps/web/components/TaskCenterPanel.tsx` to reuse matching task-center records on unchanged schedule saves and to apply confirmed `set_rules` receipts returned by `command` without an extra `GET`, while keeping pre-publish conflict verification intact.
- Updated `apps/web/lib/persistent-experience-controller.ts`, `apps/web/lib/encrypted-vault.ts`, and `apps/web/components/useHoldingsWorkspace.ts` to fetch resource-operation receipts with bounded concurrency (max 5, order-preserving) and cache verified resource-publication receipts strictly in `finishPersistentPending` (cleared on lock/release and keyed by vault/key/connection/permission/resource/revision/snapshot) so `approveReviewed` skips redundant re-publications.

## Validation

- Ran `node --test apps/web/tests/*task*.test.cjs apps/web/tests/*persistent*.test.cjs`, `npm run check`, and `npm run build:web` with Node 24.
