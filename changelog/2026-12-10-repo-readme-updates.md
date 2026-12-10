# Refresh repository, web, service, and infrastructure READMEs

Date: 2026-12-10

## Summary

Audit and refresh the repository's remaining `README.md` files (following the shared-contract README updates in PR #740) so every active entry point matches current multi-provider orchestration, BYOK/Gemini trial routing, service endpoints, CI selection rules, named Firestore databases, and Terraform configuration.

## Changes

- Root, scripts, and Web (`README.md`, `scripts/README.md`, `apps/web/README.md`): updated Workspace routes (`/resources/history`, `/privacy`), four-provider setup/execution summary (Muse MCP, ChatGPT Work/manual import/BYOK, Claude Routine `/fire` + pickup/BYOK, Gemini free-trial-first with personal `api_key` fallback), invitation controls, `--jobs` parallel backend test runner, third `.gitleaks.toml` allowlist exception, `workspace-admission` registration, and fixed the broken anchor link in `README.md`.
- Backend service entry points (`services/{agent-hub-service,user-service,portfolio-service,market-data-service,config-service,workspace-admission}/README.md`): documented current HTTP surfaces (`/mcp/v4`, `/oauth/v4`, four-provider summary/dispatch, BYOK KMS & Gemini trial-first preference, workspace invitations/access requests, `private-resources`, Portfolio `view/query` and 9 collections, Market/Config endpoint tables & startup warmup hooks, and `workspace-admission` handlers/limits).
- Infrastructure & Terraform (`infra/gcp/**` across 17 outdated READMEs): aligned Cloud Build default flags and CI selection table with all active targets, documented `trigger-v1` across the 6 non-Hub targets, isolated named Firestore databases (`market-cache`, `user-data`, `portfolio`, `agent-hub`, and `(default)` for Config only), warm capacities/min instances, opt-in Cloud Scheduler keep-warm jobs, Portfolio 13 opaque-field exemptions, paused plan triggers for staged disabled targets, v6 Web/User recovery fields, `vertex_ai_location = "global"`, `service_max_instances`, `startup_probe_path`, and `byok-credential-key` KMS access.

## Validation

- Formatted edited Markdown files with Prettier and verified `npm run format:check:web` passed cleanly.
- Verified all 44 `README.md` files pass relative link and heading-anchor checks (`0` broken links).
- Verified `npm run security:scan` (`0` findings), `npm run test:contracts` (`49/49` passing), and `npm run test:ci` (`124/124` passing, 3 emulator-only skipped) on local Node `v20.12.2`; full `Repository checks`, `Quality checks`, and `CodeQL` run in GitHub Actions CI.
