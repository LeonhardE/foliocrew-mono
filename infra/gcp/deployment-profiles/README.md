# Explicit deployment configuration candidates

`deployment_profile.py` is a credential-free configuration producer. It validates an explicitly
selected deployment instance, then renders reviewable candidate files. No profile is selected by
an ambient gcloud project, the working directory, or a production default.

The existing repo, Market, User, Config, Web and Portfolio consumers now use the explicit
`trigger-v1` contract below. Their production catalog contains static registration only; an
operator's selected instance reaches remote execution through the existing managed triggers.
Portfolio remains disabled for normal execution and defaults to build-only for image publication unless administrator-only `portfolio_image_deployment_enabled = true` is explicitly set at the `service` stage. Hub
retains the disabled `inactive-v1` normal-pipeline marker; actual provisioning status does not
authorize a normal plan/apply. The producer
itself does not update triggers, activate targets, remove adoption guards or install cloud resources.

## Local use

The checked-in [example](example.profile.json) contains a synthetic project and disabled browser
authentication. Copy it to an operator-only location and replace every deployment-instance value.
Do not use the demonstration project as an actual destination. Actual profiles and rendered files
belong in ignored operator configuration, not public Git or an application image.

```sh
mkdir -p .deployment
cp infra/gcp/deployment-profiles/example.profile.json .deployment/profile.json
python3 infra/gcp/deployment_profile.py validate --profile .deployment/profile.json
python3 infra/gcp/deployment_profile.py render \
  --profile .deployment/profile.json \
  --output-dir .deployment/candidates-review
```

`--output-dir` must not exist, must not be a symlink, and must have an existing parent. Each run
creates a new private `0700` directory with `0600` files. It never overwrites an earlier review or
live source. Filenames end in `.candidate.json` except the manifest; they are deliberately **not**
`terraform.tfvars.json`, `backend.tf`, or another automatically loaded Terraform input.

The stdout manifest contains the profile ID and hashes, never the raw public Firebase key or
configuration values. Invalid input returns a fixed message without echoing rejected values.

## Format and trust boundaries

[profile.schema.json](profile.schema.json) documents the closed v1 structure. The loader also
performs the cross-field checks that JSON Schema alone cannot express. Unknown and duplicate keys,
NaN, malformed UTF-8, oversized files, invalid types and secret-bearing arbitrary extension maps
are rejected. The maximum input is 128 KiB.

Required groups:

- `profileId`, `mode`, `project`, `region`: one explicit instance. Project numbers remain decimal
  strings; they are not inferred from credentials.
- `source`: exact HTTPS Git repository URL and regional Cloud Build repository resource. The
  resource must select the same project ID/number and region. Recording this pair does not prove
  that Google linked them; independently captured build provenance must still establish that.
- `artifactRepository`, `state`: named registry and the existing execution-policy naming convention
  for bootstrap, plan and isolated target state buckets. This producer intentionally retains the
  current consumer's naming constraints rather than allowing backend aliases to bypass isolation.
- `bootstrapStages`: explicit `portfolio` and `agent-hub` stages. Existing deployments must state
  their actual applied stages; there is no fallback to `none`. In particular, do not reset an
  already applied `service` stage. An adopted Portfolio/Hub target must use `service`; a target
  marked `create` permits only `none` or `execution`, never premature service grants. Fresh-install
  profiles must start with both stages `none`.
- `firebase`: only browser-public Firebase fields. Disabled authentication requires empty fields;
  enabled configuration checks the app's embedded project number and standard Firebase auth domain.
  API-key ownership and custom-domain ownership cannot be proven offline. Backend secrets, private
  keys and tokens have no fields here and must use independently managed credential mechanisms.
- `targets`: every registered repository/service target. The versioned target/runner names and
  controller addresses are protocol/tooling constraints, not the original deployer's account data.
  Runtime account IDs, origins, immutable image digests and adoption anchors are instance inputs.
  Service targets cannot share a runtime account; repository path tokens cannot be dot segments.

Only canonical HTTPS origins are accepted: no userinfo, ports, query, fragment, path, or duplicate
origin. Numbered Cloud Run origins must match their target name/project number/region. Hashed Run
URLs and custom DNS names do not expose enough information to establish project ownership offline;
operator inventory and later live review must establish that binding. Images always match the
profile's region/project/registry/target and an immutable SHA-256 digest, never a mutable tag.

