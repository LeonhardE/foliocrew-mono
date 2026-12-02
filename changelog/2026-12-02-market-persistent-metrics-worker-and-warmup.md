# Market persistent metrics worker and startup warmup

- Date: 2026-12-02
- Target: `perf(market)`
- Scope: Reuse a persistent timeout-supervised `yfinance` metrics subprocess across cache misses and pre-warm Market dependencies cleanly on startup.

## Summary

- Refactored `YahooMetricsProvider` and `INFO_WORKER` in [stock_metrics.py](../services/market-data-service/app/stock_metrics.py) to run a line-delimited persistent helper subprocess that imports `yfinance` once on worker startup while enforcing strict `WORKER_TIMEOUT_SECONDS` deadlines (`kill()` + `wait()` + automatic respawn on timeout, EOF, or malformed responses).
- Added module-level shared worker lifecycle helpers (`warm_metrics_worker` and `close_metrics_worker`) wired through `get_stock_metrics_service`.
- Added a bounded startup/shutdown `lifespan` in [main.py](../services/market-data-service/app/main.py) to warm the Firestore market cache, Firebase JWKS keys, and persistent metrics worker when configured, while cleanly closing and reaping the worker subprocess on shutdown.
- Updated and expanded unit tests in [test_stock_metrics.py](../services/market-data-service/tests/test_stock_metrics.py) for worker PID reuse, timeout kill/reap/respawn recovery, rate-limit preservation, fail-closed response checks, and lifespan warmup/shutdown hooks.
