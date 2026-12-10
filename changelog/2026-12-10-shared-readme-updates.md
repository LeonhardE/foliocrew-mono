# Refresh shared contract and common library READMEs

Date: 2026-12-10

## Summary

Synchronize the shared browser contract and common Python package READMEs with the currently shipped schema snapshots, batch task-activation contracts, startup warmup helpers, private-authority delegation profile, and Node/Python interop scripts.

## Changes

- `packages/encrypted-workspace/README.md` and `packages/encrypted-workspace/integrity.json`: updated schema snapshot counts (`147 $defs` across 10 merged schema files plus `private_resources.json`), documented optional `Registry.load(..., transferProof?)`, four-provider orchestration exports, and batch activation / executor readiness contracts, and refreshed the `README.md` SHA-256 entry in `integrity.json`.
- `services/common/README.md`: documented `folioview-private-authority+jwt`, `folioview_shared.warmup` and `max_age=7200` CORS caching, added links to the four-provider and batch-activation contracts, and fixed spacing typos.
- `services/common/folioview_shared/encrypted/README.md`: added shipped modules (`batch_activation`, `private_resources`, `legacy_archive`, `key_renewal`, `markdown_links`, and domain schema modules) and `MAX_BATCH_ACTIVATION_BYTES`, refined archival phrasing, and linked the latest `persistent-content.md` sections.
- `services/common/tests/interop/README.md`: documented all six interop scripts (`node_vectors.mjs`, `persistent_content.mjs`, `agent_credential_vectors.py`, `agent_credential_vectors.mjs`, `private_display_names.mjs`, `valuation_intl.mjs`), `FOLIOVIEW_INTEROP_MODULES`/`FOLIOVIEW_NODE_BIN` coverage in `test_persistent_content_interop.py`, and CI's Node setup for dependency-free scripts.

## Validation

- Local checks passed on macOS (`Node v20.12.2`): `npm run format:check` (Prettier + `ruff format`: 519 + 71 files), `npm run security:scan` (`0` findings), `npm run lint` (`typecheck:web`, `lint:api`, `lint:infra`), `npm run test:contracts` (`49/49`), `npm run test:infra` (`371/371`), `npm run test:ci` (`124/124`, 3 emulator-only skipped), `services/common` (`419/419`), `user-service`, `market-data-service`, `config-service`, `portfolio-service` (`238/238`), `workspace-admission` (`7/7`), and 44-README relative link/anchor validation (`0` broken links in touched files).
- Full Node `24.12.0` checks (`Repository checks`, `Web client`, `Service checks`, `Terraform checks`, `Quality checks`, `CodeQL`) run in GitHub Actions CI before merge.
