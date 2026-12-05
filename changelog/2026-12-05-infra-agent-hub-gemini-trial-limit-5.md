# Raise Terraform default Gemini trial user monthly limit to 5

Date: 2026-12-05

## Summary

Align the `agent-hub` Terraform root defaults, operator input validator, documentation, and unit/Terraform test fixtures with the updated `5` runs per-user monthly Vertex AI Gemini starter trial ceiling.

## Changes

- Updated `gemini_trial_user_monthly_limit` default from `3` to `5` in `infra/gcp/terraform/envs/prod/agent-hub/byok-vertex.tf`, `operator_inputs.py`, `terraform.tfvars.example`, and `README.md`.
- Updated Terraform assertions and operator-input unit test fixtures in `infra/gcp/terraform/envs/prod/agent-hub/tests/preparation.tftest.hcl` and `infra/gcp/tests/test_agent_hub_operator_inputs.py`.

## Validation

- Ran `npm run lint:infra`, `npm run format:check:infra`, `npm run test:infra` (371 passed), Prettier check, `terraform fmt -check`, `terraform test` (56 passed), and `npm run security:scan`.
