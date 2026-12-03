# Four-provider orchestration, sealed-key, and local-import shared contracts

Date: 2026-12-03

## Summary

Deliver `FND-020` shared contract foundations for EPIC-012 across `services/common` and
`packages/encrypted-workspace`, enabling unified four-provider slots, optional per-task and
per-run execution route/model attribution, bounded agent orchestration controls, dual-envelope
slot key sealing, and Owner-encrypted ChatGPT Free local report imports while preserving full
backward compatibility with existing `v1`/`v2`/`v3` records.

## Changes

- Expanded the provider enum from `muse` and `chatgpt` to `muse`, `chatgpt`, `claude`, and
  `gemini` across `provider_connections.{py,json}`, `task_center.json`, and
  `packages/encrypted-workspace/schemas.json` while keeping `provider_slot_id` digests unchanged
  for existing `muse` and `chatgpt` slots.
- Added optional bounded `executionRoute` (`mcp`, `api_key`, `platform_trial`) and `modelId`
  fields to `CenterAssignmentTarget`, `CenterAssignment`, `CenterIntentTarget`, and
  `CenterRunBinding` in `task_center.{py,json}`, including per-manual-run override validation
  and full compatibility for legacy records omitting those fields.
- Added the bounded `task_orchestrate` capability for `agent_sig` certificates in `authority.py`
  and `packages/encrypted-workspace`, plus `CenterAgentOrchestrationControl`,
  `verify_agent_orchestration_control`, and `missing_orchestration_consents` in `task_center.{py,json}`
  enforcing active Owner `ResourceConsent` and blocking `purge`, holdings mutation, and lease
  extension.
- Added `sealed_agent_keys.{py,json}` and `packages/encrypted-workspace/src/slot-envelopes.mjs`
  implementing interoperable `HKDF-SHA256 + AES-256-GCM` helpers for
  `folioview.token-sealed-agent-keys.v1` and `folioview.server-sealed-agent-keys.v1`.
- Added `local_report_import.{py,json}` and `packages/encrypted-workspace/src/local-report-import.mjs`
  for Owner-encrypted `chatgpt` / `manual_local_import` report archiving (`device_enc` +
  `recovery_enc` only).
- Rebuilt `packages/encrypted-workspace` and `packages/encrypted-workspace/valuation` bundles and
  integrity manifests, and added Python, Node, and bidirectional Python/Node interop tests.

## Validation

- Ran `npm run check` (`security:scan`, `lint`, `test:contracts`, `test:web`, `test:api`,
  `test:infra`, `test:ci`, and `format:check`).
