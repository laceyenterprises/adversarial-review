# RDXCOMMENTONLY-01: remediate Comment-only reviews where no merge path exists

## Summary

Deferring non-blocking findings to the backlog assumes an autonomous merge path
will land the PR. In a repository listed in
`roles.adversarial.merge_authority.disabled_repositories` nothing merges, yet the
settle decision still treated a Comment-only review with non-blocking findings
as settled clean. No remediation round was queued and the PR had no owner.

`resolveMergeAuthorityStrictMode` (`src/ama/effective-policy.mjs`), the resolver
behind `isSettledReviewJob`, now also returns strict when merge is disabled for
the job's repository. It reads the same `disabledRepositories` list and matcher
(`isMergeDisabledForRepository`) that the daemon merge uses. Such a review is not
settled, so the normal automatic remediation round is queued.

## Interface changes

None. No configuration key, domain value, gate, label or veto was added.

Unchanged: repositories with merge authority, blocking findings, zero-finding
reviews, round ceilings and every merge decision. This change only adds a
remediation owner; it never blocks or vetoes a merge.

## Verification

- `node --test test/rdxcommentonly-01.test.mjs test/strict-settled-remediation.test.mjs`:
  all pass. The two disabled-repository cases fail without the change.
- `npm run lint`: 0 errors. `npm run typecheck:contracts`: clean.

## RDXCOMMENTONLY-02: single-review jobs in a repository without merge authority

SINGLEREVIEW-01 creates a super-small PR's job "born exhausted" (`currentRound =
maxRounds`) and stops it at claim with `single-review: ... handing to the hammer
without remediation`. Where merge authority is disabled for the repository no
hammer exists, so that stop left the PR with no owner.

`isMergeDisabledForJobRepository` (`src/ama/effective-policy.mjs`) reads the same
policy loader and `isMergeDisabledForRepository` matcher as RDXCOMMENTONLY-01. For
such a repository the job is no longer born exhausted and the claim-time
single-review stop is skipped, so the job takes its normal automatic remediation
round. A proven worker publication ends the automatic review loop for that exact
head and leaves the PR with the operator. Independent tenure and explicit
handoffs retain their review paths. The stored `maxRounds` and non-blocking cap
still govern claim. Only the historical `single-review:` stop reason earns
single-review ledger credit. A default code-PR domain ID falls back to the
recorded PR domain for policy lookup. Unavailable policy leaves the repository
treated as merge-enabled.

Verification: `node --test test/rdxcommentonly-02.test.mjs test/single-review.test.mjs
test/rdxcommentonly-01.test.mjs`, `npm run lint`, `npm run typecheck:contracts`.
