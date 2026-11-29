# Notify ChatGPT Work when a task is due

Date: 2026-11-28

## Summary

ChatGPT Work can subscribe once to manual and scheduled task notifications for its current Foliocrew authorization.

## Changes

- Verify the Work callback on subscription and encrypt its delivery credentials.
- Queue notifications alongside signed task changes and dispatch due events using stable identifiers. Recheck task, connection and credential validity at delivery.
- Report subscription readiness to the owner and remove callback credentials on disconnect.

## Validation

- Exercised authenticated MCP discovery, callback challenge and renewal, manual retry, scheduled delivery and report submission on the original signed test task.
