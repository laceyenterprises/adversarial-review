# ADVISORYSETTLE-01: a posted settled advisory re-review settles the gate

## Summary

A completed follow-up job with `reReview.requested === true` is a request. The
adversarial gate treats it as fulfilled when the review row is `posted` after
`reReview.requestedAt` (falling back to the job's `completedAt`) and its body is
available. The row can cover the live head directly, through a recorded
carry-forward, or through verified rebase currency. The gate uses the posted
review's body for both the verdict and operator waiver classification. It takes
that body from a capture on the reviewed head dated after the request, with the
row body as a fallback when the caller supplies one.

Before, a Comment-only re-review with only non-blocking findings wrote no
follow-up job (`createFollowUpJob({ skipSettledAdvisories: true })`), so the
completed job stayed the latest record and the gate answered `rereview-queued`
indefinitely, which also kept the daemon from reaching its findings capture.

## Interface changes

- `buildAdversarialGateSnapshot` returns `postedReReview: { body, headSha } | null`,
  where `headSha` identifies the reviewed commit.
- `pickAdversarialGateStatus` uses `postedReReview` when its SHA matches the
  reviewed commit that covers the live head.
- No new knob, label, check or job state. Strict mode, capture requirements and
  merge predicates are unchanged; no job is written and no round budget moves.

## Other readers of `reReview.requested`

Unchanged and still correct: the settled-review resolver (it already queries the
job for the current head, so the H1 job is not its latest), the pending-row
re-review branch, the HAMFINAL hammer-adjudication guard (a posted Request
changes still takes `blocking-review`), the merge-agent reviewer-timeout gate
(needs an exhausted reviewer failure, so no posted review), the retrigger label
(operates on the job file, which is untouched) and the publication writers.

## Verification

`test/advisorysettle-01.test.mjs` covers the exact-head advisory replay, the
daemon's findings capture, carried and rebased heads, mismatched capture heads,
older same-head captures, and waiver classification during status publishing.
`test/hammer-controller.test.mjs` checks that an external SIGTERM ends the
controller round without a publishable deferral. Its fixture marks validation
as ready to continue only after a successful validator exit.
