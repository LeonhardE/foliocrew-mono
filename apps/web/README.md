# Foliocrew Web

Next.js frontend for Market, encrypted holdings/resources (including edit history, historical restore, per-snapshot notes, cash editing, and valuation sorting), Task Center with results, four-provider Agent Management, Settings, and an admin-only Users workspace (`/users` via `manage:users:*`). `/` and `/market` are equivalent; `/users`, `/resources`, `/resources/history`, `/tasks`, `/agents`, `/inbox`, and `/settings` retain their route on direct load and refresh (`/users` falls back to `/market` without `manage:users:*`). `/privacy` redirects to the public privacy policy (`https://foliocrew.app/privacy/`). Unknown routes return 404.

Resources, Task Center, Agent Management and Settings share one owner unlock within the supported signed-in
browser session. Sign-out, account changes and explicit lock clear private views. SharedWorker
lifetime is browser-controlled; unsupported browsers or a lost/upgraded Worker require another
unlock. Persistent Agent identity is separate from this temporary owner session.

## Documentation

| Guide                                          | Contents                                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [Workspace](docs/workspace.md)                 | Navigation, named resources, drop import, Task Center and results                            |
| [Keys and recovery](docs/key-management.md)    | Device review, Passkey replacement, renewal, original-operation recovery and archive removal |
| [Private transport](docs/transport.md)         | Fixed BFF routes, verified identity, limits and request/session fencing                      |
| [Agent integration](docs/agent-integration.md) | Hub connections, persistent consent/publication, reports and retained compatibility          |

CSV holdings and private task/report content are encrypted in the existing owner Worker. User
watchlists and manually entered creator text remain in User's ordinary plaintext domain.
Google login authenticates ownership; it does not reconstruct library keys. Passkey and advanced
Owner recovery options are described in the key guide. The published frontend remains part of the trust boundary.

The workspace supports **four** execution providers (**Muse**, **ChatGPT**, **Claude**, and **Gemini**) across Agent Management and Task Center: provider onboarding drawers, BYOK API key management & model discovery/selection, Claude Routine `/fire` trigger setup and chat pickup trial triggers, Gemini platform free trial auto-wake (automatically preferred ahead of personal API keys while monthly free quota remains, falling back to `api_key` on exhaustion unless overridden), batch multi-executor task saving, checklist readiness confirmations, and agent-orchestrated task approval. Feature visibility follows server-supplied `owner-config` and `agent-link` configuration together with explicit Owner authorization; real host persistence and cross-day encrypted delivery remain owner-verified acceptance gates rather than implied by code builds.

## Development and verification

Follow the root [setup guide](../../README.md#local-development), copy [.env.example](.env.example)
to `.env.local`, then run from the repository root:

```bash
npm run dev:web
npm run typecheck:web
npm run test:web
npm run build:web
npm run check
```

Local-only direct Portfolio/Hub origins are restricted to loopback `next dev`. Deployed clients
use fixed same-origin owner forwarding and server-only configuration; see the transport guide.
Behavior tests exercise Worker/IndexedDB/session boundaries and independent Python protocol
peers. Physical Passkey, real cloud identities and Muse acceptance remain separate evidence.

## Automatic image release

The [Cloud Build pipeline](../../infra/gcp/cloudbuild.web.yaml) uses the guarded existing-service
release path. Shared browser contract changes are included in the Web trigger. Verify exact
source, image digest, ready revision and traffic; passing PR checks alone is not deployment proof.
See the [delivery guide](../../infra/gcp/README.md) and [Web infrastructure](../../infra/gcp/terraform/envs/prod/web/README.md).

For workspace invitation and user permission control, `/users` renders above Markets when authenticated with `manage:users:*`, exposing the full workspace user directory, dynamic `unlimited:gemini_quota:*` grant/revoke toggles via `/api/private/user-management/*`, and (when `FOLIOCREW_INVITATION_UI_ENABLED=1` is set) the invitation and access-request management UI backed by User Service. Set `FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED=1` only after Firebase and User Service enforce admission. The browser receives both switches with the existing owner configuration response.

## Public introduction

Build the static general-purpose introduction (`apps/web/landing/`, including `/privacy` and `/terms` static pages) independently of the signed-in workspace. Set
`FOLIOCREW_WORKSPACE_URL` to the accepted public HTTPS workspace URL and provide a new
output directory. From the repository root:

```sh
FOLIOCREW_WORKSPACE_URL=https://workspace.example.com/market \
  node apps/web/scripts/build-landing.mjs /tmp/foliocrew-landing-preview
```

Preview and serve the resulting directory as static files. A production release injects
its reviewed URL. The page and task workbench preview use local assets and sample data.
