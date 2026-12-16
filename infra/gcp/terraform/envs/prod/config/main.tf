locals {
  project_id           = var.deployment.project_id
  region               = var.deployment.region
  existing_config_uid  = var.deployment.existing_service_uid
  browser_cors_origins = join(",", concat([var.deployment.web_origin], var.browser_origin_aliases))
  environment = merge({
    CORS_ORIGINS         = local.browser_cors_origins
    FIREBASE_PROJECT_ID  = local.project_id
    FIRESTORE_DATABASE   = "(default)"
    CONFIG_STORE_BACKEND = "firestore"
  }, var.require_workspace_admission ? { FOLIOCREW_REQUIRE_ADMISSION_CLAIM = "1" } : {}, local.permission_enforcement_environment)
  service_configuration = {
    port                  = 8080
    memory                = "512Mi"
    min_instances         = 0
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
# belongs to the administrator-managed Config configuration in bootstrap/.
module "runtime_identity" {
  source = "../../../modules/service-identity"

  project_id   = local.project_id
  account_id   = var.deployment.runtime_account_id
  display_name = var.deployment.runtime_account_id
  description  = ""

  secret_ids                = {}
  deployer_service_accounts = {}
}

module "config" {
  source = "../../../modules/cloud-run-service"

  project_id              = local.project_id
  region                  = local.region
  name                    = "config-api"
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
  secret_environment = {}

  # Public invocation already uses invokerIamDisabled=true. Do not add an
  # allUsers grant or mistake this no-new-IAM choice for a private service.
  allow_unauthenticated    = false
  invoker_service_accounts = {}
}

# Read independently during planning, before any controller work. These imported
# boundaries are observed, not written by the shared configuration controller.
# A missing/replaced service or changed access/cap must fail the plan rather
# than defer discovery until after a native create could have been applied.
data "google_cloud_run_v2_service" "config_boundary" {
  project  = local.project_id
  location = local.region
  name     = "config-api"

  lifecycle {
    postcondition {
      condition     = self.uid == local.existing_config_uid
      error_message = "Config adoption requires the inventoried service UID; never recreate config-api."
    }

    postcondition {
      condition     = self.invoker_iam_disabled
      error_message = "Config's existing public access uses disabled invoker IAM checks; review a separate access-mode change."
    }

    postcondition {
      condition     = contains([1, 2], try(self.scaling[0].max_instance_count, 0))
      error_message = "Config's service-wide maximum must remain 1 during transition or 2 under upgraded capacity."
    }
  }
}
