# Redesign Foliocrew public introduction for four agents and geek console aesthetic

Date: 2026-12-08

## Summary

Redesigned the public Foliocrew landing presentation under `apps/web/landing/` to preserve the interactive full-viewport slide-deck format while expanding from two providers (`ChatGPT`, `Muse`) to all four supported providers (`ChatGPT`, `Claude`, `Gemini`, `Muse`), highlighting recent platform capabilities in a cohesive cyber-systems visual style.

## Changes

- **6-Slide Interactive Narrative (`apps/web/landing/index.html`, `apps/web/landing/landing.js`, `apps/web/landing/landing.css`)**:
  - Updated the deck to 6 trilingual (`en`, `zh-Hans`, `zh-Hant`) slides: Overview, Resource vault, Execution routes, Task center, Research reports, and Zero-trust privacy.
  - Added geeky monospace telemetry badges (`4 AGENTS · E2EE`, per-chapter spec chips, keyboard hint pills), subtle drafting-grid atmosphere with animated scan sweep, and dark/light high-contrast themes.
  - Documented new capabilities including local E2EE holdings CSV + live quotes/FX/watchlist/YouTube resources, MCP v4 one-step OAuth, Cloud KMS-sealed BYOK with per-task model selection, built-in free Gemini trial, ChatGPT Free (`$0`) local loop, ChatGPT Work & Claude Routine schedules, executor readiness checks, and Passkey PRF / zero-logging scheduled non-inspection guarantees.
- **4-Agent Isometric 3D Canvas Scene (`apps/web/landing/flow-scene.js`, `apps/web/landing/flow-scene.css`)**:
  - Replaced the two-robot studio scene with an isometric telemetry topology featuring the Cryptographic Vault (Holdings CSV, Watchlist, and YouTube data blades + Passkey/KMS perimeter shield), Protocol Router & Schedule Matrix, four floating faceted Agent Compute Pods (`ChatGPT`, `Claude`, `Gemini`, `Muse`) with embedded vector marks, animated PCB optical bus packets, and a 4-slot Task Console.
- **4-Agent Interactive Research Demo (`apps/web/landing/sample-dialog.js`, `apps/web/landing/sample-dialog.css`)**:
  - Upgraded the interactive Cedar holding review modal to 4 parallel agent lanes with execution route badges, plus live toggles for encrypted holdings, watchlist, YouTube follows, and all 4 agents synchronized with the background 3D scene.
- **Automated Tests (`apps/web/tests/landing-page.test.cjs`)**:
  - Added tests verifying `build-landing.mjs`, CSP/zero-external-asset invariants, trilingual copy completeness across all 6 slides and 4 agents, and `window.FolioFlow` runtime behavior.

## Validation

- Ran `node --test apps/web/tests/landing-page.test.cjs apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/security-headers.test.cjs` locally (17/17 pass).
- Built a static preview with `build-landing.mjs` and verified desktop (`1440x900`, EN / 简体中文 / 繁體中文), 4-agent interactive demo modal, and mobile portrait (`390x844`) layouts in a live browser with zero console or network errors.
- Ran `npm run typecheck:web`, `npm run build:web`, `npm run format:check`, `npm run security:scan`, `npm run test:contracts`, `npm run test:infra`, and `npm run test:ci` locally (pass); full Node 24 `npm run test:web` suite verified on GitHub Actions CI.
