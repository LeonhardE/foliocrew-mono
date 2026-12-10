# Refine landing header language picker spacing and remove duplicate workspace CTA

Date: 2026-12-10

## Summary

Gave the landing header language selector balanced right-side breathing room using a custom CSS chevron, and removed the redundant header `Open workspace` button since the hero and closing sections already present primary workspace CTAs.

## Changes

- **Header Cleanup (`apps/web/landing/index.html`, `apps/web/landing/landing.css`, `apps/web/landing/landing.js`)**:
  - Removed `.header-cta` from the header and cleaned up unused `openWorkspace` translation strings and `.header-cta` styles.
  - Replaced the native browser select arrow with `appearance: none`, `padding: 0 32px 0 12px`, and a pure-CSS `.language-picker::after` downward chevron inset `12px` from the right border in both light and dark modes.
  - Bumped landing cache-bust query strings to `?v=15`.
- **Tests (`apps/web/tests/landing-page.test.cjs`)**:
  - Updated asset version assertions to `?v=15` and verified the duplicate `.header-cta` button stays removed.

## Validation

- Ran `npm run format:web`, `node --test apps/web/tests/landing-page.test.cjs`, `npm run lint`, `npm run format:check`, and `npm run security:scan`.
- Inspected headless Chrome dark-mode and light-mode screenshots of the updated header before release.
