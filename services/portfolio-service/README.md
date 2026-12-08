# Encrypted Portfolio snapshots and source lifecycle

Portfolio stores immutable owner holdings snapshots as signed encrypted envelopes. It accepts no
CSV files, holdings plaintext, private keys or brokerage sessions. Local CSV parsing, decimal and
currency validation, previews, deduplication hints and encryption belong to the trusted Web client.
Accepting ciphertext does not mean the backend checked financial accuracy or the ciphertext AEAD tag.

`GET /health` remains independent of credentials, storage and other services. Private routes verify
the configured project's Firebase Google ID token with revocation checking and derive ownership
from its verified UID. All private successes and failures use `Cache-Control: no-store`.

## HTTP contract

Every private request requires `X-FolioView-Contract: folioview.agent-workspace.v2.0`. Only the exact
stable shared v2.0/P1 encrypted/control primitives are accepted; candidate versions, v1, aliases and plaintext fallback
are rejected. No query parameters or server-side financial searches are supported.

| Method / path                                                                  | Result                                                                                 |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `GET /api/v2/holdings/sources/{sourceId}`                                      | Own source/vault reference, epoch, latest version and public authority-replica version |
| `PUT /api/v2/holdings/sources/{sourceId}/snapshots/{snapshotId}`               | Verify and atomically save immutable ciphertext, operation/receipt and latest pointer  |
| `GET /api/v2/holdings/sources/{sourceId}/snapshots/{snapshotId}`               | Authorized retained ciphertext, original receipt and historical public key proofs      |
| `GET /api/v2/holdings/sources/{sourceId}/latest`                               | Latest authorized snapshot, or 404 if the source has no saved snapshot                 |
| `POST /api/v3/holdings/sources/{sourceId}/history/query`                       | Bounded descending page of public snapshot receipts (metadata only, no ciphertext)     |
| `POST /api/v3/holdings/sources/{sourceId}/notes/query`                         | Batch read owner-signed encrypted edit notes for bounded snapshot IDs                  |
| `PUT /api/v3/holdings/sources/{sourceId}/snapshots/{snapshotId}/note`          | Upsert or clear (`noteCarrier: null`) the encrypted edit note attached to one snapshot |
| `GET /api/v2/holdings/sources/{sourceId}/operations/{operationId}`             | Recover the original immutable receipt after current owner/vault authorization         |
| `POST /api/v2/holdings/sources/{sourceId}/mutations/{action}`                  | Owner-signed `fence`, `disconnect` or `delete`; persist a local pending fence          |
| `GET /api/v2/holdings/sources/{sourceId}/mutations/{operationId}`              | Recover one pending/completed source mutation without scanning history                 |
| `POST /api/v2/holdings/sources/{sourceId}/mutations/{operationId}/synchronize` | Explicitly deliver the stored mutation to the fixed Hub and reconcile its ACK          |

Writes also require `Content-Type: application/json`, exactly one `Idempotency-Key`, and one
`X-FolioView-Author-Key` selecting an allowed owner device signing key. The closed outer body has
exactly `contractVersion`, `expectedRevision` and `carrier`; `carrier` is the shared complete
`{contractVersion, signedObject}` DTO. The snapshot path identifies the opaque new object ID.

Authenticated owner, independently stored vault/authority/source reference and epoch, outer
expected revision, operation header, path and allowed writer/recipients must all match the signed
context. No incoming carrier claim is promoted into a trusted root, owner or recipient policy.

The raw request stream has a 576 KiB ceiling and a five-second body deadline. Excess bytes return
413; an incomplete slow body returns the formal 400 `malformed_request`. Carrier, complete response
and actual SDK Document encodings also have the shared independent budgets. All v2 failures use
the shared closed Error DTO `{contractVersion,error:{code,retryable,requestId}}`, including auth,
unknown SDK/dependency failures, CORS errors and missing routes. No input or SDK diagnostics are echoed.

Snapshot receipts are service-owned closed DTOs: `contractVersion`, `vaultId`, `resourceRef`,
`snapshotId`, `revision`, `sourceEpoch`, `stableOperationId`, `envelopeFingerprint`, `snapshotPath`
and `storedAt`. They are not Hub's result-specific ResultReceipt. They acknowledge saved ciphertext
and public bindings, not plaintext quality.

