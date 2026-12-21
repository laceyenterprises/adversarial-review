# STALLMERGED-01

## Summary

The shared stuck-page sender checks GitHub after page deduplication. It skips
merged and closed PRs, records their terminal state in `reviewed_prs`, and skips
flags for open PRs whose head moved. Failed reads preserve delivery. The merge
daemon also updates the mirror after its existing exact-head confirmation, so
its own confirmed merges no longer wait for the next lifecycle sync. The
terminal row stays eligible for closeout until lifecycle sync queues the owed work.

## Interface changes

None.

## State transitions

The pager and daemon use the existing open-to-merged and open-to-closed
lifecycle writes. A verified reopen uses the existing reopen path and its
failed-review reset. The pending flag keeps closeout work retryable without
adding a PR state or changing the review admission or settlement transitions.

## Verification

The stale-open fixture reproduced a page after a live merge before the change.
Offline fixtures in `test/ttm-owner.test.mjs`, `test/reviewer-timeout.test.mjs`,
and `test/ama-daemon-merge.test.mjs` exercise the page boundary and merge write.
`test/github-api.test.mjs` covers closeout after an early terminal write.

`npm run lint` completed with zero errors. `npm run typecheck:contracts`
passed with the reviewed source projection.
