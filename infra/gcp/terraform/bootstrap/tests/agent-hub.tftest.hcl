# Reuse original imported-object test snapshots; no live reads or state mutation.
mock_provider "google" {
  override_during = plan

  mock_resource "google_service_account" {
    defaults = {
      id     = "projects/demo-folio-alpha/serviceAccounts/mock-runtime@demo-folio-alpha.iam.gserviceaccount.com"
      email  = "mock-runtime@demo-folio-alpha.iam.gserviceaccount.com"
      member = "serviceAccount:mock-runtime@demo-folio-alpha.iam.gserviceaccount.com"
    }
  }
}

run "retention_has_no_default_iam_or_scheduler_dependency" {
  command = plan
  assert {
    condition = (
      length(module.agent_hub_retention_identity) == 0 &&
      length(module.agent_hub_retention_database) == 0 &&
      length(google_project_service.agent_hub_scheduler) == 0 &&
      length(google_cloud_run_v2_job_iam_member.agent_hub_retention_trigger) == 0
    )
    error_message = "Retention must be opt-in."
  }
}
run "retention_prepare_provisions_only_database_worker_and_trigger_identity" {
  command = plan
  variables {
    agent_hub_provisioning_stage = "service"
    agent_hub_retention_stage    = "prepare"
  }
  assert {
    condition = (
      toset(keys(module.agent_hub_retention_identity)) == toset(["worker", "trigger"]) &&
      module.agent_hub_retention_database[0].database_resource_name == "projects/demo-folio-alpha/databases/agent-hub" &&
      toset(keys(module.agent_hub_retention_database[0].grants)) == toset(["worker"]) &&
      module.agent_hub_retention_database[0].grants.worker.role == "roles/datastore.user" &&
      module.agent_hub_retention_database[0].grants.worker.member == "serviceAccount:fa-hub-retention-worker@demo-folio-alpha.iam.gserviceaccount.com" &&
      google_project_service.agent_hub_scheduler[0].service == "cloudscheduler.googleapis.com" &&
      !google_project_service.agent_hub_scheduler[0].disable_on_destroy &&
      length(google_cloud_run_v2_job_iam_member.agent_hub_retention_trigger) == 0
    )
    error_message = "Preparation should limit data access to the Hub database and postpone the job grant until the job exists."
  }
}
run "retention_invoker_granted_on_one_job" {
  command = plan
  variables {
    agent_hub_provisioning_stage = "service"
    agent_hub_retention_stage    = "invoker"
  }
  assert {
    condition = (
      google_cloud_run_v2_job_iam_member.agent_hub_retention_trigger[0].name == "agent-hub-task-retention" &&
      google_cloud_run_v2_job_iam_member.agent_hub_retention_trigger[0].role == "roles/run.invoker" &&
      google_cloud_run_v2_job_iam_member.agent_hub_retention_trigger[0].member == "serviceAccount:fa-hub-retention-trigger@demo-folio-alpha.iam.gserviceaccount.com"
    )
    error_message = "Only the trigger identity may invoke the named retention job through this grant."
  }
}
run "retention_rejects_missing_hub_service" {
  command = plan
  variables { agent_hub_retention_stage = "prepare" }
  expect_failures = [var.agent_hub_retention_stage]
}


# Only computed identifiers are mocked; configured target names/permissions remain real.
override_resource {
  target          = google_project_iam_custom_role.agent_hub["service_configuration"]
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewAgentHubServiceConfiguration"
  }
}

override_resource {
  target          = google_project_iam_custom_role.build_metadata
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewTerraformBuildMetadata"
  }
}

override_resource {
  target          = module.agent_hub_build_identity[0].google_service_account.this
  override_during = plan
  values = {
    id     = "projects/demo-folio-alpha/serviceAccounts/fa-agent-hub-build@demo-folio-alpha.iam.gserviceaccount.com"
    email  = "fa-agent-hub-build@demo-folio-alpha.iam.gserviceaccount.com"
    member = "serviceAccount:fa-agent-hub-build@demo-folio-alpha.iam.gserviceaccount.com"
  }
}

override_resource {
  target = module.market_image_release.google_cloudbuild_trigger.this
  values = {
    id         = "projects/demo-folio-alpha/locations/northamerica-northeast2/triggers/00000000-0000-4000-8000-000000000027"
    trigger_id = "00000000-0000-4000-8000-000000000027"
  }
}

override_resource {
  target = google_cloud_run_v2_service_iam_member.market_image_deployer
  values = {}
}