Retry an operation with the original signed carrier, snapshot path and expected revision. After
current authorization/signature checks, the original receipt returns even after a newer snapshot.
Changed ciphertext or bindings under the same operation conflict. A new operation with stale CAS
conflicts; snapshot IDs cannot be overwritten. Current source fences, revoked writers or changed
recipient authorization can reject a formerly valid retry. Fresh encryption of equivalent plaintext
is not an identical operation.

## Trusted public authority replica

Hub remains the authority for vaults, root pins and key directories. Portfolio exposes **no HTTP
root enrollment, registry upload, signing, decryption, agent content or brokerage endpoint**. No environment
switch or request field trusts caller-supplied keys. An empty deployment returns 503 for private
source operations until a trusted source projection exists.

`PortfolioService.install_authority` remains an internal test/adapter seam, not an admin API.
The explicit Hub synchronization adapter below obtains public root and source ownership from its
fixed authenticated Hub endpoint; no browser can install these values directly. It stores only public material: owner/source/vault bindings, pinned public root,
consecutive root-signed directory bundles, source epoch/active fence, and explicit owner device and
recovery key allowlists. Registry signatures, high-water/revocation continuity and update CAS are
verified. An existing source cannot change owner/root/vault/incarnation; epochs cannot decrease.
Agent recipients are not enabled by this owner-only ticket.

The retained public directory chain is bounded to 32 bundles. Physical storage retains the shared
768 KiB document limit; overflow fails closed instead of dropping revocation history. No private key is stored. Production
projection authorization/freshness/delivery belongs to Hub/trust work. Tests install synthetic
replicas directly through this internal interface.

Firestore readers also accept canonical UTF-8 JSON bytes in the same existing unindexed
`portfolio_authorities.registryHistory` field, restoring the original bounded array before normal
signature and fence verification. Readers additionally accept the shared versioned reference
representation in that same field: a table retains each complete signed certificate once and
each generation retains its original checkpoint, metadata and ordered certificate references.
Both individual and batch reads restore the original arrays before any authority check. The
complete physical JSON remains bounded to 768 KiB before expansion; the complete expanded
authority row is bounded to the existing 1 MiB read ceiling. Invalid references, unknown formats,
noncanonical bytes and oversized expansion fail closed without rewriting storage.

Writes now use that reference representation in the same field: canonical bytes in Firestore and
JSON in SQLite. Normal service writers still supply complete histories after the original authority
checks. The entire expanded authority row fits the existing 1 MiB read ceiling; both the complete
physical JSON and the actual SDK Document encoding must fit the unchanged 768 KiB storage limit
before committing. Other collections retain their existing write limits.

This writer rollout requires the compatible readers from PR300 to serve all traffic and the prior
revision's maximum request duration to elapse first. Preserve that reader release as the rollback
floor. Reads never migrate data; only an ordinary committing service operation changes its stored
representation atomically. No history, revoked certificate or original signature bytes are removed;
public APIs retain the original arrays and their existing response budgets. The separate Hub writer
rollout must follow this Portfolio release so newly approved devices can synchronize their complete
public authority without hitting the old expanded storage limit.

Every committing transaction re-reads current authority, operation, snapshot and latest before
staging writes. Firestore conflict retries re-run authorization and verification against changed
authority. SQLite uses real immediate transactions. No fingerprint cache bypasses a lock/revocation.
Historical reads authorize the current owner and unlocked vault and return retained public proofs: a writer's
later revocation does not erase the owner's ciphertext. Clients still verify their independent root
pins/checkpoint history and retained author proofs before decrypting.

## Source lifecycle and retained history

Source mutation bodies contain exactly `contractVersion`, `expectedVersion` (the current authority
replica version), `expectedSourceEpoch` and `command` (a flattened shared `ControlCommandPayload`
JWS). The existing contract, idempotency and author-key headers are required. The route selects
`resource_fence_request`, `source_disconnect` or `source_delete`; fence parameters contain exactly
the current `resourceRef`, while disconnect/delete parameters are empty. Owner, vault, current
certified control writer, registry checkpoint, source incarnation, expected version/epoch and
stable operation ID must match independent current state. No extra scope, credential or ACK field
is accepted. Mutation requests have a 65 KiB body ceiling and five-second receive deadline.

