# User service

User owns verified identity, stock watchlists, manual YouTube channel follows, currency follow preferences, workspace invitations/access requests, and private resource authority/recovery evidence. Channel follows use the existing User runtime/database and have
no video discovery, subtitles, YouTube OAuth, network fetch, or model inference.

## Manual channel follows

Both endpoints require a Firebase Google ID token. Ownership comes only from its
verified UID; callers cannot select another owner. All `/api/` responses,
including authentication, validation, and storage failures, use `Cache-Control:
no-store`. Existing watchlist routes and responses remain compatible.

- `GET /api/v1/channel-follows` returns `{revision, items, limit: 50}`. An absent
  list returns revision `0` and empty items, with no initialization/write.
- `PUT /api/v1/channel-follows` replaces the whole list using
  `{expectedRevision, items: [{name, handleOrUrl, note}]}`. Revision mismatches
  return `409 version_conflict`. The request body is bounded to 128 KiB before
  JSON parsing and a five-second total read deadline; duplicate JSON keys, extra owner/ID fields, and more than 50
  channels are rejected.

Names are 1–120 characters and notes 0–1000 characters. Locators accept only ASCII
`@handle` or `https://[www.]youtube.com/@handle`, with 1–64 ASCII handle
characters from letters, digits, `_`, `.`, and `-`. Responses normalize locators
to `https://www.youtube.com/@<lowercase-handle>`. This validates syntax, not the
existence or ownership of a YouTube channel. Every entry is marked
`verification: "user_provided"`.

Equivalent locator spellings or input reordering do not change revision or write
storage. Editing name/note retains `followId` and `addedAt`; deleting and later
readding a channel allocates new identity/time. Responses sort by `addedAt`, then
`followId`. A stale revision is rejected even when submitted content is equal.

New route errors use `{error: {code, message, requestId, retryable}}`, with bounded
fixed diagnostics. Existing routes retain their established error format.

## Storage and configuration

Cloud Run uses `USER_STORE_BACKEND=firestore`, `FIREBASE_PROJECT_ID` (or
`GOOGLE_CLOUD_PROJECT`) and `FIRESTORE_DATABASE`. No service-account key is needed.
Cloud Run refuses SQLite or Auth/Firestore emulator configuration. Client objects
may be reused, but user responses are never cached.

For isolated invitation testing, set `FOLIOCREW_INVITATION_STAGING_ORIGIN` to
`https://<FIREBASE_PROJECT_ID>.web.app`. The service labels these messages as staging and
validates the exact Firebase Hosting origin before sending. Omit this setting in production.

Local development can use `USER_STORE_BACKEND=sqlite`. Optional
`CHANNEL_FOLLOWS_DB_PATH` overrides the local path; otherwise the service reuses
`WATCHLIST_DB_PATH` with separate tables. See [.env.example](.env.example). The
application does not automatically load env files.

`user_channel_follows` stores the one mutable list. A separate
`user_resource_versions` record stores its resource reference/incarnation,
revision, source epoch, internal content digest and update time. Both records
commit in one transaction in SQLite and Firestore. No-op mutations write
neither. Reads use a consistent view and reject missing/corrupt/mismatched pairs
rather than repairing or overwriting them. The digest is an internal consistency
guard, not a public projection or confidentiality guarantee.

These user-maintained lists remain in User's existing plaintext domain. This
change does not claim encrypted holdings or agent-readable list content,
and it does not introduce a second editable list in Hub. The resource interfaces
below supply version and authorization metadata only.

When `USER_LIST_WRITES_PAUSED=true`, the service temporarily pauses mutations to
watchlists, currency follows, channel follows and new resource initializations (for example
during maintenance or database cutover windows). Current reads and valid committed
initialization receipts remain available while the pause is active.

## Deployment instance

Production project, regional image repository, runtime identity, inventoried service UID and
Web/Market origins are supplied through one reviewed private deployment projection. See the
[User infrastructure configuration](../../infra/gcp/terraform/envs/prod/user/README.md) for candidate
compilation and complete no-change plan requirements. The local `.env.example` leaves the Firebase
project empty; choose your own project explicitly to enable sign-in. This does not relax token
verification, change the default database or enable Hub trust.

