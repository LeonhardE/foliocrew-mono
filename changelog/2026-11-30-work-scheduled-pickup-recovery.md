# Recover a scheduled Work pickup after a lost response

Date: 2026-11-30

## Summary

The event definition tells Work how to continue the original scheduled run when the claim succeeds on the server but the host receives no confirmation.

## Changes

- Wait for the current command to finish. Recover an unknown outcome by repeating the claim once for the exact task and occurrence.
- Respect access and assignment errors, and verify the receipt for an already completed run.

- With QA run diagnostics enabled, record the Work callback response code, attempt and hashed trigger identifier. A transport failure is distinguishable from a response sent by Work.

## Validation

- Simulate a lost response after the scheduled claim is committed and check that the retry returns the same run ID. Verify the signed report receipt and its scheduled trigger on the original task.