override_resource {
  target = google_service_account_iam_member.market_runtime_deployer["image"]
  values = {}
}

override_resource {
  target          = google_project_iam_custom_role.market_service_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewMarketServiceRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.market_service_configuration
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewMarketServiceConfiguration"
  }
}

override_resource {
  target          = google_project_iam_custom_role.market_image_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewMarketConfigurationImageRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.market_identity_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewMarketIdentityRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.market_identity_metadata
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewMarketIdentityMetadata"
  }
}

override_resource {
  target = module.user_image_release.google_cloudbuild_trigger.this
  values = {
    id         = "projects/demo-folio-alpha/locations/northamerica-northeast2/triggers/00000000-0000-4000-8000-000000000010"
    trigger_id = "00000000-0000-4000-8000-000000000010"
  }
}

override_resource {
  target = google_cloud_run_v2_service_iam_member.user_image_deployer
  values = {}
}

override_resource {
  target = google_service_account_iam_member.user_runtime_deployer["image"]
  values = {}
}

override_resource {
  target          = google_project_iam_custom_role.user_service_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewUserServiceRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.user_service_configuration
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewUserServiceConfiguration"
  }
}

override_resource {
  target          = google_project_iam_custom_role.user_image_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewUserConfigurationImageRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.user_identity_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewUserIdentityRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.user_identity_metadata
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewUserIdentityMetadata"
  }
}

override_resource {
  target = google_project_iam_member.user_auth_metadata
  values = {}
}

override_resource {
  target = module.config_image_release.google_cloudbuild_trigger.this
  values = {
    id         = "projects/demo-folio-alpha/locations/northamerica-northeast2/triggers/00000000-0000-4000-8000-000000000012"
    trigger_id = "00000000-0000-4000-8000-000000000012"
  }
}

override_resource {
  target = google_cloud_run_v2_service_iam_member.config_image_deployer
  values = {}
}

override_resource {
  target = google_service_account_iam_member.config_runtime_deployer["image"]
  values = {}
}

override_resource {
  target = google_project_iam_member.config_store
  values = {}
}

override_resource {
  target          = google_project_iam_custom_role.config_service_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewConfigServiceRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.config_service_configuration
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewConfigServiceConfiguration"
  }
}

override_resource {
  target          = google_project_iam_custom_role.config_image_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewConfigConfigurationImageRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.config_identity_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewConfigIdentityRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.config_identity_metadata
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewConfigIdentityMetadata"
  }
}

override_resource {
  target = google_project_iam_member.config_auth
  values = {}
}

variables {
  project_id         = "demo-folio-alpha"
  region             = "northamerica-northeast2"
  deployment_configs = jsondecode(file("tests/fixtures/deployment-configs.json"))
  repository_id      = "projects/demo-folio-alpha/locations/northamerica-northeast2/connections/financial-analysis-github/repositories/financial-analysis"
}

override_resource {
  target = google_cloudbuild_trigger.web_image_release
  values = {
    id         = "projects/demo-folio-alpha/locations/northamerica-northeast2/triggers/00000000-0000-4000-8000-000000000025"
    trigger_id = "00000000-0000-4000-8000-000000000025"
  }
}

override_resource {
  target = google_cloud_run_v2_service_iam_member.web_image_deployer
  values = {}
}

override_resource {
  target = google_service_account_iam_member.web_runtime_deployer["image"]
  values = {}
}

override_resource {
  target          = google_project_iam_custom_role.web_service_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewWebServiceRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.web_service_configuration
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewWebServiceConfiguration"
  }
}

override_resource {
  target          = google_project_iam_custom_role.web_image_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewWebConfigurationImageRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.web_identity_read
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewWebIdentityRead"
  }
}

override_resource {
  target          = google_project_iam_custom_role.web_identity_metadata
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewWebIdentityMetadata"
  }
}

