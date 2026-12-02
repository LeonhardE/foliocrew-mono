"""Bounded, non-fatal startup warmup helpers for FastAPI/Uvicorn lifespans."""

import asyncio
import concurrent.futures
import math
from collections.abc import Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI
from starlette.types import Lifespan

MAX_WARMUP_TIMEOUT_SECONDS = 10.0


def _validate_timeout(timeout_seconds: float) -> float:
    if (
        type(timeout_seconds) not in (int, float)
        or not math.isfinite(timeout_seconds)
        or not 0 < timeout_seconds <= MAX_WARMUP_TIMEOUT_SECONDS
    ):
        raise ValueError("Invalid startup warmup timeout configuration")
    return float(timeout_seconds)


def _run_hook(hook: Callable[[], object]) -> bool:
    try:
        return hook() is not False
    except Exception:
        return False


def run_startup_warmup(
    *hooks: Callable[[], object], timeout_seconds: float = 4.0
) -> tuple[bool, ...]:
    """Run startup warmup hooks concurrently under a strict bounded deadline."""
    budget = _validate_timeout(timeout_seconds)
    if not hooks:
        return ()
    executor = concurrent.futures.ThreadPoolExecutor(
        max_workers=min(4, len(hooks)),
        thread_name_prefix="folioview-warmup",
    )
    futures = [executor.submit(_run_hook, hook) for hook in hooks]
    try:
        done, _ = concurrent.futures.wait(futures, timeout=budget)
        return tuple(future.result() if future in done else False for future in futures)
    finally:
        # Never block process startup/shutdown waiting on a wedged dependency.
        executor.shutdown(wait=False, cancel_futures=True)


def make_startup_lifespan(*hooks: Callable[[], object], timeout_seconds: float = 4.0) -> Lifespan:
    """Build a FastAPI lifespan context that pre-warms dependencies before serving."""
    budget = _validate_timeout(timeout_seconds)

    @asynccontextmanager
    async def _lifespan(_app: FastAPI):
        await asyncio.to_thread(run_startup_warmup, *hooks, timeout_seconds=budget)
        yield

    return _lifespan
