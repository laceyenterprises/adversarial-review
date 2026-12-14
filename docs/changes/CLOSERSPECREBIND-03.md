# CLOSERSPECREBIND-03

## Summary

The spec-edit pack liveness check no longer treats a listed pack JSON object
without a `planId` (for example a mapping sidecar) as an unreadable plan. Such
a candidate is dropped from the verdict. Read or transport failures and invalid
JSON still make the verdict inconclusive (`live: null`), and the canonical
`projects/<slug>/plan.json` and the `listingUnavailable` fail-closed rule are
unchanged. The decision is by content, not file name.

## Interface changes

None. `loadPackPlan` reports a distinct `plan-no-planid` reason internally.

## Verification

`node --test test/guard-forbidden-paths.test.mjs`: 19 pass, 0 fail.
