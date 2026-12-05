# Avoid uncommitted transaction reads in scheduled BYOK/trial result commit

Date: 2026-12-04

## Summary

Fixed a Firestore transaction failure in `ByokExecutor.execute_scheduled` when committing encrypted reports for scheduled or agent-triggered tasks with bound resources. Under Firestore's buffered write semantics, calling `observe_center_result` after `unit.put(p_path, ...)` attempted to `unit.get(p_path)` before flush, always reading `None`, raising `StoreUnavailable`, refunding Gemini trial quota, and stalling delivery on retries.

## Changes

- Updated `observe_manual_result` in `services/agent-hub-service/app/manual_intents.py` to accept optional `claimed_at=None` and populate missing `claimedAt` and `runId` fields while keeping existing behavior when omitted.
- Updated `ByokExecutor.execute_scheduled` in `services/agent-hub-service/app/byok_executor.py` to stop re-reading `preparation_path` via `observe_center_result` after buffering its final `result_received` state, calling `observe_manual_result(..., claimed_at=now)` directly for manual runs.
- Added `test_execute_scheduled_with_resources_commits_under_firestore_buffered_tx` in `services/agent-hub-service/tests/test_byok_and_gemini_trial_executors.py` to exercise buffered-write Firestore transaction semantics and assert single-write paths, manual intent completion, and Gemini trial quota accounting.

## Validation

- Ran `pytest` on `test_byok_and_gemini_trial_executors.py` and `test_provider_dispatch.py`.
- Verified Python lint and formatting checks (`ruff check` and `ruff format --check`) on `services/agent-hub-service`.
