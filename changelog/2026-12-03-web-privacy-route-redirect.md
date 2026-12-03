# Redirect workspace /privacy links to the public privacy policy

Date: 2026-12-03

## Summary

Workspace pages (`/agents` and `/tasks`) link directly to `/privacy`, which previously returned HTTP 404 on the Next.js workspace host while the public trilingual privacy policy lives at `https://foliocrew.app/privacy/`. Adding a route-level redirect in `apps/web/next.config.ts` resolves those links cleanly while preserving query strings such as `?lang=zh`.

## Changes

- Added a non-permanent redirect from `/privacy` to `https://foliocrew.app/privacy/` in `apps/web/next.config.ts`.
- Added unit test coverage for `config.redirects()` in `apps/web/tests/security-headers.test.cjs`.

## Validation

- Ran `npm run format:check:web`, `npm run typecheck:web`, `npm run lint`, `npm run security:scan`, and `node --test apps/web/tests/security-headers.test.cjs`.
