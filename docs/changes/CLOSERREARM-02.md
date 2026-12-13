# CLOSERREARM-02: a closure lifetime spent under older closer revisions gets one bounded re-arm

## Summary

CLOSERREARM-01 re-arms a spent retry budget when the closer's code changes but
keeps the lifetime ceiling. A closer defect could still spend a PR's whole
lifetime, leaving it stranded after the fix: the next-action decision stayed
`R07-stop` / `lifetime-exhausted`, `hq merge-agent rescue --apply` decided
`dispatch-closer` and then refused with `closure-lifetime-exhausted`, and the page
advertised an operator re-drive that no tool performs (`npm run reset-pr` does not
touch the retry-cap ledger). The lifetime now gets one fresh attempt per
(PR, closer revision), recorded in the existing receipt table.

## Interface changes

- `src/ama/hammer-retry-cap.mjs`: `closerRevisionLifetimeRearmKey`,
  `rearmLifetimeOnCloserRevision` and `rearmCloserRevisionBudgets` (the per-head
  grant, then the lifetime grant). `evaluateHammerRetryCap` reports
  `closerRevisionLifetimeRearmApplied` (and `closerRevisionRearmApplied`) for a
  pending receipt. A charge consumes it and records `consumedHeadSha`.
  `closerRevisionRearms` gains `lifetime:<revision>` receipts with
  `scope: lifetime`; no second store.
- `src/ama-closure-orchestration.mjs`, `src/ama/dispatch-closer.mjs`: both entry
  points call `rearmCloserRevisionBudgets`, so the pass, the next-action decision
  and a rescue apply read one cap evaluation.
- `src/ama/closure-budget-escalation.mjs`: the `closure-lifetime-exhausted`
  `recommendedAction` (`CLOSURE_LIFETIME_NEXT_ACTION`) names the next closer
  revision and a new reviewed head, not an operator re-drive. The retry-exhausted
  text is unchanged.
- No configuration, check, gate, guard, label or workflow. The lifetime ceiling
  value, round budgets, merge predicates, strict-mode policy, leases, the
  queue-owner lock and identity and attestation requirements are unchanged; the
  re-armed attempt is an ordinary closer dispatch that proves everything again.

Eligibility: lifetime spent; running revision known and different from the
revision on every unrefunded-lifetime charge (and those charges are exactly the
counted ones); no receipt for (PR, running revision); no consumed lifetime receipt
names the current head. A later grant supersedes pending lifetime receipts.
A recovered charge consumes its original grant after supersession, so a
pending replacement only applies on an uncovered head. Dispatch rechecks a
lifetime re-arm under the closer intent lock before proceeding. A charge with
no revision re-arms nothing. The grant is per PR, so head churn cannot multiply it.

## Worst-case spend

One extra attempt per stuck PR per distinct deployed closer revision, and none on
a head already covered by a consumed lifetime re-arm. A PR that stays on one head gets
exactly one extra attempt, however many revisions deploy after it. N deploys in a
day bound a PR to N extra attempts, and only when its head changes between them.

## Verification

Offline, synthetic store: `node --test test/closerrearm-02.test.mjs` (13 tests:
lifetime spent under A re-armed once under B through the pass, the next action and
a rescue apply; no second re-arm under B; none when a counted charge has no
revision; none under C after the B attempt ended on the same head; one under C
after the head changed; the page text). The pass, next-action and rescue tests
failed on unmodified main with `closure-lifetime-exhausted` before the change.
`test/closerrearm-01.test.mjs` and the neighbouring retry-cap, closer-next-action,
closer retry-refund and pr-next-action suites are unchanged and pass.
