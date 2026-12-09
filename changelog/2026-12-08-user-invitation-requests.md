# Add workspace invitation request intake, admin alert, and approval API

Date: 2026-12-08

## Summary

Added isolated User Service endpoints and storage so unauthenticated visitors can submit a primary Gmail invitation request (proxied from Web), notify the workspace administrator by email without hardcoding the admin email or adding new secrets, and let the administrator approve or dismiss requests from Settings.

## Changes

- Added `services/user-service/app/workspace_invitation_requests.py` with separate `user_workspace_invitation_requests` and `user_workspace_invitation_request_quotas` Firestore collections, strict primary-Gmail and bounded plain-text note validation, zero-enumeration `202` handling for already invited or joined accounts, per-client hourly rate limits, 7-day notification cooldowns, a 20/day global alert cap, and dynamic admin email resolution via `FOLIOCREW_INVITATION_ADMIN_UID`.
- Extended `services/user-service/app/workspace_invite_delivery.py` with `send_invitation_request_alert` reusing the domain-scoped Resend sender (`invites@foliocrew.app`) and staging-origin safeguards.
- Wired `POST /internal/v2/workspace-invitations/requests` (protected by `require_owner_proxy`) and admin `/api/v1/workspace-invitations/requests` list/approve/dismiss/delete endpoints in `services/user-service/app/workspace_invitations.py`.
- Updated `services/user-service/app/account_erasure.py` to inventory, erase, and report delivery references for `user_workspace_invitation_requests`.
- Added unit tests in `services/user-service/tests/test_workspace_invitation_requests.py`.

## Validation

- Ran the User Service test suite (`test_workspace_invitation_requests.py` and existing service tests), shared/service Python suites, `npm run test:contracts`, `npm run security:scan`, `npm run lint`, `npm run test:infra`, `npm run test:ci`, and `npm run format:check`.
- Full Node 24 checks are verified on GitHub Actions CI.
