# Merge-base comparison for local validation failures

## Summary

The closer replays failed checks from a completed local mirror battery on a
private scratch checkout of the PR's merge base. Matching command exit sequences
and complete failure output without known setup faults qualify the check as
`baseline-red`. When those are the only failures and the battery has settled,
legacy closure can publish and continue to required GitHub checks for the exact
candidate head. An existing custody redrive can use the receipt to certify a
restored candidate for publication and review handoff. A base pass, timeout,
unavailable evidence or queue-v2 routing preserves the candidate failure.

Replay normalizes checkout and scratch roots and recognized TAP and pytest
durations in complete diagnostics. Base checkout setup uses the remaining
validation deadline, and declined comparisons log a reason. The candidate
failure receipt is finalized before replay. The controller verifies drain
after a replay timeout so a slow base check can return the candidate's failure.
Mixed comparisons use the standard validation receipt finalizer.

## Interface changes

The validation receipt records each `baseline-red` check, its candidate and
base results, and the merge-base SHA. The legacy merge audit carries these results
to the closing comment for the exact merged head. Revalidation clears any
previous disclosure for the same head in the run directory.

## Verification

- `node --test` on the affected validation, custody, CI gate and closing-comment
  files completed with 403 passing, one environment-dependent skip and no failures.
  Focused tests also passed for selective replay, publication to a pending
  exact-head CI gate and disclosure after a successor merge.
- `npm run lint` completed with zero errors.
- `npm run typecheck:contracts` passed.
