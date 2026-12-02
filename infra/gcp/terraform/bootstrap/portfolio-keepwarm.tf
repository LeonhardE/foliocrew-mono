variable "portfolio_keepwarm_enabled" {
  description = "Explicit opt-in to an 8-minute authenticated /health Cloud Scheduler keep-warm job for private portfolio-api."
  type        = bool
  default     = false
  nullable    = false

  validation {
    condition     = !var.portfolio_keepwarm_enabled || var.portfolio_provisioning_stage == "service"
    error_message = "Portfolio keep-warm requires portfolio_provisioning_stage = \"service\"."
  }
}

variable "portfolio_service_uri" {
  description = "Optional HTTPS origin for portfolio-api when enabling keep-warm; defaults to the live Cloud Run service URI."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition = var.portfolio_service_uri == null ? true : try(
      length(var.portfolio_service_uri) <= 2048 &&
      can(regex("^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$", var.portfolio_service_uri)),
      false,
    )
    error_message = "Use one canonical lowercase HTTPS origin for portfolio_service_uri without path, query, port, userinfo, or fragment."
  }
}

data "google_cloud_run_v2_service" "portfolio_keepwarm" {
  count = var.portfolio_keepwarm_enabled && var.portfolio_service_uri == null ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = "portfolio-api"
}

locals {
  portfolio_keepwarm_uri = var.portfolio_keepwarm_enabled ? coalesce(
    var.portfolio_service_uri,
    try(data.google_cloud_run_v2_service.portfolio_keepwarm[0].uri, ""),
  ) : null
}

module "portfolio_keepwarm_identity" {
  count  = var.portfolio_keepwarm_enabled ? 1 : 0
  source = "../modules/service-identity"

  project_id   = var.project_id
  account_id   = "fa-portfolio-keepwarm"
  display_name = "FolioView Portfolio keep-warm"
  description  = "Least-privilege OIDC caller for scheduled portfolio-api /health warm pings."
}

resource "google_cloud_run_v2_service_iam_member" "portfolio_keepwarm_invoker" {
  count = var.portfolio_keepwarm_enabled ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = "portfolio-api"
  role     = "roles/run.invoker"
  member   = module.portfolio_keepwarm_identity[0].member
}

resource "google_cloud_scheduler_job" "portfolio_keepwarm" {
  count = var.portfolio_keepwarm_enabled ? 1 : 0

  project          = var.project_id
  region           = var.region
  name             = "fa-portfolio-keepwarm"
  description      = "Keep one portfolio-api instance warm with authenticated /health pings."
  schedule         = "*/8 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "30s"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "GET"
    uri         = "${local.portfolio_keepwarm_uri}/health"

    oidc_token {
      service_account_email = module.portfolio_keepwarm_identity[0].email
      audience              = local.portfolio_keepwarm_uri
    }
  }

  depends_on = [google_cloud_run_v2_service_iam_member.portfolio_keepwarm_invoker]
}
