# Shared backend startup warmup hooks and CORS preflight caching

Date: 2026-12-01

## Summary

Add bounded startup pre-warming primitives and longer CORS preflight caching in `folioview_shared` so Cloud Run Python services can initialize stateless verification dependencies during container startup (`startup_cpu_boost`) and reduce redundant browser `OPTIONS` preflight round-trips.

## Changes

- Extended `create_app` in `services/common/folioview_shared/http.py` with an optional `lifespan` parameter while preserving `Server-Timing`, `PrivateRoute` sanitization, and `Cache-Control: no-store` headers.
- Configured `CORSMiddleware` with `max_age=7200` to cache allowed browser CORS preflights for 2 hours without altering allowed origins, methods, or `allow_credentials=False`.
- Added non-fatal startup warmup helpers: `warm_firebase_app()` in `auth.py`, `KeyCache.warm()` in `delegated_keys.py` (without triggering failure cooldown on startup errors), `GoogleCallerVerifier.warm()` in `service_identity.py`, and `run_startup_warmup` / `make_startup_lifespan` in `warmup.py`.
- Added unit tests in `services/common/tests/test_http.py`, `services/common/tests/test_delegated_keys.py`, and `services/common/tests/test_warmup.py`.

## Validation

- Ran `npm run check` across repository formatting, linting, contract checks, web tests, all backend service tests, infra tests, and CI tests.
