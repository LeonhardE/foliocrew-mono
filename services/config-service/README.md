# Config service

Private UI, account language, and portfolio display-currency preferences use independent version fences.
[Preferences guide](docs/preferences.md) covers their frozen v1 and additive v2 contracts,
read-time defaults, conflict recovery, and existing-storage namespaces.

## HTTP surface and storage

| Method / path                          | Role                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /health`                          | Independent health check (`{ "status": "ok", "service": "config" }`)                       |
| `GET/PUT /api/v1/preferences`          | Frozen v1 UI preferences (`theme`, `language`, `defaultChartRange`) with CAS version fence |
| `GET /api/v2/preferences`              | Single-batch unified read across UI, language, and currency preferences                    |
| `GET/PUT /api/v2/preferences/currency` | Version-fenced `defaultPortfolioCurrency` preference (`folioview.currency-preferences.v2`) |
| `GET/PUT /api/v2/preferences/language` | Version-fenced independent account language preference (`en`, `zh`, `zh-Hant`)             |

Cloud Run requires `CONFIG_STORE_BACKEND=firestore` and `FIRESTORE_DATABASE`; SQLite (`PREFERENCES_DB_PATH`) is local-only. Startup runs non-fatal warmup hooks (`run_startup_warmup`) and clears bounded-TTL OIDC permission client caches on shutdown. When `USER_PERMISSION_ORIGIN` is configured (or `FOLIOCREW_ENFORCE_PERMISSIONS=1` is set), every `GET` preference route enforces `read:settings:{owner}` (`write:settings:{owner}` implies `read`) and every `PUT` route enforces `write:settings:{owner}` (`503` fail-closed when misconfigured or unreachable, staged compatibility when neither variable is set). Verified account erasure uses `python -m app.erase_preferences` as documented in [Preferences guide](docs/preferences.md#verified-account-erasure).

## Local development and verification

Follow [local development](../../README.md#local-development) and configure [.env.example](.env.example). From the repository root:

```bash
PYTHONPATH=services/common services/market-data-service/.venv/bin/uvicorn app.main:app --app-dir services/config-service --env-file services/config-service/.env --reload --port 8002
services/market-data-service/.venv/bin/python scripts/test_services.py --service config-service
```

## Automatic deployment

`infra/gcp/cloudbuild.config.yaml` builds and publishes this service, then uses the existing
repository release guard to update its adopted Cloud Run service.

The deployment step pins the verified official Cloud CLI builder digest and invokes bundled Python
at `/usr/lib/google-cloud-sdk/platform/bundledpythonunix/bin/python3`. The pinned image has no system
`python3` on PATH. Verify the replacement digest and interpreter layout before upgrading the image.
The existing deployment arguments, source/order/etag checks, runtime identity and IAM remain unchanged.
A complete successful main-trigger deployment establishes automatic release compatibility.
