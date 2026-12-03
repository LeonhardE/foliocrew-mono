# Guide native client version upgrades on connection inspection

Date: 2026-12-02

## Summary

Expose clear client upgrade guidance in `agent_connection` (`hostInstructions`) so
personal Agent hosts using older cached local clients (such as pre-`1.3.3` bundles that
still enforce legacy `input_policy_fetched_age` checks) can detect the newer reviewed
client version and SHA-256 from the configured issuer and upgrade without reauthorization.

## Changes

- Update `hostInstructions` in `services/agent-hub-service/app/native_credentials.py` to
  instruct the Agent to compare its installed local client against `client.version` and
  `client.sha256`, forbid silent updates during unattended resume or downloads outside
  `issuer`, and report or download + SHA-256-verify `issuer + client.path` when explicitly
  requested by the user while reusing the existing private profile.
- Document `agent_connection` client version guidance in
  `services/agent-hub-service/docs/agent-client.md`.
- Add assertions for `client.version` and upgrade guidance snippets in
  `services/agent-hub-service/tests/test_native_mcp.py`.

## Validation

- Run `services/agent-hub-service/.venv/bin/python -m unittest discover -s services/agent-hub-service/tests`.
- Run `npm run check` from repository root with Node 24.
