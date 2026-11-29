# Settle interrupted custody re-drive reservations

## Summary

A prepared closer dispatch that exits before submission restores the custody
re-drive counter and retry clock. If the dispatch key has already changed, the
closer returns the old slot when the current record proves no launch or
confirms terminal launch and retry evidence. The closer keeps the old retry
clock in that case and waits when launch ownership is live or unknown.
Final review remediation guards nullish launch probes and missing source
records at the closer's custody re-drive reads without changing settlement
authority, lifecycle states or smoke promises.

## Interface changes

None.

## Verification

`npm test -- test/inconclusiveretry-01b.test.mjs` covers interruption before and
after submission starts, orphan recovery with absent or terminal launch
evidence, and retained reservations when launch ownership is live or unknown.

Final remediation validation: the targeted custody suite and `test/smv.test.mjs`
passed (47 tests), including the no-launch orphan fixture. Lint passed with
zero errors, contract typechecking and the offline research-finding demo passed,
and `git diff --check` passed. The state source projection remains unchanged.
