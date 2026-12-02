# Config capacity upgrade and opt-in keep-warm

- Date: 2026-12-01
- Target: `infra(config)`
- Scope: Upgrade `config-api` capacity (`512Mi`, `concurrency = 20`, `service_max_instances = 2`, `min_instances = 0`) and add opt-in Cloud Scheduler keep-warm in bootstrap.

## Summary

- Updated [envs/prod/config/main.tf](../infra/gcp/terraform/envs/prod/config/main.tf) with `local.service_configuration` (`512Mi`, `concurrency = 20`, `service_max_instances = 2`, `min_instances = 0`, `startup_cpu_boost = true`) and relaxed `config_boundary` to accept `max_instance_count` in `[1, 2]`.
- Added [bootstrap/config-keepwarm.tf](../infra/gcp/terraform/bootstrap/config-keepwarm.tf) (`config_keepwarm_enabled = false` by default) to schedule an 8-minute (`*/8 * * * *`) `GET /health` ping on `config-api`, and registered `config_keepwarm_enabled` / `config_service_uri` in [test_deployment_profile.py](../infra/gcp/tests/test_deployment_profile.py).
- Updated Terraform tests in [adoption.tftest.hcl](../infra/gcp/terraform/envs/prod/config/tests/adoption.tftest.hcl) and [foundation.tftest.hcl](../infra/gcp/terraform/bootstrap/tests/foundation.tftest.hcl).
