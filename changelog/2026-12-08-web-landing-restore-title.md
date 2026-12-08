# Restore original Foliocrew title and category copy on landing page

Date: 2026-12-08

## Summary

Restores the original `<title>` and `category` copy (`Agent hub for investment research`, `投资研究 Agent 平台`, `投資研究 Agent 平台`) on the public landing page without mentioning `4 providers` / `4 大模型` in the page title bar.

## Changes

- Updated `apps/web/landing/index.html` `<title>`, `data-text="category"`, and `landing.js?v=11` cache-bust query.
- Updated `dictionaries["zh-Hans"].category` and `dictionaries["zh-Hant"].category` in `apps/web/landing/landing.js`.
- Added title assertions to `apps/web/tests/landing-page.test.cjs`.

## Validation

- Ran `node --test apps/web/tests/landing-page.test.cjs apps/web/tests/four-provider-agents-ui.test.cjs apps/web/tests/security-headers.test.cjs`, `npm run typecheck:web`, `npm run format:check:web`, and `npm run security:scan`.
- Full Node 24 `Web client` suite verified on GitHub Actions CI before deploying live to `https://foliocrew.app/`.
