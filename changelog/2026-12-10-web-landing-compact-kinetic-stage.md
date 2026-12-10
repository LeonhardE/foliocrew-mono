# Tighten landing page copy and add calm 2.5D studio flow animation

Date: 2026-12-10

## Summary

Trimmed verbose prose across `apps/web/landing/` so visitors grasp Foliocrew at a glance, and paired the split hero showcase with a lightweight matte 2.5D studio Canvas animation (`flow-stage.js`) that visualizes task dispatch, per-task vault authorization, and signed agent reports without bringing back dark cyber-neon HUD tropes.

## Changes

- **Compact Split-Hero & Showcase (`apps/web/landing/index.html`, `apps/web/landing/landing.css`)**:
  - Replaced long multi-sentence paragraphs and redundant summary blocks with a concise 4-band layout roughly half the previous scroll height.
  - Placed the interactive showcase directly beside the hero pitch on desktop (`1440×900`), combining scenario tabs, 1-line task prompt, live 2.5D stage (`#flow-stage`), Replay/Pause controls, agent & context toggles, and concise 2×2 signed outputs.
- **2.5D Studio Animation (`apps/web/landing/flow-stage.js`)**:
  - Built a dependency-free Canvas 2D 2.5D isometric diagram matching the warm archival paper light palette and matte charcoal dark mode (`prefers-color-scheme`), with sealed vs. open per-task vault states, geometric provider emblems, curved dispatch tracks, and signed report delivery.
  - Added full lifecycle visibility handling (`ResizeObserver`, `IntersectionObserver`, `visibilitychange`, `pageshow`, `prefers-reduced-motion`) and `window.FolioStage` synchronization.
- **Concise Trilingual Copy & Tests (`apps/web/landing/landing.js`, `apps/web/tests/landing-page.test.cjs`)**:
  - Condensed `en`, `zh-Hans`, and authentic Taiwan/HK `zh-Hant` copy while preserving general-purpose positioning and clear optional investing boundaries.
  - Updated landing page tests to validate `flow-stage.js` + `landing.js` synchronization, strict CSP/zero-remote-URL hygiene, and `build-landing.mjs` bundle output.

## Validation

- Ran `npm run format:web`, `npm run format:check:web`, `npm run typecheck:web`, `node --test apps/web/tests/landing-page.test.cjs`, and `npm run security:scan`.
- Built static bundle via `apps/web/scripts/build-landing.mjs` and inspected headless Chrome 2x screenshots across `en`, `zh-Hans`, `zh-Hant`, light/dark color schemes, full-page height, and `390×844` mobile layout.
