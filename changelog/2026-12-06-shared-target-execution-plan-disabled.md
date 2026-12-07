# Allow pausing target-execution main-branch plan triggers

Date: 2026-12-06

## Summary

Add an optional `plan_trigger_disabled` input (default `false`) and matching output to the shared `target-execution` Terraform module so automatic `main`-branch `terraform-plan-*` Cloud Build triggers can be paused cleanly while a staged target remains disabled in `pipeline.json`, without changing `terraform_pipeline.py`'s fail-closed enforcement.

## Changes

- Added `plan_trigger_disabled` (default `false`) in `infra/gcp/terraform/modules/target-execution/variables.tf` and wired `disabled = var.plan_trigger_disabled` onto `google_cloudbuild_trigger.plan` in `main.tf`.
- Exported `plan_trigger_disabled` in `infra/gcp/terraform/modules/target-execution/outputs.tf` and documented it in `README.md`.
- Updated `infra/gcp/terraform/modules/target-execution/tests/execution.tftest.hcl` to verify both default enabled state and pausing via `plan_trigger_disabled = true`.

## Validation

- Ran `.deployment/bin/terraform -chdir=infra/gcp/terraform/modules/target-execution fmt -check`, `.deployment/bin/terraform -chdir=infra/gcp/terraform/modules/target-execution test`, `npm run lint:infra`, `npm run format:check:infra`, `npm run test:infra`, Prettier check, and `npm run security:scan`.
