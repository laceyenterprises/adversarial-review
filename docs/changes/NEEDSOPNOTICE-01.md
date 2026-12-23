# Explicit remediation stops notify the operator

## Summary

A stopped job marked `failure.needsOperator` on the current reviewed head now
reports operator ownership when closure would wait for remediation. The watcher
queues the existing operator-decision event once per PR, head and stop code,
including when the job moved to the stopped archive.

## Interface changes

The closer reports `operator-hold` with the stop code. The notice names the PR,
head, code and operator action. The notice store retains the enqueue receipt key.
The watcher scopes asynchronous job lookup to unresolved remediation and
rechecks the selected job file before enqueueing. Same-head clearances bypass
stop lookup. While the latest matching job still carries a receipted explicit
stop, the idle backstop and duplicate stop notice are suppressed. Independent
closer holds continue through ordinary notice evaluation. The watcher reuses
matching live gate evidence for the notice lookup and still checks the archive.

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

The remediation round passed 223 cases in `test/closer-next-action.test.mjs`
and `test/operator-decision-required-alert.test.mjs`. The added cases cover
settled and overridden reviews, delivery of independent retry-cap notices with
an existing stop receipt or no live PR reader, and legacy plan codes.
The catalog validator passed against the existing inventory and fragment.
