variable "chatgpt_work_key_version" {
  description = "Pinned numeric version of the externally populated chatgpt-work-callback secret. Empty disables Work events."
  type        = string
  default     = ""
  nullable    = false
  validation {
    condition     = var.chatgpt_work_key_version == "" || can(regex("^[1-9][0-9]*$", var.chatgpt_work_key_version))
    error_message = "Use a numeric Secret Manager version."
  }
}

variable "chatgpt_work_scheduler_enabled" {
  description = "Enable one shared minute job for due ChatGPT schedules and delivery retries."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.chatgpt_work_scheduler_enabled || var.chatgpt_work_key_version != ""
    error_message = "Configure a Work callback key version before enabling scheduled delivery."
  }
}

locals {
  work_configured = var.chatgpt_work_key_version != ""
  work_endpoint   = "${var.deployment.hub_origin}/internal/v2/chatgpt-work/dispatch"
  work_environment = merge(local.work_configured ? {
    HUB_CHATGPT_WORK_EVENTS_ENABLED = "1"
    } : {}, var.chatgpt_work_scheduler_enabled ? {
    HUB_WORK_SCHEDULER_EMAIL   = google_service_account.work_dispatch[0].email
    HUB_WORK_SCHEDULER_SUBJECT = google_service_account.work_dispatch[0].unique_id
  } : {})
  work_secret_environment = local.work_configured ? {
    HUB_WORK_CALLBACK_KEY = {
      secret  = "projects/${local.project_id}/secrets/chatgpt-work-callback"
      version = var.chatgpt_work_key_version
    }
  } : {}
}

resource "google_service_account" "work_dispatch" {
  count        = var.chatgpt_work_scheduler_enabled ? 1 : 0
  project      = local.project_id
  account_id   = "fa-hub-work-dispatch"
  display_name = "Foliocrew ChatGPT Work scheduler"
  description  = "Calls only the Work dispatch route with an audience-bound identity. No database or callback secret access."
}

resource "google_cloud_scheduler_job" "chatgpt_work" {
  count            = var.chatgpt_work_scheduler_enabled ? 1 : 0
  project          = local.project_id
  region           = local.region
  name             = "agent-hub-chatgpt-work"
  schedule         = "* * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "55s"
  retry_config { retry_count = 0 }
  http_target {
    uri         = local.work_endpoint
    http_method = "POST"
    headers = {
      "Content-Type"         = "application/json"
      "X-FolioView-Contract" = "folioview.agent-workspace.v2.0"
    }
    body = base64encode(jsonencode({ contractVersion = "folioview.agent-workspace.v2.0" }))
    oidc_token {
      service_account_email = google_service_account.work_dispatch[0].email
      audience              = local.work_endpoint
    }
  }
}
