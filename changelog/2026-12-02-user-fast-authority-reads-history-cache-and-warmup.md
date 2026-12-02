# User authority snapshot reads, immutable history cache, and startup warmup

- Date: 2026-12-02
- Target: `perf(user)`
- Scope: Remove redundant read-only Firestore transactions and repeated `HEADS` reads on private authority lookups, cache immutable successor chain verification safely, and warm startup dependencies.

## Summary

- Updated `UserAuthorityCutover._transaction` in [authority_cutover.py](../services/user-service/app/private_resources/authority_cutover.py) so Firestore `writes=False` calls run directly as consistent `BatchGet` reads without `BeginTransaction` or `Commit` RPCs, and added optional prefetched `(HANDOVERS, HEADS)` row reuse in `verified_start` and `current_registry` ([source_registrations.py](../services/user-service/app/private_resources/source_registrations.py)).
- Updated `PrivateAuthorityViews.owner_current` and `PrivateAuthorityViews.lookup` in [authority_views.py](../services/user-service/app/private_resources/authority_views.py) to fetch `(HANDOVERS, HEADS, SOURCE_INDEX[, HOLDINGS_FENCES])` in one atomic `BatchGet`, eliminating repeated `HEADS` reads while keeping handover transitions, `sourcesDigest`, `minimumRegistryEpoch`, and holdings fence invariants intact.
- Added a bounded thread-safe process-level LRU cache (`_VERIFIED_SUCCESSOR_CACHE`, max 256 entries) in [registry_pages.py](../services/user-service/app/private_resources/registry_pages.py) used by read-only `PrivateAuthorityViews` lookups for immutable `user_private_registry_history` successor verification while always enforcing `issuedAt` clock checks and fresh write verification.
- Wired `make_startup_lifespan` in [main.py](../services/user-service/app/main.py) to non-fatally pre-warm Firebase Admin, Firestore `get_resource_store()` (Firestore mode only), and caller JWKS `KeyCache` verifiers when configured.
- Added Firestore RPC count, immutable cache hit/clock/mutation, and startup warmup tests in [test_private_authority_views.py](../services/user-service/tests/test_private_authority_views.py).
