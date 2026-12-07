# DOCSFASTBASE-01: the docs fast path releases a PR it cannot merge

## Summary

A docs-only PR whose merge attempt kept failing closed on the live base read
stayed in neither lane: `maybeRunDocsFastPath` returned the deferral on every
pass, so the PR never reached ordinary review.

- The docs path passes no abort signal, so the daemon runs with `signal = null`.
  `execGhWithRetry` forwarded that null to `timers/promises` `setTimeout`, which
  Node rejects. Any transient failure on the stacked-base read therefore threw
  `ERR_INVALID_ARG_TYPE` instead of retrying, and classified as
  `stacked-base-read-failed`. The retry sleep now omits a null signal.
  (The metered `gh` wrapper had the same null-signal defect for the click-time
  identity read; that landed separately.)
- The click-time read failure now carries its classified `readError`
  (`timeout`, `auth`, `5xx`, `parse`, `unknown`) in the `live-base-unresolved`
  and base-read-failed log lines, on the daemon result, and in the docs-fast-path
  log line.
- When the merge lease has released the same head `AMG_MAX_GATE_ATTEMPTS` times
  (default 5, the existing retry record `noMergeReleases`) and the last release
  reason was a base read hold, the docs path withdraws its waiver through
  `withdrawWaiver`. The head then takes ordinary exact-head review. Unsettled CI
  never reaches this branch because it is refused before the lease is acquired.

## Interface changes

- `classifyReadError` is exported from `src/ama/stacked-base.mjs`.
- `mergeLeaseMaxGateAttempts()` is exported from `src/ama/merge-lease.mjs`.
- `maybeRunDocsFastPath` accepts an injectable `readAttemptsImpl`.
- Daemon results may include `readError`. No knob, label or gate was added.

## Verification

`npm test -- test/docs-fast-path-base-read.test.mjs test/docs-fast-path.test.mjs`
covers the default-branch merge through the real stacked-base guard, a transient
read failure that retries, five repeated read failures withdrawing the waiver,
and unsettled CI never withdrawing.
