# Support credentialed CORS preflight for MCP v4 single-hop owner consent

Date: 2026-12-04

## Summary

Live VAL-019 testing on `claude.ai` showed that after RFC 7591 registration and `/oauth/v4/authorize` redirected cleanly to `https://hub.foliocrew.app/agents?mcpV4Request=...`, Chrome blocked the browser's credentialed `POST /api/v4/mcp-authorizations/{requestId}/pending` request during the CORS `OPTIONS` preflight because `CORSMiddleware` had `allow_credentials=False` and `AgentEdgeIngress` did not admit `OPTIONS` on `MCP_V4_FLOW`.

## Changes

- Updated `services/agent-hub-service/app/native_origin.py`:
  - Allowed `OPTIONS` in `_allowed` strictly when `MCP_V4_FLOW.fullmatch(path)` matches.
- Updated `services/agent-hub-service/app/mcp_v4_routes.py`:
  - Added `_v4_consent_origin()`, `_vary_with_origin()`, and `McpV4CorsMiddleware` scoped strictly to `MCP_V4_FLOW` (`/api/v4/mcp-authorizations/v4_request_.../{pending|complete}`), returning `204` with `Access-Control-Allow-Credentials: true` and exact `Origin` matching `HUB_AGENT_OWNER_URL` (or `consent_url` origin) on valid `OPTIONS` preflight (`403` otherwise), and emitting credentialed CORS headers on `POST` responses (including structured error responses) without relaxing global `allow_credentials=False` in `folioview_shared`.
- Updated `services/agent-hub-service/app/main.py`:
  - Registered `McpV4CorsMiddleware` between `HubErrors` and `AgentEdgeIngress`.
- Added unit tests in `services/agent-hub-service/tests/test_mcp_v4_oauth.py` and `services/agent-hub-service/tests/test_native_origin.py`.

## Validation

- Ran `services/market-data-service/.venv/bin/python -m unittest services/agent-hub-service/tests/test_mcp_v4_oauth.py services/agent-hub-service/tests/test_mcp_v4_server.py services/agent-hub-service/tests/test_native_origin.py services/agent-hub-service/tests/test_service_boundary.py`.
- Ran `npm run format:check`, `npm run lint`, `npm run test:contracts`, and `npm run security:scan`.
