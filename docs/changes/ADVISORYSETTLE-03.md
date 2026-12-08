# ADVISORYSETTLE-03: the snapshot the closer acts on carries the captured re-review's head and version

## Summary

ADVISORYSETTLE-01 and -02 let the gate settle on a posted re-review and made
`buildAdversarialGateSnapshot` hand the daemon that re-review's identity. Clean
PRs still could not close, because the daemon reads a different snapshot.

When the closer's first snapshot reads settled-success, it always rebuilds the
snapshot with `liveHeadReview` (the fail-open guard). `reviewState`, and so the
daemon's `captureReadyFindings` call, is built from the rebuilt snapshot. The
-02 override only ran when `liveHeadReview === undefined`, so it never ran on
the snapshot the capture reads. There the resolver's live branch sets
`evidenceVersion` to the sha256 of the live GitHub body, while
`captureReadyFindings` compares the latest captured pass's `sha256(body_md)`.
Every tick ended in `findings-capture-not-current`, then
`findings-capture-pending`.

## Reproduction (synthetic)

`test/advisorysettle-03.test.mjs` drives `maybeDispatchAmaClosureFor` (both
snapshot builds, the live-review reconcile and `reviewState`) and the real
`runDaemonCleanMergeAttempt` up to its findings capture. The scratch
reviews.db holds a first pass on head A, a completed job that requested a
re-review, and a posted comment-only re-review captured on head B with two
non-blocking findings. GitHub reads return that re-review as the live review on
head B, with CRLF line endings as GitHub serves it.

On main before the change: the daemon attempt was reached, the head matched
(`reviewState.headSha` was head B) and the **version mismatched**
(`refusalReviewVersion` was the sha256 of the CRLF live body, not of the
LF-normalized captured `body_md`). The capture logged
`capture deferred: findings-capture-not-current` and the attempt returned
`findings-capture-pending`.

## Change

One path in `buildAdversarialGateSnapshot` now sets the settled-review evidence
identity from the captured re-review (found by `findCapturedReviewerPassForHead`
and the -01 request/posted/captured ordering): `reviewedHeadSha` is the pass's
`head_sha` and `evidenceVersion` is `sha256(body_md)`.

- No live review supplied: verdict and blockers come from the capture (the -02
  behavior, now the same code path, so the -02 special case is gone).
- Live review supplied: verdict and blockers stay the live body's, and the
  identity is replaced only when the live body is the capture's own body up to
  CRLF to LF line endings, the one rewrite the capture's own matcher tolerates.
- Any other live body (a newer review, an edit, a different verdict) cannot be
  shown to correspond to the capture, so the live-derived identity is kept and
  the daemon's capture refuses it (`findings-capture-not-current`), as before.

## Unchanged

- Fail-open guard, strict mode and every merge-path check. A newer live
  `Request changes`, a failed lookup and a missing verdict-bearing live review
  still block (the closer stops before the daemon attempt).
- The cross-head `reviewCurrency` reconcile stays authoritative.
- A re-review that has not posted or been captured keeps the gate pending.
- `captureReadyFindings` and its currency check. No knob, label, check or job state.

## Verification

`test/advisorysettle-03.test.mjs` (end-to-end capture proceeds and the PR
merges; newer live `Request changes` blocks; failed and empty live lookups fail
closed; an uncaptured re-review defers; a live clean body that is not the
capture defers; the gate snapshot's identity/verdict split). Run with
`test/advisorysettle-01.test.mjs`, `test/advisorysettle-02.test.mjs` and the
closure and daemon-merge suites that touch the gate snapshot.

## Superseded by ADVISORYSETTLE-04

The capture no longer reads `settledReview.evidenceVersion`; it resolves its head
and version from the captured pass on the reviewed head. The identity
substitution described under Change is gone: `evidenceVersion` is the digest of
the body the verdict came from (the live body when one was read). The two
assertions in `test/advisorysettle-03.test.mjs` that expected the capture's digest
there now expect the live body's digest.
