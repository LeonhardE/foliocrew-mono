# Generalize coding-agent collaborator trailer rule

Date: 2026-11-30

## Summary

Update repository commit conventions so commits credit whichever coding agent executes the work via its `Co-authored-by:` trailer instead of hardcoding Codex.

## Changes

- Updated `AGENTS.md` to require a `Co-authored-by:` trailer identifying the executing coding agent (for example, `Antigravity` or `Codex`).
- Updated `README.md` contribution summary to reference the executing agent collaborator footer.

## Validation

- Ran `npm run check` from the repository root.
