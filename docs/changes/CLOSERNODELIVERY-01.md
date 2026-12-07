## Summary

The watcher classifies open-PR closer stops with the shared outcome classifier and paces inconclusive stops through the existing retry owner. Before blocking, the repeat no-delivery gate prunes attempts with launch-bound inconclusive phase evidence. The retry cap refunds some exits, so the gate still provides the two-attempt stop and operator escalation for real same-class failures. Terminal lease settlement and the ordinary dispatch and merge admission edges still use their existing guards. Only the choice between an owned retry and a counted stop changes.

## Interface changes

- `closer-no-delivery.mjs` exports `reconcileCloserNoDeliveryGate` for
  evidence-based reconciliation of counted attempts.
- `hammerNoMergeDetails` accepts optional `inferSingleRun` and returns
  `ambiguousRun: true` when multiple run directories require launch-ledger
  evidence to select the run.

## Verification

`npm test -- test/closer-no-delivery.test.mjs test/hamselferrors-01.test.mjs` covers same-head rebase retry pacing, stale canonical validation entries, repeated world-origin failures and the stop-origin registry. Ambiguous run evidence uses the existing exit classifier's fallback.
