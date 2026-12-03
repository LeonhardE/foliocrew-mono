# Add owner activation-context endpoint for persistent agents

Date: 2026-12-02

## Summary

Add a read-only owner endpoint `GET /api/v2/persistent-agents/{vault_id}/{connection_id}/activation-context`
that returns identity state, resource policy, ordered consent receipts, and verified active
published-resource metadata receipts in a single store transaction.

## Changes

- Add `ResourceConsentService.activation_context` in
  `services/agent-hub-service/app/resource_consents.py` using `unit.get_many` to batch
  consent operation receipts, source heads, source fences, and publication metadata receipts
  (excluding ciphertext envelopes) with closed verification against active permissions.
- Expose `GET /{vault_id}/{connection_id}/activation-context` in
  `services/agent-hub-service/app/persistent_routes.py`.
- Document the endpoint in `services/agent-hub-service/docs/persistent-api.md` and add tests in
  `services/agent-hub-service/tests/test_persistent_resource_routes.py` and
  `services/agent-hub-service/tests/test_persistent_publications.py`.

## Validation

- Run `services/market-data-service/.venv/bin/python scripts/test_services.py --service agent-hub-service`.
- Run `npm run check` from repository root with Node 24.
