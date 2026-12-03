# Persistent Agent APIs

The persistent identity, resource-consent and content profiles extend workspace v2.0 without
upgrading legacy P1 grants. Current credential and Web/host clients are implemented. The producer
verifies public authority and stores ciphertext; it never decrypts task/resource/report content.

Owner endpoints use verified Google identity and the exact workspace contract header. Financial
Agent endpoints use current, fixed-origin request proofs rather than account OAuth credentials.
Each producer rechecks its own current fences in the committing transaction. Identity-only
recovery receipts, source metadata and historical receipts do not grant execution rights.

See [shared contracts](../../common/folioview_shared/encrypted/README.md) for wire definitions,
[runtime](runtime.md) for pairing and scheduling, and [Web integration](../../../apps/web/docs/agent-integration.md)
for the single-unlock owner flow. Feature flags default off; real Muse lifecycle/scheduling
acceptance remains separate from synthetic checks.

## Independent executor ciphertext

The independent Policy/TEE parent and its public/Owner routes are retired. The Hub
no longer serves executor binding or ciphertext forwarding APIs. Historical public
bindings, immutable Run/report receipts and Owner ciphertext are retained; the
new route uses the existing OAuth account parent plus an Owner-approved credential.
The original design is archived locally and remains in repository history.

## Stable identity

The opt-in owner API stores the shared `folioview.persistent-agent-identity.v1`
binding independently of OAuth family deadlines. It is not an execution API.
No tokens, private keys, plaintext, content permissions or new cloud resources are
created by this slice. Historical foreground signed formats remain verifiable; legacy financial transports are not mounted.

### Stable identity: Owner API

All paths below start with `/api/v2/persistent-agents`. They require the normal
Google owner, exact `X-FolioView-Contract`, no query, no delegated owner selector,
and no separate author header. Mutations require an `Idempotency-Key` matching the
signed command's `stableOperationId` and closed JSON `{contractVersion, command}`.

| Method and suffix                                  | Behavior                                                                                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/capabilities`                                | Explicitly reports enrollment, resource consent and execution readiness separately.                                                    |
| GET `/{vault}/{connection}`                        | Public identity plus original signed binding/revocation and authoritative parent-disconnect status; null identity means no enrollment. |
| POST `/{vault}/{connection}/revocations`           | Fresh device-signed terminal revocation, even when enrollment or the parent OAuth connection is disabled.                              |
| GET `/{vault}/{connection}/operations/{operation}` | Immutable original result for resolving an unknown outcome under current owner authorization.                                          |

New credentials use the [90-day lifecycle](#agent-owned-credential-lifecycle). The
create-only v1 enrollment route is retired. Identity history and revocation remain
available without enabling new approvals. Resource consent and execution have their
own gates, including the current personal Agent mode.

### Stable identity: Transactions and lifetime

`hub_agent_identities` is create-only per owner/vault/original connection. The
original connection must exist in the same owner's bounded OAuth index, have the
same vault/client and have no disconnect tombstone. An expired transport deadline
is not an identity revocation. This does not extend that deadline or let a legacy
token access tasks, sources, Runs or results.

Each identity has at most two immutable `hub_agent_identity_operations`: enrollment
and terminal revocation. The full signed commands and initial result are committed
with identity state atomically. Firestore retries reread the current vault registry,
OAuth parent, identity and operation slot before any write. No network read occurs
inside the callback. Exact unknown-outcome retries return the original receipt;
changed payloads conflict. Returning a historical active receipt after revocation
never changes current state. Callers must reread current state for any future action.

A new operation cannot overwrite either an active identity or a revoked tombstone.
Disabling enrollment, deployment, owner logout, or absolute OAuth expiry does not
delete history. The old owner disconnect endpoint still denies future use through
the authoritative parent even before a signed child-identity revocation is recorded.
Session/execution consumers check both fences in their commit transaction.
Current Agent certificates still bound every new enrollment and later recovery.

The store contains public signatures and identity metadata. Historical v1 records
are not silently overwritten. Owner clients verify the original signed binding and
checkpoint history. Current execution, plans and final report writes require a
managed, unexpired credential in the same authoritative parent. Public API readers
cannot use a legacy identity or OAuth bearer to bypass that requirement.

Validation uses real synthetic signatures on SQLite and the actual Firestore SDK
with synthetic RPC conflicts, plus HTTP gate and strict-transport checks. No live
user connection or resource permission is changed by these tests.

## Identity recovery

The browser storage recovery challenge/proof API is retired. A personal Agent that
loses its credential stops and directs the Owner to reauthorize. The platform does
not reconstruct Agent private keys or require an Agent recovery file/code. Historical
identity and original-operation records remain unchanged. Owner Passkey and archive
recovery are independent mechanisms documented in [key management](key-management.md).

## Resource consent

Agent Hub adopts the separate shared `folioview.persistent-resource-consent.v1`
profile. One aggregate belongs to an already enrolled stable Agent identity.
It grants no bearer, Run or envelope authority and does not enable background
execution. Old foreground grants remain unchanged and are not migrated.

All paths below start with `/api/v2/persistent-agents/{vault}/{connection}` and
require the ordinary authenticated owner, exact contract and no query/author or
delegation selectors. Writes use closed `{contractVersion, command}` JSON with
`Idempotency-Key` equal to the signed `stableOperationId`, bounded to 96 KiB before
shared signature/schema limits. The pinned root public key comes from the current
verified vault, never from the incoming command.

| Method and suffix                      | Result                                                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/resource-consent`                | Current public policy, ordered original operation IDs and effective parent-revoked status.                                                                           |
| POST `/resource-approvals`             | Fresh root-approved incremental current/future resource selections, optionally exact earlier revisions.                                                              |
| POST `/resource-revocations`           | Fresh root or certified owner-device narrowing of exact current permissions.                                                                                         |
| GET `/resource-operations/{operation}` | Immutable original policy result, signed command and originally observed public source states.                                                                       |
| GET `/activation-context`              | Combined owner read returning current identity state, resource policy, ordered consent receipts, and active resource publication metadata (no ciphertext envelopes). |

