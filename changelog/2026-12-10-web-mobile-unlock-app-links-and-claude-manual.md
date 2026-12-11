# Persist mobile Passkey unlock across reloads, open native mobile apps, and streamline manual Claude UX

Date: 2026-12-10

## Summary

Resolved mobile browser unlock loss across page reloads, enabled Universal/App Link native app opening on mobile, updated Claude connector onboarding instructions to match the current UI, and cleaned up manual-mode checklist items while surfacing platform-initiated cloud wake-up for Claude.

## Changes

- **Mobile Passkey unlock persistence (`apps/web/lib/encrypted-storage.ts`, `apps/web/lib/encrypted-vault.ts`)**:
  - Added a single-slot 2-split ephemeral unlock session cache (`SESSION_STORAGE_KEY` ciphertext in `window.sessionStorage` + non-extractable WebCrypto `CryptoKey` under fixed key `"active"` in IndexedDB `folioview.unlock-session.v1`) with 2-hour sliding idle expiration and 8-hour hard maximum lifetime.
  - Automatically sweeps orphaned IndexedDB keys when `sessionStorage` is cleared on tab close, and clears both stores immediately on explicit lock, sign-out, account/archive mismatch, or TTL expiration.
  - Added `BroadcastChannel` unlock/lock synchronization when `SharedWorker` is unavailable (Android Chrome), restored killed `SharedWorker` state after single-tab reloads on iOS WebKit, and surfaced active session cache checks in `watchUnlock` so cross-route refreshes (e.g., `/market`) retain unlock status immediately.
- **Mobile native App deep links (`apps/web/lib/provider-links.ts`, `apps/web/components/PersistentAgentsPanel.tsx`, `apps/web/components/TaskCenterPanel.tsx`)**:
  - Added `isMobileClient`, `providerOutboundUrl`, and `providerLinkTargetProps` so mobile browsers open provider links in the same tab (allowing iOS Universal Links and Android App Links to launch installed ChatGPT / Claude / Muse native apps instead of forcing a web tab), while preserving `target="_blank"` on desktop.
  - Added a direct `"Open {provider}"` link inside the Task Center pickup-phrase prompt while waiting on a conversational-pickup run.
- **Legacy non-`/mcp/v4` connection readiness guard (`apps/web/lib/provider-groups.ts`, `apps/web/lib/task-execution-helpers.ts`, `apps/web/components/PersistentAgentsPanel.tsx`, `apps/web/components/TaskCenterPanel.tsx`, `apps/web/messages/{en,zh,zh-Hant}.json`)**:
  - Added `isLegacyMcpConnection` (`tracks.mcp && !tracks.hasTokenSealedKeys`) and `upgrade_mcp_v4` readiness action so older connections relying on ephemeral agent container directories cannot falsely display green "Ready" status, and surface clear one-step `/mcp/v4` upgrade guidance (plus new-chat Work subscription renewal notice).
- **Claude onboarding, scheduled Option 2 prompt & manual-mode task UX (`apps/web/lib/task-execution-helpers.ts`, `apps/web/components/TaskCenterPanel.tsx`, `apps/web/components/TaskCenterPanel.module.css`, `apps/web/messages/{en,zh,zh-Hant}.json`)**:
  - Updated `agentAccess.claudeConnectHelp` across `en` / `zh` / `zh-Hant` to direct users to the chat composer's left `"+" → Connectors` menu (with a mobile web-sync note).
  - Updated `computeExecutorReadiness` and `isClaudeRoutineActive` so manual (`scheduled === false`) conversational-pickup tasks no longer surface scheduled-only warning blockers, `"queueTestRunAndCopy"`, or `"verifyAndMarkReady"`, while keeping genuine consent/credential blockers enforced.
  - Clarified in Claude scheduled Option 2 that Claude Free does not support native scheduled tasks (manual chat pickup only), and added a copyable Claude recurring schedule prompt for Pro / Max users who prefer native Claude scheduling without configuring an API Trigger `curl`.
  - Renamed Claude Routine copy to clarify it powers both platform-initiated manual runs and scheduled runs, and surfaced a collapsible `"Want to start Claude directly from Foliocrew"` Routine setup drawer on manual Claude MCP task overviews.
- **Tests**:
  - Added `apps/web/tests/encrypted-unlock-cache.test.cjs` and extended `four-provider-agents-ui.test.cjs`, `task-readiness-checklist.test.cjs`, and `four-provider-task-center.test.cjs`.

## Validation

- Ran `npm run security:scan`, `npm run typecheck:web`, `npm run lint:api`, `npm run lint:infra`, `npm run test:contracts`, `npm run test:api`, `npm run test:infra`, `npm run test:ci`, `npm run build:web`, `npm run format:check`, and web unit test suites + trilingual i18n key parity checks.
