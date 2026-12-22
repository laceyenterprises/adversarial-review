# Recover aborted daemon merges

## Summary

A merge subprocess abort uses the existing bounded retry with live readback.
Cancellation of the lease owner's signal yields the lease. The prior-failure
guard ignores legacy unclassified audit attempts that record an abort, while
genuine unclassified failures still block the same head.

## Interface changes

Merge calls cancelled by the lease owner yield with `operation-aborted`.

## Verification

The regression in `test/ama-daemon-merge.test.mjs` reproduced the permanent
same-head bar before the fix. The focused fixtures cover timeout retry,
remote merge confirmation, lease yield and legacy audit admission.

`npm test -- test/ama-daemon-merge.test.mjs` passed all 141 tests.
`npm run lint` completed with zero errors, `npm run typecheck:contracts`
passed, and `bash demo/research-finding-walkthrough.sh` delivered three
byte-stable transcript entries.
