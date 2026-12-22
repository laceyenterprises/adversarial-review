# PR progress stall ownership and alert identity

## Summary

Merge-eligible terminal heads use a 60-minute grace period while owned. An
unowned head or an unreadable ownership record uses the existing threshold,
which defaults to 10 minutes. The flag includes the owner, reason and applied
threshold.

## Interface changes

Progress-stalled alert IDs carry the repository and PR number alongside the
per-head hash. Sentinel can coalesce successive heads of one PR, and the
outbox still honors receipts written with the previous ID.

## Verification

`npm run lint` passed.

Offline regressions cover the 10- and 60-minute thresholds, unreadable
ownership, existing live PR revalidation, legacy receipts, and Sentinel
normalization across repositories, PR numbers and heads.
