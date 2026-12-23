## Summary

Required workflow dispatch records the credential role and a redacted GitHub
response message. A confirmed 403 permits one fenced retry per workflow on the same head,
including heads with a legacy 403 receipt. The claim consumes the retry before
transport and suppresses admission across restarts.

## Interface changes

CI recovery context receipts and watcher logs carry the credential and message
for GitHub HTTP errors. The initial 403 marker is persisted before reporting.
A confirmed HTTP rejection stays a failure if the fence ends, and a successful
retry clears stale failure metadata.

## Verification

`npm test -- test/required-workflow-dispatch.test.mjs` covers redaction, current
and legacy 403 recovery, concurrent callers, persistent rejection, interrupted
claims, fence loss, logging failure and deduplication after success.
