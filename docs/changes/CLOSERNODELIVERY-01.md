## Summary

The watcher classifies open-PR closer stops with the shared outcome classifier and paces inconclusive stops through the existing retry owner. Before blocking, the repeat no-delivery gate prunes attempts with launch-bound inconclusive phase evidence. The retry cap refunds some exits, so the gate still provides the two-attempt stop and operator escalation for real same-class failures. Terminal lease settlement and the ordinary dispatch and merge admission edges still use their existing guards. Only the choice between an owned retry and a counted stop changes.

## Interface changes

`reconcileCloserNoDeliveryGate` rechecks the counted ledger against launch evidence.
`hammerNoMergeDetails` accepts optional `inferSingleRun` and `auditReason` and reports `ambiguousRun` when run identity cannot be inferred and `terminalReason` when a terminal stop is recorded.

## Verification

`npm test -- test/closer-no-delivery.test.mjs test/hamselferrors-01.test.mjs` covers same-head rebase retry pacing, stale canonical validation entries, repeated world-origin failures and the stop-origin registry. Ambiguous run evidence uses the existing exit classifier's fallback.
