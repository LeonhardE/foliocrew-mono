# Reposition Foliocrew landing page as a general-purpose agent workspace with editorial design

Date: 2026-12-10

## Summary

Replaced the dark neon 6-slide isometric presentation under `apps/web/landing/` with a scrollable editorial paper product introduction so first-time visitors immediately see that Foliocrew connects their own AI agents (`ChatGPT`, `Claude`, `Gemini`, `Muse`) for any recurring or on-demand task, with portfolio/investment analysis presented accurately as an optional built-in toolkit rather than the entire product.

## Changes

- **Scrollable Editorial Architecture (`apps/web/landing/index.html`, `apps/web/landing/landing.css`)**:
  - Replaced the locked full-viewport slide deck, drafting-grid/scanline/glow atmosphere, monospace badge chips, and 3D canvas/modal scene with a warm light-first paper layout (plus restrained dark mode via `prefers-color-scheme: dark`).
  - Removed obsolete cyber-deck assets (`flow-scene.js`, `flow-scene.css`, `sample-dialog.js`, `sample-dialog.css`).
  - Updated `<title>`, hero positioning, workflow steps, 4-provider connection ledger, general-purpose vs. built-in investing comparison, and plain-spoken privacy boundaries while preserving the single `__FOLIOCREW_WORKSPACE_URL__` placeholder and strict CSP/zero-remote-asset hygiene.
- **Interactive Task Workbench & Trilingual Localization (`apps/web/landing/landing.js`)**:
  - Added an inline interactive workbench with 4 scenarios (`ai-brief` default, `decision`, `creators`, and `portfolio`), per-task context controls, per-agent toggles, and staggered run simulation across `en`, `zh-Hans`, and `zh-Hant`.
  - Added automatic `navigator.language` detection when `?lang=` is omitted and synchronized secondary workspace links from `[data-workspace-primary]`.
- **Tests & Documentation (`apps/web/tests/landing-page.test.cjs`, `apps/web/README.md`)**:
  - Updated landing page tests for the scrollable editorial layout, obsolete asset removal, trilingual completeness, browser language auto-detection, workbench scope/agent controls, and `build-landing.mjs` bundle output.

## Validation

- Rewrote `zh-Hans` (Mainland Simplified Chinese) and `zh-Hant` (authentic Taiwan/Hong Kong Traditional Chinese) copy and visually verified rendered headless Chrome screenshots across `en`, `zh-Hans`, and `zh-Hant`, light/dark color schemes, and `390×844` mobile layout.
- Built a static preview bundle via `FOLIOCREW_WORKSPACE_URL=https://workspace.foliocrew.app/market node apps/web/scripts/build-landing.mjs /tmp/foliocrew-landing-preview` and verified bundle invariants.
- Ran `npm run security:scan`, `npm run lint` (`typecheck:web`, `lint:api`, `lint:infra`), `npm run test:contracts`, `node --test apps/web/tests/landing-page.test.cjs` (5/5 pass), `npm run test:infra`, `npm run test:ci`, and `npm run format:check` on the final commit state.
- Full Node 24 `npm run test:web` and `npm run build:web` (local Node is `v20.12.2`) are verified on GitHub Actions CI.
