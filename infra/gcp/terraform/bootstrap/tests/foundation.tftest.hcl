mock_provider "google" {
  override_during = plan

  mock_resource "google_service_account" {
    defaults = {
      id    = "projects/demo-folio-alpha/serviceAccounts/mock@demo-folio-alpha.iam.gserviceaccount.com"
      email = "mock@demo-folio-alpha.iam.gserviceaccount.com"
    }
  }
}

override_resource {
  target          = google_project_iam_custom_role.build_metadata
  override_during = plan
  values = {
    name = "projects/demo-folio-alpha/roles/folioviewTerraformBuildMetadata"
  }
}

# Terraform mocks cannot resolve declarative imports. Override only these
# existing objects so the real bootstrap configuration can still be planned.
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

# Terraform mocks cannot resolve declarative imports. Override only these
# existing objects so the real bootstrap configuration can still be planned.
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

run "separate_private_state_and_plan_boundaries" {
  command = plan

  assert {
    condition = (
      google_storage_bucket.state["bootstrap"].name != google_storage_bucket.state["execution"].name &&
      google_storage_bucket.state["execution"].name != google_storage_bucket.plans.name &&
      alltrue([for bucket in google_storage_bucket.state : bucket.uniform_bucket_level_access && bucket.public_access_prevention == "enforced" && !bucket.force_destroy && bucket.versioning[0].enabled]) &&
      google_storage_bucket.plans.uniform_bucket_level_access &&
      google_storage_bucket.plans.public_access_prevention == "enforced" &&
      !google_storage_bucket.plans.force_destroy
    )
    error_message = "Administrative state, execution state, and saved plans must use separate protected private buckets."
  }

  assert {
    condition = alltrue([for bucket in google_storage_bucket.state : (
      one(one(bucket.lifecycle_rule).condition).with_state == "ARCHIVED" &&
      one(one(bucket.lifecycle_rule).condition).days_since_noncurrent_time == 30 &&
      one(one(bucket.lifecycle_rule).condition).num_newer_versions == 2
    )])
    error_message = "State cleanup must only remove old noncurrent versions while preserving newer recovery versions."
  }

  assert {
    condition = (
      one(one(google_storage_bucket.plans.lifecycle_rule).condition).age == 7 &&
      google_storage_bucket.plans.soft_delete_policy[0].retention_duration_seconds == 0
    )
    error_message = "Sensitive saved plans must expire after seven days without an additional soft-delete copy."
  }
}

run "runtime_permissions_do_not_administer_bootstrap_or_resources" {
  command = plan

  assert {
    condition = (
      toset(google_project_iam_custom_role.build_metadata.permissions) == toset(["cloudbuild.builds.get"]) &&
      toset(google_project_iam_custom_role.state_lock_delete.permissions) == toset(["storage.objects.delete"])
    )
    error_message = "Runtime custom roles must only read provenance metadata or delete a condition-scoped state lock."
  }

  assert {
    condition = (
      google_storage_bucket_iam_member.apply_state.bucket == google_storage_bucket.state["execution"].name &&
      google_storage_bucket_iam_member.apply_state.role == "roles/storage.objectAdmin" &&
      alltrue([for grant in google_storage_bucket_iam_member.plan_state : grant.bucket == google_storage_bucket.state["execution"].name]) &&
      google_storage_bucket_iam_member.plan_unlock.condition[0].expression == "resource.name == 'projects/_/buckets/demo-folio-alpha-tfstate/objects/prod/repo/default.tflock'" &&
      google_storage_bucket_iam_member.plan_artifact_write.role == "roles/storage.objectCreator" &&
      google_storage_bucket_iam_member.plan_artifact_read.role == "roles/storage.objectViewer" &&
      google_storage_bucket_iam_member.apply_recovery_write.bucket == google_storage_bucket.plans.name &&
      google_storage_bucket_iam_member.apply_recovery_write.role == "roles/storage.objectCreator" &&
      google_storage_bucket_iam_member.apply_recovery_write.condition[0].expression == "resource.name.startsWith('projects/_/buckets/demo-folio-alpha-tfplans/objects/recovery/repo/')"
    )
    error_message = "Execution identities must not access administrative state, and plan uploads must be append-only."
  }
}

run "only_main_plans_and_explicitly_approved_manual_apply" {
  command = plan

  assert {
    condition = (
      google_cloudbuild_trigger.plan.repository_event_config[0].repository == var.repository_id &&
      google_cloudbuild_trigger.plan.repository_event_config[0].push[0].branch == "^main$" &&
      google_cloudbuild_trigger.plan.filename == "infra/gcp/cloudbuild.terraform-plan.yaml" &&
      contains(google_cloudbuild_trigger.plan.included_files, "infra/gcp/terraform_tools.py") &&
      contains(google_cloudbuild_trigger.plan.included_files, "infra/gcp/deployment_profile.py") &&
      google_cloudbuild_trigger.plan.substitutions == tomap({
        _TARGET            = "repo"
        _REPAIR_CONTROLLER = ""
        _DEPLOYMENT_CONFIG = var.deployment_configs["repo"]
        _DEPLOYMENT_SHA256 = sha256(var.deployment_configs["repo"])
      })
    )
    error_message = "Plans must use the trusted main branch and the repo-only execution root."
  }

  assert {
    condition = (
      google_cloudbuild_trigger.apply.source_to_build[0].repository == var.repository_id &&
      google_cloudbuild_trigger.apply.source_to_build[0].ref == "refs/heads/main" &&
      google_cloudbuild_trigger.apply.git_file_source[0].path == "infra/gcp/cloudbuild.terraform-apply.yaml" &&
      google_cloudbuild_trigger.apply.git_file_source[0].revision == "refs/heads/main" &&
      google_cloudbuild_trigger.apply.approval_config[0].approval_required &&
      google_cloudbuild_trigger.apply.substitutions == tomap({
        _TARGET            = "repo"
        _PLAN_BUILD_ID     = ""
        _DEPLOYMENT_CONFIG = var.deployment_configs["repo"]
        _DEPLOYMENT_SHA256 = sha256(var.deployment_configs["repo"])
      })
    )
    error_message = "Apply must be manually requested, explicitly approved, and receive an explicit producing plan build ID."
  }
}

