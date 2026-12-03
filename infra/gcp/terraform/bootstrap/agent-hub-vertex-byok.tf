# Optional Agent Hub Vertex AI starter trial IAM, BYOK KMS CryptoKey IAM, Cloud KMS Audit Logs,
# and project-level quota/billing ceiling guardrails. Completely inert by default.
variable "agent_hub_vertex_byok_stage" {
  description = "Administrator opt-in stage for Agent Hub Vertex AI + BYOK KMS IAM: none, prepare (before byok-credential-key exists), or active (after business root creates byok-credential-key)."
  type        = string
  default     = "none"
  nullable    = false
  validation {
    condition = contains(["none", "prepare", "active"], var.agent_hub_vertex_byok_stage) && (
      var.agent_hub_vertex_byok_stage == "none" || var.agent_hub_provisioning_stage == "service"
    )
    error_message = "Vertex AI / BYOK IAM requires an explicitly retained Hub service stage. Use none, prepare, or active."
  }
}

variable "agent_hub_vertex_quota_enabled" {
  description = "Configure GCP Cloud Quotas RPM/RPD caps on aiplatform.googleapis.com for Vertex AI trial spend containment."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.agent_hub_vertex_quota_enabled || var.agent_hub_vertex_byok_stage != "none"
    error_message = "Enable Vertex AI / BYOK preparation before configuring Vertex AI quota caps."
  }
}

variable "agent_hub_vertex_quota_location" {
  description = "Vertex AI region covered by the conservative quota cap."
  type        = string
  default     = "northamerica-northeast1"
  nullable    = false
  validation {
    condition     = can(regex("^[a-z]+(-[a-z0-9]+)+[0-9]$", var.agent_hub_vertex_quota_location))
    error_message = "Use a canonical lowercase Google Cloud region for Vertex AI quota dimensions."
  }
}

variable "agent_hub_vertex_quota_rpm_cap" {
  description = "Hard requests-per-minute quota preference on Vertex AI GenerateContent."
  type        = number
  default     = 5
  nullable    = false
  validation {
    condition = (
      var.agent_hub_vertex_quota_rpm_cap >= 1 &&
      var.agent_hub_vertex_quota_rpm_cap <= 30 &&
      floor(var.agent_hub_vertex_quota_rpm_cap) == var.agent_hub_vertex_quota_rpm_cap
    )
    error_message = "Keep the Vertex AI RPM cap an integer between 1 and 30."
  }
}

variable "agent_hub_vertex_quota_rpd_cap" {
  description = "Hard requests-per-day quota preference on Vertex AI GenerateContent."
  type        = number
  default     = 20
  nullable    = false
  validation {
    condition = (
      var.agent_hub_vertex_quota_rpd_cap >= 1 &&
      var.agent_hub_vertex_quota_rpd_cap <= 60 &&
      floor(var.agent_hub_vertex_quota_rpd_cap) == var.agent_hub_vertex_quota_rpd_cap
    )
    error_message = "Keep the Vertex AI RPD cap an integer between 1 and 60."
  }
}

variable "agent_hub_vertex_quota_rpm_id" {
  description = "Cloud Quotas quota_id for Vertex AI requests per minute."
  type        = string
  default     = "GenerateContentRequestsPerMinutePerProjectPerRegionPerBaseModel"
  nullable    = false
  validation {
    condition     = can(regex("^[A-Za-z0-9._-]{4,128}$", var.agent_hub_vertex_quota_rpm_id))
    error_message = "Provide a valid Cloud Quotas RPM quota_id."
  }
}

variable "agent_hub_vertex_quota_rpd_id" {
  description = "Cloud Quotas quota_id for Vertex AI requests per day."
  type        = string
  default     = "GenerateContentRequestsPerDayPerProjectPerRegionPerBaseModel"
  nullable    = false
  validation {
    condition     = can(regex("^[A-Za-z0-9._-]{4,128}$", var.agent_hub_vertex_quota_rpd_id))
    error_message = "Provide a valid Cloud Quotas RPD quota_id."
  }
}

variable "agent_hub_vertex_quota_base_model" {
  description = "Optional base_model dimension for Vertex AI quota caps; empty omits the dimension."
  type        = string
  default     = "gemini-4-hydrogen"
  nullable    = false
  validation {
    condition     = var.agent_hub_vertex_quota_base_model == "" || can(regex("^[a-z0-9._-]{2,64}$", var.agent_hub_vertex_quota_base_model))
    error_message = "Provide empty or a valid lowercase base_model identifier."
  }
}

