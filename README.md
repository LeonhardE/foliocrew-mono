# Foliocrew

Foliocrew combines US market browsing with a private, encrypted workspace for holdings, tasks,
agent permissions and reports. This repository is
[`LeonhardE/foliocrew-mono`](https://github.com/LeonhardE/foliocrew-mono).

Anonymous visitors can browse markets and charts. Google sign-in enables private watchlists and
preferences. The resource library imports holdings locally and saves encrypted snapshots; a Passkey
unlocks the private workspace. Resources, Tasks and Agent management share that unlock within the same
signed-in browser session, including supported refreshes and tabs. Explicit sign-out clears it.

## Running tasks with an Agent

Start in **Agent management** (`/agents`) to connect or configure any of the four supported providers (**Muse**, **ChatGPT**, **Claude**, and **Gemini**). Setup flows provide connector endpoints (MCP v4 at `/mcp/v4` and `/oauth/v4`, including optional branded edge origin `https://mcp.foliocrew.app`, allowlisted DCR, single-hop OAuth, and 8-tool bidirectional orchestration), BYOK API key management, Claude Routine triggers, and Gemini platform free-trial controls with instructions in English, Simplified Chinese, and Traditional Chinese. In **Tasks** (`/tasks`), select resources and one or more executors (including batch multi-executor activation and checklist readiness confirmation); reports appear under **Results** on the task that requested them. [Agent connection guide](apps/web/docs/agent-integration.md)

| Executor | How to configure & run                                                                                                                                                                        | Execution routes & verified capabilities                                                                                                                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Muse     | Connect via MCP and confirm readiness; copy manual/schedule instructions or send the conversational pickup phrase (`运行我的 Foliocrew 待办`).                                                | Interactive MCP v4/v3 pickup; reports write back encrypted directly to the Owner's task.                                                                                                                                                                                           |
| ChatGPT  | Connect via ChatGPT Work (confirming the `foliocrew.task_due` subscription during initial setup), run via conversational pickup, import local reports, or configure a personal API key.       | Work background event wake (`foliocrew.task_due`) verified end-to-end with browser pages closed, manual/conversational pickup, Owner-encrypted `manual_local_import`, and optional BYOK API key.                                                                                   |
| Claude   | Connect via MCP and configure a Claude Routine `/fire` API trigger (Claude Pro/Max) for auto-wake, or use conversational pickup / Claude built-in schedules, or configure a personal API key. | MCP v4 8-tool orchestration, Claude Routine `/fire` auto-wake dispatch, conversational pickup/built-in schedules, and optional BYOK API key.                                                                                                                                       |
| Gemini   | Use platform free trial auto-wake (`Vertex AI`) and/or bind a personal Gemini API key (`BYOK`).                                                                                               | Automatic platform free trial (default `5` runs/month per user, `60`/month global pool); even when a personal API key is configured, remaining free trial quota is used first before falling back to the personal API key on exhaustion (unless `api_key` is explicitly selected). |

Approved resource changes synchronize while the owner's workspace is unlocked. Background runs
can use synchronized versions within the task's authorization. [Agent Hub runtime](services/agent-hub-service/docs/runtime.md)

## Workspace

| Page                 | Purpose                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `/` and `/market`    | Public instruments, search, daily charts and market data status                                     |
| `/resources`         | Holdings imports (plus cash balance & sorting), watchlists and followed YouTube channels            |
| `/resources/history` | Holdings edit history, historical snapshot restore, and encrypted per-snapshot edit notes           |
| `/tasks`             | Multi-executor task instructions, resources, schedules, readiness checklist, run status and reports |
| `/agents`            | Connect/configure four providers (MCP, BYOK, Claude Routine, Gemini trial) and review authorization |
| `/inbox`             | Compatibility route to Tasks for existing report links                                              |
| `/settings`          | Preferences, Passkey recovery, library keys, devices, and invite-only access request/admin controls |
| `/privacy`           | Redirects to the public privacy policy (`https://foliocrew.app/privacy/`)                           |

Daily prices come from yfinance with explicit cache freshness and unavailable states. They are not
exchange-grade real-time quotes. Mock data requires explicit local configuration and never silently
replaces a failed real-data request.

Holdings are parsed and encrypted in the browser. Portfolio and Agent Hub store encrypted content
and public authorization metadata. Google login identifies the owner; it does not reconstruct the
library key. Keep an independent recovery file and its recovery code in separate safe locations.
See the [encrypted workspace documentation](services/agent-hub-service/README.md) for the trust model
and feature boundaries. Ordinary Web delivery still trusts the frontend publisher.

## Repository structure

```text
apps/web/                        Next.js frontend, public landing assets, and private owner request forwarding
packages/encrypted-workspace/    Shared browser cryptographic contracts
packages/executor-trust/         Retired executor trust third-party notices tombstone
services/market-data-service/    Public instruments, prices, charts, valuation inputs and shared market cache
services/user-service/           Verified identity, watchlists, workspace invitations and private resource authority
services/config-service/         Versioned private preferences
services/portfolio-service/      Encrypted holdings snapshots, history/notes and source lifecycle
services/agent-hub-service/      Vaults, tasks, four-provider orchestration, BYOK/trial dispatch, Runs and results
services/workspace-admission/    Firebase Auth blocking functions for invite-only workspace admission
services/common/                 Shared Python authentication, warmup, and encrypted wire contracts
scripts/                         Registered targets, isolated tests and CI/security tooling
infra/gcp/                       Independent Cloud Build releases and reviewed Terraform execution
changelog/                       Records for material tracked changes
```

Every backend has its own application, dependencies, image, health endpoint and runtime identity.
Services communicate through explicit HTTP contracts and do not import each other's applications.
Private endpoints independently verify the configured Firebase Google identity. Database access uses
attached server identities; browsers receive no Firestore credentials or service-account keys.

## Local development

Use Node.js 24.12 or newer and Python 3.13. From the repository root:

```bash
npm ci
python3 -m venv services/market-data-service/.venv
services/market-data-service/.venv/bin/pip install \
  -r services/requirements-dev.txt \
  -r services/portfolio-service/requirements-dev.txt \
  -r services/agent-hub-service/requirements-dev.txt \
  -e ./services/common
```

The shared development environment retains its established path. Production images install their
own target's dependencies. Copy the required backend `.env.example` files to service-local `.env`
files and `apps/web/.env.example` to `apps/web/.env.local`. Never commit populated environment files.

Start each needed backend in a separate terminal, changing the service directory and port:

```bash
PYTHONPATH=services/common services/market-data-service/.venv/bin/uvicorn app.main:app --app-dir services/market-data-service --env-file services/market-data-service/.env --reload --port 8000
```

| Backend directory     | Suggested local port | Details                                           |
| --------------------- | -------------------- | ------------------------------------------------- |
| `market-data-service` | 8000                 | [Market](services/market-data-service/README.md)  |
| `user-service`        | 8001                 | [User](services/user-service/README.md)           |
| `config-service`      | 8002                 | [Config](services/config-service/README.md)       |
| `portfolio-service`   | 8003                 | [Portfolio](services/portfolio-service/README.md) |
| `agent-hub-service`   | 8004                 | [Agent Hub](services/agent-hub-service/README.md) |

The standalone [Policy](services/agent-policy-service/README.md) and
[Confidential VM Executor](services/agent-executor-service/README.md) routes are retired.
Their metadata and historical documents do not add production services. The current
Agent-owned credential route uses the existing Web, five services and storage.

```bash
npm run dev:web
```

The frontend runs at `http://localhost:3000`. Each backend exposes `/health`; its API docs
are available at `/docs`. The Web environment example documents the independent Market, User and
Config origins, Firebase public values, local-only Portfolio/Hub development origins, and server-only
owner forwarding settings. Local development does not enable production agent gates.

For anonymous offline browsing, explicitly set `MARKET_DATA_SOURCE=mock`. Real Google sign-in
requires the four public Firebase Web values, Google sign-in enabled in Firebase, an authorized
frontend hostname and matching backend Firebase project settings. Local use of a real cloud project
also needs separately configured Application Default Credentials. Do not download service-account
keys. See the service examples and guides for storage and optional trust settings.

## Checks and contributions

Run the required complete check before every commit:

```bash
npm run check
```

It runs the pinned secret scanner, types, lint, browser behavior, shared browser contracts, isolated
backend suites, infrastructure/CI guard tests and formatting checks.

The scanner permits the legacy public Firebase assignment only in two audited historical commits,
at its exact path and assignment. New commits, staged files and current source must not reintroduce
inline key values. A clean source scan does not establish cloud-side credential revocation.

The separate [CodeQL workflow](.github/workflows/codeql.yml) checks JavaScript/TypeScript and Python
data flows on pull requests and pushes to `main`. It uses pinned official actions and build-free
analysis, with no application dependency installation, cloud identity or production credentials.
SARIF findings are published to this repository's code scanning; analysis databases are not
published. Secret scanning, CodeQL, dependency audits, production configuration reviews and the
cryptographic behavior tests cover different failure modes.

Useful focused commands include:

```bash
npm run test:web
npm run test:contracts
npm run test:api
npm run test:infra
npm run test:ci
npm run build:web
```

GitHub Actions selects affected targets from the actual PR comparison. Repository checks always run;
backend jobs independently test, build and check isolated image health. **Quality checks** is the
required aggregate and rejects missing or unsuccessful selected checks. See the
[CI and delivery guide](infra/gcp/README.md#ci-target-selection).

Follow [AGENTS.md](AGENTS.md): each implementation PR targets one backend or `apps/web`; shared
contracts, tooling and infrastructure foundations use separate PRs. Add a dated
[change record](changelog/README.md), use scoped Conventional Commits, the required author identity
and the executing agent collaborator footer. [CODEOWNERS](.github/CODEOWNERS) names the repository owner;
GitHub branch protection controls required owner approval and authorized bypass.

## Deployment and configuration

Production uses independent regional Cloud Build triggers and Cloud Run services. A successful PR
check validates source; it is not deployment evidence. After a relevant merge, verify the Cloud Build
source commit, image digest, ready revision and traffic before considering the release deployed.

Terraform follows a per-target complete saved-plan, review and exact-plan apply flow. Normal cloud
pipelines additionally enforce their approval gates. A merge
does not automatically apply infrastructure. Real deployment profiles and state remain in private,
ignored operator storage. See the [Terraform guide](infra/gcp/terraform/README.md),
[deployment profiles](infra/gcp/deployment-profiles/README.md) and
[target registration guide](scripts/README.md).

Repository names are separate from cloud project, service and image repository names. A GitHub
rename requires checking Cloud Build repository links, trigger sources and source-bound deployment
configuration digests. Preserve service identities, existing trigger IDs, approval policies and
historical provenance. Follow the [delivery guide](infra/gcp/README.md) rather than recreating running
services to match the repository name.

The Hub's explicit `persistent_mode_enabled` input defaults to `false` and preserves the legacy
default until enabled in a reviewed deployment, alongside separate BYOK KMS and Gemini trial
controls. Enabling its native basic flow requires reviewed client registration and producer
trust, then owner approval of the actual Agent connection and selected resource scope. See the
[Hub rollout guide](infra/gcp/terraform/envs/prod/agent-hub/README.md#personal-agent-rollout-and-rollback)
and [Web owner flow](apps/web/docs/agent-integration.md#persistent-owner-flow). No repository or image release grants that access.
