# 2026-12-14 — agent-hub clean provider disconnect and complete task erasure

## Summary

Fixed backend disconnect and permanent task erasure gaps (`HUB-048`) so an existing account can revoke all agent tracks and permanently purge every task cleanly:

- Expanded `NativeConnectionOwnerService.native_disconnect` to accept `mcp_v4` and `direct_slot` connections in addition to `persistent_runtime`, clearing matching active `hub_provider_slots.currentCredential` references, deleting bound `hub_provider_sealed_keys`, clearing `mcp`/`platform_trial` route preferences, deleting Claude routine webhooks, and pruning scheduled `hub_work_dispatch` jobs.
- Added `prune_revoked_connection_ids` across OAuth, Native, MCP v4, and direct-slot enrollment creation paths so repeated disconnect/reconnect cycles beyond `MAX_CONNECTIONS` (32) evict the oldest non-pinned revoked entries without returning `version_conflict`.
- Updated `ByokCredentialService.delete_key` to auto-revoke a standalone `direct_slot` lacking MCP token keys (unless Gemini keeps `platform_trial` selected), and gated `_v2_provider_extras`, `resolve_execution_route`, and `reconcile_provider_schedules` on active connection status.
- Updated `task_erasure` and `TaskLifecycleService` to physically delete `hub_byok_results` + content + operations, `hub_local_report_imports` + content + operations, `hub_agent_orchestrated_tasks` records/index entries, and `hub_mcp_v4_orchestration_limits`, return `orchestratedTask` payloads in `/trash/query`, support multi-item bounded trash pagination, and coalesce consecutive empty table scans in `maintain_task`.

## Verification

- Added unit coverage in `services/agent-hub-service/tests/test_clean_reset_and_task_erasure.py` and verified all checks via `npm run check`.
