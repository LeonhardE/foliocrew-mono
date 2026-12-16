# Enforce settings read and write permissions across Config API endpoints

Date: 2026-12-16
Scope: config

## Summary

Added owner `settings` permission enforcement (`read:settings:{owner}` and `write:settings:{owner}`) across all Config API preference read and write routes using bounded-TTL OIDC queries against User Service with staged rollout support.

## Details

- Added `services/config-service/app/permissions.py` with bounded-TTL (`30s`) `PermissionQueryClient` management, `SettingsReadUser` / `SettingsWriteUser` FastAPI dependencies (`403` with `Cache-Control: no-store` on insufficient or missing scope; `503` fail-closed when User Service is unreachable or `FOLIOCREW_ENFORCE_PERMISSIONS=1` lacks `USER_PERMISSION_ORIGIN`; staged compatibility when neither env var is set), and lifespan cache cleanup in `services/config-service/app/main.py`.
- Rebound `GET /api/v1/preferences`, `GET /api/v2/preferences`, `GET /api/v2/preferences/currency`, and `GET /api/v2/preferences/language` to `SettingsReadUser`, and `PUT /api/v1/preferences`, `PUT /api/v2/preferences/currency`, and `PUT /api/v2/preferences/language` to `SettingsWriteUser`.
- Added unit tests in `services/config-service/tests/test_settings_permissions.py` covering route dependency bindings, `write` vs `read`-only vs denied scopes, authority `503` failures, and staged rollout flags, and updated `services/config-service/README.md`.
