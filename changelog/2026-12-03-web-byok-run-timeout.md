# Extend proxy and client timeouts for byok-run execution

Date: 2026-12-03

## Summary

Synchronous BYOK and Gemini Platform Trial executions (`POST /api/v3/task-center/{vault}/tasks/{task}/byok-run`) allow up to 45s in `agent-hub-service`, while `market-web`'s owner proxy (`hub-owner.ts`) timed out requests at 12s (`fv_proxy_total;dur=12002.050 -> HTTP 503`) and `useTaskCenter.ts` aborted client-side requests at 14s. BYOK key/model probes (`PUT .../byok` and `POST .../byok/refresh-models`) also benefited from an extended 25s upstream budget.

## Changes

- Added `isByokRunWrite`, `isByokModelProbe`, `BYOK_RUN_PROXY_MS` (75s), `BYOK_RUN_CLIENT_MS` (80s), and `BYOK_PROBE_PROXY_MS` (25s) in `apps/web/lib/persistent-owner-routes.ts`.
- Updated `createHubProxy` in `apps/web/lib/server/hub-owner.ts` to assign `BYOK_RUN_PROXY_MS` to exact `/byok-run` POST requests and `BYOK_PROBE_PROXY_MS` to exact BYOK key/model probe requests.
- Updated `useTaskCenter.ts` (`apps/web/components/useTaskCenter.ts`) to assign `BYOK_RUN_CLIENT_MS` to exact `/byok-run` POST requests.
- Added route budget regression assertions in `apps/web/tests/task-center-owner-proxy.test.cjs`.

## Validation

- Formatted with Prettier and ran `node --test apps/web/tests/task-center-owner-proxy.test.cjs apps/web/tests/four-provider-task-center.test.cjs`, `npm run format:check`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan` locally (full `test:web` suite runs on Node >= 24.12.0 in CI).
