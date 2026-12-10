# Reuse static metadata history proofs for transferred User authorities

Date: 2026-12-09

## Summary

Eliminated repeated ~380ms ECDSA P-256 registry-history re-verification on Portfolio metadata endpoints for transferred User-authority sources, and ensured `/view/query` requests synchronization if a cutover owner's Portfolio replica has not yet installed the transferred authority projection.

## Changes

- Extended `_OwnedAuthority._key()` and `_OwnedAuthority._verified()` in `services/portfolio-service/app/_metadata_history.py` to support transferred User-authority rows (`"registryStart" in row`), binding the cache key to `rootJwk`, `registryStart`, `signedTransition`, `registry` head, and the full canonical `registryHistory` digest.
- Updated `_authority()` in `services/portfolio-service/app/holdings.py` so `metadata` and `metadata_many` (`GET /api/v2/holdings/sources/{sourceId}` and `/internal/v2/resources/discovery/read`) reuse cached static proofs for transferred rows while keeping write, snapshot, receipt, and owner-view paths non-borrowing.
- Updated `read_view()` in `services/portfolio-service/app/owner_view.py` to return `mode: "sync_required"` when an owner is configured for User authority (`PORTFOLIO_USER_AUTHORITY_OWNER`) but their Portfolio authority replica lacks `registryStart`.
- Documented the behavior in `services/portfolio-service/docs/read-performance.md` and added regression tests in `services/portfolio-service/tests/test_metadata_history_proofs.py` and `services/portfolio-service/tests/test_owner_view.py`.

## Validation

- Ran Ruff format/lint checks, `scripts/test_services.py portfolio`, `npm run security:scan`, and `npm run format:check`.