run "reject_another_project" {
  command = plan
  variables {
    project_id = "another-project"
  }
  expect_failures = [var.project_id]
}

run "reject_another_region" {
  command = plan
  variables {
    region = "us-central1"
  }
  expect_failures = [var.region]
}

run "reject_repository_outside_project" {
  command = plan
  variables {
    repository_id = "projects/another-project/locations/northamerica-northeast2/connections/github/repositories/repo"
  }
  expect_failures = [var.repository_id]
}

run "reject_unfilled_repository_example" {
  command = plan
  variables {
    repository_id = "projects/demo-folio-alpha/locations/northamerica-northeast2/connections/REPLACE_CONNECTION/repositories/REPLACE_REPOSITORY"
  }
  expect_failures = [var.repository_id]
}

run "catalog_requires_separate_target_activation_and_scoped_repo_artifacts" {
  command = plan

  assert {
    condition = (
      toset(keys(module.target_execution)) == toset(["market", "user", "config", "web"]) &&
      toset(keys(output.target_execution)) == toset(["market", "user", "config", "web"]) &&
      alltrue([for execution in output.target_execution : !execution.plan_trigger_disabled]) &&
      local.execution_registry.targets.repo.enabled &&
      local.execution_registry.targets.market.enabled &&
      local.execution_registry.targets.user.enabled &&
      local.execution_registry.targets.config.enabled &&
      local.execution_registry.targets.web.enabled &&
      toset(keys(local.execution_registry)) == toset(["schema_version", "terraform_version", "max_plan_age_seconds", "targets"]) &&
      alltrue([for name, target in local.execution_registry.targets : target.deployment_source == "trigger-v1" if name != "agent-hub"]) &&
      local.execution_registry.targets["agent-hub"].deployment_source == "inactive-v1" &&
      local.execution_registry.targets.web.configuration_controllers == ["module.web.terraform_data.configuration"] &&
      local.execution_registry.targets.config.configuration_controllers == ["module.config.terraform_data.configuration"] &&
      local.execution_registry.targets.user.configuration_controllers == ["module.user.terraform_data.configuration"] &&
      local.execution_registry.targets.market.configuration_controllers == ["module.market.terraform_data.configuration"] &&
      alltrue([for name, target in local.execution_registry.targets : !target.enabled if !contains(["repo", "market", "user", "config", "web"], name)])
    )
    error_message = "The catalog carries static protocol metadata only; existing targets require explicit projections and inactive Hub cannot activate normal execution."
  }

  assert {
    condition = (
      google_storage_bucket_iam_member.plan_artifact_write.condition[0].expression == "resource.name.startsWith('projects/_/buckets/demo-folio-alpha-tfplans/objects/plans/repo/')" &&
      google_storage_bucket_iam_member.plan_artifact_read.condition[0].expression == "resource.name.startsWith('projects/_/buckets/demo-folio-alpha-tfplans/objects/plans/repo/')" &&
      !contains(google_cloudbuild_trigger.plan.included_files, "infra/gcp/terraform/**") &&
      contains(google_cloudbuild_trigger.plan.included_files, "infra/gcp/terraform/envs/prod/repo/**") &&
      google_cloudbuild_trigger.plan.substitutions["_REPAIR_CONTROLLER"] == ""
    )
    error_message = "Repo must not read/write other targets' artifacts or plan unrelated target roots."
  }
}

