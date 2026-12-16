# Support user permission caller and config enforcement projections

Date: 2026-12-16
Scope: repo

## Summary

Added deployment profile projection support for User internal permission query callers (`userPermissionCallers` -> `permission_callers`) and Config permission enforcement (`enforcePermissions` -> `user_permission_origin` + `enforce_permissions`), while compacting `userHubTrust.hubDeployment` to preserve Cloud Build's 4000-byte substitution limit.

## Details

- Extended `infra/gcp/deployment_profile.py` with `user_hub_reference`, backward-compatible compact `hubDeployment` validation in `validate_user_hub_trust`, strict disjoint identity validation for `userPermissionCallers` and `enforcePermissions` in `validate_target`/`terraform_inputs`, and `add_user_permission_callers` / `enable_config_permission_enforcement` helpers.
- Updated `infra/gcp/terraform_pipeline.py` `registry()` to require `user-permission-callers.consumer.json` on `user` when `userPermissionCallers` is projected and `permission-enforcement.consumer.json` on `config` when `enforcePermissions` is projected.
- Added unit tests in `infra/gcp/tests/test_permission_deployment_projection.py`.