New approval requires `HUB_PERSISTENT_RESOURCE_CONSENTS_ENABLED=1`, identity
enrollment activation and valid existing preregistered Muse OAuth configuration.
It defaults off, and deployment does not change these flags. History, original
receipt checks and narrowing do not depend on approval activation or source
availability. Capabilities report policy management and execution separately; `executionEnabled`
is computed from the execution gate and its prerequisites. No live user permission is created by deploying this code.

### Resource consent: Source and transactional authority

Only the existing trusted owner-scoped catalogue supplies source revision/incarnation/
epoch observations. There is no source-state input in the HTTP command. The service
captures vault/checkpoint/client context, reads producer state outside the transaction,
then rechecks that context and current identity, parent connection, policy CAS version/
digest and local reverse-invalidation fences inside the committing transaction.
Producer RPCs are never made from a retrying database callback.

A new selection's revision floor must exactly match the observed current committed
producer revision. Normal later versions need no policy mutation. The observation
is a source read, not a distributed lock on a later producer update. The local epoch
callback fences disconnect/deletion; actual ciphertext publication and Run freezing
must independently recheck producer versions, current consent and immutable evidence.
This endpoint alone does not prove that a historical ciphertext exists or is usable.

A new consent ID cannot reset an occupied slot. Revoked permission IDs remain terminal;
explicit reapproval needs a new permission ID while retaining the old tombstone.
Only selected permissions advance their epoch; other entries remain unchanged.
Aggregate version is CAS/audit metadata, not a global execution fence.

`hub_resource_consents` retains current policy, ordered operation IDs and independent
approval/revocation counts. `hub_resource_consent_operations` retains complete original
controls, observed public source state and original next-state receipts. State and
receipt commit atomically. Exact retries resolve before any source RPC, never
reapply an old action, and remain historical after revocation. A stale approval
cannot use a fresh operation or namespace to overwrite another CAS winner.

Capacity is bounded to 64 approvals and 32 revocation commands per identity. Approval
exhaustion cannot consume the narrowing budget. The shared contract permits only
32 retained permission IDs and each can be revoked once, so this reserve covers
every possible single-permission revocation. Tombstones and audit records are never
deleted to create capacity. Disconnecting the parent blocks all remaining permissions.

### Resource consent: Consumer responsibilities

Owner encrypting clients must independently verify and pin the root-approved original
control chain and corresponding root/checkpoint evidence. Current DTOs, digests and
server-observed source metadata are not substitute cryptographic authority. An
operation receipt is available separately to keep chain reads bounded.

The resource check is only one gate. Execution consumers must authenticate
the Agent, apply current task/Run/scopes/expiry/source/delivery constraints, and reread
current consent and revocation fences in the same committing transaction. No legacy
`VerifiedGrant` is constructed here, and no content key is sent or decrypted.

Validation covers real root/device signature separation, SQLite and actual Firestore
SDK conflicts, operation collisions, parent/owner isolation, source outages and
invalidation, terminal revocation, unaffected-resource epochs and reserved narrowing
capacity. Tests use only synthetic identities and resources.

## Encrypted publications

The owner-only `/api/v2/persistent-content` producer accepts the separate shared
`folioview.persistent-content.v1` carrier. Task/resource publications require the
pinned Root signature. The service interprets public routing and fences, never
financial plaintext or a private key.

Publication writes require `HUB_PERSISTENT_PUBLICATIONS_ENABLED=1`, enabled
persistent identities/resource consents, and configured registered clients. They
remain disabled by default. This does not enable execution or extend legacy OAuth.

`/{vault}/connections/{connection}/publications` commits the original carrier and
receipt atomically. `.../operations/{operation}` retrieves that original receipt.
`/{vault}/tasks/{task}/authority` returns the current task authority for owner CAS.
Unknown outcomes must reuse the same operation and carrier; never reseal on retry.
Owners independently publishing an unchanged resource can use the sibling
`.../resource-publications` route. An existing matching operation returns the original
signed carrier for verification. A different source, permission, recipient identity or
content fingerprint conflicts. Historical receipts do not confer current access.

Task authority has one owner/vault/task slot across all Agents. The exact current
task version, active status, execution epoch, source bindings and owner ciphertext
fingerprint are checked. Each replacement retains the authority ID and increments
its version with the prior authority digest. The task content revision remains
the actual producer task version, including explicit reassignment of that version.

Resource publication accepts the current trusted catalogue version only. It checks
the exact reference/incarnation, source epoch, permission ID/epoch and revision
floor under current Root-approved policy, then checks source fences in the same
transaction. A version may skip intermediate revisions. Publishing an older
selected-history version requires a future trusted historical producer API and is
not provided here. Content `revision` equals its source revision.

Publication IDs are globally immutable per owner/vault. Source heads are per
connection/reference; task heads are global across connections. Individual history
documents avoid an ever-growing per-connection array. Opaque `carrierJson` must be
exempted from Firestore indexing before enabling the producer.

Every Agent consumer must authenticate a current exact request proof and
recheck the parent connection, current identity/certificates, task authority/head,
resource permission epochs and source fences in its own transaction. Historical
receipts, identity recovery receipts and delivery existence are not authority.

## Execution inputs

This opt-in producer consumes persistent Root publications and resource consent.
It does not reinterpret a legacy grant, extend an OAuth family, decrypt content,
create a scheduler or use an identity-recovery receipt as a bearer capability.

