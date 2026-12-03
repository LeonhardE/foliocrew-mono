# WEB-049 Task Center four-agent execution, per-task/per-run model selection, and free fallbacks

Date: 2026-12-03

## Summary

Completed Task Center execution and result support across all four providers (`Muse`, `ChatGPT`, `Claude`, `Gemini`), adding per-task and per-manual-run execution route and model selection, on-demand server-sealed agent key custody strictly for unattended BYOK/Trial schedules, capability-aware progress and localized pickup phrases, Gemini zero-quota guardrails, one-click `needs_owner_consent` holdings approval at `/tasks#task/{taskId}`, and the ChatGPT Free (`$0`) local closed loop.

## Changes

- **Closed Owner proxy & transport (`apps/web/lib/persistent-owner-routes.ts`, `apps/web/lib/server/task-center-owner.ts`, `apps/web/components/AuthProvider.tsx`)**:
  - Allowed and contract-validated `POST /api/v3/task-center/{vault}/tasks/{task}/byok-run`, `GET .../byok-results/{result}`, `POST .../local-report-import`, and `GET .../local-report-imports/{result}`.
- **Owner Worker crypto & encrypted storage (`apps/web/lib/encrypted-persistent.ts`, `apps/web/lib/encrypted-core.ts`, `apps/web/lib/encrypted-vault-engine.ts`, `apps/web/lib/encrypted-vault.ts`, `apps/web/components/useHoldingsWorkspace.ts`)**:
  - Added optional `executionRoute` and `modelId` fields to `set_assignment` and `manual_intent` controls.
  - Sealed slot-generated agent keypairs under the Owner's device wrapping key and added `prepareServerSealedAgentKeys` for on-demand sealing only when unattended BYOK/Trial schedules are enabled.
  - Added `prepareLocalReportImport`, `openLocalReportImportResult`, `openByokResult`, and exposed `openHoldingsSnapshot`.
- **Task Results (`apps/web/lib/task-result-reader.ts`, `apps/web/components/useTaskResults.ts`, `apps/web/components/TaskResultsPanel.tsx`)**:
  - Added support for `kind: "byok"` and `kind: "local_import"`, `manual_local_import` trigger attribution, all four providers, and executed `modelId` display in result cards and reader headers.
- **Task Center execution & fallbacks (`apps/web/lib/task-execution-helpers.ts`, `apps/web/lib/persistent-experience-controller.ts`, `apps/web/components/usePersistentWorkspace.ts`, `apps/web/components/useTaskCenter.ts`, `apps/web/components/TaskCenterPanel.tsx`, `apps/web/components/TaskCenterPanel.module.css`, `apps/web/messages/{en,zh,zh-Hant}.json`)**:
  - Added `0..4` provider assignment, dual-track `mcp` default pre-selection, per-task and per-manual-run route/model pickers (disabling `paid_tier_required` models), live client-side input decryption for stateless manual BYOK/Trial runs without uploading `serverSealedAgentKeys`, concise scheduled-holdings risk notice with `/privacy` link + key wipe on revert, capability-aware progress & localized copyable pickup phrases, Gemini zero-quota guardrails, one-click `needs_owner_consent` holdings approval banner, and ChatGPT Free (`$0`) packet copy + encrypted report import.
- **Tests (`apps/web/tests/four-provider-task-center.test.cjs`, `apps/web/tests/resource-library-helpers.cjs`)**:
  - Added unit tests covering trilingual key parity, closed proxy validation, execution helpers, 4-provider result reader/UI, local report import Worker crypto round-trip, manual BYOK override without scheduled risk notice, consent banner, and ChatGPT Free fallback.

## Validation

- Ran `npm run typecheck:web` (pass).
- Ran `node --test apps/web/tests/four-provider-task-center.test.cjs` (all tests pass).
- Ran `npm run format:check:web`, `npm run lint`, and `npm run security:scan` (pass).
