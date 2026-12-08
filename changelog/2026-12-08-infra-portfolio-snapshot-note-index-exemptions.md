## Summary

- Exempted `noteCarrierJson` and `resourceRef` on `portfolio_snapshot_notes` from single-field Firestore indexing (`HIST-6a`) without configuring TTL or retention deletion.

## Scope (`infra(portfolio)`)

- Updated `infra/gcp/terraform/envs/prod/portfolio/storage.tf` (`local.unindexed_fields.portfolio_snapshot_notes`).
- Updated `infra/gcp/terraform/envs/prod/portfolio/tests/hub-trust.tftest.hcl` and `infra/gcp/terraform/envs/prod/portfolio/tests/preparation.tftest.hcl`.

## Verification

- Verified with `terraform fmt -check`, `terraform test`, `npm run format:check`, `npm run lint:infra`, `npm run security:scan`, and CI Terraform checks.
