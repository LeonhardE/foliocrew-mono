# Workspace admission

The Firebase Auth blocking functions check a verified Google identity with User Service (`X-FolioView-Contract: folioview.agent-workspace.v2.0`). The
registration hook `before_workspace_user_created` (`POST /internal/v2/workspace-invitations/check`) checks eligibility. The sign-in hook `before_workspace_user_signed_in` (`POST /internal/v2/workspace-invitations/bind`) binds an outstanding invitation to the
Firebase UID and Google account through the User Service transaction, then issues a
`foliocrew_workspace: admitted-v1` session claim.

Functions deploy to `northamerica-northeast2` with `timeout_sec=6` (`METADATA_TIMEOUT_SECONDS=0.75`, `USER_TIMEOUT_SECONDS=4.75`), `max_instances=3`, and fail closed (`503`) if `FIREBASE_AUTH_EMULATOR_HOST` is set or required runtime configuration is missing.

Run the tests from the repository root or after installing `requirements.txt`:

```sh
services/market-data-service/.venv/bin/python scripts/test_services.py --service workspace-admission
python -m unittest discover -s tests -v
```

The registered Docker image (`smoke_server.py`) serves `/health`, `POST /before-create`, and `POST /before-sign-in` via Gunicorn to exercise the Python package and handlers in CI. Use `firebase.json` (`codebase: "workspace-admission"`, `runtime: "python313"`) and `main.py` as the Firebase source entry point for trigger registration.

See [the staging requirements](docs/staging.md) before registering an Identity Platform trigger.