run "market_execution_business_roles_cannot_create_delete_or_administer_resources" {
  command = plan

  assert {
    condition = (
      toset(google_project_iam_custom_role.market_service_read.permissions) == toset(["run.services.get"]) &&
      toset(google_project_iam_custom_role.market_service_configuration.permissions) == toset(["run.services.get", "run.services.update"]) &&
      toset(google_project_iam_custom_role.market_image_read.permissions) == toset(["artifactregistry.repositories.downloadArtifacts"]) &&
      toset(google_project_iam_custom_role.market_identity_read.permissions) == toset(["iam.serviceAccounts.get"]) &&
      toset(google_project_iam_custom_role.market_identity_metadata.permissions) == toset(["iam.serviceAccounts.get", "iam.serviceAccounts.update", "iam.serviceAccounts.enable"])
    )
    error_message = "Market execution must have only existing-service configuration and runtime metadata permissions, without creation, deletion, IAM administration, build launch, or approval rights."
  }

  assert {
    condition = (
      toset(keys(google_cloud_run_v2_service_iam_member.market_execution)) == toset(["plan", "apply"]) &&
      alltrue([for phase, grant in google_cloud_run_v2_service_iam_member.market_execution : (
        grant.project == var.project_id &&
        grant.location == var.region &&
        grant.name == "market-api" &&
        grant.member == "serviceAccount:${module.target_execution["market"].service_accounts[phase]}"
      )]) &&
      google_cloud_run_v2_service_iam_member.market_execution["plan"].role == google_project_iam_custom_role.market_service_read.name &&
      google_cloud_run_v2_service_iam_member.market_execution["apply"].role == google_project_iam_custom_role.market_service_configuration.name &&
      toset(keys(google_service_account_iam_member.market_execution_metadata)) == toset(["plan", "apply"]) &&
      alltrue([for phase, grant in google_service_account_iam_member.market_execution_metadata : (
        grant.service_account_id == "projects/${var.project_id}/serviceAccounts/fa-api-runtime@${var.project_id}.iam.gserviceaccount.com" &&
        grant.member == "serviceAccount:${module.target_execution["market"].service_accounts[phase]}"
      )]) &&
      google_service_account_iam_member.market_execution_metadata["plan"].role == google_project_iam_custom_role.market_identity_read.name &&
      google_service_account_iam_member.market_execution_metadata["apply"].role == google_project_iam_custom_role.market_identity_metadata.name
    )
    error_message = "Custom-role definitions are project objects, but execution grants must bind only market-api and its existing runtime account."
  }

  assert {
    condition = (
      google_artifact_registry_repository_iam_member.market_configuration_image.project == var.project_id &&
      google_artifact_registry_repository_iam_member.market_configuration_image.location == "northamerica-northeast2" &&
      google_artifact_registry_repository_iam_member.market_configuration_image.repository == "financial-analysis" &&
      google_artifact_registry_repository_iam_member.market_configuration_image.role == google_project_iam_custom_role.market_image_read.name &&
      google_artifact_registry_repository_iam_member.market_configuration_image.member == "serviceAccount:${module.target_execution["market"].service_accounts["apply"]}"
    )
    error_message = "Only Market apply may download existing images from the Toronto financial-analysis repository; do not grant project-wide artifact access, writes, or repository administration."
  }

  assert {
    condition = (
      toset(keys(google_service_account_iam_member.market_runtime_deployer)) == toset(["image", "terraform"]) &&
      alltrue([for grant in google_service_account_iam_member.market_runtime_deployer : (
        grant.service_account_id == "projects/${var.project_id}/serviceAccounts/fa-api-runtime@${var.project_id}.iam.gserviceaccount.com" &&
        grant.role == "roles/iam.serviceAccountUser"
      )]) &&
      google_service_account_iam_member.market_runtime_deployer["image"].member == "serviceAccount:fa-build@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.market_runtime_deployer["terraform"].member == "serviceAccount:${module.target_execution["market"].service_accounts["apply"]}" &&
      google_cloud_run_v2_service_iam_member.market_image_deployer.name == "market-api" &&
      google_cloud_run_v2_service_iam_member.market_image_deployer.role == "roles/run.developer" &&
      google_cloud_run_v2_service_iam_member.market_image_deployer.member == "serviceAccount:fa-build@${var.project_id}.iam.gserviceaccount.com"
    )
    error_message = "Preserve the existing image publisher; Terraform apply may attach only the Market runtime."
  }
}

run "market_cache_provisioning_uses_the_owned_database_and_denies_clients" {
  command = plan

  variables {
    market_cache_database_enabled = true
  }

  assert {
    condition = (
      length(module.market_cache_database) == 1 &&
      module.market_cache_database[0].resource_name == "projects/${var.project_id}/databases/market-cache" &&
      module.market_cache_database[0].location_id == "northamerica-northeast2" &&
      google_firebaserules_release.market_cache[0].name == "cloud.firestore/market-cache" &&
      strcontains(one(google_firebaserules_ruleset.market_cache[0].source).files[0].content, "allow read, write: if false;") &&
      module.market_cache_runtime_scope[0].grants["runtime"].member == "serviceAccount:fa-api-runtime@${var.project_id}.iam.gserviceaccount.com" &&
      module.market_cache_runtime_scope[0].grants["runtime"].role == "roles/datastore.user" &&
      module.market_cache_runtime_scope[0].grants["runtime"].condition.expression == "resource.type == 'firestore.googleapis.com/Database' && resource.name == 'projects/${var.project_id}/databases/market-cache'"
    )
    error_message = "Prepare the protected Toronto cache, deny client access, and scope the existing runtime identity to the exact database."
  }
}

run "user_data_is_opt_in" {
  command = plan

  assert {
    condition     = length(module.user_data_database) == 0 && length(google_firebaserules_release.user_data) == 0 && length(module.user_data_runtime_scope) == 0
    error_message = "Preparing the User root must not implicitly provision its database."
  }
}

run "user_data_provisions_the_exact_database" {
  command = plan

  variables {
    user_data_database_enabled = true
  }

  assert {
    condition = (
      length(module.user_data_database) == 1 &&
      module.user_data_database[0].resource_name == "projects/${var.project_id}/databases/user-data" &&
      module.user_data_database[0].location_id == "northamerica-northeast2" &&
      google_firebaserules_release.user_data[0].name == "cloud.firestore/user-data" &&
      strcontains(one(google_firebaserules_ruleset.user_data[0].source).files[0].content, "allow read, write: if false;") &&
      module.user_data_runtime_scope[0].grants["runtime"].member == "serviceAccount:fa-user-runtime@${var.project_id}.iam.gserviceaccount.com" &&
      module.user_data_runtime_scope[0].grants["runtime"].role == "roles/datastore.user" &&
      module.user_data_runtime_scope[0].grants["runtime"].condition.expression == "resource.type == 'firestore.googleapis.com/Database' && resource.name == 'projects/${var.project_id}/databases/user-data'"
    )
    error_message = "Protect the selected User database and scope its existing runtime to the exact named resource."
  }
}

run "user_private_payloads_are_exempt_from_indexes_without_retention_changes" {
  command = plan

  variables {
    user_data_database_enabled = true
  }

  assert {
    condition = (
      toset(keys(google_firestore_field.user_private_opaque)) == toset(["archive_record", "recovery_view", "registry_entry", "vault_baseline"]) &&
      google_firestore_field.user_private_opaque["archive_record"].collection == "user_private_archive_records" &&
      google_firestore_field.user_private_opaque["archive_record"].field == "record" &&
      google_firestore_field.user_private_opaque["recovery_view"].collection == "user_private_recovery_heads" &&
      google_firestore_field.user_private_opaque["recovery_view"].field == "view" &&
      google_firestore_field.user_private_opaque["registry_entry"].collection == "user_private_registry_history" &&
      google_firestore_field.user_private_opaque["registry_entry"].field == "entry" &&
      google_firestore_field.user_private_opaque["vault_baseline"].collection == "user_private_vault_baselines" &&
      google_firestore_field.user_private_opaque["vault_baseline"].field == "body" &&
      alltrue([for entry in google_firestore_field.user_private_opaque : (
        entry.database == "user-data" && length(entry.index_config) == 1 && length(entry.ttl_config) == 0
      )])
    )
    error_message = "Exclude the exact opaque recovery fields from indexing and preserve their retention."
  }
}

