# Change Record: `WEB-051` Follow-Up Fix for `AuthProvider` Batch & Readiness Body Shapes

- Added `activation-contexts/query`, `activate-batch`, and `/readiness` payload field allowlists to `hubOwnerRule` (`centerBodyShape`) in `apps/web/components/AuthProvider.tsx` so client-side batch task activation and readiness confirmation pass `encryptedRequestHeaders()` validation and reach the server proxy instead of failing with `Invalid private API request`.
- Added regression test coverage in `apps/web/tests/auth-provider.test.cjs` exercising `requestPrivate("agent-hub", ...)` across all 5 `EPIC-013` routes (valid payloads succeed with expected headers/method; missing `Idempotency-Key`, invalid body keys, or unexpected `DELETE` body fail closed).
