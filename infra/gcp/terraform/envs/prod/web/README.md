# Web deployment instance configuration

This root adopts the selected existing `market-web` and its dedicated runtime
identity into isolated Web state. It accepts an explicit `deployment` input
compiled from the selected target-instance-v1 projection; no author project,
region, account, UID or image is a production default.

The six required fields are `project_id`, `region`, `artifact_repository`,
`runtime_account_id`, `creation_image` and `existing_service_uid`. Unknown/missing
fields, runtime emails in place of account IDs, invalid UUIDs, mutable image tags
and images outside the selected project/region/repository/Web path fail closed.
The schema remains a closed string map; no generic environment or secret map is
accepted. This input alone does not grant authority to create a missing service.

## Ownership and retained boundaries

- The Web root owns its runtime metadata and declared Cloud Run configuration.
  Native imports select that project/region/account and `market-web`; independent
  reads fail if the service UID, public invocation mode or service-wide maximum
  of two changes. `prevent_destroy` and native `ignore_changes = all` remain.
- Revision scaling is `1–12` (`min_instances = 1`, `512Mi`, concurrency `80`, timeout `300s`, `startup_cpu_boost = true`), with service-wide maximum `2`. No allUsers grant is added;
  public invocation continues to use `invokerIamDisabled=true`.
- The image pipeline owns images, revision names and traffic. The configuration
  controller reads current release fields and preserves rollback traffic. The
  digest input is creation-only, not a request to reset a live image.
- Bootstrap owns Web execution identities/state/approval and existing additive
  grants. Its Web runtime, Artifact Registry reference and image-trigger UUID
  come from `deployment_configs["web"]`. It does not adopt the shared build SA.
- All nine browser-public Firebase/API substitutions come from that projection's
  restricted `build` object. No new public build key, private key, Firebase provider
  or browser database permission is introduced. The optional fixed server-only
  owner environment is described below. Optional
  User/Config origins retain their existing migration behavior; a usable Market
  API origin is still required for the actual Web image build.

The existing Web image trigger remains a native target-owned resource because
its exact substitution set omits `_DEPLOY_SERVICE`. Its source/main branch,
filters, disabled=false and normal deployment behavior are retained. Missing
region/repository values no longer fall back to the author's YAML defaults;
existing reviewed trigger substitutions provide them explicitly.

## Private inputs and reviewed execution

Use the [shared compiler](../../../../deployment-profiles/README.md) after its
foundation is merged:

```sh
python3 infra/gcp/deployment_profile.py compile \
  --profile .deployment/profile.json \
  --target web \
  --output-dir .deployment/web-review
```

The four candidate files are private and unapproved. The generated
`terraform-inputs.candidate.json` contains exactly `{"deployment": inputs}`;
local reviews pass it explicitly with `-var-file`, with an independently selected
backend. Operator profiles, plans, state and account inventories must stay out of
Git. Do not put a tfvars file in the root for the remote runner to discover.

For administrator bootstrap, use the full compiler's `bootstrap-inputs.candidate.json`
as reviewed explicit input so `deployment_configs["web"]` is present. Bootstrap
binds Web to that project/region/repository, its adopted image-trigger UUID and
exactly nine public build keys. In the static catalog, `web` (alongside `repo`, `market`, `user`, `config`, and `portfolio`) uses `trigger-v1`.
Plan/apply read actual server Build/Trigger metadata and reject missing or
invocation-overridden pins; no private local file is implicitly inherited.

Review a complete administrator plan against existing identities and state.
The migration adds the Web trigger configuration pins; it must not create/delete
resources, migrate a database, change grants or alter the current public build
settings. Existing state addresses and image/configuration ownership stay intact.
Apply only through the separately authorized administrator procedure. Source
merge and candidate generation do not establish cloud acceptance.

After the managed triggers have the reviewed pins, run `terraform-plan-web` from
trusted main. Review source/projection/input hashes, exact UID/backend/state,
private saved plan and action summary, then request the corresponding natively
approved `terraform-apply-web`. Apply uses only that saved binary. Configuration
repair still requires a fresh explicit controller-replacement plan; never reset
state, recreate `market-web` or replay a stale plan to recover.

Plan may read the existing Web service/runtime. Apply may update that service,
maintain the selected runtime metadata, attach only that runtime and download
images only from the selected existing Artifact Registry repository. There is
no upload/delete/repository administration, database permission or IAM editing
added by this migration.

## Offline verification

Native mock-provider tests plan two unrelated synthetic projects/regions, retain
the three UID/public-mode/service-cap failures, and reject missing/extra inputs,
wrong-project images, mutable tags, runtime emails and invalid UID values.
Bootstrap tests check all nine selected build values and reject unexpected keys
or a mixed build region. Mocks use no backend, credentials or GCP API calls.
The frontend source contains no author-instance fallback; localhost development
and explicit combined-API migration routing are unchanged, with no UI change.

## INF-009 managed owner environment consumer