A single transaction records `revoking`, advances `sourceEpoch` by one and stores the exact public
operation fingerprint and pending receipt. Future source writes and active projections stop before
a remote request is attempted. Exact retries recheck current authority/keys and return the stored
receipt; current key revocation or a vault lock can reject an old retry. A different command under
the same ID conflicts. `202` means the mutation receipt was accepted; callers must inspect its
`state`, and must not interpret it as completed cross-service revocation.

The owner can explicitly resume one stored operation with
`POST /api/v2/holdings/sources/{sourceId}/mutations/{operationId}/synchronize`, the contract header,
`Content-Type: application/json`, and exactly `{"contractVersion":"folioview.agent-workspace.v2.0"}`.
The route requires the existing Google/Firebase owner verification. It accepts no browser-supplied
ACK, destination, owner, resource, epoch or control override. It does not create or resign a mutation.
GETs and the initial mutation request do not initiate remote delivery.

The server derives the exact Hub `source-fences` request from the durable signed mutation. It reuses
the explicit HTTPS `PORTFOLIO_HUB_AUTHORITY_ORIGIN` and obtains an audience-specific token from its
runtime identity. Hub must independently trust the Portfolio workload for its narrow callback;
enabling OAuth or the encrypted adapter is not required. No new identity, key, IAM grant or arbitrary
upstream is installed by this implementation. Missing configuration remains a closed `503`.

Delivery uses one metadata identity GET and one Hub POST, no SDK retries, redirects or ambient proxies,
a four-second per-call timeout, a cancellable twelve-second network deadline, and an 8 KiB
uncompressed ACK ceiling. The network runs on the server event loop; timeout cancellation closes the
request stream without waiting for an SDK retry worker. Contract, operation, exact
resource/incarnation, integer epoch and UTC timestamp must match the closed Hub ACK shape. Upstream
diagnostics are never forwarded. Only then does `PortfolioService.finish_fence` recheck current
owner/vault authority and compare the original stored mutation in a new transaction. Network I/O
never runs within a transaction or its retries.

Failures, mismatches, restart, a lost Hub response or a failed local commit retain pending state.
The next explicit synchronization sends the same immutable operation to obtain Hub's idempotent ACK.
Completed fences and disconnections return their original local receipt without token/network access, and
replaying an older acknowledged operation never clears a newer pending operation. The automated
tests use synthetic identities/transports; real workload/owner acceptance is tracked separately.
Web forwarding and lifecycle controls remain independently scoped Web work.

A completed ordinary fence permits new writes at the new source epoch. Disconnect retains owner
history while denying future source use; it cannot reconnect through authority installation. The
owner can subsequently request deletion. A signed deletion immediately hides snapshots and
receipts. After the remote authority acknowledges it, Portfolio physically deletes the source's
encrypted snapshots, upload operations, entries in the vault-wide upload cancellation ledger,
past source mutations, latest pointer, authority replica and lifecycle row. Unrelated owners
and sources keep their records. Each batch rechecks the terminal deletion, and the last batch
removes the temporary acknowledgement and resume state atomically. A synchronization request
returns an acknowledged deletion only after the batches finish.

For a source transferred to User, Portfolio keeps its signed deletion in the existing mutation
record until both User and the former Hub have acknowledged the exact source and epoch. A lost
Hub response leaves the record available for retry across process restarts. Deploy Hub support
for terminal transferred-source cleanup before this consumer. The existing User writer admits
only transferred owners. The operator repair uses the same configured Hub workload identity.

An interrupted purge can resume through the same synchronization POST. While cleanup is pending,
the mutation GET reports pending even if the remote authority has already acknowledged it.
After full removal the mutation GET and synchronization POST return `404 not_found`.
Following a lost final response, clients check that the authoritative vault listing succeeded
and the original source is absent. The service retains no per-source deletion receipt for this
purpose. Missing local authority on other read routes still uses the existing uninitialized-replica
response. A database-wide generation counter prevents an authority request started before removal
from writing back its stale response. The counter contains no owner or source information.

**Release order.** Deploy authority producers that omit deleted sources and deny new authority
reads for them, then deploy clients that reconcile an absent source. Drain older Portfolio writers
before running legacy cleanup. Once records have been removed, a release that still allows
deleted sources to synchronize is not a safe rollback target.

