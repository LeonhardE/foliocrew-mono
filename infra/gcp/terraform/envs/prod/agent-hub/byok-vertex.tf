variable "byok_dispatch_enabled" {
  description = "Default-off gate for four-provider personal API Key (BYOK) execution dispatch until live acceptance."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.byok_dispatch_enabled || (var.provider_connection_slots_enabled && var.agent_owned_mode_enabled)
    error_message = "Four-provider BYOK dispatch requires explicit provider slots and personal Agent mode."
  }
}

variable "gemini_trial_enabled" {
  description = "Default-off gate for the bounded Vertex AI Gemini free starter trial until live acceptance."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.gemini_trial_enabled || (var.provider_connection_slots_enabled && var.agent_owned_mode_enabled)
    error_message = "Gemini starter trial requires explicit provider slots and personal Agent mode."
  }
}

variable "gemini_trial_user_monthly_limit" {
  description = "Conservative per-user monthly run ceiling for the Vertex AI Gemini starter trial."
  type        = number
  default     = 5
  nullable    = false
  validation {
    condition = (
      var.gemini_trial_user_monthly_limit >= 1 &&
      var.gemini_trial_user_monthly_limit <= 10 &&
      floor(var.gemini_trial_user_monthly_limit) == var.gemini_trial_user_monthly_limit
    )
    error_message = "Keep per-user monthly Gemini trial runs an integer between 1 and 10."
  }
}

variable "gemini_trial_global_monthly_limit" {
  description = "Global monthly hard kill-switch run pool across all users for the Vertex AI Gemini starter trial."
  type        = number
  default     = 60
  nullable    = false
  validation {
    condition = (
      var.gemini_trial_global_monthly_limit >= var.gemini_trial_user_monthly_limit &&
      var.gemini_trial_global_monthly_limit <= 200 &&
      floor(var.gemini_trial_global_monthly_limit) == var.gemini_trial_global_monthly_limit
    )
    error_message = "Keep global monthly Gemini trial runs an integer between gemini_trial_user_monthly_limit and 200."
  }
}

variable "gemini_trial_model" {
  description = "Lightweight Vertex AI Gemini model reserved for the bounded platform starter trial."
  type        = string
  default     = "gemini-4-hydrogen"
  nullable    = false
  validation {
    condition     = can(regex("^gemini-[0-9]+(\\.[0-9]+)?-[a-z0-9-]{2,40}$", var.gemini_trial_model))
    error_message = "Specify a valid Vertex AI Gemini trial model identifier."
  }
}

variable "vertex_ai_location" {
  description = "Vertex AI endpoint location used only when the bounded Gemini starter trial runs."
  type        = string
  default     = "northamerica-northeast1"
  nullable    = false
  validation {
    condition     = var.vertex_ai_location == "global" || can(regex("^[a-z]+(-[a-z0-9]+)+[0-9]$", var.vertex_ai_location))
    error_message = "Use \"global\" or a canonical lowercase Google Cloud region for Vertex AI requests."
  }
}

# Dedicated symmetric KEK for four-provider personal API Key envelope encryption.
# Only agent-hub-api runtime receives encrypt/decrypt access (with KMS Cloud Audit Logs).
resource "google_kms_crypto_key" "byok_credential" {
  name                          = "byok-credential-key"
  key_ring                      = google_kms_key_ring.delegation.id
  purpose                       = "ENCRYPT_DECRYPT"
  rotation_period               = "7776000s"
  skip_initial_version_creation = false
  destroy_scheduled_duration    = "2592000s"
  version_template {
    algorithm        = "GOOGLE_SYMMETRIC_ENCRYPTION"
    protection_level = "SOFTWARE"
  }
  lifecycle { prevent_destroy = true }
}

locals {
  byok_vertex_environment = {
    HUB_BYOK_KMS_KEY_NAME                 = google_kms_crypto_key.byok_credential.id
    HUB_BYOK_DISPATCH_ENABLED             = var.byok_dispatch_enabled ? "1" : "0"
    HUB_GEMINI_TRIAL_ENABLED              = var.gemini_trial_enabled ? "1" : "0"
    HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT   = tostring(var.gemini_trial_user_monthly_limit)
    HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT = tostring(var.gemini_trial_global_monthly_limit)
    HUB_GEMINI_TRIAL_MODEL                = var.gemini_trial_model
    HUB_VERTEX_AI_PROJECT                 = local.project_id
    HUB_VERTEX_AI_LOCATION                = var.vertex_ai_location
  }
}

output "byok_credential_kms" {
  description = "Dedicated 90-day-rotated symmetric CryptoKey resource for BYOK credential envelope wrapping."
  value = {
    key_ring_id     = google_kms_key_ring.delegation.id
    crypto_key_id   = google_kms_crypto_key.byok_credential.id
    purpose         = google_kms_crypto_key.byok_credential.purpose
    algorithm       = "GOOGLE_SYMMETRIC_ENCRYPTION"
    rotation_period = google_kms_crypto_key.byok_credential.rotation_period
  }
}
