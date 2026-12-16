# User permission authority, full directory, endpoint guards, and backfill

Added authoritative fine-grained permission storage, reconciled user directory APIs, internal OIDC permission queries, explicit User endpoint enforcement, non-clobbering sign-in seeding, and an idempotent backfill CLI in `services/user-service`.

## Summary

- Added `services/user-service/app/user_permissions.py` backed by `user_permissions` and enriched `user_workspace_members` in `user-data` Firestore, plus `GET /api/v1/permissions/me`, `GET /api/v1/user-management/users` (reconciled with Firebase Auth so pre-invitation, invited, and admin users are visible), and `PUT /api/v1/user-management/users/{owner}/permissions` (allowing optimistic-concurrency toggling of `unlimited:gemini_quota:*` for any user, including the administrator's own account, while keeping `manage:users:*` strictly restricted to `FOLIOCREW_INVITATION_ADMIN_UID`).
- Added `POST /internal/v2/permissions/query` in `services/user-service/app/permission_internal.py`, authenticated with `X-FolioView-Contract: folioview.agent-workspace.v2.0` and Google OIDC workload tokens from `USER_TRUSTED_HUB_CALLERS`, `USER_PRIVATE_PORTFOLIO_CALLER`, and optional `USER_TRUSTED_PERMISSION_CALLERS`.
- Updated `/internal/v2/workspace-invitations/bind` in `services/user-service/app/workspace_invitations.py` to seed permissions only when absent without clobbering existing `unlimited:gemini_quota:*` flags, and updated admin invitation-request alert links in `services/user-service/app/workspace_invite_delivery.py` to point to `/users`.
- Enforced explicit `read` vs `write` vs `manage` checks across all private `user-service` endpoints (`main.py`, `watchlist.py`, `channel_follows.py`, `fx_follows.py`, `resource_api.py`, `private_resources/api.py`, and `workspace_invitations.py`) and registered `user_permissions` in `account_erasure.py`.
- Added idempotent backfill CLI `services/user-service/app/backfill_user_permissions.py` (`--dry-run` / `--apply`) and comprehensive unit tests in `services/user-service/tests/test_user_permissions.py`.