**Previously deleted sources.** From the service directory with the common package on
`PYTHONPATH`, run `python -m app.erase_deleted_sources --project PROJECT --database portfolio`
to count acknowledged deletions left by older versions. With `--apply` the command resumes only
stored terminal deletions and checks the remaining count. Each batch verifies the exact owner,
source, terminal operation and acknowledged epoch. Operators can retry following interruption.

**Verified account erasure.** Supply exactly one verified Firebase UID on standard input to
`python -m app.erase_account --project PROJECT --database portfolio` for a count. Freeze that
identity, revoke execution and drain pending writers before applying. With `--apply` the command
checks the account is disabled in the selected Firebase project, removes owner-scoped documents
from all seven Portfolio data collections, and independently reads each collection again.
Documents for sources missing from the current catalogue are included. Both operator tools
return JSON containing the scope and remaining count and accept `--sqlite PATH` to target an
existing offline local database. Firebase identity deletion, other services, processor-held
copies, Firestore history windows and exports have separate erasure and verification steps.
For a restore rehearsal, read-only account inventory also accepts an isolated named database
matching `portfolio-restore-<suffix>`. A loopback Firestore emulator is supported for this
read-only check with a `demo-` project.

Source permission epochs are separate from registry key epochs and the vault `active` lock. A source
fence/disconnect does not remove the owner's access to retained history in an unlocked vault. Reads
still check immutable owner, root, vault, resource/incarnation, snapshot, revision, original source
epoch, operation and fingerprint bindings. The current vault lock still denies history, receipts
and mutations. Current writes require current registry/key epoch and source epoch; already copied
ciphertext/plaintext or private keys cannot be recalled.

Each source retains at most 128 mutation receipts, with two slots reserved for disconnect followed
by deletion after ordinary fences reach their 126-operation limit. At the ordinary limit, new
fences return `409 version_conflict`; existing receipts remain recoverable and terminal actions
remain available. This is a bounded initial retention policy, not automatic background compaction.
Mutation operations use three point reads and three atomic writes, with existing SDK RPC deadlines
and at most three transaction attempts. There is no list scan, worker, response-after-background
thread, broker refresh, lease renewal or Cloud Tasks job. Refresh remains a newly encrypted client
snapshot upload with revision CAS; real broker acquisition and refresh leases are not implemented.

## Read performance

[Snapshot/receipt batch reads and transaction-local reuse](docs/read-performance.md)
also covers the bounded owner read view that combines matching metadata and snapshot
reads while retaining the original recovery and synchronization fallback.
explain the current read budgets and freshness boundaries.

## Internal source metadata producer

The existing bounded reads prefetch authority, head and lifecycle for up to ten sources in one
transaction (one SDK batch, at most thirty documents). Metadata reads may reuse a private,
fully verified public registry history across requests in the same worker process. `get_service()` still creates a fresh service for
every HTTP request; only public proofs have process lifetime, not services, stores or rows. The key
contains the exact Root JWK bytes, owner, vault, root ID and complete canonical history digest.
Only the original full consecutive-history verifier can publish a proof; a changed history or
Root takes that original verifier. Each miss uses its own bounded `RegistryCertificateMemo`.

The proof contains only facts established by that exact signed directory, including its signed
active/revoked sets and epochs. Every read still fetches fresh complete rows and checks storage
budgets, Root/schema/binding, current source fields, strict time, final checkpoint time, head and
lifecycle. Transaction retries repeat those reads and checks. No source row, Authority object,
current permission, DTO or database result is retained. Metadata does not newly require an old
writer's key to remain unexpired; writes still perform their original live key checks.

A sealed, single-use metadata input factory performs the original independent row copy before
keying or verification. It exposes no raw-row getter; after verification it consumes the input
before an Authority document can become visible. Per-attempt proof state also has an empty-only
factory, with no caller-provided registry entries. Complete history keys are computed once.

The memo keeps at most eight entries and 4 MiB of logical proof weight, not a claim that Python
RAM equals the logical size. Capacity eviction causes normal verification. Exact static proofs
need no elapsed-time TTL: fresh current time/checkpoint checks still run for every HTTP request
and retry. Returned registry wrappers are detached from retained proof state.
All installation, synchronization, write, snapshot and receipt paths retain their original
verification and do not use this metadata memo. Response DTOs and failure semantics are unchanged.
First reads and misses still count toward latency acceptance; local timing is not an end-to-end
or production latency guarantee.

