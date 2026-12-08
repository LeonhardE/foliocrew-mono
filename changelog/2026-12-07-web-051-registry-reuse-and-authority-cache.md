# Changelog — 2026-12-07

## Summary

- `perf(web)` (`WEB-051`): Avoid redundant 52-bundle registry re-verification passes during `PersistentOwner.batchTaskActivation`, `taskCenterState`, and `verifiedRegistryPrefix`, and overlap/cache task authority envelope reads across `PersistentExperienceController.activateTaskBatch` calls.