run "agent_hub_preparation_is_inert_by_default" {
  command = plan
  assert {
    condition = (
      var.agent_hub_provisioning_stage == "none" &&
      !var.agent_hub_image_deployment_enabled &&
      !output.agent_hub_preparation.image_deployment &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_image_configuration) == 0 &&
      length(google_service_account_iam_member.agent_hub_image_runtime) == 0 &&
      length(google_project_iam_member.agent_hub_image_build_metadata) == 0 &&
      !local.execution_registry.targets["agent-hub"].enabled &&
      local.execution_registry.targets["agent-hub"].deployment_source == "inactive-v1" &&
      !contains(keys(var.deployment_configs), "agent-hub") &&
      !contains(keys(module.target_execution), "agent-hub") &&
      length(module.agent_hub_build_identity) == 0 &&
      length(module.agent_hub_image_release) == 0 &&
      length(google_project_iam_custom_role.agent_hub) == 0 &&
      length(module.agent_hub_database_access) == 0 &&
      length(google_project_service.agent_hub_kms) == 0 &&
      length(module.agent_hub_delegation_signer) == 0 &&
      length(module.agent_hub_delegation_public_key) == 0 &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_public_connector) == 0 &&
      length(google_firebaserules_release.agent_hub) == 0
    )
    error_message = "Merging Agent Hub preparation must not provision identities, triggers, IAM, rules or databases."
  }
}

run "agent_hub_execution_precedes_business_resources" {
  command = plan
  variables { agent_hub_provisioning_stage = "execution" }
  assert {
    condition = (
      contains(keys(module.target_execution), "agent-hub") &&
      local.execution_registry.targets["agent-hub"].deployment_source == "inactive-v1" &&
      !contains(keys(var.deployment_configs), "agent-hub") &&
      module.target_execution["agent-hub"].state_prefix == "prod/agent-hub" &&
      module.target_execution["agent-hub"].plan_trigger_disabled &&
      length(module.agent_hub_build_identity) == 1 &&
      length(google_project_service.agent_hub_kms) == 1 &&
      google_project_service.agent_hub_kms[0].service == "cloudkms.googleapis.com" &&
      !google_project_service.agent_hub_kms[0].disable_on_destroy &&
      length(module.agent_hub_delegation_signer) == 0 &&
      length(google_project_iam_member.agent_hub_owner_auth) == 0 &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_public_connector) == 0 &&
      module.agent_hub_image_release[0].name == "build-agent-hub-api" &&
      !output.agent_hub_preparation.image_deployment &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_image_configuration) == 0 &&
      length(google_service_account_iam_member.agent_hub_image_runtime) == 0 &&
      length(google_project_iam_member.agent_hub_image_build_metadata) == 0 &&
      google_artifact_registry_repository_iam_member.agent_hub_build_images[0].repository == jsondecode(var.deployment_configs["repo"]).artifactRepository &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_execution) == 0 &&
      length(module.agent_hub_database_access) == 0 &&
      length(google_firebaserules_release.agent_hub) == 0
    )
    error_message = "The execution stage is build-only and cannot depend on a not-yet-created service or database."
  }
}

run "agent_hub_service_iam_is_exact_and_has_no_content_keys" {
  command = plan
  variables { agent_hub_provisioning_stage = "service" }
  assert {
    condition = (
      module.agent_hub_database_access[0].condition.expression == "resource.type == 'firestore.googleapis.com/Database' && resource.name == 'projects/demo-folio-alpha/databases/agent-hub'" &&
      keys(module.agent_hub_database_access[0].grants) == ["runtime"] &&
      module.agent_hub_database_access[0].grants.runtime.member == "serviceAccount:fa-agent-hub-runtime@demo-folio-alpha.iam.gserviceaccount.com" &&
      alltrue([for grant in google_cloud_run_v2_service_iam_member.agent_hub_execution : grant.name == "agent-hub-api"]) &&
      alltrue([for grant in google_service_account_iam_member.agent_hub_execution_metadata : grant.service_account_id == local.agent_hub_runtime_resource]) &&
      toset(google_project_iam_custom_role.agent_hub["service_configuration"].permissions) == toset(["run.services.get", "run.services.update"]) &&
      toset(google_project_iam_custom_role.agent_hub["database_read"].permissions) == toset(["datastore.databases.getMetadata", "datastore.indexes.get"]) &&
      toset(google_project_iam_custom_role.agent_hub["database_configuration"].permissions) == toset(["datastore.databases.getMetadata", "datastore.databases.update", "datastore.indexes.get", "datastore.indexes.update", "datastore.operations.get"]) &&
      alltrue([for grant in google_project_iam_member.agent_hub_database_configuration : grant.condition[0].expression == module.agent_hub_database_access[0].condition.expression]) &&
      google_service_account_iam_member.agent_hub_runtime_deployer[0].member == "serviceAccount:fa-infra-agent-hub-apply@demo-folio-alpha.iam.gserviceaccount.com"
    )
    error_message = "Only Agent Hub runtime accesses its data; infra can read/update exact resource metadata, never create/delete databases, read entities or administer IAM."
  }
  assert {
    condition = (
      google_firebaserules_release.agent_hub[0].name == "cloud.firestore/agent-hub" &&
      strcontains(google_firebaserules_ruleset.agent_hub[0].source[0].files[0].content, "allow read, write: if false;")
    )
    error_message = "Deny all client SDK reads/writes on the named database independently of service IAM."
  }
}