The User deployment step in `infra/gcp/cloudbuild.user.yaml` pins the official Google Cloud CLI
image to `sha256:8a50079dfc4b164aa5e83926bef5f9b305b93e80f82d40fabd836da4830dd08e` and explicitly
runs `/usr/lib/google-cloud-sdk/platform/bundledpythonunix/bin/python3`. This removes dependence
on a system `python3` executable in the moving `slim` image. Existing release arguments, including
`_DEPLOY_SERVICE`, and the existing source, ordering, conditional-update and readiness guards
retain their behavior. Runtime identity, IAM, service settings and trigger configuration are unchanged.

## Verification

Run the service suite in a development environment with its dependencies and the
shared package available:

```sh
PYTHONPATH=services/common:services/user-service python -m unittest discover -s services/user-service/tests -v
```

Tests use synthetic identities and temporary local storage or mocked Firestore;
no real account, YouTube request, or cloud resource is used. Coverage includes
owner isolation, exact retries/no-ops, competing revisions, atomic rollback,
corruption/missing metadata, locator limits, body budgets and private errors.

## Resource versions and initialization

Watchlist writes now maintain a separate `user_resource_versions` record in the
same transaction as actual list changes. `GET /api/v1/watchlist` and
`PUT` or `DELETE /api/v1/watchlist/{symbol}` return `{items, limit: 50}` by default.
Add `?includeRevision=true` to any of these routes to receive `revision` from the
same snapshot as `items`. A mutation returns the revision committed by that
operation, even if another operation commits before the response reaches the
caller. A versioned read validates the stored list against its metadata.

`revision: null` identifies an uninitialized list, including a legacy list with
items. An explicitly initialized empty list starts at revision 0. Duplicate
adds, missing deletes and GET requests do not initialize or advance versions.
A real mutation of an unversioned list establishes revision 1 for the new
content. Consumers can match a versioned list with the current resource version
before using it as task input.

`POST /api/v1/resource-initializations` accepts `{kind, operationKey}` for
`watchlist` or `channel_follows`, authenticated with the owner's Firebase token.
It preserves existing items and added times, creates a stable source reference
and incarnation, and starts at revision 1 for nonempty or 0 for empty lists. An
already initialized source never resets its identity, revision or source epoch.
Inconsistent metadata/content cannot be repaired by calling initialization.

Initialization operations are namespaced by owner and kind, with at most 32
receipts in one aggregate record. Retrying an existing operation returns its
original metadata result, after current content integrity and source epoch are
checked, even when the budget is full. A new key at capacity returns a fixed 409
with no writes; callers must reuse an existing operation key. No receipt query,
per-operation document growth, TTL or additional cloud resource is introduced.

For local development, list APIs and resource APIs must share one SQLite file.
`CHANNEL_FOLLOWS_DB_PATH`, when set, must match `WATCHLIST_DB_PATH`; resource APIs
fail closed on split files instead of creating a second mutable copy. Cloud Run
continues using the existing configured User database and runtime identity.

## Consistent read performance

[Source batching and retry boundaries](docs/read-batches.md) describe the one-batch
content/version reads; existing response, ownership and write semantics are unchanged.

## Internal v2 metadata only

The following interfaces are separate from frozen v1 plaintext projections:

- `GET /internal/v2/resources/catalogue` lists only signed-authorized source
  kinds; optional `?kind=watchlist` or `?kind=channel_follows` narrows that set.
- `POST /internal/v2/resources/projections/read` takes
  `{contractVersion, refs}` and returns source reference/state/revision/epoch
  metadata. There are at most two refs, one per source kind.
- `POST /internal/v2/resources/states/read` uses the same request shape and reads
  current source revision/epoch on every request.

All require `X-FolioView-Contract: folioview.agent-workspace.v2.0` and both a signed
Google workload token in `Authorization: Bearer ...` and a Hub-issued signed
`X-FolioView-Delegation` token. The delegated purpose must be `browser_catalog`
with `resources:catalog` and the selected kinds. Owner partition comes only from
the signed delegation; unknown/foreign refs and stale incarnations share the
same 404. These endpoints reject `agent_run`, Firebase user tokens, arbitrary
owner selectors, unknown query fields and v1 contracts; no plaintext fallback is
implemented. They return no list items, titles, ticker symbols, counts or
low-entropy content digests. Trusted clients still read their own User lists to
form encrypted Run evidence.

Production trust is disabled unless every explicit setting is valid:

