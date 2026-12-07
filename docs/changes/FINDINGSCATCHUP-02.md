# FINDINGSCATCHUP-02: the catch-up cadence survives restarts

## Summary

FINDINGSCATCHUP-01 set a 24 hour claim cadence, but it lived in the ticker's
memory. Every watcher start claimed immediately, and a run stopped by the fleet
stop had already committed its claim without advancing the ticker, so the next
poll claimed again. One restart soon after a scheduled claim produced a second
batch, and a second full-CI PR, for several repositories on the same day.

The window is now durable and per repository. A scheduled (non-manifest) claim
takes a repository's findings only if that repository has no non-manifest batch
claimed within the claim interval (`ADVERSARIAL_FINDINGS_BATCH_INTERVAL_MS`,
default 24 hours). The check reads `finding_batches` inside the claim's
immediate transaction.

## Interface changes

- Migration `20261206_findings_batch_claimed_at.sql` adds nullable
  `finding_batches.claimed_at`, written on insert from the claim clock. Legacy
  rows are backfilled with the end of their `day`, capped at migration time; this
  can only delay a claim.
- `claimFindingBatches` and `runFindingBatches` accept `intervalMs` (default
  `findingBatchOptions(env).intervalMs`). `createFindingBatchTicker` already
  forwarded it. No new environment variable, gate, check or label.
- The ticker runs a full pass hourly, or at the claim interval if it is shorter.
  Repositories with newly eligible work can claim on the next pass. Stopped
  runs retry on the next watcher poll.
- Manifest claims bypass the window and use the wall clock for `claimed_at`
  when the supplied clock is invalid. A released finding waits for its
  repository's next window and retains its attempt suffix.

## Verification

Offline, synthetic store:

- `npm test -- test/findingscatchup-02.test.mjs` covers durable claim windows,
  including a running ticker after a restart, newly active repositories, the
  migration-time cap, and invalid clock handling for manifests and scheduled claims.
- Existing tests that re-claimed a repository at the same instant now advance the
  claim clock past the window: `test/findings-batch.test.mjs`,
  `test/findings-batch-grades.test.mjs`, `test/findingscatchup-01.test.mjs`.
- `npm test -- test/watcher-closure-latency.test.mjs` passed in the targeted
  Node 22 run. The startup budget now includes the 37th migration and still
  checks the probe count for each migration and the steady-state closure read
  budget.
