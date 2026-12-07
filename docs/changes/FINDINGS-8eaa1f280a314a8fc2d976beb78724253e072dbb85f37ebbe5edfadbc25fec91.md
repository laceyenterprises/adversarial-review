# Same-head daemon retry after a base deferral

## Summary

The background daemon retries `pr-base-moved` and `live-base-unresolved` on
the next watcher pass when the attempt proves the merge command never ran.
The retry uses the current candidate and lane and counts toward the existing
three re-attempt limit. An exhausted retry or possible merge invocation takes
the snapshot-refresh path.

## Interface changes

Daemon progress retains the `mergeNotInvoked` proof from the attempt. No
configuration or command-line changes.

## Verification

- `npm test -- test/daemonlanebusy-01.test.mjs test/adversarial-gate-status.test.mjs` passed 151 tests, including two same-head recovery cases and the retry cap.
- `npm run lint` passed with zero errors.
- `npm run typecheck:contracts` passed.
- `bash demo/research-finding-walkthrough.sh` passed with three byte-stable transcript deliveries.
