# Data Model - AMA Closer Dispatch Records

HAMSELFERRORS-01 adds optional `selfErrorRefundedLaunchRequestId`, the last
ended closer launch whose harness fault received an atomic retry-ledger refund.
Together with `unexecutedRefundCount`, this preserves the monotonic reviewer-pass
`retryCount` while subtracting the refunded charge at redispatch admission. The
receipt deduplicates reconciliation across ticks and process restarts.

HOSTRESTARTROUNDVOID-01 adds optional `hostRestartVoidedLaunchRequestId`, the
last ended closer launch whose launch row carried the non-charging terminal
class `worker_lost_to_host_restart`. It increments `unexecutedRefundCount` once
per launch in the same way, so that launch does not spend the per-head
re-dispatch bound. Both writes require a successful retry-ledger refund or an
existing matching refund receipt. Refused refunds retain these fields and
the round charge, deferring other failure accounting and dispatch until a later
observation can reconcile the charge.

DAEMONSUPERSEDE-01 adds optional `supersededByReview` (`launchRequestId`,
`headSha`, `reviewedHeadSha`, `reason: superseded-by-clean-exact-head-review`,
`observedStatus`, `supersededAt`). The executor durably writes this intent
before cancelling a not-booted closer; `supersededAt` is the intent timestamp
and `observedStatus` starts as null. A failed write or missing/replaced dispatch
record refuses cancellation and lease settlement. After a fresh boot-state
check, cancellation and terminal confirmation, `observedStatus` is enriched
with the terminal status. If that enrichment fails, the original intent remains
durable. For the same head and launch, only complete terminal launch evidence
allows the shared next action to exclude the cancelled launch as a hammer retry
owner; live or unreadable launches remain protected. A new head ignores it.


**Owner:** AMA closer dispatch and recovery
**Store:** `data/follow-up-jobs/ama-closer-dispatches/`
**Source of truth:** `src/ama/dispatch-closer.mjs`
**Runtime surface:** `src/ama/dispatch-closer.mjs`, `src/ama/closer-supersede.mjs`, `src/ama/prelaunch-refusal-retry.mjs`, `src/ama/dispatch-dir-names.mjs`, `src/ama/closer-terminal-cancel.mjs`, `src/follow-up-stuck-claim-sweep.mjs`, `src/recovery-reaper.mjs`, `bin/reconcile-ama-closer-dispatches.mjs`, `bin/settle-legacy-closer-intent.mjs`

## Terminal launch observations

CLOSERSCANREAD-01: a missing launch can retire as `launch-terminal` /
`not-found` only after a complete census with no deferred records and the
existing non-all-missing, readable-evidence quorum. A batch timeout cannot
overwrite an individual read's definitive missing result. Capacity checks leave
the census cursor intact and exclude inactive history before budget deferral.
The cursor and timeout flags are in-process evidence; the store shape is unchanged.

CLOSERCUSTODYLRQ-01: the receipt's `launchRequestId`, `workerId`, `headSha`
and `dispatchedAt` bind worktree custody to the dispatched launch. Admission
captures that identity before reclaiming a terminal lease and resolves it
before publishing a replacement intent. A matching lease supplies the receipt
if the dispatch projection is absent. An unavailable launch read preserves the
receipt for the next tick and the existing bounded evidence wait/page.
The public launch reader includes retry descendants: terminal evidence
releases custody, live/parked descendants retain it, and unreadable retry
evidence remains unknown. Successful host teardown still precedes replacement
submission under existing retry and ceiling budgets. Recorded-launch teardown
does not use `--force`, leaving process and reused-slot safety to the host.
Legacy records without a launch ID retain the dispatch-files path and public
workspace inventory fallback. Release logs include launch ID, terminal status
and reason, without response bodies.

Both preflight ledger reads and dispatch-status probes preserve wire terminality.
A confirmed terminal payload without a status string records `state: launch-terminal`
and `terminalLaunchStatus: succeeded` or `failed` from its success evidence.
Explicit `succeeded: false` overrides a `succeeded` status before persistence,
including early lease reconciliation. Successful launch observation uses the
existing `unverified-terminal-success` classifier; PR merge proof and retry
eligibility remain separate. No fields or durable status values are added.

A matching `launch-terminal` receipt locates the original dispatch for a lease
carried across one or more heads. It supplies identity for a fresh
authenticated exact-LRQ and retry-chain lookup. The operator cancellation
receipt records both the dispatch head and the retired lease head. Alias
release preserves the dispatch record, outcome journal and retry accounting.

## Interrupted dispatch intents

CLOSERINTENT-01: a new attempt clears predecessor receipt IDs. Dispatch output
and live-retry adoption must name the exact `AMA-PR-<number>` closer ticket;
foreign tickets, repositories or heads are refused and logged. An unverified
response stays fenced and unreceipted for exact-key recovery. The attempt key
binds that recovery to its dispatch head; an explicit different ledger head
cannot be adopted.
Ledger repository metadata may be absent or null in older schemas; when present,
it must match the full repository name or its basename. PRERECEIPTADOPT-01 permits
an absent, null or empty ticket only for the single row carrying the intent's
own `dispatchIdempotencyKey`, with a recognized hammer worker class and matching
repository/head when present. A non-empty different ticket stays foreign;
`identity_ambiguous: true`, multiple rows, missing/other worker classes and
explicit repository/head mismatches refuse adoption. Direct dispatch output and
live-retry adoption still require the exact closer ticket. Receipt recovery
persists the launch and promotes the matching lease under the existing snapshot
CAS. For a terminal receipt it then invokes ordinary terminal reconciliation,
after releasing the intent lock, including retry-chain and merge evidence reads.
The observer resolves audits from the explicit HQ root, the stored intent HQ root,
or the environment HQ root, in that order. Exact-ticket receipts retain support
for pinned non-hammer classes and absent legacy class metadata; the hammer-class
restriction applies only to empty-ticket recovery. Capacity scans bound nested
status, merge and PR reads by the remaining pass budget and exclude settled
receipts from capacity. The observer has a separate `readCloserPullRequestStateImpl`
seam; it does not inherit the intent PR reader contract.
A successful process exit alone never proves a merge; normal success grace,
auto-merge holds, live retries and unreadable evidence retain their authority.
The watcher reaches this path for a dead pending owner before its in-flight
wait and can admit the next eligible closer on the same pass.
SDK launch replies now supply ticket, repository and head identity. The producer
owns backend schema projection and compatibility; this consumer no longer joins
launch columns, lineage, logical-job claims or worker rows. Returned
`identity_ambiguous: true` refuses adoption. Status, retry-chain and snapshot
readers share the same SDK evidence boundary; grant scope remains an activation
prerequisite, not evidence of an unfiltered ledger query.

An explicit foreign dispatch receipt ends only the new attempt as `no-dispatch`,
reason `non-hammer-launch-not-adopted`: supersede its pending lease, restore the
prior retry count, and remove its unused scratch/prompt. Missing ticket evidence
still stays fenced for exact-key recovery. After a live logical-job refusal,
unreadable or mismatched retry evidence ends the new attempt as `dispatch-failed`
and releases its pending lease. Preserve the predecessor LRQ and artifacts on
their original head for the next probe; charge the existing bounded failure
budget and suppress fallback while that evidence is unresolved.

