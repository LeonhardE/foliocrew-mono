"""Default-off additive task-center producer, Owner history and PoP-only Agent context."""

import os
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from starlette.concurrency import run_in_threadpool

from folioview_shared.encrypted.batch_activation import MAX_BATCH_ACTIVATION_BYTES
from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.crypto import _signed_parts
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.task_center import TASK_CENTER_PROFILE
from folioview_shared.http import PrivateRoute
from folioview_shared.identity import owner_key

from .agent_rollout import admitted_users_enabled, owner_allowed, uid_allowed
from .agent_transport import recovery_transport
from .api import _invoke, body
from .manual_intents import ManualAgentService, ManualOwnerService
from .permissions import TasksReadOwner, TasksWriteOwner
from .persistent_execution_routes import get_execution
from .persistent_routes import control_transport
from .provider_connection_routes import provider_slots_enabled
from .store import get_store
from .task_center import TaskCenterAgentService
from .task_center_results import TaskCenterResultService
from .task_detail import read_task_detail
from .tasks import _protocol

owner_router = APIRouter(prefix="/api/v3/task-center", route_class=PrivateRoute)
agent_router = APIRouter(
    prefix="/agent/v3/persistent/owners/{owner}/vaults/{vault}/connections/{connection}/task-center",
    route_class=PrivateRoute,
)


def task_center_enabled():
    return os.getenv("HUB_TASK_CENTER_ENABLED") == "1" and provider_slots_enabled()


def get_owner_center():
    from .catalogue import CatalogueService, get_sources
    from .vaults import VaultService

    store = get_store()
    return ManualOwnerService(store, CatalogueService(VaultService(store), get_sources()))


def get_agent_center():
    current = get_execution()
    return ManualAgentService(
        current.store,
        current.catalogue,
        audience=current.audience,
        client_ids=current.client_ids,
        managed_only=True,
        clock=current.clock,
    )


OwnerService = Annotated[TaskCenterResultService, Depends(get_owner_center)]
AgentService = Annotated[TaskCenterAgentService, Depends(get_agent_center)]


@owner_router.get("/capabilities")
def capabilities(request: Request, user: TasksReadOwner):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: owner_capabilities(user.uid))


def owner_capabilities(uid):
    return {
        "contractVersion": CONTRACT_VERSION,
        "profile": TASK_CENTER_PROFILE,
        "enabled": task_center_enabled() and uid_allowed(uid),
        "actions": [
            "set_rules",
            "set_assignment",
            "remove_assignment",
            "trash",
            "restore",
            "purge",
        ],
        "dispatchSupported": False,
        "nativeScheduleAttested": False,
    }


@owner_router.get("/{vault}/orchestrated-tasks")
def orchestrated_tasks(vault: str, request: Request, user: TasksReadOwner, service: OwnerService):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.orchestrated_tasks(user.uid, vault))


@owner_router.get("/{vault}/tasks/{task}")
def state(vault: str, task: str, request: Request, user: TasksReadOwner, service: OwnerService):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.state(user.uid, vault, task))


@owner_router.post("/{vault}/tasks/{task}/detail/query")
async def detail(
    vault: str, task: str, request: Request, user: TasksReadOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request))
    _invoke(lambda: _protocol(request))
    options = await body(
        request,
        {"contractVersion", "includePacket", "includeAttribution"},
        optional_fields=("includeVault", "includeManual", "includeReadiness"),
        max_bytes=512,
    )
    return await run_in_threadpool(
        _invoke, lambda: read_task_detail(service, user.uid, vault, task, options)
    )


@owner_router.post("/{vault}/tasks/{task}/activate-batch", status_code=201)
async def activate_batch(
    vault: str, task: str, request: Request, user: TasksWriteOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request, operation=True))
    value = await body(
        request,
        {"contractVersion", "profile", "setRules", "removeAssignments", "providers"},
        max_bytes=MAX_BATCH_ACTIVATION_BYTES,
    )

    def apply():
        if not task_center_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")
        return service.activate_batch(
            user.uid, vault, task, value, request.headers["idempotency-key"]
        )

    return await run_in_threadpool(_invoke, apply)


@owner_router.get("/{vault}/tasks/{task}/readiness")
def readiness(vault: str, task: str, request: Request, user: TasksReadOwner, service: OwnerService):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.readiness_state(user.uid, vault, task))


