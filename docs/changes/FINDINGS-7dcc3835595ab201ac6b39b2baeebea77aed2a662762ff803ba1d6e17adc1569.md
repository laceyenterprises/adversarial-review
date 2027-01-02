# Preserve framed reviewer stall diagnostics after earlier log messages

## Summary

An earlier stall command mention without captured tails could hide the
subprocess report that followed it. The classifier now selects the first
command header followed by a framed stream line or a legacy section header.
This preserves structured stdout quota diagnostics and keeps plain stdout
quota text from being treated as provider stderr.

## Interface changes

None.

## Verification

- `npm test -- test/reviewer-stall.test.mjs test/reviewer-runtime-adapter.test.mjs`
  passed 101 tests. The new regression reproduced the misclassification before
  the fix and covers both CLI-direct classifiers.
- `npm test -- --base origin/main` hit the runner deadline on the initial
  four-worker run. The remaining `test/live-pack-cross-edit.test.mjs` passed
  when run in isolation on `origin/main`. The final diff selection uses three
  workers for a longer deadline.
- `npm run lint` reported zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` produced three byte-stable transcript deliveries.
