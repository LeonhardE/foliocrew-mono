variable "config_keepwarm_enabled" {
  description = "Explicit opt-in to an 8-minute Cloud Scheduler /health keep-warm job for config-api."
  type        = bool
  default     = false
  nullable    = false
}

variable "config_service_uri" {
  description = "Optional HTTPS origin for config-api when enabling keep-warm; defaults to the live Cloud Run service URI."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition = var.config_service_uri == null ? true : try(
      length(var.config_service_uri) <= 2048 &&
      can(regex("^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$", var.config_service_uri)),
      false,
    )
    error_message = "Use one canonical lowercase HTTPS origin for config_service_uri without path, query, port, userinfo, or fragment."
  }
}

data "google_cloud_run_v2_service" "config_keepwarm" {
  count = var.config_keepwarm_enabled && var.config_service_uri == null ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = "config-api"
}

locals {
  config_keepwarm_uri = var.config_keepwarm_enabled ? coalesce(
    var.config_service_uri,
    try(data.google_cloud_run_v2_service.config_keepwarm[0].uri, ""),
  ) : null
}

resource "google_cloud_scheduler_job" "config_keepwarm" {
  count = var.config_keepwarm_enabled ? 1 : 0

  project          = var.project_id
  region           = var.region
  name             = "fa-config-keepwarm"
  description      = "Keep one config-api instance warm with periodic /health pings."
  schedule         = "*/8 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "30s"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "GET"
    uri         = "${local.config_keepwarm_uri}/health"
  }
}
