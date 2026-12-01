# Recover confirmed manual requests when opening a task

Date: 2026-11-30

## Summary

A completed manual request can leave a local pending entry when its original response is lost. Opening the task now checks the matching server receipt before allowing another change.

## Changes

- Verify the original receipt against the stored operation before clearing it. Unknown writes stay available for recovery.
- Disable final confirmation while a receipt is pending and clear the old local warning on a status check.

- Show the trigger label after report attribution loads, so a scheduled report does not briefly appear as an unknown source.

## Validation

- Task center hook and task editor regression tests cover recovery and the existing unknown-write path.
