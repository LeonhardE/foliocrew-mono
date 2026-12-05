# Accept Claude routine-trigger delete and numeric BYOK keyVersion responses in BFF

Date: 2026-12-04

## Summary

Fix two response-validation mismatches in the Hub BFF (`apps/web/lib/server/task-center-owner.ts`) so deleting a Claude Pro/Max Routine trigger (`DELETE /api/v3/provider-connections/{vault}/claude/routine-trigger`) and reading/updating BYOK key status (`GET/PUT/DELETE /api/v3/provider-connections/{vault}/{provider}/byok`) do not fail closed with HTTP 503.

## Changes

- Added `routineTriggerDeleteResponse` to `apps/web/lib/server/task-center-owner.ts` matching the 5-field response returned by `ClaudeRoutineTriggerService.delete_trigger` (`contractVersion`, `provider: "claude"`, `configured: false`, `autoWakeStatus: null`, `deleted: true`) only on the `/claude/routine-trigger` endpoint, while keeping full 10-field `routineTriggerResponse` strictness on slot/summary payloads.
- Updated `byokStatusResponse` in `apps/web/lib/server/task-center-owner.ts` to accept integer `keyVersion >= 0` (matching `ByokCredentialService._public_view`) in addition to nullable strings.
- Added contract validation tests in `apps/web/tests/four-provider-agents-ui.test.cjs` covering `/claude/routine-trigger` delete acceptance and tamper rejection, `/byok` integer `keyVersion` (`0` and `2`), and `/server-sealed-keys` responses.

## Validation

- Ran `npm run check` from the repository root (`apps/web` tests, typecheck, and repository checks pass).
