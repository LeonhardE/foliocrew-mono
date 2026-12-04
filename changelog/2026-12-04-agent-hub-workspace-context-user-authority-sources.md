# Support transferred User-authority sources in get_workspace_context

Date: 2026-12-04

## Summary

Normalize both legacy `hub_vaults` source entries and transferred User-authority source entries in `McpV4Service.get_workspace_context` so transferred vaults do not fail with `KeyError: 'resourceRef'` (`authorization_unavailable`).

## Changes

- Added `_workspace_resources` in [mcp_v4_orchestration.py](../services/agent-hub-service/app/mcp_v4_orchestration.py) to read active `{"state": "active", "binding": {"ref", "sourceEpoch"}}` entries alongside legacy `{"resourceRef", "sourceEpoch"}` entries while skipping inactive entries.
- Updated `McpV4Service.get_workspace_context` in [mcp_v4_orchestration.py](../services/agent-hub-service/app/mcp_v4_orchestration.py) to return `_workspace_resources(vault_row)`.
- Added `test_workspace_resources_and_transferred_user_authority_context` in [test_mcp_v4_server.py](../services/agent-hub-service/tests/test_mcp_v4_server.py).

## Validation

- Ran `test_mcp_v4_server.py`, `services/agent-hub-service` service test suite, `npm run lint`, `npm run format:check`, and `npm run security:scan`.
