## Summary

Closure resamples a pending CI rollup once when it would otherwise wait without
entering the daemon's live gate. Only an open PR on the same head can supply
replacement checks. The existing classifier and closure decision process the
new evidence.

The incident rescue audit recorded `snapshot-refresh` with
`daemon:tenure-evidence-unavailable` under a generic pending-CI reason. The
daemon checks tenure before fetching its pre-lease CI rollup. Closure now
reports the selected refresh reason.

## Interface changes

`pending-required-checks` identifies the pending-check decision. Other closure
waits retain their own reason, with `pending-mergeability` for unknown mergeability.

## Verification

`npm test -- test/watcher-daemon-clean-merge.test.mjs` passed. The fixtures
cover a completed rollup, genuinely pending CI, a head change, and reporting
of a non-CI refresh.
