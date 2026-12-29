## Summary

The submitting closer's own HQ process can reserve exhausted-round repairs.
The per-PR flock and pending lease still exclude competing submissions.
If the lease gains a receipt during admission, a caller without its own
flock returns `closer-submission-owned` before attempting settlement.
The reservation accepts uppercase SHA input when the lease and dispatch
record identify the same lowercase head.

## Interface changes

None.

## Verification

`npm test -- test/ama-pre-receipt-intent.test.mjs test/comment-only-final-round-closer.test.mjs test/retire-legacy-repair.test.mjs`
passed all 304 tests serially, including owned and foreign fences and leases.
