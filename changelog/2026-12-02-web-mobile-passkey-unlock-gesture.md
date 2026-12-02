# Preserve user gesture and passkey provider discovery on unlock

Date: 2026-12-02

## Summary

Preserve transient user activation and cross-provider passkey discovery when unlocking the encrypted vault from mobile browsers (including iOS Chrome / WebKit with Google Password Manager).

## Changes

- Invoke `start()` synchronously inside `request()` in [encrypted-passkey.ts](../apps/web/lib/encrypted-passkey.ts) instead of deferring `navigator.credentials.get()`/`create()` to a microtask.
- Omit WebAuthn `hints` on default `unlockVaultPasskey()` assertions unless the caller explicitly specifies `method` (`"local"` or `"other"`), while continuing to pass matching `hints` for credential creation and creation-time PRF confirmation.
- Overlap `unlockVaultPasskey()` synchronously with `readCurrent(signal)` inside `unlock()` in [useHoldingsWorkspace.ts](../apps/web/components/useHoldingsWorkspace.ts) when a locked cached vault archive is present, and abort/zero any stale early material if the authoritative vault response rotated the archive or resumed a shared unlock.
- Added regression tests in [passkey-management.test.cjs](../apps/web/tests/passkey-management.test.cjs) and [holdings-workspace.test.cjs](../apps/web/tests/holdings-workspace.test.cjs).

## Validation

- Ran `node --test apps/web/tests/passkey-management.test.cjs apps/web/tests/holdings-workspace.test.cjs`.
- Ran `npm run check` and `npm run build:web`.
