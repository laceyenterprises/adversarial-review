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
- The ticker keeps `next` as a fast path only. A stopped run leaves it alone so
  the next poll still submits the batches the run claimed.
- Unchanged: manifest claims (they ignore the window and never start one),
  hourly collection and publication, grouping by repository, chunking by batch
  size within one claim, and the released-finding attempt suffix. A released
  finding waits for its repository's next window.

## Verification

Offline, synthetic store:

- `node --test test/findingscatchup-02.test.mjs`: 7 pass. Against the previous
  claim code the restart, stopped-run, aged-window and interval cases fail.
- Existing tests that re-claimed a repository at the same instant now advance the
  claim clock past the window: `test/findings-batch.test.mjs`,
  `test/findings-batch-grades.test.mjs`, `test/findingscatchup-01.test.mjs`.
