# Preserve reviewer recovery after a watcher restart

## Summary

Startup reattachment requeued both interrupted reviews in the incident. The
ceiling sweep then failed both pass records without changing their PR rows.
One retry spawned. The other initially waited for capacity and then hit
exact-head review deduplication. A subsequent closure recovery request was
refused because the head already had a settled comment-only verdict.

The stale-state sweep now preserves open reviewer claims and posted pass
artifacts for the watcher cycle that can settle them. After admission, an
overdue pending row without a running pass uses the existing progress-stalled
operator alert and its durable per-head receipt.
Current-head suppression, non-reviewer ownership, and operator holds leave
that receipt available. A fresh requeue starts a new fallback admission window.

## Interface changes

None.

## Verification

The offline `test/reviewer-timeout.test.mjs` suite passed. It covers two
interrupted reviews in one sweep, including a prior exact-head comment-only
pass, and checks that alert eligibility excludes fresh rows and running passes and
that a subsequent poll reuses the page receipt.