run "user_execution_business_roles_cannot_create_delete_or_administer_resources" {
  command = plan

  assert {
    condition = (
      toset(google_project_iam_custom_role.user_service_read.permissions) == toset(["run.services.get"]) &&
      toset(google_project_iam_custom_role.user_service_configuration.permissions) == toset(["run.services.get", "run.services.update"]) &&
      toset(google_project_iam_custom_role.user_image_read.permissions) == toset(["artifactregistry.repositories.downloadArtifacts"]) &&
      toset(google_project_iam_custom_role.user_identity_read.permissions) == toset(["iam.serviceAccounts.get"]) &&
      toset(google_project_iam_custom_role.user_identity_metadata.permissions) == toset(["iam.serviceAccounts.get", "iam.serviceAccounts.update", "iam.serviceAccounts.enable"])
    )
    error_message = "User execution must have only existing-service configuration and runtime metadata permissions, without creation, deletion, IAM administration, build launch, or approval rights."
  }

  assert {
    condition = (
      toset(keys(google_cloud_run_v2_service_iam_member.user_execution)) == toset(["plan", "apply"]) &&
      alltrue([for phase, grant in google_cloud_run_v2_service_iam_member.user_execution : (
        grant.project == var.project_id &&
        grant.location == var.region &&
        grant.name == "user-api" &&
        grant.member == "serviceAccount:${module.target_execution["user"].service_accounts[phase]}"
      )]) &&
      google_cloud_run_v2_service_iam_member.user_execution["plan"].role == google_project_iam_custom_role.user_service_read.name &&
      google_cloud_run_v2_service_iam_member.user_execution["apply"].role == google_project_iam_custom_role.user_service_configuration.name &&
      toset(keys(google_service_account_iam_member.user_execution_metadata)) == toset(["plan", "apply"]) &&
      alltrue([for phase, grant in google_service_account_iam_member.user_execution_metadata : (
        grant.service_account_id == "projects/${var.project_id}/serviceAccounts/fa-user-runtime@${var.project_id}.iam.gserviceaccount.com" &&
        grant.member == "serviceAccount:${module.target_execution["user"].service_accounts[phase]}"
      )]) &&
      google_service_account_iam_member.user_execution_metadata["plan"].role == google_project_iam_custom_role.user_identity_read.name &&
      google_service_account_iam_member.user_execution_metadata["apply"].role == google_project_iam_custom_role.user_identity_metadata.name
    )
    error_message = "Custom-role definitions are project objects, but execution grants must bind only user-api and its existing runtime account."
  }

  assert {
    condition = (
      google_artifact_registry_repository_iam_member.user_configuration_image.project == var.project_id &&
      google_artifact_registry_repository_iam_member.user_configuration_image.location == "northamerica-northeast2" &&
      google_artifact_registry_repository_iam_member.user_configuration_image.repository == "financial-analysis" &&
      google_artifact_registry_repository_iam_member.user_configuration_image.role == google_project_iam_custom_role.user_image_read.name &&
      google_artifact_registry_repository_iam_member.user_configuration_image.member == "serviceAccount:${module.target_execution["user"].service_accounts["apply"]}"
    )
    error_message = "Only User apply may download existing images from the Toronto financial-analysis repository; do not grant project-wide artifact access, writes, or repository administration."
  }

  assert {
    condition = (
      toset(keys(google_service_account_iam_member.user_runtime_deployer)) == toset(["image", "terraform"]) &&
      alltrue([for grant in google_service_account_iam_member.user_runtime_deployer : (
        grant.service_account_id == "projects/${var.project_id}/serviceAccounts/fa-user-runtime@${var.project_id}.iam.gserviceaccount.com" &&
        grant.role == "roles/iam.serviceAccountUser"
      )]) &&
      google_service_account_iam_member.user_runtime_deployer["image"].member == "serviceAccount:fa-build@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.user_runtime_deployer["terraform"].member == "serviceAccount:${module.target_execution["user"].service_accounts["apply"]}" &&
      google_cloud_run_v2_service_iam_member.user_image_deployer.name == "user-api" &&
      google_cloud_run_v2_service_iam_member.user_image_deployer.role == "roles/run.developer" &&
      google_cloud_run_v2_service_iam_member.user_image_deployer.member == "serviceAccount:fa-build@${var.project_id}.iam.gserviceaccount.com"
    )
    error_message = "Preserve the existing User image publisher; Terraform apply may attach only the User runtime."
  }
}

run "user_runtime_auth_metadata_stays_on_its_existing_runtime" {
  command = plan
  assert {
    condition = (
      google_project_iam_member.user_auth_metadata.role == "roles/firebaseauth.viewer" &&
      google_project_iam_member.user_auth_metadata.member == "serviceAccount:fa-user-runtime@${var.project_id}.iam.gserviceaccount.com" &&
      length(google_project_iam_member.user_auth_metadata.condition) == 0
    )
    error_message = "Keep Firebase Auth Viewer on the existing User runtime only, never its Terraform execution identities."
  }
}

