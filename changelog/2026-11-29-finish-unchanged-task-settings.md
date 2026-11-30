# Finish unchanged task settings immediately

Date: 2026-11-29

## Summary

Finishing a review of the current task settings returns directly to the overview. Users can explicitly recheck agent setup when they need to repair a connection or refresh its publications.

## Changes

- Recognize the same verified task, schedule and active executor credentials that the editor opened with.
- Check the local pending publication before closing. Changes, unresolved operations and stale assignments continue through normal save and recovery.

## Validation

- Exercise unchanged reviews, explicit setup checks, a pending publication, changed schedules and concurrent assignment changes through the task editor.
