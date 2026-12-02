locals {
  project_id       = var.deployment.project_id
  region           = var.deployment.region
  existing_web_uid = var.deployment.existing_service_uid
  agent_link_mode  = try(var.workspace_edge.agent_link_mode, null)
  environment = tomap(merge(
    var.owner_environment == null ? {} : var.owner_environment,
    var.workspace_invitation_mode == null ? {} : {
      FOLIOCREW_INVITATION_UI_ENABLED       = "1"
      FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED = var.workspace_invitation_mode == "required" ? "1" : "0"
    },
    var.workspace_edge == null ? {} : {
      FOLIOCREW_EDGE_BROWSER_ORIGIN = var.workspace_edge.browser_origin
      FOLIOCREW_EDGE_PUBLIC_KEY     = var.workspace_edge.public_key
    },
    local.agent_link_mode == null ? {} : {
      FOLIOVIEW_AGENT_BRAND_ORIGIN = "https://mcp.foliocrew.app"
      FOLIOVIEW_AGENT_PREFER_BRAND = local.agent_link_mode == "preferred" ? "1" : "0"
    },
  ))
  service_configuration = {
    port              = 8080
    memory            = "512Mi"
    min_instances     = 1
    max_instances     = 12
    concurrency       = 80
    timeout_seconds   = 300
    startup_cpu_boost = true
    ingress           = "INGRESS_TRAFFIC_ALL"
  }
}

provider "google" {
  project                         = local.project_id
  region                          = local.region
  add_terraform_attribution_label = false
}

# The existing runtime identity is adopted, not created or renamed. Its IAM
# belongs to the administrator-managed Web configuration in bootstrap/.
module "runtime_identity" {
  source = "../../../modules/service-identity"

  project_id   = local.project_id
  account_id   = var.deployment.runtime_account_id
  display_name = var.deployment.runtime_account_id
  description  = ""

  secret_ids                = {}
  deployer_service_accounts = {}
}

module "web" {
  source = "../../../modules/cloud-run-service"

  project_id              = local.project_id
  region                  = local.region
  name                    = "market-web"
  runtime_service_account = module.runtime_identity.email

  # Creation-only input required by the shared contract. Imports and subsequent
  # configuration applies preserve the live image and release-owned traffic.
  image = var.deployment.creation_image

  port              = local.service_configuration.port
  memory            = local.service_configuration.memory
  min_instances     = local.service_configuration.min_instances
  max_instances     = local.service_configuration.max_instances
  concurrency       = local.service_configuration.concurrency
  timeout_seconds   = local.service_configuration.timeout_seconds
  startup_cpu_boost = local.service_configuration.startup_cpu_boost
  ingress           = local.service_configuration.ingress

  # The browser client receives public Firebase and API configuration at build
  # time through the retained image trigger. Owner settings are server-only.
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
data "google_cloud_run_v2_service" "web_boundary" {
  project  = local.project_id
  location = local.region
  name     = "market-web"

  lifecycle {
    postcondition {
      condition     = self.uid == local.existing_web_uid
      error_message = "Web adoption requires the inventoried service UID; never recreate market-web."
    }

    postcondition {
      condition     = self.invoker_iam_disabled
      error_message = "Web's existing public access uses disabled invoker IAM checks; review a separate access-mode change."
    }

    postcondition {
      condition     = try(self.scaling[0].max_instance_count, 0) == 2
      error_message = "Web's existing service-wide maximum of two must be preserved; the shared controller owns revision scaling only."
    }
  }
}