run "config_execution_business_roles_cannot_create_delete_or_administer_resources" {
  command = plan

  assert {
    condition = (
      toset(google_project_iam_custom_role.config_service_read.permissions) == toset(["run.services.get"]) &&
      toset(google_project_iam_custom_role.config_service_configuration.permissions) == toset(["run.services.get", "run.services.update"]) &&
      toset(google_project_iam_custom_role.config_image_read.permissions) == toset(["artifactregistry.repositories.downloadArtifacts"]) &&
      toset(google_project_iam_custom_role.config_identity_read.permissions) == toset(["iam.serviceAccounts.get"]) &&
      toset(google_project_iam_custom_role.config_identity_metadata.permissions) == toset(["iam.serviceAccounts.get", "iam.serviceAccounts.update", "iam.serviceAccounts.enable"])
    )
    error_message = "Config execution must have only existing-service configuration and runtime metadata permissions, without creation, deletion, IAM administration, build launch, or approval rights."
  }

  assert {
    condition = (
      toset(keys(google_cloud_run_v2_service_iam_member.config_execution)) == toset(["plan", "apply"]) &&
      alltrue([for phase, grant in google_cloud_run_v2_service_iam_member.config_execution : (
        grant.project == var.project_id &&
        grant.location == var.region &&
        grant.name == "config-api" &&
        grant.member == "serviceAccount:${module.target_execution["config"].service_accounts[phase]}"
      )]) &&
      google_cloud_run_v2_service_iam_member.config_execution["plan"].role == google_project_iam_custom_role.config_service_read.name &&
      google_cloud_run_v2_service_iam_member.config_execution["apply"].role == google_project_iam_custom_role.config_service_configuration.name &&
      toset(keys(google_service_account_iam_member.config_execution_metadata)) == toset(["plan", "apply"]) &&
      alltrue([for phase, grant in google_service_account_iam_member.config_execution_metadata : (
        grant.service_account_id == "projects/${var.project_id}/serviceAccounts/fa-config-runtime@${var.project_id}.iam.gserviceaccount.com" &&
        grant.member == "serviceAccount:${module.target_execution["config"].service_accounts[phase]}"
      )]) &&
      google_service_account_iam_member.config_execution_metadata["plan"].role == google_project_iam_custom_role.config_identity_read.name &&
      google_service_account_iam_member.config_execution_metadata["apply"].role == google_project_iam_custom_role.config_identity_metadata.name
    )
    error_message = "Custom-role definitions are project objects, but execution grants must bind only config-api and its existing runtime account."
  }

  assert {
    condition = (
      google_artifact_registry_repository_iam_member.config_configuration_image.project == var.project_id &&
      google_artifact_registry_repository_iam_member.config_configuration_image.location == "northamerica-northeast2" &&
      google_artifact_registry_repository_iam_member.config_configuration_image.repository == "financial-analysis" &&
      google_artifact_registry_repository_iam_member.config_configuration_image.role == google_project_iam_custom_role.config_image_read.name &&
      google_artifact_registry_repository_iam_member.config_configuration_image.member == "serviceAccount:${module.target_execution["config"].service_accounts["apply"]}"
    )
    error_message = "Only Config apply may download existing images from the Toronto financial-analysis repository; do not grant project-wide artifact access, writes, or repository administration."
  }

  assert {
    condition = (
      toset(keys(google_service_account_iam_member.config_runtime_deployer)) == toset(["image", "terraform"]) &&
      alltrue([for grant in google_service_account_iam_member.config_runtime_deployer : (
        grant.service_account_id == "projects/${var.project_id}/serviceAccounts/fa-config-runtime@${var.project_id}.iam.gserviceaccount.com" &&
        grant.role == "roles/iam.serviceAccountUser"
      )]) &&
      google_service_account_iam_member.config_runtime_deployer["image"].member == "serviceAccount:fa-build@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.config_runtime_deployer["terraform"].member == "serviceAccount:${module.target_execution["config"].service_accounts["apply"]}" &&
      google_cloud_run_v2_service_iam_member.config_image_deployer.name == "config-api" &&
      google_cloud_run_v2_service_iam_member.config_image_deployer.role == "roles/run.developer" &&
      google_cloud_run_v2_service_iam_member.config_image_deployer.member == "serviceAccount:fa-build@${var.project_id}.iam.gserviceaccount.com" &&
      google_project_iam_member.config_store.project == var.project_id &&
      google_project_iam_member.config_store.role == "roles/datastore.user" &&
      google_project_iam_member.config_store.member == "serviceAccount:fa-config-runtime@${var.project_id}.iam.gserviceaccount.com" &&
      module.config_database_scope.database_resource_name == "projects/${var.project_id}/databases/(default)" &&
      length(module.config_database_scope.grants) == 0 &&
      length(google_project_iam_member.config_store.condition) == 1 &&
      google_project_iam_member.config_store.condition[0].title == "database-default" &&
      google_project_iam_member.config_store.condition[0].description == "Datastore User access limited to the exact Firestore database projects/${var.project_id}/databases/(default)." &&
      google_project_iam_member.config_store.condition[0].expression == "resource.type == 'firestore.googleapis.com/Database' && resource.name == 'projects/${var.project_id}/databases/(default)'" &&
      google_project_iam_member.config_auth.project == var.project_id &&
      google_project_iam_member.config_auth.role == "roles/firebaseauth.viewer" &&
      google_project_iam_member.config_auth.member == "serviceAccount:fa-config-runtime@${var.project_id}.iam.gserviceaccount.com" &&
      length(google_project_iam_member.config_auth.condition) == 0
    )
    error_message = "Preserve the existing image publisher, runtime identity and Firebase Auth grant; Config preferences access must be limited to the exact (default) database through one existing IAM owner, without duplicate module grants."
  }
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

run "web_retains_existing_build_filter_and_public_frontend_configuration" {
  command = plan

  assert {
    condition = (
      google_cloudbuild_trigger.web_image_release.name == "build-market-web" &&
      google_cloudbuild_trigger.web_image_release.filename == "infra/gcp/cloudbuild.web.yaml" &&
      google_cloudbuild_trigger.web_image_release.service_account == "projects/${var.project_id}/serviceAccounts/fa-build@${var.project_id}.iam.gserviceaccount.com" &&
      google_cloudbuild_trigger.web_image_release.repository_event_config[0].push[0].branch == "^main$" &&
      tolist(google_cloudbuild_trigger.web_image_release.included_files) == tolist(["apps/web/**", "packages/encrypted-workspace/**", "package.json", "package-lock.json", ".dockerignore", "infra/gcp/cloudbuild.web.yaml", "infra/gcp/deploy_existing_service.py"]) &&
      length(google_cloudbuild_trigger.web_image_release.ignored_files) == 0 &&
      !google_cloudbuild_trigger.web_image_release.disabled &&
      !contains(keys(google_cloudbuild_trigger.web_image_release.substitutions), "_DEPLOY_SERVICE") &&
      toset(keys(google_cloudbuild_trigger.web_image_release.substitutions)) == toset(["_API_BASE_URL", "_CONFIG_API_BASE_URL", "_USER_API_BASE_URL", "_FIREBASE_API_KEY", "_FIREBASE_AUTH_DOMAIN", "_FIREBASE_PROJECT_ID", "_FIREBASE_APP_ID", "_REGION", "_REPOSITORY"]) &&
      google_cloudbuild_trigger.web_image_release.substitutions == tomap(local.web_deployment.build) &&
      local.web_deployment.build._REGION == var.region &&
      local.web_deployment.build._REPOSITORY == local.web_deployment.artifactRepository
    )
    error_message = "Web adoption must retain the existing build trigger, paths and build-time public configuration without adding substitutions or redirecting private requests."
  }
}

run "web_execution_is_scoped_to_existing_web_resources" {
  command = plan

  assert {
    condition = (
      toset(google_project_iam_custom_role.web_service_read.permissions) == toset(["run.services.get"]) &&
      toset(google_project_iam_custom_role.web_service_configuration.permissions) == toset(["run.services.get", "run.services.update"]) &&
      toset(google_project_iam_custom_role.web_image_read.permissions) == toset(["artifactregistry.repositories.downloadArtifacts"]) &&
      toset(google_project_iam_custom_role.web_identity_read.permissions) == toset(["iam.serviceAccounts.get"]) &&
      toset(google_project_iam_custom_role.web_identity_metadata.permissions) == toset(["iam.serviceAccounts.get", "iam.serviceAccounts.update", "iam.serviceAccounts.enable"]) &&
      alltrue([for phase, grant in google_cloud_run_v2_service_iam_member.web_execution : grant.name == "market-web" && grant.member == "serviceAccount:${module.target_execution["web"].service_accounts[phase]}"]) &&
      google_cloud_run_v2_service_iam_member.web_execution["plan"].role == google_project_iam_custom_role.web_service_read.name &&
      google_cloud_run_v2_service_iam_member.web_execution["apply"].role == google_project_iam_custom_role.web_service_configuration.name &&
      alltrue([for phase, grant in google_service_account_iam_member.web_execution_metadata : grant.service_account_id == local.web_runtime && grant.member == "serviceAccount:${module.target_execution["web"].service_accounts[phase]}"]) &&
      alltrue([for grant in google_service_account_iam_member.web_runtime_deployer : grant.service_account_id == local.web_runtime && grant.role == "roles/iam.serviceAccountUser"]) &&
      google_artifact_registry_repository_iam_member.web_configuration_image.repository == local.web_deployment.artifactRepository &&
      google_artifact_registry_repository_iam_member.web_configuration_image.location == var.region &&
      google_artifact_registry_repository_iam_member.web_configuration_image.role == google_project_iam_custom_role.web_image_read.name &&
      google_artifact_registry_repository_iam_member.web_configuration_image.member == "serviceAccount:${module.target_execution["web"].service_accounts["apply"]}"
    )
    error_message = "Web may configure only market-web and its dedicated runtime, and only Web apply may read images in the current repository. No IAM administration, resource creation/deletion, deployment of another service, or database access is granted."
  }
}

run "reject_missing_explicit_repo_projection" {
  command = plan
  variables {
    deployment_configs = {
      for name, config in var.deployment_configs : name => config if name != "repo"
    }
  }
  expect_failures = [var.project_id, var.region]
}

run "reject_projection_for_another_target" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, {
      repo = jsonencode({
        schemaVersion = 1
        target        = "market"
        project       = { id = "demo-folio-alpha", number = "111222333444" }
        region        = "northamerica-northeast2"
        source        = { repositoryResource = "projects/demo-folio-alpha/locations/northamerica-northeast2/connections/financial-analysis-github/repositories/financial-analysis" }
        inputs        = { project_id = "demo-folio-alpha" }
      })
    })
  }
  expect_failures = [google_cloudbuild_trigger.plan]
}

