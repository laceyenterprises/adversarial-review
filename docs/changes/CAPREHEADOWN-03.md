# CAPREHEADOWN-03

## Summary

An `unacknowledged` cap-rehead attempt with no launch ID can replay using its own idempotency
key. agent-os#12262 had one timed-out `hq dispatch` and was then skipped on every pass.

## Cause

`hq dispatch` was bounded by the 8 s load-scaled read budget, and the whole cap-rehead operation by
the watcher's coexistence operation timeout, which aborts the call. Under host load 30-37 the
dispatch was killed. The attempt was saved without a launch ID and the executor treated that as
uncertain custody permanently.

## Behaviour

- Later passes for the same head may replay `hq dispatch` with the same `--idempotency-key`,
  worker class and saved update mode. The key lets a launched-but-unanswered call resolve to its
  existing launch request. Receipts on non-zero exits also preserve launch IDs. Terminal failure
  receipts and recognized CLI refusals spend the attempt (`refused: true`).
- Inconclusive dispatches get at most three replays, after one, two and four minutes. The ledger
  persists the replay count before invocation. Backoff and exhaustion perform no fresh dispatch
  preflight or prompt and ledger writes. Replays consume no further head or lifetime charge.
- The dispatch call and its operation wrapper use `resolveAmaDispatchTimeoutMs` (the closer's
  `hq dispatch` timeout), now exported.
- `ama.cap_rehead.skipped reason=dispatch-refused` reports `refused`,
  `no-acknowledgement`, `timeout` or `transport-failure` in `detail`. An operation-signal abort
  during dispatch also reports `timeout`. Backoff and exhaustion report
  `dispatch-retry-backoff` and `dispatch-retry-exhausted`, respectively.
- An unresolved attempt for an earlier head no longer holds custody; its head charge and the
  lifetime cap remain, and the ownership probe still guards live workers.

## Verification

`npm test -- test/cap-rehead.test.mjs`
