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
