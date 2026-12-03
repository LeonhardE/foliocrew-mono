# Allow Vertex AI global location for Gemini starter trial

Date: 2026-12-03

## Summary

Allow `vertex_ai_location = "global"` in the Agent Hub production Terraform configuration and operator input validation so `agent-hub-api` can target Vertex AI's global Gemini endpoint (`aiplatform.googleapis.com`).

## Changes

- Updated `var.vertex_ai_location` validation in `infra/gcp/terraform/envs/prod/agent-hub/byok-vertex.tf` and `operator_inputs.py` to accept `"global"` alongside lowercase Google Cloud region names.
- Updated Terraform tests in `infra/gcp/terraform/envs/prod/agent-hub/tests/preparation.tftest.hcl` and Python operator input tests in `infra/gcp/tests/test_agent_hub_operator_inputs.py`.

## Validation

- Verified `.deployment/bin/terraform fmt -check -recursive infra/gcp/terraform`, `python3 -m unittest infra/gcp/tests/test_agent_hub_operator_inputs.py`, `python3 infra/gcp/terraform_tools.py check --terraform .deployment/bin/terraform`, `npm run format:check:web`, `npm run lint`, and `npm run security:scan`.
