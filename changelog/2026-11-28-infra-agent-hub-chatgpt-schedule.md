# Schedule ChatGPT Work task notifications

Date: 2026-11-28

## Summary

An optional authenticated scheduler delivers pending Work events each minute, including when browsers are closed.

## Changes

- Bind a dedicated Google identity to the exact dispatch audience and supply the Hub with a versioned callback encryption secret.
- Keep scheduler and credential configuration scoped to Agent Hub.

## Validation

- Validate Terraform formatting and the scheduler's identity, secret reference and disabled defaults.
