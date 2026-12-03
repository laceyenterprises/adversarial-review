Remediation closer priority hints terminate without dispatch for unmanaged
repositories or missing PRs. Malformed JSON moves unchanged to the queue's
`dead-letter/` directory and remains excluded after restart. Filesystem and
decision errors retain the existing retry path; review-row and closer lifecycle
states, merge gates and smoke commands are unchanged.

FINDINGSSTUCK-01 remediation retains never-launched batches across subprocess
transport, timeout and admission failures, irrespective of claim age. Each retry
uses the same batch/key without charging a finding attempt. Legacy ambiguous
errors reset the dispatch counter too. Only returned invalid dispatch receipts
spend the three-response cap; ordinary ledger custody still fences release.
Existing lifecycle values and deployed smoke commands remain unchanged.

REMBUILDERTAG-01 remediation normalizes legacy tags before routing and defers
unavailable PR/transient opener evidence through the existing pre-spawn pending
requeue with a 60-second retry and claim-round refund. Settled missing/conflicting
evidence and recovered own-family routes retain owned stopped/retrigger outcomes.
Lifecycle values and deployed smoke commands remain unchanged. Authorship preparation
now lives in its recovery helper; the consumer source projection was reviewed
and refreshed after this behavior-preserving extraction.
PRERECEIPTADOPT-01 remediation preserves existing closer states and transitions.
Lease observation shares host/PID/start-time liveness for closer and merge-lane holders. Same-host death triggers fenced pre-receipt exact-key reconciliation or merge-lane stale reclaim when observed; unknown local identity retains custody. Closer observation reads bounded batches (50 records from a 250-entry lexical page by default), resuming its own persisted cursor independently of age pruning across ticks and restarts. Directory-name enumeration remains complete. Merge-lane inspection is read-only; acquisition and reaper observation own fenced reclaim. Confirmed-merged terminal controllers settle lane/closer leases and the closing audit before scratch cleanup, without another PR-bound dispatch or decision (LEASEORPHAN-01). Ordinary success preserves worker audit provenance; only parked-controller merge discovery records confirmed-merged-closeout. Lifecycle values and merge gates are unchanged.

Terminal recovery reads the HQ audit root before finalizing shared lease outcomes;
exact-ticket receipts retain pinned and legacy missing-class compatibility.
Settled recovered records consume no fleet capacity. Operator adoption with
pending settlement records a completed adoption audit with persisted state,
while ordinary lease reconciliation retains ownership. Reviewed and refreshed
the affected source projections; existing smoke promises remain unchanged.

HAMMERNOPROGRESS-01 retains existing lifecycle and charge edges. Seven bounded
first-write receipt kinds earn finite load-aware outcome slices (nominal 3600
active seconds); an unsuperseded final terminal stop receives a load-aware
nominal 60-second grace and retains its reason as `closer-terminal:<reason>`.
Wall/token ceilings are unchanged. Process census deadlines scale with load;
unavailable ownership observation remains a refusal, separately classified from
owner loss on merge-lease release only. Commit credit requires ancestry above
the dispatch target (legacy fallback: reviewed SHA); validation receipts are
advisory completed-command signals, not proof tests ran. SRE owns the
twelve-hour post-deploy natural-traffic receipt.

HAMPROGRESS-01 adds run-bound closer phase receipts for the supervisor's outcome,
wall-clock and total-token limits. Existing terminal/drain and AMA replacement
edges retain lifetime charges. Merge safety and existing smoke promises are
unchanged. For the seven-kind expansion, deploy the supervisor consumer before
or together with the producer/schema; older-consumer tolerance is unverified.
Passive SRE acceptance observes natural named stops and bounded replacement.
See [the closure runbook](RUNBOOK-ama-closure.md).

# Adversarial Review State Machine Notes

Worker completion receipts leave `pending` for `refused` when a matching
cycle-cap hammer handoff or terminal closer-head, same-head budget or
fleet-self-repair restoration takes custody without reviewer dispatch.
Restoration and settlement share the row transaction; the asynchronous cap
route rechecks its original row snapshot before settlement. A newer priority
request or changed row retains its receipt. Capped review admission preserves
`ci-blocked` rows for CIBLOCKHAM's live failed-check evidence path. Existing
receipt states, waiting notices and deployed smoke commands are unchanged.

REMEDIATIONOWNER-01 retains the existing follow-up lifecycle: observed live or
unreadable HQ PR ownership defers before claim, without charging a round.
Exhausting the 25-lookup budget saves a filename cursor and the next claim
rotates the pending scan after it, wrapping without reusing previous lookup
answers. This scheduling hint survives restart and is not ownership proof.
The spawn path re-asks HQ just before the worker starts; a live or unreadable
owner returns the claimed job to pending through the existing budget-neutral
pre-spawn requeue (`in_progress → pending`), keeping an operator override.
An HQ launch admitted after that read is HQ's admission to refuse.
Existing lifecycle graph and automated smoke promises are unchanged.

Completed observations of pending in-place repair reservations before watcher
admission are spaced by at least thirty seconds. Complete terminal launch/retry evidence at base retires custody under the ledger
flock. At a moved head, the same terminal evidence plus a successful missing or
foreign publication read retires with `foreign-head-after-terminal`, preserving
spend and leaving the head unbound. Closure and sweep may also retire a base
or already-attested publication epoch with `owner-expired`. The expiry clock
starts at the later of the action deadline, when valid, and 30 minutes after
reservation. After ten minutes of grace, closure and sweep confirm the exact
launch and retry family has stopped and compare the pending epoch under the
ledger flock. For a launch still recorded as running, a complete, nonempty set
of terminal worker runs is required. Each run must lack a recorded PID or have
a confirmed dead PID.
Verified publication head/launch evidence
persists across skipped admission ticks. Live, absent dispatch and unreadable
evidence retain custody. An old CWP conflict reservation without a project can
record `absent` from an exact key and repository lookup after ten minutes.
The producer grant owns the native submission-lock check; AR validates the
grant/selector without a separate lock attestation and checks local closer
custody under the intent lock. An explicit selector refusal or unproven absence
scope permits one key-only fallback to prove positive ownership, never absence.
Transport failures retain custody without a key-only fallback.
Two consecutive canonical absence proofs after ten minutes mark the reservation
`absent-unfenced`, project operator custody in
next-action/TTM and send a deduplicated SEV1 page. For an unscoped CWP conflict
reservation, a later unknown observation marks the owner `unknown` and clears
the consecutive absence count. Intent try-lock contention alone skips the
observation write and preserves the current state, count and observation time;
the next pass retries. Retirement removes
repair custody from canonical next-action and TTM projections, restoring the
existing ownerless clock and SEV1 path. Reviewer harness refunds are limited
to three per PR across heads; later failures keep ordinary infra charges and
cap alerts. Ledger faults defer only one PR. Existing lifecycle values, merge
predicates and automated smoke commands are unchanged.

Rescue projects the same operator action even when a review row is pending.
An operator can retire an orphaned CWP reservation with fresh ledger absence
and the committed owner/epoch enqueue fence when original boot evidence is
unavailable. The retirement receipt preserves the reservation and spend
history and releases ordinary review admission.