run "disabled_portfolio_still_requires_explicit_projection" {
  command = plan
  variables {
    deployment_configs = {
      for name, config in var.deployment_configs : name => config if name != "portfolio"
    }
  }
  expect_failures = [google_cloudbuild_trigger.plan]
}

run "disabled_portfolio_rejects_cross_project_projection" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, {
      portfolio = jsonencode(merge(jsondecode(var.deployment_configs["portfolio"]), {
        project = { id = "other-project", number = "999888777666" }
      }))
    })
  }
  expect_failures = [google_cloudbuild_trigger.plan]
}

run "reject_noncanonical_projection_before_trigger_update" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, {
      repo = "{ \"inputs\":{\"project_id\":\"demo-folio-alpha\"},\"project\":{\"id\":\"demo-folio-alpha\",\"number\":\"111222333444\"},\"region\":\"northamerica-northeast2\",\"schemaVersion\":1,\"source\":{\"repositoryResource\":\"projects/demo-folio-alpha/locations/northamerica-northeast2/connections/financial-analysis-github/repositories/financial-analysis\"},\"target\":\"repo\"}"
    })
  }
  expect_failures = [google_cloudbuild_trigger.plan]
}

run "reject_repository_different_from_projection" {
  command = plan
  variables {
    repository_id = "projects/demo-folio-alpha/locations/northamerica-northeast2/connections/another/repositories/application"
  }
  expect_failures = [var.repository_id]
}

