# Findings batch file scope

## Summary

Batch preparation can include same-repository tests, fakes, fixtures and
generator outputs needed for the fix. The batch area groups findings for
dispatch. The prepared branch follows the normal publication and review flow
without a decision for those edits.

## Interface changes

The preparation prompt allows supporting edits in the dispatched repository.

## Verification

The publication fixture in `test/findings-batch.test.mjs` fails against the old
prompt and checks that a source fix with a `tests/` edit reaches the publisher
on the pushed branch without a decision handoff. `npm run lint`,
`npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh` passed.