run "reject_unknown_agent_hub_provisioning_stage" {
  command = plan
  variables { agent_hub_provisioning_stage = "apply-everything" }
  expect_failures = [var.agent_hub_provisioning_stage]
}

run "agent_hub_operational_signing_and_auth_lookup_are_least_privilege" {
  command = plan
  variables { agent_hub_provisioning_stage = "service" }
  assert {
    condition = (
      toset(google_project_iam_custom_role.agent_hub["owner_auth_lookup"].permissions) == toset(["firebaseauth.users.get"]) &&
      google_project_iam_member.agent_hub_owner_auth[0].member == "serviceAccount:${local.agent_hub_runtime_email}" &&
      module.agent_hub_delegation_signer[0].role == "roles/cloudkms.signer" &&
      module.agent_hub_delegation_public_key[0].role == "roles/cloudkms.publicKeyViewer" &&
      keys(module.agent_hub_delegation_signer[0].grants) == ["runtime"] &&
      toset(google_project_iam_custom_role.agent_hub["signing_key_read"].permissions) == toset(["cloudkms.cryptoKeys.get"]) &&
      toset(google_project_iam_custom_role.agent_hub["signing_key_configuration"].permissions) == toset(["cloudkms.cryptoKeys.get", "cloudkms.cryptoKeys.update"]) &&
      alltrue([for grant in google_kms_crypto_key_iam_member.agent_hub_signing_metadata : grant.crypto_key_id == local.agent_hub_signing_key]) &&
      alltrue([for grant in google_kms_key_ring_iam_member.agent_hub_signing_metadata : grant.key_ring_id == local.agent_hub_signing_ring]) &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_public_connector) == 0
    )
    error_message = "Only Hub runtime signs/reads public operational keys; infra metadata cannot sign, decrypt, create key versions or look up users. Private is the default."
  }
}

run "explicit_future_public_invocation_is_owned_only_by_service_stage" {
  command = plan
  variables {
    agent_hub_provisioning_stage       = "service"
    agent_hub_public_connector_enabled = true
  }
  assert {
    condition = (
      length(google_cloud_run_v2_service_iam_member.agent_hub_public_connector) == 1 &&
      google_cloud_run_v2_service_iam_member.agent_hub_public_connector[0].name == "agent-hub-api" &&
      google_cloud_run_v2_service_iam_member.agent_hub_public_connector[0].member == "allUsers" &&
      google_cloud_run_v2_service_iam_member.agent_hub_public_connector[0].role == "roles/run.invoker"
    )
    error_message = "Future public protocol access is an explicit exact-service administrator IAM grant; app authentication remains separate."
  }
}

run "reject_public_connector_before_business_resources_exist" {
  command = plan
  variables {
    agent_hub_provisioning_stage       = "execution"
    agent_hub_public_connector_enabled = true
  }
  expect_failures = [var.agent_hub_public_connector_enabled]
}

run "inactive_hub_preserves_missing_repo_projection_rejection" {
  command = plan
  variables {
    deployment_configs = {
      for name, config in var.deployment_configs : name => config if name != "repo"
    }
  }
  expect_failures = [var.project_id, var.region]
}

run "inactive_hub_preserves_malformed_repo_projection_rejection" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, { repo = "not-json" })
  }
  expect_failures = [var.project_id, var.region]
}


run "agent_hub_retained_service_has_no_image_rights_by_default" {
  command = plan
  variables { agent_hub_provisioning_stage = "service" }
  assert {
    condition = (
      output.agent_hub_preparation.stage == "service" &&
      !output.agent_hub_preparation.image_deployment &&
      !output.agent_hub_preparation.image_deploys &&
      !output.agent_hub_preparation.pipeline_enabled &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_image_configuration) == 0 &&
      length(google_service_account_iam_member.agent_hub_image_runtime) == 0 &&
      length(google_project_iam_member.agent_hub_image_build_metadata) == 0
    )
    error_message = "Retaining Hub service-stage ownership must not silently enable image deployment or add publisher permissions."
  }
}

