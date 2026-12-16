"""Owner endpoints for four-provider BYOK keys, model discovery, trial quota, and runs."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted.errors import ContractError
from folioview_shared.http import PrivateRoute

from .agent_rollout import uid_allowed
from .api import _invoke, body
from .byok_credentials import ByokCredentialService
from .byok_executor import ByokExecutor
from .claude_routine_trigger import ClaudeRoutineTriggerService
from .gemini_trial_executor import owner_trial_quota
from .permissions import AgentsReadOwner, AgentsWriteOwner, TasksReadOwner, TasksWriteOwner
from .persistent_routes import control_transport
from .provider_connection_routes import provider_slots_enabled
from .store import get_store

provider_byok_router = APIRouter(prefix="/api/v3/provider-connections", route_class=PrivateRoute)
task_byok_router = APIRouter(prefix="/api/v3/task-center", route_class=PrivateRoute)


def get_byok_credentials() -> ByokCredentialService:
    return ByokCredentialService(get_store())


def get_byok_executor() -> ByokExecutor:
    return ByokExecutor(get_store())


def get_claude_routine_trigger() -> ClaudeRoutineTriggerService:
    return ClaudeRoutineTriggerService(get_store())


ByokCreds = Annotated[ByokCredentialService, Depends(get_byok_credentials)]
ByokExec = Annotated[ByokExecutor, Depends(get_byok_executor)]
ClaudeTrigger = Annotated[ClaudeRoutineTriggerService, Depends(get_claude_routine_trigger)]


def _require_slots_owner(uid: str) -> None:
    if not provider_slots_enabled() or not uid_allowed(uid):
        raise ContractError("authorization_unavailable")


@provider_byok_router.get("/{vault}/gemini/trial-quota")
def gemini_trial_quota(vault: str, request: Request, user: AgentsReadOwner, service: ByokCreds):
    _invoke(lambda: control_transport(request))

    def read():
        from .vaults import identifier

        identifier(vault)
        return owner_trial_quota(service.store, user.uid, service.now())

    return _invoke(read)


@provider_byok_router.get("/{vault}/claude/routine-trigger")
def claude_routine_status(
    vault: str, request: Request, user: AgentsReadOwner, service: ClaudeTrigger
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.get_status(user.uid, vault))


@provider_byok_router.put("/{vault}/claude/routine-trigger")
async def save_claude_routine_trigger(
    vault: str, request: Request, user: AgentsWriteOwner, service: ClaudeTrigger
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _require_slots_owner(user.uid))
    value = await body(
        request,
        {"contractVersion"},
        optional_fields=("curlCommand", "url", "token"),
        max_bytes=8192,
    )
    return await run_in_threadpool(
        _invoke,
        lambda: service.save_trigger(
            user.uid,
            vault,
            curl_command=value.get("curlCommand"),
            url=value.get("url"),
            token=value.get("token"),
        ),
    )


@provider_byok_router.delete("/{vault}/claude/routine-trigger")
async def delete_claude_routine_trigger(
    vault: str, request: Request, user: AgentsWriteOwner, service: ClaudeTrigger
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _require_slots_owner(user.uid))
    return await run_in_threadpool(_invoke, lambda: service.delete_trigger(user.uid, vault))


@provider_byok_router.get("/{vault}/{provider}/byok")
def byok_status(
    vault: str, provider: str, request: Request, user: AgentsReadOwner, service: ByokCreds
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.get_status(user.uid, vault, provider))


@provider_byok_router.put("/{vault}/{provider}/byok")
async def bind_byok_key(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: ByokCreds
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _require_slots_owner(user.uid))
    value = await body(
        request,
        {"contractVersion", "apiKey"},
        optional_fields=("defaultModelId",),
        max_bytes=8192,
    )
    return await run_in_threadpool(
        _invoke,
        lambda: service.bind_key(
            user.uid,
            vault,
            provider,
            value["apiKey"],
            default_model_id=value.get("defaultModelId"),
        ),
    )


@provider_byok_router.post("/{vault}/{provider}/byok/refresh-models")
async def refresh_byok_models(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: ByokCreds
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _require_slots_owner(user.uid))
    await body(request, {"contractVersion"}, max_bytes=1024)
    return await run_in_threadpool(
        _invoke, lambda: service.refresh_models(user.uid, vault, provider)
    )


@provider_byok_router.patch("/{vault}/{provider}/byok/default-model")
async def update_byok_default_model(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: ByokCreds
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _require_slots_owner(user.uid))
    value = await body(request, {"contractVersion", "modelId"}, max_bytes=2048)
    return await run_in_threadpool(
        _invoke,
        lambda: service.set_default_model(user.uid, vault, provider, value["modelId"]),
    )


@provider_byok_router.delete("/{vault}/{provider}/byok")
async def delete_byok_key(
    vault: str, provider: str, request: Request, user: AgentsWriteOwner, service: ByokCreds
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _require_slots_owner(user.uid))
    return await run_in_threadpool(_invoke, lambda: service.delete_key(user.uid, vault, provider))


@task_byok_router.post("/{vault}/tasks/{task}/byok-run", status_code=201)
async def manual_byok_run(
    vault: str, task: str, request: Request, user: TasksWriteOwner, executor: ByokExec
):
    _invoke(lambda: control_transport(request, operation=True))
    _invoke(lambda: _require_slots_owner(user.uid))
    value = await body(
        request,
        {"contractVersion", "provider", "taskPlaintext"},
        optional_fields=("executionRoute", "modelId", "locale", "inputs"),
        max_bytes=524288,
    )
    return await run_in_threadpool(
        _invoke,
        lambda: executor.execute_manual_live(
            user.uid,
            vault,
            task,
            value["provider"],
            request.headers["idempotency-key"],
            execution_route=value.get("executionRoute", "api_key"),
            model_id=value.get("modelId"),
            locale=value.get("locale"),
            task_plaintext=value["taskPlaintext"],
            inputs=value.get("inputs") or (),
        ),
    )


@task_byok_router.get("/{vault}/tasks/{task}/byok-results/{result}")
def read_byok_result(
    vault: str, task: str, result: str, request: Request, user: TasksReadOwner, executor: ByokExec
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: executor.get_byok_result(user.uid, vault, task, result))
