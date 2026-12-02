# Shared Cloud Run service-level max scale and startup probe support

Date: 2026-12-01

## Summary

Extend the shared Cloud Run module and conditional configuration reconciler to optionally manage service-level `scaling.maxInstanceCount` and HTTP `startup_probe` settings without disturbing existing targets when omitted.

## Changes

- Added optional `service_max_instances` and `startup_probe_path` variables and validation in `infra/gcp/terraform/modules/cloud-run-service/variables.tf`.
- Updated `infra/gcp/terraform/modules/cloud-run-service/main.tf` to preserve exact configuration hashes when optional inputs are `null` and enforce postconditions when explicitly configured.
- Updated `infra/gcp/configure_cloud_run_service.py` and `infra/gcp/terraform/compatibility/fake_cloud_run.py` to conditionally reconcile `scaling` and HTTP `startupProbe` via ETag-guarded PATCHes while preserving unowned fields when omitted.
- Expanded unit and module tests in `infra/gcp/tests/test_configure_cloud_run_service.py` and `infra/gcp/terraform/modules/cloud-run-service/tests/service.tftest.hcl`.

## Validation

- Ran `terraform fmt`, isolated `infra/gcp/terraform_tools.py check` (including `ownership_check.py`), and root `npm run check`.
