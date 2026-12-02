# Web: Parallel Agents Load, HUB-042 Summary Consumption, and Flicker-Free Actions (WEB-047)

Date: 2026-12-02

## Summary

Updates the web workspace and owner proxy to consume the additive `workEvents` and `capabilities` fields introduced by HUB-042 on `GET /api/v3/provider-connections/{vault}/summary`, start transferred-vault Agents discovery in parallel with vault verification and agent-link configuration, and eliminate full-card resets/flicker during authorization and connection actions.

## Changes

- Extended `apps/web/lib/connection-summary.ts` and `apps/web/lib/server/hub-owner.ts` to strictly validate optional additive `workEvents` and `capabilities` extensions on `/summary` while retaining backward compatibility and rejecting unknown or malformed fields.
- Updated `apps/web/components/usePersistentWorkspace.ts` and `apps/web/components/WorkspaceShell.tsx` to remove `brandOrigin` from `sessionScope`, avoid aborting/clearing state when `hubOrigin` transitions from `null` to resolved configuration, launch `refreshVault` and `/summary` in parallel for transferred vaults (still enforcing vault verification before Worker credential inspection), consume `summary.capabilities` with 3-endpoint fallback, and transition `execute` -> `reload` atomically without blank gaps.
- Updated `apps/web/components/useWorkSubscription.ts` and `apps/web/components/PersistentAgentsPanel.tsx` to derive ChatGPT Work subscription state from prefetched `summary.workEvents` (eliminating duplicate `/chatgpt/work-events` requests) and track local per-card busy state cleanly.

## Validation

- Ran `node --test apps/web/tests/connection-summary-boundaries.test.cjs apps/web/tests/persistent-workspace-hook.test.cjs apps/web/tests/persistent-experience-ui.test.cjs apps/web/tests/task-resource-picker.test.cjs`, `npm run check`, and `npm run build:web` with Node 24.
