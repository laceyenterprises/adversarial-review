# Defer advisory-only closer work

## Summary

Under non-strict policy, a closer with zero blocking findings and no required
code repair records advisory findings for the batch and closes at the reviewed
head. A closer making a blocking, required CI or conflict fix picks up advisory
fixes in the same commit.

During a conflict replay, only edits required
to resolve the current conflict are staged. Remaining advisories are handled
under the closer policy after the replayed head is independently reviewed.

## Interface changes

Cited advisory edit plans accept `codeRepair` values `required-ci` and
`conflict` when the closer has identified the corresponding code repair.

## Verification

- Targeted cases in `test/findingscatchup-01.test.mjs`,
  `test/hammer-prompt-contract.test.mjs` and `test/hamcontrollerscript-01.test.mjs`
  passed, including the unchanged-head close with zero remediated findings.
- `npm test -- test/hamscope-01.test.mjs` passed all 12 tests.
