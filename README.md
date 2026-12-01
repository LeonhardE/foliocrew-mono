# Foliocrew

Foliocrew combines US market browsing with a private, encrypted workspace for holdings, tasks,
agent permissions and reports. This repository is
[`LeonhardE/foliocrew-mono`](https://github.com/LeonhardE/foliocrew-mono).

Anonymous visitors can browse markets and charts. Google sign-in enables private watchlists and
preferences. The resource library imports holdings locally and saves encrypted snapshots; a Passkey
unlocks the private workspace. Resources, Tasks and Agent management share that unlock within the same
signed-in browser session, including supported refreshes and tabs. Explicit sign-out clears it.

## Running tasks with an Agent

Start in **Agent management** to connect Muse or ChatGPT Work. The setup dialog includes the
connector address, a link to the host, and instructions in English, Simplified Chinese and
Traditional Chinese. In **Tasks**, choose the resources and executor. Reports appear under
**Results** on the task that requested them. [Agent connection guide](apps/web/docs/agent-integration.md)

| Executor     | How to start a report                                                                                                                                            | What has been verified                                                                                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Muse         | Copy the task's manual or schedule instructions into the connected Muse conversation and send them. Both ask Muse to write the report back to the original task. | The task page provides both instructions. An ordinary custom connection has yet to demonstrate unattended pickup from Foliocrew alone.                                                                                          |
| ChatGPT Work | Confirm the Work event subscription during initial setup. Then use **Run now** or save a schedule in Foliocrew.                                                  | Manual runs have returned a report to the original task with both test pages closed. Reliable scheduled writeback with Work closed throughout, and continued operation across subscription renewal, are still under validation. |

Approved resource changes synchronize while the owner's workspace is unlocked. Background runs
can use synchronized versions within the task's authorization. [Agent Hub runtime](services/agent-hub-service/docs/runtime.md)

## Workspace

| Page              | Purpose                                                         |
| ----------------- | --------------------------------------------------------------- |
| `/` and `/market` | Public instruments, search, daily charts and market data status |
| `/resources`      | Holdings imports, watchlists and followed YouTube channels      |
| `/tasks`          | Task instructions, resources, schedules, run status and reports |
| `/agents`         | Connect an executor and review its authorization                |
| `/inbox`          | Compatibility route to Tasks for existing report links          |
| `/settings`       | Preferences, Passkey recovery, library keys and devices         |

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
apps/web/                        Next.js frontend and private owner request forwarding
packages/encrypted-workspace/    Shared browser cryptographic contracts
services/market-data-service/    Public instruments, prices, charts and shared market cache
services/user-service/           Verified identity and private watchlist membership
services/config-service/         Versioned private preferences
services/portfolio-service/      Encrypted holdings snapshots and source lifecycle
services/agent-hub-service/      Vaults, tasks, agent authority, Runs, results and Inbox
services/common/                 Shared Python authentication and encrypted wire contracts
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

The Hub's explicit `persistent_mode_enabled` input defaults to `false` and preserves the current
runtime environment. Enabling its native basic flow requires reviewed client registration and producer
trust, then owner approval of the actual Agent connection and selected resource scope. See the
[Hub rollout guide](infra/gcp/terraform/envs/prod/agent-hub/README.md#persistent-basic-flow-activation)
and [Web owner flow](apps/web/docs/agent-integration.md#persistent-owner-flow). No repository or image release grants that access.