The Web-only `web-owner.consumer.json` marker opts into `web-owner.v1`. The nullable `owner_environment` map accepts the six base nonsecret server fields, plus optional User recovery fields (`FOLIOVIEW_USER_OWNER_ENABLED` and `FOLIOVIEW_USER_ORIGIN`, expanding to 8) and optional scoped User owner fields (`FOLIOVIEW_USER_HANDOVER_OWNER` and/or `FOLIOVIEW_USER_CURRENT_OWNER`, expanding up to 10). Null preserves the old empty environment. Explicit
Portfolio and Hub booleans operate independently; disabled upstreams must be
empty, enabled settings require this Firebase project and canonical numbered Run
origins/audiences in the selected region. Both enabled origins must identify the
same project number. Unknown/partial maps, stale disabled endpoints, wrong
projects/audiences and alternate origins fail validation.

Use `compile-web-owner-deployment` with an explicitly selected private profile.
Review its unchanged server/public sidecars, complete managed projection and
hashes. Update only Web's two managed trigger pins in a complete administrator
plan. The nine existing public build values and retained image trigger must stay
identical; no new public substitution or workload credential is introduced.

After independently verifying Portfolio's private invocation, current image,
revocation lookup and opaque-field policy, and Hub's owner/JWKS reachability,
review the complete managed Web plan. Only the existing guarded configuration
controller may be replaced to apply the server owner environment. Preserve the native
service UID, keyless runtime, public invocation mode, service-wide maximum two,
revision scaling and release-owned image/traffic. Use the exact saved plan and
native approval; old source/configuration plans cannot be reused.

The browser already reads independent capabilities from the no-store
`/api/private/owner-config` endpoint. Compare its real response with the public
sidecar and verify the actual Firebase/API build provenance separately. Exercise
same-origin owner paths and anonymous Market after configuration/image release;
server environment alone is not browser acceptance. Portfolio stays IAM private;
Web receives only its separately reviewed service invoker, with no Firestore,
KMS, Secret, Firebase user-directory or token-creator grants. Muse OAuth/adapter
activation remains separate from owner forwarding.

## Managed Workbench edge settings

The optional `workspace_edge` object adds two server-only settings to the reviewed
owner environment. Supply the exact `browser_origin` and an unpadded base64url
`public_key` for the Worker. Only the public verification key is configured on Cloud
Run. The Worker holds the signing key. Keep the value null until the paired Web
image and Worker are ready to rehearse together.

For the exact `https://hub.foliocrew.app` edge with the Owner Hub enabled,
optionally set `agent_link_mode` to `admitted` to enable branded Agent handoffs.
Advance to `preferred` after live validation to update the copied default to
`https://mcp.foliocrew.app`. Roll back the copied default with `admitted` to keep
existing branded handoffs available. Omitting the mode preserves both original
edge settings without enabling branded Agent links.

The complete plan should change only these settings on Web's existing guarded
controller. Review it with the same source, saved-plan and release checks as the
owner environment. Compare the existing image digest, traffic and service UID
after apply. To disable branded proof admission, restore the previous reviewed
profile and confirm the legacy origin still works.

## Workspace invitation mode

When `FOLIOVIEW_USER_OWNER_ENABLED == "true"`, optional `workspace_invitation_mode` (`"management"` or `"required"`, opted in via `web-invitations.consumer.json` / `web-invitations.v1`) emits `FOLIOCREW_INVITATION_UI_ENABLED = "1"` and `FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED = "0"` (`"management"`) or `"1"` (`"required"`). Omit it unless Firebase Auth blocking triggers and User invitation endpoints are verified ready.

## Shared browser contract releases

The existing Web image trigger also watches `packages/encrypted-workspace/**`,
which the Web Docker build copies directly into its build context. Updating that
shared input therefore runs the same checked Web release instead of leaving the
old library deployed. Trigger identity, source binding, substitutions, execution
identity and normal main-branch release behavior remain unchanged. This adds no
new IAM or deployment gate.

## Personal Agent rollout

Personal Agent authorization uses the existing Hub Owner origin and reviewed
server owner environment above. No Policy issuer, Executor address, public trust key,
Agent private key or new public build substitution is required. The retired
independent Agent pair is refused, even if disabled; profile-v5 projections are
historical specifications and cannot be compiled or applied as current inputs.

The Web trigger watches only the current encrypted-workspace browser contract;
the retired executor-trust package filter is removed. Trigger identity, main
branch, nine public build values, image release path and service boundaries stay
unchanged. This source change does not resume or execute any trigger.

After explicit deployment authorization, release a compatible Hub with its new
capability closed, then the compatible Web image and reviewed existing-service
configuration. Actual feature enablement belongs to Hub's explicit personal-mode
switch, with real host readiness and synthetic acceptance checked separately.
Do not reinterpret old browser flags or reuse an old profile-v5 independent-agent eight-field saved plan.
Rollback may close the capability or select a reviewed compatible image, while
retaining generations, revocations, encrypted history and original receipts.

Web (`min_instances = 1`), the five backend services, `workspace-admission`, and isolated storage remain the
complete topology. No extra service, VM, proxy, NAT, content key
store or cloud project is introduced. This preparation performs no apply, image
deployment or online validation; ordinary usage can still incur existing charges.