Unverified dispatch receipts log `ama_closer.launch_receipt_unverified`; explicit
identity conflicts log `ama_closer.launch_identity_mismatch`. A foreign lease skips
the receipt lookup and records query reason `lookup-skipped-foreign-lease` with
no query attempts.

Receipt lookups use the app SDK's load-aware 30-second nominal budget with at
most three attempts and 100/200ms backoff for adapter-marked transient failures.
`preReceiptReconciliation.query` records key or ticket query, timeout, bounded
attempt results, adapter reason and detail, backend/source, row count and launch
IDs. Failure diagnostics log when the evidence changes. Census and builder
routing retain ledger failure details and suppress unchanged repeated failures.

After the persisted dispatch deadline, a successful empty idempotency-key query
settles a fenced keyed intent as `no-dispatch`, reason `keyed-no-launch-proven`.
CLOSERPENDINGDEAD-01 permits earlier settlement of a `submitting` intent only
with a matching local pending lease, its watcher proven dead or its recorded
PID start time replaced, no surviving recorded submitter, no process carrying
the dispatch key, and a subsequent successful empty exact-key ledger query.
A bounded `ps` scan (one second, 4 MiB, untruncated arguments) runs before the
ledger read so a launch committed while its submitter exits is still observed.
The scan accepts system rows such as macOS `kernel_task` (PID 0); recorded
watcher and submitter handles still require positive PIDs. An observed watcher
PID overrides an earlier ESRCH: a matching recorded start time is live, a
different verified start time proves reuse, and missing, invalid or mismatched
identity stays `unknown` with reason `watcher-identity-unverified`.
New intents record `dispatchWatcher` and `dispatchSubmitter` as `{ pid,
startedAt }`; start times are UTC at the operating system's second resolution.
The background submission records the actual child before awaiting its receipt.
An interrupted identity write is covered by the key scan. Old keyed intents
without child identity can recover with the same complete scan and dead-watcher
proof. A live recorded child holds even if its arguments no longer show the key.
Unreadable, malformed, empty or overflowing process observations keep today's
wait to the original deadline; unknown watcher identity cannot authorize early
settlement. Missing or foreign-host leases, replacements and existing launch
rows cannot authorize an early re-take. The existing deadline path is unchanged.
Early settlement uses `no-dispatch`, reason `dead-submitter-no-launch-proven`,
defers the lease and refunds the intent retry increment once. The next ordinary
admission in that poll still enforces current-head review binding, eligibility,
lease acquisition and retry limits. `preReceiptReconciliation.processes` stores
bounded watcher, submitter and key-presence evidence, without command lines.
`ama_closer.pre_receipt_dead_submitter_reclaimed` logs that evidence and the
empty-key query. A crash after lease deferral replays only after re-proving the
same evidence against that unchanged deferred lease. No config key, CI gate or
live-state repair is added.
Settlement defers a matching pending lease and rolls back the intent retry
increment once; retry ledgers and merge eligibility remain authoritative.

CLOSERORPHAN-01: the current PR/head's settled `no-launch` reconciliation with
a successful empty query for the record's idempotency key may authorize a host
teardown request when the self-owned worktree lacks launch metadata. Admission
reads this proof under the PR lock before replacing the intent. Refused teardown
preserves the record and stores `preReceiptReconciliation.orphanReclaimRefusal`
as `{ reason: <host refusal> }`, replacing the previous reason only when it
changes. This bounded marker suppresses duplicate `closer_orphan_reclaim_refused`
events across polls/restarts. Successful dispatch replaces the prior proof and
marker with its new intent/receipt. Unknown evidence without this proof and
live or unknown launch-bound runs retain custody. No lifecycle state is added.

`bin/settle-legacy-closer-intent.mjs` also supports expired keyed intents. For
keyed recovery it additionally queries the entire closer ticket at or after
`lastAttemptedAt`, without repo/head filtering. A successful empty ticket query
proves absence even if a recorded predecessor ID names another worker or the
key read is unreadable (`closer-ticket-no-launch-proven`). Any closer row in
that window refuses this ticket-based recovery. The SDK query is grant-scoped;
it does not reproduce the deleted Postgres reader's global unidentified-row
check. The consumer uses an inclusive UTC attempt boundary and adds no
repository, head or terminal-status filter. Full grant coverage is an activation
prerequisite; filtered emptiness is not independent proof of global absence.
An operator key read returning zero cannot bypass an unreadable
supplemental ticket query. A unique own-key terminal closer receipt can instead
be recovered with the same identity rules as native reconciliation, including a
missing ticket. Apply records `settlement-authorized` before recovery and
`settled-terminal-receipt` only after ordinary terminal reconciliation settles
the matching lease. A live receipt is refused as `closer-receipt-exists`; an
unsettled terminal receipt reports `receipt-settlement-pending` and records
`receipt-adopted-settlement-pending`, with persisted record/lease states in audit
evidence. Adoption is a completed mutation, even when settlement remains pending;
re-running is safe because the ordinary observer owns the promoted lease. Dry-run previews
receipt recovery without writes; it does not prove subsequent terminal settlement.
Conflicting, multiply identified or same-ticket wrong-head receipts remain
ambiguous even when terminal; an empty ticket query cannot settle them.
Dry-run remains the default;
apply requires the directory owner's UID, an operator reason, and a durable
`settlement-authorized` audit before lease/intent mutation, followed by the
completion audit. Audit evidence includes the recorded ID and both queries.
A promoted lease can be removed only if the same successful key query proves
its exact recorded ID belongs to a foreign ticket and the ticket query proves
closer absence; removal compares the unchanged lease under its mutation lock.
Source changes authorize no live recovery action.


CLOSERGATE-01: an unresolved `dispatching` record holds only its own PR/head.
Pre-receipt records never appear as global active launches or consume concurrent
launch capacity. Keyed intents retain their own exclusion until proven absent or receipted;
keyless legacy records retain stale/orphan escapes in active-record listings.
Authoritative merged/closed PR metadata bypasses intent holds. No age escape
fabricates a no-launch outcome or cancels a keyed intent. Age, a dead watcher,
a missing lease and a predecessor's terminal launch cannot prove no submission.

Reconciliation reads authoritative PR lifecycle metadata, never dispatch-record
state. The native per-PR caller supplies its PR snapshot; directory/CLI repair
uses a bounded live GitHub REST read (or the injected state resolver). Confirmed
closed/merged PRs retire fenced intents at any head as `completed`, reason
`pr-terminal`, with `preReceiptReconciliation.status: pr-terminal` and
`observedAt`. This ends intent holds and inspection paging without asserting
no submission, canceling a worker, changing leases or refunding retry budgets.
Unreadable PR state permits canonical exact-key receipt recovery, but otherwise
holds without mutation or paging. Live PR reads allow one transient retry with
a 3-second per-call timeout and a 5-second total budget. A terminal PR discovered
during reconciliation immediately stops downstream dispatch admission. After any yielding read
or alert enqueue, an unreadable or changed lease defers the write safely.

