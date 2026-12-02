# Web: Smooth Markets / Settings Transitions and Chart Lifecycle Stability (WEB-044)

Date: 2026-12-02

## Summary

Eliminates CandlestickChart canvas teardown and lazy-wrapper remount flicker when switching symbols or time ranges, prevents hidden Settings defaultChartRange edits from firing background candle requests, and reserves stable height on metric and status rows so the chart never jumps.

## Changes

- Cached `lazy(...)` panel wrappers by `(name, attempt)` in `apps/web/components/WorkspacePanels.tsx` and matched `.state-message` geometry for chart `Suspense` fallbacks (preserving `TaskLoader` recovery behavior).
- Refactored `apps/web/components/CandlestickChart.tsx` to initialize `createChart()` once per mount and update options (`applyOptions`) and series data (`setData`) in place.
- Updated `apps/web/components/WorkspaceShell.tsx`, `apps/web/components/InstrumentMetrics.module.css`, and `apps/web/app/globals.css` to keep `<CandlestickChart />` mounted under `.state-message.chart-overlay` across same-symbol range switches, defer hidden `defaultChartRange` application until returning to `"markets"`, and reserve stable single-line metric/status heights.
- Added optional `maxConcurrent` configurability to `DisplayReadPool` in `apps/web/lib/workspace-cache.ts` while retaining `AuthProvider`'s default 2-read physical transport cap.

## Validation

- Ran `node --test apps/web/tests/workspace-cache.test.cjs apps/web/tests/workspace-modules.test.cjs apps/web/tests/fx-follows.test.cjs apps/web/tests/currency-preferences.test.cjs apps/web/tests/market-data.test.cjs apps/web/tests/instrument-metrics.test.cjs apps/web/tests/auth-provider.test.cjs`, `npm run check`, and `npm run build:web` with Node 24.
