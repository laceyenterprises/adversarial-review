# Recover a PR head whose CI never started

## Summary

A head with zero check runs, zero external statuses and zero workflow runs used to
wait forever: every consumer correctly read `checks-pending`, and the expired
next-action deadline was only logged. `src/ci-recovery.mjs` now gives such a head
one trigger recovery after the observer bound from the later of the head commit
date and the first eligible observation, and reports a head that still has no
CI once.

## Interface changes

- New export `recoverMissingCi` in `src/ci-recovery.mjs`, called from the closure
  pass beside infrastructure recovery under the same kill switch.
- New `missing-ci:` reservation identity in `data/ci-recovery/` and a
  `missing-ci-after-recovery` operator-decision page. No new knob, check, gate or label.
- The bound reuses `AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS`; the post-recovery
  window reuses `CLOSURE_RECOVERY_DEADLINE_MS`.
- The trigger is a close and immediate reopen of the PR, which re-emits the
  `reopened` pull_request event without changing the head SHA. This briefly
  changes the open state; it is unavoidable because every other trigger either
  changes the head SHA or runs arbitrary workflows. Recovery requires a live
  open, non-draft, mergeable PR and an active workflow. It records an
  acknowledged close, retries transient reopen errors and pages if reopening
  still fails. Older aliases and interrupted page reservations preserve the
  same recovery budget.
- If GitHub does not acknowledge a close, recovery records `close-unconfirmed`
  before paging for operator inspection. Later passes keep that head's budget
  held without querying GitHub or retrying the close.
- Nothing marks checks passing, merges, or changes review policy.

## Verification

- `npm test -- test/cinotrigger-01.test.mjs test/closer-next-action.test.mjs test/ci-recovery.test.mjs test/ci-recovery-state-root.test.mjs test/ci-recovery-regressions.test.mjs test/pr-next-action.test.mjs` passed.
- `npm run lint` reported zero errors.
