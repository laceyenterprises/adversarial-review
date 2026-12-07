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
- `src/ama/closure-refresh-loop.mjs`: a spent `snapshot-refresh` wait is
  released once per (head, revision) for a clean, green, mergeable PR.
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
