# Web workspace warm minimum instance configuration

Date: 2026-12-01

## Summary

Configure `market-web` to retain one warm instance (`min_instances = 1`) under Option A of `EPIC-011`, eliminating cold starts on workspace HTML delivery and `/api/private/*` proxy routes while preserving existing concurrency (`80`), memory (`512Mi`), and service-level cap (`2`).

## Changes

- Updated `module "web"` in `infra/gcp/terraform/envs/prod/web/main.tf` from `min_instances = 0` to `min_instances = 1`.
- Extended `infra/gcp/terraform/envs/prod/web/tests/adoption.tftest.hcl` to assert warm minimum capacity alongside existing adoption boundary invariants.

## Validation

- Ran `terraform fmt`, isolated `envs/prod/web` Terraform validation/tests, and root `npm run check`.
