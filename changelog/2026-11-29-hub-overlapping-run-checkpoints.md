# Diagnose overlapping task runs in isolated QA

Date: 2026-11-29

## Summary

QA can follow a single run from pickup through report delivery when the same task has overlapping manual and scheduled runs.

## Changes

- Added opt-in Agent Hub checkpoints that log a stage and a run-specific tag after a successful request.
- Added an integration case that keeps a scheduled run open on one client process while a second process completes a manual run using the same synthetic ChatGPT connection.

## Validation

- Verified that both reports decrypt and appear under the original task with their respective triggers.
- Checked that access rejections and disabled diagnostics produce no checkpoint and that enabled diagnostics record only the stage and tag.
