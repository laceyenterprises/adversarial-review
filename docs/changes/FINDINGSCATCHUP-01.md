# FINDINGSCATCHUP-01: fix on the ticket, or one periodic catch-up per repository

## Summary

Advisory findings no longer become many tiny remediation PRs.

- **Fix on the ticket.** When the closer is pushing a commit anyway (blocking
  remediation, or a rebase or conflict repair), the hammer edit-plan helper no
  longer defers a non-blocking finding because policy is non-strict. Every
  finding of the final review is fixed in that commit. A finding the closer cannot
  fix safely is deferred through the existing backlog path with its reason, using
  the plan `editKind` `defer` plus a one-line `reason` (refused under strict
  policy). A clean, daemon-mergeable PR still gets no commit for advisories; they
  go to the backlog at the merge boundary as before.
- **One catch-up per repository.** `claimFindingBatches` groups backlog findings by
  repository only (priority orders findings inside a batch; only the batch size
  chunks). The claim cadence default moves from hourly to daily. Collection,
  publication and stuck-batch handling stay hourly.

## Interface changes

- `hammer-edit-plan.mjs`: non-blocking `author-lines` plans return `allow` under
  either policy; new `editKind` `defer` (non-blocking, non-strict only, with a
  one-line `reason` of at most 300 characters) returns `defer`.
- `ADVERSARIAL_FINDINGS_BATCH_INTERVAL_MS` keeps its meaning; its default is now
  `86400000`. No new setting, gate, check, label or override.
- A batch's `area` column labels it with its first member's area; the batch spans
  areas. Batch identity hashes the repository and the ordered finding IDs (with a
  released finding's attempt number), so retries still get a fresh identity.

## Verification

Offline, synthetic store:

- `node --test test/findingscatchup-01.test.mjs`: 13 pass.
- Updated expectations that encoded per-area grouping, hourly cadence or the
  non-strict advisory deferral: `test/findings-batch.test.mjs`,
  `test/hameditplan-01.test.mjs`, `test/hameditplan-04.test.mjs`,
  `test/hamrevwitness-01.test.mjs`, `test/hamscope-01.test.mjs`.
- `test/hammer-prompt-contract.test.mjs` and
  `test/ama-hammer-merge-protocol-prompt.test.mjs` pass with the prompt edits.

The cadence was first held only in the ticker's memory, so a restart could claim
sooner than 24 hours after the previous claim. FINDINGSCATCHUP-02 made the window
durable and per repository; see [that note](FINDINGSCATCHUP-02.md).
