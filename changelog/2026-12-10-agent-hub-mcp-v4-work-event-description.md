# Return MCP v4 Work event description on /mcp/v4

Date: 2026-12-10

## Summary

Updated ChatGPT Work `events/list` on `/mcp/v4` to return an MCP v4 event description referencing `begin_task_run`, `read_task_inputs`, and `submit_task_report` instead of legacy `/mcp/v3` private client operations.

## Changes

- Added `DEFINITION_V4` in `services/agent-hub-service/app/work_events.py` and parameterized `WorkEvents` and `sdk_extension` with an optional `definition` argument while preserving `DEFINITION` for `/mcp/v3`.
- Updated `services/agent-hub-service/app/mcp_v4_server.py` to pass `definition=work_events.DEFINITION_V4` when mounting `work_events.sdk_extension`.
- Updated `McpV4WorkEventsTests.test_mcp_v4_exposes_chatgpt_work_events_when_configured` in `services/agent-hub-service/tests/test_provider_dispatch.py` to assert the v4 event description and absence of legacy v3 tool names.

## Validation

- Ran `npm run check` from repository root.