| Setting                    | Purpose                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `USER_SERVICE_AUDIENCE`    | This service's trusted Google workload-token audience                                           |
| `USER_DELEGATION_AUDIENCE` | Exactly that audience plus `/internal/v2`                                                       |
| `USER_DELEGATION_ISSUER`   | Trusted Hub HTTPS origin; its fixed `/.well-known/jwks.json` supplies public verification keys  |
| `USER_TRUSTED_HUB_CALLERS` | JSON mapping of pinned numeric service-account IDs to their exact emails, maximum eight callers |

Missing/invalid configuration returns a fixed 503; health and existing private
list routes remain available. Public keys may be cached by the shared verifier,
but source state and authorization results are not cached. Service startup runs non-fatal
warmup hooks for Firebase, Firestore store, and caller/delegation verifiers, while
`app/account_erasure.py` and `app/invitation_erasure.py` implement verified account removal.

V2 failures use the shared closed `{contractVersion, error: {code, retryable,
requestId}}` contract with no diagnostic message. Raw writes are limited to
128 KiB and a five-second total read deadline. Malformed/slow v2 requests map to
`400 malformed_request`; auth failures use the shared codes. Unknown v2 paths,
method errors and CORS denials receive the same closed framing and `no-store`.
Legacy User routes retain their existing success/error shapes.

## Currency follows

[FX follow preferences](docs/fx-follows.md) adds ordered manual currency pairs and persistent
suppression of the current default pair. It shares the existing store with a distinct Owner key,
leaves stock/channel lists and resource metadata unchanged, and performs no rate fetch or
cross-service write. The ordered Web consumer composes the default pair at read time.

## Workspace invitations and access requests

When `FOLIOCREW_INVITATIONS_ENABLED=1`, admin-authenticated endpoints under
`/api/v1/workspace-invitations` manage invitations (`capability`, list/create, `retry`, `revoke`,
delete) and review access requests (`requests`, `approve`, `dismiss`, delete), while
`/api/v1/workspace-invitations/workspace-access` reports restriction/admission status to the signed-in caller (`FOLIOCREW_INVITATION_ADMIN_UID`, `FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED`, optional `FOLIOCREW_INVITATION_STAGING_ORIGIN`).

Internal routes serve bounded access-request intake (`/internal/v2/workspace-invitations/requests` from the verified Web owner proxy with hourly anti-abuse quotas and admin email alerts) and identity-blocking checks (`/internal/v2/workspace-invitations/check` and `/bind`, invoked by `services/workspace-admission`).

## Private resource authority and recovery

`/api/v3/private-resources/vaults/*` provides owner-authorized recovery evidence, paginated registry history, current vault/directory reads, encrypted source display names, archive lifecycle transitions, holdings source registrations, key renewals, and registry advancement (`private_resources/api.py`), paired with internal report-source, fence, and source-revision routes. See [Private resource recovery evidence](docs/private-resource-recovery.md) and [Consistent source reads](docs/read-batches.md).

## Fine-grained user permissions and directory

- `GET /api/v1/permissions/me` returns `{ownerSubject, permissions, revision}` for the verified caller (`read:profile:{owner}`).
- `GET /api/v1/user-management/users` and `PUT /api/v1/user-management/users/{owner}/permissions` require `manage:users:*` (bound exclusively to `FOLIOCREW_INVITATION_ADMIN_UID`), reconcile `user_workspace_members` and `user_permissions` with Firebase Auth (`firebase_admin.auth.list_users`), and allow the administrator to toggle `unlimited:gemini_quota:*` for any user (including their own account) with `expectedRevision` optimistic concurrency.
- `POST /internal/v2/permissions/query` verifies `X-FolioView-Contract: folioview.agent-workspace.v2.0` and Google OIDC caller tokens against `USER_TRUSTED_HUB_CALLERS`, `USER_PRIVATE_PORTFOLIO_CALLER`, and optional `USER_TRUSTED_PERMISSION_CALLERS`.
- All User private routes enforce explicit `{action}:{resource}:{owner}` permissions (`profile`, `watchlists`, `vault`, `users`), `app/account_erasure.py` includes `user_permissions` in `fixed_keys()`, and `python -m app.backfill_user_permissions` backfills member directory and default permissions idempotently without overwriting toggled `unlimited:gemini_quota:*` flags.
