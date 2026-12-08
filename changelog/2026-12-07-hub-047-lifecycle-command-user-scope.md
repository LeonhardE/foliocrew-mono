# Change Record: `HUB-047` Follow-Up Fix for `TaskLifecycleService.command` `user_scope` Forwarding

- Updated `TaskLifecycleService.command` in `services/agent-hub-service/app/task_lifecycle_service.py` to accept `*, user_scope=None` and forward `user_scope=user_scope` to `super().command(...)`, fixing an HTTP 503 (`TypeError`) on `POST /api/v3/task-center/{vault}/tasks/{task}/activate-batch` when served by production `ManualOwnerService`.
- Updated `services/agent-hub-service/tests/test_batch_task_activation_and_readiness.py` to construct `ManualOwnerService` instead of `TaskCenterResultService` so unit and FastAPI `TestClient` batch-activation tests exercise the exact production owner-service hierarchy.
