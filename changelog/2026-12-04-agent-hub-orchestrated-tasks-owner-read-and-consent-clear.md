# Expose agent-orchestrated tasks to Owner and clear pending consent on assignment

Date: 2026-12-04

## Summary

Allow the Workspace Owner to list active agent-orchestrated tasks (`GET /api/v3/task-center/{vault}/orchestrated-tasks`), resolve their metadata on existing `/api/v3/task-center/{vault}/tasks/{task}` routes without requiring `hub_task_indexes`, and clear resolved `pendingConsentAssignments` entries when Owner commits `set_assignment` or lifecycle commands (`trash`, `restore`, `purge`).

## Changes

- Added `_orchestrated_task_metadata`, updated `task_metadata`, added `TaskCenterOwnerService.orchestrated_tasks`, and updated `TaskCenterOwnerService.command` in [task_center.py](../services/agent-hub-service/app/task_center.py).
- Added `@owner_router.get("/{vault}/orchestrated-tasks")` in [task_center_routes.py](../services/agent-hub-service/app/task_center_routes.py).
- Added end-to-end test `test_owner_orchestrated_tasks_read_approve_assignment_and_execute` in [test_mcp_v4_server.py](../services/agent-hub-service/tests/test_mcp_v4_server.py) and registered the new route in [test_service_boundary.py](../services/agent-hub-service/tests/test_service_boundary.py).

## Validation

- Ran `test_mcp_v4_server.py`, `test_task_center_routes.py`, `npm run lint`, `npm run format:check`, and `npm run security:scan`.
