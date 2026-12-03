# Native provider plans only: no credentials, apply or provisioner execution.
mock_provider "google" { override_during = plan }

override_resource {
  override_during = plan
  target          = google_kms_key_ring.delegation
  values          = { id = "projects/example-project-1234/locations/europe-west3/keyRings/folioview-agent-hub" }
}

run "retention_omitted_by_default" {
  command = plan
  assert {
    condition     = length(google_cloud_run_v2_job.task_retention) == 0 && length(google_cloud_scheduler_job.task_retention) == 0
    error_message = "Existing deployments must opt in before any retention resources appear."
  }
}

run "retention_prepares_paused_with_dedicated_identities" {
  command = plan
  variables {
    task_retention_image = "europe-west3-docker.pkg.dev/example-project-1234/example-images/agent-hub-api@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  }
  assert {
    condition = (
      google_cloud_scheduler_job.task_retention[0].paused &&
      google_cloud_run_v2_job.task_retention[0].template[0].task_count == 1 &&
      google_cloud_run_v2_job.task_retention[0].template[0].template[0].service_account == "fa-hub-retention-worker@example-project-1234.iam.gserviceaccount.com" &&
      google_cloud_run_v2_job.task_retention[0].template[0].template[0].containers[0].image == var.task_retention_image &&
      join(" ", google_cloud_run_v2_job.task_retention[0].template[0].template[0].containers[0].command) == "python -m app.task_retention_worker" &&
      one(google_cloud_run_v2_job.task_retention[0].template[0].template[0].containers[0].args) == "--apply" &&
      { for e in google_cloud_run_v2_job.task_retention[0].template[0].template[0].containers[0].env : e.name => e.value } == {
        AGENT_HUB_STORE_BACKEND = "firestore"
        FIREBASE_PROJECT_ID     = "example-project-1234"
        FIRESTORE_DATABASE      = "agent-hub"
      }
    )
    error_message = "Prepare one task executing the versioned Hub worker against the selected database, with scheduling paused."
  }
}
run "retention_schedule_requires_an_image" {
  command = plan
  variables { task_retention_schedule_enabled = true }
  expect_failures = [var.task_retention_schedule_enabled]
}
run "retention_rejects_mutable_image" {
  command = plan
  variables { task_retention_image = "europe-west3-docker.pkg.dev/example-project-1234/example-images/agent-hub-api:latest" }
  expect_failures = [var.task_retention_image]
}
run "retention_opt_in_invokes_only_the_selected_job" {
  command = plan
  variables {
    task_retention_image            = "europe-west3-docker.pkg.dev/example-project-1234/example-images/agent-hub-api@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    task_retention_schedule_enabled = true
  }
  assert {
    condition = (
      !google_cloud_scheduler_job.task_retention[0].paused &&
      google_cloud_scheduler_job.task_retention[0].schedule == "17 * * * *" &&
      google_cloud_scheduler_job.task_retention[0].http_target[0].http_method == "POST" &&
      google_cloud_scheduler_job.task_retention[0].http_target[0].uri == "https://run.googleapis.com/v2/projects/example-project-1234/locations/europe-west3/jobs/agent-hub-task-retention:run" &&
      google_cloud_scheduler_job.task_retention[0].http_target[0].oauth_token[0].service_account_email == "fa-hub-retention-trigger@example-project-1234.iam.gserviceaccount.com" &&
      base64decode(google_cloud_scheduler_job.task_retention[0].http_target[0].body) == "{}"
    )
    error_message = "The hourly scheduler must invoke the exact job with the dedicated OAuth identity."
  }
}

override_resource {
  override_during = plan
  target          = google_kms_crypto_key.delegation
  values          = { id = "projects/example-project-1234/locations/europe-west3/keyRings/folioview-agent-hub/cryptoKeys/delegation-signing" }
}
override_resource {
  override_during = plan
  target          = google_kms_crypto_key.byok_credential
  values          = { id = "projects/example-project-1234/locations/europe-west3/keyRings/folioview-agent-hub/cryptoKeys/byok-credential-key" }
}
variables {
  deployment = {
    project_id          = "example-project-1234"
    region              = "europe-west3"
    artifact_repository = "example-images"
    runtime_account_id  = "example-hub-runtime"
    creation_image      = "europe-west3-docker.pkg.dev/example-project-1234/example-images/agent-hub-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    web_origin          = "https://web.example.invalid"
    hub_origin          = "https://hub.example.invalid"
  }
}

run "hub_inputs_are_explicit_portable_and_bounded" {
  command = plan
  assert {
    condition = (
      module.database.database_id == "agent-hub" &&
      module.database.location_id == var.deployment.region &&
      output.database_resource_name == "projects/example-project-1234/databases/agent-hub" &&
      output.service.name == "agent-hub-api" &&
      output.creation_configuration.min_instances == 0 &&
      output.creation_configuration.max_instances == 2 &&
      output.creation_configuration.concurrency == 20 &&
      output.creation_configuration.memory == "512Mi" &&
      output.creation_configuration.timeout_seconds == 60 &&
      output.creation_configuration.environment.FIREBASE_PROJECT_ID == var.deployment.project_id &&
      output.creation_configuration.environment.AGENT_HUB_STORE_BACKEND == "firestore" &&
      output.creation_configuration.environment.CORS_ORIGINS == var.deployment.web_origin &&
      !contains(keys(output.creation_configuration.environment), "HUB_STORE_BACKEND")
    )
    error_message = "Use the selected instance, exact named database, current backend setting and bounded private first creation."
  }
}

run "operational_signer_never_becomes_a_content_key" {
  command = plan
  assert {
    condition = (
      google_kms_crypto_key.delegation.purpose == "ASYMMETRIC_SIGN" &&
      google_kms_crypto_key.delegation.version_template[0].algorithm == "RSA_SIGN_PKCS1_2048_SHA256" &&
      google_kms_crypto_key.delegation.version_template[0].protection_level == "SOFTWARE" &&
      !google_kms_crypto_key.delegation.skip_initial_version_creation &&
      output.creation_configuration.environment.HUB_KMS_SIGNING_KEY_VERSION == "projects/example-project-1234/locations/europe-west3/keyRings/folioview-agent-hub/cryptoKeys/delegation-signing/cryptoKeyVersions/1" &&
      output.creation_configuration.environment.HUB_SERVICE_AUDIENCE == var.deployment.hub_origin &&
      output.creation_configuration.environment.HUB_CATALOGUE_CALLER_EMAIL == "example-hub-runtime@example-project-1234.iam.gserviceaccount.com"
    )
    error_message = "Only a pinned asymmetric delegation-signing version is configured; no content decryption key or exported key bytes."
  }
}

run "current_opaque_storage_has_index_exemptions_without_ttl" {
  command = plan
  assert {
    condition = (
      length(google_firestore_field.opaque) == 79 &&
      alltrue([for field in google_firestore_field.opaque : field.database == "agent-hub" && length(field.index_config) == 1 && length(field.index_config[0].indexes) == 0 && length(field.ttl_config) == 0]) &&
      length(module.database.ttl_field_names) == 0 &&
      length(module.database.composite_index_names) == 0 &&
      output.index_exemptions.hub_task_versions_carrierJson.field == "carrierJson" &&
      output.index_exemptions.hub_result_revisions_bundleJson.collection == "hub_result_revisions" &&
      output.index_exemptions.hub_vault_lifecycle_history.field == "history" &&
      output.index_exemptions.hub_persistent_publications_context.field == "context" &&
      output.index_exemptions.hub_persistent_results_context.field == "context" &&
      output.index_exemptions.hub_persistent_publications_carrierJson.field == "carrierJson" &&
      output.index_exemptions.hub_persistent_runs_registryHistory.field == "registryHistory" &&
      output.index_exemptions.hub_persistent_plan_operations_proofJson.field == "proofJson" &&
      output.index_exemptions.hub_runtime_setup_intents_paired.field == "paired"
    )
    error_message = "Only implemented opaque fields lose indexes; no grant/history/operation/cursor document is assigned TTL."
  }
}

run "report_cleanup_can_page_by_owner_and_document_id" {
  command = plan
  assert {
    condition = (
      toset(keys(google_firestore_field.report_cleanup_owner)) == toset(["hub_persistent_publications", "hub_persistent_results"]) &&
      alltrue([for collection, field in google_firestore_field.report_cleanup_owner :
        field.database == "agent-hub" &&
        field.collection == collection &&
        field.field == "context.ownerSubject" &&
        length(field.ttl_config) == 0 &&
        one(one(field.index_config).indexes).order == "ASCENDING" &&
        one(one(field.index_config).indexes).query_scope == "COLLECTION"
      ])
    )
    error_message = "Only the report owner subfield should have an ascending index for the two cleanup scans."
  }
}

run "protocol_flags_and_unknown_source_trust_fail_closed" {
  command = plan
  assert {
    condition = (
      output.creation_configuration.environment.HUB_OAUTH_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_ENCRYPTED_ADAPTER_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_OAUTH_CLIENTS_JSON == "[]" &&
      output.creation_configuration.environment.HUB_OAUTH_ISSUER == var.deployment.hub_origin &&
      output.creation_configuration.environment.HUB_OAUTH_CONSENT_URL == "https://hub.example.invalid/agent/v3/account/consent.html" &&
      output.creation_configuration.environment.HUB_TRUSTED_PORTFOLIO_CALLERS == "{}" &&
      output.creation_configuration.environment.HUB_PORTFOLIO_CALLER_EMAIL == "" &&
      output.creation_configuration.environment.HUB_USER_ORIGIN == "" &&
      output.creation_configuration.environment.HUB_PORTFOLIO_ORIGIN == ""
    )
    error_message = "No implicit agent registration, source trust or public OAuth/adapter enablement."
  }
}

run "exact_registered_muse_and_21_digit_portfolio_subject_are_supported" {
  command = plan
  variables {
    sources = {
      user_origin               = "https://user.example.invalid"
      portfolio_origin          = "https://portfolio.example.invalid"
      portfolio_caller_email    = "example-portfolio@example-project-1234.iam.gserviceaccount.com"
      trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" }
    }
    connector = {
      oauth_enabled             = true
      encrypted_adapter_enabled = false
      muse_clients = [{
        client_id     = "synthetic-muse"
        redirect_uris = ["https://agent.example.invalid/api/callback"]
      }]
    }
  }
  assert {
    condition = (
      output.creation_configuration.environment.HUB_OAUTH_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_ENCRYPTED_ADAPTER_ENABLED == "0" &&
      one(jsondecode(output.creation_configuration.environment.HUB_OAUTH_CLIENTS_JSON)[0].redirectUris) == "https://agent.example.invalid/api/callback" &&
      jsondecode(output.creation_configuration.environment.HUB_TRUSTED_PORTFOLIO_CALLERS)["112010400000000710080"] == var.sources.portfolio_caller_email
    )
    error_message = "Exact app preregistration does not itself grant Cloud Run public invocation or change Google subject/email bindings."
  }
}

run "reject_mutable_image" {
  command = plan
  variables { bootstrap_image = "europe-west3-docker.pkg.dev/example-project-1234/example-images/agent-hub-api:latest" }
  expect_failures = [var.bootstrap_image]
}
run "reject_conflicting_legacy_image" {
  command = plan
  variables { bootstrap_image = "europe-west3-docker.pkg.dev/example-project-1234/example-images/portfolio-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  expect_failures = [var.bootstrap_image]
}
run "reject_adapter_without_oauth" {
  command = plan
  variables { connector = { encrypted_adapter_enabled = true } }
  expect_failures = [var.connector]
}
run "reject_oauth_without_preregistered_client" {
  command = plan
  variables { connector = { oauth_enabled = true } }
  expect_failures = [var.agent_clients]
}
run "reject_callback_with_wildcard_or_query" {
  command = plan
  variables { connector = { muse_clients = [{ client_id = "muse", redirect_uris = ["https://agent.example.invalid/*?override=1"] }] } }
  expect_failures = [var.connector]
}
run "reject_spoofed_workload_email" {
  command = plan
  variables { sources = { portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "attacker@example-project-1234.iam.gserviceaccount.com" } } }
  expect_failures = [var.sources]
}

run "reject_oversized_registration_json" {
  command = plan
  variables {
    connector = {
      muse_clients = [for i in range(8) : {
        client_id     = "synthetic-${i}"
        redirect_uris = [for j in range(4) : "https://agent.example.invalid/${i}/${j}/${join("", [for k in range(1000) : "a"])}"]
      }]
    }
  }
  expect_failures = [var.connector]
}
run "reject_public_client_with_confidential_verifier" {
  command = plan
  variables {
    connector = { muse_clients = [{ client_id = "synthetic", redirect_uris = ["https://agent.example.invalid/callback"], secret_sha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }] }
  }
  expect_failures = [var.connector]
}
run "reject_confidential_client_without_hash" {
  command = plan
  variables {
    connector = { muse_clients = [{ client_id = "synthetic", redirect_uris = ["https://agent.example.invalid/callback"], token_endpoint_auth_method = "client_secret_basic" }] }
  }
  expect_failures = [var.connector]
}

run "personal_mode_is_closed_and_scale_to_zero_by_default" {
  command = plan
  assert {
    condition = (!var.agent_owned_mode_enabled && !var.persistent_mode_enabled &&
      !var.provider_connection_slots_enabled && !var.task_center_enabled &&
      output.creation_configuration.environment.HUB_PROVIDER_CONNECTION_SLOTS_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_TASK_CENTER_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_AGENT_OWNED_CREDENTIALS_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_AGENT_OWNED_ALLOWED_OWNER_SUBJECTS_JSON == "[]" &&
      !contains(keys(output.creation_configuration.environment), "HUB_AGENT_OWNED_ADMITTED_USERS_ENABLED") &&
      output.creation_configuration.environment.HUB_AGENT_OWNER_URL == "" &&
      alltrue([for name, value in output.creation_configuration.environment : value == "0" if startswith(name, "HUB_PERSISTENT_")]) &&
      output.creation_configuration.min_instances == 0 && output.creation_configuration.max_instances == 2 &&
      !contains(keys(output.creation_configuration.environment), "HUB_PERSISTENT_RUNTIME_ENABLED") &&
      !contains(keys(output.creation_configuration.environment), "HUB_PERSISTENT_IDENTITY_RECOVERY_ENABLED")
    )
    error_message = "New mode defaults closed on the existing scale-to-zero service; old runtime flags cannot be emitted."
  }
}
run "explicit_personal_mode_uses_existing_hub_and_preregistered_providers" {
  command = plan
  variables {
    browser_origin_aliases             = ["https://alpha-workspace.example.invalid"]
    agent_owned_mode_enabled           = true
    require_workspace_admission        = true
    agent_owned_admitted_users_enabled = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    agent_clients                      = [{ provider = "chatgpt", client_id = "synthetic-chatgpt", redirect_uris = ["https://other-agent.example.invalid/callback"] }]
    sources                            = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
  }
  assert {
    condition = (output.creation_configuration.environment.HUB_AGENT_OWNED_CREDENTIALS_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_PROVIDER_CONNECTION_SLOTS_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_TASK_CENTER_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_AGENT_OWNED_ALLOWED_OWNER_SUBJECTS_JSON == jsonencode(var.agent_owned_allowed_owner_subjects) &&
      output.creation_configuration.environment.HUB_AGENT_OWNED_ADMITTED_USERS_ENABLED == "1" &&
      output.creation_configuration.environment.FOLIOCREW_REQUIRE_ADMISSION_CLAIM == "1" &&
      output.creation_configuration.environment.HUB_AGENT_OWNER_URL == "https://web.example.invalid/agents" &&
      output.creation_configuration.environment.CORS_ORIGINS == "https://web.example.invalid,https://alpha-workspace.example.invalid" &&
      output.creation_configuration.environment.HUB_OAUTH_ISSUER == var.deployment.hub_origin &&
      output.creation_configuration.environment.HUB_SERVICE_AUDIENCE == var.deployment.hub_origin &&
      length([for name in keys(output.creation_configuration.environment) : name if startswith(name, "HUB_PERSISTENT_")]) == 6 &&
      alltrue([for name, value in output.creation_configuration.environment : value == "1" if startswith(name, "HUB_PERSISTENT_")]) &&
      jsondecode(output.creation_configuration.environment.HUB_OAUTH_CLIENTS_JSON)[1].provider == "chatgpt" &&
      output.creation_configuration.environment.HUB_ENCRYPTED_ADAPTER_ENABLED == "0" &&
      output.creation_configuration.min_instances == 0 && output.creation_configuration.max_instances == 2 &&
      output.creation_configuration.concurrency == 20 && output.creation_configuration.memory == "512Mi"
    )
    error_message = "Both providers share only existing Hub resources, with no implicit old adapter, new service or minimum-instance increase."
  }
}
run "credential_records_have_no_index_or_ttl_requirement" {
  command = plan
  assert {
    condition = (output.index_exemptions.hub_agent_identities_credentialLease.field == "credentialLease" &&
      output.index_exemptions.hub_agent_credential_setups_offer.field == "offer" &&
      output.index_exemptions.hub_agent_identity_history_record.field == "record" &&
      output.index_exemptions.hub_credential_lineage_predecessor.field == "predecessor"
    )
    error_message = "Current and historical signed metadata must use direct document IDs without accidental index growth or TTL deletion."
  }
}

run "branded_edge_and_workspace_preserve_canonical_service_identity" {
  command = plan
  variables {
    browser_origin_aliases             = ["https://hub.foliocrew.app"]
    native_edge_public_key             = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    prefer_branded_workspace           = true
    agent_owned_mode_enabled           = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    sources                            = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
  }
  assert {
    condition = (
      output.creation_configuration.environment.HUB_NATIVE_EDGE_PUBLIC_KEY == var.native_edge_public_key &&
      output.creation_configuration.environment.CORS_ORIGINS == "https://hub.foliocrew.app,https://web.example.invalid" &&
      output.creation_configuration.environment.HUB_AGENT_OWNER_URL == "https://hub.foliocrew.app/agents" &&
      output.creation_configuration.environment.HUB_SERVICE_AUDIENCE == var.deployment.hub_origin &&
      output.creation_configuration.environment.HUB_OAUTH_ISSUER == var.deployment.hub_origin
    )
    error_message = "The branded edge and Owner redirect must preserve the canonical service audience and primary issuer."
  }
}

run "reject_brand_default_without_admission" {
  command = plan
  variables { prefer_branded_workspace = true }
  expect_failures = [var.prefer_branded_workspace]
}
run "reject_old_browser_mode" {
  command = plan
  variables { persistent_mode_enabled = true }
  expect_failures = [var.persistent_mode_enabled]
}
run "reject_personal_mode_without_registration_and_source_trust" {
  command = plan
  variables { agent_owned_mode_enabled = true }
  expect_failures = [var.agent_owned_mode_enabled]
}
run "reject_personal_mode_with_empty_owner_scope_despite_complete_client_and_source_trust" {
  command = plan
  variables {
    agent_owned_mode_enabled = true
    connector                = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    sources                  = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
  }
  expect_failures = [var.agent_owned_mode_enabled]
}
run "reject_duplicate_owner_scope" {
  command = plan
  variables { agent_owned_allowed_owner_subjects = [sha256("synthetic-owner"), sha256("synthetic-owner")] }
  expect_failures = [var.agent_owned_allowed_owner_subjects]
}
run "reject_malformed_owner_scope" {
  command = plan
  variables { agent_owned_allowed_owner_subjects = ["unreviewed-owner-uid"] }
  expect_failures = [var.agent_owned_allowed_owner_subjects]
}
run "reject_invitee_access_without_workspace_admission" {
  command = plan
  variables { agent_owned_admitted_users_enabled = true }
  expect_failures = [var.agent_owned_admitted_users_enabled]
}
run "reject_owner_scope_over_admission_budget" {
  command = plan
  variables { agent_owned_allowed_owner_subjects = [for i in range(33) : sha256("synthetic-owner-${i}")] }
  expect_failures = [var.agent_owned_allowed_owner_subjects]
}
run "reject_duplicate_provider_client_identifier" {
  command = plan
  variables {
    connector     = { muse_clients = [{ client_id = "same-client", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    agent_clients = [{ provider = "chatgpt", client_id = "same-client", redirect_uris = ["https://other-agent.example.invalid/callback"] }]
  }
  expect_failures = [var.agent_clients]
}
run "reject_unregistered_provider_or_unsafe_callback" {
  command = plan
  variables { agent_clients = [{ provider = "unknown", client_id = "synthetic-client", redirect_uris = ["https://agent.example.invalid/*?override=1"] }] }
  expect_failures = [var.agent_clients]
}

run "reject_combined_registration_over_application_budget" {
  command = plan
  variables {
    connector     = { muse_clients = [for i in range(2) : { client_id = "muse-${i}", redirect_uris = [for j in range(4) : "https://agent.example.invalid/${i}/${j}/${join("", [for k in range(120) : "abcdefghij"])}"] }] }
    agent_clients = [for i in range(2) : { provider = "chatgpt", client_id = "chatgpt-${i}", redirect_uris = [for j in range(4) : "https://other-agent.example.invalid/${i}/${j}/${join("", [for k in range(120) : "abcdefghij"])}"] }]
  }
  expect_failures = [var.agent_clients]
}

run "reject_slots_without_personal_mode" {
  command = plan
  variables { provider_connection_slots_enabled = true }
  expect_failures = [var.provider_connection_slots_enabled]
}
run "reject_task_center_without_both_prerequisites" {
  command = plan
  variables { task_center_enabled = true }
  expect_failures = [var.task_center_enabled]
}
run "reject_both_new_gates_without_personal_mode" {
  command = plan
  variables {
    provider_connection_slots_enabled = true
    task_center_enabled               = true
  }
  # An invalid prerequisite blocks downstream variable validation in Terraform.
  expect_failures = [var.provider_connection_slots_enabled]
}
run "explicit_task_gates_change_only_two_existing_environment_entries" {
  command = plan
  variables {
    browser_origin_aliases             = ["https://alpha-workspace.example.invalid"]
    agent_owned_mode_enabled           = true
    require_workspace_admission        = true
    agent_owned_admitted_users_enabled = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    agent_clients                      = [{ provider = "chatgpt", client_id = "synthetic-chatgpt", redirect_uris = ["https://other-agent.example.invalid/callback"] }]
    sources                            = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
    provider_connection_slots_enabled  = true
    task_center_enabled                = true
  }
  assert {
    condition = output.creation_configuration == merge(run.explicit_personal_mode_uses_existing_hub_and_preregistered_providers.creation_configuration, {
      environment = merge(run.explicit_personal_mode_uses_existing_hub_and_preregistered_providers.creation_configuration.environment, {
        HUB_PROVIDER_CONNECTION_SLOTS_ENABLED = "1"
        HUB_TASK_CENTER_ENABLED               = "1"
      })
    })
    error_message = "Only the two independently selected flags may change; existing admission, trust, OAuth and all capacity fields remain exact."
  }
}
run "slots_do_not_implicitly_enable_task_center" {
  command = plan
  variables {
    agent_owned_mode_enabled           = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    sources                            = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
    provider_connection_slots_enabled  = true
  }
  assert {
    condition     = output.creation_configuration.environment.HUB_PROVIDER_CONNECTION_SLOTS_ENABLED == "1" && output.creation_configuration.environment.HUB_TASK_CENTER_ENABLED == "0"
    error_message = "Provider-slot selection must not activate task center."
  }
}
run "reject_task_center_without_explicit_slots_in_valid_personal_mode" {
  command = plan
  variables {
    agent_owned_mode_enabled           = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    sources                            = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
    task_center_enabled                = true
  }
  expect_failures = [var.task_center_enabled]
}

run "reject_the_protocol_origin_as_an_owner_alias" {
  command = plan
  variables {
    browser_origin_aliases = ["https://hub.example.invalid"]
  }
  expect_failures = [var.browser_origin_aliases]
}

run "private_authority_uses_one_selected_owner" {
  command = plan
  variables {
    deployment = {
      project_id          = "example-project-1234"
      region              = "europe-west3"
      artifact_repository = "example-images"
      runtime_account_id  = "example-hub-runtime"
      creation_image      = "europe-west3-docker.pkg.dev/example-project-1234/example-images/agent-hub-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      web_origin          = "https://web.example.invalid"
      hub_origin          = "https://agent-hub-api-111222333444.europe-west3.run.app"
    }
    private_authority_owner            = sha256("synthetic-owner")
    agent_owned_mode_enabled           = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    agent_clients                      = [{ provider = "chatgpt", client_id = "synthetic-chatgpt", redirect_uris = ["https://other-agent.example.invalid/callback"] }]
    sources                            = { user_origin = "https://user-api-111222333444.europe-west3.run.app", portfolio_origin = "https://portfolio-api-111222333444.europe-west3.run.app", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
  }
  assert {
    condition = (
      output.creation_configuration.environment.HUB_USER_PRIVATE_AUTHORITY_OWNER == sha256("synthetic-owner") &&
      output.creation_configuration.environment.HUB_USER_VAULT_AUTHORITY_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_NATIVE_USER_VAULT_AUTHORITY_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_REPORT_SOURCE_AUTHORITY_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_PORTFOLIO_USER_AUTHORITY_TOKENS == "1"
    )
    error_message = "Enable the coherent private authority paths for the exact selected Owner."
  }
}

run "private_authority_requires_exact_peers" {
  command = plan
  variables { private_authority_owner = sha256("synthetic-owner") }
  expect_failures = [var.private_authority_owner]
}

run "work_events_omitted_by_default" {
  command = plan
  assert {
    condition = length(google_cloud_scheduler_job.chatgpt_work) == 0 && length(google_service_account.work_dispatch) == 0 && !contains(
      keys(output.creation_configuration.environment), "HUB_CHATGPT_WORK_EVENTS_ENABLED"
    )
    error_message = "The default must omit Work scheduling and event discovery."
  }
}

run "work_events_can_send_manual_without_clock" {
  command = plan
  variables { chatgpt_work_key_version = "1" }
  assert {
    condition = (
      output.creation_configuration.environment.HUB_CHATGPT_WORK_EVENTS_ENABLED == "1" &&
      !contains(keys(output.creation_configuration.environment), "HUB_WORK_SCHEDULER_EMAIL") &&
      length(google_cloud_scheduler_job.chatgpt_work) == 0 && length(google_service_account.work_dispatch) == 0
    )
    error_message = "Manual event setup must not start a recurring job."
  }
}

run "work_events_dispatch_uses_specific_oidc_audience" {
  command = plan
  variables {
    chatgpt_work_key_version       = "1"
    chatgpt_work_scheduler_enabled = true
  }
  override_resource {
    target = google_service_account.work_dispatch[0]
    values = {
      email     = "fa-hub-work-dispatch@example-project-1234.iam.gserviceaccount.com"
      unique_id = "123456789012345678901"
    }
  }
  assert {
    condition = (
      google_cloud_scheduler_job.chatgpt_work[0].schedule == "* * * * *" &&
      google_cloud_scheduler_job.chatgpt_work[0].http_target[0].oidc_token[0].audience == "https://hub.example.invalid/internal/v2/chatgpt-work/dispatch" &&
      google_cloud_scheduler_job.chatgpt_work[0].http_target[0].uri == google_cloud_scheduler_job.chatgpt_work[0].http_target[0].oidc_token[0].audience &&
      output.creation_configuration.environment.HUB_CHATGPT_WORK_EVENTS_ENABLED == "1" &&
      local.work_secret_environment.HUB_WORK_CALLBACK_KEY.version == "1" &&
      length(google_cloud_scheduler_job.task_retention) == 0
    )
    error_message = "The Work tick must use its own authenticated route, audience and versioned secret."
  }
}

run "byok_kms_and_gemini_trial_defaults_stay_closed_with_conservative_quotas" {
  command = plan
  assert {
    condition = (
      google_kms_crypto_key.byok_credential.name == "byok-credential-key" &&
      google_kms_crypto_key.byok_credential.key_ring == google_kms_key_ring.delegation.id &&
      google_kms_crypto_key.byok_credential.purpose == "ENCRYPT_DECRYPT" &&
      google_kms_crypto_key.byok_credential.rotation_period == "7776000s" &&
      google_kms_crypto_key.byok_credential.version_template[0].algorithm == "GOOGLE_SYMMETRIC_ENCRYPTION" &&
      google_kms_crypto_key.byok_credential.version_template[0].protection_level == "SOFTWARE" &&
      !google_kms_crypto_key.byok_credential.skip_initial_version_creation &&
      output.byok_credential_kms.crypto_key_id == "projects/example-project-1234/locations/europe-west3/keyRings/folioview-agent-hub/cryptoKeys/byok-credential-key" &&
      output.byok_credential_kms.rotation_period == "7776000s" &&
      output.creation_configuration.environment.HUB_BYOK_KMS_KEY_NAME == "projects/example-project-1234/locations/europe-west3/keyRings/folioview-agent-hub/cryptoKeys/byok-credential-key" &&
      output.creation_configuration.environment.HUB_BYOK_DISPATCH_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_ENABLED == "0" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT == "3" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT == "60" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_MODEL == "gemini-4-hydrogen" &&
      output.creation_configuration.environment.HUB_VERTEX_AI_PROJECT == var.deployment.project_id &&
      output.creation_configuration.environment.HUB_VERTEX_AI_LOCATION == "northamerica-northeast1" &&
      output.creation_configuration.min_instances == 0 &&
      output.creation_configuration.max_instances == 2 &&
      output.creation_configuration.concurrency == 20 &&
      output.creation_configuration.memory == "512Mi" &&
      length(google_cloud_scheduler_job.chatgpt_work) == 0 &&
      length(google_cloud_scheduler_job.task_retention) == 0
    )
    error_message = "Dedicated 90-day BYOK KMS key must wire HUB_BYOK_KMS_KEY_NAME while keeping BYOK and Gemini trial disabled with 3/60 conservative quotas and zero extra capacity."
  }
}

run "byok_trial_opt_in_and_four_provider_clients_preserve_capacity" {
  command = plan
  variables {
    agent_owned_mode_enabled           = true
    agent_owned_allowed_owner_subjects = [sha256("synthetic-owner")]
    provider_connection_slots_enabled  = true
    byok_dispatch_enabled              = true
    gemini_trial_enabled               = true
    gemini_trial_user_monthly_limit    = 3
    gemini_trial_global_monthly_limit  = 60
    gemini_trial_model                 = "gemini-4-hydrogen"
    vertex_ai_location                 = "northamerica-northeast1"
    connector                          = { oauth_enabled = true, muse_clients = [{ client_id = "synthetic-muse", redirect_uris = ["https://agent.example.invalid/callback"] }] }
    agent_clients = [
      { provider = "chatgpt", client_id = "synthetic-chatgpt", redirect_uris = ["https://chatgpt.example.invalid/callback"] },
      { provider = "claude", client_id = "synthetic-claude", redirect_uris = ["https://claude.example.invalid/callback"] },
      { provider = "gemini", client_id = "synthetic-gemini", redirect_uris = ["https://gemini.example.invalid/callback"] },
    ]
    sources = { user_origin = "https://user.example.invalid", portfolio_origin = "https://portfolio.example.invalid", portfolio_caller_email = "example-portfolio@example-project-1234.iam.gserviceaccount.com", trusted_portfolio_callers = { "112010400000000710080" = "example-portfolio@example-project-1234.iam.gserviceaccount.com" } }
  }
  assert {
    condition = (
      output.creation_configuration.environment.HUB_BYOK_DISPATCH_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_ENABLED == "1" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_USER_MONTHLY_LIMIT == "3" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_GLOBAL_MONTHLY_LIMIT == "60" &&
      output.creation_configuration.environment.HUB_GEMINI_TRIAL_MODEL == "gemini-4-hydrogen" &&
      length(jsondecode(output.creation_configuration.environment.HUB_OAUTH_CLIENTS_JSON)) == 4 &&
      jsondecode(output.creation_configuration.environment.HUB_OAUTH_CLIENTS_JSON)[2].provider == "claude" &&
      jsondecode(output.creation_configuration.environment.HUB_OAUTH_CLIENTS_JSON)[3].provider == "gemini" &&
      output.creation_configuration.min_instances == 0 &&
      output.creation_configuration.max_instances == 2
    )
    error_message = "Enabling BYOK and trial gates must preserve bounded scale-to-zero capacity and support all four OAuth client providers."
  }
}

run "reject_byok_dispatch_without_prerequisites" {
  command = plan
  variables { byok_dispatch_enabled = true }
  expect_failures = [var.byok_dispatch_enabled]
}

run "reject_gemini_trial_without_prerequisites" {
  command = plan
  variables { gemini_trial_enabled = true }
  expect_failures = [var.gemini_trial_enabled]
}

run "reject_excessive_trial_user_quota" {
  command = plan
  variables { gemini_trial_user_monthly_limit = 11 }
  expect_failures = [var.gemini_trial_user_monthly_limit]
}

run "reject_global_quota_below_user_or_over_ceiling" {
  command = plan
  variables { gemini_trial_global_monthly_limit = 201 }
  expect_failures = [var.gemini_trial_global_monthly_limit]
}

run "reject_invalid_gemini_trial_model" {
  command = plan
  variables { gemini_trial_model = "gpt-6.2-astra" }
  expect_failures = [var.gemini_trial_model]
}

run "reject_invalid_vertex_ai_location" {
  command = plan
  variables { vertex_ai_location = "invalid/location" }
  expect_failures = [var.vertex_ai_location]
}

run "accept_global_vertex_ai_location" {
  command = plan
  variables {
    vertex_ai_location = "global"
  }
  assert {
    condition     = output.creation_configuration.environment.HUB_VERTEX_AI_LOCATION == "global"
    error_message = "Vertex AI trial configuration must allow global endpoint selection."
  }
}