run "agent_hub_image_release_is_exact_and_independent_of_normal_pipeline" {
  command = plan
  variables {
    agent_hub_provisioning_stage       = "service"
    agent_hub_image_deployment_enabled = true
  }
  assert {
    condition = (
      output.agent_hub_preparation.stage == "service" &&
      output.agent_hub_preparation.image_deployment &&
      output.agent_hub_preparation.image_deploys &&
      !output.agent_hub_preparation.pipeline_enabled &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_image_configuration) == 1 &&
      length(google_service_account_iam_member.agent_hub_image_runtime) == 1 &&
      length(google_project_iam_member.agent_hub_image_build_metadata) == 1 &&
      google_cloud_run_v2_service_iam_member.agent_hub_image_configuration[0].name == "agent-hub-api" &&
      module.agent_hub_build_identity[0].member == "serviceAccount:fa-agent-hub-build@demo-folio-alpha.iam.gserviceaccount.com" &&
      google_cloud_run_v2_service_iam_member.agent_hub_image_configuration[0].member == module.agent_hub_build_identity[0].member &&
      google_cloud_run_v2_service_iam_member.agent_hub_image_configuration[0].role == google_project_iam_custom_role.agent_hub["service_configuration"].name &&
      toset(google_project_iam_custom_role.agent_hub["service_configuration"].permissions) == toset(["run.services.get", "run.services.update"]) &&
      google_service_account_iam_member.agent_hub_image_runtime[0].service_account_id == local.agent_hub_runtime_resource &&
      google_service_account_iam_member.agent_hub_image_runtime[0].role == "roles/iam.serviceAccountUser" &&
      google_service_account_iam_member.agent_hub_image_runtime[0].member == module.agent_hub_build_identity[0].member &&
      google_project_iam_member.agent_hub_image_build_metadata[0].role == google_project_iam_custom_role.build_metadata.name &&
      toset(google_project_iam_custom_role.build_metadata.permissions) == toset(["cloudbuild.builds.get"]) &&
      google_project_iam_member.agent_hub_image_build_metadata[0].member == module.agent_hub_build_identity[0].member &&
      length(google_cloud_run_v2_service_iam_member.agent_hub_public_connector) == 0
    )
    error_message = "Image opt-in must grant only exact existing-service configuration, its runtime attachment and existing build metadata read; it cannot activate the normal pipeline or public invocation."
  }
}

run "agent_hub_image_release_rejects_none_stage" {
  command = plan
  variables { agent_hub_image_deployment_enabled = true }
  expect_failures = [var.agent_hub_image_deployment_enabled]
}

run "agent_hub_image_release_rejects_execution_stage" {
  command = plan
  variables {
    agent_hub_provisioning_stage       = "execution"
    agent_hub_image_deployment_enabled = true
  }
  expect_failures = [var.agent_hub_image_deployment_enabled]
}

run "agent_hub_vertex_byok_and_guardrails_are_inert_by_default" {
  command = plan
  assert {
    condition = (
      var.agent_hub_vertex_byok_stage == "none" &&
      !var.agent_hub_vertex_quota_enabled &&
      var.agent_hub_billing_account_id == "" &&
      length(google_project_service.agent_hub_vertex_ai) == 0 &&
      length(google_project_iam_audit_config.agent_hub_kms_audit) == 0 &&
      length(google_project_iam_member.agent_hub_vertex_ai_user) == 0 &&
      length(google_kms_crypto_key_iam_member.agent_hub_byok_kms_runtime) == 0 &&
      length(google_kms_crypto_key_iam_member.agent_hub_byok_kms_metadata) == 0 &&
      length(google_project_service.agent_hub_cloud_quotas) == 0 &&
      length(google_cloud_quotas_quota_preference.agent_hub_vertex_rpm) == 0 &&
      length(google_cloud_quotas_quota_preference.agent_hub_vertex_rpd) == 0 &&
      length(google_project_service.agent_hub_billing_budgets) == 0 &&
      length(google_billing_budget.agent_hub_project_monthly_ceiling) == 0 &&
      length(google_billing_budget.agent_hub_vertex_trial_monthly_ceiling) == 0
    )
    error_message = "Vertex AI IAM, BYOK KMS IAM, Cloud Quotas caps, and billing budgets must remain completely inert by default."
  }
}

