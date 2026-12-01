# Faster verified task-list reads

Date: 2026-11-28

## Summary

The Agent Hub does less repeated work when building the task list and opening a saved task.

## Changes

- Verify each selected task envelope once and reuse its verified fingerprint and previously checked head in the overview.
- For transferred vaults, reuse the most recent immutable registry history when the complete signed history, owner, vault, root and authenticated starting checkpoint match. Each request still obtains a fresh User response and validates the current authority, clock and writer fence.

## Validation

- Compared the four-task overview and a 59-checkpoint history on synthetic signed fixtures.
- Covered changed signatures, a new checkpoint, a changed advertised head and a clock rollback after a successful read.