Adopted targets require explicit unique service/trigger UUIDs and service image/origin. The `repo`
foundation has only plan/apply trigger anchors, without a Run identity. An input inventory is **not**
an independently audited inventory. Do not make up anchors from examples or treat a hash as proof
of ownership. Replaced identities and incorrect state lineages must still fail the consuming plan.

For a `fresh_install` profile, every target is `create`, disabled and has no adoption anchors.
Unknown origins or not-yet-built digests may be null until the corresponding stage has established
them. A complete first-install flow still requires APIs, source connection, identities, reviewed
builds, Firebase provider/domains and isolated state. The new profile does not create those things.

## Output contracts

| Artifact                           | Consumer shape / purpose                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `pipeline.candidate.json`          | Offline legacy schema-v2 review view, including derived state/identities/triggers; never a replacement for the static production catalog |
| `bootstrap-inputs.candidate.json`  | Bootstrap variables including both explicit stages and a `deployment_configs` map of canonical adopted-target projections                |
| `backends.candidate.json`          | Bootstrap and each target's bucket/prefix, keeping administrator and ordinary target state separate                                      |
| `web-substitutions.candidate.json` | Existing Web public substitution names; values derived from one selected profile                                                         |
| `inventory.candidate.json`         | Explicit runtime account/origin/image/adoption inputs for later per-target migration                                                     |
| `manifest.json`                    | Canonical normalized profile/source/target hashes, exact output-file byte hashes, `approval=not_requested`, `productionActivation=false` |

The metadata binds inputs and output files to one configuration selection. It is not an approval,
SLSA statement, live ownership check, or replacement for source provenance, main-only checks,
saved-plan hash, lineage/serial, age limit, native approval, or configuration/image ownership.
Do not copy candidates wholesale over production files. In particular, `pipeline.candidate.json`
is an offline legacy compatibility view, not the production registration contract. Consumer roots
continue to validate explicit typed inputs and adoption ownership.

Remote Cloud Build does not inherit a developer's ignored local files. Its existing managed trigger
must receive the selected projection through an explicitly reviewed administrator update. This
producer has no remote auto-discovery, credentials, upload, trigger-update or apply action.

## Target-instance v1 and private compilation

```sh
python3 infra/gcp/deployment_profile.py compile \
  --profile .deployment/profile.json \
  --target market \
  --output-dir .deployment/market-review
```

Compilation requires an explicitly adopted target, including its existing service and trigger
UUIDs. Fresh-install targets cannot use this route to create resources. The new output directory
and fixed four files use the same `0700`/`0600`, no-overwrite rules as `render`:

- `deployment-config.candidate.json`: the closed target projection as a reviewable JSON file.
- `terraform-inputs.candidate.json`: exactly `{"deployment": inputs}` for an explicit local
  reviewed `-var-file`; it is not automatically loaded from a root or read by Cloud Build.
- `trigger-substitutions.candidate.json`: `_DEPLOYMENT_CONFIG` containing the canonical projection
  string and `_DEPLOYMENT_SHA256` containing its SHA-256. Use the string from this mapping, not
  the raw candidate file with its terminal newline.
- `manifest.json`: instance/target/input/file digests, `approval=not_requested` and
  `productionActivation=false`. Stdout prints this manifest only, never input values.

The projection has exactly `schemaVersion=1`, `instanceId`, `target`, `project{id,number}`,
`region`, `source{repositoryUrl,repositoryResource}`, `artifactRepository`,
`adoption{serviceUid,buildTriggerId,planTriggerId,applyTriggerId}` and `inputs`.
Only Web adds a closed `build` object. Canonical ASCII JSON is at most 4000 bytes, matching the
Cloud Build per-substitution limit. Duplicate/unknown fields, noncanonical whitespace, wrong
types, mixed project/source/image/origin/UID values and generic environment maps are rejected.

`inputs` contains only target-owned Terraform values:

| Target                  | Fields under root variable `deployment`                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| repo                    | `project_id`                                                                                                  |
| all services/Web        | `project_id`, `region`, `artifact_repository`, `runtime_account_id`, `creation_image`, `existing_service_uid` |
| market/config/portfolio | Above plus `web_origin`                                                                                       |
| user                    | Above plus `web_origin`, `market_origin`                                                                      |

