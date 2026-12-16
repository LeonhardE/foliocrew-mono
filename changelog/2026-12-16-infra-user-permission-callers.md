# Allowlist internal permission query callers on user-api

Date: 2026-12-16
Scope: infra(user)

## Summary

Added the optional `permission_callers` Terraform variable and consumer marker (`user-permission-callers.consumer.json`) to `infra/gcp/terraform/envs/prod/user/` so `user-api` can allowlist additional same-project callers (such as `config-api`) on `/internal/v2/permissions/query` via `USER_TRUSTED_PERMISSION_CALLERS` with zero new cloud resources.

## Details

- Added `infra/gcp/terraform/envs/prod/user/permission-callers.tf` with strict validation (1–4 callers, numeric Google subject IDs, same-project service-account emails disjoint from `user-api`, Hub, Web, Portfolio, and `workspace-admission`, and requiring `hub_trust.USER_SERVICE_AUDIENCE`).
- Merged `local.permission_callers_environment` into `local.environment` in `infra/gcp/terraform/envs/prod/user/main.tf` and added `user-permission-callers.consumer.json`.
- Extended `infra/gcp/terraform/envs/prod/user/tests/hub-trust.tftest.hcl` and `infra/gcp/terraform/envs/prod/user/README.md` with positive and negative plan assertions.
