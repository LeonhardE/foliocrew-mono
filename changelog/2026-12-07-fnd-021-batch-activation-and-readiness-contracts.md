# FND-021 Batch Task Activation & Executor Readiness Contracts

Date: 2026-12-07

## Summary

Adds closed shared schemas, Python/JavaScript validators, and staleness evaluation helpers for batched provider activation-context queries, single-pass multi-executor task activation, and version-bound Owner readiness checklist acknowledgments (`FND-021`).

## Changes

- Added `services/common/folioview_shared/encrypted/batch_activation.json` and `batch_activation.py` defining closed schemas and validators for `folioview.persistent-activation-context-batch.v1`, `folioview.task-center-batch-activation.v1`, and `folioview.executor-readiness.v1` (`authority: "owner_checklist_ack"` strictly isolated from `TaskAuthority` grants).
- Added matching schemas and validators in `packages/encrypted-workspace/schemas.json`, `src/batch-activation.mjs`, `src/core.mjs`, `build.mjs`, `dist/core.d.mts`, and rebuilt `dist/core.mjs` + `integrity.json`.
- Added Python and Node unit tests (`services/common/tests/test_batch_activation_contracts.py` and `packages/encrypted-workspace/tests/batch-activation.test.mjs`).

## Validation

- Ran `npm run build` in `packages/encrypted-workspace`, `npm run test:contracts`, and full `npm run check` from the repository root with all checks passing.