Web has no `web_origin` Terraform field. Its public `build` object contains exactly the existing
`_REGION`, `_REPOSITORY`, three API origin and four Firebase substitutions. These are bounded
public settings, not credentials or arbitrary environment entries. An API origin may be empty
when that optional service is absent; nonempty origins remain canonical and distinct. Disabled
Firebase retains its existing empty public fields. Shared project/source values
and explicitly consumed origins are part of the projection digest. Unrelated target settings and
the full operator-profile hash are not, so an unrelated service edit does not silently invalidate
this target's plans. The input inventory still is not live ownership attestation.

## Explicit trigger-managed consumption

Each existing consumer has `deployment_source: "trigger-v1"` on its static catalog entry, a typed
`deployment` variable and existing plan/apply triggers wired to the canonical
`deployment_configs[target]` string and SHA-256. The bootstrap `map(string)` defaults to `{}` for
its input shape, but every `trigger-v1` catalog entry requires a valid projection, including disabled
Portfolio. Missing configuration fails closed; it does not select a production default.

The catalog has no global instance fields or per-target state bucket/service-account fields.
Only static protocol keys remain, including optional validated target prefixes/trigger names.
Static target roots/controllers and `enabled` remain checked-in policy. A disabled target fails
before credentials or Terraform. `inactive-v1` is reserved for disabled Hub static metadata, and its
existing administrator preparation stages do not require an invented adopted service/trigger
identity. Normal Hub execution requires a separate migration to `trigger-v1` and valid configuration.

The YAML passes only built-in project/region locators, never JSON on a shell command line or in
an environment variable. The runner reads the actual Build and Trigger via Google APIs, validates
the trigger's canonical configuration/hash, and requires the build's actual substitutions to
match exactly. Invocation-time overrides, missing pins or a mismatched target/instance fail;
there is no fallback to local files or legacy policy for an opted-in target. Legacy targets
remain on their existing explicit committed-policy path.

The runner verifies phase-specific accounts and trigger UUIDs, exact regional repository
resource/URL, protected main source and output-only provenance. Plan/apply must use the same
projection. The source fingerprint and private saved-plan manifest include the instance ID,
projection digest and exact Terraform-input digest in addition to existing source/toolchain/
backend/state/TTL/artifact bindings. Native apply approval and saved-plan lineage/serial checks
remain required. Apply never replans or takes arbitrary Terraform arguments.

Only plan writes one temporary private `deployment.tfvars.json` and supplies its exact path.
Apply uses the reviewed binary with its embedded inputs. Root tfvars, symlinks, `TF_*` injection
and arbitrary CLI arguments remain forbidden. `check-registry` checks source/static contracts
without cloud access or a local operator profile. Administrators who can alter trusted main,
triggers or build identities remain trusted; the scheme cannot resist those administrators.

