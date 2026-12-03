# Findings batch file scope

## Summary

Batch preparation can include same-repository tests, fakes, fixtures and
generator outputs needed for the fix. The batch area groups findings for
dispatch. The prepared branch follows the normal publication and review flow
without a decision for those edits.

## Interface changes

The preparation prompt allows supporting edits in the dispatched repository.

## Verification

The prompt fixtures in `test/findings-batch.test.mjs` verify that supporting
test edits are allowed and the area-only directive is absent. The mocked
publication fixture verifies that the publisher receives the prepared branch
and tested head for ordinary and advice-only batches without a decision
handoff. `npm run lint`, `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` passed.
