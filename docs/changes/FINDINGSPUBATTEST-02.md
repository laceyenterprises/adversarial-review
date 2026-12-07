# FINDINGSPUBATTEST-02

## Summary

The findings-batch publish prompt now states that the prepare launch already
validated and pushed the exact head, so the publish worker must not re-run local
test suites, must run `hq pr open` for the bound head, and relies on GitHub CI
on the PR. Publish workers previously followed generic PR instructions, re-ran
local suites or re-pushed, failed under host load and stopped before opening the
PR. Every existing prompt line is kept (exactly one PR, reuse of an existing PR,
outcomes update).

## Interface changes

None. Only the text of `findingBatchPublishPrompt` in `src/findings-batch.mjs`
changed. The prepare prompt, outcomes handling, batch selection and domain
configs are unchanged.

## Verification

- `npm test -- test/findings-batch.test.mjs` (publish-prompt render assertions
  cover the new sentence and the existing instructions)
- `npm run lint`
- `npm run typecheck:contracts`
