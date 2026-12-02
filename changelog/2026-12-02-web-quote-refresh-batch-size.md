# Refresh valuation quotes in 12-symbol batches

Date: 2026-12-02

## Summary

Align the web client's live valuation quote refresh batch size with the backend's 12-symbol warm worker cap, reducing a ~22-position initial live valuation sweep from 6 sequential requests to 2.

## Changes

- Set `QUOTE_REFRESH_BATCH_SIZE = 12` (up from `4`) in [holdings-price-loader.ts](../apps/web/lib/holdings-price-loader.ts).
- Raise the admitted `MANUAL_QUOTES_PATH` instrument cap from `4` to `12` and `maxBodyBytes` from `1024` to `2048` in [AuthProvider.tsx](../apps/web/components/AuthProvider.tsx).
- Updated [holdings-valuation.test.cjs](../apps/web/tests/holdings-valuation.test.cjs) and [auth-provider.test.cjs](../apps/web/tests/auth-provider.test.cjs) to verify 12-symbol batching and boundary enforcement.

## Validation

- Ran `node --test apps/web/tests/holdings-valuation.test.cjs apps/web/tests/auth-provider.test.cjs`.
- Ran `npm run check` and `npm run build:web`.
