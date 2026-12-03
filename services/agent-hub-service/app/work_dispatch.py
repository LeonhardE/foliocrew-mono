"""Backward-compatible facade re-exporting unified multi-provider dispatch."""

from .provider_dispatch import (
    authorized,
    complete,
    dispatch,
    drain,
    enroll,
    job_key,
    job_path,
    manual,
    next_slot,
    reconcile,
    reconcile_provider_schedules,
    resolve_execution_route,
    schedule,
    schedule_task,
    scheduler_enabled,
    stage,
)

__all__ = [
    "authorized",
    "complete",
    "dispatch",
    "drain",
    "enroll",
    "job_key",
    "job_path",
    "manual",
    "next_slot",
    "reconcile",
    "reconcile_provider_schedules",
    "resolve_execution_route",
    "schedule",
    "schedule_task",
    "scheduler_enabled",
    "stage",
]
