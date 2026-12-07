# Pause main-branch plan triggers for disabled pipeline targets

Date: 2026-12-06

## Summary

Wire `plan_trigger_disabled = !each.value.enabled` in `infra/gcp/terraform/bootstrap/targets.tf` so Cloud Build pauses automatic `main`-branch `terraform-plan-*` builds while a staged target (`agent-hub`, `portfolio`) stays disabled in `pipeline.json`, preventing spurious red checks on `main` while preserving `terraform_pipeline.py`'s fail-closed guard.

## Changes

- Passed `plan_trigger_disabled = !each.value.enabled` to `module "target_execution"` and exposed `plan_trigger_disabled` on `output.target_execution` in `infra/gcp/terraform/bootstrap/targets.tf`.
- Updated `infra/gcp/terraform/bootstrap/tests/foundation.tftest.hcl`, `agent-hub.tftest.hcl`, and `portfolio-preparation.tftest.hcl` to verify active targets keep plan triggers enabled while disabled staged targets pause them.

## Validation

- Ran `.deployment/bin/terraform -chdir=infra/gcp/terraform/bootstrap fmt -check`, `npm run lint:infra`, `npm run format:check:infra`, `npm run test:infra` (371 passed), Prettier check, and `npm run security:scan` (full `bootstrap` Terraform tests execute in clean CI checkout without local `terraform.tfvars`).
