# MCP v4 branded ingress, allowlisted DCR, single-hop OAuth, and v2 provider summary

Date: 2026-12-03

## Summary

Deliver `HUB-043` (`EPIC-012` Ticket 2) in `services/agent-hub-service`, adding branded `/mcp/v4`
ingress allowlisting, allowlisted RFC 7591 Dynamic Client Registration (`/oauth/v4/register`),
OAuth 2.1 S256 PKCE with single-hop merged Owner consent and `K_token`-bound token-family
rotations, zero-redirect standalone 4-provider slot enrollment (`enroll_direct_provider_slot`),
on-demand `serverSealedAgentKeys` management, and backward-compatible `?version=2` provider
projections.

## Changes

- Extended `native_origin.py` and `errors.py` with the `/mcp/v4`, `/.well-known/*/mcp/v4`,
  `/.well-known/*/oauth/v4`, `/oauth/v4/*`, and `/api/v4/mcp-authorizations/*` allowlists and
  error boundaries without altering `/mcp/v3`.
- Extended `store.py`, `account_writes.py`, `oauth_config.py`, `persistent_agents.py`,
  `agent_credentials.py`, `agent_rollout.py`, and `oauth.py` for four-provider support
  (`muse`, `chatgpt`, `claude`, `gemini`), account-erasure attribution, and isolated v4 pools.
- Added `mcp_v4_oauth.py` and `mcp_v4_routes.py` implementing RFC 9728 / RFC 8414 metadata,
  official callback-URI allowlisted DCR, bounded `ui_locales` normalization, atomic single-hop
  merged consent with `tokenSealedAgentKeys`, zero persistent `K_token` storage, `refresh_token`
  family continuity + replay revocation, and `/oauth/v4/revoke` envelope cleanup.
- Extended `provider_connections.py`, `provider_connection_routes.py`, and `main.py` with
  `enroll_direct_provider_slot`, `PUT`/`DELETE server-sealed-keys`, `PUT route-preference`, and
  opt-in `?version=2` four-provider summary projections defaulting dual-track slots safely to
  `mcp` while keeping unversioned endpoints strictly backward compatible (`["muse", "chatgpt"]`).
- Added unit and route test suites in `test_mcp_v4_oauth.py` and `test_provider_connection_v2.py`
  and updated `test_service_boundary.py`.

## Validation

- Ran `npm run format:api`, `npm run lint`, `npm run security:scan`, `npm run test:ci`,
  `npm run test:infra`, `npm run format:check`, and `services/agent-hub-service` tests cleanly;
  validated full Node 24.12 CI checks via GitHub Actions on the pull request.
