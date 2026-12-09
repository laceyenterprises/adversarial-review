# FINDINGSCONTINUE-01: follow a token-ceiling continuation before releasing a findings batch

## Summary

A findings-batch worker that reaches its token ceiling pushes its work and hands
a checkpoint to a continuation launch on the same branch, recorded on the source
launch as `pushedPrContinuation` (`status: handed-over`). `publishFindingBatch`
judged only the batch's own `launch_id`, saw `failed`, threw
`batch-preparation-failed` and the batch was released with its finished work
unpublished and an attempt spent per finding.

The collector now follows the handoff chain to its terminal launch:

- terminal launch succeeded: its `hq dispatch status` is the preparation the
  existing publish/settle path evaluates, with every existing check unchanged;
- a running continuation retains the batch and clears stale errors. A
  decision-blocked continuation retains the batch and records
  `batch-decision-custody-retained` once overdue, including when an outcomes
  artifact exists and the batch has no error;
- continuation ended without success, or the chain is malformed (missing id,
  cycle, branch other than the batch branch, idempotency key not
  `token-ceiling.<source launch>`, or more than `MAX_CONTINUATION_HOPS`): the
  batch releases as before, with `batch-preparation-failed: continuation …`
  naming the outcome;
- unreadable source or continuation reads preserve finding attempts and retry.
  The source lookup uses the preparation key. Release checks a handoff from
  either keyed receipts or the exact-launch snapshot and retains succeeded
  continuations when the stored error is bare `batch-preparation-failed`.

A failed source with no handoff record is unchanged (`batch-preparation-failed`).

## Interface changes

None. No config key, label, check or gate. `batch-preparation-failed` may now
carry a `: continuation …` suffix, and the release-error pattern accepts it.
`readFindingBatchPreparation` takes an optional `launchId`.

## Outcomes file

The collector reads exactly one path per batch,
`data/finding-batches/<batch_id>/outcomes.json`, never a per-launch file, so
the continuation's output is the file that is read. Its content is still bound
to the batch's findings by `validateBatchOutcomes`, and its `headSha` to the
remote branch head, so a stale source artifact cannot pass.

## Already-released batches

No existing path reopens a released batch (only `released_at IS NULL` rows are
collected, and release requeues the findings). A batch released before this
change with a succeeded continuation is not recovered; its findings are already
requeued.

## Verification

- Reproduction: the new end-to-end test fails on unchanged main with
  `batch-preparation-failed` and passes with the change.
- `node --test test/findings-batch.test.mjs` (274 tests, includes the
  `FINDINGSCONTINUE-01` cases: publish, settle, push-evidence mismatch, running,
  decision-blocked, failed and canceled continuation, branch mismatch, foreign
  key, missing id, cycle, two-hop chain, hop bound, unreadable read, unchanged
  source handoffs) and the sibling findings-batch suites: all pass.
- `npm run lint`: 0 errors.
- Remediation regressions cover non-timeout source-read failures, a succeeded
  continuation found at release, overdue decision holds and recovery, snapshot
  handoffs, and branch validation on a running target.
