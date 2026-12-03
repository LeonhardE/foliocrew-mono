# Four-provider BYOK KMS vault, live model discovery, and Gemini 3/60 trial executor (`HUB-045`)

Date: 2026-12-03

## Summary

Implements EPIC-012 / `HUB-045` in `services/agent-hub-service/`: a write-only four-provider (`gemini`, `claude`, `chatgpt`, `muse`) personal API Key KMS envelope vault with SSRF host pinning, live official `/models` discovery with Gemini Paid-Tier probing, strictly separated stateless live-decrypted manual vs. on-demand scheduled BYOK executors, and the atomic `3/user` + `60/global` Vertex AI Gemini platform trial kill-switch.

## Changes

- **Cloud KMS BYOK Vault & SSRF Pinning (`app/byok_credentials.py`, `app/store.py`, `app/errors.py`, `app/api.py`)**
  - Sealed personal API Keys with per-record 256-bit DEKs wrapped via GCP Cloud KMS (`HUB_BYOK_KMS_KEY_NAME`) + `AES-256-GCM` bound to `(ownerSubject, vaultId, provider, slotId, keyVersion)` (with local-only AES-GCM fallback for unit tests and mandatory KMS enforcement in production).
  - Kept `GET` and `/summary?version=2` write-only (masked `keyHint`, `fingerprint`, `encryptionScheme`, `availableModels`, `defaultModelId`), unsealing keys solely in ephemeral request RAM and wiping key buffers on exit.
  - Strictly pinned outbound requests to `generativelanguage.googleapis.com`, `api.anthropic.com`, `api.openai.com`, and `api.meta.ai` with DNS global-IP verification and zero redirects; rejected unknown hosts or caller `baseUrl` fields.
  - Added automatic physical erasure of `serverSealedAgentKeys` + `kmsWrappedServerKey` on key deletion or when no active scheduled `api_key`/trial task remains (`reconcile_server_sealed_keys`), keeping `/mcp/v4` `tokenSealedAgentKeys` intact.
  - Added closed wire error codes (`gemini_trial_exhausted`, `paid_tier_required`, `api_key_invalid`, `rate_limited`) in `HubErrors` / `_invoke`.
- **Live `/models` Discovery & Gemini Trial (`app/byok_credentials.py`, `app/gemini_trial_executor.py`, `app/provider_connections.py`)**
  - Added official `/models` parsers prioritizing current flagship & efficient models dynamically and probing Gemini frontier access (`available` vs. `paid_tier_required`).
  - Added `hub_gemini_trial_usage/{yyyy_mm}` atomic transaction enforcing per-user (`3`) and global (`60`) monthly caps so global exhaustion immediately zeroes every user's remaining trial quota in `/summary?version=2` and `/gemini/trial-quota`, executing on regional Vertex AI (`gemini-4-hydrogen`).
- **BYOK Manual & Scheduled Executors & Routes (`app/byok_executor.py`, `app/byok_routes.py`, `app/task_center_results.py`, `app/main.py`)**
  - Separated stateless live-decrypted manual runs (`POST /api/v3/task-center/{vault}/tasks/{task}/byok-run`, zero persistent `serverSealedAgentKeys`) from on-demand scheduled execution (`serverSealedAgentKeys` + KMS-wrapped DEK), honoring `manual -> assignment -> defaultModelId`, trilingual (`zh` / `zh-Hant` / `en`) output directives, and unified `results/query` projection.

## Validation

- Added `tests/test_byok_credentials.py`, `tests/test_byok_and_gemini_trial_executors.py`, and updated `tests/test_service_boundary.py`.
- Ran `npm run format:api`, `npm run lint`, `npm run format:check`, `npm run security:scan`, `npm run test:ci`, `npm run test:infra`, and the pure-Python `agent-hub-service` test suite.
