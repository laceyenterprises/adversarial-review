# CAPREHEADOWN-03

## Summary

An `unacknowledged` cap-rehead attempt (no launch ID) is retried with its own idempotency key
instead of holding `live-owner` for ever. agent-os#12262 had one timed-out `hq dispatch` and was
then skipped on every pass.

## Cause

`hq dispatch` was bounded by the 8 s load-scaled read budget, and the whole cap-rehead operation by
the watcher's coexistence operation timeout, which aborts the call. Under host load 30-37 the
dispatch was killed. The attempt was saved without a launch ID and the executor treated that as
uncertain custody permanently.

## Behaviour

- A later pass for the same head re-invokes `hq dispatch` with the same `--idempotency-key` and
  saved prompt. A receipt with a launch ID is recorded and proceeds as before; a terminal refusal
  is spent (`refused: true`); a timeout or transport failure stays `unacknowledged` and consumes no
  further attempt. The key makes a launched-but-unanswered first call resolve to its existing LRQ.
- The dispatch call and its operation wrapper use `resolveAmaDispatchTimeoutMs` (the closer's
  `hq dispatch` timeout), now exported.
- `ama.cap_rehead.skipped reason=dispatch-refused` carries `detail`: `refused`,
  `no-acknowledgement`, `timeout` or `transport-failure`.
- An unresolved attempt for an earlier head no longer holds custody; its head charge and the
  lifetime cap remain, and the ownership probe still guards live workers.

## Verification

`npm test -- test/cap-rehead.test.mjs`
