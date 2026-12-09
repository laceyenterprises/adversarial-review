# FINDINGSREFUSAL-01: hold durable findings-batch dispatch refusals with their real cause

## Summary

`dispatchRefusal` in `src/findings-batch.mjs` recognised only
`hq dispatch: error: {json}` and `[hq] error: <code>…`. Any other failure was
recorded as `batch-dispatch-retryable: <detail>`. That batch was re-dispatched
on every pass, and each attempt provisioned and tore down a worktree. After the
timeout, the batch parked as `needs-operator: batch-dispatch-retry-overdue`. Two
refusals that no retry can clear took this path:

1. **Provision prerequisite refusal.** `[hq] dispatch failed: ProvisionError`
   carried an `HQ_CLEARABLE_REFUSAL: {"cause": "provision-prerequisite-missing", …}`
   line that was not parsed. The fallback detail was `stderr.trim()`. A Python
   `FutureWarning` printed before the failure came first, so the recorded reason
   was the warning text.
2. **`repo_unregistered`.** The code was parsed but treated as retryable.

The change:

- `dispatchRefusal` now parses an `HQ_CLEARABLE_REFUSAL: {json}` line from
  anywhere in stderr or stdout into `{ cause, code, detail }`. The detail is
  `<cause>: <code>: <artifact>`. The existing public-safe redaction runs before
  the detail is stored, so the artifact path becomes `<path-redacted>/<name>`.
- A `provision-prerequisite-missing` cause holds the unlaunched batch as
  `batch-dispatch-prerequisite-missing: <cause>: <code>: <artifact>`. A
  `repo_unregistered` code holds it as `batch-dispatch-repo-unregistered: <detail>`.
  The KB refusal hold now uses the same shared function. It writes the error and
  the `hold_json` reason in one transaction, then reports needs-operator. A
  durable hold also logs one record with the full redacted stderr.
- On later passes, a held batch is reported through `releaseEndedFindingBatch`'s
  preparation-hold path and is never re-dispatched. It is not charged a
  dispatch attempt and is not auto-released at the timeout.
  `bin/findings-batch-release.mjs` releases it, following the existing hold
  semantics.
- A clearable refusal with any other cause names that cause in the
  retryable error and stays retryable.
- When no refusal is recognised, the detail is the last meaningful stderr line.
  Python `file:line: *Warning:` lines and the indented source line echoed after
  them are skipped. The order is unchanged: redact, then truncate. The log
  record still carries the full redacted stderr.
- `src/findings-backlog.mjs` adds operator next-step hints for both new hold
  reasons next to the existing `batch-dispatch-*` hints.

Transient handling is unchanged. That covers timeouts, transport errors,
admission refusals, the unknown-dispatch streak and receipt recovery. The KB
refusal path, `batch_attempts` accounting and the diagnostic log record are
also unchanged.

## Interface changes

- Two new needs-operator hold reasons:
  - `batch-dispatch-prerequisite-missing`
  - `batch-dispatch-repo-unregistered`
- Both appear in `heldBatches` and in the findings-backlog alert with a
  next-step hint.
- No new config, flag, check or label.
- The `nonBlockingFindingsBatch` entry in `state-machines.json` and
  `docs/STATE-MACHINES-AND-SMOKE.md` describe the new holds. Lifecycle states
  are unchanged.

## Verification

- Reproduction on unmodified main, using the synthetic fixtures in
  `test/findings-batch-durable-refusal.test.mjs`:
  - The provision refusal was left `batch-dispatch-retryable`, and its reason
    began with the `FutureWarning` line.
  - Both `repo_unregistered` shapes were dispatched again on the next pass.
  - The warning-first unrecognised failure recorded the warning.
  - The transient and KB cases passed.
- After the change, `node --test test/findings-batch-durable-refusal.test.mjs`
  passes 7/7.
- `npm test --` over the 16 test files that import `findings-batch.mjs` or
  `findings-backlog.mjs` passes 474/474. This includes
  `test/findings-batch.test.mjs`, `test/findingsbatchstrand-01.test.mjs` and
  `test/findingsrequeue-01.test.mjs`.
- `npm test --` over the 4 state-machine declaration and doc tests,
  including `test/smv.test.mjs`, passes 109/109.
- `npm run lint` reports 0 errors.
- `npm run typecheck:contracts` passes.
- `bash demo/research-finding-walkthrough.sh` exits 0.
