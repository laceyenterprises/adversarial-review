# Follow-Up Remediation Runbook

Local Codex launch preparation bridges broker/per-worker OAuth into
the isolated CLI file store and requires offline ChatGPT login recognition
before catalog retrieval or execution. An effective-auth failure follows the
existing `oauth-preflight-failure` path; do not retry it as an unauthenticated
paid request or diagnose the secondary missing artifact as the cause.
Broker refresh and provider routing remain unchanged. Owned staging is released
after snapshot handoff or preparation failure; terminal local reconciliation
uses `codexAuthOwnerId` to remove only its matching service credential, retaining
sessions. Missing/foreign legacy receipts authorize no deletion. See the
[workspace/auth contract](RUNBOOK-reviewer-workspace.md) and
[worker evidence fields](data-model/follow-up-jobs.md).

CIBLOCKINFRA-01: infrastructure holds follow proven-publication completion and
committed-unpublished detection. A published legacy wait completes on green
without requeuing a worker; moved/terminal heads clear its wait under lock.
The CI recovery owner revalidates zero-step jobs, reruns each workflow/head
once, then pages on a repeated infrastructure block. Max-rounds stops do not
qualify for historical refunds. See the [closure recovery contract](RUNBOOK-ama-closure.md#actions-billingquota-blocks-ciblockinfra-01).

Pending or unreadable CI at non-final closeout completes the worker round and
registers durable re-review intent with the watcher. `reReview.nextAction` stays
`wait-for-CI`; the `pending` review row supplies the active observer after the
follow-up job leaves `in-progress`. Reviewer CI admission holds until settlement:
green permits review, red requeues the remaining remediation round, including a
recovered non-final push whose CI is already red at closeout. A completed job at
that pushed head with a prior-head review retains this admission intent while
rounds remain. Final pushed heads keep their existing hammer handoff and
re-review suppression. Final fix-all is a separate one-round work order. It
reconciles the original reply against the recorded advisory titles and proves
publication with the matching HQ workspace, produced attestation and Git
replay. A verified pending-CI wait preserves the original review for closure.
Transient attestation reads retry the proof and retain the in-progress job for
up to one hour from the first deferred proof. An operator-only CI decline
leaves the advisory unresolved and follows the existing fallback review
admission path.
The comment identifies the final fix-all round and reports the PR-wide spend
alongside the ordinary remediation budget.

An empty external check rollup, including one containing only the excluded
adversarial gate, cannot satisfy CI admission or turn a `ci-blocked` review
green. For re-review and explicit review requests subject to the same CI
preflight, the watcher labels the deferral using prior review evidence.
An ordinary first review continues through its existing admission path.
A repository intentionally running without external CI needs operator
resolution of the re-review hold. The separate no-CI merge bootstrap does
not waive it.

### Missing pull request CI

On Adversarial Review PRs targeting `main`, the gated reviewer preflight
expects `npm test (Node 22)` and `npm test (Node 26)`. If both are absent from
a readable current-head rollup, it looks up the Test workflow by exact head
SHA. The lookup uses the existing GitHub read budget, at most one page every
five minutes per PR and head. The watcher logs changes in evidence and
coalesces repeated observations in a bounded in-memory cache.

| Watcher reason | Evidence |
| --- | --- |
| `ci-pr-workflow-not-observed` | The exact-head workflow listing shows no `pull_request` run for this PR. A successful `workflow_dispatch` run, if present, is logged separately by run ID. |
| `ci-pr-workflow-pending` | GitHub lists an active PR run. The listed run explains the wait while checks register. |
| `ci-pr-workflow-unsuccessful` | GitHub lists a completed unsuccessful PR run. Inspect the logged run for its conclusion and annotations. |
| `ci-pr-checks-not-reported` | The PR workflow reports success, while the two PR checks are absent from the rollup. |
| `ci-settlement-unknown` | The rollup or workflow evidence is unavailable or inconclusive. A failed, truncated or unassociated Actions read cannot establish absence. |
| `kb-no-required-checks` | Re-review proceeds for a declared KB repository when the shared proof finds no required checks on the base and no checks on the exact head. |
| `no-ci-configured` | Re-review proceeds for another repository when the same check evidence is empty and complete base and head tree reads show no CI configuration. An unreadable proof keeps the re-review waiting. |

A recent no-CI refusal can hold the same repository, base and head for up to
60 seconds before the watcher repeats the proof. Each admission requires a
fresh successful proof. Transient proof failures are retried on a later pass.

Use the PR checks view and the [workflow runs endpoint](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow)
with `head_sha` to compare job names, events and PR association. A missing run
is an observation at read time. GitHub can deliver events late, and the listing
does not explain why an event failed to create a run. Pending and failed checks
already reported on the PR follow the existing admission and remediation
rules. Workflow observations cannot satisfy the required-check gate or trigger
an Actions retry.

The gated preflight requires a confirmed rollup head before reporting pending
settlement or green admission; an omitted head leaves settlement unknown.
Workflow diagnostics validate every listed PR run's association before trusting
a matching run. Missing, empty or malformed association metadata leaves the
observation unknown. Among associated runs for this PR, an active run takes
priority over completed runs, including an older run re-run in place; otherwise
the latest listed matching run supplies the diagnostic.

For a final remediation with independently proven publication, a worker's
pending-check report or read-only CI watch failure can complete the source
round. The watcher observes the exact published head through its existing
managed read path. A worker HTTP 401 alone does not require intervention.
The existing read helper can recover a rejected credential within its managed
retry allowance. A legacy CI watch report bypasses publication recovery only
after the reconciler independently proves the push. A pending-CI tag does not
transfer an explicit approval requirement to the watcher. A permission or
policy denial with no authorized observation
names the operator as recovery owner and keeps CI unknown until a fresh
authorized read. The PR comment is the operator notice for this denial; this
receipt does not itself send a page. The worker's original check names and run
IDs stay with its reply. Use the completed job's `completion.publishedCiObservation` and
`reReview.nextAction` to identify the head, observation and successor.

When publication is unproven and CI has failed, an active non-final job retains
its existing retry ownership, including legacy jobs without a review head.
Reconciliation requeues that job instead of completing its owner prematurely.
The closeout snapshot describes the selected retry successor as live even if
the finished worker is terminal or its heartbeat is old. This projection grants
no retry budget; the existing bounded retry path still decides requeue.
Queued jobs then retain five minutes of pre-spawn custody from `pendingAt`
(or initial `createdAt`), and claims without worker records retain five minutes
from `claimedAt`. Spawned workers require process identity or fresh heartbeat
proof. Invalid, future or expired queue timestamps cannot retain closure.

Before claiming a remediation job, the daemon checks for a live AMA closer
lease for the same PR at any head, including a rekeyed hammer head. An active
closer dispatch record continues to defer claims after the lease's 30-minute
age threshold; stale leases without active dispatch evidence can expire.

The daemon also queries `hq merge-agent pr-owner --repo <repo> --pr <n> --json`
before claim. An observed live HQ launch or unreadable ownership evidence keeps
the job pending without charging a round. Each claim performs at most 25 lookups;
at that limit a durable filename cursor lets the next pass resume with later
jobs and wrap, including after restart. A fresh lookup precedes each claim.
The daemon asks again immediately before the worker spawns; a live or unreadable
owner then returns the claimed job to pending, budget neutral, with
`livePrOwnerDeferral` naming the owner. An HQ CLI without `pr-owner` defers as
`lookup-unsupported`; it never proceeds. Neither read reserves the PR: an HQ
launch admitted after the spawn-time lookup is HQ's admission to refuse. See the
[admission and spawn-time contract](data-model/follow-up-jobs.md#live-pr-owner-admission-snapshot-remediationowner-01).
To inspect a waiting job, run `hq merge-agent rescue <PR#>` (`REMEDIATION WAITING:`).

Operator-label CI holds belong to closure, not review-findings consumption.
Remediation may restore a review-flagged guarded change to its base state even
while its label gate is red. The final pre-spawn lifecycle gate gives
`stale-drift` and `stale-review-head` precedence over DIRTY conflict repair, so
those stopped jobs cannot launch a conflict hammer before their stale-state
condition is resolved.

## Builder authorship reads

Before routing legacy code-PR jobs, recovery persists canonical tags and recorded
evidence. PR reads retry transient failures twice within 15 seconds; unavailable
PR evidence or transient opener identity reads requeue for 60 seconds without
spending a round. Settled missing/conflicting authorship and own-family recovered
routes stop with a named operator and retrigger action. Body evidence accepts
explicit bare or HTML-comment Worker-Class metadata outside fenced examples.
See the [job contract](data-model/follow-up-jobs.md#builder-authorship-recovery).

<a id="interrupted-dispatch-intents-lac-2081"></a>

<a id="interrupted-dispatch-intents-pr-1453"></a>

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
SDK exact-key evidence carries nullable identity fields; producer adapters own
backend schema compatibility. Consumers no longer project database columns.

An explicit foreign dispatch receipt ends only the new attempt as `no-dispatch`,
reason `non-hammer-launch-not-adopted`: supersede its pending lease, restore the
prior retry count, and remove its unused scratch/prompt. Missing ticket evidence
still stays fenced for exact-key recovery. After a live logical-job refusal,
unreadable or mismatched retry evidence ends the new attempt as `dispatch-failed`
and releases its pending lease. Preserve the predecessor LRQ and artifacts on
their original head for the next probe; charge the existing bounded failure
budget and suppress fallback while that evidence is unresolved.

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

The operator tool also recovers a unique own-key terminal closer receipt with a
null/empty ticket under the native identity rules. Apply audits authorization
before recovery, then reports `settled-terminal-receipt` only when shared
terminal lease reconciliation completes. Live receipts remain held; unresolved
terminal settlement reports `receipt-settlement-pending` and audits
`receipt-adopted-settlement-pending` with persisted record/lease states. Re-running
is safe; the ordinary observer owns the promoted lease. Dry-run previews
recovery without writes and does not prove eventual terminal settlement.

`bin/settle-legacy-closer-intent.mjs` also supports expired keyed intents. For
keyed recovery it additionally queries the entire closer ticket at or after
`lastAttemptedAt`, without repo/head filtering. A successful empty ticket query
proves absence even if a recorded predecessor ID names another worker or the
key read is unreadable (`closer-ticket-no-launch-proven`). Any closer row in
that window refuses this ticket-based recovery. Dry-run remains the default;
apply requires the directory owner's UID, an operator reason, and a durable
`settlement-authorized` audit before lease/intent mutation, followed by the
completion audit. Audit evidence includes the recorded ID and both queries.
A promoted lease can be removed only if the same successful key query proves
its exact recorded ID belongs to a foreign ticket and the ticket query proves
closer absence; removal compares the unchanged lease under its mutation lock.
Source changes authorize no live recovery action.


CLOSERGATE-01: an unresolved `dispatching` record holds only its own PR/head.
It never appears in the global active-launch census or consumes concurrent
launch capacity. Keyless legacy records retain stale/orphan escapes in active
record listings. Authoritative merged/closed PR metadata bypasses intent holds.
Keyed ownership requires successful absence evidence before release: a missing lease, caller death or an old
receipt cannot prove no submission. At the fixed inspection deadline, the
existing durable alert outbox pages once with PR, head and reason; repeated
polls and restarts reuse the attempt identity and its `alertedAt` receipt.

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
Intent-lock release is idempotent. The fenced lease update compares the complete
expected snapshot by field values, ignoring object key order; changed, missing
or additional fields still defer repair with `ESTALE`.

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
  remains held. Repeated diagnostics write at most once per minute and log only
  status changes. No accumulating history or launch-timestamp refresh is added.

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
against a live PR under source-fix authorization.
Missing credentials or inaccessible rows mean unknown, not absence. Preserve
prompt/scratch evidence while ownership remains unknown. No new configuration
keys, launch route, retry allowance or merge/finalization gate is introduced.

## SDK cutover gate

Full SDK cutover remains blocked until the review service deploy host returns
`cutover: READY` from the ARC-32 aggregation check, which evaluates the shipped
ARC-25 through ARC-31 gates:

```bash
hq adversarial sdk-cutover check --repo <owner/repo> --pr <merged-clean-proof-pr>
```

The proof PR must be merged from an exact-head clean verdict. The command also
requires healthy hybrid routing, a zero-duplicate standalone failover drill,
AgentRuntime branch-push remediation, durable alert delivery, branch protection,
dispatch/no-progress SLOs, and the audited current-head re-review recovery path.

This runbook covers the shipped bounded remediation loop for adversarial-review after the 2026-05-01 automation pass.

Use this when a review has already been posted to GitHub and you need to inspect, reconcile, stop, requeue, or debug the follow-up remediation flow without re-reading the implementation.

---

## HQ dispatch status probes (STATUSJSON-01)

Machine consumers must call `hq dispatch status <id> --json`; the default
output is a human summary. Merge-agent, reviewer-runtime, remediation liveness,
and workspace probes preserve their owner/root arguments when requesting JSON.
If a probe receives non-JSON output, it keeps its existing failure behavior and
logs `[hq-dispatch-status]` with the arguments (bounded to 1000 characters) and
the first 200 output characters. These warnings share one budget per process:
at most one warning per minute, across dispatch IDs and probe types. A backward
clock adjustment renews the budget so diagnostics do not stay suppressed.

Wire-only terminal evidence is recorded even without a status string: closer
records use `succeeded` or `failed`, and explicit `succeeded: false` prevents a
success record. Merge cancellation may confirm terminality without a status
string; remediation success requires both terminal and succeeded evidence.
These observations do not prove that a PR merged.
Wire-only terminal ledger rows also override stale `starting`/`running` worker
observations and enter final-cap reconciliation. Successful launches persist
`lastObservedStatus: unverified-terminal-success` until independent closure
evidence is available; launch success alone never proves a merge. Merge-agent
retry predicates resolve missing statuses to `succeeded`/`failed` only after
terminality is confirmed, retaining the existing retry budget and label gates.
Normalized terminal events retain both SDK booleans; status probes accept
wire-only evidence and preserve explicit false values.

## Infrastructure refunds (REMREFUND-01)

Broker-backed workers first wait for the publisher broker's `/readyz` endpoint.
An unready broker produces `credential-broker-unready` on the pending job with
backoff from ten seconds to five minutes; no worker starts and no round is spent.
Passing the preparation probe retains prior attempts until spawn admission
succeeds, so readiness lost during preparation continues the same backoff.
A current publisher artifact reporting
`remediation-credential-refresh-unavailable`, an unchanged authoritative PR head
and a validated reply with no other failure permit a budget-neutral retry after
thirty seconds. The reply must put that exact code on its operational blocker.
At least one operational blocker is required, and every blocker must carry that
code. Generic supervisor reasons `task_failed` and `worker_error` may accompany
the proven outage; other recorded failure reasons remain charged.
The attempt is retained as `infrastructure-failed` with the saved local commit
and workspace in retry history. Local retries resume preserved work.
This broker-specific outcome does not use the bounded allowance below.
Lease mismatches, unresolved findings, independent CI failures, cancellation,
stale artifacts and unknown head evidence do not qualify.

An exited remediation worker can retry its charged round once when an
independent recorded infrastructure reason accompanies a known unchanged live
PR head: `codex-tool-host-unavailable`, `publish-blocked`, `boot-failed` or
`boot-failure`. Bare SIGTERM/SIGKILL or exit 143/137 cannot earn a refund. An
HQ outcome must have `status: "failed"`. Successful, superseded, running and
cancelled statuses are ineligible even with prior-attempt failure fields.
Local outcomes without a status qualify only for a recorded `boot-failed`
spawn error. Failed HQ terminal events still query dispatch
status so a running recovery cannot trigger a duplicate worker. Missing live
head evidence also prevents a refund. Declined refunds retain the ordinary HQ
transient retry path and its separate budget.

There are at most two refunds across the PR's jobs, including archives. Set
`ADV_MAX_REMEDIATION_INFRASTRUCTURE_REFUNDS=0` to disable refunds or `=1` to lower
the limit; larger integers are clamped to two. Only decimal digits after trimming
whitespace are accepted; blank and invalid values use two.
No config-schema key is added. Retry comments are best-effort, without stamping pending job records, and say
`not charged: <reason>`. Budget-stop comments count observed head movement since
tracking began, including non-worker pushes; legacy publications are unknown.
The durable refund evidence is
`retryHistory[].retryMetadata.code` is `infrastructure-refund`. Harness-specific
failures prefer an eligible fallback but run the uncapped primary when none is
eligible; they do not create quota holds. See the
[job data model](data-model/follow-up-jobs.md#infrastructure-round-refunds-remrefund-01)
for durable evidence and publication-count limitations.

This repository records local `boot-failed` outcomes and consumes HQ dispatch
status for the other reasons. It does not produce `publish-blocked`,
`boot-failure` or `codex-tool-host-unavailable` HQ outcomes. Their failed-status
producer contract must be confirmed in agent-os. In particular, a worker that
reports a publish refusal but finishes `succeeded` stays charged; covering that
incident needs an agent-os dispatch-status follow-up, not narrative inference.

## Published-head recovery (REMLINK-01)

The guarded worker publisher (`bin/remediation-publish.mjs`) retries transient
base-fetch failures up to three attempts with 250/750 ms backoff, retaining the
worker's credentials. It uses executable `git-safe` from `PATH` when present,
otherwise `git`; `--push-command` overrides that selection without fallback on
failure. A managed HQ PR update requires the provisioned `git-safe` and submits
`origin HEAD:refs/heads/<branch>` with the exact launch lease. Its deployed
scope companion compares the SHA pinned by `git-safe` with the candidate
already inspected by the guarded publisher for the same worktree and launch
lease. Scope checks started by connected pre-push hooks run after `git-safe`
has pinned the write and use their own input commits. A missing pin-capable companion,
an incompatible launch, or a different candidate refuses the update. The
wrapper still controls PR lifecycle, scope, credentials and connected hooks.
Later CI repair that needs a different managed lease requires a fresh
owner-bound launch. Report `outcome: "partial"` with an `operationalBlockers[]`
entry titled `managed-ci-repair-needs-fresh-launch`, omitting `kind`. Name the
failed checks and their run IDs when available in `finding`, and record the
published SHA and any retained repair SHA in `reasoning`. Set
`reReview.requested` to `false` and `reReview.reason` to `null`. The review
service's recorded publication owner takes this handoff after the worker
exits. The owner verifies the open PR and exact branch head, checks that the
reported failures apply to that head, and verifies any retained repair. The
owner then requests a fresh HQ PR-update launch for the same PR and branch
with the verified head as its lease, subject to normal admission and the
remaining round budget. If admission or the round budget prevents a launch,
the owner retains the repair and escalates through the existing operator
handoff. The blocker alone does not queue a launch.
Alternate-owner managed pushes require the registered
origin's single push receiver to match the selected scoped HTTPS route so the
owner credential configuration applies to that receiver.
If the wrapper reports a changed candidate or destination on a transport
retry, the publisher reads the exact branch ref through the existing read
route. A confirmed missing branch or third SHA is a stale lease. The candidate,
the original lease, or inconclusive readback leaves publication unproven.
The publication owner verifies the branch and PR head independently before recovery.
Standalone publication continues to pass the inspected object ID.
A successful push clears the supplied `--failure-path` sidecar before
reporting success. Missing sidecars are harmless; other cleanup failures are
reported rather than leaving a prior refusal silently authoritative.

The publisher records ordinary paths outside the original PR diff for the next
review of the published head. It keeps the original comparison head on a stale
lease retry and retains unexplained paths across later rounds. A missing or
unreadable observation or supporting evidence produces a diagnostic.
[Protected CI and hook paths](configuration.md) still require the original PR
diff to cover them. On a protected-path refusal, the worker can retain the
refused commit, rebuild the candidate without the protected path edits, and
retry the guarded publisher once after validating the remaining repairs.

During an upgrade from the earlier publisher, a matching
`remediation-scope-unproven` sidecar can requeue an exited worker's round
within its transient retry budget. This requires a live open PR at the expected
remote head. If a live lifecycle read is unavailable, reconciliation keeps the
retry-eligible round in progress without consuming a retry. Reconciliation
logs `remediation-scope-exceeded` sidecars for
inspection and handles their replies through ordinary reconciliation.

The worker sidecar prompts the daemon to recompute optional disclosures from
published changed paths, captured review citations, and required check output
or annotations on the exact heads. Classic protection HTTP 403 falls back to
available ruleset contexts. Unavailable evidence or a compare result at
GitHub's 300-file cap omits the disclosure. Published-head recovery omits this
disclosure while its terminal writer holds the synchronous queue lock.

For this repository, ARFINALCHECK-01 supplements worker-selected focused tests
at the guarded publication boundary. The full merge-base-to-candidate PR diff
selects at most two existing offline fixtures: finalization source, simulation
inputs, or the shared load-timeout primitive select
`test/finalization-simulator.test.mjs`; migration paths or posted-review profiling
fixture changes select `test/watcher-closure-latency.test.mjs`. The publisher runs
them together through `test/run-tests.mjs` with a fixed 180-second timeout before
push. A selected run requires a clean workspace; fixture failure or timeout
withholds publication. Unrelated paths run neither suite, and other repositories
retain their own validation policy. Relative workspace paths are resolved before
launching the runner. Failure diagnostics retain both stderr and stdout, including
the runner cleanup banner and the failing test assertions. These checks supplement
normal PR review and CI. Simulation baseline changes still require preserved, reviewed outcomes;
migration sentinels remain individually asserted outside the unchanged runtime
read budget.

A lost worker result can complete a round only when the live PR head matches a
workspace tip carrying the job's exact `Worker-Job-Id` provenance trailer and
differs from the round start and reviewed heads. Recorded head movement and
reply prose alone never establish authorship. Pending retries retain attempt
metadata for this check; replies older than the attempt's spawn are ignored.
Recovery writes the completed job before requesting re-review or waking the
comment-only final-round closure lane. It registers the delivery retry pointer
after persisting the final re-review outcome and comment body, while holding
the delivery claim. The daemon logs its `completed` count.
An unexpired claim held by another delivery worker defers recovery without
mutating the job; completion retries after the claim releases or expires.
Historical reply backfill advances a durable cursor in batches of at most 100
records/directory transitions per tick and writes its sentinel only after all
partitions finish. Pruned multi-round replies require a current-round cached
payload rather than an ambiguous job-level reply.
The stale-claim sweep still signals and requeues hung workers when reply
reconciliation returns `active` after the stale activity gates pass. See the
[job data model](data-model/follow-up-jobs.md#published-head-recovery-remlink-01)
for persisted proof and completion fields.

### Finding currency after a stopped publication

The blocking-finding parser still counts compact live-pack findings in historical
review bodies. Their exact titles remain part of reply accounting. A pending-CI
report belongs under `operationalBlockers`.

For an older bare remediation that hit the CI retry cap after that specific
reply-count refusal, closure can recover the source review as finding evidence.
The submitted review must match the stored body, reviewer family and reviewed
SHA, and must predate or coincide with job creation. Before querying GitHub
activity, closure looks for one matching stopped job with the historical count
refusal, an exact recorded publication, a successful worker exit and that
attempt's final message and canonical reply. The scan covers `stopped` and
`stopped-archived` including monthly archives, up to 125,000 directory entries
and 256 matching filenames combined. A capped or ambiguous scan supplies no
proof; cap diagnostics name the limit. A process-wide, 64-key cache stores
only matching filenames per repository/PR prefix and partition directory
identity/timestamps. Changes to the stopped directory, archive root or monthly
partition invalidate it. Each proof reopens current job artifacts; corrupt
matching JSON refuses proof and names the artifact. Directory changes while
scanning or reading artifacts also refuse proof.

Closure requires a matching GitHub force-push by that worker class's App on
the live PR branch, followed by the worker's reply and final message. The
live head can be the publication commit or one direct descendant pushed by
that App and verified by GitHub ancestry. Each accepted commit must carry the
same original job ID and worker class in its trailers. A missing artifact,
publication refusal, conflicting job record, later force-push or unproven
ancestry defeats this proof. The job and round stay stopped. Current findings,
owner custody, CI and merge eligibility are evaluated
separately.

A bare final Comment-only follow-up can also stop with `no-progress` after
publishing its source repairs. The advisory finding lineage proof accepts
one stopped first round with a matching native completion receipt, verified
final-message digest, canonical reply, and exact accounting of the live
review's advisory titles. Callers must supply that concrete Comment-only review;
review-less head-pair queries cannot inherit this proof. Reviews with unknown
findings, blocking findings or no advisory findings skip the stopped-job scan.
This path requires zero blocking findings, one
operator-owned SPEC obligation and pending CI as the only operational hold.
The original worker App must have force-pushed the recorded SHA during the
attempt, and the closer App must have published the child SPEC amendment
and its authenticated publication comment.

Git independently replays the reviewed commits in order into the worker
publication and checks the closer's SPEC delta. An uninterrupted subsequent
main integration must retain the exact combined source and SPEC changes.
The HQ CLI reference can be regenerated during integration when the
closer changed it and it was absent from the worker publication's source
delta. Its regular-file mode and presence are checked, but its integrated
content is unverified by this proof; the final blob need not match either
the closer or main. Its current-head checks still apply. If the service or
explicitly supplied checkout lacks the commit objects, source replay requires
an existing origin-bound checkout and never fetches. An injected Git reader
remains authoritative. Missing objects or mismatched artifacts defeat the proof.
Unreadable live reviews or activity produce a scoped stopped-advisory-lineage
diagnostic; cancellation still propagates to the caller.
The result admits the original findings for
current evaluation. Completion, finding dispositions, owner custody,
required CI, source preservation and merge leases still
require their normal evidence.

## Operator decision notices (REVIEWNOTICE-01)

When the watcher projects `operatorDecisionRequired`, it observes the PR head
before enqueueing `adversarial_review.operator_decision_required`. A live closer
lease, active closer dispatch, pending/in-progress remediation job for the PR,
handoff awaiting review, or pending re-dispatch holds the notice. Launches across
all dispatch heads use the shared in-flight ownership check, including automatic
retry descendants. Requested, admitted, leased and running launches hold at any
age. Activity resets the idle backstop; a slow hammer cannot spend that budget.

After ownership ends, an operator-required closer outcome (`needsOperator` or
closure owner `page`) sends `no-route`; retry or lifetime cap suppression sends
`retry-cap`. A recorded non-retryable hammer outcome sends
`non-retryable: <outcome>` only when no closer route remains. Retryable stops
such as a moved head or expired credential keep the notice held while the
pipeline re-dispatches. An available but idle hammer route eventually sends
`backstop`: 45 minutes scaled by the existing load-aware timeout policy, measured
from the beginning of its idle interval. The page text includes the reason.
This observation does not change closer eligibility or dispatch.

NOTICEHOLD-01: when the current next action belongs to the remediator, only an
existing pending/in-progress remediation job holds delivery. Historical
`inProgress`, `in-progress` and `in_progress` statuses all count as active. A stopped, failed or missing
job releases the notice immediately as `no-route`, even if closure returns
`recoveryWait`, a retry delay, or a closer lease remains. That closer cannot act
on a remediator-owned action. The notice includes the current-head remediation
stop code and reason, falling back to recorded failure code and reason or message
when there is no explicit stop, including the operator decision needed; if no stop or failure
record exists, it names `remediation-job-missing` and asks the operator to inspect the
unresolved findings. Delivery rechecks remediation activity after the live PR
lookup. `remediation-job-missing` does not claim a live hammer actor in the
no-progress lane, and the ownerless clock keeps accruing. Closer-owned live work,
hammer wake eligibility and real operator-decision stops are unchanged.

A stopped job marked `failure.needsOperator` on the current reviewed head can
page while the gate reports a blocking review or stopped remediation. The
watcher checks live and archived jobs asynchronously and confirms the PR is
still open at that head. It rechecks the selected stop and live ownership before
enqueueing once per head and stop code. A cleared review bypasses stop lookup.
An existing stop receipt or unavailable live PR reader leaves ordinary closer
notice evaluation available. Legacy jobs use the plan stop code if the failure
code is missing, then `remediation-operator-stop` if both are missing.
For a KB attribution hold, inspect the recorded detail, restore GitHub commit reads
or correct the cited trailer or policy, then explicitly rearm the stopped job.

Registered operator-label findings use `ama_closer.operator_label_required` and
its durable receipt on the current open reviewed head. The notice runs alongside
ordinary remediation. A review whose blocking findings all require a waiver
parks as `operator-label-required:<label>`, even when it contains advisory notes.
Live pack findings follow the [ordinary remediation contract](RUNBOOK-ama-closure.md#live-build-pack-review).

Before delivery, the watcher reads the live PR and requires it to remain open
at the observed head, then checks again for a new launch or pending re-dispatch.
It also re-checks the per-head alert marker immediately before enqueue so a
marker written during those lookups prevents duplicate delivery. Dispatch scans
skip individual unreadable or malformed records. Series-cap evidence uses the
reviewed SHA from the review row, current-head dispatch, or newest cross-head
dispatch, in that order; absent all three, it matches only the observed head.
The GitHub subject's `terminal` flag represents PR
closure, not completion of a review or remediation round. A stopped remediation
job on an open PR therefore remains eligible for notification. PR closure or a
decision no longer requiring an operator clears the held observation; a new
head starts a fresh backstop. Notice-state reads are asynchronous so ordinary
non-alerting polls do not synchronously read the notice store. Only successful
durable alert enqueue stamps the per-head cascade marker; enqueue failure is
logged and retried on a later poll. See the
[notice observation data model](data-model/operator-decision-notices.md).

## Scope and current contract

- This is a **bounded loop** with operator override. It is not an unbounded autonomous retry daemon.
- The **watcher owns review posting**. Follow-up remediation does not post GitHub reviews directly.
- A reviewer-model credential outage parks new review spawns after failures on two distinct PRs. The watcher admits one eligible reviewer probe for that model every five minutes; a successful review clears the outage and re-arms parked PRs. Three failed probes end the model hold and resume per-PR infra-cap charging, so persistent failures become terminal. Per-PR cascade backoff is checked before reserving the model probe; aborts before process start release the reservation.
- The watcher also projects the durable adversarial-review state onto the PR head SHA as the commit status context `agent-os/adversarial-gate` by default. Do not rely on GitHub-native merge or auto-merge until that context is required in branch protection for the target branch. Deployments may opt into a different context with `ADV_GATE_STATUS_CONTEXT`, but the override must be applied consistently to every watcher and branch-protection probe.
- The remediation worker works on the **existing PR branch**, commits changes, and pushes that branch.
- The remediation worker does **not** open a new PR and does **not** merge the PR.
- An ordinary pushed remediation reply requesting re-review retains that request when
  external CI is pending, including replies normalized from a pending-CI-only
  operational blocker. After the bounded CI settlement wait, reconciliation
  records the durable re-review request and completes the round. The watcher
  gates reviewer dispatch on live CI: green admits review; failed CI requeues
  available remediation or hands an exhausted head to the hammer. Pending-CI
  completion metadata does not suppress the request. If the watcher refuses
  the reset, reconciliation stops with `rereview-blocked` and reports the refusal
  for operator recovery, even while CI is pending. An `already-pending` review
  row acknowledges durable admission only. The `remediation-watch` receipt
  remains subject to deduplication and the delivered-review ceiling. At capped
  Comment-only convergence, the watcher can restore the last delivered verdict
  for the closer and settle the worker receipt atomically. A final fix-all
  reply with each advisory fixed or covered by task-constraint pushback,
  together with verified native publication, uses the exact-head closer handoff and carries the source findings into validation.
  Task-constraint coverage requires an exact quotation from the brief excerpt
  in the retained worker prompt. A pushback-only final fix-all still needs a
  verified published change; with nothing published it records `no-proven-push`
  and does not qualify for this handoff.
  An exact-head operator request retains its existing priority.
- Final Comment-only reconciliation retains the worker's original reply,
  including a `partial` outcome, pending-CI evidence and disabled re-review.
  Independent push and exact-head CI observations determine whether the job
  completes and hands off to closure. Pending required checks keep the
  exact-head CI observer responsible until settlement. Human and finding
  blockers retain their existing handling.
- A completed final handoff can keep the posted-review lane after one
  direct `main` merge. The watcher checks the job's original published SHA,
  the same-repository open PR and branch, source review ancestry and the
  latest submitted review, and replays the exact merge tree. An operator
  review request or newer review takes priority. Closure repeats the proof
  before selecting the ordinary final hammer at the live integration head.
  [Proof and refusal cases](RUNBOOK-ama-closure.md#completed-final-remediation-followed-by-main-integration)
- **Auto-remediation defaults to cross-model (adversarial) routing per PR's `builderTag`** (restored 2026-05-29 PM by PR #175 after PR #172's same-model attempt): `[codex]` PRs → claude-code remediates, `[claude-code]` PRs → codex remediates, `[clio-agent]` PRs → claude-code remediates (Clio dispatches codex writers, so claude-code is the opposite). Both reviewer AND remediator are adversarial-by-default. Operators can override that default with `ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR=codex|claude-code|gemini`; aliases `claude`, `claude-code-remediation`, `codex-remediation`, and `gemini-remediation` are accepted, while unknown non-empty values are configuration errors. When `builderTag` is missing or unknown (job-schema-migration field loss, hand-edited triage records), the derivation falls through to a degraded same-model fallback to `codex`; the operator can pin via `ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR` to bypass. The durable `builderTag` is still preserved on the job ledger for downstream queue/audit purposes. Codex remediation commits still use the remediation trailer class configured by the spawn path, and reconcile-time public PR comments post under the selected worker bot identity when the worker model is known; `never-spawned` reconcile paths fall back to the configured/default worker class. Historical note: a March 2026 override previously hard-routed all remediation to codex regardless of builderTag — that override has been reverted, restored, reverted, and re-restored over the intervening months; today's default is the cross-model adversarial routing documented above.
- When the routed remediator has a confirmed quota cap, the follow-up consumer checks both Claude and Codex as automatic fallback candidates and selects only a candidate with confirmed available quota. The primary route resumes after its quota recovers. Reconcile reads quota evidence from both the worker log and final-message artifact; a generic account 429 in the artifact is held as `quota-exhausted`, not accepted as a completed remediation narrative.
- When a worker exits without a usable final-message artifact, workspace resume takes precedence. If resume is unavailable and the terminal log diagnostic shows provider capacity or overload, reconcile requeues the same round as `provider-capacity` on the shared `remediationPlan.transientRetries` budget. The pending hold starts at five minutes and follows normal exponential backoff; `retryHistory[]` records the reason. In JSONL logs, the newest provider-level failure decides the classification; later progress closes the scan, and plain-text trailers are ignored. In plain-text logs, later normal output means an earlier capacity error was recovered. The missing artifact then remains an artifact failure. An unsuccessful HQ dispatch follows HQ failure classification. Exhaustion of the transient budget after a terminal capacity diagnostic ends with `failure.code = "provider-capacity"` and structured `failure.transientRetryBudget` evidence. A worker log containing `dyld[...]: Library not loaded` means the worker CLI died in the dynamic loader: the host node lost a Homebrew dylib. It is requeued as `infra-runtime-missing-library` on the same budget and ends with that code. Run `hq doctor dylib-drift` on the host and restart the named daemons; retrying without fixing the host only spends the budget.
- Advancing from one remediation round to another runs **automatically** via the `ai.laceyenterprises.adversarial-follow-up` LaunchAgent (long-lived, internal 120s tick loop running entirely in a single node process). On startup the daemon registers App Contract telemetry subscriptions for configured `health.worker.*` topics. In `agent-os` mode this registration is staged until an inbound App Contract topic transport feeds `session.emitTopic(...)`; until then, no production telemetry wakeup is expected and the periodic scanner remains authoritative. Registration is best-effort and bounded by `ADVERSARIAL_REVIEW_TELEMETRY_LISTENER_START_TIMEOUT_MS` (default 5000ms), so a slow broker disables only the listener for that start rather than blocking the tick loop. Once delivery is wired, delivered `health.worker.terminal.<launchRequestId>` events can wake `handleRemediationTelemetryEvent` before the next periodic tick. At boot, the daemon checks its GitHub App roles across configured organizations concurrently with startup. Unstructured invocation failures retry twice with 100/250ms backoff and the primary/standby token budget per attempt; structured failures or exhausted probes page through durable outbox deduplication by service, role, lowercase owner, code and UTC half-hour window. With `FOLLOW_UP_GH_AUTH_VIA_BROKER=true`, it resolves its `merge-agent` credential through the GitHub adapter. Each tick refreshes the service and reviewer tokens before GitHub-dependent work. If the service credential is missing, GitHub-dependent work, including stale-claim sweeps and closer worktree reaping, waits for the next refresh; local heartbeat and archive maintenance continue. Environment-token mode requires an explicitly supplied GITHUB_TOKEN. The reviewer refresh renews broker-enabled reviewer credentials for direct comment delivery. A due refresh for a known short reviewer credential requests a forced mint for that role. If it still comes back short, renewal waits for `REVIEWER_TOKEN_FAILURE_RETRY_MS` (default 60s). The refresh log reports the role, remaining lifetime, floor, whether a forced request ran and whether the response reported a cache hit. A separate stopped-job archive sweep also runs on its own cadence within the same daemon loop. Capacity defaults to one active remediation worker; set `ADVERSARIAL_REMEDIATION_MAX_CONCURRENT_JOBS=<n>` to allow bounded parallel workers across different PRs. The daemon clamps that env knob to `8` and logs when it had to clamp, so a typo cannot fan out an unbounded number of worker spawns in one tick. The daemon still refuses to spawn a second active remediation worker for the same `repo`/`prNumber`, using a case-insensitive repo/pr exclusion key because workers mutate the existing PR branch. If a SIGTERM arrives or one pending job fails during launch preparation, the daemon stops the current drain after the in-flight iteration and keeps filling any remaining safe capacity for unrelated PRs instead of aborting the whole tick. The tick loop itself runs in-process (no `node` subprocess fork on every tick), so macOS TCC trust is granted once for the daemon's `node` binary and reused for the daemon's lifetime — eliminates the per-tick "node would like to access data from other apps" prompts that an earlier subprocess-per-tick design produced. Per-spawn TCC popups when a fresh subprocess starts (a different problem, and one that fires on **both** the watcher's first-pass reviewer subprocess and the follow-up daemon's remediation worker — see `docs/MACOS-TCC.md` for which binaries each path execs and why FDA on those binaries is a security tradeoff worth reading before granting).
- Follow-up consumption treats unresolved `dispatching` records as same-PR
  reservations without an age escape; see [Interrupted dispatch intents](#interrupted-dispatch-intents). The established
  receipted `dispatched` status/observation rules remain separate.
- A final lease-acquisition refusal occurs before HQ admission. Its persisted intent is settled as `state: no-dispatch`, `reason: lease-held`, with the prior retry count restored; the competing holder's existing lease and any historical receipt remain unchanged. This prevents a lease refusal from creating a separate same-PR reservation that blocks remediation after the real holder settles. The refusing dispatcher does not release the competing holder’s live lease, cancel its worker, or certify a merge.
- Pre-admission rollback and PR-probe settlement update an existing intent only. If a concurrent cleanup removed that record, they do not recreate a partial receipt; the existing remediation/PR outcome and lease settlement still apply.

- Handoff wake marker files under `data/handoff-wake/` are a best-effort latency optimization, not the correctness path. The native writer path is allowed only when the caller UID matches the canonical owner of the existing wake directory, or the tool root before that directory exists. Cross-user callers must route marker creation through `sudo -A -H -u <owner>` so they do not create or re-parent daemon-owned coordination state under a worker UID. If owner resolution, sudo handoff, directory setup, or `fs.watch` setup fails, the signal is missed and the daemon falls back to its scheduled timer.
- Handoff telemetry logs under `data/handoff-events/` follow the same ownership rule as wake markers. A daemon may append natively only when its UID matches the canonical owner of the existing telemetry directory, the shared `data/` directory, or the tool root before either exists; cross-user callers append through `sudo -A -H -u <owner>` so daily JSONL files are not first-created under a worker UID that can lock out the canonical daemon.
- Before spawning a remediation worker, `consume` checks whether the PR touches `.github/workflows/*.yml` or `.yaml`. Embedded changed-file paths on the job are authoritative when present; otherwise the daemon fetches the live PR file list with `gh pr view` using the selected remediation push-token environment and bounded transient retries. If changed files cannot be proven after retry, the claimed job is moved back to `pending/` with `lastWorkflowPushPreflightFailure.recoverable=true` instead of failing open and spawning a worker that will later hit an unavoidable push rejection. For workflow-touching PRs, the daemon also probes the selected remediation push token's OAuth scopes or GitHub App workflow permission with bounded transient retries; exhausted transient probe failures requeue the job, while a proven missing workflow capability fails before spawn with `workflow-push-capability-missing` and a critical operator alert. When workflow-push merge-agent escalation is enabled, the broker token mint uses the same bounded transient retry schedule before classifying the escalation as unavailable, and the minted merge-agent token is applied only to an isolated preflight environment rather than the daemon's global `process.env`. Ambient `gh` credentials are repaired with `gh auth refresh -s workflow`; configured tokens such as `ADVERSARIAL_REMEDIATION_PUSH_TOKEN` require rotating that environment token or changing its underlying GitHub App installation permissions, because refreshing ambient `gh` auth does not modify the configured token.
- WFDRIFT-01 covers workflows first added after remediation starts. An explicit workflow-scope/permission `github-auth` operational blocker is a recovery candidate rather than a blanket terminal auth failure. Native reconcile first preserves a verified Git bundle, then proves workflow paths from the actual outgoing committed history against the recorded remote-head lease (including intermediate edits reverted at the tip). It uses the existing scoped merge-agent App capability and provider/pin wiring only in the publisher environment; it disables operator/PAT fallback there and respects the workflow escalation kill switch. Unknown, malformed, empty or non-workflow path evidence, failed capability evidence and changed remote heads withhold publication. Workflow recovery publishes to one explicit broker-authenticated HTTPS destination. An already published target is recorded without claiming a new recovery push; an attempted push, including a multi-transport error, requires an actual Git update transcript and a fresh exact-target remote read to prove publication. Live PR-head preflight retries transient subprocess failures with 250/750 ms backoff. After a matching native Git update transcript, reconcile saves `operationalBlockerRecovery.retry.pendingNativePublication` before verifying the live head. Verification retries transient errors and stale head observations with the same bounded backoff. Exhausted transient/stale verification keeps the job in progress for ten minutes from the original update evidence; later ticks resume verification from identity-matched saved proof without pushing again or spawning a worker. Permanent errors or window expiry retain that proof but allow normal blocked settlement. Only a fresh exact-target read creates the full native receipt. See [the evidence contract](data-model/follow-up-jobs.md#native-workflow-publication-evidence-wfdrift-01). Only that native receipt, matched to the independent worker/trailer/patch-equivalence proof and exact-head pending/green CI, can resolve the corresponding historical workflow blocker in a recorded projection; the reply stays immutable. Foreign publication, missing proof, failed recovery, generic auth and unrelated blockers remain blocked. This does not reset a round cap, spawn a model worker, manufacture worker completion or waive final-round/CI/merge gates. See [the RCA](RCA-workflow-push-capability-drift-2026-10-09.md).
- On the home-owner remediation path, raw git/gh commands treat GitHub authentication rejection as distinct from transient network failure. For ambient follow-up/remediation credentials, the worker forces one broker re-mint of `GITHUB_TOKEN`/`GH_TOKEN` through the GitHub adapter for `merge-agent` and the workspace repository, rebuilds the git credential-helper environment, and retries the rejected command once immediately. If no replacement ambient credential lands, the worker fails fast and reports that the work is committed locally but unpushed. If the selected push credential is configured/static (`ADVERSARIAL_REMEDIATION_PUSH_GITHUB_TOKEN`, `ADVERSARIAL_REMEDIATION_PUSH_TOKEN`, `REMEDIATION_PUSH_GITHUB_TOKEN`, or `REMEDIATION_PUSH_TOKEN`), the worker does not refresh unrelated ambient credentials or retry with the same token; rotate that selected token or update its broker-managed source, then requeue/rerun the remediation.
- A comment-only final round can hand its worker-pushed PR head to AMA only when reconciliation recorded that the workspace `HEAD` matched a fresh PR-head lookup and its commit carried the matching `Worker-Job-Id` trailer, its reviewed head has a settled comment-only job, and the push is proven by replay: every reviewed commit is patch-equivalent in the pushed head and every other added commit carries the job's trailer, so the mandatory base rebase no longer defeats the proof (GitHub compare may report `diverged` for such a head). Later heads return to review. A withheld proof on a moved head logs its reason and records `completion.withheldPushHeadSha`. HELDHEAD-01 requests one automatic exact-head review when that head remains current and has no reviewer or closer owner. The terminal job's `completion.withheldHeadReReview` is a durable intent: a request exception or SQLite commit rollback retries its original timestamp until the row confirms the request or an exact-head reviewer. A missing terminal file or absent archive defers recovery without resetting the row. Once armed, recovery cannot reset again; a failed review pages once through the operator-blocked lane. No withheld proof grants merge authority. Because the final round always moves the head, the AMA closer (COMMENTCLOSE-01) resolves the settled verdict and blockers from the REVIEWED head's final-round job, and reconciles the live review of that reviewed head, but only when the live head is exactly a recorded push; the resolved `reviewedHeadSha` stays the reviewed head, so the published gate status and every merge predicate still see `stale-review-head`. That proof only dispatches the hammer's terminal validation of the live head; the merge still needs its exact-head `ham_terminal_remediation_validated` evidence. A human push or any other descendant resolves no verdict and fails closed. While PR-head CI on a proven final-round head is pending with no failed check, the closer holds with `commentOnlyFinalRoundAwaitingCi` and does not spend the retain-loop cap that routes to AWAIT_OPERATOR_ACTION; red CI still counts. The ancestry lookup retries transient `gh` failures with bounded backoff; exhausted or permanent failures deny the handoff for that tick. If a final-round worker reports a GitHub-auth operational blocker, reconciliation attempts commit preservation and credential recovery; a reusable workspace is requeued when recovery succeeds, without requesting another adversarial review. Job scans skip files moved between queue directories during a scan and skip malformed JSON with a warning.
- Consume checks GitHub authority for the selected job. Home-owner service reads use `merge-agent` in broker mode. A home-owner HQ launch receives worker credentials through HQ, and a local launch checks the remaining lifetime of its inherited service installation token. For an alternate owner, the job's declared reviewer role (or its recognized legacy model) selects the repository-scoped read token. An alternate-owner local launch also checks the push token selected for the harness and required GitHub permissions. These handoffs use `ADVERSARIAL_REMEDIATION_WORKER_TOKEN_MIN_LIFETIME_MS` (default 22m), a fixed threshold. If required authority or expiry cannot be proven, the job returns to pending with `remediation-owner-auth-hold` and no round charge. The drain can continue with other PRs. Outcome comments select the comment bot for the execution class and use the existing delivery retry path.
  Local runtime admission checks lifetime before model resolution and model
  credential preparation, then rechecks immediately before spawn. Workspace
  preparation remains with consume. Alternate-owner publication resolves through
  the adapter with `use_cache=False`. For a local handoff, a valid push token at
  or below the floor triggers one forced broker renewal before workspace
  preparation. If renewal cannot meet the floor, the job returns to pending.
  Service refresh compares both inherited
  GitHub token variables and reconsiders a cached schedule when the handoff floor
  increases. Short or unknown-expiry service tokens retain the bounded failure
  retry interval (default 60s); they never prove a safe handoff.
- During shutdown, the parallel consume drain stops admitting new launches but waits for already in-flight preparations to settle. With `ADVERSARIAL_REMEDIATION_MAX_CONCURRENT_JOBS` above `1`, up to that cap of already-claimed jobs may finish workspace preparation and spawn before the daemon exits; reconcile remains responsible for recovering any claimed job whose worker never writes a terminal record.
- The adversarial-watcher heartbeat path resolves in order from `ADVERSARIAL_WATCHER_HEARTBEAT_PATH`, then `HQ_ROOT/.adversarial-watcher/heartbeat.json`, then `data/watcher-heartbeat.json` under the tool root. When the stable `HQ_ROOT` heartbeat path is selected, the watcher asserts the caller UID matches the canonical owner of `HQ_ROOT` or the existing heartbeat directory before writing; cross-user callers fail the heartbeat write closed instead of creating wrong-owned liveness state under another operator's HQ root. If the canonical daemon finds an existing heartbeat file owned by another UID, it logs the degraded state, unlinks that file, rechecks ownership, and writes a fresh heartbeat so a prior rogue run cannot permanently wedge liveness.
- Before each reviewer spawn, the watcher may probe the local routing tier (LiteLLM) at `WATCHER_ROUTING_TIER_READINESS_URL` (default `http://127.0.0.1:4000/health/readiness`) with timeout `WATCHER_ROUTING_TIER_READINESS_TIMEOUT_MS` (default `2000`). Set `WATCHER_ROUTING_TIER_READINESS_PROBE_DISABLED=1` to bypass the gate. Probe failures do not consume `review_attempts`; ordinary routing failures settle through the transient `cascade` path, while HTTP 529/backend capacity signals settle as `provider-overloaded`. The watcher retries a failed probe with short bounded backoff before deferring a PR, caches successful probes for the rest of the current poll tick, and caches failed probes only briefly so later PRs in the same tick can re-probe after a short proxy bounce. At the start of every poll, the watcher also runs a durable reviewer-pass timeout sweep. It first recovers posted review artifacts, then skips in-flight watcher sessions and process groups whose start time matches the recorded reviewer. A completed run record gets five minutes of settle grace, while dead reviewers retain a one-hour reconciliation window before requeueing. Streamed passes use `reviewer.idle_timeout_seconds` (default 600) with 1.5× plus 30 seconds of reaper grace, and a load-scaled ceiling (`reviewer.ceiling_base_seconds` default 1800) clamped last by the shared absolute `reviewer.ceiling_max_seconds` (default 10800), plus ten minutes of reaper slack. Claims, chunk/fallback compositions and process timers obey that same absolute ceiling. Model no-progress patience is independently bounded by `reviewer.no_progress_timeout_ms` (default 900000); diagnostic stderr does not renew streamed progress. Typed GitHub budget deferrals retain their reset hold and claim release. A safe timeout records `failureClass=reviewer-timeout` and `failureReason=reviewer-dead`, `reviewer-stalled`, or `reviewer-ceiling`; passes without heartbeats use `reviewer.running_pass_timeout_seconds` (default 3600) and `running-pass-timeout-legacy`. The sweep compares session or legacy start/head evidence before releasing a matching `reviewed_prs.reviewing` claim to `pending-upstream`, increments `infra_auto_recover_attempts`, and records backoff; cap exhaustion marks it `failed`. Rows completed after selection or with changed claim evidence remain intact. `npm run pipeline-health -- --json` and `--prometheus` surface active `provider-overloaded` backoffs and `quota-exhausted` holds under reviewer degradation.
- Public PR comments are best-effort but durable: every reconcile-time post attempt is stamped into the terminal job JSON under `commentDelivery`. A failed post (timeout, gh outage, missing token) is retried on subsequent ticks up to `MAX_COMMENT_DELIVERY_ATTEMPTS = 5`. The terminal JSON is the source of truth, not the PR comment.
- Public PR comments are **idempotent**. Each comment body embeds an HTML-comment marker keyed by `(jobId, round, action)` (prefix `adversarial-review-remediation-marker:`). Before posting, the poster runs a bounded `gh api` lookup on the PR's existing comments and skips the create if a previous attempt already landed on GitHub even though the local CLI saw a timeout. Generic follow-up lookup failures fall through to posting (best-effort: a duplicate is preferable to silent loss); HAM terminal-remediation audit comments are stricter and fail closed after bounded transient retries so the changed-head authority path cannot duplicate terminal audit evidence on a read outage.
- PR-side `retrigger-remediation` label acknowledgements are also best-effort durable. After a successful budget bump, the watcher writes a `data/follow-up-jobs/label-consumptions/*.json` record with `ackComment.posted=false` and writes the operator-mutation audit before attempting the follow-up job requeue, so the accepted GitHub label event cannot double-bump the budget on retry. The watcher then removes the label, posts a sanitized ack comment, and rewrites the record with the ack outcome. If the requeue step fails after the bump, the label is still removed and the ack comment explicitly reports the partial-success state so operators can inspect the queue and retry without silently applying another budget increment. Each ack body embeds an HTML marker keyed by the GitHub label event (prefix `adversarial-review-retrigger-remediation-ack:`), the post path checks existing PR comments for that marker before creating, and each watcher tick retries pending ack records up to 5 attempts so a daemon bounce after label removal does not silently lose the operator-visible confirmation.
- Accepted retriggers that have not spawned a worker after ten minutes produce a
  deduplicated outcome notice (`ADVERSARIAL_RETRIGGER_OUTCOME_TIMEOUT_MS` overrides
  the delay). The outcome sweep asynchronously enumerates at most five directory
  entries per tick, including malformed, young and completed receipts in its
  scan budget. It resumes that enumeration on later ticks and caches filenames
  with `outcomeReport.done=true` in memory to avoid rereading settled receipts.
  This cache retains at most 1,024 filenames per directory; evicted receipts
  remain settled on disk and their rereads still obey the per-tick scan budget.
  Only `ENOENT` while reading a job means it is absent from that status directory;
  other read or parse failures leave the outcome watch unresolved for retry.
  A genuinely missing job notice advises applying `retrigger-remediation` again
  to generate a new job record.
  After a full pass it starts another pass, admitting new records and revisiting
  young or failed deliveries. A daemon restart rebuilds the cursor and cache
  from the durable receipts. Notices use event type `retrigger-outcome`;
  budget-bump acknowledgements retain `raised-round-cap`.
- The retry path reads from a dedicated index, not the full terminal history. `data/follow-up-jobs/delivery-retry-index/` holds one pointer file per outstanding `posted=false` delivery; pointers are added on failure and removed on success. The first tick after upgrade walks the existing terminal history once to seed the index (sentinel: `.initialized`), then steady-state ticks read only the index — bounded by retry backlog size, not history size.
- The REMCOMMENT-01 one-time backfill also finds terminal records with valid completed-worker replies but no delivery or exemption, including archived stopped jobs. It uses the top-level worker or the current round's worker for both bot attribution and execution metadata. When a stopped job is archived, retry resolution rewrites the existing basename-keyed pointer to the archive path; it does not create a second pointer.
  If the reply artifact has been pruned (`ENOENT`), backfill validates the stored
  `remediationReply.payload` against the job before using it. Malformed artifacts,
  other read failures, and invalid or mismatched stored payloads remain ineligible.
  The shared job-lock helper creates the queue root before opening its lock file,
  so the first backfill can run on an uninitialized queue.
- The watcher runs a stale-state reaper for offline-period recovery **both at startup and periodically from the poll loop** (`createStaleStateReaperTicker`, default spacing `ADVERSARIAL_STALE_STATE_REAPER_INTERVAL_MS=900000`). Startup-only scheduling was the CLR-02 defect: the reclaimer worked, but ran once per process lifetime, so leases orphaned by a dead closer sat until the next watcher restart (observed 2026-08-26: 11 of 11 non-terminal leases stale, every holder pid dead, 0 reclaimed). The tick is a no-op until its interval elapses, is never re-entered, and never throws, so it cannot delay or fail a poll. It marks aged `reviewer_passes.status='running'` rows abandoned, releases stale AMA closer leases, and unlinks syntactically corrupt/truncated AMA closer lease files as abandoned partial-failure state. Transient filesystem read errors on otherwise valid lease files are logged and left intact; the cursor advances so one persistent failure cannot blind later leases, then retries the failed name after a full lexical rotation. A lease that disappears after discovery is treated as a normal concurrent completion and does not halt the page. Closer-lease discovery scans the directory while retaining only bounded lexical candidate heaps, resumes after the last handled name, and admits at most `ADVERSARIAL_STALE_CLOSER_LEASE_ENTRY_SCAN_LIMIT` names (default `250`) and `ADVERSARIAL_STALE_CLOSER_LEASE_READ_LIMIT` JSON records (default `50`) per pass. Closer-lease reclamation first reconciles unresolved dispatch intents and applies shared CLAIMPIDSTALE-01 abandonment to launch-less pending leases, including hostless dead/reused watcher PIDs with missing or null dispatch timeouts. Hostless dead watchers can enter intent reconciliation before its deadline, but only the existing ledger proof can settle absence; unreadable evidence stays fenced. Remaining unfenced leases use two-tier age reclamation. The floor is `ADVERSARIAL_STALE_CLOSER_LEASE_MS` (default `21600000`, 6h) and applies to every lease whose holder cannot be proven dead. A lease is released at the shorter `ADVERSARIAL_DEAD_HOLDER_CLOSER_LEASE_MS` (default `1800000`, 30m — the same age the health surface pages at via `amaCloserLeaseMaxAgeMs`, and the same age `AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS` already uses in the dispatch path) **only** when its `holderHost` is this host AND its recorded `watcherPid` is dead here. Hostless leases left by shared abandonment cannot use this short age tier and receive the 6h fallback floor, as do foreign-host leases, unusable pids, liveness probes that throw, and corrupt files. The floor is never bypassed on a guess, only on positive evidence that nothing holds the lease. Finished leases are retired: a lease that is `status='terminal'` with a resolved non-null `terminalOutcome` and older than `ADVERSARIAL_TERMINAL_CLOSER_LEASE_PRUNE_MS` (default `604800000`, 7d) is deleted, because the bounded scan was otherwise spent reading 50-day-old finished records instead of live ones (observed: 575 leases, 560 of them finished). Pruning never touches a non-terminal lease, a `terminal` lease whose `terminalOutcome` is still null (an unfinished reconciliation, not finished work), a corrupt record, or a record that cannot be aged; set the variable to `0` or `off` to disable it entirely. Release and prune decide from the same already-read page, so bounding the directory costs no extra I/O. The reaper writes `data/recovery-reaper/closer-lease-cursor.json` atomically after each page so read-capped leases remain next while persistent read or release failures are retried on wrap without starving the directory tail. This name-based continuation remains stable when owners concurrently delete earlier leases; names inserted before the cursor are picked up when the cursor wraps. When releasing a stale lease also needs to reset a transiently exhausted AMA closer budget, the reaper keeps the lease as the retry signal while continuing cursor progress. The sweep is fail-safe: errors are logged and must not prevent the watcher from polling.
- The fleet-wide false-deferral detector keeps its cross-observation state in `data/follow-up-jobs/fleet-wide-false-deferral-alerts/fleet-state.json`, but it now serializes the full read-modify-write cycle behind a reclaimable sidecar lock file (`fleet-state.lock`) so parallel watcher variants cannot drop each other's LRQ observations. The lock records owner/timestamp metadata and stale locks are reclaimed automatically so a crash while holding the lock does not permanently blind the detector. Both the main state file and the separate degraded-alert debounce sidecar are written with the repo's atomic temp-file + fsync + rename helper because the detector depends on that state surviving crashes and host bounces. The detector records the alert debounce state while the lock is held, releases the lock, and only then performs external alert delivery so slow webhook/network delivery does not block peer watcher observations. If the watcher cannot read valid JSON from the detector state, acquire the lock, or persist either the observation set or the post-alert `lastAlertedAt` update, it fails the detector closed for that tick and emits `merge_agent.fleet_wide_false_deferral_detector_degraded` instead of pretending the detector evaluated normally. Operators should treat that degraded alert as "the fleet-wide safeguard is currently blind until this state path is repaired."
- The normal success path to a fresh adversarial review pass is the worker's **durable machine-readable rereview request** (`reReview.requested = true` in `remediation-reply.json`). Once a completed remediation round requests rereview, the watcher queues the new pass even if that round consumed the PR's final remediation budget; the cap only stops the next worker spawn.
- A validated reply that disputes every blocker on the unchanged reviewed head
  completes that worker round and wakes the watcher. The completed round must
  match the latest review body and head. The watcher uses the existing
  once-per-head exact-head review admission while there is no live custody.
  Review ceilings still route to the hammer. If admission fails, the ownerless
  watchdog pages once at the existing bound with the head and reply reference.
  The worker's comment reports the dispute and the gate retains the blockers
  until a trusted disposition.
- Bounding: `DEFAULT_MAX_REMEDIATION_ROUNDS = 2` in `src/follow-up-jobs.mjs` because `medium` is the default risk class; new jobs use risk-class caps of `low=1`, `medium=2`, `high=3`, and `critical=4` (was `3` before 2026-05-06 and `6` before 2026-05-02). The cap is enforced **PR-wide**, not per-job. The watcher reads the PR's prior remediation-round count from the durable follow-up-jobs ledger (`summarizePRRemediationLedger`) and seeds each new follow-up job's `currentRound` with that count. Fresh jobs normally re-derive the cap from the current risk class; if the latest PR ledger cap is higher than the current tier, the watcher carries that elevated cap forward so legacy in-flight PRs and operator-raised budgets do not silently lose budget mid-deploy. After the cap is consumed, the next review still runs and uses the lenient final-round verdict-categorization addendum embedded in `prompts/code-pr/reviewer.last.md`; the watcher surfaces that owed terminal pass as `owed-post-budget-final-review` so callers do not treat a moved head as another normal in-budget cycle. Completion is proved by a completed reviewer pass whose `started_at` is at or after the durable terminal timestamp where the remediation ledger reached its cap; reviewer counts are never compared with author-remediation counts, because a reviewer may coalesce several pushes. Later hammer-moved heads are suppressed once that proof exists. That addendum relaxes the *categorization* bar (style / nits / future-proofing concerns become non-blocking) but does **not** relax the automated merge gate — the verdict stays `Request changes` whenever any finding remains unless a current scoped `operator-approved` label deliberately overrides review/remediation state for that head. `requestReviewRereview` in `src/review-state.mjs` does **not** implement a cooldown. With an explicit target SHA it also refuses a settled `Comment only` review on that exact head or the completed final-round worker head; canonical `retrigger-review:` operator reasons override those two refusals. The watcher supplies the current PR head when auto-refreshing a stale posted review. The PR-wide round cap remains the re-arm budget. (An earlier doc claim about a per-PR rereview cooldown was inaccurate.) **Exception — SINGLEREVIEW-01 single review:** when the review that would run at the `first` stage is super-small (`src/super-small-classifier.mjs`), that one review is the PR's final round. The follow-up job it queues carries `singleReview`. Where repository merge authority is enabled, the job is created with `remediationPlan.currentRound = maxRounds`, so the claim guard stops it `max-rounds-reached` without spawning a worker and `summarizePRRemediationLedger` counts that never-spawned stop as the full tier budget (also after the archive sweep moves it to `stopped-archived/`). Findings then go to the terminal hammer without remediation or re-review. In a repository with merge authority disabled, findings can take an ordinary remediation round within the stored caps, and its proven worker push suppresses automatic re-review on that head. A clean verdict takes the normal clean path. A later head that is still super-small is re-reviewed once at `last`, like any budget-exhausted PR. A later head whose full diff no longer qualifies voids the credit: before any non-`first` review the reviewer re-classifies the diff and writes `data/follow-up-jobs/single-review-voids/<domain>--<repo>-pr-<n>.json`, the ledger stops counting the earlier single-review stop, and the PR gets its normal tier budget back. A void that cannot be written after 3 attempts fails the reviewer pass (retryable) before dispatch. Security-surface PRs (any `classifySecuritySurface` trigger, including a bot author such as Dependabot or Renovate), the gate-keeper surface, and any diff with an unparseable `diff --git` header never enter the lane. Full rules and knobs: `docs/RUNBOOK-ama-closure.md` §2c.
- Stage-keyed prompts are part of the shipped loop contract. Reviewer runs select `prompts/code-pr/reviewer.first.md`, `reviewer.middle.md`, or `reviewer.last.md` via `pickReviewerStage(reviewAttemptNumber, completedRemediationRounds, maxRemediationRounds)`. Missing or invalid reviewer context falls back to the `first` prompt; `middle` is used only when the run is provably a re-review after at least one completed remediation round; `last` is used once the completed-round count reaches the stored cap. The one exception is SINGLEREVIEW-01: `selectReviewMode` (`src/review-mode-selection.mjs`) runs a super-small PR's would-be `first` review at `last` instead, and when a later head voids the single-review credit it re-runs `pickReviewerStage` against the recomputed ledger (normally `first`). The reviewer log line `Effective prompt stage for <repo>#<n>: <stage> (was <stage>; single-review)` shows the stage that actually ran when it differs from the watcher's pick. Every code-PR reviewer stage also carries the canonical doc-currency check: when a diff changes in-repo persistent-store shape, reviewers verify the matching `docs/data-model/NN-*.md` file plus `docs/data-model/catalog.json`; when a diff changes an in-repo module public/operational surface, reviewers accept a `<module dir>/changes/<TICKET-ID>.md` fragment plus any needed in-place edits to the matching `modules/<name>/<name>-walkthrough.md` or README as walkthrough currency (the walkthrough need not change when its text needs no correction; follow `docs/walkthroughs/README.md` when available; an end-of-file ticket section is at most a non-blocking style note, never a blocking finding; this adds no blocking condition); submodule/superproject-only docs are not invented locally, but skipped obligations must remain auditable. Follow the target repository's AGENTS.md change-note convention for repository-level notes; accept its per-ticket records without requesting a shared root README entry. This does not replace required in-place canonical contract corrections. This check intentionally remains blocking on `reviewer.last.md` because stale data-model and walkthrough docs are operator-facing contract drift; at cap exhaustion, a PR still blocked only on accepted doc-drift risk requires the same scoped `operator-approved` recovery path as any other explicitly accepted final-round finding. Remediation workers similarly select `prompts/code-pr/remediator.{first,middle,last}.md` via `pickRemediatorStage(remediationRound, maxRemediationRounds)`, with bad or missing round context falling back to `first` instead of silently framing the worker as mid-cycle. Every remediator stage applies the remediation file scope to data-model and module-walkthrough edits, records deferred corrections in `followUps[]`, runs `node scripts/validate-data-model-catalog.mjs` when that script exists for in-repo data-model edits, treats validator failures as red checks, records a missing validator script as an operator follow-up rather than a red check by itself, and records skipped superproject-doc obligations in the machine-readable reply.
- Every remediator prompt stage tells the worker to refuse any dirty worktree (tracked or untracked) via `git status --porcelain --untracked-files=all`, fetch and rebase onto `origin/<baseBranch>` before code changes, then run a mandatory `git cherry origin/<baseBranch> HEAD` contamination audit before commit-and-push. The pre-edit base fetch is still mandatory, but GitHub smart-HTTP transport failures such as receive timeouts, connection resets, TLS/SSL failures, HTTP 5xx, `early EOF`, and `RPC failed` are retried up to three total attempts before the worker may stop with `operationalBlockers[]` titled `fetch-origin-<baseBranch>`; permanent auth, permission, repository-not-found, or missing-ref errors are not retried. Legacy jobs that predate `baseBranch` persistence are lazily hydrated from GitHub before spawn/reconcile; if the real PR base cannot be proven, the job fails instead of guessing `main`. That is a real head-rewrite, not a cosmetic sync step: the worker's eventual push updates the PR head SHA, and any head-scoped operator label event (`operator-approved`, `merge-agent-requested`) that was attached to the pre-rebase head is stale for the rebased head until an operator reapplies it. The watcher already evaluates those labels against the current head SHA, so a remediation rebase can legitimately make an earlier operator label stop authorizing merge-agent or override behavior on the next tick.
- Detached remediation workers force `GIT_EDITOR=true`, `GIT_SEQUENCE_EDITOR=true`, and `GIT_TERMINAL_PROMPT=0`. `git rebase --continue` keeps the prepared message without opening `vi` in a process with no terminal; authentication prompts fail promptly instead of occupying the single default remediation slot.
- If the remote PR branch moves while the worker is running, the worker treats it as an optimistic-concurrency miss, not an immediate human handoff. The worker saves only its remediation commits as a patch series, fetches the fresh PR head, resets to that head, replays the patch with `git am --3way`, re-runs the contamination audit and relevant validation, and retries the push with `--force-with-lease=<fresh-head>`. This stale-head replay is bounded to three attempts and must not blindly rebase the whole in-progress worktree onto `origin/<this-pr-branch>`. The worker uses `operationalBlockers[]: [{ title: "stale-pr-head", ... }]` only when the bounded replay is exhausted, replay conflicts cannot be resolved safely, patch identity is ambiguous after a force-rewrite, or post-replay validation/audit fails.
- Reviewer-bot tokens (`GH_CLAUDE_REVIEWER_TOKEN`, `GH_CODEX_REVIEWER_TOKEN`, `GH_GEMINI_REVIEWER_TOKEN`) are best-effort: a missing token at startup is logged as a warning, the daemon still runs consume/reconcile, and the comment poster records `token-env-missing` for later retry once the token is restored. Reconcile-time PR comments and first-pass review posts pass `--reviewer-login`, `--auth-mode env-token`, and the selected `GH_*_REVIEWER_TOKEN` env to the GitHub adapter so the write posts under the registered reviewer App/PAT identity, not the host's fallback Clio/ambient identity. A 1Password outage at boot does not block remediation.

When a diff changes an owner's lifecycle states, transitions, durable status
values, smoke-verified promises or post-deploy verification steps, and that owner
declares `state-machines.json` and/or `post-merge-verify.json` in its directory,
update the affected declarations and the owner state doc, plus the smoke
harness when a verified promise changed.
Resolve the owner state doc from `documentationPath` relative to the
declaration directory. If omitted, use the existing owner-local state/smoke
section for non-root owners or `docs/STATE-MACHINES-AND-SMOKE.md` for a
root owner. Document new behavior in its topic page under `docs/` or the per-ticket
change fragment. Keep lifecycle and feature updates out of the repository root
README.
Regenerate any committed generated state index if the repository has one (for
example `docs/architecture/STATE-MACHINES.md`); after conflicts, regenerate from
merged declarations rather than hand-merging generated output. Missing updates
are blocking contract drift, like stale data-model docs, including in final
reviews. Remediators and the hammer update only owners the change actually
affects as part of landing it. Owners with no declarations yet need not add
them in an unrelated PR; at most leave a non-blocking note.

Operator levers (still available, override the daemon):

```bash
npm run follow-up:consume                         # claim + spawn one job (manual tick)
npm run follow-up:reconcile                       # reconcile in-progress jobs (manual tick)
npm run follow-up:requeue -- <job-path> [reason]  # re-arm a completed job
npm run follow-up:stop -- <job-path> [reason]     # stop a job; spawned workers are signalled first by default
npm run follow-up:cancel-worker -- <job-path> [reason]  # signal spawned worker without moving job state
npm run review:cancel -- --repo <slug> --pr <n> [reason]  # stop an active review and suppress automatic same-head retries
npm run merge-agent:cancel -- --repo <slug> --pr <n> [reason]  # cancel latest merge-agent LRQ + clear dispatched marker
npm run no-merge:hold -- --repo <slug> --pr <n> [reason]  # apply a no-merge hold label for one PR/ticket
npm run ticket-pipeline:pause -- --repo <slug> --pr <n> [reason]  # pause Linear sync for one PR via label
npm run ticket-pipeline:pause -- --repo <slug> --scope repo [reason]  # pause Linear sync for the whole repo
npm run check-branch-protection                   # verify agent-os/adversarial-gate is required
npm run retrigger-review -- --repo <slug> --pr <n> --reason "<why>"  # force a re-review pass
npm run retrigger-remediation -- --repo <slug> --pr <n> --reason "<why>"  # bump/requeue one remediation round
```

To pause the daemon during an outage:

```bash
launchctl bootout gui/$UID/ai.laceyenterprises.adversarial-follow-up
```

To resume, use the installed plist filename shown below. The install drops the per-user suffix. See “Install LaunchAgents” in the README for the install layout.

```bash
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/ai.laceyenterprises.adversarial-follow-up.plist
launchctl kickstart gui/$UID/ai.laceyenterprises.adversarial-follow-up
```

Daemon log: `~/Library/Logs/adversarial-follow-up.log`.

Daemon capacity knob:

```bash
ADVERSARIAL_REMEDIATION_MAX_CONCURRENT_JOBS=2
```

The value is read at daemon startup. Invalid, missing, or non-positive values fall back to `1`, preserving the historical one-job behavior. Values above `8` are clamped to `8`, and the daemon logs the clamp in its startup line so operators can spot a typo before the next tick fans out too far. Raising it lets a tick claim and spawn multiple pending jobs until `in-progress/` plus newly spawned jobs reaches the cap. Pending jobs for a PR that already has an in-progress remediation worker are left pending for a later tick; other PRs can still fill the remaining capacity.

Default agent routing knobs:

```bash
ADVERSARIAL_REVIEW_DEFAULT_REVIEWER=codex
ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR=claude-code
```

Leave `ADVERSARIAL_REVIEW_DEFAULT_REVIEWER` unset for the normal reviewer routing. The base opposite-agent route is `[codex]` → Claude, `[claude-code]` → Codex, `[clio-agent]` → Claude because Clio dispatches Codex-family writers, and `[gemini]` / `[pi]` / `[opencode]` / `[hermes]` → Codex. The exported route helpers and watcher then apply `reviewer.gemini.mode` (default `off`) through the same effective-route helper, so the default keeps the base route and token mapping. Set `reviewer.gemini.mode=always-on` after Antigravity reviewer accounts are provisioned to route `[codex]`, `[claude-code]`, and `[clio-agent]` first-pass reviews to Gemini with `GH_GEMINI_REVIEWER_TOKEN`; `[gemini]`, `[pi]`, `[opencode]`, and `[hermes]` still keep Codex with `GH_CODEX_REVIEWER_TOKEN`. Set `reviewer.gemini.mode=fallback` to use Gemini only while the base reviewer is quota-capped. Gemini is never allowed to review `[gemini]` PRs; even an operator Gemini pin is stripped back to Codex for that builder class. Set `ADVERSARIAL_REVIEW_DEFAULT_REVIEWER` to `codex` to lock Claude out of first-pass reviews, to `claude` to force Claude reviews for every supported builder class, or to `gemini` to force the native Gemini reviewer runtime where the Gemini-on-Gemini hard guard permits it. The forced reviewer also overrides the Gemini mode layer and selects the matching reviewer bot token (`GH_CODEX_REVIEWER_TOKEN`, `GH_CLAUDE_REVIEWER_TOKEN`, or `GH_GEMINI_REVIEWER_TOKEN`). The watcher validates this knob at startup and exits non-zero on invalid values; under launchd that means a typo in this optional knob intentionally crash-loops the watcher until the env is fixed, with a `FATAL config: ADVERSARIAL_REVIEW_DEFAULT_REVIEWER...` banner in stderr identifying the cause. If the pin deliberately causes same-family review outside the Gemini hard guard, the watcher logs a waiver and the posted review body includes a cross-model-waiver note for auditability. That waiver is audit-only and does not alter the merge gate; a same-family `Comment only` review can still satisfy the automated gate unless an operator or branch-protection policy adds a separate human check.

The opt-in local OSS shadow path is enabled per PR by applying the `run-local-review-shadow` label and setting `ADVERSARIAL_REVIEW_LOCAL_SHADOW_MODEL` to a known local model family. This path is non-gating: the hosted review is posted and the follow-up handoff is queued independently, while the local shadow artifact remains a diagnostic under `data/local-review-shadow/`. The authoritative env knobs are `ADVERSARIAL_REVIEW_LOCAL_SHADOW_MODEL`, `ADVERSARIAL_REVIEW_LOCAL_SHADOW_BASE_URL`, `ADVERSARIAL_REVIEW_LOCAL_SHADOW_TIMEOUT_MS`, and `ADVERSARIAL_REVIEW_LOCAL_SHADOW_API_KEY` (falling back to `LITELLM_API_KEY` for auth). The LiteLLM base URL must be HTTP(S) loopback (`localhost`, `127.0.0.1`, or `::1`) before the PR diff or hosted review body is sent. Retryable failures such as timeouts, transport errors, 429s, and 5xx responses write a `warn-skip` state and can be retried later; permanent local configuration, auth, non-retryable 4xx client, invalid JSON, empty-response, and non-loopback URL failures write a terminal `skipped` state with a classified reason.

Leave `ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR` unset for the cross-model adversarial default (per-PR mapping: `[codex]`→claude-code, `[claude-code]`→codex, `[clio-agent]`→claude-code; missing `builderTag` falls through to codex). The shipped watcher and follow-up LaunchAgent templates currently pin this knob to `claude-code`, making `claude-code` the effective fleet default until that template value is changed or explicitly overridden. Set it to `codex`, `claude-code`, or `gemini` to pin every PR's remediator globally — useful during a codex weekly-budget squeeze or when one model is temporarily unavailable. `gemini` (GMW-03) runs remediation on the native gemini CLI headless (`gemini --approval-mode yolo --skip-trust -m <best-model>`, prompt via stdin, scrubbed OAuth env), giving the fleet a third remediator when both the codex and claude lanes are capped; its commits carry the `gemini-remediation` provenance trailer. Unknown non-empty values fail closed instead of silently falling back to an expensive or unintended agent. The follow-up daemon validates this knob at startup before consuming work, and the claimed-job failure path also traps invalid values so a direct helper call cannot strand a job in `in-progress/`; because this is a global config error rather than a job-specific worker failure, the claimed job is restored to `pending/` with `lastConfigValidationFailure.code=config-validation-failure` so it can run after the env is corrected.

Local remediation spawners select an explicit env pin, then the session-scoped worker registry default, then the packaged `src/adapters/agent-runtime/local/worker-model-seed.json` default only when the registry snapshot is unavailable. A readable registry that omits a class or supplies an invalid default fails closed; the seed cannot restore a retired class. There is no HQ mirror, other-checkout seed or code-constant fallback. Seed warnings and selection logs are rate-limited per class for 60 seconds; execution records always retain the selected model and source.

Incident model pins override the default, but must satisfy the available class allowlist, including the seed allowlist during an outage. They do not bypass validation or inherit the default's reasoning level. Use `ADVERSARIAL_REMEDIATION_CODEX_MODEL` / `CODEX_REMEDIATION_MODEL` / `CODEX_MODEL_ID` for Codex, `CLAUDE_REMEDIATION_MODEL` / `ADVERSARIAL_REMEDIATION_CLAUDE_MODEL` for Claude Code, and `GEMINI_REMEDIATION_MODEL` / `GEMINI_MODEL` for Gemini. Generic aliases are still pins and can therefore reject routing when stale. A rejected pin logs the class, rejected model and allowlist source as `modelSource=unresolved`; correct or unset the pin. The existing retryable `registry-unavailable` / `reviewer-model-unresolved` classification is retained rather than adding a new terminal lifecycle state; a permanent pin error will not heal through retries alone.

For effort pins use `ADVERSARIAL_REMEDIATION_CODEX_REASONING_LEVEL` / `CODEX_REMEDIATION_REASONING_LEVEL` for Codex, or `ADVERSARIAL_REMEDIATION_CLAUDE_REASONING_LEVEL` / `CLAUDE_REMEDIATION_REASONING_LEVEL` / `CLAUDE_CODE_REMEDIATION_REASONING_LEVEL` for Claude Code. Invalid effort pins warn and use the selected class's default effort; an explicit model pin without valid effort does not inherit that default. Empty or leading-dash models fail closed rather than reaching CLI argv.

`CLAUDE_MODEL_ID` and `CLAUDE_CODE_MODEL_ID` are broker defaults, not remediation model pins. A bare Claude remediation resolves its model once and passes the same model to broker minting and CLI spawn. Gemini remediation reads only `remediator-gemini`; an unrelated `gemini` builder class cannot change its model. The packaged seed covers that class during outages. Gemini's CLI has no effort flag; registry effort is recorded as unsupported rather than applied.

Set `REMEDIATION_WORKER_GIT_IDENTITY_REPO_OVERRIDES` in the follow-up daemon's
environment to use a repository-specific Git author and committer identity
in follow-up workspaces and local remediation workers. The JSON object uses
lowercase `owner/name` keys and worker class keys.

```bash
REMEDIATION_WORKER_GIT_IDENTITY_REPO_OVERRIDES='{"example-org/example-repo":{"codex":{"name":"Example Agent","email":"12345+example-agent[bot]@users.noreply.github.com"}}}'
```

The same mapping can be set in config as `remediation.git_identity_repo_overrides`
(RDXREMIDENTITY-02), which needs no service-definition edit. Put it in the host's
`config.local.yaml`; `config.yaml` ships it as an empty map and
[`config.local.yaml.example`](../config.local.yaml.example) shows the shape.

```yaml
remediation:
  git_identity_repo_overrides:
    example-org/example-repo:
      codex:
        name: Example Agent
        email: 12345+example-agent[bot]@users.noreply.github.com
```

The strict loader rejects a name or email that is blank or contains NUL, CR, LF,
`<` or `>`. A config layer replaces the whole mapping, so a host override lists
every repository it needs. Deploy the key to the Agent OS Python and shell
loaders before setting it on a host that uses them, since a strict loader
refuses a key it does not know.

Resolution order at call time, highest first:

1. the env var `REMEDIATION_WORKER_GIT_IDENTITY_REPO_OVERRIDES`, when it has an
   entry for the repository and class;
2. the config key `remediation.git_identity_repo_overrides`;
3. `REMEDIATION_WORKER_GIT_NAME_<CLASS>` and `REMEDIATION_WORKER_GIT_EMAIL_<CLASS>`;
4. the built-in defaults.

The daemon matches repository names case-insensitively and reads the settings
when it resolves the identity; config comes from the cached config loader, so
nothing is re-read from disk per call, and it is only consulted when the env var
did not settle the identity. A matching entry supplies both fields. A layer
with no entry for the repository or worker class, or an unreadable one, falls
through to the next layer. Use upper snake case for `<CLASS>`, such as
`CLAUDE_CODE`. Malformed JSON or a malformed matching entry in either layer
warns on stderr and falls through the same way. The warning is a fixed
sentence naming only the env var or config key, never a value.

When the repository has no entry for the exact dispatch class, the lookup
also uses its harness key, such as `claude-code` for `remediator-claude`,
`gemini` for `remediator-gemini`, or `codex` for `remediator-codex` and
`remediator-codex-corp`. An explicit dispatch-class entry takes precedence.

`ADVERSARIAL_REVIEW_MERGE_AGENT_WORKER_CLASS` pins the worker class used for merge-orchestration dispatch. Allowlist: `merge-agent` (default), `codex`, `claude-code`. The default `merge-agent` routes through the stub adapter; pinning to a real model worker class substitutes that class for the duration of the env binding — useful when validating merge-agent surface against live models or when the merge-agent path is being debugged. The watcher validates this knob at startup alongside `ADVERSARIAL_REVIEW_DEFAULT_REVIEWER`, and an unknown value crashes the watcher with a `FATAL config: ADVERSARIAL_REVIEW_MERGE_AGENT_WORKER_CLASS...` banner the same way a bad reviewer pin does — config errors fail at boot, not at first merge-agent dispatch hours later.

The configured class is a request, not a guarantee (CLOSERREUSE-01). Each merge-agent dispatch resolves its class through the AMA closer resolver (`src/merge-agent-harness.mjs`, `src/ama/harness-fallback.mjs`) against `hq fleet quota status` and `roles.adversarial.merge_authority.worker_class_fallback`. While the class provider is grounded, the first ungrounded fallback runs instead: a pinned `codex` or `hammer` dispatches as `hammer-claude` while openai is grounded, and returns to the pin once openai recovers. Fallback candidates are screened on hard and soft grounding. When the class is grounded and no fallback is ungrounded, the merge-agent does not dispatch: it returns `dispatch-deferred` with reason `merge-agent-harness-grounded` and retries on the next tick. Each deferral is recorded in `data/follow-up-jobs/merge-agent-harness-deferrals/` (`firstDeferredAt`, `deferralCount`), and a deferral older than 30 minutes logs one warn-level `merge_agent.harness_grounded_deferral` event. The next non-deferred resolution clears the record. The merge-agent dispatch record stores the class that actually ran as `dispatchWorkerClass` and the resolver decision as `harness` (`fellBack`, `from`, `to`, `provider`, `groundedBy`, `reason`); `workerClass` stays the configured class. An unreadable quota status is not grounding, so the configured class runs.

Workspace root:

```bash
HQ_ROOT=/absolute/runtime-root
ADVERSARIAL_REMEDIATION_WORKSPACE_ROOT=/optional/explicit/workspace-root
```

Set `HQ_ROOT` to place mutable clones in `HQ_ROOT/adversarial-review/follow-up-workspaces/`.
`ADVERSARIAL_REMEDIATION_WORKSPACE_ROOT` overrides that location. The guard
rejects explicit workspace roots inside service source or the deployment checkout,
including paths through symlinked ancestors. Deployment discovery checks
`AGENT_OS_DEPLOY_CHECKOUT`, then CFG `roots.deploy`. If neither is available,
the vendored `tools/adversarial-review` module path still identifies the
checkout for this guard. The deployed service requires an external workspace
root. Standalone worker and test trees can use `data/follow-up-jobs/workspaces`.

Remediation accounting enables default transcript discovery for the configured
deploy module, including relocated deployments. `ADV_REVIEW_TOKEN_TRANSCRIPT_FALLBACK=0`
disables default roots, and `1` enables them in other checkouts. An implicit
transcript root uses an absolute `HOME` or the OS account home. With neither
available, discovery uses only explicitly configured transcript locations.
Claude's completion reader lists the configured projects tree and reads candidate
JSONL files before matching session or workspace evidence. Each qualifying
lookup can repeat that work. An offline fixture with 24 projects and 96 files
recorded 150 directory listings and 576 JSONL reads across six lookups. Fresh
reads preserve visibility of transcript rewrites and any new candidates.


## Alternate-owner follow-up Git

The home owner comes from `config.json`. For a repository under a different
owner, workspace clone, branch fetch, and the publisher's base fetch use the
owner-routed broker identity from the follow-up job's `reviewerRole`.
Branch admission, contamination audits and retained publication recovery use
the same selector. `reviewerModel` remains execution or historical routing
evidence. For legacy jobs the reader recognizes exact declared reviewer names
and the observed `claude-opus-5-5` value. Missing, unknown or contradictory
identity evidence holds before token selection. The GitHub adapter verifies
the configured App and the repository's installation owner. Git sends the selected credential only to the canonical
repository HTTPS URL. An owner-route refusal ends the attempt.

Before spawn, the daemon uses the Agent OS GitHub adapter's repository-aware
resolver with the selected harness's broker role. The runtime needs the HQ
worker-pool helper and its Python fetch gate plus the GitHub adapter from the
same Agent OS checkout, a broker-enabled role with the harness's configured
App and provider, and a readable broker bearer. The resolver compares repository
and owner slugs case-insensitively, following GitHub's identity rules. The broker
must route the repository's owner to an installation whose GitHub owner the
resolver can verify. Legacy worker-pool owner and installation environment
pins are ignored. The installation token must have a future expiry and the
broker must attest `contents:write`. A
workflow change requires `workflows:write` as well. The existing workflow
escalation switch selects the dedicated merge-agent workflow capability when
enabled. With escalation disabled, the selected harness needs both permissions
itself. Publication repeats the check against the actual outgoing changes and
uses the exact PR branch and old-head lease. Commit provenance remains tied to
the worker harness. Missing or mismatched identity evidence, rejected credentials,
and fork or unknown PR head repositories produce `remediation-owner-auth-hold`.
A publication-route hold names its failed check in `reason`
(`owner publication route: <check>`). A disabled broker role reports
`owner route config incomplete or mismatched`. The publisher checks the
GitHub-granted `permissions` map from the same broker response as the verified
token. A `permissions_digest` alone holds as `broker reported no token permissions`.
PAT fallback responses also hold.

After normal deployment, the runtime owner checks the loaded source revision
and the pinless route in the service's loaded configuration. For an authorized
publication, record the intended harness/provider, repository and lease,
the capability result, and the resulting exact remote head. Keep credentials
and bearer references out of the receipt. Verify launch and publication
separately. Publication leaves the normal review and merge gates in force.

A pre-spawn hold keeps the job pending with a five-minute retry delay and
refunds the unspawned round. If guarded publication fails after spawn, the
publisher records a schema-valid `blocker` in the reply sidecar. The worker
copies it into `operationalBlockers[]`, leaves the checkout intact, and writes
a blocked reply with re-review disabled. `kind` is reserved for `pending-ci`.
An exited worker's current-attempt auth refusal stops under
`remediation-owner-auth-hold`. A credential-only broker deferral with a validated
reply and unchanged authoritative head returns to pending uncharged after thirty
seconds, including native job-bound sidecars. Other broker refusals retain the
hold. A stale lease records
`remediation-publication-stale-lease`. A running worker keeps custody.
Reconciliation retains the sidecar's exact candidate and lease even if the
reply is missing or invalid. It marks the reply unverified in that case.
When it can verify the checkout and the rescue directory is owner-writable, it
saves a verified Git bundle excluding history reachable from the exact remote
lease. The lease must be locally available with shared ancestry; otherwise the
checkout remains the source evidence. Restoration requires the prerequisites
listed in the bundle header.
Rescues under `rescues/adversarial-review/github-auth` have no automatic expiry;
the recorded owner removes them only after verifying publication or retaining
another durable copy of the commit. HQ `not-found` liveness proves exit; unknown
dispatch evidence retains custody. Publisher stderr and sidecar `message` retain
redacted diagnostics; `blocker.finding` stays fixed and reply-safe. Locally
repairable fixture or dirty-tree failures should be corrected before retrying
the guarded publisher. See the [failure evidence contract](data-model/follow-up-jobs.md#refused-remediation-publication-remlabel-01).

For recovery, the recorded owner confirms the worker exited and checks for
another active PR owner or an operator stop. Verify the GitHub route, the open PR's exact
recorded lease, and the retained checkout or verified bundle at the full recorded
commit. For a managed PR update, confirm the owner-authorized publication context
still binds that repository, PR number, branch and exact lease. Verify the scope
companion in the Agent OS runtime used by `git-safe` with
`node tools/adversarial-review/bin/remediation-scope-check.mjs --publication-pin-contract`
from that runtime's root. It must print `remediation-candidate-pin-v2`.
The source publisher and companion ship in the same adversarial-review update.
Agent OS must deploy that submodule revision before retained managed publication.

From the authorized, clean workspace with `HEAD` equal to the retained candidate,
invoke the deployed publisher using the original record's values:

```bash
node "$publisher" --repo "$repo" --pr "$pr" --branch "$branch" \
  --base-branch "$base" --previous-head "$reviewed_sha" \
  --expected-remote-sha "$lease_sha" --expected-candidate "$candidate_sha" \
  --job-id "$job_id" --worker-class "$worker_class" --reviewer-model "$reviewer_model"
```

Append `--reviewer-role` and `--requires-workflow-push` when declared in the
record. An unknown role, unavailable broker, missing source, conflicting
owner or moved ref leaves recovery held. Verify both the exact source branch
and the open PR head at the candidate. For managed completion, use the existing
owner-authorized `hq branch-push complete --reason 'retained remediation publication'`
path and verify the produced attestation for that SHA. Preserve the original
retention record until publication and follow-up completion are independently
verified. For public-hygiene workspaces, retain worker provenance in the launch
and attestation records. A candidate that fails public hygiene or a downstream
provenance gate requires separate owner review.

## Auth-context troubleshooting

For GitHub `Bad credentials (HTTP 401)` during **required PR-context capture**,
use the [reviewer App read-path contract](RUNBOOK-gemini-reviewer-app.md#required-pr-context-reads-lac-2082).
The one-shot reviewer refreshes only its selected broker-enabled bot role,
forces the broker cache refresh, re-pins GitHub reads and retries context once.
Persistent rejection remains `github-auth-outage` / `pending-upstream` under
the existing scheduled recovery path; it does not justify resetting review or
remediation budgets. Provider quota failures are separate. Publication of the
source fix is not proof of deployment or of a naturally scheduled context fetch
and exact-head review posted by that bot.

Claude Code OAuth is stored in the macOS Keychain (`Claude Code-credentials`), not in a file like Codex's `~/.codex/auth.json`. When `reviewer.mjs` is launched from a LaunchAgent, direct subprocess execs of the Claude CLI can miss the user's Aqua/keychain context even though they run as the same uid. The reviewer now routes all Claude probe and review calls through `/bin/launchctl asuser $UID /opt/homebrew/bin/claude ...` on Darwin so launchd-spawned reviews inherit the correct login/keychain context. If Claude auth starts failing again from automation, verify that wrapped command succeeds before debugging higher-level retry behavior.

---

## Remediator fallback order (REMGEMINI-01)

`roles.remediator_fallback` is the ordered list of classes that take a job when
the routed remediator cannot. Every claim walks the list from the top. A
candidate that cannot run now is skipped for that launch only and recorded in
`skipped[]`; the next candidate is tried. The configured order is never
rewritten, so a candidate that recovers is chosen again on the next launch.

A candidate is skipped when it is:

- busy or quota-held: its provider's fleet quota row is not `ok`
  (`unavailable:<state>`), it is capped (`capped:<capSource>`), or its own
  quota hold resets inside the hold window (`resets-within-hold-window`);
- refused by the orchestration mode (`unrunnable-in-mode:<mode>`);
- unresolvable: its governed model or registry entry cannot be resolved
  (`model-unresolvable`, with the registry fault in `detail`), or it has no
  tracked provider yet (`provider-untracked`);
- the family that reviews the next round (`reviews-next-round:<reviewer>`). For
  `gemini` (the always-on reviewer) this applies only when the reviewer the route
  picks with Gemini excluded cannot take that round: it then reads
  `reviews-next-round:gemini;no-alternate-reviewer:<model>=<why>` (or
  `no-alternate-reviewer:no-routed-reviewer`). Otherwise
  Gemini remediates and `remediationWorker.reviewerReassignment` records that the
  next review of its head goes to the named reviewer; the watcher logs
  `reviewer-reassignment` when it claims that review (GEMINIREMEDIATE-01).

One unresolvable candidate never aborts the selection. An unresolvable routed
primary with nothing to replace it keeps its typed registry deferral.

`gemini` runs on the Antigravity harness. Locally the daemon spawns the managed
`agy` binary with the `remediator-gemini` registry model as `--model` and the
prompt as the `--print` argument; the pre-flight probes agy's keychain
credential. Through HQ dispatch the job runs on the registered
`remediator-gemini` class (GEMREMEDIATORCLASS-01). Both the native argv and SDK
request use that concrete class with `task_kind=coding`, `branch-push` and
required outcome `push`. HQ owns its model, entitlement, auth and identity
admission; local model pins retain local semantics. Logical `gemini`,
`gemini-remediation` and concrete fallback `remediator-gemini` normalize to
`gemini` for availability, cross-model exclusion and recovery. No config
schema or operator pin is added. Either way the worker commits under the
`gemini-remediation` trailer.

A positive pooled Codex/Claude all-account refusal walks the declared fallback
order through Gemini's ordinary quota/model checks, without enrolling agy in
the OAuth account pool. Unknown pooled evidence does not ground a primary.
Readable unknown/busy/capped Gemini evidence or an unresolved model skips that
candidate; reviewer-family exclusions and quota holds remain authoritative.
An unpooled candidate without a resolver result (including an absent resolver)
is recorded in `skipped[]` as `unpooled-fallback-unresolved` before the next
candidate is tried.
An empty dedicated Gemini **builder** pool must refuse builders and must not
block this registered remediation route. The paired #10117 release and validation
requirements are recorded in the [SEV/RCA](INCIDENT-2026-11-02-gemini-remediation-builder-class.md).

Grok remediation is an opt-in account-bound HQ lane: enable `grok.enabled`
and `grok.remediator.enabled`, import and enable `remediator-grok`, then
select it through `roles.remediator` or the fallback order (for example
`[gemini, remediator-grok, claude-code]`). Both flags default off; GRK-16 owns
activation and live MODEL-TURN evidence. Local and native orchestration hand
the lane to reachable HQ dispatch; an unreachable HQ root refuses it. There
is no direct CLI fallback. Unknown builders and Grok-family builders cannot
use it, including after assignment handoffs or API-key account selection.
A Grok pin leaves Grok-built PRs on their `remediator-codex` default route;
fallback candidates retain the subject refusal after account selection.
Findings-batch decision and publication launches replace Grok-family pins with
the Codex default because their mixed or unknown builder provenance cannot
establish Grok subject eligibility. Batch dispatch uses the remediation-owned
`isGrokRemediationWorkerClass` predicate in `src/remediation-worker-class.mjs`,
which recognizes normalized remediation routes and legacy Grok actor aliases
without granting those aliases dispatch admission.
Reconciliation applies that same pin exemption to outcome attribution and
GitHub-auth recovery, retaining the recorded non-Grok worker class. A
subject-refused primary walks its declared fallbacks like a capped one. If a
fallback can become runnable, the claim returns to pending without spending a
round. The retry uses the earliest applicable reset across viable Claude
lanes and accounts that could supply Gemini's alternate reviewer. The hold
lasts at most one hour and defaults to one hour when no reset is known. A fresh
good probe can release a direct quota hold if it still matches the pending
record after the probe. After bounded retries on lock contention or a failed
prepared-record write, the daemon records a deferred hold for the matching
claim file. The sweep resumes these holds and interrupted moves without charging
a retry. An active or archived terminal receipt of the same generation takes
precedence even when archival runs before the sweep. An explicit retrigger remains valid
through the hold. Missing quota evidence, mode,
registry, account and alternate-reviewer holds wait for their deadline.
An unreadable Gemini alternate-reviewer route retries at that deadline. A
successfully resolved route with no eligible alternate excludes Gemini.
Mode refusals retain their warnings. If all fallbacks are ruled out
by subject policy, reviewer eligibility or lack of a tracked provider, the
primary's subject refusal stops the claim before spawn. The same subject check applies after assignment
handoffs. The stop reason names the
adversarial-review operator: correct the lane flags or select a different
family, then explicitly retrigger within the existing round cap. Automatic
claims cannot re-arm this stop. Grok outcome delivery uses the existing
Codex commenter token (`GH_CODEX_REVIEWER_TOKEN`); its body retains Grok attribution.
Configuration load failures during subject validation requeue the claimed job
through the config-error path; they do not count as settled subject refusals.
Unpooled Grok quota holds supply the same job-local reset evidence as other
remediators, including when fleet quota status is unreadable. Resets beyond
one hold window try the declared non-Grok fallbacks on the next claim.
Merge the paired Agent OS Python/shell loader and parity-fixture companion
**before** the submodule pointer bump; then deploy through the normal delivery
path. Before restarting the watcher or follow-up daemon, the operator must
confirm that the effective host config (including `config.local.yaml`) has no
`roles.merge_agent_worker_class: hammer-grok` pin. Node rejects that pin even
with both flags on; an old pin would prevent daemon config load. Domain
primary/fallback closer selectors are validated when loading the domain,
before polling. GRK-16 activation requires the paired deployment; see
[GRK-12](changes/GRK-12.md). Live config confirmation and the companion change
belong to Agent OS; this repository's offline checks do not certify them.

## Remediation round budgets

New follow-up jobs derive their default remediation budget from the linked spec ticket's `riskClass`:

| riskClass | remediation rounds |
|---|---:|
| `low` | 1 |
| `medium` | 2 |
| `high` | 3 |
| `critical` | 4 |

The old table (`low/medium=1`, `high/critical=3`) no longer applies to new jobs: medium now gets the auto-queued retry round, and critical gets one extra iteration before operator handoff. After the stored remediation cap is consumed, the next adversarial review still runs, but automatic stale-head re-review is suppressed after that post-budget final review completes. Standalone stale-head re-reviews are also capped by the same effective round budget so they cannot bypass the remediation-side cap. If a human accepts the current head, the `operator-approved` label can dispatch merge-agent, but only when the latest matching GitHub `labeled` event is attributable, appears after the PR timeline code event for the current head SHA, and was not applied by the PR author. It bypasses missing/unknown verdicts, `Request changes`, active/unknown remediation state, and claimable remediation rounds; not-mergeable state, failed or pending CI, closed PRs, and explicit skip labels remain hard gates. PRs without a discoverable spec linkage fall back to `medium` -> `2` rounds.

## Operator merge-agent labels

Before enabling GitHub-native merge or auto-merge for this repo, require `agent-os/adversarial-gate` in branch protection. That status is the GitHub-facing projection of the adversarial-review ledger; without making it required, GitHub can merge a PR even when the durable review/remediation loop is still pending or blocked. If you intentionally rename the gate with `ADV_GATE_STATUS_CONTEXT`, use a value matching `[A-Za-z0-9._/-]+` with a 100-character maximum, then update branch protection and every watcher/probe deployment to the same override before trusting the new check.

The watcher now checks that protection on a cached interval and logs `branch-protection-warning` for any watched repo/base branch where the required context is absent, unreadable, or configured with an invalid `ADV_GATE_STATUS_CONTEXT`. Run `npm run check-branch-protection` for an operator-side audit; pass `-- --repo <owner/repo>` or `-- --base <branch>` to narrow the probe. `-- --json` emits a machine-readable summary, persists one JSON record per non-OK repo under `data/branch-protection-audits/` by default, and exits `1` when any watched repo still lacks the gate. `-- --apply` adds the missing required-status-check context in place only for repos where branch protection was readable and the gate was the only missing piece; 403/404/unreadable repos stay fail-closed and keep their audit record.

Operator-side repository discovery and branch-protection reads use the bounded
GitHub read helper: a 30-second nominal budget, scaled by host load up to
60 seconds, covers metering, subprocess execution, retries and backoff. Each
read prints `[github-read]` progress to stderr, including in `--json` mode
(stdout remains JSON). Exhaustion reports `branch-protection-lookup-timeout`;
repository discovery failures exit `4`, and per-repository failures remain
non-OK audit results (exit `1`). The daemon keeps its existing cached probe
policy.

When the audit record says `reason=branch-protection-forbidden`, rerun the add-context step with a repo-admin credential instead of waiving the gate:

```bash
base=$(gh api "repos/<owner>/<repo>" --jq .default_branch)
base_enc=$(printf '%s' "$base" | jq -sRr @uri)
gh api -X POST "repos/<owner>/<repo>/branches/$base_enc/protection/required_status_checks/contexts" \
  -f "contexts[]=agent-os/adversarial-gate"
```

When the audit record says `reason=branch-protection-missing`, the branch has no protection object yet. Bootstrap the minimum required-check protection first, then rerun the audit:

```bash
base=$(gh api "repos/<owner>/<repo>" --jq .default_branch)
base_enc=$(printf '%s' "$base" | jq -sRr @uri)
gh api -X PUT "repos/<owner>/<repo>/branches/$base_enc/protection" --input - <<'JSON'
{"required_status_checks":{"strict":true,"contexts":["agent-os/adversarial-gate"]},"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}
JSON
```

`operator-approved` is the operator's current-head merge approval. It is accepted only from an attributable GitHub `labeled` event that appears in the PR timeline after the code event for the current head SHA; GitHub issue comments, review posts, and other non-code PR updates do not make that approval stale. A PR author cannot approve their own PR with this label. When scoped, it bypasses review/remediation state gates so the operator can merge during a pending review or stuck remediation loop. It still requires an open, mergeable PR with known successful checks and no explicit skip label.

AMA also owns two operator labels that are initialized idempotently in every watched repository when the AMA label initializer runs. Existing labels are preserved by name: if an operator has customized the color or description, the initializer does not overwrite it. `adversarial-merge-blocked` is a current-head AMA hard stop. It refuses AMA closure regardless of review verdict, risk class, `operator-approved`, or `adversarial-merge-requested`; PR authors may apply it to block their own PR, and AMA never removes it automatically. `adversarial-merge-requested` is a current-head request for AMA closure on an otherwise risk-class-blocked PR. It bypasses only the AMA risk-class gate, requires an attributable non-author label event on the current head, and still requires `operator-approved` for the high/critical/unknown two-key path plus all structural gates: open, non-draft, mergeable, green CI, configured branch-protection gate, no remediation pending, no hard-stop labels, and `--match-head-commit`. Raw label presence is not authority for either label once event evidence is supplied: stale request evidence is ignored, stale/unapplied block evidence is the only way to ignore a still-attached block label, and missing or null block evidence fails closed on label presence.

GitHub check rollup handling separates unknown state from repos with no configured check contexts. A missing or malformed `statusCheckRollup` remains unknown and returns `skip-checks-unknown` on the normal and `operator-approved` paths. An explicit empty rollup from GitHub means there are no reported check contexts for that PR, so it is treated as successful for merge-agent dispatch. A rollup whose only reported check is the adversarial-review pipeline's own gate commit status (`agent-os/adversarial-gate` by default, resolved through `ADV_GATE_STATUS_CONTEXT`) is also treated as successful for dispatch because that status just mirrors the already-known review verdict and must not become a circular merge gate. That exclusion is intentionally limited to status-context items; check runs and all other external CI signals still gate normally. Operators relying only on the adversarial-review gate should still keep `agent-os/adversarial-gate` required in branch protection so GitHub itself cannot merge around the durable review ledger.

`merge-agent-requested` is the stronger stuck-branch request. It is accepted only from an attributable GitHub `labeled` event scoped to the current head SHA, carrying durable audit identity (`eventId` / `nodeId` plus `observedAt`), and fresh relative to the latest PR update on that same head. Same-login application is valid at single-operator scale; freshness and head scoping are the safety checks. When scoped, it can bypass missing or unknown verdicts, mergeability, failed or pending checks, and remediation-round gates so merge-agent can clean the branch. It still does not bypass closed/merged PRs, active remediation, explicit skip labels, or duplicate-dispatch protection. Stale or unattributed requests return `skip-merge-agent-requested-stale`.

`reviewer-cycle-cap-reached` is the watcher-owned stop marker for repeated review/remediation cycles. The watcher counts successful reviewer verdicts that still carry standing structured blocking findings across distinct PR head SHAs within `review_cycle_window_hours` (default `24`); settled `Comment only` or `Approved` verdicts with `## Blocking issues` set to `- None.` do not accrue cycle-cap budget. Once the next attempt would exceed `review_cycle_cap` (default `5`), it posts one PR-scoped comment ("routed to the hammer for final adjudication"), applies this label, records the row as `review_status='failed'`, and pauses automatic reviewer dispatch. Later pushes while the cap pause remains active do not get duplicate cap comments. Operator hold labels do not exempt actual verdicts with standing blockers from this count; removing a hold does not reset the breaker.

CYCLECAPHAM-01 (operator decision 2026-10-10: "Hammers judgement is final"): a capped PR is routed to the hammer, not to the operator. On the cap tick and on every later tick while the cap pause stands, the watcher hands the PR to the AMA closer through the same coexistence path the reviewer-timeout hand-off uses (`src/review-cycle-cap-hammer.mjs`), flagged `reviewCycleCapReached`. The closer treats it as a final-hammer close: it admits the unreviewed head of the last remediation push, and the hammer reads the latest review plus the cycle history, remediates what it judges real, records `withdrawn-by-hammer` with exact-head evidence for what it judges false, validates, and merges under its lease, or records a final no-merge decision. No further review-remediate cycle starts. The cap still bounds the loop: the hammer gets the existing per-head retry cap and lifetime ceiling, a hammer no-merge decision is final (no retry hammer), and only that decision or an exhausted hammer retry cap pages the operator (SEV1 `ama.review_cycle_cap.hammer_final`). The `failed` cap row is re-armed to `pending` once the head moves past the last reviewed head; the label, backed by the watcher's own escalation marker in `review_cycle_counters.escalated_at`, keeps the review paused and the PR on the hammer route. A hand-applied cap label without that marker routes nothing. The latest successful `review_cycle_verdicts` entry preserves the reviewed head through that reset. Cap reconciliation precedes closer-head reviewer suppression, so a recognized HAM commit with an open PR still reaches the closer. Trusted exact-head no-merge evidence ends the route even when the worker subsequently fails or is cancelled; unreadable evidence holds the dispatch instead of admitting a retry.

The cap needs no operator action. The supported cap-pause override labels remain `operator-approved`, `merge-agent-requested`, and `paused-for-redesign`. Applying `operator-approved` or `merge-agent-requested` removes `reviewer-cycle-cap-reached`, resets the cycle counter, and restores the row to `posted` so the existing current-head merge-agent override lane can evaluate the PR. Applying `paused-for-redesign` removes the cap label and resets the counter, but leaves the row `failed` with a redesign-specific reason; that label is an intentional pause, not a request to resume normal review.

If a reviewer repeatedly exits with `reviewer-timeout` / `Command no output for ...`, treat that as reviewer-infrastructure drag, not a substantive review round. The watcher backs off and, after the configured timeout fallback threshold, can switch to the alternate reviewer model for a recovery attempt only when an operator explicitly sets `ADVERSARIAL_REVIEW_TIMEOUT_FALLBACK_MODEL=claude|codex` (default `off`). Timeout exhaustion is scoped to the head SHA that the timed-out reviewer attempted; a newly pushed head must earn its own reviewer attempts instead of inheriting the previous head's timeout count. When timeout exhaustion happens after a remediation worker already completed and requested re-review, the watcher routes the PR through the same AMA/merge-agent coexistence matrix used by the normal merge-agent handoff. With AMA disabled, the existing `reviewer-timeout-exhausted` merge-agent trigger runs unchanged. With AMA enabled, the watcher first tries the AMA closer; true AMA eligibility misses still park at await-operator unless a fresh scoped `merge-agent-requested` event authorizes the operator-fallback lane, but AMA launch/status failures recover by dispatching merge-agent with `AMA_OPERATOR_MERGE_AGENT_OVERRIDE=true` so a transient AMA outage does not become a durable manual park. Inspect `data/follow-up-jobs/merge-agent-dispatches/` for a dispatch or `data/follow-up-jobs/merge-agent-skips/` for an explicit blocker. `skip-blockers-present` / `skip-blocking-findings-unknown` on that trigger means the latest structured review still has standing blockers or an unknowable blocker state, so remediate or apply a scoped operator override before merging; `skip-not-mergeable` means the branch needs a rebase/conflict rescue before automation can continue; `skip-checks-*` means external CI/check state, not the missing reviewer, is the current blocker.

Normal merge-agent dispatch only treats remediation as active when the latest follow-up job for the current head SHA is `pending` or `in_progress`/`in-progress`. Stale pending or in-progress jobs for older PR heads are ignored for this merge gate; they must not strand a newer clean head that already has its own review verdict. When debugging a skipped dispatch, compare the dispatch candidate `headSha` with the follow-up job `revisionRef` before assuming the active-remediation block is current.

The `merge_agent.stuck_pre_spawn` pager is incident-scoped to `(repo, PR, LRQ)`. It pages when that LRQ first exceeds the 30-minute pre-spawn threshold, then suppresses unchanged observations for the configured debounce (six hours by default). A replacement LRQ for the same PR pages immediately; elapsed `stuckForMinutes` alone is a reminder, not a new severe event. Set `watcher.stuck_dispatch_alert_debounce_ms` only when an operator needs a different reminder cadence.

The stale-posted-review auto-refresh path uses the same current-head semantics. A moved PR head with a posted review normally re-arms adversarial review immediately; the watcher suppresses that rereview only when it can prove the merge-agent still owns the current head, either via a scoped current-head `merge-agent-requested` event or a live current-head dispatch state. Raw GitHub label presence alone is not authoritative for this path because stale labels, cleanup retries, and `awaiting-rereview` handoffs must not wedge a PR on an old posted review.

Merge-agent dispatch priority is trigger-scoped, not universal. Clean-verdict launches, `operator-approved`, and `final-pass-on-budget-exhausted` dispatch with `--priority normal`. Only a scoped `merge-agent-requested` launch uses `--priority critical`, because that label is the operator's explicit memory-pressure / stuck-branch escape hatch. Clean-verdict launches also use the merge-agent's merge-by-default convergence contract now: they run `comment_only_followups.py`, apply bounded in-PR follow-ups inline, wait only for real external CI on the pushed head, ignore the adversarial-review gate status as a blocking check, and request re-review only for genuinely major in-PR refactors. Every dispatch record under `data/follow-up-jobs/merge-agent-dispatches/` persists `trigger`, the resolved `priority`, `priorityFlagSupported`, and the dispatch-time `hqRoot` / `hqOwnerUser`; check that JSON before inferring which admission lane or account owned the worker. Merge/close cleanup uses that persisted owner for authoritative status probes after ambiguous cancel failures. If the owner is absent on a legacy record or the probe fails transiently, cleanup remains retryable and preserves the lifecycle label instead of treating another account's `not-found` response as terminal. If `priorityFlagSupported` is `false`, the watcher hit an older `hq` binary, retried without `--priority`, and the launch ran in legacy compatibility mode instead of a named lane.

The critical lane is the worker-pool reserved lane controlled by `HQ_PRIORITY_LANE_CAPACITY` (default `1`). If `HQ_PRIORITY_LANE_CAPACITY=0`, the reservation is disabled and `critical` no longer bypasses `refuse_admit_memory_pressure`; expect the request to behave like ordinary high-priority work. To inspect contention, run `hq priority-lane status --root "$HQ_ROOT"` and compare the output with the recorded merge-agent dispatch JSON plus `hq dispatch status <dispatchId>` for the LRQ you are debugging.

`merge-agent-skip`, `do-not-merge`, and `no-merge-hold` are unbypassable skip labels. They win over both override labels and surface as `skip-operator-skip`. `merge-agent-stuck` remains the terminal handoff marker for watcher-owned auto-retries and phantom-handoff escalation, but a scoped current-head `merge-agent-requested` label is the explicit operator recovery action for that state and can bypass `merge-agent-stuck` for one recovery dispatch. Stale or unattributed requests still fail closed as `skip-merge-agent-requested-stale`.

`no-merge-hold` is the operator-friendly ticket/PR hold. Apply it with `npm run no-merge:hold -- --repo <owner/repo> --pr <n> "<reason>"`. The command creates the GitHub repository label if needed, applies it to the PR, and writes an operator-mutation receipt under `data/operator-mutations/no-merge-holds/` (see [`docs/data-model/no-merge-hold-receipts.md`](data-model/no-merge-hold-receipts.md)). The hold and the release are operator safety actions: the GitHub budget floor never makes them sleep, and the whole attempt finishes or fails within a load-aware bound (30 s nominal, at most 2 min). A failed attempt exits non-zero with one `[no-merge-hold] Failed: ...` line naming what it waited for and still writes its receipt. `applied: false` means the PR edit never spawned; a confirmed edit retains `applied: true` even if response metering fails, with that error recorded separately. A spawned edit without success confirmation records `applied: null` and prints `applied=unknown`; inspect the live PR before relying on the requested state. Credential refresh shares the attempt deadline, and expiry is checked again immediately before spawning `gh`. While present, it blocks future merge-agent dispatch decisions and the adversarial gate even if `operator-approved` or `merge-agent-requested` is also present. It does **not** stop a merge-agent worker that was already dispatched before the hold landed; cancel that separately with `npm run merge-agent:cancel -- --repo <owner/repo> --pr <n> "<reason>"`. Release the hold with the same command plus `--resume`.

Dispatch precedence is intentionally diagnostic-first for hard stops: closed/merged PRs, unbypassable skip labels (`merge-agent-skip`, `do-not-merge`), scoped `operator-approved` hard gates, active remediation, normal verdict/mergeable/check/remediation diagnostics, scoped `merge-agent-requested` override, stale `operator-approved` diagnostics only when no dispatch path applies, duplicate-dispatch protection, then dispatch. `merge-agent-stuck` normally surfaces `skip-operator-skip`, but a scoped current-head `merge-agent-requested` label is evaluated first for the explicit operator recovery path and stale recovery requests fail closed as `skip-merge-agent-requested-stale`. A scoped `operator-approved` label surfaces mergeability/check diagnostics before dispatching, and otherwise bypasses review/remediation diagnostics. If a scoped `merge-agent-requested` label is present on a PR that was already green enough for the normal path, or on a `merge-agent-stuck` PR the operator is explicitly recovering, the request label authorizes that dispatch and is consumed. After a successful dispatch, the watcher removes only the label that actually authorized that dispatch; unused labels stay in place as operator audit trail.

`merge-agent-dispatched` is the watcher-owned lifecycle marker for an active merge-agent dispatch. The watcher adds it after a successful `hq dispatch`; if the label add fails, the failed add is recorded under `data/follow-up-jobs/merge-agent-lifecycle-cleanups/` and retried on later ticks instead of being lost as a log-only side effect. That unresolved `transition: "dispatched-label-add"` cleanup record is part of the watcher-owned lifecycle contract: if the worker later dies in a terminal retryable state before the label ever lands, the watcher still treats the dispatch as "died without handoff" and may reclaim it instead of wedging forever on `skip-already-dispatched`. Once the label is cleared and the recorded LRQ is terminal-failed, the watcher stamps `phantomHandoffObservedAt` into the per-head dispatch record on the first tick that proves the handoff gap and starts the 60-minute grace from that durable observation time rather than from the original dispatch start. That detection is proactive: each watcher tick also inspects current-head dispatch records whose public `merge-agent-dispatched` marker is already gone, so a phantom handoff is still observed even when the PR never re-enters the normal dispatch revisit path. If the gap persists through the grace window, the watcher first records durable pending phantom-handoff comment state on the dispatch record, then converges the `merge-agent-stuck` label and owed operator comment from that ledger on later ticks. That ledger-first ordering means a partial failure after the label transition cannot silently lose the human-facing explanation; later ticks keep retrying the missing label and/or missing comment idempotently until the handoff is visible. On merge or close, the watcher writes a durable cleanup record before the PR leaves the open-set query, attempts `hq dispatch cancel <lrq>`, removes any per-PR no-progress lane ledger under `data/watcher-no-progress-lane/`, and retries that cleanup on later ticks until both worker cancellation and label removal converge. On merge, the watcher also writes a durable DAG owed-work record before marking the PR merged, then runs `hq dag autowalk-on-merge --repo <repo> --pr <n>` through the paced retry worker at `data/follow-up-jobs/dag-autowalk-on-merge/`; the record is removed only on command success and otherwise keeps stdout/stderr plus exit details for later ticks or operator repair. On merge or close the watcher also queues the owed operator-surface (Linear) triage sync under `data/follow-up-jobs/pending-triage-sync/` **before** it writes the terminal `reviewed_prs` mark, and drains it on later ticks via `retryPendingTriageSyncs`. That ordering is load-bearing (TREC-01): the terminal mark used to sit behind the remote Linear call inside one try block, so a Linear failure threw past the mark and the row stayed `pr_state=open` as the retry vehicle — and because `review:queue_starvation` and `review:terminal_but_unmerged` both select on `pr_state=open` and then threshold on elapsed age, a held-open row produced an alert whose age only grew and which could never clear. The durable record is now the retry vehicle, so the terminal fact is recorded the moment GitHub confirms it while the Linear obligation still converges. Malformed triage-sync records are logged and renamed to `.failed` beside the original file so they remain inspectable but no longer consume the active `.json` drain budget. Every lifecycle sweep writes an attestation to `data/pr-lifecycle-reconcile/state.json` naming the PRs it could not resolve against GitHub; `review:pr_lifecycle_mirror_unverified` reads it, and the two age-based findings stamp `mirrorVerified` into their payloads from it so an operator can tell a phantom entry from real backlog without hand-checking each PR. Operator `npm run merge-agent:cancel` writes the same cleanup record for retryable partial failures on an open PR when no AMA custody is reported. With a closer disposition, the receipt directs another operator attempt instead of queuing PR-wide replay. Non-terminal cancel failures keep the label present as the public retry signal; terminal cancel outcomes such as "already terminated" still proceed to label removal so stale labels do not linger forever. Cleanup retries are paced and capped per poll so an HQ or GitHub outage does not monopolize the watcher; malformed cleanup records are logged loudly instead of being silently dropped.

`merge-agent-recovery-in-flight` is a transitional handoff marker the merge-agent applies when it dispatches a failure-recovery worker (MAR-C, paired with agent-os MAR-B/C). The merge-agent owns the WRITE path: it applies the label BEFORE removing `merge-agent-dispatched` so the PR always carries one of the two in-flight markers during the handoff. The recovery worker owns the REMOVE path on every terminal outcome (success, fail, cancel). The watcher owns the READ path: in both `reconcilePhantomHandoffEscalation` (per-job) and `reconcileProactivePhantomHandoffs` (per-tick scan), the presence of this label suppresses the 60-minute phantom-handoff grace timer the same way `merge-agent-dispatched` does. Without this signal the 60-min stuck escalation fires the moment the merge-agent removes `merge-agent-dispatched` and exits — even when a legitimate recovery worker is alive and running. The 2026-05-31 incident on PRs #1186/#1188/#1194 (false `merge-agent-stuck` 60 min after recovery handoff) is exactly the gap this label closes. The label's max age is bounded by `_PHANTOM_HANDOFF_RECOVERY_IN_FLIGHT_MAX_MINUTES` (currently 120 min — 2× the grace window): if the label persists longer than that, the recovery worker has almost certainly died before its cleanup path could run, the watcher treats the marker as stale, logs `merge_agent.recovery_in_flight_label_max_age_exceeded`, and falls through to the existing grace/escalation path so a stuck label cannot freeze the PR forever. The ceiling clock is the LABEL's `LabeledEvent.createdAt` from the PR's GitHub timeline (fetched via `fetchLatestLabelEvent`), NOT the original merge-agent dispatch time — keying the ceiling off the dispatch time would fire the 120-min limit instantly on any merge-agent that ran longer than 2h before dispatching recovery. If the watcher cannot resolve the label-add timestamp (gh API failure, no matching timeline event), it logs `merge_agent.recovery_in_flight_label_age_unresolved` and fails closed into the grace path — the safer direction is false-positive on stuck, not silently wedging the PR behind an unresolvable label. Stale-label recovery: operators can clear a stuck `merge-agent-recovery-in-flight` label by hand; the watcher will then either dispatch a fresh merge-agent attempt (if other gates allow) or surface the underlying state via the normal phantom-handoff path.

### Comment-only to merge example

Use this path when checking whether the docs still match live watcher behavior:

1. Review round 2 posts `Comment only` for current head `abc123`.
2. The watcher evaluates merge-agent dispatch for `abc123`; this is not an inline merge branch in `src/follow-up-jobs.mjs`.
3. If the latest structured `## Blocking issues` section is `- None.`, the watcher dispatches merge-agent and writes the handoff to `data/follow-up-jobs/merge-agent-dispatches/<repo>-pr-<n>-abc123.json`.
4. If a `merge-agent-requested` label was applied on older head `def456`, it is stale for `abc123` and does not authorize the new head. Current-head scoping is load-bearing.
5. If `abc123` already has a dispatch record or still has a live `merge-agent-dispatched` handoff, the watcher returns `skip-already-dispatched` instead of launching a duplicate worker.
6. If the same `Comment only` review still carries a real blocking finding in `## Blocking issues`, the watcher returns `skip-blockers-present` (ARP-06 / #157) and parks the PR until a fresh clean review, scoped `operator-approved`, or scoped `merge-agent-requested` override exists for the current head.

Watcher-owned same-head re-dispatch is bounded and status-scoped. Autonomous retries are allowed only when the prior LRQ is terminal `failed`, `superseded`, or authoritative `not-found`, and the per-head `watcherReDispatchCount` budget in the dispatch record is still below the bound. `cancelled` / `canceled` do not auto-relaunch; that remains operator intent and requires a scoped `merge-agent-requested` label. The `not-found` classification is safe only when the watcher definitely passed `--as-owner <hq owner>` to `hq dispatch status`; if `.hq/config.json` is unreadable, malformed, or missing `ownerUser`, the watcher logs the degraded state, treats the status as unknown, and preserves duplicate-dispatch protection instead of guessing that the LRQ is gone.

`ticket-pipeline-paused` is the PR-level Linear-ticket pipeline pause. Apply it with `npm run ticket-pipeline:pause -- --repo <owner/repo> --pr <n> "<reason>"`. The command creates the GitHub repository label if needed, applies it to the PR, and the watcher/reviewer skip Linear state changes and critical-flag comments while the label is present. Remove it with the same command plus `--resume`; release is idempotent if the label was already absent. For repo-wide outages, use `npm run ticket-pipeline:pause -- --repo <owner/repo> --scope repo --confirm-live-root "<reason>"`. The durable pause file resolves to `ADVERSARIAL_TICKET_PIPELINE_ROOT` when set, otherwise `HQ_ROOT/adversarial-review` when `HQ_ROOT` is set, otherwise the selected checkout root (overrideable with `--root <path>`). The live Linear triage adapter persists its resolved pause root to `data/ticket-pipeline-pauses/daemon-root-status.json`; repo-scope writes compare against that status and refuse if the operator shell resolves a different pause root. Corrupt repo-pause records fail closed and also write an alert receipt under `data/ticket-pipeline-pauses/alerts/` so the stall is visible outside a single log line.

Each GitHub command in `ticket-pipeline:pause` uses the same bounded operator
read path, including the lookups inside label creation and PR editing. It
prints `[github-read]` progress, uses a 30-second nominal budget scaled up to
60 seconds, and exits `1` with `ticket-pipeline-pause-timeout` on exhaustion.
These mutations are not retried after transient failures; a timed-out command
may already have applied remotely. A failed PR step stops a combined PR/repo
pause before the repo file is changed.

The merge-lane inventory collector also uses this helper for repository and PR
reads; timeout entries carry `reason=merge-lane-inventory-lookup-timeout`.
Credential-less calls through the helper use the separate `operator-cli`
budget identity instead of the legacy `default` bucket. Explicit tokens retain
their normal token or installation budget identity.

The Linear adapter leaves incident acceptance to the incident owner.
Live Linear labels `incident`, `sev`, or `sev0` through `sev4` (also `sev-3`
and `sev 3`, case insensitive) identify incidents. Legacy manually filed issues
with a leading `SEV`, `SEV3:`, `SEV-3`, `SEV 3`, or `[SEV3]` title are also protected;
One incident exposed this behavior because it had no labels. Before removing a legacy SEV title, the incident owner
should retain an incident/severity label; an unlabeled, unprefixed issue has no
incident binding exposed to this adapter. PR titles, PR labels and review prose do not establish
incident identity. This adapter has no existing authoritative native-incident
binding or acceptance receipt, so it never infers acceptance from publication,
dispatch completion, review approval, remediation or source merge. The native
incident closure owner and operator remain responsible for their evidence.

The incident guard bypasses identity lookup when the current state already matches the target; the existing idempotent return then completes the sync.

For those incidents, transitions into completed/canceled workflow types or the
configured Done/Cancelled aliases are suppressed. A terminal incident also
resists stale progress/review updates. Nonterminal progress updates, critical
finding comments, ordinary feature-ticket synchronization and the review /
remediation / AMA loop retain their existing behavior. Each terminal write
attempt reads live issue identity again. An already-matched target is a no-op
and skips the incident label read; label outages do not enqueue retries for
that completed sync. For actual transitions, unreadable or incomplete labels log a
failure and propagate to the existing owed-work retry instead of dropping the
obligation. A deliberate incident-owner hold is a completed
sync obligation, so a merged PR's pending triage record drains normally without
changing incident state. No config or durable store shape changes are required.

After normal deployment, the operator should confirm the running reviewer and
watcher have adopted this source, inspect the `incident acceptance owned
externally` log on the next naturally occurring incident sync, and verify the
incident stays open while ordinary ticket sync still works. Preserve separate
source, deploy and behavioral acceptance evidence. Do not dispatch a synthetic
live incident, restart services, or close an incident merely to verify this fix.
See the [producer evidence](INCIDENT-2026-10-23-premature-linear-incident-completion.md).

Legacy in-flight jobs keep their persisted `maxRounds` cap. Fresh jobs re-derive from risk class unless the latest PR cap is higher than the current tier, in which case the elevated cap is preserved as the in-flight/operator migration guard. Do not retroactively rewrite existing queue records.

REMWASTE-01 adds `roles.adversarial.remediation.non_blocking` to the module
config schema. Its `model` (configured default `gpt-6.1-sol`) must occur in the published
`remediator-codex.allowedModels`; `reasoning_effort` (default `high`) must be a
Codex reasoning level; `max_rounds` (default `1`) must be positive. An invalid configured model falls back to the selected class default, preserving
a valid configured effort; invalid effort uses that class's default effort.
During registry outages the committed seed supplies the default and allowlist.
If neither source can resolve the class, selection is retryable infrastructure;
there is no literal model or effort fallback.
A follow-up job records
`nonBlockingOnly`, `nonBlockingRoundsBefore`, and `nonBlockingMaxRounds`.
The remediation pass records the trigger, resolved model and effort, and
PR-wide round number in `reviewer_passes.metadata_json` for TOKCAP-02.
Operators should place host overrides in the module's `config.local.yaml` and
run the CFG parity smoke before deployment. TOKCAP-01 may revise the configured
model after quota measurements; until then the configured default and
compatibility fallback above apply.

---

## Mental model

There are two separate state machines here:

1. **Watcher delivery state** in SQLite (`data/reviews.db`)
2. **Follow-up remediation queue state** in JSON files (`data/follow-up-jobs/*`)

They interact, but they are not the same thing.

- SQLite answers: *has this PR been reviewed / can it be reviewed again?*
- Follow-up jobs answer: *what remediation round is happening around this already-posted review?*

A lot of operator confusion comes from mixing those two ledgers together.

---

## End-to-end architecture

```text
GitHub PR
  │
  ▼
watcher.mjs
  │ validate title tag + choose route
  ▼
reviewer.mjs
  │ fetch diff, run adversarial review, post review
  ▼
create follow-up job JSON
  │
  ▼
data/follow-up-jobs/pending/<jobId>.json
  │
  ├─(operator) npm run follow-up:consume
  ▼
data/follow-up-jobs/in-progress/<jobId>.json
  │
  ▼
detached remediation worker on checked-out PR branch
  │ writes artifacts
  ├─ workspace: prompt.md / codex-last-message.md / codex-worker.log
  └─ HQ: dispatch/remediation-replies/<storage-key>/remediation-reply.json
  │
  ├─(operator) npm run follow-up:reconcile
  ▼
terminal queue state
  ├─ completed/   -> valid rereview request recorded
  ├─ failed/      -> launch/reconcile/artifact failure
  └─ stopped/     -> bounded stop (no-progress, operator-stop, max-rounds-reached, round-budget-exhausted)
  │
  └─ if rereview requested:
       requestReviewRereview(...)
       -> reviews.db row reset to review_status='pending'
       -> watcher may pick the PR up again
```

When the watcher refuses a re-review because the current PR head has failed
external CI and requeueing the latest follow-up job consumes the stored round
cap, the resulting `stopped:max-rounds-reached` job carries
`remediationPlan.stop.ciRegression=true`. Pipeline health uses that
machine-readable marker, not free-form stop prose, to treat the pending
re-review as an intentional CI-regression deferral while the stopped job remains
in the retained queue.

The follow-up daemon runs an hourly stopped-job archive sweep during its normal tick loop. Jobs remain in `stopped/` until their semantic `stoppedAt` age is at least 24 hours old (mtime is only a fallback for legacy or corrupt records), then move to `stopped-archived/YYYY-MM/`. Archive target collisions are not silently destructive: byte-identical sources may be deduplicated, divergent sources stay in `stopped/`, the daemon logs a separate `collisions` count, and a structured anomaly record is written under `data/archive-anomalies/`. The daemon stores archive and workspace-reap maintenance cursors separately in `data/follow-up-jobs/maintenance-sweeps.json`; a persistent failure in one step does not force the other successful step to rerun on every 120s tick, and failed steps retry after a short five-minute cooldown tunable with `STOPPED_ARCHIVE_FAILURE_RETRY_SECONDS`. The daemon loads the default maintenance cursor lazily and caches it after first use, so manual edits to `maintenance-sweeps.json` during a running daemon require a daemon bounce before the process observes them. On the first daemon tick after upgrading from the legacy single-cursor state, the workspace reaper inherits the legacy archive cursor, so the first workspace reap can be deferred by up to one hour instead of spiking immediately.

Workspace reaping runs hourly, independently of the stopped-job archive,
under `HQ_ROOT/adversarial-review/follow-up-workspaces/` (or the configured
remediation workspace root). The offline terminal path reaps a workspace with a
matching `jobId` in `completed/`, `failed/`, `stopped/`, or `stopped-archived/`
once its newest semantic terminal timestamp reaches
`retention.ephemeral.follow_up_workspaces_keep_hours` (default 72 hours). It
continues without GitHub access, a recognized repo/PR name, or a usable CWD
probe, and tolerates unrelated corrupt ledger files. Positive active-CWD
evidence observed by the additive pass vetoes cleanup on every path; unknown
visibility does not veto terminal TTL. Preserved `.resume-backup-*` directories
use only the semantic terminal-TTL path, even after PR merge or closure, so
closing a PR cannot immediately discard uncommitted recovery output.

The additive paths use a live `gh pr view` lookup and an `inactive` CWD probe.
They can reap a merged/closed PR's workspace inside the TTL, even without a
terminal record. They can also reap an open PR's orphan workspace after the
same TTL measured from directory mtime. An orphan has no matching jobId or
workspace reference across any job status or archive. Directory mtime is used
only for this record-less case because there is no semantic terminal timestamp;
live PR state, absence of active ownership, and inactive CWD are independent
safety checks. It is never a substitute for a terminal record's timestamp.
This supersedes the former rule that all record-less workspaces stay untouched.

Pending/in-progress ownership by jobId, PR, or workspace reference retains
candidates on the additive paths; the workspace's own pending/in-progress
record is checked again unconditionally for every path. Relative workspace
references resolve against `rootDir`, matching worker serialization. Stale
PIDs in terminal records are ignored. Unreadable or vanished inventory records are logged and
retain additive candidates for the jobId/PR identifiable from the filename;
opaque filenames and unreadable directories retain all additive candidates.
Auth/network failures, unknown/non-live PR state, lookup limits, and active or
unknown CWD visibility (including cross-UID visibility) likewise retain
additive candidates without disabling terminal TTL cleanup.

Lookups are cached per PR for the pass, capped at 256 distinct PRs, and bounded
to two seconds including throttle waits. Expiry aborts a running `gh`
subprocess; a lookup abandoned during throttle backoff does not launch `gh`
after the backoff clears. Set
`ADVERSARIAL_FOLLOW_UP_WORKSPACE_REAP_BUDGET_MS` to tune the lookup phase and the
separate terminal rename phase (30000ms each by default). Capped passes rotate
their starting workspace using an in-memory offset keyed by resolved workspace
root; daemon restarts reset it. Inventory scanning shares the lookup-phase
deadline, checking between directories and records; incomplete scans retain
all additive candidates while terminal TTL remains available. Inventory and
async probes run outside the writer lock; final ownership checks and renames
lock one workspace at a time, with only active-status scans and candidate terminal/archive reads under
the lock. Active-status scans under the lock share the rename-phase deadline.
A busy
writer lock (`EAGAIN`/`EWOULDBLOCK`) increments `deferredForLock` and logs a
short deferral instead of a filesystem error. Trash deleter launch remains
outside it.

The tick logs `reapedPrDone`, `reapedOrphan`, and `keptOpenPr`; PR-done orphans
count in both reap metrics. `keptCwdActive` counts positive live use, while
`keptCwdUnknown` counts unavailable visibility, with `keptCwdCrossUid` and
`keptCwdRunAsUser` exposing the cross-user cases. These are probe-outcome
counts: unknown visibility can still allow terminal TTL cleanup. If these
unknown counts are high and additive reaps stay at zero, check the daemon and
worker UID configuration. A `missingTerminalTimestamp > 0` means neither path
could reap the terminal workspace: re-stamp the record with its correct
terminal timestamp or remove the workspace manually after inspection. The
reaper logs per-workspace move failures and continues with later entries.
Permission-denied moves write a `terminal-workspace-reap-permission-denied`
anomaly under `data/archive-anomalies/` with the runtime user, `HQ_ROOT`, path,
ownership metadata when readable, and `left-workspace-in-place` as the action.

Eligible workspaces are renamed into a sibling trash directory on the workspace root's physical volume and deleted by a detached low-priority process. If the sibling directory cannot be created, or rename reports `EXDEV` for a mount-point root, the reaper logs the reason, renames into the in-root `.reap-trash` directory, and starts its deleter there. It never recursively removes a workspace in the daemon tick. `.reap-trash` is an active fallback trash: its batches are skipped during workspace scanning and handed to its deleter, which holds `.reap-trash.delete.lock` while running. Failed recursive deletions leave the entry in trash for a later sweep and write an anomaly under `data/archive-anomalies/` with the original workspace path, trash path, error code, ownership metadata, and `left-workspace-in-trash` action. Permission failures retain the `terminal-workspace-reap-permission-denied` type; other delete failures use `terminal-workspace-trash-delete-failed`. If anomaly writing also fails, the deleter appends the record to the trash directory's `delete-failures.jsonl`. A deleter spawn failure is logged and releases its PID lock for a later retry. A held PID lock is logged; one older than six hours is retried only when process inspection rules out the active deleter for that trash directory, so PID reuse cannot block deletion indefinitely.

The closer-worktree reaper has separate registration and evaluation budgets. `AMA_CLOSER_WORKTREE_REGISTRATION_BUDGET_MS` sets registration's 15-second default. In the follow-up daemon, `ADVERSARIAL_FOLLOW_UP_REAPER_BUDGET_MS` sets the evaluation budget (15 seconds by default) and overrides the standalone `AMA_CLOSER_WORKTREE_REAP_BUDGET_MS` setting because the daemon passes an explicit budget. The standalone setting applies only to direct reaper calls. A failed or incomplete registration scan defers only half-registered cleanup; registered terminal and prunable worktrees continue through evaluation. The `closer-worktree-reap` tick line reports `registrationIncomplete`, `registrationFailedRepos`, and `deferredIncompleteRegistration` separately from `budgetExceeded`. Check `worktree-list-failed` and `repo-discovery-skipped` warnings when registration stays incomplete.

---

## State transition diagram

### Follow-up queue transitions

```text
pending
  │
  ├─ follow-up:consume
  ▼
in-progress
  │
  ├─ worker still alive during reconcile
  │    └─ stays in-progress
  │
  ├─ launch preparation fails
  │    └─ failed
  │
  ├─ worker exits, final artifact missing/invalid
  │    └─ failed
  │
  ├─ worker exits, valid reply, rereview requested=true, contamination audit clean
  │    └─ completed
  │
  ├─ worker exits, valid reply, rereview requested=true, contamination audit finds patch-equivalent commits already on origin/<baseBranch>
  │    └─ failed (code=branch-contamination)
  │
  ├─ worker exits, no durable rereview request
  │    └─ stopped (code=no-progress)
  │
  ├─ pending job was reviewed on an older PR head
  │    └─ stopped (code=stale-review-head)
  │
  ├─ operator merged the PR before remediation completed
  │    └─ stopped (code=operator-merged-pr)
  │
  ├─ operator closed the PR (unmerged) before remediation completed
  │    └─ stopped (code=operator-closed-pr)
  │
  └─ operator stop
       └─ stopped (code=operator-stop)

pending/in-progress
  │
  └─ claimed round exceeds the PR-wide round budget
       └─ stopped (code=round-budget-exhausted)

completed
  │
  ├─ operator requeue
  │    └─ pending
  │
  └─ if maxRounds already reached
       └─ stopped (code=max-rounds-reached)

failed
  │
  ├─ operator requeue
  │    └─ pending
  │
  └─ if maxRounds already reached
       └─ stopped (code=max-rounds-reached)
```

### Watcher delivery state transitions

```text
new tagged PR
  │
  ├─ malformed title
  │    └─ malformed   (terminal by design)
  │
  └─ valid tagged PR
       └─ pending
            │
            ├─ successful review post
            │    └─ posted
            │
            ├─ review attempt fails
            │    └─ failed
            │
            └─ remediation rereview request accepted
                 └─ pending   (re-armed for another watcher pass)
```

### Important consequence

A follow-up job can be `completed` while the PR is still far from done.

Here, `completed` means:

- the remediation round finished cleanly
- a durable rereview request was accepted
- the queue round reached terminal success

It does **not** mean the PR is merged, approved, or production-ready.

---

## Lifecycle in detail

### 1. Review pickup and follow-up job creation

When the watcher successfully posts an adversarial review comment, it writes a durable JSON job under:

```text
data/follow-up-jobs/pending/
```

That job includes:

- PR identity: `repo`, `prNumber`, `linearTicketId`, `reviewerModel`
- review context: `reviewSummary`, `reviewBody`, `critical`
- bounded-loop state: `remediationPlan.mode`, `maxRounds`, `currentRound`, `rounds[]`
- reply contract state: `remediationReply.state`
- future-session placeholder metadata: `sessionHandoff`

Initial state:

- `status = "pending"`
- `remediationPlan.mode = "bounded-manual-rounds"`
- `remediationPlan.maxRounds = riskClass-derived budget` for new jobs (`low=1`, `medium=2`, `high=3`, `critical=4`), except when the latest PR ledger cap is already higher than the current tier; that elevated legacy/operator cap is preserved
- `remediationPlan.currentRound = priorCompletedRoundsForPR` — seeded from the PR's accumulated remediation rounds so the cap is enforced PR-wide; `0` for the very first follow-up job created for a PR
- `remediationReply.state = "awaiting-worker-write"`
- `remediationPlan.nextAction.type = "consume-pending-round"`

### 2. Start one remediation round

Consume the oldest pending job:

```bash
npm run follow-up:consume
```

What this does:

- claims the oldest JSON file in `data/follow-up-jobs/pending/`
- moves it to `data/follow-up-jobs/in-progress/`
- increments `remediationPlan.currentRound`
- appends a round entry to `remediationPlan.rounds[]`
- prepares a workspace under `HQ_ROOT/adversarial-review/follow-up-workspaces/<jobId>/` when `HQ_ROOT` is set
- resolves live PR metadata with `gh api repos/<owner>/<repo>/pulls/<n>` before cloning, so a retargeted PR uses GitHub's current base branch rather than the base persisted when the follow-up job was created
- clones same-repo PRs with git smart-HTTP using `git clone --no-checkout --single-branch --branch <liveBaseBranch>`; if that narrowed clone reports the remote branch is missing, the daemon reclones without `--single-branch --branch` as a backstop
- optionally accelerates the clone with a per-domain `remediationCloneReferences` map from repo slug to an absolute local clone path outside the workspace root, using `--reference <path> --dissociate`; relative paths, workspace-contained paths, and paths without `objects/` or `.git/objects/` are ignored with a warning
- sets remediation identity in the standalone clone's `config.worktree` after enabling `extensions.worktreeConfig`; this is defensive isolation, while the agent-os companion IDENTBASE-01 worker-pool change fixes shared-base provisioning. Preparation renames a symlinked workspace path aside before any Git command, without touching its target. A `.git` file/symlink (including a broken symlink) or `commondir` redirect is preserved by renaming the workspace aside and recloning, without running Git against or modifying the external gitdir. A daemon-owned standalone clone with the expected repo remote and a leftover `.git/worktrees` directory is preserved as a resume backup and recloned, including on worker-resume retries. Positively foreign remotes with leftover registrations are refused and logged loudly; missing or unreadable remotes are preserved aside. Resume backups are retained for operator recovery while jobs are active; the terminal-job workspace reaper recognizes `.resume-backup-<timestamp>-<pid>` directories and reaps them with the same retention and deletion budget as the job workspace. Symlink backups are left for operator recovery because the directory reaper never follows symlinks. Preparation must not enable repository extensions in metadata another workspace shares. The standalone-clone regression covers this helper; worker-pool incident coverage belongs to the superproject.
- refreshes same-repo PR branches with git smart-HTTP, fetching the head branch into `refs/remotes/origin/<headRef>` and the live base into `refs/remotes/origin/<baseRef>` before `checkout -B`
- uses `gh pr checkout` only for fork PR fallback, where the head branch is not on `origin`
- writes worker artifacts under `<workspace>/.adversarial-follow-up/`
- when the job is already blocked on `oss-readiness-audit`, first runs the mechanical `oss-readiness --apply` path before spawning the model worker. That path captures NUL-delimited git status, includes untracked files in the diff evidence with intent-to-add, stages successful fixes with `git add --all`, and rolls the workspace back with `git reset --hard` plus `git clean -fd` if the apply script exits non-zero, post-apply validation fails, or baseline guards fail.
- spawns a detached Codex remediation worker

Launch artifacts written into the job record include:

- `remediationWorker.processId`
- `remediationWorker.workspaceDir`
- `remediationWorker.promptPath`
- `remediationWorker.outputPath`
- `remediationWorker.logPath`
- `remediationWorker.replyPath`
- `remediationWorker.workspaceState`

Current worker authority and expectations:

- edit code in the checked-out PR branch
- run focused validation
- commit the remediation changes and push the PR branch
- write a machine-readable remediation reply JSON file
- do not open a new PR
- do not merge the PR

Operator-triggered retriggers use a separate durable ledger under `data/operator-mutations/` by default. The storage is repo-local so the CLIs stay writable under the configured runtime account; `--audit-root-dir` can relocate that ledger when an operator intentionally wants it elsewhere. Successful mutations are idempotent by key; previously refused attempts stay in the ledger for operator history but do not block a later retry after conditions change. PR-label retriggers are keyed to the GitHub `labeled` event id, not just the current job, so a stale `retrigger-remediation` label can retry audit/label cleanup without authorizing another budget bump after a later halt.

`reset-pr` is also an operator mutation and reserves a `pending` receipt in `data/operator-mutations/` before moving queue files into `_operator-reset/`. A successful run rewrites that receipt with the final moved list. If a move fails after partial mutation, the same receipt is rewritten with `outcome: "partial"` and the moved entries known so far, leaving operators with a durable audit trail instead of a silent filesystem change.

If launch preparation fails, the claimed job moves to:

```text
data/follow-up-jobs/failed/
```

### 3. Worker finishes and writes reply/output artifacts

The detached worker is expected to leave two important workspace artifacts plus one durable HQ artifact:

- final message: `.adversarial-follow-up/codex-last-message.md`
- worker log: `.adversarial-follow-up/codex-worker.log`
- reply JSON: `${HQ_ROOT}/dispatch/remediation-replies/<storage-key>/remediation-reply.json`

The worktree's `.adversarial-follow-up/` directory is now a prompt/log sandbox only. It should not contain `remediation-reply.json` for newly spawned jobs.

The final message is operator-facing completion text.

The reply JSON is the durable control-plane signal. It must use kind:

```text
adversarial-review-remediation-reply
```

and it is where re-review intent is expressed:

The worker prompt supplies a `bin/remediation-reply-write.mjs` command bound
to the job ID, repository, PR, and reply path. The command takes the draft on
stdin, checks its schema and identity, and writes it atomically. On a draft
error it returns a short diagnostic and leaves the artifact path untouched.
The worker may correct the draft against the same evidence and submit it once
more. Reconciliation still checks the reply against
the stored source review and verifies publication independently.

`completed` requires empty finding and operational blocker lists. In a final
Comment-only round with proven publication and only exact-head CI pending,
the worker reports `partial`, an empty `blockers` list, and one
`operationalBlockers` entry with `title: "ci-pending"` and `kind: "pending-ci"`.
It records the published SHA and the observed checks and leaves
`reReview` as `{ "requested": false, "reason": null }`. Publication refusals
use `blocked` and the guarded publisher sidecar's reply-ready blocker.
For a Request changes round with findings addressed and publication proven,
pending checks alone leave both blocker lists empty. The worker requests
re-review and the watcher waits for exact-head CI before admitting it.

Per-finding accountability fields (`addressed[]`, `pushback[]`, and
structured `blockers[]`) are public PR-comment input, not a scratchpad.
When the review gives blocking findings `Title:` fields, new replies
must copy those titles into the matching entries. The validator compares
titles with normalization for case, dash variants, quote variants, and
whitespace so humans are not punished for harmless typography, while
errors still show the original expected and supplied text.

**Blocking coverage.** The validator requires one entry per
blocking finding across `addressed[]`, `pushback[]`, and `blockers[]`.
When the task brief supplies an explicit constraint that conflicts with a
proposed fix, preserve the constrained content and use `pushback[]`.
Start the reasoning with `Task constraint: ` and quote the applicable
constraint within the repository's disclosure rules. A task-constraint
pushback with a title that matches only a non-blocking finding is excluded
from blocking coverage. Omit `evidence` from task-constraint pushback entries;
it is reserved for factual disputes and disqualifies this advisory disposition.
Contradictory advisory decisions across accountability lanes are rejected,
including reviews with no blocking findings. Repeated fixed dispositions within
`nonBlocking[]` or across the legacy `addressed[]` lane remain readable so older
replies retain comment-delivery and recovery evidence. Final fix-all coverage
also reads the retained worker prompt and requires reasoning in the form
`Task constraint: “<exact excerpt quote>” <explanation>`. The quote must occur in
the delivered brief excerpt; missing prompt evidence or a missing brief does
not qualify. This checks delivery and literal quotation, not the semantic claim
that the proposed edit conflicts with the constraint.
The canonical count failure is:

```text
Remediation reply does not account for every blocking finding:
review has N blocking issue(s), reply records N+M
(addressed=..., pushback=..., blockers=...).
```

When triaging that error, check the actual reply artifact at
`data/dispatch/remediation-replies/<jobId>/remediation-reply.json` first:
the typical cause is a worker that put non-blocking findings into
`addressed[]` instead of the dedicated `nonBlocking[]` array. The fix
is for the worker to move those entries to `nonBlocking[]` (same
per-entry shape as `addressed[]`; not counted against the blocking
coverage check) or to mention them only in the top-level `summary`
field. Non-blocking findings whose `title` matches the review's
`## Non-blocking Issues` section are tolerated in `addressed[]` for
backward compatibility, but new workers should always route them to
`nonBlocking[]`.

Keep per-finding `finding`, `action`, `reasoning`, and
`needsHumanInput` fields short: 1200 characters and 20 non-empty lines
per field. The validator rejects raw JSON/log/tool-output/traceback/diff
shapes and markdown code blocks that start a line with a fence opener.
Inline prose that merely mentions triple backticks is allowed.

String `blockers[]` entries are legacy/salvage-only compatibility for
old or hand-edited artifacts that bypass strict validation. New worker
replies should always use structured blocker objects.

- `reReview.requested = true` means the worker is asking for another adversarial review pass
- if `reReview.requested = true`, `reReview.reason` is required

Prose alone is not enough to trigger another review pass.

---

## Stop codes

### `round-budget-exhausted`

Meaning:
- the queue record attempted to enter a remediation round that exceeds the PR's stored round budget
- this is the substrate-level refusal for Track A

Typical cause:
- a legacy job still carries a persisted `maxRounds` cap that differs from the current default
- or an operator manually requeued a PR after its allowed round budget was already consumed

Operator action:
- review the completed remediation rounds already on the PR
- if the PR is ready, move it to merge/manual integration handling
- if more remediation is truly required, use `npm run retrigger-remediation` with an explicit operator reason and any intentional `maxRounds` bump

### `max-rounds-reached`

Meaning:
- the job reached its own persisted `maxRounds` cap

Operator action:
- inspect the prior rounds and decide whether to merge, stop, or create a newly authorized follow-up path
- `npm run retrigger-remediation -- --repo <slug> --pr <n> --reason "<why>"` is the canonical operator path when you are intentionally authorizing one more round

### `operator-stop`

Meaning:
- an operator explicitly stopped the follow-up loop

Operator action:
- continue with manual handling

Use `npm run follow-up:stop -- data/follow-up-jobs/<state>/<jobId>.json "<reason>"`
when the durable follow-up job should move to `stopped/`. For in-progress jobs
with `remediationWorker.state="spawned"`, stop first verifies the persisted
process-group identity and sends `SIGTERM` to that worker group before moving
the job file. The CLI output reports whether the signal was delivered and, when
a signal landed, whether a bounded liveness probe observed the process group
exit before the ledger transition. Signal delivery still does not prove every
worker side effect has stopped, so inspect the cancellation receipt or retry
with `--signal SIGKILL` if the process continues running.

Use `--signal SIGKILL` only after graceful termination failed or the worker is
known to ignore `SIGTERM`. Use `--no-cancel-worker` only after separately
verifying the worker cannot mutate the branch anymore; that escape hatch moves
the ledger state without signalling the process.

### Cancel a spawned worker without changing job state

Use this when the remediation worker process itself needs to be interrupted but
the follow-up job should remain in its current durable state for normal
reconcile. This is the right handle for stopping a duplicate or runaway worker
without moving the job to `stopped/`. When the job itself should become
terminal, use `follow-up:stop` instead.

```bash
npm run follow-up:cancel-worker -- data/follow-up-jobs/in-progress/<jobId>.json "Duplicate worker; operator is applying the remediation manually"
```

Behavior:

- reads only the in-progress job JSON and its persisted `remediationWorker`
  process handle
- verifies process-group liveness and start-time identity before signalling,
  then sends `SIGTERM` to the worker process group by default
- writes an audit receipt under `data/follow-up-jobs/worker-cancellations/`
- does not move the job file or mutate the review/follow-up ledger state

Use `--signal SIGKILL` only after `SIGTERM` has failed or the process is known
to ignore graceful termination.

### Stop a review attempt as an operator

Use this to stop an active first-pass review or re-review and prevent an
automatic retry of that attempt.

```bash
npm run review:cancel -- --repo <owner/repo> --pr <n> "Stop this review pending operator investigation"
```

Behavior:

- reads the `review_status='reviewing'` row from `data/reviews.db`
- verifies process-group liveness and start-time identity, records cancellation
  intent for the session and head, then sends `SIGTERM` by default
- writes an audit receipt under `data/review-cancellations/`
- does not mutate `review_status`, retry counters, or any PR state columns

The watcher matches the cancellation to the reviewer session and head. If
both the cancellation intent and review row record a PGID, the IDs must match.
The watcher first checks GitHub for a review the cancelled session already
posted on that head. If it finds one, it reconciles the posted review. If no
review was posted, it marks the matching claim `failed` with `[cancelled]`
evidence and charges the ordinary attempt. To re-arm a cancelled review, run
`npm run retrigger-review -- --repo <owner/repo> --pr <n> --reason "..."`.

Use `--signal SIGKILL` only after `SIGTERM` has failed or the process is known
to ignore graceful termination.

### Cancel the latest merge-agent dispatch

Use this when a merge-agent LRQ should be interrupted for an open PR without
waiting for merge/close lifecycle cleanup:

```bash
npm run merge-agent:cancel -- --repo <owner/repo> --pr <n> "Operator is holding this merge"
```

Behavior:

- reads the latest matching merge-agent dispatch record under
  `data/follow-up-jobs/merge-agent-dispatches/`
- runs `hq dispatch cancel <lrq>` when an LRQ is present
- removes the `merge-agent-dispatched` label after cancellation reaches a
  terminal outcome
- performs the same immediate merge-agent cleanup when the PR has an AMA lease,
  then separately attempts safe release of a receipted terminal AMA alias
- writes an audit receipt under `data/follow-up-jobs/merge-agent-cancellations/`
- does not mutate `reviews.db` or follow-up job state

`cleanupComplete` requires merge-agent cleanup and, when `result.closer` is
present, AMA lease release. The closer result reports the disposition and its
own LRQ when known. With AMA custody, retryable failures require another
operator attempt because the PR-wide watcher cleanup queue can resolve a
different worker on replay. Inspect the [cancellation receipt](data-model/merge-agent-cancellations.md)
when the command reports `retryable=true`.

## Operator retrigger contracts

`missing-builder-authorship`, `conflicting-builder-authorship`, and
`builder-cannot-remediate-own-pr` are operator-retriggerable stopped codes.
Before retriggering, reconcile the recorded opener evidence or select a remediator
from a different builder family; recovery revalidates those conditions on claim.

`subject-refused` is also operator-retriggerable after correcting the lane flags
or selecting a different remediator family. The next claim revalidates subject
eligibility; retrigger does not waive the policy or the existing round cap.

`retrigger-review` and `retrigger-remediation` are distinct surfaces and are intentionally idempotent:

- `retrigger-review` resets the watcher row back to `review_status='pending'`. Its exit-code contract is stable: `0=triggered/already-pending`, `1=blocked`, `2=usage`, `3=reason input`, `4=runtime`.
- `retrigger-review --exact-head-now` is the audited operator recovery surface for "review this exact head now." It keeps the same exit-code contract, but adds two guarded recoveries that previously required multiple manual surfaces: if the latest active follow-up job is provably stale for an older head (`job.revisionRef != reviewed_prs.revision_ref`), the command stops that stale job before re-arming review; and if the watcher row is still `reviewing`, the command still refuses by default, but can either cancel the reviewer and wait for it to exit (`--cancel-active-review`) or, when the operator has already verified the process is gone, force-reset the stale `reviewing` row (`--allow-active-review-reset`). Both paths append the same operator mutation ledger row and preserve the explicit operator re-review marker that lets the next watcher tick spend one intentional hard-review-ceiling bypass on the current head.
- `retrigger-review` looks up the PR's live head on GitHub unless `--exact-head-now --head-sha <sha>` supplies it. That lookup, including every retry and metering wait, is bounded by one absolute budget: 30 s on an idle host, lengthened by host load to at most 60 s. `--github-timeout-seconds <N>` replaces the budget for one call. The command prints `[github-read] start ...` on stderr when the read starts and `[github-read] retry ...` before each retry. When the budget runs out it exits `4` with `failed:head-lookup-timeout: <repo>#<pr> (...)`, naming what it was waiting for, and a `hint:` line: pass `--head-sha <sha>` to skip the lookup. Nothing is re-armed and no audit row is written, because the lookup runs before any mutation.
- `retrigger-remediation` requeues the latest terminal follow-up job and optionally bumps `remediationPlan.maxRounds`. It starts with a remediation worker responding to the last posted review; it does not reset `reviews.db` for another review first. If the watcher row is already `review_status='pending'`, reviewer dispatch is still deferred while the latest follow-up job is `pending` or `inProgress`, so the worker cannot race a fresh review verdict. It only accepts terminal jobs in `failed`, `completed` with `reReview.requested=true`, or `stopped:{max-rounds-reached,round-budget-exhausted,daemon-bounce-safety,review-settled,no-remediation-required,settled-clean,settled-clean-head-moved,no-progress,stale-review-head,revision-superseded,newer-review-pending,stale-heartbeat,hq-conflicted-base-unsupported,branch-unresolved,missing-builder-authorship,conflicting-builder-authorship,builder-cannot-remediate-own-pr,subject-refused}`. For `stopped:branch-unresolved`, inspect PR metadata and credentials before requeueing; requeue clears the exhausted lookup attempts and retries immediately. `stopped:review-settled` and `stopped:no-remediation-required` are accepted because the automatic loop stops on settled clean reviews, while an explicit operator flag means "run remediation anyway." The watcher's `stopped:settled-clean` and `stopped:settled-clean-head-moved` releases are accepted for the same reason. The requeue records that one-shot operator override on `remediationPlan.nextAction={type:'consume-pending-round', operatorOverride:true, requestedAt, requestedBy, operatorVisibility:'explicit'}`; the next `claimNextFollowUpJob` must honor it by skipping the settled-review early-stop once, then consume it by rewriting `nextAction` to `worker-spawn`. While the requeued job is `pending` or `inProgress`, the adversarial gate remains pending even if the stored review body is still Comment-only. It still refuses `stopped:operator-stop` and `stopped:rereview-blocked` so explicit operator halts and watcher refusals do not silently spawn another worker. If the worker fails or is stopped before leaving a durable `reReview.requested=true` reply, no fresh adversarial review is queued; apply `retrigger-review` separately when an operator wants a review without another worker pass. If a launch crash happens after claim but before spawn, let reconcile mark the in-progress job `failed` (or use the documented operator stop/reset path), then apply `retrigger-remediation` again; active jobs intentionally refuse duplicate retriggers. Its exit-code contract is also stable: `0=success`, `1=blocked`, `2=usage`, `3=reason input`, `4=runtime`.
- Automatic missing-job recovery is separate from the explicit operator retrigger. When the AMA closer's next action is `remediate` with no live remediation job, it can requeue a settled stop (`settled-clean`, `settled-clean-head-moved`, `no-remediation-required`, or `review-settled`) at most once per PR head, within the remaining round budget, if the stored review still owes remediation under merge authority's strict-mode predicate. The job records `remediationJobMissingRecovery: { headSha, recreatedAt, previousStopCode }`. The shared `requeueFollowUpJobForNextRound` helper also writes `remediationPlan.nextAction` with `type: 'consume-pending-round'`, `operatorOverride: true` and `operatorVisibility: 'explicit'`, as it does for operator retriggers; automatic recovery identifies its origin with `requestedBy: 'ama-closer:remediation-job-missing'`. Those shared fields do not indicate an explicit operator request. The strict-mode predicate already keeps this review eligible for remediation without needing the override.
- `diagnose-stuck-rereview --apply` is an automation watchdog, not an operator retrigger surface. It scans pending rows with aged `rereview_requested_at`, then preserves that original FIFO/latency timestamp and the existing `rereview_reason` marker byte-for-byte while writing a `stuck-rereview-watchdog` watcher wake for the affected repo/PR/head. It does not clear `review_attempts`, `last_attempted_at`, `failed_at`, `failure_message`, `reviewer_head_sha`, or retry counters, and rows carrying `failed_at` stay visible in read-only diagnostics while the apply path skips them for terminal-failure retry/finalization. Re-arms are tracked in `data/follow-up-jobs/stuck-rereview-watchdog.json` by `(repo, pr, head)`, use exponential backoff from the stuck threshold, record the original request time, prune entries whose last successful apply is older than seven days whenever the state file is rewritten, and stop after three attempts; cap exhaustion is reported as a skipped row rather than an apply failure so a capped row cannot consume the window forever. If the row eligibility check succeeds but writing the wake fails, the same state entry/backoff is still recorded so a persistent wake-file failure cannot bypass the cap. Its `--apply` exit-code contract is `0=apply pass completed (including skipped/capped/benign-race rows)` and `5=at least one non-benign apply failure`; the read-only contract (`0`/`4`) is unchanged, and rows carrying `failed_at` stay visible to read-only exit-4 alerting.
- The watchdog reads the locally cached `reviewed_prs.pr_state` as a candidate pre-filter only. It deliberately does not make the merged/closed call — that decision is owned by the watcher's claim guard, which derives it authoritative-live before spawning. A locally stale `open` row therefore costs at most the per-`(repo, pr, head)` cap in watcher wakes and never mutates the review row.
- The follow-up job buckets are listed once per `diagnose-stuck-rereview` invocation and indexed by the exact candidate `(repo, pr)` filename prefixes, not re-scanned per candidate row. `main()` is synchronous and runs inside the daemon tick, so the directory cost must stay independent of candidate count; the `completed` bucket grows monotonically.
- To disarm the daemon's `stuck-rereview-apply` tick step during an incident, set `ADVERSARIAL_STUCK_REREVIEW_APPLY_ENABLED=0` (also accepts `false`/`no`/`off`) in the follow-up daemon's environment and bounce the daemon. The tick then logs `stuck-rereview-apply skipped disarmed via ...` and takes no watchdog action; unset or empty keeps it armed, and the read-only `diagnose-stuck-rereview` diagnostic is unaffected either way.
- Both commands default their durable mutation ledger to `data/operator-mutations/` under the tool root, not `HQ_ROOT/dispatch/`, so they remain writable from the deployed LaunchAgent account.
- Both commands derive a default idempotency key from `(verb, repo, pr, reason)`. A previously successful key replays as a no-op success; a previously refused key is re-evaluated so operators can retry after state changes without minting a new key.

Fresh transient reviewer failures (`cascade`, PR-local `oauth-broken`, `provider-overloaded`, `reviewer-timeout`, `launchctl-bootstrap`, and `daemon-bounce`) settle directly to `review_status='pending-upstream'`, increment `infra_auto_recover_attempts` immediately, and wait for reviewer-lane/routing-tier recovery rather than first becoming `failed`. This is the documented path for those classes; they intentionally bypass the `failed` SQL compare-and-swap claim. Repeated `oauth-broken` failures across distinct PRs also open a model-scoped outage file under `data/reviewer-credential-outages/`; the watcher preflight holds further spawns for that model until the file's `nextProbeAt`, then records a fresh probe reservation and lets one normal reviewer attempt through as a recovery probe. The first two failed recovery probes record outage-transient evidence without charging `infra_auto_recover_attempts`; the third ends the model hold and resumes per-PR charging without resetting earlier attempts. Success clears the outage and re-arms only open, lease-free `pending` / `pending-upstream` rows parked with the outage-transient marker, including rows whose reviewer route changed; in-flight `reviewing` rows and terminal `failed` evidence are left unchanged.

For `review_status='failed'`, the watcher may auto-retry only when the row matches the bounded infrastructure-recovery classifier for legacy or explicitly terminal failed evidence. The row must be rediscovered as a current open PR in an active repo, watcher drain must be inactive, active follow-up/backoff/merge-agent handoff gates must allow the spawn, memory admission must pass, routing-tier readiness must be healthy, and the dedicated infrastructure SQL compare-and-swap must promote the row to `reviewing`. The prior `failed_at` and `failure_message` remain intact until that claim succeeds. Infrastructure-class failed rows (`cascade`, `provider-overloaded`, `reviewer-timeout`, `launchctl-bootstrap`, reviewer-spawn `oauth-broken` including untagged GitHub credential-rejection messages such as `gh: Bad credentials (HTTP 401)`, `quota-exhausted`, and `reviewer-command-failed` rows carrying the explicit tag or legacy `[unknown] Command failed` evidence) use that dedicated claim to atomically increment `infra_auto_recover_attempts` only if the row is still the same infrastructure class. The same dedicated claim also accepts lease-released `pending` rows that still carry the exact `failed_at` and `reviewer_head_sha` evidence the watcher just classified, so infra retries consume the infra budget instead of falling through to the generic pending claim. Once that counter reaches the cap, failed rows remain `failed` for operator inspection, while lease-released pending rows are finalized to `failed` without incrementing attempts so they stop polling as pending work while preserving the evidence. `quota-exhausted` is special: before any recovery claim, the watcher holds the row until `quota_reset_at_utc`, a parsed reset from `failure_message`, or the fixed fallback window has cleared, and that hold does not consume `infra_auto_recover_attempts`. Before retrying `reviewer-command-failed`, the watcher uses the persisted reviewer session/start evidence to query GitHub for a matching reviewer-bot review; an already-posted review is reconciled by marking the row `posted`, while missing evidence or a failed review probe leaves the row `failed` rather than risking a duplicate review. The counter resets after a successful posted review or an intentional re-review re-arm. `forbidden-fallback`, unknown/non-infrastructure failures, inactive repos, PRs missing from GitHub discovery, closed or merged PRs, and rows skipped during watcher drain are not silently reset.

For `review_status='failed-orphan'`, inspect the GitHub PR first if the bounded auto-reclaim pass does not clear it. Auto-reclaim may reset the row only after the stored reviewer lease expires, the infrastructure recovery cap has room, no late reviewer post is found, and the local process evidence proves the original reviewer is gone: the reviewer PGID no longer exists, or the PGID exists but its command line does not contain the stored `reviewer_session_uuid` and is therefore a recycled process group. If a late reviewer post is found during auto-reclaim, or if reviewer reattach finds a matching posted review on the current head while the matching reviewer PGID is still alive, the watcher sends `SIGKILL` to the confirmed matching process group before marking the row `posted`, so the same failed-orphan row does not burn GitHub API quota on every tick and cannot immediately become a duplicate-review spawn window. For the live-PGID posted-review case, the watcher performs the bounded cleanup recheck after the kill attempt and writes `data/reviewer-cleanup-findings/<session>.json` only if the confirmed matching process group remains alive, logging `reviewer_posted_process_group_cleanup_finding` as the cleanup signal and rechecking the finding on later ticks until the process exits or the PGID no longer matches the original reviewer session. Rows that already became sticky before this reconciliation existed can be backfilled with `npm run reconcile-posted-orphans -- --apply --limit <n>`; the command scans open `failed-orphan` rows, accepts matching reviewer-bot reviews on the stored head, uses `last_attempted_at` when the reviewer start timestamp is missing or corrupt, refuses rows where neither timestamp is parseable instead of omitting the lower time bound, links a previously unlinked reviewer pass artifact, and queues recovered follow-up work only for that newly linked artifact when no same-revision follow-up job already exists. If no orphaned reviewer post landed, run `npm run retrigger-review -- --repo <slug> --pr <n> --reason "<verified reason>"`; that is the supported manual clear path and lets the next watcher tick publish the next non-failure `agent-os/adversarial-gate` state. Do not hand-edit `data/reviews.db` or the local gate-record file to clear it. During reviewer reattach, transient GitHub head/review probe failures such as timeouts, rate limits, and 5xx responses leave the row in `reviewing` for the next watcher tick instead of creating a sticky `failed-orphan`; non-transient probe failures still fail closed because safe recovery cannot be proven. When null-PGID recovery has no historical reviewer start timestamp, the GitHub review lookup omits the lower time bound rather than using the current time, so operators should not assume a recovered review had to be newer than the watcher restart.

On watcher startup, reattachment awaits the watcher GitHub App token refresh
before checking current PR heads. The refresh registers the watcher's
`merge-agent` role so reads for another organization can request an installation
token scoped to the PR's repository.
The first refresh is not suppressed by a shell-seeded token: its schedule is
process-local and its default repository comes from watcher configuration.
If broker mode is enabled and startup still lacks service-token role provenance,
cross-organization claims remain `reviewing` with their attempts and leases
intact; same-organization reconciliation continues with the held token.
Returned refresh failures and unexpected exceptions do not abort startup.
The existing token-refresh retry cadence (60 seconds by default) and later
watcher ticks own recovery; startup does not add a broker retry loop. Periodic
reattachment also defers cross-organization probes throughout broker backoff.
Rows already confirmed merged remain eligible for periodic cleanup.
Once provenance exists, repository-scoped authorization refusals retain the
existing fail-closed recovery behavior.

### 4. Reconcile detached completion

Reconciliation is explicit and one-shot:

```bash
npm run follow-up:reconcile
```

What reconciliation inspects:

- only jobs in `data/follow-up-jobs/in-progress/`
- only jobs whose `remediationWorker.state` is `spawned`

Possible outcomes:

- worker PID still live: job stays `in_progress`
- worker PID gone, `remediation-reply.json` exists but is malformed / fails schema validation / does not match the job: job moves to `failed/` with code `invalid-remediation-reply` (this path is taken regardless of whether stdout is empty — the invalid reply is the load-bearing signal, not a missing narrative)
- worker PID gone, final message artifact missing or empty, AND no valid reply artifact: job moves to `failed/`
- worker PID gone, final message artifact present (non-empty stdout):
  - if a valid reply requested re-review and the `git cherry origin/<baseBranch> HEAD` audit is clean, job moves to `completed/`
  - if a valid reply requested re-review but the contamination audit finds patch-equivalent commits already merged on the base branch, job moves to `failed/` with code `branch-contamination`, records the suspect commits in the failed ledger entry, and still runs the normal reconcile-time PR comment delivery path
  - if no durable re-review request was recorded, job moves to `stopped/`
- worker PID gone, final message artifact missing or empty, BUT a valid reply artifact exists (e.g. a tool-only `claude-code` worker that pushed code + wrote `remediation-reply.json` but emitted no stdout narrative): the validated reply is the durable success signal — `reReview.requested` (per SPEC.md §5.1.2), NOT `outcome`, decides the terminal state. Routes to `completed/` if rereview was requested, otherwise to `stopped/` with code `no-progress`.

Reconciliation never starts another remediation round on its own.

### 5. Re-review trigger

If the worker wrote a valid reply JSON with `reReview.requested = true`, reconciliation tries to reset the matching watcher row in `data/reviews.db` back to `review_status = 'pending'`.

Before it does that reset, reconcile fetches `origin/<baseBranch>` and runs the same `git cherry origin/<baseBranch> HEAD` audit the prompt requires from the worker. A `-` marker means the PR branch still contains a patch-equivalent copy of a commit already on the base branch. If either the fetch or cherry step fails, reconcile now fails closed with a distinct `failed:branch-contamination-audit-error` record instead of assuming the branch is clean. In either case the round refuses to fabricate another review pass, because the next reviewer would otherwise run against an unproven or wrong branch state.

That is the shipped re-review trigger. The queue does not directly post another review.

If the reset succeeds:

- the follow-up job ends in `completed/`
- `job.reReview.requested = true`
- `job.reReview.triggered = true`
- `job.reReview.status = "pending"`

Then the next watcher poll can pick that PR up for another adversarial review pass.

### 6. Bounded stop conditions

The loop is intentionally capped and explicit. A job moves to `data/follow-up-jobs/stopped/` when one of these durable stop conditions applies:

- `operator-stop`
- `no-progress`
- `max-rounds-reached`
- `revision-superseded`
- `stale-heartbeat`
- `stale-review-head`
- `hq-conflicted-base-unsupported`
- `branch-unresolved`

`no-progress` means the latest remediation round finished without a durable re-review request. This is deliberate: the system stops instead of silently pretending forward progress exists.

`max-rounds-reached` means another round would exceed the stored `remediationPlan.maxRounds` cap.

`stale-heartbeat` means the stuck-claim sweep reclaimed an orphaned in-progress job after daemon-observed liveness went stale. The sweep evaluates valid `lastWorkerArtifactProgressAt`, `lastHeartbeatAt`, worker `spawnedAt`, and `claimedAt` timestamps and uses the newest observation as the liveness anchor; file mtime is only the legacy fallback when no valid timestamp field exists. After the stale retry budget is exhausted, the sweep posts the owed terminal comment while the job is still in `in-progress/` and moves the job to `stopped/` only after that delivery succeeds; delivery failures leave the in-progress claim recoverable for a later sweep. This is a transient recovery stop, not a terminal business state, so `stale-heartbeat` is operator-retriggerable through the normal `retrigger-remediation` label or CLI requeue path after inspection.

The sweep also checks session transcript progress. CPU activity grants only a short grace period, ending when the last durable progress is three times the stuck threshold old, and is trusted only when the PID's process group and start time match the recorded worker. Ordinary stale-heartbeat retries prepare a clean checkout. Only a `worker-killed-resume` retry preserves dirty workspace edits; if that workspace fails validation, including a detached or unreadable HEAD, preparation keeps the old directory as a sibling `resume-backup-*` and starts from a fresh checkout.

`revision-superseded` means a pending follow-up job was released before worker spawn because it was created for an older reviewed head SHA and the live PR already moved to a newer head. It is operator-retriggerable; label-triggered requeues write the label event's current head into `revisionRef`, and CLI requeues without head context clear `revisionRef` so the stale-head guard does not immediately stop the job again.

`stale-review-head` means the follow-up job was created for an older reviewed head SHA and the lifecycle lookup sees a newer PR head. Before spawn, this stops a stale job. For an active worker, current HEAD ancestry alone cannot prove external movement: a rebase or amend can replace a previously published tip. Reconciliation also checks HEAD reflog tips and their immutable ancestry, excluding remote-tracking reflogs. Own publication remains in custody before produced attestation visibility, including multiple pushes. History probes have a five-second budget and at most 128 reflog entries; ancestry across those tips uses one `git rev-list` traversal after the reflog read. Unreadable, malformed or over-budget history retains custody. A genuinely absent or unrelated head still permits cancellation. For HQ workers, a verified exact-head produced attestation bound to the same launch and worker class also retains custody; an unavailable attestation read cannot justify cancellation. Missing/invalid/foreign attestations confer no publication authority. These checks retain execution only; they grant neither completion nor review/merge authority.

HQ cancellation forwards the accepted dispatch descriptor's `hqParentSession` as `HQ_PARENT_SESSION` only when the monitor has no explicit parent session. Explicit `HQ_OPERATOR_PRINCIPAL` retains HQ's precedence. No actor is synthesized and no `--as-owner` override is supplied; HQ still enforces the launch owner's scope. Jobs without either an established submitting session or an authenticated monitor actor receive the ordinary HQ refusal.

HQ cancellation requires an `ok: true`, `cancelApplied: true` receipt without a pending cancel action; exit zero, empty/malformed output or a durable intent alone cannot certify termination. The shared HQ JSON parser accepts diagnostic text surrounding the receipt while preserving the original stdout as transport evidence. A refused, failed or still-pending cancellation retains the job in `in-progress/` with worker state `spawned`, the cancellation receipt and `remediationWorker.cancellationHold`. It reports active custody rather than a missing-reply failure and posts no terminal failure comment. Later ticks continue authoritative worker status/reply reconciliation; terminal workers do not receive lifecycle cancellation. The same rule applies when HQ cancellation fails at the runtime inspection cap. Inspect the existing launch through supported HQ read surfaces; do not requeue, start a successor, clear custody, edit job JSON or repeat publication to repair a receipt. Any live intervention requires separate authorization. `cancellationHold` records the latest unsuccessful attempt and may remain as history after ordinary terminal settlement.

`newer-review-pending` is a consume-time stop only when the review row is pending or reviewing a different head that matches the current PR head. Reconciliation does not apply it to a worker that has pushed its own remediation head. A review-state database read failure leaves a successfully resolved merged or closed PR lifecycle available to the normal stop gate.

`hq-conflicted-base-unsupported` (REMCONFLICT-01) means the live PR is CONFLICTING and the installed `hq dispatch` does not list `--allow-conflicted-base` in `hq dispatch --help`, or the help probe failed permanently (for example, a missing binary). Without that flag, worker provisioning rebases onto trunk and dies before the worker exists. No round is spent. Upgrade agent-os hq, then apply `retrigger-remediation`. On a current hq, a CONFLICTING PR's remediation dispatch carries the flag. The worker starts at the branch's original tip and resolves the conflict in-band, as its prompt says. The job's `conflictedBaseGate` records the mergeability read and whether the flag was passed.

Transient help-probe failures (including timeout, EIO and temporary process or
file-descriptor exhaustion) retain their original diagnostic and requeue the
same round on the shared `remediationPlan.transientRetries` budget with normal
exponential backoff. The pre-spawn retry preserves any one-shot operator override.
No unsupported answer is cached. Exhausting that budget fails the job with
`hq-conflicted-base-probe-retries-exhausted` instead of an unsupported stop.

An accepted `retrigger-remediation` label that has not started a worker within `ADVERSARIAL_RETRIGGER_OUTCOME_TIMEOUT_MS` (default 10 minutes) gets one PR comment titled "Remediation retrigger did not start a worker". The comment names the refusal code and the next step, and the operator-mutation audit gets a `retrigger-not-actioned` row.

`operator-merged-pr` means the PR was merged before remediation could complete. The lifecycle gate prefers a live `gh pr view` lookup over the SQLite mirror so it doesn't depend on the watcher's `syncPRLifecycle` poll cadence — when GitHub says merged, the gate stops cleanly even if `reviews.db.pr_state` is still stale. On a `gh` outage the gate falls back to the mirror so it degrades gracefully rather than disappearing. Fires from both the consume path (initial claim gate plus the late pre-spawn lifecycle recheck) and the reconcile path (gate after worker exit, before rereview reset). The terminal record carries the merged-at timestamp under `remediationPlan.stop.reason`, plus a `source=live|mirror` tag so operators can tell which path supplied the answer.

`operator-closed-pr` means the PR was closed unmerged before remediation could complete. Same gate as `operator-merged-pr` — `requestReviewRereview` already refuses `pr_state != 'open'` and a comment on a closed PR is noise — but the separate stop code lets operator reporting distinguish "we shipped this" from "we abandoned this".

---

## Operator control surface

### Inspect queue state

There is no dedicated list/status CLI yet. Inspect the queue directly:

```bash
find data/follow-up-jobs -maxdepth 2 -type f -name '*.json' | sort
```

For a specific job:

```bash
jq '.' data/follow-up-jobs/in-progress/<jobId>.json
```

The state directories are the queue:

- `pending/`: waiting for an operator to start a round
- `in-progress/`: claimed or spawned round
- `completed/`: worker finished and requested re-review; reconciliation recorded terminal success for that round
- `failed/`: launch or reconciliation failure
- `stopped/`: bounded-loop terminal stop
- `workspaces/`: legacy/local per-job repo checkout location. Production launches with `HQ_ROOT` set keep mutable worker clones under `HQ_ROOT/adversarial-review/follow-up-workspaces/` so remediators do not operate inside the live deploy checkout.
- `delivery-retry-index/`: pointer files for terminal jobs whose PR-comment delivery still owes a retry (`<jobId>.json` → `{ "jobPath": "..." }`). The retry tick reads only this directory; pointers are added on delivery failure and removed on success or terminal cap. Operators should not edit these by hand — to clear a stuck pointer, fix the underlying `commentDelivery.posted` state on the terminal record (or delete the record entirely if recovery is hopeless), and the next tick will prune the dangling pointer automatically.

### Start the next round

Only pending jobs can be consumed:

```bash
npm run follow-up:consume
```

If no work is pending, the command exits with a no-op message.

### Reconcile detached workers

Run:

```bash
npm run follow-up:reconcile
```

This is the normal way to convert spawned work into a durable terminal state.

### Request another bounded remediation round

`completed/`, `failed/`, and retriggerable `stopped/` jobs are accepted:

```bash
npm run follow-up:requeue -- data/follow-up-jobs/completed/<jobId>.json "Need one more bounded remediation pass"
npm run follow-up:requeue -- data/follow-up-jobs/stopped/<jobId>.json "Explicit operator pass after review-settled"
```

Requeue behavior:

- moves the existing record back to `pending/`
- preserves round history in `remediationPlan.rounds[]`
- clears transient terminal fields like `completion`, `failure`, and `remediationWorker`
- sets `remediationPlan.nextAction.type = "consume-pending-round"`

Guardrails:

- if the current round count already hit `maxRounds`, requeue stops the job with `max-rounds-reached`
- if the source job is `completed/` but `reReview.requested` is not `true`, requeue stops the job with `no-progress`
- if the source job is `stopped/`, only retriggerable stop codes are accepted:
  `max-rounds-reached`, `round-budget-exhausted`, `daemon-bounce-safety`,
  `review-settled`, `no-progress`, `revision-superseded`, `stale-review-head`,
  `stale-heartbeat`, `hq-conflicted-base-unsupported`, and `branch-unresolved`
- `stopped:review-settled` is accepted for an explicit operator pass over
  remaining non-blocking findings; `operator-stop`, `rereview-blocked`,
  `stale-drift`, `operator-merged-pr`, `operator-closed-pr`, and other
  non-retriggerable stopped jobs are refused
- this is why there is no hidden infinite loop

### Stop a job

Accepted source states:

- `pending`
- `in_progress`
- `completed`
- `failed`

Command:

```bash
npm run follow-up:stop -- data/follow-up-jobs/in-progress/<jobId>.json "Operator requested stop"
```

Stop behavior:

- moves the job to `stopped/`
- records `remediationPlan.stop.code = "operator-stop"`
- records `remediationPlan.stop.reason`
- records `remediationPlan.stop.stoppedBy`

---

## Daemon-bounce review recovery

Before replacing a same-head failed or pending daemon-bounce claim, the watcher
confirms the verified original process group has exited and reprobes GitHub for
a late review. Incomplete process evidence uses the persisted timeout or a
one-hour fallback hold; expiry permits a late-review probe and bounded recovery
without signaling an unverified group. Missing session/head/login evidence falls
back to the infrastructure claim. Nullable claim evidence is compared exactly
with NULL-safe equality, so a newer claim still defeats recovery. The queued replacement must still match the inspected session, start
time, failure timestamp, and head; a newer session makes the claim lose its CAS.

A late exact-head review is captured into that session's reviewer pass with its
body, verdict, and GitHub artifact ID. The watcher queues or deduplicates the
follow-up before committing the posted delivery transition. Missing pass
evidence or failed handoff leaves SQLite settlement retryable. A follow-up file
that survives a crash or rollback is deduplicated on retry; later artifact
capture does not need to recreate the handoff.

## Event-driven re-review wakes (RPL-04)

A remediation closeout or a CI state transition no longer waits for the next
scheduled watcher poll. It enqueues a durable re-review wake and nudges the
watcher to start a tick now.

### What a wake is and is not

A wake is a **scheduling request**, not an admission decision. It does not reset
a review row, claim one, or spawn a reviewer; the producer has already armed the
re-review via `requestReviewRereview` before enqueueing. Every existing gate —
CI admission, active-follow-up defer, cascade backoff, review-cycle caps,
terminal-PR guards — still runs unchanged. If the queue is empty, wrong, or
disabled, the ordinary poll still picks the PR up.

### How a producer fires one

Remediation closeout fires it automatically in `reconcileFollowUpJob` once the
re-review reset is accepted; the result lands on the job as `reReview.wake`.
A hammer, remediator, CI hook, or operator fires one the same way from the CLI:

```bash
npm run rereview-wake -- request \
  --repo laceyenterprises/agent-os --pr 6603 \
  --head-sha <head> --reason operator
```

Valid `--reason` values are `remediation-closeout`, `ci-transition`,
`follow-up-eligible`, and `operator`. Requests coalesce on
`(repo, PR, head SHA, reason)`, so re-running the command is safe and exits
zero — a coalesced duplicate prints `duplicate` and fires no second wake.

From a script that is not inside this checkout, call `bin/rereview-wake.mjs`
directly with `--root-dir <adversarial-review root>`.

### How an operator inspects the queue

```bash
npm run rereview-wake -- status                      # whole queue
npm run rereview-wake -- status --repo <owner/name>  # scoped to one repo
npm run rereview-wake -- status --json               # machine-readable
```

`status` reports backlog depth, the oldest request and its age, a per-reason
breakdown, and — the number to read first — a per-**hold**-reason breakdown.
A hold reason names what admission found that stopped it settling the request:

- `ci-blocked`: external CI is red on the parked head. This is expected and is
  the case the queue deliberately keeps pending rather than dropping.
- `awaiting-admission:<status>`: the row exists but is in some other
  non-admitting status; read `review_status` for that PR next.

Scoping with `--repo`/`--pr` filters the entries but deliberately leaves the
aggregate counts fleet-wide, so a scoped lookup never makes a large backlog look
small.

The latency report carries the same numbers alongside the rest of the pipeline:

```bash
npm run latency:report -- --since 24h
```

Look for the `rereview wake queue:` line and the
`rereview_wake -> row_claimed` stage. A growing `pending` with a rising
`oldest` is the fingerprint of stalled admission, not of a quiet queue.

### On disk

- `data/rereview-wakes/pending/` — outstanding requests
- `data/rereview-wakes/settled/` — terminal records, `.completed.json` or
  `.skipped.json`
- `review_latency_events` rows of type `rereview_wake` — one per state
  transition (`requested`, `claimed`, `completed`, `skipped`)

See `docs/data-model/rereview-wakes.md` for the record schema and the full
settle-reason table.

### Kill switch

`ADVERSARIAL_REREVIEW_WAKE=0` on the watcher and follow-up plists disables the
queue. Disabling degrades re-review latency to the poll cadence — the
pre-RPL-04 behaviour — and never stops the pipeline. The retired
`handoff.remediation_to_rereview` config key no longer gates this path; it is
kept in `config.yaml` only because three strict loaders in two repositories
validate that file and removing a key from one ahead of the others crash-loops
whichever daemon reads it first.

---

## Durable metadata operators should read

### In the follow-up job JSON

These fields are the primary audit trail:

- `status`
- `jobId`
- `repo`
- `prNumber`
- `reviewSummary`
- `reviewBody`
- `remediationPlan.currentRound`
- `remediationPlan.maxRounds`
- `remediationPlan.rounds[]`
- `remediationPlan.nextAction`
- `remediationPlan.stop`
- `remediationWorker`
- `remediationReply`
- `reReview`
- `completion`
- `failure`

Round-level records in `remediationPlan.rounds[]` are especially important. They preserve:

- when a round was claimed and spawned
- which worker metadata applied to that round
- completion, failure, or stop details for that round

### In the workspace

For a spawned or terminalized round, inspect:

```text
HQ_ROOT/adversarial-review/follow-up-workspaces/<jobId>/
HQ_ROOT/adversarial-review/follow-up-workspaces/<jobId>/.adversarial-follow-up/prompt.md
HQ_ROOT/adversarial-review/follow-up-workspaces/<jobId>/.adversarial-follow-up/codex-last-message.md
HQ_ROOT/adversarial-review/follow-up-workspaces/<jobId>/.adversarial-follow-up/codex-worker.log
${HQ_ROOT}/dispatch/remediation-replies/<storage-key>/remediation-reply.json
```

What each tells you:

- `prompt.md`: exact worker contract and trusted metadata passed to the worker
- `codex-last-message.md`: worker’s final narrative summary, used as the completion artifact
- `${HQ_ROOT}/dispatch/remediation-replies/<storage-key>/remediation-reply.json`: machine-readable outcome and re-review intent
- `codex-worker.log`: launch/runtime stderr/stdout trail

### In SQLite

The watcher delivery ledger lives in:

```text
data/reviews.db
```

This is where reconciliation resets a PR back to `review_status = 'pending'` when a valid reply requests re-review.

Useful inspection query:

```bash
sqlite3 data/reviews.db "select id, repo, pr_number, reviewer, pr_state, review_status, review_attempts, last_attempted_at, posted_at, failed_at, failure_message, rereview_requested_at, rereview_reason from reviewed_prs where repo='laceyenterprises/adversarial-review' and pr_number=212;"
```

Interpretation:

- `review_status = 'pending'` means the watcher can pick the PR up again
- `review_status = 'posted'` means the previous review is terminal unless requeued by reconciliation or manual DB recovery
- `review_status = 'malformed'` is terminal by design for malformed-title cases
- `review_status = 'argus-security-queued'` means a bot-authored (or otherwise unroutable) PR was routed to the Argus security queue (ASR-04). It is **not** terminal: the watcher revisits the row every tick so a new head re-enqueues, and the adversarial gate stays `pending` until Argus answers. In-flight Argus jobs with a missing or unparseable `enqueuedAt` are reported as `malformed` red checks instead of remaining pending forever. Inspect the job with `ls data/argus-security-jobs/*/` — the filename is `<repo>-pr-<n>-<headSha>.json`
- `review_status = 'unroutable-bot-author'` is the pre-ASR-04 terminal status for the same PRs, and the reason `#909`/`#910` sat unreviewed for 14 hours. It is only written now when `ADVERSARIAL_ARGUS_SECURITY_ROUTE` is off. An open row still carrying it self-heals on the next watcher tick; to recover every stranding immediately, run `npm run argus:backfill` (add `-- --dry-run` to preview)

---

## Terminal states and what they mean

### `completed`

Meaning:

- the detached remediation worker produced a non-empty final message artifact
- if a reply path was configured, the reply JSON validated
- the worker requested another adversarial review pass
- the rereview reset was accepted by the watcher delivery ledger

Important nuance:

- `completed` here means successful completion of the remediation round plus durable re-review request handling
- it does **not** mean the PR is merged or finished

### `failed`

Meaning:

- launch preparation failed, or
- worker output artifact was missing/empty/invalid, or
- rereview handling failed in a way the reconciler treats as failure

This is an operator investigation state, not an automatic retry signal.

### `stopped`

Meaning:

- the loop intentionally terminated without arming another review round

Common reasons:

- `operator-stop`
- `no-progress`
- `max-rounds-reached`

`stopped` is often healthy. It frequently means the worker did not make a durable rereview request, so the control plane refused to guess.

---

## Maintenance and debugging tips

### 1. Check the durable artifact before debugging control flow

The HQ directory name is the persisted reply storage key: `<launchRequestId>` when the job carries one, otherwise `<jobId>`.

If a rereview didn’t happen, set `storage_key` to that key and inspect the reply.

```bash
jq '.' "$HQ_ROOT/dispatch/remediation-replies/$storage_key/remediation-reply.json"
```

The most common root cause is simply that `reReview.requested` was absent or false.

During the one-week cutover window after moving reply storage, reconcile also falls back once to the legacy worktree path `.adversarial-follow-up/remediation-reply.json` for in-flight jobs that started before deploy, and logs a deprecation warning when that fallback fires.

### 2. Reconcile is not automatic

A worker can finish successfully and the queue can still appear stuck in `in-progress/` if nobody ran:

```bash
npm run follow-up:reconcile
```

This is normal and by design.

### 3. Don’t confuse `completed` with “PR done”

Queue success means the remediation round closed successfully.
It says nothing by itself about merge readiness.

### 4. Malformed-title rows are intentionally sticky

If a PR hit malformed-title guardrails, don’t assume retitling later will restore the happy path.
The safer recovery remains: create a fresh, correctly tagged PR.

### 5. Use the workspace as the forensic record

Before guessing, inspect:

- worker prompt
- final message artifact
- reply artifact
- worker log
- round history in the job JSON

Usually the answer is already there.

### 6. Max rounds is a safety rail, not a suggestion

Default max rounds are risk-class derived: new jobs get `low=1`, `medium=2`, `high=3`, and `critical=4` remediation rounds (was `low/medium=1`, `high/critical=3` before 2026-05-06, and 6 before 2026-05-02). The cap is enforced PR-wide: each new follow-up job is seeded with the PR's prior accumulated rounds, so the cap counts the *PR's* remediation cycles, not a single job's. Ordinary persisted caps no longer carry forward forever; the watcher only preserves a latest cap that is higher than the current risk-class tier.

When the loop hits that cap, behavior is governed by the `MERGE_AGENT_FINAL_PASS_ON_REQUEST_CHANGES` env var read by the **watcher** process (the merge-agent dispatch decision lives in the watcher, NOT the follow-up daemon — this changed 2026-05-16). The code default is ON; the env var serves as an explicit off-switch for OSS / forks that want the legacy halt behavior.

- **Default ON (this deployment + code default):** After the cap is consumed and the verdict is still `Request changes`, the watcher first checks the latest structured `## Blocking issues` section. If the review is legacy/malformed and lacks the structured blocking section, it parks with `skip-blocking-findings-unknown` because blocker state is not knowable. When blocker state is known-zero, the merge-agent is automatically dispatched with the `final-pass-on-budget-exhausted` trigger plus `MERGE_AGENT_BLOCKING_FINDING_COUNT=0`. On that zero-blocker path, the merge-agent's `comment_only_followups.py` sub-worker **applies every actionable in-scope reviewer finding inline** — trivial polish and substantive non-trivial work alike. Light-to-medium fixes are pushed, checked, and merged without another review. Only major in-PR refactors trigger a fresh adversarial review pass. When blocker state is known-nonzero, the watcher permits exactly one automatic blocker-remediation dispatch per PR/head progression with the distinct trigger `final-pass-blocker-remediation`, `MERGE_AGENT_BLOCKING_FINDING_COUNT=<n>`, and `MERGE_AGENT_BLOCKER_REMEDIATION_REQUIRED=1`; that mode is the machine-readable no-merge discriminator for downstream code and adapters. The merge-agent applies the blocking findings inline, pushes the remediated head, and requests a fresh adversarial review (`reReview.requested=true` / `awaiting-rereview`) instead of merging its own blocker fixes.

  If the posted review head is stale after the review cycle is already exhausted, the watcher may launch the HAM terminal-remediation lane against the current PR head instead of requesting a fresh review first. The dispatch context must preserve the posted review head as `reviewedSha` and pass the live head separately as `targetRemediationSha`. The AMA dispatch record under `data/follow-up-jobs/ama-closer-dispatches/` is keyed by its dispatch-record `headSha`; for current target-redrive records that is the live remediation target, while `reviewedSha` remains the stale reviewed-commit audit field. The exhausted-lane marker lives in `dispatchReason: "exhausted-final-hammer"`, not in any SHA field. A clean stale head is not re-hammered by default; it can resume HAM only when the watcher proves the live head is a closer/HAM-authored commit, which covers partial failures where HAM pushed a repair but exited before merging.

  With `handoff.final_to_hammer=true`, the watcher also attempts this exhausted
  HAM handoff inline in the same poll that posts the final `Request changes`
  rereview. That inline attempt is opportunistic only: if the posted-review
  handler or HAM dispatch path throws after the review row is already recorded,
  the watcher logs `inline-final-hammer-failed`, leaves the posted row intact,
  and relies on the normal posted-review recovery pass on a later poll to retry
  the same HAM route.

  After HAM terminal remediation has been accepted and the daemon merge succeeds, the merge signal, reviewer-pass token recording, the succeeded AMA audit, and the terminal AMA closer lease are the critical state updates. The same-head daemon merge handoff must append the succeeded audit and mark the AMA closer lease `terminal` with `terminalOutcome="succeeded"` before emitting `worker.git.merge_signal`; if the signal cannot be emitted, the terminal lease breadcrumb lets the daemon rediscover the merged state instead of ignoring a failed HAM run. Transient merge-commit lookups are retried with bounded backoff before this terminalization point. Hammer worker teardown is still attempted with bounded transient retries, but a teardown failure is logged and returned as non-fatal cleanup debt instead of aborting those post-merge audit writes. The handoff must pass the canonical live-gate shape into the merge predicate: current head, required checks, canonical `mergeable`, `mergeStateStatus`, `prState`, and an explicit `merged` boolean so recovery can distinguish an already-merged head from an open clean head.

  In the hammer merge path, an eligible exact-head terminal remediation can
  cover blockers from an older review already dismissed by the queued re-review
  watcher. Withdrawal cleanup requires the matching native-bot GitHub timeline
  event and rechecks the review and live head before proceeding without a
  dismissal write. See the [withdrawal revalidation contract](data-model/ham-finding-disputes.md#final-adjudication-hamfinal-01).

  For both merge-agent paths, the sub-worker only records two non-apply outcomes:
  - `suggestions_unable_to_apply` for findings that genuinely cannot fit in this PR (multi-PR scope, cross-module refactors, conflicts with PR intent). These do NOT block the merge directly. The merge-agent must file Linear tickets for each follow-up refactor and proceed with the merge when no blocker remains; follow-up tickets must not live only as prose in the PR comment.
  - `blockers_observed` for blocker-class findings the sub-worker cannot safely fix (data corruption, secret leakage, security regression, broken external contract). Non-empty blockers hard-refuse the merge with `fail_with_receipt 13 merge-rejected`. The receipt embeds only the blocker count and normalized kind list; detailed payloads stay in the workspace-local `.adversarial-follow-up/followups-reply.json` so a secret-leakage blocker summary cannot re-leak via operator-visible logs.

  If the fresh post-remediation review still reports blockers, the watcher parks the PR with `skip-blockers-present`, records `handoffRequired=true`, and applies `merge-agent-stuck` so the terminal operator handoff is visible in the normal stuck queue. Recover by fixing the blockers and getting a fresh structured review, by applying scoped `operator-approved` to accept the risk, or by applying scoped `merge-agent-requested` when you intentionally want the merge-agent escape hatch for that head.
  - A scoped `operator-approved` label still works as an explicit override and takes precedence. A *stale or unscoped* `operator-approved` label is a hard `skip-operator-approval-stale` regardless of the flag — the operator's signal that the PR needed manual attention is never overridden by the budget-exhausted final-pass path.
- **Explicit OFF (legacy / OSS deployments, `MERGE_AGENT_FINAL_PASS_ON_REQUEST_CHANGES=0` on the watcher LaunchAgent):** After the cap is consumed, the next adversarial review pass uses the lenient final-round verdict-categorization addendum, but the automated merge gate halts: if any finding remains (blocking or non-blocking), the verdict stays `Request changes` and the system posts a public PR comment saying human intervention is required. A current scoped `operator-approved` label is the explicit human override for that head, not an automated relaxation.

When the loop hits the cap, the first thing to check is which mode the watcher is in: `launchctl print gui/$(id -u <watcher-owner>)/ai.laceyenterprises.adversarial-watcher.<watcher-owner> | grep MERGE_AGENT_FINAL_PASS_ON_REQUEST_CHANGES` (NOT the follow-up daemon — that env was the pre-2026-05-16 contract and is no longer the control point). If unset or `=1` the flag is ON, inspect the merge-agent decision. `dispatch` with the `final-pass-on-budget-exhausted` trigger means blocker state was known-zero and the merge-agent may merge after bounded inline follow-up fixes. `dispatch` with `final-pass-blocker-remediation` means the single no-merge blocker pass is in flight and downstream code should also see `MERGE_AGENT_BLOCKER_REMEDIATION_REQUIRED=1`; a successful pass must push fixes and request a fresh adversarial review rather than merge. `skip-blockers-present` or `skip-blocking-findings-unknown` means the PR is intentionally parked; inspect `data/follow-up-jobs/merge-agent-skips/<repo>-pr-<n>-<headSha>.json` before assuming the watcher missed it. A `handoffRequired=true` skip also applies `merge-agent-stuck`, so the PR should surface in the operator stuck queue without log spelunking. If `suggestions_unable_to_apply` is non-empty, verify that corresponding Linear tickets were filed and that the merge-agent did not park the current PR merely because follow-up work exists. If `blockers_observed` fired, inspect `.adversarial-follow-up/followups-reply.json` on the merge-worker workspace (NOT the receipt) for the redacted payload and decide whether to add `do-not-merge` / `merge-agent-skip` or to split the blocker into its own PR.

Rollback to legacy halt behavior: edit the watcher LaunchAgent plist to set `MERGE_AGENT_FINAL_PASS_ON_REQUEST_CHANGES=0`, then `launchctl bootout gui/$(id -u <watcher-owner>)/ai.laceyenterprises.adversarial-watcher.<watcher-owner> && launchctl bootstrap gui/$(id -u <watcher-owner>) <plist-path>`. Universal hard-skip labels (`do-not-merge`, `merge-agent-skip`, `merge-agent-stuck`) work as per-PR emergency brakes either way.

### 7. Be careful with manual DB resets

Resetting `review_status='pending'` is powerful.
Use it for recovery, not to paper over malformed titles or to bypass queue semantics without understanding the consequences.

### 8. Cross-user auth/permission drift is a real failure mode

If workers or reviewers suddenly start failing after runtime/user changes, verify:

- CLI paths still exist
- Codex OAuth auth file is readable
- cross-user permissions still allow the active runtime to read required artifacts
- queue/workspace directories are writable by the runtime user

### 9. macOS TCC popups on reviewer or worker spawn

If "node would like to access X" / "claude would like to access X" popups start firing on subprocess spawn (typically on a fresh Mac, or after `brew upgrade node` / `brew upgrade --cask claude-code` shifts the underlying Cellar/Caskroom path), check **which** subprocess fired the popup before assuming it came from the follow-up loop:

- The watcher's first-pass reviewer subprocess (`src/watcher.mjs` → `src/reviewer.mjs::reviewWithClaude` / `reviewWithCodex`) execs the same protected binaries (`claude`, `codex`) and will pop TCC prompts on the same trigger conditions. A popup during a watcher tick is a reviewer-side popup, NOT a remediation-worker popup, even though the doc text and the binaries are the same.
- The follow-up daemon's remediation worker spawn (`src/follow-up-remediation.mjs::spawnCodexRemediationWorker` / `spawnClaudeCodeRemediationWorker`) is the other place the same binaries get exec'd. Daemon's own long-lived `node` process is approved once and stays approved — what re-prompts is each freshly-`exec`'d subprocess.

Both paths converge on the same TCC subjects, but their CLI resolution is **different** code (the reviewer hardcodes `CLAUDE_CLI` / `CODEX_CLI`; the worker uses `resolveCodexCliPath` / `resolveClaudeCodeCliPath` against the daemon's launch-time PATH). Resolve the exact paths each flow will use with `node scripts/print-tcc-targets.mjs`. Read `docs/MACOS-TCC.md` for the security tradeoff before granting Full Disk Access on a non-isolated host — both spawn flows already exec with bypass-style approvals on untrusted PR content, so FDA expands the trust boundary.

### 10. Manually editing a queued job file — do it AS THE DAEMON OWNER, never as another user

When you hand-edit a job under `data/follow-up-jobs/{pending,in-progress}/` to rescue a stranded item (e.g. clearing a stale `remediationPlan.retryAfter` quota hold so a requeued job re-dispatches), **keep the file owned by and readable by the follow-up daemon user**. Check the owner, group and mode on a neighboring job before editing.

An atomic write performed as another user can change ownership. Python's `tempfile.mkstemp()` creates a `0600` file owned by the editing user. When `os.replace()` renames it over the job, the daemon loses read access.

Blast radius is the **entire queue**, not just the edited job: `consumeFollowUpJobsUntilCapacity` reads pending jobs in a single pass, and one unreadable file makes the whole `consume` step **throw and abort every tick** (`consume: threw: EACCES: permission denied, open '.../pending/<job>.json'` in `~/Library/Logs/adversarial-follow-up.log`). No remediation worker spawns for *any* PR until the bad file is fixed. On 2026-06-22 a single such file stalled the queue for ~45 min — see `docs/POSTMORTEM-followup-consume-eaccess-self-inflicted-stall-2026-06-22.md`.

For manual rescue, set `DAEMON_USER` and `DAEMON_GROUP` from a neighboring job
file before editing.

1. Set `DAEMON_USER` to the deployed daemon user and edit under that account using `sudo -A -H -u "$DAEMON_USER"`. The `-H` matters for any subcommand that reads `$HOME`.
2. Run `ls -la data/follow-up-jobs/pending/` and verify that the rescued file's owner, group and mode match its neighbors.
3. Confirm the daemon recovered: the next `consume:` line in `~/Library/Logs/adversarial-follow-up.log` should read `consume: ok` (not `consume: threw: EACCES`).

If ownership changed, set `DAEMON_GROUP` from a neighboring file and restore it with `sudo -A chown "$DAEMON_USER:$DAEMON_GROUP" <file>`. Restore the neighboring mode with `sudo -A chmod`. The daemon recovers on the next tick.

> Hardening gap (owed): `consume` should quarantine-and-skip an individual unreadable/corrupt job instead of throwing and aborting the whole pass, so one bad file degrades to a single dropped job rather than a full-queue stall. Tracked as a follow-up fix.

---

## Common operator playbooks

### A. “A remediation worker finished. Why didn’t we get another review?”

1. run `npm run follow-up:reconcile`
2. inspect `${HQ_ROOT}/dispatch/remediation-replies/<storage-key>/remediation-reply.json`
3. verify `reReview.requested = true`
4. inspect `data/reviews.db` row for the PR
5. confirm the PR is still `pr_state='open'`

### B. “The queue says completed, but nothing has happened yet.”

Likely meaning:

- the remediation round successfully requested rereview
- the DB row was reset to `pending`
- the watcher has not polled / processed the PR again yet

Check watcher logs and `reviews.db`.

### C. “I want one more bounded remediation round.”

Use:

```bash
npm run follow-up:requeue -- data/follow-up-jobs/completed/<jobId>.json "Need one more bounded remediation pass"
```

Then consume it explicitly.

### D. “I want this to stop right now.”

Use:

```bash
npm run follow-up:stop -- data/follow-up-jobs/in-progress/<jobId>.json "Operator requested stop"
```

### E. “Something feels inconsistent.”

Inspect in this order:

1. queue JSON file
2. workspace artifacts
3. SQLite review row
4. watcher logs
5. worker log

---

## Canonical files to read before code changes

- `src/follow-up-jobs.mjs`
- `src/follow-up-remediation.mjs`
- `src/follow-up-reconcile.mjs`
- `src/follow-up-requeue.mjs`
- `src/follow-up-stop.mjs`
- `src/review-state.mjs`
- `src/watcher.mjs`

---

## Bottom line

`reviewer.first_output_timeout_ms` (legacy env alias `ADVERSARIAL_REVIEWER_FIRST_OUTPUT_TIMEOUT_MS`) defaults to 0. The streamed Claude harness passes `firstOutputTimeout: 0`, uses partial stream messages for its inner idle watchdog, and retries once if that watchdog expires before any stream event. The cli-direct wrapper has no output watchdog because posting, throttling, and OAuth fallback may be silent. `reviewer.timeout_ms` applies to legacy non-streamed reviewers; Claude and Codex use the scaled `reviewer.ceiling_*_seconds` budget. Reviewer-model health is computed only from the configured recent activity window; a configured model with zero posts is explicitly reported as `idleForWindow` instead of inheriting healthy-looking lifetime totals.

The system is intentionally conservative.

- review posting is owned by the watcher path
- remediation is owned by the follow-up queue path
- rereview is armed only by durable JSON metadata
- explicit operator actions keep the loop bounded and debuggable

That conservatism is the feature. It keeps the service from silently spinning or fabricating progress.
## Pending clean review fast path

The pre-capacity drain stops a pending job only when its review is strictly
settled clean: both blocking and non-blocking issue sections are empty. This
check stays strict even if the host's non-blocking remediation setting is
relaxed, so a Comment-only review with actionable findings still gets a
worker. The drain skips any PR reserved by an in-progress remediation worker
or AMA closer, and stops making transitions when daemon shutdown begins. The
gate also remains pending while any same-PR remediation job is in progress.

Both the drain and claim-time early stop now write `no-remediation-required`.
`review-settled` remains a readable historical stop code for retrigger,
latency, and hammer-wake recovery.

Added-identity staging treats transient tar spawn errors and archive timeouts as bounded extract retries. A failed scratch cleanup prevents another extract attempt and parks the identity in recoverable draining state; later readiness passes retry that review ID cleanup and only restore leasing after cleanup and survivor checks succeed. Helper failures retain bounded nonempty diagnostic lines.


Single-review crash recovery first uses the decision persisted before review
execution and posting in `reviewer_passes.metadata_json.singleReview`, then the keyed
review-mode latency event for older passes. A telemetry outage therefore does
not restore remediation rounds to a single review. Required recovery writes
retry transient SQLite locks and fail closed before a GitHub post if storage
remains unavailable. A nonbinary diff entry without a hunk refuses single
review; the oversized Files API fallback cannot count omitted patches as zero.

The Node config mirror accepts `worker_pool.quota.fallback_reroute_horizon_seconds`
(default 21600, nonnegative integer), owned by the Agent OS admission quota gate.
This allows the shared checked-in configuration to declare the horizon without
a strict-schema watcher startup failure. See Agent OS PR #7346.

## Missing branches and unpublished commits (REMEDBRANCH-01)

A pending job with `branchResolution.reason = branch-unresolved` waits for its
60-second branch retry; no remediation worker or round is charged. After three
failed lookups including creation, it stops with `branch-unresolved` and no more
automatic PR reads. Inspect the PR metadata/credentials, then explicitly requeue
the job to reset the attempt count and retry immediately. Legacy holds without
an attempt count receive two more attempts. Both reviewer runtimes preserve the
head branch and builder tag through pass recovery.
Settled clean reviews skip branch resolution and settle without a worker or
round charge, including legacy jobs with a future branch retry. Their gate
reports `review-settled`; an operator retrigger still requires a branch.

A stopped `committed-unpublished` job has publication debt. Its `unpublishedWork`
record and PR comment identify the job and local commit; the workspace survives
the terminal TTL. Inspect the retained work and publish through
`bin/remediation-publish.mjs` with its original previous head, base, PR identity
and exact remote lease. For an alternate owner, include the recorded reviewer
identity and worker class as described in the
[alternate-owner recovery contract](#alternate-owner-follow-up-git).
Missing branch metadata is resolved from the live PR;
never substitute an empty branch or bypass the publisher's diff/lease checks.
The gate reports failed publication without an operator-decision-required notice.
Once the live head exactly matches the retained commit, it reports pending review
instead (`remediation-published-awaiting-review`, or `stale-review-head` when the
prior reviewed head is known); publication alone cannot satisfy the review gate.
An inspected workspace HEAD overrides reply hashes: when it still equals the
job's `revisionRef`, external SHAs in worker commentary cannot create publication
debt. Reported commit evidence remains a fallback for unavailable HQ workspaces.
For HQ jobs, run `hq dispatch status <dispatchId> --json --root <hqRoot>`
in the recorded owner's scope. Reconciliation matches the recorded launch and
ticket to the status and uses the repository checkout selected by HQ beneath
its worker slot. The stored workspace path can refer to the slot itself.
Round-only worker descriptors accept numeric or string round numbers.
The workspace resolver treats a null or omitted environment as `process.env`;
ended-round publication still requires an explicitly supplied worker environment.
Conflicting or missing associations, including a slot with multiple checkouts
and no selection, leave publication unproven. Do not pick a directory by name,
copy a manifest, or edit a job to repair the association.

For an HQ publication, the selected checkout must identify the job repository
as its origin. The live PR and its destination ref must identify the same
repository, branch, and full commit. The proof rechecks the live PR after Git
inspection and requires every retained worker patch. A publisher error after
the branch update can coexist with proven Git publication. Source-policy
acceptance still requires its own signed attestation, and final completion
still evaluates the validated reply and any unresolved findings or blockers.
A closed, malformed or mismatched destination reports
`live-publication-target-unavailable`; a valid destination at a different
previously observed head reports `live-publication-target-changed`.

Publisher branch hydration uses the caller's environment, including scoped
GitHub credentials, for the PR metadata read as well as Git commands.
The native publisher runs each command in a dedicated process group. A live
supervisor owns the group ID through teardown. A deadline, cancellation or
output overflow sends SIGTERM and preserves SIGKILL escalation through the
original grace period, even if the command exits and a hook closes its output
pipes. An ordinary command exit immediately sweeps remaining members. The
publisher CLI forwards SIGINT and SIGTERM to the active publication command. The managed
pre-push hook runs the strict measured fast tier with a 45-second budget
even in an HQ scratch checkout. The push deadline reserves those 45 seconds
in addition to the load-aware 120-second transport allowance. The mirror owns
the separately isolated validation commands and their shorter deadlines.
A failed fast check refuses the push. Required hosted CI still gates merge.
A successful push command must be followed by an exact live ref read of the
candidate. Transient destination read failures allow two retries within the
original load-aware read budget, using the same destination and read authority.
Authentication and access refusals stop the destination read immediately and
retain a distinct diagnostic. An interrupted push or a destination read that
cannot confirm the candidate leaves publication unproven. Check the live
destination before any recovery push, since the remote may have accepted the
update before the publisher lost the result.

CI-admission publication recovery supplies its already observed live head to
the structural replay proof. HQ recovery requires the retained commit to
resolve unambiguously to the full checkout tip. A failed or conflicting terminal write
keeps the source record and its publication evidence. Concurrent
admission that finds the same job reclassified in place as `max-rounds-reached`
reports budget exhaustion at that proven head and retains operator escalation.

<a id="exact-operator-absence-evidence-pr-1556"></a>
<a id="exact-operator-absence-evidence-lac-2120"></a>

## Exact operator absence evidence

See [the recovery contract](dispatch-absence-recovery.md) for the exact expiring producer
entitlement, selector-bound proof and native audited settlement composition.
Ordinary filtered emptiness and partial/unreadable scope stay held. Durable
query evidence retains both absence proofs; current receipt, submitter,
record/lease fences and once-only refund rules remain unchanged.

## Successful branch rewrite receipts (HOLDERPROOF-01)

Remediation publication, auth-recovery Git publication and the finalization
queue record successful leased history rewrites in the Agent OS HQ dispatch
store. This also covers plain-Git fallback and service workspaces without a
managed worker manifest. Ordinary fast forwards, failed pushes and observations
without native publication proof never confer rewrite authority. Auth recovery
records a native proven update before the fallible live-head verification.
Its retained `pendingNativePublication.rewriteEvidence` saves the receipt path,
storage error or empty fast-forward result so later verification retries do not
write duplicate receipts. Legacy proofs acquire that field once on reconciliation.
The repository identity follows the actual push target: origin's push URL for
ordinary auth recovery and remediation, the explicit HTTPS destination for scoped
workflow recovery, and the queue's head repository.

The compatible `worker.branch_rewritten` record lives at
`dispatch/branch-rewrites/<percent-encoded-repository>/<percent-encoded-branch>/<uuid>.json`.
It names `repo` (`github.com/owner/repo`), `branch`, exact leased `oldHead`, pushed
`newHead`, service `actor`, nullable `launchRequestId`, and UTC `recordedAt`.
Files use 0660, directories request 2770 and inherit the dispatch group; writers
repair only their own modes. The file is fsynced, atomically renamed and its
directory syncing is attempted on a best-effort basis. A directory open or flush
failure does not mask the committed receipt; file-write, file-sync and rename
failures still return recovery errors. Ancestry inspection and receipt repository
resolution run after successful publication, so their failures also preserve the
published outcome. Filesystem ownership is audit evidence, not authentication.

A receipt storage failure returns and logs `rewriteReceiptError` with exact tips
and `repo` (null if resolution failed; independently establish the push target)
while preserving successful publication. Repair storage and use the Agent OS
`cwp_dispatch.branch_rewrite.record_rewrite` writer with those verified tips;
never repeat the push just to recreate a receipt. Receipts have no automatic
expiry; owner cleanup requires a closed branch, no dependent retained holder,
and elapsed dispatch evidence retention. Agent OS can independently consult
GitHub force-push history when no matching receipt exists, and bundles holder-only
history before release. Unknown or ambiguous evidence keeps custody.

This changes no lifecycle states, merge authority, configuration keys or smoke
commands. After normal deployment and separately authorized service reload,
observe naturally occurring receipts read-only. Offline synthetic tests authorize
no live push, PR rescue, worker-slot change or service action.


## Dead dispatch submitters (CLOSERDISPATCHDEAD-01)

Pending-owner offline fixtures must supply both PID liveness and raw process
start evidence consistent with their clock. Keep PID-reuse rejection and
unreadable-evidence custody in the regression cases.

Scoped project/repository selectors use the existing paired grant and require
canonical absence before retiring dead submissions. Asynchronous lease
abandonment reconciles the intent in the same pass. SIGTERM/SIGINT synchronously
mark background submissions `dispatch-interrupted` before exit; these retain
leases and artifacts until receipt adoption or conclusive no-launch proof.
Live owners and once-only launch/refund fences remain authoritative. See the
[recovery contract](dispatch-absence-recovery.md) for fields, deployment order and offline evidence.
Existing smoke promises remain; no live operation is part of validation.


REMGEMINI-01 loader parity: `roles.remediator_fallback` accepts both the `gemini` route and concrete `remediator-gemini` class. Deploy this companion with Agent OS #10087 before using the concrete spelling. Defaults and dispatch/provider selection remain unchanged.


## Findings-batch publication custody (FINDINGSBATCHCUSTODY-01)

This procedure qualifies one already-owned batch. It grants no backfill, restart,
redispatch or store-edit authority. Keep source, deployed build and runtime
receipts separate: a merged fix is not evidence that the watcher runs it, and an
offline fixture is not evidence that historical findings are resolved.

1. The runtime owner selects one batch from the read-only `pipeline-health`
   `nonBlockingBacklog.batchErrors` report and records batch ID, repository,
   area, finding/note IDs, original preparation LRQ and error in the incident record.
   Record the deployed source SHA and loaded process/build identity through the
   normal deployment owner. Do not restart the service for this investigation.
2. Preserve a read-only evidence copy and hashes of that batch's original
   manifest/prompt, `outcomes.json`, `publish-intent.json`, publisher prompt and
   existing launch/PR receipts. Retain the `publish.lock` inode and original
   batch/key/branch ownership. Confirm no preparation/publisher or recovery
   owner is live before any separately authorized owner repair.
3. Read `hq dispatch status <preparation-LRQ> --json` and the public keyed launch
   ledger for `findings-batch-<batchId>`, including terminal rows. Require the
   exact LRQ, target repository, ticket and key. Absolute status repository and
   workspace paths are display metadata, not repository authority. Never infer a
   repository from a basename or populate a public receipt with a private field.
   The public launch projection omits worktree paths; remote tested-head/marked-PR
   checks below independently bind publication to the intended repository.
4. Require successful/publication-blocked terminal preparation and complete,
   valid manifest coverage. The dispatch `branch_pushed` milestone is not push
   authority: decision-only launches may retain its default `not_started`.
   Read PRs on the original branch across all states before
   the remote ref. A single same-repository PR with the exact batch marker
   prevents duplicate publication. The collector can settle once `outcomes.json`
   records the PR number and GitHub confirms it in the batch repository. Without
   an existing PR, require the remote head equal to the tested pushed `headSha`.
   A closed unmerged PR remains unresolved. Preserve every finding and advisory
   decision. Publication only updates PR number/head through an atomic rename.
5. After the fix is deployed normally, let the existing hourly collector process
   eligible artifacts. Do not invoke the whole-queue `resolutionOnly` API as a
   single-batch command: it scans every unresolved batch. An existing publisher
   receipt fences another publisher even if failed. PUBLISHINTENTSTRAND-01 permits
   one collector-owned resubmission only when no publisher row exists, all keyed
   rows are terminal, and the intent's submission timeout plus grace has elapsed.
   The default grace is 10 minutes, configured by the positive millisecond env
   `ADVERSARIAL_FINDINGS_BATCH_PUBLISH_RECEIPT_GRACE_MS`. Legacy intents use mtime
   and the current dispatch timeout. The atomic replacement records the previous
   submission and spends the sole retry before dispatch. Do not reset the intent:
   a second absence follows the existing stale release. Live or unreadable keyed
   custody stays fenced. For missing evidence, failed publisher or other ambiguous intent,
   the exact next action is for the dispatch/review runtime owner to reconcile
   that existing LRQ/intent from authoritative acceptance and PR evidence and
   propose a separately reviewed, batch-scoped repair. Retain custody meanwhile
   unless the collector independently establishes the bounded release conditions
   in the [batch data model](data-model/review-findings.md#releasing-batches-whose-launch-ended-findingsrequeue-01).
   Errored never-launched batches age from their claim day; failed dispatches
   stop after three returned invalid receipts; transport failures retain the key
   without spending that cap. After timeout an empty keyed receipt additionally
   requires terminal/absent evidence for the recorded launch and retries.
   Unreadable or unproven absence holds and reports `needs-operator`; inspect
   the public read authorization/availability without clearing receipt fences.
6. Record the next organic collection receipt: unchanged unresolved/error state
   or the sole marked PR with current-head pipeline attachment/merge evidence.
   Report health counts and age as observed; never infer the backlog cleared.
   Retain the per-pass `summary` line (open findings, stuck reasons/counts/oldest
   ages) and any `needs-operator` probe reason. A release must have its audit
   rows and corresponding requeued/exhausted counts.

Qualify the two artifact failures separately:

| Error | What is proven | Required owner action |
| --- | --- | --- |
| `invalid-dropped-reason` | A dropped row does not satisfy the current code/justification syntax. It does not prove staleness or noise. | Preserve the original bytes and identify each rejected row. The findings owner must re-check the cited current-main code/behavior, record new evidence and decide whether a valid drop is justified. A merged-fix reason requires an independently read merged PR; an out-of-scope reason requires the actual follow-up ticket. |
| `invalid-finding-outcome` | An ID is duplicate/foreign, the outcome is outside `applied`/`dropped`, or its reason is absent/blank. It does not prove application. | Reconcile every finding ID against the immutable manifest and original worker evidence. The findings owner must adjudicate ambiguous/missing decisions; applied claims need the tested pushed head and marked PR/pipeline evidence. Never translate `resolved`, add IDs, or manufacture a reason from the error. |

No safe automatic conversion of either historical error family is established.
A new owner-adjudicated outcome artifact, if needed, requires separate explicit
runtime authorization, an audit preserving the original artifact/hash and fresh
per-item evidence, complete finding/advisory coverage and atomic group-readable
publication. This ticket does not perform or authorize that live rewrite. If no
supported owner repair surface exists, keep the batch unresolved and request a
reviewed batch-scoped recovery change. Do not delete/rename the original artifact,
clear DB ownership/error fields, release locks/intents, mass redispatch, or run the
one-shot whole-backlog drain as a recovery shortcut.


## Positive conflict before CI (CONFLICTBEFORECI-01)

A published `CONFLICTING`/`DIRTY` head enters bounded native repair before
waiting for absent PR checks. Initial verify-head and the pre-predicate CI wait
share the existing fenced rebase path; exit 21 releases the lane and directs
Appendix D. Reacquisition repeats cancellation, hold and immutable-head checks.
UNKNOWN alone observes. CLEAN and non-strict MERGEABLE BEHIND heads retain
their source SHA and checks across unrelated main movement.
Repair preserves reviewed source and current-main semantics, stops on publication
failure, and requires new-head checks and normal merge authority. Existing native
owners retain custody. See [the governing state contract](STATE-MACHINE.md#conflictbeforeci-01--positive-conflict-precedes-absent-ci)
for the repair and activation boundary.
