# Compare MCP v4 pending vaultId against active vault ID

Date: 2026-12-04

## Summary

Live VAL-019 testing on `claude.ai` showed that `POST /api/v4/mcp-authorizations/{requestId}/pending` succeeded with HTTP `200`, but the single-hop consent dialog never appeared because `usePersistentWorkspace.ts` compared `pending.vaultId` (raw vault identifier) against composite cache `scope` (`${owner}:${vaultId}:${vaultGeneration}`), always throwing `vault_mismatch`, clearing `sessionStorage`, and hiding `mcpV4Error` whenever `mcpV4Pending` was `null`.

## Changes

- Updated `apps/web/components/usePersistentWorkspace.ts`:
  - Derived `vaultId = workspace.vault?.vaultId ?? null` and compared `pending.vaultId` against `live.current.workspace.vault?.vaultId ?? null`.
  - Extracted stable `{ agentHubConfigured, requestMcpV4Authorization }` from `auth` and cleared `mcpV4FetchedRef.current` in effect cleanup when aborted before settling.
- Updated `apps/web/components/PersistentAgentsPanel.tsx`:
  - Rendered an alert notice with dismiss action when `model.mcpV4Error` is set while `!model.mcpV4Pending && !model.mcpV4Busy`.
- Added unit tests in `apps/web/tests/persistent-workspace-hook.test.cjs` and `apps/web/tests/four-provider-agents-ui.test.cjs`.

## Validation

- Ran `node --test apps/web/tests/persistent-workspace-hook.test.cjs apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/agent-link.test.cjs`.
- Ran `npm run format:check`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan`.
