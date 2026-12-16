# Enforce Portfolio holdings read and write permissions

Date: 2026-12-16

## Summary

Enforced `{action}:holdings:{owner}` authorization across all owner-authenticated Portfolio endpoints, explicitly distinguishing read queries (`GET` and `POST .../query`) from write/mutation operations.

## Changes

- Added `services/portfolio-service/app/permissions.py` with bounded-TTL `PermissionQueryClient` integration against `PORTFOLIO_USER_PERMISSION_ORIGIN` / `PORTFOLIO_USER_AUTHORITY_ORIGIN`, `require_holdings_permission`, and `HoldingsReadOwner` / `HoldingsWriteOwner` dependencies (cache cleared in lifespan shutdown).
- Rebound all 6 owner route modules (`api.py`, `authority_sync.py`, `fence_sync.py`, `owner_view.py`, `history.py`, `notes.py`) so read and `POST .../{view,history,notes}/query` routes require `read:holdings:{owner}` (satisfied by `write:holdings:{owner}`) while snapshot puts, notes puts, upload cancellations, mutations, authority sync, and fence/revision sync strictly require `write:holdings:{owner}`.
- Added route coverage, implication, isolation, and fail-closed tests in `services/portfolio-service/tests/test_holdings_permissions.py`.

## Validation

- Ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service portfolio-service` and `npm run check`.
