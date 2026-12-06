## Summary

AR validation ran the battery under the deploy Node override (22, ABI 127)
against dependencies built under the service Node (26, ABI 147). AR #2208
made those false failure receipts reusable on the same head. The candidate AR
merges around the incident did not change runtime selection. The deploy change
that first exposed the already-divergent runtimes could not be established.

## Interface changes

AR uses the service Node for the battery and one pre-test `fs-ext` rebuild if needed. Unrepaired loader failures are inconclusive. Legacy file-only ABI receipts are discarded before replay.

## Verification

`npm test -- test/hammer-node-pin.test.mjs test/hammer-validation-deferral.test.mjs` passed all 35 tests. Follow the [state and smoke page](../STATE-MACHINES-AND-SMOKE.md) after deployment.