@owner_router.post("/{vault}/tasks/{task}/readiness")
async def confirm_readiness(
    vault: str, task: str, request: Request, user: TasksWriteOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request))
    value = await body(
        request,
        {
            "contractVersion",
            "profile",
            "assignmentId",
            "provider",
            "confirmedTaskVersion",
            "confirmedExecutionEpoch",
            "confirmedRuleVersion",
            "confirmedAssignmentVersion",
            "confirmedRoute",
            "confirmedConnectionId",
            "confirmationKind",
        },
        max_bytes=4096,
    )

    def apply():
        if not task_center_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")
        return service.ack_readiness(user.uid, vault, task, value)

    return await run_in_threadpool(_invoke, apply)


@owner_router.delete("/{vault}/tasks/{task}/readiness/{assignment}")
def clear_readiness(
    vault: str,
    task: str,
    assignment: str,
    request: Request,
    user: TasksWriteOwner,
    service: OwnerService,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.delete_readiness(user.uid, vault, task, assignment))


@owner_router.get("/{vault}/tasks/{task}/operations/{operation}")
def receipt(
    vault: str,
    task: str,
    operation: str,
    request: Request,
    user: TasksReadOwner,
    service: OwnerService,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.receipt(user.uid, vault, task, operation))


@owner_router.post("/{vault}/tasks/{task}/commands", status_code=201)
async def command(
    vault: str, task: str, request: Request, user: TasksWriteOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=24576)

    def apply():
        _, payload = _signed_parts(value["command"])
        # Narrowing survives rollback. The service still verifies Owner signature,
        # exact task/version/assignment and Root registry before changing anything.
        if payload.get("action") not in {"remove_assignment", "trash", "purge"} and (
            not task_center_enabled() or not uid_allowed(user.uid)
        ):
            raise ContractError("authorization_unavailable")
        return service.command(
            user.uid, vault, task, value["command"], request.headers["idempotency-key"]
        )

    return await run_in_threadpool(_invoke, apply)


@owner_router.post("/{vault}/tasks/{task}/results/query")
async def results(
    vault: str, task: str, request: Request, user: TasksReadOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request))
    value = await body(request, {"contractVersion", "request"}, max_bytes=8192)
    return await run_in_threadpool(
        _invoke, lambda: service.results(user.uid, vault, task, value["request"])
    )


@owner_router.post("/{vault}/tasks/{task}/local-report-import", status_code=201)
async def local_report_import(
    vault: str, task: str, request: Request, user: TasksWriteOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request, operation=True))
    value = await body(request, {"contractVersion", "envelope"}, max_bytes=262144)

    def apply():
        if not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")
        return service.import_local_report(
            user.uid, vault, task, value["envelope"], request.headers["idempotency-key"]
        )

    return await run_in_threadpool(_invoke, apply)


@owner_router.get("/{vault}/tasks/{task}/local-report-imports/{result}")
def get_local_report_import(
    vault: str,
    task: str,
    result: str,
    request: Request,
    user: TasksReadOwner,
    service: OwnerService,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.get_local_report_import(user.uid, vault, task, result))


@owner_router.post("/{vault}/tasks/{task}/progress/query")
async def progress(
    vault: str, task: str, request: Request, user: TasksReadOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request))
    value = await body(request, {"contractVersion", "request"}, max_bytes=8192)
    return await run_in_threadpool(
        _invoke, lambda: service.progress(user.uid, vault, task, value["request"])
    )


def endpoint(method):
    async def handle(
        owner: str, vault: str, connection: str, request: Request, service: AgentService
    ):
        _invoke(lambda: recovery_transport(request))

        def enabled():
            if not task_center_enabled():
                raise ContractError("authorization_unavailable")
            from .store import document_path

            def in_scope(unit):
                indexed = unit.get(document_path("hub_oauth_owners", owner))
                if indexed is None or owner_key(indexed.get("ownerUid", "")) != owner:
                    return False
                if owner_allowed(owner):
                    return True
                return admitted_users_enabled() and owner_allowed(
                    owner,
                    connection=unit.get(document_path("hub_oauth_connections", owner, connection)),
                )

            if not service.store.transact(in_scope):
                raise ContractError("authorization_unavailable")

        _invoke(enabled)
        value = await body(request, {"contractVersion", "proof", "request"}, max_bytes=65536)
        return await run_in_threadpool(
            _invoke,
            lambda: getattr(service, method)(
                owner, vault, connection, value["proof"], request.url.path, value["request"]
            ),
        )

    handle.__name__ = "task_center_" + method
    return handle


