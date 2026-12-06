# DAEMONLANEBUSY-01 — a daemon merge that meets a busy lane retries

## Summary

A clean exact-head daemon merge that found the finalization lane held settled as
`owner-operation-in-flight`. The next-action table then held R15 at
`snapshot-refresh`, so a clean, green PR waited for a gate change and could
escalate through `snapshot-refresh-no-progress`. Several reviews finish in the
same minute, so this was ordinary contention.

The background daemon attempt now waits on the existing bounded, release-woken
lane wait (HAMLANEWAIT-01) before it runs the unchanged merge path, which
re-proves every predicate. A busy settlement that did not wait is retried for the
same PR and head, and it neither holds R15 nor counts as refresh debt. When the
wait expires, the decline is stored with `laneWaitExpired` and takes today's
refresh path. Other decline reasons are unchanged.

## Interface changes

- `runDaemonCleanMergeAttempt` accepts an optional `laneWaitMs`; only the
  background attempt passes it. Without it the lane probe is non-blocking.
- `daemonExecution` gains `laneWaitExpired` when the result carried
  `outcome: 'lane-busy'`.
- `isLaneBusyDecline` in `src/ama/daemon-decline.mjs` names the unwaited decline.

No setting, gate, check, label or override is added. See the
[closure runbook](../RUNBOOK-ama-closure.md#lane-busy-daemon-merges-retry-daemonlanebusy-01).

## Verification

- `test/daemonlanebusy-01.test.mjs` (13 tests): R15 and refresh-cycle behaviour,
  other reasons unchanged, two merges contending for one real lane lock, a wait
  that ends in the full merge path, and a wait that expires without running it.
- `test/adversarial-gate-status.test.mjs`: the background pass retries a busy
  settlement and records no refresh debt; an expired wait is not retried.
