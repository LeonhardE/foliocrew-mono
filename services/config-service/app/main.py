"""Private user configuration API, independently deployable from Market and User."""

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI

from folioview_shared.auth import warm_firebase_app
from folioview_shared.http import create_app
from folioview_shared.warmup import run_startup_warmup

from .permissions import clear_permission_client_cache
from .preferences import (
    currency_router,
    get_preferences_store,
    language_router,
    router,
    unified_router,
)


def _warm_store() -> bool:
    backend = (
        os.getenv(
            "CONFIG_STORE_BACKEND",
            os.getenv(
                "MARKET_CACHE_BACKEND", "firestore" if "K_SERVICE" in os.environ else "sqlite"
            ),
        )
        .strip()
        .lower()
    )
    if backend != "firestore":
        return False
    return get_preferences_store() is not None


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    await asyncio.to_thread(
        run_startup_warmup,
        lambda: warm_firebase_app(),
        lambda: _warm_store(),
    )
    try:
        yield
    finally:
        clear_permission_client_cache()


app = create_app(
    "FolioView Config API",
    private=True,
    methods=("GET", "PUT"),
    description="Private account preferences with version-fenced writes.",
    lifespan=_lifespan,
)
app.include_router(router)
app.include_router(unified_router)
app.include_router(currency_router)
app.include_router(language_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "config"}
