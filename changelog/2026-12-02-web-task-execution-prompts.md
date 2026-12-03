# Clarify input reading and full analysis in agent task prompts

Date: 2026-12-02

## Summary

Update the copyable Muse and ChatGPT Work prompts in `apps/web` across `en`, `zh`, and `zh-Hant` so Agents explicitly call `input` for every `publicationId` after claiming a run, fulfill the task goal with real analysis and requested external research instead of submitting a receipt-only stub, and verify delivery with `submit` and `receipt` while keeping raw holdings details out of chat replies.

## Changes

- Update `taskCenter.museManualPrompt` and `taskCenter.museSchedulePrompt` in `apps/web/messages/en.json`, `apps/web/messages/zh.json`, and `apps/web/messages/zh-Hant.json` to clarify the 2-hour post-begin run window, require `input` calls with `runId` and each `publicationId`, forbid receipt-only or metadata-echo stubs, and direct Agents to organize multi-part analysis with Markdown subheadings and citations inside configured sections.
- Align `agents.workSubscriptionPrompt` and the execution paragraph of `agents.chatgptConnectionPrompt` across all three locales with the same explicit `input`, analysis, `submit`, and `receipt` instructions.
- Add assertions in `apps/web/tests/task-center-ui.test.cjs` and `apps/web/tests/i18n.test.cjs` covering all three locales.

## Validation

- Ran `node --test apps/web/tests/i18n.test.cjs apps/web/tests/task-center-ui.test.cjs` with Node 24 (`32` tests passed, `0` failed).
- Ran `npm run check` from repository root with Node 24 (`exit 0`).
