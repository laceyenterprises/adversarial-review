# Second Antigravity reviewer seat

## Summary

Use the existing ordered Antigravity holder pool with a separate macOS user
and keychain for the second Google account. Multi-holder readiness checks the
owner's keychain before offering its seat and skips added holders with a
confirmed missing keychain item. Existing holder attribution identifies the
account used for each review pass.

## Interface changes

None. The reviewer runbook describes sign-in and verification with the existing
`reviewer.gemini.identities` list and `cli-direct` runtime.

## Verification

`node --test --test-concurrency=1 --test-name-pattern='two keychain seats' test/agy-token-holders.test.mjs`
passed all four stub-keychain cases.
