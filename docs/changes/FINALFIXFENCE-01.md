## Summary

The submitting closer's own HQ process can reserve exhausted-round repairs.
The per-PR flock and pending lease still exclude competing submissions.

## Interface changes

None.

## Verification

`npm test -- test/ama-pre-receipt-intent.test.mjs test/comment-only-final-round-closer.test.mjs test/retire-legacy-repair.test.mjs`
passed all 304 tests serially, including owned and foreign fences and leases.
