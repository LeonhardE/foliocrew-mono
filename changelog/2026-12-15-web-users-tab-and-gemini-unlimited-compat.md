# Standalone Users tab, user directory permissions UI, and geminiTrial.unlimited compatibility

Date: 2026-12-15

## Summary

Separated user administration out of Settings into a dedicated `/users` workspace tab above Market gated by `manage:users:*`, added the all-users directory with dynamic `unlimited:gemini_quota:*` toggling, and updated Web `GeminiTrialQuota` DTO validators and UI copy to support optional `unlimited?: boolean` ahead of Hub enforcement.

## Changes

- Added `apps/web/lib/user-management.ts`, the same-origin BFF proxy `apps/web/lib/server/user-management.ts`, and `apps/web/app/api/private/user-management/[[...path]]/route.ts` for closed-schema user directory listing (`GET /api/v1/user-management/users`) and optimistic-concurrency permission updates (`PUT /api/v1/user-management/users/{owner}/permissions`).
- Updated `apps/web/components/AuthProvider.tsx` to load `GET /api/v1/permissions/me` upon verified sign-in, fail closed on invalid responses, expose `permissions`, `permissionsLoaded`, `canManageUsers`, `hasUnlimitedGeminiQuota`, and `refreshPermissions`, and allowlist the new user-management routes.
- Added `/users` (`apps/web/app/(workspace)/users/page.tsx`) immediately above Markets in `apps/web/components/WorkspaceSidebar.tsx` when `manage:users:*` is held, guarded `/users` in `apps/web/components/WorkspaceShell.tsx` to fall back to `/market` without triggering Passkey vault unlock, moved invitation and user management into `apps/web/components/UserManagementPanel.tsx` (hiding implicit `manage:users:*` while permitting dynamic `unlimited:gemini_quota:*` toggles on any row including the administrator's own row), and removed `SettingsInvitations` from `apps/web/components/SettingsPanel.tsx`.
- Updated `apps/web/lib/connection-summary.ts`, `apps/web/lib/server/task-center-owner.ts`, `apps/web/lib/task-execution-helpers.ts`, `apps/web/components/PersistentAgentsPanel.tsx`, and `apps/web/components/TaskCenterPanel.tsx` for optional `geminiTrial.unlimited` compatibility, with synchronized English, Simplified Chinese, and Traditional Chinese translations in `apps/web/messages/{en,zh,zh-Hant}.json`.
- Added unit tests in `apps/web/tests/user-management.test.cjs` and expanded `apps/web/tests/auth-provider.test.cjs` and `apps/web/tests/workspace-sidebar.test.cjs`.

## Validation

- Verified formatting and full repository checks (`npm run check`) including TypeScript, lint, Web unit tests, i18n leaf-key parity, and Next.js production build.