After automatic remediation exhausts its round budget, a detected operator PR
update can replace an `absent-unfenced` repair reservation with fresh canonical
absence and the existing custody checks. Unscoped CWP conflict reservations
retain custody with `repair-cwp-enqueue-fence-required` until fenced retirement.
The ledger atomically retires the old epoch and reserves the successor, which
publishes against its reserved head. After two counted epochs, ordinary
admission reserves at most one fresh worker per head and two across the PR.
Publishing a replacement preserves the PR's successor spend. The watcher
pages once per head if the extra worker ends without a replacement.
The [operator PR update procedure](RUNBOOK-ama-closure.md#operator-pr-update-after-the-automatic-remediation-budget-is-spent)
describes caller provenance, the publication lease and recovery when the head moves.

An unbound repair reservation without verified publication whose owner is
still `unknown` when observed at least ten minutes after reservation projects
`operator-hold` with reason `repair-owner-unproven`. The watcher sends one
SEV1 page per reservation through the existing closure-wait store. The
reservation fences review and branch mutation while the dispatch owner
establishes launch and retry evidence. A later proven owner or retirement
supersedes the operator projection.

Legacy reservations record a valid project from a proven `live` or `terminal`
owner launch once, then use scoped exact-key reads. A missing or malformed
project field prevents derivation without changing an otherwise proven owner
state. REPAIROWNERSCOPE-01 extracts the watcher's reservation hold predicate
without changing its gate, states or transitions. Its source projection was
reviewed and refreshed; the existing graph and smoke promises remain unchanged.

A terminal owner at a moved head whose publication remains invalid or lacks
launch/class identity retains the safety fence. After two observations and ten
minutes from the first matching terminal publication observation,
`publisherObservation.operatorRequired` projects operator custody in next-action
and TTM and sends a deduplicated `repair-publication-unproven` SEV1 page. The
observation records head, owner launch, owner state, retry launches, reason,
first/last observation times and count. An invalid attestation is never treated
as verified foreign publication or granted review admission.

For a live owner, a negative missing-attestation result is cached for at most two
minutes for the same head, owner launch/state and retry chain. Dispatch owner
reads still run at the normal cadence; a changed identity/state/head/chain or
expiry forces a fresh publisher read. Verified publication keeps its existing
durable proof. Successor reservation CAS ignores only `ownerObservedAt`; owner
identity/state, publication, review/terminal state and spend fields still fence
concurrent changes. Operator supersession additionally tolerates monotonic
`absentObservations` growth while the owner remains `absent-unfenced`; a reset
or decrease still refuses it. Watcher observation updates retain their full
snapshot CAS so a late observation cannot overwrite a newer one.

Zero-output admission refusals without a launch move closer dispatch custody to
`operator-escalated` for that head. The watcher clears the generic slow-retry
clock, records the operator owner, and pages once per PR/head. Legacy
`dispatch-failed` and `dispatch-deferred-transient` refusal records enter the
same state. Changed heads use their own dispatch record and budget.

Review parsing fails closed when Blocking issues and Verdict disagree.
Explicit verdict keywords and counted/remaining blocking-issue phrases in the
unfenced Verdict section produce `verdict_inconsistent: true`, an effective
request-changes verdict and an unknown blocking classification. No blocking
finding is invented. Negative counts such as “no blocking issues” remain
permissive when the structured list is empty. Chunk aggregation and pipeline
stage classification preserve the blocking outcome.

Before posting a newly generated inconsistent review, the hosted reviewer
reserves one same-head reconciliation and re-runs the reviewer with the original
diff and a reconciliation instruction. A repeated contradiction, failed retry,
previous reservation or unavailable reservation store retains the blocking
review with an operator notice. Delivery retries reuse the preserved result.
See [reviewer verdict recovery](data-model/reviewer-verdict-recovery.md) for the
reservation lifecycle and [reviewer passes](data-model/reviewer-passes.md) for
captured evidence. Existing watcher job lifecycle values are unchanged.

CLOSERLAUNCHENV-01 final remediation preserves the existing retry/refund edge:
retryable launch-environment startup failures write deferred audits without a
`terminal-stop` progress receipt. Malformed activation and foreign launch identity
retain final receipts. Synchronous dispatch-file retries run back-to-back with
load-aware timeouts and no backoff; fast failures defer to ordinary closer retry.
Controller states, receipt fields and existing smoke commands are unchanged.

CLOSERSCANREAD-01 final remediation keeps the existing closer states and
transitions. Missing-row retirement now requires a complete census without
deferred records as well as the existing absence quorum. Capacity checks preserve
the census cursor and skip inactive history before budget deferral; fallback
reads retain their own missing/error evidence and mark actual timeouts.
The source projection, merge predicates and existing smoke promises are unchanged.

HAMSCRATCHRESUME-01 retains the existing closer states and bounded replacement
transition. Public retry edges settle historical quota intent at successor
publication while unresolved quota-killed leaves retain ownership. Named
missing-input terminal outcomes resolve intent despite retained quota metadata;
single-attempt omitted/null chains permit launch-bound audit recovery unless
explicitly unreadable. Existing merge gates and smoke promises are unchanged.

REPORENAME-01 keeps retained reviewer admission ahead of slow repository discovery.
Admission preparation and the early drain execute under a shared repository-state
cycle; discovery then obtains its ordinary exclusive migration fence, followed
by the shared poll cycle. No fence is held across the exclusive migration, and
no lifecycle state or producer projection changes for this ordering repair.

The credential check keeps the existing OAuth preflight failure and remediation lifecycle
transitions. The new `liveness.state === "exited"` guard performs credential-only
cleanup for a matching local service-home receipt; it cannot change job state,
release a lease or authorize merge. Active/unknown/HQ workers and legacy receipts
authorize no cleanup. Refreshed the follow-up-remediation source projection
after reviewing that guard; the state graph and existing smoke commands are
unchanged. See the [auth contract](RUNBOOK-reviewer-workspace.md).

CLOSERCUSTODYLRQ-01 preserves the closer lifecycle graph and merge gates.
Dispatch receipts and leases durably bind launch, worker slot, head and time.
Before replacement intent publication, worktree custody probes the recorded
launch with its retry chain. Terminal evidence releases custody subject to
sanctioned host teardown and existing retry budgets. `--force` bypasses the
open-PR guard while host custody checks remain mandatory. Live/parked
launches retain it, and unavailable evidence retains the receipt and bounded
wait/page. Legacy leases keep the public slot inventory fallback. Activate by
watcher restart after deployment and observe natural terminal release and the
next dispatch with a launch-bearing log receipt; no live repair is authorized.
Reviewed the dispatch producer guards and refreshed its state projection: receipt
identity, predecessor restoration and bounded unknown-evidence accounting retain
the existing hammer-dispatch states and transitions. Closing-decision and CI
ownership precedence remain unchanged.
Receipt-less predecessor probes use the stored suffixed worker ID and restore
the unchanged predecessor lease on live or unknown evidence, retaining the
same slot identity across ticks.

RGY-04 selections retain durable backlog provenance after release. Automatic
claims exclude selected rows and automatic dispatch skips selected prepared
batches; already-started collection/publication continues. Only an explicit
selection can re-read consensus and claim released real findings. Non-blocking
backlog health excludes selected work from automatic-drain counts and reports
it separately in `selectedBacklog` per manifest, including dispatch failures and
unbatched releases. Settlement and backfill share lifecycle
grade kinds, and backfill skips settlement observations. Existing states and
smoke promises are unchanged.

The watcher owns launch-less rescue overload debt on startup and a 30-second
timer, one bounded child at a time. Each tick scans at most 100 directory
entries asynchronously with a retained cursor. Each due window drains before
advancing; progress may require a full rotation including queued children, their
timer turns and applicable per-PR backoff. Queued receipts revalidate before
execution; broken cursors close and reopen on the next scan. Live AMA
enablement/execution switches gate retry; unreadable config suppresses
execution. Per-PR child failures and successful no-op children back off in
memory from 30 seconds through 30 minutes; restart clears backoff while
retaining disk debt. Receipts untouched for 24 hours are skipped across
restarts; fresh writes restore eligibility. Removed or no-longer-eligible
receipts after successful rescue count as progress. SIGTERM/SIGINT immediately
shuts down the background queue and aborts the active rescue group alongside
reviewer cleanup; forced settling bounds inherited-pipe waits. Process exit
synchronously sends SIGKILL to the recorded active rescue group.
A companion rejection of `--retry-overload-only` logs once and suspends retries
until watcher restart after companion deployment. Retry-only rescue rechecks current
PR head/review/holds/writers and reconciles the original key before replay or
release. Head/review changes retire stale intent to normal selection. The AMA
pass releases exhausted helper holds after one structured PR/head alert;
`lastOverloadDeferral` survives replacements for audit; its job key and original
exhaustion timestamp scope refund suppression to the same job within a fixed 30
minutes; repeated releases do not extend that window. Within the same job and
30-minute incident window, later overloads inherit the exhausted count and
release immediately through the existing page deduplication path. Ordinary
budgets, leases and merge predicates remain authoritative. Existing automated
smoke steps are unchanged. SRE verifies loaded revisions, watcher PID/start time
and natural receipt progress after ordinary deployment; see [the change
note](../changes/OVERLOADDEFER-01b.md).

## Explicit same-head re-review intent (RETRIGGERDEDUP-01)

Accepted label, CLI, rescue and remediation requests atomically pair their row
reset with a persistent exact-head request receipt. `pending` intent becomes
`consumed` once immediately before reviewer dispatch under the existing claim
and head lease. It spends the normal rereview budget. Concurrent request IDs
coalesce without changing the waiting threshold. When an operator request
arrives behind a worker completion at the same head, the operator receipt
becomes pending and the worker receipt aliases it. Replayed IDs cannot grant
another pass. A worker completion follows ordinary deduplication and budget
admission. A capped transfer to closure settles the worker receipt with the
same transaction that restores the delivered review identity.

Credential, capacity and queue-depth holds retain pending intent regardless of age
and retry each tick. The legacy `expires_at` is a load-scaled waiting-notice
threshold (900-second nominal), never a refusal deadline. One informational notice
is delivered after that threshold. Head movement, terminal PR or exhausted ceilings
produce `refused` intent and a visible explanation. Notice failures remain durable
delivery debt. A positively unstarted runtime launch returns its own consumed intent
to pending under its session CAS without spending a review attempt. While an intent
is queued or running, only configured bots' strictly superseded Request changes are
dismissed through SVD-02 after a live head/state refresh; unreadable state defers
dismissal, and moved/closed requests settle even during capacity holds.
For an unchanged request and discovery head, live probes and failed dismissal
retries run at most once per five minutes. Successful dismissal checks are
memoized per request/head in a bounded process-local cache; periodic live probes
continue settlement. New requests, changed discovery heads, eviction and restart
permit a fresh check.
Current/unknown-head and human reviews remain. This grants
no merge authority: exact-head zero-finding review, attestation and leases still apply. A pending priority request prevents dedup row repair from restoring `posted`.
Worker completions and implicit same-head dispatch remain deduplicated.
See [the store contract](data-model/explicit-review-intents.md).

REPORENAME-01 changes repository identity keys without changing review, closer,
remediation or merge lifecycle states. Shared owner fences exclude migration;
the exclusive migration saves a recovery marker, rekeys files and commits one
audited transaction per database before publishing the current name. A pending
marker or payload observation prevents another cycle until recovery completes.
Current-name replay is a no-op; reused names with new IDs remain distinct.
See [the identity contract](data-model/repository-identities.md) and
[operator verification](review-pipeline-health.md#repository-renames-reporename-01).
Existing smoke promises and exact-head merge authority remain unchanged.
Final remediation quarantines conflicting repositories during discovery while
unrelated intake continues at the ordinary refresh cadence. Reviewer BUSY exits
release their existing claim without consuming an attempt. Reviewed the watcher
producer projection and refreshed its fingerprint; lifecycle states and
transitions remain unchanged. Organization discovery now lives in
`src/watcher-repository-discovery.mjs` to retain the watcher size ratchet.
Operator holds short-circuit before opening a repository state fence.

REPODISCOVERY-01 separates initial discovery recovery from steady-state refresh.
Before the first successful organization listing, failures restore durable
current names for the configured organization with case-insensitive exclusions,
persisted identity-conflict quarantine and a historical-ambiguity fence.
Startup lock contention takes this same recovery path.
Retry uses the earlier of a future budget reset
or 2/5/10-minute backoff capped by the refresh interval. After success, failures
retain scope and consume the full interval. Retry deadlines and the two-minute
zero-scope grace are evaluated at the next poll on or after they fall due.
Zero scope warns each poll and emits one SEV2 discovery digest notice per
continuous empty episode; failed enqueue remains retryable. Existing lifecycle states, claim CAS,
terminal-PR guards, merge authority and smoke commands are unchanged.

REVIEWLARGE-01: initial `reviewer-prompt-too-large` failures use the existing
bounded `pending-upstream` recovery path; stored same-head failures are eligible
for bounded infrastructure recovery. Reviewers size and try raw diffs first,
summarise base-declared generated paths and verified pure moves after a typed
size refusal, then use deterministic chunks. Diffs below 64 KiB skip
summarisation I/O. Only a typed size refusal at the final chunk stage becomes
`reviewer-chunk-budget-exceeded` (exit 77); earlier unhandled preflights retain
exit 76. Manifest disclosure sits inside Summary and passes final reply
validation. The review-row graph, source projection hashes and existing smoke
promises are unchanged.
SIZEOWNER-02: terminal `reviewer-chunk-budget-exceeded` settles to `failed`.
The size-failure writer now fences the dispatched head and session. Settlement
records one durable `shrink-diff` next action and reserves a builder-class
PR-update dispatch per head, using the existing branch-push/push path. Its
receipt and size evidence accompany the existing oversized alert. Lost
acknowledgements retain the reservation; new heads use ordinary review
admission but share a two-reservation PR lifetime ceiling (legacy and unconfirmed
records included). Exhaustion records `shrink-diff-ceiling-exhausted` and alerts.
Shrink-diff dispatch defers workspace provisioning until after HQ admission.
Each attempt uses the shared load-aware `follow_up.hq_dispatch_subprocess_timeout_ms`
budget (90 seconds before scaling by default). Fast transient failures can use
up to three attempts with one key. A killed or budget-exhausted attempt and a
definite refusal settle immediately, with no later-pass resubmission. Subprocess
failures record the exit code, signal, killed flag, elapsed milliseconds and
bounded output tails in the dispatch record and watcher warning.
Size evidence prints last with bounded, explicitly untrusted paths; HQ reads
its dispatch stderr into head-bound result facts. Direct invocations still alert,
and same-head claim mismatches log without changing a replacement row. Reviewer
reservation/admission capacity releases after the terminal CAS, before awaited
handoff, while its per-head dispatch lease stays held. The synchronous early
callback defers these failures to awaited settlement. No review budgets, chunk
behaviour, merge authority or smoke promises
change. Reviewed and refreshed affected source projection hashes using
`digest(stateProjection(source))` from `test/helpers/smv-contracts.mjs`;
the existing review-row states and transitions remain the same.

PRBLOCKERS-01: `closerLeaseDeadline` projects the existing closer lease deadline for blocker diagnostics through `leaseFacts`. Its synthetic complete-state input adds a source projection record without changing lifecycle states, transitions, or merge authority. Reviewed the helper against the independent graph and refreshed its manifest hash using `digest(stateProjection(source))` from `test/helpers/smv-contracts.mjs`.

PENDINGCLAIM-01: retry classification and the unknown, review-population,
infrastructure and daemon-bounce claims share one SQL failure-shape expression.
A lease-released `pending` failure with `failed_at`, accrued attempts (or an
uncharged daemon bounce) and the same reviewer head takes its bounded retry CAS.
Population decisions receive an explicit-failure snapshot after that proof.
Moved heads retain the fresh pending claim and attempt reset; exhausted unknown
failures retain parking. Session UUID and PGID remain on lease release because
`reconcileReviewerCommandFailedBeforeRetry` needs the session/start evidence to
reconcile late posted reviews before replacing a reviewer. Claims clear the old
PGID and replace the session as before. A zero-row CAS re-reads the row:
PENDINGCLAIM-02 limits `claim-shape-mismatch` to snapshots targeted by the chosen
branch with unchanged status, session and failure timestamp. Retry branches use
the shared failure-shape predicate; plain pending accepts `pending` and
`pending-upstream` even with a moved head. Token refresh also accepts `failed`
and requires failure timestamp/head evidence for `pending`; its CAS fences the
captured snapshot head, not the new reviewer head. Changed evidence or a snapshot
outside the target shape retains the claim-race/non-claimable log with
`snapshot_status` before the explanation and the fixed `state). Skipping.` suffix.
Neither diagnostic changes state or admission policy. Retry caps, defaults, failure classifiers,
token-refresh claims and merge guards retain their existing rules. The infra CAS
fences the exact `failure_message` snapshot instead of maintaining a second
failure-class list. The exported classifier vocabulary drives the invariant
across both shapes, including changed-message refusal. Transient model resolution,
empty output, dispatch failure and adapter spawn timeout retain bounded retries.

PENDINGCLAIM-03: reviewed the per-branch snapshot claimability predicates used
only to select the zero-row CAS log message. They add no state, status write or
transition and leave claim admission, CAS SQL and retry budgets unchanged.
Refreshed the `src/pollonce-phases.mjs` source projection hash for these diagnostic
status comparisons; the reviewed graph and existing smoke promises are unchanged.

PENDINGCLAIM-04: the same zero-row CAS log predicates now read row columns from
the row re-read right after the CAS instead of the pre-wait snapshot, so a PR
that merges during the reviewer wait logs the claim-race line, not
`claim-shape-mismatch`. They still add no state, status write or transition, and
leave every CAS, branch selection, retry cap and both log texts unchanged.
Refreshed the `src/pollonce-phases.mjs` source projection hash; the reviewed
graph and existing smoke promises are unchanged.

REGISTRYSESSION-02: async entry points call the shared
`ensureWorkerRegistryReady()` before synchronous governed model selection in
that process, including reviewer/security children, quota grounding and fallback
readers, watcher polls and follow-up consumption. The app transport reuses a
60-second snapshot and refreshes it on expiry. Pure synchronous adapters never
register or request data themselves. REMODELFALLBACK-01 keeps registry outages
from aborting reviewer startup or remediation while a validated class default
exists in the repository-owned `src/adapters/agent-runtime/local/worker-model-seed.json`.
Selection is explicit env pin, session-scoped registry, then committed seed only
when the snapshot is unavailable. A readable registry missing a class fails
closed, so the seed cannot restore a withdrawn class. Prefetch returns readiness;
per-class resolution after claim owns infrastructure requeue.
Registry/seed allowlists validate the selected model, including pins. Seed use
warns visibly at most once per class per 60 seconds; selection logs are likewise
rate-limited per class/source/model; execution metadata and logs record `modelSource=env-pin`,
`registry`, or `committed-seed`. Antigravity display-token substitution records
`runtime-display-token` from runtime configuration. Closer model faults propagate
before pool selection under automatic and pinned account policies, preserving
typed infrastructure deferral rather than account holds. Missing defaults or disallowed models remain
retryable `reviewer-model-unresolved` infrastructure with `modelSource=unresolved`,
using existing backoff/requeue behavior without OAuth paging. Reviewer startup
and harnesses validate model infrastructure before credential probes. There is no host
filesystem or ledger seed fallback. No lifecycle state or merge authority changes.
After normal deployment, observe organic reviewer/security routing and quota
grounding for registry provenance or visible seed warnings; offline fixtures do
not establish runtime adoption. No new smoke command is added.

REMODELFALLBACK-02 requires `RegistryUnavailableError.retryable === true` and
`category === 'infrastructure'` before selecting a seed default, including the
secondary non-blocking Codex read. The host-observation classifier normalizes
`entitlement_denied`, `not_entitled`, and HTTP 401/403 to the existing
non-retryable entitlement refusal naming `host.observations.read`. Unpinned
resolution preserves `reviewer-configuration-error` and `modelSource=unresolved`
without a seed warning. Timeout, unavailable and 5xx failures retain seed
selection, warning throttling and existing retry bounds. Valid explicit pins
retain precedence and allowlist validation, returning `modelSource=env-pin`
even after a refused read; readiness defers a pinned refusal to class selection,
so an unrelated pin cannot supply an unpinned class's seed default.

After normal deployment, the build manager reads an organic run's
`[worker-model] <class> model=<model> modelSource=registry` selection message
or `[reviewer-harness] <harness> model=<model> modelSource=registry; effort=<effort> source=<source>`.
For review records, the corresponding durable field is
`metadata_json.reviewerExecution.modelSource`; local remediation records use
`remediationWorker.modelSource`. Expect `registry` with the grant present and
no explicit pin. These are consumer receipts after deployment; offline tests
and PR publication do not establish live adoption. No service restart, grant
change or synthetic live run is part of this change.

HOSTOBSDENIAL-01: host-read failures retain only the refusal class and fixed safe
detail. `entitlement-denied` names `host.observations.read`; it and `not-found`
raise non-retryable `reviewer-configuration-error` faults. Subprocess
classification and stored-row recovery keep those faults in the existing failed
state without infrastructure retries or auto-recovery. `timeout` and
`unavailable` retain the retryable path above. Sync resolution retains the last
redacted refusal in the matching connection/session scope until an async read
succeeds. Diagnostic evidence never selects a model or suppresses an async read.
No credentials, arbitrary response text or new smoke action is authorized.
Entitlement denials and missing registries never permit seed fallback; retryable
timeouts and outages permit the committed seed for its supported classes: the
six reviewer and remediator classes plus the four closer classes (CLOSERSEED-01).

## Actions billing/quota infrastructure (CIBLOCKINFRA-01)

CIBLOCKRESUME-01 makes `hammer-context` and the verify-head closing phase record
`failed-without-merge` / `ci-infrastructure` with exact-head failed-check evidence
and end the round before acquiring a merge lease. CI capacity is never an HQ
decision. Successful replacements for all recorded failures plus the ordinary
required-context classifier release the stop. In that same watcher pass, local
custody for a matching legacy `blocked_needs_decision` launch is retired under
the PR intent lock and lease CAS, then normal closure selection runs again.
Unknown descendants, active retries, unrelated launches, moved heads, missing
checks and real failures retain their existing safety behavior. This changes
ownership only; every merge predicate and lease remains mandatory.

The failed-job rerun requires fresh exact-head zero-step capacity annotation
proof for every unsuccessful job in each affected workflow, including optional
siblings, since `rerun-failed-jobs` affects the whole run. Annotation-only proof
can come from the job's check-run annotations endpoint. Unannotated zero-step
failures still wait as infrastructure but do not authorize a rerun. Incomplete
job pages refuse recovery. The durable one-rerun workflow/head bound remains;
a consumed retry is never replenished by capacity returning.


CI-only failures with zero executed steps (including billing/quota annotations
only when corroborated by zero-step evidence) select the bounded CI observer, including after remediation or
hammer budget exhaustion. They remain red for merge eligibility.
Remediation keeps an uncharged in-progress wait, then requeues the same round
after checks execute. Proven publications complete first; legacy published waits
complete on green without a new worker. Unpublished commits keep publication
stops. Head movement/terminal PRs clear waits under lock. The existing CI
recovery owner revalidates current jobs, reruns each workflow/head once, and
pages once on a repeated block; conflicts retain rebase priority. Max-rounds
stops never refund. Existing all-infrastructure failed/stopped records
recover on successful current-head replacement checks, with an audited round
refund. Closure uses `isInfrastructureStop`, creates no hold/page for these
failures, and retires old infrastructure-only holds with matching dispatch
credits. Real and mixed stops retain ordinary refusal behavior. See the
[queue contract](data-model/follow-up-jobs.md#actions-infrastructure-waits-ciblockinfra-01)
and [hold contract](data-model/hammer-stop-hold.md#actions-infrastructure-recovery-ciblockinfra-01).

CODEXHOMEISO-01 extends the existing bounded infrastructure-refund transition:
prefixed harness tool-host failures and complete in-run negotiation failures
with no executed command requeue the same remediation round without charging it.
Known equal live heads, terminal-PR fences and existing refund caps still apply.
HQ log classification uses worker class independently of resolved model IDs;
missing persisted workers defer settlement. Local Codex sessions persist under
the isolated home regardless of credential materialization. Discovery preserves
the base OAuth auth path, and reviewer cleanup covers preparation callbacks.
Local Codex remediation, reviewer execution and discovery probes use reviewed
isolated config homes, with unchanged auth, model pins and approval/sandbox
envelopes. See [the workspace runbook](RUNBOOK-reviewer-workspace.md) and
[refund evidence contract](data-model/follow-up-jobs.md#infrastructure-round-refunds-remrefund-01).

After auth staging, local remediation requires its direct-tools catalog and
purpose-specific feature settings before exec. Reviewer execution and discovery
pin the native catalog with its capability fields intact and retain server
fallback on fetch, parse or pin failure. The reviewer CLI override retains the
pin under `--ignore-user-config`. A direct Codex exit without usable artifacts
can record `codex-reserved-tool-schema` under the existing `failed` status when
the latest `turn.failed` carries the exact HTTP 400 reserved `web.run` rejection.
It uses the ordinary terminal failure accounting and is ineligible for automatic
execution-round recovery. A direct catalog refusal before spawn records the
existing `startup-contract-violation` code with violation type
`codex-direct-tools-catalog-unavailable`.

## Evidence-only completion (REVIEWEVIDENCE-01)

The existing `in_progress -> completed` follow-up transition now also accepts a
validated factual dispute for every blocking finding after an independent open,
unchanged-head observation. It wakes the watcher to admit an independent review
through the existing exact-head queue and once-per-head watchdog reservation.
The review ceiling and ownerless deadline retain their existing hammer and
operator escalation routes. A changed head or newer review cannot inherit the
handoff. Worker evidence stays linked to the completed round and remains
unresolved until trusted adjudication. See the closure runbook for operational
acceptance.
Known non-blocking acknowledgements may accompany evidence-only completion.
Claimed blocker repairs still require the normal review flow. Complete citations
disambiguate repeated titles. Grounding read failures and file-budget exhaustion
preserve blockers and verdicts. Hosted results follow the grounded body before
settlement.


Quick reference for the two durable state machines in this module.

Use this when you want the control-plane picture without the full runbook.

---

## The important distinction

There are **two different ledgers**:

1. **Watcher delivery state** in SQLite: `data/reviews.db`
2. **Follow-up remediation queue state** in JSON files: `data/follow-up-jobs/*`

They interact, but they are not interchangeable.

- SQLite answers: **can this PR be reviewed / re-reviewed?**
- Queue files answer: **what remediation round is happening around the posted review?**

For pipeline-enabled domains, the watcher row also stores
`pipeline_stage_states_json`. This durable per-stage verdict history enables
same-revision re-reviews to carry clean upstream stages forward and resume at
the first non-clean stage. Verdicts stay pinned to `revision_ref`, so a changed
head invalidates carry-forward and restarts at stage 1. The watcher rewrites
the JSON state after every completed pipeline-driver pass, including a pending
pass, before settling the overall review attempt.

---

## End-to-end flow

Linear incident acceptance is outside this review/remediation state machine.
Incident acceptance enforcement guards the shared Linear writer using live incident/severity labels
and the legacy leading SEV title. Review completion and PR merge cannot move an
incident into a terminal state; a terminal incident cannot be reopened by stale
pipeline progress. Already-matched state sync completes without a label read or
state write. Ordinary ticket sync and the durable terminal-PR triage drain
remain in place. See the [operator contract](follow-up-runbook.md#comment-only-to-merge-example).

```text
GitHub PR
  │
  ▼
watcher.mjs
  │ title validation + route selection
  ▼
reviewer.mjs
  │ review post succeeds
  ▼
reviews.db row -> posted
  │
  └─ create follow-up job -> data/follow-up-jobs/pending/<jobId>.json
                                │
                                ├─ follow-up:consume
                                ▼
                           in-progress
                                │
                                ├─ detached remediation worker runs
                                │
                                ├─ follow-up:reconcile
                                ▼
                           completed / failed / stopped
                                │
                                └─ if reply JSON says rereview requested=true:
                                     reviews.db row -> pending
                                     watcher can review again
```

Non-final remediation closeout registers re-review intent even when the shared
successor is `wait-for-CI`. This durable `pending` row lets the watcher observe
settlement after the queue job completes. Reviewer CI admission defers pending
or unreadable checks, admits green checks and requeues remaining remediation on
red checks. A proven final push retains its existing hammer handoff and
suppression instead of registering this non-final admission intent.

---

LABELREARM-01: when the latest delivered exact-head review has only registered
operator-gated blocking findings, discovery first checks that every required
label appears in the cached PR labels. It then shares the asynchronous operator
label observation cache with the generic wake and retrigger consumers, without
additional synchronous GitHub reads. Every label must still be present, with an
event ID, actor, matching head and application time strictly after that review.
Missing, removed, stale or incomplete evidence retains the hold. If a label was
applied before the gated review, remove and reapply it to request observation.
Mixed actionable blockers retain normal remediation. Present labels are observed
once per discovery cycle so a new remove/reapply event remains visible; no
cross-cycle cache hides new gestures.

Discovery requests one `operator-waiver-observation` exact-head review through
`requestReviewRereview`, atomically recording an existing explicit-review intent
keyed by head and label event IDs. The receipt survives restarts and prevents an
unchanged gesture from requesting another review, even after refusal or
consumption. No new budget or merge override is granted. Only newly accepted
intent clears the operator-blocked lane and alert debounce before posted-row
admission; spent, refused or already-pending requests leave both intact. Stopped
follow-up jobs retain their stop code and round count, including at the cap:
the fresh review determines subsequent work rather than requeueing an old gated
review body. The fresh reviewer reads live labels again; historical findings
are never erased by label presence.
After ordinary deployment, SRE observes the next natural label application on
an already-reviewed gate-held PR scheduling review within one watcher cycle,
without a head change or rescue. This live receipt remains pending; no worker
service restart, label mutation or synthetic production traffic is authorized.

LABELSTOPOWNER-01: a follow-up stopped as
`operator-label-required:<label>` can requeue only after a live label read
confirms presence and an attributable application event. The round plan durably retains
`operatorLabelSatisfactions[]` (label, event ID, actor, application/observation time,
repo, PR and observed head). CLI requeues use that observed head when no revision
is supplied; a mismatched supplied head refuses requeue. Existing approval labels
also enter the operator wake path. Re-review still requires green external CI.
Failed external CI queues remediation at the current head with an actionable CI
finding, preserving prior findings and round accounting. The populated blocking
section drops its empty sentinel and a comment-only verdict becomes
`Request changes`; fenced examples and other sections remain intact. Active
remediation retains ownership without a requeue attempt or failure warning.
When no job remains, a fresh job seeds its count and cap from the existing
PR-wide remediation ledger.
The newest archived stop is recovered when no queue record remains; archival
does not waive its label requirement or budget.
A terminal stop, missing/unreadable label or spent budget emits
`ama.closure_blocker` with `ci-regression-ownerless`, the stop state and failure
reason, and immediately pages through the existing closure-wait path. Its
`ci-regression-ownerless` receipt deduplicates per PR/head; failed delivery stays
retryable. Repeating a stop on its own terminal path preserves the record.
Completed final-round hammer handoffs keep their existing provenance and owner.
No check, label, config key or budget is added.

## 1) Watcher delivery state machine

Re-review requests, including ownerless `system-orphan-head-review` recovery,
never reset a `reviewing` row. The durable claim starts before the child has a
process group or start timestamp; missing process fields do not authorize a
reset. The request returns `review-in-flight` and can be retried after settlement.
Lease reconciliation owns abandoned claims. Explicit operator cancellation and
reset still requires its existing process-exit verification and identity guards.
An operator override with no process group cannot prove exit and leaves the
pre-spawn claim intact; `forceResetReviewToPending` requires confirmed exit
before resetting a `reviewing` row.

Successful reviewer settlement atomically matches the dispatched session and
head and records that reviewed head with `posted`. Missing head evidence or a
lost claim match releases the affected row to `pending` at its current
`revision_ref`, with a reason in the watcher log and no attempt or recovery
budget charge. A replacement session is left intact. No closure handoff runs
for an unsuccessful row settlement.
Reattachment and posted-artifact recovery likewise write the recovered head
explicitly, or release the affected claim without charging when no head can be
recorded. Command-failure recovery matches the inspected session, start and head.

On discovery of an open PR, a legacy `posted` row with an empty reviewed head
is requeued only when its `revision_ref` equals the live subject head. The
`posted` → `pending` compare-and-swap applies once, records
`system-missing-reviewed-head:<head>`, and logs the repair. It preserves attempt
history and every retry budget; ordinary posted rows are untouched. Merge
eligibility continues to require the existing reviewed-head evidence.
An existing `system-orphan-head-review` request for that exact head keeps its
reason and original timestamp, preserving its already-authorized admission
intent without adding an exception to any review ceiling.

Source of truth:

```text
data/reviews.db
```

### Main statuses

| review_status | Meaning |
|---|---|
| `pending` | eligible for watcher review / re-review |
| `pending-upstream` | transient upstream/provider failure; parked behind the file-backed cascade backoff window, reclaimable by the normal claim once it expires (does not burn `review_attempts`) |
| `reviewing` | reviewer subprocess in flight; durable claim before spawn |
| `ci-blocked` | Re-review admission found failed external CI with no remediation job left. Every poll inspects external CI on the current PR head before hammer ownership or follow-up deferral. Confirmed green current-head CI releases through `requestReviewRereview` to the normal FIFO queue for that head and logs `ci-blocked released: head <sha> green`; normal admission still defers reviewers for active remediation. Red, pending, unknown or racing CI cannot admit a reviewer; a confirmed moved head replaces the stale parking head. Unconfirmed heads retry next poll without hammer reconciliation or head rebinding. Otherwise, active follow-up deferral precedes hammer reconciliation; closer-head suppression only gates reviewer dispatch. |
| `posted` | review posted successfully |
| `failed` | review attempt failed; eligible same-head retries use normal dispatch gates; a new head archives the failure and re-arms the row before admission |
| `failed-orphan` | watcher restarted while a `reviewing` row was in flight and safe automatic recovery could not be proven — sticky unless a matching posted GitHub review is found; manual recovery uses `npm run reconcile-posted-orphans` for posted-review backfill or `npm run retrigger-review` after operator verification |
| `malformed` | title guardrail failure; terminal by design |
| `argus-security-queued` | bot-authored PR routed to the Argus security queue (ASR-04). **Not terminal** — the dispatch loop keeps visiting the row so a new head re-enqueues, and the adversarial gate reports `pending` (never `success`) until Argus answers or the narrow dependency-bot auto-adjudicator lands/completes the exact head. Excluded from malformed-title ticketing and from the adversarial stall count; a stuck security review surfaces on the Argus queue depth instead |
| `unroutable-bot-author` | **Legacy (pre-ASR-04).** Bot-authored PR recorded terminal because nothing could route it — that terminal write is what stranded `#909`/`#910` for 14 hours. No longer written unless `ADVERSARIAL_ARGUS_SECURITY_ROUTE` is off; open rows still carrying it self-heal to `argus-security-queued` on the next watcher tick, and `npm run argus:backfill` recovers them immediately |

### Reviewer admission

The watcher keeps a process-lifetime reviewer admission queue shared by poll
discovery and capacity-freed drains. Waiting candidates remain visible to
discovery throughout asynchronous capacity probes and launch waves, so a
rediscovered PR replaces its queued snapshot in FIFO position. Starting a
candidate removes only that exact snapshot; a newer queued snapshot remains
eligible. Deferred candidates stay queued even if the drain throws.

When a capacity-freed drain starts no queued candidate, durable refill reads
up to 50 eligible pending rows per query, scoped to enabled repos/domains with
a discovery context. Rows must have a revision and assigned reviewer; a null
domain uses the configured primary domain when matching discovery contexts.
Unchanged settled candidates are excluded before that bound to avoid spinning
on refused work. Split admission snapshots settlement at capacity release and
again when the candidate finishes or throws, so a later pending state is also
excluded. Before each refill, missing, non-open or no-longer-pending rows are
removed from the in-memory settled map, so their snapshots do not accumulate in
subsequent SQLite exclusion payloads.

When a durable candidate's live read shows an open, unheld PR on a different
head than the row's `revision_ref`, the row is rebound to the live head by a
compare-and-swap on the still-pending row's captured `revision_ref` and
`rereview_requested_at` (only `revision_ref` changes, so the request time,
reason and budgets keep their priority) and the candidate continues on that
head. A request replaced during the live read refuses the older candidate;
settling that candidate leaves the replacement eligible for refill, including
when both requests name the same revision.
Head-keyed closure-park custody, next-action deadlines
and recovery state for the old head are inert for the new head. Terminal, held
or unreadable subjects are still refused as `durable-refill-subject-changed`.
A pending re-review refused before admission logs a `review-wait-decision`
with its filtering reason on every drain, with or without wait pressure.

When discovery cannot route an open PR yet, it logs the PR number, wait
reason and owner. The `reviewed_prs` row stays `pending` with an empty
`reviewer` and carries the wait in `failure_message`. The durable reviewer
refill only picks up assigned rows. The next discovery pass rechecks the
wait, and assigning a reviewer clears it without consuming a review attempt.
An active repair reservation retains custody until its normal publication
or retirement transition. First-pass review can run with red external CI.
Re-review CI admission and merge eligibility retain their separate checks.
An explicit request can apply the CI preflight to a PR awaiting its first
review. Deferral logs use prior review evidence to name the stage. The
[missing PR CI diagnostic](follow-up-runbook.md#missing-pull-request-ci)
uses current-head workflow evidence while the required PR checks are absent.

Durable candidates forward the posted timestamp at split capacity release and
at completion. Without admission splitting, the completed review result (or
pipeline rollup delivery receipt) supplies the durable timestamp for the
`post_to_spawn_ms` handoff metric.

Durable candidates that demand Gemini seats resolve their live route and warm
preflight before entering the launch wave. Preparation is bounded by the
configured pool width and holds no seat. The actual candidate replaces its
durable placeholder in FIFO position when ready, unless discovery has already
replaced that snapshot. Admission uses the prepared candidate's actual model,
runtime and panel demand and still runs its normal pre-claim checks. Completion
releases its preparation slot before signaling the retained admission queue.
Once promoted, the queued candidate owns its spill reservation even if the
admission signal fails. A preflight error clears cached preparation and leaves
the failed placeholder for a later drain. Failed or superseded preflights free
preparation slots for other eligible placeholders immediately. When the
admission signal is absent or fails, the freed slot can warm another eligible
placeholder while the reviewer pool is enabled and the watcher is accepting
work. Each preflight uses its own short-lived admission read cache. A preflight
refusal logs its reason, settles the matching durable snapshot and removes
the placeholder before seat admission. After a successful head rebind, the
placeholder's subject and row snapshot both carry the new revision. A
placeholder promoted or removed during a drain no longer reports wait
decisions or retains capacity wakes.

At startup, refill contexts remain empty until the first poll refreshes the
repository scope and registers each repo/domain's policy, runtime and subject
adapter. After lifecycle synchronization, reviewer-session reconciliation,
orphan recovery and pass-timeout reaping, it drains durable pending work before subject discovery
only when watcher drain mode is inactive. Active drain mode leaves startup
admission armed for the first resumed poll. A seat freed before context
registration defers durable work until that setup completes;
it does not bypass admission with a partial context. Discovery uses separate PR
collectors so durable refill does not duplicate the stuck-merge-agent scan or
phantom-handoff reconciliation inputs.

The per-head dispatch lease is released by the candidate's unconditional
`finally`, including after a queued freshness-read failure refunds its SQLite
claim. The detached dispatch tracker owns the capacity-freed signal: the
reviewer admission settles, the pool releases its credential count, and the
tracker removes the dispatch reservation before either direct admission or the durable
discovery wake runs. Scheduler timing is not a release barrier. This also
covers pre-model `github-budget-deferred` exits: the matching claim returns to
`pending`, session/PGID/lease are cleared, and no review or infrastructure retry
attempt is charged. The existing cascade `nextRetryAfter` records the bucket
reset. A different model selected by existing exhausted-provider fallback rules
may run before that reset; the preferred route is unchanged. No model pass or
successful-post handoff occurs on deferral. This also
covers candidates that return before spawning, allowing the next waiting
candidate to proceed without another discovery poll. Pre-spawn refusals wake
only the retained queue, without requesting another discovery poll. Capacity
and live spawn guards still apply to every admission wave.

If a capacity-freed wave starts nothing, at least one Gemini credential
saturation deferral can trigger up to three retries, two seconds apart.
Oversized panels are ignored when checking that every other deferral is due
to saturation. Retries require no observed live Gemini reviewer or pipeline
reservation. Each retry re-probes capacity through the same guarded drain and logs
`capacity-freed drain retried: attempt=<n>`. Persistent saturation falls back
to polling. Effective Gemini limits below one are reported as zero capacity.
A live reviewer, unavailable credentials, or a panel larger than
the available credential pool does not trigger this retry. A standalone
Gemini process inherited from an earlier watcher reserves a seat while it may
still be live and its adopted identity lease cannot be established. Gemini
deferrals log required seats, the credential limit and the contributions
from registered spawns, detached reservations, persisted reservations and
the current wave.

Declared-pool account holds release the session claim without a review attempt
charge, log repo/PR/reason, and engage the existing bounded per-PR cascade backoff
before another claim. Unreadable configuration preserves legacy routing only for
roles absent from the durable last-good reviewer enrollment record; enrolled or
unknown enrollment holds. This does not add a delivery status.

### Reviewer run-state ledger

REVIEWERFLOOR-01 applies the effective personal Anthropic reserve floor to
reviewer selection, including native and pooled Claude routes. Fresh measured
weekly capacity at or below `reserveFloors.anthropic-oauth.remainingPct`
grounds the personal Claude reviewer for that attempt. Corporate Claude remains
independent with account routing enabled. AFH rollback skips Claude account
proposals, so it conservatively applies the personal floor even when the spawn
pool could offer corporate Claude. The candidate order is corporate-first Codex account selection,
then enabled and available Gemini, with all existing builder-family refusals.
Thus a `[codex]` PR uses Gemini; when no eligible alternative exists it retains
the quota hold. Stale or unknown floor evidence does not ground Claude.
Reviewer pins and AFH degradation rollback do not waive a measured reserve
floor. Protected hammer, remediation, responder and merge roles retain their
existing reserve policy. No state or claim transition changes.

The existing fallback log and pass/run `afhReviewerFallback` metadata retain
the stable `personal-anthropic-reserve-floor` reason and separate measured
remaining percentage and effective threshold. All personal pool accounts share
the producer's single `anthropic-oauth` projection; there is no account-ID floor.
The reviewer-specific weekly `<=` comparison ignores dispatch exemptions and
short-window hold flags. After 15 minutes of continuously observed floor holds,
the watcher emits one error-level `reviewer-reserve-floor SUSTAINED_HOLD`
health signal per PR. Recovery or another quota hold re-arms it. This
process-local clock resets on restart; existing freshness paging owns pages.
This adds no lifecycle transition or smoke command.
After deployment, SRE should observe an organic review at or below the floor,
confirm its selected family/account and the reserve reason, and verify that
personal Claude selection returns when capacity rises above the floor.

The delivery row also retains `codex_broker_provider` (`codex`, `codex-corp`,
or `NULL` for non-Codex/legacy rows). The watcher writes it after winning the
claim, guarded by that session UUID, before dispatch. Corporate Codex is preferred
on every route. Unknown or stale corporate evidence holds; confirmed corporate
exhaustion or broker unavailability permits independently admitted personal
capacity. A typed corporate quota failure persists an account cooldown before
capacity is released, so stale fleet admission cannot repeatedly select that
exhausted account. Quota holds can be bypassed only when changing accounts;
repeated failures on the selected account retain bounded model fallback.
Review-cycle resets clear attribution.

LANEFAILOVER-01 keeps the reviewer ordering separate from worker ordering.
Unpinned Codex hammer and remediation dispatches reuse the account evidence
classifier in the order selected by `roles.codex_worker_account_order`:
`personal-first` (default) or `corporate-first`. Ready personal capacity maps
to `hammer` or `codex`; ready corporate capacity maps to `hammer-corp` or
`remediator-codex-corp`. Preferred-account exhaustion, broker unavailability
or unknown quota evidence permits the second account only with independently
ready capacity. When no account qualifies, any unknown evidence retains
`codex-account-evidence-unknown`; otherwise two unavailable accounts use
`no-ready-codex-account`. Both reasons use the existing hold/defer path without
spending a worker attempt. Operator class pins retain their existing behavior,
and fresh dispatches return to the configured preferred account after recovery.
This adds no lifecycle state, transition, merge gate or durable store field.
See the [closure runbook](RUNBOOK-ama-closure.md) for dispatch logs and deployment
acceptance; the reviewer ledger above remains corporate-first.

The SQLite `reviewing` row is the durable delivery claim. The reviewer runtime
also writes a per-session JSON record in `data/reviewer-runs/` so a restarted
watcher can adopt or settle the subprocess without relying only on SQLite spawn
columns.

For declared Claude/Codex pools (ITP-12), the run's subject context retains the
canonical reviewer account receipt and broker execution lease. Renewal and
reattach keep the original account and generation; confirmed drain releases the
slot while preserving receipt history. Active or uncertain runs retain capacity.
The independent `data/reviewer-token-leases/` recovery journal records acquisition
intent before broker I/O and the original fence before pass/spawn writes. Missing
or corrupt run records, failed releases and terminal delivery rows cannot erase
that recovery path. A bounded-concurrency sweep outside the row cap renews live
processes, recovers lost receipts by session request ID and retries release after
confirmed PGID/session drain. Transport errors and negative acknowledgements log
and retain recovery evidence. See `docs/data-model/reviewer-token-leases.md`.
Unknown account admission releases the existing delivery claim without charging
retry budgets, using the effective result session after any fallback. An
unreadable fleet quota snapshot stays unavailable when every pool selection is
held; selection holds still reach admission. Leased accounts require an explicitly
supported runtime ID. These rules add no run state or merge-authority transition.
At the dispatch boundary, stale-if-error grounding holds Claude and Codex pooled
selections even without a local cooldown; fresh pooled selections remain eligible.

| run-state | Meaning |
|---|---|
| `launching` | runtime-adapter launch intent written before the detached reviewer PGID is authoritative; because the fork may already have succeeded, null-PGID reconciliation treats this as ambiguous process evidence rather than proven pre-spawn failure |
| `heartbeating` | reviewer subprocess has been spawned and its `pgid`, `spawnedAt`, and `lastHeartbeatAt` have been captured |
| `spawned` | legacy active state for older records that captured spawn metadata without heartbeat semantics |
| `completed` | reviewer subprocess finished cleanly; terminal for the run-state ledger |
| `failed` | reviewer subprocess failed; terminal for the run-state ledger |
| `cancelled` | reviewer subprocess was cancelled or the watcher settled the session as cancelled; terminal for the run-state ledger, but still recoverable for PGID adoption/killing |

ITP-11 adds an orthogonal holder claim before an Antigravity spawn. A holder
moves from available to leased, then drains before reuse; auth failure requires
an authenticated probe with durable bounded backoff. Failed release starts
recovery immediately after draining; acquisition also isolates and probes a
durable authentication hold. Successful probes for an obsolete declaration
remain fenced for fresh evidence without adding authentication backoff. All leases carry
`identity: gemini-reviewer` and account/holder metadata. `agyHolderLease` is
mirrored into the legacy run-record field during rolling deployment. Strict
holder recovery includes terminal records whose PGID remains live; neither a
terminal status nor an expired heartbeat releases an execution slot. Durable
claims, generation fencing and failure recovery are described in
[data model](data-model/agy-holder-leases.md). Review-row and run-state status
values and merge authority remain unchanged.

### Transitions

```text
new PR
  │
  ├─ no worker prefix in the title
  │    ├─ human/fleet-worker author ── malformed          (terminal; the author can fix the title)
  │    └─ known bot author ─────────── argus-security-queued
  │         │                            (ASR-04: enqueued to data/argus-security-jobs/pending
  │         │                             per (repo, prNumber, headSha); a NEW head re-enqueues;
  │         │                             safe dependency bumps can auto-adjudicate, with pending
  │         │                             CI leaving the job pending for a later retry)
  │         └─ route disabled ───────── unroutable-bot-author   (kill switch only; logs ARGUS_ROUTE_DISABLED)
  │
  │  Any open PR, routable or not, is ALSO classified by the ASR-02 security-surface
  │  classifier once per head. A manifest- or sensitive-path-triggered HUMAN PR is
  │  enqueued to Argus additively: its normal adversarial review still runs, but
  │  Argus still holds the merge gate pending while queued/in progress/needs
  │  verification, and fails it red for blocked/stalled/failed/malformed jobs.
  │  Missing or unparseable enqueue timestamps on in-flight Argus jobs are
  │  malformed, not pending, so a corrupt record cannot suppress stall detection.
  │
  └─ valid tagged PR
       └─ pending
            │
            ├─ stmtMarkAttemptStarted (just before spawnReviewer)
            ▼
       reviewing
            │
            ├─ reviewer subprocess returns ok
            │    └─ posted
            │
            ├─ reviewer subprocess fails
            │    └─ failed
            │         └─ eligible retry: normal dispatch gates + stmtMarkAttemptStarted
            │              └─ reviewing
            │
            ├─ rereview admission sees failed external CI and no follow-up job
            │    └─ ci-blocked
            │         ├─ confirmed current-head external CI turns green ── pending (normal FIFO admission)
            │         └─ remediation/operator reset ───────── pending
            │
            ├─ lease-released same-head terminal failure exhausts retry cap
            │    └─ failed
            │
            ├─ watcher restart while reviewing
            │    ├─ confirmed dead + no late review after bounded overdue recovery
            │    │    └─ failed
            │    └─ otherwise
            │         └─ failed-orphan   (sticky, operator-only recovery)
            │
            └─ accepted rereview request from follow-up reconciliation
                 └─ pending
```

### Notes

- Before route selection and the atomic claim, the GitHub-PR watcher reads builder
  provenance. Absent provenance keeps title routing. A failed ledger query records
  `builder_class_inconclusive` and defers the PR until the next poll tick without
  changing its reviewer, claiming a pass, or spending an attempt. Postgres reads
  retry transient connection failures for at most three total attempts with 100/200ms backoff;
  permanent query failures defer immediately.
- When an already-pending head moves, `requestReviewRereview` stamps
  `head_wait_started_at` without changing the original `reviewed_at` discovery
  timestamp or creating a re-review marker. Same-head polls retain the wait
  start. Review-cycle resets clear it and anchor the next wait to
  `rereview_requested_at`. Gemini credential saturation compares this durable
  wait against 480 seconds for first-pass or 900 seconds for re-review; a spill
  logs `reason=review-max-wait` (depth-triggered spills retain
  `reason=queue-depth-pressure`). Every past-bound PR can spill at its next
  admission point, bounded by alternate reviewer and credential capacity rather
  than the depth lever's per-tick spill count. Reservations and refunds remain;
  age spills do not consume or replenish the pre-bound depth budget.
  The existing max-wait environment overrides
  can set either bound to zero to disable it.
- `malformed` is intentionally sticky.
- Review prompts carry repository grounding guidance at every stage, including
  bounded final reviews. Production PR review context includes positive path
  evidence fetched from the requested immutable head's Git tree, once per pass
  and repeated in every chunk. The inventory reserves at most 16 KiB for path
  lines, prioritizes changed paths, and explicitly marks incomplete coverage;
  unavailable evidence or omissions from partial inventories never establish
  absence. Absence findings require
  exact-head tree or verified-checkout evidence. PR scope prose and rename
  records cannot establish global absence, and app validator contracts must be
  read from the app at that head. These are evidence requirements, not changed
  severity thresholds or a postprocessing waiver for findings.
- Reviewer claim and process deadlines apply `reviewer.ceiling_max_seconds`
  (default three hours) after load scaling and budget composition. Historical
  oversized claims are bounded from their original start during selection and
  reattach. When GitHub PR state is unverified, a valid persisted lease within
  that ceiling takes precedence over the recorded or nominal timeout.
  No-progress watchdogs use model output/stream evidence, bounded by
  `reviewer.no_progress_timeout_ms` (default 15 minutes) and the same ceiling;
  diagnostic stderr neither satisfies first-output detection nor extends model
  patience when stdout-only progress is enabled, including file-backed capture.
  Claude/Codex and agy stream-json select stdout-only evidence; native Gemini
  JSON and agy plain-print retain stderr progress. Streamed model budgets reserve
  five minutes inside the wrapper/claim envelope for posting. Lease and reattach
  helpers accept scoped `env` records, defaulting to `process.env`. Existing
  `reviewer-stalled` session-fenced release and typed `github-budget-deferred`
  reset holds remain budget-neutral. Process identity, confirmed drain, posted
  review recovery and retry caps retain their authority.
  The native reviewer wrapper returns a reserved exit status for a typed local
  model stall, independent of the retained diagnostic tail. The reconciler
  checks for a posted review on the exact dispatched head before marking a
  confirmed operator cancellation `failed` with `[cancelled]` evidence and
  charging an attempt. Unattributed signals and daemon shutdown remain
  recoverable. Same-head automatic failure recovery excludes operator
  cancellations.
- GEMTIMEOUT-01: Gemini claims persist a single-call process timeout plus
  preparation/posting slack. A validated chunk plan extends only the matching
  active, open session's timeout and lease, before its parent timer is extended.
  Deadlines measure total time from process start, are scaled once through the
  per-call budgets, and cannot exceed the unscaled chunk cap or timer limit.
  Gemini chunk budgeting allocates each chunk the smaller of the requested load-scaled call
  budget and its static equal share of the cap after existing chunk/process slack.
  Explicit call allocations clamp agy print time to allocation minus 30 seconds
  (one-second CLI floor); the call abort timer still bounds preparation/retries
  and allocations below 31 seconds. Unused shares are not redistributed, and
  preparation consumes the fixed five-minute preparation/posting reserve.
  The unconstrained `requiredMs` remains diagnostic; `timeoutMs` is the allocated
  chunk-loop budget. A cap too small for one millisecond per chunk and both
  slacks retains terminal `reviewer-chunk-budget-exceeded` (exit 77), with
  `minimumCapMs` sizing evidence. No reviewer, verdict or merge gate is waived.
  Orphan reconciliation and detached reservation expiry read the persisted plan
  budget; no lifecycle state or recovery cap changes.
  Detached reservation expiry uses this database budget only for Gemini;
  Codex and Claude reservations retain their streamed process ceiling rather
  than the legacy claim timeout, including after watcher restart.
- An initial reviewer size refusal uses reserved CLI code 76 and bounded
  `reviewer-prompt-too-large` recovery. In-attempt recovery sizes and tries the
  raw diff, summarises declared generated files and verified pure moves on a
  typed size refusal, then chunks remaining code as needed.
  Exhausted recovery exits 77, retains the refusal reason and uses the existing
  operator handoff and alert. Only typed errors select these size outcomes;
  model-output previews cannot select them. Transient chunk errors retain their
  usual recovery path. A new head or operator retrigger re-arms exhausted recovery. See the
  [prompt budgets](operational-behaviors.md#oversized-reviewer-prompts) for override knobs.
- An Antigravity model refusal (`reviewer-model-unavailable`) queues the
  `reviewer.model_unavailable` operator alert with the refused model and full
  offered-model list. Gemini immediately tries its configured eligible
  cross-model fallback, preserving the logical round budget. If no fallback
  can run, the delivery row settles as terminal `failed` on that head, even
  with lease recovery or a coincident upstream outage. Model refusals are
  excluded from automatic infrastructure retries. Update the configured model
  and use `npm run retrigger-review` to re-arm the same head; a new head uses
  the normal failed-row re-arm path. Subprocess failure messages retain full
  multiline stderr so leading notices cannot hide the diagnostic.
- A `failed` row is not reset by a standalone sweep. When the watcher
  rediscovers an open PR whose head differs from `reviewer_head_sha`,
  `requestReviewRereview` atomically archives the entire failed row in
  `review_failure_archive`, resets it to `pending` with `review_attempts = 0`,
  clears `failed_at` / `failure_message` and spawn evidence, and records the
  new `revision_ref`. This occurs before dispatch admission; a refused admission
  consumes no attempt. The reset is gated on the observed failed head and never
  overwrites a live claim. See [Review Failure Archive](data-model/review-failure-archive.md)
  for queries and retention. A reset refusal or exception is logged and deferred.
  On the same head, failure evidence remains until an eligible replacement wins
  `stmtMarkAttemptStarted`; exhausted or non-recoverable failures stay terminal
  and enter the operator-blocked no-progress lane with a deduplicated alert.
  Lane persistence failures are logged without aborting the subject loop.
- A stale-head post refusal releases the dispatch session's claim to `pending`
  without charging `review_attempts`. CLI exit 75 requires an anchored
  `[stale-review-head]` diagnostic to classify as stale churn; ordinary EX_TEMPFAIL
  retains its failure classification. If the session release misses, the
  no-charge fallback requires a `reviewing` row on the stale head with no session
  UUID. A replacement session, including one on the same head, is never released.
- A `cli-resolution-transient` failure means executable resolution failed before
  the reviewer ran. Resolution itself retries once with load-aware deadlines.
  Settlement records the existing PR-level cascade backoff and releases the
  matching session to `pending` without charging review or infra recovery
  attempts while `consecutiveTransientFailures < CASCADE_FAILURE_CAP` (five).
  At that threshold it uses the existing bounded `pending-upstream` recovery.
  It never isolates the identity or records a credential outage; route selection
  does not select an auth fallback for it. Health reports its own failure class.
  Failed pass-journal entries with this class also spend no hard review-attempt
  ceiling units: the durable cascade deadline owns retry pacing (1, 2, 4, 8,
  then 15 minutes). Otherwise a recovered CLI or newly selected reviewer could
  win the claim and immediately release it at a fuse spent before any reviewer
  ran. Running, completed, cancelled and ordinary failed passes retain their
  existing ceiling accounting.
- Fresh transient reviewer failures (`cascade`, PR-local `oauth-broken`,
  `provider-overloaded`, `reviewer-timeout`, `launchctl-bootstrap`,
  `daemon-bounce`, `agy-identity-unavailable`, where no agy reviewer identity
  could be leased, or a leased identity's workspace extract kept failing
  transiently through its bounded retries, and no reviewer ran (CCX-08), and
  `infra-runtime-missing-library`, a reviewer process that
  died in dyld with `Library not loaded` because a Homebrew upgrade moved the
  host node's dylibs) settle
  directly to `pending-upstream`, increment `infra_auto_recover_attempts`, and
  resume when the reviewer lane/routing tier recovers; they intentionally do
  not pass through the `failed` compare-and-swap recovery claim. Legacy or
  explicitly terminal infrastructure-class `failed` rows (`cascade`,
  `provider-overloaded`, `reviewer-timeout`, `launchctl-bootstrap`,
  reviewer-spawn `oauth-broken` including untagged GitHub credential-rejection
  messages such as `gh: Bad credentials (HTTP 401)`, `quota-exhausted`,
  `infra-runtime-missing-library` (tagged, or a legacy row whose stored stderr
  carries `dyld[...]: Library not loaded`), and
  `reviewer-command-failed` with an explicit tag or legacy `[unknown] Command failed...` evidence) use the
  dedicated claim path that atomically promotes the row to `reviewing` and
  increments `infra_auto_recover_attempts` only if the row is still the same
  failure message classified by JavaScript (`failure_message IS ?`). SQL never
  re-decides recoverability. Lease-released same-head `pending` rows with
  infrastructure-class terminal evidence use that same dedicated claim only
  when their `failed_at` and `reviewer_head_sha` still match the row observed by
  the watcher.
  `quota-exhausted` is held until the provider reset window clears before that
  claim is attempted: the watcher prefers
  `quota_reset_at_utc`, falls back to parsing the tagged `failure_message`, then
  falls back to a fixed window anchored to `failed_at` / `last_attempted_at`.
  Automatic Grok fallback and always-on base selection may bypass this hold
  only for a row attributed to the recorded replaced primary; a Grok-attributed
  failure retains its hold. Gemini spawn-quota retries apply the same row-quota
  Grok layer before AFH provider grounding. Both paths retain reviewer
  exclusions, family refusal, operator pins and the existing claim CAS.
  `quota-probe-unavailable` records an unstarted preflight refusal of a
  credit-capable account. The matching session claim returns to `pending` with
  ordinary cascade backoff. The skipped pass and backoff identify the selected
  family. Settlement records neither a provider reset nor a credential outage
  and spends neither review nor infrastructure attempts. Only the typed
  `skipped` pass is exempt from the hard review-attempt ceiling. At spill selection
  the same refusal can invoke the existing AFH fallback before the pool
  reserves capacity for the final route. A launch-time refusal releases pool
  admission capacity as undispatched and refunds a reserved spill once.
  Successful settlement commits a reserved spill even when its runtime adapter
  omits the process-start callback.
  `oauth-broken` also maintains a model-scoped outage file under
  `data/reviewer-credential-outages/` after failures hit the distinct-PR
  threshold. That preflight hold parks further spawns for the affected model
  until the file's `nextProbeAt`, then records a fresh probe reservation and
  lets one normal reviewer attempt through as a recovery probe. Once this
  model-wide outage is active, the first two failed OAuth probes record fresh
  evidence with the outage-transient marker without incrementing
  `infra_auto_recover_attempts`. The third failed probe exhausts the model hold;
  subsequent failures charge each PR's bounded infrastructure recovery budget.
  Promotion preserves the existing budget. Rows parked before the
  outage threshold are promoted to the outage marker only while they are still
  open, lease-free `pending-upstream` rows. A successful probe clears the outage
  and re-arms only open, lease-free `pending` / `pending-upstream` rows parked
  with that outage-transient marker even if their reviewer route changed;
  in-flight `reviewing` rows and terminal
  `failed` evidence are not rewritten.
  `provider-overloaded` preserves HTTP 529/backend capacity failures separately
  from generic `cascade` so pipeline health can report provider instability
  without burning the normal review attempt budget.
  The file-backed cascade hold in `data/cascade-state/*.json`
  (`nextRetryAfter`) is ALWAYS the PR-level exponential backoff
  (`1, 2, 4, 8, 15` minutes, clamped at `CASCADE_FAILURE_CAP`) measured from the
  failure timestamp. A provider-reported reset (a quota reset window, an outage
  signal's suggested retry) never sets that hold in either direction: a long one
  would strand the PR against *every* eligible reviewer even when an uncapped
  one is idle, and a short one would let the PR tight-loop below its own
  backoff. The provider's estimate is mirrored into the same file as
  `providerRetryAfter` for diagnosis only — recorded whenever the failure
  carried a provider hint, including when it coincides with the computed hold,
  so the key's absence means exactly one thing: the failure reported no
  provider reset. It is never inherited across failures (each write replaces
  the whole file), so a stale quota window can never be attributed to a later,
  unrelated failure class. The failure timestamp that anchors the hold is
  accepted either as an ISO-8601 string or as epoch milliseconds; an unusable
  one (unparseable, `null`, or outside the representable `Date` range) anchors
  on `now` rather than throwing inside the failure-settle path, and
  `lastFailureAt` is always written as a parseable ISO-8601 string because
  `review-pipeline-health` republishes it verbatim as `since`.
  The flat `transientFailureBreakdown` remains the reviewer-agnostic PR-level
  hold counter. Route selection uses `transientFailureBreakdownByModel` for
  model-specific fallback decisions, and in mixed old/new state charges a model
  only for its attributed count plus the flat-map remainder not already
  attributed to any model.
  Provider-scoped suspension keeps its
  own gates — `reviewed_prs.quota_reset_at_utc` for the `quota-exhausted` hold
  above, and the `hq fleet quota status` provider gate — which block just the
  capped classes.
  `deploy-wedge` rows are recorded as `pending-upstream` when main-catchup is
  frozen or its outage state file is unreadable; malformed JSON in
  `main-catchup/.state.json` is treated as `state-unreadable` and pauses reviews
  without consuming `review_attempts` or crashing the watcher.
  For `reviewer-command-failed`, the watcher first uses the persisted reviewer
  session/start evidence to query GitHub for a matching reviewer-bot review
  posted after the failed attempt started. If one exists, the watcher marks the
  exact inspected row `posted`; that reconcile CAS accepts both explicit
  `failed` rows and lease-released same-head `pending` terminal failures. If the
  proof cannot be performed, the row remains in its current terminal-failure
  status rather than retrying. Once the counter reaches the cap, failed rows
  stay `failed` for operator inspection. Lease-released same-head terminal
  failures that are still `pending` when their cap is exhausted are finalized to
  `failed` without incrementing the attempt counter, so the evidence is visible
  and the row stops being selected as pending work. The counter resets after a
  successful posted review or an intentional re-review re-arm.
  `forbidden-fallback`, `failed-orphan`,
  `malformed`, inactive repos, closed/merged PRs, undiscovered PRs, active
  watcher drain, and active follow-up jobs are not auto-recovered by this path.
- The poll-time reviewer-pass timeout sweep is a recovery path for aged
  `reviewer_passes.status='running'` rows, not just a metric cleanup. When the
  matching `reviewed_prs` row is still `reviewing`, the sweep releases the
  durable claim only if the row still matches the pass's reviewer
  session/start/head evidence, then records the same `reviewer-timeout`
  `pending-upstream` shape and `infra_auto_recover_attempts` accounting as the
  normal transient failure path. A pass metadata `reviewerSessionUuid` must
  match when present; older pass rows without that metadata can match by same
  head plus a pass start at or after the durable claim start. If the infra cap
  is already exhausted, the matching `reviewing` row is marked `failed` with
  timeout evidence instead of being re-armed. A stale pass whose PR row no
  longer matches the active claim is left running so the mismatch remains
  visible and cannot mask a newer in-flight reviewer.
- **Quota re-arm surface (`bin/quota-rearm.mjs`).** Operators can run
  `npm run quota-rearm -- --repo <slug> --pr <n>` to release a stuck
  `quota-exhausted` failed row after verifying the provider window is clear. A
  successful re-arm moves the row to `pending`, clears `failed_at`,
  `failure_message`, `quota_reset_at_utc`, and reviewer lease/session fields, and
  resets `infra_auto_recover_attempts` to `0`. The command refuses missing rows,
  non-open PRs, `reviewing` rows, already pending rows as a no-op, and non-failed
  statuses such as `posted`, `malformed`, `failed-orphan`, and
  `pending-upstream`. `--force` bypasses only the quota-evidence check on an open
  `failed` row; it does not authorize rewriting posted reviews or unrelated
  statuses. The SQL update is a compare-and-swap against the failed row that was
  read, including stable failure/session fields, so concurrent watcher/operator
  changes surface as `state-changed` instead of clearing newer evidence.
- **Posted-orphan reconcile surface (`bin/reconcile-posted-orphans.mjs`).**
  Operators can run `npm run reconcile-posted-orphans -- --root <path>` for a
  read-only scan of open `failed-orphan` rows. The command looks for a
  reviewer-bot GitHub review on the stored reviewer head submitted at or after
  the stored reviewer start; when that timestamp is missing or corrupt, it falls
  back to `last_attempted_at`, and when neither timestamp is parseable it
  refuses the row instead of widening the lower time bound. A missing stored
  reviewer head is recovered from the matching GitHub review's `commit_id`;
  at least one head must be non-empty at settlement, and a known stored head
  must agree with a supplied GitHub head. Recovery scans `pending` rows too. Add `--apply`
  to CAS the still-open row, matching the inspected session and prior head with
  null-safe equality, to
  `posted`, clear orphan failure evidence and the reviewer lease, reset
  `infra_auto_recover_attempts`, and link the matching reviewer pass to the
  GitHub review artifact when the pass can be safely promoted, including a
  reaped failed pass whose same-head GitHub review proves it posted. It does not
  mutate closed/merged PR rows, stale-head reviews, unrelated statuses, or pass
  artifacts already linked to a different PR. If the PR has a blocking review,
  this transition is operator-visible: the adversarial gate changes from the
  `failed-orphan` anomaly success projection to the real review verdict
  (`blocking-review`).
- **Cancellation surface (`src/review-cancel.mjs`).** Use `node src/review-cancel.mjs --repo <slug> --pr <n> [--signal SIGTERM] [--allow-status <comma-list>] [reason]`. The default source status is `reviewing`. `--allow-status` accepts `reviewing`, `posted`, and `failed`. A bounced `pending` or `failed` claim can retain a live process. The watcher first restores the verified claim to `reviewing`, after which native cancellation also checks the exact reviewer launch arguments and re-reads the claim before signalling.
  - **`--allow-status posted`** covers the **post-merge race** observed 2026-05-30: a prior attempt's row had already transitioned to `posted` while the watcher had re-spawned a retry whose subprocess outlived the PR's own merge.
  - **`--allow-status failed`** covers a draining subprocess whose error already flipped the row to `failed`, such as a timeout with cleanup still in progress. Infrastructure retries use the dedicated bounded recovery claim. The CLI checks the process start time before signalling and re-fetches a failed row on `identity-unconfirmed` to surface a concurrent transition.
  - **Audit channel.** The cancellation receipt at `data/review-cancellations/<repo>-pr-<n>-<utc>.json` records the source `review.status`, the resolved `result`, and any `postSignalState` snapshot if the row transitioned mid-cancel. This receipt directory — **not** the SQLite row — is the canonical audit trail for cancels: `cancelActiveReview` runs read-only against `reviewed_prs` (`query_only = 1`), so a successful cancel against a `posted` or `failed` row leaves the row state unchanged. To find historical cancels for a PR after the fact: `ls data/review-cancellations/ | grep -F "pr-<n>"`, then read each JSON to see the source status, requestedBy, requestedAt, reason, and signal outcome.
- `failed-orphan` is intentionally sticky except for two bounded recovery paths.
  First, if the watcher or `npm run reconcile-posted-orphans -- --apply`
  proves that the reviewer bot already posted a same-head GitHub review at or
  after the durable reviewer start, it marks the row `posted` without requiring
  lease expiry or proof that the reviewer process group is dead. A live,
  identity-matched reviewer that has already posted remains the owner of its
  completion path: the watcher leaves it `reviewing` so the reviewer can link
  its own pass artifact and queue its own remediation follow-up after the GitHub
  post. The manual `reconcile-posted-orphans -- --apply` path is the recovery
  surface when the original reviewer is no longer available; it links the pass
  artifact, queues or dedupes the recovered follow-up remediation, and only then
  commits the `failed-orphan -> posted` compare-and-swap. If follow-up queueing
  fails, the row stays `failed-orphan` so the same command can resume. Once a
  row is posted, the adversarial gate follows the actual posted review verdict
  instead of the orphan-anomaly projection. Second, the bounded
  auto-reclaim path may re-arm a failed-orphan only after its persisted reviewer
  lease expires, the infrastructure recovery cap has room, and the watcher can
  prove the original reviewer is no longer live: either the process group is
  gone or the PGID is now occupied by a command line that does not contain the
  stored `reviewer_session_uuid`. The sticky set still includes missing
  launch-time timeout metadata on legacy rows, reviewer liveness probes whose
  `ps` session check is unknown, live PGIDs without a stored
  `reviewer_session_uuid`, live PGIDs that survive the bounded SIGTERM/SIGKILL
  recovery loop without a proven posted review, and non-transient GitHub probe
  failures that prevent safe orphan classification. Missing session UUIDs and
  transient `ps` failures are treated as unknown liveness and do not reclaim.
  Transient GitHub probe failures such as timeouts, rate limits, and 5xx
  responses leave the row in `reviewing` so the next watcher tick can retry
  instead of creating a sticky operator-only row. Manual recovery remains:
  1. Inspect the GitHub PR. If a same-head review was already posted by the reviewer bot, run `npm run reconcile-posted-orphans -- --apply --limit <n>` and verify the row moved to `posted`.
  2. If no orphan review is present, run `npm run retrigger-review --repo <slug> --pr <n> --reason "verified no orphan review"`. The reset clears the sticky state and re-arms `pending`.
- With reviewer lease recovery enabled, each proven-dead `reviewing → pending` re-arm increments `infra_auto_recover_attempts`. After three automatic re-arms, another dead session is quarantined in sticky `failed` with `[reviewer-lease-recovery-cap]` evidence instead of returning to `pending`; a successful posted review, intentional re-review re-arm, or superseding PR head resets the counter. This bounds deterministic reviewer crash loops while preserving automatic recovery from transient watcher bounces.
- Steady-state recovery does not touch a newly claimed row merely because
  `reviewer_started_at` and `reviewer_pgid` are still empty. The watcher now
  distinguishes proven pre-spawn failure from ambiguous runtime launch evidence.
  Missing builder context in the runtime record falls back to durable
  reviewer-pass metadata matching the claim's session UUID; unrelated sessions
  cannot supply it. An unresolved builder is launch uncertainty, not a family
  refusal. Process adoption and the null-PGID guard precede family classification;
  a known refused pair still becomes sticky before posted-review settlement.
  A discovered posted review also requires verified eligible builder context
  before either the runtime pass or delivery row can complete; unresolved
  identity becomes `failed-orphan` for operator inspection. This applies with
  or without a persisted PGID. Without a posted review, expired unresolved
  launches follow ordinary bounded recovery, including the existing `failed`
  disposition when the automatic recovery cap is exhausted.
  A row with no run-state record and no historical `reviewer_started_at` is
  guarded by the null-PGID launch grace window
  (`DEFAULT_NULL_PGID_LAUNCH_GRACE_MS`, 60 seconds by default) from
  `last_attempted_at`; after that grace expires, the watcher may probe GitHub
  for a posted review on the current head and, if no review exists and the
  recovery cap has room, settle any run-state as `cancelled` and re-arm the
  SQLite row to `pending`.
- A row with a durable `launching` run-state is not the same as a missing
  run-state record. The adapter has already written runtime launch intent, and a
  watcher bounce after fork but before PGID persistence can leave the detached
  reviewer alive but unadoptable. Null-PGID `launching` rows therefore wait the
  persisted reviewer timeout before GitHub probing/re-arm, preserving the
  duplicate-spawn guard for slow reviewers whose PGID was not captured.
- Null-PGID rows with terminal run-state records (`completed`, `failed`, or
  `cancelled`) have no timeout guard; they are reconciled immediately on the
  next watcher pass. Null-PGID rows with active/legacy runtime records still use
  the persisted `reviewer_timeout_ms` fallback (or the configured reviewer
  deadline) before recovery, preserving the conservative wait for sessions that
  might represent a watcher bounce after fork. `last_attempted_at` anchors only
  the local null-PGID grace window. If null-PGID recovery must probe GitHub and
  no historical `reviewer_started_at` timestamp is available, the GitHub lookup
  omits its lower time bound so a current-head review already posted by the
  orphan can still be recovered despite local/GitHub clock skew.
- A `[daemon-bounce]` `failed` or `pending` claim with a retained group blocks
  admission until the persisted reviewer timeout or one-hour fallback if the
  group's liveness or identity is unverified or the PR head moved. This deadline
  also applies when liveness becomes unknown during the launch-identity probe.
  Expiry yields to bounded bounce recovery. `cli-direct` records the subprocess
  spawn time after preflight. The watcher restores the original claim to
  `reviewing` only when the current head, row, durable run, and group leader agree.
  The group leader must match the recorded start time and carry the exact repo,
  PR number, head, and session in its reviewer arguments. Bounce cleanup rechecks
  that full launch identity before each signal. Adoption preserves
  the failure evidence and both counters. A reused group or inconclusive probe
  grants no authority to adopt or signal.
- After an adopted reviewer exits, the watcher and the pending-bounce recovery
  path reprobe GitHub immediately and after 500/1500/3000ms
  for the original reviewer bot's exact-head review since session start. A late
  post persists the exact-head review body, verdict, and GitHub artifact ID in
  the session's matching reviewer pass and queues or deduplicates its follow-up
  before committing the session/start/failure/head-guarded posted transition.
  Capture or handoff failure rolls back SQLite settlement so recovery can retry;
  an already-written follow-up is deduplicated on replay. Confirmed death with no
  post permits a dedicated bounded bounce claim matching the inspected session,
  start time, failure timestamp, and head on both failed and pending rows. These
  values travel through admission and queued dispatch; a changed claim loses the
  CAS without clearing the replacement session's evidence or charging an attempt.
  Legacy bounce claims without a retained process handle use the existing bounded
  evidence hold and infrastructure claim. The hold uses the persisted timeout
  or the one-hour fallback anchored to failure/start/attempt evidence. Nullable
  claim fields use exact NULL-safe CAS equality. A failed GitHub probe defers
  recovery without spending an attempt or clearing the original evidence.
- Overdue orphan auto-retry is deliberately narrow. The watcher only attempts it when the row persisted the original launch timeout and an authoritative reviewer spawn timestamp, the orphan age exceeds that persisted timeout from the actual subprocess start, the process group is confirmed dead after the bounded recovery loop, and GitHub is reprobed over a short delayed window with no late review found. That same steady-state recovery path also settles the runtime reviewer run-state ledger before the SQLite row flips terminal. Any ambiguity falls back to sticky `failed-orphan` instead of launching a second reviewer.
- Re-review does **not** happen because of prose. It happens because reconciliation resets the row to `pending`.
- A PR can move from `posted` back to `pending` only via explicit recovery logic or a valid rereview request.

---

## 2) Follow-up remediation queue state machine

Source of truth:

```text
data/follow-up-jobs/
  pending/
  in-progress/
  completed/
  failed/
  stopped/
```

Directory = state.

Broker-backed remediation uses the existing `in-progress` to `pending`
transition when a bounded publisher-broker `/readyz` probe is unready.
`credential-broker-unready` retains the job and round with exponential
`retryAfter`. An exited credential-only publication failure can use that same
transition without a round charge when a current publisher artifact, validated
blocked reply and unchanged authoritative head prove the outage. Retry history
records `credential-refresh-unavailable`, `infrastructure-failed` and the saved
commit/workspace; local retries resume preserved work. Independent failures,
lease rejection, cancellation, lifecycle stops and unknown evidence retain
ordinary accounting. Existing ownership gates still precede dispatch.

An alternate-owner Git authorization refusal records
`remediation-owner-auth-hold`. An unspawned claim follows the existing
`in-progress` to `pending` transition with a five-minute retry. An exited
publisher refusal follows `in-progress` to `stopped` while retaining the
unpublished commit and workspace. Neither transition authorizes re-review.

Grok subject refusals before spawn or after an assignment handoff transition
from `in-progress` to `stopped` with `subject-refused`, a never-spawned worker
and an operator-owned correction/retrigger action. They create no quota hold
or automatic retry loop. Explicit retrigger retains the existing round cap.
No lifecycle value or existing smoke promise changes.

REMEDBRANCH-01: `pending` jobs can carry the explicit `branch-unresolved`
hold in `branchResolution`. Creation attempts one bounded PR-head lookup; the
claim owner retries after 60 seconds without incrementing the round or spawning
a worker. Three failed lookups including creation transition to `stopped` with
`branch-unresolved`; only explicit operator requeue resets the attempt budget.
Legacy holds count as one prior failure. Settled clean reviews bypass these
holds entirely. A resolved branch releases the hold. Both local and HQ worker
paths require a branch, and the guarded publisher can hydrate historical branchless
metadata from PR identity.

An exited worker reporting a retained commit that could not publish transitions
to `stopped` with `committed-unpublished`, retaining `unpublishedWork` and the
workspace beyond terminal TTL. The PR comment names job/commit and the gate
reports publication failure, without asking for an operator verdict on findings.
The guarded publisher's current-attempt sidecar preserves auth,
broker and stale-lease refusals after worker exit. A proven credential-only
broker refusal, including a job-bound sidecar,
returns to pending uncharged after thirty seconds through the existing refund
contract. Auth refusals and broker refusals that do not qualify for that refund
stop with `remediation-owner-auth-hold`; a stale lease stops with
`remediation-publication-stale-lease`. A guarded push rejected with an
authentication error such as HTTP 401 can retry once with a fresh credential
for the same route and exact lease. HTTP 403 and branch protection refusals
go directly to the hold. The stop reason includes the redacted stderr tail
and available HTTP status and exit code. The job retains the exact local source
and lease for owner recovery, with a verified bundle when available. Until
exit is proven, the worker retains custody. HQ `hq-dispatch-not-found` liveness
is exit proof; unknown dispatch evidence remains fenced. A preservation refusal
also precedes reply handling for manual-inspection workers. A missing or invalid
reply cannot complete the round. The hold starts no new remediation or re-review.
Refusal observation and empty-diff settlement live in
`src/remediation-publication-refusal.mjs`; the daemon invokes that helper before
ordinary reply reconciliation. This extraction preserves the lifecycle and smoke promises.
In a managed HQ PR update, the launch lease binds both the open PR and the
receiving branch. A live PR head change or receiver lease miss uses the same
stale-lease transition. A pre-write local candidate mismatch refuses the
write. When a managed transport retry reports a changed candidate or
destination, the publisher reads back the exact branch ref. A missing or
different head outside the lease and candidate is stale. Other observations
leave publication unproven for independent recovery. Stable authorization
refusals retain their existing hold.
Workers validate draft replies before writing the canonical artifact. In a
final Comment-only round, proven publication with only pending CI uses a
`partial` reply with a `pending-ci` operational blocker and no re-review
request. Request changes rounds with findings addressed request re-review,
which waits for exact-head CI. A final-fix-all handoff still
requires independent proof of the live head, produced attestation, source
finding coverage, and the CI state for that head.
REMPUBPROOF-01: structural replay proof accepts a live rebased head containing
every worker patch. Failed current-head CI can recover that stopped job under
the queue lock, bound to its source digest and live head. Validated final-round
completion moves to `completed` with hammer ownership; other replies requeue
only within the remaining round budget. Recovery clears publication debt and
retains the previous stop as audit evidence; it never refunds a spent round.
Unknown, missing or partial publication retains its debt. Exhausted ordinary
recovery escalates explicitly without another round.
HQ publication requires the launch owner's selected repository under its
registered worker slot and agreement between the durable job, live PR and
destination ref. A failed terminal write preserves the source job. Publication
leaves signed source-policy evidence and reviewer findings to their existing gates.
Native publication verification requires an exact destination ref observation after native push
success. Transient read failures may retry within the original read budget.
Authentication or access refusal during verification retains publication debt
with a specific diagnostic. The native runner preserves group escalation after
command exit during cancellation and preserves the command's actual exit
status for publication classification.
Observe mode records paths outside the original PR diff for review and
retains unadmitted paths across rounds. Both modes refuse protected CI and
hook paths beyond the original scope. Enforced publication refuses `remediation-scope-exceeded` when
outgoing changes or carried paths reach beyond the original PR paths, final-review citations,
regular test or fixture files on the PR base named by exact-head failed
required CI output or failure annotations, and repository-paired
companions. A matching exited-worker refusal records the
paths as follow-ups on the failed job. Hammer and closer check the same scope
before their API or Git write, rechecking before each API mutation. Local
validation receipts and whole Actions logs never grant scope. Follow-up
disclosure independently recomputes admissions; the worker sidecar only triggers
that read. These evidence changes preserve lifecycle states and transitions.
Ordinary Hammer uses the registered
`validation-failed` stop and includes the paths in the no-merge result.
Custody uses that stop after recording the refusal durably.
Unavailable required CI evidence produces `remediation-scope-unproven`.
Hammer uses `publish-head-read-failed` and custody keeps the candidate without
a refusal. On a matching live lease, follow-up reconciliation uses its
existing bounded transient retry transition.
REMEDIATEEXEC-01: watcher closure reconciliation requeues locally without network
publication. Recovery supplied with an explicit worker environment can publish
a verifiable retained checkout owned by the current uid before another round.
An unpublished or execution-failed terminal round with findings transitions
to `pending` once per head/round while ordinary budget remains; existing
backoff and spent-round accounting survive. A scope refusal preserves the
refused paths on the retained work and uses the same bounded transition.
Missing initial follow-up work remains with the reviewer-pass
reaper, which has the persisted review-mode and PR-wide budget evidence.
Live queue owners and closer leases fence recovery.
At an eligible terminal execution or budget stop's round ceiling, shared next-action selection and the
read-only rescue budget projection select the hammer even with blocking
findings. Exact-head terminal budget evidence also arms repair after failed
dispatches without counting them as completed worker rounds. This grants
repair ownership, never merge permission. Operator holds,
safety refusals, closure-handoff jobs, lifecycle stops, strictness and merge predicates are unchanged.
Concurrent admission observes the same job's in-place `max-rounds-reached`
reclassification at the proven head and reports budget exhaustion, preserving
operator escalation. This diagnostic adds no state or transition; the reviewed
admission source projection is refreshed and existing smoke promises are unchanged.
Recovered final completion retains the ordinary reply comment as durable delivery
debt and registers its retry index; admission repairs a missing index while that
comment remains unposted. Existing completion and delivery states are unchanged.

### Main states

| Queue state | Meaning |
|---|---|
| `pending` | waiting for operator to consume |
| `in-progress` | claimed/spawned round exists |
| `completed` | round finished and rereview request was accepted |
| `failed` | launch/reconcile/artifact failure |
| `stopped` | bounded terminal stop |

### Transitions

```text
pending
  │
  ├─ follow-up:consume
  ▼
in-progress
  │
  ├─ worker still running during reconcile
  │    └─ in-progress
  │
  ├─ launch failure
  │    └─ failed
  │
  ├─ legacy job base branch cannot be proven
  │    └─ failed (base-branch-resolution-failed)
  │
  ├─ reconcile sees missing/invalid artifacts
  │    └─ failed
  │
  ├─ reconcile sees valid rereview request and contamination audit passes
  │    └─ completed
  │
  ├─ reconcile sees valid rereview request but contamination audit fails
  │    └─ failed (branch-contamination)
  │
  ├─ reconcile cannot complete contamination audit (fetch/cherry error)
  │    └─ failed (branch-contamination-audit-error)
  │
  ├─ reconcile sees no durable rereview request
  │    └─ stopped (no-progress)
  │
  └─ operator stop
       └─ stopped (operator-stop)

completed
  │
  ├─ comment-only final-round hammer handoff
  │    └─ completed (CI admission and requeue preserve the round)
  │
  ├─ ordinary round requeue
  │    └─ pending
  │
  └─ max rounds guardrail trips
       └─ stopped (max-rounds-reached)

failed
  │
  ├─ operator requeue
  │    └─ pending
  │
  └─ max rounds guardrail trips
       └─ stopped (max-rounds-reached)
```

For an unresolved `max-rounds-reached` stop, the adversarial gate posts
`success/remediation-stopped` with `operatorDecisionRequired=true`. This keeps
the operator alert and normal no-progress backoff active. AMA may still hand
the PR to a hammer, but only its own enablement, structural-hold, and cap
checks can establish whether that dispatch is possible.

When the consecutive nonblocking cap refuses a claim, the stopped job and
claim/consume result carry `finalCapResult` naming the operator's canonical
rescue action, the source review head and finding accounting. The stop reason
explicitly says no successor was dispatched. This evidence survives consumer
failure after the terminal move; polling cannot create a second result from the
removed pending job. It grants no live ownership or merge authority. Rescue
revalidates head, CI, conflicts and all custody before choosing a successor.
The canonical conflict route remains R10 (hammer); exhausted exact-head
findings use R14 (final hammer). Settled-clean reviews keep their existing
closure wake without another re-review.

### Important nuance

`completed` does **not** mean:

- PR merged
- code approved
- work finished

It means:

- this remediation round ended successfully
- the rereview request was durable and accepted, or the comment-only final
  round intentionally suppressed re-review and handed ownership to the hammer
- the watcher can pick the PR up again or route the final-round handoff

PENDINGCIOWNER-01: operational ownership uses the structured kind before prose.
A `pending-ci` entry without a declared non-CI operational code or a non-empty
human-input request is CI-owned unless the reply explicitly says approval is
required. Incidental mentions of approval leave ownership with CI. The complete
legacy CI-to-review follow-up sentence is still
accepted in `needsHumanInput`; appending an access request fails closed. Other
tagged kinds remain human-owned, and only untagged legacy entries use the prose
heuristic, ignoring explicit negated need phrases. Final-round completion still
requires independent publication proof and a matching CI probe without failures
before the existing hammer handoff. No states, durable fields or merge gates change.

---

## Rereview contract

The only normal rereview trigger is the remediation reply artifact:

```json
{
  "reReview": {
    "requested": true,
    "reason": "..."
  }
}
```

If that durable flag is absent or false, and no validated completion handoff exists:

- the queue does **not** fabricate another pass
- the job stops with `code = "no-progress"`

REMREPORTHUMAN-01: a validated reply explicitly reporting remediation complete
with only pipeline-owned waits uses the existing closeout decision and completed
transition. Pending CI belongs to CI, closure to the AMA closer, and queued
review to the review pipeline. Structured blocker kinds take precedence; narrow
legacy wait wording is accepted only without genuine human-input requests or
recognized failure evidence. The legacy “confirm CI, then request review”
sentence is a pipeline follow-up even in `needsHumanInput`. Review blockers,
unknown operational blockers and explicit
human input retain human-required reporting. The normal base/audit, CI admission
and refused-reset paths still apply; a genuine no-progress exit still stops.
Completed-job informational wait lines name the owner, including alongside a
human blocker. A stopped `no-progress` job instead tells the operator that its
verdict remains in place until a human re-arms or closes it.

That conservatism is intentional. A completed comment-only final round with
`finalRound = "comment-only"` and
`reReview.suppressed = "comment-only-final-round"` is an intentional hammer handoff, not a no-progress completion. Failed-CI admission returns
`ci-regression-hammer-owned` without requeueing it. Direct round requeue refuses
with an error before applying no-progress or round-cap stops. The job stays in
`completed/` with completed start/result edges for strict hammer provenance.
When a partial final Comment-only reply reports only pending CI, the job and
round retain the validated worker payload, including `reReview.requested =
false`. Reconciliation can complete the job after proving the exact worker
publication and corroborating the CI wait. The separate closeout decision
retains the exact-head CI observer until checks settle.

When failed CI requeues a settled advisory review on the exact reviewed head,
the work order adds the CI finding and stores the original review separately.
Stops for `stale-review-head` or `revision-superseded` cannot supply that
review for carry-forward. A completed native
follow-up can hand the original review to the closer when its attested live
commit directly follows the failed head or its exact ordered replay, and only
modifies existing tests or fixtures and optional change notes. The completed
reply accounts for failed CI with zero blockers, and the reconciler reads
pending or green CI on that exact head. It records the executed work order,
the worker's reply and the separate closure decision, without generating a review
intent from the worker's request. An ineligible advisory repair keeps its
ordinary route, including the existing handoff for a proven final push.
Explicit operator review, independent review requirements and existing custody
checks still take precedence.

A proven final publication with only CI observation debt takes the completed
transition even when the worker's check watch ends in HTTP 401 or the
reconciler cannot read the checks. The completed edge and original reply
remain durable. The watcher owns the exact-head check observation, and a
permission or policy denial with unknown checks names the operator for
recovery. An unrelated check head cannot supply this handoff.

If the flag is true, reconcile still runs the branch-contamination gate before resetting `reviews.db` back to `pending`. A contaminated branch does **not** produce a synthetic stop; it moves to durable `failed/` with `failure.code = "branch-contamination"` so operators have an audit trail and a retryable terminal record after they clean the branch.

Legacy durable jobs created before `baseBranch` was persisted are hydrated from GitHub before any worker prompt or reconcile audit uses the branch. If GitHub cannot prove the real PR base, the job fails with `base-branch-resolution-failed` rather than rebasing or auditing against `main` by default.

---

## MSM two-path merge authority (current)

The hammer's `waiting-on-main` terminal audit binds a reproduced local failure
to the live PR head and tested target branch SHA. Closure probes parked heads
at five-minute intervals and pages once per head after 25 hours from the first
observed wait, across releases and repeated stops. An active persisted hold
defers the successor's shorter deadline. That sweep shares the 25-hour page
if the hold remains active. Fresh branch advancement
records a reusable release to ordinary lease-aware admission. Each head can
receive up to two matching target-branch wait refunds. Further advancement,
including unrelated base changes, incurs ordinary attempt charges. A custody redrive that
parks this way retains its source bundle.
PR-specific validation and conflict failures can release to another closer
after the durable five-minute backoff. Exhaustion retains cap escalation when no
repair owner has custody. A cap-successor repair that ends at its original head
without publishing triggers its deduplicated alert on the retirement pass.
The repair CLI observes the same head-scoped latch for PR-wide budget refusals
and authorized above-cap operator replacements.

At the legacy closer's final gate, a confirmed conflict can yield the merge
lease and re-enter local replay, validation and exact-head publication. The
controller permits two such replays per run. A changed patch hands the new head
to independent review. A replay stopped at conflict markers or at the budget
records `needs-rebase-repair` for same-head closure recovery. Confirmed conflict
can enter closer dispatch. The daemon and queue executor require `MERGEABLE`.

Completed remediation publishes a priority event for the same posted-review
closure handler used by the regular poll. The watcher refreshes the subject
before evaluating it, including during an ongoing poll. The event changes
scheduling only. The shared decision, exact-head checks and closer intent and
lease fences still govern the transition to launch. See the
[dispatch latency runbook](RUNBOOK-ama-closure.md#remediation-completion-to-closer-launch).

An exhausted transient history read retains its class in audit `reasonDetail`
and uses registered `history-read-failed` for an uncounted deferral and the
watcher's inconclusive retry. A permanent history read failure produces a
counted stop with its classified reason and ordinary stop hold. Both retain
the fail-closed history gate. Non-history primary-change helper failures
still record a terminal failure audit.

During the hammer's outside-lease local validation, a selected CI-mirror
check can reuse successful GitHub Actions job evidence from the same head
when the repository explicitly maps the command to those jobs. The closer
runs uncovered checks through the existing validator and records the local
and CI-covered results before the normal merge gates. See the
[closure runbook](RUNBOOK-ama-closure.md#leasefair-01-fair-merge-lease-service).

A local validation socket budget refusal or a qualifying runtime socket
diagnostic records `harness-fault:socket-path` and returns exit 75. The
watcher treats it as a counted validation stop from the first occurrence.
Mixed socket and test output keeps its ordinary validation outcome.

Durable identity absence at a merge-ready exact head retains page ownership
with `daemon-identity-absent-parked` and no closer dispatch. The diagnostic reason
is written once per pass so its observation streak remains intact. Present but
unverified produced attestations return `invalid-produced-head-attestation` and
retain the fail-closed hammer handoff. The reviewed orchestration source
projection is refreshed; lifecycle states and existing smoke commands are
unchanged. See the [identity contract](RUNBOOK-ama-closure.md#worker-identity-unresolved-on-daemon-clean-merge).

Worker tenure changes scheduling and review provenance, not merge authority.
Watcher tenure review routing runs only when the effective
`worker_pool.tenure.enabled` is true (absent defaults to false). Disabled
routing performs no tenure reads. A failed enabled read skips tenure-specific
queueing for that poll and continues ordinary review and closure handlers,
warning per PR/head through a process-local 4096-entry LRU cache; evicted keys
may warn again. The failed result remains unknown in
closer suppression; it cannot certify an untenured exemption.
AMA reads the stable PR opener's launch through the public dispatch read model.
A missing `tenureId` retains the untenured path. Tenured remediator dispatches
use the native HQ transport with the PR alias; closer dispatches already carry
that alias and retain their configured merge-authority class and principal.
After a tenured PR's reviewed head changes, AMA queues independent exact-head
review instead of accepting HAM terminal-remediation certificates, closer
ownership, or carried review evidence as a no-re-review exemption. This also
covers publication before a stage completion receipt becomes visible.
The request records `previous reviewed head..current head` and preserves
attempt counters. An armed pending, pending-upstream or CI-blocked request at
the same head and range is read-only and retains its admission state.
Missing completion launch IDs and successful unindexed-stage reads retain
opener-based review routing; unavailable stage reads skip tenure queueing, and only an
identified same-tenure stage adds its harness family exclusion.
The normal claim CAS, live-writer admission, CI admission,
review-cycle cap and strict merge policy remain in force. Exhaustion cannot
turn a missing independent review into merge authority.

Typed GitHub limit evidence survives daemon merge exceptions and the metered
CLI stderr protocol into the existing retryable merge/dispatch paths. Generic
403 refusals remain permanent; prose alone cannot prove throttling. A known
scoped failure defers before synchronous execution regardless of disk state.
Lifecycle values, retry caps, lease rules and smoke promises are unchanged.

Automatic review defers an exact head owned by a live closer publication or
merge lease, including rebased worker commits without closer trailers. Publication
intent and exact mutation results are serialized with reviewer ownership reads;
a concurrent publication probe defers until its result is available. These are
scheduling reasons, not review or merge authority. Explicit operator re-review
remains available; unrelated pushes receive normal review. The tenure rule above
takes precedence over this automatic review suppression.

Merged lease release preserves its successful result if publication retirement
fails, warning on stderr. Retained publication custody still requires a live
running controller and expires after six hours.

The GitHub closing comment follows confirmed merge and lease release. It can be
delivered after scratch retirement using the native launch/run merge receipt, the
matching successful AMA attempt and fresh GitHub reads. The merge receipt is
reconciliation evidence until the helper records a confirmed GitHub comment ID.
GitHub confirmation succeeds even when writing that diagnostic record fails;
the helper returns the comment ID with `recorded: false` and a warning, and
recovery rereads GitHub before repairing the record without reposting.
An entitled recovery invocation can use the original launch and run IDs after
worker exit. The merge remains terminal throughout comment recovery.

An exhausted closer that confirms an open PR without merging enrolls a durable
PR/head successor request carrying the predicate's refusing review. The ordinary
pre-claim remediation cap uses the same request. The watcher admits at most one
existing final-fix-all work order for that head. A disabled or refused handoff
records `needs-closer`, alerts through closure-wait and retains the receipt for
later closure passes. A terminal final-fix-all result lets a strict exact-head
review with findings that selects hammer proceed through ordinary admission and
retry caps, including when failed CI is the repair reason. The receipt records `fallbackAt` to transfer deadline ownership to hammer across retry gaps and caps. Successor custody pages on
refusal; the watcher deadline sweep also escalates after 1800 seconds from the
original request if the receipt remains unenrolled on the same open head
without hammer fallback ownership, prior successful escalation or a live closer
dispatch or retry. A live closer, pending lease or unreadable PR or launch evidence backs off deadline probes for
five minutes across restarts. Successful delivery records `escalatedAt` and
ends deadline paging. Failed delivery remains retryable. Enrolled, escalated
and hammer-owned receipts get retirement-only probes at most daily. Confirmed
terminal or moved heads retire their receipts, and retired JSON is pruned after
seven days under its lock, which the sweep also unlinks. Poll updates do not extend the deadline,
and both observations share one page
latch. See
[successor records](data-model/closer-successors.md) and
[publication ownership](data-model/hammer-publication-ownership.md).
Exits before completing the close retain their existing bounded retry/refund
executor and cap alert; confirmed no-merge decisions and `no_work_done` take
the successor path after terminal cleanup and accounting.
If a receipt disappears before the locked read, requests recreate
`successor-pending`; settlement returns without dispatch or a refusal alert.

The builder final-fix-all lane may authorize primary-line reversals only with
its durable PR/source-head job owner and exact-commit produced attestation
matching that owner's launch and worker class. Worker-generated
`Reviewed-Head` and `Reversal-Authorized-By: <review> finding=N kind=...`
trailers retain the shared finding admissibility, strictness, ancestry and
region/content proof. Terminal/archived receipts preserve historical authority,
not live ownership. Both closer and daemon enforce this contract; a clean
re-review alone grants no reversal authority.
Final fix-all dispatch is HQ-only, including native mode and local health
failover. Stable work-order keys retain the same launch after enqueue response
loss. Reconciliation refuses a missing or mismatched canonical HQ workspace
manifest. SRE observes the next natural HQ launch and produced completion
receipt matching its durable job; existing historical owners remain responsible
for recovery.

At the final review-round cap, a latest exact-head Comment-only review with
known zero blocking findings and remaining non-blocking or demoted findings
gets one builder **final fix-all** work order before findings closure. The
existing follow-up queue and builder-tag worker sync with main, address every
finding and the PR's own red checks, validate and push. The work order uses
`closureHandoff.reason: final-fix-all`, `review: closeout` and the existing statuses.
It is claimable for exactly one round, independently of the spent ordinary
finding-round budget. Pending admission remains remediator-owned beyond the
ordinary pending-liveness grace; the PR closer-intent lock serializes enqueue
with closer admission, including rescue. Live closer or remediation custody
prevents a second owner.

A receipt deduplicates the source head even after terminal settlement or
archival. Final fix-all reconciliation binds the delivered Comment-only source
review to the canonical HQ worker slot and proves the exact destination head
using the launch's verified produced attestation and structural Git replay.
The follow-up daemon reads the canonical chain with the configured ledger and
verifier and checks the receipt's repository and PR alongside the head and
launch binding. The ordinary completion transition records the round's start
and resulting heads after verification.
The reply records a fix for every advisory by title. A partial reply qualifies
only when a corroborated pipeline wait is all that remains. Disputes and
remaining findings keep their existing adjudication paths, including
operator-only CI declines. Transient attestation read failures use the existing
in-progress proof retry window. A permanent failure or expired window withholds
publication proof and allows the ordinary stopped path.

The completed receipt hands the exact published head and original findings to
the closer. Pending required CI retains its existing observer. The closer
validates actual dispositions, primary-change preservation, current source and
history, required CI, cost policy, live ownership and operator controls before
merge. An unknown or blocking source verdict, an unproven or moved head, or
missing finding coverage supplies no completed handoff. A newer delivered
review, a live reviewer and explicit operator review requests keep precedence.
Separate tenure and conflict-primary review requirements still apply.

DAEMONSUPERSEDE-01: an owner that has done nothing yet does not outrank a
completed clean verdict. When the shared decision sees a closer launch for the
exact head that has not booted (`requested` or `admitted`, readable retry chain),
it re-runs the policy with that launch and its lease set aside. Only the ordinary
`R15-daemon` `clean-exact-head` row on a zero-finding review (zero blocking and
zero non-blocking or demoted findings, both known) may take the PR; every hold,
stop, cap, safety refusal, live remediator/reviewer, CI and mergeability row
still wins first. The decision carries `supersede-not-booted-closer:<launch>`.
Before the daemon merges, the closure executor re-reads the launch, durably
records `supersededByReview` intent on its matching dispatch record, rechecks
that it has not booted, and cancels it
through `hq dispatch cancel --reason superseded-by-clean-exact-head-review`,
and confirms it ended. It then enriches the marker's initially null
`observedStatus` and settles the closer lease `terminal`/`superseded`. Initial
marker write failure or a missing/replaced record refuses cancellation and
lease settlement. Failed terminal-status enrichment retains the durable intent
so a deferred daemon merge cannot create a hammer retry. A launch
that has booted (leased, starting, running, suspended or parked), an
unreadable chain, an unconfirmed cancel or a failed merge predicate keeps the
closer as owner (`in-flight:<launch>`). A matching `terminal`/`deferred` lease
also preserves custody when a previously parked launch or its retry descendants
resume through `requested` or `admitted`; observation projection retains the
root launch identity, and scheduling statuses cannot erase boot history.
The recorded supersession keeps the
cancelled launch from becoming a fresh hammer retry for that head. A closer
that boots in the race reads `pr-merged` at lease admission and closes out as
`already-merged`.

CLOSERHEADPIN-01: a closer lease and the closer's pinned inputs
(`HAM_TARGET_REMEDIATION_SHA`) name one head. CLR-01 carries a live lease to
a new PR head so a closer's own push does not orphan it, but a closer that
has not booted cannot have authored a new head, and the hammer never adopts an
unreviewed foreign head. So when the PR head moves off a live lease whose
launch is still `requested`/`admitted`, the watcher uses the DAEMONSUPERSEDE-01
executor with its own marker and reason: it records `supersededByHeadMove`
intent, rechecks boot state, runs `hq dispatch cancel --reason
superseded-head-moved`, confirms the launch ended and settles the lease
`terminal`/`superseded-head-moved` on its pinned head. That outcome is
reclaimable, so the ordinary closure path re-arms at the new head (its own
review and closer). A booted, unreadable or unconfirmed launch keeps the
CLR-01 rekey. When a booted closer then stands down with `head-changed`, that
world refusal is the launch's decision at any head: the terminal-audit writer
does not add a later closer deferral for the same launch (for example a
closing-status step keyed to the pinned head), and the lease reconciler
settles `superseded-head-moved` instead of `retryable-stop-reason-unregistered`.

Wake transport preserves the existing reserved/requested/failed outcomes.
Initial delivery starts a fresh admission budget at reservation, even when the
original decision deadline (retained in the audit) is already overdue.
An expired wake with complete absent/terminal closer evidence reserves a
deterministic successor attempt with a fresh admission window and a predecessor
audit link. Unexpired wakes and live/unreadable ownership remain deduplicated.
AMA refuses new dispatch without reviewed provenance, after reconciling existing
closer custody. `ama-reviewed-head-unavailable` (known current head) and
`ama-head-unavailable` (neither head known) retain operator ownership through the
existing deduplicated closure-wait alert. Wake targets do not replace live-head
metadata or review evidence. These refusals do not add lifecycle states.

HAMLATEAUDIT-01: terminal validation also requires unchanged applicable review
evidence since its authenticated audit. A newer changed review on the same
validated head invalidates the proof at the initial closer predicate and final
hammer/daemon merge boundaries. Identical same-head repeats and inapplicable
reviews retain canonical selection rules. Existing leases, lifecycle states,
finding coverage and required-check gates remain authoritative; no review
request or merge authority is added.

Final remediation classifies unavailable proof consistently at all terminal
consumers and retains review commit SHAs in production rollups. The daemon's
closer own-commit certification remains independent of HAM terminal audit
currency. Lifecycle states, transitions and existing smoke promises are unchanged.

Standing operator review refreshes the review proof inside the legacy lane writer before a
HAM terminal merge attempt. A standing request on any head from a configured
human operator or proven repository admin defers under
`operator-review-changes-requested` until dismissal or a later same-issuer
approval on any head. Rebases preserve the veto. Historical approvals without
author/commit evidence cannot dispose it; authorless off-head reviews are
inapplicable, while missing exact-head identity fails closed. Initial pre-lease
and subsequent live gates share the proof and five-minute recovery backoff.
Review-change and operator-veto deferrals do not qualify for the automatic
retry/refund allowlist. Transient unknown review or issuer evidence returns
`terminal-review-evidence-unavailable`. Permanent missing issuer identity on the
exact head (or a request without a commit) and permission 404 return
`terminal-review-issuer-unverifiable` with `needsOperator:true`, without recovery
backoff or automatic retry/refund credit. Closed/merged preflight snapshots
retain normal daemon handling. The first live gate reuses its initial rollup
and proof; subsequent gates and transport read fresh evidence. In-lane proof
reads abort after the load-aware value of a 15-second nominal; the only ceiling is the
remaining run budget (HAMWRITERTIMEOUT-01), returning `legacy-writer-timeout` without
transport. An exhausted budget never starts transport. HAMWRITERREFUND-01
persists an exact-head/base writer intent first. After a proof timeout or
unconfirmed write, GitHub readback drives the transition. An exact-head merge
settles the PR and a moved head supersedes the attempt. Exact open readback at
an unchanged base and a fresh green gate permit a bounded retry of recognized
transport failures under the same lease and writer deadline. A definitive
rejection at the same open head records a refusal when all earlier clicks
were definitively rejected. Unresolved outcomes defer
with `merge-writer-deferred` while the original request drains. Queued
acknowledgements use non-paging `merge-queue-pending` and cannot re-click. An
interrupted intent also fences unchanged inputs. The ordinary lease release
keeps the gate charge. A proven no-write preflight refusal returns to bounded admission
with launch and lease charges intact. The daemon checks the local audit before
lease acquisition and again under the lease. Repeated watcher and daemon
observations of the same hold are paced for five minutes. The cache preserves
holds only, with fresh changed-input evidence required before any click.
Proven input movement, an operator reconciliation receipt, or an automatic
`merge-writer-reconciled` CAS after a 16-minute drain permits ordinary closure
admission before a new write. Automatic reconciliation requires the same live
exact-head merge lease and a fresh, uncached OPEN read matching the head, base
ref and live branch SHA. The original audit and retry charge remain; no merge
or own-merge credit is inferred. The post-click readback has a separate fixed
15-second window without extending the writer's deadline or three-click cap. `merge-target-unparseable` is a
registered closer fault. A blocked preflight that proves no
merge transport ran settles the local writer reservation. Unclassified
preflight refusals use `legacy-writer-preflight-refused`. Proven non-invocation
and a stale credential rejection without a refreshed call use the durable
deferral backoff while retaining all charges. The recognized lane-busy deferral
retains its refund. An acknowledgement can trigger bounded readback retries
without issuing another write. A queue acknowledgement grants no own-merge
credit. Existing exact-head
CAS, leases and merge retry ownership continue to apply.
Malformed audit JSON yields the existing `park-audit-unreadable` operator hold
without requiring terminal-remediation certification. Its original bytes stay
intact, and the pass admits no launch or attempt charge.
A same-head GitHub MERGED or CLOSED observation now passes through the normal
final live probe and existing target finalizer instead of writer backoff. A
valid changed head returns `merge-writer-head-superseded` with
`candidateSuperseded: true` and `observedHeadSha`; admission waits for a fresh
snapshot. The old ambiguous writer evidence remains intact and grants no
own-merge credit. Unknown or unchanged inputs retain their existing hold.

CLOSERGATES-01 final remediation keeps repairable conflicts out of terminal
AMA state: both final and non-final observations count the current head once;
only a final report after three distinct heads records
`conflict-repair-exhausted`. Earlier final reports exit 65 for Appendix D;
non-final reports return without a terminal audit or progress receipt.
Definitive predicate-input refusals emit `terminal-stop`. Closure-resume
evidence compares SHA values without case sensitivity. Existing lifecycle
states, merge predicates and smoke commands are unchanged.

HAMGITTOKEN-01 final remediation routes bounded rebased-head submodule sync
through the shared Git classifier. Mint failures retain
`git-credential-refresh-failed` before lease release and follow the existing
deferred infrastructure retry path. No lifecycle state, retry budget or existing
smoke promise changes.

BASEFETCH-01 isolates verify-head base capture in a unique temporary ref while
retaining the existing origin/base freshness check. Invalid validation evidence
and failed base capture still force revalidation, with distinct
`validation-base-sha-invalid` and `validation-base-fetch-failed` reasons. Shared
load-aware deadlines, merge authority, lifecycle states and retry budgets remain
unchanged. Natural-traffic acceptance is recorded in the closure runbook.

CLOSERCIWAIT-01 final remediation retains the settled exact-head lease through
the caller predicate and final live gate. Consumed base retries remain charged;
only a new merge-phase rebase regenerates audit/predicate evidence internally.
Pending-only CI remains deferred, and exhausted transport probes retain
`merge-lease-probe-failed` rather than a contention park. No lifecycle state,
retry allowance, merge fence or existing smoke command changes.

REMJOBPHANTOM-01: pending jobs retain five minutes of pre-spawn custody from
`pendingAt` or initial `createdAt`; a claim without a worker record retains
five minutes from `claimedAt`. Invalid or future timestamps grant no custody.
Spawned workers require a non-terminal job/worker and either matching local
PID/start identity or a progress heartbeat younger than five minutes. Failed-CI
closeout without proven publication projects the selected retry successor as
live independently of its predecessor worker; reconciliation still enforces
the existing retry budget before requeue. Terminal records and stale liveness
evidence release closure admission without job-file mutation; workspace and
lock existence never prove a worker.
The shared remediation observation records the evaluated `job.live` boolean.
An overdue, exact-head final-push hammer/closer handoff restores parked review
rows through the existing request CAS and makes the normal closer observer due.
Normal intent locking, launch reconciliation, dead-lease release, lease CAS,
budgets, caps and blocking-finding gates remain authoritative. Every observed
stale job names its reclaim reason and successor lane. No lifecycle state or
parallel dispatch path is added.

CLOSERDEADLOCK-01: an exact head recorded by a completed comment-only final
round with `completion.finalRemediationPush = true` and a head-bound suppressed
re-review handoff stays in the posted closer lane. The watcher suppresses stale
posted-review refresh explicitly. Already queued `pending`, `pending-upstream`
and `ci-blocked` rows recover to the job's delivered review head through the
existing request compare-and-swap, provided that head is still the latest
delivered review. Explicit review recovery and active reviewers retain their
existing admission. Every pass logs `owning lane=closer` and makes the normal
closure observer due, even when the review fingerprint is unchanged. CI waits
and their deadlines are re-evaluated there; green CI reaches normal daemon or
hammer selection. This scheduling handoff grants no merge authority and changes
no blocking-finding, exact-head, lease or dispatch-cap gate. The final fix-all
work order described above is the one additional builder round for eligible
exact-head final reviews.

Final-remediation integration uses the same posted lane and queued-request CAS after one direct
`main` integration of a protected completed final handoff. The watcher
proves the exact destination and tree and observes the latest submitted
source review before selecting that lane. Closure shares the matching
preflight in the same poll and uses the normal CI observer. A dispatch
based on the handoff requires a fresh proof of the live integration and
source review. The stored completion and review remain bound to their
original heads.
Explicit review requests and newer reviews retain admission.
[Proof and refusal cases](RUNBOOK-ama-closure.md#completed-final-remediation-followed-by-main-integration)

HAMRESUMEOWED-01: a pending-only hammer exit owes closure for its exact
`resumeHead`. The posted-review scheduler consumes this debt every poll,
bypassing no-progress backoff and prioritizing its normal closure handler.
Pending checks keep CI ownership; same-head green selects the normal leased
hammer verify-and-merge lane. Red checks return to remediation; head movement
explicitly supersedes the debt. Dispatch acknowledgement appends an idempotent
`hammer-resume` settlement linked to its producer attempt. Holds, live owners,
retry/lifetime caps, exact-head remediation validation and merge gates still
win. A receipt grants no review or merge authority. CLEAN and known non-strict
MERGEABLE BEHIND heads retain their SHA and CI when main advances; only GitHub
conflicts or strict BEHIND require rebase. See the pending-CI resume runbook.

MIGRENUMBERDERIVED-01 / MIGRENUMBERDERIVED-02: the shared primary-change predicate accepts a mechanical
Python migration renumber when immutable migration and registry blobs prove the
same operations under a higher revision in the same migrations directory. It
returns `derivedChanges` with classification `mechanical-migration-renumber`,
bound to the protected author/head/base and source/destination/registry blobs.
Alembic wrapper/module/explicit-module-registry layouts also bind the paired
revision module and retain the observed renumber chain from the protected author
head. MIGRENUMBERDERIVED-03 also binds author-SQL proofs to unchanged SQL and a
literal module/registry insertion against each snapshot's base. Declared Alembic
revisions remain monotonic through every snapshot, including diverged histories.
Filename resets require head-bound divergence evidence, `rebased: true`, and no
slot below the author slot, or the SQL-origin ancestral metadata repair proof: exact adjacent ancestry, an advancing declared revision on a filename
reset, and independently base-identical predecessor wrapper/SQL/module operations
in the primary and every snapshot. The latter carries `metadataRepair: true`,
`ahead` ancestry and ordered `parentOperations`; same-path metadata corrections
also require those certificates. Other filename chains remain strictly
increasing. The Agent OS ledger continuation can certify a move to
slot 341 over the applied `successful_rss_index_339` revision in slot 340 using
the immutable main integration, full first-parent history, registered parent
operations and unchanged child operations. The current evaluation binds that
certificate to the exact repository, heads, paths and blobs. First-parent integration proof permits
later first-parent integrations when each second parent advances the prior
trusted main parent, belongs to the observed main ancestry and has the same
migration tree as the original RSS main. The last integrated parent must be
the comparison merge base. Successor slot collision proof covers a protected slot 341 child of the
historical RSS revision moving to slot 342 after main registers its successor
in slot 341. Both predecessors, both registry insertions, the unchanged child
SQL and all first-parent snapshots must agree with the immutable ledger trees
and complete head-bound file evidence. Observed main may advance beyond the
integrated comparison base only with proved forward ancestry and a diverged
PR-head comparison retaining that exact merge base; equal bases require an
ahead comparison. The native evaluator consumes the
certificate on its original evidence object in the collecting process.
Optional proof
diagnostics stay outside deterministic refusal identity and bounded region
summaries. Every observed snapshot must preserve the original
operations; a registry swap without its paired module supplies no proof.
The closure's passing primary-change observation, daemon audit and merge-action
receipt retain this evidence. Missing registry updates, changed operations and
unmatched renames retain the existing reversal refusal. Proofs are transient
and recomputed outside the history cache; lifecycle states and merge gates are
unchanged. See the [renumber contract](RUNBOOK-ama-closure.md#mechanical-migration-renumbers-migrenumberderived-01).

Catalog field placement allows one refused insertion to be proved by the immutable Agent OS
catalog and field-fragment snapshots. A standalone new top-level string field
must retain its exact identity and value at the final head and move into the
documented identity order. The shared predicate still evaluates every other
primary-change unit. See the [catalog field proof](RUNBOOK-ama-closure.md#agent-os-catalog-field-placement).

HOSTIDCACHE-01: uncached host-owner reads share one bounded retry budget and
cache only success for the process lifetime. Transient timeout, spawn failure
or unavailability returns a retryable closer defer, preserving the selected
owner, lease, artifacts and existing anchored deadline across polls. No lease
state, terminal refusal or retry charge is written for this defer. Denial,
definitive not-found, malformed identity and owner mismatch still refuse.
Both dispatch paths and all host-owner consumers use the same reader; merge
gates and launch-token preference remain unchanged. See the
[host identity contract](RUNBOOK-ama-closure.md#host-identity-reads-hostidcache-01).

CLOSURESPLIT-01: closure and background hammer dispatch carry the selected immutable next-action pair, including the decision key, generation and head-scoped primary-change result. A changed decision key returns closure-decision-mismatch with both keys/generations and the complete replacement snapshot. Closure re-resolves that snapshot once; a daemon successor enters the existing live merge gates, while waits retain the refreshed owner. PRIMARYREPAIRDISPATCH-01 durably counts consumed mismatches per PR/head; the second mismatch, including during that successor attempt or on a later background tick, pages through closure-wait and returns closure-decision-mismatch-escalated without another successor attempt. Inherited primary-change failures are recomputed at the current head and their raw evidence is passed into dispatcher eligibility; absent raw evidence cannot default an observed refusal to not-applicable. A passing predicate supersedes only the associated primary-change decline. When both selected and refreshed exact-subject/head decisions name R05 primary-change-repair, dispatch uses existing repair admission: comment-only verdicts, non-blocking findings and reverted/unknown primary change admit the hammer to restore author lines or perform a finding-cited authorized reversal. Unauthorized reversals still refuse merge; unrelated/permanent declines, R15 conditions, structural safety, retry caps and leases retain their protections. The additive decision_mismatch_cycle table in the closure-wait database records head and a count capped at two; lifecycle states are unchanged. Changed hammer decisions are reported before repair-admission refusal after primary validation passes; structural safety refusals remain in the replacement snapshot. Non-dispatch successors return the refreshed nextAction, reason and snapshot together, and primary refresh preserves unrelated progress metadata.

CLOSURERECOVERYEXEC-01 / RECOVERYSTALL-01: an R04 closure-recovery reconciliation is admitted to the closer by both closure and background hammer dispatch (shared predicate `hasClosureRecoveryIntent`), never reported as closure-decision-mismatch. At its deadline the closer explicitly refreshes the exact-head lease and launch/retry custody, including terminal leases without dispatch receipts. Readable absence returns to ordinary admission; terminal lease retirement and exclusive reacquisition share the existing per-PR intent lock. Live, parked, suspended, replaced or unreadable custody cannot authorize a replacement. Successful refresh advances observedAt to the current pass while preserving the original recovery deadline anchor. Diagnostic persistence failures warn and retain that refreshed decision for ordinary admission without a durable attempt record. Durable attempts, deadline and last evidence appear in closureRecovery and the unresolved blocker detail when persistence succeeds. Closure-wait class closure-recovery-deadline pages at expiry and every six hours while unresolved, with durable reservation timestamps and delivery refunds. The orphan watchdog does not duplicate these pages. Lifecycle states, sticky success, caps, strict mode, required checks and merge gates retain their existing contracts.

HAMWORKPROGRESS-02: live R03 hammer custody also receives an operator inspection
handoff after thirty wall-clock minutes from the current dispatched lease's
acquisition or the current launch's durable request time, whichever is later,
independent of load-scaled execution budgets and renewed heartbeat
or decision timestamps. This is a progress-unverified notice, not a stalled or
terminal verdict: AR's ownership snapshot cannot certify active validation or
source writing. Execution remains owned; long validators, writers, WIP and
uncertain effects retain their lease and process custody. No cancel, signal,
lease release, successor dispatch or merge is authorized by this notice.
Complete current-head launch/retry evidence and matching acquisition/launch/holder
identity are required. Parked, suspended, unknown, non-merge and claimed retry
owners keep their existing path. The existing closure-wait store deduplicates one
notice per head/launch/acquisition across watcher restarts, retries failed delivery,
and reports await-operator without changing the shared execution decision.
Operators inspect outcome receipts and active work before using supported HQ
lifecycle controls. Source publication alone does not prove autonomous closure.

OWNERDEADLINE-01: every open PR needs one live owner with a next action and
an anchored deadline. Once that deadline is at least the existing ownerless
bound overdue, retained-route reasons and renewed review requests cannot prove
ownership. A current-head live process, live launch or fresh lease heartbeat
still fences recovery. The existing watchdog executes the selected successor
under its two-attempt cap, or pages once per head and missing transition with
its row, reason and deadline. Discovery checks local lane evidence before
admission or slow-lane deferral on every tick; checking the deadline adds no
GitHub calls. Legacy lane records select the shared refresh row from their
existing no-progress anchor. Recovery dispatch rechecks the live candidate.
Existing merge predicates, lease mutation rules and review admission remain
authoritative. Focused synthetic fixtures establish source behavior; existing
smoke promises are unchanged and natural deployed recovery remains unverified.

CLOSERREFRESHLOOP-01: explicit transient daemon declines can return to the
existing R15 daemon row at the same head after changed gate evidence supersedes
the transient execution observation and current clean-merge predicates pass.
Unchanged declines select snapshot-refresh, even with green gates. Missing
identity is a safety refusal unless non-empty details prove only transient
identity read failures; unknown/permanent declines retain refresh/recovery.
Existing exact-head review, identity, eligibility and lease checks still
authorize execution. Three settled
unchanged snapshot-refresh cycles persist a diagnostic blocker naming the decline
and use the existing closure-wait page receipt. Submissions do not count as
progress; new facts, head movement or a settled non-refresh outcome reset the
counter. Reordered labels, checks, required contexts and detail reasons are
unchanged facts; older-head decline details do not affect the fingerprint.
Owner states and merge authority are unchanged.

IDENTITYREAD503-01: opener provenance reads retry transient dispatch failures
at most three times within one load-aware 8-second nominal budget per selector,
including 100/200ms backoff and bounded attempt timeouts. Exhausted reads supply
`identity-read-transient` on `worker-identity-unresolved`, selecting ordinary
snapshot refresh and permitting same-head retry through the shared classifier.
A failed head-independent read supersedes strict-selector absence. Empty or
ambiguous opener evidence, disabled reads and scope denial retain fail-closed
recovery. Existing identity, exact-head, CI and lease predicates still authorize
every execution; lifecycle states and smoke promises are unchanged.

FAILCLOSEDHAMMER-01 (SEV1): a non-transient `worker-identity-unresolved`
daemon decline on a clean, exact-head, green, MERGEABLE head is no longer an
R05 safety refusal that nothing executes. The shared decision selects
`R15-daemon-failed-closed` (hammer / hammer / `daemon-failed-closed`) ahead of
both daemon rows, so the daemon is not reselected in the same pass. The
existing fail-closed hammer fallback admits it; the hammer merges under its own
lease and terminal audit without `--admin`. Live owners, holds, caps, stops,
safety refusals and CI/conflict rows keep precedence; on any other head the
decline stays an R05 refusal and never licenses repair around identity. When
the hammer refuses the hand-off (its own merge-eligibility refusal, or a fresh
decision handing the head back to the daemon), closure returns the terminal
named reason `daemon-failed-closed-hammer-refused` with `needsOperator`,
records it as the park reason and pages once per head through closure-wait.
Owner states and edges are unchanged (the existing `[*] -> hammer` edge).

SAFETYSTOPOWNER-01 supplies an executor for existing R05 closure recovery:
an audited deterministic refusal explicitly marked `repairable: true` with a concrete `next` gets one scoped coding
PR update per head/refusal key. The recovery receipt and existing hammer ledger
reserve budget before submission, including ambiguous attempts. Missing repair,
non-deferred submission refusal or exhaustion pages with the key; a live receipt
waits within the existing recovery deadline. Proven pre-submission holds, disabled
execution, fleet stops, occupied/uncertain ownership and transient GitHub reads
release only their reservation and recovery charge without paging; the next poll
rechecks admission. Ambiguous submission errors stay charged. This adds no merge
authority, lease transition or lifecycle status. Primary-change authorization may search later immutable
review snapshots for the original reversal, while retaining current-at-parent
review proof, exact commit identity/content and cited-region coverage.

STOPHOLDREPAIR-01 gives a repairable exact-head R05 decision precedence over
generic ownerless recovery, which cannot execute that repair. The repair brief
lists all gate-attributed uncited regions in merge-base and reviewed-head
coordinates and requires a builder-authored, trailer-free, fast-forward update.
Durable PR-ledger reservations prevent a failing descendant from starting another
repair chain; exhaustion surfaces both refusals. Passing repaired heads re-enter
ordinary closure, and authoritative merged/closed observations stay terminal.
Non-repairable refusals, strict mode, merge predicates and lifecycle states are unchanged.

CLOSERLEASEDEAD-01: a launch-less pending closer lease transitions to terminal
`abandoned-holder-dead` on a confirmed absent/reused same-host watcher PID
(including legacy hostless leases, CLAIMPIDSTALE-01), or
`abandoned-timeout` strictly after its recorded dispatch timeout for a foreign-host holder. DEADWATCHERLEASE-01 persists optional `watcherStartedAt` and
compares exact start identity to reject PID reuse. Confirmed live local owners
retain custody past expiry. Reclaim audit names the old owner; the existing
startup sweep runs once before polling, then periodically. Startup and
periodic sweeps record the outcome and released count; closure re-evaluates the
next action that pass, including after an uncertain ownership probe crosses the
deadline. Dead-PID proof also applies without a persisted timeout. A hostless
dead watcher enters intent reconciliation before its deadline; existing ledger
proof must establish absence before `no-dispatch`, lease deferral and the single
retry refund. Intent and lease mutation fences preserve unresolved submissions and
replacement owners. Current-process leases, review handoffs, launch ownership,
operator holds and all current-head merge gates retain their handling. See the
[lease contract](data-model/ama-closer-leases.md#abandoned-pending-holders-closerleasedead-01).

CIREDOWNER-01: red CI with remediation rounds left belongs to the remediator
while a pending/in-progress job exists for the PR, regardless of revision and
repository-name case, or a posted current-head review has findings awaiting job
creation. Closure reuses the gate's live-job observation and reads terminal
history only when no live job exists. A same-head terminal job created before
the latest review cannot suppress that review's job-creation wait. That wait
expires at the existing five-minute deadline, using the closure-wait durable
anchor. NXA-04 also preserves admission for a completed non-final round at its
pushed head with a review of the prior head: watcher CI admission requeues red
CI for the remaining round. An active non-final job without a proven publish
retains its existing failed-CI retry owner even when its review head is missing.
Otherwise clean verdicts, terminal jobs and expired
missing-job waits select the hammer with `ci-red-clean-verdict`. Wait reports
use `active-remediation-job` only for a live PR job; otherwise they use
`remediation-job-missing`.
The hammer still re-proves findings remediation, exact-head review, green checks
and lease ownership before merge. After normal deployment, observe the next
naturally clean-reviewed red-CI head selecting hammer; offline fixtures alone
do not establish production recovery. Existing smoke promises are unchanged.

Legacy generated-content proof adds evidence within the shared primary-change gate: literal secondary
finding locations, boundary-preserving generated-block proof, and an optional
owner-registered exact-head fixed npm-pack receipt for legacy author heads.
[Registration and refusal semantics](RUNBOOK-ama-closure.md#legacy-review-required-npm-rebuilds)
leave both merge routes, terminal guards, caps, leases and lifecycle states unchanged.

NXA-05 adopts `nextAction(snapshot)` for closer routing, queued preflight and
recovery ownership. Capacity, drain, automatic stops and exhausted retry reports
retain the selected action and actor; only explicit policy/hold intent selects
operator hold. Only confirmed merged/closed state is done. Changed evidence
invalidates the generation; execution retains all exact-head, HCP, provenance,
required-check, identity, arming and shared-lease checks. The compatibility owner
projection adds `operator-hold` and `done` evaluation outputs; durable launch,
lease and review lifecycle states are unchanged. See the
[adoption runbook](RUNBOOK-ama-closure.md#closer-and-recovery-adoption-nxa-05).

STOPSTALE-01 / STOPSTALE-02 / CLOSERREARM-01 share one daemon-only supersession path for
R07 deterministic stops, retry exhaustion, lifetime exhaustion and terminal
hammer no-merge, and R08 terminal no-merge with retries remaining.
A strictly newer exact-head settled review must pass the
current findings policy (including strict mode) and ordinary daemon gates.
Freshness uses the stop record time, an active cap's existing alert time, or
the terminal launch/retry times; missing or invalid time retains the stop or retry owner. The
decision records `stop-superseded-by-exact-head-review` and
`stop-reason:<superseded reason>`. Red, pending, conflicting or unproven heads
retain the original stop or retry owner and action. Hammer caps and cap-ledger
contents are unchanged; only the daemon may be selected. The daemon re-fetches
primary-change evidence and requires its predicate before every merge attempt.
Durable lifecycle states are unchanged.

STOPSTALE-03 keeps the original alert time during a continuous cap suppression,
including lifetime suppression across review heads. New series/target episodes
and a newly exhausted lifetime cap retain separate freshness boundaries.
Every evaluated but unsuccessful R07 supersession adds
`supersession-not-fired:<reason>`; failed daemon-only reselection names its row
and reason. Complete confirmed lifetime charge accounting may prove an earlier
budget-exhaustion boundary when a re-alert overwrote the alert time; partial or
unconfirmed accounting retains the alert-time fallback. The latest charge,
including refunded work, bounds freshness. No observation clock supplies an
anchor. SRE must verify organic daemon selection and merge after deployment;
no lifecycle state, dispatch budget or merge predicate changes.

DOCSFASTPATH-01 admits an exact-head docs-only change directly to the existing
inline daemon merge lane, before reviewer admission or closer dispatch. Every
old and new changed path must be under `docs/` and end in `.md` or an image
extension (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `avif`, `ico`, `bmp`, `tif`,
`tiff`), or be an inert evidence file under `docs/postmortems/evidence/` at any
depth ending in `.json`, `.txt`, `.yaml`, `.yml`, `.diff`, `.patch`, `.log` or
`.csv`. Those evidence extensions elsewhere and executable files retain full
review. Paths with `.` or `..` segments are excluded.
Agent instruction filenames and prompt/persona/identity directories
(matched case-insensitively) stay on the full path. Empty, unreadable or
potentially capped inventories also take the full path. Classification is cached
by PR revision; immutable base/head
comparison prevents a moving PR from lending its classification to another head.

`request-review`, `retrigger-review`, `fast-merge-veto`, a native requested
reviewer/team, or a retained operator retrigger selects full review. Merge holds
remain holds. The daemon records a signed `docs-fast-path` attestation through
`hq attest sign`/`record` while holding the existing merge lease. Before recording
on each merge attempt, a live read revalidates classification, review requests,
base branch, exact head and merge gates. A base tip advance is accepted only after
the new base/head range classifies as docs-only; retargeting the base branch
invalidates the lease's authority. Terminal audit metadata retains the refreshed
eligible range. Recording failure releases the lease as a deferred outcome with
exit code and a redacted stderr tail (at most 2,000 characters). Exact-head audit
history permits three failed record attempts, with 60-second then 120-second
backoff across polls and restarts. Further ticks park with
`attestation-record-retry-exhausted` and `needsOperator`; a new head gets a fresh
budget. Backoff and parked ticks do not acquire the lease or append audit rows;
`--match-head-commit` fences the merge itself. Required contexts use the shared
check classifier, including the pipeline gate, which records the docs waiver as
success as a review waiver, independently of external CI. A late review request
withdraws that waiver with a pending status and selects full review. Requests
already visible at poll admission or classification do the same; failed status
withdrawal keeps the PR waiting for a later retry. Kill switch,
primary-change policy, protection, capability, protective
predecessors, stop holds and audit remain authoritative. No reviewer result or
finding count is invented. On a settled check failure or definite mergeability
refusal for the docs head, the watcher logs the gate reasons, withdraws the
waiver and takes the ordinary review path. The exact-head withdrawal receipt
keeps later polls on that path while routing waits. A first review can proceed
with red external CI. Unsettled checks or `UNKNOWN` mergeability keep the fast-path wait
and retry on the same head. A failed waiver withdrawal stays with the watcher
for retry.
Once an ordinary reviewer is assigned for the head, later polls keep it on
the ordinary path. The head's gate record retains `docsFastPathWithdrawn: true`
across queued/running status replacement and a later routing reset; nullish
reviewer fields also preserve withdrawal. A new head is classified independently.

The former `fast-merge:docs` label shortcut is retired; it cannot waive review
for Markdown outside `docs/`. Other explicit fast-merge categories are unchanged.


Local validation uses a deadline enforced by
`bin/hammer-validate.mjs`: 120 seconds without child output returns 124,
independent of the load-scaled 360-second nominal absolute ceiling. Real pytest
phase events expose collection/setup/call/teardown progress. TERM/INT/HUP
standalone cancellation initiates group TERM and five-second KILL escalation even after
leader exit. Incomplete validation exits through the existing lease-release trap
before any validated-head audit or merge; retry reacquires and rechecks unchanged
head/base/file-overlap safety. Existing review-row and closer-lease states are unchanged.
See [source evidence and pending deployment acceptance](validation/lac-2093.md).
Targeted revalidation runs outside the shared lease using a
`local-validation` yield. Save the produced head/base pair before testing and
record it only on success with unchanged local HEAD; verify-head re-entry uses
that pair only for the exact head and rechecks overlapping base drift. The
original parallel-phase base remains intact. Audit `rebasedOntoBase` requires
proved ancestry after acquisition. Pending retry CI retains merge-gate charges;
pushed-only provenance does not promise certified operator-free redispatch.
Protected classic-checks-disabled 404s remain strict until effective rules can
be proved. Existing lifecycle states and smoke promises remain unchanged.


DOGREADSFLAG-02 binds dispatch-read activation to the adapter's existing own-LRQ
environment contract. Missing, malformed or foreign records refuse startup;
later worker exports cannot replace the recorded value. The unchanged reader
requires exactly the string `"1"` before its mandatory own-launch SDK/HCP read.

The fix for the 2026-10-24 closer-validation recurrence adds a private controller registration lifecycle:
`running` → `stopping` → `quiescent` after witnessed group drain, otherwise
`cleanup-unconfirmed` (exit 125; preserve scratch and lease). Execution starts
only after durable registration of the exact launch/shell generation. Dispatched
HAM acquisition requires that registration. Validators stay in the shell group;
timeout requests stop over a private inherited pipe. Signals or terminal,
parked or mismatched exact-launch evidence stop the round; failed launch reads
stop it only after a bounded grace window with no permitted read, and lease
acquisition and merge proceed only on a fresh permitted read (HAMCTLPOLL-01). The
gate allows three load-scaled reads within a bounded advertised socket budget,
letting an admitted read finish before deadline refusal. Unreadable grace waits
for that bounded gate; terminal evidence and other stop reasons remain immediate.
HAMVALTIMEOUTFLAKE-01 requires an unreadable latest completed read for
`launch-unreadable`; a scheduling stall alone cannot trigger that transition.
A validator timeout records `validation-stopped` in the controller and
`canonical-validation-deferred` for the exact head in the closer. The deferral
preserves UNKNOWN, the check evidence and the local source in HQ custody. The
cleanup owner retains the exact unpublished commit and records drain separately.
Ordinary same-head stops do not start a fresh battery. UNKNOWN from a
deferrable timeout, load stop or unavailable Node runtime can continue to exact-head CI with no observed
local failure, a clean committed exact head and confirmed cleanup, even with
partial per-check coverage (HAMCIAUTH-01). Under the controller, confirmed
cleanup is the controller's drain; the close command re-judges the recorded
UNKNOWN from the final check receipt. A local failure or typed process-inspection
refusal recorded during drain blocks continuation. The watcher can upgrade
pre-upgrade controller custody under lock from the original launch-bound
drain, lease disposition and exact-head checks. Missing or unverifiable
original evidence keeps the hold active for the next pass. The launcher can
start one fresh round after an interruption or explicit local-validation deferral, using the
current conflict binding. A queue-v2 handoff persists the authenticated audit's
UNKNOWN result. Current declared contexts must all report green on the exact
merge candidate, including in a queue lane configured to allow no-CI proof.

A completed local conflict repair validates before source-fenced publication
outside the merge lease. A confirmed local failure blocks its push. For a
completed mirror battery, the closer replays failed checks once on the PR's
merge base within the remaining validation budget. Matching command exit
sequences and complete failure diagnostics without setup faults qualify a check
as `baseline-red`. Diagnostic comparison normalizes checkout and scratch roots
and recognized TAP and pytest durations. If every failure qualifies and the
other checks settled,
legacy publication can continue without starting custody. Required CI still
decides on the exact head. Existing custody redrive can use the same receipt to
certify a restored candidate for source-fenced publication and exact-head review
handoff. A passing, timed-out or unavailable base run or a queue-v2 lane leaves
its candidate failure blocking. The candidate failure receipt is finalized
before replay. The controller confirms cleanup before a replay timeout returns
the candidate failure as `targeted-validation-failed`. Confirmed drain and
readable launch-bound evidence allow one fresh round to publish an eligible
UNKNOWN with the captured source as the Git lease. Verify-head reuses a passing
pre-publish battery or qualified CI deferral only on the same published SHA.
Without declared CI, publication leaves a
watcher continuation. A launch-bound push receipt transfers retry backoff to
the published head. The watcher refunds the old launch and holds unrecovered
source on its corresponding live head. Notice refresh follows changes in
source and cleanup facts. Unreadable custody or an explicitly recorded unsafe custody fallback holds.
A clean matching-target hold with confirmed cleanup ordinarily returns
to existing paced retry, including a finalized non-CI UNKNOWN with no local
failure. A retained Telegram process-inspection no-verdict
holds the exact target for operator recovery even if the source marker was
previously continued. The process-inspection refusal is ineligible for CI
continuation. Legacy retry rows alone and corrupt retry files cannot
hold unrelated heads. An ended inconclusive launch with an unreadable retry
record pauses its own retry and surfaces a deduplicated operator notice.
For a clean unpublished custody bundle with confirmed cleanup, the watcher
selects `custody-redrive` on the original PR head after holds and live
ownership settle. A controller that recorded `acquisition-not-owned` can
enter this path after the recovery deadline plus ten minutes, an exact drained
controller receipt, stopped launch and retry proof, and absence of a PR merge
lease. A deferred-source refusal can be reconciled while it holds the PR.
Operator holds, disabled execution and unresolved ownership still fence
reclamation. The recovery deadline is at least five minutes after confirmed
cleanup, including when the action deadline is unavailable. The hold records
`ownerExpiry` with `reason`, `at`, `deadline`,
`launchRequestId`, `controller`, and `cleanupFinishedAt`. The original cleanup
receipt and bundle remain available. Admission reserves an attempt and retry
clock. Confirmed non-launch refunds the charge, including an interruption while the intent is still
`prepared`. A different dispatch key with confirmed no-launch or terminal
launch and retry evidence settles the old slot without charge and preserves
its retry clock. Live or unknown ownership keeps the old reservation.
Evidenced infrastructure exits refund the charge. Repeat validation deferrals,
deterministic refusals and confirmed publication rejections keep the charge.
Every reservation counts toward backoff and the total attempt cap. Disabled recovery, a deterministic replay
refusal, or an exhausted budget surfaces the deduplicated
`canonical-validation-operator-decision` on the original target head. The
watcher persists an HQ decision tied to the launch and exact attempt. When the
cap creates the decision, the custody source and decision records carry the
applied cap, surfacing timestamp and available reservation binding. Preserved
source evidence must match the current reservation. Existing decisions remain
write-once, and do not cause later source evidence backfills. A keep answer preserves custody. A
discard answer releases custody after owner
and PR lease checks. A clean published head with a finalized deferrable UNKNOWN
and declared contexts can continue directly to CI after owner expiry or terminal
launch and a clear PR merge lease. A five-minute quiet wait starts at the
latest of hold creation, confirmed cleanup and any saved discard answer.
After the deadline, the watcher raises an exact-attempt decision for CI-eligible
custody or surfaces the existing discard answer, then sends a deduplicated
operator notice. Release still requires owner and lease clearance. Legacy
cleanup evidence can be finalized under the hold lock during the quiet wait.
Unreadable custody, explicit retry fallback and invalid answers retain custody
and surface operator ownership. A current-head release preserves a custody
refusal if its companion dispatch-head marker still requires an operator.
An unrelated live head follows normal closure routing. Exact live publication of the
retained source or validated candidate advances custody to `matches-target`.
The publication-only closer requests independent review for the resulting
head. See the
[declared lifecycle and smoke contract](STATE-MACHINES-AND-SMOKE.md).
The PR remediation budget counts closer launches that published a distinct
head or recorded a substantive merge, refusal, or operator outcome. An
unpublished infrastructure exit or superseded head spends zero. The watcher
recomputes older charges from the launch's terminal and publication evidence on
each pass. An automatic budget handoff can still assign closure while reclaimed
rounds prevent it from arming exhausted-cycle merge predicates. Operator holds
and escalation retain custody.

The stale automatic handoff check includes completed re-reviews when
reconstructing mixed histories. Live review-cycle admission still uses the
independent remediation and re-review caps.

Teardown matches the ending launch across target heads, retries retention in the
resolved worker checkout with per-hold backoff, and accepts continued custody
with exact-source publication. The watcher attempts the custody lock once per
pass. For standalone validation, a closed child and an absent process group
or a bounded census showing no live members establishes drain, including
after EPERM. A live member, unreadable census or unclosed child leaves group
cleanup unconfirmed and exits 125.
The `telegram-responder-guard` no-verdict takes precedence over import-fault
fallback, and cancellation retains its own outcome with unconfirmed drain.
Supported CI-mirror commands run in the registered group. An inner command
deadline also requests group teardown and ends the battery. Per-command
diagnostics are written beside the validation receipt during execution, so
they are available even when the close-result writer is interrupted.
FD-4 replies echo a per-request UUID and callers discard stale replies. The
controller never adopts a live retry to justify an old process. Cancellation
defers the shell release trap until group drain; fallback release retains the
existing lease ID/PR/head/acquisition-time fence plus local host/PID ownership.
HQ terminality alone is not this lifecycle's quiescence. Existing closer-lease
and review-row states, merge eligibility and smoke promises remain unchanged.
See [controller registration data](data-model/hammer-controllers.md).
Worker process census supplies the same census contract through a bounded kernel-filtered
`kern.proc.pgrp` sysctl PID/PGID/exact-birth snapshot on Darwin (never setuid
`/bin/ps`) and native current-PGID assertion.
Initial capability denial still refuses readiness; lost/partial evidence never
proves drain. Other hosts retain ps. Lifecycle states and transitions above are
unchanged. Actual-provider offline fixtures and separate loaded-worker acceptance
are recorded in [worker process census](validation/lac-2108.md).

Successful API publication followed by failed scratch adoption stops
at the existing `published-head-sync-failed` outcome after recording the exact
base/pushed-head provenance. The lease is released, CI remains unvalidated,
and the current run may neither push stale local state nor start another source
review/remediation loop. Its no-merge diagnostic is bounded; source publication
alone does not establish merge or production recovery. No durable state changes.

Commit publication can stop the controller with `head-changed`
when the source moves or the candidate is behind the authoritative PR head.
Unavailable source or rewrite proof can stop with `source-publication-refused`.
An unreadable public attribution check uses `publish-head-read-failed` and
refunds a custody reservation. A public rebase retries an unreadable check
within its branch-update budget. A confirmed public attribution violation uses
`public-identity-refused`, a counted world stop that also spends the custody
reservation and records the refusal detail. Source publication stops preserve
the candidate and release owned custody. A pre-mutation API compatibility
result may invoke the Git publisher, which verifies the source again before
offering an exact branch/head lease. A failed local public rebase push is
settled under the publication lock if the destination advertises the proved
candidate. A destination still at the original tip allows restoration and
retry, and an unreadable destination retains uncertain ownership.
An already-current head produces no new publication edge.
Missing or malformed captured source evidence is a closer-origin refusal;
a valid different captured source, or branch movement observed after an API
mutation refusal, uses the existing world-origin `head-changed` stop.
The latter re-read does not clear uncertain publication custody or adopt
the foreign head. Exact local replay and conflict bindings do not authorize
follow-up commits on rewritten heads.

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
Confirmed terminal ledger evidence overrides a stored parked observation;
unknown ledger evidence preserves parked ownership.
The installed SDK 0.3.0 `readDispatchStatus` reader interprets its bundled
public `statusVocabulary`. Each explicit boolean wins independently, including
false; absent or invalid booleans use the vocabulary and malformed values carry
diagnostics. Launch aliases `completed`, `complete`, `done`, `cancelled`, `reaped`
and `rejected` remain unknown rather than authorizing success or retries.
Worker-run and app-owned lifecycle spellings are separate contracts. Unknown
status-only evidence remains unknown. No new durable states or fields are added.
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
wire-only evidence and preserve explicit false values. Terminal wire evidence paired with an active or
unknown status string is persisted as `succeeded` or `failed`, rather than an
active closer status. Merge-agent phantom-handoff reconciliation and pending
comment retries project `status: succeeded` with explicit `succeeded: false`
as `failed` before crossing the status-string boundary.

TERMLEASE-01 adds terminal non-merge lease removal before fresh acquisition:
`superseded`, `failed-without-merge` and `deferred` stop owning the current head
when launch terminality or absence is proven. Positive live/retry evidence and
unknown liveness without terminal dispatch evidence hold; `succeeded` remains
sticky. Superseded rekeyed leases are released with the outcome retained on the
dispatch record. Reclamation revalidates the owner under a nonblocking lock and
reuses exclusive acquisition on the same pass. Existing merge and retry authority
is unchanged; no new status values are added.

ITP-14: declared hammer/remediator account pools propose canonical privileged
roles through the shared selection owner. Unknown evidence retains existing
pre-launch deferral/claim release without consuming retry budget; unsupported
local pooled remediation also holds for a full 60 seconds from the hold decision,
regardless of claim age. Fresh pool exhaustion preserves only the
declared eligible cross-family fallback. Account proposals add audit metadata,
not merge authority. The dispatcher alone binds/acquires the account lease;
existing lifecycle states, merge predicates, exact-head leases and smoke promises
remain unchanged. Undeclared pools retain compatibility routing.


HAMATTESTRETRY-01 uses the existing deferred AMA outcome for audit comment
delivery failure. The validated edge stays in the same per-head audit document;
a later hammer publishes it under its own lease only for the matching live
head, reviewed base and authenticated App identity, before the unchanged
provenance predicate. Recovery delivery failure retains the pending edge and
marks the lease release as a retryable `audit-comment-unavailable` abort, matching
initial validated-edge delivery failure. Lease loss stops retries. Existing
dispatch states, retry caps and merge authority remain unchanged; mismatches
retain exact-head review.

HAMMERQUOTAREAD-01: closer quota read failures may reuse a last-good snapshot
less than ten minutes old after bounded retries. Without usable evidence,
automatic routing holds before any launch, recording an existing `deferred`
AMA audit outcome with the actual resolver reason and quota provenance. No
launch state or retry budget is consumed. Genuine exhausted fallback sets keep
`all-fallbacks-grounded`; other holds return `harness-hold:<resolver reason>`.
If the resolver throws, the closer reads only the persisted quota snapshot.
An exhausted fallback set retains the same deferred reason. If the snapshot
is unusable and the primary provider is tracked, the attempt defers as
`harness-hold:harness-fallback-resolver-error`.

BRANCHPROBE-01: before hammer launch, null head-repository metadata requires
Git confirmation of the exact head ref, using the base repository URL only
when the PR is not identified as cross-repository. Only `ls-remote` exit 2 permits branch-missing
abandonment. Unknown branch reads take `dispatching` →
`dispatch-deferred-transient` → `dispatching` on a later poll, release the
unlaunched pending lease and preserve retry budget. The record's reason is
`live-head-branch-unknown`; the return requests a 30-second retry. Confirmed
merged/closed PRs retain their existing terminal handling. Unidentified forks
retain `unresolvedForkHeadSince` across polls; after six hours still unknown,
`dispatching` → `no-dispatch` with `live-head-fork-unresolved` requires operator
inspection and stops further probes for that head. Metadata recovery before
expiry clears the window; a new reviewed head or operator record reset re-arms
confirmation. This never asserts branch deletion or spends launch budget.

> **Status: current.** This is the live closure model on AMA-enabled hosts
> (`roles.adversarial.merge_authority.enabled: true`). It supersedes the
> standing merge-agent closure path for normal PRs; merge-agent survives only
> as the operator-fallback lane (current-head `merge-agent-requested` label)
> and for hosts without AMA. Operational runbook:
> [`RUNBOOK-ama-closure.md`](RUNBOOK-ama-closure.md).

A merge-agent rebase of a worker-authored head creates a new SHA that remains
reviewable unless it carries recognized terminal closer trailers or linked
closer-author HAM-ticket provenance with no linked foreign committer. Merge-agent
finalize/remediation commits with `Worker-Ticket: PR-<n>` and no recognized
terminal trailer remain reviewable, including when authored by `merge-agent-lacey`.
A closer committer stamp alone does not
suppress review, certify daemon clean merge, or arm stale-head hammer resume.
The watcher runs review on that new SHA before ordinary closure resumes; busy
bases can therefore produce another rebase/review cycle. Real terminal HAM
commits with an unlinked author remain accepted by eligibility and reversal
checks when their linked HAM committer carries the full terminal trailer set.
Either linked non-HAM identity rejects terminal-remediation certification.
Reversal authorization rejects a linked foreign author; REVERSALPROV-01 permits
a linked HAM author with a foreign rebase committer only with exact-SHA App
validation or the matching immutable original HAM reversal proof below.
Suppression also rejects terminal trailers with either linked foreign identity.
The remote GitHub probe requires linked closer provenance; an unidentified remote
commit cannot suppress review. Local Git retains the offline trailer
fallback, so this guard does not eliminate deliberate trailer forgery on the
local-first path. Downstream closure authority remains independently verified.

REBASETRAILER-01: the producer of the head commit decides whether a head is a
closer head. A rebase or cherry-pick keeps a closer commit's author and trailers
but writes its own committer. A trailered commit is therefore not a closer
commit when its committer has no linked login and its committer email is neither
the author's nor a closer's GitHub noreply address. Local Git and the remote
probe both read those emails, and an unknown email keeps the earlier rule. A
non-closer rebase that replays closer commits thus refreshes the review. A range
since the reviewed head is closer-only only if every commit in it passes this
classifier. The hammer retry-series reset reads the same classifier and keeps
the cap for a head it calls closer-produced. When the gate's posted review is
stale and that classifier calls the live head closer-produced, the gate reports
`pending (closer-produced-head)` instead of `pending (stale-review-head)`.
Refresh is suppressed and, per MSM, the closer validates that head, so no
re-review is pending. The gate stays pending; it never reports success for an
unreviewed head.

Once a review settles on the current head, each watcher tick routes closure
down exactly one of two paths:

GUARDREVERT-01 permits a required check's independently verified, path-specific
prohibition to authorize restoring that path to the live base once the same
check passes on the repaired head. Approval covers that repair (and a proven
rebase) only when all remaining reviewed content is identical. Every execution
path still applies the shared primary-change and exact-current-head merge gates.
Before routing another hammer, the closer holds an unchanged deterministic
refusal keyed by head, sorted reasons and full missing evidence, and pages once
with the unblock action. A changed head, review, check status or verified missing
authority releases the hold through the existing stop-store path.
HOLDGATEVERSION-01 records the loaded review-service commit (or packaged
version) and optional predicate version on deterministic refusal holds. A new
nonempty revision releases with `gate-revision-change`, including in skipped
subject sweeps. The release receipt survives polls and restarts; a subsequent
stop under the new revision holds again. Legacy records without provenance
anchor at the first known observation; unavailable provenance defers anchoring.
Normal admission and skipped-subject sweeps durably upgrade version-1 records
without resetting deadlines or delivery receipts. Transient and companion
recovery, leases, exact-head merge gates and all retry caps retain their existing authority. After normal
deployment, SRE observes the next organic gate fix releasing its held PRs without
a head nudge; offline fixtures do not establish that live receipt.

CLOSERSTOPTRANSIENT-01 restricts input-change holds to the explicit audited
`DETERMINISTIC_STOP_REASONS` allowlist. Finding and review-evidence refusals
remain held; CI, lane contention, auth/environment and unclassified merge
failures use a durable five-minute transient backoff (`hammer-stop-transient-backoff`).
Changed inputs may release sooner. Each new stop gets its own window, while
repeated polls retain a released stop. Legacy transient-only holds release once
on upgrade with `transient-stop-upgrade`; release audits name reasons and stop
keys. Next-action carries the transient classification through both projections.
Per-head, series and lifetime caps and terminal-PR guards still apply; no
executed attempts are refunded. See [the hold-store contract](data-model/hammer-stop-hold.md)
for the vocabulary audit and migration shape.

HOLDCONTRACT-01 unifies deterministic/transient hammer stops, companion waits,
operator-label holds and stacked-base holds under a validated owner, predicate
list, absolute deadline, escalation identifier and reason. Legacy records retain
their paging horizons and delivery receipts. One evaluator serves existing owners
and the poll sweep, including subjects skipped by the no-progress scheduler;
remote evidence probes keep their existing cadence. Fresh evidence or receipts
are re-evaluated within a poll; operator-label CI clearance excludes the stored
pipeline contexts and requires readable gate names and exclusion policy. Release
precedes escalation and still grants no dispatch or merge authority. See the
[shared hold contract](data-model/closer-holds.md) for predicates and writer inventory.

COMPANIONFLOAT-01 gives pure companion stops a separate event wait. Closure
recovery polls the companion PR and base submodule gitlink every five minutes;
normal submodule float owns the update. Merge re-evaluates the wait; only a
base gitlink containing the authoritative merge commit allows ordinary closer
admission. Unrelated base movement and transient timers cannot dispatch it.
Exact pure-wait charges are credited once, while genuine blockers retain their
caps. Closed-unmerged companions or a missing float after the 24-hour backstop
plus one-hour margin escalate once, naming the dependency and automated owner.
See the hold-store companion contract for fields, migration and offline fixtures.

A `companion-submodule-pr-missing` world stop parks the open PR as
`waiting-on-companion`, including after a superproject head change. The watcher
releases the hold once it confirms that companion PR merged or that the
matching base gitlink moved after its first verified observation. The
successor enters ordinary closer admission with missing-companion launches
still charged to the retry budgets.

STOPHOLDINFRA-01 skips holds and hold pages for missing dispatch phase scripts
and unrendered phase-script placeholders. Existing infrastructure holds release
once with `infrastructure-stop`; packaging failures preserve unrelated
deterministic holds in force, including ownerless recovery. Audit selection
looks past packaging stops and deferrals for the prior refusal, stopping at
success; persisted refusals also fence packaging-only audit history. Unchanged
refusals return `hold` without state writes or another page. With packaging-only
history, changed base, mergeability, checks or review inputs release the persisted
refusal and record the new baseline. Unknown or transient predicates prevent
pure infrastructure classification. Closer preflight evaluates legacy cleanup
even when the audit stop is absent. Stops combining
packaging and deterministic reasons retain the refusal after packaging reasons
are stripped. Legacy
infrastructure cleanup without a current stop returns `none` after marking the
release, so it cannot widen admission. Released infrastructure holds return
`none` without state writes on later ticks. Release write failures are logged
without discarding the current decision. Ordinary gates, leases
and retry caps still decide re-dispatch, without an attempt refund.
HAMUNKNOWN-02 also releases GitHub-read stops once fresh metadata shows the
same open head is MERGEABLE with green external checks, even if the hold's
baseline already captured that state. UNKNOWN at hammer merge time is sampled
with bounded backoff and then deferred retryably; certified HAM recovery uses
the existing bounded deferral queue. UNKNOWN alone or with pending CI stays in
that queue through its backoff and expiry, without an immediate operator page
or daemon merge. Red CI alongside UNKNOWN still permits bounded CI repair.
The hammer keeps polling pending CI through its remote-CI deadline even after
the shorter UNKNOWN sampling budget expires; red CI stops sampling immediately.
Retryable UNKNOWN deferral requires the same open head. Moved heads and closed
PRs retain terminal refusals; pending CI at expiry is distinguished in the audit.
When the deadline prevents another gate read, the last successful snapshot of
the same open head with pending CI and UNKNOWN mergeability retains that deferral.
GitHub error classification excludes the load-aware timeout helper's diagnostic
lines, so a sampler warning cannot turn a permanent API refusal into a retry.
Findings, reversal refusals, current-head
review authority, dispatch retry caps and the lifetime ceiling remain enforced.

For an exhausted CI-blocked unreviewed head, wake admission and closure
ownership share `ciBlockedHammerReasonsCovered`: `FAILURE`, `TIMED_OUT`,
`CANCELLED`, `STARTUP_FAILURE`, `ACTION_REQUIRED` and `ERROR` select bounded
hammer repair. Pending or unknown CI retains the ordinary ownership gates.
Refused unlaunched handoffs can settle after the same attempt populates its
previously absent prompt path; timestamp, target, launch and reclaimable-lease
guards still apply, and an already captured prompt path must remain unchanged.

| Path | When | What happens |
|---|---|---|
| **Hammer (repair and fallback)** | Blocking final findings, conflicts, CI-only repair, or findings remaining after the bounded builder fix-all; configured eligibility still applies | The watcher dispatches exactly one hammer terminal-remediation worker (`templates/hammer-prompt.md`, via `src/ama/dispatch-closer.mjs`). In the default `watcher.ama_hammer_dispatch_mode: inline` mode, the posted-review phase awaits that `hq dispatch` attempt. In `background` mode, the phase submits the same closer call to a bounded in-process queue keyed by PR@head with durable pending intent under `data/ama-hammer-background/` (recovered through normal guards on the first adoption phase after restart), returns retained ownership (`ama-pending`) with reason `ama-closer-dispatch-backgrounded`, and lets the closer's lease/dispatch-record guards prevent duplicate launches on later ticks. The hammer remediates, rebases only when GitHub reports a conflict or strict/unknown BEHIND, holds the required-checks-plus-changed-surface-tests merge bar, waits out GitHub required checks on the exact post-remediation head inside a bounded remote-CI window, and merges under its own lease with `--match-head-commit`. LEASEFAIR-01 releases the lease during the first CI wait. HAMRESUMEOWED-01 retains CLEAN and known non-strict MERGEABLE BEHIND heads, including overlapping-file base advances; only GitHub conflict or strict/unknown BEHIND requires rebase. LEASEFAIR-02 handles a required rebase with one in-run rebase and at most `HAM_CI_RETRY_WAIT_SECONDS` (default/minimum 120) wall-clock seconds of exact-head CI while retaining that lease, then rebuilds audit and predicate authority. |
| **Daemon inline merge (clean completion)** | Settled Comment-only or Approved exact-head review with known zero blocking findings and a known non-blocking count. `code-pr` and `research-finding` queue those advisories in the FINDINGS backlog before merge. `code-pr-security` requires zero non-blocking findings. Current-head `operator-approved` also follows its existing approval rules; green required checks, a MERGEABLE PR, and a live validated head remain mandatory. Advisory-only deferred merges require real green CI; explicit no-CI bootstrap evidence applies only to zero-finding reviews (or when `strict_mode` is off) | The watcher daemon clicks merge inline through a bounded `gh pr merge --match-head-commit` subprocess under the shared merge lease (`src/ama/daemon-merge.mjs`). An approval override records operator evidence and distinct closure authority in the audit. No agent is spawned. Dispositions: `merged`, `failed-closed` (conflicts, real CI failures and stale heads fall through to capped HAM; a current MERGEABLE clean head waiting on empty/no-CI evidence or cancelled recovery returns to the merge-agent path), `deferred` (lease contention; retry next tick), `not-taken` (a current MERGEABLE zero-finding settled head waiting on empty/no-CI evidence or cancelled recovery returns to the merge path; remediable failures and findings requiring remediation fall through to HAM). Protective predecessor and revoked-approval holds remain authoritative. |


**Queue-v2 lanes (MRQ-21).** The two paths above are the legacy rule. On a
lane whose route is `queue-v2` (`roles.adversarial.merge_authority.lane_routes`
plus the durable route), neither the hammer nor the daemon merges. The hammer
is dispatched with its ordinary prompt and phases, plus inputs naming the route
generation and the installed handoff command. Its close controller runs publish,
verify-head and the exact-head audit, then stops: `bin/hammer-queue-handoff.mjs`
re-reads the live PR, delivers a handoff bound to repo, PR, head and
review-proof digest (`finalization_queue_handoff`), and confirms the durable
receipt and queue entry. The launch's required outcome is that admission: a
`superseded` terminal AMA attempt with reason `queue-handoff-admitted` naming the
launch. The controller never waits for CI, runs the merge predicate or merges.
The queue executor admits the entry, re-validates live state, and merges with the
expected head under its existing lane fence and retries; a transient executor
failure parks and retries the same entry without re-dispatching a closer. A head
move voids the handoff (`returned-to-closer` / `external-head-change`), merges
nothing, and the new head starts a fresh review lifecycle; the handoff step stops
with world `head-changed` and never re-hammers the old head. Unconfirmed
admission is the infrastructure deferral `queue-handoff-unadmitted` (same-head
re-drive); a merged or closed PR stops with `already-merged` / `pr-closed`.
Legacy lanes render no queue inputs and run the two paths unchanged.

The queue watcher schedules admission probes from the last persisted progress
time, at most once a minute per parked entry, or at original patience expiry
if sooner. When admission patience expires, the watcher records
`returned-to-closer` / `admission-deadline-expired` and queues a durable page
without a remote read. Same-head readmission needs fresh evidence and a new
generation. A Hammer readmission also needs a fresh launch. Checks and merge
infrastructure parks with a stored probe schedule continue on that schedule.

Closer preflight uses the latest generation for each admission head. A returned
generation cannot mask a newer acknowledged admission for that same head.

If a queue tick ends with an unresolved push or merge intent, the watcher parks
its active owner fence so the next claimant can start reconciliation before
expiry. The same running watcher can retry authoritative readback for its
own drained callback. It accepts proven publication or a terminal PR outcome.
An unresolved operation retains its fence and a durable escalation page.

HAMCONFLICTOWNER-01: a closer terminal audit with
`reason: conflict-primary-unproven` at the live head transfers conflict work
to the existing follow-up remediation queue before closer retry/cap selection.
The stable work order deduplicates across closer attempts and terminal/archive
queue moves. Its durable `closureHandoff` receipt names the reason and required
full review; `repo`, `prNumber`, `revisionRef` and `jobId` name the owner.
A pending matching job selects `remediate` / `remediator` through admission
delays, while existing live custody and unknown-ownership fences retain
precedence. `src/pr-next-action.mjs` selects this row, as recorded by
`closure-owner.06` in `state-machines.json`. A new builder head returns to normal
full review. Missing provenance or enqueue failure retains the handoff for a
later watcher pass.
`conflict-primary-timeout` remains retryable; the proof and publish fence are
unchanged. See [the queue contract](data-model/follow-up-jobs.md#conflict-primary-handoff-hamconflictowner-01).

Merge lease scheduling uses FIFO arrival across daemon and closer roles.
A closer's non-terminal no-merge release retains the PR's original arrival
across heads for restoration before `nextEligibleAt` plus one configured watcher
poll interval (unscaled). A later absent closer joins at the tail; a continuously
registered waiter keeps its position through its invocation deadline. Existing
backoff lets delayed requests yield to ready waiters. Daemon releases preserve
closer memory with its fixed expiry while their reservations rejoin at the tail. Parking and merged/closed releases
clear remembered arrivals across heads. Fresh closer invocations restore the
arrival while measuring their expiry from registration. Consecutive chargeable
failures through the existing attempt cap park that head with
`repeated-no-merge-release`; a new head or explicit reset recovers it. Planned
CI-wait yields and retryable aborts reset the consecutive failure count, retain
backoff and never create a park. Yields keep the gate charge; aborts refund it
atomically with release identity. Non-permanent daemon failures yield. Grants
alone preserve failure evidence. Only daemon reservations requeue; exited CLI
invocations return under fresh IDs. Repeated-failure parks use the existing
audit, closing-status comment and page path.
Reservations retain their arrival across live watcher passes, with twice-poll
load-scaled expiry. Confirmed dead same-host watcher reservations are pruned.
Draft, terminal, moved-head and declined paths withdraw on the next pass.
Release wakes the first ready daemon reservation using the existing cap.
Closer polling doubles from 250ms to a fixed 15-second ceiling independent of
host load. Both release paths interrupt CLI sleep through a directory watch of
the holder filename. Ambiguous directory events wake only after a holder metadata
change; unchanged queue/lock activity stays asleep. Watch failure falls back to
polling. No holder is
preempted and all existing in-lease merge predicates remain authoritative.
CLI waiter ownership binds each ordinary CLI request to its acquiring process separately
from the holder parent. Confirmed same-host acquisition absence prunes the
request under the existing mutation lock; live/reused/unknown or foreign-host
requests retain the existing expiry. Fresh invocation IDs prevent adoption or
cleanup of another live acquisition. Bounded `finally` cleanup covers timeout,
runtime failure and handled SIGINT/SIGTERM/SIGHUP. The clean smoke verifies
dead-child/live-parent empty-lane progress. Holder fences and merge-authority edges remain unchanged. See the
[waiter contract](data-model/merge-lease-waiters.md).

Posted-review cleanup puts the posted-review candidate exits inside this cleanup lifecycle:
operator skip and terminal/head-change exits remove abandoned daemon ownership
even when no next acquire runs. Only eligible daemon contention retains it;
a concrete in-flight coexistence promise also retains ownership across a soft
caller deadline until its reservation scope settles, including terminal or
stacked-base exits before closure dispatch and rejected operations. Watcher PID liveness supplies no acquire
ownership. Other FIFO waiters and the
holder fence are unchanged. The clean smoke covers empty-lane progress after a
hold with a live watcher PID; dedicated fixtures also cover head changes and
cleanup while a holder remains. No states or merge-authority edges are added.
The clean-merge operation's own deadline cancels acquisition retries and
withdraws its registered waiter through the native exact-snapshot CAS.
Acquisition failure after registration uses the same fence. A refreshed
registration survives settlement. Cancellation before registration instead
compares matching entry-time snapshots through that CAS.
If the operation already holds the lease,
the fenced holder release preserves retry backoff and skips requeueing the
canceled request. Aborted work with no release outcome records
`operation-aborted`; ordinary exceptions retain `holder-exception` and
explicit outcomes retain their reason. If cancellation arrives after a normal requeue and before
the clean-merge operation settles, the owner compares the returned release
snapshot through the same CAS.
Lifecycle reconciliation additionally scans persisted daemon reservations before
its empty-open-row return. A terminal live read matching repo/PR/full head/base
permits removal only if the entire waiter snapshot still matches under the
shared mutation lock. Concurrent refreshes and uncertain evidence survive for
the next poll independently of the review mirror. This covers external merges
that never re-enter the posted-review evaluator; no holder or merge predicate
changes.
The closer releases before its first remote-CI wait, including UNKNOWN/read
retry waits, and reacquires before merge. At that boundary and before each click,
CLEAN and known non-strict MERGEABLE BEHIND heads retain their exact checks,
even across overlapping-file base advances (HAMRESUMEOWED-01). A GitHub conflict
or BEHIND blocked by strict/unknown protection triggers LEASEFAIR-02: one in-run rebase and fresh exact-head CI wait, retaining
the reacquired lease for at most `HAM_CI_RETRY_WAIT_SECONDS` (default/minimum 120) wall-clock seconds of CI so cooperating mergers cannot overtake during that short window. Pending expiry releases through the existing exact-head recovery; no validation or merge authority is fabricated. Daemon
reservations still precede reacquisition. Both waits and the intervening rebase
consume one absolute deadline, initialized before the first wait from the
once-scaled nominal CI bound. An exhausted reacquisition/base probe cannot start
a retry mutation; expiry preserves the last validated source head. Conflict, red CI and expiry report their actual
reasons and release. Successful retry rebuilds head-bound audit and predicate
authority before merge. Old-head update-branch acknowledgements poll within the
existing snapshot cap without repeating the CAS. A later candidate needs exact
ordered full-tree replay onto the pre-CAS base before receiving pushed provenance;
unproven results and visibility expiry release without merge. Known mutation
results still reject third heads. Original finding/source authority and primary
change proof remain required; no lifecycle state or durable store shape changes.
Fresh head/CI predicates still run under the lease before merging. Queue
position accompanies contention logs and overdue wait receipts; contention
does not become a safety hold. Existing lifecycle transitions are unchanged. The clean smoke also verifies
priority service without preemption.

SCRATCHRACE-01 keeps a hammer dispatch live while any transitive
`metadata.retryOf` descendant is non-terminal. Closer reconciliation and the
scratch sweep preserve that launch's artifacts. A racing live logical-job claim
refusal returns `dispatching` to `dispatched` with reason `dispatch-retry-live`,
restoring predecessor ownership without consuming an attempt. Prompts are
unique per attempt; all-terminal chains still permit scratch cleanup. Interrupted
admission preserves deferred predecessor artifacts for a later completed pass;
unlaunched attempts remove their own prompt and scratch. SCRATCHLEAK-01 keeps
terminal disk cleanup separate from merge authority: recorded draining processes
and live launch lease holders retain scratch, pytest has one replaceable private
test tree, and the sweep's cwd timeout expires only for aged terminal owners
with readable process and retry evidence. SCRATCHLEAK-02 adds a durable
oldest-first candidate cursor across passes and restarts, including kept trees
and full zero-removal laps. Ledger probe elapsed time is excluded from the
scan budget; a timed-out probe retains its tree and advances the cursor.
No closure transitions change.

HAMBOOTNOCUSTODY-01 prepares new HAM launches through the rendered foreground
bootstrap command. It validates the pin before publication and publishes
`inputs.sh` after environment resolution and the initial context read.
Foreground reads share a kernel lock with bootstrap. A live holder or
unknown legacy owner returns 73, while retryable helper reads return 75.
An already initialized run uses a fresh context read and retains its
initial snapshot. A pending tool result leaves the launch's ownership
unresolved. Scratch readiness and queued steering are diagnostic only.
Existing supervisor settlement and fenced reconciliation own terminal
accounting and successor admission.

LABELGATE-01 adds a non-terminal closure hold after hammer-route admission and
terminal-worker/lease reconciliation, before dispatch, when latest live
external CI failures are exclusively registered operator-label gates and no
external sibling is pending or unknown. The closer pages once per head through
`data/operator-label-holds/`; labels alone do not release red CI, so the operator
must inspect the refusal and rerun the check after applying an appropriate
label. REMLABEL-01 classifies review findings with the same registry. An
operator-only review stops follow-up dispatch with
`operator-label-required:<label>` and holds terminal HAM dispatch; a durable
receipt owns one explanatory comment and page per head. Mixed reviews permit
only ordinary fixes and preserve the gated changes. A fresh review observing
the waiver clears the review finding; label presence alone cannot erase stale
findings or waive red CI.
For remaining registered gates, the watcher delivers the notice immediately on
the current open reviewed head while ordinary remediation can proceed. When all
blocking findings require waivers, closure parks as `operator-label-required:<label>`
before remediation admission, including reviews with advisory notes. Live pack
findings use ordinary review and remediation transitions. See [live build pack
review](RUNBOOK-ama-closure.md#live-build-pack-review).
A typed deferred hammer audit plus a matching live exact-head gate can refund
series/target admission credit once per launch, retaining lifetime charges.
`labelGateRefundedLaunchRequestId` prevents duplicate record/ordinary exit
credits. Stop releases are persisted before the label hold; ordinary
terminal-launch cleanup and lease finalization are not deferred by it. Job reads
are limited to the registered repo-guards composite family, cached by
repo/job/head, bounded per pass, and cancelled with the closer. Production
classification uses check/step names because rollups omit output; the operator
must inspect the actual failure before applying an override. Unchanged delivered
receipts skip writes and paging locks.

HAMNOREREVIEW-01 supersedes the LEASEDEFER-01 review recovery leaf and the
HAMCLOSE-01 hammer review transfer. A validated hammer head remains the hammer's
closure responsibility. If the captured remediation-round base cannot be proven,
publication sets `HAM_BASE_HEAD` to the last reviewed SHA and certifies that whole
range to the built head. A provable base keeps its existing range. Both routes
retain the merge lease, live-head CAS, exact-head required checks, HAMINTENT,
head-bound attestation and signer checks. Head movement or validation failure
releases for another hammer pass when authenticated provenance carries the
reviewed verdict. HAMATTEST-02 records `HAM-Base-Head` / `HAM-Pushed-Head`
publication edges before validation and uses the same chain reader as validated
edges. These edges do not certify CI. An unbound foreign head instead receives
`rereview-exact-head`; with no live owner and certain ownership reads, the
watcher queues that review once per head immediately and records why. The
existing pending-review transition and orphan reservation execute the decision;
no new lifecycle states or merge authority are introduced.

HAMVALIDORPHAN-01 repairs automatic review requests that have already lost the
hammer owner. Before refresh or reviewer admission, the watcher recognizes an
exact current-head hammer validation or closer trailer. An automatic queued row
returns to `posted` using the latest delivered review's original head, never a
failed attempt's head, and enters ordinary closure processing in the same poll.
The shared next-action policy assigns an uncarried hammer head to the closer;
rescue's provenance probe reports `hammer-resume` rather than `rereview-exact-head`.
This is dispatch ownership only: it carries no verdict or validation authority.
Live or uncertain ownership, explicit exact-head review handoffs, holds, CI
waits, strict mode, and existing certified daemon authority retain precedence.
A crashed closer resumes through existing leases, attempt keys, retry/backoff
and lifetime caps. Exhaustion uses the existing escalation path. No new review
or remediation round is created.

CLOSERPARKOWNER-02 reconciles a lapsed closer action on a posted row after the
watchdog proves custody absent. Discovery uses the dispatch-only rescue entry
with a live candidate. A closer-trailer suppression also makes the posted row
due for its closure handler through slow-lane backoff at the evidence recheck
cadence until a closer decision is recorded for that head; CI-wait admission
precedes this bypass and stable refusals resume normal backoff. Live review, remediation
and closer custody, operator holds, and existing eligibility remain authoritative.
Refused budgets and duplicate-family hard stops use the durable closure-wait
escalation. Intentional `adversarial-merge-blocked` labels fence discovery
without an immediate hard-stop page.
The watchdog receipts discovery reconciliation by head and selected decision,
then permits a repeat after five minutes. Matching interim passes continue to
the posted-review handler. Active drain defers closer reconciliation while the
deadline page remains active. Discovery hard stops are observed before the
shared next-action result is recorded.
Background-mode discovery submits through the existing bounded hammer queue;
mergeability sampling and closer admission retries run after a launch slot opens.
Refusals without a successor or closure wait retain the once-per-head/transition
missing-transition page before ordinary discovery continues. Lifecycle states,
graph edges and smoke promises remain unchanged.

HAMATTEST-03 executes an admitted head-bound review decision before coexistence returns a
bounded closure wait, including a consumed background `not-eligible` outcome.
The watchdog checks live/uncertain ownership before requesting review. Successful
queueing reports `exact-head-review-queued` with review as the next owner; the
durable per-head reservation and original wait reason remain available. A live
hammer still suppresses re-review. No verdict or required-check predicate changes.
A complete publication bridge that cannot carry an unsettled live verdict retains
its review intent in `selectedClosureOwner`, with original refusal reasons intact.
Both the explicit decision and selected intent require matching current and
reviewed heads. NXA-05 retains the selected workflow through bounded waits and
pages. A refused review request retains review intent; a discovered live hammer
updates the shared generation to its owned workflow. Uncertain ownership retains
closure recovery. The watchdog still requires an absence proof before queueing.

Historical `exact-head-review-required` and bare `stale-review-head` stops release
with `hammer-responsibility` without a new review. Mixed safety refusals retain
their holds. Recognized closer-head evidence is bound to the current head and
carried into automated and ownerless recovery for ordinary hammer selection.
An explicit shared `rereview-exact-head` decision takes precedence over that
historical ownership, with its per-head request marker honored through reviewer
budget and closer-tip suppression. The immediate request starts both idle clocks;
an ownerless head that reaches the idle bound enters the existing two-attempt
recovery and exhaustion page path while retaining the exact-head review route.
These routes
confer dispatch ownership only; every merge predicate and retry cap still applies.
The old handoff CLI now terminates its dispatch lease for a hammer retry without
requesting review. Existing `handed-to-review` records remain readable during
rolling deployment; new hammer runs never write that state.

The shared `closureOwner` answer names daemon merge, hammer, review,
remediation, conflict rebase, a bounded named wait, or page. Daemon contention
retries twice in the same tick; persistent wait debt has a 30-minute default
bound (`AMA_CLOSURE_WAIT_BOUND_MS`) and one reserved exhaustion page per head.
`merge-agent-stuck` is diagnostic, while explicit operator holds still apply.
During low-budget watcher polls, locally settled posted rows receive closing
priority, then a REST snapshot refreshes the live PR state, head, and labels.
The posted-row handler receives label name strings for operator controls; gate
projection receives the label objects. Closing priority does not waive the
normal live merge predicates or operator holds.
A finished worker's worktree cleanup failure is nonfatal and remains available
to the existing cleanup retry path. Terminal lease finalization is idempotent
for the same outcome and continues refusing different terminal outcomes.

Hammer lease admission checks live head/state/draft/labels before queuing.
Refusals return `merge-lease-admission-refused` (exit 20) with a
`hammer-lease-admission` audit and `merge-lease-admission:<reason>`.
Holds/drafts record `deferred`, changed heads record `superseded`, and closed PRs
record `failed-without-merge`. Transient admission gates cannot create a hammer
stop hold. Admission has no held-lease merge decision and emits no merge-action
receipt. Audit failures stop execution. A live merge
race returns `already-merged` instead. Historical stop gating remains with the
closer's `evaluateHammerStopHold`; released same-head stops cannot block the
hammer from reaching its rebase, including REMCONFLICT-01 conflict repair.

CIUNKNOWN-01 keeps empty rollups unknown. Bootstrap requires API-confirmed absence of repository workflows and base-branch required-check rules plus green managed pre-push evidence for the exact repository/head. It is limited to a settled clean review or a HAM-certified head, is revalidated before merge, and records `ciMode: no-ci-bootstrap` in the audit. All other authority and safety gates remain mandatory. Cancelled-only external CI requests one workflow rerun per check/head; a later cancelled attempt pages once.

AMAFIND-01 recovery projects the shared action and preserves its actor and
anchored deadline. Findings and failed CI select remaining remediation or a final
hammer; unknown checks and unresolved ownership retain observers or recovery.
Only explicit hold/draft/disabled-policy intent assigns operator ownership.
Existing arming, exact-head/identity/content/HCP proof, protection, required-check
and lease gates remain mandatory before merge. Read/proof waits and physical
retry refunds preserve their durable budgets. There is no separate grace,
final-push timeout or reason-based recovery eligibility table.

Terminal or phantom launches reconcile through ledger-backed liveness checks.
Every retry retains all ordinary safety, identity and merge gates. Safety and
explicit configuration/operator holds await adjudication. Active owners, lease
contention, background dispatch, grace and proven final-round CI waits do not
spend recovery attempts. A per-head durable recovery budget exhausts into a
structured SEV1 event and one deduplicated page per exhaustion reason, never a
silent operator wait.
Background mergeability UNKNOWN is sampled in the same queue slot (three probes,
2.5 seconds apart by default). Settled UNKNOWN cycles retain a separate per-head
count and first-observation timestamp across queue/in-progress ticks and
transient probe failures. Gate-level `closer-head-mergeability-unknown` and
nonempty `not-eligible` declines containing only `pr-mergeability-unknown` or
`labels-unavailable` preserve the series and its event. Exceeding the recovery
cap pages only after the 30-minute stall floor. UNKNOWN waits and queued probes
remain active through K cycles; beyond K, normal backoff applies even before
exhaustion. The handler exposes only lane urgency for retained ownership,
keeping ordinary background decision fingerprints stable. A resolved different
blocker clears the
UNKNOWN series and its exhaustion event, allowing ordinary recovery to resume
while keeping successful `pagedReasons` receipts for per-reason deduplication.
A different exhaustion reason on the same head pages again.
The action cap follows the job's convergence budget; exhausted actions and
non-progressing refusals page only after a 30-minute wall-clock stall. A requested
pass owns its row until a new posting is observed. Active reviewer queue states
are exempt from the 30-minute unchanged-posting deadline. Live terminal PRs never
redrive. See [AMA Automated Recovery](data-model/ama-automated-recovery.md) for
state fields, retention and reset.

HAMREFUND-01 recognizes durable session-ledger signal/tool-host failures only:
`worker_killed` plus `SIGTERM`/`SIGKILL` in `failure_detail`, or exact
`codex-tool-host-unavailable` in `failure_class`/`failure_detail`. An unchanged
live OPEN head, readable absence of closing no-merge evidence, no local terminal
audit and a cleanly missing merged signal with repo producer evidence are
required. Reconciliation refunds series/target charges, retains lifetime charges
and suppression, settles the failed lease/pass and clears launch IDs into a
six-hour `non-execution` slow-retry window. The window survives replacement
admission; fresh heads reset it but cannot bypass the PR-wide lifetime ceiling.
Only bounded LEASEPARK-01 contention refunds reduce lifetime charges. Bare
`succeeded` rows retain ordinary success reconciliation and the one-refund-per-series
exit grant. HAMRETRY-01 settles the current PR's terminal launch before
admission: a live OPEN same-head probe without armed auto-merge, or a retryable
terminal audit, releases no-merge ownership under the retry caps, and the dispatch
record becomes `launch-terminal`. A readable `terminal_at` keeps a 60-second
grace for GitHub head propagation; a missing timestamp permits immediate
same-head settlement.
Merged success remains sticky. A shared read-only ledger snapshot excludes
terminal launches from fleet capacity. Pre-receipt intents never reserve fleet
capacity. Unreadable or budget-skipped receipted rows retain
same-PR ownership and reserve fleet capacity inside the bounded pending-launch
window. The watcher explicitly enables the shared snapshot through its retry
wrapper; a failed snapshot does not trigger per-record PostgreSQL queries.

Operator cancellation and native in-place repair can release a rekeyed
`dispatched` closer lease once the unique original `launch-terminal` receipt
and a fresh authenticated exact-LRQ lookup bind its dispatch to the carried
head. Complete retry evidence must show terminal non-success for the root and
every descendant. The PR intent lock and exact lease CAS protect replacement
custody. Repair performs the alias lookup outside the intent lock and checks
for a new owner under a reacquired lock before ordinary reservation. Without
a matching terminal receipt, ordinary ledger-proven repair admission retains
the lease. Sticky success, live and parked retries, interrupted rekeys and
unavailable evidence retain custody. Release leaves dispatch history and
charges intact.

An armed GitHub auto-merge retains terminal-success ownership only inside the
30-minute dispatched-lease window (`updatedAt`, falling back to `acquiredAt`);
observations do not extend it. A no-merge audit bypasses the hold. At expiry an
OPEN terminal launch settles as `failed-without-merge` and emits
`ama_closer.auto_merge_hold_released`, allowing ordinary bounded retries. A stale-active worker with ledger `succeeded`
uses this terminal-success classifier before retry/refund admission; the durable
record separately maps the observation to `unverified-terminal-success`.
Delivered wakes re-arm once per reconciled no-merge LRQ; running hammers remain duplicates. Without same-head
or audit proof, unknown merged evidence retains the existing success hold. See the [retry ledger](data-model/hammer-retry-cap.md)
and [dispatch records](data-model/ama-closer-dispatches.md) for fields and retention.

CEILINGPUSH-01 routes a moved head at the delivered-review ceiling to terminal
hammer remediation. The original review head and findings remain evidence;
the live head remains the remediation target. Native wake admission tolerates
only the stale-head and stale-verdict merge misses for this route, independently
of the legacy exhaustion dispatch reason or exhaustion snapshot; the merge
verdict allowlist stays unchanged. An already routed row retains ownership
without another write or `review-ceiling-closure-transition` event. The posted
lane settles `remediation-closeout` wakes as `skipped: review-ceiling-hammer-owned`.
The existing final-round wait records refusals and pages once after 30 minutes.
CEILINGOWNER-01 uses the same `reviewCeilingOwner` predicate in admission and
next-action evidence. When admission caps review to closure, even a head-bound
`rereview-exact-head` recommendation selects the final hammer (`review-ceiling`).
Existing explicit operator/orphan exceptions and the hammer-owned-head row keep
their ownership. A selected reviewer refused by capped admission emits one
`ama.next_action.contract_violation` record per head and retains the existing
bounded closure wait under `actor-admission`; exhaustion returns `needsOperator`
and pages once instead of requeueing or backing off indefinitely. No merge
eligibility check, ceiling count, configuration key or lifecycle state changes.
HAMCLOSEWAIT-01 measures a retained running/starting closer from its recorded launch or
confirmed dispatched lease progress, advancing existing final-round waits too.
An unchanged timestamp cannot extend the bound. Future timestamps seed new rows
at observation time but cannot advance existing waits until reached; retained
stalled/blocked/unknown/succeeded-awaiting-audit-or-merged-signal dispatches supply no launch progress. Other blockers and
immediate pages keep their existing behavior. HAMCLOSEWAIT-02 additionally
credits the process queue's running background dispatch, and its own pending
lease, from actual start for the existing dispatch timeout (15-minute fallback).
This credit is provisional: queued/restarted intent supplies none; undispatched
settlement restores the original clock and settled blocker; an overrun pages
once naming elapsed time and bound. Successful settlement retains the fixed
launch timestamp. Merge authority and lifecycle edges stay unchanged.
There are no new lifecycle states or review rounds. STOPHOLDREVIEW-01 posting
receipts and REVERSALPROV-01 reversal provenance remain independent requirements.

The background hammer queue rechecks the live PR state, head, draft flag, and
mergeability when each queued entry gets a slot. Changed or unreadable state
settles without launching a hammer; the next tick applies that outcome.

Hard-stop labels short-circuit both closure paths before the MSM decision. When
`merge-agent-skip`, `do-not-merge`, `no-merge-hold`, or
`merge-agent-stuck` produces the `operator-skip-label` gate reason, the
posted-review handler returns `skip-operator-skip` and keeps ownership of an
open PR so no daemon merge, hammer, or merge-agent dispatch can close it. If
the same held PR is already terminal (`merged` or `closed`), the handler clears
the no-progress lane and drops ownership instead of retaining a permanent row.
`duplicate-family-hold` is watcher-owned: it is projected from duplicate-family
census rows. Advisory candidates require current-head content corroboration
(pairwise changed-path Jaccard at least 0.3, excluding incident-record/code
pairs), or retain a previously corroborated pair while content is pending
(including head changes, failed reads, stale snapshots, and truncated listings).
Only complete current-head negative evidence releases that content hold; shared
identity alone does not create one. Pending or unverified census evidence never
removes an existing hold absent a verified suppression/operator release. Operator-adjudicated
`survivor-selected`, `survivor-merged`, and `abandoned` families retain holds
regardless of legacy or unavailable content, with existing exact-head
survivor/ignore releases. Candidate-local content read failures retain their original error status and
message through the adapter. The watcher catches them per candidate, preserves
the diagnostic and unavailable-content hold, and continues the repo census and
adjudicated loser closeout. The hold blocks autonomous merge lanes
without making the required
adversarial-gate status fail by itself, and clears on the next
census/reconciliation tick after the family deactivates or the candidate is
suppressed/released.

Key control points:

- **Shared predicate.** Both paths evaluate `evaluateMergeEligibility`
  (`src/ama/merge-eligibility.mjs`), which fails closed on empty required
  checks, non-mergeable state, stale heads, and a missing lease — the two paths
  cannot drift apart on "may this PR merge right now?". `BEHIND` also fails
  closed for daemon inline merge and for hammer closes when the branch requires
  strict up-to-date heads, branch-protection strictness cannot be determined, no
  recent hammer rebase/validation exists, the PR is not `MERGEABLE`, or the
  newer base touches files changed by this PR. Only the hammer's documented
  no-strict up-to-date lane may merge a `BEHIND` head after those guards pass.
- **Primary-change gate (HAMINTENT-02).** Both paths preserve changed
  regions in the protected author baseline's merge-base coordinates, resolved
  against the current PR base. Main integration may advance the final head's
  comparison base: collection proves protected-base and author-head ancestry
  before projecting the final tree onto the protected common base. Missing
  ancestry or an incomplete/mismatched projection retains the existing refusal.
  The projection keeps the complete file inventory. It materializes hunks for
  author and test paths, with full hunks for cited reversals and guard review
  carry-forward. This keeps unrelated main changes out of ordinary patch
  reconstruction without dropping rename or migration evidence.
  Guard hydration runs only for an authoritative review at a different head.
  Failed optional hydration retains scoped preservation evidence and requires
  exact-head review; cancellation and history deadlines retain their refusal.
  DERIVEDBLOCK-01 treats a declared generated block interior as preserved when
  its unchanged merge-base application-manifest declaration regenerates the exact
  final-head block in a bounded, network-denied scratch worktree. Marker lines,
  outside regions and other files remain protected. Unavailable or mismatching
  regeneration retains the existing refusal and recovery transitions; see the
  [declaration and sandbox contract](RUNBOOK-ama-closure.md#derivedblock-01).
  GENERATEDPRIMARY-01 applies the same proof to whole generated text files whose
  header declares an unchanged generator at the protected primary and final heads.
  Deleting the scratch output and reproducing the complete final file exempts its
  derived regions; source declarations and generator code remain protected.
  Missing proof retains the same refusal, with no new states or merge gates.
  Legacy generated-content proof lets the deployed Agent OS owner prove complete-byte preservation for
  three exact legacy JSON paths after the ordinary generated-content proof
  leaves a region refusal. The proof binds the canonical repository, path,
  merge base, author, and candidate. Producer deployment precedes consumer
  activation. See the [proof and deployment contract](RUNBOOK-ama-closure.md#legacy-generated-preservation).
  A HAM reversal requires a `Reversal-Authorized-By` trailer citing an authoritative
  blocking finding, or a non-blocking finding required by the effective
  `strict_non_blocking_remediation` policy, on its reviewed head. Non-strict
  advisory findings cannot authorize reversals. File/Lines must cover each reverted
  base line. Before author-line edits, `bin/hammer-edit-plan.mjs` uses the gate's
  shared finding-admissibility predicate and live effective policy. Inadmissible
  advisory `author-lines` edits are deferred without editing and enrolled through
  the existing findings backlog with a one-line reason; additive fixes changing no author line
  remain allowed. A failed backlog capture stops the edit. Blocking and strict-mode
  reversals retain final gate verification and the existing lifecycle.
  A valid cited non-blocking `in-place` plan instead receives correctable
  shape feedback (exit 21) to re-plan as `additive`, in either strict mode.
  This never permits a non-blocking in-place edit.
  An otherwise authorized `author-lines` plan outside its finding's cited ranges
  receives exit 21 with those ranges. Within the existing one-correction budget,
  re-plan within a cited range or as `additive` without removing or replacing
  author lines. The uncovered author-line plan never allows an edit; terminal
  evidence and policy outcomes remain unchanged.
  The world-fact stop rule classifies all helper and phase stops centrally.
  Helper input mistakes receive one correction, and readiness setup retries
  once before side effects. Exhausted closer faults defer without terminal-stop
  receipts; ended charged launches receive three bounded refunds per head before
  harness recovery parks and pages once. Review/head/CI/policy/GitHub facts keep
  stop authority. Canonical runner environment failures claim no local pass and
  leave the exact-head GitHub required gate authoritative. Unsupported pnpm
  workflows use this fallback; gated jobs/steps are excluded. Missing/floating
  pins and started script failures retain world authority. Exhausted pnpm startup
  retries return `validation-environment-failed` through existing non-counted
  closer recovery, without a skipped pass. Lifecycle values and smoke promises
  are unchanged. Every correction
  rechecks ordinary authority and ownership; no mutation is blindly replayed.
  HAMEDITPLAN-05 classifies every edit-plan error by origin. Plan JSON syntax,
  non-object/array shape, malformed head, citation, edit-kind and location mistakes
  receive exit 21 with both parsed finding sections and field-specific feedback.
  Use one object per invocation, once per finding for multiple edits. The existing
  run-wide correction marker allows one re-plan; a second refusal defers without
  editing under the world-fact stop rule. Review/run faults remain terminal, including head mismatches, untrusted
  reviewers, invalid states/verdicts and invalid run pins. Correction grants no edit
  permission and does not change reversal authorization or backlog deferral.
  HAMLINES-01 reads all cited ranges, including legacy approximate,
  multi-range and symbol-qualified forms; approximate endpoints stay exact.
  Leading range lists stop before explanatory notes; numbers in prose or symbol
  suffixes supply no coverage. Legacy symbol-qualified entries require a complete
  parenthesized numeric list, optionally prefixed by `post-diff`. Harness diff-line
  indices supply no file-line coverage, with or without a side annotation.
  Unreadable, missing or `unknown` coordinates refuse reversal authority; there
  is no file-level fallback. `L`/`line`/`lines` prefixes, matching file-path
  prefixes and `10..11` retain precise line coverage. Inputs over 512 characters
  are refused before regex parsing; unreadable text is in the bounded reason.
  All three evaluators receive the effective policy: closure eligibility
  (`bin/ama-check.mjs`), daemon pre-lease and in-lease merge checks, and the hammer's
  in-lease GitHub gate (`bin/hammer-merge.sh`). The hammer gate reloads the same
  merge-authority config as `ama-check`; strict remediation defaults to enabled.
  The uncited remainder stays protected. Authorization also requires
  verified closure ancestry and a `Worker-Ticket` of `HAM` or `AMA-PR-<n>`.
  The shared `hamCommitIdentityMatches` rule rejects any linked non-HAM author
  or committer, then accepts a linked HAM author, or an unlinked author with a
  linked HAM committer and the full terminal trailer set (`Worker-Class: hammer`,
  including `hammer-corp` / `hammer-claude`, the valid ticket, and
  `Closed-By: hammer (adversarial-pipe-mode)`). A rebase stamp on a linked foreign
  author cannot authorize a reversal, even with those trailers. Repeat the trailer
  for every finding whose
  fix edits primary-change lines, with `kind=blocking` or `kind=non-blocking` (blocking
  by default). Each reviewer family supplies its own latest final review; multiple
  final reviewers on the same head can be cited together. Split HAM commits by
  reviewed head when reviews differ; each commit binds one `Reviewed-Head` to its
  citations. Missing and unrelated citations remain refused. After a rebase
  (cited review head `diverged` from the HAM parent), REVERSALPROV-02 matches
  the protected region's removed/added-line multisets against the reviewed change,
  preserving occurrence counts and rejecting ambiguous matches. Distinct added
  content disambiguates identical deletions. Surrounding context, line offsets
  and changed-line order do not determine authorization.
  The authorizing HAM commit must overlap the projected region in its own
  parent's coordinates and remove the remaining parent-state content with
  sufficient multiplicity. Only removals inside that span count; identical text
  elsewhere supplies no authority. Earlier in-place repairs or split deletions
  may change the parent-state span before the cited final removal.
  A cited restoration of a primary deletion similarly binds the deleted
  content to the authorizing commit's additions, including in mixed replacements
  whose introduced lines remain present. File/Lines coverage still uses the cited
  review's coordinates. Insertion-only regions remain protected. For a closer
  using a review in its parent ancestry, citation coverage runs from the first
  through the last nonblank line of the reviewed insertion. The HAM removal
  proof still matches the full insertion with multiplicity. Rebase and lane
  citations retain full-span coverage. An earlier lane push needs lane proof
  for its own cited reversal. The closer's citation takes its authority from
  the verified finding on the reviewed head. In-place repairs may preserve
  the region while changing introduced text. Whole-file absence, opaque-file
  and rename preservation remain independent protections.
  A superseded citation additionally requires the original HAM reversal, with
  the same message, file paths, previous paths, statuses and ordered removed/added
  change lines and valid original authorization, in the first superseding
  GitHub review's immutable head. This original-commit proof retains hunk/context-run
  boundaries and newline-marker attachment; only context text/counts and hunk
  offsets may drift. Reordered edits or moved markers refuse the proof.
  REVERSALPROV-01 routes a linked HAM author with a foreign linked rebase
  committer through exact-SHA App validation or that immutable original proof,
  binding the same trailer set and reversal patch identity. Without either it
  reports `rebased-commit-unproven`. Foreign authors, conflicting identity
  trailers and unsigned web-flow commits remain `commit-provenance` failures.
  App validation does not waive supersession or finding coverage checks.
  Commit dates cannot prove freshness. A refusal names collector and evaluator
  rejection reasons in its
  `missingEvidence` and a HAM head missing only that authorization gets one
  exact-head re-review rather than an operator hold.
  A blocking finding the hammer disputes with concrete exact-head evidence is
  withdrawn through `bin/dispute-finding.mjs` as `withdrawn-by-hammer` (HAMFINAL-01:
  "Hammers judgement is final"). No re-review is requested; the gate, closer and
  self-cert accept the withdrawal, and a review whose every blocking finding is
  withdrawn projects `success (hammer-adjudicated)`. The held-lease hammer merge
  procedure dismisses only authoritative current GitHub review vetoes with
  complete durable, comment-verified withdrawal coverage. Standing findings and
  unrelated vetoes remain; read/dismissal failures refuse merge. Dismissed review
  bodies retain finding authority for predicate retries. Withdrawal reuse binds
  identity, evidence head and finding reviewed head; a superseding reviewed head
  requires fresh admission. Before
  applying a withdrawal, the finding's reviewed head must match the cited
  review and the evidence head must match the current evaluated head or have
  independent HAMWITHDRAW-01 coverage. Findings and withdrawals share one
  review-currency rule: authenticated HAM base/head provenance ending at the
  live head can compose with completed native remediation rounds from the
  daemon's repository- and PR-scoped store for finding applicability.
  A head-match waiver or cross-head withdrawal requires each native edge to
  be a proven comment-only final handoff with re-review suppressed.
  Ordered exact delta comparison and clean bidirectional Git replay of
  context-only changes independently prove rebased commits, with the existing
  exception for authenticated HAM remediation commits. A verified prefix followed entirely
  by launch-attributed remediation or PR-update commits preserves applicability
  of the latest authoritative findings. Native final-fix-all recovery proves
  the replay from the repair epoch's source, including an attributed prior
  round when the source follows the review, and requires exact signed branch publication for each suffix commit
  from that epoch's launch and worker. A retained native publication can carry
  findings through one exact, replayable merge of the same repository's `main`
  if every other first-parent successor has independent publication authority.
  A manual conflict resolution outside exact replay retains the refusal and
  gives the review-service owner the failed proof boundary. Disputing findings
  requires evidence at the live head. This proof alone cannot waive head match or reuse a withdrawal
  from before the suffix. A proven
  rebase reuses the original withdrawal without rewriting its durable head or
  posting again. Partial withdrawals reduce the standing blocker count.
  Unproven currency admits neither findings nor dispositions and refuses merge
  with the exact missing proof; unrelated pushes cannot inherit an old edge. A branch
  reset cannot reuse descendant-head evidence. `ama-check` also matches the
  HAM comment's node ID, author and full-body digest to successful durable
  admission; a posted comment from a failed admission resolves nothing.
  Legacy disputes with nullable resolution grant no final prompt authority. Before
  opening the existing database, the helper checks effective UID ownership of
  daemon state and the configured pager sink. Only the latest authoritative
  review shown applicable to the live head may be disputed.
  Neither reversal authorization nor dispute raises `hq decision raise`. Proven reversal
  refusals hold merge. Selected R05 `primary-change-repair` admits hammer repair
  under the unchanged authorization and merge predicates. Callers without that
  selected intent retain `needsOperator: true`; an attributable current-head
  `merge-agent-requested` event can dispatch the existing operator recovery lane.
  An attributable text reversal without verified authority first requests one
  durable exact-head review. Zero blocking findings authorize its recorded
  regions at that head. Blocking findings enter normal remediation. A second
  unverified reversal on that head uses the operator route.
  Without selected repair intent, the closer returns `primary-change-repair-required`; the daemon returns
  `primary-change-needs-operator` before the closer. OWNERPROOF-01 admits repair
  after 15 minutes without proven ownership (`OWNERPROOF_IDLE_MINUTES` overrides
  the bound), with a PR-wide clock that survives head changes. Refused or thrown
  launches consume the same two per-head attempts as successful dispatches,
  except proven transient waits. Quota status read failures (via
  `harness-hold:<reason>` or an explicit `holdReason` regardless of outer reason) and
  `stacked-base-read-failed` refund the reservation; genuine quota exhaustion
  still spends it. Settled final rounds and exhausted review cycles route to
  HAM even when the reviewed head is older. The next ownerless observation
  pages with both outcomes' reasons in the message and payload. Unreadable ledger evidence
  advances the idle clock; proven live ownership clears it. This watchdog precedes
  ordinary automated recovery and comment-only CI handling while observing or exhausted; scoped
  operator merge-agent fallback keeps precedence. Store failures retain a held
  `ama-pending` result and page through the independent alert outbox. Disputes
  no longer page or spend the review cap.
  Each finding's latest reserved comment is included, up to the context byte cap,
  with REST node IDs preserved. Trusted HAM author plus durable comment
  reservation/digest is required for dispute prompt context. Failed reads defer as `gate-read-failed`.
- **`strictNonBlockingRemediation`** controls advisory remediation for an exact-head
  review. Deferral queues known non-blocking findings before inline merge.
- **`strict_mode`** (default `true`) limits approval and terminal-evidence
  exceptions. A current-head `operator-approved` can override the verdict.
  Strict mode requires zero findings for that exception. The daemon verifies
  approval again inside the merge lease.
- **`auto_hammer_on_eligibility_miss`** (default `false`): historical.
  It gated the auto-hammer dispatch when it was introduced, but since MSM-04
  the runtime no longer reads it — the hammer route keys on the configured
  `worker_class`/review-cycle exhaustion plus the hammer-remediable
  miss-reason classification. The key remains schema-accepted so existing
  configs validate.
- **`watcher.ama_hammer_dispatch_mode`** (default `inline`): controls only
  whether the posted-review phase waits for the hammer `hq dispatch` call.
  `background` keeps the same MSM hammer path but submits it to a process-local
  queue with one entry per PR@head, a backlog-scaled limit across different
  PRs, and FIFO eligible waiters. The configured floor defaults to three and
  the process queue ceiling is 32 (or the floor when configured higher).
  Each run retains its domain-policy ceiling, enforced by the closer's
  backlog-based admission check before worker launch; the first domain does
  not configure the shared queue. Worker admission owns host pressure. The queue
  serializes different heads of one PR, and the closer checks active same-PR launch records before
  dispatch. Changing `watcher.ama_closer_max_concurrent_launches` requires a
  watcher restart because the process-local queue captures it on creation.
  The watcher logs `AMA hammer dispatch <started|queued|in-flight> in
  background...`, then a settle log, while the review row remains `ama-pending`
  instead of falling through to merge-agent. Unknown or unreadable values fail
  safe to `inline`.
- **Kill switch.** `autonomous_merge_execution_enabled: false` (followed by
  an adversarial-watcher bounce) disables BOTH paths: the watcher writes a
  fail-closed `autonomous-merge-execution-disabled` audit recording which
  path would have run, and leaves the PR for manual operator intervention.
- **Repository merge off.** The config-only
  `roles.adversarial.merge_authority.disabled_repositories` list (default `[]`)
  selects the existing disabled-merge branch and R02 operator hold for listed
  repositories with reason `merge-disabled-for-repository`. Closure dispatch,
  daemon, fast-merge and all finalization merge surfaces refuse, including
  injected adjudicate and local fallback surfaces before lane routing. The
  public closure result preserves R02 through watcher coexistence, which returns
  `await-operator` without automated recovery. Review and remediation paths
  remain unchanged. Names compare lowercased; duplicates are rejected.
  Operators merge these PRs manually after both config readers support the key.
- **No re-hammer loop.** A stale head does not spawn a second hammer chain;
  the daemon records `stale-head` as permanent for that validated head and
  the new head enters its own review lifecycle.

---

Native exhausted CI-repair wake admission shares the closer's hammer-work
rule. Red required CI and a stale pre-remediation verdict admit a wake, while
current-head blocking verdicts and other holds keep their existing refusals.
Ownership and wake inputs exclude the pipeline's adversarial-gate status, and
an empty same-head verdict alone does not establish an unreviewed repair head.
Interrupted dispatch recovery supersedes age/dead-owner wake settlement. A later refusal cannot
prove whether an interrupted submission reached HQ. The keyed native recovery
contract below owns settlement.


## 3) Fast-merge skip lane

Source of truth:

```text
data/reviews.db.reviewed_prs
```

Fast-merge is a watcher-owned bypass lane for narrowly allowlisted PR labels.
It is gated by `FML_WATCHER_SKIP_ENABLED=true`; when the flag is false, the
watcher records audit-only `would-have-skipped` entries and still runs normal
first-pass adversarial review.

### Additional watcher states

| Field | Value | Meaning |
|---|---|---|
| `pr_state` | `fast_merge_skipped` | watcher deliberately skipped first-pass review for an authorized head |
| `pr_state` | `fast_merge_merged` | merge-agent merged the authorized fast-merge head |
| `pr_state` | `fast_merge_closed` | PR closed without merging after entering the fast-merge lane |
| `pr_state` | `fast_merge_blocked` | merge-agent or watcher refused to complete the fast-merge lane |
| `review_status` | `fast_merge_skipped` | first-pass review was intentionally bypassed for the stored authorized head |
| `fast_merge_audit_status` | `pending` | a fast-merge state transition happened but its audit JSON still needs retry |
| `fast_merge_audit_status` | `written` | the audit JSON for the latest fast-merge transition was persisted |

### Authorization rule

The label alone is never the authority. The watcher may set
`fast_merge_authorized_head_sha` only when all of the following are true:

- A current allowlisted `fast-merge:*` label is present and `fast-merge-veto` is absent.
- The current PR head SHA can be fetched successfully.
- The issue timeline both records the authorizing label and corroborates the
  authorized head SHA by pairing the most recent allowlisted-operator label
  event with the live PR head from `pulls.get`.
- The changed-file list matches the allowlisted category shape. For example,
  `fast-merge:submodule-bump` is limited to known gitlink paths, and
  `fast-merge:spec-hash-rebind` only allows a tiny spec-lock/spec-hash rebind.
- Any commit, force-push, or head-restore event at or after the label
  invalidates the authorization.

If that proof is missing, the watcher fails closed to the normal review path.
When the fast-merge label is later removed, or `fast-merge-veto` appears, the
watcher resets the row back to normal first-pass review and records the recovery
transition in the fast-merge audit stream. Recovery scans are bounded per tick
to keep skipped-row cleanup from monopolizing the watcher.

`reviewed_at` stores when the watcher processed the skip. The label application
time remains in the audit entry as `authorized_at`; do not use `reviewed_at` as
the operator-label timestamp.

### Merge-agent contract

> **Historical naming note.** This subsection describes the fast-merge
> bypass lane's close path only. It predates the MSM two-path merge
> authority above and is NOT the normal-PR closure authority; under AMA,
> an active fast-merge state on a PR is fail-closed for the MSM paths
> (`fast-merge-state-unsupported`) and closes through this dedicated lane
> instead. Kept as-is because the lane and its states remain live.

`fast_merge_authorized_head_sha` is the commit the operator effectively approved
for the bypass lane. The follow-up daemon now actively consumes
`fast_merge_skipped` rows and closes them through the fast-merge path:

- it re-checks the live PR head, the live fast-merge authorization label, and `fast-merge-veto`,
- summarizes `gh pr checks --json name,state,bucket,workflow,link` output for pending/failed/successful CI,
- re-summarizes checks in the immediate pre-merge window,
- merges with `gh pr merge --squash --admin --delete-branch --match-head-commit <authorizedHeadSha>` and explicit sanitized `--subject` / `--body` through gh (the deployed adapter cannot yet forward these message fields),
- records `fast_merge_merged`, `fast_merge_closed`, or `fast_merge_blocked`,
- leaves retryable GitHub merge refusals in `fast_merge_skipped` while writing
  the refusal reason to the row's failure fields for live operator visibility,
- and requeues normal first-pass review when the head changed, veto appeared, or the authorization label was removed.

Before recording `fast_merge_blocked` on a merge error, the daemon must re-fetch
PR state; if GitHub already shows the PR merged, the durable state becomes
`fast_merge_merged` instead so partial merge success cannot be misreported as a
blocked refusal. If GitHub instead refused the merge but the PR remains open at
the authorized head, the row remains `fast_merge_skipped` for a later retry and
its failure fields carry the refusal reason. Fast-merge audit JSON is stored separately under
`data/fast-merge-audits/`; it is not part of the reviewer runtime
`data/reviewer-runs/` ledger. Skip and close records share the directory but
carry distinct audit-type discriminators, and terminal close-path audit failures
leave `fast_merge_audit_status='pending'` on the row so the watcher retry lane
can re-emit the audit. The close record's `closingKeywordRewrites` combines title
and body rewrites; see [Fast-Merge Audits](data-model/fast-merge-audits.md).

---

## 4) Reviewer body capture and merge closeouts

Source of truth:

```text
data/reviews.db.reviewer_passes
data/reviews.db.pr_merge_closeouts
```

Reviewer-pass body capture is additive state on `reviewer_passes`:

| Field | Meaning |
|---|---|
| `verdict` | Normalized reviewer verdict: `approved`, `comment-only`, `request-changes`, or `dismissed`; pending GitHub reviews are not persisted as captured bodies |
| `body_md` | Markdown body captured from the GitHub review/comment artifact |
| `gh_comment_id` | GitHub comment or review artifact identifier; non-null values are unique |
| `body_captured_at` | Time the body scraper captured `body_md` for that pass |
| `worker_run_id` | Session-ledger `worker_runs.run_id` for a dispatched reviewer, when resolved |
| `metadata_json.launchRequestId` | Real worker-pool launch request ID or `null`; never an adapter reattach token |
| `metadata_json.reattachToken` | Adapter-owned session/request/idempotency handle, kept distinct from launch provenance |
| `metadata_json.workerRunAttribution` | `resolved`, repairable `pending`, or `not-applicable` attribution state with bounded lookup evidence |

Reviewer settle retries transient ledger contention before leaving attribution
`pending`. The reviewer-pass backfill CLI repairs pending rows by the real
`launchRequestId`; reattach-only rows are never eligible. The full field and
repair contract is catalogued in `docs/data-model/reviewer-passes.md`.

The runtime/post outcome becomes terminal before delivery handoff and token
lookup. Accounting subsequently enriches that terminal pass atomically without
changing its end time or replacing its outcome. Failed primaries and later
fallback passes retain separate ledger attempts, sessions and review artifacts.
Reaper recovery checks the current pass state inside the delivery transaction;
an already terminal pass cannot charge delivery or recovery budgets again.
Absent runtime head inputs omit the optional completion fence. Posted success
overriding a failed settlement removes both persisted and incoming failure keys.
Timeout settlement merges into transaction-current metadata so concurrent
attribution enrichment survives. The spawn's existing outer `finally` releases
its memory and disk reservation even when both settlement writes fail; these
repairs add no lifecycle states or transitions.

The review poster treats a captured body for the same repo, PR, reviewed head,
reviewer model, and pass kind as its durable post checkpoint. If reviewed-
attestation signing or recording fails after that checkpoint, a watcher retry
skips the GitHub mutation, reuses the stored body rather than a newly generated
body, and resumes the attestation path. Signing uses the shipped flag-based
`hq attest sign` contract; the verified result is then persisted through the
owner-context `hq attest record --payload -` bridge. Signer output is accepted
only when the signed envelope preserves the payload exactly and binds
`signature.subject` to the reviewer identity; cryptographic acceptance is
delegated fail-closed to `hq attest record`.

For reviews bound to a concrete head SHA, the post-publish capture path must
verify the matching GitHub review artifact before stamping `body_md`. That
verification retries bounded transient `gh api` failures and bounded
read-after-write misses before failing closed, so a temporary lookup outage or
GitHub list-endpoint lag does not immediately create a posted-but-uncaptured
review state. Reviews without a reviewed-head binding remain best-effort and
may store the body without `gh_comment_id`.

`pr_merge_closeouts` tracks the post-merge closeout scrape/post lifecycle for a
single `(repo, pr_number)`:

| Field | Meaning |
|---|---|
| `created_at` | Row creation time for age-based triage before any stage timestamp is set |
| `closeout_body_md` | Markdown body that will be, or was, posted as the merge closeout |
| `closeout_authors_json` | JSON array of GitHub authors attributed in the closeout |
| `closeout_posted_at` | Time the closeout comment was posted |
| `body_captured_at` | Time the merge-closeout body was scraped/captured |
| `scrape_last_checked_at` | Last time the scraper checked the PR closeout state |
| `empty_confirmed_at` | Time the scraper confirmed no closeout body was available |
| `merged_at` | GitHub `mergedAt` observed by the closeout scraper for scrape diagnostics; `reviewed_prs.merged_at` remains canonical for merged-state decisions |
| `gh_artifact_refs` | JSON array of GitHub artifacts used by the closeout, e.g. comment references |
| `scrape_attempt_count` | Count of failed scrape attempts persisted on the row for triage of chronic failures |
| `scrape_last_error` | Truncated error string from the most recent scrape attempt that failed |

Lifecycle:

1. A row is created when a merged PR becomes eligible for closeout capture.
2. The scraper records `scrape_last_checked_at` on every poll.
3. If a body is available, it records `closeout_body_md`,
   `closeout_authors_json`, `gh_artifact_refs`, and `body_captured_at`.
4. If no body is available and the scraper reaches its empty-result threshold,
   it records `empty_confirmed_at`.
5. When the closeout is posted, the poster records `closeout_posted_at`.

`closeout_authors_json` and `gh_artifact_refs` must be JSON arrays when present
and may only be set alongside `closeout_body_md`. `closeout_posted_at` also
requires a captured body. `empty_confirmed_at` is the mutually exclusive
no-body outcome and must not be combined with `closeout_body_md`.

The scrape-pending index is keyed by `scrape_last_checked_at` for rows whose
`empty_confirmed_at` and `closeout_posted_at` are both unset; consumers must use
that state instead of table-scanning all historical merged PRs.

Retention is intentionally indefinite until a closeout archive/prune job exists;
the scrape-pending index keeps active scans bounded while preserving historical
closeout evidence for audit reports.

`empty_confirmed_at` is **not** a terminal guillotine. Settled-empty rows
are kept observable on a slower cadence (default 1 hour between scrapes)
until the row is more than 24 hours past `merged_at`, so a late closeout
comment posted after the 10-minute settle window still has a path to
upgrade the row to `closeout_body_md`. The comment-window upper bound
matches: comments posted up to 24 hours after `merged_at` are eligible
for capture; past that the terminal-empty decision stands. The watcher
caps `listPendingMergeCloseouts` to 20 rows per tick (fresh debt first,
chronic failures last via `scrape_attempt_count`) and also bounds the
batch by a 60s wall-clock budget enforced between rows: once the budget
is spent the remaining rows are deferred to the next tick instead of
stalling `pollOnce` behind a serial `gh api --paginate` × retry budget
per row. Freshly-merged rows always come first via the pending-list
ordering, so what gets deferred under a chronic-failure backlog is the
chronic-failure tail, not new debt. Failed scrapes upsert a debt row
with `scrape_attempt_count` bumped and `scrape_last_error` populated so
chronic failures are triageable off the hot loop instead of being
retried silently every tick; the failure-debt persist itself is
wrapped in the same SQLITE_BUSY retry as the success path, so brief DB
contention cannot silently drop the attempt-count signal. When a row
later recovers and a non-null `closeout_body_md` is captured, the
upsert resets `scrape_attempt_count` to 0 and clears `scrape_last_error`
so triage queries can distinguish currently-broken rows from
previously-broken-now-fine rows. `gh` stderr classification is content-
sensitive: a parsed non-empty stdout is accepted even when stderr
carries a benign banner (update notice, deprecation, ratelimit warning,
"Note:" header), with the stderr logged at warn; only stderr matching
fatal patterns (`error:`, `gh:`, `HTTP 4xx/5xx`, `GraphQL`, auth
failures) or stderr alongside an empty parsed result trips the retry-
then-fail path. Individual non-JSON lines in `gh`'s stdout are skipped
with a warn and the surviving parsed entries are kept; only an all-
non-JSON stdout falls through to a parse-error retry.

---

## Failure/stop codes worth remembering

### Queue stop reasons

| Code | Meaning |
|---|---|
| `operator-stop` | human explicitly stopped the job |
| `no-progress` | worker did not leave a durable rereview request |
| `max-rounds-reached` | bounded loop cap hit |
| `stale-review-head` | consume-time stale-job guard, or active-worker stop when a known workspace proves the new PR head is outside the worker's local history |
| `newer-review-pending` | consume-time stop for a job with no `revisionRef` when a newer review is already pending on the PR; retriggerable (same shape as `stale-review-head`, which takes precedence whenever the job has a `revisionRef`) |
| `revision-superseded` | pending-job stale-head release: a newer PR head exists before this job can spawn |

### Common failure classes

| Class | Typical cause |
|---|---|
| launch failure | checkout/auth/workspace prep problem |
| base-branch-resolution-failed | legacy job is missing `baseBranch` and GitHub could not prove the real PR base |
| artifact failure | missing `codex-last-message.md` or invalid `remediation-reply.json` |
| branch-contamination | rereview audit found patch-equivalent commits already on `origin/<baseBranch>` |
| review failure | reviewer auth/path/token/runtime issue |
| malformed title | PR missing required creation-time tag |

---

## Operator quick checks

### Queue view

```bash
find data/follow-up-jobs -maxdepth 2 -type f -name '*.json' | sort
jq '.' data/follow-up-jobs/in-progress/<jobId>.json
```

### Workspace artifacts

```bash
ls -la "$HQ_ROOT/adversarial-review/follow-up-workspaces/<jobId>/.adversarial-follow-up/"
jq '.' "$HQ_ROOT/dispatch/remediation-replies/<storage-key>/remediation-reply.json"
```

### Watcher row

```bash
sqlite3 data/reviews.db "select repo,pr_number,review_status,pr_state,review_attempts,posted_at,failed_at,rereview_requested_at,rereview_reason from reviewed_prs order by id desc limit 20;"
```

---

## If something looks weird

Check in this order:

1. queue JSON
2. workspace artifacts
3. SQLite row
4. watcher logs
5. worker log

That order usually gets you to the truth fastest.

HAMINTENT-02 final-review clarification: refusal page enqueue failure releases
its guard for a later observation; transport delivery is independent. Reversal
authority uses the parsed blocking verdict and latest authoritative review in
parent ancestry. Disputes request no re-review (HAMFINAL-01); a failed
withdrawal refunds its reservation and records nothing. Owner refusal (CLI 78) occurs before SQLite opens. Untrusted posted HAM
provenance (CLI 79) refunds its reservation before closing. Both produce a
no-merge handoff.

HAM finding authority is scoped per reviewer family on the same reviewed head. An authoritative review from any family on a newer descendant head supersedes older-head citations. Finding disputes use the same freshness rule; the hammer's withdrawal is final and requests no re-review. The hammer prompt includes the effective strict non-blocking policy; ama-check and the in-lease gate resolve module config and code-pr domain policy with the same precedence as daemon closure.

STANDUPGATE-02 adds a daemon-only clean transition for an empty rollup only
when the operator explicitly lists the repository in
`roles.adversarial.merge_authority.no_ci_repositories` (default `[]`) and live
GitHub configuration corroborates that declaration. Reads reject Actions and
known external-CI config files at base or reviewed head, any head check suites
or commit statuses, and required checks/workflows in classic protection or any
page of effective branch rules. The live proof substitutes CI and waives the
required adversarial-gate protection predicate for this repository's daemon call
only. Keep the domain's `branch_protection.required: true`; every other repo and
every call without proof retains the protection gate. Until parent Python and
shell loader parity ships, enable via the watcher environment override only;
the new key is unsafe in shared `config.yaml`.

The strictly zero-finding settled-success head still passes all identity,
attestation, primary-change, mergeability, head, hold and lease gates. The real
rollup and cheap eligibility run first; only `ci-not-green` plus optional
`branch-protection-missing-gate` may proceed to a probe. Terminal-head refusal
keeps its original position for ordinary paths and short-circuits probe work.
Under the lease, already-merged and head checks precede configuration reads.
Evidence is recorded as `ciConfiguration: { reason: "no CI configured", ... }`
in pre-lease audit metadata and the successful attempt. Permanent read errors
(including permissions, malformed/truncated data and unsupported flags) log a
refusal and retain the original reasons for hammer handoff. Only transient
lookup errors defer/retry and exhaust as `gate-read-failed`, `permanent: false`.
Independent reads run concurrently with 1-second subprocess timeouts and no
inner transient retries. Revoked proof or new CI fails closed without permanently
locking the head or requiring manual close; later ticks evaluate real CI again.
A merged daemon result remains terminal for dispatch and never sends this clean
head to the hammer's non-empty-remediation contract.

HAMHISTORYBUDGET-01 / HISTREADLOAD-01: primary-change verification has a nominal
90-second load-scaled deadline covering history, rate admission and optional
proofs; explicit effective budgets are honored without rescaling.
An inner timeout returns retryable head-scoped `history-read-failed` evidence, cancels
history children and yields an acquired merge lease through the existing release
path. A later attempt revalidates the exact head. Native immutable reads may
survive a shorter tick deadline only within this bound; standalone rescue
readers use the same bound and defer exhausted quota. Preservation and
reviewer-authorized reversal predicates are unchanged. The hammer supervisor
can expire first under load and select its existing timeout/overload deferral.
Semantic blob/tree/pagination rejection aborts sibling publications and purges
head checkpoints; transport timeouts retain completed partial work. Progress
retention and operator purge do not change lifecycle states or merge authority.

PRIMARYCHG-01: unknown primary-change evidence defers merge and is recomputed
on each pipeline tick. CAPROUTE-01 treats a live-head hammer stop for
`primary-change-unknown` (including legacy audits) or
`primary-change-read-failed` as an evidence hold, rather than a final no-merge
judgment. Before ordinary eligibility, each closer pass on an open PR probes
that evidence once, including CYCLECAPHAM-01 / CIBLOCKHAM-01 owner routes and
non-closer-authored stale-review heads. The closer returns
`hammer-stop-awaiting-input-change` with `recoveryWait` and pages once per
head while evidence remains unknown or unreadable. A computable answer
persists `releasedBy: ['primary-change-evidence']`; head, base, mergeability,
checks changes or a conflict can also release the hold. Release resumes
ordinary gates, leases and retry caps. A proven primary-change reversal remains
refused. Launch records alone cannot establish a baseline.

The shared source predicate can account for a completed local
final documentation follow-up between a forward-rebased review and the first
HAM commit. The exact worker publication, linear commit replay and disjoint
documentation delta are checked when collecting the head's history. The
publication's worker-job trailer keeps that history out of the completed
cache. Transient reads use the existing uncached primary-change evidence
hold and allow another attempt on the same head.
Malformed stored replies, damaged sibling job records and complete non-transient
GraphQL errors retain the ordinary refusal instead of an evidence-read hold.
The parent proof applies only to the first HAM commit at the current tip;
later HAM commits require other existing authority.
Reversal authority still requires the cited finding to cover the full reviewed
span and the HAM patch to cover the corresponding parent content. A refusal
retains the existing primary-change transition. [Published parent proof](RUNBOOK-ama-closure.md#completed-documentation-remediation-between-review-and-ham)

PRIMARYOPAQUE-01: a changed opaque added/modified file can leave the evidence
hold when an unchanged `package.json` artifact build script, already declared
at the author head, rebuilds the final head's exact blob in a bounded,
network-denied scratch worktree. The shared primary-change collector gathers
this proof after history-cache lookup on each evaluation. Other source regions
remain protected. Undeclared, failed, mismatched or unsupported builds retain
`primary-change-unknown` and the existing evidence hold/escalation transitions.
See the closure runbook's declared opaque build outputs contract.

## Deploy drain deferrals (DRAINDEFER-01)

An exit-6 `dispatch refused: drain in effect` refusal persists
`deferred-by-drain` with its epoch and releases the unlaunched pending lease.
The watcher bypasses lane backoff without charging no-progress counters only
while the current-head hint is less than 300 seconds old. Existing lane debt
is preserved. Each closer pass polls `hq dispatch drain-status --no-reap`; only
a confirmed active drain refreshes `updatedAt` and the epoch. Missing, invalid,
future or expired timestamps resume ordinary accounting; the lane retires
expired hints even when closure is never called. Either AMA kill switch also
retires the hint without polling or dispatching.
Once clear, normal dispatch resumes in existing order and within the existing
capacity cap, including background mode. Failed status reads fall back to
normal admission; no new eligibility or fail-closed gate is introduced.
Other exit-6 refusals retain their existing handling.

After deployment, verify deferred closers launch within one watcher pass after
the drain clears, subject to existing capacity. Inspect the durable closer
records for `deferred-by-drain`/`drainEpoch` and confirm watcher logs contain no
slow-lane deferral for a freshly confirmed drain-deferred head. Disable either
AMA switch on a deferred head and confirm ordinary backoff resumes; stop
closer polling and confirm the bypass expires after five minutes. No config change or migration is
required. The offline handoff smoke and drain regression fixtures cover this
scheduling contract without dispatching live workers.

LEASELIVE-01: dispatched closer lease reclamation checks the recorded launch and
retry chain through the shared closure-ownership liveness classifier. In-flight
launches retain ownership at any age. Known-terminal launches keep the existing
age/outcome rule with a load-aware 30-minute base; unknown liveness uses the
load-aware worker execution timeout schema ceiling plus 30-minute margin
(nominally 24.5 hours). Dispatch and periodic
reclamation share this rule, as do closure arbitration and remediation exclusion.
Pending reclamation, sticky success, terminal auto-merge holds and retry/lifetime
caps keep their existing behavior. Status reads cannot retire a replacement lease
installed during the read.

LOADAR-01: operational timeout bases use the existing shared load-aware helper.
WATCHERTIMER-01: each nominal timeout is scaled once, with a platform ceiling
of `2^31 - 1` ms even for `Infinity` policy caps. Composed reviewer timers clamp
slack and sums without another multiplier. The poll watchdog consumes the
already-scaled reviewer budget, keeps the 30-minute floor and caps every
workload or configured deadline at 24 hours. Expiry retains the existing fatal
recovery behavior; a timer overflow cannot manufacture an immediate expiry.
Closure waits scale the 30-minute base or its existing env override; confirmed
live launches report "still running after N minutes" at the effective bound.
The exhaustion flag, retry cadence, page receipts, ownership states and
transitions remain unchanged. Merge-lease and waiter deadlines store their
effective load-aware 900-second base at acquisition and are read without
rescaling. The [wait inventory](load-aware-wait-inventory.md) lists consumers
and fixed cleanup/polling exceptions.

LEASEFAIR-03 keeps lease contention within the existing deferred/dispatch flow.
A progress-aware closer waits while service advances, up to the load-aware
ceiling, and records the holders it observed. Green exact-head wait expiry gets
two in-run acquisition retries with fresh admission snapshots. Final green
exhaustion is a retryable deferred audit, never a terminal no-merge; the next
pass refunds failure charges and resumes without contention backoff. The daemon
shares FIFO arrival order. All holder transitions, including LEASEFAIR-02's CI retry hold,
are retained in the bounded per-base JSONL history.

Posted-review cleanup serializes posted-review handling per review root/repository/PR within
the watcher process. A soft caller deadline leaves the guard held until the
concrete coexistence operation and handler both settle, preventing a later poll
at any head from pruning an active reservation. Competing polls return
`posted-review-in-flight`; other PRs continue. Success and rejection release the
guard for the next poll, and late failures remain logged and rejection-observed
by the existing step promise race. Candidate cleanup falls back to the stored
review base when candidate base metadata is absent. No durable states or merge
authority change.

<a id="interrupted-dispatch-intents-lac-2081"></a>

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
A successful process exit alone never proves a merge; normal success grace,
auto-merge holds, live retries and unreadable evidence retain their authority.
The watcher reaches this path for a dead pending owner before its in-flight
wait and can admit the next eligible closer on the same pass.
SDK launch replies supply ticket, repository and head identity. The producer
owns backend schema projection and compatibility; this consumer does not join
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

Receipt lookups use the ledger's load-aware 30-second nominal budget with at
most three attempts and 100/200ms backoff for adapter-marked transient failures.
`preReceiptReconciliation.query` records key or ticket query, timeout, bounded
attempt results, adapter reason and detail, backend/source, row count and launch
IDs. Failure diagnostics log when the evidence changes. Census and builder
routing retain ledger failure details and suppress unchanged repeated failures.

CLOSERINTENTRECON-01 makes closure orchestration and the recovery reaper invoke
that same fenced reconciliation before deferring to an unresolved intent, at
most once per named intent per pass and only for a dead/expired lease holder or
an elapsed intent deadline. The intent is located at
`lease.rekeyedFromHeadSha || lease.headSha`; per-PR admission also includes that
pre-rebase head. Reconciliation validates the current rekeyed lease and compares
its full snapshot across yielded reads before mutating it under the existing
lease lock. Proven absence defers the current lease on that pass; a canonical
receipt promotes it; unreadable or ambiguous evidence preserves the wait.
Live submitters within the deadline retain ownership. Query budgets, absence
rules, operator settlement and retry charging are unchanged.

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

CLOSERORPHAN-01 carries that settled exact-head `no-launch` proof into worktree
reclaim before a replacement intent overwrites it. Only unknown liveness caused
by missing launch metadata, with a successful empty query for the settled
record's idempotency key, permits host teardown without `--force`. Host refusal
retains the proof and defers the pending lease; a bounded refusal reason in
`preReceiptReconciliation.orphanReclaimRefusal` suppresses repeat events for an
unchanged refusal across polls and restarts. Successful teardown proceeds through
ordinary dispatch. Plain unknown and launch-bound live/unknown runs still hold;
the pending lease defers before replacement intent publication, preserving the
settled no-launch proof for later admission.
Existing lifecycle states, transitions and smoke promises are unchanged.

CLOSERDEADSLOT-02 also resolves a launch-bound self-owned slot when dispatch-files
cannot supply its launch ID: the public workspace inventory must identify one
present slot with an available manifest, and the exact launch ledger inventory
must contain one matching terminal branch-holder run. This includes failed
`spawn_never_registered` runs with no worker-id registration row. Active,
ambiguous, mismatched and unreadable evidence retains custody; this fallback
never uses a dead PID to release an active run. The normal host teardown remains
authoritative, and a refusal prevents replacement dispatch. Deferred unknown-run
events include the liveness reason and known launch ID. The no-launch orphan
bridge and existing lifecycle states, transitions and smoke promises are unchanged.

Settlement defers a matching pending lease and rolls back the intent retry
increment once; retry ledgers and merge eligibility remain authoritative.

`bin/settle-legacy-closer-intent.mjs` also supports expired keyed intents. For
keyed recovery it additionally queries the entire closer ticket at or after
`lastAttemptedAt`, without repo/head filtering. A successful empty ticket query
proves absence even if a recorded predecessor ID names another worker or the
key read is unreadable (`closer-ticket-no-launch-proven`). Any closer row in
that window refuses this ticket-based recovery. The SDK query is grant-scoped;
it does not reproduce the deleted Postgres reader's global unidentified-row
check. The consumer uses an inclusive UTC attempt boundary and adds no
repository, head or terminal-status filter. Full grant coverage is an activation
prerequisite; filtered emptiness is not independent proof of global absence. An operator key read returning zero cannot bypass an unreadable
supplemental ticket query. A unique own-key terminal closer receipt can instead
be recovered with the same identity rules as native reconciliation, including a
missing ticket. Apply records `settlement-authorized` before recovery and
`settled-terminal-receipt` only after ordinary terminal reconciliation settles
the matching lease. A live receipt is refused as `closer-receipt-exists`; an
unsettled terminal receipt reports `receipt-settlement-pending`. Dry-run previews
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


Native reconciliation now owns interrupted `dispatching` intents. A persisted
per-attempt HQ key and fenced prepared/submitting phase either recover an exact
receipt (`dispatched`) or prove no submission (`no-dispatch`, terminal deferred
pending lease, one intent-budget rollback). A later wake refusal or stale-lease
reaper cannot infer no launch from age or caller death. CLOSERGATE-01 scopes
unknown ownership to the intent's own PR and head. Pre-receipt intents never
appear in global launch admission or consume concurrent-launch capacity, even
when fresh or held by a live writer. Keyless legacy records retain the existing
stale/orphan escapes in active-record listings. Authoritative merged/closed PR
state holds nothing. At the fixed inspection deadline, one durable alert names
the PR, head and reason; repeated polls and restarts reuse its attempt identity.
Live/replaced leases and retry caps remain authoritative; no receipt grants
merge authority.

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

See the [owner recovery procedure](follow-up-runbook.md#interrupted-dispatch-intents-lac-2081)
and [persistent evidence contract](data-model/ama-closer-dispatches.md#interrupted-dispatch-intents-lac-2081).
LEGACYINTENT-01 adds legacy no-key settlement only when a successful canonical
ledger ticket/time query returns no rows at or after the attempt timestamp.
The audited single-PR command defaults to dry-run; any row or unreadable ticket query
retains ownership for that recovery path. Source changes authorize no production action.


### Shared successor projections after NXA-07

All adopted review/closure consumers project `nextAction(snapshot)`. The
closure-owner and rescue adapters no longer choose independently. Automated
and orphan recovery may reserve a selected reviewer/hammer attempt only after
the existing ownership proof; unreadable descendants retain reconciliation.
No-progress scheduling retains the selected actor through stops, caps and drain.
Background preflight replaces changed facts and re-decides, preserving CI repair
admission alongside UNKNOWN. Existing lifecycle states, terminal settlement,
claim CAS, execution proof, retry limits and shared lease transitions remain.
The closer carries the eligibility predicate's verified terminal-HAM evidence
into the shared snapshot, bound to the current and reviewed heads. That proof
allows certified completion to proceed through the CI and review gates rather
than selecting another retry solely because the worker exited without merging.
Live ownership, stop controls and retry limits retain priority; a handoff to
review invalidates the terminal proof for successor selection.
Offline handoff smoke verifies the adapter matrix; organic rollout is separate
operator/SRE acceptance. Source rollback is revision `4d06237c`.

OWNERUNREADABLE-02: snapshot-only closure reselection and shadow observation
resolve lease/receipt launch references through the bounded ledger reader before
classifying R04. Unresolved placeholders carry `retryChainReadState: unresolved`
and `launch:retry-chain-unresolved`; real failed or partial reads carry `failed`
and remain `launch:retry-chain-unreadable`. Readable terminal launches with empty
retry chains release ownership to the existing R08 dispatch path. Live/parked
retries retain R03; failed reads retain R04 even after the recovery deadline.

OWNERUNREADABLE-01: R04 ownership recovery never caches an unreadable
closer-lease placeholder as a resolved launch. Closure refreshes retry failed
observations with 100/200 ms backoff, at most three reads inside five seconds;
unreadable skipped wakes remain retryable. Complete terminal-root evidence with
an empty retry chain resolves ownership immediately. Once the anchored recovery
budget lapses, a terminal lease and terminal launch without a live retry select
the existing R08 hammer dispatch, including historically validated stale heads.
Live workers, parked retries, unknown status, unreadable evidence, safety holds
and caps retain their fences. No re-review or new merge authority is introduced;
the hammer retains the existing remediation, rebase, CI and lease gates. See the
[recovery procedure](RUNBOOK-ama-closure.md#unreadable-ownership-recovery-ownerunreadable-01).

RECOVERYDEADLINE-01 generalizes the lapsed-deadline handoff to every
closure-recovery row. The existing anchored deadline is due on the first wake
at or after expiry, without another ownerless grace period. Readable ownerless
expired leases and remote-unconfirmed merge receipts select hammer admission
under its existing lease. Structural/read failures, input-dependent stops,
safety refusals, caps, deferrals and unreadable ownership escalate through the
existing durable per-head/row/action/actor/reason receipt, with row, reason,
deadline and evidence in the message and payload. Failed delivery retries;
acknowledged delivery does not repeat across wakes or restarts. A refused
recovery dispatch also escalates on that wake. The final-round timer retains its
anchor without sending a second recovery deadline page; proven live closers
retain their existing running notices. New readable evidence can still resume
ordinary routing; expiry never licenses a duplicate live launch or a merge.
After deployment, SRE verifies no open PR has a closure-recovery deadline more
than one wake past due. This is read-only post-merge acceptance (SEVDOCS-333);
worker fixtures never mutate production state.

## V2 queue candidate checks (MGQ-05)

The candidate waiter advances waiting-checks → finalizing only from a complete,
versioned required set and current runs/statuses at the exact published head.
Completed red returns to the closer; infrastructure expiry parks outside FIFO,
releases the lane and journals one deduplicated dependency/head/base cause page
through the existing Sentinel delivery path. No remediation budget is charged.
The original once-scaled 30-minute nominal patience (60-minute ceiling) survives
polls, restarts and base churn. Bounded recovery verifies candidate/base, source
receipt and derivation, then fresh holds/identity/permission/structural admission
before tail readiness. Expired patience never becomes another CI wait.
Readmission is ordering, not merge authority. See the
[durable contract](data-model/finalization-ledger.md#candidate-checks-and-infrastructure-parking-mgq-05)
and [read-only deployed probe](finalization-executor-promotion-runbook.md#checks-and-parking-observation-mgq-05-no-activation).

## V2 queue final merge (MGQ-06)

`finalizing` advances to `merged` only after final live rereads, a persisted
eligible decision, an owner-journaled intent and authoritative reconciliation:
live merged state at the candidate, a structured merge SHA and the attributed
bot as merger. A no-longer-green rerun returns `finalizing → waiting-checks`;
base movement returns to `rebasing` with checks and decision cleared under the
original patience; head change and completed red return to the closer; holds
and the emergency brake park as `parked-hold`; unavailable dependencies and
expiry park as `parked-infrastructure` and release the lane; foreign merges
reconcile as `closed-observed`. Ambiguous intents stay unresolved until drained
owner takeover. The receipt, merged phase, subject-ledger `finalized` event and
stable-key outbox commit together; delivery is retried after lane release
without repeating the merge. See the
[durable contract](data-model/finalization-ledger.md#final-eligibility-merge-receipts-and-delivery-outbox-mgq-06)
and [read-only deployed probe](finalization-executor-promotion-runbook.md#merge-and-receipt-delivery-observation-mgq-06-no-activation).

## Truthful no-op launch observation (LVR-02)

A confirmed open PR with no terminal close audit transitions through existing
terminal-failure/retry handling: `lastObservedStatus` is `failed` with
`failure: no_work_done` and a reason, while the compatibility outcome remains
`hammer-exited-without-close`. Launch success remains unverified until PR or
audit evidence resolves it. Existing refund bounds and final-hammer charging
are unchanged. Early helper failures append launch-bound failed-without-merge
AMA attempts. Incident body markers affect scheduling only; daemon reservation
precedence and holder exclusivity remain intact.

## V2 per-lane routing (MGQ-08)

The one selector `roles.adversarial.merge_authority.lane_routes` defaults to
legacy per absent lane. It is independent of the existing execution brake.
The v2 routing port records effective `legacy`/`queue-v2` ownership. Transfer
moves through a durable pending state: acquire issuance lock, increment route
fence/park owner, prove all prior writers/requests drained, reconcile outcomes,
then record the successor. Unknown drain/outcome holds both routes. Rollback
additionally acknowledges stable-key returns for unfinished/parked entries
before handing ownership back. A stale cached selector or owner fence refuses
mutation; other lanes remain independent. Queue admission requires composed
adapters, without a fallback merge writer. The watcher advances the durable FIFO
for a matching queue selector and route fence. Clean admission uses the exact
reviewed head. Hammer admission binds the audit to the recorded launch and
head before acknowledging. Unknown remote outcomes stay under the existing
reconciliation boundary. Read-only status/receipt/probe reports
pending transfers, original entry phases and actual runtime evidence; it never
advances this state. The closure runbook owns the deployment procedure.

## Migrated-lane closer retirement and expansion (MGQ-10)

The [expansion walkthrough](finalization-queue-expansion-runbook.md) documents
route-scoped remediation/publication/handoff/exit, enqueue-only daemon and
certified closer recovery, explicit trusted handoff/resource-release composition,
exclusive writer inventory and the bounded read-only `--capability cutover`
probe. Durable complete ack precedes mandatory idempotent closer/worker release;
only the queue waits CI/rebases/merges. Legacy and rollback retain existing paths
and incident fixtures for one release cycle. Legacy closer preflight only reads
routing and creates no writer intent or lane lock; unreadable durable routing
refuses explicitly. No lane is activated by this
source change. Before deployment/bounce, inventory existing queue lanes: absent
closer composition refuses all their remediation, including findings repair.
Acks observed by the final dispatch recheck suppress launch; commits after that
read can still race submission. Missing organic release/receipt evidence is pending.
After prior canary approval, the named operator transfers one privately supplied
whole lane, changes one reviewed selector, bounces/verifies registered system
services, observes exact-head receipts and slot release before CI, rehearses
rollback/reactivation and records explicit approval. Worker publication and PR
merge do not complete operator approval. No new smoke/check or merge authority.

HAMLANEWAIT-02: retryable merge deferrals release closer ownership as terminal with retryable-<reason> (lane-busy, merge-lease-timeout, required-checks-pending, pr-mergeability-unknown). The audit CLI writes the receipt under the existing owner snapshot fence. In-run lease retries retain ownership. Closure/rescue and bounded startup/periodic sweeps reconcile terminal launches before admission; live launches, retries, parked owners and unreadable evidence retain their existing semantics. Ordinary same-head daemon eligibility or hammer admission schedules the retry through existing backoff, attempt and lifetime caps; terminal lease reclamation and exclusive acquisition prevent duplicate retries. Orphan ownership probes a dispatched lease LRQ even without its dispatch projection. No new lifecycle states, config keys, checks or smoke actions; deployment acceptance requires natural recovery observation.

HAMLANEWAIT-01: the legacy closer's lane-lock contention waits on release up to
a fresh 60-second merge-attempt deadline after CI/lease waits. Exhaustion records `deferred` with reason
`lane-busy`; retryable-abort lease release and the existing lease-wait refund
return it to ordinary closure evaluation with two-minute exponential backoff
capped at thirty minutes. The third same-head launch pages through the existing
closure-wait receipt without final-no-merge or automated-stop credit. Real refusals retain their terminal behavior, including an earlier
deterministic stop. Queue-v2 and migrated closer transitions are unchanged.

## Exact operator absence evidence

See [the recovery contract](dispatch-absence-recovery.md) for the exact expiring producer
entitlement, selector-bound proof and native audited settlement composition.
Ordinary filtered emptiness and partial/unreadable scope stay held. Durable
query evidence retains both absence proofs; current receipt, submitter,
record/lease fences and once-only refund rules remain unchanged.

## No-progress lane cause and generation resets (NOPROGRESSRESET-01)

Closure next-action row/action/reason and returned/current-head stored daemon
declines participate in the lane fingerprint. Stored decline changes or
clearance admit the next tick before backoff, within the existing per-head
reset cap. A new watcher build identity or effective config generation resets
persisted lanes to active at startup, including legacy unstamped records.
Prior counters remain in bounded generation history; the last actual walk
anchor is preserved. Operator alert debounce survives generation changes.
Incomplete walks absorb local decline changes and charge the decision-reset cap
without clearing scheduling debt; resource-limited observations leave tick debt
unchanged. Startup identity/list/write faults warn and preserve affected backoff
without preventing boot. Reset fingerprints permit a bounded baseline-plus-cap
burst after deploy. An unchanged cause and generation preserve normal backoff.
These transitions affect scheduling only and confer no merge authority. See
[the lane data contract](data-model/watcher-no-progress-lane.md).


## Dead dispatch submitters (CLOSERDISPATCHDEAD-01)

Scoped project/repository selectors use the existing paired grant and require
canonical absence before retiring dead submissions. Asynchronous lease
abandonment reconciles the intent in the same pass. SIGTERM/SIGINT synchronously
mark background submissions `dispatch-interrupted` before exit; these retain
leases and artifacts until receipt adoption or conclusive no-launch proof.
Live owners and once-only launch/refund fences remain authoritative. See the
[recovery contract](dispatch-absence-recovery.md) for fields, deployment order and offline evidence.
Existing smoke promises remain; no live operation is part of validation.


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


Public-evidence failure classification (PR #1583): unavailable or unknown deploy
observations no longer select an uncharged deploy-wedge reviewer pause. A bug
failure retains ordinary charged settlement; positive freeze evidence or explicit
producer unreadability retains the existing pause. No status value is added.
Ambiguous worker runs and incomplete repository registration inventories retain
custody. Unknown teardown/reclaim observations now enter the durable
`original-worker-evidence` or `closer-worker-evidence` wait class. After the
load-scaled thirty-minute base, exhaustion pages once per head/class and reports
`needsOperator`; no expiry permits teardown or duplicate dispatch. Evidence is
rechecked on later polls, so restoring observations resumes normal resolution.
See the closure runbook's public evidence rollout limits.

APPROVALREARM-01: an exact-head closer refusal with an awaited operator label
releases on that label's appearance with `operator-approval-applied`. Closure
selection re-evaluates this input before R07 retry exhaustion. A durable
pending retry-ledger receipt selects `R07-approval` / hammer admission once,
including after a lapsed recovery deadline. Confirmed launch atomically
consumes the allowance while retaining/incrementing all dispatch charges.
Consumed receipts survive head/series changes; a second refusal is capped.
Unrelated labels and label removal never grant admission. Existing terminal,
hold, safety, lease and merge predicates retain authority. Awaited approvals
reclassify legacy transient stops as deterministic holds with a new refusal
generation. Ledger lock order consumes the next new charge regardless of
clock precision; a consumed receipt starts one fresh cap-alert episode.
Watcher and closer exclude the same gate status context. A pending grant
cannot supersede the newer clean-review daemon path.

REMEDIATORLANE-01 extends the existing follow-up-job.10 requeue trigger: a
claimed native job whose remaining declared lanes require account-bound HQ
dispatch returns from in_progress to pending before launch, with reason
`remediation-lane-unrunnable-in-mode`, unchanged currentRound and modeRefusals
audit. This is a budget-neutral hold, not worker failure. Personal/declared
runnable fallthrough proceeds normally; OS mode is unchanged. Existing states,
smoke steps, merge gates and proposed pending-state deadline remain unchanged.
REMLANEACCOUNT-01 narrows that hold to native hosts whose HQ dispatch is
unreachable: when HQ is reachable the account-bound lane is launched through HQ
dispatch (spawned worker `dispatchMode: hq`, `hqDispatchHandoff` audit) and the
claim proceeds through the ordinary in_progress path. No state or transition is
added.

## Exhausted cycles and new builder heads (EXHAUSTEDHEADOWNER-01)

A rescue or existing-PR coding update can reserve an audited in-place repair
epoch when review or closure is exhausted. The worker repairs the PR's own
branch and publishes a changed builder head. The existing request/claim CAS
admits exactly one verdict for that epoch/head, recording
`system-repair-epoch:<id>:<head>`. Admission refreshes closure counters for the
new episode, retaining prior counters and confirmed charge history. The final
review either reaches ordinary clean daemon merge or hands all findings to
the final-fix-all remediator or closer with the refreshed head budget. No finding or merge predicate is waived. Two counted repair
epochs bound automatic repair; the existing wait store pages the operator once
with the full history. Canonical next-action and health projections retain the
reservation as remediation custody during provisioning and publication. A
pending reservation takes precedence over a prior epoch that reviewed the same
base head, so the watcher cannot admit competing review work on that head.
A moved head consumes a pending reservation only with a verified exact-head
production attestation from its launch or retry. A live or uncertain submission
retains custody. Release at the base head requires complete terminal launch
and retry evidence, or HQ-owner retirement of a fenced legacy unscoped epoch.
Terminal retirement voids an unpublished epoch only with explicit canonical
proof that no lease or worker run existed for its launch or retries. Voids stay
in history and free a cap slot. A same-key request on the original head
can reserve a fresh epoch after the ordinary dispatch-read preflight. A terminal
owner with unknown start evidence remains counted and refuses same-key replay.
The legacy command matches a committed canonical receipt, an unfiltered
owner-family read and the original handoff at the unchanged open base head.
For a CWP conflict reservation at a distinct current head, the same command
requires matching committed owner and epoch fence receipts, a global family
absence read, and free PR-wide custody. The producer revalidates the exact
retained conflict job, result and boot trace, same PR branch and current head,
and original reservation under the PR locks. Both variants record
`canonical-enqueue-fenced` and the receipt on the existing epoch and retain
its cap usage. Point-in-time absence cannot fence pre-enqueue admission.
For unchanged heads, the CWP ledger-absence variant requires a compatible
producer and companion, native `absent-unfenced` observations and the same
committed two-key fence. The AR probe checks review-side custody before HQ
can authorize apply. Retirement rechecks the unchanged head, exact
reservation, receipts and competing custody under the existing PR locks.
See the [unchanged-head runbook](RUNBOOK-ama-closure.md#unchanged-head-cwp-reservation).
No replacement PR
is opened. After both dispatch and review-service versions load, the runtime
owner must retain an original-branch merge receipt and a 24-hour observation
without replacement PRs used to escape budgets.

Cycle exhaustion ends remediation rounds. A later builder-authored head still
owes one exact-head verdict review. Admission classifies the live commit, checks
the delivered-pass journal, and records `system-exhausted-head-verdict:<head>`
through the existing review-request CAS. Repeated ticks coalesce; a delivered
review of that commit prevents another automatic verdict, including after a
push away from and back to that commit. Closer-authored or hammer-validated
heads and proven completed comment-only final-round push heads retain their
existing closure ownership and do not receive this review, even at exhaustion.
A failed live-commit ownership probe defers only that PR until the next tick.
Watcher admission and closure use the same delivered-pass count for the live
head, including a return to a previously reviewed commit.

The completed native final-remediation handoff is scoped to the recorded
worker-pushed SHA and the same SHA in `reReview.nextAction.head`. Keeping the
reviewed commit in Git ancestry keeps its findings in scope. It does not
extend closure ownership or exact-head validation to a later rescue push.
The later head requires its own recognized publication proof or review.
For incident triage, the final-stage banner displays completed remediation
rounds plus one over the configured round budget plus one. The ratio does
not identify the review request or the number of reviewer launches.

For `system-exhausted-head-verdict`, exact-head `system-repair-epoch`, and
watcher stale-refresh requests backed by a delivered prior review, the watcher
re-reads the admission row and priority intent inside the claim transaction.
The claim commits under the native
merge lease's `(repo, base)` mutation lock. A matching PR and head with a
retained lease leaves the request pending without a reviewer claim or charge.
An unlocked local check suppresses queueing, dedup preflight and memory
reservation while custody is retained; queued preparation and execution repeat
the check. Custody deferrals mark the review lane suppressed without retaining
capacity wake priority. The locked fence still decides the claim. Liveness
probes run outside the mutation lock and can authorize review only for an
unchanged lease; matching replacements defer. Rename recovery and unreadable
lease state log `merge-lease-state-unavailable` and retain pending custody.
Absent subject base metadata uses the configured default base branch or `main`.
The system marker's exact SHA binds a legacy pending request whose subject
identity backfill cleared `revision_ref`. A conflicting revision prevents the
match.
When the review commits first, the native merge owner's under-lease check sees
`reviewing` before it can proceed. The lease fence uses the canonical dead-owner
and remote-expiry rules. Human requests, independent repair and tenure reviews,
and ordinary first-pass and failure retries retain their own admission rules.
Remaining findings and required review evidence still govern merge eligibility.

A repair epoch with publication from an active final fix-all job waits for that
job to settle. A proven completed handoff at the live head routes to closure.
The watcher can restore a queued automatic epoch or exhausted-head request when
the handoff's source verdict is still the last delivered review. It also
restores an unclaimed automatic verdict when an authenticated Hammer audit
already covers that exact head and there is a delivered review to restore.
The claim rechecks native final job settlement after preflight. The restore CAS
preserves an active claim and gives priority to a new operator review request.
A branch-push receipt's `reReview.requested` records the publisher's preference.
The native handoff and exact-head review and validation evidence decide
custody for the successor.

The reviewer uses the final-round prompt and captures `metadata_json.verdictOnly`
in its pass journal. Both normal completion and recovered posting suppress new
remediation jobs. Findings route to final hammer adjudication; a clean exact-head
verdict uses the existing daemon path, including strict mode, green required
checks, mergeability, primary-change preservation, attestation and merge authority.

The shared closure projection binds retry exhaustion to the reviewed-head series
that spent it. A new builder head receives a verdict owner before any closer
retry. Once reviewed, its new series receives the existing per-head budget.
Outside an explicitly reserved repair epoch, same-head and PR-lifetime caps
remain in force; closer head churn cannot refund its series. Queued automatic reviews with certain budget suppression transition
back to `posted` under the inspected request's CAS, restoring only the latest
delivered review's head and timestamp. `system-budget-exhausted-closure` assigns
unreviewed heads to the closer without granting merge permission. Completed
final pushes re-enter shared next-action evaluation on every pass, including
satisfied or expired CI/mergeability waits; retry scheduling cannot hide them.
Live owners, ownership reconciliation and closer exhaustion keep precedence.
A custody-evidence enqueue failure refunds the closure-wait page reservation
and leaves reconciliation running. The result records the enqueue failure
separately from the closer’s ownership decision. [Closure runbook](RUNBOOK-ama-closure.md)
Head changes discard previous next-action deadline anchors. A
builder head awaiting review uses its persisted per-head wait anchor, never an
older head's posting or final-round timestamp.

A spent closure budget first refunds each closer-fault charge (closer or
infrastructure stop origin in the AMA audit, an owned inconclusive launch, or a
not-booted closer the pipeline superseded) and re-arms one ordinary closer
(`closure-budget-refunded`; CLOSERRETRYREFUND-01). A zero-finding exact-head
review on a green MERGEABLE head is not shadowed by the spent budget: it selects
the daemon row. A budget still spent by real attempts selects a named operator
escalation: `closure-retry-exhausted` or `closure-lifetime-exhausted`, published
as the pass result reason with an operator-owned `closureTerminal`. The existing wait store reserves delivery once
per episode and refunds a failed page. Lifetime exhaustion retains its page
reservation across head changes. A pager failure is logged without rejecting
the closure pass; deadline and final-round observers still run, and the refunded
page is retried on the next tick. Decision mismatch retains the existing bounded
refresh/reselection and no-progress escalation; it cannot authorize a merge.

After normal deployment and a watcher restart by the runtime owner, observe an
organic exhausted-cycle builder head receiving one exact-head verdict and then
either a closer dispatch or daemon merge. Verify that the verdict creates no
remediation round and that repeated ticks do not schedule another review.
The worker's offline fixtures do not constitute this live receipt.

On the first tick after rollout, every pre-existing open PR at `retry-exhausted`
or `lifetime-exhausted` is eligible for an immediate SEV1 `HAMCLOSE-01` page.
Expect a backlog burst of one page per PR (per head for retry exhaustion);
lifetime pages stay deduplicated across heads. Before deployment, the runtime
owner should inspect the existing exhausted-PR backlog read-only, account for
its expected channel volume, and verify successful-page deduplication after
restart. This rollout does not seed reservations or suppress existing stops.


## CONFLICTBEFORECI-01 — positive conflict precedes absent CI

After successful source publication, verify-head treats GitHub `CONFLICTING`
or `DIRTY` as repair work even when `BEHIND` is absent and the check rollup
is empty. It enters the existing capped server update; conflict exit 21 releases
the lane and directs Appendix D local semantic resolution. A conflict observed
during `--wait-ci` also enters the single bounded repair path before another
check poll, repeating admission/head/cancellation fences on reacquisition.
A server conflict releases the lane and returns 21; a successful update must
collect fresh evidence on the new head.
Repair preserves the original reviewed patch and current-main behavior; publish
with the existing immutable-head CAS, stop on publication failure, validate the
changed surface outside the lease, then re-enter verify-head and require fresh
exact-head CI, range/audit and predicate authority. The foreground controller
and native launch/lease owner remain authoritative throughout.

The closure resume selector gives this same positive conflict priority over a
pending/unknown-check debt, after existing owner, safety, hold and cap decisions.
Unknown mergeability alone still observes. CLEAN/non-strict MERGEABLE BEHIND
heads retain their source SHA and checks across unrelated main movement.
No new actor, budget, check, review pass or merge permission is introduced.

Synthetic scenario: `CONFLICTBEFORECI-01/positive-conflict-absent-checks`.
Source validation and normal PR publication do not establish organic activation.
Observe a naturally conflicting published head reach repair before absent-CI
waiting, followed by new-head hosted checks and normal merge authority; retain
owner and publication receipts. Do not seize an existing owner to demonstrate it.

## Change notes

### DISPUTECURRENCY-01 — patch-equivalent prefix with an attributed suffix

The shared review-currency reader keeps the findings applicable for fresh
live-head adjudication when existing launch records account for every suffix
commit. A superseding authoritative review still invalidates the citation.
