# Add invite-only access strip, request dialog, and admin approval UI

Date: 2026-12-08

## Summary

Added the Web frontend and BFF proxy for invite-only access visibility and self-serve invitation requests, alongside an admin request approval/dismissal workflow in Settings.

## Changes

- **Web contracts & proxy (`apps/web/lib/workspace-invitations.ts`, `apps/web/lib/server/workspace-invitations.ts`, `apps/web/components/AuthProvider.tsx`)**:
  - Exported `INVITATION_REQUIRED_MESSAGE`, `WORKSPACE_INVITATION_REQUESTS`, request status/notification constants, and extended `invitationRoute` for authenticated admin `/requests` endpoints.
  - Added unauthenticated `POST /api/private/invitations/requests` handling gated by `FOLIOCREW_INVITATION_UI_ENABLED=1` and `FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED=1`, enforcing non-null same-origin verification, honeypot detection, strict Gmail/plain-text note checks, HMAC-hashed client `rateKey`, and Cloud Run OIDC forwarding to `POST /internal/v2/workspace-invitations/requests`.
  - Extended admin `/requests` GET/approve/dismiss/DELETE proxy handling with a `131_072`-byte cap and strict shape validation.
- **Unauthenticated invite-only UI (`WorkspaceAccessBanner`, `InvitationRequestDialog`, `WorkspaceShell`, `WorkspaceSidebar`, `AccountControls`, `PersonalWatchlist`)**:
  - Replaced the plain `nav.invitationRequired` text notice with `WorkspaceAccessBanner` positioned above `.index-strip`, supporting a dismissible default guest strip and auto-elevated warning states on denied Google sign-in or blocked private routes.
  - Added `InvitationRequestDialog` and secondary entry points in `AccountControls` and `PersonalWatchlist`, plus invite-required tooltips on locked sidebar items.
- **Admin management (`SettingsInvitations.tsx` + `.module.css`) & Landing page (`apps/web/landing/*`)**:
  - Added a Pending requests list above Invitations with approve & send, dismiss, delete record, requester note display, notification status, and local pending->approved sync.
  - Added a subtle trilingual `accessNote` below the landing page actions.
- **i18n & Tests**:
  - Added matching `en`, `zh`, and `zh-Hant` translations; extended `workspace-invitations.test.cjs`, added `workspace-access-banner.test.cjs`, and updated workspace shell test fixtures.

## Validation

- Ran `npm run format:web`, `npm run typecheck:web`, `npm run build:web`, `npm run lint`, `npm run security:scan`, `npm run format:check`, JSON translation leaf-key parity check across `en`/`zh`/`zh-Hant` (`2084` keys), and Node-20-compatible Web test suites (`workspace-invitations.test.cjs`, `workspace-access-banner.test.cjs`, `landing-page.test.cjs`, `auth-provider.test.cjs`, `workspace-resource-session.test.cjs`, `full-flow-workspace.test.cjs`: 118 tests passed).
- Full Node 24 `Web client` suite (including `i18n.test.cjs`, `market-data.test.cjs`, `workspace-sidebar.test.cjs`, `account-controls.test.cjs`, `settings-panel.test.cjs`) is verified on GitHub Actions CI.
