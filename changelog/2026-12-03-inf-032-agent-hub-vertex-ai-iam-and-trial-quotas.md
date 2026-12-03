# Agent Hub Vertex AI IAM, BYOK KMS key, and conservative trial quotas (`INF-032`)

Date: 2026-12-03

## Summary

Implements EPIC-012 / `INF-032` as a single-target `infra(agent-hub)` configuration change across `infra/gcp/terraform/envs/prod/agent-hub/` and `infra/gcp/terraform/bootstrap/` while keeping all new runtime flags default-off (`"0"` / `"none"`), adding zero new Cloud Run services, service accounts, warm instances (`min_instances = 0`), or Cloud Scheduler jobs, and performing zero live `terraform apply`.

## Changes

- **Agent Hub Business Root (`infra/gcp/terraform/envs/prod/agent-hub/`)**
  - Added `byok-vertex.tf` and wired `local.byok_vertex_environment` in `main.tf` to provision the dedicated 90-day auto-rotating symmetric CryptoKey `byok-credential-key` on the existing `folioview-agent-hub` KeyRing (`purpose = "ENCRYPT_DECRYPT"`, `rotation_period = "7776000s"`) and inject `HUB_BYOK_KMS_KEY_NAME`, `HUB_BYOK_DISPATCH_ENABLED="0"`, `HUB_GEMINI_TRIAL_ENABLED="0"`, `HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT="3"`, `HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT="60"`, `HUB_GEMINI_TRIAL_MODEL="gemini-4-hydrogen"`, `HUB_VERTEX_AI_PROJECT`, and `HUB_VERTEX_AI_LOCATION`.
  - Expanded `agent_clients` provider validation in `variables.tf` and `operator_inputs.py` to support all four providers (`muse`, `chatgpt`, `claude`, `gemini`) and validated all six BYOK/trial operator inputs as protected fields.
- **Bootstrap IAM, Cloud Quotas & Billing Guardrails (`infra/gcp/terraform/bootstrap/agent-hub-vertex-byok.tf`)**
  - Added staged opt-in (`agent_hub_vertex_byok_stage = "none" | "prepare" | "active"`) to enable `aiplatform.googleapis.com` and Cloud KMS Audit Logs (`ADMIN_READ`, `DATA_READ`, `DATA_WRITE`), grant `roles/aiplatform.user` and `roles/cloudkms.cryptoKeyEncrypterDecrypter` (on `byok-credential-key`) exclusively to `agent-hub-api`'s runtime service account, and configure optional GCP Cloud Quotas RPM/RPD caps and project/Vertex billing ceiling budgets (`<= 40 USD` total / `<= 1 USD` Vertex trial default).

## Validation

- Added Terraform `plan` tests in `infra/gcp/terraform/envs/prod/agent-hub/tests/preparation.tftest.hcl` and `infra/gcp/terraform/bootstrap/tests/agent-hub.tftest.hcl`.
- Added Python unit tests in `infra/gcp/tests/test_agent_hub_operator_inputs.py` and updated `infra/gcp/tests/test_deployment_profile.py`.
- Verified locally with `npm run format:infra`, `npm run lint`, `npm run format:check`, `npm run security:scan`, `npm run test:infra`, and `npm run test:ci`, plus CI `Terraform checks`.
