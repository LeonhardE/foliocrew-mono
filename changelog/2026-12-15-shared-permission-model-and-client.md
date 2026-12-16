# Shared fine-grained permission model and OIDC query client

Date: 2026-12-15

## Summary

Introduce the shared `folioview_shared.permissions` foundation (`FND-022`) to standardize
fine-grained user authorization across Foliocrew services without altering existing consumers or
adding new runtime dependencies.

## Changes

- Added `services/common/folioview_shared/permissions.py` implementing:
  - Strict `{action}:{resource}:{target}` scope parsing and validation across the seven owner
    resource domains (`profile`, `watchlists`, `settings`, `holdings`, `vault`, `tasks`, `agents`)
    and two platform special scopes (`manage:users:*` and `unlimited:gemini_quota:*`).
  - `write`-implies-`read` evaluation (`has_permission`, `has_owner_permission`) and canonical
    minimal persistence (`normalize_permissions`), deduplicating `read` scopes whenever `write` is
    present on the same target.
  - `default_owner_permissions()` seeding helper for regular owners and initial administrator
    accounts.
  - Stdlib-based `PermissionQueryClient` using Google OIDC workload tokens against
    `POST /internal/v2/permissions/query` with bounded LRU+TTL caching, per-call `max_age`
    overrides, and fail-closed `403`/`503` FastAPI dependencies (`make_permission_dependency` /
    `require_owner_permission`).
- Added comprehensive unit tests in `services/common/tests/test_permissions.py`.
- Documented the opt-in permissions module in `services/common/README.md`.

## Validation

- Ran `npm run check` from the repository root and verified all security, lint, contract, web,
  service, infrastructure, CI, and formatting checks passed.
