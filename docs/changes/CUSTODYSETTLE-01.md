# Settle interrupted custody re-drive reservations

## Summary

A prepared closer dispatch that exits before submission restores the custody
re-drive counter and retry clock. If the dispatch key has already changed, the
closer returns the old slot when the current record proves no launch or
confirms terminal launch and retry evidence. The closer keeps the old retry
clock in that case and waits when launch ownership is live or unknown.

## Interface changes

None.

## Verification

`npm test -- test/inconclusiveretry-01b.test.mjs` covers interruption before and
after submission starts, orphan recovery with absent or terminal launch
evidence, and retained reservations when launch ownership is live or unknown.