New attempts persist a unique `dispatchIdempotencyKey` passed unchanged to
`hq dispatch --idempotency-key`. A nonblocking per-PR flock spans preparation,
submission and receipt persistence. `dispatchPhase: prepared` precedes
`submitting`, which is durably written before invoking HQ. Native dispatch-record
updates take the same fence. A busy fence defers a competing writer; it cannot
replace an owner's intent. Reconciliation rechecks the complete record and lease
after yielding for evidence, preserving replacements and concurrent annotations.

The native watcher and `bin/reconcile-ama-closer-dispatches.mjs` use the same repair:

- One canonical ledger row matching the exact key, AMA ticket and repository
  recovers the receipt as `dispatched`. It promotes only a matching dead-owner
  pending lease, resumes a matching already-promoted lease, or preserves lease
  absence. Launch status and retry descendants then use ordinary reconciliation;
  receipt recovery grants no merge authority.
- A `prepared` attempt, matching locally dead pending owner, held PR fence and
  successful empty key lookup proves no submission. It settles `no-dispatch`,
  reason `interrupted-before-submission`, and terminalizes that pending lease
  as `deferred`. The intent's retry increment rolls back once. A crash after
  terminalization resumes this transition. The original owner may also settle
  its own prepared intent on a pre-submit return while still holding the fence.
- Keyed submitting attempts without the complete dead-submitter proof above,
  and ambiguous or unreadable evidence stay explicitly unknown. Successful empty-key reads after expiry settle absence. `preReceiptReconciliation` stores a fixed `firstObservedAt`,
  `deadlineAt`, latest `observedAt`, bounded reason and status. The diagnostic
  deadline is the original dispatch timeout (30 minutes from first observation
  if unavailable). On expiry status becomes `inspection-required`; ownership
  remains held for its own PR/head. The existing alert outbox emits a SEV1
  inspection page naming PR, head and reason. Its identity uses the attempt key
  (legacy fallback: original attempt timestamp), so enqueue retries after a
  crash cannot duplicate a page. `alertedAt` records successful enqueue; failures
  log and retry without releasing ownership. Dry-run never enqueues. Repeated
  diagnostics write at most once per minute and log changes in status, reason or query evidence. No accumulating history or launch-timestamp refresh is added.

### Legacy ticket/time evidence (LEGACYINTENT-01)

A legacy `dispatching` intent has no `dispatchIdempotencyKey`. Under the same
PR fence, query SDK `dispatchLookup` with `ticket_ref: AMA-PR-<number>` and
`requested_at_or_after: lastAttemptedAt` (inclusive, normalized to UTC ISO).
The consumer adds no repository or head filter: any visible row in range
keeps ownership held, including an exact PR/head match. This repair deliberately
does not adopt unkeyed rows. Earlier launches, including a retained predecessor
LRQ, do not prevent settlement. An invalid attempt timestamp, failed/unreadable
query, or malformed/null launch timestamp cannot prove absence.

SDK 0.8.0 filters observations by grants and cannot attest global absence.
Empty ticket or idempotency lookups therefore return unavailable with
`dispatch absence scope unproven`; they preserve the pending lease, dispatch
intent and charged retry. A missing launch in a positive snapshot also retains
ownership. Positive receipts remain eligible for ordinary recovery. Ordinary project/repository
grants remain a deployment prerequisite, but do not enable absence settlement.
The exact operator entitlement and selector-bound producer proof can
qualify empty key/ticket reads; ordinary grants alone cannot. See the exact
absence recovery contract below. There is no canonical-ledger fallback.

`preReceiptReconciliation.query` records the bounded query kind, ticket,
inclusive attempt-time lower bound, limit (one row is sufficient to refuse),
read success, row count, launch IDs and secret-free backend/source or failure
reason. SDK evidence records backend `app-contract` and source `app-sdk`.
The retired `--ledger-target` option is rejected before reconciliation; it can
no longer imply a canonical ledger read or select a different evidence source.
The result is recorded on automatic reconciliation as well as operator apply. No ledger DSN or credentials are stored in this evidence.

For one PR and **dispatch-record head**, run as the dispatch directory owner:

```bash
node bin/settle-legacy-closer-intent.mjs \
  --root-dir /path/to/review-root --hq-root /path/to/hq-root \
  --repo sample/project --pr 42 --head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
# Repeat the same command with: --apply --reason 'incident evidence recovery'
```

Dry-run is the default and prints JSON evidence without changing the intent,
lease, retry ledger or audit store (a companion lock file may be created).
`--head` accepts uppercase or mixed-case hex and normalizes it to lowercase for
record lookup, identity checks and audit rows. `--apply` requires `--reason` and
the directory owner's UID, verified through `process.getuid` on a POSIX host.
If UID verification is unavailable, apply fails closed before reconciliation
or audit writes; there is no ownership bypass for testing. Dry-run skips this
UID check. Apply uses the same fenced check, writes and fsyncs a
`settlement-authorized` row before mutation, then appends `settled-no-dispatch` or `refused:<reason>` under
`data/operator-mutations/YYYY-MM.jsonl`. Rows include actor, PR, dispatch head,
operator reason, invocation ID and query evidence. Audit-write failure before
mutation refuses settlement. An authorization row without a completion row
means interrupted apply; rerun the command to inspect current state. Inconclusive
evidence exits nonzero and cannot release ownership. The command only handles
legacy intents, reads authoritative PR state through the shared reconciler,
and performs no GitHub mutation or dispatch.

Run the existing reconciliation CLI **as the daemon owner**, with its explicit
`--root-dir` and `--hq-root`, first with `--dry-run`. Unlike the settlement
command, this older reconciliation CLI still accepts and validates `--ledger-target`
and prints its resolved label for compatibility; SDK launch reads ignore that
target. Its printed `ledger` label is not launch-query provenance. Check the
recorded `app-contract` / `app-sdk` evidence and complete grants instead.
Dry-run preserves intent, lease and budget bytes; a companion lock file may be
created. `preReceipt` counts report recovered, no-launch, retired, unknown and held cases.
A source-code change does not authorize production apply. Do not run apply
against PR 8918 under the source-fix authorization.
Missing credentials or inaccessible rows mean unknown, not absence. Preserve
prompt/scratch evidence while ownership remains unknown. No new configuration
keys, launch route, retry allowance or merge/finalization gate is introduced.

## Fleet retry ownership (SCRATCHRACE-01)

Liveness reads follow launch-ledger `metadata.retryOf` descendants transitively;
a non-terminal descendant keeps the recorded ancestor's scratch and prompt
owned. No additional durable store is introduced. Each dispatch attempt has a
unique `promptPath`, including retries of the same PR and reviewed head.

A `uq_worker_runs_live_logical_job` refusal triggers a fresh retry-chain read
for the existing record's non-null `launchRequestId`. Only a proven non-terminal
descendant restores the predecessor's IDs, scratch, prompt and retry count,
with `state: dispatched`, `reason: dispatch-retry-live`,
`lastObservedStatus: requested`, and `liveRetryLaunchRequestId` naming the live
retry. Terminal outcome fields are cleared. Restoration uses the identity that
owns the ancestor LRQ; its `headSha`, `reviewedSha` and `targetRemediationSha`
never change. If admission targeted a different head, that target is left as
`no-dispatch`, reason `dispatch-retry-live`, with `retryOwnerHeadSha` pointing
to the original record and null launch IDs, scratch and prompt. The target's
pending lease is removed rather than assigning another head's LRQ to it.
Later admissions follow `retryOwnerHeadSha` to the original owner before any
liveness or claim-refusal probe; pointer cycles terminate without inventing a launch.
A same-head restore promotes the pending lease with the ancestor LRQ.

