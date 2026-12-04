# Document scheduled private holdings non-inspection in privacy policy

Date: 2026-12-04

## Summary

Adds an explicit trilingual (`en`, `zh`, `zh-Hant`) privacy commitment stating that Foliocrew never inspects, logs, or stores plaintext brokerage holdings during scheduled task runs, and that any user-authorized temporary decryption occurs ephemerally in memory and is discarded immediately.

## Changes

- `apps/web/landing/privacy/index.html`: added the scheduled private-holdings non-inspection clause in English, Simplified Chinese, and Traditional Chinese within the security/BYOK section without adding any inline scripts or event handlers.
- `apps/web/tests/four-provider-agents-ui.test.cjs`: extended the public trilingual Privacy Policy test assertions to cover all three language clauses.

## Validation

- Verified `apps/web/landing/privacy/index.html` and `apps/web/tests/four-provider-agents-ui.test.cjs` formatting with Prettier, ran `npm run typecheck:web` and `npm run security:scan`, and verified the Privacy Policy HTML assertions locally plus full Node 24 test suite on CI.
