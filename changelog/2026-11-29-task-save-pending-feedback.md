# Show task recovery actions only when needed

Date: 2026-11-29

## Summary

Saving a schedule or changing an executor keeps the existing progress indicator without flashing a recovery banner for each successful request.

## Changes

- Display recovery actions after a command finishes with an outstanding receipt.
- Keep other outstanding task saves visible while the current task is saving.

## Validation

- Test in-flight and interrupted writes, overlapping outbox entries, and manual-run feedback.
