# Faster current vault reads

Date: 2026-11-28

## Summary

Opening the task list reads the current vault directly and again through the Agent Hub. Both User service reads now verify each registry update once against its authenticated predecessor and stored head.

## Validation

- Exercised 13 signed updates across two storage batches and checked one chained verification per update.
- Ran the User service registry-page, current-authority and registry-update tests.
