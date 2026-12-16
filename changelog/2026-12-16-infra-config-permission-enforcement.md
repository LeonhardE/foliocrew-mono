# Configure settings permission enforcement on config-api

Date: 2026-12-16
Scope: infra(config)

## Summary

Added the optional `user_permission_origin` and `enforce_permissions` Terraform variables and consumer marker (`permission-enforcement.consumer.json`) to `infra/gcp/terraform/envs/prod/config/` to roll out `USER_PERMISSION_ORIGIN` and `FOLIOCREW_ENFORCE_PERMISSIONS=1` on `config-api` with zero new cloud resources.

## Details

- Added `infra/gcp/terraform/envs/prod/config/permission-enforcement.tf` validating an exact numbered `user-api` origin in Config's region and requiring `user_permission_origin` whenever `enforce_permissions = true`.
- Updated `infra/gcp/terraform/envs/prod/config/main.tf` to merge `local.permission_enforcement_environment` into `local.environment` and added `permission-enforcement.consumer.json`.
- Extended `infra/gcp/terraform/envs/prod/config/tests/adoption.tftest.hcl` and `infra/gcp/terraform/envs/prod/config/README.md` covering default omission, opt-in injection, and invalid origin / missing origin rejections.
