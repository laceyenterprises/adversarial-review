# Hammer scope-mode contract coverage

## Summary

This change reserves stop origins for a future scope-mode policy read. Add
offline coverage when the helper supports `--mode` and the Hammer prompt calls
it.

The stop-origin registry classifies `scope-mode-failed` as a closer fault and
`scope-mode-timeout` as an infrastructure deferral, matching other read steps.
The pinned origin fixture records both classifications.

## Interface changes

None.

## Verification

Run `npm test -- test/hamselferrors-01.test.mjs
test/hammer-prompt-contract.test.mjs` to verify the pinned classifications and
exercise the helper calls in the current prompt offline.
