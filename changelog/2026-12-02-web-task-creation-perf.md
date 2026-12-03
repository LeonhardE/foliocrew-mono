# Streamline new task creation and persistent agent activation

Date: 2026-12-02

## Summary

Reduce round trips and eliminate redundant serial waits during new task creation,
schedule setup, and persistent agent activation across `apps/web`.

## Changes

- Allow read-only `GET /api/v2/persistent-agents/{vault}/{connection}/activation-context`
  in `apps/web/lib/persistent-owner-routes.ts` and validate its closed contract in
  `apps/web/lib/server/persistent-owner-contracts.ts`.
- Update `PersistentExperienceController` in
  `apps/web/lib/persistent-experience-controller.ts` to read `/activation-context`
  (falling back automatically to separate legacy endpoints on `not_found`), reuse a
  caller-supplied task `packet`, overlap `context()` with task/catalogue/vault checks,
  skip re-publishing resources already confirmed by the server, and batch unconfirmed
  resource reads with one shared post-read `catalogue` check.
- Avoid duplicate task decryption in `apps/web/components/useTasks.ts` when readback
  matches the saved packet and expose `selectedPacket` for immediate activation reuse.
- Support `preferCombined` in `apps/web/components/useTaskCenter.ts` so post-activation
  refresh uses `POST /detail/query` when available.
- Update `apps/web/components/TaskCenterPanel.tsx` to skip the unnecessary legacy
  `/authority` fetch on brand-new `taskVersion === 1` tasks, parallelize non-new
  task-center + authority checks when needed, prefetch the provider slot concurrently
  with `approveTask`, and reload with `preferCombined`.

## Validation

- Run targeted task creation, controller, proxy, and owner contract tests.
- Run `npm run check` and `npm run build:web` with Node 24.