run "reject_projection_expansion_before_trigger_update" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, {
      repo = jsonencode({
        schemaVersion = 1
        target        = "repo"
        project       = { id = "demo-folio-alpha", number = "111222333444" }
        region        = "northamerica-northeast2"
        source        = { repositoryResource = "projects/demo-folio-alpha/locations/northamerica-northeast2/connections/financial-analysis-github/repositories/financial-analysis" }
        inputs        = { project_id = "demo-folio-alpha" }
        note          = "$_UNTRUSTED"
      })
    })
  }
  expect_failures = [google_cloudbuild_trigger.plan]
}

run "reject_nonnumeric_project_alias_in_projection" {
  command = plan
  variables {
    repository_id = "projects/another-project/locations/northamerica-northeast2/connections/github/repositories/application"
    deployment_configs = merge(var.deployment_configs, {
      repo = jsonencode({
        schemaVersion = 1
        target        = "repo"
        project       = { id = "demo-folio-alpha", number = "another-project" }
        region        = "northamerica-northeast2"
        source        = { repositoryResource = "projects/another-project/locations/northamerica-northeast2/connections/github/repositories/application" }
        inputs        = { project_id = "demo-folio-alpha" }
      })
    })
  }
  expect_failures = [var.repository_id]
}

run "web_rejects_unknown_public_build_substitution" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, {
      web = jsonencode(merge(jsondecode(var.deployment_configs["web"]), {
        build = merge(jsondecode(var.deployment_configs["web"]).build, { _BACKEND_TOKEN = "synthetic" })
      }))
    })
  }
  expect_failures = [google_cloudbuild_trigger.web_image_release]
}

run "web_rejects_mixed_build_region" {
  command = plan
  variables {
    deployment_configs = merge(var.deployment_configs, {
      web = jsonencode(merge(jsondecode(var.deployment_configs["web"]), {
        build = merge(jsondecode(var.deployment_configs["web"]).build, { _REGION = "us-east1" })
      }))
    })
  }
  expect_failures = [google_cloudbuild_trigger.web_image_release]
}

run "shared_image_builder_defaults_to_scoped_grants_without_legacy_restore" {
  command = plan

  assert {
    condition = (
      var.shared_image_build_legacy_binding == "remove" &&
      length(google_project_iam_member.shared_image_build_legacy) == 0 &&
      google_project_iam_member.shared_image_build_metadata.project == var.project_id &&
      google_project_iam_member.shared_image_build_metadata.role == google_project_iam_custom_role.build_metadata.name &&
      google_project_iam_member.shared_image_build_metadata.member == "serviceAccount:fa-build@demo-folio-alpha.iam.gserviceaccount.com" &&
      google_project_iam_member.shared_image_build_logging.project == var.project_id &&
      google_project_iam_member.shared_image_build_logging.role == "roles/logging.logWriter" &&
      google_project_iam_member.shared_image_build_logging.member == google_project_iam_member.shared_image_build_metadata.member
    )
    error_message = "The shared publisher defaults to legacy removal and only provenance/logging project grants; never restore the broad builder role implicitly."
  }

  assert {
    condition = (
      toset(keys(google_artifact_registry_repository_iam_member.shared_image_build_images)) == toset(["financial-analysis"]) &&
      alltrue([for grant in google_artifact_registry_repository_iam_member.shared_image_build_images : (
        grant.project == var.project_id && grant.location == var.region &&
        grant.repository == "financial-analysis" && grant.role == "roles/artifactregistry.writer" &&
        grant.member == google_project_iam_member.shared_image_build_metadata.member
      )])
    )
    error_message = "Artifact writes belong only to each explicitly selected existing image repository, never to a project-wide role or a state/plan bucket."
  }
}

run "shared_image_builder_rejects_implicit_migration_modes" {
  command = plan
  variables {
    shared_image_build_legacy_binding = "automatic"
  }
  expect_failures = [var.shared_image_build_legacy_binding]
}

# The import is overridden only in this offline plan. Live adoption must read
# the existing exact tuple and fail if absent; no cloud credentials/API here.
run "adopt_existing_shared_image_builder_tuple" {
  command = plan
  variables {
    shared_image_build_legacy_binding = "adopt"
  }
  override_resource {
    target = google_project_iam_member.shared_image_build_legacy[0]
    values = {
      id = "demo-folio-alpha/roles/cloudbuild.builds.builder/serviceAccount:fa-build@demo-folio-alpha.iam.gserviceaccount.com"
    }
  }

  assert {
    condition = (
      length(google_project_iam_member.shared_image_build_legacy) == 1 &&
      google_project_iam_member.shared_image_build_legacy[0].project == var.project_id &&
      google_project_iam_member.shared_image_build_legacy[0].role == "roles/cloudbuild.builds.builder" &&
      google_project_iam_member.shared_image_build_legacy[0].member == google_project_iam_member.shared_image_build_metadata.member
    )
    error_message = "Adoption may manage only the one existing shared builder tuple; it cannot replace any other project role or principal."
  }
}

