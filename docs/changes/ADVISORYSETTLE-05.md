# ADVISORYSETTLE-05: the findings-capture identity recognises the GitHub adapter's redaction marker

## Problem

The gate verifies a comment-only review from the live body. That body comes from
the GitHub adapter's `pull-request-review-bodies-for-head` read
(`readReviews` → `fetchReviewBodiesForHead` → `readAdapterReviewBodiesForHead`).
The adapter replaces every secret-shaped span it emits with the literal
`[REDACTED]`. The captured pass (`body_md`) holds GitHub's original text, so a
review whose prose contains a secret-shaped identifier never matched
`resolveFindingsCaptureIdentity`'s "equal up to CRLF/LF" rule. A clean, green PR
deferred `findings-capture-pending` on every tick with
`findings-capture-not-current: version-mismatch` naming the same head on both
sides.

## Reproduction (synthetic)

`test/advisorysettle-05.test.mjs` drives the real closure orchestration and the
real `runDaemonCleanMergeAttempt` through `captureReadyFindings` (the
ADVISORYSETTLE-04 harness). The live review is served by the adapter's
`pr-reviews` read through the real `fetchReviewBodiesForHead` adapter branch; a
`gh api` read is an unexpected call. The captured pass holds an obviously fake
`github_pat_`-prefixed placeholder, and the adapter serves it as `[REDACTED]`
(the test replaces the literal span; the adapter's patterns are not copied).

On unmodified main, one redaction, two redactions, and a redacted body with CRLF
line endings each deferred with `version-mismatch (expected head bbbbbbbb version
<digest of the redacted body>; found head bbbbbbbb version <digest of the
capture>)`, and the resolver-level matching test failed. The six fail-closed tests
passed on main and still pass.

## Change

`src/findings-backlog.mjs` only. `resolveFindingsCaptureIdentity` now accepts the
verified body as the captured pass when the two match up to CRLF/LF line endings
with each literal `[REDACTED]` in the verified body standing for exactly one
non-empty span of the capture that contains no whitespace. Matching is anchored
and in order, and every other character is exact. The matcher carries the
reachable capture offsets forward in ascending order, so an ambiguous split
(adjacent markers, a literal that also occurs inside the span) is decided without
backtracking and each marker sweeps the capture once.

The returned identity is unchanged: the capture's head and `sha256(body_md)`.
There is no second resolver, no copy of the adapter's secret patterns, and no
unredaction; the adapter is untouched.

## Still refused (`version-mismatch`)

- any edit elsewhere in the body, with or without a redaction;
- a newer review (it is a different body);
- a `[REDACTED]` that would stand for whitespace, a line break or an empty span;
- a capture holding a literal `[REDACTED]` the verified body does not carry;
- text before or after the matched span (matching is anchored at both ends).

The gate's verdict and blockers still come from the live body; a newer redacted
Request changes still blocks before the daemon attempt. Strict mode, the
fail-open guard and every merge check are unchanged. No knob, config key, check,
label or workflow.

## Docs

`docs/RUNBOOK-ama-closure.md` (findings capture paragraph) states the marker
rule in place.
