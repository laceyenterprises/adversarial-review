# Explicit remediation stops notify the operator

## Summary

A stopped job marked `failure.needsOperator` on the current reviewed head now
reports operator ownership when closure would wait for remediation. The watcher
queues the existing operator-decision event once per PR, head and stop code,
including when the job moved to the stopped archive.

## Interface changes

The closer reports `operator-hold` with the stop code. The notice names the PR,
head, code and operator action. The notice store retains the enqueue receipt key.

## Verification

The offline KB fixture reproduced the archived stop returning `blocking-review`
with `operatorDecisionRequired: false`. The notice returned at
`if (terminal || !decision?.operatorDecisionRequired)`. In `stopped/`, the
same fixture delivered a generic notice and reported `remediator` ownership.

`npm test -- test/closer-next-action.test.mjs` passed all 131 cases, including
both stop locations, same-head deduplication, new heads and hold codes, ordinary
stops, and settled releases. A merged PR with the archived job produces no
notice or alert, even when the watcher cached it as open. Lint reported zero errors. Contract type checking
and the offline research-finding walkthrough passed.
