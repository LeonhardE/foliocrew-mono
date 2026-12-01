# Show when an Agent authorization invitation expires

Date: 2026-11-30

## Summary

Agent management shows the invitation's confirmation deadline separately from the selected execution credential lifetime.

## Changes

- Hide the confirmation and retry actions when the invitation expires. Direct the owner to obtain a fresh invitation in their Agent.
- Check the deadline on click as well as while the page is open, including when the browser has suspended the page timer.

## Validation

- Browser component and controller tests cover expiration before review, expiration during an open review, and confirmation after a suspended timer.
