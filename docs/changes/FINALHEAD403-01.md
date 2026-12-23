## Summary

Required workflow dispatch records the credential role and a redacted GitHub
response message. A confirmed 403 permits another fenced attempt on the same
head, including heads with a legacy 403 receipt.

## Interface changes

CI recovery context receipts and watcher logs carry the credential and message
for GitHub HTTP errors. An acknowledged or ambiguous start keeps its reservation.

## Verification

`npm test -- test/required-workflow-dispatch.test.mjs` passed all 17 tests,
including redaction, current and legacy 403 recovery, concurrent retries and
deduplication after success.
