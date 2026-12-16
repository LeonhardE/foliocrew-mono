# Agent Hub

Agent Hub owns encrypted library archives, public key directories, tasks, Agent authority,
Runs and encrypted reports. It stores public authorization metadata and ciphertext; holdings,
private rules, report bodies and content keys stay outside the backend. Google identity and
content decryption authority are separate. Market, User and Portfolio remain independent services.

## Documentation

| Guide                                          | Contents                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Owner API](docs/owner-api.md)                 | Vaults, resource discovery, encrypted tasks, source fences and owner Inbox          |
| [Key management](docs/key-management.md)       | Root trust, archive replacement/removal, recovery and operational renewal           |
| [Persistent API](docs/persistent-api.md)       | Credentials, consent, publications, encrypted reports and plans                     |
| [Personal Agent host](docs/agent-client.md)    | Private credentials, Node/POSIX client and native schedule contract                 |
| [Account transport](docs/runtime.md)           | Native bootstrap, reviewed Owner handoff and retired browser route                  |
| [Legacy foreground](docs/legacy-foreground.md) | Retained P1/v2 OAuth, preparations, helper releases, Runs and receipt compatibility |

Shared wire formats belong to [the encrypted contract](../common/folioview_shared/encrypted/README.md).
Owner UI behavior belongs to [Web](../../apps/web/README.md). Keep endpoint/security details in
these guides and update them with the relevant implementation, rather than adding per-PR topic
files to this directory. Commit history and changelog retain delivery history.

## Current implementation and activation

The current workspace supports **four providers** (`muse`, `chatgpt`, `claude`, and `gemini`) with canonical per-provider connection slots and unified v2 summary (`GET /api/v3/provider-connections/{vault}/summary?version=2`), exposing `mcp`, `apiKey`, and `platformTrial` tracks alongside `preferredRoute` and `dispatchMode`:

- **Personal Agent OAuth & MCP**: Both bootstrap `/mcp/v3` (distributing pinned `agent-client` `1.3.4`, while preserving `1.0.0`–`1.3.3` checksummed releases) and **MCP v4** (`/mcp/v4`, `/oauth/v4`, optional branded edge origin `https://mcp.foliocrew.app`, allowlisted DCR, single-hop OAuth, 8-tool Streamable HTTP orchestration server: `list_due_runs`, `begin_task_run`, `read_task_inputs`, `submit_task_report`, `get_workspace_context`, `list_tasks`, `save_task`, `trigger_task_run`, plus Owner-encrypted `chatgpt` `manual_local_import`).
- **Four-provider BYOK & unified dispatch**: Server-side Cloud KMS envelope encryption for personal provider API keys (`HUB_BYOK_DISPATCH_ENABLED=1`, `HUB_BYOK_KMS_KEY_NAME`), model discovery/default model selection, scheduled & manual BYOK execution, ChatGPT Work `foliocrew.task_due` background callbacks (`HUB_CHATGPT_WORK_EVENTS_ENABLED=1`), and Claude Routine `/fire` auto-wake triggers (`HUB_CLAUDE_ROUTINE_ENABLED`).
- **Gemini platform free trial (Vertex AI) & `unlimited:gemini_quota:*`**: Managed Vertex AI executor (`HUB_GEMINI_TRIAL_ENABLED=1`, `HUB_VERTEX_AI_PROJECT`, `HUB_VERTEX_AI_LOCATION` accepting `"global"` or regional locations, default model `gemini-4-hydrogen`, default `5` runs/month per user and `60`/month global pool, capped thinking level for Gemini 3/4, timeout fallback, and quota refund on failed reservations). Even when a user has bound a personal Gemini API key, available monthly free trial quota is preferred first and automatically falls back to `api_key` (including scheduled runs) once exhausted, while honoring explicit `api_key` overrides. Holders of `unlimited:gemini_quota:*` (queried via `HUB_USER_ORIGIN` with a 5s bounded cache) bypass both per-user and global caps and account usage into dedicated `unlimitedGlobalUsed` / `unlimitedUserUsed` audit counters so the regular 60/month shared pool is never depleted.
- **Fine-grained Owner authorization (`HUB_USER_ORIGIN`)**: Every `/api/v2/*`, `/api/v3/*`, and `/api/v4/*` owner route binds an explicit `read` or `write` check on `vault`, `tasks`, or `agents` (including explicit `read` bindings on read-only `POST .../query` routes), failing closed (`403 insufficient_scope` / `503 authorization_unavailable`) when `HUB_USER_ORIGIN`, `K_SERVICE`, or `HUB_ENFORCE_PERMISSIONS=1` is configured.
- **Task Center & performance**: Batch task activation (`activate-batch`), batched activation-context queries, checklist executor readiness acknowledgements (`readiness`), and bounded non-fatal startup warmup (Firebase, Firestore store, KMS signer) with pooled internal HTTP clients.

