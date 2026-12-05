# Make local report import ciphertext tampering test deterministic

Date: 2026-12-04

## Summary

Fixed a 1/64 probabilistic flake in `services/common/tests/test_local_report_import.py` where overwriting the first character of the Base64URL AES-GCM ciphertext with `"A"` produced an unmodified ciphertext whenever the generated ciphertext already began with `"A"`.

## Changes

- Updated `test_agent_recipients_agent_signers_unsafe_markdown_and_tampering_are_rejected` in `services/common/tests/test_local_report_import.py` to flip the leading character (`"B"` if `"A"` else `"A"`), guaranteeing the tampered JWE always differs from the original.

## Validation

- Ran `scripts/test_services.py --service common`.
- Verified `npm run lint:api`, `npm run format:check:api`, Prettier on the changelog entry, and `npm run security:scan`.