variable "agent_hub_vertex_quota_contact_email" {
  description = "Optional administrator contact email for Cloud Quotas preference notifications."
  type        = string
  default     = ""
  nullable    = false
  validation {
    condition     = var.agent_hub_vertex_quota_contact_email == "" || can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.agent_hub_vertex_quota_contact_email))
    error_message = "Provide empty or a valid contact email address."
  }
}

variable "agent_hub_billing_account_id" {
  description = "Optional Cloud Billing account ID (XXXXXX-XXXXXX-XXXXXX) enabling project (< US$40) and Vertex AI trial (< US$1) monthly budget alerts."
  type        = string
  default     = ""
  nullable    = false
  validation {
    condition = var.agent_hub_billing_account_id == "" || (
      var.agent_hub_provisioning_stage == "service" &&
      can(regex("^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$", var.agent_hub_billing_account_id))
    )
    error_message = "Billing budget guardrails require the retained Hub service stage and a canonical 012345-6789AB-CDEF01 billing account ID."
  }
}

variable "agent_hub_project_monthly_budget_usd" {
  description = "Total GCP project monthly budget alert ceiling in USD (stays safely <= 40 USD / ~55 CAD)."
  type        = number
  default     = 40
  nullable    = false
  validation {
    condition = (
      var.agent_hub_project_monthly_budget_usd >= 1 &&
      var.agent_hub_project_monthly_budget_usd <= 40 &&
      floor(var.agent_hub_project_monthly_budget_usd) == var.agent_hub_project_monthly_budget_usd
    )
    error_message = "Keep the monthly project budget ceiling an integer between 1 and 40 USD."
  }
}

variable "agent_hub_vertex_trial_monthly_budget_usd" {
  description = "Monthly Vertex AI Gemini trial budget alert ceiling in USD (1 USD conservative default)."
  type        = number
  default     = 1
  nullable    = false
  validation {
    condition = (
      var.agent_hub_vertex_trial_monthly_budget_usd >= 1 &&
      var.agent_hub_vertex_trial_monthly_budget_usd <= 5 &&
      floor(var.agent_hub_vertex_trial_monthly_budget_usd) == var.agent_hub_vertex_trial_monthly_budget_usd
    )
    error_message = "Keep the monthly Vertex trial budget ceiling an integer between 1 and 5 USD."
  }
}

variable "agent_hub_vertex_billing_service_id" {
  description = "Cloud Billing service ID for Vertex AI budget scoping."
  type        = string
  default     = "C7E2-9256-1C43"
  nullable    = false
  validation {
    condition     = can(regex("^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$", var.agent_hub_vertex_billing_service_id))
    error_message = "Use a canonical 4-4-4 hex Cloud Billing service ID."
  }
}

locals {
  agent_hub_vertex_byok_prepare = var.agent_hub_vertex_byok_stage != "none"
  agent_hub_vertex_byok_active  = var.agent_hub_vertex_byok_stage == "active"
  agent_hub_byok_key            = "${local.agent_hub_signing_ring}/cryptoKeys/byok-credential-key"
  agent_hub_project_number      = try(jsondecode(local.repo_deployment_config).project.number, "")
  agent_hub_vertex_quota_dimensions = merge(
    { region = var.agent_hub_vertex_quota_location },
    var.agent_hub_vertex_quota_base_model == "" ? {} : { base_model = var.agent_hub_vertex_quota_base_model },
  )
}

resource "google_project_service" "agent_hub_vertex_ai" {
  count              = local.agent_hub_vertex_byok_prepare ? 1 : 0
  project            = var.project_id
  service            = "aiplatform.googleapis.com"
  disable_on_destroy = false
}

# Enforce Cloud Audit Logs across Cloud KMS admin/data operations for BYOK decrypt auditability.
resource "google_project_iam_audit_config" "agent_hub_kms_audit" {
  count   = local.agent_hub_vertex_byok_prepare ? 1 : 0
  project = var.project_id
  service = "cloudkms.googleapis.com"

  audit_log_config {
    log_type = "ADMIN_READ"
  }
  audit_log_config {
    log_type = "DATA_READ"
  }
  audit_log_config {
    log_type = "DATA_WRITE"
  }
}

# Minimal Vertex AI user grant exclusively on agent-hub-api's runtime service account.
resource "google_project_iam_member" "agent_hub_vertex_ai_user" {
  count   = local.agent_hub_vertex_byok_prepare ? 1 : 0
  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = "serviceAccount:${local.agent_hub_runtime_email}"
}

# Exclusive CryptoKey encrypter/decrypter access on byok-credential-key for agent-hub-api alone.
resource "google_kms_crypto_key_iam_member" "agent_hub_byok_kms_runtime" {
  count         = local.agent_hub_vertex_byok_active ? 1 : 0
  crypto_key_id = local.agent_hub_byok_key
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${local.agent_hub_runtime_email}"
}

