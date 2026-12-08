# USR-009 Immutable Cutover Baseline & Registry History LRU Cache

Date: 2026-12-07

## Summary

Adds thread-safe, store-scoped bounded LRU caches for immutable User-service cutover baselines, verified cutover starts, and `user_private_registry_history` entries, and increases cold history batch reads from `12` to `64` (`USR-009`), reducing warm `vaults/current/read` and internal `hub-authority/read` overhead while keeping every mutable head and fence check live.

## Changes

- Raised `read_documents` batch ceiling (`13 -> 64`) in `services/user-service/app/firestore_reads.py` and `HISTORY_READ_BATCH_SIZE` (`12 -> 64`) in `services/user-service/app/private_resources/registry_pages.py`.
- Added thread-safe bounded `OrderedDict` LRU caches keyed by store identity in `legacy_baselines.py` (`_BASELINE_CACHE`), `authority_cutover.py` (`_VERIFIED_START_CACHE`), and `registry_pages.py` (`_HISTORY_ENTRY_CACHE`), wired through `source_registrations.py` when `use_cache=True`.
- Preserved live Firestore reads for mutable `HEADS`, `HANDOVERS`, `SOURCE_INDEX`, and `HOLDINGS_FENCES` plus request clock bounds on every lookup; added cache eviction hooks to `LegacyVaultBaselines.erase_archives(..., apply=True)` and `account_erasure.py`.
- Added `services/user-service/tests/test_authority_read_cache.py`.

## Validation

- Ran `services/user-service` unit suite (`test_authority_read_cache.py`, `test_private_authority_views.py`, `test_account_erasure.py`, etc.), repository Python/lint/format checks (`security:scan`, `lint`, `test:contracts`, `test:infra`, `test:ci`, `format:check`), and GitHub Actions CI.
