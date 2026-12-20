# Preserve reviewer recovery after a watcher restart

## Summary

Startup reattachment requeued both interrupted reviews in the incident. The
ceiling sweep then failed both pass records without changing their PR rows.
One retry spawned. The other initially waited for capacity and then hit
exact-head review deduplication. A subsequent closure recovery request was
refused because the head already had a settled comment-only verdict.

The stale-state sweep preserves passes that could own open reviewer claims and
passes with posted artifacts for the watcher cycle that can settle them. A
proven session mismatch allows it to abandon an old pass on its own. After admission, an
overdue pending row without a running pass uses the existing progress-stalled
operator alert and its durable per-head receipt.
The canonical TTM ownership check recognizes suppression, quota resets, live
closers and follow-ups, repair reservations, and holds. A current-head
non-reviewer action also leaves the receipt available. Receipted heads skip
lane reads. A fresh release to either pending status starts a new fallback
admission window.

## Interface changes

None.

## Verification

The offline `test/reviewer-timeout.test.mjs` suite passed. It covers two
interrupted reviews in one sweep, including a prior exact-head comment-only
pass. It checks that stale sessions can be swept while the active claim
survives, that fresh and held rows keep their receipts available, and that a
receipted head skips lane reads on a later poll.