run "shared_image_builder_removal_preserves_target_deployment_grants" {
  command = plan
  variables {
    shared_image_build_legacy_binding = "remove"
  }

  assert {
    condition = (
      length(google_project_iam_member.shared_image_build_legacy) == 0 &&
      google_project_iam_member.shared_image_build_logging.role == "roles/logging.logWriter" &&
      length(google_artifact_registry_repository_iam_member.shared_image_build_images) == 1 &&
      alltrue([for grant in [
        google_cloud_run_v2_service_iam_member.market_image_deployer,
        google_cloud_run_v2_service_iam_member.user_image_deployer,
        google_cloud_run_v2_service_iam_member.config_image_deployer,
        google_cloud_run_v2_service_iam_member.web_image_deployer,
      ] : grant.role == "roles/run.developer" && grant.member == local.shared_image_build_member]) &&
      alltrue([for grant in [
        google_service_account_iam_member.market_runtime_deployer["image"],
        google_service_account_iam_member.user_runtime_deployer["image"],
        google_service_account_iam_member.config_runtime_deployer["image"],
        google_service_account_iam_member.web_runtime_deployer["image"],
      ] : grant.role == "roles/iam.serviceAccountUser" && grant.member == local.shared_image_build_member])
    )
    error_message = "Retirement must remove only the adopted legacy tuple while preserving prepared narrow grants."
  }
}

run "explicit_shared_image_builder_rollback_retains_narrow_grants" {
  command = plan
  variables {
    shared_image_build_legacy_binding = "rollback"
  }

  assert {
    condition = (
      length(google_project_iam_member.shared_image_build_legacy) == 1 &&
      google_project_iam_member.shared_image_build_legacy[0].project == var.project_id &&
      google_project_iam_member.shared_image_build_legacy[0].role == "roles/cloudbuild.builds.builder" &&
      google_project_iam_member.shared_image_build_legacy[0].member == "serviceAccount:fa-build@demo-folio-alpha.iam.gserviceaccount.com" &&
      google_project_iam_member.shared_image_build_logging.role == "roles/logging.logWriter" &&
      length(google_artifact_registry_repository_iam_member.shared_image_build_images) == 1
    )
    error_message = "An explicit administrator rollback may restore only the original tuple and must keep the narrow grants."
  }
}

run "provision_only_user_invitation_secrets_and_runtime_grants" {
  command = plan
  variables {
    user_invitation_secrets_enabled = true
  }

  assert {
    condition = (
      toset(keys(google_secret_manager_secret.user_invitation)) == toset([
        "foliocrew-invitation-admin-uid", "foliocrew-invitation-mail-key"
      ]) &&
      alltrue([for secret in google_secret_manager_secret.user_invitation :
      secret.project == var.project_id && secret.replication[0].user_managed[0].replicas[0].location == var.region]) &&
      length(google_secret_manager_secret_iam_member.user_invitation_runtime) == 2 &&
      alltrue([for grant in google_secret_manager_secret_iam_member.user_invitation_runtime :
        grant.role == "roles/secretmanager.secretAccessor" &&
      grant.member == "serviceAccount:${local.user_deployment.inputs.runtime_account_id}@${var.project_id}.iam.gserviceaccount.com"])
    )
    error_message = "Each User invitation secret must grant access only to the existing User runtime identity."
  }
}

run "config_keepwarm_is_disabled_by_default" {
  command = plan

  assert {
    condition     = length(google_cloud_scheduler_job.config_keepwarm) == 0
    error_message = "Config keep-warm scheduler must stay disabled unless explicitly opted in."
  }
}

run "config_keepwarm_provisions_scheduler_ping_when_enabled" {
  command = plan
  variables {
    config_keepwarm_enabled = true
  }
  override_data {
    target = data.google_cloud_run_v2_service.config_keepwarm[0]
    values = {
      uri = "https://config-api-111222333444.northamerica-northeast2.run.app"
    }
  }

  assert {
    condition = (
      length(google_cloud_scheduler_job.config_keepwarm) == 1 &&
      google_cloud_scheduler_job.config_keepwarm[0].name == "fa-config-keepwarm" &&
      google_cloud_scheduler_job.config_keepwarm[0].schedule == "*/8 * * * *" &&
      one(google_cloud_scheduler_job.config_keepwarm[0].http_target).http_method == "GET" &&
      one(google_cloud_scheduler_job.config_keepwarm[0].http_target).uri == "https://config-api-111222333444.northamerica-northeast2.run.app/health"
    )
    error_message = "Enabled Config keep-warm must schedule an 8-minute GET /health ping against config-api."
  }
}

run "market_keepwarm_is_disabled_by_default" {
  command = plan

  assert {
    condition     = length(google_cloud_scheduler_job.market_keepwarm) == 0
    error_message = "Market keep-warm scheduler must stay disabled unless explicitly opted in."
  }
}

run "market_keepwarm_provisions_scheduler_ping_when_enabled" {
  command = plan
  variables {
    market_keepwarm_enabled = true
  }
  override_data {
    target = data.google_cloud_run_v2_service.market_keepwarm[0]
    values = {
      uri = "https://market-api-111222333444.northamerica-northeast2.run.app"
    }
  }

  assert {
    condition = (
      length(google_cloud_scheduler_job.market_keepwarm) == 1 &&
      google_cloud_scheduler_job.market_keepwarm[0].name == "fa-market-keepwarm" &&
      google_cloud_scheduler_job.market_keepwarm[0].schedule == "*/8 * * * *" &&
      one(google_cloud_scheduler_job.market_keepwarm[0].http_target).http_method == "GET" &&
      one(google_cloud_scheduler_job.market_keepwarm[0].http_target).uri == "https://market-api-111222333444.northamerica-northeast2.run.app/health"
    )
    error_message = "Enabled Market keep-warm must schedule an 8-minute GET /health ping against market-api."
  }
}
