# Add Firestore composite index for Portfolio snapshot history

Date: 2026-12-08

## Summary

Declare the Firestore composite index on `portfolio_snapshots` needed for bounded per-source revision-descending snapshot history pagination, and grant `datastore.indexes.create` to Portfolio's database configuration custom role without adding index deletion or entity access.

## Changes

- Added `composite_indexes.snapshots_by_source_revision` on `portfolio_snapshots` (`ownerSubject` ascending, `sourceId` ascending, `revision` descending) and exported `composite_indexes` in `infra/gcp/terraform/envs/prod/portfolio/storage.tf`.
- Passed `local.composite_indexes` to `module.database` in `infra/gcp/terraform/envs/prod/portfolio/main.tf`.
- Added `datastore.indexes.create` to `google_project_iam_custom_role.portfolio_database_configuration` in `infra/gcp/terraform/bootstrap/portfolio.tf` while retaining denials on `datastore.indexes.delete`, DB creation/deletion, TTL, and entity content access.
- Added Terraform plan assertions in `infra/gcp/terraform/bootstrap/tests/portfolio-preparation.tftest.hcl` and `infra/gcp/terraform/envs/prod/portfolio/tests/preparation.tftest.hcl`, and updated `infra/gcp/terraform/envs/prod/portfolio/README.md`.

## Validation

- Formatted Terraform files with `terraform fmt` and validated/tested `bootstrap` and `envs/prod/portfolio` roots offline.
- Ran `npm run security:scan`, `npm run lint:infra`, `npm run test:infra`, `npm run test:ci`, and `npm run format:check`.