All endpoints are POSTs under
`/agent/v3/persistent/owners/{owner}/vaults/{vault}/connections/{connection}`.
The closed body is `{contractVersion, proof, request}`. `proof` is the shared
current Agent request proof over the actual POST path and JCS SHA-256 of the exact
business `request`. Ambient Authorization, delegation and idempotency headers are
rejected; operation identity belongs inside the signed business body. Existing
Cloud Run workload ingress is a separate platform concern.

`session`, `consent-receipts`, `tasks` and `task-input` supply public identity,
Root authority history and assigned task ciphertext for independent trusted-client
verification. Root bundles are public proofs, never a Passkey or private key.
Persisted clients must pin Root and monotonic checkpoints/consent heads. A server
response alone must not establish a fresh trust anchor.

`runs/begin` accepts task ID, trigger ID, operation ID and the expected task
publication fingerprint. It authenticates before the source RPC, then repeats all
current checks in the allocation transaction. It selects current trusted source
versions and current published ciphertext, checks exact task authority, current
resource permission epochs and reverse invalidation fences, and freezes the
manifest. The Run ID is deterministic across connection reassignment for the same
owner/vault/task/trigger. Operation reuse with different intent is a conflict.

`runs/receipt` retrieves the original manifest without producer RPCs. It does not
extend the Run deadline or grant input access. `runs/input` reauthenticates and
rechecks current task authority, parent, permission epochs and source fences before
returning one exact frozen publication. Normal source version advances do not
rewrite old input or invalidate an otherwise still-authorized in-flight Run.
Unpublished newer source versions block a new Run until the owner client publishes
the corresponding approved encrypted copy.

Isolated QA deployments can set `HUB_LOG_RUN_CHECKPOINTS=1` to trace overlapping
runs. Successful begin, run receipt, input, report submission and result receipt
requests emit the step and a tag derived from the verified run manifest. To match
a tag against a test receipt, SHA-256 hash the ASCII manifest fingerprint and take
the first 20 hex characters. Each run has its own tag, including runs on the same
task. Client-side work between requests remains visible only to the executor.
The flag defaults to off.

Every Run is limited to two hours and allocation to 20 per connection/minute and
200 per owner/day. Original-operation replay does not consume another quota slot.
Native schedule occurrence IDs must be stable across retries; this producer does
not assert a native plan has been installed or observed.

Execution requires `HUB_PERSISTENT_EXECUTION_ENABLED=1` plus publication, consent,
identity and registered-client readiness. The flags default off; activation requires reviewed configuration and owner-led real
lifecycle acceptance. Firestore must
exempt the opaque Run manifest and authority-history fields before activation.
Encrypted result writeback is implemented alongside the input producer and documented below.

## Reports and owner history

`/agent/v3/persistent/owners/{owner}/vaults/{vault}/connections/{connection}/runs/submit`
consumes the same exact current request-proof transport as persistent inputs.
The business body is `{runId, operationId, envelope}`; the shared result envelope
must match the deterministic result ID, Run manifest, exact task authority and all
current owner device/recovery recipients. A new report also requires the current
Root task output policy `owner_inbox`, active parent and Agent keys, live resource
permission epochs/source fences, and a non-expired Run. It never interprets
private report content or accepts a plaintext fallback.

The first report is immutable. Report revisions are not provided in this basic
producer. A second distinct initial publication is rejected. Original-operation
retries return the unchanged receipt before producer RPCs, including after Run
expiry or resource revocation; they do not authorize new writes or disclose
plaintext. `runs/result-receipt` retrieves the saved metadata receipt under the
current Agent identity. Disconnecting/revoking that identity stops Agent requests.

The receipt, opaque content, metadata head, linked index page and submitted Run
state commit atomically. Request proof and recipient validity are checked again
at the committing write. Index pages hold at most 64 report IDs and point to the
previous page. Pagination uses owner/vault-bound page/offset selectors; no query
is performed on ciphertext, and there is no lifetime owner report array limit.

Google-owner history is deliberately a separate service with no Agent submit or
authentication method and no OAuth configuration dependency:

- `GET /api/v2/persistent-results/{vault}`: metadata and bounded pagination.
- `GET /api/v2/persistent-results/{vault}/{result}`: exact original envelope,
  receipt, manifest, issuance Agent snapshot/binding and public Root registry history.
- `PATCH .../{result}/state`: existing device-signed `result_state_update` control,
  exact operation identity and metadata CAS for read/star/archive state.

History does not require a current Agent connection, permission or unexpired Run.
The metadata list batches the selected report rows (at most50) and task lifecycle
in one read phase after the current vault and index page reads. Every row still
passes the original stored context, receipt and attribution checks before lifecycle
filtering. Firestore and SQLite consume detached rows from this transaction attempt;
conflict retries and subsequent requests read fresh state. No report ciphertext or
authorization decision is cached by this list optimization, and it performs no writes.
Trusted owner clients must independently pin Root, verify the public authority
chain and select the exact issuance checkpoint/Agent snapshot before historical
signature/decryption checks. A historical receipt or issuance snapshot never
becomes current Agent authority. Original task/resource publication proofs can be
read through the existing owner operation endpoints without reauthorizing an Agent.

Writes require `HUB_PERSISTENT_RESULTS_ENABLED=1` and all execution prerequisites;
they remain disabled by default. Firestore indexing exemptions for opaque content,
Run manifests and linked index arrays must precede activation. Real runtime and
cross-day acceptance remains separate from synthetic producer checks.

## Plan statements and observed execution

`POST .../plans/state` and `POST .../plans/report` use the same current proof transport and
connection prefix as execution. `GET /api/v2/persistent-plans/{vault}/{connection}/{task}`
provides the owner view. The producer retains an immutable, Agent-signed plan statement under
current task authority, original-operation recovery and a separate quota. A raw native plan
reference is hashed inside the Worker and is never sent as a URL or credential.

