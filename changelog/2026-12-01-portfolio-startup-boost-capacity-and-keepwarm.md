# Portfolio startup CPU boost, 512Mi capacity, and opt-in OIDC keep-warm

- Date: 2026-12-01
- Target: `infra(portfolio)`
- Scope: Enable `startup_cpu_boost`, upgrade `portfolio-api` capacity (`512Mi`, `concurrency = 20`, `max_instances = 2`, `min_instances = 0`), and add opt-in authenticated Cloud Scheduler keep-warm in bootstrap.

## Summary

- Updated [envs/prod/portfolio/main.tf](../infra/gcp/terraform/envs/prod/portfolio/main.tf) with `local.service_configuration` to configure `512Mi` memory, `concurrency = 20`, `max_instances = 2`, `min_instances = 0`, and `startup_cpu_boost = true`, keeping `portfolio_boundary` at service-wide `max_instance_count == 12`.
- Added [bootstrap/portfolio-keepwarm.tf](../infra/gcp/terraform/bootstrap/portfolio-keepwarm.tf) (default disabled) to provision `fa-portfolio-keepwarm`, grant `roles/run.invoker` on private `portfolio-api`, and schedule an 8-minute (`*/8 * * * *`) OIDC `GET /health` check when enabled at the `service` stage.
- Expanded Terraform tests in [preparation.tftest.hcl](../infra/gcp/terraform/envs/prod/portfolio/tests/preparation.tftest.hcl) and [portfolio-preparation.tftest.hcl](../infra/gcp/terraform/bootstrap/tests/portfolio-preparation.tftest.hcl).
