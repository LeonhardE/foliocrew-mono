# 2026-12-14 — Web clean agent re-enrollment and complete trash purge

## Summary

Fixed frontend re-enrollment, BYOK disconnect, and trash purge UX gaps (`WEB-053`) in `apps/web`:

- Updated `usePersistentWorkspace` (`connectByokDirect`, `enableGeminiTrial`) to let `directEnrollProvider` fetch fresh `/provider-connections` state rather than passing stale cached `visibleState.providerStates[...]`, and automatically re-enroll a standalone `direct_slot` after revoking an MCP connection when the provider's personal API key remains configured.
- Updated `PersistentAgentsPanel` so non-Gemini providers distinguish `direct_slot` connections from MCP connections: BYOK-only `direct_slot` shows `Connected` while keeping the `Connect {Provider}` MCP setup action available, empty `direct_slot` renders `Not connected` with `Unlink account`, and slotless BYOK shows `Authorization needed`. Preserved Gemini's free-trial card rendering untouched.
- Updated `useTaskCenter` (`trashList`, `purgeTrashTask`) to decrypt and validate `orchestratedTask` trash carriers via `openOrchestratedTask`, loop `/maintenance` requests up to 28 iterations during explicit purge until `complete` or `reviewRequired` (updating `trash` state accordingly), and run bounded opportunistic maintenance on immediately purged or expired items when loading Trash.

## Verification

- Added unit tests across `apps/web/tests/four-provider-agents-ui.test.cjs`, `apps/web/tests/persistent-workspace-hook.test.cjs`, and `apps/web/tests/task-center-hook.test.cjs`.
- Verified `npm run typecheck:web`, `npm run build:web`, `npm run format:check`, `npm run lint`, `npm run security:scan`, targeted Node tests locally, and full `npm run test:web` on Node `24.12.0` in GitHub Actions CI.
