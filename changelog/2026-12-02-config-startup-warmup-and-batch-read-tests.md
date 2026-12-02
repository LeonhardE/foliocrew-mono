# Config startup warmup lifespan and single-RPC read verification

- Date: 2026-12-02
- Target: `perf(config)`
- Scope: Pre-warm Firebase Admin and Firestore clients during `config-api` startup and add explicit test coverage for 0-transaction single-BatchGet unified preference reads.

## Summary

- Wired `make_startup_lifespan(warm_firebase_app, _warm_store)` into [services/config-service/app/main.py](../services/config-service/app/main.py) so `config-api` warms Firebase Admin and Firestore store initialization non-fatally during startup (skipping local SQLite creation outside Firestore mode).
- Verified `FirestorePreferencesStore.get_unified` executes 1 `client.get_all` RPC and 0 `client.transaction()` RPCs, and added startup warmup tests in [test_unified_preferences.py](../services/config-service/tests/test_unified_preferences.py).
