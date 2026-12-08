# ADVISORYSETTLE-02: the settled advisory re-review is also the identity the findings capture checks

## Summary

ADVISORYSETTLE-01 lets the gate settle on a posted re-review that answers a
completed job's request. The daemon's findings capture reads settled-review
evidence from a different place: `resolveSettledReviewVerdict`. That resolver
knows nothing of carry-forward or rebase currency, and it can fall back to the
completed job's body. The gate could therefore read `review-settled` while
`reviewedHeadSha`, `evidenceVersion` and the blocker counts described other
evidence, and `captureReadyFindings` threw `findings-capture-not-current`
every tick.

`buildAdversarialGateSnapshot` now takes the settled-review evidence from the
same capture the gate settled on (`postedReReview`, found by
`findCapturedReviewerPassForHead` with the request/posted/captured ordering
ADVISORYSETTLE-01 added). From that body it derives the verdict, the
`evidenceVersion` (sha256), `reviewedHeadSha` (the capture's head), and the
blocker classification including `nonBlockingFindingCount`. No second
resolver is added.

## Reproduction (synthetic)

A completed job on head 1 with a requested re-review. A posted row on head 2
with a `post-fix-review` reason, plus a first pass on head 1 and a re-review on
head 2, both captured. A recorded carry-forward from head 2 to a live head 3.

Before the change, for the live head 3:

- the resolver returned `verdict: ''`, `reviewedHeadSha: <head 2>`, no
  `evidenceVersion`;
- the gate snapshot carried the same values while the gate decision read
  `review-settled`;
- `captureReadyFindings` threw `findings-capture-not-current`.

After: `verdict: 'comment-only'`, `reviewedHeadSha: <head 2>`, `evidenceVersion`
equal to the sha256 of the re-review body, and the capture succeeds.

A live head equal to the row's reviewed head already resolved correctly and is
pinned by the same tests as a regression.

## Unchanged

- `captureReadyFindings` and its currency check.
- Strict mode, merge-authority rules and review strictness.
- A re-review that has not posted yet, or that posted and was captured before
  the request, is not answered, so `postedReReview` stays null, the gate reads
  `rereview-queued`, and no evidence is replaced.
- Both caller-supplied `liveHeadReview` and the live review reconciliation for
  cross-head hammer withdrawals retain authority over the settled evidence.
  Failed reconciliation leaves closure blocked.
- No new knob, label, check or job state.

## Verification

`test/advisorysettle-02.test.mjs`: the carried-head reproduction, the daemon
reaching its merge decision on the exact-head shape, the not-yet-posted and
posted-before-request cases, a same-head edit of the posted review changing
`evidenceVersion` and forcing re-capture, and a posted Request-changes
re-review keeping its own evidence. The suite also covers caller-supplied
live review evidence and cross-head withdrawal reconciliation with a blocking
live review or a missing authoritative review. Run with
`test/advisorysettle-01.test.mjs`.
