# Changelog — 2026-12-08

## Summary

- `fix(agent-hub)` (`HUB-047`): Compute `read_task_readiness` before buffering `unit.put` / `unit.delete` writes in `ack_readiness` and `delete_readiness` using explicit post-write overrides, preventing Firestore deferred-write transactions from returning stale pre-commit readiness snapshots.
