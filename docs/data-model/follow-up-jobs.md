# Data Model - Follow-Up Remediation Jobs

## Remediation publication records

Historical failures and retained work may carry `failure.followUps` or
`unpublishedWork.followUps` from the retired scope policy. New records use the
published-head observation described below. A remediation reply can still
explain additional changes and deferred work in its optional `followUps[]`.

A successful guarded publisher can write a private `.scope-admissions.json`
sidecar beside the reply. It binds the job ID, repository, PR number, reviewed
head and published head. `scopeAdmissions` lists paths outside the original
diff admitted by review or CI evidence. Check-based entries include `check`
and `via`. The sidecar is worker-writable and is only a notification. For a
matching job/repository/PR and case-insensitive reviewed/published head identity,
reconciliation independently reads the published changed paths, excludes the
original PR paths, and recomputes citations from the captured review and
exact-head required CI evidence. It never copies `scopeAdmissions` claims from
the sidecar. Unreadable evidence or a possibly truncated compare file list
(300 files) omits the disclosure without granting authority. Published-head recovery omits this optional disclosure
because its terminal writer holds a synchronous queue lock.

## Remediation scope observation

The worker and Hammer publishers emit `remediation-scope-observed` in their
audit output and write a JSON sidecar under
`data/remediation-scope-observations/<sha256(repo#pr)>/<head>.json` when an
observed publication changes paths outside the original PR diff or excludes
protected paths. The record
contains the lowercase `repo`, `prNumber`, full `headSha`, `originalPaths`,
`outsideDiff` and `admissions`. Publishers exclude previously observed,
unexplained paths from the original-path set.
Optional `excludedProtectedPaths` lists the restored paths for the exact-head
review. The reply writer copies those paths from the matching job's
`.scope-admissions.json` into `excludedProtectedPaths` and `followUps[]`.
`historyIncomplete: true` marks a comparison made with unreadable observation
history, even when there are no newly observed paths. The reviewer sees the
recorded marker at that published head. Each subsequent publication computes
its own marker from the history read and clears it once those reads succeed.
`evidenceUnavailable` lists advisory evidence sources that could not be read
(`companion`, `reviewer finding`, or `required CI`). A companion Git read
failure retains proven admissions and allows independent finding and CI reads
to supply evidence. An unavailable tree read is insufficient to prove a
path was absent.

The reviewer presents observations for the reviewed head alongside separately
labeled history from other heads on the same PR. If an observation cannot be
read, the reviewer gets a warning alongside the readable records. It excludes admitted
companions and presents filenames as untrusted data after the governing
guidance. It displays at most 32 paths across both sections and counts the
rest. Names longer than 240 characters or containing characters outside ASCII
letters, digits, underscore, dot, slash and hyphen appear as SHA-256 digests.
Older flat records keyed by `sha256(repo#pr@head)` remain readable at their
exact head.

## Alternate-owner reviewer identity

