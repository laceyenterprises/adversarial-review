# BUDGETPARK-03: park on the selector's R07-stop, not on a suppression flag

Follow-up to BUDGETPARK-01 (#2308), which parked only when the retry-cap ledger
was already suppressed. Suppression is written only by the closer, which never
runs for an `R07-stop` decision, so the loop (about 4,200
`closure-decision-mismatch` lines a week) survived.

## Summary

- The early return in `dispatchAmaClosureFor` now fires on the selector's decision
  alone: row `R07-stop` with reason `retry-exhausted` or `lifetime-exhausted`.
  The `isRepairableNoMerge(recordedStop)`, `ownerCap.alreadySuppressed` and
  `ownerCap.lifetimeAlreadySuppressed` preconditions are deleted.
- The page is `escalateClosureBudget`'s (one page per head, atomic). The closer
  is no longer reached for this decision, so its one-shot cap alert is not used here.
- The `decisionMismatch` log payload from #2308 stays.

## Must not change

No merge predicate changed. Rows above R07 still win because the selector picks
them first; the PR is parked and paged, never merged by this path.
Census Pass 2 (merging clean exact-head heads after the budget is spent) is a
pending operator decision and is not part of this change.

## Verification

- `test/budgetpark-01-replay.test.mjs`: the #12262 `214efb9c` replay with an
  unsuppressed ledger parks on the first pass, pages once, and never asks the
  queue (it fails on the pre-change code); the suppressed cases still park; a
  head with budget left still reaches the queue.
- `test/dirtyown-02-replay.test.mjs`: the #7330 spent-budget replay now parks in
  closure (`recovery-exhausted` / `closure-retry-exhausted`) instead of reaching
  the closer's `hammer-retry-cap-exhausted` refusal.
