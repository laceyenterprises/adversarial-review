# STALLMERGED-01

## Summary

The shared stuck-page sender checks GitHub after page deduplication. It skips
merged and closed PRs, records their terminal state in `reviewed_prs`, and skips
flags for open PRs whose head moved. Each scan starts at most two live lookups
with a ten-second deadline apiece. Excess flags wait for later scans. A moved
head gets a 15-minute, in-process cooldown for that PR and head. Failed reads
preserve delivery. The daemon mirrors any merge confirmed at the validated
head, including external merges. The
terminal row stays eligible for closeout until lifecycle sync queues the owed work.

## Interface changes

None.

## State transitions

The pager and daemon use the existing terminal lifecycle writes. A previously
closed row observed as merged still queues merge closeout. The lifecycle poll
selects open and pending terminal rows and clears the pending flag atomically
with the terminal mark after persisting closeout obligations. Close finalization
preserves a concurrent merge and its pending closeout. A verified reopen
uses the existing reopen path and its failed-review reset.

## Verification

The stale-open fixture reproduced a page after a live merge before the change.
Offline fixtures in `test/ttm-owner.test.mjs`, `test/reviewer-timeout.test.mjs`,
and `test/ama-daemon-merge.test.mjs` exercise the page boundary and merge write.
`test/github-api.test.mjs` covers concurrent terminal writes and verified
reopen. `test/ttm-owner.test.mjs` covers closed-to-merged and repeat writes.
The daemon waiter fixture uses the pending lifecycle query. The watcher
autowalk fixture checks that triage work is queued before lifecycle finalization.

`npm run lint` completed with zero errors. `npm run typecheck:contracts`
passed with the reviewed source projection.
