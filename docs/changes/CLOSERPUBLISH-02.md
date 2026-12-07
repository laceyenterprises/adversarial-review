# Publish closer repairs when local mirror failures reproduce on the base

## Summary

A mirror check that fails on both the candidate and the exact target base is
`baseline-red` when its name, working directory, command hash and failing
command phases match, with complete diagnostics free of recognized setup
faults. When every failure matches, publication hands the head directly to
independent review. Required CI remains a merge gate.

A replay timeout or unconfirmed replay cleanup uses the existing inconclusive
publication path and its required-CI wait on the published SHA. A passing base
check, an unmatched failure, or a budget exhausted before replay preserves the
candidate failure.

## Interface changes

The local validation receipt records the compared base SHA and exit statuses
for baseline-red checks. The exact-head handoff audit retains the waived checks
for the closing comment. An inconclusive comparison keeps candidate failure
details as provisional evidence in the validation receipt.

## Verification

The offline controller tests in `test/hamcontrollerscript-01.test.mjs` cover
three matching failures with different output, handoff audit disclosure, a base
replay timeout with a live descendant, and refusals for a passing base check,
missing dependency and different failure phase. The managed mirror fixtures
cover budget exhaustion before replay.
`npm run lint` reported zero errors. `npm run typecheck:contracts`, ShellCheck
for the close controller, and the offline research-finding walkthrough passed.
