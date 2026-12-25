# Second Antigravity reviewer seat

## Summary

Use the existing ordered Antigravity holder pool with a separate macOS user
and keychain for the second Google account. Multi-holder readiness checks the
owner's keychain before offering its seat and skips added holders with a
confirmed missing keychain item. The owner check retries timeouts, isolates
only on a confirmed missing item, and preserves confirmed keychain isolation on
inconclusive results while allowing cleared occupancy holds to recover. Successful owner checks use the auth probe success TTL.
Existing holder attribution identifies the account used for each review pass.

## Interface changes

None. The reviewer runbook describes sign-in and verification with the existing
`reviewer.gemini.identities` list and `cli-direct` runtime.

## Verification

Run `npm test -- test/agy-token-holders.test.mjs` to verify seat isolation,
transient owner failures, and success-cache expiry with stub keychain probes.
