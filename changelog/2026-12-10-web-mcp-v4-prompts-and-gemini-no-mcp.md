# Migrate all agent prompts to MCP v4 and remove Gemini MCP connection UI

Date: 2026-12-10

## Summary

Updated all web onboarding, ChatGPT Work, and Task Center prompts to MCP v4 (`/mcp/v4` with `list_due_runs`, `begin_task_run`, `read_task_inputs`, and `submit_task_report`) with zero hardcoded `/mcp/v3` endpoints or legacy tool names, and removed the unsupported Gemini MCP connect button, dialog, and `"mcp"` execution route fallback.

## Changes

- Updated `apps/web/components/PersistentAgentsPanel.tsx`:
  - Routed all MCP connector dialogs (Muse, ChatGPT, Claude) to `/mcp/v4` and always displayed `workSubscriptionPromptV4` in the ChatGPT Work drawer.
  - Suppressed the MCP connect/reauthorize action and modal for Gemini, promoted `"Start free Gemini trial"` (`geminiTrialEnable`) to the primary button when unconfigured, and excluded `"mcp"` from Gemini's active route and route selector.
- Updated `apps/web/lib/task-execution-helpers.ts` and `apps/web/components/TaskCenterPanel.tsx`:
  - Excluded `"mcp"` from `resolveAvailableRoutes` for Gemini and defaulted Gemini fallback routes to `"platform_trial"`.
  - Removed the legacy `/mcp/v3` toggle in the Muse checklist and ensured manual and scheduled Muse prompts always render MCP v4 instructions.
- Updated `apps/web/messages/{en,zh,zh-Hant}.json` and `apps/web/docs/agent-integration.md`:
  - Migrated `museConnectionPrompt`, `museConnectionPromptWithClient`, `chatgptConnectHelp`, `chatgptConnectionPrompt`, `workSubscriptionPrompt`, `museManualPrompt`, `museManualPromptV4`, `museSchedulePrompt`, and `readiness.museConciseScheduledPrompt` to MCP v4.
  - Removed `geminiConnectHelp`, `geminiConnectionPrompt`, and `museLegacyToggle`; removed `"switch to MCP"` from `gemini_trial_exhausted`; fixed `claudeRoutineCurlPlaceholder` to `https://api.anthropic.com/...`.
- Updated unit tests in `apps/web/tests/i18n.test.cjs`, `persistent-experience-ui.test.cjs`, `four-provider-agents-ui.test.cjs`, `task-center-ui.test.cjs`, and `four-provider-task-center.test.cjs`.

## Validation

- Ran `git grep -n "mcp/v3" apps/` (0 matches).
- Ran `npm run check` and `npm run build:web` with Node v24.22.3 from repository root.
