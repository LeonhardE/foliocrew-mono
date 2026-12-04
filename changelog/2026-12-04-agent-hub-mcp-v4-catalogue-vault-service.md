# Wire VaultService into MCP v4 default catalogue

Date: 2026-12-04

## Summary

Fixed an `AttributeError` in `McpV4Service._catalogue()` where passing `None` instead of a
`VaultService` instance caused `begin_task_run`, `read_task_inputs`, and `submit_task_report`
to fail with `authorization_unavailable` in production when no custom `catalogue_factory` was
supplied.

## Changes

- Updated `McpV4Service._catalogue()` in `services/agent-hub-service/app/mcp_v4_orchestration.py`
  to construct `CatalogueService(VaultService(self.store, clock=self.clock), get_sources(), user_vaults=self.user_vaults)`.
- Added `test_default_catalogue_wires_vault_service_and_runs_execution_loop` in
  `services/agent-hub-service/tests/test_mcp_v4_server.py` covering `McpV4Service(oauth)`
  without `catalogue_factory`.

## Validation

- Ran `agent-hub-service` Python tests, Ruff lint/format checks, Prettier check, and security scan.