The `uvicorn.error.portfolio_metadata` logger records closed counts and stage durations for
storage, authority verification, head/lifecycle validation and total transaction time. It emits
no owner, source, vault, credential or ciphertext. Local synthetic timing is not a production
latency guarantee; deployed stage metrics can be reviewed in a separately authorized window.

`POST /internal/v2/resources/projections/read` and `POST /internal/v2/resources/states/read` accept
exactly `{contractVersion, refs}`, with one to ten distinct Portfolio holdings resource references.
Requests require both the pinned Google workload token and short-lived Hub `browser_catalog`
delegation for `holdings`, plus the exact contract header and JSON media type. An `agent_run`
delegation is refused by these discovery routes. The verified signed owner UID alone selects the
data partition; no UID is accepted in a request. References/incarnations must match current stored
authority. Unknown queries, duplicate references/headers, oversized bodies and dependency errors
use the same closed v2 error format and `no-store` headers. The receive budget is 128 KiB/five seconds.

These responses are **Portfolio metadata extensions**, not the frozen shared
`ResourceCatalogueItem`, a ciphertext projection, an agent decryption grant, or an immutable Run
input manifest. Both return `{contractVersion,items}`. Each item contains exactly `ref`, `revision`
(the retained latest revision), `sourceEpoch` and `state`. Active projections additionally return
`snapshotId`; states additionally return `observedAt`. No carrier, author proofs, key packet,
recipient list, credential or content is returned. Metadata uses one consistent bounded
multi-source transaction; this does not authorize ciphertext delivery. A future Hub
must still enforce current Run/grant/source fences and exact delivery bindings.

Projection reads require an active source and a latest snapshot explicitly bound to its current
epoch. An acknowledged fence leaves old owner history readable, but active projection returns
`503 source_unavailable` until a fresh current-epoch client upload exists. Owner metadata separates
`snapshotSourceEpoch` from current `sourceEpoch`. Old four-field latest-head records remain readable;
their unknown snapshot epoch cannot be promoted into an eligible projection. States can report
`revoking`, `disconnected` and `deleted` for future fencing coordination, without granting content
access. New sources without a snapshot return a null pointer, not synthetic holdings.

`POST /internal/v2/resources/discovery/read` accepts the same bounded request and credentials.
It returns exactly `{contractVersion,profile,states,projections}`, with profile
`folioview.portfolio-discovery.v1`. `states` and `projections` each use the corresponding original
`{contractVersion,items}` metadata view above. Both views derive from one `metadata_many`
transaction, preserving request order. States contains every requested reference; projections
contains only active sources with either no snapshot or a current-epoch snapshot. An active source
whose historical snapshot is ineligible has **no projection item**, distinct from an eligible
empty source's projection with `snapshotId:null`. Consumers must treat that missing projection as
unavailable and must retain their current Root/fence checks. Missing authority, corrupt storage or
an incarnation mismatch fails the entire request; no successful partial envelope is returned.
The route performs no writes or ciphertext reads. Original separate routes and their errors remain
available, allowing producer deployment before a consumer adopts the combined read.

Trust requires explicit `PORTFOLIO_SERVICE_AUDIENCE`, matching versioned
`PORTFOLIO_DELEGATION_AUDIENCE`, `PORTFOLIO_DELEGATION_ISSUER` and
`PORTFOLIO_TRUSTED_HUB_CALLERS` (a bounded JSON subject-to-service-email map). Empty/malformed
configuration fails closed with 503 before lookup or key fetch. This PR configures no deployed
trust or IAM and never installs authority from a metadata request.

## Storage and configuration

Local development defaults to SQLite at `/tmp/folioview/portfolio.sqlite3`, overridable through
`PORTFOLIO_DB_PATH`; the directory/file are private. No env file is automatically loaded. Real
private sign-in needs explicit `FIREBASE_PROJECT_ID` and local ADC, while health needs neither.
Tests override authentication and use synthetic keys.

Cloud Run requires `PORTFOLIO_STORE_BACKEND=firestore`, explicit `FIREBASE_PROJECT_ID` and a named
`FIRESTORE_DATABASE`. Default-database use, SQLite fallback and Firestore emulator are rejected in
cloud mode. Attached runtime identity is used, without downloading a service-account key.

