# Portfolio single-RPC metadata discovery and startup warmup

- Date: 2026-12-02
- Target: `perf(portfolio)`
- Scope: Eliminate read-only transaction begin/commit RPCs during metadata discovery and pre-warm Firebase, Firestore, and delegation verifiers at container startup.

## Summary

- Added `read_snapshot` to `SQLitePortfolioStore` and `FirestorePortfolioStore` in [services/portfolio-service/app/store.py](../services/portfolio-service/app/store.py) so read-only multi-document discovery runs as a single `BatchGet` RPC without `BeginTransaction` or `Commit`.
- Added `PortfolioService.snapshot_reads` in [services/portfolio-service/app/holdings.py](../services/portfolio-service/app/holdings.py) and scoped [services/portfolio-service/app/resource_api.py](../services/portfolio-service/app/resource_api.py) delegated internal discovery handlers (`/internal/v2/resources/{discovery,states,projections}/read`) to `read_snapshot` (`1 BatchGet` RPC, `0 begin`, `0 commit`), while preserving transactional `metadata` / `metadata_many` callers and mock stores that only expose `transact`.
- Wired `make_startup_lifespan` in [services/portfolio-service/app/main.py](../services/portfolio-service/app/main.py) to non-fatally pre-warm Firebase Admin, Firestore `get_store()` (Firestore mode only), and `DelegationVerifier` JWKS/Google public keys when configured.
- Added unit tests in [test_resource_discovery.py](../services/portfolio-service/tests/test_resource_discovery.py) verifying `1` `get` RPC, `0` `begin` RPCs, `0` `commit` RPCs, and startup warmup behavior.
