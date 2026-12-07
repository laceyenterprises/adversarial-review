# MERGEUNKNOWN-01

## Summary

The clean exact-head daemon can re-sample an UNKNOWN-only pre-lease refusal inside the merge lease. An eligible in-lease read records closure lag when UNKNOWN settles. Three failed UNKNOWN-only audit receipts cap leased sampling per head across restarts. Persistent UNKNOWN, blocking CI-cost refusals and unreadable label or history evidence enter snapshot refresh and page once after three unchanged settled cycles. Pending checks retain the wait edge and confirmed conflicts retain the hammer edge.

## Interface changes

None.

## Verification

Run `npm run lint`, `npm test -- --base origin/main`, `npm run typecheck:contracts` and `bash demo/research-finding-walkthrough.sh`. Deployment acceptance is recorded in [State Machines and Smoke](../STATE-MACHINES-AND-SMOKE.md).

`npm test -- test/docs-fast-path.test.mjs` covers an UNKNOWN-only docs head that defers after sampling under the lease and merges after a later eligible read. The unresolved attempt neither attests nor merges.
