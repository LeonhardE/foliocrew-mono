# Prefer Gemini Platform Free Trial Quota Ahead of Personal API Key in Web UI

Date: 2026-12-10

## Summary

Updates the web task center and agents panel so users with both a personal Gemini API key and remaining monthly free trial quota default to using their free trial quota first, automatically falling back to `api_key` when quota reaches zero while still respecting explicit `api_key` overrides.

## Changes

- Updated `resolveAvailableRoutes` and `defaultExecutionRoute` in `apps/web/lib/task-execution-helpers.ts` to keep `"platform_trial"` selectable alongside `"api_key"` for Gemini, pre-select `"platform_trial"` whenever remaining quota > 0 and no explicit override exists, and automatically fall back to `"api_key"` when trial quota is exhausted.
- Updated `PersistentAgentsPanel.tsx` fallback `activeRoute` selection to match trial-first precedence when free quota remains.
- Added unit tests in `apps/web/tests/four-provider-task-center.test.cjs` covering dual-track route resolution, quota-based precedence, explicit `api_key` preservation, and exhaustion fallback.

## Validation

- Ran `npm run typecheck:web` and Prettier formatting checks locally (with full Node 24 `npm run check`, `npm run test:web`, and CodeQL verified via CI).