resource "google_kms_crypto_key_iam_member" "agent_hub_byok_kms_metadata" {
  for_each      = local.agent_hub_vertex_byok_active ? local.agent_hub_phase_accounts : {}
  crypto_key_id = local.agent_hub_byok_key
  role          = google_project_iam_custom_role.agent_hub[each.key == "plan" ? "signing_key_read" : "signing_key_configuration"].name
  member        = "serviceAccount:${each.value}"
}

resource "google_project_service" "agent_hub_cloud_quotas" {
  count              = var.agent_hub_vertex_quota_enabled ? 1 : 0
  project            = var.project_id
  service            = "cloudquotas.googleapis.com"
  disable_on_destroy = false
}

resource "google_cloud_quotas_quota_preference" "agent_hub_vertex_rpm" {
  count                = var.agent_hub_vertex_quota_enabled ? 1 : 0
  parent               = "projects/${var.project_id}"
  name                 = "agent-hub-vertex-rpm-cap"
  service              = "aiplatform.googleapis.com"
  quota_id             = var.agent_hub_vertex_quota_rpm_id
  dimensions           = local.agent_hub_vertex_quota_dimensions
  ignore_safety_checks = "QUOTA_DECREASE_PERCENTAGE_TOO_HIGH"
  contact_email        = var.agent_hub_vertex_quota_contact_email == "" ? null : var.agent_hub_vertex_quota_contact_email

  quota_config {
    preferred_value = tostring(var.agent_hub_vertex_quota_rpm_cap)
  }

  depends_on = [
    google_project_service.agent_hub_cloud_quotas,
    google_project_service.agent_hub_vertex_ai,
  ]
}

resource "google_cloud_quotas_quota_preference" "agent_hub_vertex_rpd" {
  count                = var.agent_hub_vertex_quota_enabled ? 1 : 0
  parent               = "projects/${var.project_id}"
  name                 = "agent-hub-vertex-rpd-cap"
  service              = "aiplatform.googleapis.com"
  quota_id             = var.agent_hub_vertex_quota_rpd_id
  dimensions           = local.agent_hub_vertex_quota_dimensions
  ignore_safety_checks = "QUOTA_DECREASE_PERCENTAGE_TOO_HIGH"
  contact_email        = var.agent_hub_vertex_quota_contact_email == "" ? null : var.agent_hub_vertex_quota_contact_email

  quota_config {
    preferred_value = tostring(var.agent_hub_vertex_quota_rpd_cap)
  }

  depends_on = [
    google_project_service.agent_hub_cloud_quotas,
    google_project_service.agent_hub_vertex_ai,
  ]
}

resource "google_project_service" "agent_hub_billing_budgets" {
  count              = var.agent_hub_billing_account_id != "" ? 1 : 0
  project            = var.project_id
  service            = "billingbudgets.googleapis.com"
  disable_on_destroy = false
}

resource "google_billing_budget" "agent_hub_project_monthly_ceiling" {
  count           = var.agent_hub_billing_account_id != "" ? 1 : 0
  billing_account = var.agent_hub_billing_account_id
  display_name    = "${var.project_id} Monthly Ceiling USD"

  budget_filter {
    projects = ["projects/${local.agent_hub_project_number}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.agent_hub_project_monthly_budget_usd)
    }
  }

  threshold_rules {
    threshold_percent = 0.5
    spend_basis       = "CURRENT_SPEND"
  }
  threshold_rules {
    threshold_percent = 0.8
    spend_basis       = "CURRENT_SPEND"
  }
  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "CURRENT_SPEND"
  }
  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "FORECASTED_SPEND"
  }

  depends_on = [google_project_service.agent_hub_billing_budgets]
}

resource "google_billing_budget" "agent_hub_vertex_trial_monthly_ceiling" {
  count           = var.agent_hub_billing_account_id != "" ? 1 : 0
  billing_account = var.agent_hub_billing_account_id
  display_name    = "${var.project_id} Vertex Trial Ceiling USD"

  budget_filter {
    projects = ["projects/${local.agent_hub_project_number}"]
    services = ["services/${var.agent_hub_vertex_billing_service_id}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.agent_hub_vertex_trial_monthly_budget_usd)
    }
  }

  threshold_rules {
    threshold_percent = 0.5
    spend_basis       = "CURRENT_SPEND"
  }
  threshold_rules {
    threshold_percent = 0.8
    spend_basis       = "CURRENT_SPEND"
  }
  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "CURRENT_SPEND"
  }

  depends_on = [google_project_service.agent_hub_billing_budgets]
}
