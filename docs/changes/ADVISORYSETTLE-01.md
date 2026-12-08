# ADVISORYSETTLE-01: a posted settled advisory re-review settles the gate

## Summary

A completed follow-up job with `reReview.requested === true` is a request. The
adversarial gate now treats it as fulfilled once the review row is `posted` on
the current head with `posted_at` after `reReview.requestedAt` (falling back to
the job's `completedAt`; no timestamp, no fulfilment). The gate then reads the
posted review's body, taken from the captured reviewer pass for that head (or the
row body when a caller supplies one), instead of the job's older Request-changes
body.

Before, a Comment-only re-review with only non-blocking findings wrote no
follow-up job (`createFollowUpJob({ skipSettledAdvisories: true })`), so the
completed job stayed the latest record and the gate answered `rereview-queued`
indefinitely, which also kept the daemon from reaching its findings capture.

## Interface changes

- `buildAdversarialGateSnapshot` returns `postedReReview: { body, headSha } | null`.
- `pickAdversarialGateStatus` accepts `postedReReview`.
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

`node --test test/advisorysettle-01.test.mjs` plus the gate, follow-up-jobs and
daemon-clean-merge suites. The gate replay fails on `origin/main`.
