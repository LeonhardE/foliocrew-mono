# Changelog: Add Four-Provider Onboarding, Single-Hop `/oauth/v4`, Optional BYOK, and Gemini Trial Quota UI (`WEB-048`)

## Summary

- **Four-Provider Proxy & Closed Transport (`apps/web/app/api/private/agent-hub/[...path]/route.ts`, `persistent-owner-routes.ts`, `task-center-owner.ts`, `persistent-owner-contracts.ts`, `hub-owner.ts`, `AuthProvider.tsx`)**:
  - Expanded closed owner route allowlists and DTO/request/response validation from `["muse", "chatgpt"]` to all four providers (`["muse", "chatgpt", "claude", "gemini"]`) plus `DELETE` proxy support.
  - Added support for `?version=2` capability/summary/display queries and the new `/direct-enroll`, `/byok*`, `/route-preference`, `/server-sealed-keys`, `/claude/routine-trigger`, and `/gemini/trial-quota` routes.
  - Added `requestMcpV4Authorization` on `AuthProvider` using `credentials: "include"` against the configured Hub origin so the single-hop `/oauth/v4` flow cookie crosses safely.
- **V2 Summary, Worker Direct-Enroll & `/oauth/v4` Flow (`connection-summary.ts`, `provider-groups.ts`, `mcp-v4-handoff.ts`, `encrypted-persistent.ts`, `persistent-experience-controller.ts`, `usePersistentWorkspace.ts`)**:
  - Updated `connectionSummary`, `providerGroups`, and `usePersistentWorkspace` to consume `?version=2` four-provider projections (`dispatchMode`, `autoWakeStatus`, `preferredRoute`, `availableModels`, `tracks`, `apiKey`, `routineTrigger`, `geminiTrial`) while retaining v1 backward compatibility.
  - Added `directProviderSlotEnrollment` (without `serverSealedAgentKeys` by default) and single-hop `mcpV4Authorization` (`tokenSealedAgentKeys` + optional holdings consent) in the owner Worker (`PersistentOwner`) and `useHoldingsWorkspace`.
  - Added `sessionStorage` persistence for pending `?mcpV4Request=...` authorizations across Passkey vault unlock.
- **UI, Trilingual Privacy Policy & Localization (`PersistentAgentsPanel.tsx`, `AgentsPanel.module.css`, `landing/privacy/index.html`, `landing/privacy/privacy.js`, `messages/{en,zh,zh-Hant}.json`)**:
  - Replaced the greyed-out `Not supported yet` placeholders with the unified 4-provider grid (`Muse`, `ChatGPT`, `Claude`, `Gemini`).
  - Added the single-screen `/oauth/v4` consent card, optional per-provider BYOK drawer (with KMS encryption notice, separate-billing disclaimer, model availability badges, wallet-safe `mcp` default route selector, and Gemini 3-point Free Tier disclosure), Claude inline `curl` Routine Trigger setup & fallback banners, and Gemini 1-click trial + monthly quota counter (explicitly zeroed when globally exhausted).
  - Updated the public `/privacy` policy page with an EN / 简体中文 / 繁體中文 switcher using an external CSP-safe script.

## Verification

- Verified `npm run typecheck:web` passes with zero errors.
- Ran `node --test` on `apps/web/tests/four-provider-agents-ui.test.cjs` alongside the owner proxy, hook, controller, provider-groups, summary boundary, security headers, and AuthProvider suites.
- Verified `npm run format:check`, `npm run lint`, and `npm run security:scan`.
