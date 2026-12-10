# Share JWKS Caches and Raise Fetch Timeout for Cold Starts

Date: 2026-12-10

## Summary

Eliminates transient `HTTP 503` failures caused by unshared per-route `KeyCache` refreshes colliding with Cloud Run `agent-hub-api` cold starts (`~6.2s` on `GET /.well-known/jwks.json`).

## Changes

- Raised `MAX_FETCH_TIMEOUT_SECONDS` and the default `KeyCache` socket timeout from `3s` to `7s` in `services/common/folioview_shared/delegated_keys.py`, staying within `user_vault_authority._READ_WINDOW` (`8.0s`) while covering Cloud Run instance cold-start latency.
- Added `shared_key_cache(url)` in `services/common/folioview_shared/delegated_keys.py` and wired `GoogleCallerVerifier` (`services/common/folioview_shared/service_identity.py`) and `DelegationVerifier` (`services/common/folioview_shared/delegation.py`) to reuse one process-local `KeyCache` per validated JWKS URL when no custom cache is injected.
- Updated unit tests in `services/common/tests/test_delegated_keys.py` and documentation in `services/common/README.md`.

## Validation

- Ran `services/common` and `services/user-service` unit test suites, `npm run lint:api`, `npm run format:check:api`, `npm run test:contracts`, and Prettier checks on documentation and changelog (with full Node 24 `npm run check` and CodeQL verified via CI).