An unproven refusal, including one without a predecessor LRQ, follows the charged
`dispatch-failed` path and existing capped, paged prelaunch recovery. It cannot
suppress merge-agent fallback by claiming fleet ownership. If the refusal-time
retry probe is itself unreadable, charge the failure but retain the predecessor
LRQ and artifacts on its original identity as `dispatch-failed`, reason
`dispatch-retry-chain-unreadable` (or `dispatch-retry-identity-mismatch` for a
foreign descendant); release the new pending lease and remove its unused artifacts.
Suppress fallback until a readable probe can
resolve ownership. No dispatched lease is fabricated. Retry-query failures retain
the successfully read base status with `retryChainUnreadable: true`; that status alone cannot authorize lease settlement, scratch cleanup or
re-dispatch. Malformed unrelated JSON metadata is skipped by both ledger backends.

Predecessor scratch deletion is deferred until the current PR's admission
decision; terminal chains and non-retry failures clean up normally. Interrupted
admission retains that PR's deferred artifacts. Terminal scratch for other PRs
is cleaned immediately by capacity reconciliation, even if admission later aborts.
Admission and cleanup use the same repository identity (`dispatchContext.repo`,
then `prMetadata.repo`, then top-level `repo`) and PR number (`dispatchContext.prNumber`,
then `prMetadata.prNumber`, then top-level `prNumber`). Unlaunched attempts remove their
own unique prompt and scratch; launched prompts remain retained evidence. The
scratch sweep applies the same launch-chain rule over terminal owner records.
SCRATCHLEAK-01 changes scratch lifetime without adding dispatch fields: terminal
cleanup retains recorded live PIDs and launch lease holders, and the sweep uses
existing observation/update/dispatch timestamps plus directory age for bounded
cwd-timeout recovery. No timeout ages away a positive holder or live retry.
Historical terminal records are probed only to discover live descendants;
missing or unreadable probes preserve their stronger evidence without poisoning
other records' capacity reconciliation.

## Purpose

`data/follow-up-jobs/ama-closer-dispatches/` records the AMA closer's current
dispatch state for a pull request head. The watcher, follow-up daemon, and
reapers use these files to avoid double-dispatching terminal remediation, to
reattach to a live closer, and to release stale launch records after bounded
recovery checks.

The file is keyed by `(repo, PR, headSha)`. `headSha` is the dispatch-record
identity and filename SHA, not necessarily the commit that produced the posted
review verdict. For stale-review terminal-hammer redrive, current writers store
the live remediation target in `headSha`/`targetRemediationSha`, while
`reviewedSha` preserves the posted-review commit for audit paths and freshness
guards. Human-readable routing reasons such as `exhausted-final-hammer` belong
only in `dispatchReason`, never in a field whose contract is a Git commit SHA.

## Files

Directory: `data/follow-up-jobs/ama-closer-dispatches/`

| File | Shape | Contract |
|---|---|---|
| `<repo-slug>-pr-<number>-<head-sha>.json` | AMA closer dispatch record | One current record per `(repo, PR, headSha)`. The repo slug replaces `/` with `__` and unsafe filename characters are replaced with `-`. |

## AMA Closer Dispatch Record

