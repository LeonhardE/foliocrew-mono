"""Owner-only encrypted holdings storage without a brokerage connection."""

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI

from folioview_shared.auth import warm_firebase_app
from folioview_shared.http import create_app
from folioview_shared.warmup import run_startup_warmup

from .api import router as holdings_router
from .authority_sync import router as authority_router
from .errors import PortfolioErrors
from .fence_sync import router as fence_router
from .history import router as history_router
from .notes import router as notes_router
from .owner_view import router as owner_view_router
from .permissions import clear_permission_client_cache
from .resource_api import get_delegation_verifier
from .resource_api import router as resources_router
from .store import get_store


def _warm_store() -> bool:
    backend = (
        os.getenv("PORTFOLIO_STORE_BACKEND", "firestore" if "K_SERVICE" in os.environ else "sqlite")
        .strip()
        .lower()
    )
    if backend != "firestore":
        return False
    return get_store() is not None


def _warm_delegation() -> bool:
    if not all(
        os.getenv(key, "").strip()
        for key in (
            "PORTFOLIO_SERVICE_AUDIENCE",
            "PORTFOLIO_DELEGATION_AUDIENCE",
            "PORTFOLIO_DELEGATION_ISSUER",
            "PORTFOLIO_TRUSTED_HUB_CALLERS",
        )
    ):
        return False
    verifier = get_delegation_verifier()
    caller_ok = verifier._caller.warm()
    keys_ok = verifier._keys.warm()
    return bool(caller_ok and keys_ok)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    await asyncio.to_thread(
        run_startup_warmup,
        lambda: warm_firebase_app(),
        lambda: _warm_store(),
        lambda: _warm_delegation(),
    )
    try:
        yield
    finally:
        clear_permission_client_cache()


app = create_app(
    "FolioView Portfolio API",
    private=True,
    private_prefixes=("/api/", "/internal/"),
    methods=("GET", "PUT", "POST"),
    description=(
        "Encrypted owner holdings snapshots. "
        "No brokerage login or browser-supplied authority enrollment API."
    ),
    lifespan=_lifespan,
)
app.include_router(holdings_router)
app.include_router(authority_router)
app.include_router(fence_router)
app.include_router(resources_router)
app.include_router(owner_view_router)
app.include_router(history_router)
app.include_router(notes_router)
app.add_middleware(PortfolioErrors)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "portfolio"}
