# Shorten task schedule and executor saves

Date: 2026-11-29

## Summary

Task Center saves use the schedule version the owner reviewed, and overlap independent reads needed to activate the selected executor.

## Changes

- Sign an edited schedule against the displayed verified task version. Keep the server's version check and verify assignments again before publication.
- Read the encrypted task, resource catalogue and vault concurrently. Fetch the prior signed task authority alongside the applicable consent. Overlap the current provider lookup with the final assignment check when an assignment must be written.
- Reuse the catalogue from that save when preparing resources. Check each source after reading it and re-read once if its revision advanced within the same authorization.

## Validation

- Task editor and publication tests cover schedule conflicts, interrupted operations, and resource revisions changing or being revoked while saving.
