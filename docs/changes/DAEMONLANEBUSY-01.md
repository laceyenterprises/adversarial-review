# DAEMONLANEBUSY-01 — a daemon decline that names no gate fact is retried

## Summary

A stored daemon decline holds R15 at `snapshot-refresh` until a gate fact (pr,
checks, reviews) changes. Lane state and identity evidence are not gate facts, so
two kinds of decline froze a clean, green PR:

- Lane or owner contention. A clean exact-head daemon merge that found the
  finalization lane held settled as `owner-operation-in-flight` (or
  `lease-contended`). Several reviews finish in the same minute, so this is
  ordinary contention.
- Identity reads. A merge settled `worker-identity-unresolved` with only
  `worker-observation-inconclusive` or `identity-read-transient`. Restoring the
  build completion and produced-head attestation afterwards changed no gate fact,
  so the PR sat at `snapshot-refresh` for hours.

Such a decline is now re-attempted by the normal daemon merge path, which
re-proves every predicate, including identity. The background attempt first waits
on the existing bounded, release-woken lane wait (HAMLANEWAIT-01). Each
re-attempt is counted in `daemonExecution.nonGateRetries`; after 3 the decline
takes today's path: identity handoff or park, `snapshot-refresh`, and the
`snapshot-refresh-no-progress` `needsOperator` escalation. A decline that fails a
gate predicate is unchanged, and a merge never happens without proven identity.

The identity-evidence fingerprint alternative was not taken: a fingerprint change
only resets the no-progress counter, it would not trigger the retry.

## Interface changes

- `runDaemonCleanMergeAttempt` accepts an optional `laneWaitMs`; only the
  background attempt passes it. Without it the lane probe is non-blocking.
- The queue runs one daemon attempt at a time per repository and base. The
  lane wait uses one quarter of the execution budget assigned on submission
  and closes its watcher when canceled. The live base must match the locked
  base after the wait and again at the merge subprocess boundary.
- `daemonExecution` gains `laneWaitExpired` (result `outcome: 'lane-busy'`) and
  `nonGateRetries` (re-attempts spent).
- `isNonGateDecline` and `NON_GATE_RETRY_LIMIT` in `src/ama/daemon-decline.mjs`
  name the retryable declines and the bound. The retry rides the existing
  background queue; the inline path owes no re-attempt.

No setting, gate, check, label or override is added. See the
[closure runbook](../RUNBOOK-ama-closure.md#lane-busy-daemon-merges-retry-daemonlanebusy-01).

## Verification

- `test/daemonlanebusy-01.test.mjs`: R15 and refresh-cycle behaviour for every
  non-gate decline, the bound, gate-predicate declines unchanged, two merges
  contending for one real lane lock, a wait that ends in the full merge path, and a
  wait that expires without running it, same-head retargets after the wait
  and before the merge subprocess, and per-lane capacity with cancellation.
- `test/adversarial-gate-status.test.mjs`: the background pass retries a busy
  settlement; an identity decline is retried and merges once identity evidence
  appears; an identity decline whose evidence stays absent fails closed on each of
  its 4 attempts and is then ordinary. Lease contention follows the same
  four-attempt bound. A load increase while queued cannot resize the wait
  beyond its share of the assigned execution budget.
- `test/closerretryrefund-01.test.mjs`, `test/daemon-next-action.test.mjs`,
  `test/watcher-ama-live-review-retry.test.mjs`: expectations for the reclassified
  declines.
