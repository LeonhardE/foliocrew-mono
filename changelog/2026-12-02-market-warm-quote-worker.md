# Reuse a persistent warm quote worker and raise refresh batch limit

Date: 2026-12-02

## Summary

Eliminate repeated cold Python and `yfinance`/`pandas` subprocess imports on live valuation quote cache misses and raise the per-request refresh batch cap from 4 to 12.

## Changes

- Replace per-call `subprocess.run(...)` in [valuation_quotes.py](../services/market-data-service/app/valuation_quotes.py) with a persistent line-delimited JSON worker subprocess (`ThreadPoolExecutor(max_workers=4)`), while keeping strict deadline termination/reaping and bounded stdout checks.
- Wire `warm_quote_worker` and `close_quote_worker` into [main.py](../services/market-data-service/app/main.py) startup warmup and shutdown cleanup.
- Raise `MAX_REFRESH` from `4` to `12` and `read_manual_quotes_request` payload cap from `1024` to `2048` bytes for backward-compatible 12-instrument batches.
- Updated backend unit tests in [test_valuation_quotes.py](../services/market-data-service/tests/test_valuation_quotes.py) and [test_stock_metrics.py](../services/market-data-service/tests/test_stock_metrics.py).

## Validation

- Ran `services/market-data-service/.venv/bin/python -m unittest discover -s services/market-data-service/tests -p 'test_*.py'`.
- Ran `npm run check`.
