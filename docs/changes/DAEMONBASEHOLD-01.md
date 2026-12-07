# Release daemon queue turns on stacked-base holds

## Summary

The deployed checkout and target branch have the same queue release and
selection code. A `stacked-base-read-failed` outcome reached the normal
no-merge release, which refunded the attempt and reinserted the served daemon
reservation. Once `notBefore` elapsed, that reservation could win FIFO
selection in an empty lane. With its watcher process alive, it survived until
expiry. A PR routed to security review could stop reaching the posted-review
cleanup scope, and the lifecycle sweep requires terminal PR evidence for early
withdrawal.

A stacked-base refusal now releases the exact-head turn through the existing
holder fence. The retry refund and backoff persist. Registration resumes through
ordinary admission after backoff, with fresh review and CI checks before merge.
A separate daemon waiter for the same head keeps its arrival and deadline.
It yields to ready contenders during backoff.

## Interface changes

None.

## Verification

On the unchanged source, the focused merge-lease fixtures reproduced an empty
lane refusing the next daemon grant while the previous waiter's PID was live.
The same fixtures verify the next grant, persisted refund and backoff, fresh
FIFO arrival, and preservation of a separately registered same-head waiter.
Run them with `npm test -- test/ama-merge-lease.test.mjs`.
