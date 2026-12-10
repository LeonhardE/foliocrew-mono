# Refine landing page copy hierarchy, high-level provider strip, Muse BYOK, and privacy titles

Date: 2026-12-10

## Summary

Refined the Foliocrew public landing page (`apps/web/landing/`) to keep the product overview clear and high-level across English, Simplified Chinese (`zh-Hans`), and Traditional Chinese (`zh-Hant`), align section heading/subtitle hierarchy, reflect Muse BYOK support accurately, and standardize the four privacy card titles.

## Changes

- **Section Heading Hierarchy (`apps/web/landing/index.html`, `apps/web/landing/landing.css`, `apps/web/landing/landing.js`)**:
  - Swapped the small kicker and main `<h2>` across `#how-it-works`, `#connect`, and `#privacy` so the concise section titles (`Three steps` / `三步上手`, `Supported agents` / `支持接入` / `支援接入`, `Privacy & boundaries` / `隐私与边界` / `隱私與邊界`) lead as `<h2>`, with explanatory taglines placed directly below in `<p class="section-sub">`.
- **High-Level Provider Strip & Muse BYOK (`apps/web/landing/index.html`, `apps/web/landing/landing.css`, `apps/web/landing/landing.js`)**:
  - Simplified the `#connect` `.agents-grid` cards to display only each provider's indicator dot and name (`ChatGPT`, `Claude`, `Gemini`, `Muse`), removing low-level connection notes and route annotations below.
  - Updated interactive showcase route badges so Muse displays `BYOK` (`自带 Key` / `自備 Key`) in multi-agent scenarios alongside other providers, and removed low-level implementation jargon from step and use-case copy.
  - Bumped landing asset cache-busting query strings to `?v=16`.
- **Privacy Card Titles & Tests (`apps/web/landing/landing.js`, `apps/web/tests/landing-page.test.cjs`)**:
  - Updated the four `#privacy` card titles to `本地加密` / `限制权限` / `密钥封存` / `外部边界` (and matching `zh-Hant` / `en` equivalents).
  - Updated `apps/web/tests/landing-page.test.cjs` to assert `?v=16`, removal of `.section-kicker` / `.agent-routes` / `.agent-desc`, exact `zh-Hans` privacy card and section titles, and Muse BYOK route output.

## Validation

- Ran `npm run format:web`, `node --test apps/web/tests/landing-page.test.cjs`, `npm run lint`, `npm run format:check`, and `npm run security:scan`.
- Inspected headless Chrome desktop (`zh-Hans` dark/light, `zh-Hant` dark) and mobile (`zh-Hans` dark) full-page screenshots before shipping.