run "agent_hub_vertex_prepare_grants_exclusive_aiplatform_user_and_kms_audit" {
  command = plan
  variables {
    agent_hub_provisioning_stage = "service"
    agent_hub_vertex_byok_stage  = "prepare"
  }
  assert {
    condition = (
      google_project_service.agent_hub_vertex_ai[0].service == "aiplatform.googleapis.com" &&
      !google_project_service.agent_hub_vertex_ai[0].disable_on_destroy &&
      google_project_iam_audit_config.agent_hub_kms_audit[0].service == "cloudkms.googleapis.com" &&
      toset([for cfg in google_project_iam_audit_config.agent_hub_kms_audit[0].audit_log_config : cfg.log_type]) == toset(["ADMIN_READ", "DATA_READ", "DATA_WRITE"]) &&
      google_project_iam_member.agent_hub_vertex_ai_user[0].role == "roles/aiplatform.user" &&
      google_project_iam_member.agent_hub_vertex_ai_user[0].member == "serviceAccount:fa-agent-hub-runtime@demo-folio-alpha.iam.gserviceaccount.com" &&
      length(google_kms_crypto_key_iam_member.agent_hub_byok_kms_runtime) == 0 &&
      length(google_kms_crypto_key_iam_member.agent_hub_byok_kms_metadata) == 0
    )
    error_message = "Prepare stage must enable Vertex AI API, Cloud KMS audit logging, and grant roles/aiplatform.user exclusively to agent-hub-api runtime before byok-credential-key exists."
  }
}

run "agent_hub_vertex_active_grants_exclusive_byok_kms_and_guardrails" {
  command = plan
  variables {
    agent_hub_provisioning_stage   = "service"
    agent_hub_vertex_byok_stage    = "active"
    agent_hub_vertex_quota_enabled = true
    agent_hub_billing_account_id   = "012345-6789AB-CDEF01"
  }
  assert {
    condition = (
      google_kms_crypto_key_iam_member.agent_hub_byok_kms_runtime[0].crypto_key_id == "projects/demo-folio-alpha/locations/northamerica-northeast2/keyRings/folioview-agent-hub/cryptoKeys/byok-credential-key" &&
      google_kms_crypto_key_iam_member.agent_hub_byok_kms_runtime[0].role == "roles/cloudkms.cryptoKeyEncrypterDecrypter" &&
      google_kms_crypto_key_iam_member.agent_hub_byok_kms_runtime[0].member == "serviceAccount:fa-agent-hub-runtime@demo-folio-alpha.iam.gserviceaccount.com" &&
      alltrue([for grant in google_kms_crypto_key_iam_member.agent_hub_byok_kms_metadata : grant.crypto_key_id == local.agent_hub_byok_key]) &&
      google_project_service.agent_hub_cloud_quotas[0].service == "cloudquotas.googleapis.com" &&
      google_cloud_quotas_quota_preference.agent_hub_vertex_rpm[0].service == "aiplatform.googleapis.com" &&
      google_cloud_quotas_quota_preference.agent_hub_vertex_rpm[0].quota_config[0].preferred_value == "5" &&
      google_cloud_quotas_quota_preference.agent_hub_vertex_rpd[0].quota_config[0].preferred_value == "20" &&
      google_project_service.agent_hub_billing_budgets[0].service == "billingbudgets.googleapis.com" &&
      one(google_billing_budget.agent_hub_project_monthly_ceiling[0].amount[0].specified_amount).units == "40" &&
      one(google_billing_budget.agent_hub_vertex_trial_monthly_ceiling[0].amount[0].specified_amount).units == "1" &&
      contains(one(google_billing_budget.agent_hub_vertex_trial_monthly_ceiling[0].budget_filter).services, "services/C7E2-9256-1C43")
    )
    error_message = "Active stage must bind BYOK KMS decrypt exclusively to Hub runtime and enforce conservative Vertex RPM/RPD caps plus <= 40 USD project and <= 1 USD trial budgets."
  }
}

run "reject_vertex_byok_without_hub_service_stage" {
  command = plan
  variables { agent_hub_vertex_byok_stage = "prepare" }
  expect_failures = [var.agent_hub_vertex_byok_stage]
}

run "reject_vertex_quota_before_vertex_byok_stage" {
  command = plan
  variables { agent_hub_vertex_quota_enabled = true }
  expect_failures = [var.agent_hub_vertex_quota_enabled]
}

run "reject_over_budget_project_ceiling" {
  command = plan
  variables { agent_hub_project_monthly_budget_usd = 41 }
  expect_failures = [var.agent_hub_project_monthly_budget_usd]
}

run "reject_malformed_billing_account_id" {
  command = plan
  variables {
    agent_hub_provisioning_stage = "service"
    agent_hub_billing_account_id = "not-a-billing-id"
  }
  expect_failures = [var.agent_hub_billing_account_id]
}
