# ADVISORYSETTLE-04: derive the findings-capture identity once, from the captured pass on the live head

## Summary

ADVISORYSETTLE-01, -02 and -03 each corrected one derivation of the evidence the
daemon's `captureReadyFindings` compares (`reviewState.headSha`, and
`refusalReviewVersion || settledReview.evidenceVersion`) and tested it in
isolation. Clean PRs still logged `capture deferred: findings-capture-not-current`
and the refusal named no predicate. This change names the predicate, derives the
capture identity in one place after the gate, and lets the published gate settle
a first pass from its captured body.

## Reproduction (synthetic)

`test/advisorysettle-04.test.mjs` seeds a scratch reviews.db with synthetic rows
and stubs GitHub at the `gh api` reviews read (the real review-list reader runs).
It drives `maybeDispatchAmaClosureFor` (both snapshot builds, the live-review
reconcile, `reviewState`) and the real `runDaemonCleanMergeAttempt` through
`captureReadyFindings`.

- **Shape A** (family X first pass on head A requested changes, now a DISMISSED
  review; family Y comment-only re-review on live head B, a COMMENTED review, row
  on B): with a byte-identical live body the capture **proceeded on main**; this
  offline reproduction did not fail. The one variant that fails on main is an
  older-head pass captured after the re-review: **head-mismatch** (expected B,
  found A). That one still refuses, deliberately (see below).
- **Shape B** (one comment-only first pass on the live head, no follow-up job,
  row with no body): with a byte-identical live body the capture also
  **proceeded on main**. With the live body served with CRLF line endings, as
  GitHub serves it, the capture failed on main with **version-mismatch**: with
  no follow-up job the -03 override never runs, so the version was the digest of
  the CRLF body, not of the LF-normalized capture. In the same shape the
  *published gate* was `pending` / `awaiting-ledger` on main, because
  `pickAdversarialGateStatus` read only the row's body while the closer's
  resolver already settled from the captured pass.

Both byte-identical shapes therefore did not reproduce the production failure
here. What the change does is make the refusal name its predicate, so the next
production line says which check failed, and remove the parallel derivations
that could disagree.

## Change

- `src/captured-reviewer-pass.mjs` (new, no imports): the one SQL for "the
  captured first-pass or re-review". `readCapturedPassForHead` is what
  `findCapturedReviewerPassForHead` (the gate) now calls; `readLatestCapturedPass`
  is the same filter without the head, which is what the backlog's candidates
  view reads.
- `src/findings-backlog.mjs`: refusals keep the message prefix
  `findings-capture-not-current` and the plain `Error` class, and add the
  predicate (`no-captured-pass`, `head-mismatch`, `missing-version`,
  `version-mismatch`) with 8-character prefixes of the expected and found head
  and version. New `resolveFindingsCaptureIdentity` returns `{ headSha, version }`
  from the captured pass on the reviewed head, and only when the body the gate
  verified (`settledReview.reviewBody`) is that pass's body up to CRLF to LF.
- `src/daemon-clean-merge.mjs`: the capture is called with that identity, after
  the gate.
- `src/adversarial-gate-status.mjs`: `pickAdversarialGateStatus` settles a
  no-follow-up-job first pass from the captured pass on the reviewed head when
  the row carries no body (same `normalizeEffectiveReviewVerdict` as
  `review-settled`).

### Why the gate settles, rather than the daemon declining to capture

The closer's resolver (`resolveSettledReviewVerdict`) already settled shape B
from the captured pass and the daemon already ran; only the published gate
disagreed. Settling it there removes the disagreement; declining capture on an
unsettled gate would have left two verdicts for one head.

### Derivations deleted and kept

- Replaced: the daemon's capture version fallback
  `reviewState.refusalReviewVersion || settledReview.evidenceVersion`. The
  daemon passes `reviewState.headSha` and `gateSnapshot?.settledReview?.reviewBody`
  to `resolveFindingsCaptureIdentity` to derive the capture identity.
- Deleted: the
  ADVISORYSETTLE-03 substitution of the capture's digest into
  `settledReview.evidenceVersion` (it existed only to feed the capture).
- Kept: `settledReview.evidenceVersion` / `refusalReviewVersion` now always
  digest the body the verdict came from. The hammer-stop inputs
  (`hammerStopInputs`) use them to see a same-head review edit. The proof-cache
  `evidenceVersion` in `ama-closure-orchestration.mjs` is unrelated and untouched.
  The ADVISORYSETTLE-02/03 `reviewedHeadSha` substitution stays: it is the
  gate's settlement proof, not a capture input.
- Kept: `captureReadyFindings` still requires the PR's newest captured pass to
  be the one on the head. The backlog's candidates view stores findings from
  that pass (the final posted review replaces earlier passes, earlier heads
  included), so selecting by head alone would return success having stored
  nothing. `bin/hammer-edit-plan.mjs` still passes its own head and version.

## Unchanged

Fail-open guard, strict mode, and every merge check. A newer live Request
changes, a failed live lookup, no verdict-bearing review on the head, and a
re-review not yet captured still refuse before the daemon attempt; a live body
that is not the captured pass, or a newer pass on another head, still defers the
capture with its predicate named. No knob, config key, check, label or workflow.

## Verification

All offline. `npm run lint` (0 errors), `npm run typecheck:contracts` and
`bash demo/research-finding-walkthrough.sh` pass.

- `npm test -- test/advisorysettle-0{1,2,3,4}.test.mjs test/hamscope-01.test.mjs
  test/adversarial-gate-status.test.mjs test/watcher-daemon-clean-merge.test.mjs
  test/ama-daemon-merge.test.mjs test/findingscatchup-0{1,2}.test.mjs
  test/findings-batch.test.mjs test/osgbackfillenroll-01.test.mjs
  test/review-finding-records.test.mjs test/watcher-claim-loop.test.mjs`:
  988 tests, 986 pass, 0 fail (two skipped).
- Nineteen closure, comment-only-final-round, carry-forward, hammer-withdrawal,
  live-review-retry, docs-fast-path and github-api suites: 474 pass, 0 fail.
- `test/advisorysettle-04.test.mjs` against unmodified main: 10 of 17 pass and 7
  fail (the CRLF shape B capture, the head-mismatch variant's predicate naming,
  the published gate settling shape B, the captured-Request-changes gate, the
  version-mismatch naming for both shapes, and the predicate-name unit test).
  The diff-selected run (`--base origin/main`, 781 files) exceeds the host's
  time budget and was not run to completion.
