# Task navigation requests

Date: 2026-11-28

## Summary

Returning to a selected task now uses the run history included in the fresh controls response. Browsers requesting the default favicon receive the workspace icon.

## Validation

- Reproduced the redundant history request with an expired task receipt and checked that the returning visit now sends one controls request.
- Ran the task center hook tests and the repository checks.
