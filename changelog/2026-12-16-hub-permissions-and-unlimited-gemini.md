# Enforce Agent Hub owner permissions and unlimited Gemini quota isolation

Date: 2026-12-16

## Summary

Enforced fine-grained `{action}:{resource}:{owner}` permissions across all Agent Hub owner endpoints and implemented pool-isolated `unlimited:gemini_quota:*` exemptions for internal Vertex AI Gemini runs.

## Changes

- Added `services/agent-hub-service/app/permissions.py` with fail-closed `PermissionQueryClient` integration against `HUB_USER_ORIGIN`, explicit `require_hub_permission` FastAPI dependencies (`VaultReadOwner`, `VaultWriteOwner`, `TasksReadOwner`, `TasksWriteOwner`, `AgentsReadOwner`, `AgentsWriteOwner`), and bounded-TTL `has_owner_unlimited_gemini_quota` resolution (cleared in FastAPI lifespan shutdown).
- Rebound all owner-authenticated routes across `/api/v2/*`, `/api/v3/*`, and `/api/v4/*` to explicit `read` or `write` dependencies on `vault`, `tasks`, and `agents`, preserving `read` (satisfied by `write`) on read-only `POST .../query` endpoints.
- Updated `gemini_trial_executor.py`, `byok_executor.py`, `provider_connections.py`, `provider_dispatch.py`, and `mcp_v4_orchestration.py` to emit `quota_status.unlimited`, exempt `unlimited:gemini_quota:*` holders from per-user and global caps, isolate unlimited runs into `unlimitedGlobalUsed` / `unlimitedUserUsed` audit counters without consuming the regular `60`/month shared pool, preserve audit fields on regular writes, and refund symmetrically on execution failure.
- Added comprehensive route audit, fail-closed, cross-resource isolation, and unlimited Gemini tests in `services/agent-hub-service/tests/test_hub_permissions_and_unlimited_gemini.py`.

## Validation

- Ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service agent-hub-service` and `npm run check`.
