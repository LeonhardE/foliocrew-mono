# Agent Hub capacity upgrade (512Mi, concurrency 20, max_instances 2)

- Date: 2026-12-02
- Target: `infra(agent-hub)`
- Scope: Upgrade `agent-hub-api` Cloud Run capacity in `infra/gcp/terraform/envs/prod/agent-hub/main.tf` without enabling `min_instances`.

## Summary

- Updated `local.service_configuration` in [envs/prod/agent-hub/main.tf](../infra/gcp/terraform/envs/prod/agent-hub/main.tf) to `memory = "512Mi"`, `concurrency = 20`, and `max_instances = 2` while retaining `min_instances = 0` and `startup_cpu_boost = true`.
- Updated the capacity assertions in [preparation.tftest.hcl](../infra/gcp/terraform/envs/prod/agent-hub/tests/preparation.tftest.hcl).