The provider documents [substitution bounds and triggered-build missing-variable behavior](https://docs.cloud.google.com/build/docs/configuring-builds/substitute-variable-values)
and [invocation-time substitution overrides](https://docs.cloud.google.com/build/docs/manually-build-code-source-repos).
The runner therefore enforces its own required-value and server-metadata checks rather than
depending on YAML substitutions to fail when a value is absent.

## Separate Web owner configuration (profile v2)

The owner-entry foundation extends the base offline contract. Existing profile v1, target-instance
v1, `compile`, `render`, the base Web Terraform input and the nine public build substitutions
retain their existing behavior. Managed Web consumer files (`envs/prod/web/web-owner.consumer.json`, `owner-environment.tf`, `workspace-edge.tf`, `workspace-invitations.tf`) read the opted-in configuration projections; enabling an offline flag alone still grants no deployment approval or activation. The target compiler never silently places owner settings into
`deployment`, `_DEPLOYMENT_CONFIG`, public build fields or bootstrap inputs.

Use [profile-v2.schema.json](profile-v2.schema.json) instead of
[profile.schema.json](profile.schema.json) to opt into a closed `webOwnerApis` object:

```json
{
  "schemaVersion": 2,
  "webOwnerApis": {
    "portfolio": false,
    "agentHub": false
  }
}
```

This is a fragment: retain all the other v1 profile fields. Both flags are required booleans in v2;
unknown fields, inline credentials, arbitrary environment dictionaries or separately supplied
upstream URLs/audiences are rejected. A v1 profile has neither flag and compiles to both disabled
under this new command. The original v1 schema remains closed and unchanged. All existing
source, project, region, image, UID, stage and target validation continues to apply to v2.

Each enabled owner route requires Firebase to be configured and Web and that upstream to have
explicit `adopt` metadata. A disabled route emits no retained origin or audience. Hub may remain
`create` with no origin/image and stay disabled while Portfolio is enabled. Upstream `enabled`
continues to mean pipeline policy; owner flags neither change it nor approve service creation.

Portfolio currently supports only its same-profile numbered Cloud Run service URL,
`https://portfolio-api-{projectNumber}.{region}.run.app`, as the fixed upstream and identical
default service-token audience. This is an explicit first-consumer support boundary, not a claim
that other valid Cloud Run URL formats do not exist. Custom domains, hashed Run URLs and custom
audiences are not enabled by this contract; existing v1/disabled-route profiles may still contain
their previously supported canonical origins. Hub uses its same-profile canonical HTTPS origin,
has no IAM-token audience, and remains responsible for Firebase owner authorization on its public
service. Custom-domain ownership is operator-supplied metadata, not independently attested here.

```sh
python3 infra/gcp/deployment_profile.py compile-web-owner \
  --profile .deployment/profile.json \
  --output-dir .deployment/web-owner-review
```

There is no `--target` argument for this Web-only action. It produces exactly three private files
with the existing `0700` directory, `0600` files and no-overwrite rules:

| File                              | Closed contents and future use                                                                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web-owner-server.candidate.json` | Version 1, selected instance, `target=web`, the existing canonical Web target projection's SHA-256 and fixed server environment values (six base keys, plus optional User recovery / scoped owner fields). This is not a Terraform variable file. |
| `web-owner-public.candidate.json` | Version 1, selected instance, `target=web`, server configuration SHA-256 and only the two boolean public flags. No upstream, audience, Firebase server setting, token or environment dictionary.                                                  |
| `manifest.json`                   | Input/Web/server/file-byte hashes, `approval=not_requested` and `productionActivation=false`. Stdout prints only this manifest.                                                                                                                   |

The server file's `environment` contains six base string-valued names (expanding to 8 when `userRecovery` is opted in via v6, or up to 10 with optional scoped `userHandoverOwner` / `userCurrentOwner` fields):

- `FOLIOVIEW_OWNER_FIREBASE_PROJECT_ID`: the selected project when at least one route is enabled,
  otherwise empty. It is derived rather than an independently editable Firebase project.
- `FOLIOVIEW_PORTFOLIO_OWNER_ENABLED`: `"true"` or `"false"`.
- `FOLIOVIEW_PORTFOLIO_ORIGIN` and `FOLIOVIEW_PORTFOLIO_AUDIENCE`: the same validated Portfolio
  origin when enabled, otherwise both empty.
- `FOLIOVIEW_HUB_OWNER_ENABLED`: `"true"` or `"false"`.
- `FOLIOVIEW_HUB_ORIGIN`: the validated Hub origin when enabled, otherwise empty.

A v6 profile can also set `webOwnerApis.userRecovery`. The server projection then carries
`FOLIOVIEW_USER_OWNER_ENABLED` and `FOLIOVIEW_USER_ORIGIN` together. The enabled origin must
be the numbered User URL for the same project and region and match the approved Web build's
User destination. Setting the option to `false` leaves the origin empty. Omitting the option
preserves earlier server projections. The public projection still carries only the existing flags.

The public file is a transport envelope for future build configuration, not a browser response to
publish wholesale. Its `flags` object is exactly `{"portfolio": bool, "agentHub": bool}`; a later
Web consumer explicitly maps these flags into its reviewed public build names. The existing nine
build substitutions are unchanged. Metadata URLs are not secrets, but a browser never selects a
server forwarding destination.

### Future consumer validation and delivery boundary

The structural contracts are [web-owner-server.schema.json](web-owner-server.schema.json) and
[web-owner-public.schema.json](web-owner-public.schema.json). Parsers require canonical ASCII
JSON of at most 4000 bytes and reject duplicate/unknown fields, non-JSON constants and mixed
contexts. Files have a terminal newline for storage; remove exactly that writer newline before
calling the canonical-byte parsers, without reserializing arbitrary input first.

A future INF-009 consumer must obtain both the existing selected Web target projection and an
independently reviewed server-configuration hash from trusted configuration metadata. It must not
accept a hash supplied by the browser or merely trust a candidate manifest placed beside an
untrusted file. With `instance` parsed by the existing `parse_target` and `server_hash` independently
pinned:

```python
server = parse_web_owner_server(server_bytes, instance=instance, expected_sha256=server_hash)
public = parse_web_owner_public(
    public_bytes,
    server=server,
    instance=instance,
    expected_server_sha256=server_hash,
)
```

The server configuration is bound to the entire existing Web projection, including project,
region, source, image, runtime account and adoption UIDs, without creating independently divergent
copies of those values. The public flags must match that pinned server configuration. A whole
bundle from another instance or a modified UID/source fails rather than falling back. These
digests bind selected inputs; they do not attest live ownership or authorize cloud changes.

Web implements the fixed owner routes (`apps/web/app/api/private`), Portfolio grants only the approved invoker (`bootstrap/portfolio.tf`), and the Web Terraform root (`envs/prod/web/web-owner.consumer.json`, `owner-environment.tf`) consumes this contract, enabling each path only after actual authorization and transport acceptance. Hub Muse/ChatGPT OAuth/REST/discovery/JWKS do not pass through this owner proxy. No all-protocol gateway, service credentials, account keys, decryptor, new service, or unreviewed apply is introduced by this offline foundation.

## Verification

```sh
python3 -m unittest discover -s infra/gcp/tests -p test_deployment_profile.py -v
python3 -m unittest discover -s infra/gcp/tests -p test_deployment_instances.py -v
python3 -m unittest discover -s infra/gcp/tests -p test_web_owner_configuration.py -v
```

Tests render two independent synthetic projects/regions/sources, exercise the real existing policy
validator on an isolated temporary root, compare bootstrap/Web variable shapes, reject mixed
projects/images/anchors and secret/unknown fields, verify actual file-byte hashes/private modes,
and prove an existing policy is not modified. They perform no cloud calls or Terraform execution.
The owner-configuration suite additionally checks pre-change target/input digests, v1/v2 default
compatibility, independent flags, missing Hub, exact server/public hash binding, hostile metadata,
fixed environment fields, private CLI output and unchanged active-consumer inputs.

## INF-007 User/Hub trust configuration foundation

[Profile v3](profile-v3.schema.json) retains the v2 `webOwnerApis` fields and adds exactly
`userHubTrust: {"enabled": false, "hubSubject": null}`. The [v3 example](example-v3.profile.json)
is synthetic and disabled. V1/v2 profiles continue to load unchanged and default to no User/Hub
trust. Changing v3 trust settings does not change existing `compile`, `render`, Web-owner outputs,
managed trigger substitutions, Terraform variables, pipeline activation or release modes.

Use the new command only after the selected profile records an adopted User instance. Enabling
trust also requires an adopted Hub and its actual `service` provisioning stage:

```sh
python3 infra/gcp/deployment_profile.py compile-user-hub-trust \
  --profile .deployment/profile.json \
  --output-dir .deployment/user-hub-trust-review
```

This writes the trust document plus a self-contained `deployment-config.candidate.json`,
`terraform-inputs.candidate.json`, `trigger-substitutions.candidate.json` and `manifest.json`,
using the same private output permissions and no-overwrite behavior as other candidates. Stdout
contains the redacted manifest; `approval=not_requested` and `productionActivation=false` are
invariant. Files are not automatically loaded without consumer opt-in (`envs/prod/user/user-hub-trust.consumer.json` + `hub-trust.tf`).

### Identity and origin binding

Enabling `userHubTrust` requires one explicit, canonical numeric `hubSubject`, supplied as a
string with 1–128 digits and no leading zero. This is the Hub runtime service account's Google
OIDC `sub`/unique ID, **not** the project number or account email. It is not inferred from ambient
credentials, a token, or the runtime account name. Offline validation cannot prove this ID belongs
to the selected account; later live identity inventory and signed-token acceptance must prove it.
Disabled trust requires `hubSubject=null`, no Hub hash and four empty environment values.

Enabled candidates derive the four existing User producer settings:

| Setting                    | Derivation                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------- |
| `USER_SERVICE_AUDIENCE`    | Selected canonical numbered User Run origin                                            |
| `USER_DELEGATION_AUDIENCE` | That origin plus `/internal/v2`                                                        |
| `USER_DELEGATION_ISSUER`   | Selected canonical numbered Hub Run origin                                             |
| `USER_TRUSTED_HUB_CALLERS` | Canonical JSON mapping of the one pinned Hub subject to the selected Hub runtime email |

The initial contract supports canonical numbered Run origins for User and Hub. Custom audience
or issuer aliases need a separately reviewed extension; there is no arbitrary origin/JWKS/env
map. The existing verifier derives `/.well-known/jwks.json` from the issuer. No bearer, private
key, service-account key, owner identifier, database/KMS grant or IAM policy is in this document.

### Future consumer contract

[user-hub-trust.schema.json](user-hub-trust.schema.json) defines the closed seven-field base envelope (expanding to nine fields and six environment keys when the optional paired `ownerRecoveryWebSubject` and `webDeploymentSha256` Web recovery binding adds `USER_PRIVATE_OWNER_AUDIENCE` and `USER_PRIVATE_OWNER_WEB_CALLER`).
`userDeploymentSha256` binds the unchanged selected User deployment; `hubDeploymentSha256` binds
the selected Hub deployment when enabled. The future parser requires both selected target
projections for enabled trust, matching instance/project/region/source/repository, distinct
service/runtime identities and the derived four-value environment. It rejects stale deployment
hashes, a foreign target, changed caller email, issuer or audiences, extra fields and mixed modes.

`parse_user_hub_trust(data, instance=..., hub_instance=..., expected_sha256=...)` additionally
requires bounded canonical ASCII JSON, no duplicate fields/non-JSON constants, and an independent
trusted configuration SHA-256. Pass file bytes with only the writer's terminal newline removed.
The expected hash must come from the reviewed configuration channel, not the untrusted candidate
or its adjacent manifest. A checksum binds bytes; it does not confer approval or prove identity.

### Explicit managed projection and consumer opt-in

The generated managed projection retains the existing `schemaVersion=1` envelope, base User
`inputs` and source/adoption anchors. Only User may carry the new closed `userHubTrust` extension,
which contains exactly `configuration` (the versioned trust document) and `hubDeployment` (the
selected legacy Hub identity projection, or null when disabled). The full projection stays within
the existing canonical 4000-byte cap and is pinned by the ordinary `_DEPLOYMENT_SHA256`. Its
`terraform_inputs` result has the original `deployment` plus the explicit `hub_trust` variable.
The Hub projection is an identity/source anchor, not a migration of Hub's inactive pipeline.

Legacy `compile`/`render` never emit this extension, including for profile v3. The explicit new
command is required. The normal pipeline also rejects any extended User projection until the
selected User source has a bounded, closed `user-hub-trust.consumer.json` opt-in file:

```json
{
  "schemaVersion": 1,
  "target": "user",
  "trustContract": "user-hub-trust.v1",
  "terraformVariable": "hub_trust"
}
```

The User Terraform root (`envs/prod/user/user-hub-trust.consumer.json`, `hub-trust.tf`) opts in to declare `hub_trust` and consume these settings.
The guard prevents a plan from appearing successful merely because Terraform ignored an
undeclared trust variable. The marker is included in the existing configuration source hash;
managed trigger metadata, derived variable bytes and saved-plan provenance still bind the full
selected projection. Duplicate/extra fields, wrong contract/version/target, oversized or symlink
markers fail before Terraform initialization. Old User projections need no marker.

This foundation does not resolve private-Hub JWKS reachability, configure Hub source origins,
activate OAuth/agent endpoints, grant invoker access or deploy User. Those remain separately
reviewed Hub and User target changes. Normal typed Hub pipeline migration is also separate.
The existing repo plan trigger watches the producer source; a merge can run the existing plan
check, but this PR changes no trigger or apply policy and performs no apply/deployment.

## INF-008 Portfolio trust foundation (profile v4)

Version 4 retains v3 fields and adds the closed `portfolioHubTrust` selection:
`hubEnabled`, the inventoried numeric `hubSubject` (null when disabled), and
`webOwnerEnabled`. Both switches are independent and default off in the example.
The explicit `compile-portfolio-hub-trust` action emits private review candidates;
ordinary compile/render and all v1–v3 output contracts remain unchanged.

The Portfolio-only extension pins its base deployment and an adopted same-instance
Hub projection. It derives exactly five nonsecret runtime fields: the Portfolio
service/delegation audiences, Hub issuer, single numeric Hub caller map and Hub
reverse-authority origin. It separately derives exact service invokers for Hub and
Web. The Web runtime account comes only from the selected private profile, is
included in the reviewed document/hash, and never joins the internal trusted caller
map. Administrator bootstrap owns those IAM tuples; they are not business-root
variables. No public invoker, database access, content key, arbitrary environment
map or alternate JWKS endpoint is emitted. The complete managed projection retains
the 4,000-byte bound. Numeric identities still need live inventory verification;
syntax validation is not cloud identity proof or apply approval.

The managed runner requires the Portfolio source's exact, bounded, nonsymlink
`portfolio-hub-trust.consumer.json` marker with `schemaVersion: 1`,
`target: "portfolio"`, `trustContract: "portfolio-hub-trust.v1"` and
`terraformVariable: "hub_trust"`. Both `envs/prod/portfolio` (`portfolio-hub-trust.consumer.json`, `hub-trust.tf`) and `bootstrap/portfolio.tf` now consume these settings. An unmigrated consumer cannot silently ignore the new variable.

Portfolio's already-created service is admitted to the existing-service release
helper in the repository catalog. The retained image trigger defaults to `_DEPLOY_SERVICE=false`, and the normal Terraform pipeline stays disabled unless explicitly opted in; setting `portfolio_image_deployment_enabled = true` at the `service` stage configures the reviewed image deployer permissions and release switch. Preserve its existing service UID, private IAM and named database; never
reuse the first-provision path to update an existing service.

### Optional Web identity for User recovery

A v6 profile can set `userHubTrust.ownerRecoveryWebSubject` to the Google numeric
subject of its reviewed Web runtime. The User artifact carries the exact same-project
User audience and a single Web service account email bound to that subject. It pins
the Web deployment digest in a compact reference, retaining the Cloud Build size limit.
This configures expected identity only. Recovery activation is a separate User decision.

## INF-009 managed Web owner configuration

`compile-web-owner-deployment` explicitly extends the selected Web target with a
closed `webOwner` object containing the existing server and public sidecars. It
validates their base deployment hash, matching public/server hash and independent
boolean flags, then emits one complete managed deployment projection,
`owner_environment` input (6 base keys, plus optional v6 User recovery / scoped User owner fields), trigger substitutions and file/hash manifest. Candidate
files remain private and grant no approval. The complete target stays within the
4,000-byte transport limit. This managed contract supports numbered Portfolio and
Hub Run origins in the selected project/region; the old sidecar command retains
its previously reviewed bounded-origin behavior.

Ordinary compile/render and `compile-web-owner` retain their exact prior outputs.
The existing nine public Web build inputs also remain unchanged. The browser
already fetches `/api/private/owner-config`, whose flags derive from the validated
server configuration; remote acceptance must compare that actual response with
the public sidecar. Runtime configuration alone is not evidence of successful
browser routing or a matching existing Firebase build. Verify both independently.

Managed consumption requires Web source to opt in through the exact bounded,
nonsymlink `web-owner.consumer.json`: `schemaVersion: 1`, `target: "web"`,
`configurationContract: "web-owner.v1"`, `terraformVariable: "owner_environment"`.
An unmigrated source is rejected before Terraform can ignore the new variable.
`envs/prod/web` consumes `web-owner.consumer.json` alongside optional `workspaceEdge` and `webInvitations` extensions; Portfolio
private invocation and Hub owner/JWKS availability remain producer prerequisites;
Muse OAuth/adapter registration and activation stay independently gated.

## Independent Web public selection (profile v5)

This preparation-only projection is retired. The compiler accepts `v1–v4` and `v6` and emits
the Web Owner environment (`6` base keys plus optional v6 User recovery and scoped User owner fields). It refuses profile v5 and the
old independent Agent environment pair before artifact generation, credentials or
cloud access. Default v1–v4 output bytes and target bindings remain unchanged.

The [old public schema](profile-v5.schema.json), [example](example-v5.profile.json)
and [selection schema](web-independent-agent.schema.json) remain frozen historical
specifications. They do not select an active consumer or authorize apply. Current
personal Agent credentials need no Policy origin, executor endpoint, policy JWK
or Agent-specific secret in deployment configuration. Web consumes only reviewed
owner, workspace-edge, and workspace-invitation settings; private recovery remains separately gated.

## Browser origin candidates (profile v6)

[Profile v6](profile-v6.schema.json) adds a `browserOrigins` object to the v4 shape.
Choose each target explicitly. An empty object declares no candidate.
The [synthetic example](example-v6.profile.json) selects Market:

```json
{
  "browserOrigins": {
    "market": ["https://workspace.demo.example"]
  }
}
```

Market, User, Config and Agent Hub may each name up to seven additional, exact HTTPS
origins. Supply the reviewed hostname for the selected environment. Each selected
target and Web must have adopted instances. The loader rejects duplicates, wildcard
or IP hostnames, ports, credentials, paths, queries, fragments and established
service origins. Order is normalized for stable review. The aliases express
membership. A consumer that generates a default owner URL chooses it independently.

```sh
python3 infra/gcp/deployment_profile.py compile-browser-origins \
  --profile .deployment/profile.json \
  --target market \
  --output-dir .deployment/market-browser-origin-review
```

The command writes `browser-origins.candidate.json` and a private manifest. The
candidate names the selected instance and target and binds the original deployment
SHA-256 and canonical Web origin. A future reader passes that reviewed deployment,
the existing Web origin and the independently reviewed candidate hash to
`parse_browser_origins`. Strip only the writer's terminal newline before reading.
The manifest records both the canonical candidate hash and the actual file hash.

For Market, User and Config, `add_browser_origins` combines the reviewed candidate
with the existing managed deployment. The producer preserves the base inputs and
any User/Hub trust extension. Only the chosen deployment gains a `browserOrigins`
member and produces the Terraform variable `browser_origin_aliases`. Its source
root must opt in through a regular `browser-origins.consumer.json` file with the
following four fields, using its own target value:

```json
{
  "schemaVersion": 1,
  "target": "market",
  "configurationContract": "browser-origins.v1",
  "terraformVariable": "browser_origin_aliases"
}
```

The runner checks this file before passing the variable to Terraform. Agent Hub
reviews the same sidecar with its separate operator input workflow and chooses its
owner default independently.

Additional managed projection extensions supported by `deployment_profile.py` and `terraform_pipeline.py`:

- `add_user_private_rollout`: attaches closed `userPrivateRollout` to the managed `user` projection and forwards `private_rollout` to Terraform.
- `add_user_invitations`: attaches `userInvitations` to the managed `user` projection (guarded by `user-invitation.consumer.json`) and forwards `workspace_invitation`.
- `add_web_invitations`: attaches `webInvitations` to the managed `web` projection (guarded by `web-invitations.consumer.json`) and forwards `workspace_invitation_mode`.
- `require_workspace_admission`: attaches `requireWorkspaceAdmission: true` to `config`, `portfolio`, or `agent-hub` projections (guarded by `workspace-admission.consumer.json`) and forwards `require_workspace_admission = true`.

Regular compilation, trust inputs and generated build substitutions keep their
existing bytes. The manifest's profile fingerprint reflects the additional
configuration. Profiles v1–v4 keep their prior validation and outputs. Each
consumer adopts the candidate in its own change. Verify the canonical origin,
service identity and audience in that target's plan and compare the exact admitted
origins. On rollback of a public link or owner default, keep allowing both
workspace origins until the retiring origin's consumers are verified clear.

## Managed Workbench edge deployment

An adopted Web target can add a closed `workspaceEdge` object with `browserOrigin`
and `publicKey`. The origin is an exact HTTPS DNS origin. The key is the canonical
unpadded base64url representation of a 32-byte Ed25519 public key. Use
`add_workspace_edge` with the current reviewed Web deployment fingerprint to
build a candidate. The result retains the existing source, adoption anchors,
public build inputs and owner configuration. Other targets do not accept this
option. The private signing key stays in the Worker.

The exact `https://hub.foliocrew.app` edge with an enabled managed Owner Hub can
include `agentLinkMode`. Use `admitted` during production verification to accept
branded handoffs while retaining the existing copy default. Advance to `preferred`
after acceptance. A separate Web consumer marker is required when this field is
supplied. Omit it to preserve the original edge projection.

Render the updated `_DEPLOYMENT_CONFIG` with `canonical` and
`_DEPLOYMENT_SHA256` with `digest`. The generic runner accepts the optional
projection only after the exact Web consumer marker is present. It sends
`workspace_edge` alongside the other reviewed inputs. Review the target plan
and retain the prior complete projection for rollback.