Requested task schedules, Agent-reported native plan state and Hub-observed Run/report receipts
are separate facts. A statement is not independent Muse attestation or proof that a native plan
was installed. Delayed results cannot replace the observation for a newer Run.

## Agent-owned credential lifecycle

The additive `folioview.agent-credential.v1` lifecycle is disabled by default with
`HUB_AGENT_OWNED_CREDENTIALS_ENABLED`. Enabling it also requires the configured
persistent identity, consent, publication, execution and Native bootstrap gates.
It uses this existing Hub and storage; it provisions no separate service, VM,
proxy, key-release witness or background expiration job.

Owner-only, closed JSON endpoints under `/api/v3/agent-credentials` are:

| Method/path suffix                                 | Purpose                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /capabilities`                                | Admission status, default 90-day duration and seven-day notice     |
| `GET /{vault}/{connection}`                        | Current public identity, signed approval, lease and derived status |
| `GET /{vault}/{connection}/setups/{intent}`        | Exact Owner-scoped pending Native offer; no private keys           |
| `POST /{vault}/{connection}/approvals`             | Atomic Owner-approved first enrollment/replacement                 |
| `GET /{vault}/{connection}/operations/{operation}` | Immutable original receipt                                         |

Writes retain the existing contract and idempotency headers and accept
`{"contractVersion":"folioview.agent-workspace.v2.0","command":{"binding":{...},"approval":{...}}}`.
Both nested values are flattened JWS objects, not unsigned keys or a `verified`
flag. The approval binds the exact Owner, client, connection, fresh key pair,
identity binding, current Root registry, Native setup, audience, next generation,
previous credential fingerprint and expiry. Agent signatures cannot renew an
Owner approval. The maximum/default duration is 7,776,000 seconds; shorter explicit
Owner approvals support bounded acceptance. Expiry is checked on demand.

Only a verified Native bootstrap principal can create a ten-minute setup intent
and submit its bounded, immutable encrypted public-key offer. The platform never
receives the host's private keys or pairing secret. The reviewed host/Owner
handoff protocol must establish first-key provenance before enabling the route;
these endpoints alone do not prove host persistence or native scheduling.

An unused slot may start at generation one. A used legacy v1 slot, including a
terminal revocation record, cannot be reused as generation one; it needs a new
Native logical connection. Managed slots replace only through fresh Owner-signed
keys and a compare-and-swap transaction. The transaction archives the old binding,
consumes the setup and commits the new current record and immutable receipt.
Preparation failure preserves the previous current credential. Exact retries
return the original receipt without reactivating its generation. Missing managed
state or a mismatched parent marker fails closed, rather than becoming a new slot.

Managed consents are namespaced by binding fingerprint. A new credential needs
fresh Owner approval and resource/task ciphertext; prior grants, revocation
history and original operations remain stored. Successful replacement does not
erase ciphertext or plaintext already delivered. Existing legacy receipts remain
immutable and cannot undo a later managed generation.

Every persistent session/read/Run request and final result write rechecks the
current identity and lease, including a recheck after producer RPCs. Legacy v2
financial OAuth/refresh cannot bypass a managed connection; separate Native
bootstrap refresh continues normally. Disabling admission cannot lift existing
expiry or revocation fences. Owner history resolves the original Run binding and
retains independent report decryption after reauthorization.

After the first managed enrollment, rollback must retain a Hub version supporting
managed records. Preserve current generations, archived bindings, consents and
operation receipts. Never clear state to roll back. Keep UI recovery to login,
existing Passkey and reauthorization; do not expose key files, fingerprints,
certificate ceremonies or Agent recovery codes to users.

## Native Agent-owned pairing

With `HUB_AGENT_OWNED_CREDENTIALS_ENABLED=1`, native MCP replaces browser-runtime
bootstrap tools with `agent_connection`, `prepare_agent_authorization`,
`submit_agent_offer` and `agent_activation`. None accepts caller identity/provider
claims or returns OAuth tokens/private keys. Preregister `provider` as `muse` or
`chatgpt` against the exact client/callback; a provider name in model output is not
provenance. Plan statements must match that connection's registered provider and
remain `nativeScheduleAttested=false` until separate real-provider acceptance.

`HUB_AGENT_OWNER_URL` must be the existing Web HTTPS `/agents` URL and its origin
must be in explicit `CORS_ORIGINS`. Owner setup reads return that connection's
trusted issuer/provider alongside the closed intent. A reviewed host client
creates a local private pending profile and encrypts its signed public offer with
a random pairing secret. The Owner receives the secret only in the authorization
URL fragment, verifies the exact offer inside its Worker, then returns an opaque
AES-GCM activation in the optional approval `activation` field. Activation is
bounded to 8192 decoded bytes; private keys never enter these APIs.

Only a still-authenticated native principal for the original setup authorization
can retrieve activation. It must still refer to the current credential generation.
The activation authenticates the Owner Root/checkpoint anchor to the host, which
must independently verify the full PoP session registry, binding and signed lease
before activating its local file. Server-provided Root pins alone are insufficient.
Managed PoP sessions add public `credentialLease`, `credentialApproval` and
`provider`; legacy session shapes remain unchanged.

For a legacy create-only identity (including its tombstone), new native login
prepares a fresh logical slot. It reuses an existing pending migration slot and
keeps the old parent usable while authorization is incomplete. The new credential
commit validates the server-recorded predecessor and revokes its parent atomically;
failed approval does neither. Old identity/report records are retained. Later
managed renewal reuses the managed slot with a new generation and fresh key pair.
This is default-off source preparation, not deployed host/provider acceptance.

## Owner restoration lineage

Credential replacement atomically stores a public `hub_credential_lineage` entry
alongside the new identity, archived prior identity and original receipt. Its
predecessor is selected from the transaction's current credential or the trusted
native legacy-migration record. The Agent cannot submit this pointer. Managed
links must match the signed lease generation/previous credential fingerprint;
missing later-generation links and corrupt associations fail closed.

Owner-only reads use `/api/v3/agent-credentials/{vault}/{connection}/restoration`
for the current source descriptor, and `/restoration/{sourceConnection}/{bindingFingerprint}`
for one bounded public source. The latter contains the historical binding,
optional signed lease, original resource-consent state/operation IDs and prior
source pointer, with `historical=true` when superseded. It is limited to the same
Owner/vault/preregistered client/provider and never returns private keys, bearer
credentials or plaintext resources. Existing Owner resource-operation endpoints
return each immutable signed approval/revocation receipt, including after Agent
expiry or replacement.

A reviewed Owner client follows at most 32 unique links, verifies the Root-bound
identity/lease and exact consent chain, and lets newer revocations override older
scope. New permission requires explicit Owner approval and fresh publication to
current Agent keys. Historical reads do not authorize old Agents, restore
permissions by themselves, or reassign tasks already moved to another connection.
The Owner uses the existing Passkey and encrypted resource/task copies. Recovery
therefore does not require an old Agent key file or a pending record in the
current browser. Unfinished renewals retain predecessor references for a later
retry without resetting any consent/revocation ledger.

## Unique provider connections (compatible producer API)

`/api/v3/provider-connections` implements the additive shared Owner/provider slot
profile. Capability and writes are default-off behind
`HUB_PROVIDER_CONNECTION_SLOTS_ENABLED=1` plus existing Agent-owned/runtime gates
and Owner admission. This source/deployment does not enable it or migrate accounts.
Owner-authenticated state and original-operation reads remain available when off.
All routes require the exact contract header, closed transport/no query or
delegation headers; writes additionally require the original Idempotency-Key.

- `GET /capabilities`: exact profile/providers, enabled flag, automaticMigration=false.
- `GET /{vault}/{provider}`: current slot, exact retirement snapshots, legacy
  blockers and retained restoration selections. Resource/task names remain encrypted.
- `GET /{vault}/summary`: the closed read-only
  `folioview.provider-connection-summary.v1` display snapshot described below.
- `GET /{vault}/display`: the compatible full display envelope containing the
  current vault, summary and original capability projections in one read.
- `GET /{vault}/{provider}/operations/{operation}`: original immutable receipt.
- `POST /{vault}/{provider}/commands`: `{contractVersion, command}`; activate uses
  `{approval, review, credential}` and disconnect uses `{approval}`. `approval` is
  the distinct shared signed provider control; `credential` is the unchanged
  signed binding/90-day approval/optional encrypted activation packet. Both
  approvals bind the same operation. Persist this entire original body before send.

The existing Hub transaction reads the Owner connection index, complete current
provider inventory, current slot, native setup intent and candidate credential.
It atomically consumes setup, installs the candidate, advances the unique slot,
retires exact old actors, archives superseded bindings and records the original
receipt. Concurrent creation/replacement loses CAS or exact inventory comparison;
any verification/storage failure rolls back all writes. Same-physical-connection
renewal revokes the old generation through the current credential/slot fences;
retiring by physical connection alone must not revoke its replacement. Other
retired connections become revoked. Both current slot and original-operation
receipts survive future disconnect/replacement, including lost acknowledgements.
Signature-only JWS variants retain the same operation identity and return the
original receipt; changed review, activation ciphertext or signed input conflicts.

Review never copies old grants or creates ciphertext. Selected task versions,
execution epochs, authority fingerprints and resource IDs must still match live
Owner task state. Selections are a pending restoration plan only; fresh explicit
Owner grants/deliveries remain necessary. Unselected scopes gain nothing. Old
create-only identities without a credential lease are returned as `legacyBlockers`:
Owner must explicitly disconnect them through existing narrowing controls and
regrant on the reviewed route. They are not turned into synthetic leases or
silently ignored. Cross-vault active records block cutover; this profile cannot
implicitly rebind an Owner/provider slot to another vault. Unpaired native OAuth
bootstrap records have no identity/content authority and are not active actors.

Installed provider markers enforce the current slot on all persistent live
identity checks, including Begin, manifest/content access and final result write;
turning off the feature gate cannot remove this fence. Legacy credential and
create-only enrollment routes cannot install another identity once a slot exists.
Unmigrated connections retain their existing read path without extra slot reads.
Explicit native disconnect also denies through the existing parent-connection
check; a reviewed reconnect can replace its retained current snapshot. Historical
Owner report access, original actor identities and receipts remain unchanged.

The optional Owner source SDK is `agent-client/owner-connections.mjs`. Inject an
authenticated same-origin transport; it supplies contract/operation headers,
closed paths and one write attempt. Recover an uncertain response via the original
receipt or exact packet, never automatically sign/issue a new command. Existing
pinned native Agent client bundles and their physical actor/proof shapes are
unchanged; the server resolves the current logical slot without client claims.
No Web switch, production consent, schedule, live run or infrastructure provisioning
is performed by deploying these compatible producer APIs.

### Connection display snapshot

`GET /api/v3/provider-connections/{vault}/summary` returns exactly
`{contractVersion,profile,vaultId,connections,providers,credentials}`. `connections`
uses the unchanged native Owner connection projection (at most 32 records).
`providers` contains exactly `muse` and `chatgpt`, each with the unchanged provider
state DTO. `credentials` contains `{connectionId,state}` records, where `state`
is the unchanged Agent credential state DTO. It includes active connections in
this vault: every legacy candidate when there is no provider slot, or only the
slot's exact current connection/client when a slot exists. A disconnected slot
does not select another historical credential. Empty accounts receive empty
connections/credentials and absent slots; no synthetic identity is created.

The same authenticated Owner, contract header, closed GET transport and `no-store`
rules apply. It remains readable with write gates disabled. One transaction
checks the current vault and complete registry history once, batches the Owner
index/two slots, connections and relevant identities in at most three read phases,
and reuses the existing provider/credential validation. Legacy ambiguity,
cross-vault blockers, current status/expiry and retained selections are preserved.
Any missing, malformed or incomplete read fails the entire response. Conflict
retries read and verify a new snapshot. The existing response byte limit applies.
No task/content/policy scan, write or cross-request authority cache is introduced.
Consumers must still verify each selected signed credential against their pinned
vault; the display projection does not grant authority. Existing per-record reads
remain available for older clients and explicit credential operations.
Deploy this producer before switching a consumer to the summary route, and keep
a summary-capable Hub revision as that consumer's rollback floor.

### Full connection display envelope

`GET /api/v3/provider-connections/{vault}/display` returns exactly
`{contractVersion,profile,vaultId,mode,vaultResponse,summary,capabilities}` with
profile `folioview.provider-connection-display.v1`. `capabilities` contains exactly
`agents`, `account` and `credentials`, using the unchanged results of the three
existing Owner capability handlers and their original feature/Owner gates.

In `mode: "complete"`, `vaultResponse` is the original
`GET /api/v2/vaults/current` projection and `summary` is the unchanged connection
summary. One Owner request and transaction verify the current registry once.
Source fences join the connection batch; the ordinary active-archive path still
uses at most three read phases. Archive-deletion lifecycle checks remain in place.
The consumer must accept the full vault through its existing pinned Worker path
before verifying selected credentials and publishing the complete display.

The original combined response budget is unchanged. If the two individually
bounded DTOs do not fit together, `mode: "separate"` has both `vaultResponse` and
`summary` set to `null`; it is only an explicit instruction to use the existing
separate vault/capability/summary reads. It conveys no partial result or authority,
and the consumer must not treat that hint as a loaded connection. Invalid storage,
identity records or registry signatures still fail the request instead of producing
a hint. Signed credential artifacts retain the original consumer verification.

This endpoint uses the same closed, body-free Owner GET transport and `no-store`
policy, and stays readable when write gates are disabled. Original endpoints and
their wire shapes remain available. Deploy this producer before its consumer;
keep a display-capable Hub revision while that consumer is active.

## Task assignments and task history (additive, default off)

`HUB_TASK_CENTER_ENABLED=1` additionally requires provider slots, existing Agent
runtime gates and Owner admission. Deployment leaves it off and performs no
account migration. A task may have no executor, or one assignment per current
provider slot; the same slot can serve different tasks with different resources.
Root-approved ciphertext publications and resource consents remain separate from
assignment metadata. No task title, report text or private key is stored here.

Owner routes under `/api/v3/task-center` require the normal authenticated Owner,
exact contract header and closed transport. Commands also require the original
Idempotency-Key and the distinct signed `CenterOwnerControl` from the shared
`folioview.task-center.v1` foundation:

- `GET /capabilities` advertises the gate and only the implemented actions.
- `GET /{vault}/tasks/{task}` returns signed rules, assignment versions, independent
  publication heads and plan statements. It does not fetch report ciphertext.
- `GET /{vault}/tasks/{task}/operations/{operation}` returns the original receipt.
- `POST /{vault}/tasks/{task}/commands` accepts `{contractVersion, command}` for
  `set_rules`, `set_assignment`, or `remove_assignment`. Rules bind the exact
  current business task version/execution epoch; assignment controls additionally
  bind the current provider slot, credential generation and chosen publication
  fingerprint. Initial enrollment creates zero assignments and permanently marks
  the task; it archives the old publication head for that physical actor, without
  creating or restoring any grants. Rule changes require fresh assignment approval.
- `POST /{vault}/tasks/{task}/results/query` accepts
  `{contractVersion, request:{limit,cursor}}` (1..50). New assignment results are
  followed by the captured legacy persistent history, then old foreground results
  in a single pageable feed. Each query examines at most one persistent page,
  batches metadata reads and never loads ciphertext or Run registry histories.
  A sparse legacy page can be empty with a next cursor. Continue until it is null;
  `total:null` means unknown, never zero. Historical physical actors and unknown
  trigger provenance remain unchanged; current assignment removal does not hide them.
- `POST /{vault}/tasks/{task}/progress/query` accepts the stable `requestId` (base
  trigger) and selected `assignmentIds`. Its recoverable per-executor snapshot
  distinguishes waiting/running/result receipt and unconfirmed executors, including
  partial completion. Merely viewing/leaving progress never starts or cancels work.

Agent routes under the existing owner/vault/physical-connection prefix add
`task-center/context`, `task-center/prepare`, and `task-center/plans/report`.
They use a separate closed PoP request profile (`folioview.task-center.v1`,
`task_center_agent_request`) bound to exactly these paths, original body, audience,
current certified signing key and a maximum 120-second window. OAuth alone is
insufficient. The old request/manifest/receipt contracts remain unchanged.

Context returns signed Owner controls and current assignment/rule references.
Prepare accepts the exact `taskId`, `baseTriggerId`, `operationId`, `binding`, and
`taskPublicationFingerprint`; it returns an assignment/version/rule/lifecycle
namespaced trigger for the unchanged Begin request. The durable preparation key
excludes credential generation: replacement or rule edits cannot turn retrying an
old intent into another Run. Both providers may use the same base slot while
receiving separate Runs/results. Begin freezes an attribution sidecar; content
reads and final result writes recheck current task, assignment, provider slot,
credential, rules, sources and consent. Original receipts remain observations,
never commands that reinstall authority. Removing one assignment fences only its
future reads/writes. These fences survive disabling the rollout gate; authenticated
Owner history/receipts and signed assignment removal remain available when off.

Plan reports bind the exact assignment/rule/lifecycle versions and use independent
CAS/original-operation receipts. Nullable rules are manual-only and cannot report
an enabled empty native plan. Each executor starts `unconfirmed`; saving rules is
not scheduling. Publication-only legacy plan reports cannot confirm enrolled task
rules. Agent statements report `nativeScheduleAttested:false`. For a preparation
whose exact base trigger matches the authorized schedule and grace window, the
task history shows `triggerKind: "scheduled"` once that preparation has a
matching Run and saved result. The original Run binding and report receipt keep
their wire formats. Read the provider's native history for actual dispatch and
start times. A schedule-shaped identifier without a verified occurrence remains
unknown. Manual intent attribution continues to use the verified Owner intent.

### Task trash and permanent erasure

Signed `trash`, `restore` and `purge` commands use the Owner endpoint. Trash advances
the lifecycle epoch, hides the task and its results, and rejects stale writes. The
Owner can restore a task for 30 days. Restoring requires fresh assignment approval.
An Owner-confirmed purge or elapsed restore deadline makes the task eligible for
physical erasure. The shared signed-command contract governs immediate purge.

`POST /{vault}/trash/query` accepts `{contractVersion,cursor}`. Each page contains at
most one task with its original encrypted body until expiry. A cursor still advances
if the previous entry has since been erased. Authorized maintenance at
`POST /{vault}/tasks/{task}/maintenance` takes `{contractVersion}` and advances a
bounded transaction. The `complete` flag represents physical cleanup. Protected
references that cannot be attributed return `reviewRequired`.

The worker can run without an open browser. Set `AGENT_HUB_STORE_BACKEND=firestore`,
`FIREBASE_PROJECT_ID` and the named `FIRESTORE_DATABASE`. Run
`python -m app.task_retention_worker` for a count or add `--apply` to process
Owner-confirmed purges, expired trash, and producer-confirmed deleted sources.
Each transaction rechecks eligibility. An interrupted job resumes from database
progress. The worker removes the task body, versions, results, receipts, task grants
and proven copies, including foreground and persistent run inputs. A one-way key
rejects admission of the original signed task creation after erasure. Its empty
body retains no task details. Account erasure also removes this key. An ambiguous
legacy association remains under review. Source snapshots used by several tasks
follow the source's lifecycle. Independently authored reports follow the task's lifecycle.

When the producer marks a source incarnation deleted, Hub rejects new and replayed
source authority and name reads. The worker removes its encrypted display names,
historical rename operations, persistent source publications, foreground preparation and
run input ciphertexts. The source is removed from the vault's ten available slots.
A cumulative count preserves the original monotonic version without recording the removed
sources. An acknowledged source invalidation still fences the original incarnation until
account erasure. Deploy the User migration reader that supports optional `retiredSourceCount`
before enabling Hub source erasure or the new source writer. Old baselines omit this field
and retain their original signed bytes. During an outstanding authority migration the worker
defers deletion until the frozen baseline is released. Deploy this Hub terminal-fence receiver
before enabling the Portfolio sender. For transferred accounts, Portfolio confirms the mutation
at User, then delivers the same deletion to Hub. Missing intermediate local epochs are allowed
only on a terminal notification for a confirmed transfer. Hub returns the terminal ACK after erasing the matching ciphertext and source slot. Each delivery advances at most eight pages. A partial delivery leaves Portfolio pending and resumes on the next delivery or maintenance run. An exact retry after completion returns the original Hub ACK.
The current User source mutation API requires a transferred authority. A future User-only
enrollment needs an independently verified authority path before enabling this dual delivery.

For deletions recorded at User before dual delivery, supply one verified Firebase UID on
standard input to `python -m app.repair_retired_sources --project PROJECT --database agent-hub`.
Select the configured Hub project via `FIREBASE_PROJECT_ID` and `FIRESTORE_DATABASE=agent-hub`.
The restricted operator needs read access to `user-data` and write access only to `agent-hub`
for apply. It verifies the original Root-signed transfer, User's immutable receipt and the exact
deleted incarnation's current fence. By default it counts matched receipts. Add `--apply` to
retire verified copies and read their cleanup progress. Conflicting or unproven receipts require
review, including a resource ID now serving another incarnation. An absent source alone cannot
authorize deletion. Repeated execution is safe.

### Account erasure

Use the restricted operator `python -m app.erase_account --project PROJECT --database
agent-hub`. Supply the verified Firebase UID on standard input. The default command
counts matching documents. The operator emits aggregate counts and the time when an
active write hold may be released. Begin live erasure with `--hold-writes`, which verifies the
disabled identity and reads back the owner-scoped write hold. Stop and erase upstream writers
and outboxes while it is in force. The lock survives the drain deadline until the final
`--apply` verifies a clean inventory and releases it. `--apply` verifies the Firebase account is
disabled, freezes writes from Owner and Agent credentials for that account, and
checks every supported collection and document ownership before removal. Deploy
the writer guard to every Hub revision and worker before enabling this operator.
Sparse new documents have a separate ownership index. Known older keys are
reconstructed from their original, owner-bound relationships. An unrecognized
collection, nested descendant or row whose ownership cannot be established blocks
completion and requires review. Requests already in flight have a 65-minute drain
window. The operator removes its own temporary hold after that time and a fresh
empty inventory. Other accounts' ordinary scoped writes can continue.

The release process must also cover every other service database, controlled
backup, staging export and applicable log sink. The Hub command reports its
single database. A verified quarantined restoration can run the same scrub via
the repository recovery operator before any workload can read or write it.

### Manual request pickup (client 1.2.0)

`POST /{vault}/tasks/{task}/manual` accepts `{contractVersion,command}` with the
original Idempotency-Key and signed `CenterOwnerControl(action=manual_intent)`.
Selected assignments must be current; pickup expires in at most 600 seconds. A
queue contains at most sixteen active requests. The original operation returns
its original receipt, including after cancellation; it never starts another Run.

`GET /{vault}/tasks/{task}/manual` lists the retained bounded queue.
`GET /{vault}/tasks/{task}/manual/{intent}` recovers the original receipt and current
per-executor progress. `POST .../manual/{intent}/cancel` with `{contractVersion}`
uses authenticated Owner narrowing authority and can cancel only before pickup.
Cancellation survives a disabled issuance gate. Closing a page does not cancel.
Request expiry, changed authorization and execution failure remain distinct from
success; only a committed result sets `result_received`.

The PoP-only Agent route `task-center/manual/query` accepts `{taskId}` and exposes
up to four eligible request IDs for that current assignment. `task-center/prepare`
adds a closed manual variant with `manualIntentId` equal to `baseTriggerId`; its
original receipt includes the signed Owner control. Pickup is FIFO per executor,
independent across Agents. The final Begin transaction rechecks the signed intent,
expiry, cancellation, current assignment and deletion fence, then stores the
manual provenance sidecar with the immutable Run. Calendar/legacy preparations
retain their original wire shape and namespace. Manual work does not consume a
calendar occurrence or alter the next plan.

`dispatchSupported:false` and `continuation:open_agent` are deliberate: this is
an explicit handoff to the connected Agent, not a promise of automatic wakeup or
polling at the next native scheduled job. Native dispatch and schedule-source
attestation require separate real-host acceptance. Unverified calendar invocations
continue to be labeled `legacy_unknown`, regardless of report text. The shipped
calendar contract skips missing DST times and chooses the first repeated time.

### Recovering a never-submitted task-center request

`POST /api/v3/task-center/{vault}/tasks/{task}/operations/{operation}/cancel`
accepts the closed Owner body `{contractVersion, fingerprint}`. It atomically
returns `state: committed` with the original receipt, or records `state: cancelled`
with a null receipt. A cancellation tombstone fences a delayed original command or
manual intent in the same transaction as admission; it never undoes a committed
operation. Matching retries are stable, conflicting fingerprints fail, and the
narrowing endpoint stays available when widening feature gates are off. Clients
may clear their encrypted outbox only after validating this exact operation,
fingerprint and outcome, and must never manufacture a replacement request to
resolve an unknown result.

### Transaction-local read reuse

Firestore reads of the same full document or identical field projection reuse the
current transaction attempt's snapshot, including confirmed absence. Returned JSON
is detached from the bounded128-entry/8MiB read cache; incomplete, duplicate or
malformed batches are never partially admitted. Full and projected rows cannot
substitute for each other. Pending writes retain the original snapshot semantics.
Each conflict retry and subsequent request constructs a fresh adapter and rereads
current ownership, credential, task and revocation state. No authorization result
is cached across requests. Identical immutable public registry signature history
may be reused within the attempt (at most eight histories), while row, time,
source and lifecycle checks continue to run.

Provider management state prefetches the current vault, provider slot and owner
index together, then indexed connection rows, then only this provider's eligible
identity rows. An active vault with1/2/32 connections needs three BatchGet phases;
other-provider, revoked noncurrent and foreign-vault identities are not expanded.
The existing validators, blockers and retained selections still determine the
response. Missing/duplicate responses and retry-time changes fail closed. This
read-only snapshot view never enters cutover/disconnect command transactions.

### Isolated connector subscription trial

The optional interoperability check uses only `/mcp/v3?trial=resource-subscriptions` behind the signed brand ingress. It accepts a single short-lived random API key and exposes one synthetic signal. The key grants no OAuth, account, task, execution or report access. Configure its SHA-256 hex digest in `HUB_SUBSCRIPTION_TRIAL_SHA256` and UNIX timestamps in `HUB_SUBSCRIPTION_TRIAL_START`, `HUB_SUBSCRIPTION_TRIAL_SIGNAL`, and `HUB_SUBSCRIPTION_TRIAL_END`. The signal must fall inside a window of at most one hour. Configure the active window before starting a revision. Supply the raw key only in the test connector's native bearer/API-key field.

A 2025 client can explicitly subscribe to `foliocrew-test://subscription/signal` and open the GET event stream. The trial uses the single authenticated fixture principal across stateless HTTP requests. A fixed row in `hub_subscription_trials` lets an event stream on a different replica observe the subscription at signal time. Unsubscribing or DELETE on the exact trial URL removes that trial's synthetic row. A 2026 client can use `subscriptions/listen` with the same resource. Each participating replica publishes the same predetermined update at the configured instant. Resource content changes from `waiting` to `signal-1`. Each individual stream closes cleanly within 45 seconds of opening, before the 60-second Hub proxy timeout; a client waiting longer can reopen it. The credential and any remaining stream expire at the end of the window. At completion remove the synthetic subscription and the trial configuration from the service.

The trial log records fixed protocol method names, version choices, accepted subscriptions, sent signals and stream closures. Merely opening an event stream or discovering tools establishes no subscription. Setting `HUB_SUBSCRIPTION_TRIAL_OBSERVE_SHA256` to one test connection's digest also records that connection's authenticated ordinary MCP methods and handshake versions during the window. The observation does not alter its grants or capabilities. A host-originated read after delivery and a later signed task report are independently verifiable events.
