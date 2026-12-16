variable "user_permission_origin" {
  description = "Exact numbered User service origin used by Config for internal permission queries."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition = var.user_permission_origin == null ? true : can(regex(
      "^https://user-api-[1-9][0-9]{5,19}\\.${var.deployment.region}\\.run\\.app$",
      var.user_permission_origin,
    ))
    error_message = "Use null or the exact numbered Run origin for user-api in Config's region."
  }
}

variable "enforce_permissions" {
  description = "Require User permission verification across Config settings endpoints."
  type        = bool
  default     = false
  nullable    = false

  validation {
    condition     = !var.enforce_permissions || var.user_permission_origin != null
    error_message = "Permission enforcement on config-api requires user_permission_origin to be set."
  }
}

locals {
  permission_enforcement_environment = merge(
    var.user_permission_origin == null ? {} : { USER_PERMISSION_ORIGIN = var.user_permission_origin },
    var.enforce_permissions ? { FOLIOCREW_ENFORCE_PERMISSIONS = "1" } : {},
  )
}
