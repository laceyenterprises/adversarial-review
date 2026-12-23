# REPAIROBSERVE-01: observe a pending repair epoch under exhausted ownership recovery

## Summary

- When `recoverOverdueOwnership` returned an outcome, the watcher pass ended
  before `reconcileRepairOwner`, the only call that observes a pending repair
  epoch. An epoch whose dispatch failed before launch never got an `ownerState`,
  so the closure sweep never selected it and the PR went silent. The
  recovery-owned exit in `src/pollonce-phases.mjs` now observes the epoch first.
  Repeated absence can page while retaining custody. Retirement still requires
  the existing custody and evidence checks.
  A corrupt ledger or busy writer logs and defers only this subject. The pass
  still returns `['ownership-recovery', 'watcher-recovery']` and admits nothing.
- The orphan watchdog (`src/ama/orphan-watchdog.mjs`) treated a hammer refusal
  with reason `repair-in-place-owned` as a spent attempt, so two of them reached
  `recovery-exhausted`. That refusal is now a wait owned by the repair epoch's
  lifecycle: it refunds its attempt and does not page, including on an overdue
  closure-recovery decision. Every other reason is accounted and paged as before.
  `isOrphanRecoveryWait` is unchanged, so closure routing keeps its own handling.

## Interface changes

None.

## Verification

- `node --test test/repair-owned-refusal.test.mjs test/recovery-deadline.test.mjs`
  passes, including the new REPAIROBSERVE-01 cases. The new watchdog cases fail
  on the base source.
- `test/watcher-claim-loop.test.mjs` passes. The new cases run the real
  `reconcileRepairOwner` against a synthetic launchless epoch and fail on the
  base source.