| Field | Shape | Contract |
|---|---|---|
| `schemaVersion` | number | Current value is `1`. |
| `repo` | string | Repository full name, such as `owner/repo`. |
| `prNumber` | positive integer | Pull request number. |
| `headSha` | string | Dispatch-record identity SHA and filename key. Current stale-head redrive writers use the live remediation target SHA. |
| `reviewedSha` | string or null | Commit SHA that carried the posted review verdict; preserved for audit/freshness even when `headSha` targets newer remediation. |
| `targetRemediationSha` | string or null | Live PR head SHA targeted by HAM remediation; may differ from `reviewedSha` during stale-review exhausted-lane redrive. |
| `unresolvedForkHeadSince` | optional ISO timestamp or null | First unresolved head observation (unidentified fork repository, or a same-repo branch whose existence cannot be read). Preserved across unknown-head deferrals; cleared on confirmed metadata. Six hours of unresolved evidence stops retries for operator inspection. Legacy records start the window on their next unresolved observation. |
| `observedHeadSha` | optional string or null | Head returned by the last pre-launch live probe when it differs from the targeted head; null if unavailable. Diagnostic evidence only. |
| `dispatchReason` | string or null | Operator-visible reason for dispatch, such as `exhausted-final-hammer`. |
| `workerClass` | string | Logical closer class requested by AMA, usually `hammer`. |
| `dispatchWorkerClass` | string | Physical worker class passed to HQ after harness fallback. |
| `workerId` | string or null | Stable HQ worker id for this closer launch when AMA supplies one. Hammer records include `hammer-ama-pr-<PR>-<scope>` where `<scope>` is derived from the target head or existing record. Legacy records may omit this field; recovery falls back to the old bare `hammer-ama-pr-<PR>` only when no scoped id is recorded. |
| `promptPath` | string or null | Prompt file handed to `hq dispatch`. |
| `promptDir` | string or null | Directory holding durable AMA closer prompts. |
| `hqRoot` | string or null | HQ root used for the dispatch. |
| `state` | string | Launch state such as `dispatching`, `dispatched`, `launch-terminal`, `dispatch-deferred-transient`, `deferred-by-drain`, `dispatch-failed`, `no-dispatch`, or `completed`. `launch-terminal` releases launch capacity without asserting merge success. |
| `dispatchIdempotencyKey` | optional string | Unique native HQ admission key for this attempt; unchanged across its inline retries. Absent on legacy intents. |
| `daemonHandoffId` | optional string | Matches the failed-closed receipt in the closure-wait database. Written before submission so a recovered launch can release that refusal on terminal evidence. |
| `closerRevision` | optional string or null | Producer code revision recorded with the dispatch intent. Exact-key receipt recovery uses this value for the hammer charge. Legacy intents without it record unknown provenance. |
| `dispatchPhase` | optional `prepared` or `submitting` | Submission boundary, meaningful only with the new key/fence protocol. Never inferred from age. |
| `dispatchWatcher` / `dispatchSubmitter` | optional `{ pid, startedAt }` | Watcher and actual dispatch child identity. `startedAt` is a UTC ISO timestamp at second resolution, or null when capture is unreadable. Missing evidence stays conservative; the key scan also covers descendants and crashes before child persistence. |
| `preReceiptReconciliation` | optional object | Bounded status/reason and observation/deadline evidence described above. `receipt-recovered` and `no-launch` store `observedAt`; legacy outcomes also store the bounded `query` evidence above. Unknown uses the fixed inspection horizon; `alertedAt` optionally records the durable inspection alert enqueue. |
| `dispatchId` | string or null | Dispatch id parsed from HQ output when available. |
| `launchRequestId` | string or null | Launch request id parsed from HQ output when available. |
| `unadoptedLaunchRequestId` | string, optional | Foreign launch receipt rejected using authoritative ticket evidence. Retained for diagnosis after clearing `launchRequestId` and `dispatchId`; it grants no closer ownership. Reconciliation refunds a previously charged foreign launch once. |
| `infraRearmLoggedLaunchRequestId` | string, optional | Launch whose `ama_closer.infra_dead_hammer_rearm` event was already logged. The event is skipped while this equals `launchRequestId`, so it is logged once per launch whatever the re-arm reason. Stamped only while the record still names that launch. |
| `retryCount` | non-negative integer | Monotonic launch/pass attempt identity. Admission subtracts `unexecutedRefundCount` from this value when enforcing the per-head redispatch bound. Transient and branch-holder refusals preserve budget. |
| `unexecutedRefundCount` | non-negative integer, optional | Number of durable non-execution or independently observed operator-label deferral refunds reconciled for this dispatch head. A label-deferring hammer may have run; this is admission credit, not proof that it never executed. Defaults to zero; reset when the dispatch head advances. Does not reset retry/pass numbering or refund lifetime charges. |
| `labelGateRefundedLaunchRequestId` | string, optional | Launch already credited for a typed operator-label deferral corroborated by a matching live gate on that exact head. Prevents repeat label refunds and duplicate credit during later HAMREFUND-01 or exited-without-close reconciliation. |
| `previousUnexecutedLaunchRequestId` | string, optional | Most recently reconciled non-execution launch, retained after clearing `launchRequestId` and `dispatchId`. Keeps the refunded record discoverable as the review series owner during slow retry. |
| `branchHolderBlockCount` | non-negative integer | Count of branch-holder refusals for bounded same-PR worktree cleanup. |
| `prelaunchRefusalSlowRetry` | optional object | Durable bounded retry window; fields below. Pre-launch refusals apply before launch IDs exist. `non-execution` also applies after a durable harness death; its window survives admission of replacement launches. |
| `prelaunchRefusalSlowRetry.startedAt` | ISO timestamp | First observation that fast pre-launch retries are spent, or a durable non-execution launch is reconciled. Authoritative six-hour window origin, preserved across failed slow attempts and aged holder-counter resets. |
| `prelaunchRefusalSlowRetry.kind` | string | `branch-holder`, `dispatch-refused`, or `non-execution`; retains slow-retry ownership independently of the current refusal counter. |
| `prelaunchRefusalSlowRetry.pagedAt` | optional ISO timestamp | Successful initial slow-cadence alert delivery. |
| `prelaunchRefusalSlowRetry.exhaustedPagedAt` | optional ISO timestamp | Successful window-exhaustion alert delivery. |
| `lastObservedStatus` | string or null | Most recent worker status observed through HQ/session-ledger probes. Lifecycle cancellation uses HQ's reported status, or `terminal` when HQ confirms termination without naming a status; both release dispatch reservations. |
| `lastObservedAt` | string or null | ISO-8601 timestamp for the latest worker observation. |
| `terminalLaunchStatus` | string, optional | Terminal session-ledger launch status, or `not-found` for an expired missing launch, recorded on `launch-terminal` records by launch-capacity reconciliation. PR ownership reconciliation also writes it when settling the matching dispatched lease; terminal observation also writes `state: launch-terminal` before merge evidence is resolved. Cleared when launching again. |
| `reconciledAt` | string, optional | ISO-8601 timestamp when launch-capacity reconciliation wrote `launch-terminal`; cleared when launching again. |
| `lastAttemptedAt` | string or null | ISO-8601 timestamp for the latest launch attempt. |
| `dispatchedAt` | string or null | ISO-8601 timestamp for a confirmed or ambiguous launch. |
| `createdAt` | string or null | ISO-8601 timestamp from the first write when available. |
| `updatedAt` | optional string or null | ISO-8601 timestamp from the latest write when available. For drain deferrals, records the initial refusal or last confirmed active drain poll; lane hints expire after 300 seconds. Legacy drain records fall back to `lastAttemptedAt`. |
| `drainEpoch` | optional string or null | Epoch parsed from an exit-6 drain-in-effect refusal. Diagnostic scheduling evidence; grants no launch or merge authority. |
| `lastFailureTransient` | boolean or null | Whether the latest launch refusal was classified as transient. |
| `lastError` | string or null | Sanitized last error or recovery note. A hammer that ended `succeeded` with its PR still open records the same value as `outcome` here. `hammer-outcome-unconfirmed:<why>` means the live PR state (`live-pr-probe-failed`, `live-pr-state-unknown`) or, for an open PR without a local no-merge audit, its comments (`audit-comments-unreadable`) could not be read, so the launch was retained for another tick. |
| `outcome` | string or null | Resolved lease outcome written during terminal-launch reconciliation (`succeeded` for confirmed merge, otherwise the reclaimable no-merge outcome). Existing successful-process/open-PR classification also writes: `failed-without-merge` (a terminal no-merge audit exists for the current head), `hammer-exited-without-close` (none does; HAMBG-02), or `no-merge:concurrent-writer`. Also written by `closer-terminal-cancel.mjs` for lifecycle settlement (`succeeded` only with matching-head AMA success audit, `no-merge:pr-closed-externally` after HQ cancellation), and by the stale-window reaper for an external merge (`no-merge:pr-merged-externally`). The lifecycle writer locates a rekeyed lease's original dispatch head before updating this record. Unlike lease `terminalOutcome`, this field annotates the dispatch record and may be absent on older records. |
| `status`, `reason`, `terminalOutcome`, `closureAuthority` | string or null | Terminal/no-dispatch annotations used by recovery and audit paths when present. |

## Operational Contract

BRANCHPROBE-01 reuses `dispatch-deferred-transient` for an open PR whose exact
head ref cannot be confirmed. `reason: live-head-branch-unknown`,
`headBranchExists: null`, `prState: OPEN` and `headRefName` describe the probe;
`lastError` records the read failure and `lastFailureTransient` is true.
No launch receipt is assigned, `retryCount` is restored to its pre-attempt
value, and the pending lease is released for the next poll. Only a successful authenticated `gh api` matching-refs read lacking the exact
ref writes `headBranchExists: false` and the existing
`abandoned-pr-closed / live-head-branch-missing` annotations. A null head
repository alone cannot authorize abandonment.

When the probe identifies a fork but cannot resolve its repository URL, or a
same-repo branch read keeps failing, `unresolvedForkHeadSince` retains the first
such observation. On an unresolved observation at least six hours later, state
becomes `no-dispatch`, reason `live-head-fork-unresolved` (fork) or
`live-head-branch-unresolved` (same-repo branch), with `lastFailureTransient: false`. The pending
lease is released and launch budget remains unchanged. Subsequent closer calls
return `needsOperator: true` without re-probing that head. Confirmed metadata
before expiry clears the timestamp; a new reviewed head or an operator reset of
the dispatch record re-arms confirmation. This is an inspection hold, not an
assertion that the PR or branch was deleted.

A later CI-blocked wake refusal does not retire an earlier `dispatching` intent.
The interrupted dispatch reconciliation contract above supersedes dead-owner/age rollback.

