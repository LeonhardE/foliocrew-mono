# Verify connector subscriptions on the branded MCP endpoint

Date: 2026-11-28

## Summary

Agent Hub can run a time-limited interoperability check on its brand endpoint with a dedicated credential and a synthetic resource. It can distinguish a connector that discovers tools from one that subscribes and receives an update after its page closes.

## Changes

- Expose a read-only test signal through the standard 2025 and 2026 subscription transports. Gate the exact trial query, key and time window independently of production account access.
- Keep the ordinary endpoint and its existing permissions. Allow bounded, opt-in protocol observations of a single authenticated test connection.
- Share the synthetic legacy subscription across service instances and remove it through unsubscribe or disconnect.

## Validation

- Exercise the three legacy negotiation versions, explicit subscription, cross-instance signal receipt and cleanup, a modern SDK subscription and rejected credentials and routes.
