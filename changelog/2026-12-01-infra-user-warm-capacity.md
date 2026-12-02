# User service warm minimum instance and concurrency configuration

Date: 2026-12-01

## Summary

Configure `user-api` for zero-cold-start warm capacity within Option A of `EPIC-011`, eliminating the 5.43 s cold starts that risked exceeding `workspace-before-sign-in` blocking timeouts.

## Changes

- Updated `module "user"` in `infra/gcp/terraform/envs/prod/user/main.tf` to set `memory = "512Mi"`, `min_instances = 1`, `concurrency = 20`, and `service_max_instances = 2`.
- Updated `data.google_cloud_run_v2_service.user_boundary` to allow transitioning service-wide `max_instance_count` from `1` to `2` while keeping ownership guards intact.
- Updated `infra/gcp/terraform/envs/prod/user/tests/adoption.tftest.hcl`.

## Validation

- Ran `terraform fmt`, isolated `terraform_tools.py check`, and root `npm run check`.
