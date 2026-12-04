# View and approve agent-orchestrated tasks in Hub web client

Date: 2026-12-04

## Summary

Adds browser-side decryption, verification, listing, and one-click owner consent approval for tasks created by autonomous agents via `/mcp/v4` `save_task` without falling back to nonexistent `/api/v2/tasks/{taskId}` documents.

## Changes

- Allowlisted `GET /api/v3/task-center/{vaultId}/orchestrated-tasks` in `apps/web/lib/persistent-owner-routes.ts` and validated its response shape in `apps/web/lib/server/task-center-owner.ts`.
- Extended `PersistentOwner.centerControlProof` in `apps/web/lib/encrypted-persistent.ts` to verify `task_center_agent_orchestration` JWS controls signed by `agent_sig` certificates holding the `task_orchestrate` capability (rejecting `purge`).
- Added `PersistentOwner.openOrchestratedTaskCarrier`, `Core.openOrchestratedTask`, and worker RPC plumbing (`encrypted-core.ts`, `encrypted-vault-engine.ts`, `encrypted-vault.ts`) to verify `fv-control+jws` carrier proofs and decrypt `fv-mcp-v4-task+jwe` payloads with schema validation.
- Added `PersistentExperienceController.approveOrchestratedTask` (`apps/web/lib/persistent-experience-controller.ts`) sharing `publishMissingResources` to grant resource consent and publish sources for orchestrated tasks without requesting `/api/v2/tasks/{taskId}`.
- Wired `useTasks.ts` and `TaskCenterPanel.tsx` to load, decrypt, deep-link, list, display pending consent banners for, and one-click approve agent-orchestrated tasks cleanly.
- Added unit tests in `apps/web/tests/task-center-owner-proxy.test.cjs` and `apps/web/tests/four-provider-task-center.test.cjs`.

## Validation

- Ran `npm run typecheck:web`, `npm run lint`, `npm run format:check`, `npm run security:scan`, and unit tests `apps/web/tests/task-center-owner-proxy.test.cjs` and `apps/web/tests/four-provider-task-center.test.cjs`.