for route, method in {
    "context": "context",
    "prepare": "prepare",
    "plans/report": "report_plan",
    "manual/query": "pending_manual",
}.items():
    agent_router.add_api_route("/" + route, endpoint(method), methods=["POST"])


@owner_router.post("/{vault}/trash/query")
async def trash_query(vault: str, request: Request, user: TasksReadOwner, service: OwnerService):
    _invoke(lambda: control_transport(request))
    value = await body(request, {"contractVersion", "cursor"}, max_bytes=2048)
    return await run_in_threadpool(
        _invoke, lambda: service.trash(user.uid, vault, cursor=value["cursor"])
    )


@owner_router.post("/{vault}/tasks/{task}/maintenance")
async def maintenance(
    vault: str, task: str, request: Request, user: TasksWriteOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request))
    await body(request, {"contractVersion"}, max_bytes=1024)
    return await run_in_threadpool(_invoke, lambda: service.maintenance(user.uid, vault, task))


@owner_router.post("/{vault}/tasks/{task}/manual", status_code=201)
async def manual(
    vault: str,
    task: str,
    request: Request,
    user: TasksWriteOwner,
    service: OwnerService,
    background: BackgroundTasks,
):
    from . import provider_dispatch

    _invoke(lambda: control_transport(request, operation=True))
    value = await body(request, {"contractVersion", "command"}, max_bytes=24576)

    def apply():
        if not task_center_enabled() or not uid_allowed(user.uid):
            raise ContractError("authorization_unavailable")
        return service.manual(
            user.uid, vault, task, value["command"], request.headers["idempotency-key"]
        )

    receipt = await run_in_threadpool(_invoke, apply)
    if provider_dispatch.scheduler_enabled():
        owner = owner_key(user.uid)

        def staged_jobs(unit):
            paths = []
            for prov in ("chatgpt", "claude"):
                p = provider_dispatch.job_path(
                    owner,
                    vault,
                    task,
                    provider_dispatch.job_key("manual", receipt["requestId"], prov),
                )
                if unit.get(p) is not None:
                    paths.append(p)
            return paths

        # Dispatch after the receipt is sent. The durable minute tick recovers interrupted attempts.
        for path in await run_in_threadpool(service.store.transact, staged_jobs):
            background.add_task(
                provider_dispatch.dispatch, service.store, path, clock=service.clock
            )
    return receipt


@owner_router.get("/{vault}/tasks/{task}/manual")
def manual_list(
    vault: str, task: str, request: Request, user: TasksReadOwner, service: OwnerService
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.manual_list(user.uid, vault, task))


@owner_router.get("/{vault}/tasks/{task}/manual/{intent}")
def manual_state(
    vault: str,
    task: str,
    intent: str,
    request: Request,
    user: TasksReadOwner,
    service: OwnerService,
):
    _invoke(lambda: control_transport(request))
    return _invoke(lambda: service.manual_state(user.uid, vault, task, intent))


@owner_router.post("/{vault}/tasks/{task}/manual/{intent}/cancel")
async def manual_cancel(
    vault: str,
    task: str,
    intent: str,
    request: Request,
    user: TasksWriteOwner,
    service: OwnerService,
):
    _invoke(lambda: control_transport(request))
    await body(request, {"contractVersion"}, max_bytes=1024)
    return await run_in_threadpool(
        _invoke, lambda: service.cancel_manual(user.uid, vault, task, intent)
    )


@owner_router.post("/{vault}/tasks/{task}/operations/{operation}/cancel")
async def cancel_operation(
    vault: str,
    task: str,
    operation: str,
    request: Request,
    user: TasksWriteOwner,
    service: OwnerService,
):
    _invoke(lambda: control_transport(request))
    value = await body(request, {"contractVersion", "fingerprint"}, max_bytes=1024)
    return await run_in_threadpool(
        _invoke,
        lambda: service.cancel_operation(user.uid, vault, task, operation, value["fingerprint"]),
    )
