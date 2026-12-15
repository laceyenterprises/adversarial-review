# Close advisory-only reviews after the remediation budget

## Summary

A prior final-push handoff yields to a settled review on the current head
once the remediation budget is spent and the repository defers advisories.
The daemon merges under the shared lease and captures the advisories for
batched follow-up. An unreadable Blocking section keeps the review ineligible.

## Interface changes

The hammer records a `published-awaiting-exact-head-review` AMA attempt on
the confirmed published head, bound to its launch. The audit's status
projects `superseded` and the PR stays open for review.

## Verification

`node test/run-tests.mjs test/pr-next-action.test.mjs test/watcher-daemon-clean-merge.test.mjs test/hammer-review-handoff.test.mjs test/closergates-01.test.mjs`
ran under netguard with 456 passing tests and two skips. The routing regression
selected `suppressed-final-push` on the base code. The fixed path merged the
reviewed SHA under the shared lease and retained the advisory in the backlog.
Scoped ESLint, contract type checking, and data model catalog validation passed.
