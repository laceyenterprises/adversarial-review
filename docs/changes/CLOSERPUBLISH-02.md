# Publish closer repairs when local mirror failures reproduce on the base

## Summary

A mirror check that fails on both the candidate and the exact target base is
`baseline-red` when its name, working directory and command hash match.
Publication can proceed when every failure matches. A base pass or a missing
match in a completed replay still blocks publication.

A replay timeout, exhausted validation budget or unconfirmed replay cleanup
uses the existing inconclusive publication path. Required CI and independent
review judge the published SHA.

## Interface changes

The local validation receipt still records the compared base SHA and exit
statuses for baseline-red checks. An inconclusive comparison keeps candidate
failure details as provisional evidence in the existing validation receipt.

## Verification

The offline controller tests in `test/hamcontrollerscript-01.test.mjs` cover
three matching failures with different output, a base replay timeout with a
live descendant, and refusal when a failed candidate check passes on the base.
`npm run lint` reported zero errors. `npm run typecheck:contracts`, ShellCheck
for the close controller, and the offline research-finding walkthrough passed.
