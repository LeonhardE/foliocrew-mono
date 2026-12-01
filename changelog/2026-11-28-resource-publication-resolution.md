# Resolve repeated resource publications

Date: 2026-11-28

## Summary

An owner can reuse the original signed receipt when assigning the same resource revision to the same Agent again.

## Changes

- Add an owner-only resource publication route that atomically creates a publication or returns the matching signed original.
- Keep exact retries on the existing route and reject changes in resource or permission scope.

## Validation

- Exercise original receipt recovery, scope mismatch, task exclusion, and both HTTP routes.
