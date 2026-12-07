# CLOSERREARM-01: an exhausted closer budget gets one bounded re-arm when the closer's own code changes

## Summary

A PR whose closer retries, or whose snapshot-refresh wait, were spent by a
closer-side defect stayed parked after that defect was fixed. Each hammer retry
charge and each bounded wait now records the running closer revision. When the
budget is exhausted for the current head and a different revision runs, the head
gets exactly one fresh attempt, recorded as a permanent receipt keyed by
(head, revision) in the existing refund model.

## Interface changes

- `src/ama/hammer-retry-cap.mjs`: charges carry `closerRevision`; new
  `rearmClosureOnCloserRevision`; `evaluateHammerRetryCap` and
  `recordHammerRetryDispatch` accept `closerRevision` (default the running
  revision); the ledger gains optional `closerRevisionRearms`.
- `src/ama/closure-wait.mjs`: `waits_by_class.closer_revision`, the
  `wait_rearms` table and `rearmClosureWaitOnCloserRevision`.
  Wait observation probes only `waits_by_class`; the receipt table is created and
  migrated by the re-arm writer, and the pending-receipt read is a single
  statement, so a pass that never re-armed keeps the pinned posted-review
  database read count.
- `src/ama/closure-refresh-loop.mjs`: a spent `snapshot-refresh` wait records a
  pending exact-head receipt for a clean, green, mergeable PR. Orchestration
  resumes it through the daemon executor, then settles the wait and counter.
- Dispatch intents preserve producer revision through receipt recovery.
  Re-arm eligibility uses active charges per budget and takes the writer lock
  only for grant candidates.
- `src/ama-closure-orchestration.mjs`, `src/ama/dispatch-closer.mjs`: grant the
  re-arm before the cap is evaluated, so the next-action decision, a watcher
  pass and a rescue apply agree.
- No new configuration, gate, check, guard, ratchet, label or override. Merge
  predicates, strict and non-strict policy, the merge lease, the queue-owner
  lock, the lifetime cap and the identity and attestation requirements are
  unchanged.

A charge or wait with no recorded revision re-arms nothing, matching the
inconclusive-retry release. A budget spent before this change therefore keeps
its existing operator re-drive; new exhaustion records its revision.

## Verification

Offline, synthetic store: `node --test test/closerrearm-01.test.mjs` (16 tests:
re-arm once at B after A, none at A, none past the lifetime cap, a watcher pass
and a rescue apply dispatch, a spent snapshot-refresh wait released once for a
clean green PR). Neighbours: `closer-next-action`, `closerretryrefund-01`,
`ama-dead-hammer-rearm`, `pr-next-action`, `operator-approval-rearm`,
`ama-hammer-retry-cap`, `closure-refresh-loop`, `daemonlanebusy-01` and
`ama-hammer-background-dispatch` pass.

## Previous change record for exact-head review supersession

### Summary

A newer authoritative exact-head review can supersede terminal closer history
when the remaining-retry branch would otherwise dispatch another hammer.
Selection reuses the existing daemon-only supersession rule. All live merge
predicates, strict-mode finding policy, attestation and lease checks remain.
Fixtures use synthetic repositories, heads and audit records.

Final comment-only remediation clarifies that unsuccessful supersession retains
the original stop or retry owner and action: R07 keeps closure-recovery ownership,
while R08 keeps hammer dispatch ownership.

### Interface changes

No new configuration, labels, checks or durable lifecycle states. The next-action
decision records the existing supersession evidence refs for R08 retries too.

### Verification

Each file ran separately through `cwp_dispatch.worker_validation`, with a
600-second bound and netguard:

- `node --test test/pr-next-action.test.mjs`: 283 passed.
- `node --test test/watcher-daemon-clean-merge.test.mjs`: 125 passed.
- `node --test test/watcher-claim-loop.test.mjs`: 161 passed.
- `npm run lint`: zero errors (152 existing warnings).
- `npm run typecheck:contracts`: passed.
- `bash demo/research-finding-walkthrough.sh`: passed, three byte-stable deliveries.

The full suite was not run on the host, as required by the dispatch.

Final comment-only documentation remediation re-ran the focused next-action
suite (283 passed), lint (zero errors, 152 existing warnings), contract typecheck
and offline walkthrough (three byte-stable deliveries); all passed using the
bounded runner with a 120-second limit per command. `git diff --check` also passed.

After ordinary deployment and the separately authorized service restart, SRE
must retain a natural terminal-stop → fresh clean exact-head review → daemon
merge receipt without a human merge. The companion rescue must report either
its merge action or a concrete reason and owner.
