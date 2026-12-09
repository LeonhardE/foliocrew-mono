# Prevent landing scene animation freeze on initial display transition

Date: 2026-12-08

## Summary

Fixes an intermittent race condition on `https://foliocrew.app/` where the 4-agent 3D Canvas scene froze on initial load while slide chapters kept advancing.

## Root Cause & Changes

- Because `flow-scene.js` executes before `landing.js` adds `.js` to `<html>`, `#flow-stage` initially renders inside `.scene-field { display: none }` (`0 × 0`). When `IntersectionObserver` batched `[false, true]` or reported an initial `false` entry and `resize()` only invoked `render()`, `visible` remained `false` permanently.
- **`apps/web/landing/flow-scene.js`**:
  - Added `isStageVisible()` viewport rect check so `animate()` and `resize()` self-heal `visible` whenever `#flow-stage` has non-zero geometry inside the viewport, and `resize()` starts `animate()` when expanding from `0 × 0`.
  - Updated `IntersectionObserver` to read the latest entry (`entries[entries.length - 1]`) combined with `isStageVisible()`, and wired `pageshow` to `animate()`.
- **`apps/web/landing/index.html`**:
  - Bumped `flow-scene.js` query parameter to `?v=11`.
- **`apps/web/tests/landing-page.test.cjs`**:
  - Added a regression test covering `0 × 0 -> visible` transition, batched `[false, true]`, stale `[false]`, and off-screen pause behavior.

## Validation

- Ran `node --test apps/web/tests/landing-page.test.cjs apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/security-headers.test.cjs`, `npm run typecheck:web`, `npm run format:check:web`, and `npm run security:scan`.
- Full Node 24 `Web client` suite verified on GitHub Actions CI before deploying live to `https://foliocrew.app/`.