- New output without ticket evidence retains an unreceipted `dispatching` intent
  and pending lease for exact-key recovery. An explicit foreign identity settles
  only the new attempt as `no-dispatch`, with a superseded lease and prior retry
  count. Legacy receipted records retain their conservative charge until
  authoritative foreign-ticket evidence retires them and refunds that charge
  once. Missing ticket evidence cannot authorize another spawn.
- Active `dispatching` and `dispatched` records reserve the same `(repo, PR)`
  from follow-up consumption until native proof settles the intent; receipted
  records retain their established status/observation window.
- A same-worker provision-slot lock timeout with a proven live holder and no
  launch receipt settles as `dispatch-deferred-transient`, with
  `lastFailureTransient: true`, the refusal in `lastError`, and unchanged
  `retryCount`. The failed attempt releases its pending lease and no longer
  reserves launch capacity, allowing provisioning to retry on the next poll.
  A receipt retains ownership; a mixed diagnostic uses ordinary refusal rules.
- Recovery checks age records from the latest parseable timestamp among
  `lastObservedAt`, `lastAttemptedAt`, `dispatchedAt`, and `createdAt`.
- A `dispatching` record without parseable timestamps retains unknown ownership; a launch-only
  `dispatched` record without timestamps remains held until first observation.
- Dispatch capacity first applies record identity, age and lease liveness checks.
  Only launches that would otherwise consume a slot are probed in the ledger;
  aged-out historical records are left for manual reconciliation. Production PostgreSQL scans share one timeout-bounded read-only launch snapshot,
  including transitive retry descendants; SQLite uses its in-process indexed reads.
  Unreadable, missing or budget-skipped evidence retains same-PR ownership and
  reserves fleet capacity inside the bounded pending-launch window. Unreadable
  retry chains reserve the same bounded capacity even with a terminal ancestor.
  The watcher explicitly enables snapshots through its status wrapper and
  forwards the snapshot to every per-record read, including failed snapshots.
  Injected per-launch readers retain the one-second scan budget and stop further queries after an unreadable result. Cancellation is checked between
  probes. `dispatching` intents use the separate keyed reconciliation above; a retained
  predecessor LRQ is never used as evidence for the replacement attempt.
- The path and read-only JSON reader live in `src/ama/dispatch-record-read.mjs`,
  re-exported by the dispatcher for compatibility; hammer wakes import the leaf.
- Reconciliation annotates confirmed terminal `dispatched` launches as
  `launch-terminal`, preserving existing fields and leaving closer and merge
  leases untouched. Launch success alone is not merge success. Missing rows
  expire after the pending-launch timeout; an unparseable launch timestamp
  keeps the reservation until observation. New launch writes clear
  `terminalLaunchStatus` and `reconciledAt`. Capacity recognizes `reaped` and
  `cancelled` without widening the per-PR unknown-status retry/re-arm decision.
- Terminal-success ownership remains held while a live OPEN PR has an armed
  `autoMergeRequest` only within the 30-minute dispatched-lease window, measured
  from `updatedAt` (or `acquiredAt`) without extending it on observation. A no-merge
  audit bypasses this hold. Expiry emits `ama_closer.auto_merge_hold_released`
  and releases as `failed-without-merge` under ordinary retry/refund caps. A
  stale-active worker with ledger `succeeded` enters the live terminal-success
  classifier before retry/refund admission; the persisted observation remains
  `unverified-terminal-success` with raw `terminalLaunchStatus: succeeded`.
- Manual reconciliation must run as the canonical daemon account for the runtime
  root, pinning `--hq-root` to match the watcher and enabling the SDK reader
  only after producer/release/grant readiness. The reconciliation CLI retains
  legacy ledger-target validation and output labels, but they do not select
  the SDK launch evidence source or certify unfiltered absence.
  Atomic replacement takes the caller's ownership; see the owner-qualified
  commands in `docs/RUNBOOK-ama-closure.md`.
- `workerId` is authoritative for scoped hammer cleanup when present. Legacy
  records without `workerId` remain readable and use the historical unscoped
  hammer id as the fallback cleanup target.
- The closer reconciles the review series' newest launch. A launch on an
  advanced head writes its record under that head, so when a record for the
  same `reviewedSha` carries a newer `launchRequestId` and `dispatchedAt` than
  the reviewed-head record, the closer reads that one (HAMBG-02).
- The per-PR scan and the active-launch scan share one directory listing
  (`src/ama/dispatch-dir-names.mjs`). A stat of the directory decides whether
  that listing is reused. Any entry created, renamed or removed changes the
  directory mtime, and a listing taken within 2s of that mtime is never reused.
  Record contents are always read fresh.
- Writes are atomic JSON rewrites. Corrupt or unreadable records are skipped by
  bounded scans so one bad file cannot blind later active reservations.
- Exhausted pre-launch refusals retry at most once per pending-lease reclaim
  window (about 31 minutes by default), for six hours from the first exhausted
  observation. `startedAt` and both page markers survive every pre-launch write,
  including `dispatching` and subsequent failures. Resetting a branch-holder
  counter does not restart fast retries or extend the deadline. A confirmed
  launch clears pre-launch refusal windows. A `non-execution` window survives
  replacement admission and later deaths; a new head resets that window and
  `unexecutedRefundCount`, while PR-wide lifetime charges remain intact. Exhaustion
  stops retries and pages once with the latest refusal. Failed alert deliveries
  retry on later ticks; process-local debounce limits repeat pages if persistence
  fails, but does not survive a watcher restart. No new schema version is needed
  for this optional additive field.

- HAMREFUND-01 requires durable signal/tool-host failure fields, the same
  live OPEN head, no terminal local audit, readable absence of a no-merge
  closing audit and a cleanly missing merged signal with repository producer
  evidence. It refunds series/target charges once per retained launch identity,
  preserves lifetime charges and suppression, cleans up the worker, records the
  failed pass and terminalizes the lease before arming `non-execution` slow retry.
  A concurrent record change emits
  `ama_closer.unexecuted_refund_dispatch_record_changed` with the refunded LRQ.
  The ledger refund remains durable and is idempotent on reconciliation.
- Before eligibility, the current PR reconciles its own terminal ledger launch
  independently of the fleet scan budget. Its record becomes `launch-terminal`;
  confirmed no-merge settlement writes `outcome` and `terminalOutcome` alongside
  the matching lease. A live OPEN same-head probe releases a successful process
  exit after the 60-second grace when `terminal_at` is readable; without that
  timestamp the same-head exit releases immediately. Armed auto-merge adds only
  the bounded hold described above. Merge evidence and
  successful audits stay sticky. Series, target, lifetime and refund caps remain
  authoritative; unreadable PR evidence retains existing ownership bounds.

## Operator-label deferral credit (LABELGATE-01)

A latest `deferred` audit attempt with `reason: operator-label-required:<label>`
is eligible only while the closer independently observes that matching label
gate on the current live head. The recorded hammer must match the retry ledger's
latest dispatched head and reviewed-head job key, and the attempt timestamp must
be at or after its dispatch. A hammer-written reason alone grants no credit.
The existing PR 1261 refund operation records the LRQ in
`unexecutedLaunchRequestIds`, reducing series/target charges once while retaining
lifetime charges and suppression. The record's marker and
`unexecutedRefundCount` are updated once; later signal/non-execution or
exited-without-close reconciliation cannot grant another credit to that launch.

