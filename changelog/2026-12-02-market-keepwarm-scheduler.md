# Market opt-in keep-warm Cloud Scheduler job

- Date: 2026-12-02
- Target: `infra(market)`
- Scope: Add opt-in 8-minute Cloud Scheduler `/health` keep-warm job for `market-api` in bootstrap.

## Summary

- Added [bootstrap/market-keepwarm.tf](../infra/gcp/terraform/bootstrap/market-keepwarm.tf) (`market_keepwarm_enabled = false` by default) to schedule an 8-minute (`*/8 * * * *`) `GET /health` ping on `market-api`, and registered `market_keepwarm_enabled` / `market_service_uri` in [test_deployment_profile.py](../infra/gcp/tests/test_deployment_profile.py).
- Added default-disabled and opt-in-enabled Terraform tests in [foundation.tftest.hcl](../infra/gcp/terraform/bootstrap/tests/foundation.tftest.hcl).