The standalone Policy service, Confidential VM executor, browser Agent runtime, TCP proxy, and legacy financial OAuth/MCP routes are retired and remain absent. Historical Owner Inbox, immutable receipts, and narrowing controls remain supported. Feature flags default off in source and activate only via reviewed deployment settings and Owner approval.

Real host retention, native plans, Owner-offline execution and cross-day encrypted
results require the separate live acceptance stage. Native plan statements and actual
Hub reports are different evidence; source tests do not claim native schedule attestation.

## Local development and verification

Use the repository [setup instructions](../../README.md#local-development), then configure
[.env.example](.env.example). From the repository root:

```bash
services/market-data-service/.venv/bin/uvicorn app.main:app --app-dir services/agent-hub-service --env-file services/agent-hub-service/.env --reload --port 8004
services/market-data-service/.venv/bin/python scripts/test_services.py --service agent-hub-service
npm run check
docker build --file services/agent-hub-service/Dockerfile --tag folioview-agent-hub:test .
```

`GET /health` returns `{ "status": "ok", "service": "agent-hub" }` without credentials or network.
Private dependencies are lazy; an invalid optional adapter fails closed independently of health.
Tests use synthetic keys/resources and SQLite or the actual Firestore SDK against a controlled
RPC boundary. Automated interoperability tests do not replace physical Passkey or Muse acceptance.

## Storage and deployment

SQLite is local-only, with private file mode and atomic transactions. Cloud Run requires the
explicit named Firestore database; default DB, SQLite and emulator configuration are refused.
Opaque fields use declared index exemptions. Per-object/document budgets and bounded histories
fail closed without deleting revocations or resetting trust pins. See the guides for exact limits.

The container runs as UID 10001 with access logging disabled. It distributes the checked private client, account window
and required third-party notices, never a backend decrypting process. No application endpoint
provisions cloud resources or grants IAM. [Hub infrastructure](../../infra/gcp/terraform/envs/prod/agent-hub/README.md)
owns per-target deployment, storage and the default-off `persistent_mode_enabled` input.

The existing Cloud Build pipeline uses its pinned Cloud CLI builder's bundled Python and the
guarded existing-service release helper. `_DEPLOY_SERVICE` defaults to `false` in source; the
reviewed deployed trigger controls actual image release. Verify source commit, image digest,
ready revision and traffic through the [delivery guide](../../infra/gcp/README.md).

The private-client distribution locks its shared dependency in
`agent-client/shared-contract.integrity.json`. The account-link window contains
first-party modules only. Historical helper source/releases and required notices
remain for supported-format fixtures, and are not copied into the production image.

The default-off [Agent-owned credential lifecycle](docs/persistent-api.md#agent-owned-credential-lifecycle)
adds 90-day Owner-approved replacement without a separate runtime service. The
Hub stores public authority and ciphertext; personal Agent private keys remain in
the Agent host. Existing report history retains its original signed binding.

Personal Agent credential delivery: [host client and pairing](docs/agent-client.md).

Owner-only encrypted source aliases are documented in
[private display names](docs/owner-api.md#private-display-names). Their independent
CAS/receipts reuse the existing database and never modify financial or Agent state.
