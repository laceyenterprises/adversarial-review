# BUDGETPARK-01: a suppressed, budget-exhausted PR parks once

Census Pass 3 (`docs/assessments/ARCHITECTURE-CENSUS-2026-12-08.md` §3).

## Summary

- The background hammer launch gate's `closure-decision-mismatch` branch now
  carries a `decisionMismatch` payload (selected/resolved key and generation,
  `resolvedAction`, `resolvedReason`, plus the new `resolvedRow` and
  `resolvedActor`), and the `AMA hammer background dispatch settled` line prints it.
  A replay of agent-os#12262's `214efb9c` shape through the real closer
  (`test/budgetpark-01-replay.test.mjs`) logs `R07-stop` / `closure-recovery` /
  `retry-exhausted`, with the incident's
  `supersession-not-fired:reselected:R10-conflict:conflict-rebase` evidence ref.
  The census's code-read claim holds.
- The early return in `maybeDispatchAmaClosureFor` now also fires when the
  retry-cap ledger is already suppressed (`ownerCap.alreadySuppressed ||
  ownerCap.lifetimeAlreadySuppressed`), not only for a repairable audit stop.
  A suppressed spent budget returns `closure-retry-exhausted` /
  `closure-lifetime-exhausted` without a queue submission.
- Deleted the `hammer-retry-cap-exhausted` / `hammer-lifetime-cap-exhausted`
  write-back in `observeClosureResult`. If the closer first detects exhaustion
  during execution, the refusal retains the previously selected actor. The next
  pass selects again using the retry-cap ledger.

## Interface changes

- `closureDecisionMismatchDetail(selected, fresh)` is exported from
  `src/ama/closure-next-action.mjs`; `decisionMismatch` gains `resolvedRow` and
  `resolvedActor`. No merge predicate, selector or page-once behavior changed.

## Open finding: the widened condition does not reach #12262

The condition requires an *already suppressed* ledger, but suppression is written
only by the closer (`suppressHammerRetryCapExhaustion`), and the closer is not
reached while the launch gate refuses the `R07-stop` decision. Read-only on the
deployed host (2026-12-08): the ledger for agent-os#12262
(`hammer-retry-cap/laceyenterprises__agent-os-pr-12262.json`) has
`attemptCount: 4`, `suppressed: false`, `lifetimeSuppressed: false`,
`alertedAt: null`; 2 of the 34 PRs with a `closure-decision-mismatch` settle in
the current watcher log have a suppressed ledger (40 of 614 lines). The
replay's unsuppressed case still logs the mismatch every pass, and the first
test in the replay file asserts that on purpose. Closing that needs either a
first pass that runs the closer's suppression or dropping the suppression
requirement; both change what the ticket pinned, so neither is in this change.

## Verification

- `node --test test/budgetpark-01-replay.test.mjs test/closer-next-action.test.mjs`:
  the two suppressed-ledger cases fail without the widened condition and pass
  with it.
- Non-test net lines: see the PR body.
