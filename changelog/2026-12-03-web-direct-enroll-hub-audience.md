# Use hub origin audience for direct provider enrollment

Date: 2026-12-03

## Summary

Direct provider enrollment (`POST /api/v3/provider-connections/{vault}/{provider}/direct-enroll`, including `"Start free Gemini trial"`) validates credential approval `audience` against `ProviderConnectionService`'s configured OAuth `issuer` (`hubOrigin`). When `brandOrigin` (`https://mcp.foliocrew.app`) was configured alongside `hubOrigin`, `PersistentExperienceController.directEnrollProvider` previously preferred `brandOrigin`, causing HTTP `422` (`recipient_binding_mismatch`). Switching the precedence to `this.currentHubOrigin() || this.currentBrandOrigin()` aligns `directEnrollProvider` with `credentialOrigin()` and backend verification.

## Changes

- Updated `PersistentExperienceController.directEnrollProvider` in `apps/web/lib/persistent-experience-controller.ts` to prefer `this.currentHubOrigin()` before falling back to `this.currentBrandOrigin()`.
- Updated `apps/web/tests/four-provider-agents-ui.test.cjs` so the direct-enroll regression test exercises distinct `hubOrigin` and `brandOrigin` values and asserts `args.hubOrigin` matches `hubOrigin`.

## Validation

- Ran `node --test apps/web/tests/four-provider-agents-ui.test.cjs`, `npm run security:scan`, `npm run lint`, `npm run test:contracts`, and `npm run format:check` (full `test:web` suite runs on Node >= 24.12.0 in CI).
