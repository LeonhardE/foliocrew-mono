# Harden `/oauth/v4` DCR and `client_secret_post` interoperability

Date: 2026-12-04

## Summary

Live VAL-019 onboarding on `claude.ai` showed that `POST /oauth/v4/register` returned `HTTP 400` because strict DCR metadata key allowlisting and exact `scope` checks rejected standard RFC 7591 client registration payloads, and real MCP clients can also use `client_secret_post`, omit optional `resource`/`scope` parameters, or use Muse's `https://agent.meta.ai/api/hatch/oauth/callback` redirect URI.

## Changes

- Updated `services/agent-hub-service/app/mcp_v4_oauth.py`:
  - Allowed optional standard RFC 7591 informational metadata keys (`client_uri`, `logo_uri`, `tos_uri`, `policy_uri`, etc.) and arbitrary bounded DCR `scope` strings while pinning registered/authorized scopes strictly to `mcp:v4` and keeping allowlisted redirect URI + provider inference checks unchanged.
  - Added `"https://agent.meta.ai/api/hatch/oauth/callback": "muse"` to `OFFICIAL_EXACT_REDIRECTS`.
  - Added `"client_secret_post"` support across DCR, discovery metadata, `_authenticate_client`, `/oauth/v4/token`, and `/oauth/v4/revoke`.
  - Defaulted omitted `resource` and empty/omitted `scope` cleanly in `/oauth/v4/authorize` and `/oauth/v4/token` while rejecting explicit mismatched values.
- Updated `services/agent-hub-service/app/mcp_v4_routes.py` to accept `client_secret` form fields in `/token` & `/revoke` and emit non-PII diagnostic logs on DCR / authorize rejections.
- Added `test_dcr_accepts_optional_rfc7591_fields_muse_hatch_and_client_secret_post` in `services/agent-hub-service/tests/test_mcp_v4_oauth.py`.

## Validation

- Formatted Python and Markdown files and ran `services/market-data-service/.venv/bin/python scripts/test_services.py --service agent-hub-service --jobs 4`, `npm run format:check`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan`.
