# Reuse signed resource receipts during task setup

Date: 2026-11-28

## Summary

Restoring the same Agent and unchanged resource on a task now uses the original signed resource receipt.

## Changes

- Request creation or recovery of a resource publication in one call and verify the returned receipt in the vault worker.
- Keep task publication and credential operations on their existing routes.

## Validation

- Exercise the controller's single request and the proxy's acceptance of an original signed receipt.
