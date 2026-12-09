# RECOVERYREARM-01: an unlaunched safety repair keeps its one-shot; R05 is never queued for a hammer launch

## Summary

**Item 2 root cause.** The selection snapshot lacked nothing. Selection and refresh derived the
*same* R05 `closure-recovery` / `safety-refusal` decision (equal `decisionKey`; only the snapshot
generation moved, 2 to 3). `decisionKey` hashes head, action, actor, reason, round, attempt and the
deadline anchor, so two actors can never share a key. The background hammer queue was handed that
R05 decision, whose queue intent is `reconcile`, but its launch gate
(`ama-closure-orchestration.mjs`) admits only hammer-`dispatch` or R04 `reconcile` intent. It
refused its own input every pass as `closure-decision-mismatch`, feeding the no-progress counter and
the expired next-action deadline. R05 is executed by automated recovery from the closure result, so
the pass now returns it directly instead of queueing a launch that can only be refused.

A second defect hid behind it: `observeClosureResult` replaced a recorded refusal (with its
`refusal` repair evidence) by a bare `safetyRefusal: true` flag, so `repairableHammerStop` read null
on those passes. A bare flag preserves recorded repair evidence for the current head.

**Item 1.** A reservation whose dispatch threw before recording a `launchRequestId` is released.
The attempt stays charged and returns `ama-pending` with `repair-retry` while attempts remain.
Existing state with a recorded failure
reason, no `launchRequestId` and no `dispatched: false` receipt is re-armed by the same rule, with no
manual migration. Recovery removes the affected refusal's premature exhaustion event and page
receipt, allowing a later terminal attempt to log and page once. The retry reuses the HQ
idempotency key and the hammer-ledger charge it already holds, so
HQ dedupes a launch the failed attempt did create and the ledger is not charged twice. A reservation
that launched keeps the one-shot.

## Interface changes

`hasSafetyRefusalIntent` (`src/ama/closure-next-action.mjs`). `dispatchSafetyStopRepair` accepts a
re-submit of an already-charged `dispatchKey`. The retry wait is return-only. Reviewed the closure
owner's existing lifecycle states and transitions. No configuration, durable state shape or
automated smoke command changes.

## Verification

- `npm test -- test/safety-stop-repair.test.mjs test/ama-hammer-background-dispatch.test.mjs`: pass.
- Remediation fixtures verify no page on a retryable throw or successful retry, durable cleanup
  of legacy early pages, one page on terminal failure or the attempt cap, and exact-head
  preservation of recorded repair evidence.
- New tests: a throw before launch leaves no reservation and the next pass dispatches once; two
  throws stop at `maxAttempts`; legacy `repair-dispatch-failed` state is re-armed; a launched
  reservation still blocks a second dispatch; a recorded refusal gives the same row/actor/key at
  selection and refresh and is never queued (no `closure-decision-mismatch`), with the refusal
  evidence intact for the repair.
- Base A/B: without the orchestration change the same fixture reproduces the incident's mismatch
  (`selectedKey == resolvedKey`, generation 2 to 3, `ama-closer-dispatch-backgrounded` then
  `closure-decision-mismatch`).
- Non-test `src/` net at the merge head: see the PR description.
