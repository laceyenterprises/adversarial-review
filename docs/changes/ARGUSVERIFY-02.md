# Retry dependency-bot merges declined on a transient base read

## Summary

The dependency-bot adjudicator approved a bump, the merge step declined with
`live-base-unresolved` or `pr-base-moved`, and the job completed as
`needs_verification` with `merge-withheld-<reason>`. Nothing retried it, so the
PR's security check waited until the stall deadline turned it red.

`PRE_MERGE_BASE_DECLINE_REASONS` in `src/ama/daemon-decline.mjs` is now the one
list of pre-merge base declines. `isPreMergeBaseDecline` and the adjudicator's
retryable deferred reasons both use it, so the two modules cannot disagree.
Both reasons now keep the job pending under the shared ten-minute, 18-deferral
budget, like `lease-contended`.

Already-parked results: the existing completed-withheld recovery reopens a
result whose once marker is unspent when a fresh read shows the exact head open,
mergeable and green. Results parked before this change by a recovered attempt
carry a spent marker and were skipped. Selection now also reopens a result with
a spent marker whose reason is one of these base declines while its recorded
`lastAutoadjudicationAttempt.deferrals` is below the budget, and keeps that
count. The reopened job attempts the merge through the normal pending path in
the same pass. If that attempt is deferred again within the budget, `notBefore`
schedules the next retry. There is no separate sweeper.

Unchanged: semver-major `route-for-review`, `merge-withheld-not-eligible`,
Argus rubric verdicts, and every merge-path rule.

## Interface changes

New export `PRE_MERGE_BASE_DECLINE_REASONS`. No schema change.

## Verification

- `node --test test/dependency-bot-autoadjudication.test.mjs`: 107 pass, 0 fail.
  Five of the new tests fail against the unfixed adjudicator.
