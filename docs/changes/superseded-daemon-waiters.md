# Withdraw superseded daemon merge waiters

## Summary

A PR published a replacement head and passed its required checks. The
previous head's reservation remained first in the merge lane with no holder
and a live watcher PID. The next contender acquired after the obsolete
registration was removed through the native compare-and-remove API.

The posted-review reservation wrapper withdraws old heads only after
candidate evaluation reaches its scope. A completion evaluation can return
`completion-head-moved` before entering that scope, and a replacement can
remain outside posted-review evaluation entirely. The watcher lifecycle
poll already reads persisted reservations independently of candidate
evaluation but had a removal predicate only for a terminal PR at the
registered head.

The lifecycle poll now also compares a verified GitHub open head to each
daemon reservation for the same repository, PR and base. A different full
SHA authorizes native `expectedWaiter` removal. A conditional cache entry
requires successful GitHub revalidation. Same-head registrations, ordinary
contenders, unreadable and ambiguous evidence, concurrent refreshes and the
holder retain custody. Terminal cleanup still requires an exact head match.
The same-head stacked-base hold path keeps its retry accounting
and FIFO behavior. [Terminal cleanup](https://github.com/laceyenterprises/adversarial-review/pull/1873) · [Same-head hold and backoff](https://github.com/laceyenterprises/adversarial-review/pull/2273)

## Interface changes

The internal polling adapter reports when the open PR response is bound to
the requested GitHub repository and PR. There is no durable schema change.

## Verification

- On `origin/main` at `9e14adf7ec4432c9de15340f7617abd98257b741`,
  `npm test -- test/terminal-daemon-waiters.test.mjs` failed the new
  watcher lifecycle reproduction. The next contender was blocked with no
  holder, and the obsolete waiter survived the poll despite the exact open
  head mismatch. The 13 existing cases passed.
- The fixed fixture calls the production lifecycle orchestration and GitHub
  polling adapter with an isolated store and a synthetic response. It checks
  that the next eligible closer acquires while the live PID, the replacement
  head's waiter, and surviving FIFO order are preserved. Other focused cases
  exercise a same-millisecond refresh, a live holder, incomplete or
  contradictory evidence, and failed versus successful cache revalidation.
- `npm test -- test/terminal-daemon-waiters.test.mjs
  test/daemon-waiter-lifecycle.test.mjs test/ama-merge-lease.test.mjs
  test/ghbudget-01.test.mjs test/pr-lifecycle-triage-retry.test.mjs
  test/watcher-claim-loop.test.mjs` passed all 354 tests.
- ESLint reported zero errors. Contract typechecking, the offline
  research-finding walkthrough and `git diff --check` passed.

Runtime acceptance remains a read-only observation after ordinary reviewed
rollout. This worker did not change the live queue, merge the incident PR,
deploy source or restart a service.