Collections: `portfolio_authorities`, `portfolio_heads`, `portfolio_snapshots`, `portfolio_operations`,
`portfolio_source_states`, `portfolio_source_mutations`.
Hashed owner/source/object partitions are used. Snapshot, operation/receipt and latest pointer commit
atomically. The carrier is one opaque `carrierJson` string, rather than a deeply indexed plaintext
holdings map. Every complete write is checked against actual SDK Document bytes including its full
resource name and field encoding, as well as application JSON bytes.

Before private content is enabled, the target infrastructure work must exempt opaque carrier/public
proof fields from indexing and configure only required metadata indexes/retention. This source PR
creates no indexes, TTL, databases, IAM, secrets or other cloud resources.

## Delivery and enablement

The source registry permits `existing` service image releases through the shared release helper.
`_DEPLOY_SERVICE` defaults to `false`; actual deployment requires a separately reviewed
administrator trigger opt-in and exact existing-service/runtime permissions. The deploy step pins
the official Cloud SDK image by digest and invokes its bundled Python interpreter at
`/usr/lib/google-cloud-sdk/platform/bundledpythonunix/bin/python3`, because this image does not
provide `python3` on `PATH`. Source, image, identity, ordering and traffic checks remain enforced
by the unchanged `infra/gcp/deploy_existing_service.py` guard.

Production also needs the planned authenticated Hub public projection/trust wiring, minimum Firebase
user lookup permission for revocation checks, reviewed index policy, and an approved invocation path
for browser Firebase tokens. A Firebase user token is not a Cloud Run IAM identity token; existing
private invocation must not change implicitly. These gates belong to existing Hub/INF-008/INF-009/
Web work, not a new generic validation prerequisite. Key management and CSV UX remain WEB-010/WEB-004.
No live Wealthsimple compatibility, broker authorization or successful client import is implied.

## Verification

From the repository root with existing development dependencies:

```bash
services/market-data-service/.venv/bin/python scripts/test_services.py --service portfolio-service
```

Tests use fresh synthetic root/device/recovery keys and real JOSE, durable SQLite restart/concurrency/
rollback, and the real Firestore SDK against an in-memory RPC boundary. They cover owner separation,
immutable versions, CAS, exact retries/original receipts, changed-ciphertext conflicts, current
fences/revocations, registry rollback, SDK retry reauthorization, raw and protobuf budgets, slow
uploads, durable source mutations, exact ACK adapter matching, old-epoch projection refusal,
dual signed metadata credentials, formal private errors and dependency-independent health. No live account/cloud data is used.

## Explicit Hub authority synchronization

`POST /api/v2/holdings/sources/{sourceId}/authority-sync` accepts only
`{contractVersion: "folioview.agent-workspace.v2.0"}` with the version header and exactly one
`X-FolioView-Authority-Delegation`. The current Firebase owner is verified first. The browser obtains
the narrow, 60-second owner catalogue delegation from Hub; it supplies no root, public key policy,
owner override, broker session or content key.

Set `PORTFOLIO_HUB_AUTHORITY_ORIGIN` to the explicit HTTPS Hub origin. Unconfigured remains 503.
Portfolio contacts only `/internal/v2/portfolio-authorities/read` on that origin with its runtime
Google workload token plus the Hub delegation. Hub verifies both credentials and derives the
owner from the signed delegation. Portfolio separately binds the returned owner hash and source,
then verifies the complete pinned-root public directory and owner writer/recipient roles.

Transport does not use ambient proxies, redirects or compressed responses. It limits the response
to the shared 1 MiB read ceiling, uses four-second I/O timeouts and checks a 12-second total
deadline (an already pending I/O can take up to its four-second bound). No response-body diagnostics,
tokens or keys are logged or returned.

Replication transactionally preserves the current root, vault, resource incarnation, source epoch
and signed history prefix. A locked replica cannot be unlocked by this read operation; a pending
or terminal local source is not reactivated. Identical projections are no-ops. Hub's projection
version is distinct from Portfolio's local CAS/lifecycle version. Ciphertext and receipts are not
rewritten. Hub's initial CSV sources stay at epoch 1; a later local source fence must be reconciled
by the separate source-fence protocol, never reset by synchronization.

