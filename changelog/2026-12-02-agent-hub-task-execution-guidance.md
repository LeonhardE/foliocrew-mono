# Clarify task input decryption and analysis workflow in agent-hub guidance

Date: 2026-12-02

## Summary

Update `agent_connection` (`hostInstructions`) and `foliocrew.task_due` instructions so personal Agent hosts claim runs promptly, explicitly call `input` for every frozen `publicationId` to decrypt authorized resources locally, complete requested analysis and external research, and submit a real analytical report rather than a receipt-only or metadata-echo stub.

## Changes

- Update `hostInstructions` in `services/agent-hub-service/app/native_credentials.py` to clarify the 2-hour post-begin run window, require explicit `input` calls per `publicationId`, distinguish private keys/credentials from authorized task data, document Markdown subheadings and `citations` within `outputSpec.sections`, forbid receipt-only stubs, and note that client 1.3.3 accepts saved inputs regardless of fetch age.
- Update `DEFINITION["description"]` in `services/agent-hub-service/app/work_events.py` to specify calling `input` for every frozen `publicationId`, completing requested analysis and external research, and submitting a non-stub report.
- Document the end-to-end execution guidance in `services/agent-hub-service/docs/agent-client.md`.
- Add assertions covering the updated guidance in `services/agent-hub-service/tests/test_native_mcp.py` and `services/agent-hub-service/tests/test_work_events.py`.

## Validation

- Ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service agent-hub-service` with Node 24 (`1195` discovered tests verified across 4 shards, `OK`, `skipped=1`).
- Ran `npm run check` from repository root with Node 24 (`exit 0`).
