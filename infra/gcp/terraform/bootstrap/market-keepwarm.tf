variable "market_keepwarm_enabled" {
  description = "Explicit opt-in to an 8-minute Cloud Scheduler /health keep-warm job for market-api."
  type        = bool
  default     = false
  nullable    = false
}

variable "market_service_uri" {
  description = "Optional HTTPS origin for market-api when enabling keep-warm; defaults to the live Cloud Run service URI."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition = var.market_service_uri == null ? true : try(
      length(var.market_service_uri) <= 2048 &&
      can(regex("^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$", var.market_service_uri)),
      false,
    )
    error_message = "Use one canonical lowercase HTTPS origin for market_service_uri without path, query, port, userinfo, or fragment."
  }
}

data "google_cloud_run_v2_service" "market_keepwarm" {
  count = var.market_keepwarm_enabled && var.market_service_uri == null ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = "market-api"
}

locals {
  market_keepwarm_uri = var.market_keepwarm_enabled ? coalesce(
    var.market_service_uri,
    try(data.google_cloud_run_v2_service.market_keepwarm[0].uri, ""),
  ) : null
}

resource "google_cloud_scheduler_job" "market_keepwarm" {
  count = var.market_keepwarm_enabled ? 1 : 0

  project          = var.project_id
  region           = var.region
  name             = "fa-market-keepwarm"
  description      = "Keep one market-api instance warm with periodic /health pings."
  schedule         = "*/8 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "30s"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "GET"
    uri         = "${local.market_keepwarm_uri}/health"
  }
}