Both authority installation adapters verify the complete public directory and active
writer/recipient selection at one fresh time inside each database transaction attempt.
Retries and local lock waits cannot carry an earlier key-validity decision into a new
replica commit or an identical-projection no-op. An initially expired projection is
refused in the first read-only attempt with the same error and no stored writes.
Inactive replicas retain their existing revoked-key fencing semantics; encrypted snapshot
writes and original receipt reads retain their separate authorization rules.

This is public authority replication for an owner upload, not agent content access or a root
enrollment shortcut. It creates no cloud resources, IAM grants or database migration, does not
activate the normal Portfolio release pipeline, and does not enable brokerage login or Hub ACKs.

## Root-authorized upload cancellation

An absent upload receipt leaves an uncertain result. The owner can now permanently deny exactly
one original upload using a root-signed command, including after device signing certificates expire:

| Route                                                                              | Result                                             |
| ---------------------------------------------------------------------------------- | -------------------------------------------------- |
| `POST /api/v2/holdings/sources/{sourceId}/operation-cancellations`                 | Decide `saved` or `cancelled` atomically; HTTP 200 |
| `GET /api/v2/holdings/sources/{sourceId}/operation-cancellations/{cancellationId}` | Recover the original immutable decision; HTTP 200  |

These routes retain Firebase owner authentication and the deployment's separate Cloud Run caller
identity. `X-Serverless-Authorization` remains the Cloud Run identity header; it grants no owner or
root signing authority. POST requires exactly one `Idempotency-Key` equal to `cancellationId`,
`Content-Type: application/json`, and an 8192-byte closed body `{contractVersion,command}`. Only
`X-FolioView-Contract` is accepted among FolioView selector headers; device author, delegation and
caller selectors are rejected. GET accepts no write headers or body. Neither route accepts queries.

The service-local profile is `folioview.holdings-upload-cancellation.v1`. The ES256
`fv-control+jws` command is verified with the root already pinned in the trusted source authority;
request fields never install or replace a root. Its exact payload is:

```text
{artifactType:"holdings_upload_cancellation_intent",contractVersion,profile,
 ownerSubject,vaultId,rootKeyId,rootEpoch:1,cancellationId,
 target:{resourceRef,sourceEpoch,snapshotId,operationId,expectedRevision,
         authorKeyId,envelopeFingerprint,packetDigest}}
```

`packetDigest` is the client's SHA-256 of the canonical complete original `PendingSnapshot`;
it is signed and echoed without the server reconstructing or guessing the local packet. The
complete resource reference must match the trusted source incarnation, and the original source
epoch cannot exceed its current epoch. The command has no TTL or registry/device binding: it
permanently denies only its named operation under this owner/vault/root generation. A future
root reset must change the root key or epoch. Cancellation remains available to the root for
disconnected sources. Beginning source deletion blocks new cancellations for that source.

The response is exactly `{contractVersion,profile,command,receipt}`, where receipt is
`{cancellationId,ownerSubject,vaultId,rootKeyId,rootEpoch,target,commandFingerprint,outcome,acceptedAt}`.
`acceptedAt` is integer Unix seconds. Same signing-input retries return the first complete response,
including its original signature bytes. Changed payload under the same cancellation ID conflicts. A new cancellation ID for the exact same
complete target (including `packetDigest`) can record another immutable cancelled decision within
the quota; it keeps the first global fence unchanged and must join back to that original decision.

The operation's original vault-wide namespace intentionally omits source and snapshot IDs. A
cancelled decision atomically places a tombstone in that same `portfolio_operations` document and
stores the signed command/response in a `portfolio_upload_cancellations` ledger. Every vault ledger
holds at most 32 cancellation IDs and retains records until source or account erasure. Original retries still succeed at the
limit; new decisions fail closed. This shared document also makes an older in-flight writer retry
and reject after a transaction conflict. New commits return 409 for a verified tombstone; ordinary
upload receipt reads return 404. Each original upload commit and receipt read checks the bounded vault ledger, even when its
operation document is absent or has a legacy shape. Missing/corrupt saved, ledger or fence
associations return 503, so losing a fence cannot revive a cancelled upload.

If the original immutable upload won first, cancellation records `saved` and leaves it intact.
Consumers must still verify the original upload proof when completing an upload retry.
Permanent source deletion removes its cancellation receipts and upload proofs.
The service-local contract adds no shared schema snapshot or generic root signing endpoint.
