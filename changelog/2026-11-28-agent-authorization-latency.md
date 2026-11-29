# Reduce agent approval and task activation requests

Date: 2026-11-28

## Changes

- Verify the owner vault alongside the provider connection, credential setup and state reads when reviewing and confirming an authorization. Wait for all checks before presenting the review or preparing a write.
- Submit fresh credential approvals, task consent, and publications directly with their original idempotency key. Recover an interrupted submission by checking its sealed operation's receipt.

## Validation

- Controller regressions cover fresh submissions, lost acknowledgements, and a provider change during parallel review.
