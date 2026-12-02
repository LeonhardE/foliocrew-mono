# Web: Resolve Agent Link Origin Before Credential Verification

Date: 2026-12-02

## Summary

Fixes a race introduced in `WEB-047` on `/agents` where launching vault refresh and `/api/v3/provider-connections/{vault}/summary` before `GET /api/private/agent-link/config?version=2` settled could construct `PersistentExperienceController` with an empty `hubOrigin` (`""`) and fail `credentialOrigin` verification (`verification_failed` / "未能读取连接，请重试。") even though every network request returned `200 OK`.

## Changes

- Updated `apps/web/lib/persistent-experience-controller.ts` so `PersistentExperienceController` accepts live `hubOrigin` / `brandOrigin` getters and evaluates the current resolved origins at credential verification time.
- Updated `apps/web/components/usePersistentWorkspace.ts` to pass live `hubOrigin` / `brandOrigin` getters into `PersistentExperienceController` and wait for any in-flight `agent-link/config` resolution (`waitForHubOrigin`, failing closed if `originPending` completes without `hubOrigin`) after parallel `refreshVault` + `/summary` fetches and before inspecting active credentials.
- Added regression tests in `apps/web/tests/persistent-workspace-hook.test.cjs` covering progressive `hubOrigin`/`brandOrigin` resolution before and after `refreshVault`/`/summary` settle, as well as fail-closed handling when `originPending` ends with `hubOrigin === null`.

## Validation

- Ran `node --test apps/web/tests/persistent-workspace-hook.test.cjs`, `npm run check`, and `npm run build:web` with Node 24.