Terminal-worker cleanup, lease settlement and pass/token accounting run before
the label refund and hold.
The label refund itself does not perform those operations. Its receipt is
separate from dispatch ownership; see [Operator Label Holds](operator-label-holds.md).

A final live-probe head movement writes `state: no-dispatch`,
`reason: dispatch-head-context-changed`, and `observedHeadSha` before charging
retry budget. Stale context with no reviewed-head binding returns
`dispatch-head-context-unavailable` after lease reconciliation and evidence-hold
probing; it does not create a new dispatch record or launch a worker.

## Configuration refusal (UNREGREPO-01)

A dispatch refused with `repo_unregistered`, without launch evidence, stores
`state: dispatch-configuration-refused`,
`closureBlocker: dispatch-configuration-refused:repo_unregistered`, and
`lastFailureTransient: false`. Its retry count is preserved and its pending
lease is released. Rechecks use the normal pending-lease reclaim interval;
successful admission sets `closureBlocker: null` and `state: dispatched`.
Repository-wide paging receipts live in
[AMA dispatch configuration receipts](ama-dispatch-configuration.md).
Legacy no-launch records whose last error names `repo_unregistered` are
reclassified on observation, including records with an exhausted generic slow
retry window. Only that configuration refusal bypasses generic prelaunch retry
exhaustion; hammer launch/lifetime caps remain unchanged.

## Deploy drain scheduling (DRAINDEFER-01)

Exit 6 with an anchored `dispatch refused: drain in effect` line records
`state: deferred-by-drain` and `drainEpoch`.
`drainEpoch` preserves the complete non-whitespace epoch token up to a comma or
closing parenthesis, including formatted or alphanumeric identifiers; absent
epochs are null. Drain classification requires exit 6 and the anchored diagnostic.
Incidental drain text or another exit code does not qualify for drain retries.
No launch IDs means the pending
lease is released, the retry budget is preserved, and inline transient retries
are skipped. The drain lookup and hint retirement resolve the head from
`prMetadata.headSha`, then `reviewState.headSha`, then
`dispatchContext.reviewedSha`, then top-level `headSha`, using the first
non-empty value. On each watcher pass the closer reads `hq dispatch drain-status
--no-reap` for its HQ root (and ledger DB override when supplied). Any active
drain, including a newer epoch, keeps the PR deferred. A clear drain re-enters
ordinary live-head, eligibility, lease and capacity admission on that pass.
Unreadable status falls back to ordinary dispatch, whose refusal is authoritative.

The lane reads the current-head closer record before applying backoff. Only
hints younger than 300 seconds bypass backoff and no-progress accounting.
`updatedAt` records the initial drain refusal and each confirmed active status
poll; legacy records fall back to `lastAttemptedAt`. Missing, malformed, future
or expired timestamps do not bypass accounting. The lane retires expired hints
independently of closer admission; either AMA kill switch retires them too.
When autonomous execution is disabled and the live head is unavailable,
orchestration retires the hint keyed to the reviewed head.
Existing lane debt is preserved, including debt predating the drain. Legacy
transient records with an exit-6 drain diagnostic obey the same freshness rule.
This recovery does not consume decision reset credit. Background settlement of
a drain refusal submits fresh work on the next pass instead of spending that pass applying an obsolete refusal.
Other exit-6 causes retain ordinary classification, inline retries and budgets.

Before ordinary admission resumes, the closer retires the drain scheduling hint
as `no-dispatch`, reason `drain-wait-ended`, so a new eligibility blocker uses
normal lane accounting. Hint cleanup is best effort and cannot refuse admission.
Other exit-6 diagnostics include dispatch preflight timeouts and worker-class
fallback refusals; these keep their existing transient/failure classification.

The external producer contract was inspected in agent-os commit
`071f52c62d802f03681ea69a5269a4384fa6cc93`:
`modules/worker-pool/lib/python/cwp_dispatch/cli_drain.py` (`cmd_drain_status`
and its parser) accepts `dispatch drain-status --no-reap --root <hqRoot>` and
optional `--db-path <ledgerDbPath>`; `drain_state.py:DrainState.to_json` emits
boolean `isDraining` and numeric `epoch`. The caller uses `cwd: AGENT_OS_ROOT`.
Invalid JSON or a missing/non-boolean `isDraining` is unreadable status, never
confirmed clearance. As with command failures, it falls back to authoritative
ordinary dispatch, logging once per HQ root/recorded epoch per process (bounded
to the latest 100 keys). Offline fixtures pin arguments, cwd and schema handling;
this repository does not execute the external producer during tests.


Launch status meanings come from the SDK-pinned public producer vocabulary
(`hq api spec --surface producer-contracts --format json`, contractVersion 1.x).
Boolean wire `terminal` and `succeeded` values take precedence when present;
status-only ledger rows use the producer definitions. `blocked_needs_decision`
and vocabulary-defined `blocked_`/`waiting_` states are parked: they consume no
closer capacity and settle an active lease as terminal `deferred`, but their
unchanged dispatch identity still owns the PR. They cannot be reclaimed,
redispatched by ordinary or orphan recovery, or lose their scratch directory
while parked. Parked observations are re-read rather than cached as final.
Positive resumed execution occupies fleet capacity again, including through a
matching rekeyed deferred lease. A resolved decision retains the same PR owner and fences
both closer redispatch and inline daemon merge, including after the observed
status is persisted as running. Only confirmed terminal launch/retry evidence
restores the existing retry/settlement policy. Unknown status or unreadable retry
evidence preserves the last ownership observation. The recovery probe persists
known resolved statuses; the secondary probe persists newly parked statuses
under the matching receipt identity.
The installed SDK 0.3.0 `readDispatchStatus` reader interprets its bundled
public `statusVocabulary`. Each explicit boolean wins independently, including
false; absent or invalid booleans use the vocabulary and malformed values carry
diagnostics. Launch aliases `completed`, `complete`, `done`, `cancelled`, `reaped`
and `rejected` remain unknown rather than authorizing success or retries.
Worker-run and app-owned lifecycle spellings are separate contracts. Unknown
status-only evidence remains unknown. No new durable states or fields are added.

Wire-only terminal ledger rows also override stale `starting`/`running` worker
observations and enter final-cap reconciliation. Successful launches persist
`lastObservedStatus: unverified-terminal-success` until independent closure
evidence is available; launch success alone never proves a merge. Merge-agent
retry predicates resolve missing statuses to `succeeded`/`failed` only after
terminality is confirmed, retaining the existing retry budget and label gates.
Normalized terminal events retain both SDK booleans; status probes accept
wire-only evidence and preserve explicit false values. Terminal wire evidence paired with an active or
unknown status string is persisted as `succeeded` or `failed`, rather than an
active closer status. Merge-agent phantom-handoff reconciliation and pending
comment retries project `status: succeeded` with explicit `succeeded: false`
as `failed` before crossing the status-string boundary.

Canonical payload/job identity and unidentified-row absence guarantees are PostgreSQL-scoped. Producer-shaped SQLite ticket recovery without projected ticket/head columns remains fenced/unsupported. Ambiguous identity must be handled before any foreign-receipt disposition, preserving the pending lease and charged attempt. Repository names compare case-insensitively. Deployment restores existing automatic daemon reconciliation; the operator dry-run does not freeze it.


