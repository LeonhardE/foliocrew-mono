# Polish Agent Management status badges, track pills, Gemini state, and ChatGPT background drawer

Date: 2026-12-06

## Summary

Refine the `/agents` provider cards in `PersistentAgentsPanel` so connection states use clear semantic colors (green for connected, amber/yellow for unconfigured/expiring/waiting states, red for broken/reauth/error states), redundant track pills are removed, Gemini without a personal API key no longer falsely displays as connected, and ChatGPT background auto-run setup matches Claude's inline collapsible drawer without requiring a modal dialog.

## Changes

- Added `--warning` theme tokens (`#e8b34a` dark, `#9c6100` light) in [globals.css](../apps/web/app/globals.css) and tone-driven `.stateBadge[data-tone]` + `.drawerPrompt` styles in [AgentsPanel.module.css](../apps/web/components/AgentsPanel.module.css).
- Updated [PersistentAgentsPanel.tsx](../apps/web/components/PersistentAgentsPanel.tsx):
  - Added `stateBadgeTone()` mapping connection badge keys to `connected`, `warning`, `danger`, or `neutral`.
  - Removed the redundant `trackMcp` and `trackPlatformTrial` pills while preserving `trackApiKey` when a personal API key is configured.
  - Kept Gemini's status at `notConnected` (amber) whenever no personal API key is configured, while retaining its free trial quota card and `Revoke access` action.
  - Replaced ChatGPT's inline `workStatus` / `workSetup` modal trigger and `ReportDialog` `subscriptionHelp` branch with a collapsible `<details>` drawer (`chatgptWorkSummary`) showing the subscription status, inline read-only prompt `<textarea>`, copy action, and `Open ChatGPT` link.
- Updated `agentAccess` keys in [en.json](../apps/web/messages/en.json), [zh.json](../apps/web/messages/zh.json), and [zh-Hant.json](../apps/web/messages/zh-Hant.json) (added `chatgptWorkSummary`, removed unused `trackMcp`, `trackPlatformTrial`, and `workSetup` under `agentAccess`).
- Added unit tests for badge tones, pill removal, Gemini trial-only status, and the ChatGPT inline background drawer in [four-provider-agents-ui.test.cjs](../apps/web/tests/four-provider-agents-ui.test.cjs).

## Validation

- Formatted with Prettier and ran `node --test apps/web/tests/four-provider-agents-ui.test.cjs`, trilingual catalog parity verification, `npm run typecheck:web`, `npm run format:check:web`, `npm run build:web`, and `npm run security:scan`.
