variable "permission_callers" {
  description = "Reviewed same-project workload identities authorized to query /internal/v2/permissions/query."
  type        = map(string)
  default     = null
  nullable    = true

  validation {
    condition = var.permission_callers == null ? true : try(
      length(var.permission_callers) >= 1 &&
      length(var.permission_callers) <= 4 &&
      length(jsonencode(var.permission_callers)) <= 2048 &&
      var.hub_trust != null &&
      try(var.hub_trust.USER_SERVICE_AUDIENCE, "") != "" &&
      length(distinct(values(var.permission_callers))) == length(var.permission_callers) &&
      alltrue([
        for subject, email in var.permission_callers : (
          can(regex("^[1-9][0-9]{0,127}$", subject)) &&
          can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]@${var.deployment.project_id}\\.iam\\.gserviceaccount\\.com$", email)) &&
          email != "${var.deployment.runtime_account_id}@${var.deployment.project_id}.iam.gserviceaccount.com" &&
          email != "workspace-admission@${var.deployment.project_id}.iam.gserviceaccount.com" &&
          !contains(try(keys(jsondecode(var.hub_trust.USER_TRUSTED_HUB_CALLERS)), []), subject) &&
          !contains(try(values(jsondecode(var.hub_trust.USER_TRUSTED_HUB_CALLERS)), []), email) &&
          !contains(try(keys(jsondecode(var.hub_trust.USER_PRIVATE_OWNER_WEB_CALLER)), []), subject) &&
          !contains(try(values(jsondecode(var.hub_trust.USER_PRIVATE_OWNER_WEB_CALLER)), []), email) &&
          (var.private_rollout == null || (
            subject != var.private_rollout.portfolio_subject &&
            email != "${var.private_rollout.portfolio_account_id}@${var.deployment.project_id}.iam.gserviceaccount.com"
          )) &&
          (var.workspace_invitation == null || subject != var.workspace_invitation.callback_subject)
        )
      ]),
      false,
    )
    error_message = "Configure 1 to 4 distinct same-project permission query callers (disjoint from User, Hub, Web, Portfolio, and workspace-admission) paired with a pinned User audience."
  }
}

locals {
  permission_callers_environment = var.permission_callers == null ? {} : {
    USER_TRUSTED_PERMISSION_CALLERS = jsonencode(var.permission_callers)
  }
}
