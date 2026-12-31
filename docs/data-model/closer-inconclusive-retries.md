# Data Model - Closer Inconclusive Retries

**Owner:** the watcher's AMA closer (INCONCLUSIVERETRY-01b)
**Store:** `data/follow-up-jobs/closer-inconclusive-retries/<repo>-pr-<n>.json`
**Source of truth:** `src/ama/closer-inconclusive-retry.mjs`
**Runtime surface:** `src/ama/dispatch-closer.mjs`, `src/ama/closure-budget-escalation.mjs`, `src/ama/closer-supersede.mjs`

## Purpose

One JSON file per PR records the closer launches that ended inconclusively on
each head. Each entry is the owned retry: who owns it, which attempt it is, why,
and when the next ordinary dispatch is due. It grants no authority. See the
[runbook section](../RUNBOOK-ama-closure.md#inconclusive-closer-results-inconclusiveretry-01b).

## Shape (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "repo": "owner/name",
  "prNumber": 1,
  "owner": "watcher",
  "heads": {
    "<headSha>": {
      "owner": "watcher",
      "attempt": 3,
      "reason": "checkout-failed",
      "lastAttemptAt": "ISO-8601",
      "nextAttemptAt": "ISO-8601",
      "deadline": "ISO-8601",
      "surfaceAfterAttempts": 3,
      "surfacedAt": "ISO-8601 or null",
      "reviewServiceRevision": "git:<sha> or null",
      "launches": [{ "launchRequestId": "lrq_...", "reason": "checkout-failed", "at": "ISO-8601" }]
    }
  }
}
```

The file keeps the eight most recently attempted heads and 32 launches per head.
Writes are atomic. Recording is idempotent per launch. An unreadable file reads
as corrupt and is preserved for recovery. When the watcher observes an ended
inconclusive launch for the live head, it logs `retry-record-unreadable`, holds
that retry, and issues a deduplicated closure-wait notice. Restore a validated
record through the runtime owner before retrying, using the runbook's
[restore and validate command](../RUNBOOK-ama-closure.md#restore-an-unreadable-retry-record).
Preserve the corrupt bytes and every head's accounting; do not reset the file
to bypass the hold. A new head requires its own
ended-launch evidence.
When an ended head-independent stop cannot write its retry record, `retry-record-unwritable` holds admission and issues a separate
deduplicated closure-wait notice.
`closure-budget-escalation` reads `launches[].launchRequestId` across heads and
refunds each open series charge whose launch is listed (CLOSERRETRYREFUND-01:
per charge, not only when every charge is listed). It also records launches it
proves were closer faults from the AMA audit, and `closer-supersede` records a
launch the pipeline cancelled before it booted (reason
`superseded-by-clean-exact-head-review`).
Dispatch still reads historical `canonical-validation-deferred` launch outcomes
for infrastructure refunds and per-head retry pacing. `sourcePublished: true`
records launch-bound publication.

Optional `prStop` records the latest head-independent stop series. It carries
`owner`, `reason`, `stopCode` (the original code for `unregistered-stop-code`),
`headSha`, `launchRequestId`, `attempt`, `lastAttemptAt`, `nextAttemptAt`,
`deadline`, `surfaceAfterAttempts`, `surfacedAt`, and `reviewServiceRevision`.
Backoff starts at attempt one. The threshold parks the PR and surfaces once
per series. Per-head launch receipts continue to support refunds. A `prScoped`
head entry delegates pacing to `prStop`. Older records without `prStop` remain
readable and begin PR-wide counting on the next newly recorded stop.

`reviewServiceRevision` (optional, CLOSERRETRYREFUND-01) is the service revision
that recorded the entry's latest launch. When the running revision differs, the
dispatch gate releases that head's backoff once. Entries written before this
field existed carry no revision and are not released.
