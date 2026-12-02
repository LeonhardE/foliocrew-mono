# Agent Hub pooled transport, OIDC/KMS caching, frozen-chain LRU, summary capabilities, and startup warmup

- Date: 2026-12-02
- Target: `perf(agent-hub)`
- Scope: Reuse keep-alive HTTP clients and short-lived OIDC tokens for internal upstream calls, extend immutable KMS public-key cache TTL, memoize frozen legacy `hub_vaults` chains for transferred accounts, include additive `capabilities` and `workEvents` in provider-connection summaries, and warm startup dependencies cleanly.

## Summary

- Extended immutable KMS public-key cache TTL in [signing.py](../services/agent-hub-service/app/signing.py) from `60` to `3600` seconds and added `KMSSigner.warm()`.
- Added an audience-keyed thread-safe OIDC `workload_token` in-memory cache (`_WORKLOAD_TOKEN_CACHE`, 30s early refresh margin, 300s cap, bypassed for custom test transports/clocks) and shared keep-alive `httpx.Client` pool (`close_shared_clients()`) in [catalogue.py](../services/agent-hub-service/app/catalogue.py).
- Added loop-keyed `httpx.AsyncClient` pooling (`close_shared_async_clients()`) and expanded `_verified_history_cache` to a bounded 64-entry thread-safe LRU in [user_vault_authority.py](../services/agent-hub-service/app/user_vault_authority.py).
- Added bounded process-level frozen legacy `hub_vaults` chain memoization (`_FROZEN_HISTORY_LRU`) in [vaults.py](../services/agent-hub-service/app/vaults.py), used by transferred-account reads in [task_overview.py](../services/agent-hub-service/app/task_overview.py) and [tasks.py](../services/agent-hub-service/app/tasks.py) while keeping live clock, row, archive, and source checks fresh.
- Added additive `workEvents` in `ProviderConnectionService._snapshot` ([provider_connections.py](../services/agent-hub-service/app/provider_connections.py)) with zero extra Firestore reads when ChatGPT work events are unconfigured or absent, and additive `capabilities` (`agents`, `account`, `credentials`, `providerSlots`) on `GET /api/v3/provider-connections/{vault}/summary` ([provider_connection_routes.py](../services/agent-hub-service/app/provider_connection_routes.py)).
- Wired startup/shutdown `lifespan` in [main.py](../services/agent-hub-service/app/main.py) to pre-warm Firebase Admin, Firestore `get_store()`, and configured KMS public keys, and close pooled sync/async `httpx` clients on shutdown.
- Updated/added unit tests across [test_signing.py](../services/agent-hub-service/tests/test_signing.py), [test_catalogue.py](../services/agent-hub-service/tests/test_catalogue.py), and [test_provider_connection_routes.py](../services/agent-hub-service/tests/test_provider_connection_routes.py).