NXA-07: successor selection belongs to `nextAction(snapshot)`. This store
retains execution/scheduling evidence and projects the selected action, actor,
reason, head, anchored deadline, decision key and queue intent. Diagnostic reason
text is not an eligibility registry. Automatic stops and unreadable evidence
retain recovery ownership; only explicit hold/draft/disabled intent selects the
operator. Existing durable attempt, lease, request and terminal fences remain.

## Truthful no-op observations (LVR-02)

A terminal hammer with a confirmed open PR and no current-head terminal audit
records `lastObservedStatus: failed`, `failure: no_work_done`, and a fixed
`failureReason`. `outcome` and `lastError` retain
`hammer-exited-without-close` for compatibility. A truthful no-merge audit also
records failed, with `failure: failed-without-merge` and its outcome as the
reason. Unreadable live state or audit evidence remains unconfirmed. Existing
settle grace, auto-merge hold, bounded no-close retry refund and the final-hammer
charge policy remain in force. A producer-reported `no_work_done` failure enters
the same live-evidence/refund path; it does not obtain extra retries.

Hammer and closer dispatch argv require `terminal-audit`; remediation argv
requires `push`. An exit code alone cannot satisfy these launch contracts.

## Exact operator absence evidence

See [the recovery contract](../dispatch-absence-recovery.md) for the exact expiring producer
entitlement, selector-bound proof and native audited settlement composition.
Ordinary filtered emptiness and partial/unreadable scope stay held. Durable
query evidence retains both absence proofs, including version, kind, `grant_id`,
selector and `observed_at`. Grant IDs must contain non-whitespace within 256
characters; proof selector keys must be own properties with defined values equal
to the query. Current receipt, submitter,
record/lease fences and once-only refund rules remain unchanged.


### Merge-capture read degradation (DOG-11)

Existing dispatch records may retain `mergeCaptureReadReason` with
`merge-capture-read-scope-denied` or `merge-capture-read-unavailable`, and
`mergeCaptureReadAt` with the observation timestamp. These diagnostic fields
record a refused or unavailable completion read while the closer continues
through missing-capture reconciliation. They never certify absence, delivery,
merge success or permission to skip live PR checks. A structured
`ama_closer.merge_capture_read_degraded` event carries the same reason even when
no dispatch record exists yet. No new lifecycle state or merge gate is added.


## Dead dispatch submitters (CLOSERDISPATCHDEAD-01)

Recovery reads now send `project_ref` and owner-qualified `repo` with the exact
key or inclusive ticket/time selector. The producer requires the existing paired
`dispatch_reads` grant and checks unfiltered canonical rows before returning
`canonical-exact-selector-absence`. Zero canonical matches prove no launch; a
hidden match, incomplete scope, unreadable identity, timeout or exceeded bound
still holds ownership. This fixes the ordinary recovery contract without
per-attempt operator entitlements; unscoped incident recovery remains supported.

Dispatch records add `hqProject` (the project passed to HQ; older records use
`adversarial-merge-authority`) and optional `interruptedAt`. SIGTERM/SIGINT stop
background admission and synchronously persist `state: dispatch-interrupted`
before aborting submissions or waiting on reviewer fences. It is a pre-receipt
intent: retain its lease, key and artifacts until native reconciliation adopts
the matching receipt or proves no launch. It never authorizes a direct retry.

`abandonAmaCloserLease` is asynchronous and invokes that reconciliation before
releasing a pending lease. Dead/reused PID plus process-start identity, no live
submission/key process and canonical absence settle to `no-dispatch` and a
terminal `deferred` lease in the same pass. Normal fenced reclamation admits
one successor; retry refund replays once. Live submitters, launch owners,
foreign hosts and uncertain evidence retain ownership. No live recovery is
performed by this source change. After normal producer then consumer deployment,
the runtime owner may observe organic recovery; existing smoke promises remain.


### Public dispatch metadata and logical logs

The client uses the pinned 0.12.0 SDK to request producer-owned dispatch files
by authorized launch/run identity. Closer discovery, teardown identity, daemon
owner identity, controller activation provenance and runtime stdout consume
public projections. Partial publication, changed slot identity, unavailable
transport and truncated output retain custody; none enables a native-file
fallback or authorizes merge. Existing merged/closed handling and exact-head
review authority remain unchanged.

Workspace discovery requires the separately granted
`worker.workspaces.observe` capability; Git checkout discovery uses the existing
`hq repo list --json` inventory. Host diagnostic, registry, deploy and admission
observations require `host.observations.read`; audit requests also require
launch scope. Managed CI is verified by its owner for the exact repository and
commit, without a worker-directory scan. App policy still chooses models,
interprets diagnostics and owns cleanup and merge decisions.

App-owned review databases, reply artifacts, audit receipts and workspace
records keep their existing storage and retention rules, including historical
HQ namespaces. They are not OS-owned dispatch metadata. The app's roster cache
contains prior public observations and labels its cached source explicitly.

Activation requires the merged producer, installed SDK and complete narrow
grants before a reviewed client reload. For this coordinated SDK release, the
existing artifact provenance gate remains a hold until the producer merges.
Then copy the exact merged artifact, verify its digest and update the consumer
producer record with the authoritative merge commit, following the SDK
coordinated-release procedure. Do not substitute a candidate revision.

## Recovered capacity decision (CIBLOCKRESUME-01)

An exact-head infrastructure-only stop released by `ci-infrastructure-recovered`
may retire its positively identified `blocked_needs_decision` launch's local
receipt. Under the PR intent lock, the writer compares the receipt identity,
CAS-deletes its matching closer lease, then records existing `state: no-dispatch`,
`reason: ci-infrastructure-recovered`, `recoveredLaunchRequestId` (the former
owner), `reconciledAt`, and null `launchRequestId`, `dispatchId`,
`lastObservedStatus` and `outcome`. Retry charges are refunded only through the
existing infrastructure refund contract. No HQ launch status is fabricated and
no decision is answered. If interrupted between writes, the retained receipt
permits the next poll to finish retirement. A competing lease/receipt wins.

The retired receipt explicitly clears the cached next-action launch observation
within the same pass. Running, foreign or unreadable launches and live/unknown
retry descendants retain custody. New closure still passes ordinary gates,
retry budgets and lease admission; retirement cannot merge anything.

A dispatch-only legacy response keeps its compatibility launch ID alias and
sets `launchRequestIdIsDispatchFallback: true`. That alias is not a launch-first
custody key; its lease omits `workerId` so worker/slot evidence remains the
reclaim source. Explicit `launchRequestId`/`lrq` responses keep launch-first custody.

## Zero-output refusal custody

`state: operator-escalated`, `owner: operator-escalated` and
`closureBlocker: dispatch-zero-output-refused` identify an explicit zero-output
admission refusal without a launched worker. `prelaunchRefusalSlowRetry` becomes
null and `lastFailureTransient` false. Optional `zeroOutputEscalatedAt` is written
after successful operator alert delivery; the same head is not dispatched again.
The process-local debounce covers a failed marker write. Historical refusal
records are adopted on observation; changed heads retain independent records.
No launch receipt is invented and no closer attempt budget is introduced.