`reviewerRole` optionally records the declared GitHub App reader role
(`claude-reviewer`, `codex-reviewer`, `gemini-reviewer`, or `grok-reviewer`).
It is stored with `reviewerModel`, which can be the selected reviewer family
or the concrete execution model from a recovered pass. The direct handoff
uses the delivery identity and crash recovery uses the posted artifact's
capture metadata. Recovery can also use the old dispatch route and validated
reviewer attribution when they agree. Explicit unknown or conflicting evidence
holds alternate-owner reads. Jobs without the field remain readable using the
exact legacy identity rules. New jobs with an omitted role persist the exact
legacy role when recognized, including `claude-reviewer` for `claude-opus-5-5`;
explicit roles (including null) are preserved, and unknown models receive no
inferred role. Jobs without any reviewer identity may use the
existing declared reader role for non-review work. See the
[follow-up runbook](../follow-up-runbook.md#alternate-owner-follow-up-git).

## Closer priority queue

**Source of truth:** `src/remediation-closer-queue.mjs`, `src/follow-up-jobs.mjs`, `src/watcher.mjs`.

The completion writer atomically publishes a scheduling hint under
`data/remediation-closer-queue/` for each new completed job. The filename
contains the completion epoch milliseconds and a digest of the repository,
PR number and job ID. The payload carries `repo`, `prNumber`, `headSha`
(nullable) and `reviewRequested`. The completed job remains the source of
truth for completion and review disposition.
The atomic writer creates the queue directory recursively, including before
watcher startup.

The watcher can also re-prove scheduling custody after one direct `main`
integration of a completed final publication. It reads the original completed
job and round. The job's published and resulting SHAs still name the worker
publication, and the integration proof exists only during the poll.
[Proof contract](../RUNBOOK-ama-closure.md#completed-final-remediation-followed-by-main-integration)

The watcher tries the oldest ready events in batches of four. It removes
events after a decision or when the event belongs to a re-review or an old
head, an unmanaged repository, or a missing PR. Retryable decisions remain
queued. Invalid JSON moves unchanged to
`data/remediation-closer-queue/dead-letter/<original-name>.json` and is excluded
from later drains, including after restart. A warning identifies the quarantined
file; operator inspection or removal is manual. Filesystem failures and decision
exceptions retain the ordinary retry path. The watcher canonicalizes repository
names when it reads events, including events written before a rename.

## Tenure review provenance

An HQ remediator routed from a tenured PR build launch stores optional
`remediationWorker.originTenureId`. It records the originating build tenure
observed through the public launch read model. It is scheduling context, not
proof that the new stage actually bound, and grants no merge authority.
Missing values preserve the existing job format and closeout behavior.

When such a worker publishes a different head, closeout uses the existing
`fullReviewRequired` observation, including on the comment-only final round.
The review request uses
`tenure-independent-review: <previous-reviewed-sha>..<published-sha>` as its
reason. Existing `reReview` fields describe the independent review and its
owner; no terminal no-re-review marker is applied. Attempts and remediation
rounds are not reset. The watcher independently re-reads the build launch, so
older jobs without this optional field cannot waive the tenure review rule.

## Credential broker deferral and publication refund

Broker-backed remediation probes the publisher's configured `OAUTH_BROKER_URL`
at `/readyz`, with a two-second timeout, before preparation and again before
dispatch. Only HTTP 200 admits work. An unready broker returns a never-spawned
claim to `pending` under the same job ID and filename, restores its round and
preserves an explicit operator override. The optional `credentialBrokerDeferral`
object contains `reason: credential-broker-unready`, `attempts`, `observedAt`
and `retryAfter`. Attempts saturate at six; delays start at ten seconds and
double to a five-minute maximum. `remediationPlan.retryAfter` enforces the hold.
The deferral survives preparation and is cleared only after spawn admission,
so an unready spawn-time probe advances the existing attempt count. Plain Git installations
without broker configuration retain their existing admission behavior.

The guarded publisher classifies explicit broker credential-refresh failures as
`remediation-credential-refresh-unavailable`. Its existing
`<replyPath>.publication-failure.json` artifact retains `code`, `localCommit`,
`previousHead`, `refusedAt` and the credential-free message.
An ambiguous bounded credential-refresh failure requires an additional unready
broker probe after the failed push before receiving this classification.

Job-bound refusals now retain the source and stop for owner publication recovery
under the [refusal evidence contract](#refused-remediation-publication-remlabel-01).
An exited round with a legacy sidecar without a job ID and a validated reply can
return to pending without a round or transient-retry charge. Settlement requires
equal known authoritative start/end heads, an artifact timestamp at or after
spawn, a different saved commit, no lifecycle stop, no unresolved findings or
pushback, no independent recorded failure or cancellation, and only operational
blockers carrying that exact code, with at least one such blocker required.
Generic supervisor reasons `task_failed` and `worker_error` may accompany the
proven outage; any other recorded failure reason still prevents this refund.
Missing or ambiguous evidence stays charged.
The retry history stores `retryMetadata.code: credential-refresh-unavailable`,
`state: infrastructure-failed`, `reason`, both heads, `localCommit`,
`workspaceDir` and `resumeWorkspace`, plus the existing worker descriptor.
The next attempt waits thirty seconds and passes broker admission again.
Local workspaces use the existing preserved-commit resume path; HQ workspace
details remain available for recovery in retry history.

These positively proven broker outages do not spend the separate bounded
infrastructure-refund allowance described below. Lease mismatches and other
publication, validation, review or CI failures retain ordinary accounting.

When Worker Pool recovers a pre-enqueue native final fix under its original
repair key, the failed job remains terminal `never-spawned`. The new LRQ and
later managed publication are read through the repair reservation's existing
owner lookup.

## Nonblocking cap terminal result

A claim refused by the consecutive nonblocking cap retains `status: stopped`
and `remediationPlan.stop.code: max-rounds-reached`. Unless single-review policy
owns the stop, the terminal move also writes optional `finalCapResult`:
`status: operator-action-required`, `actor: operator`, `action: canonical-rescue`,
`reason: nonblocking-final-cap`, `jobId`, `repo`, `prNumber`, `reviewedHeadSha`
(nullable), `recordedAt`, `successorDispatched: false`, `blockingFindings` and
`nonBlockingFindings` (the shared parsers' count/state pairs), and human-readable
`nextAction`, plus `successorState` describing enrollment or missing-head ownerlessness.
Claim and consume results expose that same object. The stop reason
also names successor enrollment and the operator fallback. A parallel
head-scoped successor receipt enrolls the exhausted job in the existing
final-fix-all/closure path; refusal is an alertable typed ownerless state. See
[closer successor custody](closer-successors.md).

This is terminal evidence, not a closure receipt or permission to merge.
Unknown findings remain unknown. Despite its historical name,
`reviewedHeadSha` is the job's `revisionRef` at stop time, which may be null or replaced during requeue; it is not verified
review provenance. Rescue must re-read the live head, findings, CI, conflicts and ownership.
Settled-clean reviews, remaining budget, explicit override admission and live
closer custody retain their existing paths. Enrollment itself spends no
remediation round and grants no re-review or merge authority.

The result describes only its originating cap stop. Operator requeue,
infrastructure-CI release and worker admission clear it; later stops clear it
unless they compute a fresh cap result. Ordinary and single-review claim caps
write null and return no top-level result. Consume emits one structured warning
`remediation.final_cap_operator_action_required` containing the result when it
receives a cap refusal. The removed pending file prevents repeated-poll notices.

## PR-wide round numbering and budget (REVIEWROUNDLEDGER-01)

The claim reads the per-PR round ledger (`pr-round-ledger.md`) through
`summarizePRRemediationLedger`, which counts rounds from every producer. For a
normal follow-up job the claim lifts `remediationPlan.currentRound` to
`max(currentRound, settled PR rounds + rounds this job already spawned)` before
the `currentRound >= maxRounds` cap. A PR whose budget was spent by a hammer
pass, an HQ PR-update or another job therefore stops `max-rounds-reached` and
takes the existing hammer hand-off. The stop reason appends the ledger summary.
Closure hand-off jobs (`final-fix-all`, `conflict-primary`) keep their own
one-round cap: they are the closure path. A job with
`nextAction.operatorOverride: true` is never lifted; its round is charged to
the operator.

The claim also stamps `remediationPlan.prRound`:

| Field | Contract |
|---|---|
| `jobRound` | The job's `currentRound` the stamp belongs to; the comment ignores a stale stamp. |
| `number` | PR-wide remediation round number, this round included. |
| `budget` | The job's `maxRounds`, or the risk-tier budget for a closure hand-off job. |
| `tierBudget` | `ROUND_BUDGET_BY_RISK_CLASS[riskClass]`. |
| `kind`, `chargedTo` | The ledger kind and charge this round records at spawn. |
| `summary` | Rounds used, review passes, operator-charged count and per-kind counts. |

The remediation comment header renders `round <number> of <budget>`, with
`(operator-charged)` when charged to the operator, followed by a
`> Round ledger:` summary line. The non-blocking streak
(`consecutiveNonBlockingRounds`) is keyed per (job, round), so two jobs that
carry the same round number no longer collapse. It is evaluated in terminal
timestamp order, with round number breaking timestamp ties; a reseeded or
operator-overridden round number cannot move a job out of chronological order.

## Builder authorship recovery

Grok subject-policy refusals before spawn use the existing `stopped` state when
the primary and its fallbacks cannot serve the subject or when the selected
lane fails subject policy after an assignment handoff. The stop records
`remediationPlan.stop.code: subject-refused`. The stop reason includes the
refusal reason, the adversarial-review operator owner, and the action to
correct lane flags or choose a different family, then explicitly retrigger.
The worker is `never-spawned`; no quota retry history is written and automatic
claims cannot re-arm the stop. Explicit retrigger is allowlisted, with the
existing round cap and claim-time allocation. An eligible fallback that is
temporarily unavailable returns the claim to pending without charging a round.

For code-PR jobs with missing or unrecognized `builderTag`, the claim consumer
compares the PR title harness prefix, head-independent `pr_opened` worker
identity, and explicit `Worker-Class:` metadata lines in the PR body, including
`<!-- Worker-Class: codex-corp -->` and `<!-- hq:worker-class=codex-corp -->`
comment wrappers outside fenced examples.
Recognized sources must agree on family (Clio and Codex share one family).
The job retains its existing ID, head and round plan. Before selection it
persists canonical `builderTag` plus optional `builderTagRecovery` containing
`previousTag`, `observedAt`, and `evidence` (`sources`, normalized tags,
`missingEvidence`, source `availability`, decision and selected tag).
A log line names the job and derivation. Legacy corporate class spellings and
bracketed tags normalize through the shared builder classifier.

Absent/conflicting evidence uses the existing `stopped` state with
`missing-builder-authorship` or `conflicting-builder-authorship`. The stop
contains `builderAuthorshipEscalation` (`owner`, `nextAction`, `observedAt`,
`evidence`), and its reason and consume output name the job/PR, sources and
operator action. No worker is spawned or publication charged; claim-time round
allocation remains unchanged. These codes permit explicit operator retrigger
after evidence correction. Recovered jobs also refuse an own-family remediator,
including pins and fallback/pool proposals. A refused primary is treated as
capped: the remaining fallbacks are walked under the usual quota, mode and
next-round reviewer rules, and `skipped` names each class's refusal. If an
eligible fallback is temporarily unavailable because of a confirmed direct
quota cap or reset-window hold, the existing budget-neutral hold records that
fallback as its revalidation target and uses its retry window. Dependency holds
wait until their recorded deadline, as described in the retry metadata section.
If every fallback is ruled out, `builder-cannot-remediate-own-pr`
stops name the operator and action to select a different family.
Existing noncanonical tags are persisted in canonical form with recovery evidence
from `job.builderTag` before routing; canonical-tag jobs and non-code domains
retain their existing routing.

PR metadata reads allow two transient retries within a 15-second total budget.
Unavailable PR reads or `identity-read-transient` opener reads defer the claimed
job to `pending` for 60 seconds through the existing pre-spawn requeue, refunding
claim-time round allocation. Unavailable evidence cannot prove missing authorship;
only settled absence or conflict produces an operator stop.

## Final fix-all handoff (LANEAUTO-01)

For review-cited reversals, the existing durable job also supplies historical
authorization provenance (LANEREVERSAL-01). `repo`, `prNumber`, `jobId`,
`revisionRef` and `closureHandoff.headSha` must match the PR, commit's
`Worker-Job-Id`, and cited review head. The handoff reason must be
`final-fix-all`. `remediationWorker.launchRequestId` and `workerClass` must match
the verified produced attestation for the exact authorizing commit; the commit
retains the corresponding remediation `Worker-Class`. The worker generates
`Reviewed-Head` and explicit-kind `Reversal-Authorized-By` trailers only for
finding-covered primary-line reversals and records final branch-push completion
to emit that attestation. Missing, conflicting or unreadable evidence refuses
authorization. Terminal and archived jobs can prove historical ownership but
cannot claim live custody. LANEREVERSAL-01 adds no field or lifecycle status.

For an attested publication with only exact-head CI pending, the worker reply
payload uses `outcome: "partial"`, `blockers: []`, a `kind: "pending-ci"`
operational blocker, and `reReview: { "requested": false, "reason": null }`.
The authored outcome stays in the reply payload. Reconciliation derives
completion and closure ownership from independent publication, finding and CI
evidence for the live head.

FFACUSTODY-01 adds optional HQ worker descriptor fields
`requiresProducedAttestation: true`, `hqOwnerUser`, `custodyRepo` (registered
short repository name), and `custodyBranch` for newly dispatched final-fix-all
jobs. `dispatchMode` and `remediationPlan.dispatchPath` are `hq`.
`launchRequestId` is the returned HQ LRQ, never the reply storage key.
`workspaceDir` may remain null while provisioning is pending. For publication,
the owner-scoped dispatch status must identify the selected checkout for the
recorded launch and ticket. The real canonical HQ slot and `workspace.json`
must match the recorded launch, worker class, owner, ticket, repo, branch and
branch-push completion shape. Missing identity is refused, never reconstructed.
Workspace validation uses the worker's explicit `hqRoot` when present, otherwise
the reconciliation caller's `HQ_ROOT`, on both persisted and status-probed paths.
A queued status with no workspace is refused by the workspace parser without
rewriting the worker descriptor; a later provisioned response can be resolved.
Direct dispatch uses the stable key `ffa-<sha256(jobId)>` across enqueue
response loss and prompt regeneration. A settled worker retry uses its previous
LRQ from `remediationPlan.retryHistory[].worker.launchRequestId` as a hash salt
to admit the next attempt. The receipt's actual class wins over a newly proposed
route when reusing an existing launch. Historical local descriptors are not
converted into HQ identity; their owner must use the normal recovery path.

At the final review-round cap, a latest exact-head Comment-only review with
known zero blocking findings and remaining non-blocking or demoted findings
gets one builder **final fix-all** work order before findings closure. The
existing follow-up queue and builder-tag worker sync with main, address every
finding and the PR's own red checks, validate and push. The work order uses
`closureHandoff.reason: final-fix-all`, `review: closeout` and the existing statuses.
It is claimable for exactly one round, independently of the spent ordinary
finding-round budget. Queue custody ends at terminal settlement; pending admission remains
remediator-owned beyond the
ordinary pending-liveness grace; the PR closer-intent lock serializes enqueue
with closer admission, including rescue. Live closer or remediation custody
prevents a second owner.

A receipt deduplicates the source head even after terminal settlement or
archival. Final fix-all reconciliation binds the delivered Comment-only source
review to the canonical HQ worker slot and proves the exact destination head
using the launch's verified produced attestation and structural Git replay.
The reply records a fix for every advisory by title. A partial reply qualifies
only when a corroborated pipeline wait is all that remains. Disputes and
remaining findings keep their existing adjudication paths.

The completed receipt hands the exact published head and original findings to
the closer. Pending required CI retains its existing observer. The closer
validates actual dispositions, current source and
history, required CI, cost policy, live ownership and operator controls before
merge. An unknown or blocking source verdict, an unproven or moved head, or
missing finding coverage supplies no completed handoff. A newer delivered
review, a live reviewer and explicit operator review requests keep precedence.
Independent review is required on the published head.

The trigger is `final-round-review`. The deduplication key is `(repo, PR,
revisionRef, final-fix-all)`, independent of review edits, prompt wording,
closer attempts or base advances. `reviewBody` retains the authoritative
review body selected by the gate; `closureHandoff.reviewContext` uses the same
bounded untrusted host-read context in the handoff. The existing
`completion.workerPushedHeadSha` binds the subsequent fallback decision to the
published head, including receipts in archived stopped jobs. A completed native
fix-all additionally records `completion.workerPushProof.producedAttestationId`
alongside the structural replay method. The watcher requires that proof, a
completed outcome, and a matching successor head before retaining closure.
Older fix-all jobs marked `review: full` also need native HQ custody
(`remediationWorker.requiresProducedAttestation: true`) and a verified produced
attestation for the exact destination head. Completed legacy receipts that lack
the new proof fields can fall back to an exact-head review at rollout.
No new store, status,
config key or merge predicate is introduced. The ordinary PR-wide
round ledger remains intact; the one work order starts at round zero with a
fixed cap of one, preserves the PR risk classification, and does not inherit the consecutive non-blocking stop.


## Archived conflict-primary handoffs

Existing `closureHandoff` records with `reason: "conflict-primary-unproven"`
remain readable. New hammer conflict repairs hand the resulting SHA to
independent review through the review-intent queue.

## Gemini route and dispatch identity (GEMREMEDIATORCLASS-01)

New HQ Gemini remediation workers record `model: "gemini"` for logical
quota/reconcile attribution and `workerClass: "remediator-gemini"` for concrete
HQ admission. Historical `model: "gemini"` and concrete `model:
"remediator-gemini"` normalize to the same route. Local workers retain their
physical `gemini` identity and `gemini-remediation` commit trailer.
The request/ticket ID remains the stable job ID; dispatch ID, launch-request
ID, reply artifact path, sticky HQ dispatch path and remediation round are
unchanged. Recovery uses those durable receipts, never a new builder launch.
No store shape, terminal state, retry budget or claim transition changes.


## Model provenance (REMODELFALLBACK-01)

Local `remediationWorker` records retain `resolvedModel`,
`resolvedReasoningLevel`, `modelSource` and `reasoningSource`. Governed model
resolution records `modelSource` as `env-pin`, `registry` or `committed-seed`.
The repository-owned seed default permits remediation during a registry outage,
with an allowlist check and a visible warning at most once per class per
60 seconds. A readable snapshot missing the class fails closed, without seed
restoration. Prefetch does not itself defer a claim; per-class resolution owns
unspawned requeue. Pins are also allowlist-checked; rejected pins require the
operator to correct or unset them despite retaining retryable classification.
Missing defaults or disallowed models raise the retryable infrastructure fault
with `modelSource=unresolved`; existing requeue/refund behavior applies.
Historical records keep their original source strings. Explicit non-blocking
configuration retains its existing `non-blocking-config` provenance.

REMODELFALLBACK-02 permits seed defaults only for typed retryable infrastructure
failures. Authorization refusals preserve the non-retryable configuration fault
naming `host.observations.read` and `modelSource=unresolved`; they create no
successful seed execution record. A valid explicit pin remains `env-pin` with
allowlist validation and no seed warning. The build manager's organic local
remediation receipt is `remediationWorker.modelSource`, expected `registry`
when the grant is present and no pin is set.

## Operator-label requeue and CI remediation (LABELSTOPOWNER-01)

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

## Actions infrastructure waits (CIBLOCKINFRA-01)

The shared `src/ci-infrastructure.mjs` classifier requires failed jobs with
zero executed steps; billing/quota annotations classify only with that same
zero-step proof. Missing evidence stays unknown. Readers reuse attached job
steps; otherwise one 100-job page per inspection uses a load-aware nominal
three-second timeout and one transient retry with 100ms backoff.

Proven worker publications complete before infrastructure holds, retaining
the reply and existing re-review/final-handoff decision. A legacy wait with
a proven published head completes on green without another worker or refund.
Committed-unpublished work retains its ordinary publication stop and workspace.
An exited worker without either kind of retained work observing these failures keeps its existing
`in_progress` job and artifacts, without a completed round or transient retry
charge. `ciInfrastructureWait` records `reason`, `headSha`,
`failedChecks`, `firstObservedAt`, `deadline`, `nextProbeAt`, `evidencePending` and `parked`.
Probes run at five-minute intervals; after one hour the visible wait is parked
and subsequent probes remain bounded. Pending/unreadable evidence cannot
complete or stop the job. Authoritative terminal/moved-head observations delete
the wait under the job lock before ordinary lifecycle reconciliation. The
wait snapshot is compared so cleanup cannot erase a replacement wait.

The CI recovery owner revalidates the latest exact-head jobs and requests one
failed-job rerun per workflow/head using the existing durable CI reservations;
a repeated block pages the operator once. See [CI recovery reservations](ci-recovery-reservations.md).

Once checks execute again, `in_progress -> pending` reuses the same round:
`currentRound` decreases by one, retry budget stays unchanged, and
`retryHistory[].retryMetadata` records `code: ci-infrastructure-refund`,
`reason: checks-executed-again`, head and prior failures. The current head
becomes the retry revision. No-progress and final-CI stop paths cannot charge
this wait.

Closure inspects existing failed/stopped CI records before
budget decisions. Only all-infrastructure recorded failures on the current head,
with successful replacements for every named failure, permit
`failed/stopped -> pending`, one refunded round and cleared stop/failure.
The retry history retains the old stop, failure and step evidence. Stored
repository/PR identity must match the requested subject under the
queue writer lock; a filename prefix alone is insufficient. An existing
pending/in-progress owner supersedes historical recovery. Missing, mixed, real,
skipped-only, unrelated or moved-head evidence never releases a stop. Historical missing steps can use the same bounded reader; narrative
alone is insufficient. Max-rounds stops never qualify for refunds. Recovery
filters by current head, then examines the newest 20 records per terminal
bucket. Subjects without matching terminal records skip live-owner bucket
reads. The two terminal directory listings remain per-subject observations.
Multiple workflows reuse an executor-scoped, 512-entry exact-head/job cache;
one missing workflow page is read per observation. A tentative wait records
`evidencePending` until all failures are proven. If later evidence shows an
executed failure, normal completion resumes with its round still charged.

## Evidence-only completion (REVIEWEVIDENCE-01)

Validated replies are retained at `remediationReply.payload` and on the current
round. Factual `pushback[].evidence` carries the reviewed head, exact original
citation and either cited code/reproduction/output or test/output. See
[review finding records](review-findings.md) for retained evidence and admission.
If every blocker has that evidence, the reconciler independently observes the
same open live head and completes the round with the worker's re-review request
suppressed (`blocking-findings-disputed-with-evidence`). The watcher reads the
completed round and validates the reply against the current exact head and
review body before scheduling the independent review. The review is durably
owned by the existing reviewer queue once admitted. Admission failure goes to
the bounded ownerless watchdog. Worker evidence does not settle the findings.
Known non-blocking acknowledgements in `addressed` do not prevent this path;
claimed blocker repairs do. Complete evidence citations disambiguate duplicate
titles during completion and withdrawal admission.
Ordinary pushback, unreadable or moved heads, partial coverage and unresolved
blockers keep their existing handling. The comment-delivery result does not
reopen an evidenced dispute. No new queue status, retry or config key is added.


After durable completion, the queue best-effort projects the round's reply and
local commit evidence into [review finding records](review-findings.md).
Failures preserve job completion and leave the stored job available for offline
replay. The worker reply and its finding links are evidence for review.

**Owner:** follow-up remediation queue
**Store:** `data/follow-up-jobs/{pending,in-progress,completed,failed,stopped}/*.json`, `data/follow-up-jobs/single-review-voids/*.json`, `data/follow-up-jobs/missing-label-events/*.json`, `data/follow-up-jobs/live-pr-owner-scan-cursor.json`
**Source of truth:** `src/remediation-builder-authorship.mjs`, `src/follow-up-jobs.mjs`, `src/follow-up-branch.mjs`, `src/remediation-unpublished.mjs`, `src/review-mode-selection.mjs`, `src/follow-up-remediation.mjs`, `src/follow-up-retrigger-review-label.mjs`, `src/remediation-quota-hold.mjs`, `src/remediation-claimed-requeue.mjs`, `src/remediation-worker-class-fallback.mjs`, `src/worker-token-pool.mjs`, `src/remediation-round-accounting.mjs`, `src/remediation-infrastructure-refund.mjs`, `src/remediation-credential-broker.mjs`, `src/github-auth-recovery.mjs`, `src/remediation-published-head.mjs`, `src/remediation-closeout.mjs`, `src/remediation-job-ownership.mjs`, `src/remediation-live-pr-owner.mjs`
**Runtime surface:** `src/comment-only-final-round.mjs`, `src/comment-only-final-round-completion.mjs`, `src/ama-closure-orchestration.mjs`, `src/adapters/comms/github-pr-comments/comment-delivery.mjs`, `src/reviewer-ci-admission.mjs`

## Alternate-owner Git authorization hold (PR #1955)

`ownerAuthHold` is optional evidence containing `code`, `owner`, `capability`,
`reason` and `recordedAt`. Its code is `remediation-owner-auth-hold`. A
pre-spawn hold returns the claimed job to `pending`, removes the unspawned
round and sets `remediationPlan.retryAfter` five minutes out. Admission clears
the hold when a worker is durably recorded as spawned.

A worker publisher records the same code and capability in its existing
publication-failure artifact, bound to `previousHead`. When the worker exits,
reconciliation records the hold on the stopped job. A reported distinct local
commit is retained under `unpublishedWork` with its workspace and hold reason.
This evidence supplies no push, re-review or merge authority. Earlier job
records can omit the field.

## Simplicity advisory (REVIEWSIMPLE-01)

Each review's existing job stores `simplicityNote`: the text of the optional
final `## Simplicity and cost (advisory)` section, or `null` when absent/empty.
Normalization preserves an existing non-null note, including when `reviewBody`
is omitted, and derives it from `reviewBody` for older records. Count non-null
notes by distinct `(repo, prNumber)` to measure the share of PRs with advice.
The note is outside both finding lists and the verdict; it changes no strict
gate, dispatch decision, remediation round budget or retry cap. A settled clean
review with only a note still owes no remediation round.

Within an already-running round, the reply may report the boolean
`simplicityNoteApplied`, with its reason and estimated savings in `summary`.
It is copied to `completion.simplicityNoteApplied` and the current round's
`completion.simplicityNoteApplied`; missing or non-boolean reports become `null`
(unknown), never a validation failure or a new retry. Count only explicit
`true` as applied; keep `false` and unknown separate. Existing reply artifacts
also retain this field. Historical completed records may omit it.

The Hammer receives the same advice from its existing bounded context snapshot
(`review.simplicityNote`, capped at 1,200 bytes). The boolean
`review.simplicityNoteTruncated` reports whether that cap removed any text;
it is false for absent notes. Fetch the full review when either
`review.findingsTruncated` or `review.simplicityNoteTruncated` is true.
It records `simplicityNoteApplied: true|false`
and a reason in its existing closing audit text, outside all finding counts.
No new store, config key, label or merge authority is introduced.

## Strict settled-clean and missing-job recovery (STRICTSETTLED-01)

"Settled clean" has one predicate: a non-critical `comment-only` or `approved`
review that merge authority's `isDaemonMergeReviewAllowed` accepts under the
effective `roles.adversarial.merge_authority.strict_mode`. The watcher's
pre-defer release reads strict mode through `loadEffectiveMergeAuthorityConfig`
and fails closed to strict. Under strict mode, a known non-blocking finding or
an unknown non-blocking section keeps the pending job queued. With strict mode
off, such a review is released as `settled-clean`, as before.

`settled-clean` and `settled-clean-head-moved` stops are retriggerable, like
`review-settled` and `no-remediation-required`. When the AMA closer selects
`remediate` with no live job, it requeues the latest job if that job is
stopped with one of these four settled codes, its review still owes remediation,
and rounds remain. The requeued job carries optional
`remediationJobMissingRecovery: { headSha, recreatedAt, previousStopCode }`.
A job whose marker names the current head is never requeued again by this
path. Older records omit the field. No new store or config key is introduced.

Ended execution rounds also recover automatically when their exact reviewed
head still has findings and ordinary rounds remain. Eligible stopped codes are
`committed-unpublished`, `no-progress`, `stale-heartbeat`, `daemon-bounce-safety`,
`worker-failure`, `worker-timeout`, `timed-out` and `stopped`; eligible failed
codes are `worker-failure`, `worker-timeout`, `timed-out`,
`missing-remediation-reply`, `artifact-empty-completion`,
`artifact-missing-completion`, `invalid-remediation-reply`, `hq-dispatch-failed`
and `hq-dispatch-transient-budget-exhausted`.
Human stops, safety refusals and lifecycle stops retain their existing owners.
These recoveries add optional `round` to `remediationJobMissingRecovery`, making
the reservation unique per head and spent round. The marker's `previousStopCode`
and requeue reason use the trimmed `remediationPlan.stop.code`, falling back to
`failure.code` when the stop code is absent or blank. Missing or whitespace-only
review text refuses recovery as `review-body-missing`, separately from a parsed
`review-settled-clean` verdict. They preserve `currentRound`,
`maxRounds`, retry history and the later of existing retryAfter or the existing
exponential backoff from the terminal timestamp. Automatic next actions have
`operatorOverride: false`. The writer revalidates the source digest under its
lock, and any queued/running PR job or closer lease prevents another recovery.

Watcher discovery only requeues locally, retaining unpublished work for the
next bounded worker without running network publication under watcher credentials.
With an explicitly supplied worker environment and a checkout owned by the
current uid, the existing publication path runs first after
checkout/provenance/preservation verification. Structural live-head
proof permits clearing `unpublishedWork` and using ordinary completion/re-review
without another worker round. Final-round completion still requires its
validated reply. Refusal keeps the retained evidence on the next pending round.
The temporary `<jobPath>.round-recovery.delivery.lock` uses the existing
five-minute delivery-claim format (`claimer`, `claimedAt`); publication
subprocesses share a two-minute deadline and release the claim on exit.
Spent terminal execution rounds and budget stops hand findings to the hammer,
including when no head was published. Operator-owned holds, safety refusals,
and closure-handoff jobs do not transfer custody merely because a round claim
reached the ceiling. A completely missing initial job stays with the reviewer
or reviewer-pass reaper, which can recover the persisted single-review
decision and PR-wide round budget before creation. No new lifecycle status
or round allowance is introduced.

## Live PR-owner admission snapshot (REMEDIATIONOWNER-01)

A local follow-up remediation has no HQ launch row, so HQ cannot refuse a PR
update on its behalf. The follow-up daemon therefore checks before it claims a
pending job. It runs `hq merge-agent pr-owner --repo <repo> --pr <n> --json`, which
wraps the same live-launch query (`leased`, `starting` or `running` rows matched by
PR) that `hq dispatch --pr` uses for its own refusal. If a live PR update,
closer, repair-in-place epoch or other remediator owns the PR, the job stays in
`pending` with `livePrOwnerDeferral: { reason: "deferred-live-pr-owner",
launchRequestId, workerClass, launchStatus, kind, observedAt, since }` and is
skipped for the rest of the pass. A lookup that fails, times out or returns a
malformed answer stores `reason: "deferred-live-pr-owner-unknown"` with
`lookupReason` instead, because unknown ownership is not free.

The check runs before the atomic claim. It consumes no claim, operator override
or remediation round, and it is re-evaluated on every pass. When HQ reports no
live owner the field is removed and the claim proceeds normally. An unchanged
deferral is not rewritten, so `since` keeps the first observation. The check
never reads, stops or rewrites an in-progress job. One claim spends at most 25
lookups. At that limit, `claimWithLivePrOwnerGate` persists `{ after: <pending
filename> }` in `data/follow-up-jobs/live-pr-owner-scan-cursor.json`, using the last
looked-up job's filename. With `rootDir` supplied, the next claim rotates the
lexical pending scan after that filename and wraps to earlier files. The cursor
survives restarts and does not require its named job to remain pending. It is
removed after a claim or a completed scan. Cached answers are never reused across
attempts. Missing or malformed cursors restart at the beginning; cursor I/O
failures log a warning and cannot undo a claim or bypass an ownership lookup.
Concurrent drains share this scheduling hint, not an ownership lock.
Callers that pass no lookup, such as tests and standalone deployments,
keep the previous claim behavior. An HQ CLI that predates the subcommand exits 64
with `unknown merge-agent subcommand: pr-owner`; that is recorded as
`lookupReason: "lookup-unsupported"` and defers like any other unknown answer,
with a warning on each lookup. No lookup answer other than an explicit
`owner: null` lets a job proceed.

The spawn path asks HQ a second time, immediately before the worker runtime
starts (after the OAuth, workspace, lifecycle and mergeability gates, which can
take minutes). If HQ now reports a live owner, or the lookup fails, times out or
is malformed, the claimed job returns to `pending` through the shared pre-spawn
requeue: the never-spawned round is dropped, `currentRound` is restored, no
worker record is written, and an explicit operator retrigger keeps its one-shot
`operatorOverride`. The pending job carries the same `livePrOwnerDeferral`
shape, and `consumeNextFollowUpJob` returns `{ consumed: false, reason, owner |
lookupReason }` naming the owner. The job is skipped for the rest of the pass.

Both lookups read HQ's own live-launch state; this repository adds no second
ownership store. The remaining window is HQ's to close: a launch HQ admits after
the spawn-time lookup, or an `hq dispatch --pr` that cannot see a running local
worker. The agent-os side records that inverse check as its residual risk.

For a native HQ submission that needs an in-place repair epoch, the helper reads
the raw `in-progress` job and its claimed round. The filename and `jobId` must
match the explicit dispatch ticket, both `claimedBy` records must name the
dispatch process's live parent PID, and `revisionRef` and `startHeadSha` must
match the full dispatch head. The claim must still be at `worker-spawn` on the
HQ dispatch path, with no worker attached and no competing job for the PR in
either active bucket. This handoff reads existing fields and leaves the job in
daemon custody. The repair helper rechecks the claim after the dispatch-read
preflight. Refusing visibility leaves the pre-spawn claim and round untouched
by the helper. See the [repair runbook](../RUNBOOK-ama-closure.md#exhausted-cycles-and-new-builder-heads-exhaustedheadowner-01).

## Branch and publication contract (REMEDBRANCH-01)

Every reviewer runtime carries the subject's PR head `branch` and title-prefix
`builderTag` in its run context. Watcher pass metadata retains both fields so
recovered agent-runtime posts enqueue the same contract as cli-direct posts.
For jobs requiring remediation, `createFollowUpJob` resolves an omitted/blank
branch through one bounded REST PR read (8 seconds). Duplicate review claims
return before that read. Resolution can also recover the builder tag from the
title when absent.

If resolution fails or returns no head ref, the job stays in `pending` with
`branch: null` and `branchResolution: { state: "blocked", reason:
"branch-unresolved", attempts: <integer>, retryAfter: <ISO timestamp> }`. This is a
hold, not a ready worker job. The claim loop retries after 60 seconds under the
atomic queue claim, returning unresolved jobs to pending until three failed
lookups (including creation) stop the job with `branch-unresolved`. No worker
spawns or remediation round is charged. Legacy holds without `attempts` count
as one prior failure. Explicit operator requeue resets attempts to zero and
makes the next lookup immediately eligible. Successful resolution stores the
branch and clears `branchResolution`.
Legacy branchless jobs must resolve the branch before either local or HQ spawn.
Settled clean reviews bypass branch resolution at creation and claim. Legacy
clean jobs carrying a branch hold settle immediately without a lookup, worker,
or round charge, even before `retryAfter`; their gate reports `review-settled`.
The shared settled predicate still honors operator retriggers and strict-mode
non-blocking findings, which continue to require remediation branch evidence.

The prompt never emits an empty `--branch`. It supplies `--repo` and `--pr` so
the guarded publisher can resolve a missing branch from the live PR. Publication
still requires the original reviewed head, exact remote lease, and diff checks.
Publisher refusal artifacts also retain `localCommit` when available. Workers
report publication refusals as the valid reply outcome `blocked`, including a
local `commitSha` in `operationalBlockers[]`.

An exited worker reporting committed-but-unpublished work stops with
`remediationPlan.stop.code: "committed-unpublished"`, even at the round cap.
`unpublishedWork` records `jobId`, `commitSha`, `workspaceDir`, `reported`,
`liveHeadSha`, and `publicationReason`. When the workspace HEAD can be inspected,
it overrides reply hashes: an unchanged HEAD at `revisionRef` produces no debt.
Explicit worker-reported commit evidence remains a fallback when the workspace
is unavailable. The stop reason names both the local commit and observed live
head; unavailable or partial evidence remains unproven.

REMPUBPROOF-01: publication uses the existing structural replay proof. An equal
live/workspace head is accepted under the existing ownership and replay checks.
A different live head must also contain every local worker patch, established by
stable patch equivalence through `git cherry`. The proof fetches the current base
and immutable live commit without changing the worker checkout, checks reviewed
patch preservation and worker ownership, and rechecks head/base before accepting.
A trailer alone cannot establish publication.

An HQ `workspaceDir` is a path hint. It can name the worker root, which can
contain more than one checkout. Publication uses the matching launch, worker
run and ticket from owner-scoped `hq dispatch status`. Its repository path
must select a real Git checkout inside the associated slot and the origin
must match the durable job repository. Recovery binds the retained `commitSha`
to the full checkout HEAD, resolving legacy abbreviations unambiguously in
that repository, and verifies the live PR, destination ref and
head against the durable job. Incomplete or conflicting evidence keeps the
debt. This read adds no publication receipt or produced attestation.

On failed current-head CI, a stopped publication debt with this proof can recover
under the queue write lock. Recovery is bound to the full source-job digest and
the observed live head. A valid completed comment-only final-round reply is
reclassified through the existing completion checks and moved to `completed`,
restoring hammer ownership even at the cap. Otherwise only the remaining normal
round budget may requeue it; exhaustion still escalates explicitly. Recovery
never refunds a spent round or increments the cap. Pending recovery records
`publicationRecovery: {recoveredAt, headSha, proof, previousStop}`; final completion
retains its proof in `completion` with `completion.publicationRecovery` recording
the recovery timestamp and previous stop. Both clear `unpublishedWork` only after
proof. Repeated admission observes the active/completed successor rather than
requeueing it again.
Conflicting or unreadable terminal destinations preserve the source job.
Recovered final completion also rebuilds the existing `commentDelivery` debt
from the validated reply and indexes its completed job for ordinary delivery
retry. Repeated admission restores that index while the recovered comment is
unposted. This uses the existing delivery shape and does not spend a round.

The gate remains failed with `remediation-committed-unpublished` when proof is
missing. Workspace retention skips this debt, including past terminal TTL.
Recover genuinely unpublished work by inspecting the retained workspace and using
the guarded publisher with the original previous head and remote lease; the
record never authorizes a merge or an unguarded push.

### Stopped final advisory publication lineage (PR #2096)

The read-only currency consumer correlates the stopped job's first round with
its job-level mirrors. It reads `publishedHeadSha`,
`completion.{workerPushedHeadSha,finalRemediationPush,workerPushProof,finalRoundOutcome,finalMessagePath,finalMessageBytes,finalMessageDigest}`,
`remediationReply.{state,path,payload}`, `remediationWorker` and `reReview`.
The canonical reply and final message must belong to that worker's attempt
window. A publication refusal sidecar defeats this proof.
`verified-stopped-advisory-finding-lineage` is an evaluation-local result
after live review, App activity and exact Git replay verification. The
job and round remain `stopped`. The recorded
`finalRoundOutcome.completed: false` still applies.

## Job filenames and per-PR reads (LEDGERSCAN-01)

`buildFollowUpJob` creates `<sanitizeRepo(repo)>-pr-<prNumber>-<timestamp>`
job IDs; `createFollowUpJob` writes `<jobId>.json`, appending a numeric suffix
on a creation collision. This naming predates schema version 2.
`moveFollowUpJob`, `moveTerminalJobRecord`, claim/requeue transitions and
`archiveStoppedFollowUpJobs` preserve the basename. `writeFollowUpJob` updates
the supplied existing path. There is no alternate production job-name format
requiring a fallback history scan.

`summarizePRRemediationLedger` filters directory names by that PR prefix before
opening files in both full and refund-only modes. The trailing `-` separates
PR 87 from PR 8776. Parsed repo, PR and domain remain authoritative, including
when sanitized repo names collide. Unreadable matching records are logged and
skipped individually. Archived stopped records already use a PR prefix filter.
Directory enumeration still covers all names; job reads and JSON parsing now
scale with the matching PR's records. For example, a bucket with 10,000 jobs
and 3 matching records requires 3 job reads instead of 10,000.

The watcher's latest-job, revision, active-ownership and filtered merge-agent
dispatch lookups also narrow filenames before reading. Case-insensitive
ownership predicates retain case-insensitive filename matching.
`listFollowUpJobsInDir(rootDir, key, { repo, prNumber, caseInsensitiveRepo })`
narrows reads only when both `repo` and `prNumber` are supplied; callers retain
their parsed identity checks. Partial filters (including repo-only) or an omitted
filter retain the whole-bucket reader used by reports and maintenance.
Health/latency reports, diagnosis/reset/recovery tools, replay reports and
queue-wide admission, reconciliation, shutdown and retention sweeps retain
their existing whole-history or whole-active-queue behavior.

## Refused remediation publication (REMLABEL-01)

`bin/remediation-publish.mjs` validates the candidate against a freshly fetched
base before pushing under the prior remote-head lease. An empty PR diff or
restoration of every originally changed file refuses publication, preserving
the previous head. The publisher writes `<replyPath>.publication-failure.json`
beside the round's existing reply artifact:

| Field | Type | Meaning |
| --- | --- | --- |
| `code` | string | `remediation-empties-pr-diff` for the preservation refusal. `public-identity-refused` when the public Git identity guard rejects outgoing history, including commits without configured bot attribution. `factory-custody-held` defers publication and requeues the round. `remediation-publication-unproven` includes interrupted pushes, successful push commands whose exact destination ref could not be confirmed, or a public identity guard that could not be evaluated (`public-identity-unavailable` is mapped to this code before any push). Lease and credential refusals keep their specific codes. |
| `message` | string | Original diagnostic reason with GitHub credentials and local paths redacted. Stderr prints the same message; the reply-ready blocker keeps fixed public text. |
| `pushExitCode`, `httpStatus` | optional integers | Positive guarded-push process exit code and GitHub HTTP error status when available. |
| `stderrTail` | optional string | Last 2,048 UTF-8 bytes of guarded-push stderr after credential and local-path redaction. |
| `githubMessage` | optional string | Up to 384 UTF-8 bytes of the redacted refusal line when both the HTTP status and the line in the stderr tail are unavailable. |
| `authRefusal`, `credentialRetried` | optional string and boolean | `authentication` or `permission` identifies the refusal class. `true` records a retry with a fresh credential. |
| `previousHead` | string | Original reviewed head, matched to the job's `revisionRef` before reconciliation trusts the refusal. |
| `protectedPaths` | optional string array | Repository-relative paths that triggered `remediation-protected-paths`. |
| `reducedCandidateEmpty` | optional boolean | Set when restoring protected paths left the previous remote tree unchanged. |
| `factoryCustody` | optional object | On a custody hold, records the guarded surface, resolved repository, policy generation and hold reason. |
| `localCommit` | SHA or null | Pinned commit retained locally, including a reduced candidate selected before a failed push. |
| `expectedRemoteSha` | SHA | Exact lease used by this invocation, including when failure precedes the push. |
| `jobId`, `repo`, `prNumber` | string, string, integer | Job and PR identity for native follow-up invocations. |
| `blocker` | object | Reply-ready operational blocker containing `title`, `code`, `finding`, `reasoning` and available full `commitSha` and `expectedRemoteSha`. The publisher omits `kind`. |
| `refusedAt` | ISO timestamp | Refusal observation time. |

Full hexadecimal SHA inputs are case-insensitive and normalized to lowercase
for publication, retained-source comparisons, blocker evidence and rescue
prerequisites. Refusal sidecars and strictly validated reply artifacts are read
independently: a missing or malformed artifact does not hide the other.

Once the worker exits or requires manual inspection, a matching preservation refusal precedes lifecycle
completion, reply validation, no-progress handling and published-head recovery.
The job moves to `failed/` with `failure.code: remediation-empties-pr-diff`, an
owed failure comment, and a failed worker; no re-review is requested. A matching
`remediation-protected-paths` refusal with an empty reduction, or a legacy
refusal recorded before automatic reduction, uses the same transition and
carries `failure.protectedPaths` into the outcome comment as follow-ups. A sidecar
for another reviewed head cannot fail this round. A successful guarded publication
removes the supplied failure sidecar before reporting success; missing files are
harmless and other unlink errors are reported. Retained failures follow existing
reply-artifact storage; no separate sweeper or new CI gate is added.
`remediation-publication-unproven` can occur after the remote accepts an
update. Authoritative recovery checks the live destination and retained
source before settling publication debt.

The publisher records `public-identity-refused` before pushing. The identity
guard runs before the preservation check, so a candidate that fails both checks
records only `public-identity-refused`, taking precedence over
`remediation-empties-pr-diff` and its `failed/` transition. The remote head
remains unchanged. The follow-up daemon handles the identity refusal through
ordinary lifecycle and reply reconciliation, without the special custody
protection, rescue bundle or owner hold provided for handoff codes.

For `remediation-publication-auth-rejected`, `remediation-owner-auth-hold`,
`remediation-credential-refresh-unavailable`, and
`remediation-publication-stale-lease`, the job-bound sidecar is reconciled only
after worker exit, with matching job/PR/reviewed head and refusal time in the
current worker attempt. HQ `hq-dispatch-not-found` liveness proves exit. A proven
credential-only broker failure first uses the existing uncharged thirty-second
refund with its validated reply and unchanged authoritative head; retry history
retains its local commit and workspace. Only non-qualifying failures enter the
owner hold described below. A locked write rechecks the round and worker
descriptor. The stopped job's `publicationFailure` records `code`,
`localCommit`, `previousHead`, `expectedRemoteSha`, `refusedAt`, `liveHeadSha`
(nullable), `reason`, and optional owner route and guarded-push diagnostics.
The stop reason includes the redacted stderr tail and available status and exit
code. The disposition is
`stale-head`, `local-source-unverified`, `credential-broker-deferred`, or
`owner-recovery-required`. `unpublishedWork` includes the exact lease, matched
checkout path (nullable), and an optional `rescue` Git bundle that proves the
recorded commit. New handoff bundles exclude history at `expectedRemoteSha`,
which must be locally available with shared ancestry; restoration requires
the prerequisites listed in the bundle header. No automatic expiry is applied;
the recorded owner removes rescues after verifying publication or another durable copy. Foreign-owned
checkouts are not inspected with Git. An absent checkout does not validate
source. A validated, matching blocked or partial reply stays available as `remediationReply.payload`.
A missing, invalid or inconsistent reply is recorded as
`publication-refusal-reply-unverified` without accepting it as completion.
The hold grants no publication or review authority and does not spend another
round. Legacy sidecars remain readable under their existing rules.


## Missing retrigger-review label-event observations

`tryRetriggerReviewFromLabel` in `src/follow-up-retrigger-review-label.mjs`
persists the first observation when a present `retrigger-review` label lacks a
scoped event and the current head is a valid 40-character SHA. Conclusively
non-attributable or untrusted labels are removed without creating an observation.
The store is `data/follow-up-jobs/missing-label-events/<digest>.json`, where
`digest` is the lowercase SHA-256 hex digest (without the `sha256:` prefix) of
`missing-label-event:<repo>#<prNumber>@<normalized-head-sha>`. The payload contains
only `firstSeenAt`, an ISO 8601 timestamp from the initial observation. It has no
schema-version field and is written through `writeFileAtomic`.

| Field | Type | Meaning |
| --- | --- | --- |
| `firstSeenAt` | ISO 8601 timestamp string | Initial observation time; reused across daemon restarts. |

The digest filename is the record key; there are no foreign keys or additional
payload fields.

Subsequent observations read the same timestamp, so a daemon restart cannot
restart the wait. After five minutes (`MISSING_LABEL_EVENT_WAIT_MS`), the present
label is treated as a current-head review request with actor `unknown` and the
observation key as its synthetic label-event key. A finite non-negative
`RETRIGGER_REVIEW_MISSING_EVENT_WAIT_MS` overrides that delay. Normal
label-consumption idempotency and audit handling then apply; this fallback grants
no operator override. A proven completed comment-only final-round push retains
hammer ownership rather than triggering another review.

Retention is indefinite in the current implementation: consumption, label
removal and head changes do not delete observation files, and no automatic
sweeper covers this directory. Operators may remove a record after confirming
that its PR is closed or its head is superseded; recompute the digest from the
repo, PR number and head because those identifiers are absent from the payload.
Keep records for active heads: deleting one resets the observation wait if the
label is encountered again. Retention cleanup does not remove the separate
label-consumption or operator-mutation audit receipts.

## Infrastructure round refunds (REMREFUND-01)

Reconcile can return an exited worker's job to `pending/` without charging the
round or `remediationPlan.transientRetries`. It requires known, equal start and
authoritative live end heads, no lifecycle stop, and a recorded reason:
`codex-tool-host-unavailable`, `publish-blocked`, `boot-failed` or `boot-failure`.
HQ outcomes require `status: "failed"`; stale failure fields on `succeeded`,
`superseded`, running or cancelled dispatches cannot qualify. Local outcomes
without a status qualify for `boot-failed`, recorded from a child spawn error,
or complete local tool-host failure evidence (CODEXHOMEISO-01). The canonical
tool-host code also matches the harness-prefixed production form
`boot_readiness_probe_error: codex-tool-host-unavailable: harness infrastructure failure`
in recorded failure fields. In-run negotiation timeouts require the complete
worker log, no command execution event, and no successful tool result. Plain
worker prose cannot establish an outage. HQ log reads require both complete,
untruncated launch streams from offset zero; local reads use validated contained
paths and an 8 MiB limit. HQ Codex classification uses `workerClass`, falling
back to legacy `model` only when the class is absent; resolved model IDs do not
disable log inspection. Settlement skips records without a persisted worker.
Missing or partial evidence stays charged.
Narrative text and bare signal exits (including 137/143) cannot qualify.
Operator and supervisor cancels therefore do not earn a refund from their
signal exit alone.

The persisted accounting fields are:

- `remediationPlan.rounds[].startHeadSha`: the job's `revisionRef` captured when
  the round is claimed. Legacy rounds fall back to `revisionRef` at settlement.
- `remediationPlan.rounds[].publishedHeadSha`: the different authoritative live
  head observed when the round settles. This records head movement, not proof
  that the worker authored the commit; legacy settled rounds may lack it.
- `remediationPlan.rounds[].resultingHeadSha`: the live PR head SHA observed by
  the daemon when a round completes successfully. It is `null` without live
  lifecycle confirmation; legacy completed rounds may lack it. Worker replies
  cannot attest this field. Recovery additionally requires the exact workspace
  tip to match the live head and carry this job's `Worker-Job-Id` trailer.
  Unlike `publishedHeadSha`, it may equal the start
  head when no head movement occurred.
- `remediationWorker.recordedOutcome`: optional `failureReason`, `exitCode` and
  `signal` captured from local child error/exit events. HQ outcomes instead come
  from dispatch status; failed terminal events must confirm that status first.
  Normalized events preserve SDK terminal/succeeded booleans, including explicit
  false. Status probes accept wire-only terminal evidence: missing status resolves
  to `succeeded` or `failed` only when terminality is confirmed.
  Refunded in-run tool-host failures retain
  `toolHostEvidence.allToolsFailedBeforeExecution: true` in the retry's worker
  outcome. This is service-derived log evidence, never a reply assertion.
- `remediationWorker.codexHome` and `configDigest`: optional isolated service
  config directory and SHA-256 digest for local Codex spawns. Legacy jobs lack
  these fields; neither grants merge authority.
  New local spawns always record `codexSessionRoot` as `<codexHome>/sessions`
  and persist session evidence there, independent of credential materialization.
- `remediationWorker.codexAuthOwnerId`: optional opaque cleanup receipt
  (PR #1626), matched against `.service-auth-owner` in that temporary
  `codexHome`. Only an exited local worker may have its service-owned
  `auth.json` removed during reconciliation; sessions remain. Missing or
  mismatched legacy receipts authorize no cleanup. It never owns or deletes
  the broker/per-worker source credential.
- `remediationWorker.startupEvidence.resolvedStartup`: local Codex adds
  `effectiveAuthPath` (`<codexHome>/auth.json`), `authStore: "file"`,
  `authPreflight: "cli-login-status"` and `refreshOwner: "broker"`.
  Existing `authPath` records source provenance and can name staging already
  released by its owner after a successful independent snapshot. These paths,
  the cleanup receipt and config digest contain no token values. CLI preflight
  failure raises the existing OAuth failure before a worker is spawned; no
  unauthenticated worker descriptor is persisted.
- `remediationPlan.publishedRoundsForPR`: the ledger's count of rounds with
  `publishedHeadSha`, computed when a budget stop is recorded.
  It feeds budget-stop comments and cannot reconstruct historical publications.

HAMCLOSE-05 reads completed jobs in `completed/` under the review service's
runtime root. The job and round must both have state `completed`, the job must
match the repository and PR, and both round endpoints must be full commit SHAs.
The round-only starting-base proof requires a GitHub `ahead` comparison or
the existing authenticated force-push proof for a diverged edge. Shared
finding applicability can compose these stored endpoints with authenticated
Hammer comment edges. The exact final endpoint requires a Hammer edge.
For head-match and cross-head withdrawal evidence, each native edge must
come from a completed comment-only final handoff that binds its reviewed and
published heads to the completed round, its publication proof and its
suppressed review request.

The reader skips unreadable, malformed, non-regular and oversized job files
individually. Each record is limited to 1 MiB. The reader streams directory
entries, opening at most 256 matching files and retaining at most 256 distinct
completed round edges for the selected repository and PR. Unrelated filenames
consume neither limit. An unreadable directory or an excess of matching records
or round edges supplies no round proof.
Authenticated comment and patch-equivalence proofs can still establish currency.
Round-level re-review requests exclude that round from settled handoff evidence
when job-level suppression disagrees. Cancellation and timeout errors in
comparison, comment, PR and Git currency reads propagate to the caller; they
never become findings-only currency. Ordinary patch-read failures may appear as
`patchProofError` on findings-only currency, which supplies no head-match waiver.
The process logs limit hits by repository, PR and limit, at most once per hour
for each key retained in its bounded diagnostic cache. When a daemon snapshot
already supplies a complete authenticated Hammer chain, the range validator uses
it without scanning completed jobs.

The directory scan has a separate ceiling of 125,000 entries across all
repositories and PRs. If it encounters another entry, the reader discards
partial round evidence and reports the `directory entries` limit.

For a completed local Comment-only round, the daemon's `git-cherry-replay`
proof can also carry review applicability to the exact recorded publication
before any Hammer edge exists. The reader checks the local worker's job
binding, the settled round and both pinned heads, the recorded no-rereview
handoff, and the positive replay and worker-commit counts. This evidence
admits findings and identifies the Hammer starting range. Merge still requires
its own exact-head validation and source-preservation checks. HQ publication
keeps its separate produced-attestation contract.

Standalone local replay requires the settled round's explicit `publishedHeadSha`
to match `completion.workerPushedHeadSha`. A completed final handoff can use
the round's matching `resultingHeadSha` when `publishedHeadSha` is absent.
That handoff evidence can be composed with an authenticated Hammer edge to
prove review currency at the final head.

The retry transition retains the round and its attempt metadata while decrementing
`currentRound`; the next claim reuses that round number and merges the retained
record before resetting its claim identity, delivery key, `state` and
`startHeadSha`. `retryHistory[]` retains the attempt's worker outcome in `worker`,
plus `retryMetadata` with
`code: "infrastructure-refund"`, `reason`, `startHead`, `endHead`, `workerClass`
and `harnessSpecific`. `retryReason` is `not charged: <reason>` and `retryAfter`
is the settlement timestamp. Only one refund is allowed per charged round on
the job; a failed retry stays charged. The PR-wide limit is two, including
other jobs and archived stopped jobs. `ADV_MAX_REMEDIATION_INFRASTRUCTURE_REFUNDS`
can lower the limit to a non-negative integer, including zero, but cannot raise
it above two. Only decimal digits after trimming whitespace are accepted;
blank and invalid overrides use the default. Eligibility and requeue share
the job-write lock. A declined refund retains existing HQ transient retry rules
and their separate bounded budget. Settlement patches only current round head
fields from a fresh locked record. Missing records or lock contention defer
settlement to the next tick. Local event writes retry lock contention five times
with exponential delays of 25–400 ms and verify worker identity each time.
Refund notices are best-effort posts without terminal comment-delivery stamps;
GitHub failures cannot mutate a claimable pending job. Budget comments report
observed head movement since tracking began, rather than worker publications.

`harnessSpecific` is true for `codex-tool-host-unavailable` or a local
`boot-failed` outcome. The retry prefers an eligible configured fallback with
the existing quota and next-round reviewer diversity checks. If none qualifies,
it uses the uncapped primary; an infrastructure failure alone cannot create a
`quota-exhausted` hold. A chosen fallback records
`fallbackResolution.reason: "infrastructure-fallback"` and its infrastructure
reason as `capSource`; ordinary quota holds retain REMFALLBACK-01 semantics.

## Published-head recovery (REMLINK-01)

Pending retries retain `rounds[].spawnedAt`, `publishedHeadSha` and `worker`
for recovery before another attempt. Claim merges that retained round into the
new claim; this retention alone grants no authorship or merge proof. A pre-spawn
requeue removes a purely claimed round, but preserves a round with `spawnedAt`
or `publishedHeadSha`, and decrements `currentRound` to reuse the same number.

`findWorkerPublishedHead` in `src/remediation-published-head.mjs` requires a
spawned attempt, a changed authoritative live head (different from both
`startHeadSha` and `revisionRef`), and a workspace tip matching that head with
exactly one valid `Worker-Job-Id` trailer matching `jobId`. Missing or unreadable
workspaces and mismatched trailers fail closed. `publishedHeadSha` records
movement only; reply prose and a matching tip without provenance cannot attest
worker authorship. Replies predating the attempt's `spawnedAt` are ignored.

Successful recovery uses the ordinary terminal writer to complete the retained
round and job, setting `resultingHeadSha` to the live, proven head. Job and round
`completion` contain `source: "worker-published-head-recovery"` and
`publishEvidence: "workspace-worker-job-trailer"`. The ordinary
`markFollowUpJobCompleted` writer copies this completion object onto the current
round during the terminal write, before any follow-on request. Recovery compares
round identifiers numerically, normalizes proven hexadecimal heads to lowercase,
and guards the later round-level `reReview` update if an existing terminal
record lacks the recovered round; the job-level outcome is still persisted.
A current valid reply, if
present, is retained in `remediationReply`; no reply is required to establish the
independent commit proof. The terminal record is written before follow-on
requests; `reReview` records the request intent and then its outcome. Ordinary
rounds use the same shared successor adapter as ordinary completion. `reReview.nextAction`
records the action, actor, reason, anchored UTC deadline, head, evidence references
and decision key. Re-review and its durable wake run only when that decision
assigns a new exact-head review or a non-final CI observer needs durable
watcher admission. Other decisions retain one owner and wake the watcher.
`completion.workerPushedHeadSha` records the proven publication;
`completion.finalRemediationPush` binds final handoff intent to that exact head.
Recovery itself grants no CI waiver or merge decision.

Recovery holds a delivery claim across completion and follow-on dispatch. It
defers without changing the job or dispatching follow-on work if another
unexpired claim owns the terminal path; retained publish evidence is retried. It
registers the delivery retry index pointer only after persisting the final
`reReview` outcome and rendered `commentDelivery.body`. The one-time completed
worker backfill can use `remediationReply.payload` when the reply artifact read
fails with `ENOENT`; it revalidates that payload against the job identity and
reply contract. Multi-round jobs require the payload stored on the current
round's `remediationReply`; the top-level payload is accepted only for an
unambiguous single first round. An explicit payload round must match.
Other artifact read or validation errors do not use the fallback.

Settled `commentDelivery` failures include a redacted `error` with the
subprocess exit code when available and the adapter's JSON failure message.
`stderr` holds up to 2000 characters from the redacted stderr tail. Older
records may omit `stderr`; a settled attempt without stderr stores `null`.

The backfill examines at most 100 records and directory transitions per tick,
including all historical archive months, before releasing the queue lock.
`data/follow-up-jobs/delivery-retry-index/.remediation-reply-backfill-cursor`
atomically stores resumable progress until the completion sentinel is written:

| Field | Type | Meaning |
| --- | --- | --- |
| `directory` | absolute path string | Last terminal directory visited, in sorted path order. |
| `after` | string | Last processed filename in that directory; `\uffff` marks a finished directory. |

The cursor has no foreign keys. Failed writes and held claims retain the cursor
before that record for the next tick. Completion removes the cursor; deleting it
early safely restarts the idempotent scan. The sentinel is never written for a
partial or failed scan.

The stale-claim sweep probes recovery after its activity, age and CPU gates.
An exited worker with current result artifacts can be reconciled earlier.
If reply reconciliation still reports `active` after the stale gates pass,
the sweep continues to the existing signal-and-requeue path. A reply file
therefore cannot reserve a hung worker's slot indefinitely.

## Shared remediation closeout successor (NXA-04)

When watcher CI admission requeues a settled Comment-only source at the
reviewed head, optional `advisoryCiRecovery` records `reviewedHeadSha`,
`failedHeadSha` and the original `reviewBody` before the work order adds its
synthetic CI finding. A qualifying native completion records
`completion.advisoryCiRepair` with the reviewed, failed and published head
SHAs. The completed job retains the executed `revisionRef` and CI work order,
and its round records the failed-to-published edge. After validating the
receipt, the closer handoff selector presents the original review from
`advisoryCiRecovery`. The reply and the daemon's `reReview` decision remain
separate.

REMJOBPHANTOM-01: `pendingAt` (falling back to initial `createdAt`) anchors
five minutes of pending-job custody. `claimedAt` anchors five minutes for an
`in_progress` job without a worker record. Invalid, future and expired
timestamps grant no pre-spawn custody; the timestamps are never refreshed by
observation. A pending retry may retain its predecessor's terminal worker,
which does not invalidate the new queue timestamp. Spawned workers retain the
existing process-identity or five-minute heartbeat requirement.
For failed CI without proven publication and with rounds remaining, closeout
projects `remediation.job.live: true` for the selected retry successor, even
when the preceding worker is terminal. The existing retry-budget check still
controls actual requeue. Terminal jobs and proven published heads do not gain
this retry claim. No persistent field or lifecycle state is added.

Normal completion and recovered publication use `src/remediation-closeout.mjs`
to derive one immutable snapshot and call the shared `nextAction` policy.
The same decision is stored as `reReview.nextAction` at job and round level,
and rendered in the closeout comment. An existing rereview refusal invalidates
that generation and records its shared recovery owner without another request
or wake. A suppressed rereview therefore names
its consumer, reason, head and anchored UTC deadline. The existing comment-only
suppression marker remains compatible with older readers.

Pending or unreadable CI completes the worker round with an observer owner
without failing remediation or consuming an extra round. When rounds remain,
`reReview.requested: true` registers intent through `requestReviewRereview`
as part of closeout, moving the review row to `pending`. The shared decision
remains `wait-for-CI`; this intent does not authorize reviewer dispatch. The
watcher CI admission gate observes settlement, admitting a reviewer on green
or requeueing remaining remediation on red. Recovered publication with CI already
red registers the same intent for admission to requeue the remaining round.
Final rounds retain suppression
and the existing final-push hammer observer.
The former private CI settlement timeout no longer decides closeout. Later
passes use fresh checks: a proven final pushed head belongs to hammer on green
or as CI repair on red, including runner-less failure. An unrelated/unproven
head retains ordinary exact-head review; withheld comment-only heads keep their
existing audited recovery path before a review request. A remaining remediation round still
uses the existing bounded CI-regression requeue and retry accounting, with the
shared decision in retry metadata. Deadlines report through the existing
closure-wait/shadow delivery; expiry grants no refusal or extra work.

`completion.publishedCiObservation` is optional at job and round level. It
records the independently proved publication `headSha`, the closeout probe
`state`, and `pendingChecks` identities (name, state, workflow and details URL
when returned by an exact-head read). `reportedHttpStatuses` preserves the
worker's historical watch errors separately from the managed probe's
`readFailure`. Pending and unknown states name `observer: "watcher"`. An
unresolved permission or policy denial names `recoveryOwner: "operator"`.
The immutable reply retains check names and run IDs that the worker observed
before an unreadable probe. The Git replay proof and the round's
`publishedHeadSha` retain source evidence independently of these observations.
The shared `reReview.nextAction` still drives the head-bound handoff.

`completion.pendingCiOnly` remains reply-normalization evidence. It cannot
substitute for independent worker push proof or waive an execution gate.
REMREPORTHUMAN-01 also accepts an explicit completed-remediation summary with
only pipeline-owned waits through the existing closeout and completed record.
The immutable operational blocker evidence remains in the reply; ownership is
derived for reporting and routing, without new durable fields. Human-input and
unknown blockers cannot take this completion path. Final-round closure/review
waits additionally require the existing independent worker-push proof.
`completion.finalRemediationPush` and the exact published head feed the existing
final-hammer route, including first-pass budget suppression and merge-agent
handoff. They do not change the stored verdict or establish merge permission.
Round/job transitions, delivery claims and comment retries retain their existing
owners. Historical records without the optional fields remain readable.

Automatic failed-CI admission leaves a stopped `no-progress` job stopped and
hands ownership to the hammer; it cannot reopen that job on a later CI probe.
Explicit operator remediation retriggers retain their existing stopped-job allowlist.
A completed job with `finalRound: "comment-only"` and
`reReview.suppressed: "comment-only-final-round"`, or a completed blocking final
round with the exact `completion.finalRemediationPush` binding, is already
handed to the hammer. Failed-CI admission returns `ci-regression-hammer-owned`
without mutating it, and direct round requeue throws before either no-progress
or round-cap handling. Its job and round remain completed, preserving the
start/result edge read by strict hammer starting-base validation.

## Conflicted-base probe retries (REMCONFLICT-01)

A transient `hq dispatch --help` failure before spawn reuses the existing
`remediationPlan.transientRetries`, `retryAfter`, and `retryHistory[]` fields.
The retry history's `retryMetadata` contains
`{ code: "hq-conflicted-base-probe-transient", recoverable: true }`, and
`retryReason` retains the subprocess diagnostic. Transient requeue retains the
round and decrements `currentRound` so the next claim retries the same round.
`nextAction.operatorOverride=true` is retained on the claim's `worker-spawn`
action and restored on the retry's `consume-pending-round` action when the
pending job carried it. Successful spawn replaces that action normally.
The shared transient retry limit applies; exhaustion records
`failure.code="hq-conflicted-base-probe-retries-exhausted"` with the original
error message and `remediationWorker.state="never-spawned"`.

## Custody retries

A `factory-custody-held` publication retry records available workspace and
commit evidence in `remediationPlan.retryHistory`. `retryMetadata.commitRetentionUnproven`
is true when an unpublished commit was reported but no reusable checkout or
rescue bundle was confirmed. Repeated unspawned holds refresh the latest entry
of the same kind, preserving the original worker and publication evidence.
DIRTY pre-spawn holds carry `retryMetadata.dirtyMergeResolution.outcome: held`.
The interval between that entry's `requeuedAt` and `retryAfter` drives the next
backoff.
No extra round or transient retry is charged.

## Native workflow publication evidence (WFDRIFT-01)

`operationalBlockerRecovery` records `{ category: "github-auth", classification,
rescue, retry, recordedAt }`. After a scoped native push emits a matching Git
update transcript, reconcile atomically saves
`retry.pendingNativePublication` before querying the live PR head. Its shape is
`{ schemaVersion: 1, source: "native-workflow-publisher", method: "git-update",
jobId, repo, prNumber, branch, expectedRemoteSha, headSha, observedAt,
rewriteEvidence, scopeObservation }`.
`observedAt` is the original update-evidence timestamp. No subprocess output or
credential is stored. `retry.workflowPush` retains the proven outgoing paths,
provider and lease/commit identity.

`scopeObservation` holds the scope result at the time of publication or `null`
when there was no observation. Live-head verification can finish after a mode
change using the saved decision. Legacy proofs without the field recompute
scope before resuming.

`rewriteEvidence` retains `{ rewriteReceipt: <path> }`, `{ rewriteReceiptError:
{ repo, branch, oldHead, newHead, actor, code } }`, or `{}` for a fast forward.
Reconciliation reuses this result, including storage errors, rather than writing
another receipt. Legacy proofs without this field record and persist it once
before resuming live-head verification. A crash before proof persistence can still
leave duplicate compatible receipts; this is not an exactly-once transaction.

Live head reads retry transient subprocess errors with 250/750 ms backoff;
post-push verification also retries a stale head. Exhausted transient or stale
verification sets `retry.pushed: false`,
`retry.reason: "workflow-push-publication-unproven"` and `retry.retryLater: true`
for ten minutes from the update-evidence timestamp. The job stays in
`in-progress/`; later reconcile ticks validate the saved job/repo/PR/branch/lease/
commit identity and resume verification without another push or worker spawn.
When scope review inputs are supplied, recovery recomputes scope before resuming
verification and writes the observation for the confirmed published head.
Permanent errors and expiration of that window stop active verification retries
under normal settlement rules, while retaining update evidence for a later
explicit recovery. Failed capability preparation also preserves saved evidence.

Only a fresh exact-target PR-head observation upgrades that evidence to
`retry.nativePublicationReceipt`, with method `git-update-and-live-pr-head` and
a fresh `observedAt`, and sets `retry.pushed: true`. An already-published head
without matching native update evidence cannot create a receipt. Final-round
blocker projection still requires independent worker/trailer/patch-equivalence
proof and exact-head pending/green CI; the worker reply remains immutable.

## Comment-only final-round evidence

A zero-blocker `Comment only` review with non-blocking findings creates a job
marked `finalRound: "comment-only"`. When the closeout decision suppresses
review, the job records `reReview.suppressed: "comment-only-final-round"`.
The job and round retain the validated worker reply as `remediationReply.payload`.
A `partial` reply with only pending CI retains its outcome, blocker evidence
and `reReview.requested: false` even when separate closeout evidence completes
the job.
For these final rounds, `completion.workerPushedHeadSha` is a 40-character commit SHA written only when
the worker workspace's local `HEAD` matches a retried live GitHub PR-head lookup,
its commit carries the matching `Worker-Job-Id` trailer, and a local replay
proof holds (COMMENTCLOSE-01): every reviewed commit has a patch-equivalent in
`HEAD` (`git cherry HEAD <reviewed>`), `HEAD` adds no merge commit, and every
other commit it adds beyond the reviewed head and `origin/<base>` carries the
job's trailer (`git cherry <reviewed> HEAD origin/<base>`). The remediator's
mandatory base rebase makes most pushes `diverged` from the reviewed head, which
the earlier ancestry-only proof rejected without a log line.
`completion.workerPushProof` records `{ method: "git-cherry-replay",
reviewedCommitsReplayed, workerCommits }`. Reconcile remains re-entrant when a
transient lookup exhausts its retry budget. Transient Git failures and transient
native fix-all attestation read failures are retried after 2 s and 5 s;
if it persists the job stays in `in-progress/` with
`finalRoundProofTransient: { since, lastAttemptAt, attempts, error }` and later
ticks retry it. After one hour from `since` the proof is withheld as usual.
Missing or invalid attestation rows and permanent read failures withhold the
proof immediately. HQ jobs use their resolved topic
workspace for this proof. Every withheld proof logs its reason
(`finalRoundOutcome.push`, for example `live-head-mismatch`,
`foreign-commit-in-push`, `branch-contamination-audit-failed`). When the proof
is withheld while the PR head moved, the job records that head as
`completion.withheldPushHeadSha`. HELDHEAD-01 queues one automatic exact-head
review when that SHA remains current and no reviewer or closer owns it. The
job records `completion.withheldHeadReReview` as a durable intent before the
guarded reset, with `headSha`, `requestedAt`, and a system `reason`. Worker-reported
pending CI remains in the reply. The reconciler records `finalRoundOutcome.ciState`
from its own probe when available. The file
write does not prove the SQLite transaction committed. If the row lacks both a
matching `rereview_requested_at` / `revision_ref` and an exact-head
`reviewer_head_sha`, watcher admission retries the same intent using its original
`requestedAt`; a request exception or transaction rollback does not page or
consume the recovery. Missing terminal files (including an absent archive
directory) defer the lookup without resetting the row. Once the database
confirms the request or exact-head reviewer, repeated ticks cannot request
another review. The system bypass applies only to the unproven-head hold and review-budget
admission; settled verdict and terminal closer guards remain in force. Legacy
exact-head posted or pending rows are never reset. Request and paging errors
are logged per subject without aborting the watcher tick. Job writes re-read
under the shared writer/archive lock and preserve the recovery intent. Once
normal retry policy declares a terminal failure, the operator-blocked lane
pages with `withheld-head-review-failed`; the alert debounce is written only
after delivery is queued, and the job intent is not marked alerted in advance;
a moved PR head never receives a review of the withheld SHA. The historical
`adversarial_review.comment_only_final_round_push_unproven` page is replaced by
this automatic recovery. No withheld proof grants AMA authority; the fresh
verdict supplies the proof needed by normal AMA/hammer closure.

Absent or malformed push proof grants no AMA final-round handoff.

`completion.finalRoundOutcome` (COMMENTCLOSE-01) records the reconciler's
decision: `{ completed, reason, ciState }`. A final round is complete when its
reply has no `blockers[]` and its only operational blockers are PR-head CI that
is still running, and either the reply says `completed` or the push is proven.
Pending CI is classified structurally: each entry carries
`kind: "pending-ci"`, or (legacy replies) exactly one untagged entry with no
`needsHumanInput`, in a reply whose outcome is not `blocked`, is corroborated by
the reconciler's CI probe of the proven pushed head reporting `pending`. `reason`
names the rule that decided, for example `kind-pending-ci`,
`ci-probe-pending-ci`, `operational-blocker-needs-human-input`,
`untagged-blocker-outcome-blocked`, `untagged-blocker-ci-not-pending`,
`ci-failed`, `review-blockers` or `no-proven-push`. An
incomplete final round still records its pushed head and suppression marker.

The ledger summary retains `commentOnlyFinalRoundRevisionRefs` for reviewed
heads and projects verified `(reviewedHead, workerPushedHeadSha)` pairs as
`commentOnlyFinalRoundPushedHeads`, with `completedAt` (the job's terminal
timestamp) for follow-up suppression and `status` for the terminal directory it
came from, and `pushProof` for the recorded proof method. Both read `completed/`,
`stopped/`, `failed/` and `stopped-archived/<YYYY-MM>/`: an archived stopped job
keeps its recorded push, its withheld head and its review key. The shared
snapshot retains the exact reviewed/pushed-head binding, suppression and proof
evidence. `nextAction` owns the handoff: pending checks retain their
anchored observer; proven final-push evidence, failed CI or findings select the
appropriate repair workflow. The former two-hour final-round exception and
reason-based timeout route no longer select eligibility. Deadline expiry reports
age and ownership without refusing work. Existing compare/range, semantic
reversal and attestation proof still apply before mutation.
Job scans skip a file removed during a queue transition and warn on malformed
JSON without discarding other jobs.

## One follow-up per posted review

`createFollowUpJob` creates at most one job per posted review (COMMENTCLOSE-01).
The reviewer process and the watcher's reviewer-pass reaper can both queue the
same review (agent-os#7311: two final-round jobs 9 s apart). A review is keyed
by repo, PR, reviewed head (`revisionRef`) and the SHA-256 of its normalized
`reviewBody`. An existing job for that key in `pending/`, `in-progress/`,
`completed/`, `failed/`, `stopped/` or `stopped-archived/` makes the request a duplicate: the call
returns `{ job: null, jobPath: null, duplicateOf }`, the reviewer reports
`queued: false, reason: "duplicate-review-follow-up"`, and the reaper skips its
wake. A short-lived claim serializes the two processes between that scan and
the job write. It is a chain of generation files
`data/follow-up-jobs/review-claims/<repo>-pr-<n>-<revisionRef>-<digest16>.g<N>.json`
(`{ repo, prNumber, revisionRef, digest, token, claimedAt, pid, host }`), each
created exclusively; the highest generation holds the claim. A holder older than
2 minutes, whose process has exited on this host, or whose file is unreadable is
abandoned, and taking it over means creating the next generation, so only one
recoverer wins. A claim held by a live creator is not a duplicate: the caller
waits for that job to appear or the claim to be released or abandoned, and throws
`review-follow-up-in-flight` if that takes more than 4 minutes. Release is
token-checked and removes the chain only for the current holder. A review with no
reviewed SHA or no body is not de-duplicated.

## Remediator quota holds and fallback (REMFALLBACK-01)

ITP-14 adds optional `remediationWorker.accountProposal` for declared privileged
remediator pools: `{ identity, tokenAccountId, brokerProvider, reason,
evidenceGeneration }`. IDs/provider/generation may be null on holds. This is
pre-dispatch selection evidence; the dispatcher revalidates and records the
actual bound account/lease in launch/run provenance. Never infer a historical
account from the canonical worker class or promote a proposal to a receipt.
Canonical `remediator-codex`/`remediator-claude` remains the worker class on both
accounts. `fallbackFrom`/`fallbackResolution` apply only to a cross-family role
change, including the existing typed infrastructure repair. Unknown evidence and
unsupported local pooled dispatch use the existing budget-neutral claim hold;
no new durable job status is introduced. Undeclared pools keep the legacy
class-based evidence below. Pool selection uses shared account evidence and
does not turn historical class-only cap records into an account-wide cap.

A quota hold is a job whose latest `remediationPlan.retryHistory[]` entry has
`retryMetadata.code: "quota-exhausted"` (a legacy job with no history is read
from `remediationPlan.lastRetryMetadata`). Two writers produce it.

Reconcile (`settleQuotaExhaustedRemediation`, `src/remediation-quota-hold.mjs`)
writes it when a spawned worker hit a provider usage cap:

- `harness`: the quota harness named by the cap signal.
- `workerClass`, `model`: the remediator class (`remediationWorker.model`) and
  resolved model that ran, or `null`. These are the job-local cap evidence the
  next claim reads.
- `resetAt`, `providerResetAt`: the parsed provider reset (ISO) or `null`.
- `source`: `"provider-reported"` or `"fallback-window"`.
- `maxUnvalidatedHoldMs`: the one-hour hold window.
- `pastHoldWindow`: `true` when the provider reset is more than one hold window
  away. That hold does not increment `remediationPlan.transientRetries`, and it
  never reaches the terminal `quota-exhausted-budget-exhausted` failure, because
  the next claim re-resolves the remediator class instead of respawning the
  capped one.

Claim (`holdClaimedJobForCappedRemediator`, `src/remediation-claimed-requeue.mjs`)
writes it when the routed remediator is capped and no declared fallback class
can take the job, or when the selected retry for a subject-refused primary
waits on a fallback's own quota. The job returns to `pending/` budget neutral,
with its claimed round removed, `remediationPlan.retryAfter` set to the hold end and a
`consume-pending-round` `nextAction`. The entry has `worker: null`, and
`retryMetadata` carries `code`, `harness`, `workerClass`, `model`, `resetAt`,
`providerResetAt`, `maxUnvalidatedHoldMs` as above, plus:

- `source`: `"remediator-fallback-resolution"`.
- `capSource`: what proved the cap, for example a fleet quota state or
  `"provider-reset-past-hold-window"`. For pooled holds this carries the pool
  refusal reason (such as `"accounts-unavailable"`); when a cap source is absent,
  hold formatting and this field use the routing reason, then pool status.
  Neither the hold message nor the retry record prints `undefined`.
- `fallbackReason`: `"no-available-fallback"`, `"no-fallback-configured"`,
  `"primary-resets-within-hold-window"` or `"remediation-lane-unrunnable-in-mode"`
  (a lane was refused by the orchestration mode and nothing runnable remained);
  absent a routing reason, the pool status or resolved hold reason is retained.
- `reviewerReassignment` (GEMINIREMEDIATE-01, on the spawned worker audit, absent
  otherwise): `{ from: "gemini", to, reason: "gemini-remediated-head", builderClass,
  considered[] }`. It is written when Gemini was selected although Gemini would
  have reviewed the next round: `to` is the reviewer the watcher's route picks
  for the PR with Gemini excluded, so the next review of the head Gemini
  produces goes to it (`considered[]` holds that routed reviewer and why it was
  or was not usable; no other model is considered). It is the decision log of the reviewer
  change. The review side derives the same fact from the PR's jobs (a worker
  record with class `gemini` and a `spawnedAt`, in any job state), so a later
  round needs nothing beyond this file to know why the reviewer changed.
- `skipped[]`: `{ workerClass, reason }` for each declared fallback class passed
  over (`provider-untracked`, `reviews-next-round:<reviewer>` — for `gemini` it is
  `reviews-next-round:gemini;no-alternate-reviewer:<model>=<why>` when the routed
  reviewer could not take the next round, or `...:no-routed-reviewer` —
  `capped:<capSource>`, `resets-within-hold-window`, `unavailable:<state>`,
  `unrunnable-in-mode:<mode>`, `model-unresolvable`,
  `unpooled-fallback-unresolved`). Pooled routing uses
  `unpooled-fallback-unresolved` when an unpooled candidate has no resolver
  result, including when the resolver is absent. A `model-unresolvable`
  entry (REMGEMINI-01) also carries `detail` in pooled and standalone routing,
  the typed registry fault rendered as a string: the
  class's governed model or registry entry could not be resolved, so it was
  skipped for this launch only. A routed primary in that state carries
  `capSource: "model-unresolvable"`; when no fallback can run, the claim keeps
  the typed registry deferral instead of a quota hold.
- `modeRefusals[]` (optional, REMEDIATORLANE-01): `{ workerClass, mode, reason }`
  for each lane the claim's orchestration mode cannot run. Native mode
  (`"local"`) refuses `remediator-claude-corp` with
  `"requires-account-bound-hq-dispatch"` only when HQ dispatch is unreachable
  (no `HQ_ROOT`, or one that does not exist). With HQ reachable the lane is not
  refused: REMLANEACCOUNT-01 hands it to HQ dispatch, and the spawned
  `remediationWorker` carries `hqDispatchHandoff: { workerClass, from: "local",
  to: "os" }` with `dispatchMode: "hq"` and the job's `remediationPlan.dispatchPath`
  set to `"hq"`. OS mode refuses nothing. A refused
  pinned or routed primary carries `capSource: "remediation-lane-unrunnable-in-mode"`.
- `noRespawn: true`: the claim gate releases the hold early only on a fleet
  probe whose `lastGoodAt` is newer than the entry's `requeuedAt`.

When a subject-refused primary defers for missing quota evidence, mode, registry,
account availability or Gemini's alternate reviewer, the same pre-spawn writer
records `retryMetadata.code: "remediator-fallback-deferred"`. `harness` and
`workerClass` identify the fallback. `resetAt` can record the applicable
dependency reset, including the earliest reset across viable Claude account
lanes. These entries omit `providerResetAt` and wait for `retryAfter` before
re-resolving. They supply neither early quota revalidation nor job-local cap
evidence.

An alternate-reviewer lookup failure records
`reviews-next-round:gemini;reviewer-route-unavailable` in `skipped[].reason`.
The complete retry record is persisted before the claim moves to `pending`.
The retry action retains `nextAction.operatorOverride: true` from an explicit
retrigger. The optional `preparedFallbackRequeue: true` marks the prepared
move. Lock contention and retryable prepared-record write errors get bounded
retries. If preparation remains blocked, the consumer saves the complete
prepared job payload in
`data/follow-up-jobs/fallback-holds/<dev>_<ino>_<ctimeNs>-<job-filename>` without
changing the claim. The sweep applies it under the queue lock only to the
matching active file and removes stale intents. New records carry an immutable
`generationId` UUID. Filename allocation checks active, terminal, and archived
records under the queue lock. A live or archived terminal receipt of the same
generation wins over a prepared hold or unfinished claim, even if archival ran
before the sweep. Legacy records use
the stored review body and head to distinguish otherwise identical job IDs. Transient rename errors get
bounded retries. If the move remains
incomplete, the consumer defers and leaves the prepared hold for the sweep,
which finishes the move under the queue lock and preserves the deadline and
budgets. The next claim clears the marker and refreshes the file timestamp
before moving it to `in-progress`. If the claim never finalizes, the sweep
returns the original pending payload after the stale threshold. This also
recovers unmarked legacy holds. Finalization checks that the claim still
owns the file under the queue lock.

Early quota probe results apply only if the queue lock confirms the pending
record still matches the one probed. Cancellation, claim, or replacement of
the record discards the result.

When the claim moves the job to a fallback class, the spawned
`remediationWorker` records the substitution:

- `fallbackFrom`: the routed class that could not serve the claim.
- `fallbackReason`: the cap source, subject refusal, or routing reason.
- `fallbackResolution`: `{ reason: "primary-grounded-fallback", capSource,
  primaryState, resetAt, candidateState, skipped[] }`. `candidateState` is the
  fallback's fleet quota state, or `"unverified"` when the fleet status could
  not be read.

A job run by its routed class has none of these fields, except
`remediationWorker.modeRefusals[]` (same shape as above), which is recorded
whenever the mode refused a lane, including when the corporate Claude lane falls
back to the personal Claude account under the same class. The fallback order is
`roles.remediator_fallback` in `config.yaml`. Each claim walks it from the top,
so a candidate skipped on one launch is tried again first on the next.

## Single-review jobs (SINGLEREVIEW-01)

A job queued for a super-small PR's single review carries
`singleReview: { applied: true, basis, stats, reason }`. `basis` is
`small-change` or `docs-tests`, and `stats` is the classifier's diff stats. Only
an applied decision is persisted; normal-rounds jobs have no `singleReview` key.
The reviewer writes it from `selectReviewMode`, and the reviewer-pass reaper
writes it from the `review_mode_selected` row (`readSingleReviewDecision`).

Creation-time invariant: such a job is born with the tier budget spent,
`remediationPlan.currentRound = maxRounds` and
`remediationPlan.nextAction.round = maxRounds + 1`. The claim guard stops it
`max-rounds-reached`. This covers any verdict with findings, including a
`Comment only` review with non-blocking findings (`finalRound: "comment-only"`),
and holds even if a claim-time budget raise lifted `maxRounds`. A clean review
still settles `no-remediation-required`. The stop reason begins
`single-review: super-small PR; the first review was the final round`. An
operator override (`nextAction.operatorOverride: true`) bypasses the stop.

Ledger rule: `summarizePRRemediationLedger` counts a never-spawned
single-review stop (`isSingleReviewStop`) as `currentRound` completed rounds,
with a `completedRoundTimestamps` entry at `stoppedAt` and no trigger or
revision ref. This is the only never-spawned stop the ledger counts. It is
counted from `stopped/` and, after the 24-hour archive sweep, from
`stopped-archived/<YYYY-MM>/`, once per `jobId`, so archiving does not give an
open PR its spent budget back. The summary exposes `singleReviewStopJobIds` for
the stops still counting and `singleReviewVoidedAt`.

**Void marker.** Store:
`data/follow-up-jobs/single-review-voids/<domain>--<repo>-pr-<n>.json`.
Written by `voidSingleReviewCredit` (`src/follow-up-jobs.mjs`), called from
`selectSingleReview` (`src/review-mode-selection.mjs`) when a non-`first`-stage
review's full diff is no longer super-small while the ledger still counts a
single-review stop. Shape:

```json
{
  "domainId": "code-pr",
  "repo": "owner/repo",
  "prNumber": 123,
  "voidedAt": "<ISO>",
  "history": [
    { "voidedAt": "<ISO>", "headSha": "<sha|null>", "reasons": ["gate-keeper-path"], "jobIds": ["<jobId>"] }
  ]
}
```

`history` is capped at the last 10 entries. The ledger ignores single-review
stops whose `createdAt` is at or before `voidedAt`, so the PR gets its tier
budget back; a single-review job created later counts again. The stopped job
files are never rewritten. An unreadable marker is logged and ignored. A void
write that fails is retried up to 3 times. If it still fails, `selectReviewMode`
throws and the reviewer exits non-zero before dispatch. The review pass fails retryable instead of running the
lenient stage while the credit is still spent.

## Operator-label CI failures (LABELGATE-01)

Review-findings consumption and the final pre-spawn lifecycle gate do not stop
jobs for operator-label CI checks. A finding that requests reverting a guarded
change can still spawn remediation to restore the base state without granting
an override. `operator-label-required:<label>` is a closer hold/audit reason,
not a follow-up job stop code; this PR does not add it to
`RETRIGGERABLE_STOP_CODES` or persist it in `remediationPlan.stop`. No retrigger
is needed for label-gate CI state because review remediation is not stopped.

The final pre-spawn gate evaluates existing lifecycle stops before DIRTY
conflict repair. In particular `stale-drift` and `stale-review-head` win over a
DIRTY merge state, preventing a stale job from repairing or launching a
conflict hammer. Their existing stop and retrigger rules remain applicable.


REMEDIATORLANE-01 final remediation: fallback candidates are checked for mode
compatibility before account-family lookup, retaining the post-routing check as
well. An explicitly refused corporate fallback records
`unrunnable-in-mode:local` immediately and cannot become an undeclared personal
fallback or an account-exhaustion diagnostic. Primary family routing and OS-mode
account selection retain their existing contracts.

REMEDIATORLANE-01 final diagnostic guard: an account already excluded by quota
cannot acquire a mode-refusal attribution from unknown account evidence. Its
existing quota/account hold diagnostics remain authoritative.

REMLANEACCOUNT-01: native mode no longer refuses the account-bound
`remediator-claude-corp` lane when HQ dispatch is reachable; the consume path
launches it through the same `hq dispatch --worker-class remediator-claude-corp`
path OS mode uses, so claim, heartbeat, completion and reaping follow the
ordinary `hq` bookkeeping. The handoff falls back to the closer's HQ session and
project when `HQ_PARENT_SESSION` / `HQ_PROJECT` are unset in the daemon
environment. The watcher's `ama.closure_blocker` line for
`remediation-job-missing` carries `remediationHold: { lane, reason, capSource,
holdUntil, modeRefusals? }` read from the latest held job's last
`remediator-fallback-resolution` retry entry; it adds no new stored field.


## Cancellation custody (PR #1926)

Accepted HQ dispatch descriptors already persist `hqParentSession`. Cancellation
uses that established caller when the monitor lacks `HQ_PARENT_SESSION`, without
changing HQ actor precedence or owner authorization. No identity credential is
stored or minted by this change.

On an unsuccessful lifecycle cancellation, `remediationWorker.cancellation`
retains the latest transport receipt and additive `cancellationHold` records
`{ action, reason, attemptedAt }`. Reasons are `hq-dispatch-cancel-failed` or
`worker-cancellation-failed`; `action` is the intended lifecycle stop code or
`manual-inspection-required`, and `attemptedAt` is UTC. Status stays
`in_progress`, worker state stays `spawned`, the same job path and round remain,
and no terminal failure/comment or successor is created. HQ's exit-zero pending
cancel intent and missing/malformed receipts are also unsuccessful termination evidence.
The hold writer locks and re-reads current status and worker identity: it preserves
newer observations and never recreates a moved terminal job or updates a changed owner. Later authoritative
terminal status/reply reconciliation settles normally; the last hold can remain
as diagnostic history in a terminal record. Older records without this optional
field need no migration. Original failed incident records are never rewritten.

HEAD history and exact produced-attestation reads are transient custody evidence,
not durable publication or completion proof. Remote-tracking reflogs cannot
supply own-work evidence. Missing/unreadable workspace/history and unavailable
HQ attestation reads retain the existing worker. Existing completion, rereview,
round budgets and merge predicates still apply independently.
