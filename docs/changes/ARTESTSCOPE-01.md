# ARTESTSCOPE-01

## Summary

Clarify that diff-selected local validation requires committed changes and a
fetched base ref. Document explicit test-file selection for uncommitted edits
and `upstream/main` for fork workflows in AGENTS.md and CONTRIBUTING.md.

## Interface changes

None. Documentation clarifies the existing test runner.

## Verification

- `npm run lint`: passed with zero errors (147 existing warnings).
- `npm run typecheck:contracts`: passed.
- `npm test -- test/affected-tests.test.mjs`: all six tests passed.
- `bash demo/research-finding-walkthrough.sh`: passed.
- `git diff --check`: passed.

Commands ran through `bin/run-bounded.sh` with a 120-second timeout because
`cwp_dispatch.worker_validation` was unavailable in the worker's Python environment.
