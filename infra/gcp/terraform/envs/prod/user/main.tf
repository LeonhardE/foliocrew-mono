locals {
  project_id           = var.deployment.project_id
  region               = var.deployment.region
  existing_user_uid    = var.deployment.existing_service_uid
  browser_cors_origins = join(",", concat([var.deployment.web_origin], var.browser_origin_aliases))
  projected_hub_trust = {
    for key, value in coalesce(var.hub_trust, tomap({})) : key => value
    if !startswith(key, "USER_PRIVATE_OWNER_")
  }
  hub_trust_environment = alltrue([for value in values(local.projected_hub_trust) : value == ""]) ? {} : local.projected_hub_trust
  web_recovery_environment = {
    for key, value in coalesce(var.hub_trust, tomap({})) : key => value
    if startswith(key, "USER_PRIVATE_OWNER_")
  }
  report_trust_environment = length(local.hub_trust_environment) == 0 ? {} : {
    USER_REPORT_DELEGATION_AUDIENCE = "${local.hub_trust_environment.USER_SERVICE_AUDIENCE}/internal/v2/private-resources/report-source-decisions"
  }
  environment = merge({
    FIREBASE_PROJECT_ID = local.project_id
    CORS_ORIGINS        = local.browser_cors_origins
    FIRESTORE_DATABASE  = "user-data"
    USER_STORE_BACKEND  = "firestore"
    MARKET_API_BASE_URL = var.deployment.market_origin
    }, local.hub_trust_environment, local.report_trust_environment, local.web_recovery_environment,
    local.private_prepare_environment, local.private_current_environment, local.workspace_invitation_environment,
  local.permission_callers_environment)
  service_configuration = {
    port                  = 8080
    memory                = "512Mi"
    min_instances         = 1
    max_instances         = 12
    concurrency           = 20
    timeout_seconds       = 60
    startup_cpu_boost     = true
    service_max_instances = 2
    ingress               = "INGRESS_TRAFFIC_ALL"
  }
}

provider "google" {
  project                         = local.project_id
  region                          = local.region
  add_terraform_attribution_label = false
}

# The existing runtime identity is adopted, not created or renamed. Its IAM
# belongs to the administrator-managed User configuration in bootstrap/.
module "runtime_identity" {
  source = "../../../modules/service-identity"

  project_id   = local.project_id
  account_id   = var.deployment.runtime_account_id
  display_name = var.deployment.runtime_account_id
  description  = ""

  secret_ids                = {}
  deployer_service_accounts = {}
}

module "user" {
  source = "../../../modules/cloud-run-service"

  project_id              = local.project_id
  region                  = local.region
  name                    = "user-api"
  runtime_service_account = module.runtime_identity.email

  # Creation-only input required by the shared contract. Imports and subsequent
  # configuration applies preserve the live image and release-owned traffic.
  image = var.deployment.creation_image

  port                  = local.service_configuration.port
  memory                = local.service_configuration.memory
  min_instances         = local.service_configuration.min_instances
  max_instances         = local.service_configuration.max_instances
  concurrency           = local.service_configuration.concurrency
  timeout_seconds       = local.service_configuration.timeout_seconds
  startup_cpu_boost     = local.service_configuration.startup_cpu_boost
  service_max_instances = local.service_configuration.service_max_instances
  ingress               = local.service_configuration.ingress

  environment        = local.environment
  secret_environment = local.workspace_invitation_secrets

  # Public invocation already uses invokerIamDisabled=true. Do not add an
  # allUsers grant or mistake this no-new-IAM choice for a private service.
  allow_unauthenticated    = false
  invoker_service_accounts = {}
}

# Read independently during planning, before any controller work. These imported
# boundaries are observed, not written by the shared configuration controller.
# A missing/replaced service or changed access/cap must fail the plan rather
# than defer discovery until after a native create could have been applied.
data "google_cloud_run_v2_service" "user_boundary" {
  project  = local.project_id
  location = local.region
  name     = "user-api"

  lifecycle {
    postcondition {
      condition     = self.uid == local.existing_user_uid
      error_message = "User adoption requires the inventoried service UID; never recreate user-api."
    }

    postcondition {
      condition     = self.invoker_iam_disabled
      error_message = "User's existing public access uses disabled invoker IAM checks; review a separate access-mode change."
    }

    postcondition {
      condition     = contains([1, 2], try(self.scaling[0].max_instance_count, 0))
      error_message = "User's service-wide maximum must remain 1 during transition or 2 under warm capacity."
    }
  }
}
