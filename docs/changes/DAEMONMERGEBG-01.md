# Background daemon clean merges

## Summary

Posted review yields to the shared PR@head queue for daemon clean merges. Active jobs return `ama-closer-dispatch-backgrounded` without charging automated recovery. Discovery waits for posted review to consume the outcome. Settlement logs the existing merge disposition and gate reason.

## Interface changes

None.

## Verification

`npm test -- test/adversarial-gate-status.test.mjs` passed all 104 tests, including slow-merge, duplicate-pass and moved-head regressions.
