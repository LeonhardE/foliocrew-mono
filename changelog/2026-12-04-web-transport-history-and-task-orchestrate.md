# Support transport-v1 history decoding and task_orchestrate agent capability in web

Date: 2026-12-04

## Summary

Opt in to `folioview.reference-history.transport.v1` compact registry history responses on User Owner current reads and Hub persistent result detail reads, decode transport histories client-side before verification, and include `task_orchestrate` on `agent_sig` certificates issued during MCP v4 and direct slot activation while keeping `encrypted-schemas.json` aligned with the shared schema producer.

## Changes

- Added `apps/web/lib/reference-history.ts` (`TRANSPORT_HISTORY_FORMAT`, `isTransportHistory`, `validTransportHistory`, `decodeTransportHistory`) to validate and decode `folioview.reference-history.transport.v1` payloads into standard `RegistryBundle[]` entries with strict key, uniqueness, first-use order, and byte-budget enforcement.
- Updated User recovery proxy (`apps/web/lib/server/user-recovery.ts`), Hub owner proxy (`apps/web/lib/server/hub-owner.ts`), and persistent owner response contracts (`apps/web/lib/server/persistent-owner-contracts.ts`) to request and admit `X-FolioView-History-Encoding: folioview.reference-history.transport.v1`.
- Decoded compact `registryHistory` before verification in `apps/web/components/useHoldingsWorkspace.ts` and `apps/web/lib/encrypted-persistent.ts`.
- Issued `["run_request", "result_write", "task_orchestrate"]` for `agent_sig` certificates created via `PersistentOwner.buildSlotActivation` (MCP v4 OAuth and direct provider slot enrollment) in `apps/web/lib/encrypted-persistent.ts`, and accepted `task_orchestrate` on `agent_sig` in `apps/web/lib/encrypted-core.ts` (`CAP.agent_sig` and `validate("KeyCertificatePayload", ...)`) without altering `apps/web/lib/encrypted-schemas.json`.
- Updated web test harnesses for `reference-history.ts` and added unit coverage in `reference-history.test.cjs`, `user-recovery.test.cjs`, `hub-owner.test.cjs`, `encrypted-vault.test.cjs`, and `four-provider-task-center.test.cjs`.

## Validation

- Ran `npm run typecheck:web`, targeted `node --test` suites covering `reference-history`, proxy routes, workspace state, and crypto contracts, plus `npm run lint`, `npm run format:check`, and `npm run security:scan` (with full Node 24 verification completed in CI).
