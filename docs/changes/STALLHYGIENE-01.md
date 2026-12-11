# A public-hygiene-held review is not awaiting first-pass review

## Summary

The "reviews stalled" pager fires when no review has posted within its
threshold while the count of open PRs awaiting first-pass review is above zero.
A review held by the public-hygiene scan stays `failed` with a
`[public-hygiene-hold]` message until its head changes, so it kept that count
at one or more and paged in every quiet window while the reviewers were
healthy. The hold already pages through its own `public_hygiene_hold` alert.

`SQL_COUNT_OPEN_AWAITING_FIRST_PASS_REVIEW` now excludes open PRs whose row is
`failed` with a failure message that starts with the hold's failure-class tag,
built from `PUBLIC_HYGIENE_HOLD_FAILURE_CLASS`. The oldest-admission timestamp
is derived from the same SQL and follows. Every other `failed` row is still
counted.

## Interface changes

None. The operator-hold count, the pager threshold, the debounce and the hold
itself are unchanged. No state, status, transition, alert or knob is added; the
`state-machines.json` projection fingerprint for `src/review-state-statements.mjs`
is refreshed because the statement text changed, with no state or edge change.

## Verification

- `test/review-freshness-wiring.test.mjs`: a held PR is not counted and the
  pager stays quiet; other failed rows (timeout class, no message) and a
  non-failed row carrying the hold text still count and still page; a new head
  re-arms the row through `requestReviewRereview` and the PR counts again.
  The three new cases fail on the previous SQL.
- `test/stall-count-excludes-malformed-title.test.mjs`, `test/operator-hold-counts.test.mjs`,
  `test/review-queue-depth-failover.test.mjs`, `test/reviewspillstall-01.test.mjs`,
  `test/watcher-dispatch-priority.test.mjs`, `test/review-freshness-detector.test.mjs`
  pass.
