## Lease liveness and terminal closeout

The Hammer and closer source publisher checks remediation paths before either
the API or Git write. Both modes refuse outgoing [protected CI and hook
paths](configuration.md) outside the original PR scope. Observe mode publishes
and records other paths for review and retains unadmitted paths across rounds
and rebases. With enforcement enabled, the original reviewed PR diff, paths cited anywhere in
the authoritative final review and repository-paired artifacts establish the
allowed set. Obvious instructions to leave a path alone cancel its review
citation. For tests and fixtures outside that set, Hammer accepts a regular
file on the PR base named by a failed required CI check on the exact source
or candidate commit. Earlier remediation edits can influence check output.
Check output and failure annotations can name the path; whole Actions job logs
and local validation commands or receipts cannot. A classic-protection HTTP 403
falls back to available ruleset required contexts with a diagnostic. In enforced mode, other
evidence collection failures produce `remediation-scope-unproven` and the
retryable `publish-head-read-failed` outcome. Custody retains the candidate
without recording a durable refusal. The API
publisher rechecks scope before every mutation. The publication
comment records the admitted paths and their reasons. A
`remediation-scope-exceeded` refusal keeps the local candidate and lists the
refused paths as follow-ups in the no-merge outcome. Ordinary Hammer records
the existing world-fact outcome `validation-failed`, which carries no refunded
re-drive. Finding evidence comes from the authoritative review on the
applicable head. Dismissed reviews contribute no paths. If those changes belong in
the PR, the authenticated interactive rescue can authorize a native PR update
for that exact repository, PR, branch, and head. The native PR-update companion
prints the observation in observe mode and reports refused paths as `followUps`
in enforce mode.
Deploy this overlay's `bin/remediation-scope-check.mjs` before that publisher.
Hammer prefers the allowed paths and can make necessary repairs to other
ordinary paths. It lists each additional path and its reason under
**Follow-ups**. Workflow and CI gate changes require the operator.

A pre-existing required-check failure that requires a separate base-branch repair
belongs to the team that owns the failing code on the base branch. Hammer keeps
the PR open and names the check run, affected paths, and base-branch repair in
the no-merge status. The repository operator uses the existing closure-wait
handoff to route the repair to that team. Closure recovery rechecks the PR after
the base fix reaches the branch and exact-head checks pass.

A custody scope refusal with a durable refusal receipt stops automatic redrive.
The controller uses the registered world-fact outcome
`validation-failed`; the close result retains `remediation-scope-exceeded` and the
refused paths for the publication owner. If recording that receipt fails,
`source-publication-refused` remains retryable so custody can be settled safely.

Automatic review defers an exact head owned by a live closer publication or
merge lease, including rebased worker commits without closer trailers. Publication
intent and exact mutation results are serialized with reviewer ownership reads;
a concurrent publication probe defers until its result is available. These are
scheduling reasons, not review or merge authority. Explicit operator re-review
remains available; unrelated pushes receive normal review.

Merged lease release attempts publication retirement after settling the lease.
Retirement errors, including publication-lock contention, warn on stderr while
preserving the successful release JSON. Retained publication custody still
requires a live running controller and expires after six hours.

An exhausted closer that confirms an open PR without merging enrolls a durable
PR/head successor request carrying the predicate's refusing review. Orchestration
passes the canonical `settledReview` snapshot to closer dispatch; dispatch reads
its review body for successor custody without re-deriving review eligibility. The ordinary
pre-claim remediation cap uses the same request. The watcher admits at most one
existing final-fix-all work order for that head. A disabled or refused handoff
records `needs-closer` and alerts through closure-wait. Later closure passes
recheck admission on that head, including from legacy `ownerless-closer-no-merge`
receipts. If final fix-all has already spent its head-scoped round, only a strict
exact-head review with findings that selects hammer continues through ordinary
hammer admission and caps, including when failed CI is the repair reason. A durable `fallbackAt` marker transfers deadline ownership to hammer across retry gaps and cap escalation. Later passes on the same hammer route reuse the marker. Other routes retain `needs-closer` custody and the refusal page. Every
30 seconds the watcher scans a bounded batch of receipts independently of
closure selection. After 1800 seconds from the original `requestedAt`, it
retires a receipt when GitHub confirms a terminal PR or a moved head. For the
same open head, a live closer launch (including retries) suppresses the overdue
page while it owns the head. A live closer, pending lease or unreadable PR or
launch evidence backs off deadline probes for five minutes. Successful immediate or overdue delivery records
`escalatedAt` and ends deadline paging. Failed delivery remains retryable.
Enrolled, escalated and hammer-owned receipts get retirement-only probes at
most daily. The sweep prunes retired JSON and its lock after seven days and
reaps orphaned legacy lock files under flock.
Overdue pages share the immediate refusal latch. Poll updates to `updatedAt`
do not extend the deadline. See
[successor records](data-model/closer-successors.md) and
[publication ownership](data-model/hammer-publication-ownership.md).
Strict exact-head findings remain recognized after the automatic retry-cap stop
is selected, so an ended launch still reconciles and reaches the existing
deduplicated cap page instead of retaining a succeeded dispatch as an owner.
Exits before completing the close retain their existing bounded retry/refund
executor and cap alert; confirmed no-merge decisions and `no_work_done` take
the successor path after terminal cleanup and accounting.
If a successor receipt disappears before its locked read, requesting custody
recreates the pending receipt; settlement defers without dispatch or alert.

Every watcher pass observes merge-lane holders and a bounded batch of closer
leases through the existing fenced reclaimers; age-based pruning retains its
normal interval. Closer observation selects at most 250 directory entries and
reads at most 50 lease records per pass, resuming its own persisted lexical
cursor across ticks and restarts. Directory-name enumeration still visits the
directory; file reads, parsing and holder probes are bounded. Large histories
require multiple batches for full coverage.

Lease recovery uses host, PID and process start time for both closer and
merge-lane holders (LEASEORPHAN-01). A confirmed dead local closer submitter
requires the existing scan-before-exact-key lookup: adopt the matching admitted
launch or release proven absent submission under the owner fence. Merge-lane
inspection reports liveness without mutation; acquisition and reaper observation
reclaim dead local holders through the existing fenced stale-reclaim writer. Unknown local identity retains custody; age is a foreign-host fallback.
After confirmed merge, settle both leases and record the merge audit. Scratch
retirement and worker teardown can race delivery of the GitHub closing comment.
The launch's closing-comment command reads durable evidence outside scratch.
An ended controller's confirmed-merged lease closeout is local recovery,
without another PR-bound dispatch or operator decision.
Each new closer intent uses a distinct worker ID containing PR, head and a
random attempt suffix. Terminal launch/retry-chain evidence releases closure
ownership independently of retained-directory teardown. Cleanup retains its
existing authority; a retained directory cannot block the next closer or queued
re-review. Live, parked, unreadable and replacement launch ownership still holds.
If launch receipts are missing, custody probes the predecessor lease's stored
worker ID, including its attempt suffix. Live or unreadable evidence preserves
that lease unchanged so later ticks inspect the same slot.
An existing head-matched exact-head review request reaches ordinary review
admission ahead of a terminal closer retry; safety refusals and retry ceilings
retain precedence.
After deployment, verify watcher/follow-up PID start times and observe the next
natural terminal-failed closer getting a successor or queued re-review within
one pass, with no retry directory collision.
Ordinary terminal success retains the worker's successful audit reason; absent
a success audit, merged evidence records `terminal-merge-reconciliation`.
`confirmed-merged-closeout` is reserved for the parked-controller merge discovery.
## Remediation ownership

An ordinary remediation round that exits unpublished, stops without progress,
fails execution or times out retains an executor. When shared next-action
selection still names `remediate`, closure reconciliation requeues the ended
follow-up under its queue lock, once per head and spent round, with the existing
round ceiling and retry backoff. A missing initial job remains with the
reviewer-pass reaper so its persisted review-mode decision and PR-wide budget
are included at creation. Active queue ownership and closer leases prevent
duplicates; operator stops and safety refusals are not automatically retried.

Guarded publication auth, broker and stale-lease holds retain the exact failed
attempt for recovery by the publication owner. See the follow-up runbook for
source verification and the guarded recovery command. [Owner publication recovery](follow-up-runbook.md#alternate-owner-follow-up-git)

Watcher discovery performs queue recovery only: it does not fetch or push
retained workspaces under watcher credentials or await network publication.
The next bounded worker retains the unpublished-work evidence. Recovery invoked
with an explicit worker environment resolves an HQ checkout from the
launch owner's selected repository association, checks workspace uid ownership and,
for `committed-unpublished`, refreshes the retained workspace's
remote base ref with recursive submodule fetching disabled, verifies the retained
checkout, worker commit trailers and preservation of reviewed patches, then
attempts the existing guarded publisher with the exact old remote-head lease. Successful
publication must pass structural proof for the live PR head and its HQ
destination ref before recovery clears the
debt and uses the normal completion/re-review flow without another worker.
Final-round completion still requires its validated reply. A scope refusal
records the refused paths with the retained commit. The next bounded round
carries that evidence forward when budget remains.
The publisher fetches only the superproject base, without recursive submodule
fetches. A spent terminal execution attempt counts even when it never published: the
shared watcher decision, hammer wake and read-only rescue budget projection
then name the hammer for findings, including blocking findings. The hammer
must still remediate and prove every merge predicate. Operator-owned holds,
safety refusals and closure-handoff jobs keep their existing owners at the
round ceiling. Shadow evidence preserves the terminal failure code and
`needsOperator` flag so execution failures and deliberate holds remain distinct.
Only terminal jobs selected for the current PR head supply budget exhaustion;
an older head's terminal job cannot spend the current head's rounds.
The `ama-check` CLI uses the shared review-body classifiers for every
predicate evaluation. It loads the remediation ledger to recompute exhaustion
when the dispatch claims the review cycle is exhausted. If recomputation
fails, the final-hammer waiver is disabled.

## Overload rescue retry (OVERLOADDEFER-01b)

The watcher owns launch-less rescue overload debt on startup and a 30-second
timer, one bounded child at a time. Each tick asynchronously examines at most
100 directory entries, retaining its cursor across ticks so historical files
cannot block the claim loop and old debt is eventually visited. A full directory
rotation may take multiple ticks; receipt progress is bounded by that rotation
including queued due receipts, bounded rescue execution and applicable per-PR
backoff. Each due window drains before advancing the cursor. Live AMA `enabled`
and `autonomousMergeExecutionEnabled` switches are checked each tick; false or
unreadable configuration suppresses execution. Failed children and successful
no-op children receive process-local per-PR exponential backoff (30 seconds
through 30 minutes), in addition to durable receipt timing. Restart clears that
backoff, but retains disk debt. Receipts untouched for 24 hours are skipped,
including after restart; fresh writes restore eligibility. Removed or
no-longer-eligible receipts after successful rescue count as progress. New jobs
and incidents after the 30-minute exhaustion window regain bounded load backoff
within existing refund caps. SIGTERM/SIGINT immediately shuts down the
background queue and aborts the active rescue group alongside reviewer cleanup;
forced settling bounds inherited-pipe waits. Process exit synchronously sends
SIGKILL to the recorded active rescue group. A companion rejection of
`--retry-overload-only` logs once and suspends retries until watcher restart
after companion deployment. Broken directory cursors reopen on the next scan.
Retry-only rescue rechecks current PR head/review/holds/writers and reconciles
the original key before replay or release. Head/review changes retire stale
intent to normal selection. The AMA pass releases exhausted helper holds after
one structured PR/head alert; `lastOverloadDeferral` survives replacements for
audit; its `jobKey` and original `exhaustedAt` limit refund suppression to the
same job and a fixed 30-minute window. Repeated releases do not extend that
window. Within the same job and 30-minute incident window, later overloads
inherit the exhausted count and release immediately through the existing page
deduplication path. There is no additional overload delay in that window, so
sustained overload can consume the ordinary attempt budget within minutes and
reach an operator stop. On the first AMA pass after deployment, each already
exhausted PR/head can emit one SEV1 page; the legacy shared host-overload page
does not suppress these per-PR pages. Coordinate this possible burst with the
on-call operator before deployment. Ordinary budgets, leases and merge
predicates remain authoritative. Existing automated smoke steps are unchanged. SRE verifies loaded
revisions, watcher PID/start time and natural receipt progress after ordinary
deployment; see [the change note](../changes/OVERLOADDEFER-01b.md).

## Final findings remediation through the builder (LANEAUTO-01)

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

Final fix-all requires HQ dispatch even in native orchestration or local
health-router failover. The launcher checks the HQ owner and submits the PR,
branch and a stable work-order idempotency key through `hq dispatch`. A retry
after enqueue reuses that key; the dispatch receipt is persisted without
waiting for workspace provisioning. HQ owns creation of the workspace manifest,
launch identity and signer. Ordinary remediation retains local failover.
At reconciliation, the final-fix-all workspace must be the canonical HQ worker
slot with a manifest matching the recorded launch, worker class, owner, ticket,
repository, branch and branch-push completion shape. Missing or mismatched
custody refuses reconciliation; never copy or reconstruct a manifest to recover
an older local final-fix-all job. Existing owners require their normal recovery
path, rather than a competing launch.

A receipt deduplicates the source head even after terminal settlement or
archival. Final fix-all reconciliation binds the delivered Comment-only source
review to the canonical HQ worker slot and proves the exact destination head
using the launch's verified produced attestation and structural Git replay.
The follow-up launcher provides the deploy root to the canonical
`hq attest chain` reader. Its verifier defaults to the same private key file
as the HCP signer and honors explicit verifier configuration. The chain read
uses the service's configured ledger target. Final fix-all checks the returned
receipt's repository, PR, head, launch and worker class.
The reply records a fix for every advisory by title. A partial reply qualifies
only when a corroborated pipeline wait is all that remains. Disputes and
remaining findings keep their existing adjudication paths. A worker's
operator-only CI decline leaves the advisory unresolved and allows normal
fallback review admission. A transient produced-attestation read failure
retains the in-progress proof through its existing one-hour retry window.

The completed receipt hands the exact published head and original findings to
the closer and records the reviewed-to-resulting head edge in the completed
round. A recorded `publishedHeadSha` is a branch-movement observation.
Pending required CI retains its existing observer. The closer
validates actual dispositions, primary-change preservation, current source and
history, required CI, cost policy, live ownership and operator controls before
merge. An unknown or blocking source verdict, an unproven or moved head, or
missing finding coverage supplies no completed handoff. A newer delivered
review, a live reviewer and explicit operator review requests keep precedence.
Separate tenure and conflict-primary review requirements still apply.

The final-fix-all worker can authorize a review-cited primary-line reversal
under the same finding/region rules as the hammer. Its existing queue record
must bind `repo`, `prNumber`, `jobId`, `revisionRef` and
`closureHandoff: { reason: final-fix-all, headSha }` to that source review head.
The recorded `remediationWorker.launchRequestId` and `workerClass` must match
the verified **produced** attestation for that repository and PR at the exact
authorizing commit SHA. The source guard uses `hq attest chain` with the
deployed verifier. When `AGENT_OS_SESSION_LEDGER_POSTGRES_RUNTIME=on` or,
with that selector absent, `AGENT_OS_SESSION_LEDGER_BACKEND=postgres`, a nonblank
`AGENT_OS_SESSION_LEDGER_CANONICAL_DSN` routes the chain child to the canonical
ledger where HQ records the native produced receipt. The child drops
`AGENT_OS_SESSION_LEDGER_DSN_DIRECT`, `AGENT_OS_SESSION_LEDGER_VDB`,
`AGENT_OS_SESSION_LEDGER_VDB_DIRECT_DSN` and `AGENT_OS_SESSION_LEDGER_DB_PATH`
overrides; the parent environment is unchanged. The legacy runtime selector
takes precedence over `BACKEND`, matching HQ. SQLite, unspecified/config-only
backend selection and an absent canonical DSN retain HQ's runtime routing.
An empty or failed canonical read leaves the reversal unproven, without a
runtime fallback. Provenance refusal detail reports the identity reason,
whether the failure is transient, and `ledgerTarget=canonical-postgres` or
`ledgerTarget=runtime`, never the credential-bearing DSN. Temporary Postgres
connection failures use the existing bounded chain retry and still refuse
authorization if exhausted.
Names, emails, title prefixes, a later clean review, and an opener's attestation
provide no reversal authority. Terminal and archived job receipts retain this
historical proof without retaining live custody.
Individual missing, unreadable or malformed queue files supply no authority
and are skipped while the remaining receipts are read. Failure to enumerate
an existing queue directory still fails the history read.

When removing or replacing primary lines for a finding, the worker itself
generates `Reviewed-Head: <review commit SHA>` and
`Reversal-Authorized-By: <review node ID or URL> finding=N kind=blocking`
or `kind=non-blocking`, one trailer per covering finding. Explicit kind is
required for lane commits; non-blocking admission still requires strict mode.
The installed hook retains the remediation `Worker-Class` and `Worker-Job-Id`.
Keep those reversals in the final publication commit, folding later CI repair
into it and revalidating before guarded publication. After the bounded CI check,
including when checks are still pending, the worker runs
`hq branch-push complete --reason 'final-fix-all review-cited remediation'`
to record exact-commit produced evidence, confirms the attestation receipt,
and adds no further commits. Missing evidence remains an operational blocker.
If the attested head's only remaining wait is pending CI, the worker submits a
`partial` reply with `kind: "pending-ci"` and no re-review request. The watcher
rechecks CI for that head and the closer still requires green required checks.
These trailers are never operator-authored waivers.

Conflict trailer parsing: the shared trailer reader recognizes consecutive terminal Git
conflict footers left by repeated rebases. Each `# Conflicts:` or `; Conflicts:`
section requires at least one same-marker tab-indented path and allows
blank/comment-only lines. The reader stops at malformed sections or arbitrary
prose and applies the usual duplicate-identity rejection to recovered trailers.
Recovered provenance selects the actual first hammer parent in current history.
For untagged work, the reader requires the trusted launch in builder history.
When the launch SHA is absent after a rebase, the reader can map it through
the existing Hammer App pushed-head attestation. It requires a complete linear
replay onto a descendant base, with the same authors, messages and exact
per-commit file changes. Commits after the mapped launch must retain their
Hammer identity classification in both directions. Recovery supports one
rebase: the replay source history must still contain the original launch SHA.
An authenticated publication chain alone cannot recover a launch rewritten
through multiple rebases; that case remains unknown. A later replay source
also requires an authenticated publication chain from the original launch.
Missing or mismatched proof leaves primary-change history unknown.
The mapped launch identifies the
builder boundary. Preservation and reversal authorization still run separately.

Both closer eligibility and daemon merge consume this shared preservation
proof. Citation currency, ancestry, parent-state content, whole-region coverage
and immutable original-reversal proofs still apply after a rebase. Lane proofs
also recognize deleted/re-added base lines retained as identical final
patch context at the same base coordinates, under the same identity and
reviewed/parent patch requirements as hammer proofs. Changed or shifted context
does not establish preservation.
Lane history is collected afresh on each evaluation; ordinary hammer history keeps
its cache and durable verified-reversal behavior.
Recovered launch-rebase history also bypasses the completed-history cache so
publication comments are read live on each evaluation (at most ten pages).
Replay proof considers at most eight candidate publication edges and the first
32 commits. Exact per-commit comparisons walk tree inventories without blob
or patch reads. The production history reader memoizes immutable tree reads
within an evaluation; with an owned progress store, their checkpoints survive
fresh evaluations for the same head until swept. Tree comparison work still
repeats, and readers without a progress store can repeat API reads across
evaluations. There is no cross-evaluation proof-result or comment cache.

After both PRs land, SRE lets the submodule float through main-catchup and
restarts the registered watcher and follow-up services through the deployment
procedure. On natural traffic, retain receipts showing (1) a newly final-round
eligible head queued as `final-fix-all`, (2) no concurrent closer, (3) a pushed
head with its original findings and exact-head closeout ownership, and (4)
validated dispositions, preserved source intent and required checks at the merged
head, or a bounded refusal if a gate fails. Confirm that no automated full
review or second fix-all was launched for that publication. Compare merges per hour
and the closer `failed-without-merge` share with the pre-deployment window:
acceptance requires merges rising and the closer failure share falling.
No source fixture proves these production outcomes. No migration, new check,
label or live action is part of the worker change. Operator steps are declared
in `modules/worker-pool/post-merge-actions/LANEAUTO-01.yaml`.

## Terminal audit review currency (HAMLATEAUDIT-01)

Terminal launch and lease observations are retained in the
[append-only closer outcome journal](data-model/ama-closer-outcomes.md).
Its lease-terminal rows are the one closer-outcome authority (QWV-04).
`node bin/closer-outcome-status.mjs --since 30d` reports their counts and any
`reviewer_passes` closer rows that disagree; `--apply` re-projects those rows.
Consumers must join these observations by launch identity: successful process
exit alone never proves merge. Journal failures emit a local diagnostic and
leave existing closure and paging decisions unchanged.

A validated head alone does not prove that a later review was considered.
The hammer's initial predicate and final live gate compare each authoritative
family's latest applicable review head/body with the evidence at the authenticated
audit's publication time, using canonical ancestry/currency rules. The daemon
performs the same comparison before reusing terminal validation. For an exact
live terminal audit, the final Hammer gate and daemon read completed native
rounds from the review service root. Both can recover the reviewed head through
a completed native round followed by authenticated Hammer publication.
A changed review returns `review-changed-since-validation`.
If applicability cannot be established, the gate refuses merge.
An identical same-head repeat preserves proof. Pending, untrusted and
inapplicable-branch reviews retain existing selection rules.

The shared currency reader and Hammer's mixed range proof reject an observed
`behind` comparison as a branch reset. If the comparison is unavailable, the
completed-round and authenticated Hammer edges can still establish proof for
the exact live head. The range validator's pure Hammer comment chain also
establishes proof from exact endpoints and requires no reset comparison.

GraphQL (including paginated reviews), adapter and legacy REST rollups retain
each review's commit SHA as `commitId`. Missing SHAs, unreadable comparisons
without independent evidence, and failed applicability proofs return
`terminal-review-evidence-unavailable` at every terminal proof consumer.
Each proof evaluation caches ancestry and currency reads by commit pair;
the next live gate evaluation reads fresh evidence. The daemon requires this
HAM audit proof only for HAM-terminal-validated heads. The existing closer
own-commit certification lane keeps its independent authority and needs no
HAM audit timestamp.

The closer's finding classification uses the latest applicable routed-family
review, including a review on the exact validated head after dispatch. A fresh
audit must still pass existing finding coverage, provenance, lease and merge
predicates. No review requests or new merge authority are introduced. Source
publication does not establish deployment or repair already merged artwork.
See the [offline source RCA](https://github.com/laceyenterprises/adversarial-review/commit/bdfed15f4ea6cebea5151d41edfdc06b3a347abf).

<a id="standing-operator-reviews-and-the-merge-writer-lac-2305"></a>

### Standing operator reviews and the merge writer

On a HAM terminal merge, a non-dismissed formal `CHANGES_REQUESTED` review on any head
from a configured `roles.adversarial.operator_logins` human or a human with
live repository `admin` permission returns `operator-review-changes-requested`.
Private organization membership can make an admin appear as `CONTRIBUTOR`
in a review. The permission lookup uses the reviewing login and target
repository. The veto stands even if the hammer published its audit after the
review. GitHub dismissal clears that review. A strictly newer, distinct
approval from the same issuer on any head also clears it. Pushes and the hammer's
base-retry rebase preserve the veto. Comments and another issuer's approval leave
it standing. Historical approvals missing a commit or author cannot clear a veto;
authorless reviews off the current head are ignored because their deleted issuer
cannot be verified as a live operator. Missing identity on the exact head still
fails closed with `terminal-review-issuer-unverifiable` and `needsOperator:true`,
as does an authorless request without a commit or a repository-permission 404.
These permanent gaps retain operator custody without a five-minute recovery
loop; restore verifiable issuer evidence or dismiss the affected review.
Transient read failures retain `terminal-review-evidence-unavailable` and the
five-minute recovery delay. GraphQL review pages retain bot identity, so
unconfigured GitHub Apps skip human permission checks just as in REST.
Recognized adversarial reviewers still use their separate family and finding
rules. The daemon's automatic stale dismissal only clears superseded
adversarial reviews when reusing HAM terminal authority. The explicit
validated withdrawal path still uses its review and head proof.

The hammer refreshes review proof after acquiring the legacy lane writer and
before invoking GitHub merge. Both daemon HAM terminal reuse paths refresh the
same proof in their initial pre-lease snapshot, each live gate, and inside the
lane writer before each transport attempt. The in-lane proof has a load-aware
budget sized once from a 15-second nominal (about 84 seconds at a 5.6x load
multiplier) and bounded only by the remaining command budget, with no fixed cap;
expiry aborts the read and returns `legacy-writer-timeout` without transport.
HAMWRITERREFUND-01 records an exact-head and base writer intent under the
merge lease before calling the legacy lane. A proof timeout retains
`legacy-writer-timeout` and `write: not-invoked` in its diagnostics. It keeps
the launch and lease charges and returns to ordinary bounded admission when
the diagnostics rule out transport and no earlier click remains unresolved.
The intent records `phase: review-proof` as its starting checkpoint. A
completed result can distinguish lane admission, review proof, command
preparation and transport. Only the wrapper's private process evidence
establishes a completed no-spawn refusal. An intent's phase records where the
writer was entering when the audit was written. The process may have advanced
past that checkpoint before interruption. A matching launch/run
`merge-attempted` progress receipt corroborates a spawned `gh` process when the
final diagnostics are unavailable.
Unconfirmed transport retains `write: unknown` and the bounded, redacted
output. Fresh GitHub readback distinguishes a confirmed merge, a moved head,
an open or closed PR, and unavailable evidence. Open readback only describes
the observation at that time. With a fresh open readback, unchanged head and
live base, a green gate, and the same lease, a recognized transient transport
failure can retry within the same writer budget (at most three clicks). A
stale HTTP 401 allows one forced refresh before its next fenced click.
Missing or failed refresh before `gh` starts, or a stale rejection with no
refreshed call, returns to charged deferral. A rejection from a successfully
refreshed call can be definitive.
Each click records writer intent and rechecks review proof. A definitive
rejection with matching open readback records a refused merge-action receipt
when no earlier click remains unresolved.
A confirmed merge following an ambiguous write settles the PR without an
own-merge receipt unless a later, individually acknowledged click owns it.
An acknowledgement followed by exact-head `OPEN` can repeat only the readback
within a separate fixed 15-second readback window and the existing retry cap. A queue acknowledgement
records `acknowledgement: queued` and retains confirmation custody until
GitHub resolves the target. It grants no own-merge receipt.
If the gate already observed the validated head merged before any click,
unavailable confirmation keeps the accepted-confirmation deferral.

`merge-writer-deferred` releases the merge lease without a retry refund.
The watcher keeps that head parked while its writer drains. A known queue
acknowledgement uses `merge-queue-pending`, waits without paging or re-clicking,
and settles through the existing MERGED/CLOSED observation. An interrupted writer intent provides
the same fence. The daemon checks the local audit before starting a lease
attempt and checks again under the lease, with a fresh identity check before
the click when a hold is present. Both callers pace held GitHub identity
observations to five-minute intervals. A new hold, a new head, a clock reset
or process restart permits an immediate probe. A cached result can only
preserve the hold. Inspect the named audit, reconcile the PR on GitHub, and
investigate the named phase and its output. A provably changed head or live
base branch ref returns through ordinary closure admission. A verified branch
lookup can supply the live ref SHA when the Git ref endpoint fails. The PR
payload's base SHA can be historical. Unavailable readback retains
the hold. `merge-target-unparseable` is a registered closer fault.
When local writer diagnostics prove transport was never invoked, other
unclassified preflight refusals settle the intent as
`legacy-writer-preflight-refused` and keep their charge through bounded redrive.
Both writer deferrals enroll in the existing durable two-minute exponential
backoff, capped at thirty minutes, after an ended launch with a known retry
chain. They receive no deferral refund. Bare `owner-operation-in-flight`,
`lane-transfer-required` and `lane-reconciliation-required` use this charged
preflight route.
The recognized lane-busy deferral keeps its retry refund. An unreadable writer
identity parks and pages once per head under `merge-writer-audit-unreadable`.
Malformed audit JSON instead returns `park-audit-unreadable` with
`needsOperator: true`, whether or not terminal-remediation certification exists.
The corrupt evidence is retained; no replacement launch or merge is admitted.
A same-head GitHub MERGED or CLOSED observation now passes through the normal
final live probe and existing target finalizer instead of writer backoff. A
valid changed head returns `merge-writer-head-superseded` with
`candidateSuperseded: true` and `observedHeadSha`; admission waits for a fresh
snapshot. The old ambiguous writer evidence remains intact and grants no
own-merge credit. Unknown inputs retain their existing hold and page through the existing audit
recovery path. An unchanged open writer automatically becomes eligible for
reconciliation after a fixed 16-minute drain interval, longer than the legacy
lane's maximum 900-second request lifetime. Pre-lease observations grant only
progress toward lease acquisition. Under the live exact-head merge lease,
reconciliation bypasses the observation cache, reads GitHub again, verifies the
same head and live base ref/SHA, rechecks the lease generation and appends
`merge-writer-reconciled` using the audit's expected-last-attempt CAS. This
retains the original charge and grants neither merge success nor own-merge
credit. Changed, unreadable, malformed or concurrent evidence cannot authorize
that append. Queued acknowledgements never acquire drain-based re-click rights.

To manually settle an unchanged writer hold, closure recovery assigns an operator to
verify the earlier writer and its remote request have drained. A dead local
process and an `OPEN` PR leave the server-side outcome unknown. Keep the hold
when remote drain cannot be established. Once drain is established, acquire
the shared merge lease for the PR, head and
base using `bin/merge-lease.mjs acquire`. While holding it, re-read GitHub and
the audit. Proceed only if GitHub confirms an open PR at that same head with the
same base branch and current branch-ref SHA, and the latest writer attempt is
the hold the operator investigated. With `ATTEMPT` set to an operator-owned
scratch file, record the reconciliation through the existing audit command.

```bash
jq -n --arg head "$PR_HEAD" --arg base "$BASE_BRANCH" --arg sha "$BASE_SHA" \
  --argjson attempt "$HELD_ATTEMPT_NUMBER" \
  '{attemptPhase:"hammer-gh-pr-merge", reason:"merge-writer-reconciled", validatedHead:$head,
    reconcilesAttemptNumber:$attempt, mergeWriter:{baseRef:$base,baseSha:$sha,
      write:"unknown",readback:"open",readbackHead:$head,readExit:0}}' > "$ATTEMPT"
node bin/ama-audit.mjs append --hq-root "$HQ_ROOT" --repo "$REPO" --pr "$PR" \
  --head "$PR_HEAD" --outcome in_progress --attempt-json "$ATTEMPT"
```

Release the acquired lease by ID with `bin/merge-lease.mjs release`. The next
ordinary closure pass still requires all current merge predicates and lease
admission. This reconciliation attests to readback and drain. It carries no
retry refund or own-merge proof.
The closer reuses its initial rollup/proof for its first live gate, then
refreshes subsequent gates and transports. Initial read failures produce a typed
unavailable proof before the merge lease; closed/merged snapshots retain normal
daemon state handling without requiring review proof. Recoverable review-proof
holds carry an explicit five-minute backoff and suppress a replacement hammer. A changed
review or head, an unreadable review list, or an unknown issuer lookup
prevents invocation. A preflight refusal that proves the daemon never called
its merge transport drains the writer receipt normally. GitHub still enforces
the exact-head CAS. Its merge endpoint offers no CAS for a review list, so
the serialized local writer cannot fence a GitHub review submitted after the
last remote read. The shell passes `--pr` explicitly to `legacy-lane-write.mjs`;
URL punctuation is not merge identity. Legacy callers without `--pr` retain the
canonical URL fallback, with `merge-target-unparseable` for unreadable identity.

The hammer records review-change and operator-veto refusals as `deferred`, but
that audit value alone does not authorize a relaunch. The allowlist
`AMA_CLOSER_RETRYABLE_DEFERRAL_REASONS` and
`retryableAmaCloserDeferralOutcome` exclude `operator-review-changes-requested`,
`terminal-review-issuer-unverifiable` and `review-changed-since-validation`;
none gets an infrastructure refund or
a retryable lease outcome. Existing terminal-owner and attempt/lifetime caps
still apply. Recovery requires dismissal/same-issuer approval for a veto, or a
fresh authenticated validation that covers changed routed findings. Unavailable
review evidence retains its existing bounded read-recovery path.

The source regression holds the lane with another writer, adds an operator
review after the earlier green gate, releases the lane and verifies zero merge
invocations. Runtime acceptance requires the deployed reader to resolve the
issuer using the existing credential and a natural HAM close to record the
typed refusal for a standing review. The ordinary same-head retry can proceed
after explicit disposition and fresh green evidence. See the
[Standing operator review change note](https://github.com/laceyenterprises/adversarial-review/commit/85cab09c124333c0b0b5540ed1923a3e664b426d).

## Reading the PR blockers report

Run `npm run pr-blockers -- --repo example/project --repo example/other`
from the deployed review service. Add `--json` for the
[version 1 JSON contract](pr-blockers.schema.json), or `--root directory`
to read another deployment's review store and durable ownership records.
The report paginates open PRs, reviews and post-review commits. `--limit N`
caps inspected PRs across all repositories (default 25, range 1–100); omitted
PRs are reported as an incomplete result with exit status 1. Narrow repository
selection for follow-up reads. Before inspecting PRs, the report requires a
readable GitHub core rate budget with at least 1,000 requests remaining.
List, review, ancestry, comment and final-head reads share a 200-request cap
per invocation; exhausted evidence becomes unavailable, never eligible.
The normal per-PR cost is three logical calls (PR snapshot, one reviews page,
final head), plus list pages and the one rate preflight per invocation.
Stale reviews add ancestry comparisons and comment pages; large comparisons add
pages. DIRTY heads add two guard-file reads; failed checks can add one CI-job
read. Snapshot, guard and CI enrichment calls are outside the 200-request cap
but bounded by the PR limit. Transport retries may multiply physical requests.
These bounds reserve capacity for daemons; the report never waits for rate reset.
It makes no comments, label changes, merges or dispatches.

Each row shows merge state, age, review verdict and empty-blocking-section
classification, review coverage, failed external checks and pending count,
the shared next actor, lease age/deadline, diagnostic eligibility and next action.
The owner deadline comes only from an active lease or explicit launch/job
deadline; absent or terminal owners have an unknown owner deadline. The separate
`NEXT ACTOR DEADLINE` column shows the shared decision's observer, admission or
recovery deadline, which is also retained in JSON as `decision.deadline`.
`post-review` names authors and marks commits with authenticated closer
attestations separately from unattested commits. `rebased-since-review` means
the reviewed SHA is no longer an ancestor. Missing evidence is `unknown`.
An unconfirmed stored review never establishes exact-head eligibility.
Review selection uses the shared authoritative ancestry reader, skipping reviews
on discarded branches. Multiple authoritative families on the selected review
head yield unknown review authority and a row error: one family's later empty
verdict cannot erase another family's findings. A closer edge attests all commits
after its base through its head in the comparison order; an unknown base cannot
attest that interval.

Actions project the shared rescue/closure `nextAction(snapshot)` decision:
`merge-ready`, `rereview-exact-head`, `ci-fix`, `wait-closer`,
`closer-overdue`, and `rebase-generated-only`. Other policy results retain
their shared action and reason (for example `wait-for-CI`, `hammer`,
`remediate` or `operator-hold`). `superseded?` is a stale-review PR with the
existing duplicate-family hold; it requests inspection, not automatic closure.
The JSON includes the complete shared decision. Unknown ownership stays with
recovery. A terminal worker receipt alone does not establish a remote merge.
Live remediators and reviewers retain `remediate` and `review`; the closer wait
projections apply only to hammer custody. Remediation launch identity is read
from the job's `remediationWorker.launchRequestId` (also `launchRequestID` or
`lrq`) and resolved through the ledger. A dispatch ID alone is not launch
identity. Active jobs without one produce an explicit ownership-unknown error.

`eligible` is the report's diagnostic formula: OPEN, CLEAN, exact-head settled
review with a known empty blocking section and green external checks. It is
not merge authorization. Strict non-blocking remediation, holds, attestations,
protection, leases and other execution gates can still require action; read
the next-action reason as well. Empty checks fail closed. Required context and
latest-run rules come from the same CI summarizer as the closer.

For optional conflict detail, add
`--checkout example/project=directory` pointing to a checkout that already
contains the exact base and head objects. The report runs bounded `merge-tree`
with a disposable object store; it never fetches or changes the checkout.
Missing objects or unsupported Git yield `unavailable`. Generated flags use
the existing guard's declared generated paths, read at the PR's base SHA.
Mixed or unknown conflicts retain the shared hammer action.

Read failures produce per-row or per-repository errors and exit status 1 while
preserving available rows. PRs observed as terminal on the final live read are
omitted; moving or unverifiable heads lose CI eligibility and request a refresh.
Ownership reads deliberately fail closed for the entire PR if any matching
lease or dispatch receipt is malformed, unparseable or lacks a valid head SHA,
including historical `no-sha` receipts. Unlike the shared dispatch listing,
this diagnostic does not skip damaged records and imply absent custody.
It reports `closer leases unavailable` or `closer receipts unavailable`, keeps
ownership unknown and exits 1. Inspect the matching deployment files before
trusting ownership; the report never repairs them.

## Expired wakes and missing review provenance

Each initial hammer wake starts its own finite positive admission budget at
reservation time; an already-overdue ownership decision cannot expire a new
delivery immediately. The audit preserves the original decision deadline.
An expired hammer wake with complete evidence of no acting closer gets a fresh
attempt and admission window. Its audit links the expired predecessor through
`supersedes`; repeated calls dedupe the replacement until its deadline. Live,
parked and unreadable launch/retry evidence retains custody. At most three
successors are allowed for the same head and wake attempt. When the last
window expires, `wake-expiry-cap-reached` pages through the existing
deduplicated closure-wait path. Wakes only request
watcher attention; the closer's normal caps, leases and merge gates still apply.

`hammer_wake.outcome=requested` acknowledges watcher delivery, not an HQ
launch. Confirm custody from the subsequent closure result and launch receipt.
An expired discovery message saying “continuing the walk so the closer owns
it” likewise confirms continuation, not ownership. If no launch is established,
report ownership as unconfirmed and retain the later closure/refusal evidence;
do not infer a dispatch-side refusal from the wake alone.

Without a reviewed SHA, new AMA dispatch returns `ama-reviewed-head-unavailable`
when a current head is known, or `ama-head-unavailable` when neither is known.
Existing live, pending, parked and unreadable closer custody is reconciled first.
The refusal uses the existing durable closure-wait alert path, deduplicated per
PR/head and reason; delivery failures remain visible and retryable. Inspect the
live PR and review evidence through ordinary recovery tooling. A wake target is
only diagnostic identity: it never fills the live `prMetadata.headSha` field or
becomes a reviewed SHA in prompts, trailers, ama-check or daemon merge inputs.

## Live closer operator inspection (HAMWORKPROGRESS-02)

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

## Outcome progress receipts (HAMPROGRESS-01)

## Hammer terminal outcome evidence

Every hammer run has a terminal merge outcome in Agent OS worker-run metadata.
A merged outcome requires the hammer's own merge execution and a recent GitHub
read proving the exact head, merge commit SHA and mergedAt. Other exits carry a
closed reason and raw last phase; remediation pushes include the new head.
`ama_closer.hammer_ended_without_merge.phaseOutcome` always classifies the exit.
Unclassified exits are visible and alert through the existing ticket path.
Read the ledger with `hq merge-lane hammers --json --since 24h`; reporting performs
no GitHub reads. Outcomes are telemetry and grant no merge or retry authority.


The phase scripts and metered merge invocation emit fixed, version-1 receipts
through `bin/hammer-progress.mjs` into
`dispatch/<lrq>/hammer-progress/<run-id>/<milestone>.json` under the resolved HQ
root. `HQ_WORKER_RUN_ID` and the unambiguous launch identity bind the producer.
Receipts cover completed `verify-head`, Git-ancestry-checked `remediation-committed`,
`validation-passed`/`validation-failed`, changed-head publication, merge invocation
and final named terminal stop. `hammer-validate.mjs` observes the local commit
before validation: `HEAD` must differ from and descend from
`HAM_TARGET_REMEDIATION_SHA || HAM_REVIEWED_SHA`. A head advanced before dispatch
earns no commit receipt by itself. The helper records the completed command
result afterward (exit 0 for passed, 1–123 for failed). Exit
124 (timeout), cleanup uncertainty, signals and spawn failures remain unknown.
Validation receipts are advisory liveness signals, not proof of validation:
`-- true` validates nothing, and pytest usage errors or no tests collected
still yield a completed failure receipt. The general progress CLI refuses
validation receipt names to route callers through the bounded helper; it is
not an integrity boundary. Repetition preserves
the first receipt, and duplicate calls return that durable receipt.
The metered merge hook accepts `-R` / `--repo` before `pr merge`, including
attached option values. Receipt failures emit one warning and leave the phase's
core operation running. Reading scripts or making tool calls emits nothing.

The Agent OS supervisor ingests receipts into `hammerProgress` metadata and
owns enforcement: a nominal 3600-active-second outcome slice and nominal
60-active-second final exit grace, both sized by the shared load-aware helper.
Each timely first receipt kind, including verify-head, extends the deadline
by at most one slice from its timestamp. Repeated or late receipts earn nothing;
seven fixed receipt names bound renewal. The independent three-hour active wall
ceiling and 40-million-token ceiling retain precedence and are unchanged.
`worker_pool.hammer_limits` remains a shared overlay with existing positive
integer knobs; no new configuration is required. A final terminal stop expires
as `closer-terminal:<reason>`, preserving existing attempt and lifetime charges.
A later progress receipt supersedes legacy premature stops (HAMTERMSTOP-01).

HAMMERNOPROGRESS-01 also repairs fixed two-second process census deadlines:
both one-shot and persistent census reads size a kernel retry budget with
`loadAwareTimeoutMs(2000)`, plus one second of unscaled transport slack.
On merge-lease release, exit 75 from an unavailable group observation is
classified as `controller-observation-unavailable`, while an owner mismatch
retains `controller-owner-lost`. This distinction applies only to release:
acquisition still reports `merge-lease-admission-failed`, the pre-merge click
reports `launch-read-unconfirmed`, and the prompt's owner assertion exits 125.
Those callers still refuse on unavailable observation. No observation failure
grants merge authority, releases custody early or refunds an attempt.

Deploy the seven-kind supervisor consumer before or together with this
producer/schema expansion. An older ingester's tolerance for unknown receipt
names is unverified; do not rely on producer-first deployment. The initial
HAMPROGRESS-01 producer-before-activation sequence does not establish that
compatibility for this expansion.
After normal reload, observe natural runs read-only for receipts, named stops,
released custody and a fresh closer on the next normal AMA cycle, subject to
existing ceilings. Do not create a synthetic live closer for verification.
Existing exact-head, strict/check and lease fences remain unchanged.

## Controller dispatch-read activation (DOGREADSFLAG-02)

New closers require both the reviewed Agent OS adapter activation policy and
this controller revision. Before spawn, the adapter records and explicitly
passes `ADVERSARIAL_DISPATCH_READS_ENABLED="1"` for the hammer class family.
The controller reads the existing own-LRQ `env-contract.json`, validates its
launch identity and uses its activation value for launch reads. Contract lookup
uses `HAM_HQ_ROOT` when set, otherwise the standard `HQ_ROOT` /
`AGENT_OS_HQ_ROOT` / home-directory fallback. The exported
`controllerLaunchEnvironment()` defaults to `process.env`. A later worker
export cannot enable a missing/disabled record or disable an enabled one.
HAMMERLAUNCHREAD-01: the hammer resolves this once, before remediation, with
`hammer-controller.mjs resolve-environment` (run by the prompt's one-time
`hammer-bootstrap.sh` command). It keeps the confirmed activation in the private,
launch-bound receipt `<HAM_RUN_DIR>/launch-environment-<lrq>.json` (mode 0600,
written once). The closing `run` reuses that receipt and makes no new read, so
a transient lookup failure can no longer discard a finished remediation and
validation. A failed lookup is retried with spaced backoff
(`LAUNCH_READ_BACKOFF_MS`: 2, 5, 10, 20, then 30 seconds), each wait capped so
no read starts after `LAUNCH_UNREADABLE_GRACE_MS` (unchanged, 120 seconds);
each lookup keeps its own `launchReadTimeoutMs()` load-aware timeout.
Exhaustion at that early step records `launch-environment-read-unavailable` and
exits 75 before remediation, closure-controller spawn or merge-lease acquisition. A
closing `run` with no kept receipt (an older prompt, or the merge-agent path)
re-reads over the same window and records the distinct retryable
`launch-environment-read-unavailable-at-closure`, so a refusal after work can
be told apart from one before work. A kept receipt that is malformed or names
another launch refuses with the malformed or identity reason below; it is never
replaced by a fresh read. An identity-matching older dispatch record with
no `launchEnvironment` records `launch-environment-missing-legacy-dispatch`;
it also refuses execution with retryable exit 75 and requires the adapter
producer revision on the next launch. Neither case adopts a shell export.
Readable identity, legacy and malformed answers refuse at once and are never
retried. The retryable outcomes write no `terminal-stop` progress receipt, so the
supervisor's final-stop grace cannot convert their deferred audit into a
charged terminal stop.
CLOSERGATES-01 closure gates: the predicate inputs (PR snapshot, reviews,
branch protection, timeline and commit) are read by the deployed
`bin/hammer-predicate-inputs.mjs`, not by shell the hammer re-types. Every
closure-gate read (those inputs, `hammer-context.mjs`, and the Git credential
mint) shares `src/ama/closure-gate-read.mjs`: transient failures (timeout,
5xx, connection errors, rate limits, a credential mint that timed out or failed
to run) retry in place with `LAUNCH_READ_BACKOFF_MS` spacing inside a nominal
120-second closure budget, scaled once by `loadAwareTimeoutMs`. Structured
GitHub rate limits honor their recorded deadline or retry-after, otherwise
60 seconds; a wait that cannot fit returns an exhausted read without an early
retry. Rate-limit prose has no classification authority. Shared admission
confirms proposed holds above two minutes against `/rate_limit` with the
sending credential; contradictory live readings correct stored false zero.
Definitive answers (401/403, a moved head, malformed
output) refuse at once and write a final `terminal-stop` progress receipt.
A protection 404 "Branch not found" is
retried only while a branch read contradicts it; confirmed or persistent, it
refuses as `protection-branch-not-found`, never as "no protection". When a
gate exhausts after the run published its validation audit, the helper exits
75 and appends a closure-resume receipt (`reason:
closure-gate-read-unavailable`, `attemptPhase: hammer-closure-resume`) to the
head's AMA audit. The closer's next launch on that same head carries a
closure-only prompt block and `<run dir>/closure-resume.json`;
`hammer-validate.mjs` reuses the recorded evidence while the checkout is still
that head. Validation evidence compares SHA values without case sensitivity,
retains lowercase receipt heads and hashes the original audit body unchanged.
A moved head (including an Appendix D rebase) validates normally.
An API credential mint that times out or fails to run records the retryable
`credential-refresh-unavailable`. API preparation, forced renewal after a 401,
the Git credential helper and the refresh-only activation check allow the
launch refresh command 150 seconds before load scaling (up to 900 seconds
with the default sixfold ceiling). This preserves the owner's 120-second
broker retry window and 135-second HCP wait, including startup headroom.
An explicit caller deadline clips this wait without further scaling. The
owner retries the same entitled identity; no ambient identity is substituted.
Named authorization or identity refusals stop immediately, including when
an old entitled token is held. Free-text child diagnostics stay discarded.
After normal deployment, SRE observes the next two deploy-driven broker rolls
and retains watcher `terminalOutcome` evidence that no hammer ends with
`retryable-credential-refresh-unavailable`; source tests alone do not prove
this live receipt.
`hammer-terminal-audit.mjs --final
rebase-conflict` counts the reported head in `<run dir>/conflict-repairs.json`
before checking the budget. Until three distinct heads have conflicted, it
exits 65 without a terminal AMA audit or `terminal-stop` receipt; the run
repairs the conflict through Appendix D instead. Non-final conflict reports
only count the head and return successfully, without a terminal audit or
progress receipt. Repeated reports of the same head spend no additional
budget. A final report at three distinct heads records
`conflict-repair-exhausted` and its final progress receipt.
A present value without boolean `dispatchReadsEnabled` records
`controller-launch-environment-malformed` and hard-stops with exit 125.
A foreign launch identity retains
`controller-launch-environment-identity-unconfirmed` and exit 125.
The strict string check,
SDK/HCP reader and grants are unchanged.

The tracked watcher/follow-up service environment activates those services;
it does not deliver closer payload activation. Runtime-owner acceptance after
normal deployment must retain the new launch's recorded value, loaded adapter
and controller revisions and successful own-launch read. Offline synthetic
spawn evidence does not establish live recovery. Service rollback removes the
flag from both tracked service templates and redeploys; closer rollback reverts
the reviewed Agent OS adapter activation policy for new launches. Changing
service templates does not deactivate closer launch records. No live restart,
forced launch, ledger mutation or new smoke step is authorized by this change.

# RUNBOOK — AMA closure pipeline

## Merge off for one repository

`roles.adversarial.merge_authority.disabled_repositories` is a config-only list
of `owner/name` strings (default `[]`); names compare lowercased and duplicates
are rejected. For example, `example-org/example-repo` disables autonomous merge
for that repository while reviews and remediation rounds still run. Closure
planning writes a fail-closed `merge-disabled-for-repository` audit and skips
closer dispatch; the public closure result retains its R02 operator hold, so
watcher coexistence returns `await-operator` without automated recovery.
Daemon, fast-merge and finalization execution also refuse the merge. The
finalization executor checks before lane routing and before any injected
adjudicate surface, local fallback or default GitHub adapter can merge.
Plain, host-prefixed and GitHub HTTPS references accept a trailing `.git`.
Loader-normalized lists are immutable and reused by repository queries; raw
lists still receive validation. Fast-merge moves the row to its existing blocked
state so it cannot repeat the audit or consume later poll caps. The operator
merges these PRs by hand. Unlisted repositories keep their existing behavior.
This value works only after both the review watcher and the parent platform's
worker preflight reader recognize the key; verify the watcher reader by reading
back `getMergeAuthorityConfig().disabledRepositories`. The key has no environment
alias. Nothing changes until a repository is listed.

## Change notes

- **PRIMARYLANEPROV-01:** A closer can cite the authoritative review of a
  lane-update head. Finding coverage for a pure insertion runs from its first
  through its last nonblank line. The commit patch still proves what the
  closer removed. [Change note](changes/PRIMARYLANEPROV-01.md)

- **HAMEDITPLAN-04:** An otherwise admissible `author-lines` plan outside the
  cited finding's ranges receives exit 21 with those ranges and re-planning
  guidance. It never permits the uncovered edit; exit 1 remains terminal.
- **HAMEDITPLAN-03:** A cited non-blocking `in-place` plan is a correctable
  shape error (exit 21). Re-plan as `additive`; in-place permission is unchanged.

- **HAMEDITPLAN-02:** The edit-plan CLI fills omitted, non-string or empty
  `reviewedHead` from the run's pinned SHA. Explicit heads must match the cited
  review's `commit_id`, including citations from another reviewed head.
  `--help` and `-h` print accepted shapes and exit 0 without checking a plan.

- **HAMCONFLICTOWNER-01:** A current-head `conflict-primary-unproven` closer
  audit hands the PR to the existing builder-tag-routed remediation queue,
  before closer cap or retry selection. The job durably names its PR, head,
  `closureHandoff.reason` and `jobId`; pending work owns the next action.
  Its work order resolves the conflict preserving both sides, addresses open
  findings and pushes a head for normal full review. Repeated stops reuse the
  job across terminal settlement and archival. Unavailable provenance keeps
  the handoff pending for another watcher pass. `conflict-primary-timeout`
  retains its existing retry behavior; an unproven replay cannot publish.
  On public-hygiene repositories, the proof compares the reviewed messages
  and patches and checks both Git identities against the replaying bot.
  Unavailable identity configuration or proof stops as inconclusive
  `conflict-primary-failed`. A missing configured bot identity for the worker
  class stops as `public-identity-refused`.

- **HAMGITTOKEN-01:** Refresh-on-request Git authentication replaces the
  startup-token helper. A failed mint produces the existing retryable
  infrastructure abort with reason `git-credential-refresh-failed`.

### CLOSERLAUNCHENV-01 — retry launch-environment observations

The two explicit launch-environment read/legacy outcomes join
`HAMMER_RETRYABLE_READ_OUTCOMES`. Before controller startup they write a
launch-bound deferred audit; the existing VERIFYHEADTRANSIENT-01 reconciliation
retains the hammer retry owner and load-aware deadline and refunds series,
target and lifetime closer accounting. Malformed values and foreign identities
remain final. No state, cap, gate, lease or persisted field is added.
Malformed and foreign startup failures still emit a final `terminal-stop`
receipt; retryable startup failures emit only their deferred audit.

After merge, the deployment owner floats the submodule, deploys and bounces
the service. Retain natural-traffic evidence of zero identity-unconfirmed
stops caused by transient reads, or an explicit read-unavailable outcome
recorded as retryable with its owner/deadline and unchanged cap spend.
This change authorizes no live restart or synthetic dispatch.
The [operator handoff plan](../modules/worker-pool/post-merge-actions/closerlaunchenv-01-recovery-receipt.yaml)
records that requirement and executes no live action or probe.

### VERIFYHEADTRANSIENT-01 — retry infrastructure observations

An explicit infrastructure read failure in verify-head, publication or merge
records a retryable no-merge through the existing `deferred` audit outcome.
The allowlist is `HAMMER_RETRYABLE_READ_OUTCOMES` in
`src/ama/hammer-phase-outcome.mjs`; it includes base/PR reads, published-head
probes and timeouts, controller observation and CI evidence reads. Free text
never determines retryability.

The closer lease settles as `retryable-<phase outcome>` and the merge lease
releases with `--retryable-abort`. If controller observation prevents shell
release, the controller may perform the same generation-fenced release only
after process drain and a matching launch/head audit. Authoritative merged
state still takes precedence over an abort.

These observations reuse the existing uncharged lease-wait refund, including
series, target and lifetime accounting. A second abort on the unchanged head
remains eligible for the existing closer retry wake and its load-aware
admission deadline. The existing `ama_closer.hammer_ended_without_merge` event
includes `retryable: true`, the classified `phaseOutcome`, and the original
infrastructure reason in `lastPhase`. They must never become
`hammer-final-no-merge`, including when a no-merge comment is present.

Red required checks, findings, conflicts, another writer's head change,
controller cancellation and proven ownership loss retain their existing
adjudication and cap accounting. No persisted field or lifecycle state is added.
The build manager confirms the express float and watcher restart. The live
receipt is a retryable verify-head abort followed by a retry wake with owner
and deadline, then a merge without operator action; deployment alone is not
that receipt.
The [operator handoff plan](../modules/worker-pool/post-merge-actions/verifyheadtransient-01-recovery-receipt.yaml)
records this receipt requirement and executes no live action or probe.

### BASEFETCH-01 — verify-head base capture and diagnostics

Verify-head fetches only `refs/heads/$BASE_BRANCH`, with explicit destinations
for a unique temporary `refs/ham-basefetch/…` ref and the existing
`refs/remotes/origin/$BASE_BRANCH` freshness check. It resolves the temporary
ref as a commit, then deletes it on success or failure. Competing fetches can
replace `FETCH_HEAD`; no verify-head base consumer reads it anymore. Configured
wildcard refmaps, pruning and tag following are disabled for this read. The
ordinary exact-head synchronization still uses the existing bounded wrapper.

The shared load-aware helper and its ceiling still size every attempt. A failed
CPU sample already falls back to the `os.loadavg()` curve, with the existing
last-good sample policy; the warning alone does not imply a nominal deadline.
`fetch-base.stderr` now retains that warning, each chosen deadline and Git child
stderr on successful as well as failed attempts. Failed-fetch stderr was already
forwarded; successful stderr and load-helper warnings had been discarded.

Revalidation still fails closed, but its existing JSON reason is now
`validation-base-sha-invalid` for invalid validation evidence or
`validation-base-fetch-failed` for capture failure. If both fail, the fetch
reason takes precedence. A protection API 403 remains separate: branch metadata
can establish an unprotected base; protected/unreadable metadata retains the
existing strictness policy. The 403 alone does not enter the base-read or
revalidation decision, and configured required-check policy is unchanged.

Synthetic local Git fixtures reproduce the shared `FETCH_HEAD` race and verify
isolation, bounded stalled-fetch cleanup, load-average fallback, narrow fetches,
diagnostics and 403 separation. They do not establish which defect caused any
particular historical failure. After the build manager confirms the express
float and watcher restart, observe a day of natural closer runs: expect zero
`merge-lease-base-read-failed` outcomes, or preserved stderr identifying the
remaining cause. No new state, gate, lease or outcome classification is added.

## Host identity reads (HOSTIDCACHE-01)

RESCUEHOSTID-01: the watcher and the external rescue composition root share
`prepareDispatchReadContext`. An activated watcher calls it at startup; rescue
calls it before closer dispatch. The helper registers the existing
`adversarial-review` app using the SDK's existing bootstrap-credential resolution,
then enables both dispatch reads and worker observations only after registration
succeeds. Failed or timed-out registration preserves the caller's existing read
switches, including absent values. It adds no grants or app
identity. Synchronous observations, host services and launch lookups reuse the
session only for the matching connection, and never register synchronously.
Fixed bootstrap-failure details distinguish a missing/unreadable credential,
timeout, and other registration failure without returning SDK messages.

Deploy this helper before a rescue caller that requires it. After both consumer
and service revisions deploy, SRE retains the LRQ from an authorized closer
rescue apply as live acceptance. Synthetic endpoint fixtures prove the source
contract; existing lifecycle states and automated smoke promises are unchanged.

Every host-owner consumer shares `readHostIdentitySync`. A successful read is
trimmed before returning and caching for the process lifetime, scoped by HQ
root and transport endpoint. Explicit and environment HQ root paths are resolved
lexically to absolute paths for the cache key, so relative paths, trailing
slashes and dot segments share the same entry; symlinks are not resolved and
an unspecified root keeps its own scope. Failures are never cached.
An uncached read makes at most three attempts,
with 50/100 ms synchronous backoff, within the existing read budget and any
caller deadline. The nominal transport timeout remains eight seconds. An
own-launch token continues to select `readHcpDispatchLookupSync` first.

Failures expose only `timeout`, `spawn-failure`, `unavailable`, `denied` or
`malformed`. A definitive not-found reply is classified as `denied` (no owner
is authorized). The closer returns a retryable `host-identity-<class>` defer
for the three transient classes before dispatch bookkeeping. It preserves
the selected closure owner, lease, artifacts and anchored deadline for the
next poll; this is not a new lease state or a terminal refusal. Definitive
denial, not-found, malformed identity and current-user mismatch refuse.
No merge predicate or lease transition is relaxed.

Offline synthetic fixtures cover timeout-then-success, caching, failure
classes, retry/deadline bounds, owner mismatch and unchanged custody across
polls. After normal deployment, natural dispatch logs can establish runtime
recovery; source tests alone do not. No restart or forced dispatch is required.

## Hammer execution instructions (HAMPROMPT-01)

`templates/hammer-prompt.md` starts with an operating core: existence checks,
the phase exit-code table, a read-only lease-state query, stop conditions and
the act-or-stop rule. Run the dispatched phase scripts; do not inspect their
source to choose the next action. The renderer repeats the applicable prompt
appendix in phase stderr without changing exit status.
Dispatch renders the full dispute (B1), documentation-currency (B2),
base/provenance (B3), check-failure/dependency repair (B4) and identity-repair (E1) procedures into the private
`RUN_DIR/hammer-reference.md` with mode `0600`. The main prompt keeps their
mandatory rules and named consultation conditions within its existing 60 KiB
budget. Reference content retains every original rule with dispatch values
substituted; ordinary scratch cleanup owns its lifetime.

Every phase resolves and exports `HAM_NODE_BIN` before invoking helpers through
`bin/hammer-node-runtime.sh`. Persisted `inputs.sh` runs the same resolver every
time it is sourced, including after session continuation. A nonempty
`HAM_NODE_BIN` must name an absolute executable file; an invalid explicit value
stops with `node-runtime-unavailable`. When unset or empty, resolution uses the
launch pin `AGENT_OS_NODE_BIN`, then `command -v node`. An invalid launch pin or
missing executable produces the same named stop. Resolution failure unsets
`HAM_NODE_BIN` so the failure-audit wrapper reports its unavailable runtime
without attempting the rejected executable. Persisted `ham_gh`, `ham_git` and
`ham_pr` helpers use the resolved export directly. Keep sourcing the original
inputs in every shell; do not reconstruct lease ownership on resume.

The close controller's validator selects the target checkout's Node runtime. A
`runtime/node/manifest.json` exact version takes precedence over `.nvmrc` and
`package.json` `engines.node`. The validator checks `HAM_VALIDATION_NODE_BIN`,
`HAM_NODE_BIN`, its own Node executable and `AGENT_OS_NODE_BIN` in order. Each
candidate must be an absolute path named `node` and report a version that
matches the declaration. Bootstrap saves the launch's `HAM_VALIDATION_NODE_BIN`
in `inputs.sh` for resumed controller runs. The validator runs
with the review service's Node, which matches native dependencies such as
`fs-ext`. It sets `HAM_NODE_BIN` and puts a private scratch directory containing
only a `node` symlink first on PATH for the validation battery, including commands
launched by the mirror. Other tools keep their prior PATH order. Each battery
resolves the pin from the current checkout. The resolver consults
`runtime/node/manifest.json`, then a numeric `.nvmrc`, then `package.json`
`engines.node`; a well-formed manifest without an exact semver version falls
through to `.nvmrc` and engines, and an unsupported `.nvmrc` falls through to
`engines.node`.
Strict repositories are the explicit `owner/agent-os` and
`owner/adversarial-review` names formed from CFG `github.org`, compared without
case sensitivity. Forks under other owners are unrelated. Controller validation
requires a valid `HAM_REPO` owner/name; a missing identity or unreadable strict
configuration is an infrastructure stop. Standalone unrelated invocations retain
the service-runtime default. Standalone non-canonical `--pytest` does not resolve Node pins.
Unrelated repositories also fall back to the service runtime with a diagnostic
when a declaration is malformed, unreadable, or has no installed match.
The strict repositories stop with counted `node-pin-undeclared` when a
declaration is missing, unsupported or malformed. Runtime probes use a load-aware
two-second nominal deadline.

A missing installed runtime (`node-pin-unavailable`) on a canonical run may use
the existing UNKNOWN-to-CI handoff when the checkout is clean at the exact
committed validation head and required contexts are declared. The battery is
skipped and its receipt records an inconclusive result; no local pass is claimed.
Controller runs retain source/evidence and require the ordinary whole-round drain
before reusing the UNKNOWN receipt. The exact-head required GitHub contexts must
all be green before merge. Dirty, mismatched-head or undeclared-context runs keep
the retryable infrastructure stop. Missing declarations never defer to CI.

For an `agent-os` manifest bump, operators can pre-install the target version
using the trusted installation procedure and expose its absolute executable via
`HAM_VALIDATION_NODE_BIN` at launch to run local validation. A qualifying
UNKNOWN-to-CI handoff can proceed without pre-installation.

Hard Node-pin stops use dedicated validator statuses 80 (unavailable) and 81
(undeclared). The controller decodes these without needing a writable receipt,
normalizes the close status to 78, and requires the corresponding terminal audit.
If a battery itself exits 80 or 81, the validator exits 1 and records the
battery's raw status in its check evidence.
If that audit fails, the controller releases its lease and exits with the audit's
status as `procedure-step-failed`. A diagnostic phase-write failure during target
Node PATH setup preserves the classified 78 `validation-environment-failed` exit
and validation receipt.

Mandatory helper calls use `bin/hammer-helper-step.mjs MODE STEP NOMINAL CEILING
COMMAND [ARG...]`. It sizes each attempt through `bin/load-aware-timeout.mjs`
with an explicit ceiling, retaining the nominal budget if sizing is unavailable.
The executable runner starts through its own Node shebang; `HAM_NODE_BIN` remains
the wrapped command's runtime. This keeps the runner separate from command
adapters and preserves their argument and exit-status contracts. Its CLI
recognizes symlinked deployments by comparing real paths. Persisted inputs
source `bin/hammer-shell-helpers.sh` for the shared shell functions, including
the bounded fetch helpers (`ham_bounded_git_sync`) every hammer shell uses
(HAMCONFLICTSYNC-01). `test/hamconflictsync-01.test.mjs` checks that every
`ham_*` helper a closer-run prompt block or a sourced phase calls is defined at
that point, and that each phase's refusal-gate handoff markers are set by its caller.
Full dispatches require the runner to exist. The standalone
base-head and rebase-proof fragments retain a nominal alarm for older partial
deployments; that compatibility path cannot bypass the full-dispatch preflight.
Base-head, context, full-review, primary-change, range and rebase/conflict proof
reads use 90 seconds nominal and a 540-second ceiling. A timed-out read gets
one retry; permanent failures and semantic stop codes return immediately.
For the `checkout` step only, a plain `git checkout BRANCH` collision gets one
recovery attempt. The runner parses the canonical holder path, verifies the
same shared Git repository and expected branch, then calls
`hq worker release-branch --root HQ_ROOT --holder PATH --branch BRANCH`.
The holder and closer directory basenames may differ; Git's common directory
proves repository identity. Symlinked HQ roots, workers directories and holder
paths remain refused. The triggering checkout error precedes recovery
diagnostics, and a failed path preflight explicitly reports retained custody.
Holder-side Git probes run as the worktree owner's OS user, using
`sudo -A -H -u OWNER` for cross-user holders and an explicit per-path
`safe.directory`. Missing owner identity or sudo access retains custody.
Probe and release deadlines scale through `loadAwareTimeoutMs` from nominal
15-second and 120-second bounds. Recovery logs these separate per-command
budgets and its elapsed wall time; they are additional to each checkout
attempt's helper command budget. Repository mismatch, branch mismatch and
unproven detach each log an explicit retained-holder reason. The helper's
terminal failure reason remains `checkout-failed` for compatibility; use
the retained-holder diagnostic to classify recovery refusals.
Agent OS owns the terminal/lease/process/cleanliness proofs, salvage refs and
fenced detach. A successful release permits exactly one checkout retry; live,
dirty, uncertain or unavailable release evidence stops with the holder named.
This path never tears down a worker or deletes its branch or directory.
Other mutations retain their single-attempt contract. Deploy the companion
Agent OS command before relying on recovery; an unavailable command retains custody.

The canonical full-review command is
`ham_read review-read "$HAM_NODE_BIN" "$HAM_ROOT_DIR/bin/hammer-pr-read.mjs" "$HAM_REPO" "$HAM_PR_NUMBER" --full-review`.
It displays and atomically writes all paginated review bodies and commit
associations to `$HAM_RUN_DIR/reviews-full.json`, including complete findings.
Use it before acting on the final review and to expand truncated context;
review-head matching and merge eligibility remain unchanged.
Read-only shell syntax failures (including Bash eval status 1 or 2 with a
syntax diagnostic), missing executables and command-not-found status 127 use
`hammer-command-error`: retry once, then return 75 and record an existing
retryable deferral. Correct the local command before another attempt.
The controller also syntax-checks a closure script before executing it, so a
parser error before `ham_read` is reached has the same retryable reason.
Helper attempts retain child stderr and spawn errors (including the missing
executable name). Controller preflight logs Bash's parser diagnostic alongside
the retryable reason, preserving its line number and unexpected token.
Real read refusals retain their named terminal semantics.
Child exit statuses, including 142 and signal-derived statuses, are preserved;
only a timeout imposed by the runner returns 124; local read command errors
use the retryable status 75 described above.
The runner waits for child exit, allowing five seconds for TERM cleanup before
KILL, and keeps children in the controller's process group. Failed read output
cannot mix with a successful retry. Child early-failure audits are provisional
until the caller selects the outcome. Plain `read` and `mutation` modes return
the child's status and diagnostics without writing an early-exit audit or phase
receipt. Use `read:report` or `mutation:report` only when failure ends the run
and the caller delegates terminal reporting (base-head capture, prompt
`ham_read`, finding disputes). Even these modes leave semantic exits 20 and 21
to their caller: context's infrastructure stop already records its own
exact-head attempt, and a repairable conflict is not a terminal failure.
For new HAM launches, AMA renders `hammer-bootstrap.sh` beside the private
phase scripts. Run it alone in the foreground. It closes stdin, checks the
phase files, resolves Node, validates and pins the starting head, resolves the
launch environment and captures the initial context with existing helper
budgets. It publishes `context.json` and then `inputs.sh` after successful
reads. An empty successful context read records the registered closer stop
`context-failed`.

Bootstrap holds a kernel file lock shared with its foreground helpers. A
second invocation exits 73 while any holder remains or when an inaccessible
lock or legacy `.bootstrap` directory leaves ownership unknown. Preserve
that attempt.
Exit 75 continues to signal a retryable helper read failure. If the shell
dies, scratch becomes available once the last lock holder exits. An
interrupted attempt keeps its validated starting-head pin.

On first initialization, use `context.json` as the initial snapshot. When
bootstrap reports `already initialized`, source `inputs.sh` and use
`ham_read context` for the current PR context before acting. Refresh after
each push as well. Those reads leave the original snapshot and pin intact.

Wait for the bootstrap command's actual exit before starting another phase.
If the tool result remains unconfirmed after the current step's existing
retries and cleanup window, report the session and stop the turn. A ready file, an
independent command result or a queued checkpoint cannot acknowledge its
exit. Bootstrap exits without changing branch, lease or retry accounting.
For an unconfirmed exit, the native supervisor must establish executable
custody has drained before a cancellation or replacement transfers source
ownership. An active child or uncertain process evidence requires retaining
custody. See [the custody change note](https://github.com/laceyenterprises/adversarial-review/commit/a35b52e431bf077a5c47cba2376c6fe9511388d7) for the incident evidence and
runtime acceptance cases.

Publication and provenance writes use `mutation` mode, which never retries:
API publication and submodule synchronization use 120/720 seconds, pushed attestation and finding disputes
90/540, and merge-action receipt capture 60/360. Existing lease, live-head,
idempotency, publication recovery and receipt rules still govern these writes.
Timeout reason codes include step, effective seconds, applied load multiplier
in thousandths and attempt count, for example
`base-head-timeout:budget-540s:load-6000-milli:attempts-2`.
The multiplier is the applied budget divided by nominal, after rounding and
the ceiling. This records granted patience rather than an uncapped load curve.
The 15-second token/head guards and 20-second local merge-signal capture
remain fixed. Submodule updates can fetch missing objects; their existing
cleanup and retry owners remain in place, with no new mutation replay.
In particular, merge-action receipt failure remains warning-only with coverage
pending; submodule retries or tolerated sync failures cannot write stale
terminal attempts. Phase-owned reads, API publication fallback and pushed
attestation keep their caller's final reason rather than a runner early exit.
Existing published-head
polls and CI gate reads retain their enclosing deadlines and retry rules;
git fetch retains its load-aware bounded synchronization and lock cleanup.

These are per-attempt allowances, not extensions of the enclosing run.
At the ceiling, a two-attempt read allows about 1,100 seconds (18m20s),
including two five-second sizing calls and two five-second TERM graces.
The default three-attempt conflict submodule loop allows about 2,196 seconds
(36m36s), including sizing, cleanup and its 2s/4s backoffs. Conflict repair
and commit preparation run outside the merge lease. All controller-owned
commands remain subject to `runHammerController`'s absolute 7,200-second
ceiling; stacked helpers may exhaust that ceiling and be canceled before
using their full allowance. Load scaling never renews that outer deadline.

The per-base merge lease independently records a load-scaled 900-second
nominal deadline (5,400 seconds at the default sixfold maximum). It may have
been acquired under lighter load than a later helper: there is no promise
that all helper allowances fit its remaining age. A live same-host holder
is retained past that deadline by `reclaimIfStale`; foreign-host expiry and
holder identity checks remain authoritative. Helpers neither renew a lease
nor confer merge authority. The existing controller cleanup and exact live
lease/head/predicate checks still govern cancellation and the merge click.

For current PR/head lease observation, run
`node bin/hammer-lease-state.mjs --repo OWNER/REPO --base BASE --pr N --head SHA`
from the deployed checkout (or pass its `--root-dir`). It reports `held` for
any unreleased holder belonging to this PR, including across rebase head changes.
Otherwise it reports `released` when retained release history names this PR/head,
or `none`. Head hashes are matched without regard to hex letter case.
The CLI also supports direct execution as `./bin/hammer-lease-state.mjs`.
Expiry does not establish release. Read/validation failures print
`lease-state-unavailable` and exit nonzero without a state. This command never
acquires, releases or reclaims a lease and grants no merge authority.

Exit 21 from verify-head or merge enters Appendix D: observe the lease state
(the close command has already released its own lease), then run the shipped
`bin/hammer-conflict-repair.sh <run-dir>/inputs.sh` (HAMCONFLICTSYNC-01). It
sources `inputs.sh` itself, fetches through `ham_bounded_git_sync`, detaches at
the exact fetched head and rebases it onto the live base, retaining the original
authors and messages. On public repositories the configured Hammer bot is the
committer and guarded publication still requires configured bot attribution on
every outgoing commit. It never checks out the PR branch by name
(HAMCONFLICTCUSTODY-01): a builder's linked worktree sharing the git directory
may still hold that branch, and the repair does not need its checkout slot. It
refuses (`conflict-source-not-fetched-head`) when the worktree's HEAD has
commits the PR head lacks, rather than orphaning them. On success it writes
`<run-dir>/conflict-repair-publish.env` (`source`, `head`, `branch`). While the
local HEAD is that repaired head, publication pushes `HEAD:refs/heads/<branch>`
with `--force-with-lease=refs/heads/<branch>:<source>`. A branch updated after
the repair captured its source therefore refuses the push and is never
overwritten. A failure before Git creates a rebase directory exits 1
`conflict-rebase-failed`; correct the reported precondition and rerun without
`--continue`. When Git leaves a rebase in progress it exits 22
`conflict-markers-pending`. The closer resolves and stages hand-written
sources, then reruns with `--continue`. The caller verifies the worktree's
repository against the PR and uses the installed GENCONFLICT ownership
classifier. For an applicable registry, the shared resolver regenerates
registered outputs from merged inputs with trusted-code checks. A readable
foreign registry supplies no generators, even when a path name matches.
The shared marker-checked Git continuation uses the staged source resolutions
and returns exit 22 if a source conflict remains or a later commit stops on
one. Alias-catalog failures during identity comparison or registry ownership
classification also return exit 22: repair the catalog and rerun `--continue`;
staged work stays in place. Missing or unreadable registry ownership otherwise
refuses continuation and leaves the staged work in place.
The continuation interpreter is selected from `HQ_PYTHON3`, then `AGENT_OS_PY`,
then `$AGENT_OS_DEPLOY_CHECKOUT/runtime/python/bin/python3`; there is no bare
PATH Python fallback. The helper refuses Python below 3.11 before importing
policy. Both this helper and the reviewed-rebase verifier read policy from the
owner's installed source at `AGENT_OS_DEPLOY_CHECKOUT`. `HAM_HQ_ROOT` holds
dispatch state. Standalone helpers also accept `--trusted-root` as an explicit
installation path. When neither source root is supplied, the helpers look for
their own ancestor installation. An explicit relative, unavailable or
in-worktree root refuses policy loading without falling back.
A completed replay runs the reviewed-head preservation proof and submodule sync.

The continuation currently adapts private installed GENCONFLICT functions.
Its offline fixture models caller control flow and the version-1 registry entry
shape, not the complete generator/custody implementation. An optional local
compatibility probe checks the installed call signatures without changing CI:
`HAM_CONFLICT_POLICY_CONTRACT_ROOT=<installed-agent-os> HQ_PYTHON3=<python-3.11+> node --test test/hamconflictsync-01.test.mjs`.
Without that explicit root the host probe is skipped and tests remain offline.
A public staged-rebase entry point remains a companion Agent OS follow-up.
Exit 76 is the retryable `git-credential-refresh-failed`. The closer then reruns
the close command, which validates the completed rebase outside the merge
lease before publishing and re-entering verify-head. A genuine local failure
blocks publication. A timeout, load-related stop or denied process inspection
permits the source-fenced push after confirmed cleanup. Declared required CI
then decides on the published head. Without a usable declaration, the
controller records a durable watcher re-drive on that head and ends deferred.
For a hand-written JSON map,
take the union only after proving both sides only added keys; keep distinct-key
values and ordering, validate JSON/unique keys, and never overwrite conflicting
same-key values. Rebuild the audit and exact-head predicate before merge.

Only `HAM_COMMIT_PUBLICATION_ONLY=1` selects commit-only publication and its
verify-head next action. Other values, including `true` and `yes`, retain the
ordinary audit-publication path without shell integer-comparison diagnostics.

If the closer announces the same next action twice without executing it, it
must execute it or stop with a named terminal audit reason. The detailed safety
rules remain in the prompt appendices; exact-head checks, lease ownership,
strict-mode policy, preservation and provenance are unchanged. No lifecycle
state, merge eligibility rule or runtime timeout changes here.

## Exhausted cycles and new builder heads (EXHAUSTEDHEADOWNER-01)

A rescue or existing-PR coding update can reserve an audited in-place repair
epoch when review or closure is exhausted. The worker repairs the PR's own
branch and publishes a changed builder head. The existing request/claim CAS
admits exactly one verdict for that epoch/head, recording
`system-repair-epoch:<id>:<head>`. Admission refreshes closure counters for the
new episode, retaining prior counters and confirmed charge history. The final
review either reaches ordinary clean daemon merge or hands all findings to
the final-fix-all remediator or closer with the refreshed head budget. No finding or merge predicate is waived. Two repair
epochs bound automatic repair; the existing wait store pages the operator once
with the full history. Canonical next-action and health projections retain the
reservation as remediation custody during provisioning and publication. A
pending reservation takes precedence over a prior epoch that reviewed the same
base head, so the watcher cannot admit competing review work on that head.
Watcher custody, verdict admission revision references and rescue head matching
compare hexadecimal commit SHAs case-insensitively, preserving stored spelling.
A live or uncertain submission retains custody. Before admission the watcher
observes pending repair ownership at most once per 30 seconds. A moved head
requires an exact-head verified produced attestation from the reservation launch
or its retry before it can consume the reservation. Complete terminal
launch/retry evidence at the base head retires the reservation under the ledger
flock. At a moved head, that same terminal evidence plus a successful attestation
read showing no produced publication or a foreign publisher retires with
`terminalReason: foreign-head-after-terminal`. This releases custody for the
ordinary review/ownerless path without binding or resetting repair counters.
Unreadable or invalid attestations retain custody. Verified `publicationHead`
and `publicationLaunch` persist under the flock so a missed admission tick
does not lose publication proof. The attestation reader uses the configured HQ
root (the standard `HQ_ROOT` / `AGENT_OS_HQ_ROOT` resolver) and an eight-second
subprocess budget. Point-in-time absence retains custody because the submitter may still
enqueue. A reservation with a canonical project supplied at creation uses the
existing project/repository paired grant for its exact-key read. Older
reservations keep their unscoped lookup, except legacy CWP conflict reservations.
Those use the exact owner key and repository under the producer's
`cwp-repository-dispatch-read` grant. That producer owns the native
submission-lock check. AR validates the grant and exact selector without a
separate lock attestation and checks local closer custody under the intent lock.
An explicit selector refusal or unproven absence scope permits one key-only
fallback to prove positive ownership, never absence. Transport failures retain
custody without a key-only fallback. At ten minutes the watcher
can record positive absence if the canonical read proves zero matching launches
and the local closer intent is clear. A second positive observation reaches `absent-unfenced`
and pages the operator. A grant-filtered empty result leaves ownership unproven.
For an unscoped CWP conflict reservation, a later unknown observation clears
the absence count and returns the owner state to `unknown`. Intent try-lock
contention alone defers the observation without writing the ledger, preserving
the existing state, absence count and observation time for the next pass.
Local lock or strict record-read failures log `repair.cwp_absence_check_failed`
with the reservation, error class, code and message at the existing thirty-second
observation cadence. These failures retain custody. The exclusive intent
lock still covers the complete directory scan; a concurrent closer writer can
receive `EBUSY` after its bounded acquisition retries.

When compatible launch and retry evidence resolves an owner to `live` or
`terminal` and its own launch record names a valid project, the reconciler
records `dispatchProjectRef` once with `dispatchProjectDerivedAt`. Subsequent
exact-key reads use that project and the ledger repository. An omitted or
malformed project field prevents derivation but does not by itself prevent
compatible launch evidence from establishing ownership. A stored scope is
never overwritten; a contradicting owner record leaves ownership unproven.

If an unbound reservation without verified publication
still has `ownerState: unknown` when observed at least ten minutes after
reservation, `repair-owner-unproven` names the operator in next-action and TTM
and pages once per reservation. The page names the blocked head and
reservation, and the operator action (REPAIROWNERSCOPE-02). With a recorded
scope, the action is to grant the review app a dispatch read for that project
and the PR's repository (`operator-action:grant-owner-dispatch-read`). Without
one, the operator finds the owner launch by its idempotency key and grants that
launch's pair (`operator-action:establish-owner-dispatch-scope`), or retires a
fenced legacy or CWP reservation as below. The dispatch owner must establish the original launch and
complete retry chain, or independently establish canonical absence and fence
the original submitter through the authorized recovery path. The operator can
separately
retire an already fenced [legacy reservation](#retire-one-fenced-legacy-repair-reservation)
or [CWP conflict reservation](#retire-one-fenced-cwp-conflict-reservation).
Existing publication proof and custody rules continue to govern admission. Retirement
removes repair ownership from next-action and TTM projections, allowing the existing
ownerless clock and SEV1 page. Corrupt ledgers and busy refund writers defer only
the affected PR. No replacement PR
is opened. After both dispatch and review-service versions load, the runtime
owner must retain an original-branch merge receipt and a 24-hour observation
without replacement PRs used to escape budgets.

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
concurrent changes. Operator supersession additionally tolerates a monotonically
growing `absentObservations` count while the owner remains `absent-unfenced`;
a decreased or cleared count still refuses it. Watcher observation updates
retain their full snapshot CAS so a late observation cannot overwrite a newer one.

### Operator PR update after the automatic remediation budget is spent

When rescue shows `operator-hold (repair-absent-unfenced)` on a PR with
exhausted remediation rounds, the operator can run the ordinary interactive
`hq dispatch --pr PR --repo REPO`. The review service rechecks canonical owner
absence and competing custody, preflights the successor's dispatch scope, then
atomically supersedes the pending reservation. The ledger records the old
epoch's terminal timestamp and successor dispatch key while retaining charges,
refunds and cap history. A live owner, unreadable ownership evidence or
available remediation rounds keeps ordinary admission in force.

Unscoped CWP conflict reservations return `repair-cwp-enqueue-fence-required`
and retain custody. Use the committed owner/epoch enqueue-fence and retirement
procedure below, including `--ledger-absence` when original boot evidence is
unavailable. A canonical absence read cannot stop an already delayed CWP
submitter; operator supersession does not waive those fences.

Ordinary admission remains capped at two counted entries. A terminal repair
with explicit canonical proof of no lease, worker run or epoch publication
is voided and remains visible in the audit history. A same-key dispatch on
that base head can reserve a new epoch after the usual scoped preflight.
Unknown start evidence keeps the terminal epoch charged. Operator replacements may
append beyond that cap, but each such admission observes the existing
`repair-epoch-cap` SEV1 page with the full ledger history. Its per-PR latch
deduplicates successful delivery across heads and replacement chains. A failed
delivery is retried on replay of the replacement reservation.

The local helper currently receives operator intent through
`HQ_REPAIR_REQUEST_KIND=operator-pr-update`. This is a trusted-caller hint,
not authenticated request provenance. The Agent OS companion must set it only
for the current interactive operator dispatch and strip it from worker and
automatic child environments. This repository cannot enforce the producer's
environment isolation. Request-bound provenance tied to the dispatch owner key
remains an Agent OS follow-up; deployments must not treat the ambient variable
alone as proof of an operator action.

The successor publishes with an explicit force-with-lease against the exact
head it reserved. If a delayed owner moves the branch first, the successor's
push fails and the operator must reassess the live head. Changed heads still
require the normal review-currency and ownership evidence.

<a id="retire-one-fenced-cwp-conflict-reservation-lac-2303"></a>

### Retire one fenced CWP conflict reservation

Deploy the compatible HQ fence producer before or with the AR consumer for **all** retirement
variants: legacy in-place repair, moved-head CWP and unchanged-head CWP.
All receipt reads require the session-ledger `_check_scope` implementation
that accepts `readonly_connection=True` and verifies the already read-only
transaction. An older HQ can fail any variant with
`canonical-committed-repair-fence-or-current-evidence-unavailable`; the
same-head-specific build-marker refusal does not diagnose that dependency.
Upgrade HQ and re-inspect rather than weakening read-only verification.

The HQ owner runs this command outside a worker launch from the deployed
Agent OS checkout. First follow the
[CWP producer inspection and apply procedure](https://github.com/laceyenterprises/agent-os/blob/fff114446a60a9dc8fbccf3e00b898fc348c7d47/docs/RUNBOOK-adversarial-review-pipeline.md#fence-an-original-cwp-conflict-owner-before-retirement)
with migration 348 deployed. Carry the same selectors from the committed fence
into retirement. The base is the original reservation head and the current
head is the distinct live PR head. Read the conflict worker ID and exact
decimal byte offset from the retained original job and pre-LRQ boot evidence.
The offset must fit a JavaScript safe integer so its value survives a ledger
read and rewrite exactly.

```sh
node tools/adversarial-review/bin/retire-legacy-repair.mjs --apply \
  --repo OWNER/REPO --pr PR --base-head RESERVATION_SHA --current-head LIVE_SHA \
  --epoch EPOCH_ID --owner-key EXACT_CWP_KEY \
  --conflict-worker-id ORIGINAL_CONFLICT_WORKER --boot-trace-offset ORIGINAL_BYTE_OFFSET
```

The reader checks both canonical CWP enqueue guards and reads identical
committed `cwp-repair-retirement-proof` receipts under the owner and
`cwp-epoch:<epoch>` keys. It repeats the global family probe across launch
statuses and repository/project scopes, and requires the independent HQ
PR-wide owner lookup to report free. Missing schema, missing or inconsistent
receipt rows, queued or late descendants, or unknown competing custody retain
the reservation. Key absence, a dead process and expiry are insufficient
evidence.

The same PR intent and retry-ledger locks cover the reservation read and
retirement write. With those locks held, the producer rebuilds its evidence
using the canonical HQ root and the retained job, result and exact boot
record. It verifies the open same-repository PR, current head, original branch,
reservation base and digest. If the head, reservation or provenance changes,
the command refuses and the canonical fence remains committed. The consumer
also rechecks local competing custody after the evidence read. Retirement
records `canonical-enqueue-fenced` on the original epoch with the receipt and
preserves all attempt, spend, refund and cap history.

For a legacy CWP reservation whose original job or boot trace is gone, use
`--ledger-absence` instead of the worker ID and trace offset after deploying
the companion producer and dispatch-read endpoint. Use the same flag when
inspecting and applying the producer fence. The variant requires a reservation
at least ten minutes old and positive global absence of the owner family.
The reader rechecks the committed two-key fence, canonical absence and local
PR-wide HQ ownership while holding the native submission lock when present.
Unreadable, mismatched or occupied HQ ownership refuses before producer evidence
rebuilding, even if that producer omits its own HQ check. It calls the producer's
evidence builder to verify the open PR and distinct current head and require
clear PR-wide HQ ownership and native conflict submission custody.
Live or unreadable closer/submission or merge lease evidence refuses retirement.
An independently authorized review can then claim the current head. See the
[producer deployment dependency](changes/REPAIROWNERABSENT-01.md).

<a id="unchanged-head-cwp-reservation-lac-2428"></a>

#### Unchanged-head CWP reservation

Use the [HQ producer procedure](https://github.com/laceyenterprises/agent-os/blob/af598a83b393304f672a0476f30604a17979cba9/docs/RUNBOOK-adversarial-review-pipeline.md#inspect-an-unchanged-head-cwp-reservation)
with a compatible HQ producer and AR companion deployed. For an unchanged,
open PR, pass the same exact SHA to `--base-head` and `--current-head` and use
`--ledger-absence` for inspection, confirmed fence apply, and retirement.
This route requires one unscoped `conflict-without-owner` reservation in
`absent-unfenced`, at least two native absence observations, the ten-minute
grace period and clear PR-wide custody. Age and native observations establish
eligibility for the canonical history check.

HQ asks `inspectSameHeadRepairRetirement(root, evidence)` for readiness before
issuing confirmation and rechecks during apply while the canonical transaction
arbitrates both launch keys. The probe takes the AR repository-state, PR intent,
and retry-ledger locks for its read. Confirmed HQ apply atomically fences the
original owner key and `cwp-epoch:<epoch>`. Retirement is a separate HQ-owner
operation. The AR reader verifies the two identical committed receipts, checks
the active PostgreSQL guards and global launch-family absence, and rebuilds
the producer's reservation and live PR evidence. AR compares the exact receipt
and rechecks local custody under its locks before writing the terminal marker.

The reader's `_same_head_retirement_status` name check is only a marker for
the pinned HQ producer linked above, not a declared protocol capability
or a behavioral proof. It reuses the already imported producer module.
Receipt/current-evidence equality and native custody checks remain mandatory.
A public versioned capability requires a companion HQ producer change before
AR can require it; until then deploy the pinned compatible producer and
coordinate private-helper changes with this consumer.

If HQ reports `same-head-retirement-companion-unsupported`, the AR owner
supplies a compatible deployment and the HQ owner re-inspects. If the AR
reader reports `same-head-fence-producer-unsupported`, the HQ owner supplies
the compatible HQ producer and re-inspects. For a busy lock or an active branch,
follow-up, closer, or merge owner, wait for the named lane to settle and
re-inspect. `repair-ledger-unavailable` means the AR owner must restore the
missing or corrupt retry ledger before re-inspection; it is distinct from
`same-head-retirement-reservation-mismatch`. For an unavailable read,
mismatched reservation, or uncertain
canonical history, the owner of that evidence must reconcile it before
another inspection. The reservation stays held on refusal. A committed
canonical fence stays in force if retirement later refuses.

Read back `canonical-enqueue-fenced` and the receipt on the original epoch
before separately authorizing a successor. A separately authorized repair
must use a distinct native launch key and a newly admitted epoch within
the existing budget. The original launch family and epoch remain fenced.
Preserve prepared source and the complete spend and cap history. Publication
of retained source and merge remain subject to ordinary authorization,
independent review and required CI.

Fenced CWP retirement acceptance stays open after source publication. The HQ owner records
deployed producer and consumer versions, the committed fence, a verified
retirement readback and the independently authorized first review at the live
head of the original PR. Its ordinary adversarial review, required checks and
merge must settle before the owner closes acceptance.

<a id="retire-one-fenced-legacy-repair-reservation-lac-2297"></a>

### Retire one fenced legacy repair reservation

The HQ owner can run this command outside a worker launch from the deployed
Agent OS checkout. First use the [producer's inspection and fence procedure](https://github.com/laceyenterprises/agent-os/blob/97995405ea1780c7e852b7746c5f8d47717c4f21/docs/RUNBOOK-adversarial-review-pipeline.md#fence-a-legacy-merge-rescue-owner-before-retirement)
and retain the committed producer receipt. Use the same exact selectors in
the retirement command.

```sh
node tools/adversarial-review/bin/retire-legacy-repair.mjs --apply \
  --repo OWNER/REPO --pr PR --base-head FULL_SHA --epoch EPOCH_ID \
  --owner-key EXACT_IDEMPOTENCY_KEY --handoff-round ORIGINAL_ROUND
```

Retirement uses the producer's HQ-owner and outside-worker guards, native
checkout, and canonical Postgres runtime. The existing dispatch-read App
Contract grants establish launch evidence or point-in-time absence only. This
command uses the operator's existing canonical ledger authority. It reads the
committed receipt by exact key in a read-only transaction, checks both enqueue
guards and repeats the producer's unfiltered key, retry and provenance probe.
The reader has a 65-second total subprocess budget.
During that read, the retry-ledger flock refuses watcher, refund and dispatch
writes for this PR as busy; those writers recover on their next observation.
The shared repository-state lock also delays an exclusive repository rename
until the command exits. Allow this one-time stall when scheduling retirement.
It independently rebuilds the evidence from GitHub, the current reservation,
and the original merge-rescue handoff using the producer's native evidence
reader. The receipt is read directly by the command. Its printout, the
inspection checksum and process liveness are insufficient for retirement.

The single-PR closer intent and retry-ledger flocks fence the current
reservation through the evidence read and mutation. The open same-repository
PR must still have the exact base head at the live GitHub observation. A scoped,
bound, published, identified, or competing reservation refuses retirement.
Active follow-up work, an unsettled closer dispatch or a closer/merge lease
also refuses.
Dispatch identities accept historical repository aliases case-insensitively;
an active dispatch under an old name still retains custody. Corrupt or
unreadable merge-lease JSON already raises an error rather than proving absence.
Unavailable or inconsistent evidence, missing guards and lock contention exit
75 without a retirement record. GitHub can move independently of the local
flocks. The command only records custody retirement at the checked base head.
Any subsequent review, publication or dispatch must pass its own live gates.

Producer `97995405ea1780c7e852b7746c5f8d47717c4f21` excludes
`ownerObservedAt`, `ownerState` and `absentObservations` before calculating
`reservationSha256`. Watcher observations therefore leave the receipt valid;
changes to reservation identity or the handoff still refuse. The bridge uses
private producer functions, so producer upgrades must retain their consumer
signatures and this digest definition until Agent OS supplies a public
read-only interface. The optional offline deployment check below imports the
installed functions. It exercises the real legacy and CWP evidence builders
with disposable artifacts and stores, including observation changes between
fencing and retirement.

```sh
source modules/worker-pool/lib/hq-python-runtime.sh
hq_exec_python3_runtime -B \
  tools/adversarial-review/test/fixtures/legacy-repair-fence-producer-contract.py
```

AR's ordinary offline test suite does not require an Agent OS checkout.
Safe producer refusals surface as `repair-fence-refused:<reason-code>`,
including `committed-enqueue-fence-required`, `persisted-fence-identity-mismatch`
and `canonical-postgres-ledger-required`. A path suffix is removed.
Unexpected errors retain
`canonical-committed-repair-fence-or-current-evidence-unavailable`; a subprocess
timeout reports `canonical-repair-fence-reader-timeout`. Neither diagnostic
prints raw subprocess stderr, ledger connection details or handoff paths.

Success writes `terminalAt`, `terminalReason: canonical-enqueue-fenced`, and
`enqueueFenceReceipt` on the original epoch. It retains every epoch and charge
and leaves follow-up work untouched. A repeated invocation refuses the
already-terminal reservation. Any later rescue must use a different original
handoff round and owner key, within the existing two-epoch cap. The root
operator records the deployed producer/consumer versions, committed producer
receipt, retirement result and organic review and closure on the original PR
separately from source publication.

`bin/repair-in-place.mjs` rejects missing or malformed heads (anything other
than 40 hexadecimal characters) before opening the review database or reading
leases. Repair facts count only array-valued closer refund histories; malformed
entries contribute zero to the informational refunded-spend total.

Native follow-up dispatch can carry its existing claim into repair reservation
using the explicit `--ticket <jobId>` and the dispatch process's observed parent
PID. Under the PR's closer intent lock, the helper verifies the sole active job
is an HQ pre-spawn claim in `in-progress` for that ticket, live launcher,
repository, PR, and full head. It rechecks the claim after awaited ownership
reads. Pending, competing, unreadable, and mismatched claims retain custody.
The `HQ_BIN` chain must `exec` through to the Python dispatch process so its
parent remains the daemon PID recorded in `claimedBy.launcherPid`; intervening
shell, supervisor or `sudo` processes are unsupported. A launcher PID mismatch
refuses `remediation-claim-launcher-mismatch`. An `EPERM` liveness probe counts
as an existing process, while exact recorded PID equality is still required.
A ticket with no active record refuses `remediation-claim-absent`. During the
raw active-bucket scan, an unrelated record disappearing with `ENOENT` is
skipped. A missing own claim, malformed or unreadable file, or non-file JSON
entry refuses `remediation-ownership-unknown` with its `file` path, including
unattributable records from other repositories.
The closer lease and repair-epoch owner and cap checks still apply. Reusing a
dispatch key for a different epoch base head refuses `repair-head-mismatch`.
An observed terminal epoch is retired before that replay-head refusal.
See the rollout and mixed-version behavior in [the terminal-replay change note](https://github.com/laceyenterprises/adversarial-review/commit/1959e9d20d4d240d5867e211c58434019d211c58).

The helper calls `prepareDispatchReadContext` before its first dispatch read
of a closer lease, pending repair owner, or prospective new reservation.
A terminal launch with no live retry can satisfy
the repair admission check. Live, transient, timed-out or unproven reads refuse
`closer-owned-or-unknown`. If preparation fails or leaves reads disabled, it
refuses `dispatch-read-context-unavailable` with a redacted `detail` and reads
nothing (REPAIRDISPATCHREAD-01).

The native call is `bin/repair-in-place.mjs ROOT OWNER/REPO PR BASE_HEAD
OWNER_KEY CONFLICTING [FOLLOW_UP_TICKET LAUNCHER_PID [DISPATCH_PROJECT [RECOVERY_EPOCH_ID [RECOVERY_PROTOCOL]]]]`.
Use empty ticket and PID arguments when passing a project without a follow-up
claim. The project must be the one HQ will record for this dispatch.
The optional tenth argument, `RECOVERY_EPOCH_ID`, selects a retained unbound
reservation to replay. For final-fix recovery, supply the original `ffa-` owner
key, base head and dispatch project and set `CONFLICTING` to `false`. Agent OS
operator rescue uses the original `in-place-repair-` key, head, project and
conflict flag from its selected receipt. Leave the ticket and PID arguments
empty in both cases. Recovery requires an unowned queue and fresh paired dispatch
absence, plus an open PR at the original base head. A repository-scoped GitHub
identity read checks the live head before owner reconciliation and again after
the absence proof; each read has a 15-second deadline. Unavailable, closed or
moved live PRs refuse recovery. The last delivered review's revision can be
older than the published remediation and is retained as review provenance,
not rewritten to stand in for live head evidence. The helper compares the
unchanged reservation under the intent and retry-ledger
locks without writing it. An owner state other than missing, null, `unknown`,
`absent` or `absent-unfenced` refuses before the recovery dispatch lookup.
Both recovery protocols reject a recorded publication launch before live PR
identity reads or dispatch preparation.
Retained conflict replay can recover a reservation made before the review row
exists. Any existing review row must be open, and both live PR checks still
apply. A retained replay's `dispatch-read-context-unavailable` reply includes
the app, repository and project scope, including during closer lease inspection.
For final-fix recovery the original job remains terminal `never-spawned`.
`--final-fix-recovery-protocol` and `--retained-repair-replay-protocol` return
their respective `final-fix-recovery-v1` and `retained-repair-replay-v1`
versions without opening the review database. A caller can pass the negotiated
version as `RECOVERY_PROTOCOL`. A missing epoch or a mismatch with the owner
key family returns `repair-recovery-protocol-mismatch` before opening the
review database. Callers that omit the version continue to select recovery by
owner key family. The retained rescue replay is a
read-only check of the selected epoch. Agent OS separately proves the native
enqueue history and owns dispatch.

A same-key successor that stops before enqueue can return
`dispatch-absence-unproven` when the canonical lookup still lists only its
predecessor's voided launches. The reservation stays pending. Repeating the
same replay or requesting operator supersession cannot clear it while that
lookup provides no canonical absence proof. Send the repository, PR, base head,
reservation ID, owner key, and returned launch IDs to the review-service and
Agent OS dispatch owners. They must reconcile the successor's native enqueue
history and preserve the reservation until an authoritative recovery path is
available. The [fenced CWP retirement procedure](#retire-one-fenced-cwp-conflict-reservation) is limited to unscoped legacy
CWP conflict reservations.

When the caller has no alert routing, the helper writes
`repair-cap notification queued (alert-routing-unconfigured)` to stderr and
returns `notificationQueued: "pending-routing"` in JSON, keeping the per-PR
closure-wait reservation. This is a durable handoff, not confirmation of delivery.
The watcher resolves the recipient when it drains the shared outbox and owns
any transport retries. Run the helper as the principal whose watcher drains
`$HOME/.config/adversarial-review`, or set the same
`ADVERSARIAL_ALERT_DELIVERY_ROOT` for both processes with appropriate filesystem
ownership. A different UID's default root is not drained by that watcher.
The draining watcher must have working routing; degraded
`ADVERSARIAL_REVIEW_ALLOW_MISSING_ALERT_TO=1` operation can leave these pages
pending indefinitely without spending attempts. On this response, Agent OS
should verify the draining watcher/root and restore routing, then inspect sink
health and the delivery receipt.

Deploy the new watcher consumer and restart every watcher draining the affected
root before running updated CLI producers. Older watchers quarantine
`pending-routing` documents as invalid. Before rollback, use the new watcher
with restored routing to drain all such documents, including inflight work,
and verify delivery receipts; do not roll back while any remain.

If the helper cannot reserve the notification, it returns the original
reservation outcome with `notificationWarning: repair-cap-notification-failed`
and writes `repair-cap notification failed (<code>)` to stderr. Agent OS keeps
the reservation reply and can retry the ordinary request with the same owner
key to reserve the page, or alert the operator directly.

For a new epoch, the helper requires a selector-bound canonical reply under the
existing exact review-app project/repository grant before it writes the reservation.
Budget-available updates and existing-key replays follow their existing rules.
After the read, it checks the follow-up claim and any replacement closer lease.
It re-evaluates epoch ownership and the cap under the retry-ledger flock.
The scope preflight retains the PR intent lock so another closer submission
cannot enter between the custody check and reservation. It uses the dispatch
reader's load-aware eight-second nominal default and bounded transient retry.

On `repair-dispatch-project-required`, inspect the native caller's project
resolution. On `repair-dispatch-read-scope-denied`, check the intended exact
pair in the review app's `dispatch_reads`. `repair-dispatch-read-scope-unproven`
means the read did not establish visibility. Check endpoint and producer
availability and retry through native admission. The helper returns the app,
project and repository in its refusal JSON, and HQ surfaces the reason and
short diagnostic. These refusals create no epoch and spend no attempt.
When the read-only ledger snapshot has no replay or pending epoch and remains
below the cap, a missing project refuses before any closer alias settlement or
owner read. Existing pending epochs still undergo ordinary owner observation;
terminal closer aliases may settle before a later successor's missing-project
or scope refusal. Such terminal-evidence settlement is independent of new
reservation admission and does not allocate a successor.

Deploy the Agent OS caller from `c9da1e455` (#11417) or later before floating
this helper: it supplies argument nine from the dispatch project, including
the CWP conflict path. See the exact caller and rollout evidence in
[the dispatch-read preflight change note](https://github.com/laceyenterprises/adversarial-review/commit/34e2b643a7ad0fbbeadc1010cd2dd22ef47eba55).

For a rekeyed `dispatched` closer lease, both native repair reservation and
`npm run merge-agent:cancel -- --repo OWNER/REPO --pr NUMBER REASON` look for
one matching `launch-terminal` receipt across up to 32 recorded predecessor
heads. They require a fresh authenticated App SDK read of that LRQ and its
complete retry chain, with a 45-second total lookup budget. The repo, PR and
original target head must match. Terminal non-success evidence releases the
unchanged carried lease under the PR intent and lease fences. Success
evidence, live or parked retries, identity mismatches, owner changes, unreadable
current-head dispatch records and timeouts preserve custody. Repair prepares
and reads alias evidence outside the intent lock and rechecks closer ownership
after reacquiring it for reservation. Without a matching terminal receipt,
repair uses ordinary ledger-proven admission and retains the lease. The
existing reservation checks and caps still apply.

Operator cancellation performs immediate merge-agent cleanup before AMA
settlement. It prints the closer LRQ and disposition and writes both heads
to `result.closer` when a matching receipt is available. `cancelled` reports
the merge-agent cancel call, and `cleanupComplete` requires both merge-agent
cleanup and any applicable AMA alias release. See the [operator cancellation
runbook](follow-up-runbook.md#cancel-the-latest-merge-agent-dispatch). Check source
review and original PR repair admission independently.

Reviewer harness refunds are separate from unlimited inconclusive **closer**
refunds: only three failed reviewer claims per PR, across all heads, receive
credit. Later failures keep their charges so ordinary infrastructure cap/alert
handling remains reachable. Receipts retain at most 512 characters of failure
text. Refunded review-row messages retain at most 4096 characters including an
intact receipt marker; the pass journal retains the original failure.
Already-applied receipts retain retry pacing even if truncation removed the
fault text and are read without locking or writing. Bare
142/143 exits do not establish a harness fault. Closer classification uses
registered stop origins and structured failure classes; free-text failure
detail cannot refund an otherwise real stop or bare wall-clock expiry.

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

The reviewer uses the final-round prompt and captures `metadata_json.verdictOnly`
in its pass journal. Both normal completion and recovered posting suppress new
remediation jobs. Findings route to final hammer adjudication; a clean exact-head
verdict uses the existing daemon path, including strict mode, green required
checks, mergeability, primary-change preservation, attestation and merge authority.

The shared closure projection binds retry exhaustion to the reviewed-head series
that spent it. A new builder head receives a verdict owner before any closer
retry. Once reviewed, its new series receives the existing per-head budget.
Outside an explicitly reserved repair epoch, same-head and PR-lifetime caps
remain in force; closer head churn cannot refund its series. Head changes discard previous next-action deadline anchors. A
builder head awaiting review uses its persisted per-head wait anchor, never an
older head's posting or final-round timestamp.

A spent closure budget first refunds closer-fault charges (see
[Inconclusive closer results](#inconclusive-closer-results-inconclusiveretry-01b)).
A budget still spent by real attempts selects a named operator escalation: `closure-retry-exhausted`
or `closure-lifetime-exhausted`, which is also the pass result reason. The existing wait store reserves delivery once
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

## Shared closure/hammer decision (CLOSURESPLIT-01)

Closure passes its immutable next-action snapshot and decision key/generation to
background hammer admission, including `progress.primaryChange`. Launch-time
PR/check observations and dispatcher eligibility revise that pair. If they select
a different decision key, admission returns `closure-decision-mismatch` with
`decisionMismatch` (selected/resolved keys and generations, resolved action/reason)
and the complete replacement snapshot. It never reports this disagreement as a
bare `snapshot-refresh`. Closure re-resolves that same snapshot once and reports
`decisionReresolutions: 1`; waits keep the fresh owner and a daemon successor
enters the ordinary live exact-head merge path. PRIMARYREPAIRDISPATCH-01 counts
consumed disagreements durably per PR/head. A second disagreement at that head,
including during the successor attempt or on a later background tick, pages
immediately through the existing closure-wait path and returns
`closure-decision-mismatch-escalated`. It does not start another successor attempt.

### Not-booted closer supersede (DAEMONSUPERSEDE-01)

A zero-finding exact-head review on a green, mergeable head no longer waits for
a closer launch that is still `requested` or `admitted` (for example, queued for
a fresh workspace). The shared decision selects the daemon merge with the
evidence ref `supersede-not-booted-closer:<launch>`. The executor first persists
`supersededByReview` on the matching dispatch record, rechecks that the launch
has not booted, then cancels it through `hq dispatch cancel <launch> --reason
superseded-by-clean-exact-head-review`, confirms it is terminal, and then runs
the ordinary daemon clean merge under the shared lease. Look for the watcher
event `ama.closer_superseded` and the HQ cancel audit with that reason. The
closer lease ends `terminal`/`superseded`. The marker starts with
`observedStatus: null`; terminal confirmation enriches that field. If this
later write fails, the durable intent still prevents a hammer retry after a
deferred daemon merge. The marker alone never overrides live or unreadable
launch evidence. A matching `terminal`/`deferred` lease retains a previously
parked closer's custody when its launch or retry descendants resume through
`requested` or `admitted`; observation projection retains the root launch identity.

The closer keeps the PR when it has booted, its launch evidence is unreadable,
the cancel cannot be confirmed (`closer-supersede-closer-cancel-unconfirmed`)
or the live merge predicate fails (`closer-supersede-not-eligible`). A marker
write failure (`closer-supersede-supersede-marker-write-failed`) or a
missing/replaced dispatch record (`closer-supersede-supersede-record-mismatch`)
refuses cancellation and lease settlement. Those
passes still log `ama.closure_blocker reason=in-flight:<launch>`. A finding,
a head mismatch, a hold label or non-green CI never supersedes a closer.

### Closer crash recovery (CLOSERCRASHRECLAIM-01)

Bootstrap failure retains controller cancellation ownership until its detached
readiness wrapper and group are verified drained. Successful TERM and KILL
delivery is deduplicated across drain polls, with escalation after the grace
window. A refused group signal falls back to the still-live direct child;
an unreadable census permits only direct-child signaling. Direct-child exit
alone cannot establish group drain. Unknown drain retains custody.
Agent OS terminal-slot reconciliation owns cleanup of an orphaned controller
group and then delegates copied credentials to the normal auth owner.
After terminal lease reclaim under the existing per-PR intent lock, a replacement
closer gets a unique worker ID even on the same head; abandoned directories are
never adopted. Live-owner and dirty branch-holder checks remain in force. Hammer
wake dedupe includes the active lease acquisition generation and selected next
attempt, so the dead launch receipt cannot suppress a replacement wake. Existing
lifecycle states, receipt schemas and smoke commands are unchanged.

### Closure-recovery executor (CLOSURERECOVERYEXEC-01)

REMJOBPHANTOM-01: pending jobs retain pre-spawn custody for five minutes
from `pendingAt`, falling back to initial `createdAt`. An `in_progress` claim
without a worker record retains five minutes from `claimedAt`. Invalid, future
or expired queue/claim timestamps cannot supply custody. A requeued pending
job uses its new queue timestamp even if its predecessor worker is terminal.
Once spawned, a non-terminal worker needs a matching local PID/start identity
or a progress heartbeat less than five minutes old. The gate projection, shared
next-action input and closer admission use the same predicate. Closer admission
retains `live: true` when projecting the gate's proven remediation owner. Completed
records, stale locks and leftover workspaces
grant no ownership. A stale active-bucket record is ignored without mutating it;
each observation logs the owning lane and the reclaim reason.

A completed final push with an exact-head `nextAction` for the hammer or closer
returns to the posted closer lane when its recorded deadline expires.
Already parked requests recover through `restoreHammerOwnedReview` and its
existing request CAS, preserving the latest delivered review identity.
The normal closer observer becomes due every pass; its existing per-PR intent
lock, live-launch reconciliation, dead-lease release, lease acquisition, caps
and merge predicates still decide admission. This adds no dispatch path or
merge authority. After normal deployment, passively observe stale-job reclaim
reasons and a normal closure decision on the next watcher pass for a natural
overdue handoff. No migration, label or live test job is required.

An R04 `closure-recovery` next action (ownership reconciliation, for example
`ownership-unreadable`) is not a hammer-dispatch mismatch. Both the inline route
and background hammer admission hand the decision to the closer, so neither
reports `closure-decision-mismatch` for it on an unchanged head. The closer
reconciles the recorded launch/lease custody through its existing readers, so
a resolved launch is admitted through the ordinary gates, lease CAS and custody
checks. Before the deadline, an unresolved reconciliation returns the closer's
refusal (for example `ownership-unreadable`) with a `closureRecovery` record:
the decision key, the deadline, `ageMs`, the closer's reason, the launch id and
unresolved `lease:`/`launch:` evidence. RECOVERYSTALL-01 adds an explicit
deadline custody refresh: re-read the exact-head lease and its referenced
launch including retry descendants, even when no dispatch receipt survives.
A successful refresh advances the snapshot observation time to the current
pass while preserving its original deadline anchor, including snapshots
retained from before expiry.
A lease changed during the read retains recovery ownership. Newly readable
terminal custody or an expired ownerless lease returns to normal next-action
admission; retirement and exclusive reacquisition occur under the existing
per-PR intent lock. The retirement event names `terminal-custody-confirmed`.
Sticky success, live/parked/suspended workers, retry chains, caps, strict mode,
required checks and every merge predicate retain their existing protections.
The `closureRecovery` output includes durable `attempts`, `lastAttemptAt`,
`lastEvidence` and `deadlineAt`; the blocker detail includes attempts and the
last evidence reason. At the deadline, closure pages
through closure-wait class `closure-recovery-deadline`, repeating every six
hours while custody stays unknowable. The page reservation timestamp persists
across restarts, and each cadence receives its own delivery deduplication key.
Custody diagnostic storage failures warn and retain the refreshed decision for
ordinary admission; unavailable persistence omits the durable attempt record.
It returns
`closure-recovery-ownership-unresolved` with `closerReason`, `closureBlocker`
and `needsOperator`. A refused delivery is retried on a later pass, and every
pass re-runs the closer, so readable custody still dispatches. The orphan
watchdog does not page again for a pass that this executor owns. Other closer
refusals keep their own reason and owner. Merge-agent rescue `--apply`
(`orphanRecovery.closerHead`) uses this same path. It either dispatches and
returns the launch id, or names the refusal and the unresolved evidence.

Expired next-action deadlines (any class except `refresh`, which is only a
re-read cadence) are visible in two places. Each watcher lane walk logs
`[watcher] next-action deadline expired ... age_ms=<n> route=<reason>`.
`pipeline-health` reports `expiredNextActions` (`expiredCount`,
`closureRecoveryExpired`, `oldestAgeMs`, per-PR items with `deadlineAt` and
`ageMs`), read from the lane ledger's `nextAction`. Activation is the normal
watcher restart at deploy. To check the live receipt, look in the watcher log:
every `class=recovery` expired line should show a dispatch or a
`closure-recovery-ownership-unresolved` route, with one page for each PR/head.

Queued automatic reviews whose budget suppression is certain return to the
posted-review closure lane before retry scheduling or CI admission. The
`system-budget-exhausted-closure` handoff retains the latest delivered review's
head and timestamp; it grants no verdict on the queued head. Completed final
pushes re-enter closure for every recorded next action, including `wait-for-CI`.
Each pass uses the shared evaluator with current checks, mergeability and owner
evidence, so a satisfied wait does not need to reach its old deadline.
For a completed final fix-all, a repair reservation whose publication matches
the handoff head and publisher yields to normal closer admission. The admission
lock rechecks that binding and repair operator holds. `absent-unfenced` and
`publisherObservation.operatorRequired` retain operator custody even when the
publication matches. The launch ID is projected only when the handoff head
matches the live head, ignoring SHA case. `bin/repair-in-place.mjs` emits
`finalFixAll: { headSha, launchRequestId, deadlineAt }` on its reservation,
`budget-available` and `no-open-review-row` responses, or `null` when the
source review/publication proof or an open review row is absent. This projection grants no mutation
or merge authority. An overdue handoff can be re-driven by the closure
sweep using the same head and existing lease and eligibility checks.
The budget handoff keeps closure due despite an unchanged review fingerprint;
no-progress backoff cannot hide CI or mergeability changes on the same head.
Green unreviewed heads go to the hammer, conflicts to its conflict path and red
checks to CI repair. Live or unreadable ownership and exhausted closer budgets
retain their existing lease/reconciliation/escalation behavior. Budget handoff
logging is deduplicated per head; no suppressed review retry is scheduled.

During closer admission, an overdue custody-evidence alert is best effort.
An enqueue pending routing keeps the page reservation and leaves delivery
with the watcher. `observeClosureWait` returns
`alertDelivery: { status: "queued", reason: "alert-routing-unconfigured" }`
and emits `ama.closure_alert_pending_routing` with repository, PR, head and
wait class once per page reservation. The closer does not persist this queued
return value in `attempts[].alertDelivery`; that audit field retains the
failure shape below. Sink health and outbox receipts track eventual delivery.
If enqueue fails, closure-wait refunds the page reservation and the closer
continues custody reconciliation. The result and dispatch audit record
`alertDelivery.delivered=false` with `alert-delivery-failed` for an outbox
error. Historical audits can also contain `alert-routing-unconfigured`.
The structured `ama.closure_alert_undelivered` event records the same reason
even when the pass ends before a dispatch audit is written. The normal lease
and head checks still determine if a closer can launch.

Alert enqueue uses `ALERT_TO` first. With `OP_SERVICE_ACCOUNT_TOKEN` set, it
otherwise selects the first trimmed `op://` reference from
`ADVERSARIAL_REVIEW_ALERT_TO_OP_REF` and `ALERT_TO_OP_REF`, in that order.
A malformed primary override does not mask a valid fallback reference.
A failed read leaves the document pending routing for the watcher drain.
The shared 1Password helper has a five-second read deadline. The process
shares concurrent reads for the same route and caches both successful and
unavailable routes for 15 minutes. On a rate-limit response, it also suppresses
new reads with the same service-account credential for the helper’s
`OP_RATE_LIMIT_BACKOFF_S` window (900 seconds by default). The enqueue path
returns without waiting out that cooldown.

Enqueue discards 1Password diagnostics. Transport failure messages recorded
by the drain redact literal and percent-encoded recipients as produced by
`encodeURIComponent`.

After primary-change validation or selected R05 repair admission, a changed hammer decision is reported
before repair-admission refusal. Structural admission refusals remain in the
replacement snapshot and cannot authorize daemon merge; zero findings alone do
not refuse repair admission. Non-dispatch successors return the refreshed
`nextAction` together with its reason and snapshot. Primary-change refresh
preserves unrelated progress metadata.

Primary-change observations carry `headSha`. R05 ignores older-head failures;
closure refreshes inherited failures at the current head before selecting its
owner, including same-head failures whose live evidence may have improved.
The shared predicate evaluates preservation or no-hammer history, and its raw
evidence accompanies dispatcher eligibility. A dispatcher lacking that evidence
refreshes an inherited failure instead of defaulting it to not-applicable. A
passing predicate supersedes its associated primary-change-only daemon decline;
unrelated or permanent refusals remain. When the selected and refreshed decisions
both name R05 `primary-change-repair` for the exact subject/head, hammer dispatch
uses existing repair admission: comment-only verdicts, non-blocking findings and
`primary-change-reverted`/`primary-change-unknown` are repair input. The hammer
must restore author lines or produce a finding-cited reversal under the unchanged
authorization contract. Unreadable history retains recovery ownership. A real
unauthorized reversal still refuses merge. R15's other predicates, operator
holds, structural safety, dispatch caps and leases remain authoritative.

After normal deployment, the runtime owner can observe natural clean-head closure
and any named mismatches read-only. Synthetic fixtures prove source behavior;
live recovery remains pending. No restart, forced dispatch or live repair is
part of this change.

## Same-head daemon decline recovery (CLOSERREFRESHLOOP-01)

The shared R15 clean-merge row retries explicit transient daemon declines on
the same head after changed PR/check/review observations supersede the old
`daemonExecution` evidence and current checks, mergeability, clean review and
attestation satisfy its existing predicates. An unchanged decline selects
`snapshot-refresh`, including when the stored gates are green. Wrapped progress
observations clear the old decline inside their payload, preserving their
envelope and any newly supplied execution result. Unreadable identity evidence
is transient only with non-empty details consisting solely of attestation-chain
or build-completion read failures; missing identity alone remains a safety
refusal. Collection ordering alone is not changed gate evidence. Unknown
reasons, permanent declines and missing-attestation safety refusals retain their
existing owners. Every attempt still revalidates live
exact-head review/identity/eligibility and acquires the existing merge lease.

Three consecutive settled `snapshot-refresh` outcomes with unchanged facts at
the same head emit `snapshot-refresh-no-progress`, naming the stored daemon
decline, and page through the existing closure-wait path. The counter survives
restart; queue submissions do not reset it. Label, check-rollup, required-context
and decline-detail ordering is canonical; older-head decline details are excluded.
Changed facts, head movement or a settled non-refresh outcome reset the count. Delivery failure retries with the
existing receipt; successful pages dedupe per PR/head. No configuration, check
or label is added. See the [storage contract](data-model/ama-closure-waits.md#snapshot-refresh-cycles-closerrefreshloop-01).

After normal deployment, the runtime owner can inspect natural same-head
recovery and, if one occurs, the no-progress blocker and page receipt. Offline
fixtures establish scheduling and paging composition, not deployed recovery.
No live repair, restart or forced page is needed for source acceptance.

## Deterministic refusal repair (SAFETYSTOPOWNER-01)

R05 closure recovery dispatches one scoped coding PR update for an audited
deterministic refusal explicitly marked `repairable: true` with a concrete recorded repair. The worker receives the
exact missing-evidence summary, protected regions and complete recorded evidence.
It must prove the expected open head before editing/pushing and preserve the
primary-change contract. It cannot merge or change gates, labels, leases or
review state. The existing remediator route and HCP admission execute the update.

The head/refusal reservation survives restarts and ambiguous submissions. It
spends existing recovery and hammer series/target/lifetime budgets; no override,
config or manual state migration is needed. A live launch retains ownership for
the existing bounded recovery wait. Missing repair, failed/unreadable/expired
attempt, non-deferred dispatch refusal or exhausted caps page through the existing
closure path with `safety-refusal:<key>`. Failed page delivery retries; successful pages
deduplicate by head/key. The original hammer hold remains authoritative.

Proven pre-submission deferrals (operator holds, disabled execution, fleet stops,
occupied/uncertain ownership and transient GitHub inspection errors) remove only
that refusal reservation and refund its recovery charge under the head flock.
They spend no hammer budget and do not page. The next ordinary poll rechecks all
admission gates; no local retry loop is added. Permanent read failures and
ambiguous HQ submission errors retain the one-shot reservation. Partial closure
snapshots safely fall back to the exact-head hammer refusal; missing recorded
repair evidence still fails closed.

GitHub inspection uses the shared metered reader within a 15-second budget.
The repair executor loads only when recovery selects that path.

STOPHOLDREPAIR-01 sends this exact-head repair decision to its executor before
the generic ownerless watchdog, including scoped operator recovery wakes.
Non-repairable refusals retain their refusal route. The primary-change repair
brief freshly traverses the existing gate attribution across every refused path.
It lists merge-base regions and their reviewed-file line ranges with explicit
half-open coordinates, plus the reviewed and hammer heads. Unreadable or
unmappable regions stop and surface evidence rather than guessing at an edit.
The update restores those regions as a builder-authored commit without closer
trailers, on top of the expected hammer head, with a fast-forward push only.

The PR's existing retry ledger retains each submitted repair's source head and
refusal across head/series resets. If a descendant head still selects a safety
refusal, recovery surfaces the original and current evidence without launching
another repair. This conservative lineage bound also applies to later failing
descendants; an operator must inspect them. A passing repaired head follows
ordinary review and closure admission; only authoritative live state establishes
merged/closed terminality. No receipt, repair or deadline waives a merge predicate.

The reversal collector checks subsequent immutable review snapshots when the
first superseding snapshot predates the original remediation commit. It still
proves the finding was current at that commit's parent and verifies identity,
changed content and exact region coverage. History identity `reversalprov-v5`
recomputes old refusals once at an unchanged head.

After normal deployment, the owner can inspect a naturally occurring refusal's
recovery receipt and scoped PR-update result, or its keyed exhaustion page.
Offline fixtures establish the contract; no live dispatch, page, state reset,
restart or additional smoke action is part of this change. The SEV report is
reserved for the next batched docs PR.

## Worker pool policy conflicts (ITPPOOLCONFLICT-01)

Worker proposals check membership before pool validation. A builder-only pool
cannot hold an undeclared hammer or remediator when its declarations or legacy
policy fail validation. For a declared hammer, a legacy/new account-policy
conflict keeps class routing with `hold: false`, reason `pool-config-conflict`
and the conflicting key in `conflictKey`. The closer audit retains that reason
and key; dispatch admission remains the account-selection authority. Genuine
unknown evidence and capacity holds for a valid declared pool retain their rules.

`validateStartupRoleConfig` reports the same policy conflicts in its `warnings`
result without refusing startup. Startup and worker proposals share one warning
per key per process, containing only the key and reason. Resolve the conflicting
policy through the existing migration workflow; no override or config key is added.
Global schema/declaration errors still refuse startup. Reviewer pools are unchanged.
The synthetic worker, migration, remediator and closer dispatch fixtures cover
these boundaries; existing lifecycle states and smoke promises are unchanged.


## Shared closer holds (HOLDCONTRACT-01)

Active closer holds now persist the [shared contract](data-model/closer-holds.md):
owner, machine-checkable awaited predicates, absolute deadline, existing
escalation identifier and reason. Existing files normalize on read; no manual
state migration or configuration change is required. The watcher evaluates
scheduled-out holds without another remote read. Evidence probes, companion
ancestry, retry bounds and merge admission retain their existing rules. Fresh
evidence or receipts invalidate cached evaluations within the poll. Operator-label
CI clearance uses the stored required gates and pipeline-context exclusions;
missing gate arrays or exclusion policy keep that clearance unproven.

After normal deployment, the runtime owner can observe an organic hold carrying
these fields and a single successful deadline receipt, followed by a release
when its recorded predicate is satisfied. Offline fixtures prove the shared
shape and timer behavior; they do not prove deployed adoption. No forced hold,
page, dispatch, restart or new smoke action is authorized by this change.

## Actions billing/quota blocks (CIBLOCKINFRA-01)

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
can come from the job's check-run annotations endpoint; repository identity is
matched case-insensitively, while endpoints for other repositories are refused. Unannotated zero-step
failures still wait as infrastructure but do not authorize a rerun. Incomplete
job pages refuse recovery. The durable one-rerun workflow/head bound remains;
a consumed retry is never replenished by capacity returning.


Closure uses the shared hammer-stop evaluator by default, including historical
CI stops that need Actions evidence. Missing optional predicates do not prevent
enrichment when all recorded reasons are CI infrastructure reasons; empty or
mixed reasons do not qualify. Actions evidence matches repository and host
casing without relaxing the exact run, job or head binding. The enrichment gate
uses the classifier's full reason list, including nested refusal reasons and
the singular reason field. Failed, mismatched or incomplete job reads remain
unknown and are cached for 60 seconds by repository, head and job URL in the
process-local, bounded evidence cache; another job can still be inspected.
Closure passes the evaluated, enriched stop directly to parked-owner release.
Direct closer admission evaluates enrichable historical stops before deciding
whether to release custody. Neither path requires rewriting historical audits;
both retain the exact-head recovery proof, PR intent lock, lease CAS and
launch/retry status checks. Offline regression
coverage lives in `test/ci-recovery-regressions.test.mjs` and runs through the
standard test runner. Existing lifecycle states and smoke promises are unchanged.

A failed Actions job with proven zero executed steps is infrastructure;
billing/quota annotations require that same zero-step proof. The shared classifier reuses job
steps or performs at most one job-page read per inspection with a load-aware
three-second nominal timeout and one transient retry. No
configuration or label is added; required checks still must become green to
merge.

Proven worker publications complete before holds; committed-unpublished work
retains its publication stop and workspace. A legacy published-head wait
completes on green without another worker. During a block, other remediation records `ciInfrastructureWait`, preserves its
artifacts and round, and probes every five minutes. At one hour it visibly
parks while retaining bounded probes. It does not stop as no-progress or
final CI red. When checks execute again it requeues the same refunded round.
The watcher defers reviewer admission rather than spending another round or
handing infrastructure red to a hammer. Confirmed conflicts retain their rebase
owner before the infrastructure observer. Closure, reviewer admission and the
remediation probe share one durable failed-job rerun per workflow/head, after
fresh exact-head zero-step job and workflow reads. If that attempt is also
blocked, `required-checks-infrastructure-again` pages the operator once; after
restoring billing, rerun those jobs manually if the automatic attempt was
already consumed. There is no unbounded rerun loop. Merge still requires green
checks. Head movement or terminal lifecycle clears stale wait evidence.

Deployment automatically re-evaluates failed/stopped remediation records and
hammer CI stops using fresh open-PR/current-head evidence. Every recorded
failure must be infrastructure-only (max-rounds stops are excluded), and every failed check must have a
successful replacement before an old stop releases. Recovery clears the
stop, refunds the round or positively identified dispatch charge once, and
retains `checks-executed-again` audit evidence. Mixed, real, unreadable,
unrelated or skipped-only failures do not qualify. No manual runtime edits or
blanket stop resets are required.

After deployment, verify synthetically that zero-step red records an
uncharged wait and no hammer hold/page; successful replacements record
`ci-infrastructure-refund` / `ci-infrastructure-recovered` once. Confirm
an executed failing step, max-rounds stop and mixed refusal remain charged/held.
Verify one failed-job rerun, repeated-block paging, and retained publication
completion without a second remediation worker. See the
[queue](data-model/follow-up-jobs.md#actions-infrastructure-waits-ciblockinfra-01),
[hold](data-model/hammer-stop-hold.md#actions-infrastructure-recovery-ciblockinfra-01)
and [retry ledger](data-model/hammer-retry-cap.md#actions-infrastructure-refunds-ciblockinfra-01)
contracts for evidence fields and retention.

## Review evidence and fixer disputes (REVIEWEVIDENCE-01)

Blocking PR findings require a resolvable head file/line and explicit input or
state plus wrong outcome. The existing head-grounding pass caches file reads,
tries local Git objects when a subject checkout is available, and bounds unique
files at 25. Confirmed missing files or invalid citations/behaviour demote the
finding with a recorded reason. Failed reads and exhausted file budgets preserve
blockers and verdicts. Hosted caller-post reviews use the exact-ref API reader
and synchronize their result verdict with the grounded body. The shared
prompt fragment covers all reviewer families and stages, including Argus model
findings; the deterministic security rubric keeps its separate existing policy.
Absent repository metadata or an absent/malformed 40-character head SHA skips
grounding in both PR and Argus reviews, preserving blockers and the verdict.
Grounding retains raw card Markdown, including fenced reproductions and wrapped
explanations. Argus model verdicts change from `block` to `approve` when no high
model findings remain; final composition still enforces rubric findings and
required verification independently. Reviewer evidence guidance is not appended
to remediator stage prompts.

A worker can disprove a blocker using `pushback[].evidence`: the reviewed head,
original citation, and either code/reproduction/output or test/output. The worker
runs the proof; daemons never execute worker-supplied commands or call a model to
judge it. All-blocker factual disputes on an independently observed unchanged
open head complete the remediation round and wake the watcher. Ordinary
pushback retains the existing unresolved-finding flow.
The citation can include comma- or semicolon-separated ranges, for example
`src/worker.mjs:10-15; 20-25, 30`; its path and complete ordered range list must
match the original finding.
Complete citations disambiguate identical titles in both completion and stored
evidence. Acknowledging known non-blocking advice in `addressed` does not prevent
evidence-only completion; entries claiming blocker repairs still do.
The watcher binds the completed round to the latest review body and live head.
It requests one independent exact-head review through the existing watchdog
reservation and review queue. An existing reviewer, worker or closer keeps
custody. The review ceiling selects the existing hammer lane. If admission
fails, the watchdog pages once after the existing ownerless deadline with the
PR, head and evidence reference. Only authenticated hammer withdrawals enter
the shared withdrawal resolver. Historical worker rows are retained as evidence.

SRE acceptance after deploy: sample 20 reviews and confirm every blocker has
`path:line` and a behaviour statement. Re-run the audit's 34-finding classification
and confirm the blocking-noise share drops. Inspect retained dispute evidence and confirm disputed findings stay blocking
until a trusted reviewer or adjudicator settles them. Do not
claim this organic acceptance from offline tests.


Operator runbook for enabling, validating, and rolling back the
Adversarial Merge Authority (AMA) closure pipeline on a host. The full
design is in
[`projects/adversarial-merge-authority/SPEC.md`](https://github.com/laceyenterprises/agent-os/blob/main/projects/adversarial-merge-authority/SPEC.md)
in the agent-os repo; this runbook is the operational companion.

For the agent-os-side operator-facing summary (CLAUDE.md changes,
dispatcher debugging), see
[`docs/SPEC-adversarial-review-auto-remediation.md` §13](https://github.com/laceyenterprises/agent-os/blob/main/docs/SPEC-adversarial-review-auto-remediation.md#13-ama-closer-pipeline).

> **⚠️ FREEZE — v1 merge authority is bug-fix-only.** The v1 merge authority
> described by this runbook (`src/ama/*`, `src/follow-up-merge-agent.mjs`, and
> the daemon clean-merge path) is **frozen**: bug fixes only, no new
> capabilities, pending Merge Authority v2 shadow-mode promotion per
> [`docs/SPEC-merge-authority-v2.md`](SPEC-merge-authority-v2.md). New
> merge-authority capability work belongs in the v2 finalization port
> (Phase 3 of
> [`docs/SPEC-adversarial-review-v2-app-architecture.md`](SPEC-adversarial-review-v2-app-architecture.md)),
> not in v1. See [`src/ama/FREEZE.md`](../src/ama/FREEZE.md) for the freeze
> scope and [`docs/BASELINE-v1-snapshot.md`](BASELINE-v1-snapshot.md) for the
> `v1-working-snapshot` rollback floor.

---

## Optional simplicity advice (REVIEWSIMPLE-01)

Reviewer prompts share an optional final simplicity/cost section. Stage loading
reads both the stage prompt and `prompts/shared/simplicity-and-cost.md` from the
supplied root, so custom prompt roots must include the shared fragment. It is advice
outside finding counts and all merge/round/retry decisions. Existing remediation
or Hammer work may apply it only when behavior stays the same and net lines or
runtime cost decrease. Remediation replies and round completions record
`simplicityNoteApplied`; Hammer's existing audit text records the same boolean
with a reason. No configuration change is needed.

Recurring runtime-cost defects belong in findings, with head-file/line evidence;
unbounded, unjustified cost per worker, review, request or tick is blocking.
Pure simplicity remains advisory. After the source PR merges, the non-blocking
findings batch owns applying or declining its final review's advisory, even if
there are no findings. Each note records `simplicityNoteApplied` and a one-line
reason in the batch outcome. Applied notes use the existing merged batch-PR
evidence; neither advice nor batch bookkeeping changes source-PR merge gates.
The normal review-store migration runner installs this batch storage extension.

After deploy, the SRE session samples the next 20 reviews, counts those with a
note, and confirms none changed the verdict or added a round. See the existing
[job records](data-model/follow-up-jobs.md#simplicity-advisory-reviewsimple-01)
for measurement fields and unknown historical values.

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
Embedded argument newlines continue the preceding process command, including
for dispatch-key matching; a continuation before any process row is unreadable.
New intents record `dispatchWatcher` and `dispatchSubmitter` as `{ pid,
startedAt }`; start times are UTC at the operating system's second resolution.
The background submission records the actual child before awaiting its receipt.
Watcher and child start-time capture uses asynchronous, one-second bounded
`ps` calls so it does not block the watcher event loop. Capture and scan probes
merge caller environment overrides, then force the C locale and UTC timezone.
Rows with empty command text remain separate process identities.
That identity update requires the same attempt key and `dispatching` state;
a missing or replaced intent is preserved.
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

CLOSERORPHAN-01: if the self-owned closer worktree lacks a launch ID
(`missing-launch-request-id` or `dispatch-files-unavailable`), admission reads
the current PR/head's settled `no-launch` reconciliation under the existing PR
lock before publishing a replacement intent. A successful empty query for that
record's idempotency key permits one `hq worker tear-down` request without
`--force`; host ownership, process and Git proofs still decide removal. Successful
teardown resumes ordinary dispatch. A refusal preserves the absence proof,
defers the new pending lease without charging a launch, and emits
`closer_orphan_reclaim_refused` with the host reason once per unchanged reason.
The bounded `preReceiptReconciliation.orphanReclaimRefusal.reason` marker survives
polls and restarts. A live or unknown launch-bound run defers the new pending
lease before any replacement intent is written, preserving the settled
`no-launch` proof for a later admission. Missing proof also retains custody.
No direct worktree deletion, process kill or new configuration is added.
After normal deployment, the runtime owner may observe organic recovery and
refusal events; source validation uses disposable synthetic fixtures only.

CLOSERCUSTODYLRQ-01: after normal deployment, restart the watcher to activate
launch-first custody resolution. Dispatch persists the launch ID, worker ID,
head and dispatch time in the receipt and lease. Admission reads that identity
before replacing its intent; it probes the public launch reader including the
retry chain before worker observations. Terminal launches release custody and
request host teardown with `--force` to bypass the open-PR guard. The host
still refuses live/unknown native or suspended ownership under its slot lock;
any host refusal prevents replacement.
Live/parked retries retain custody, and unreadable launch/retry evidence keeps
the existing bounded evidence wait and page without losing the receipt.
Existing attempt ceilings, success settlement and merge gates still apply.
The SRE receipt is a natural failed or succeeded hammer without a merge:
within one tick, `closer_provision_collision_reclaimed` names its launch ID,
terminal status and `recorded-launch-terminal` reason, followed by another
closer when budgets permit. There must be no unknown-run deferral for that
recorded terminal launch. These are post-deploy observations; worker validation
uses synthetic disposable state only.

CLOSERDEADSLOT-02: a never-registered closer can have no worker-id observation
rows even though its slot files record a launch and its launch-keyed ledger run
is terminal. The worker dispatch-files read returns `dispatch-files-unavailable`
before inspecting `fileStates` in that shape. Only when dispatch-files cannot
resolve a launch ID, custody resolution reads the existing public `workspaces`
inventory for that exact worker slot. One present slot with an available
manifest and recorded launch ID permits a ledger read for exactly that launch.
Exactly one identity-matching run with a terminal branch-holder status
(`succeeded`, `failed`, or `cancelled`, including `spawn_never_registered`
failures) permits the normal `hq worker tear-down --force` request. Host
ownership, process and credential-cleanup proofs still decide removal.
Active runs remain unknown even with a dead PID on this fallback; multiple
slot/run rows, mismatched identity or unreadable evidence retain custody.
Known multiple worker-id rows also retain custody without this fallback; both
synchronous and asynchronous dispatch-files readers preserve that row count.
Slot launch IDs are trimmed before ledger lookup and identity comparison.
Admission forwards its observation-reader override through both ordinary and
settled no-launch reclaim paths, so isolated fixtures use the same custody checks.
`closer_reclaim_deferred_unknown_run` records `reason` and the launch ID when
known. A host teardown refusal logs its error and defers admission before any
replacement launch is submitted. The no-launch orphan bridge above is unchanged.
No new lifecycle state, config key or smoke command is introduced. Companion
ticket CLOSERDEADSLOT-01 owns terminal slot credential/process release; after
normal deployment, observe natural recovery or host refusal read-only.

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

Admission treats an unreadable current-head lease as held (`lease-unreadable`)
and logs a warning; confirmed terminal PRs still stop dispatch. A failed intent
reconciliation in the recovery reaper warns and leaves that lease excluded from
age-only release while processing other leases. Successful absence recovery
returns the persisted terminal/deferred lease snapshot, including its updated
timestamp, rather than the pending discovery snapshot. Closure rekeys a live
older-head lease before reading the current-head handoff lease, then refreshes
the held lease by its own identity after reconciliation. These guards
change no durable states, transitions or existing smoke promises.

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
SDK query evidence records backend `app-contract` and source `app-sdk`.
`--ledger-target` is rejected before reconciliation. Reads require the default-off
`ADVERSARIAL_DISPATCH_READS_ENABLED=1` activation flag after verified producer
release, full grants and submodule `npm ci`; see the
[reader deployment contract](producer-contract-readers.md#dispatch-lookup-activation-and-limits).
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

## Recovery no-work accounting (RCV-08)

RCV-07 owns the single execution verdict; review service consumes its versioned
export from the canonical ledger adapter without examining worker output.
Credential/boot/hard-quota failures before work restore only recorded charges.
Unknown and post-progress quota failures retain charges. Permanent receipts and
a PR-scoped flock cover dispatch, full/legacy refunds, transient grants,
suppression, deferral and hold-stop sibling writes. A busy writer leaves the
attempt for the next ordinary observation. Existing health holds and six-hour
slow-retry windows remain authoritative. Hammer heads keep their existing
review/merge authority; merged/closed PRs stay terminal.

Deploy through normal main-catchup submodule float. If a bounce is owed, its
existing domain/restart owner performs it; this ticket grants workers no restart
or configuration-flip authority. Then run the read-only probe from the deployed
private optional overlay (initialized and caught up), independent of cwd:

```bash
node "${AGENT_OS_DEPLOY_CHECKOUT:?}/tools/adversarial-review/bin/recovery-status.mjs" --json
```

Record schema 1, `consumer.active`, `sourceHealthy`, each budget's `refundable`,
configured values and resolution, observation ages, actual refund counts and
`waitInventory.missing`. Active requires an organic runtime versioned charge
within 24 hours; installed source or an empty ledger is not proof. Wait coverage
uses the latest timestamped versioned charge with a wait snapshot, independently
fresh within 24 hours; a later recovered charge without a wait snapshot does not
mask it or refresh its age. The CLI requires exactly one `--json` argument. Missing
transient refunds remain zero observations; capability coverage comes from the
observed versioned charge adapter. The probe never repairs state, migrates the
shared ledger or emits transcripts/credentials. It reads at most 1,000 PR ledgers;
overflow/corruption is unavailable coverage. No new PR check or smoke step is
registered. Operator RCV-09 owns final enforce/rollback evidence.

## Load-aware per-call budgets

TIMEOUTSWEEP-01 extends this contract to hammer API and local Git publication,
review-currency Git, companion reads, submitter identity/scan probes and closer
worktree removal plus registration/reap pass budgets. Scale nominal operation
waits once at use time. Poll intervals, retry backoffs, leases and the companion
25-hour escalation horizon keep their existing policy durations.
A timeout means unknown and the next pass retries. Publication retains its
CAS/fallback head and ordinary review route; currency read errors supply no
proof. Failed companion state reads replace stale closed/merged classifications
with `unknown` plus `probeError`, retaining identity/timing evidence. Cleanup
keeps timed-out removal incomplete even if partial diagnostics resemble absence,
and cannot use an uncertain teardown to authorize a disk-removal fallback.
See the [inventory](architecture/ARCH-control-path-timeouts.md) for remaining
control-path work. Tests use synthetic identities and temporary directories;
this change authorizes no service restart or live recovery action.


The service scales GitHub lookups, quota-status reads, lock waits and
posted-review step deadlines through `src/load-aware-timeout.mjs`. All quota
readers share a 45-second nominal budget. The existing graded CPU
corroboration curve supplies up to 6x patience by default under contention;
CPU samples (including failures) and timeout policy are cached for five seconds.
At or below CPU capacity, the helper returns the rounded nominal budget
before reading timeout policy or sampling CPU utilization.
On macOS, native `os.cpus()` counters supply interval deltas. A cold baseline,
changed CPU count or baseline older than 60 seconds triggers one synchronous
`ps` attempt with a one-second budget, so one-shot timeout CLIs can corroborate
load immediately. The baseline is saved before that attempt; even if `ps` is
denied, the next sample interval can use native deltas without another spawn.
Other platforms retain the synchronous `ps` sample with its one-second budget.
Failed attempts already have a safe fallback.
If sampling fails or returns non-finite data, the last successful CPU reading
is reused while it is under 60 seconds
old; otherwise the full load-based multiplier applies. Failed attempts do not
refresh the successful reading's age. CPU substitution diagnostics are silent
by default. Set
`LOAD_AWARE_TIMEOUT_DEBUG=1` to emit them to stderr, limited to one per minute
per process; the same flag enables timeout-policy config-fallback diagnostics.
Leave it unset for CLIs with exact stderr contracts. This default also applies
to daemons on all platforms: no automatic health field or metric reports
degradation. For operator diagnosis, enable the flag on an owned daemon run and
inspect CPU-substitution and config-fallback messages separately. To verify
native sampling directly on macOS, run this read-only probe from the deployed
checkout, with debug enabled:

```bash
LOAD_AWARE_TIMEOUT_DEBUG=1 node --input-type=module -e 'import { hostCpuBusyPercent } from "./src/load-aware-timeout.mjs"; console.log("cold", hostCpuBusyPercent()); setTimeout(() => console.log("warm", hostCpuBusyPercent()), 5100)'
```

Retain a finite warm reading; quiet stderr alone cannot prove sampler health.
The cold reading should also be finite where `ps` is permitted. Separately run
`LOAD_AWARE_TIMEOUT_DEBUG=1 node bin/load-aware-timeout.mjs 360` and retain the
numeric budget plus any substitution or config diagnostics. Those diagnostics
apply to calls under load. Repeat exact-stderr validation with the flag unset.
A measured zero still
supplies zero corroboration,
including when reused during failures for up to 60 seconds; this can retain
nominal timeouts while contention rises. Hosts whose CPU sampling is permanently
unavailable use the full load curve under load once any last-good
reading expires (immediately if none exists), subject to the configured cap.

Set `adversarial.reviewer.load_aware.enabled: false` in `config.local.yaml` to restore
nominal budgets, or set `adversarial.reviewer.load_aware.max_multiplier` (1..20 inclusive,
default 6) to cap the extension. Calls above CPU capacity observe policy changes
within five seconds. These keys use the shared `adversarial.reviewer` forward-compatible
extension point accepted by the Python loader and its shell wrapper; do not add
a top-level `timeouts` root. The Node watcher owns validation and consumption of
these leaves; Python and shell tolerate them but do not expose the timeout policy
in their resolved config or shell exports. An invalid or unreadable config uses
the default policy for five seconds and, only with the debug flag enabled,
emits one warning per refresh interval, so timeout computations do not interrupt
GitHub reads or lock/quota bookkeeping.

Posted-review admission uses the nominal step deadline regardless of host load.
Scaled handler waits are capped at the remaining phase budget (including time
spent preparing handlers), allowing the next discovery phase to run. Child step
waits are still bounded by that handler's outer deadline. Posted-review phase
budgets, polling/backoff, cache freshness,
leases, rate-limit windows and reviewer/worker run limits keep their existing
meaning and duration.

The shared fleet quota classifier treats a Codex account meter at 100% or more
as exhausted even when its probe reports `ok` and usage credits remain. This
applies to personal and corporate OAuth accounts in closer harness selection,
reviewer quota admission, Codex account routing, remediation fallback, AFH
reviewer fallback, Argus and burst. Each consumer retains its existing fallback
or hold policy.

Evidence comes from `providerRateLimits`, or `estRemaining.rateLimits` only
when `confidence === 'measured'` and `inferred !== true`. A row marked
`fresh: false`, an elapsed parseable `resetsAt`, or provider-level
`cachedEvidenceStale: true` cannot synthesize exhaustion. The producer owns the
freshness TTL; missing or unparseable reset times do not establish recovery
for otherwise current meter evidence. An explicit exhausted producer state
remains authoritative independently of the meter override.

Normalized rows and cap diagnostics identify the override as
`stateSource: 'codex-plan-meter'`; the raw snapshot is preserved. The latest
future reset among the exhausting meters becomes `resetAtUtc` and the account
cap's `resetAt`, ahead of model-level reset estimates. Corporate reviewer
preflight carries it into the existing cooldown instead of using the 15-minute
unknown-reset fallback. Recovery is re-evaluated on subsequent quota reads.

For quota reads, let `T` be the scaled 45-second child timeout: at the default
6x cap, `T = 270s`; at the maximum 20x cap, `T = 900s`. Worst-case timeout
budgets below exclude process teardown, parsing and any separate runtime probes;
caches or outer handler deadlines can shorten them. Retry delays stay nominal.

| Quota entry point | Default retry budget | Total at 6x / 20x |
| --- | --- | --- |
| AFH grounding and closer harness fallback | `T + 2 × 0.25T + 1.25s` | 406.25s / 1351.25s |
| Watcher quota poll | `T + 0.25T + 0.25s` | 337.75s / 1125.25s |
| Reviewer worker-class fallback | `3T + 1.25s` | 811.25s / 2701.25s |
| Argus, remediation fallback, quota revalidation, burst CLI | `T` per read | 270s / 900s |

The burst CLI uses a synchronous quota read and can block its caller for `T`.
Operators needing faster hang detection should lower the multiplier cap or disable
scaling with the configuration above. CPU corroboration still uses synchronous
`ps` with a one-second bound, at most once per five-second sample interval.

## Table of contents

1. [Prerequisites](#1-prerequisites)
2. [Enabling AMA on this host](#2-enabling-ama-on-this-host)
3. [Validating cutover](#3-validating-cutover)
4. [Rolling back](#4-rolling-back)
5. [Operator label reference](#5-operator-label-reference)
6. [Diagnostic playbook — the §4.4 state-machine outcomes](#6-diagnostic-playbook--the-44-state-machine-outcomes)
7. [Common refusal classes](#7-common-refusal-classes)

---

## Merge-message protection and remaining scope

Daemon clean merge, the closer's inline terminal-remediation merge, fast-merge,
the hammer shell and the merge-agent fallback controller
(`bin/merge-agent-close-controller.sh`) supply explicit `--subject` and
`--body` from the shared `buildMergeCommitBody` helper. The subject is the sanitized PR title plus
`(#<PR number>)`; an empty or unavailable title defers the merge rather than
writing a placeholder. The live merge-agent candidate fetch requests and
returns `title`; the daemon prefers a non-empty live title, then the candidate
title. The body contains the sanitized author PR body plus closure trailers.
Closing keywords (including colon-without-space and underscore-prefixed forms) followed by
`#N`, `owner/repo#N`, or `http(s)://github.com/<owner>/<repo>/(issues|pull)/N`
also cover schemeless and `www.github.com` URL forms and
are separated from the reference by `PR`; `GH-N` is covered conservatively too.
Only a reference to this PR in this repository is exempt. Combined title/body
rewrites are recorded in `closingKeywordRewrites` (see the
[AMA audit](data-model/ama-audit.md) and
[fast-merge audit](data-model/fast-merge-audits.md) contracts).

Hammer provenance comes from dispatch's canonical `composeAmaTrailers` output,
exported as `HAM_AMA_TRAILERS`. The helper refuses a missing block;
transient title-read exhaustion, missing titles, unexpected sanitization and decode
failures write a terminal audit and mark the lease attempt as a retryable abort
before releasing it. A permanent title-read error writes the audit, releases
the lease and returns hard-block code 20, matching the body-read contract.
Sanitizer exits 64 (invalid arguments) and 78 (missing canonical trailers) also
write a terminal audit, release the lease and return 20 without retryable abort.
Each merge phase clears rewrite evidence before any refusal.

The merge-agent fallback controller releases its lease through its EXIT trap
on every message refusal. Failed title/body reads, malformed PR-message JSON,
non-string titles and empty titles exit 75 (retry later). Sanitizer failures
or invalid decoded subjects/bodies exit 64 (escalate); none falls back to
GitHub's default merge message.

Activation checklist:

1. Pause hammer dispatch and drain hammers dispatched with the older prompt before
deploying merge-message protection. Those prompts lack `HAM_AMA_TRAILERS` and
cannot recover by retrying the same merge procedure. Re-dispatch them with the
current prompt after the drain; otherwise sanitization refusal spends lease
attempts and retry-cap budget.
2. Allow normal main-catchup float and restart the daemons through the documented path.
3. Resume dispatch and re-dispatch drained hammers with the current prompt.

Trailer contract: plain daemon and fast-merge commits carry only a `Closed-By`
marker (`daemon-merge` or `fast-merge`). They do not attest the full SPEC §4.4
Reviewed-By / Risk-Class / Eligibility-Reason / Eligibility-Trace block.
Closer-dispatched daemon merges and hammer merges retain canonical dispatch
trailers; use the structured audits for plain-daemon/fast-merge provenance.

The merge-agent fallback controller pipes the live PR body through
`bin/merge-commit-body.mjs` with the trailer `Closed-By: merge-agent` (a closure
marker like the daemon's and fast-merge's, not the canonical dispatch block) and
passes the resulting `--subject` and `--body` alongside `--match-head-commit`.
An unreadable PR title/body or an empty title refuses the merge with exit 75
(retry later); a sanitizer or decode failure refuses with exit 64 (escalate).
Both release the merge lease through the controller's EXIT trap; there is no
unsanitized fallback.

The public queue squash path uses the shared `buildMergeCommitBody` sanitizer
and sends explicit subject/body fields under the exact candidate head. The
builder applies outbound local-path filtering to both fields for every caller;
`reviewerHeadSha` enables exact-head GitHub links for reviewer snapshot references.
Pre-mutation read, parse and message-building failures retain the existing
`adapter-unavailable` infrastructure retry. A stage-qualified `detail` and
`[queue-github] pre-mutation failure` warning distinguish message failures such
as `merge-title-missing` from read or credential outages; inspect the watcher
log before treating repeated retries as a GitHub outage.

For `merge_method: merge`, the generated merge commit also
uses the explicit sanitized `<PR title> (#N)` subject and full PR body plus
closure trailers, replacing GitHub's default `Merge pull request #N from
owner/branch` subject. Consumers parsing that default must accept the explicit
subject before activation. Repositories configured with `merge_method: merge`
retain
individual PR commits unchanged; closing keywords in those commit messages can
still close work when they land. This protection covers the generated merge
message only. PR-description linking performed directly by GitHub is also
outside this commit-message protection.

## Posted-review read lifetime (WATCHERLATENCY-01)

Gate projection and candidate evaluation share label events and their underlying
GitHub timeline only within one PR handler in one poll. Reuse lasts at most ten
seconds from the first successful response, so subprocess startup does not
consume the reuse window. A candidate head change discards the prior head's
entries; failed reads are evicted, and executor, credential, host and adapter
identities remain separate. The live timeline still determines the head to
which a label belongs.

NXA-01 extends that advisory scope to the raw candidate PR response, including
draft state. Completed responses are copied and deeply frozen; pending reads
share only their own cancellation signal. A response establishing a changed
head discards previous-head evidence and retains only that response at the new
head. Closing the scope before effects still forces execution freshness reads.

`createMergeAgentSnapshotPass` collects supplied bounded observation readers
with the same four-read concurrency bound. Repeated consumers of one subject/head
receive the same frozen value, identified by `passId` and `generation`, with a
supplied UTC observation clock, requested/observed head, source provenance,
`complete`/`unknown`/`error` observations and caller-supplied durable timing anchors.
Missing sources remain unknown; partial readers retain their explicit state and
provenance. Polling never creates or slides durable action/deadline anchors.
Head changes, explicit invalidation after effects and a new pass require fresh
observations. `isCurrent` identifies invalidated in-flight results and returns
false for null or undefined input; it grants no execution authority. A pass must
be closed when its owner finishes.

The posted-review handler hands dispatch-job construction and coexistence the
same `passSnapshot`, assembled from already-read candidate, checks, review,
follow-up and control inputs. That generation remains current through coexistence;
the handler's outer `finally` closes the pass on completion or failure.
Uncollected ownership, policy and history evidence remains unknown. These
consumers continue using their legacy action inputs;
this collection change adds no decision, refusal, deadline enforcement or launch.
Optional launch observations use the existing session-ledger retry traversal,
prefer terminal launch evidence over stale worker projections, and preserve
unreadable descendants as unknown. Process success is recorded separately from
remote merge evidence, which belongs to the PR observation. Collection never
spawns work or changes a lease.
Active-launch worker probes target the live retry descendant when present,
otherwise the resolved launch row's ID, falling back to the caller's ID.

The handler closes this advisory cache before coexistence, including any gate
reprojection after a changed review row. Closure, daemon merge and dispatch
freshness probes therefore remain live. PR terminal state, reviews, CI, leases,
receipts and eligibility rules retain their existing checks. Candidate guard,
label-provenance and branch-protection reads run in at most four independent
tasks per PR; every task settles before the candidate returns or rejects.

Closure accepts an optional initialized `reviewStateDb` connection from the
watcher for its rereview-round count and hammer-wake telemetry. It still executes
the count query on each evaluation and records each wake receipt, without
reopening the database or converging its schema for every PR. The posted-review
handler uses the shared watcher connection by default at the module's root;
custom roots default to no connection. Its dispatch-job construction and closure
evaluation both receive the selected connection, including an explicit override
or `null`. Callers without a connection retain the existing initialization path.

Object-addressed history evidence remains bounded to one closure evaluation.
Completed immutable reads can now be shared across operation signals. Pending
reads share only when their signal is identical, so one operation's cancellation
cannot cancel another operation. Mutable PR, review, label and base-ref reads
are excluded from this immutable cache.
Reads outside an open evaluation scope still return copied, deeply frozen
snapshots; only reuse depends on the scope being open.
Shared history response objects are deeply frozen as well. Failed per-reader
tree/blob promises are evicted so a later read can retry within its existing
context budget; immutable evidence reuse does not refresh mutable PR facts.

Run the synthetic before/after profile from the repository root:

```bash
node test/helpers/run-posted-review-profile.mjs origin/main
```

It profiles 15 PR handlers with three operator controls, twelve checks and two
review pages per PR, using injected executors with a stated 20 ms call delay
after one unmeasured warm-up PR per version. Imports use an isolated fixture
root, so the profile cannot change checkout state.
It reports per-step GitHub command counts by kind, executor invocations and elapsed
time, plus actual SQLite read counts and read execution time. Adapter internals
and HTTP requests hidden inside high-level commands are outside this fixture,
as is live merge execution: the daemon boundary returns
a synthetic lease refusal. A separate three-consumer history fixture measures
immutable evidence reuse across operation deadlines. These are local fixture
measurements; verify the existing posted-review step logs after deployment to
establish whether normal production PRs meet the ten-second target. No config
change or new check is required.

## Shared next action shadow (NXA-02)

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

`nextAction(snapshot)` (`src/pr-next-action.mjs`) is the single successor
policy for "who acts next on this open PR". It is pure and total. It reads one
NXA-01 pass snapshot and returns one `{action, actor, reason, deadline, head,
round?, evidenceRefs, decisionKey}`. NXA-03 adopts this decision for hammer wake
routing, NXA-04 for remediation closeout, and NXA-05 for closer routing and recovery ownership. HAMATTEST-03 also
executes its head-bound exact-head review decision through the ownerless
watchdog, including after the old review-round ceiling. NXA-07 removes the replaced policy; rollback restores source revision `4d06237c`. The decision grants no merge authority. The exact-head, provenance,
HCP, required-check, protection, identity and lease checks described in this
runbook still decide every mutation.

The closer supplies verified terminal-HAM evidence from the eligibility
predicate to the shared decision, with both current and reviewed heads. This
prevents a certified completion from selecting another no-merge retry while
preserving CI waits and repair, live ownership, stop controls and retry limits.
A handed-to-review lease cannot reuse that terminal proof.

STOPSTALE-01: a deterministic automated stop may be superseded by a review
posted strictly after its recorded time on the same exact head, when
`isDaemonMergeReviewAllowed` accepts the findings under the current strict-mode
policy and the settled verdict reaches the ordinary daemon-merge rows. Closure
input and result adapters accept stop timestamps as `recordedAt` or
`recorded_at`, preferring a non-null `recordedAt` when both are supplied. The
decision retains the stop fingerprint and records
`stop-superseded-by-exact-head-review` in `evidenceRefs`. Missing timestamps,
blocking or unknown findings, foreign-head reviews and reviews rejected by
strict mode keep R07. The stop is passed over only for daemon ownership;
hammer lifetime/retry caps and final-no-merge still prevent hammer relaunch.
All live merge predicates remain in force. No stop record is deleted or reset.

The shadow (`src/pr-next-action-shadow.mjs`, reached through the import-free
consumer seam `src/pr-next-action-consumer.mjs`) runs at closure orchestration
(selected shared workflow), the posted-review handler, the no-progress lane, the
closer handoff, historical rescue telemetry, the hammer-owner route page and the
watcher handoff wake. Closure evidence registers one enriched decision per pass;
an earlier bare snapshot read cannot prevent that enrichment. Later consumers
reuse the enriched pair, including while its launch evidence read is pending.
Further evidence changes require a new immutable generation; adopted callers register the updated pair. Every
action/actor/reason disagreement is appended to
`data/next-action-shadow/disagreements.jsonl` under the watcher root (one
rotation at 16 MiB) with its generation, source, deadline and evidence
references. The shadow prints nothing and never throws into a caller.
The adopted wake awaits bounded snapshot resolution independently of shadow
sinks and alert delivery; those observations never gate execution.

Missing or unreadable execution policy (including an absent boolean execution
switch) selects `policy-unknown` snapshot refresh before new work; established
owners and ownership reconciliation retain precedence. Round enrichment keeps
the original pass's observed remediation job when no replacement is supplied.
Confirmed terminal launches with readable descendants remain no-merge evidence
on open PRs even after process failure and before lease finalization; existing
caps decide retry versus recovery. The persistent record variants, retention and
failure behavior are registered in the [shadow data model](data-model/next-action-shadow.md).

Overdue decisions are recorded once per decision. They are delivered through
the existing closure-wait alert path (debounce, refund on transport failure,
retry next pass) only when the rollout owner sets
`AMA_NEXT_ACTION_OVERDUE_ALERTS=1` in the watcher environment. Unset, nothing
is paged. Deadline expiry and alert availability never refuse work.

To classify live disagreements, set `DISPOSITIONS_FILE` to the path of the
disposition records. The commands read a bounded log tail.

```bash
node bin/next-action-disagreements.mjs --root "$WATCHER_ROOT" --dispositions "$DISPOSITIONS_FILE"
node bin/next-action-disagreements.mjs --root "$WATCHER_ROOT" --aggregate
```

Rows, the legacy reason→row inventory, known evidence limits and the rollout
acceptance procedure are in
[`NEXT-ACTION-REASON-INVENTORY.md`](NEXT-ACTION-REASON-INVENTORY.md). Switching
a caller needs at least 20 distinct classified live cases, including candidate
mistakes and expected corrections. That acceptance is human rollout acceptance,
not a gate, and it is not authorized by NXA-02.

### Unreadable ownership recovery (OWNERUNREADABLE-01)

R04 retries failed, unknown or thrown reads of the referenced closer launch and
its retry chain up to three times with 100/200 ms backoff. NXAOWNERREAD-01
removes the separate fixed deadline: census, pass/reference, consumer, shadow
and wake reads use `src/ownership-read.mjs`, extracted from CLOSERSCANREAD-01.
The nominal pass/snapshot/individual budgets remain 30/10/8 seconds, each scaled
once by the shared load-aware multiplier and its ceiling. Failed census
snapshots never replace individual fallback evidence. Complete observations
return immediately, including unreadable payloads, which retain recovery ownership
until a later closure pass. A same-pass
refresh may reuse a complete readable retry chain, but cannot reuse the closer-lease
placeholder's `retryChainUnreadable: true` or a failed observation merely because
its launch ID and head match. A complete SDK `found` reply containing the
terminal root and empty `retry_edges` proves there are no retries; it is distinct
from a grant-filtered empty `not_found` reply, which cannot prove absence.

OWNERUNREADABLE-02 also resolves lease/receipt placeholders when closure
reselects from the executor's snapshot after `closure-decision-mismatch`, and
when the shadow receives that snapshot. These paths use the same bounded
`readLaunchRequestObservationFromLedgerAsync` read with retry descendants.
`retryChainReadState: unresolved` marks a reference awaiting its first read;
`complete` marks readable ledger evidence and `failed` marks an unsuccessful or
partial read. R04 reports `launch:retry-chain-unresolved` for a placeholder and
reserves `launch:retry-chain-unreadable` for read evidence. Older unmarked,
reference-only observations with lease/receipt provenance are also resolved.
A placeholder remains fenced until resolved; it cannot count as a real failed
read or as proof of absence. Terminal roots with empty retry chains reach R08;
live or parked descendants retain R03. No elapsed deadline waives a failed read.

NXAOWNERREAD-01: a same-head hammer refresh whose route changes only because
ownership is unknown returns `ownership-read-deferred`, without dispatch or a
mismatch cycle. Restoring only the unread ownership evidence must reproduce
the selected decision key; known changed leases, live owners, head changes and
other routing changes still invalidate selection. No custody fence is released.
Each such deferral emits one `ama.closure.transient_ownership_refresh` structured
event with `count: 1`, reason, subject, head and selected key. SRE acceptance after
the normal float and confirmed watcher restart observes a complete natural pass:
zero closure decision mismatches, zero shadow R04 ownership-unreadable decisions,
and closer launches for previously deferred synthetic-equivalent cases. Persistent
read unavailability remains recovery work; elapsed time never proves absence.

After the anchored 300-second recovery deadline, a terminal lease and newly
readable terminal launch with no live retries return ownership to the hammer,
including a stale head with historical terminal validation. This selects R08
dispatch without requesting re-review. Existing holds, live owners, retry caps,
execution policy, drain, capacity, lease acquisition and merge predicates still
apply. A ledger outage retains R04 and marks its skipped wake retryable for the
next closure pass when its wake identity is valid; malformed identities return
`invalid-wake-identity` with `retryable: false`. Deadline expiry alone never
licenses a launch. Recovery reads share one abort signal and remaining physical timeout.

Synthetic fixtures reproduce a green, carried comment-only head whose terminal
closer finished earlier but whose cached placeholder kept it in R04 for hours.
After ordinary deployment, SRE must observe the next natural R04 case leave
recovery within its budget and merge, and verify no readable ownerless case stays
in R04 beyond that budget. A continuing ledger outage remains fenced and requires
service recovery and receives six-hour reminders (RECOVERYSTALL-01).
Worker validation performs no live rescue or service action. After normal
deployment, SRE records that no open PR shows
`closure-recovery-ownership-unresolved` with a deadline more than one recovery
cycle overdue; an ongoing ledger outage remains an explicit unresolved incident.

### Every recovery deadline (RECOVERYDEADLINE-01)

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
retain their running notices. New readable evidence can still resume
ordinary routing; expiry never licenses a duplicate live launch or a merge.
After deployment, SRE verifies no open PR has a closure-recovery deadline more
than one wake past due. This is read-only post-merge acceptance (SEVDOCS-333);
worker fixtures never mutate production state.

### Hammer wake adoption (NXA-03)

The closure caller resolves one immutable snapshot/decision pair before the
wake and shares it with subsequent shadow consumers. Hammer dispatch intent
and daemon merge intent may wake the watcher. Reconciliation, live ownership,
review/remediation and drain/capacity deferral retain their original action,
actor, reason and deadline without speculative hammer work. Transport keeps its
exclusive reservation, bounded failure/stale retry and watcher wake delivery.
Retryable no-merge uses the completed launch ID in its attempt identity; a
per-head delivered wake cannot suppress the next reconciled attempt. Succeeded
merge receipts reconcile against remote state. Existing exact-head, HCP,
provenance, arming, CI/protection, identity and lease predicates remain required
by execution. No new switch, label or refusal is introduced.

Deployment/adoption acceptance is pending separate operator approval and
classification of 20 distinct live shadow disagreements. The operator/SRE
observes the first naturally eligible hammer from decision deadline through
wake, admission, launch, terminal audit, remote merge/no-merge and the next
complete watcher pass. Record actual timings, no-merge reason, capacity release
and dedupe identity privately; publish only synthetic or aggregate evidence.
If that case has not happened, acceptance remains pending. Workers do no live
watch or deployment. Rollback is a source revert of this caller to the retained
legacy eligibility adapter, with no new override label or fail-closed switch.

### Remediation closeout adoption (NXA-04)

Ordinary completion, recovered published heads and final-round siblings store
one `reReview.nextAction` decision. Suppression and comments name its owner,
reason, head and anchored UTC deadline. Pending CI belongs to the observer;
it neither fails the worker round nor spends another round. The proven final
published head goes to hammer when checks settle green, or to CI repair on red.
An unrelated head follows ordinary exact-head review. Existing terminal writers,
delivery claims, rereview/wake effects, verdicts, budgets and execution gates
remain authoritative. The final-push binding is intent, never merge evidence.

A final remedy's independently proven push retains its completed source edge
when the worker's bounded check watch ends with checks pending or a read-only
HTTP 401 or 403. The watcher takes exact-head CI observation on a pending or
unknown read. A continuing permission or policy denial names the operator for
recovery and requires a fresh authorized read. The managed read helper owns
its existing bounded 401 recovery. Normal CI and custody gates still decide
whether closure can proceed or requires CI repair. See the
[follow-up runbook](follow-up-runbook.md).

Operator/SRE acceptance remains pending until the first naturally occurring
hammer through a suppressed remediation push is observed under separate rollout
authority. Privately record the exact published head, decision, CI transition,
wake, admission, terminal outcome and remote merge. No suitable case means
pending acceptance. Workers perform no production observation or rollout.
Rollback reverts this closeout adapter and its handoff seams by source revert;
retain accepted NXA-03 wake adoption. No rollout evidence or deadline is a
runtime refusal, and no new check, switch or override label is added.

### Closer and recovery adoption (NXA-05)

Closer orchestration, review handoff and queued launch preflight consume the
shared snapshot/decision. Reports retain action, actor, reason, head, anchored
UTC deadline and queue intent through capacity waits, automatic stops and cap
exhaustion. Only explicit hold/draft/disabled-policy intent selects operator
hold. A lapsed posted-review closer action with proven absent custody re-enters the
rescue dispatch-only entry from discovery. The entry reads the current head,
checks for live holds, and runs ordinary closer admission. An explicit review,
remediation, or daemon decision continues through its ordinary handler. A
closer-trailer head can pass slow-lane backoff through the posted-review
closure handler at the evidence recheck cadence. Admitted background work counts toward `ama.closer_queue_depth`
while waiting for a launch slot. Budget and hard-stop refusals use the existing
closure-wait escalation receipts.

Rescue projections preserve reconciliation, live ownership and queue deferral
instead of treating the legacy hammer spelling as launch permission. The no-progress
lane persists the selected decision and keeps automated recovery eligible;
confirmed drain observations preserve its existing debt and original intent.
When progress timestamps are absent, the existing closure-wait row retains the
first actionable anchor. Anchor-only observations neither reserve nor send a page.

Clean-head CI observation retains the existing daemon preflight, including
no-CI bootstrap and cancelled-check recovery. Its bounded live gate reads update
the shared generation before mutation. Validated terminal-head recovery retains the existing daemon preflight. Its
head-bound terminal proof updates the decision before mutation; a moved head
cannot inherit that proof. Daemon execution observations update the common policy with head-bound facts;
repair admission cannot waive an earlier review, remaining remediation round,
stop or cap.
The existing head-scoped approval lane uses the same actor validator as the
daemon and requires zero findings in strict mode. In non-strict mode, an
unclean review override requires its enforced operator allowlist.
A passed review ceiling remains repair admission, never current-head merge proof.

Changed proof or queued PR facts create a new immutable generation. Unchanged
preflight facts reuse the decision. Queued preflight reads current checks and
labels in its existing PR fetch, and changes in either invalidate the generation.
In-flight queue lookups expose that refreshed generation. Stop evaluation returns
the same recovery pair used in its alert, and callers retain it through dispatch
and reporting. Explicit operator and safety holds take precedence over an older
automated snapshot in the no-progress lane, including during drain deferral.
An exact head-pair semantic or attested clean carry bypasses the historical review
ceiling and reaches ordinary daemon eligibility; it never waives the merge gates.
A discovered watchdog owner updates that same generation without repeating its
probe. Adopted probes re-read retry descendants rather than caching terminal
absence across passes. Exact-head review requests still require the
watchdog's independent absence proof and exclusive reservation. Dispatch still
reconciles interrupted receipts, retry descendants and branch/worktree holders
before any successor launch. Terminal launch evidence frees live capacity;
unreadable descendants retain reconciliation ownership. A succeeded receipt is
reconciled against remote state, and an open empty-diff PR retains closure
recovery until confirmed closed. Existing real caps, lease fencing, arming,
strict/domain policy, HCP, semantic reversal proof and all merge predicates stay
with their current executors. Failed CI and confirmed conflict admit repair;
they do not authorize merge. No CI job, gate, label or runtime rollout refusal
is added.

Operator/SRE acceptance is pending. Under separate rollout authority, observe
the first naturally eligible closer hammer through decision, admission, lease,
repair and remote outcome. Compare live capacity census with terminal launches;
observe same-head retry after a no-merge attempt when available. Verify the first
eligible drain-clear pass retains intent and debt, and capacity clearance admits
through the configured cap. Record unobserved scenarios as pending. Keep live
case details private; publish only synthetic reproductions or aggregates.
Workers perform no live observation, dispatch, state edit, restart or rollout.
On divergence revert only this caller's policy adapter; retain landed launch,
receipt, retry-chain and lease reconciliation repairs.

## Stacked-base reads (STACKEDBASE-01)

The stacked-base guard skips GitHub when the caller supplies a base from live
PR evidence matching the repository default branch. Successful PR reads cache
the repository default for 60 seconds per transport, so later watcher candidates
can pass that value through closer dispatch and daemon merge admission. Unknown
defaults retain the live read; non-default bases retain the merged-parent search and retarget receipt.
Remediation reuses only the live base/default pair returned by its existing
branch hydration. Persisted job bases can be configured defaults from recovery
and never authorize the shortcut; without hydration the guard reads the live PR,
even when the repository default is cached. Both inline merge paths always
re-read the live base immediately before the merge command.

A failed read still holds closure for 60 seconds. Its result and local hold
receipt carry `readError` (`timeout`, `auth`, `5xx`, `parse`, or `unknown`), and
a new hold or changed error class emits one timestamped warning. Auth means a
typed auth outage or HTTP 401; HTTP 403/429 remain `unknown`, and HTTP 5xx
(including 504 Gateway Timeout) takes precedence over free-text timeout matching.
Raw errors and response bodies are excluded. After deployment, verify ordinary default-base candidates
reuse known metadata and failed reads expose a class. No configuration changes
are required. See [stacked-base holds](data-model/stacked-base-holds.md).

## Live head branch confirmation (BRANCHPROBE-01)

The closer's pre-launch PR read treats `headRepository: null` as unknown and
confirms the exact head ref with bounded, noninteractive `git ls-remote
--exit-code --heads`, falling back to the base repository URL. An identified
fork uses its own repository URL. A fork identified by `isCrossRepository`
without a head repository stays unknown and retries without a base probe. Only exit code 2 authorizes
`no-dispatch / abandoned-pr-closed / live-head-branch-missing`.

A failed, timed-out or empty successful confirmation leaves branch existence
unknown. The existing `dispatch-deferred-transient` state records
`live-head-branch-unknown` and the error, releases the unlaunched pending lease,
preserves launch budget and returns a 30-second retry hint for the next normal
poll. No merge-agent fallback runs during that wait. After deployment, verify
that existing branches never receive `live-head-branch-missing`, and that
unknown reads resume normal dispatch after confirmation recovers.

Unidentified forks have a separate six-hour window, recorded per head in
`unresolvedForkHeadSince`. Repeated unknown fork reads preserve that timestamp
and launch budget. Confirmed repository metadata clears the window. If the fork
is still unidentified at the deadline, the closer writes `no-dispatch` with
reason `live-head-fork-unresolved`, logs a warning, releases the pending lease,
and returns `needsOperator: true`. It does not claim that the branch was deleted
or fall back to a merge agent. Further closer calls for that head stop before
the live PR probe. Inspect whether the fork was deleted or GitHub metadata is
unavailable; after resolving the cause, an operator may clear that head's
dispatch record to re-arm confirmation. A new reviewed head starts a new window.
After deployment, verify persistent unknown forks reach this inspection state
without a launch-budget charge or repeated GitHub probes. See the
[incident report](postmortems/BRANCHPROBE-01-null-head-repository-2026-10-19.md).

## 1. Prerequisites

### Hammer scratch lifetime (HAMTMP-03 / HAMTMP-04 / SCRATCHCENSUS-01 / SCRATCHCENSUS-02)

Each closer run owns one private `hammer-scratch-*` directory beneath
`data/follow-up-jobs/ama-closer-prompts`. Recording a terminal outcome removes
that directory, including CI logs, pytest trees and database WAL files. Scratch
log retention is zero; dispatch records, prompts and the existing AMA audit
remain available. Terminal cleanup retries on repeated observations, including
an initial `dispatching` to `dispatch-failed` transition. Launch intents and
successful launches carrying a predecessor's terminal status retain scratch
until a fresh terminal observation.

SCRATCHRACE-01: launch liveness includes every descendant linked by
`metadata.retryOf`, transitively. Any non-terminal fleet retry retains the
ancestor's scratch and prevents closer re-dispatch; the startup sweep uses the
same rule even if the owner record already reports a terminal launch. Each
attempt writes a unique prompt alongside its scratch, so retry admission never
rewrites an earlier launch's prompt. Predecessor deletion is deferred until the
closer's admission decision. A `uq_worker_runs_live_logical_job` refusal re-reads
the existing non-null predecessor LRQ with its retry chain. Only a proven live
descendant restores `dispatched` ownership, reason `dispatch-retry-live`, and
`liveRetryLaunchRequestId`, without charging a failed attempt or deleting the
previous artifacts. Restore the record at its original head; a different target
head stays `no-dispatch` with `retryOwnerHeadSha` and no launch/artifact ownership,
and its pending lease is removed. Later admission resolves that pointer before
probing liveness or a claim refusal, preserving the original owner's identity.
Without chain proof (or without a predecessor
LRQ), use charged dispatch failure and existing capped, paged recovery. An
unreadable refusal-time probe also charges a failure, but keeps the predecessor's LRQ and
artifacts in `dispatch-failed` on its original identity and suppresses fallback
until ownership can be read; it does not claim a dispatched worker.
Malformed unrelated metadata is skipped. If retry traversal is unreadable, the
base status remains observable but cannot authorize cleanup, lease settlement
or re-dispatch. Historical terminal observations survive missing/unreadable
probes without degrading reconciliation of other records. All-terminal chains
and ordinary non-retry failures retain their existing cleanup behavior.
Admission and predecessor matching resolve the repository from `dispatchContext.repo`,
then `prMetadata.repo`, then the top-level `repo`. PR number resolution uses
`dispatchContext.prNumber`, then `prMetadata.prNumber`, then top-level `prNumber`
for both admission and cleanup. Descendants are ordered by latest update and
launch ID, and promoted live rows retain their status metadata. RETRYCHAIN-02:
PostgreSQL selects the retry reader by the metadata column type. Native `jsonb`
uses a cycle-safe recursive join directly on `metadata_json ->> 'retryOf'` on
all server versions. The recursive predicate repeats the existing partial
`idx_launch_requests_retry_of` index predicate; no whole-table edge set is
materialized. Status projections select individual columns and never serialize
payloads through `to_jsonb(request)`. A missing metadata column means an empty
chain. On PostgreSQL 16+, historical text metadata uses per-row input validation
on the column before casting, skipping malformed JSON and invalid Unicode
escapes. Pre-16 text retains the read-only snapshot and application traversal;
this compatibility path can still exhaust the output bound on large ledgers.
All retry reads use read-only transactions, including through transaction
pooling, with no catalog writes; SELECT permission suffices.
Capacity reconciliation supplies only the launch IDs being reconciled, and
shares one read-only snapshot of those launches and their descendants. An empty
ID list returns no rows without a query. Application traversal reuses that
snapshot. Both sync and async PostgreSQL children retain the shared 2 MiB output
bound. An oversized chain, query error, timeout or abort remains unreadable
under the existing ownership rules. The reader preserves base status and
returns `retryChainFailure` with `reason`, `detail` and `elapsedMs`.
Closer admission logs one `ama_closer.retry_chain_unreadable` JSON line before
returning `dispatch-retry-chain-unreadable`; refusal-time ownership failures
log the same diagnostic. Connection strings, row objects, malformed-output
previews and PostgreSQL continuation lines are excluded from that log. SQLite retains
its recursive query. Interrupted admission (including
shutdown aborts) leaves the current PR's deferred predecessor cleanup for a later
completed pass. Capacity reconciliation cleans other PRs' terminal scratch
immediately, including when the current admission subsequently aborts. A refused
or aborted attempt that never launched removes its own unique prompt alongside
its scratch; launched and ambiguous-launch prompts remain available.
After deployment, verify that a fleet-retried hammer following a spawn timeout
can source its phase helpers and produces no missing-phase-script no-merge note.

SCRATCHLEAK-01: the hammer environment keeps `TMPDIR` inside scratch and appends
`--basetemp="<scratch>/tmp-tests" -o tmp_path_retention_count=1` to
`PYTEST_ADDOPTS`. Existing options are preserved before these enforced options.
Pytest replaces that base on each invocation, so one test tree remains per run;
terminal scratch removal removes it too. Concurrent pytest invocations within
one hammer must use distinct explicit base directories inside scratch.

CLOSERSCRATCHCEILING-01: the hammer environment also prepends the prompt
directory and its parent to `GIT_CEILING_DIRECTORIES`, preserving any inherited
entries. A cwd-relative `git` started in scratch or in the prompt directory
therefore fails with "not a git repository" instead of discovering and
mutating the enclosing service checkout. Repositories located outside the prompt
directory, such as the worker's own workspace, or created inside scratch are
discovered as before.

Terminal writer and reconciliation cleanup preserve a recorded live process,
including a process draining after cancellation. A live pending launch lease or
a different launch's unreclaimable dispatched lease also preserves scratch.
A terminal launch's own merge-authority lease may remain for PR reconciliation;
that lease alone is not evidence of a live worker (HAMTMP-05). These disk checks
never grant merge authority or change lease state. Existing deferred predecessor
cleanup and transitive retry-chain protection remain in force.

At watcher startup, the sweep reclaims terminal directories after the two-hour
bound (four existing 30-minute dispatched-lease windows). Age uses the latest of
the scratch directory mtime and its owners' terminal observation timestamps,
falling back to update/dispatch time for legacy records. Nested file mtimes do
not extend a terminal run. Orphans still require the entire tree to be idle for
two hours. Until one full sweep completes, the first poll at least a minute
after the previous attempt retries it; subsequent sweeps run hourly. Overlapping
passes are suppressed. Each pass removes at most 64 directories with a 10-second
scan budget. Large terminal trees have only a 25ms byte-accounting budget: partial
accounting does not prevent deletion, and `bytesFreedIsLowerBound: true` marks
that measurement. Directory removal itself may take longer than the scan budget.

SCRATCHLEAK-02 orders candidates by directory mtime, oldest first, with name as
the tie-breaker. An atomic candidate cursor resumes after the last examined
ordering key, even when that directory was kept or has since disappeared.
Each pass visits at most one lap, wrapping to the oldest remaining key after
the newest. A full lap with no removals retains its position. Budget, removal-cap
and census pauses preserve completed candidate progress across watcher restarts.

The in-use probe runs `ps -Eww` on Darwin (`ps eww` on Linux) for process
arguments and environments, plus `lsof -nP -a -u <runtime-uid> -d cwd -F n` for
working directories. It never uses `lsof +D` or enumerates open test files.
Recorded PIDs, current launch/retry and worker ledger state, and launch leases
are checked separately. Paths are matched against both lexical and real paths;
cwd paths must equal scratch or begin with scratch followed by `/`. Launch and
worker IDs are checked only in `ps`, so unrelated audit filenames cannot hold
finished runs. Both LF and CRLF cwd output are accepted. Census output and child
error text are never logged because process environments may contain secrets.

The two census commands run in parallel, each bounded to 15 seconds, outside
the scan budget. A pass shares one census, refreshes after 30 seconds and never
reads more than two censuses. If the second expires, remaining candidates wait
for the next pass. Final checks repeat after a refresh and preserve changed
owner records, replaced directories and newly held leases.

A cwd timeout is retried on a later sweep for recent terminal runs. After an
additional grace of twice the larger launch-admission or dispatched-lease window
(about 61 minutes by default, extended by a record's existing dispatch timeout),
it cannot defer a terminal directory forever. That escape still requires readable
`ps`, a terminal launch and retry chain, absent recorded worker processes, and no
live lease or path/ID reference. Positive cwd evidence returned before a timeout
also protects the run. Orphans, unreadable `ps`, other census errors, unreadable
worker/launch evidence and incomplete retry chains never use this escape.
A timeout-based removal logs `cwdProbe: timed-out-aged-terminal`.

Every removal emits `ama_closer.scratch_swept` with name, allocated bytes counted
and terminal/orphan reason. Every pass emits `ama_closer.scratch_sweep_summary`
with `removed`, `remainingCandidates`, `deferredCandidates`, `completed` and
first-match protection counts: `too-young`, `non-terminal`, `live-owner`,
`process-references-path`, `process-references-id` and `probe-timeout`.
`deferredCandidates` includes ledger-timeout candidates already visited in this
pass; `remainingCandidates` counts entries not yet visited in its rotated lap.
`ama_closer.scratch_process_census` logs command duration, byte counts and
readability only. Budget, removal-cap and expired-census pauses emit
`ama_closer.scratch_sweep_paused`; already completed deletions remain complete.

A metadata-validated record index reuses unchanged history and atomically
checkpoints partial progress to
`data/follow-up-jobs/hammer-scratch-record-index.json`. Missing or invalid cache
forces a cold scan. Source device, inode, size, modification and change time are
validated on every pass; no deletion precedes a complete current record census.
Unreadable or changed ownership preserves scratch, and dispatch evidence is
never pruned. Scratch and parent symlinks are never followed.
The independent scheduling checkpoint is
`data/follow-up-jobs/hammer-scratch-candidate-cursor.json` (see the
[scratch sweep data model](data-model/hammer-scratch-sweep.md)). Missing,
invalid or unreadable cursor state restarts oldest first; cursor state never
authorizes deletion. Checkpoint write failures warn without adding a merge gate.

Launch/retry and worker ledger probes each have a separate 10-second timeout by
default. Callers of `sweepHammerScratchDirs` may set `ledgerTimeoutMs` to override
both the probe deadline and abort timer (for example, for offline timeout tests).
Their elapsed time is added back to the scan deadline, as for the process census.
A timed-out probe retains that candidate, increments `deferredCandidates` and
advances past it, allowing independent candidates to proceed. An async timeout
aborts the probe; a late synchronous result is also discarded. No timeout is
interpreted as terminal ownership or an absent worker.

For legacy owners without a surviving launch row, the sweep falls back to live
PR state. A failed PR lookup preserves that owner's scratch and continues with
other candidates within the same scan budget. Terminal observations persisted
by closer dispatch use the current observation time, rather than the original
dispatch timestamp, for `lastObservedAt`.
Tests may inject a timestamp or clock function through `maybeDispatchAmaCloser`'s
`now` option. Scratch ledger probes honor the sweep's `spawnSyncImpl` option
while retaining the independent ledger deadline on each subprocess call.

After deployment, SRE confirms that the watcher restarted. The initial pass
and minute-spaced continuation passes should reclaim the old terminal backlog
without manual deletion. Confirm `scratch_swept` and summary progress, with only
live, protected or recent scratch remaining; the reported incident backlog
should show `removed > 0` within two passes, fall from more than 120 directories
to a handful of young/live trees within about a day, and shrink by roughly
13 GB. A timeout on an already aged terminal run must
produce bounded reclamation rather than endless deferral. Check that size stays
roughly flat over a day of hammer runs. These are post-deploy acceptance checks;
the offline tests do not inspect or remove live state.

Merge execution evidence (OPSEV1-03) is appended under
`$HQ_ROOT/dispatch/audit/automation-merge-actions/` by the daemon, fast-merge
paths and hammer. Fast-merge owns its receipt and currently executes through
exact-head `gh --admin`: the deployed adapter cannot forward explicit commit
messages, so the adapter seam declines sanitized-message calls. Adding explicit
subject/body support to that adapter contract remains follow-up work; until then
fast-merge's write identity and execution receipt come from the gh path. Each
explicit-message adapter decline logs a warning; close audits record
`mergeWritePath: gh-admin-explicit-message` for the attempted write (including
a refusal or a race with a manual merge), plus `mergeActor` from the ambient
`gh api user` identity read (`null` if unavailable, with a warning). This is the
attempting credential actor, not an attestation of a racing manual merge actor. Follow-up recorded 2026-10-05: add
adapter subject/body support before returning fast-merge to service auth.
Retryable or unclassified fast-merge refusals remain closure-audit evidence only. Refusal receipts
require an explicit permanent rejection or eligibility/policy decision under a
held lease; read failures, transient exhaustion, superseded/deferred outcomes
and accepted-but-unconfirmed merges remain closure-audit evidence only.
Success receipts require live confirmation of the
producer's exact PR head; an already-merged response does not represent another
execution. The hammer CLI and adapter confirmation retry transient `gh pr view`
failures up to three times with 500/1000ms backoff and a 15-second timeout per
attempt. After exhaustion, the adapter warns and retains its merge result; the
CLI exits non-zero. Receipt publication failures do not grant or revoke merge
authority. For schema, ownership, append-only publication and isolated-worker
handoff, see [Automation Merge Actions](data-model/automation-merge-actions.md).

- **AMA-01..AMA-07 + AMA-06A + AMA-06N merged** and main-catchup floated
  to the deploy checkout. Verify the runtime code is live by
  checking that the deploy checkout's
  `tools/adversarial-review/src/ama/dispatch-closer.mjs` exists.

- **`agent-os-config` CFG schema includes
  `roles.adversarial.merge_authority`** (AMA-01). Verify with the
  doctor:

  ```bash
  agent-os config doctor 2>&1 | grep -i "merge_authority"
  ```

  The schema leaves the master switch `enabled` at `false` by default,
  which is the safe pre-cutover state.

- **Branch protection on the target branch already requires the
  configured adversarial-gate context(s), unless the operator explicitly
  configured `branch_protection.required: false` for a repository whose
  GitHub plan has no branch-protection API access.** AMA-02's eligibility
  predicate refuses closure if this gate isn't required at branch
  protection (SPEC §6 AC#8) and the opt-out is not set. Verify against
  the PR's actual target branch, NOT universally `main` — repos that
  merge to a release branch or temporary cutover branch must check the
  protection object on that branch instead:

  ```bash
  # Query the PR's target branch and URL-encode it before interpolating it into
  # the REST path. Slash-containing names like release/2026-06 or
  # cutover/tmp-1 must be encoded or GitHub parses them as multiple segments.
  base=$(gh pr view <pr#> --json baseRefName --jq .baseRefName)
  base_enc=$(printf '%s' "$base" | jq -sRr @uri)
  gh api "repos/<owner>/<repo>/branches/$base_enc/protection" \
    | jq '.required_status_checks.contexts, .required_status_checks.checks[]?.context'
  ```

  The expected output names the value returned by
  `resolveGateStatusContext()` (default `agent-os/adversarial-gate`; or
  the `ADV_GATE_STATUS_CONTEXT` env override if set). If this endpoint
  returns GitHub's known upgrade/forbidden response because the plan does not
  support branch protection, set
  `roles.adversarial.merge_authority.branch_protection.required: false`
  only after confirming every other AMA structural gate remains acceptable
  for that repository. The closer then preserves that unavailable-plan
  evidence (for example `{ "branchProtectionUnavailable": true, "reason":
  "github_plan" }`) and records `branch_protection_requirement_waived`
  instead of `configured_gate_context_required`; malformed or unreadable
  protection input remains a hard closer input error. With the default
  `required: true`, an ordinary empty protection snapshot fails closed as
  `branch-protection-missing-gate`.

  The hammer's protection fetch writes one of two files when the endpoint
  refuses (HAMBG-02). GitHub's free-plan answer for a private repository,
  `Upgrade to GitHub Pro or make this repository public to enable this
  feature. (HTTP 403)`, becomes the `github_plan` sentinel. `Branch not
  protected (HTTP 404)` becomes `{ "status": "404", "message": "Branch not
  protected" }`, which ama-check reads as `branch-protection-missing`. With
  `required: false` both inputs are waived. With `required: true` the sentinel
  is a hard input error and the 404 fails closed as
  `branch-protection-missing-gate`. Any other fetch error stops the hammer.

  The repo-wide closeout/audit helper is:

  ```bash
  npm run check-branch-protection -- --json
  npm run check-branch-protection -- --json --apply
  ```

  `--json` writes one audit record per unresolved repo under
  `data/branch-protection-audits/` and exits `1` until every watched repo is
  either protected or explicitly waived by policy. `--apply` performs only the
  safe in-place repair: add the resolved adversarial gate context to an already
  readable branch-protection object. It does not invent a full branch-protection
  policy for 404/missing repos and it does not waive 403/forbidden repos.

  For a `branch-protection-forbidden` audit record, use a repo-admin credential
  and run the exact add-context mutation manually:

  ```bash
  base=$(gh api "repos/<owner>/<repo>" --jq .default_branch)
  base_enc=$(printf '%s' "$base" | jq -sRr @uri)
  gh api -X POST "repos/<owner>/<repo>/branches/$base_enc/protection/required_status_checks/contexts" \
    -f "contexts[]=agent-os/adversarial-gate"
  ```

  For a `branch-protection-missing` audit record, bootstrap the minimum branch
  protection explicitly, then rerun the audit:

  ```bash
  base=$(gh api "repos/<owner>/<repo>" --jq .default_branch)
  base_enc=$(printf '%s' "$base" | jq -sRr @uri)
  gh api -X PUT "repos/<owner>/<repo>/branches/$base_enc/protection" --input - <<'JSON'
  {"required_status_checks":{"strict":true,"contexts":["agent-os/adversarial-gate"]},"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}
  JSON
  ```

---

## 2. Enabling AMA on this host

1. Edit `config.local.yaml`:

   ```yaml
   roles:
     adversarial:
       merge_authority:
         enabled: true
         worker_class: hammer    # default; operators may pin codex, claude-code, hammer-claude, or gemini
         # worker_class_fallback: [hammer-claude]  # HHR harness-fallback (default-on; see §2a)
         # AMA hammer dispatch stays inline by default. To keep
         # posted-review handlers from waiting on slow `hq dispatch` calls, set
         # watcher.ama_hammer_dispatch_mode / AGENT_OS_WATCHER_AMA_HAMMER_DISPATCH_MODE
         # to background; see §2b before enabling.
         merge_method: squash    # or merge — never rebase (SPEC §4.4)
         strict_non_blocking_remediation: true  # default; require known-zero non-blocking findings for direct close
         eligibility:
           risk_classes: [low]   # widen later; start conservative
           high_risk_requires_two_key: true  # default; set false only after allowlisting high/critical intentionally
   ```

   `risk_classes` may include `low`, `medium`, `high`, and `critical`.

   **How a PR's risk class is resolved for eligibility:** candidate risk class →
   review-row `risk_class` → remediation-ledger `latestRiskClass` (which falls
   back to `DEFAULT_RISK_CLASS = medium` when no remediation job recorded a
   class) → `unknown`. This matches the round-budget path. In practice a PR with
   no explicit ticket classification resolves to **`medium`** (the ledger
   default), so it is auto-closeable when `risk_classes` includes `medium`; a PR
   only resolves to `unknown` if the ledger probe is unavailable, in which case
   it stays fail-closed.

   `unknown` / unclassified risk (per the resolution above) is never single-key
   eligible. With the
   default `high_risk_requires_two_key: true`, high/critical still require the
   two-key `adversarial-merge-requested` + `operator-approved` turn. When the
   operator explicitly sets `high_risk_requires_two_key: false`, high/critical
   become AMA single-key eligible only if the concrete class is also present in
   `risk_classes`; final-hammer review-cycle exhaustion does not waive a
   missing high/critical allowlist entry.

### 2a. HHR harness-fallback (codex-capped hammer → available harness)

ITP-14: when `oauth.identity_token_pools.hammer` or `hammer-claude` is declared,
resolve the canonical role through the shared account-selection owner before
legacy fleet routing. Declare corporate then primary under the current static
policy. Fresh account refusal advances inside that role's pool; unknown evidence
holds. Fresh pool exhaustion can use only a declared eligible cross-family hammer
role. Legacy `hammer-corp` fallback entries represent same-role overflow and are
ignored on this path; the existing `hammer-claude` edge remains. Never substitute a
builder for a hammer. `harnessResolution.accountProposal` is diagnostic evidence;
`hq dispatch` revalidates and acquires the actual account lease, keeping registry
entitlement/tools/budgets and every exact-head merge gate unchanged. Failed owner
reads hold without using the legacy cached fleet snapshot. Undeclared roles and
explicit legacy corporate requests retain the compatibility behavior below.
Enrollment, deployment and service changes require the ITP-19 operator step.


GRK-12 reserves the `hammer-grok` routing name without static or seed registration.
The legacy closer selector and domain `mergeAuthority.workerClass` and
`workerClassFallback` selections refuse with
`grok-closer-pending-merge-authority-v2`, even with its flags enabled.
Domain primary/fallback selections are validated during domain loading, before
poll phases; the policy resolver also checks supplied fallback configurations.
The pending-v2 refusal checks both scalar and array fallback declarations,
including whitespace-padded selectors.
The Agent OS Python/shell loader and parity-fixture companion must merge before
the submodule pointer bump. Before restarting daemons, the operator confirms
that effective host/local config has no legacy `hammer-grok` closer pin; see
the [remediation deployment contract](follow-up-runbook.md#remediator-fallback-order-remgemini-01)
and [GRK-12](changes/GRK-12.md). Offline source checks do not confirm live config.
The strict primary/fallback config enums do not recognize it until GRK-17.
Keep the closer cell and live receipt pending v2; GRK-17 adds the Merge
Authority v2 executor after the MLR cutover using the v2 queue-closer prompt.

The default closer `worker_class: hammer` runs on the **codex** (OpenAI OAuth)
harness. When the codex OAuth quota is exhausted after the re-hammer loop
uses the weekly cap, the hammer cannot spawn at all — `hq dispatch
--worker-class hammer` provisions a worker that dies on the cap, so settled PRs
never close even though hammer-merges-under-its-own-lease (MSM-01) is deployed.

`worker_class_fallback` protects this path automatically. At each closer launch
the dispatcher reads the HHR fleet-quota provider-state
(`hq fleet quota status --json`, the same authoritative classifier the
reviewer/remediator quota-hold path uses). If the configured `worker_class`'s
provider is **authoritatively grounded** (`exhausted`/`suspended` — never a
`degraded`/`unknown` guess), it dispatches the closer on the first
`worker_class_fallback` entry whose provider is *not* also grounded, preserving
the closer's terminal-remediation + merge-under-lease behavior (only the
physical `--worker-class` harness changes; the prompt, trailers, and audit
provenance still key off the configured logical class). It emits a loud
`ama_closer.harness_fallback` audit log + operator alert with `provider`,
`from`, and `to`.

- **Bounded quota evidence (HAMMERQUOTAREAD-01):** each launch tries the live
  read with the shared retry reader: 20 seconds initially, then up to two
  5-second retries for transient errors, with 250 ms and 1-second delays.
  Awaited retry delays keep standalone callers alive until the read settles.
  Successful parsed reads atomically refresh
  `data/ama-closer-quota-snapshot.json` under the dispatch state root. A failed
  or unreadable live read may reuse that payload only while its original read
  time is less than ten minutes old. Cached use never renews its timestamp.
  The resolver result and AMA audit's `harnessResolution` record
  `evidenceSource` (`live` or `last-good-snapshot`), `evidenceAgeMs`, and
  `evidenceReadAt` (epoch milliseconds); cached use also records `liveReadReason`.
  Cache write failures preserve successful live routing. Missing, corrupt,
  future-dated or expired caches cannot admit a launch.
- **Auto-revert:** live resolution re-runs every launch. When codex recovers to
  `ok`, the next successful live read returns to the configured primary without
  a manual flip. During a status outage, cached routing can persist for the
  bounded snapshot window.
- **Default:** `[hammer-claude]`, applied by the code-level schema default — the
  protection is **on automatically with no config edit**. The order is honored
  left-to-right; a fallback whose provider is also grounded is skipped.
  Explicitly pinning `worker_class_fallback` in the shared `config.local.yaml`
  (e.g. to reorder or to set `[]` to disable) additionally requires the
  companion `platform/agent-os-config` Python schema key, which is a tracked
  follow-up; until it lands, the shared Python loader would reject an explicit
  `worker_class_fallback` key (fail-loud, never silent). The default protection
  needs neither.
- **Domain declaration:** every `domains/*.json` `mergeAuthority` block
  declares `workerClassFallback: ["hammer-claude"]` (`code-pr`,
  `code-pr-security`, `research-finding`). `resolveMergeAuthorityConfigFromDomain`
  (`src/domain-policy.mjs`) lets the domain value replace the loader default
  unless the operator set `roles.adversarial.merge_authority.worker_class_fallback`
  through `local:`, `env:`, or `cli`, so a domain value is effectively the
  fleet default. A coding-only class such as `claude-code` cannot accept the
  `merge` task kind and must never appear there; `test/domain-policy.test.mjs`
  asserts every domain fallback is a hammer class. Explicit operator overrides
  still take precedence. This is a role declaration, not a temporary
  provider-outage pin.
- **Unknown evidence:** automatic Codex routing and the corporate Claude pin
  hold when no usable live or cached status exists. Other pinned/non-Codex
  paths retain their existing fail-open behavior. Holds return
  `harness-hold:<resolver reason>` plus `holdReason`, and the AMA audit records
  a `deferred` attempt with the same reason. A genuine exhausted fallback set
  retains `all-fallbacks-grounded`. Alert transport failures remain best effort.
- **Resolver exceptions:** the closer uses only the persisted quota snapshot.
  A grounded primary selects the first fallback that passes hard and soft
  quota screening. If the fallback set is exhausted, the attempt defers as
  `all-fallbacks-grounded`. If the snapshot is missing, unreadable or stale,
  a tracked primary defers as `harness-hold:harness-fallback-resolver-error`.
  The `ama_closer.harness_fallback_resolver_error` warning records the decision
  and the resolver error. This recovery path does not check model-only caps.
- **Alert debounce ownership:** fallback operator alerts are debounced by
  fleet-wide condition under `data/ama-harness-fallback-alerts/`. Native writes
  are allowed only when the caller UID matches the canonical owner of the
  existing alert directory, the shared `data/` directory, or the repo root before
  either exists. Cross-user callers must write through `sudo -A -H -u <owner>` so
  a restricted hammer worker cannot first-create shared debounce state and lock
  out the daemon. The directory is maintained as setgid group-writable (`02775`)
  and records as group-writable (`0664`); failures still fail open and only
  affect debounce suppression, not closer dispatch.
- **Scope:** this protects the AMA closer/hammer path (the one that stalls PR
  closure fleet-wide). Extending the same harness-fallback to the dag-walker's
  ticket dispatch is a documented follow-up, not built here.
- **Merge-agent fallback (CLOSERREUSE-01):** the merge-agent resolves
  `roles.merge_agent_worker_class` through the same resolver and the same
  `worker_class_fallback` list (`src/merge-agent-harness.mjs`), so the watcher's
  AMA recovery fallback dispatches `hammer` as `hammer-claude` while
  openai/oauth is grounded. Unlike the closer, it never dispatches a grounded
  class: fallback candidates are screened on soft as well as hard grounding
  (`screenSoftGroundedFallbacks`), and with no ungrounded fallback it returns
  `dispatch-deferred` with reason `merge-agent-harness-grounded`, and the next
  tick resolves again. Each deferral is recorded per (PR, head) under
  `data/follow-up-jobs/merge-agent-harness-deferrals/` (first seen, count), and
  one that outlives 30 minutes logs `merge_agent.harness_grounded_deferral` at
  warn level once. A dispatch clears the record. An unreadable quota status
  still keeps the configured class.

### 2b. HAMASYNC-01 background hammer dispatch

HAMLANE-01 keeps final-review hammer ownership in the active lane even when the
NOT CONVERGED gate requests an operator decision. A genuine safety or operator
hold still uses the operator-blocked cadence and alert path.
Pending results preserve the named operator hold and safety evidence (including
`needsOperator`, draft, retry/lifetime cap and label holds); they never mark the
hammer route active while that hold applies. Ordinary pending results omit
closure details to keep submission/settlement changes out of lane fingerprints.

Background submissions persist [retry intent](data-model/ama-hammer-background.md)
before launch. On the first adoption phase after a watcher restart, matching-head
intents bypass lane backoff and receive handler priority. The normal closer
rechecks all live guards and deduplicates any launch that already succeeded.
Restart priority and recovery logging run once per watcher process/root. Handlers
deferred by the first phase's budget can still bypass lane backoff on a later
normal scheduling pass while their intent remains. Confirmed dispatch or an
existing `ama-closer-launch-in-progress` retires that head's interrupted intent:
the closer ledger and lease own subsequent reconciliation. An operator/safety
hold also retires intent before recording operator-blocked cadence.
Confirmed `pr-terminal` reconciliation removes the PR's intent even when it
belongs to a superseded head, so closed or merged PRs leave no abandoned intent.

This is a v1 bug-fix/operational mitigation under the freeze above, not a new
merge authority lane. The MSM decision tree is unchanged: a PR that needs the
hammer still goes through `maybeDispatchAmaCloser`, the same closer lease,
dispatch record, retry cap, prompt, and merge-under-lease contract. Only the
posted-review watcher phase's wait behavior changes.

Posted-review scheduling uses four concurrent handlers, with no deployment
knob. Priority probes share the phase budget and use at most thirty seconds
(or half the phase budget, if smaller), with ten seconds per read. They promote
lane-due settled approved or comment-only reviews on the current head with green
CI and no pending remediation ahead of ordinary handlers. The no-progress lane
is previewed without advancing skip counters before any readiness probe;
handlers still in backoff incur no readiness GitHub read, with one exception
(CIWAITLANE-01): a settled PR in plain slow-lane backoff whose lane ledger
records `wait-for-CI` by actor `ci` for the current head gets the same bounded
candidate read. The preview decision carries that action from its existing
ledger read; both ledger and action heads are compared case-insensitively.
When that read shows the wait's blocker cleared (checks no
longer pending, or mergeability computed for `mergeability-unknown`), the
scheduler admits one walk for that observed signal and the handler reuses the
read. Pending CI stays deferred, and the same cleared signal cannot admit twice
on one head. A recorded CI wait is not a hammer route, so it keeps ordinary
backoff rather than walking every tick. Merge readiness is otherwise an
ordering hint only and cannot bypass lane backoff. The scheduler accounts for
skips once per tick, and explicit wakes and the idle-lane floor retain their
existing admission rules. Budget-deferred
handlers retain their order at the front of the next tick; explicit wake
priority and positive retry holds keep their existing meaning. Priority is
scheduling evidence only: the probe reads a snapshot without performing hold
actions. Normal review, stop-hold, lease, current-head and merge gates still
decide every action. A snapshot read is reused for at most
ten seconds on its matching head; older candidates are read again. Immutable
commit/tree/blob and exact-SHA comparison reads are shared within a tick;
mutable PR, base, review, label and dispatch-time reads remain fresh. Failed or
aborted reads are not retained as successful evidence.
Readiness probes use the adoption phase's injected `execFileImpl` executor,
including the normal candidate snapshot read and its abort signal.

NOPROGRESSRESET-01: a changed build/config generation resets lane scheduling
at startup while retaining prior counters in bounded history. This deliberately
clears fingerprints: an unchanged, formerly slow self-resolving PR receives a
baseline walk plus up to three unchanged walks at the default cap before it
returns to backoff. A deploy can therefore produce a bounded burst across parked
PRs; the phase budget and four-handler concurrency ceiling still apply. A
same-head, same-fingerprint operator alert stays debounced across this reset.
Actual decision changes and explicit operator wakes retain their alert resets.
Startup hashes code lazily, follows symlinks with cycle detection and skips absent
optional bin/domain/prompt roots. Identity failures warn and skip generation
reset; lane-list faults skip the reset, and per-ledger write faults preserve
that ledger while continuing the rest. None prevents watcher startup.
Failed or null-result walks absorb current-head local daemon decline evidence
and consume the decision-reset cap without forgiving prior scheduling debt.
Resource/rate-limited walks observe that decision baseline without charging
no-progress ticks. A changed park cannot keep admitting failed walks every tick.

Timed-out handler work keeps its concurrency slot until it actually settles.
Deferrals caused by those occupied slots are reported as `in_flight_deferred`,
separately from phase-time exhaustion (`budget_deferred`); both retain next-tick
priority. Changes-requested reviews keep ordinary ordering and are excluded
from `merge_ready_handled`.
The hammer capacity census through dispatch-intent publication is serialized
within the watcher process so concurrent evaluations cannot all claim the last
launch slot. The slow dispatch acknowledgement remains outside that section;
the existing hammer launch cap and per-PR leases still apply.

Each tick logs `merge_ready_handled` and
`ama.final_review_to_hammer_launch.summary` with `samples`, `p50_ms` and `p95_ms`.
Percentiles use confirmed launch acknowledgements in a bounded process-local
24-hour window, including background completions between ticks. An empty
window reports null percentiles; a restart starts a new window. After deployment,
SRE should verify p95 remains below ten minutes with a roughly 25-PR backlog
and compare review settlement with hammer requests to check the one-tick target.
This observation requires host traffic and is not established by offline tests.
Offline tests clear the window with
`resetFinalReviewHammerLatenciesForTesting()` during setup and teardown.

The optional adapter's Node read seam uses the per-kind CLI subcommands in
`ADAPTER_READ_COMMANDS` (`src/github-adapter-client.mjs`), with `--number` for
PR references. Review head/author filtering stays local; review context combines
`pr-state` with `issue-comments`. Current `pr-state` lacks mergeability, so full
rollup/mergeability reads retain their existing fallback. Label events without
head-scope evidence also retain the authoritative timeline fallback.
Adapter CLI versions that lack a subcommand return structured `unsupported_command` evidence;
subprocess failures are classified as `exec_error`, and API telemetry does not
store the error message. After that specific capability refusal, the watcher
logs that it is skipping the unsupported read transport for the rest of the
tick and uses its existing fallback. Only that subcommand (including logical
kinds sharing it) is skipped; other reads remain available. Every new tick probes again. Transient, authentication,
timeout and unstructured failures do not disable the transport, and writes
retain their existing path. Incomplete envelopes cannot become successful reads.
Nested `withGitHubAdapterReadTick` calls share the enclosing tick's capability
cache; only the outermost call clears it on exit.

For each confirmed final-round hammer launch, the watcher emits structured event
`ama.final_review_to_hammer_launch` with PR/head identity, `postedAt`,
`launchConfirmedAt`, `latencyMs`, and `launchRequestId`. Confirmation is the
successful dispatch acknowledgement; the duration includes time spent waiting
for the lane, queue, restart recovery, and dispatch. It does not measure worker
boot time. Missing or invalid posted timestamps do not fabricate latency.
The event always includes `headSha`: the target remediation SHA, falling back to
the review-state head, then the dispatch context's reviewed SHA, or `null` when
none is available.

The control is `watcher.ama_hammer_dispatch_mode`, with env override
`AGENT_OS_WATCHER_AMA_HAMMER_DISPATCH_MODE` and legacy alias
`ADVERSARIAL_AMA_HAMMER_DISPATCH_MODE`:

| Mode | Contract |
|---|---|
| `inline` (default) | The posted-review phase awaits the hammer `hq dispatch` attempt within its handler; up to four posted-review handlers run concurrently. This is the historical dispatch mode and the fail-safe fallback for missing, unreadable, or unknown config values. |
| `background` | The posted-review phase submits the hammer dispatch to the in-process AMA hammer background queue and immediately returns retained ownership (`ama-pending`) with reason `ama-closer-dispatch-backgrounded`. The watcher retains ownership until the closer gates return an outcome; a scoped operator label does not skip that evaluation. The background run calls `maybeDispatchAmaCloser` with the same closer args, detached from the posted-review step deadline. |

The queue is process-local, bounded, and keyed by PR@head
(`<owner>/<repo>#<pr>@<head>`). It starts hammer `hq dispatch`
subprocesses at the configured floor (default three), scales with eligible entries
up to the domain ceiling, runs eligible waiters FIFO, and coalesces duplicate
submissions for the same PR@head while one is queued or running. Different heads
of the same PR run serially because they share a worker worktree. The closer
also checks active dispatch records for the same PR at any head before launch;
its configurable capacity limit counts active launches for other PRs only.
`watcher.ama_closer_max_concurrent_launches` is read when the process-local
queue is first created, so changing this limit requires a watcher restart.
When a queued entry gets a slot, the watcher fetches the live PR state,
head, draft flag, and mergeability before calling the closer, and names what
blocked it without launching a hammer (COMMENTCLOSE-01): a closed or updated PR
yields `background-pr-state-changed`, a draft yields `background-pr-draft`, a
PR whose normalized mergeability (`mergeable` plus `mergeStateStatus`, where
`UNKNOWN`+`CLEAN` counts as `MERGEABLE`, because the hammer re-reads
mergeability itself) is still `UNKNOWN` yields
`background-pr-mergeable-unknown` only after bounded same-cycle sampling with
`resolveMergeabilityWithSampling`: three total probes by default, 2.5 seconds
between reads, using the existing mergeability sample constants. Each re-read
checks open state, draft flag, and the target head; closed, draft, or moved-head
reads stop sampling and refuse dispatch. `MERGEABLE` and `CONFLICTING` readings
can dispatch in the same cycle. Sampling holds the background queue slot for
up to two additional sleeps (five seconds by default) and two live fetches, so
a queue saturated with UNKNOWN heads can delay other hammer launches.
Any other state that is neither `MERGEABLE`
nor `CONFLICTING` yields `background-pr-not-mergeable` (with the observed
`mergeable` value), and an unreadable live state yields
`background-pr-state-unavailable`. A `CONFLICTING` PR is not blocked here: it
reaches the closer, whose hammer resolves the conflict (DIRTYOWN-01). These
results are retained for the next tick to apply through the normal inline
result path. A state change, an `UNKNOWN` mergeability, or an unmergeable PR
retries after 30 seconds; a draft routes to the operator-blocked lane with
`operatorReason: pr-is-draft`, because nothing in the pipeline marks a PR ready
for review, and its operator alert says the PR is a draft. A settle-log failure cannot
leave an unhandled background promise rejection.

When a run settles, the queue keeps its outcome for that PR@head (at most 256
outcomes, dropped after an hour). Safety refusals are consumed once too, so
removing a hold or applying same-head two-key evidence lets the next submitting
tick re-evaluate it. Repeated primary-change refusals still reach the closer's
three-observation SEV1 page threshold; replay does not replace an observation.
The next tick for that PR@head **applies the
outcome instead of submitting again**: the result goes through the same handling
as an inline call. A terminal rejection from the closer's own gates (hammer retry
cap, structural ineligibility) or a thrown error (`ama-dispatch-failed`) reaches
the watcher exactly as it would inline, one tick later, so the merge-agent
fallback and alerting are still reachable. An exhausted remediation round
remains `success/remediation-stopped` on the adversarial gate with an
operator-decision alert. It is not projected as `hammer-pending` merely because
the round cap was reached: AMA enablement, structural holds, and hammer dispatch
caps are checked by the closer before any hand-off. A refused hand-off remains
operator visible and follows normal no-progress backoff. In steady state a
PR@head alternates
between a submitting tick and an applying tick, and the tick after that may
submit again only if the normal closer logic still allows it. The durable
guards remain the safety boundary: `maybeDispatchAmaCloser` checks for an active
same-PR launch, writes
`state: dispatching` and acquires the per-PR closer lease before shelling out,
and later ticks see that active dispatch/lease as
`ama-closer-launch-in-progress` instead of launching a duplicate closer.

Expected watcher logs:

```text
[watcher] AMA hammer dispatch started in background for <repo>#<pr>@<head>; posted-review phase continues
[watcher] AMA hammer dispatch queued in background for <repo>#<pr>@<head>; posted-review phase continues
[watcher] AMA hammer dispatch in-flight in background for <repo>#<pr>@<head>; posted-review phase continues
[watcher] AMA hammer background dispatch settled for <repo>#<pr>@<head>: dispatched=<true|false> reason=<reason> [reasons=[<r1>,<r2>,...]] elapsed_ms=<n>
[watcher] AMA hammer background outcome applied for <repo>#<pr>: dispatched=<true|false> reason=<reason> [reasons=[<r1>,<r2>,...]]
```

When the closer's result carries a `reasons` array, both lines print it
(DIRTYOWN-02). A `reason=not-eligible` always has one, so the log names the
eligibility gates that refused the hammer, for example
`reasons=[pr-not-mergeable,stale-review-head,verdict-not-settled-success,non-blocking-findings-present,ci-not-green]`.

Validation after enabling `background`:

```bash
# Confirm the watcher is reading the intended mode. Unknown/unreadable values
# fail safe to inline and log "watcher.ama_hammer_dispatch_mode unreadable; using inline".
AGENT_OS_WATCHER_AMA_HAMMER_DISPATCH_MODE=background npm test -- test/ama-hammer-background-dispatch.test.mjs

# On a live closeout, watch for the PR@head key and retained ownership. The
# watcher writes to its launchd StandardOutPath file, not the unified log, so
# `log stream` shows nothing:
tail -F ~/Library/Logs/adversarial-watcher.log | grep --line-buffered "AMA hammer"
```

For a live PR that needs hammer closure, the first tick should log `started` or
`queued` and the posted-review row should retain ownership as `ama-pending`
instead of blocking the whole serial closeout phase on `hq dispatch`. A
subsequent tick for the same PR@head while the dispatch is still waiting for a
slot logs `queued`, and while it runs logs `in-flight`; neither creates a second
closer launch. The first tick after it settles logs `outcome applied` and returns
the closer's own result: a hammer that launched, or a rejection the watcher then
handles as it would inline.

2. Bounce the dispatch daemon per the standard procedure:

   ```bash
   hq dispatch drain --timeout 30m
   DISPATCH_LABEL=gui/<uid>/ai.laceyenterprises.cwp-dispatch-daemon.<account>
   for delay in 0 2 5; do
     [ "$delay" -eq 0 ] || sleep "$delay"
     launchctl kickstart -k "$DISPATCH_LABEL" && break
   done
   launchctl print "$DISPATCH_LABEL" | grep -E 'label =|state = running'
   hq dispatch resume --epoch <epoch-from-drain>
   ```

   Do not resume the queue until the `launchctl print` check shows the
   expected label and `state = running`. If every `kickstart` attempt
   fails or the daemon never returns to `running`, stop here and fix the
   launchd state before resuming traffic.

3. Bounce the adversarial watcher using the label from the installed plist.
   Locate the watcher plist in the runtime account's `Library/LaunchAgents`
   directory. Use the account configured for AMA and merge-agent dispatches.

   ```bash
   WATCHER_PLIST='<absolute path to the installed watcher plist>'
   WATCHER_LABEL=$(/usr/libexec/PlistBuddy -c 'Print :Label' "$WATCHER_PLIST")
   WATCHER_TARGET="gui/<uid>/$WATCHER_LABEL"
   for delay in 0 2 5; do
     [ "$delay" -eq 0 ] || sleep "$delay"
     launchctl kickstart -k "$WATCHER_TARGET" && break
   done
   launchctl print "$WATCHER_TARGET" | grep -E 'label =|state = running'
   ```

   The watcher reads `cfg.roles.adversarial.merge_authority.enabled` on
   every tick via the cached config loader — no in-process state. Do not
   proceed until the `launchctl print` check shows the expected label and
   `state = running`; otherwise the old process may still be serving the
   stale config you were trying to replace.

### 2c. SINGLEREVIEW-01 one review round for super-small PRs

Operator decision (2026-09-29): a super-small PR gets exactly one adversarial
review. That review is the final round. It runs on the `reviewer.last.md`
lenient bar, which still keeps data corruption, secret leakage, security
regressions and broken contracts blocking.

- **No findings.** The normal clean path (`no-remediation-required`).
- **Findings.** The follow-up job is stopped `max-rounds-reached` with no
  remediation worker and no re-review, and the existing ROUNDCAP / terminal
  hammer handoff closes the PR. This includes a `Comment only` verdict with
  non-blocking findings: the single review replaces the comment-only
  final-round worker, so the hammer owns those findings too. Security-surface PRs never reach this lane,
  because they are refused below and queue for Argus as before.

**What counts as super-small.** Either of these:

- ≤`max_changed_lines` changed lines AND ≤`max_files` files, on any path; or
- docs/tests-only within the slim-review limits (20 files / 400 lines), while
  `docs_tests_follow_slim_limits` is on.

**What never qualifies:**

- the gate-keeper surface:
  - `src/{watcher,reviewer,review-state,process-group-spawn,reviewer-reattach,reviewer-cascade}.mjs`;
  - `src/kernel/`, `src/adapters/`;
  - launchd templates and `.plist`, `scripts/`, `bin/`;
  - the `tools/adversarial-review` submodule mount and `.gitmodules`;
- any submodule pointer bump (a gitlink: mode `160000` or `Subproject commit`);
- any rename, copy or file-mode change. Every path rule also runs against a
  rename's pre-image path;
- migrations (`alembic/`, `migrations/`, `versions/*.py`, `*.sql`);
- secret, credential and auth paths;
- sensitive surfaces from `security-surface-classifier.mjs`, and any other
  trigger that classifier reports, including a bot author (Dependabot,
  Renovate, `github-actions[bot]`): refused as `bot-author`;
- dependency manifests;
- `.github/workflows/`;
- any `ADVERSARIAL_REVIEW_SLIM_DENY_PREFIXES` prefix;
- a PR labelled `operator-approved: full-review`.

Anything unknown also means normal rounds: an unreadable config, or a diff
with any `diff --git` header the parser cannot read (quoted Git paths are
decoded, so a quoted protected path is still classified). One unreadable
header refuses the whole PR as `changed-files-unknown` rather than classifying
the files that did parse. The lane applies only to what would have been the PR's *first* review;
a PR already in the round loop never enters it.

**How it rides the existing budget.** There is no second counter. The job is
created with `remediationPlan.currentRound = maxRounds` (the tier budget),
and the decision is recorded on the job as `singleReview`. The remediation
ledger then counts that stop as `maxRounds` completed rounds, which gives two
things:

- the terminal Hammer's "the remediator had a turn" check passes;
- a later author push that is still super-small is re-reviewed once at the
  `last` stage, the same as any budget-exhausted PR, instead of earning a fresh
  budget.

A later push that makes the PR's full diff no longer qualify voids the credit.
For example, a small first push followed by a change to `src/watcher.mjs`. The
reviewer re-classifies every non-`first`-stage review. When the PR no longer
qualifies, it writes
`data/follow-up-jobs/single-review-voids/<domain>--<repo>-pr-<n>.json`. The
ledger then stops counting the earlier single-review stop, the review re-stages
(normally to `first`), and the PR gets its normal tier budget. The reviewer log
shows
`single-review: voided <repo>#<n> credit — head no longer super-small (<codes>)`
and `Effective prompt stage for <repo>#<n>: …`.

If the void marker cannot be written after 3 attempts, the reviewer logs
`[reviewer] Unhandled error: Error: single-review credit void did not persist for <repo>#<n>; refusing to review until it does`
and exits non-zero before dispatch. The watcher retries the pass. Fix the
`data/follow-up-jobs/single-review-voids/` write failure, for example
permissions or a full disk. A stopped single-review job still counts after the
stopped-job archive sweep moves it to `stopped-archived/`.

Knobs, all under `roles.adversarial.single_review`:

| Key | Default | Effect |
|---|---|---|
| `enabled` | `true` | `false` restores normal rounds for every PR. |
| env `ADVERSARIAL_REVIEW_SINGLE_REVIEW_ENABLED` | unset | `false`/`0`/`off` disables the lane, and `true`/`1`/`on` enables it. It overrides `enabled`. **Use this as the kill switch** until the key below is registered in every loader. |
| `max_changed_lines` | `50` | Changed-line ceiling for the any-path rule. |
| `max_files` | `5` | File ceiling for the any-path rule. |
| `docs_tests_follow_slim_limits` | `true` | Docs/tests-only PRs qualify up to the slim limits. |

These are registered in the adversarial-review JS loader only. Do not set them
in `config.yaml` until agent-os lands the matching keys in:

- the Python `schema_v1`;
- `env_aliases.py`;
- the shell `SHELL_ALLOWED_KEYS`.

Until then the defaults apply.

Diagnose from the reviewer log:

```bash
grep 'single-review:' <reviewer log>
# [reviewer] single-review: super-small owner/repo#123 super-small (small-change; 2 file(s), 12 changed line(s)) — first review is final; prompt stage=last
```

The follow-up job carries `singleReview` and, once claimed, a stop reason that
begins `single-review: super-small PR; the first review was the final round`.
The `review_mode_selected` latency row's payload carries `singleReview` too. The
reviewer-pass reaper reads it back when it re-queues a posted review whose
reviewer died.

---

## 3. Validating cutover

### GitHub review-state contract

The reviewer keeps its body-level verdict vocabulary (`Request changes` or
`Comment only`) separate from GitHub's submitted review event. An exact-head
review with both structured finding sections present and empty is submitted as
GitHub `APPROVE`, so `reviewDecision` and downstream merge authority receive an
explicit clean signal. `Comment only` with any non-blocking finding remains a
GitHub `COMMENT`, and any blocking finding remains `REQUEST_CHANGES`. Missing or
unparseable finding sections fail closed to `COMMENT`; they are never promoted
to approval.

Cut a low-risk test PR (any work that would normally trip the
adversarial-review path, e.g. a docs-only change with a worker-class
title prefix matching the configured class — `[codex]`, `[claude-code]`,
`[hammer-claude]`, or `[gemini]`). Expected sequence (substitute `<configured-worker-class>`
with the value of `roles.adversarial.merge_authority.worker_class` from
your CFG; supported values are `codex`, `claude-code`, `hammer`,
`hammer-claude`, and `gemini`, and the reviewer/closer identities follow whatever class you
configured, NOT a hardcoded `codex`):

1. Worker opens PR with `[<configured-worker-class>]` prefix.
2. Adversarial-watcher posts the cross-class reviewer review
   (`claude-reviewer-lacey` for `[codex]` builders,
   `codex-reviewer-lacey` for `[claude-code]` builders — settled-
   success: `Approved` or clean `Comment only` with known-zero blocking
   findings and, in default strict mode, known-zero non-blocking findings).
3. **AMA closer dispatches within 1 watcher tick** instead of
   merge-agent. Verify via `hq dispatch status <lrq>` — `workerClass`
   matches `<configured-worker-class>`, `task-kind` is `merge`,
   `completion-shape` is `decision-only`, `project` is
   `adversarial-merge-authority`.
   The dispatch args include `--priority critical` only for a finding-free
   mechanical validate-gate-and-click close whose remaining gate is pending
   required CI. HAM terminal-remediation closes for findings, red CI, or
   mergeability repair dispatch with `--priority normal`.
   For a Gemini cutover, the validation is specifically
   `hq dispatch --worker-class gemini --task-kind merge --completion-shape decision-only ...`,
   and the closer provenance trailer below must read
   `Closed-By: gemini-closer (adversarial-pipe-mode)`.
   Also verify the closer workspace repo set. For a PR whose repo basename is
   not `agent-os`, `workspaceRepos` must include both the PR repo basename and
   `agent-os` because the closer runs Agent OS AMA tooling and writes the audit
   under `$HQ_ROOT`. For an `agent-os` PR, `workspaceRepos` must contain
   `agent-os` only once; the closer must not duplicate the primary repo via an
   additional workspace entry.
   When a closer attempt reaches a retryable or terminal state, the watcher
   polls the session ledger for token usage once using the configured bounded
   rollup delays. If no `worker_run` token row appears by then, the watcher
   records the `reviewer_passes` closer row with empty token fields and
   `metadata_json.tokenUsageUnavailable=true`, then advances to retry or
   completion handling. `waiting-for-tokens` is therefore only a transient
   within the local poll window, not a durable operator state.
   Each launch's closer row is recorded once, and an error while recording it
   never fails the closer decision (see "A hammer that died of an
   infrastructure cause" below).
4. The closer's prompt logs the gh CLI invocation:
   `gh pr merge <prUrl> --match-head-commit <sha> --<merge_method>`.
5. After the PR closes, verify the §4.4 trailers on the target branch in the
   configured deploy checkout:

   ```bash
   git -C "${AGENT_OS_DEPLOY_CHECKOUT:?Set the deploy checkout path}" log --format=%B -1 <mergeSha> \
     | awk -F: '
         /^(Closed-By|Reviewed-By|Risk-Class|Eligibility-Reason|Eligibility-Trace):/ {
           counts[$1]++
         }
         END {
           required["Closed-By"]=1
           required["Reviewed-By"]=1
           required["Risk-Class"]=1
           required["Eligibility-Reason"]=1
           required["Eligibility-Trace"]=1
           for (key in required) {
             if (counts[key] != 1) {
               printf "%s count=%d\n", key, counts[key]
               bad=1
             }
           }
           exit bad
         }
       '
   ```

   Expected output: nothing. Any printed `count=` line means a required
   trailer is missing or duplicated.

6. Audit JSON record at
   `$HQ_ROOT/dispatch/audit/adversarial-merge-authority/<repo>-pr-<n>-<headSha>.json`
   has terminal `status: "succeeded"`, and the latest attempt shows a
   successful merge outcome even if earlier attempts deferred or retried:

   ```bash
   jq '
     .status == "succeeded"
     and ((.attempts // []) | length > 0)
     and ((.attempts[-1].outcome // "") == "succeeded")
   ' \
     "$HQ_ROOT/dispatch/audit/adversarial-merge-authority/<repo>-pr-<n>-<headSha>.json"
   ```

   Expected output: `true`.

7. The session ledger has the merged completion signal:

   ```bash
   # Use the host's normal ledger inspection surface. The row must match
   # repo, pr_number, and signal_kind='merged'.
   ```

   The watcher treats this row as the authoritative "closer is done" signal.
   The row's `head_sha` is producer evidence, not necessarily the PR head:
   Agent OS currently records the merge commit SHA for merged completions.
   `hq dispatch status=succeeded` and the AMA audit JSON's
   `status: "succeeded"` are observations, not sufficient completion proof on
   their own. If those terminal observations exist but the merged row is
   cleanly absent, the watcher first requires repo-level merged producer
   evidence. With that evidence, it records `unverified-terminal-success`,
   releases the stale terminal hold, and can re-dispatch the closer within its
   retry bound. If the ledger read itself is unknown — missing target/table, no
   repo-level merged producer evidence, SQLite lock, psql/TLS failure, or
   another read error — the watcher retains the existing hold for that tick and
   waits for a healthy read instead of launching another closer.

If any step fails, drop into §6 (diagnostic playbook).

---

## 4. Rolling back

The cutover is fully reversible per SPEC §6 AC#9.

1. Edit `config.local.yaml`:

   ```yaml
   roles:
     adversarial:
       merge_authority:
         enabled: false
   ```

   To disable only HAM terminal-remediation while keeping the daemon clean-merge
   path available for fully clean PRs, set
   `roles.adversarial.merge_authority.hammer_lifetime_ceiling: 0`. The watcher
   then skips hammer dispatch without entering the lifetime-exhaustion alert
   path, and daemon clean merges continue to use their independent retry budget.
   To roll back only HAMASYNC-01 background dispatch while keeping hammer
   closure enabled, set `watcher.ama_hammer_dispatch_mode: inline` or unset
   `AGENT_OS_WATCHER_AMA_HAMMER_DISPATCH_MODE`; unreadable or unknown values
   also fail safe to `inline`.

2. Bounce the dispatch daemon + watcher (same commands as §2 steps 2-3).

   Apply the same bounded `kickstart` retry and `launchctl print ... state = running`
   verification before `hq dispatch resume`. A rollback is not complete
   until both services are confirmed healthy on the new config.

3. The next settled-success closure routes back to the merge-agent
   path (SPEC §4.8).

4. **No state cleanup required.** Existing AMA lease files
   (`data/ama-closer-leases/<repo>-pr-<n>-<head>.json`), audit JSONs
   (`$HQ_ROOT/dispatch/audit/adversarial-merge-authority/`), and the
   `data/follow-up-jobs/ama-closer-dispatches/` records all persist as
   audit trail. They do not affect post-rollback behavior.

---

## 5. Operator label reference

All labels are **head-scoped + attributable**. Stale (older-head)
label events are ignored. Single-operator hosts intentionally allow the
same login to supply current-head evidence for the scoped recovery paths
called out below; do not wait for a second human when the live contract
already accepts same-login evidence.

| Label | Effect | Author self-application |
|---|---|---|
| `operator-approved` | Bypasses the verdict gate. A `Request changes` review with current-head `operator-approved` becomes eligible. The structural hard gates (CI, branch protection, no remediation pending, no hard-stop labels, mergeability) still apply. On single-operator hosts, same-login current-head evidence is accepted when the event is attributable and fresh. | **Accepted** at single-operator scale when the evidence is current-head, attributable, and fresh. |
| `adversarial-merge-requested` | AMA-05. Bypasses the **risk-class gate only**. Required for unknown risk, and for high/critical unless `high_risk_requires_two_key=false` plus matching `risk_classes` membership makes that class single-key eligible. Does not bypass verdict, CI, branch protection, or hard-stop labels. | **Rejected.** |
| `adversarial-merge-blocked` | AMA-05. Blocks AMA closure unconditionally regardless of other eligibility. | **Accepted** (author may block their own PR). |
| `merge-agent-requested` | Existing. On AMA-enabled hosts, dispatches merge-agent as the current-head operator-fallback lane WITH the AMA-06A admit-gate bypass (`AMA_OPERATOR_MERGE_AGENT_OVERRIDE=true`). It also serves as the documented `merge-agent-stuck` recovery signal when the current-head evidence is attributable and the label is still present. The live contract is single-operator: the scoped current-head label is the authority, not a distinct non-author actor check. | **Accepted** when the evidence is current-head, attributable, and fresh, including same-login evidence on single-operator hosts. |

For the five other hard-stop labels (`merge-agent-skip`, `do-not-merge`,
`no-merge-hold`, `duplicate-family-hold`, `merge-agent-stuck`), see SPEC §4.2 #6. They block AMA
closure regardless of evidence except for the documented
`merge-agent-stuck` carve-out above, which requires current-head
`merge-agent-requested` evidence and does not accept `operator-approved`
as a substitute recovery signal. On the posted-review closeout tick, these
labels surface as the `operator-skip-label` gate reason and the handler returns
`skip-operator-skip`: open PRs stay owned but no daemon merge, hammer, or
merge-agent dispatch is launched. If GitHub reports the held PR is already
terminal (`merged` or `closed`), the watcher clears the no-progress lane and
drops ownership instead of retaining the hold forever.

Removing the last of `no-merge-hold`, `do-not-merge` and `merge-agent-skip`
creates a durable HOLDRELEASE-01 intent in `reviews.db`. The watcher verifies
live state, head and labels, then arms the existing review, remediation,
daemon clean-merge or hammer route without bypassing their gates or budgets.
Missing captured review bodies select a current-head re-review unless an active
remediation job already owns the head. Same-head failed reviews retain their
failure evidence and counters; ordinary retry and park gates own recovery.
If release-driven spawn freshness fails or a hold is re-applied after claim,
the unexecuted session restores its complete pre-claim state with a session
CAS, retaining the failure classification and retry gates for the next tick.
Release-routing errors log a warning and continue ordinary PR processing while
retaining the intent for retry. A live terminal PR settles the intent as
`pr-terminal`/`none` and ends that subject's tick. A moved head, unknown labels
or re-applied hold also ends the tick before gate projection and closeout;
ordinary processing resumes on the next discovery. The closer can
unlock a prior hammer stop on an exact-head release: removing a hold re-arms
a stopped hammer on an unchanged head, even when its stop was not hold-only.
Retry caps and every merge predicate still apply. Hold-only refunds
require explicit non-execution evidence and a launch ID. Current hammer audit
producers do not supply that evidence, so operators should not expect refunds
from them. See [Operator Hold Releases](data-model/operator-hold-releases.md),
[Hammer Stop Hold](data-model/hammer-stop-hold.md) and
[Hammer Retry Cap](data-model/hammer-retry-cap.md) for persistence and timing.

A follow-up worker can register a durable request for another pass through
ordinary review admission. The worker receipt cannot override delivered-review
ceilings or force a duplicate exact-head review. The posted-review handler
also admits pending re-review rows. Those rows are
held while the gate remains `review-queued`, `review-in-progress`,
`rereview-queued`, or otherwise non-success: reviewer delivery owns that state,
not AMA/HAM. The narrow exception is a head-change re-review whose latest
completed follow-up job carries a clean settled verdict for the current head;
that projects `review-settled-head-change-rereview` and lets closeout continue
without waiting for a redundant reviewer post. A missing job head fails closed.
The re-review reason must also name the current head: `current head is <sha12>`
for auto-refresh, `live=<sha>` for FSR-06B. The reason stays on the row after
its review posts, so a reason naming any other head, or a head whose review
has posted, is history and grants nothing (COMMENTCLOSE-02).

A recorded comment-only final-round push is resolved before that reason, so it
outranks even a live one. Suppose a posted row's reason still names the pushed
head: a re-review of that head was requested but never posted. The final
round's verdict then wins, the result carries `overrodeHeadChangeRereview: true`,
and the gate logs one
`[adversarial-gate] comment-only-final-round-overrides-rereview:` warning per
PR, pushed head and reason, naming the reviewed head, the pushed head and the
reason. Merge still waits on exact-head HAM validation. When you see this
warning and the skipped re-review must still run (an FSR-06B request, or one an
operator asked for), apply `adversarial-merge-blocked` before the hammer's
terminal validation, then request the re-review.

The eligible hammer wake recognizes that same recorded `workerPushedHeadSha`
for the reviewed head: `stale-head` alone does not suppress its wake after CI
turns green. Every other snapshot miss is retained. For an untenured PR, the closeout comment names
the hammer as the next owner, and no re-review is queued for this head. A tenured
changed head instead queues independent exact-head review with its remediation range. An
unrelated push remains `stale-head`; a round without a push keeps the ordinary
current-head wake rule. Verify after deployment that the next suppressed
comment-only worker push wakes and reaches the hammer on the first green-CI
watcher pass, without a manual re-review request.

CLOSERDEADLOCK-01: for untenured PRs, the watcher explicitly keeps completed comment-only
final-round push heads in the posted closer lane, suppressing stale-review
auto-refresh before reviewer admission. It matches the current head against
`findFinalRemediationPushJob` and requires a completed comment-only final round.
Rows already parked in `pending`, `pending-upstream` or `ci-blocked` recover on
the next normal watcher pass without a label: the existing request
compare-and-swap restores the job's original delivered review head only while it
is still the latest delivered review. Active reviewers and explicit review
recovery retain their existing behavior.

Each pass logs `owning lane=closer` with the PR and full head, and keeps the
normal closure observation due across unchanged review fingerprints. Pending CI
and deadline observations therefore keep reaching the closer; the first green
pass reaches the usual daemon/hammer decision. Blocking findings and all
exact-head validation, lease and dispatch caps remain enforced by that decision.
After deployment, verify the ownership log repeats while CI is pending and the
next green pass records the closer decision. No migration or operator label is
required.

#### Completed final remediation followed by main integration

The watcher keeps the posted-review lane across one direct, two-parent `main`
merge when the protected completed job binds the original Comment-only review
to the first parent and suppresses re-review of that publication. The original
reviewed head must be in the first parent's history. The open PR still has the
same repository, branch and base, `main` contains the second parent on its
first-parent history, and read-only Git replay reproduces the exact merge
tree. The latest submitted GitHub review must still be the job's source
review. Missing Git objects, ambiguous or unavailable review data, a changed
destination, later commits and additional merge edits use ordinary admission.

Look for `completed-final-remediation-main-integration` in watcher routing.
An already queued automatic request can return to the last delivered review
through the existing compare-and-swap. Explicit requests, active follow-ups
and reviewer claims retain their custody. Within one poll, closure reuses
the preflight for the same PR, integration head and reviewed head. Pending
CI retains observer ownership without repeating that proof. Before an inline
or background hammer launch, or a retry-cap builder launch, closure repeats
the proof against the live destination, base and latest submitted review.
`final-remediation-integration-changed` defers dispatch for a fresh poll.
An incomplete job record without a completion object is skipped while scanning
for valid candidates. Ordinary closure still checks source history, security,
findings and the merge lease. The completed job still records
the original published head, and the retry budget stays with that review.

A general HQ branch-push completion records publication and the worker's
re-review preference. The preference and an operator source-history wait
confer no scheduling authority. A stopped follow-up can supply separately
verified finding lineage under its own rules.

A proven comment-only final-round handoff also resumes when CI fails
(HAMREDCI-01), including when the reviewed head is stale, with or without
remaining non-blocking findings or strict non-blocking remediation enabled. The
hammer owns CI repair before exact-head green checks and merge; it does not need
a conflict to take ownership. This includes heads reported as
`BLOCKED`, `UNSTABLE` or `BEHIND`. Findings remain repair input; structural restrictions, hard-stop labels and
merge-lease rules retain their gates. Repair admission grants no merge waiver.
The hammer prompt already requires fixing failing checks before merge.

A proven final-round head that conflicts with base also reaches the hammer with
pending CI (DIRTYOWN-02), because it must rebase first. The conflict is proven
only from GitHub's raw signal (`mergeable=CONFLICTING` or
`mergeStateStatus=DIRTY`) beside the `pr-not-mergeable` gate. Non-conflicting
heads with only pending CI keep their existing bounded wait. A known rollup with
no external checks (empty or containing only the pipeline gate) gets the same
wait for initial CI registration; it remains non-green. The existing deadline,
measured from the proven push, restores retain-loop charging if CI never appears.
A conflicting head never gets the final-round CI-wait exemption from the
retain-loop cap. After
deployment, verify a proven final-round head with failed CI dispatches the
hammer on the next eligible watcher pass both with remaining findings and with
zero findings (including strict non-blocking remediation disabled). Verify an
empty external rollup waits without consuming retain attempts before the deadline
and counts again afterward. Merge requires check repair and terminal validation
to pass the exact-head merge predicates.

Normal `posted` rows are different. `stale-review-head`,
`blocking-findings-present`, and `verdict-not-settled-success` remain AMA/HAM
eligibility inputs, because the merge authority owns the evidence-specific
waivers for rebase coverage, trailer-only head moves, terminal remediation, and
operator-scoped approvals. The watcher must not hard-hold those posted rows
before `resolveMergeAgentCoexistence`.

---

## 6. Diagnostic playbook — the §4.4 state-machine outcomes

Every AMA close attempt produces an audit JSON entry at
`$HQ_ROOT/dispatch/audit/adversarial-merge-authority/<repo>-pr-<n>-<head>.json`.
The surface `status` is one of five values (SPEC §4.4):

| State | Meaning | Operator action |
|---|---|---|
| `in_progress` | Watcher created the authorizing record; closer is pending or running. Or `reconciliation.needsRepair=true` means the closer couldn't finalize the record. | None for short-lived `in_progress`. If `needsRepair=true`, the next watcher tick or audit-repair pass reconciles from fresh GitHub state without re-merging. |
| `deferred` | Closer's fresh predicate failed at re-run (e.g. head changed mid-flight, new comment added a blocker). Retryable on next watcher tick. | Inspect the latest `attempts[].reasons` (or `preMergeReasons`). Often self-resolves on the next head. |
| `superseded` | A newer head appeared while AMA was working. The old `(pr, headSha)` record is closed; a new lease/audit appears at the new head. | None. The new head's lease/audit is the live state. |
| `succeeded` | Fresh post-CLI GitHub state proves the authorized head merged. **TERMINAL — STICKY.** The writer refuses to demote this to anything else. | None. Verify the trailers via `git show`. |
| `failed-without-merge` | A merge attempt was made, GitHub still shows the PR open/unmerged after post-CLI reconciliation, and the failure is not a normal defer/supersede. | Inspect `attempts[].cliExitCode` and the closer worker's stderr via `hq dispatch logs <lrq>`. Common cause: branch protection mismatch — re-check §1 prerequisite. |

HAMSELFREBASE-01 keeps the hammer's own successful server-side rebase in the
same merge attempt. Verify-head fetches the exact returned head, detaches the
scratch checkout, synchronizes initialized submodules, and records
`HAM_PRODUCED_HEAD`. It refuses to carry dirty tracked files into that checkout.
Yield for changed-surface tests there when `needsRevalidation` is true, then
re-enter verify-head with the saved successful tested head/base pair and publish
the attestation and use the existing bounded required-check wait and exact-head
merge under the merge lease in this run. The existing pending-CI release and
reacquisition stay unchanged. Publish's initial live-head comparison and its
recovered-attestation comparison both use the produced head. A foreign push
still stops with `head-changed`; sync failures release without attesting or
merging. Rebase conflicts retain the existing lease-release conflict procedure.

The validator has a deadline. Targeted revalidation runs local tests outside the shared
merge lease (see the saved head/base re-entry flow in LEASEFAIR-01). Use
`node "$HAM_ROOT_DIR/bin/hammer-validate.mjs" --pytest -- <required test paths>`
(`-- <command> [args...]` for other validators), followed by `|| exit $?` in the
controller-owned script. Its 360-second nominal absolute limit scales with host load;
`--nominal-timeout 1..3600` selects the project's idle-host budget within the
existing load-helper ceiling. The child-output idle limit scales from
120 seconds and stays below the absolute deadline. Both timeouts return 124.
Pytest hooks emit actual plugin-load, session, collection, test and report events,
including setup/call/teardown failures. No heartbeat simulates test progress.
The bounded tail and final elapsed/idle/byte/status diagnostic distinguish timeout
from a real test failure. CPU activity cannot renew the idle deadline.

The pytest profile pins SQLite runtime routing, VDB false, PostgreSQL runtime off
and a private ledger path, removing inherited live DSNs. It retains all explicit
test DSNs, Postgres opt-in, test selection and pytest options. Required disposable
database tests still rely on the repository's real isolation/opt-in fixtures;
this helper grants no new skip authority. Use the generic command form for a
validation explicitly requiring a different backend with its own hermetic fixtures.
Do not nest a buffering runner that conceals real output from this supervisor.

Timeout, cancellation or failed tests must exit via the existing lease-release
trap without a successful validation audit or merge. Diagnose outside the shared
lease, then reacquire and repeat head/base/file-overlap checks before retrying.
Standalone TERM/INT/HUP cancellation initiates group TERM; KILL follows after five seconds even if
the leader exits first. Once the output pipes close, the supervisor rechecks group
presence at most every 100ms and completes early when all descendants have exited,
preserving the original failure or cancellation status. This bounds cooperative runner cancellation, not SIGKILL
of the runner or descendants deliberately escaping its process group; canonical
worker cleanup remains the backstop. See [evidence and deployment acceptance](validation/lac-2093.md).
Denied group signals also attempt the still-live direct child. After the
drain allowance, a standalone runner whose pipes have closed checks any
remaining group with a bounded process census from outside the validator group.
On macOS it uses the existing unprivileged kernel census. EPERM can coexist
with confirmed drain if the group is gone or contains only zombies. Live
members of any UID, unreadable census evidence or pipes that fail to close
leave cleanup unconfirmed (exit 125) for canonical worker teardown.
When the census finds live members, the runner logs the group ID, total
live-member count and up to eight PIDs.
Exit 125 retains the helper's private scratch for canonical cleanup; it is not
safe for the helper to unlink diagnostic files while process drain is unconfirmed.

HAM-03 stale-head / behind recovery stores its bounded rebase counter in this
same audit history. The closer initializes the live `Rebase-Attempts` value
from the maximum prior `attempts[].rebaseAttempts` for the PR/head instead of
starting from zero on each dispatch, so a watcher retry cannot silently reset
the cap. `gh pr update-branch --rebase` is retried only for clearly transient
transport/service failures; stderr that looks like a rebase conflict is the
only path classified as `unresolvable-rebase-conflict`.

The watcher-side convergence state `unverified-terminal-success` is not a
closer audit status. It means the existing dispatch/audit surfaces reached a
terminal-success observation, the repo has merged producer evidence, but this
PR's merged `build_completions` signal was cleanly absent. Operators should
expect bounded re-dispatch attempts up to `AMA_CLOSER_REDISPATCH_BOUND` while
the asynchronous merge-signal producer catches up; repeated attempts inside
that bound are producer-lag noise, not evidence of a second merge attempt. A
ledger read failure or missing repo-level producer evidence does not create this
state; it preserves the existing dispatch hold and should be diagnosed as
ledger availability/producer rollout.

### Hammer closing discipline (2026-06-19)

The hammer terminal-remediation prompt (`templates/hammer-prompt.md`) enforces
four operator-mandated rules before and after an autonomous close. They are
prompt-driven worker behavior, not predicate gates — the audit comment and the
`Closed-By` trailer remain the evidence:

1. **Required checks plus changed-surface tests are the merge bar.** The hammer
   runs the tests that cover the files this PR touches, confirms the PR's
   required GitHub checks are green on the post-remediation head, and fixes every
   failing regression it can. Failures that are proven red on `origin/main` before
   this branch's changes, or that are purely worker-sandbox limitations such as a
   missing host dependency or blocked process introspection, must be hardened or
   triaged and documented in the closing comment rather than blocking an
   otherwise clean close. Test fixes remain the one sanctioned exception to
   "scope only to the findings"; net-new feature scope stays out.
2. **Rebase onto a recent `main` and confirm the merge guards.** The hammer
   rebases when GitHub reports a conflict or strict/unknown BEHIND and validates the
   exact resulting head — required checks plus the changed-surface test bar above —
   before merging. LEASEFAIR-01 releases the lease during remote CI, then
   applies the GitHub conflict/strict-BEHIND policy after reacquisition.
   CLEAN heads and known non-strict MERGEABLE BEHIND heads retain their exact CI,
   including overlapping-file base advances (HAMRESUMEOWED-01).
   One required rebase and at most `HAM_CI_RETRY_WAIT_SECONDS` (default/minimum 120) wall-clock seconds of retry CI retain
   the reacquired lease (LEASEFAIR-02). Deferred daemon merges retain priority before reacquisition;
   conflict, red CI or timeout release with their actual reasons. A lagging
   `BEHIND` snapshot cannot force another source rewrite when this policy is
   satisfied; the final live gate still must pass.
3. **Keep canonical docs current.** Doc-currency is part of the terminal
   remediation scope, not net-new feature work. When the diff changes an
   in-repo persistent store shape and `docs/data-model/` exists, the hammer
   updates the matching `docs/data-model/NN-*.md` file and
   `docs/data-model/catalog.json`, then runs
   `node scripts/validate-data-model-catalog.mjs`; a red validator is a red
   check. When the diff changes a module surface or operational contract and
   `modules/<name>/<name>-walkthrough.md` exists, the hammer creates or updates
   the `<module dir>/changes/<TICKET-ID>.md` fragment, including when the author
   omitted it. Accept that fragment plus any needed in-place walkthrough/README
   section edits as satisfying walkthrough currency. The
   walkthrough need not change when its existing text needs no correction. Follow
   `docs/walkthroughs/README.md` when available. Resolve `<TICKET-ID>` from the PR body’s `## Ticket` section,
   falling back to an unambiguous ticket identifier in the PR title or head branch.
   Never use the closer’s own `Worker-Ticket: HAM`; if no ticket can be identified,
   record the missing identifier in the audit rather than inventing one. Do not append ticket sections or
   shared README change-note entries. An end-of-file ticket section is at most a
   non-blocking style note, never a blocking finding. This adds no blocking condition. Follow the target repository's AGENTS.md change-note convention for repository-level notes; accept its per-ticket records without requesting a shared root README entry. This does not replace required in-place canonical contract corrections.
   If the PR repository lacks those docs because they belong to a
   superproject or submodule boundary, the hammer leaves the repo-local surface
   alone and notes the skipped superproject-doc obligation in its audit comment.
   When a diff changes an owner's lifecycle states, transitions, durable status
   values, smoke-verified promises or post-deploy verification steps, and that owner
   declares `state-machines.json` and/or `post-merge-verify.json` in its directory,
   update the affected declarations and the owner state doc, plus the smoke
   harness when a verified promise changed.
   Resolve the owner state doc from `documentationPath` relative to the
   declaration directory. If omitted, use the existing owner-local state/smoke
   section for non-root owners or a dedicated page under `docs/` for a root
   owner. Document new behavior in its topic page under `docs/` or the per-
   ticket change fragment. Keep lifecycle and feature updates out of the
   repository root README.
   Regenerate any committed generated state index if the repository has one (for
   example `docs/architecture/STATE-MACHINES.md`); after conflicts, regenerate from
   merged declarations rather than hand-merging generated output. Missing updates
   are blocking contract drift, like stale data-model docs, including in final
   reviews. Remediators and the hammer update only owners the change actually
   affects as part of landing it. Owners with no declarations yet need not add
   them in an unrelated PR; at most leave a non-blocking note.
4. **Post a closing comment.** After the close controller drains successfully,
   the launcher runs `node bin/hammer-closing-comment.mjs OWNER/REPO PR HQ_ROOT`.
   Delivery failure preserves the controller's result and exit status.
   It requires the run's `hammer-progress/<run-id>/outcome.json` to prove its own
   merge, a matching launch-bound successful AMA audit attempt with passing
   exact-head gate and predicate evidence, fresh GitHub confirmation of the PR,
   head, merge SHA and timestamp, and readable evidence that the PR no longer
   holds its base-lane merge lease. Every GitHub call requires a managed entitled
   hammer token; delivery checks the POST response's exact-HAM author. It does
   not require a GraphQL `viewer` probe for installation tokens.
   The `✅ Closed by Hammer` comment reports the recorded merge method, validation
   status, remediated findings, test fixes and rebase count. Doc-currency comes
   from the authenticated exact-head pre-merge audit when available. Optional
   details without evidence are marked `unrecorded`.

   A verified merge receipt without `closing-comment-delivered.json` needs
   reconciliation; the comment may already exist if the diagnostic write failed.
   After the launch ends, a runtime owner can reconcile it
   from an entitled hammer environment with access to the same HQ root and
   merge lane. Run recovery as the OS user who owns the receipt directory, so
   its file permissions allow the delivery record to be written. Use the original
   launch and run IDs from the receipt.

   ```bash
   node bin/hammer-closing-comment.mjs OWNER/REPO PR HQ_ROOT --recover LAUNCH_ID RUN_ID
   ```

   An overlapping delivery fails fast with
   `closing-comment-delivery-lock-unavailable`. Try again after the other
   invocation ends. Each invocation rereads all comment pages and checks for an
   exact head/merge marker or a legacy closing comment citing the full merge SHA
   or a standalone 7–12 character prefix. Posting and deduplication both require
   the same author rule as exact-head HAM validation. Transient GitHub reads get
   up to two retries with backoff. Final read failures report
   `github-closeout-read-unavailable:<cause>` on stderr: `auth` requires credential
   repair, `budget` or `transient-exhausted` suggests a later retry, `not-found`
   requires checking the target/access, and `other` requires investigation.
   Raw subprocess diagnostics are not included. An uncertain POST leaves the receipt pending
   for a later invocation to reconcile from GitHub. A confirmed GitHub comment
   ID is recorded in `closing-comment-delivered.json`. If only that diagnostic
   write fails, the command succeeds with the confirmed `outcome`, `commentId`,
   `recorded: false` and a `closing-comment-delivery-record-unavailable` warning
   on stderr. This is confirmed delivery, not an operator escalation for an
   unconfirmed comment; a later recovery can repair the record without reposting.

   If an ambiguous merge response is followed by `already-merged`, or the
   confirmation read fails after GitHub accepts a merge, the run can lack an
   own-merge receipt. Those outcomes need operator follow-up. Comment recovery
   requires the verified own-merge receipt and matching successful audit.

   The pre-merge terminal-remediation audit-comment path resolves the post-remediation PR head and
   checks for an existing same-head audit comment with bounded transient retries;
   unresolved lookup failures fail closed instead of posting duplicate audit
   evidence. The parser still expects the hammer to list changed file paths for
   each finding, but preserves a finding by title with an empty file attribution
   when the audit line omits an exact changed-file path so coverage counts do not
   silently lose addressed findings.
5. **Bounded gate-read and already-merged recovery.** HAM treats transient
   GitHub gate-read failures like other merge-time network failures: a failed
   read inside the remote-CI polling window logs a warning, sleeps for the
   configured poll interval, and retries until either the overall remote-CI
   deadline expires or the consecutive read-failure threshold is reached. If the
   PR is already `MERGED` at the validated HAM head during preflight, or a merge
   retry receives an `already merged` response after a dropped/ambiguous merge
   request, HAM skips another merge attempt and proceeds to the same post-merge
   confirmation path that records the merge commit and releases the lease. That
   post-merge path emits the session-ledger merge signal before marking the AMA
   closer lease terminal `succeeded`, so a signal failure leaves the lease
   retryable instead of stranding a completed lease without durable merge
   evidence.
6. **Merge-agent identity.** The hammer commits/comments/merges under the
   merge-agent app identity (see the worker-pool hammer identity + token wiring),
   so the close is attributable to the merge-agent bot, not a generic worker.

To find recent audit records for a PR:

```bash
ls -lt $HQ_ROOT/dispatch/audit/adversarial-merge-authority/ \
  | head -10
jq '{status, attempts: (.attempts | map({attemptNumber, outcome, cliExitCode}))}' \
  $HQ_ROOT/dispatch/audit/adversarial-merge-authority/<repo>-pr-<n>-<head>.json
```

---

## 7. Common refusal classes

### `worker class claude-code does not support task kind merge`

A closer or merge-agent dispatch fell back to a coding-only class. The closer
fallback list is `roles.adversarial.merge_authority.worker_class_fallback`,
resolved through the domain policy; a domain or operator override that names
`claude-code` replaces the merge-capable `[hammer-claude]` default. Check the
active domain's `mergeAuthority.workerClassFallback` and any `local:`/`env:`
override of that key, and restore a hammer class. See §2a (**Domain
declaration**) for the precedence rules.

### Terminal branch-holder takeover

On a hammer provision collision, the closer first requires terminal worker-run
evidence and checks for processes with a cwd inside the holder as its owner. It
inspects Git and archives dirty or locally divergent holders as that same UID;
cross-user commands use `sudo -A -H -u <holder-owner>`. The daemon temporarily
transfers ownership of the unique rescue directory for archive creation and
restores it afterward. Mixed-owner Git worktree removal uses sudo with the
owning repository explicitly marked safe. A holder whose Git metadata is
missing or invalid is removed without salvage after the process check, with a
`corrupt-removed` audit decision. Other inspection failures still refuse
takeover; rescue archives and decisions are recorded under `rescues/holder-adopt`.

### `worker-identity-unresolved` on daemon clean-merge

FAILCLOSEDHAMMER-01 (SEV1): on a clean, exact-head, green, MERGEABLE PR this
decline hands the close to the hammer (`action=hammer reason=daemon-failed-closed`),
which merges under its own merge lease and terminal audit. No operator step is
needed and the identity gate is not relaxed for the daemon. Expect the
`ama.daemon_clean_fail_closed.hammer_fallback` event, then a hammer launch on
the next closer pass. If the hammer refuses the hand-off, the PR carries
`daemon-failed-closed-hammer-refused` as its named reason and pages once per
head; the closure blocker names the hammer's reason. Clear that gate, or apply
a head-scoped `operator-approved`/`merge-agent-requested` label. On a head that
is not merge-ready (red or pending checks, conflict, findings, stale review) the
decline remains a safety refusal and the guidance below applies.

INTERACTIVEPRIDENTITY-02 (SEV2): the hand-off above applies only when the identity
read found a build identity that is incomplete. When the read succeeded and found
none (gate `worker-observation-inconclusive`, or `missing-produced-head-attestation`
under head-attestation consumption), as for an interactive session's PR that has
not run `hq pr sign`, no closer can create the identity. AMA parks the PR under the
named reason `daemon-identity-absent-parked`, pages once per head, dispatches no
closer, and the park record's remedy names the action: sign with `hq pr sign`
(pr-sign skill) or hand-merge. The daemon re-checks each pass, so a new
attestation merges the PR and a new head is new work. A transient read
(`identity-read-transient`) keeps its bounded retry and is never parked; malformed,
denied or unknown identity evidence keeps the hand-off above.
An exact-head produced row that is present but not verified (`valid !== true`)
returns `invalid-produced-head-attestation` when no verified row can resolve
identity. It retains the fail-closed hammer hand-off rather than the missing
identity sign/hand-merge remedy. Rows for other heads do not establish a
verification failure at the current head. Each identity-absent parked pass
records its final reason once, preserving `firstObservedAt` and incrementing
`observationCount`.

The daemon resolves attributable identity through an existing valid produced
head attestation or the public SDK's default PR provenance selector (the single
latest authorized, non-superseded `pr_opened` record). A head-independent retry
preserves opener identity after remediation moves the head. `builder_identity`
is a distinct selector that permits later completions and is not opener evidence.

IDENTITYREAD503-01: each opener provenance selector retries transient HTTP 503,
dispatch-read-unavailable, worker-observation-unavailable and timeout failures
up to three attempts with 100/200ms backoff inside one load-aware 8-second
nominal budget. Each attempt receives at most one third of that budget, leaving
room to retry a timeout. Exhaustion declines `worker-identity-unresolved` with
`identity-read-transient`; the shared decline classifier permits ordinary
snapshot refresh and same-head retry. An exhausted strict read does not start a
fresh head-independent or diagnostic branch-read budget. A transient failure
on the head-independent lookup takes precedence over an empty strict lookup.
Zero or multiple opener rows, disabled observations and scope denial still
fail closed without transient retry classification. No config activation or
live repair is required by this change.

Worker observations are staged separately with the default-off env-only
`ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED=1`. The already-enabled own-launch
`ADVERSARIAL_DISPATCH_READS_ENABLED` HCP flag stays independent. Missing grants,
unsupported producers, disabled reads or empty pages retain unknown authoritative
identity. Branch launch provenance is diagnostic-only: partial grants may hide
the opener while exposing a single remediation launch on the same repository,
branch and PR. That record cannot authorize merge. Private ledger and HQ worker
`launch-provenance.json` scans are removed; do not restore them for rollout.
Review intake may still follow the existing title-based cross-model route with
an audited inconclusive finding; it grants no merge, lease or teardown authority.
See [observation activation and evidence](producer-contract-readers.md#worker-observations).

**Un-attributed PRs (operator/agent infra-fix PRs).** A PR that no hq worker
opened — an operator/agent infra-fix PR authored by the operator on a
`claude-code/*` branch — carries no launch-provenance, so identity resolution
correctly fails closed. These PRs do not park anymore: an explicit, **head-scoped
operator label IS the accountability that substitutes for the missing worker
identity** (the operator-approval auto-close lane). Apply either:

- `operator-approved` — the canonical operator override, or
- `merge-agent-requested` — the operator-fallback signal,

**on the current head**. The daemon merges under an operator-accountable lease
(the audit records `mergeAccountability: operator-approval` with the label,
actor, and event id). `merge-agent-requested` substitutes for worker identity
only; it still needs a settled-success, strict-clean review. Current-head
`operator-approved` can override the verdict. Daemon routing still requires
zero findings in strict mode. When non-strict mode permits an override of the
finding-count gate, the audit records
`closureAuthority: daemon-operator-approved-override`,
`mergeAccountability: operator-approval`, and `operatorApproval` with the
actor, event id, observation time, and approved head. A successful merge emits
`ama.daemon_clean_merge.operator_override_merge` with the same provenance. The
daemon re-reads the live label and head before merging. Its validated head is
the live, approved head, which must still match the head at the merge attempt.
When the approval substitutes a newer head for an older clean review, the audit
also records operator approval and the in-lease read must still find that label.
An inline override that clears a verdict or findings gate requires an allowlisted
operator actor even when actor enforcement is configured as `observe`.
Required checks, branch protection, mergeability, and the merge lease remain
mandatory. An older-head approval or a label removed before the live read or
inside the merge lease is refused with no carryover when the override is needed
for review eligibility or operator accountability. A fully clean, settled review
with resolved worker identity continues through the ordinary daemon gates when
the label is removed; a required approval holds dispatch until the next tick
reads fresh labels. Actor provenance is mandatory. For ordinary clean reviews,
default `observe` enforcement honors a known actor even if that actor is not
allowlisted; `enforce` requires an allowlisted operator login. The substitution emits
`ama.daemon_clean_merge.operator_accountability_substituted`.

### Operator-label closure holds (LABELGATE-01)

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
If the posting-time GraphQL head/label read fails, the head/state helper retries
through REST, reading the current PR head and paginating current issue labels.
Neither dispatch labels nor pre-review context can authorize a live-pack waiver.
If REST also fails, the review keeps enforce mode with no waiver. From a cold
process, `node bin/live-pack-check.mjs OWNER/REPO PR HEAD` validates identity,
reads the current PR and lists changed files before preparing the
`adversarial-review` app read context with its existing bootstrap credential.
Preparation runs only when those files touch a guarded build pack; other PRs
need no app session. Malformed identity returns `live-pack-invalid-identity`
before any GitHub or registration request. Registration retries transient
failures at most three times within one load-aware eight-second budget;
credential and entitlement refusals are not retried. If preparation fails,
the CLI exits 1 before reading plan contents or liveness and
prints `ok: false`, `reason: "dispatch-context-unavailable"`, and a redacted
`detail` as JSON. Merge preflight independently re-reads REST inputs and
refuses a change in head or labels during evaluation. A
successful preflight does not rewrite an already-posted review.
After ordinary deployment, SRE observes the next natural label application on
an already-reviewed gate-held PR scheduling review within one watcher cycle,
without a head change or rescue. This live receipt remains pending; no worker
service restart, label mutation or synthetic production traffic is authorized.

After hammer-route admission, hammer-stop release handling, terminal-worker and
lease reconciliation, and same-PR remediation ownership checks, the closer
classifies the latest exact-head external CI failures against
`src/ama/operator-label-gates.mjs`. All failures must map to
registered label gates and no external sibling may still be pending or unknown.
Production rollups omit failure output, so registered check names and composite
step names are name-based paging heuristics: they cannot distinguish a label
refusal from a guard script crash. Supplemental output, when supplied, must
contain matching refusal text. Only the `repo-guards` composite job family
(`repo-guards` or names beginning `repo-guards-`, `repo-guards/`, or
`repo-guards `) is expanded; reads require exact-head, exclusively registered
failed steps. Pending/unknown siblings or unrelated failures skip all job reads.
Results are cached per reader/repo/job/head (512 entries); completed responses
are reused, and unreadable responses retry after 60 seconds. Each pass reads at
most two uncached jobs, with a 3-second subprocess timeout, a 5-second total read
budget, and caller cancellation. Read-cap, deadline and transport failures return
a non-paging classification-pending recovery wait. Missing required contexts
prevent label-only paging. Transient job reads retry once within that budget. Advisory or green checks do not hold. Required-check greenness remains an independent merge gate,
including in advisory CI-cost mode; a label cannot waive red CI.

Drafts, disallowed risk classes, and PRs still owned by review remediation do
not enter this paging path. A hold suppresses hammer/merge-agent dispatch and
pages through
`ama_closer.operator_label_required`, with a durable once-per-head delivery
receipt in `data/operator-label-holds/`. Unchanged delivered receipts skip writes
and paging locks. Inspect the actual refusal first; a script crash requires
repair, not an override label. For an intended guarded delta, apply the appropriate
operator label and rerun the named check. REMLABEL-01 also classifies blocking
review findings against this registry before follow-up or terminal-hammer
remediation. An operator-only review holds without dispatching, comments once
with the label name, and shares the once-per-head paging receipt. Mixed reviews
remediate only ordinary findings; guarded changes remain in place and are
reported as blockers. Remediators never apply labels or revert those changes to
satisfy a label gate. A fresh review must observe a waiver before the finding
clears. Independent CI classification and current-head authority still apply. Before
resuming remediation after deployment, drain workers launched with older prompts;
only newly composed prompts use the guarded remediation publisher.

LIVEPACKREMEDIATE-01: the watcher delivers the waiver notice as soon as it
observes the finding on the current open reviewed head, using the shared
operator-label receipt even while addressable remediation runs. It does not wait
for a closer route outcome. The remediator receives live-pack facts and an
explicit instruction to preserve the PR's intended pack edits while repairing
addressable blocking findings. Advisory non-blocking notes do not prevent a
label-only hold when every blocking finding requires a waiver. The shared
closure policy then selects
`operator-label-required:<label>` before remediation admission, with the notice
delivered and no `remediation-job-missing` wait. The wrapper keeps that operator
ownership. A fresh review must observe the waiver before normal closeout resumes;
real operator-decision stops keep `remediation-stopped`. No runtime rescue,
service restart, label application or new smoke command is part of worker validation.

The next closer pass releases the hold when live CI no longer classifies as
label-only, without deleting historical receipts. A deferred hammer audit with
a matching typed label reason can receive PR 1261 series/target retry credit
only when corroborated by a matching live gate on its recorded head and an audit
timestamp at or after launch. `labelGateRefundedLaunchRequestId` dedupes the
record credit; HAMREFUND-01 and ordinary exit refunds cannot credit it again.
Lifetime charges remain intact. Terminal-worker cleanup, lease finalization
and token accounting run before the label hold. Hammer-stop releases are
persisted before paging. Receipt locking is best effort and there is no
automatic retention sweep; see
[Operator Label Holds](data-model/operator-label-holds.md) for those limits.

### Durable signal/tool-host refunds (HAMREFUND-01)

`maybeDispatchAmaCloser` reconciles a terminal hammer before stale-lease
settlement only when the session ledger reports `worker_killed` with `SIGTERM`
or `SIGKILL` in `failure_detail`, or the canonical `codex-tool-host-unavailable` in
`failure_class` or `failure_detail`, including the harness-prefixed form
`boot_readiness_probe_error: codex-tool-host-unavailable: harness infrastructure failure`
(CODEXHOMEISO-01). The diagnostic matcher also accepts service-derived complete
in-run tool-host evidence with no executed command. Current hammer refund
authority remains the persisted RCV-08 execution verdict described above;
diagnostic matching alone cannot grant hammer credit. Remediation's bounded
log-based refund contract is documented in
[follow-up jobs](data-model/follow-up-jobs.md#infrastructure-round-refunds-remrefund-01).
A bare `succeeded` status is not
non-execution evidence. It remains on the normal terminal-success path,
including the live `DISPATCHED` lease hold when merged evidence is unknown,
and the one-refund-per-series HAMBG-02 grant when an exit without close is proven.

The non-execution refund additionally requires the same live OPEN head, no
terminal local audit, readable absence of a no-merge closing comment, and a
cleanly missing merged signal with repository-level producer evidence.
Unreadable signals cannot authorize it. It lowers series and matching target
charges, preserving lifetime charges and `lifetimeSuppressed`; only LEASEPARK-01
contention refunds may lower lifetime charges, within their PR-wide budget.

The closer cleans up the worker, records a failed pass and settles its lease
before clearing the launch IDs and setting `prelaunchRefusalSlowRetry.kind` to
`non-execution`. This uses the existing six-hour slow cadence and two alert
markers. The window survives replacement admission and repeated deaths on the
same head. A new head resets the window and `unexecutedRefundCount`, but cannot
reset the lifetime ceiling. `retryCount` remains the pass identity; admission
subtracts reconciled refunds without reusing pass numbers. The ledger retains
the newest ten `unexecutedLaunchRequestIds` across review resets. A record race
logs `ama_closer.unexecuted_refund_dispatch_record_changed` with the refunded
launch; the refund remains durable for idempotent reconciliation.

### A succeeded hammer must have closed its PR (HAMBG-02)

`maybeDispatchAmaCloser` checks the master `enabled` gate and validates the PR
number before reading closer leases, probing ledger status or settling ownership.
Disabled closure remains a no-op. On the enabled path, early ownership
reconciliation writes terminal launch status back to the record and settles
the lease from terminal audit, merged completion, or live PR evidence. A live OPEN
same-head probe records `failed-without-merge` after a 60-second grace when
`terminal_at` is readable; missing timestamps do not pin that head. An armed
GitHub `autoMergeRequest` retains ownership only inside the 30-minute dispatched
lease window, measured from `updatedAt` (or `acquiredAt`) without refreshing it.
A no-merge audit bypasses the hold. Expiry releases ownership under ordinary
retry/refund caps and emits `ama_closer.auto_merge_hold_released`. Without same-head proof or a terminal audit,
the existing settlement grace and ownership hold apply without refreshing the
reclaim clock. Follow-up claims use the same evidence rule, including rekeyed leases.
Merged signals are read per PR, independent of the lease head SHA. Other
terminal runs without audit/merge evidence record `superseded` after lease
head advancement, otherwise `failed-without-merge`.

Lease reconciliation forwards explicit `ledgerTarget` and `ledgerDbPath`
options to launch-status, merged-completion and completion-producer reads, so
all evidence uses the caller's session ledger. Terminal audit lookups use an
explicit `hqRoot`, falling back to `rootDir` when it is omitted.
Direct follow-up reconciliation uses a bounded synchronous launch-request probe.
It retains ownership when the request still reports `starting` or `running`,
even if the worker run has already ended, until the request catches up or the
existing reclaim timeout expires. Async closer dispatch resolves latest worker
run status before passing its probe to the shared reconciliation helper.

A hammer LRQ that ends `succeeded` has only proven that its process exited 0.
Headless Claude hammers backgrounded the close and ended the session (SEV2
2026-09-29), leaving the PR open. When the closer observes a `succeeded` hammer
it asks GitHub for the PR and classifies the run:

| Live PR | Evidence for the current head | Recorded `outcome` | Next |
|---|---|---|---|
| `MERGED` | n/a | none (merged paths) | merged handling as before |
| `OPEN` | local AMA audit `failed-without-merge`, or the hammer's audit comment (`<!-- hq:ham-terminal-remediation:audit -->`, same `HAM-Terminal-Remediation-Head`) carrying `HAM closing status — no merge` | `failed-without-merge` | charged re-dispatch within the hammer retry cap |
| `OPEN` | neither | `hammer-exited-without-close` | lease released, refunded re-dispatch |
| `OPEN` | no local audit, and the PR's comments could not be read | none; `lastError: hammer-outcome-unconfirmed:audit-comments-unreadable` | launch retained, nothing refunded; the next tick asks again |
| unreadable | n/a | none; `lastError: hammer-outcome-unconfirmed:<why>` | launch retained; the next tick asks again |

The audit comment alone is not a close. hammer-publish posts it before the merge
phase, so a hammer that published and then lost its merge leaves it behind
(adversarial-review#1178, agent-os#7345).

On `hammer-exited-without-close` the closer:

- finalizes the closer lease the hammer held, including a lease the watcher
  rekeyed onto the head the hammer pushed. That lease belongs to the recorded
  launch, so it no longer answers `closer-lease-held-by-other-process` for 30
  minutes;
- marks the dispatch record terminal, which frees its in-progress launch slot;
- refunds the exited dispatch in the hammer retry-cap ledger (`attemptCount`
  down, `retryable` up). The shape follows HAMGATE-01's merge-gate refund, but
  the counter is this ledger's own; the merge gate's `retryable` in
  `data/merge-leases/` is separate and has its own budget. One exit per reviewed-head
  series is refunded. Past that, an exit stays charged and the normal cap
  suppresses and pages. This exit refund never reduces the lifetime count; only the bounded
  LEASEPARK-01 contention refund does (§ certified-head contention queue);
- re-dispatches in the same tick, subject to every existing gate.

The closer reconciles the newest launch in the review series. A hammer that
pushes moves the head, and its re-dispatch record is keyed on the new head, so
the closer follows the record for the same `reviewedSha` with the newest
`dispatchedAt`. Re-reconciling a launch whose closer pass is already recorded
logs `closer pass already recorded` and continues instead of throwing
`refusing to reuse terminal reviewer_passes row`. The closer pass is keyed on
`attempt=retryCount`, not on the launch, so a launch from a later review series
can land on a terminal row another launch wrote. Since CLOSERREUSE-01 that
launch is recorded at the PR's next free closer attempt, logged as `closer pass
attempt-number collision` with both launch ids.

To inspect a PR: the watcher log carries `ama_closer.hammer_exited_without_close`
(with `retryRefund`) or `ama_closer.hammer_ended_without_merge`, and
`data/follow-up-jobs/hammer-retry-cap/<repo>-pr-<n>.json` shows `retryable` and
`retryableLaunchRequestIds`.

### A non-closer head does not inherit the retry cap (CLOSERPROOF-01)

The retry-cap series follows the heads the closer authored, as the shared
attestation proof (`proveCloserAuthoredStaleHead`) defines them. A head pushed
by someone else, such as a rebase of the hammer's commit, keeps the hammer's
commit trailers but has no authenticated hammer edge. AMA therefore routes it
to `rereview-exact-head`. Before the owner cap is evaluated, the closure pass
resets the series once for that head, so the next closer gets the normal series
budget instead of a `hammer-retry-cap-exhausted` stop recorded for an earlier
head. The lifetime ceiling and lifetime suppression are unchanged. A hammer
push on the same attested chain, or on top of the new head, never resets. The
watcher log line is `hammer retry series reset for non-closer head`. The ledger
records each reset under `nonCloserHeadResets`; see
[Hammer Retry Cap](data-model/hammer-retry-cap.md#non-closer-head-series-reset-closerproof-01).
To update a hammer-tipped branch outside the closer, prefer merging the base
branch (a merge commit) over rebasing the hammer's commit. Either way is safe.

### Review cycle cap → hammer final adjudication (CYCLECAPHAM-01)

Operator decision, 2026-10-10: "Hammers judgement is final". A PR that hits the
review cycle cap (`review_cycle_cap`, default 5 review-then-remediate cycles in
`review_cycle_window_hours`) is not parked for the operator. agent-os PR 7956
showed the old behaviour: "operator attention required", then about 10h at
`CHANGES_REQUESTED` until a hand merge.

- The watcher posts the cap comment ("routed to the hammer for final
  adjudication"), applies `reviewer-cycle-cap-reached`, and keeps automatic
  review paused. On that tick and every later one it hands the PR to this
  closer with `reviewCycleCapReached` and the recent cycle history
  (`src/review-cycle-cap-hammer.mjs`). The route stands while the row is an
  automatic cap pause, or while the label is on and the watcher's
  `review_cycle_counters.escalated_at` marker is set. A hand-applied label
  alone routes nothing, and `paused-for-redesign` takes the PR off the route.
  Reconciliation precedes reviewer-only closer-head suppression, so a hammer
  that pushes a `Closed-By: hammer (adversarial-pipe-mode)` commit and exits
  with the PR still open remains on this route. The latest successful verdict
  in `review_cycle_verdicts` pins the original reviewed head independently of
  admission resets that clear `reviewer_head_sha`; the live head remains the
  remediation target, never substituted as reviewed evidence.
- For an untenured PR, the closer treats the PR as a final-hammer close and admits the unreviewed
  head of the last remediation push. It does not admit it while a remediation
  job still owns the reviewed head. The hammer prompt gains a
  "CYCLECAPHAM-01 — review cycle cap: you are the final adjudicator" section.
  The hammer remediates real findings, records false ones as
  `withdrawn-by-hammer` with exact-head evidence (the HAMFINAL-01 record shape),
  and merges under its lease with validated HAM evidence. Otherwise it posts
  `HAM closing status — no merge.` with its reasons. It requests no re-review.
  Tenured changed heads retain independent review admission; a hard cycle cap
  cannot turn their missing review into merge authorization.
- A recorded no-merge decision on this route is final. Unlike the HAMBG-02 table
  above, the closer returns `review-cycle-cap-hammer-final-no-merge`
  (`needsOperator: true`) and launches no retry hammer. An exit without a close
  is not a decision and keeps the refunded re-arm. The existing hammer retry cap
  and lifetime ceiling bound the attempts.
  Trusted exact-head no-merge evidence is checked for terminal failed and
  cancelled launches as well as successful launches, before retry admission
  or certified-park handling. Unreadable evidence holds the dispatch for a
  later tick; process failure alone cannot override a recorded decision.
- Only the no-merge decision or an exhausted hammer retry cap pages the
  operator, as SEV1 `ama.review_cycle_cap.hammer_final`, once per
  `repo#pr@head`. Read the hammer's closing-status comment on the PR first.
  The override labels (`operator-approved`, `merge-agent-requested`,
  `paused-for-redesign`) still clear the cap.

### CI-blocked with no remediation job left → hammer owner (CIBLOCKHAM-01)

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


agent-os PR 8007 parked as `ci-regression-no-job`: its remediation rounds were
spent, repo-guards failed on the last remediation head, and nobody owned it. The
watcher now hands such a PR to this closer with `ciBlockedHammerOwner`
(`src/ci-blocked-hammer.mjs`), through the hammer-owner route CYCLECAPHAM-01
uses (`src/hammer-owner-route.mjs`).

- Every poll probes external CI on the PR's current head, before hammer
  reconciliation or follow-up deferral (CIBLOCKSTALE-01). A confirmed green
  current head releases the row through `requestReviewRereview` into the normal
  FIFO review queue, logging `ci-blocked released: head <sha> green` once.
  This includes head changes while a hammer is running. The parked SHA and
  the former five-minute recheck backoff cannot delay release. Red, pending,
  unknown and racing-head CI remain unclaimable. A response without the
  current head's SHA updates only the probe timestamp and retries next poll,
  without releasing, rebinding or reconciling hammer ownership. Confirmed head
  changes update the parking head before hammer reconciliation.
  Reviewer admission revalidates CI again when it claims the queued head.
  Active follow-up deferral is evaluated before hammer reconciliation while
  parked. A green head still enters FIFO; the normal admission path defers
  reviewer dispatch until active remediation settles. Closer-head suppression
  applies to reviewer dispatch, so it cannot hide a hammer's own reconciliation.
  Automatic failed-CI admission never requeues a stopped `no-progress`
  hand-off; explicit operator remediation retriggers remain available for
  allowlisted stopped jobs. HAMPROVCI-01: a completed comment-only final-round
  handoff (`finalRound: "comment-only"` and
  `reReview.suppressed: "comment-only-final-round"`) returns
  `ci-regression-hammer-owned` directly. Round requeue also refuses that handoff
  without mutation, even at the round cap. The completed round remains available
  as a strict starting-base edge for the hammer's later CI repair.
- The closer admits the red, unreviewed head as a final-hammer close and adds a
  "CIBLOCKHAM-01 — failed CI with no remediation job left: you are the owner"
  prompt section with the failing checks. Codex-first, the lease and every
  merge predicate are unchanged.
- CIBLOCKHAM-03: native wake admission uses that same CI-repair rule for the
  exhausted final hammer, including the stale pre-remediation verdict. A
  current-head blocking verdict and all other holds retain their wake refusal.
  Ownership uses the same rule for terminal failed conclusions: `FAILURE`,
  `TIMED_OUT`, `CANCELLED`, `STARTUP_FAILURE`, `ACTION_REQUIRED` and `ERROR`.
  Pending or unknown CI cannot acquire this repair ownership.
  Both ownership and wake inputs exclude the pipeline's adversarial-gate status.
  An empty verdict on the current head does not establish an unreviewed head;
  exhausted ownership retains `page` / `review-rounds-exhausted` in that case.
  A later handoff refusal cannot settle an earlier unreceipted intent. Interrupted dispatch recovery
  supersedes the age/dead-owner refusal cleanup: only native keyed receipt
  recovery or proof of no submission may settle it. Required-context
  filtering normalizes missing or non-string check names before matching.
  Unknown attempts retain their prompt and scratch as evidence.
  CI-repair wake events stay in telemetry but are excluded from the
  `clean_verdict_to_hammer_wake` latency segment.
  Rescue derives final-hammer ownership from a `ci-blocked` row carrying
  `[ci-regression-stopped]` or `[ci-regression-hammer-owned]` plus exhausted
  remediation or recorded final-round evidence and live failed
  external checks on the current candidate head, filtered to configured required
  contexts when present. It fills the prompt's failed
  check list from that live rollup, so a historical stop message alone cannot
  keep the CI-blocked route active after CI changes; it does not
  choose an exact-head re-review while required CI is red. No config change is
  needed. After deployment, verify the next exhausted red head requests its
  wake and records a hammer launch in one watcher pass, and refused handoffs
  have an explicit closer refusal reason when their matching lease is reclaimable,
  while a fresh live-PID lease and its intent remain untouched.
- `ci-blocked hammer route failed … authoritative reviewed head unavailable`
  means no posted review pass with a head SHA exists in `reviewer_passes`; the
  PR stays parked as before.
- A recorded no-merge decision returns `ci-blocked-hammer-final-no-merge` and
  launches no retry hammer. That decision or an exhausted hammer retry cap pages
  SEV1 `ama.ci_blocked.hammer_final`, once per `repo#pr@head`.

NXA-04 completes a worker round with pending CI and records an observer as
`reReview.nextAction`. It queues no extra rereview while checks are pending.
Fresh evidence on the next pass selects review, remaining remediation or final
hammer; unreadable CI retains an observer without failing the round.

### A hammer that died of an infrastructure cause (CLOSERREUSE-01)

A hammer that dies on a provider 429, a revoked OAuth grant or an adapter boot
crash never ran its close. Before CLOSERREUSE-01 (SEV2 2026-09-29) such a death
did two things. It spent a real retry-cap attempt, so agent-os#7349's two 429
deaths parked it at `hammer-retry-cap-exhausted`. And the closer's next ticks
failed on `refusing to reuse terminal reviewer_passes row` whenever the first
tick after the death deferred its re-dispatch (agent-os#7347, deferred behind
another PR's launch).

Now:

- **Recording.** A closer pass is recorded once per launch, decided before the
  token rollup poll (`src/ama/closer-pass-attempt.mjs`). A terminal row for the
  same launch makes recording a no-op, and another launch at the attempt is
  recorded at the next free attempt. Any error while recording is logged as
  `closer pass recording failed` and never fails `maybeDispatchAmaCloser`.
  The row's `status` is not decided here: since QWV-04 it is projected from the
  `data/ama-closer-outcomes` lease-terminal rows
  (`src/ama/closer-pass-projection.mjs`). It is re-projected on each later
  reconcile and after every lease-terminal append, so a launch that lands after
  its pass was recorded still reads `completed`.
- **Re-arm.** When a hammer launch is observed `failed`, pushed nothing (the PR
  head is still its dispatch head), and its LRQ failure class is
  `oauth_access_token_revoked`, `adapter_boot_crash`, or
  `process_exited_after_progress` / `worker_killed` with the provider's API 429,
  the closer refunds its dispatch (`src/ama/dead-hammer-rearm.mjs`) and
  re-dispatches on the same head in that tick. The 429 must come from the
  harness: the LRQ's failure detail, the final `result` event of the worker's
  `<HQ_ROOT>/dispatch/<lrq>/stdout.log`, or a provider error line. A quote of
  the 429 text in the worker's own narrative does not count. An
  `oauth_access_token_revoked` or `adapter_boot_crash` death is refunded only
  when the next dispatch resolves to a different harness class (for example the
  provider is now grounded and a fallback takes over); otherwise the same class
  would die the same way, so the death stays charged with reason
  `infra-cause-persists`. A 429 death is refunded without that probe.
- **Budget.** The refund is the one above: the same ledger, the same
  `retryable` counter, and the same one refund per reviewed-head series,
  whether the launch exited without closing or died of infrastructure. Past
  it, the death stays charged, and the normal cap suppresses and pages.
- **Log.** `ama_closer.infra_dead_hammer_rearm` records `rearmed`, `cause`,
  `failureClass` and the refund's `reason` (for example
  `retry-budget-exhausted`). It is logged once per launch, whatever the reason:
  the dispatch record's `infraRearmLoggedLaunchRequestId` names the launch
  already logged. A launch re-observed while its re-dispatch waits, or after
  the cap suppressed the series, is not logged again.

A failure class outside that list (`worker_crashed`, an exit after progress
with no 429, an unreadable LRQ row) stays charged, as before.

### A closer lost to a host restart (HOSTRESTARTROUNDVOID-01)

The orchestrator settles a closer killed by a host reboot with the terminal
class `worker_lost_to_host_restart` and does not charge it an attempt. When a
hammer launch is observed `failed` with that exact structured `failure_class`
on its launch row (and no no-merge audit was recorded for it), the closer
treats it as void before any other failure handling:

- its `hammer` round is voided in the PR round ledger (`void` line);
- its retry-cap charge is given back in full (series, target, lifetime and
  any transient grant), with a permanent `hostRestartVoids` receipt;
- the dispatch record gets `hostRestartVoidedLaunchRequestId` and one
  `unexecutedRefundCount`, so the per-head re-dispatch bound is not spent;
- it records no same-head no-delivery attempt and takes neither the
  CLOSERREUSE-01 re-arm nor the INCONCLUSIVERETRY-01b refund.

`ama_closer.host_restart_void` is logged once, when the charge is given back.
Free-text failure detail never qualifies a launch, and every other class
(`worker_crashed` included) keeps its existing charging. An unreadable launch
row or a busy, missing, corrupt or invalid retry ledger leaves everything
charged until a later tick re-observes the launch. The round void and per-head
credit require a successful refund or a durable matching `hostRestartVoids`
or `noWorkRefunds` receipt. A proven host-restart launch whose refund is refused
returns `host-restart-refund-unavailable` with recovery ownership; it takes no
other failure accounting or successor dispatch while that evidence is unresolved.

### A PR whose hammer cannot launch or has stopped (NOOWNER-01)

An explicit `already produced zero output twice` dispatch refusal transfers the
same-head closer record to `state: operator-escalated`, `owner:
operator-escalated`, with `closureBlocker: dispatch-zero-output-refused`.
The watcher clears `prelaunchRefusalSlowRetry`, suppresses automatic dispatch and
merge-agent fallback, and emits one operator escalation per PR/head, tracked by
`zeroOutputEscalatedAt`. Failed delivery retries the page without resuming work.
Historical slow-retry records with this refusal are adopted immediately. A new
head uses its own dispatch record and the existing per-head closer budget.
After normal deploy and watcher restart, SRE observes 24 hours for false refusals
on changed heads or terminal-audit attempts and for named operator custody on
genuine refusals. Zero natural samples leave coverage unverified.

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

SEV1 2026-10-10: open PRs sat for hours with no actor until the operator
relabelled them. A PR with a posted review is now always either owned by an
actor on a bounded clock, or the operator has been paged once with the reason.

- **Pre-launch refusal** (`src/ama/prelaunch-refusal-retry.mjs`). A dispatch
  that fails before any worker launched (no launch request: provisioning or
  admission refusal) no longer parks at `dispatch-retry-exhausted` once its fast
  retries are spent. The closer retries once per pending-lease reclaim window
  (about 31 minutes at the default 600 s dispatch timeout) for 6 hours from the
  first observation that fast retries are spent. It pages once when the slow cadence starts
  (`ama_closer.prelaunch_refusal_slow_retry`, with the exact `[hq]` refusal
  line) and once when the window closes and retries stop
  (`ama_closer.prelaunch_refusal_exhausted`). Between attempts the closer
  answers `dispatch-refusal-slow-retry-wait` (or
  `dispatch-branch-holder-block-exhausted` for a branch holder) with
  `recoveryWait`. The window and page markers live on the per-head dispatch
  record as `prelaunchRefusalSlowRetry`. The original window stays authoritative
  after every failed slow attempt, including aged branch-holder counter resets;
  those resets neither resume fast retries nor extend the six-hour deadline.
  A launch clears the markers and a new head
  starts fresh. The HAM-ADOPT-01 refusal (`hammer close branch-holder
  resolution refused ...`, `hammer close could not provision a private branch
  ...`) is classified as a branch-holder block, so it no longer spends the
  redispatch budget at all.
CLOSERSTOPTRANSIENT-01 restricts input-change holds to the explicit audited
`DETERMINISTIC_STOP_REASONS` allowlist. Finding and review-evidence refusals
remain held; CI, lane contention, auth/environment and unclassified merge
failures use a durable five-minute transient backoff (`hammer-stop-transient-backoff`).
Changed inputs may release sooner. Each new stop gets its own window, while
repeated polls retain a released stop. Legacy transient-only holds release once
on upgrade with `transient-stop-upgrade`; release audits name reasons and stop
keys. Next-action carries the transient classification through both projections. Legacy
review-handoff stops still route to Hammer for release, without opening another
ordinary remediation round.
Per-head, series and lifetime caps and terminal-PR guards still apply; no
executed attempts are refunded. See [the hold-store contract](data-model/hammer-stop-hold.md)
for the vocabulary audit and migration shape.

COMPANIONFLOAT-01 gives pure companion stops a separate event wait. Closure
recovery polls the companion PR and base submodule gitlink every five minutes;
normal submodule float owns the update. Merge re-evaluates the wait; only a
base gitlink containing the authoritative merge commit allows ordinary closer
admission. Unrelated base movement and transient timers cannot dispatch it.
Exact pure-wait charges are credited once, while genuine blockers retain their
caps. Closed-unmerged companions or a missing float after the 24-hour backstop
plus one-hour margin escalate once, naming the dependency and automated owner.
See the hold-store companion contract for fields, migration and offline fixtures.

Companion repository identity accepts GitHub HTTPS, `git://`, SCP-style SSH and
`ssh://git@` URLs in both base `.gitmodules` discovery and contents API evidence.
The expected repository and merge ancestry must still match. Closure orchestration
forwards its optional `deliverAlertImpl` to companion escalation; omitted handlers
use the production alert deliverer. PR state is normalized from `candidate.prState`
before applying the companion fence, accepting both `open` and `OPEN`.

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

- **Hammer stop hold** (`src/ama/hammer-stop-hold.mjs`). When the hammer's
  latest terminal audit for the live head is `failed-without-merge` with an
  explicitly deterministic refusal, the closer
  does not dispatch another hammer on that head until the head, base SHA,
  mergeability (MERGEABLE/CONFLICTING) or the external check rollup differs from
  the hammer recorded in its terminal audit (falling back per missing input to
  the first observation or prior release), or review evidence changes, or
  primary-change evidence becomes computable after an
  evidence-collection stop (CAPROUTE-01). A newly available head/base SHA or a
  known mergeability reading after `UNKNOWN` counts as a change; missing current SHA readings and
  current `UNKNOWN` mergeability do not release the hold. Own gate exclusion
  follows the canonical CI rule: only matching status contexts are ignored;
  external check runs with that name remain inputs. Per-attempt producer
  provenance excludes daemon failures, including daemon attempts on a
  HAM-certified head, so capacity deferral cannot invent a hammer decision.
  STOPHOLDREVIEW-01 also releases `exact-head-review-required` and
  `stale-review-head` when an exact-head review posted strictly after that
  terminal attempt, including before the first hold observation. It records
  `review` and sends no hold page when already satisfied. Findings still route
  to a remediating hammer under ordinary strict policy, leases and retry caps.
  Review fingerprints use only closer observations or prior-release inputs;
  normalized eligibility-trace verdicts and finding summaries cannot replace
  them. An unchanged review therefore retains the hold and pages once, even
  when the terminal audit contains an eligibility trace. The posting-time
  release applies only to those two review-required predicates.
  Posting-time release requires the local `reviewed_prs` row to be `posted`
  with `reviewer_head_sha` matching the settled reviewed head. Live review
  reconciliation supplies bodies without verified submission timestamps; it
  cannot supply this receipt before SQLite reconciliation. If no other input
  changes, the hold remains until a later closer pass observes that matching
  posted row. Same-tick posting-time release from live bodies is not guaranteed.
  HAMUNKNOWN-02 re-evaluates GitHub-read predicates (`github-gate-not-green`,
  `pr-mergeability-unknown`) on every pass: fresh green checks and MERGEABLE
  mergeability on the same open head release with `github-gate-cleared`, even
  when the recorded baseline was already passing. Findings and primary-change
  refusals retain their holds; release does not reset retry or lifetime counts.
  Unmarked legacy entries are accepted only in unattributed or hammer-owned
  audit documents; explicit hammer markers override document ownership.
  See the [audit](data-model/ama-audit.md) and
  [hold-store](data-model/hammer-stop-hold.md) contracts. It answers
  `hammer-stop-awaiting-input-change` with
  `recoveryWait`, and pages once per head (`ama_closer.hammer_stop_hold`) naming
  the predicate the hammer recorded. When an input changes, the hold releases
  and the ordinary gates, lease and per-PR retry cap decide the one re-dispatch;
  on a hammer-rebased closer head with a stale review it re-admits the hammer
  (never on standing blocking findings, never while remediation is pending). A
  stale review on a head whose tip is not a closer commit normally keeps its
  exact-head re-review as owner. CAPROUTE-01 is the evidence-stop exception:
  `primary-change-unknown` (including legacy audits) and
  `primary-change-read-failed` are held and probed before ordinary eligibility
  on every closer evaluation of an open PR, including non-closer stale heads
  and hammer-owner routes (CYCLECAPHAM-01, CIBLOCKHAM-01). The read-only probe
  runs once per pass while unreleased. An unknown or unreadable answer retains
  the hold; a computable answer persists `releasedBy: ['primary-change-evidence']`
  and lets ordinary gates decide closure, even if that answer refuses merge.
  TRANSIENTSTOP-01 gives unresolved, unpaged evidence stops a five-minute
  posted-review cadence instead of deeper lane backoff. The durable lane
  `lastRunAt` anchors it across skips and restarts; wake priority and the idle
  starvation floor respect the interval. FINALCLOSE-01 releases
  `history-read-failed` immediately for capped retry rather than installing an
  evidence hold or a separate ten-minute page. STOPHOLDINFRA-01 excludes
  missing dispatch phase scripts and unrendered phase-script placeholders from
  holds and hold pages. Existing holds for those infrastructure predicates
  release once with `infrastructure-stop` on the next evaluation; fresh dispatch
  renders scripts again. Packaging failures preserve unrelated deterministic
  holds in force: audit selection looks past packaging stops and deferrals to
  the earlier refusal (but not past success). The pre-route fence also checks
  packaging stops against persisted refusals, including ownerless recovery.
  Unchanged refusals return `hold` without rewriting state or paging again.
  With packaging-only audit history, changed base, mergeability, checks or review
  inputs release the persisted refusal and record the new input baseline. Unknown
  or transient predicates prevent classification as a pure packaging stop.
  Preflight evaluates legacy cleanup even when no audit stop remains.
  Stops combining packaging and deterministic reasons retain the refusal after
  stripping packaging reasons. Without a current stop, legacy infrastructure state is marked released
  but returns `none`, so cleanup cannot widen admission. Released infrastructure
  holds return `none` without writing state on later ticks. Release write failures
  are logged and retain the in-memory decision for that tick. No attempts are
  refunded, so ordinary gates, leases and retry caps continue to bound recovery.
  Other transient predicates use the five-minute hold described above. Released stops return to ordinary backoff.
  Other observed input changes and merge conflicts also release the hold.
  Hammer-owner routes retain their final no-merge decision for non-evidence
  stops on the live head; an older head's no-merge does not terminate ownership
  of a newer head. The retry-cap page now
  ends with `Last hammer stop on head <sha>: <predicate>`. State:
  `data/follow-up-jobs/hammer-stop-hold/<repo>-pr-<n>.json`.
- **Cycle-cap ownership before drain** (CAPROUTE-01). The watcher reconciles
  the capped PR's hammer owner before generic failed-row retry admission and
  before the watcher drain gate, including when the row's `revision_ref` lags
  the live head. A handled route preserves the automatic `failed` cap row
  across head moves instead of re-arming it as `pending`. Previously reset
  rows still route through the cap label and escalation marker. Like
  posted-review closure handling, this may launch a hammer
  during watcher drain; drain stops new reviewer admission, not this closure
  handoff. The closer's eligibility, lease, retry cap and lifetime ceiling
  remain authoritative.
- **Closer-head re-review decline** (`src/closer-head-rereview-decline.mjs`).
  An `AMA automated recovery:` re-review on a head whose tip carries the closer
  trailer is never spawned. The watcher restores the row to `posted` at the last
  posted review's head and records
  `rereview_reason = system-rereview-declined:closer-head:<sha>`. Automated
  recovery reads that marker and does not ask again: it stalls, then pages once
  at its deadline unless the hammer stop hold owns the PR.
- **`retrigger-remediation` with no follow-up job**
  (`src/retrigger-no-job-handoff.mjs`). A `ci-blocked` row goes to the hammer
  through the CIBLOCKHAM-01 route. Otherwise the latest posted review becomes a
  follow-up job pinned to the live head (a PR with spent rounds stops at
  `max-rounds-reached`, where the round-cap hammer handoff owns it). With no
  posted review there is nothing to remediate. In every case the label is
  removed and the acknowledgement names the action and outcome; the watcher
  logs `no-job-hammer`, `no-job-job` or `no-job-none`.
- **Conflicting PRs are never held** (REMCONFLICT-01). While GitHub reports a
  merge conflict (`mergeable=CONFLICTING` or `mergeStateStatus=DIRTY`), the
  hammer stop hold releases with `releasedBy: ['conflicting']` and does not
  page, because the hammer owns merge-conflict resolution and a rebase is the
  only input change that helps. The closer's gates, lease and per-PR retry cap
  still bound the re-dispatch. Every non-conflict stop keeps the NOOWNER-01
  hold. On the remediation side, a CONFLICTING PR's `hq dispatch` carries
  `--allow-conflicted-base`, so the remediation worker starts at the branch tip
  instead of dying in provisioning. When an accepted `retrigger-remediation`
  starts no worker within 10 minutes, the PR gets one comment naming the
  refusal (`closer-lease-held`, `max-rounds-reached`, ...).

### Daemon decisions and decline recovery (NXA-06 / CIDEDUPE-01)

The daemon execution adapter consumes the same immutable snapshot/decision as
closure orchestration. Clean reviews and validated terminal heads use the
existing merge executor. The adapter's live head, checks and source-content
reads replace that generation before mutation. A moved head requires a new
head-bound decision; a missing head or failed read retains its explicit unknown
or error provenance. Terminal proof never follows a moved head.
Closure adopts the adapter's `nextActionShared` first, then folds any returned
`liveGate` and the execution result into that generation. Returned live facts
therefore survive even when they were not delivered through `onGateSnapshot`.

A daemon decline supplies evidence to `nextAction(snapshot)`. Confirmed failed
checks select a remaining remediation round or final hammer; confirmed conflict
selects hammer; pending checks and UNKNOWN select the bounded observer. A reason
without readable underlying facts selects snapshot refresh. Existing identity,
capability, protection and deterministic safety refusals retain closure recovery
before repair shortcuts. Retryable daemon transport exhaustion selects capped
repair through the common decision. Lease contention retains daemon ownership
and cannot steal a hammer's active lease.
Same-head `merge-retry-budget-exhausted` selects R08 hammer repair before the
R13 operator-approved daemon lane; established owners, holds, structural safety
refusals and retry caps still take precedence. Exhaustion from another head
cannot authorize repair on the current head.

NXA-07 deletes the disagreement-based route policy and decline classifiers.
Historical counter files remain diagnostic evidence; they grant no admission. Both merge paths still use the single
`classifyCheckRollup` classifier. Its closer scope excludes the service's own
status context; mutation-time daemon eligibility retains its existing scope.

The executor still enforces strict mode and domain policy, arming, HCP and
identity, current-head review/source proof, required CI/protection, the shared
merge lease, sanitized commit messages, bounded merge subprocesses and durable
audit/receipt delivery. A zero exit or already-merged transport reply retains
receipt reconciliation until a remote read confirms termination. Only a remote
merged read at the validated head produces the daemon merge-action receipt.
There is no local CI, new check, configuration key or rollout-evidence gate.

After normal deployment, operator/SRE observes the first natural daemon
candidate and the first hammer selected from a daemon decline through decision,
admission, lease and final remote outcome. Confirm no lease steal or verdict
policy change. If no hammer is needed, that observation remains pending.
Rollback is a caller-local source revert retaining safe execution mechanisms.
Code-worker validation performs no live observation, dispatch or operation.

### `merge-agent-skipped-ama-enabled`

Agent-os dispatcher refusal (AMA-06A). Fires when AMA is enabled and a
merge-agent dispatch did NOT carry the operator-fallback env. See
[`modules/worker-pool/RUNBOOK-debugging.md`](https://github.com/laceyenterprises/agent-os/blob/main/modules/worker-pool/RUNBOOK-debugging.md#common-debugging-scenarios)
for the diagnostic command + recovery playbook.

Expected when AMA is enabled and the dispatch isn't from a current-head
`merge-agent-requested` label.

### Strict findings that remain on the approved head

If a hammer closes without a new commit and the exact-head review still lists
non-blocking findings, inspect its closeout after the retry-cap page. Confirm
whether the findings still apply. If the review no longer reflects the code,
request a fresh exact-head review through the existing operator re-review
procedure. If the findings still apply, use the current-head
`merge-agent-requested` operator fallback for follow-through under its normal
review and merge gates. Keep strict mode enabled during per-PR recovery.
Over the first 24 hours after deployment, record distinct sampled strict
exact-head findings heads, retry-cap pages and manual
`merge-agent-requested` closures, with PR/head identities and page/closure
evidence. More than 3 retry-cap pages or more than 3 manual closures fails
operator acceptance and requires revisiting the policy before broader rollout.
The operator plan checks the half-open 24-hour window and requires a final
findings route for every sampled head. Supply the verified page and closure
evidence as `ACCEPTANCE_EVIDENCE_JSON`; an explicit empty array records zero
counts. No matching traffic leaves acceptance pending.
The committed operator plan is
`modules/worker-pool/post-merge-actions/AMASTRICTROUTE-01.yaml`.

### `not-eligible` reasons in the closer prompt audit

Each entry in the audit's `attempts[].preMergeReasons` (or
`attempts[0].reasons`) is one failing gate from SPEC §4.2. Common
reasons:

| Reason | Meaning |
|---|---|
| `verdict-not-settled-success` | The settled review is not eligible for direct close (and no current-head `operator-approved`). This fires when the latest review is `Request changes` **OR** — when `roles.adversarial.merge_authority.strict_non_blocking_remediation` is on (default) — when a `Comment only`/`Approved` review still carries standing or unknown-state non-blocking findings. In the strict-mode case it is emitted alongside `non-blocking-findings-present` (see that row); a `Comment only` PR refused with *both* reasons was NOT downgraded to `Request changes`. |
| `non-blocking-findings-present` | Strict mode (`strict_non_blocking_remediation`, default on): the settled review has standing non-blocking findings that have not been remediated, so the PR is not eligible for *direct* close. The hammer addresses the remaining findings. With `strict_mode` enabled, a terminal receipt can carry a superseded review but cannot clear findings on an exact-head review. `operator-approved` can override the verdict while strict mode still requires zero findings. The approval override of findings requires `strict_mode: false` and the existing approval and merge gates. A `known` count of `>0` triggers this; an `unknown` non-blocking state also fails closed in strict mode. HAM may waive this reason on authorized active HAM evidence only in the strict-non-blocking lane described below. |
| `blocking-findings-unknown` | Latest review does not expose a known structured blocking-finding count. |
| `blocking-findings-present` | Latest review has standing structured blocking findings. |
| `non-blocking-findings-unknown` | Strict non-blocking remediation is enabled and the settled review does not expose a known structured non-blocking-finding count. |
| `non-blocking-findings-present` | Strict non-blocking remediation is enabled and the settled review has standing structured non-blocking findings. |
| `risk-class-not-permitted` | PR's risk class is outside `cfg.eligibility.risk_classes` (and no current-head `adversarial-merge-requested`), or high/critical/unknown still require the two-key path. |
| `ci-not-green` | At least one external CI check is FAILURE / pending. |
| `branch-protection-missing-gate` | Target branch protection doesn't require the configured adversarial-gate context. Re-check §1 prerequisite. |
| `branch_protection_requirement_waived` | Audit/provenance reason for the explicit `branch_protection.required=false` opt-out on a no-branch-protection GitHub plan. This is not a refusal reason. |
| `label-adversarial-merge-blocked` | Current-head `adversarial-merge-blocked` is applied (with head-scoped evidence). |
| `skip-operator-skip` | A hard-stop operator label produced `operator-skip-label`; the watcher is deliberately holding merge/hammer/merge-agent closeout for an open PR. Terminal held PRs are cleaned up instead of held. |
| `stale-review-head` | The reviewed head doesn't match the PR's current head. |
| `pr-not-mergeable` | The PR is closed, or GitHub's `mergeableState` is neither `MERGEABLE` nor `UNKNOWN` (usually a conflict; also strict-mode `BEHIND` or an empty/unrecognized enum). Hammer-remediable for a conflicting or behind open PR: the hammer resolves the conflict or rebases. A closed PR or an empty-state read gets no hammer fix. |
| `pr-mergeability-unknown` | GitHub still reports `mergeableState` `UNKNOWN` after the watcher's bounded re-sampling (it recomputes after a push or base move). New closer dispatch and queue preparation wait for a known reading, including after an exhausted review cycle. The next tick re-reads mergeability and existing ownership or recovery holds can still be reconciled. On the daemon clean path an UNKNOWN-only miss inside the lease is re-sampled within the retry budget and then ends as the non-permanent `gate-read-failed`, so the head stays eligible for the daemon on the next tick (a diagnostics park record is still written, as for every non-merged daemon outcome). A pre-lease UNKNOWN decline is never counted as a closer→daemon route disagreement. |
| `primary-change-reverted` | Trusted first-hammer-parent history shows an author-changed region returning to the merge base, a removed line being restored, or a rename undone. AMA stops both hammer closeout and daemon merge; `operator-approved` does not bypass this gate. The daemon records this park reason for pipeline-health. Inspect the primary and final diffs and the finding authorization described below. The closer requests one exact-head review for an attributable, unverified text reversal. The reviewer receives the reverted regions and their removal commits. A still-unverified reversal after that pass enters scoped operator recovery. |
| `primary-change-unknown` | Evidence was read but cannot be evaluated: a capped history/file list, omitted patches without identical trusted blob evidence, truncated patches, or unsupported structural evidence. Head races are transient. Text renames (including pure renames) are supported through `previous_filename`. This fails closed without claiming a proven reversal; `operator-approved` does not bypass it. Retain the merge hold while recovering evidence. Deterministic unknown evidence enters the existing scoped escalation route immediately; it never masquerades as `gate-read-failed`. The daemon park records `reason: primary-change-unknown` with an inspection remedy. The recovery router pages after its existing six observations for the same head, deduplicating subsequent pages. Hammer context and stop output include the missing-evidence reason. CAPROUTE-01 holds legacy unknown hammer stops on the live head, including hammer-owner routes, and probes evidence once per closer pass. A computable answer releases the evidence hold through `primary-change-evidence`; ordinary merge gates still apply. |
| `primary-change-read-failed` | A transient GitHub read failed after the reader's bounded retry budget, or the head raced the read. Installation-token auth outages and cancellation are retryable reads. Permission, missing compare, malformed JSON and process-output failures now produce `history-read-failed` with `historyReadFailed: true` and the underlying error. An actual in-lease read failure remains non-permanent; a structural unknown is a scoped primary-change refusal. This is a retryable outage, including on PRs without hammer commits, and defers closure as `gate-read-failed`. It does not require operator adjudication or write a permanent failed-head marker. The next tick retries. |
| `remediation-pending` | Adversarial-review remediation work is owed before AMA can close. |

<a id="primary-change-evidence-authorization-and-disputes-hamintent-02--lac-1833"></a>

### Primary-change evidence, authorization and disputes (HAMINTENT-02)

REVERSALBLANK-01: preservation comparisons ignore blank and whitespace-only
edits and replacements that differ only in trailing whitespace. Removed-text
counts exclude blank lines. Mixed regions retain their content-bearing units;
a blank removal cannot waive content added by the same replacement.
BLANKLINEREVERT-01: a removed blank line is never itself a protected unit, even
inside a mixed region, so a formatter re-adding it is not a reversal. Content
removals in that region stay protected. If filtering blank removals and
trailing-only replacements leaves no content-bearing units, added content
retains protection over the remaining blank span. A final insertion beside or
between those restored blanks preserves it, and returning to base still refuses.
This preservation span does not collapse authorization units: each original
base line still needs its own finding coverage, so separate findings may
authorize separate lines of an equal-length replacement. Original patches
still bind reversal authorization, HAM content checks and rebase proofs. When
author units are skipped, the evaluator evidence (including the audit's `trace.primaryChange`)
includes `whitespaceOnlyUnitsIgnored`, counting skipped base-line units or
insertion anchors. Renames, opaque files, test-path rules and required-guard
proofs retain their existing rules. No configuration or operator override is
needed for whitespace normalization.

Primary-change diagnostic projection: a pure insertion can retain coverage when its Git diff anchor
shifts by one base line. Both patches must show the intervening line as
unchanged empty context. The final insertion must contain the exact original
lines in order, plus one trailing empty line for a shift to the next base line
or one leading empty line for a shift to the previous base line. A neighboring
protected insertion precludes this match. Reversal citations and commit
attribution still use raw patch coordinates and their existing proofs.

In a `primary-change-reverted` result, a `missingEvidence.regions` entry with
equal `start` and `end` is a merge-base insertion anchor. It represents the
whole insertion, even when that line number lands on a blank in the protected
head. For a readable insertion, use `missingEvidence.primaryHeadInsertions`
to locate the protected text. It names the exact primary head and the inclusive
span from the first through the last nonblank inserted line. The summary shows
the first span. These coordinates are for inspection. Preservation and reversal
proofs still use the original patch and check the entire insertion.

For a closer citation on an ancestor review, a pure insertion's finding range
must cover from its first through its last nonblank line. Git can group
surrounding blank lines into the insertion. The closer's patch must still prove
removal of the full protected insertion in its parent. For provenance, the
gate verifies the commit carrying the citation. An earlier lane commit must
prove its own provenance for any reversal it performed. Its lane owner supplies
no authority for a closer's later reversal.

PRIMARYDEADCODE-01: a finding-authorized deletion can leave an author-added
import or module binding dead outside the cited lines. Its reversal is part of
that deletion only when file contents prove it. The unit must be a pure author
insertion, removed by the authorizing HAM commit, in a Python (`import x`,
`from m import x [as y]`, private `_NAME = <literal or None>`) or JS/TS
(`import ... from`, top-level `const`/`let NAME = <literal>`) file. In that
commit's parent file every other spelling of each bound symbol, in code,
strings or comments, must lie on a line the same commit removes inside a unit
it authorizes under its citation, and at least one such reference must exist.
The head file must not spell the symbol and must not use dynamic namespace
access (`globals()`, `sys.modules`, `eval`, ...). `__init__.py`, public Python
bindings, multi-line or star imports and `export` declarations keep the
ordinary rule. A candidate that fails names `dead-code-proof-failed:<why>` in
`missingEvidence.rejected` (`reference-outside`, `string-reference`,
`all-export`, `dynamic-reference`, `re-export`, `reference-remains`,
`no-authorized-reference`, `public-binding`, `source-unavailable`,
`source-mismatch`, `unparseable`). An accepted proof is returned as
`derivedDeadCode: [{ path, line, symbol, commit, referencesCovered }]` in
parent-file lines. Content is read through the contents API only for a refused
declaration-only insertion. Blank-line, renumber, generated-content and
reversal-authorization rules are unchanged.

HAMENOBUFS-01: every production history reader projects compare metadata and
commit identity into pages of 100 without compare patches. Because GitHub caps
compare files at 300 with no file pagination, complete file evidence comes from
immutable merge-base/head trees, skipping equal subtrees and diffing individual
blob pairs locally; commit file reads paginate independently. A file/submodule
type transition diffs the file's full contents against empty bytes; a change
between two submodule pointers retains patchless gitlink evidence. Read errors
carry one `history read failed:` prefix, including when the reader already
supplied it. Each child output
is explicitly bounded at 25 MiB and exceeding that limit is a named read error.
A failed history read returns `historyReadFailed: true` with its diagnostic.
The dedicated helper exits nonzero and the close controller carries that
diagnostic into the hammer stop. Transient stops such as
`history-read-failed:transient:http-502` record the registered
`reason=history-read-failed`, retain the class in `reasonDetail`, and reach the
watcher's inconclusive retry path through an uncounted deferred audit.
Installation-token auth outages use `transient:auth-outage` even with HTTP 401.
Permanent stops such as `history-read-failed:permanent:http-404` retain their
classified reason, produce counted failures, and follow the ordinary stop-hold
policy. Legacy unclassified `history-read-failed` stops retain their existing
routing. Primary-change helper failures without structured history evidence
record a terminal failure audit before the controller exits. Missing evidence
never authorizes a reversal.

**Required guard authority (GUARDREVERT-01).** A required repository check may
authorize returning only the paths it explicitly forbids in pull requests to
the live base. `src/ama/guard-reversal.mjs` independently reads the branch's
required check contexts (including app binding), the latest failed check run
on the protected author head, its output/annotations naming the path, and the
latest successful run of the same check/app on the repaired head. An absent
path in a complete base-to-head comparison proves restoration; a base move
additionally needs an unchanged path between the merge base and the live base.
Only readable added/modified text files qualify; partial repairs, renames,
gitlinks, optional checks and unnamed paths retain ordinary preservation rules.
Unavailable or incomplete evidence grants no waiver. A guard must publish an
explicit path-specific prohibition in its summary, text or annotations; its
name or a generic failed CI run is insufficient. A matching annotation path
binds each title/message statement independently, including after sentence
punctuation; annotations on other paths and check summaries must explicitly
name the prohibited path in the same statement. Rejection phrasing accepts PR
context before or after that path's prohibition.

The audit's `trace.primaryChange.guardReversals`, daemon terminal-attempt
`guardReversals` and the hammer's live `githubGate.guardReversals` record
`Reversal-Authorized-By: guard:<check name>`,
the path list, failing/passing run IDs and exact head SHAs. This live evidence
is collected outside the immutable history cache, so a required-context or
check rerun change cannot reuse stale authority. The history cache version
also advances to collect the base identity needed by old cached refusals.

`guardRepairReviewCoverage` carries the approval across this pure CI repair
only when every other file's reviewed diff is identical. The rebase variant
requires a diverged reviewed-to-primary history, advancement from the reviewed
merge base to the current merge base, and identical remaining patches modulo
hunk-coordinate shifts. Coverage snapshots retain every distinct authoritative
review commit, so later comments from the same reviewer family do not erase an
earlier approval head. Any additional content change needs exact-head review.
HAM App validation, current-head CI, mergeability, lease and other safety gates
remain independently required by their existing execution paths.

**Deterministic refusal memory (GUARDREVERT-01).** The existing hammer stop
store now identifies structured terminal refusals by repository, PR, head,
sorted predicate reasons and canonical full missing evidence. A new attempt
number or reordered reason list cannot renew the same dispatch. All closer
routes consult it before eligibility/route branching. It pages once through
`ama_closer.hammer_stop_hold`, with the exact evidence and one unblock action.
A changed head, review evidence or external check status clears the refusal;
base/mergeability and explicit operator-hold release retain their existing
release semantics. A fresh primary-change probe also releases a missing-authority
hold when authority becomes verifiable or the missing evidence changes. An
unchanged refusal survives watcher restart and later audit deferrals; a distinct refusal has a distinct
page generation. Transient reads retain their bounded retry and page grace.

GUARDREVERT-01 sibling audit (sentinel trap 227):

| Authority or closer path | Disposition |
|---|---|
| Blocking finding citations; strict-policy non-blocking citations; original and rebased/superseded review snapshots | Retained identity, ancestry, kind, File/Lines and per-region verification. Guard authority is a separate whole-path proof. |
| First HAM parent; tagged and legacy HAM provenance; recorded-launch/builder-boundary provenance | Retained baseline selection. A guard trailer cannot choose a different author head. |
| Identical rename/blob preservation and test-region exemption | Retained. Neither grants guard authority to production paths or gitlinks. |
| Operator approval, PR stated intent and operator rationale | Retained. None waives the primary-change predicate or substitutes for a guard run. |
| HAM App head validation, completed-remediation chains, fleet signatures, pure-rebase coverage, non-reviewable/trailer-only deltas and closer-only stale coverage | Retained existing head-coverage contracts; they still run the shared primary-change check. Added only the proven pure guard-repair coverage. |
| `closer-head-recovery.mjs` and exact-review recovery for missing finding authority | Retained recovery. Verified guard repairs no longer emit the primary/stale refusal that would ask for an unnecessary review. Other content still needs exact-head review. |
| `ama-check`, terminal HAM validation, daemon pre-/in-lease gates and hammer in-lease gate | All consume shared primary-change authority. Added guard proof to the live hammer audit output. |
| Ordinary findings/CI repair, pending-CI mechanical closure, daemon-decline fallback, stale-closer resume and terminal-unmerged grace | Common pre-route deterministic-refusal fence; existing retry/lease limits retained after release. |
| Review-cycle-cap and CI-blocked final-owner routes; orphan/ownerless recovery and repair redrive | Same pre-route fence, including routes that previously bypassed the stop hold. The orphan repair prompt also names verified guard authority alongside finding authority. |
| Inline watcher dispatch and background closure queue | Both invoke the same fenced closer entry point. `skipMergeAgent` prevents legacy fallback from taking over an unchanged refusal. |
| Failed/cancelled/succeeded launch reconciliation, terminal no-merge remerge branches and retry-cap redrive | Reconcile existing ownership first; no new hammer bypasses the fence. Confirmed merges remain terminal. |
| Prelaunch admission retry, priority-flag compatibility retry and provisioning recovery | Retained bounded retries: these prove no hammer execution and are not predicate refusals. |
| Legacy merge-agent operator fallback and hosts with AMA disabled | Retained explicit existing routing. No new authority, automatic retry or cancel identity was added to `follow-up-merge-agent.mjs`. |

Both merge paths use `src/ama/primary-change.mjs`. The protected baseline is the
actual first parent of the first hammer commit still present in current PR
history. A launch without a commit anchors nothing; builder and remediation
worker pushes before that commit belong to the protected author change. A login alone is insufficient: an untagged identity-matching push must follow a trusted recorded hammer launch whose target descends from the builder boundary. The boundary is the opening build-completion identity head (`rowHeadSha`), or the earliest authoritative GitHub review head for callers without that ledger identity. The current produced-head attestation is not a builder boundary. A hammer-authored trailer cannot alter either source. Commits at or before the launch target remain primary. Explicit
`Closed-By: hammer (adversarial-pipe-mode)`, and legacy worker-class trailers
identify hammer commits independently of login. A hammer-authored `Reviewed-Head` trailer cannot select an older author
head. The primary diff resolves its merge base against the current PR base.
Both trees are evaluated in that protected merge base's coordinates. When
main integration advances the final comparison's merge base, collection first
proves the protected base is its ancestor and the protected author head is an
ancestor of the final head, then rereads the final diff from the protected base.
Missing or unrelated bases, lost author ancestry, and incomplete projections
remain refusals. The PR-range history still selects the first hammer; upstream
hammer commits brought in from main cannot replace the author boundary.
Hammer closure detection
uses the terminal commit trailer block. Finding-based reversal authorization additionally
uses `hamCommitIdentityMatches` with the trusted HAM login set
(`hamAuditCommentAuthorMatches`): reject any linked non-HAM author or committer;
otherwise accept a linked HAM author, or an unlinked author with a linked HAM
committer and all three terminal trailers (`Worker-Class: hammer`, including
`hammer-corp` / `hammer-claude`, `Worker-Ticket: HAM` / `AMA-PR-<n>`, and
`Closed-By: hammer (adversarial-pipe-mode)`). A HAM committer stamped onto a
linked foreign author cannot authorize reversals, even with valid trailers.
Binary and omitted-patch files pass with an identical GitHub blob SHA and change status,
or the declared-derived-artifact proof described below; otherwise preservation
remains unknown. Structural hammer merge refusals
are audited immediately with their primary-change reason, while read failures
retry within the bounded gate window. Every
changed region in production and config paths must still differ from that base, and removed-line occurrence
counts must survive (whitespace is normalized). In-place fixes to added author
lines are allowed. A preserved result means syntactic region coverage only; it cannot detect adjacent constant changes, false guards, or moved removed lines. This syntactic check does not prove semantic intent;
reviewers and the hammer still inspect inversions and neutralizations.

A later cross-file move preserves an added author region when its ordered
content appears in newly added lines of a different production path. Matching
ignores whitespace and blank lines. Existing copies, reused destination spans
and test destinations confer no move proof. Scoped history reads expand to
destination patches only when the protected change contains a possible moved
insertion. Whole-file rename and author deletion proofs retain their existing
requirements.

Within the same file, an added author region can also retain coverage when
its normalized lines form a contiguous span backed by additions in the final
patch. Matching trims and collapses whitespace and skips observed blank lines.
An unchanged prefix or suffix of the span can account for Git's alignment only
when an identical added copy directly adjoins the opposite edge. The evaluator
reserves that added copy along with the span. Each addition counts once.
The evaluator first reserves surviving additions at the original location,
including those in partially preserved regions. Longer displaced regions are
matched first, and each requires exactly one destination among the unused
additions. A pure insertion with blank padding within the original anchor's
base hunk still requires the
byte-exact shifted-insertion proof above. The data-model catalog retains its
dedicated field move proof. Same-file matching adds no content reads and gives no
coverage for a restored author deletion.

When an exact-head reversal still lacks verified authority, the closer queues
one full review for that head with a **Reverted primary-change regions** section.
Each entry names the file, the span on the protected author head and the commit
that removed it. The closer keeps merge closed while the review is pending. An
authoritative posted review with known zero blocking findings authorizes the
recorded regions at that head, and closure records its review ID and head as
`Reversal-Authorized-By` evidence. A subsequent push requires a fresh
preservation evaluation even when the protected file has identical bytes.
The contextual review stays bound to its reviewed commit. If authority is still
missing at a new head, that head is eligible for its own contextual review
request: the earlier head's consumed request does not exhaust it, and the
PR-wide review-attempt and retry counters remain preserved. An independently
verified historical lane citation can still cover the same source region at
the new head under the usual attestation, ancestry and finding checks.
Blocking findings enter ordinary remediation.
An exhausted request or a new unverified region on the same head follows the
existing operator route. Structural or unreadable evidence uses its existing
route. CI, strict non-blocking remediation and all other merge predicates still
apply.


Test paths (`test/`, `tests/`, `**/*.test.mjs`, `**/*.test.js`, and
`**/__tests__/**`, including fixtures under test directories) are excluded from
`primary-change-reverted` and reported as informational `testRegionsChanged`
evidence. CI verifies tests against the final head; test repairs mandated by
findings are allowed. Reviewers must still flag inversions or neutralizations of
the tested primary-change behavior. Renaming production code into a test path
does not preserve its protected baseline, even with identical bytes and a
trusted hammer rename proof. Both rename-proof destinations and the final
diff's renamed paths enforce this production-to-test boundary. Finding-based
reversal authorization also refuses a production-to-test rename before checking
removal coverage, including a rename patch that replaces every protected line.
A removed source plus an added test destination with the same valid blob SHA
is likewise refused as a move; an unrelated test addition does not turn a
cited deletion into a rename. Chained renames
from a builder-renamed path may collect the same identical-blob hammer proof
when both the intermediate path is absent and the merge-base name remains
removed or renamed; restoring the merge-base name does not qualify.

An added text file may also move with finding-authorized edits.
This proof requires a trusted HAM commit whose sole parent is the reviewed
primary head, an admissible cited finding explicitly recommending
`Rename <source> to <destination>`, and source-line coverage for every edited
patch segment. Paths may be backtick-quoted or unquoted; an unquoted destination
may end in a sentence period followed by whitespace or end of text, without
matching a longer extension. An insertion immediately after EOF requires cited
coverage of the last original source line. The primary, reviewed and HAM-parent
source entries must match.
Applying the complete HAM patch to that source must reproduce the complete
final added destination, whose blob must match the HAM destination. Production
destinations under test paths, existing destination collisions, opaque patches,
rebased or chained edited moves do not qualify. Other paths retain their
ordinary preservation checks. Comment-only findings still require strict
non-blocking remediation mode. This proof changes no live merge gate.

### Mechanical migration renumbers (MIGRENUMBERDERIVED-01)

The shared primary-change collector recognizes an author-added Python migration
renumber as `mechanical-migration-renumber`. A single destination must retain the
name suffix and migrations directory (`migrations/` or `migrations/versions/`),
increase its numeric prefix, and leave the old path absent. Hash-verified immutable
blobs must match byte for byte after normalizing only module-level `revision` and
`down_revision` literals, the numeric member of a `REVISION` tuple, and matching
`Revision ID` / `Revises` lines in the initial module docstring, including lines
with leading spaces or tabs. That whitespace remains byte-protected. Predecessor
identifiers must name the immediately preceding revision; operations, imports,
comments, tuple descriptions and all other bytes remain protected.

A matching registry tuple must also change in `migrations/__init__.py`,
`migrations/registry.py` or `migrations/revisions.py`: a top-level `REVISIONS`,
`MIGRATIONS`, `REVISION_REGISTRY` or `MIGRATION_REGISTRY` sequence (case-insensitive,
optional leading underscore) contains exactly one `(number, "name")` entry for
the migration. The string may be its suffix, numbered stem or filename. All
other registry bytes must match the protected author snapshot. This does not
exempt unrelated registry or source changes. Unsupported layouts, missing or
unreadable blobs, ambiguous renames and unmatched registries supply no proof;
the existing reversal authorization still applies.

Registry comparison normalizes body-verified candidates in the same migrations
directory together (at most eight candidates per proof collection). Each must
have exactly one matching tuple in both registry snapshots. Pair-specific
markers preserve tuple order and identity; duplicate or missing entries,
changed operations and unrelated registry edits still supply no proof.

Proofs are recomputed after history-cache lookup, without running migration code
or a generator. They bind both paths, both migration blobs, both registry blobs,
the protected author head, candidate head and merge base. The predicate returns
them as `derivedChanges`; eligibility, closure observations, daemon audits and
merge-action receipts retain that classification. The hammer passes its last
passing exact-head gate snapshot to receipt publication. No operator step is
needed for a proven renumber; every other merge predicate still applies.

MIGRENUMBERDERIVED-02 also recognizes `<package>/alembic/versions/NNN_<rest>.py`.
Revision literals may carry the number as a prefix or suffix. A changed
`down_revision` must name an existing lower-numbered wrapper's exact revision
in the same directory at each immutable head; truncated trees or unreadable
blobs decline proof. Only the leading timestamp in `SOURCE_NAME` may change;
the remaining SQL identity, imports and upgrade/downgrade bodies remain byte
protected. A leading timestamp in the wrapper filename may likewise change.

This layout additionally requires an author-added
`<package>/src/.../*revisions/rNNN.py` module paired with its higher-numbered
rename. Only module-level revision metadata may differ; all operation bytes
must match. The adjacent `__init__.py` must swap exactly one literal in a
top-level `_MODULE_NAMES`, `REVISION_MODULES` or `MIGRATION_MODULES` sequence
(case-insensitive, optional leading underscore). Every other registry byte is
protected. A registry swap alone supplies no derived authority. Head pins in
test files retain the existing test-region policy.

MIGRENUMBERDERIVED-03 keeps that author baseline even when later rebases leave
it outside the candidate head's ancestry. Each snapshot uses its own verified
merge base, rather than requiring every merge base to equal the protected
snapshot's old base. Numeric and `YYYYMMDDTHHMMSSZ` source timestamps receive
the same narrow normalization. Complete repository trees larger than 10,000
entries fall back to immutable directory walks; after the first oversized or
truncated recursive response, later heads in that collection use walks directly.
Every walked directory remains
complete and capped at 10,000 entries (at most 32 path components).

An author snapshot may instead contain a wrapper and an added SQL source before
the ordinal Python module was introduced. This separate `moduleOrigin:
author-sql` proof requires byte-identical author/final SQL, a strictly literal
`PostgresMigration` declaration embedding that exact SQL, and exactly one module
registry insertion relative to the snapshot's own immutable base registry. The
new module slot must be absent from that base. Literal decoding accepts only
escapes shared by JSON and Python; escaped slashes and Unicode surrogate escapes
refuse proof. No Python runs. This path cannot waive author-owned module or registry changes: those still require the paired
module and exact registry swap above. All observed module operation/downgrade
bytes must match after revision/source timestamp normalization. Earlier snapshots
may contain only an author-equivalent SQL-backed wrapper and unchanged SQL
before module introduction, including mechanical wrapper renames. Once a module
is observed, later snapshots must retain a matching module proof.

Every snapshot is checked against the original author bytes, including staged
filename/revision repairs. Intermediate declared revisions can lie between the
author revision and final slot; the final declared revision must match its slot.
An intermediate snapshot can retain the author filename while its metadata is
updated. Every Alembic observation now retains its body-verified
`chain[].revisionNumber`: declared revisions cannot decrease, exceed the final
slot, or finish at a revision different from that slot, even after divergence.
Filename resets after divergence still require head-bound `rebased: true` and
`migrationRenumberAncestry.status: diverged`; no filename slot may fall below
the author's original slot. The ancestry record is scoped to the shared
protected-primary/candidate-head pair, so sibling proofs read the same immutable
status. `diverged` selects rebase authority and `ahead` selects ancestral repair;
these modes cannot differ between proofs at the same head pair. Strictly
increasing sibling proofs require neither exception. At the author and final
heads, wrapper-body validation checks declared revision literals directly against
the filename slot; only intermediate snapshots may override that slot number.
An absent or out-of-bounds override still requires the strict body check.

The proof can also certify bounded ancestral metadata repair for
`moduleOrigin: author-sql` only. The immutable author-to-final compare must be
`ahead` with the protected primary as its merge base and a commit count equal
to the full diagnostic range. Every adjacent snapshot must independently be
one commit ahead of its predecessor, including the primary-to-first step.
After all existing wrapper/SQL/module/registry proofs succeed, the proof also
requires a unique selected predecessor wrapper in every snapshot and the
protected primary. That wrapper, its SQL source and ordinal operation module
must be byte-identical to each snapshot's independently selected base. Parent
certification reuses the merge base already resolved by each snapshot proof,
including SQL-only and unchanged-author observations, without a second compare
read. Before module introduction, the entire registry must also equal that base.
After introduction, the existing exact insertion and module-identity proof applies.
Unreadable, absent, ambiguous or changed predecessor evidence refuses with
`repair-predecessor-unproven` (read failures retain their existing diagnostics).

Such proofs carry `metadataRepair: true`, head-bound `ahead` ancestry with the
protected primary merge base, and ordered `parentOperations` bindings for the
primary plus every diagnostic snapshot. Equal filename observations may change
only independently proven metadata at the same path. A filename reset requires
a strictly advancing declared revision. A real declared-revision decrease,
reset without revision advancement, unexplained edit or skipped history still
refuses. This does not authorize a general ancestral renumber rollback. Other
chains retain their existing increasing filename rule. Repeated identical
wrapper observations collapse to the latest head only after every snapshot has
been independently checked; parent bindings retain every observation.

The offline immutable PR9692 corpus and boundary tests are documented in
[test/fixtures/migration-renumber-9692/README.md](../test/fixtures/migration-renumber-9692/README.md).
See the [SEV3 RCA](https://github.com/laceyenterprises/adversarial-review/commit/c0a7867c5f8687c69b192445bd1f2e6621525ae0).

The ancestral migration metadata repair continuation handles the Agent OS ledger's applied
`successful_rss_index_339` revision in wrapper and helper slot 340. The
exception is anchored to immutable main commit `283d06e4` and that specific
parent path and declared revision. The collector checks the Git tree and blob
object IDs, the parent wrapper, its registered module and SQL, and the protected
author's predecessor. The protected author and integrated snapshots must each
add exactly the child wrapper, helper, SQL and registry entry to their respective
base migration directories. The child moves from slot 340 to 341 with the same
SQL and operation bytes. Main's slot 340 remains intact.

The first-parent path from protected author to candidate head must include every
diagnostic snapshot and start its integrations with a two-parent merge of
`283d06e4`. A path whose first merge integrates a different parent, or has no
merge, falls through to the general snapshot proof without this exception's
authority. First-parent integration proof allows subsequent two-parent main merges only when each
second parent independently advances the prior main parent, is in the ancestry
of the observed trusted `main` base, and has exactly the same migration
directories as `283d06e4`. The last integrated parent must match the PR
comparison merge base. The migration directories must agree with the author
snapshot before the first integration and the proved integrated snapshot from
that point onward, including at every later merge. The certificate binds the
repository, both heads, both merge bases, the observed base and commit parents,
the later main tree objects, and the exact preservation paths and blobs. The
native primary-change evaluator consumes it in the same evaluation that
collected it. Audit copies describe the proof. A subsequent evaluation recomputes
it from immutable objects. The [offline PR #11143 witness](../test/fixtures/migration-renumber-11143/README.md)
records both published integrations.

The proof also covers the next slot collision. A child originally in slot 341 can
name the applied `successful_rss_index_339` in slot 340 and move to slot 342
when main has added its own registered successor in slot 341. The old base's
three ledger migration directories must match the immutable RSS main anchor.
The protected and integrated snapshots must each add exactly the child wrapper,
helper, SQL and registry entry to their respective bases. The collector verifies
both registered predecessors against their SQL, checks the ordered registry
insertions and compares the child's wrapper and module byte for byte after
normalizing revision metadata. The child's SQL blob must be identical.
Complete file lists must agree with the tree objects, including main's
replacement of the projected `r341.py` path. Every first-parent snapshot must
preserve the corresponding migration trees before or after the single
integration of the trusted comparison base. The observed `main` base may advance
beyond that comparison base: the collector requires forward main ancestry and
a diverged comparison to the PR head whose merge base is still the integrated
comparison base. When both bases are equal, the PR head comparison must be
ahead. Commit and migration-tree reads run in batches of at most four snapshots;
ancestry and preservation checks consume those snapshots in first-parent order.
A successful `mainIntegration`
certificate includes `historicalParent` alongside the active `parent` and
uses the same evidence-object and proof-object binding.

Deterministic integration refusals use `main-integration-ancestry-invalid`,
`main-integration-source-name-mismatch`, `main-integration-blob-missing` or
`main-integration-directory-missing` for those structural errors. An ancestry
or migration-tree mismatch leaves `main-integration-unproven`. Transport
failures retain `snapshot-read-failed`. The slot 341 to 342 path reports
`historical-parent-snapshot-unproven` when its checks decline proof.
A copied or edited certificate,
including an unchanged proof attached to a spread/cloned evidence object, refuses with
`main-integration-certificate-unbound` on the consuming evidence. Callers must
pass the original collected evidence object to the native evaluator. These
diagnostics do not grant preservation authority or change refusal identity.

`proveMigrationRenumbers` retains its array return and records failed attempts
on the supplied transient evidence as `migrationRenumberDiagnostics`, with
`{ proven: false, reason, headSha, path?, detail? }`. Refusal diagnostics include
these records as a sibling `migrationRenumberDiagnostics` field outside
`missingEvidence` and its bounded summary. Deadline, read budget, range, snapshot,
merge-base and chain failures remain visible without displacing region history
or changing deterministic hammer-stop identity. Legacy missing-evidence diagnostics
and their summary suffix are excluded from stop keys and probe comparisons.
The latest 128 records are retained, including the terminal reason.
PRs without migration candidates record no proof failures and skip timer/load
sampling. Candidate collection has one nominal 90-second deadline, scaled once
by the existing load helper (540 seconds at the default maximum multiplier,
with its shared 3600-second inflation ceiling), at most 64 distinct hammer snapshots and 512 cached
immutable reads. Optional proof failures retain the ordinary reversal refusal.
These proofs and diagnostics remain outside the history cache.

Post-merge SRE evidence (SEVDOCS-333): inspect the next natural renumber's merge
receipt for `derivedChanges[].classification: mechanical-migration-renumber`
and confirm it merged without reversal authorization. This is live verification
for SRE after deployment, not a worker action or a new check.

### Declared opaque build outputs (PRIMARYOPAQUE-01)

Repositories opt in through the existing `scripts` object in a checked-in
`package.json`, without AMA configuration or another status check. For example,
`sdk/node/package.json` can declare:

```json
{
  "scripts": {
    "build:artifact:fixture-sdk-1.0.0.tgz": "npm pack --ignore-scripts --offline"
  }
}
```

The script suffix is an exact output path relative to that manifest, whose
directory is the build working directory. Ancestor manifests are searched from
nearest to repository root. The same nonempty script must exist at both the
protected author's head and final head; a closer cannot introduce or change its
own build authority. This supports added or modified files at the same path
with the same change status. Removed files and structural changes retain their
existing rules. Text source preservation is evaluated independently.

The shared collector materializes the final head's immutable GitHub tree into
an isolated scratch worktree, validating every fetched blob's Git hash. It
does not expose a live checkout, Git hooks, credentials, inherited environment
or installed repository dependencies. Symlinks, submodules, unsafe paths,
truncated trees and unavailable sources decline proof. Each declared output is
removed before building, and each build starts with fresh head sources. Existing
tracked `.home` and `.tmp` directories are supported. Source file mtimes and all
directory mtimes (including the scratch root, output parents, `.home` and `.tmp`)
are fixed to epoch zero after output removal and sandbox directory setup, just
before executing the build. `SOURCE_DATE_EPOCH=0`, UTC and a fixed locale
are supplied. The resulting regular file must match the final head's **exact
Git blob SHA-1**; archive contents are not normalized for comparison. Repositories
whose tool still embeds nondeterministic bytes must fix their recorded build.

Builds have a 30-second process-group budget and the complete proof has a
nominal 120-second load-scaled budget, at most four changed candidates, 10,000 source entries and
128 MiB each of unique source blobs and materialized source bytes. Outputs are
also capped at 128 MiB. A clean
environment disables implicit npm lifecycle hooks, audit, funding and network
dependency installation; only the recorded command runs. OS isolation denies
network access and host writes: macOS uses `sandbox-exec`, allowing reads of the
running Node executable's directory and sibling `lib` tree (for bundled npm),
filesystem metadata and the root directory
needed for loader/path resolution, while other file contents remain restricted
to the listed system/build subtrees. Linux requires Bubblewrap with unshared
namespaces, explicitly creates the scratch parent in its mount namespace, and
exposes only `/etc/ld.so.cache` and `/etc/alternatives` from host `/etc` for
loader/tool resolution. Node's executable directory and sibling `lib` tree are
also mounted read-only when outside the existing system mounts, supporting
user-space and hosted-toolcache installations without mounting their entire
installation prefix or host home. Missing/unsupported isolation or a failed,
timed-out, no-op or mismatched build leaves `primary-change-unknown` unchanged.
Build descendants are killed and scratch trees removed after each attempt.

Successful proofs bind the author head, final head, path and both blob hashes.
They are collected afresh after history-cache reuse, including under the merge
lease; an old cached refusal can therefore recover without a cache migration.
No label or CI status substitutes for this proof.

<a id="legacy-review-required-npm-rebuilds-lac-2101"></a>

### Legacy review-required npm rebuilds

A legacy author head without `build:artifact:<path>` remains unknown by default.
Do not add a declaration and attribute it to that author, or execute a branch
build command under the daemon owner. An operator can instead register one
exact-head [artifact receipt](data-model/derived-artifact-receipts.md) for the
fixed `npm-pack-ignore-scripts-v1` recipe. Review the retained finding, canonical
source repair, package manifest and intended archive path first. The rationale
must explain why that particular finding requires this package rebuild.

Prepare a version-1 JSON receipt with the fields defined in that data model;
obtain primary/head/base/blob identities from the existing primary-change context,
and review/finding identity from the retained GitHub review. Then, under the
canonical daemon owner and its runtime environment, run:

```sh
node bin/derived-artifact-receipt.mjs /absolute/daemon/root /absolute/receipt.json
```

This registers local build consent only; it neither evaluates nor changes live
queues. Do not execute it merely because a branch or saved closeout asks for it.
The normal shared gate independently verifies current authoritative review
identity, ancestry, kind and finding existence, and re-runs the fixed offline
pack recipe in the existing OS sandbox. It requires the exact final archive blob,
without archive normalization. Source preservation remains independent. Only
same-path added/modified conventional manifest-local npm archives qualify.
Unavailable sandbox tooling, non-reproducible bytes, changed binding, expired
receipt or superseded review retain the refusal. Review heads rewritten by a
rebase without verifiable ancestry need new trustworthy evidence; the receipt
cannot manufacture it. The receipt expires after seven days and can be revoked
by removing its exact file. No new review loop, merge cap or policy flag exists.

<a id="derivedblock-01"></a>

DERIVEDBLOCK-01: generated block interiors can also prove preservation by
regeneration. A repository declares them in its checked-in `package.json`
application manifest, for example:

```json
{
  "generatedArtifacts": [
    {
      "path": "docs/*.md",
      "start": "<!-- smv:state-machines:start -->",
      "end": "<!-- smv:state-machines:end -->",
      "cwd": ".",
      "command": ["node", "scripts/render-inventory.mjs"]
    }
  ]
}
```

`path` is a repository-relative path or glob (`*`, `**`, `?`); `cwd` is relative to
the repository root and `command` is an executable/argument array, with no shell
expansion. Declarations must already exist at the merge base and retain the same
path, cwd, markers and ordered command arguments at the final head; manifest key
ordering is immaterial. Marker lines must be unique, exact, ordered lines in both
versions; the markers themselves remain protected author content. Only existing
modified text files qualify; additions, deletions, renames and opaque files keep
their existing rules.
Each matching declaration is evaluated independently: missing or ambiguous markers
and generator failures skip that candidate without discarding other proofs.
Missing base or final-head markers raise a block read failure before checkout;
missing regenerated markers raise an output failure after checkout and generation.
If no declaration supplies a proof, skipped candidates emit one bounded diagnostic
naming the artifact path and a fixed failure stage/reason. A successful proof
suppresses skip warnings from other candidates. Missing or non-directory working
directories fail at the generator stage. A failed candidate never supplies
preservation evidence.

On a region refusal, shared primary-change collection reads exact regular-file
Git blobs from `localRepository`, the domain's `remediationCloneReferences[repo]`,
or a `rootDir` checkout with at least one locally configured GitHub origin URL
matching the subject. The fallback accepts only `git@github.com:OWNER/REPO`,
`ssh://git@github.com/OWNER/REPO` and `https://github.com/OWNER/REPO`, each with an
optional `.git` suffix and case-insensitive host and owner/repo matching. SSH host
aliases, explicit ports, HTTPS credentials and trailing slashes do not match;
use a registered `remediationCloneReferences[repo]` for those local clones. It checks
the artifact, declarations and eligible regions before fetching or checking out
a tree. Proof retries issue no GitHub manifest requests. Missing or unreadable
references and objects retain the refusal. Git cannot lazily fetch missing
objects, and proof collection has no remote fallback.
An eligible generator runs from a fresh scratch checkout at the exact head with
the declared block interior cleared. Scratch fetches only the head and merge base;
primary-head blob reads use the local source directly. The checked-out artifact
must match its Git blob before generation. Checkout attribute conversions such as
`eol=crlf`, `ident` or `working-tree-encoding` that change the candidate bytes retain
the refusal with `checkout-blob-mismatch`; a materialization failure still reports
`checkout-failed`. This byte requirement applies to both block and whole-file
proofs. The generator must
recreate the final-head block bytes exactly, so a no-op or hand-edited output
cannot supply proof. Verified base-coordinate interiors are excluded from author
line preservation; these match the old-side coordinates of primary diff units,
even when the author inserts or deletes lines above a block. An empty merge-base
interior has a zero-width interval that admits insertions at that boundary,
without admitting positive-width marker edits. Outside regions and
other files are still evaluated normally. Regeneration must also leave all bytes
outside the interior unchanged, including marker lines and paragraph separators.
Interior removal and exterior comparison use UTF-8 byte offsets, preserving
multi-byte text in prose, markers and generated content.
A generator that erodes a surrounding paragraph boundary supplies no proof.
The proof binds the path, head SHA and merge base. It is collected after history
cache reuse, so cached refusals can recover without purging history.

GENERATEDPRIMARY-01: a whole generated text file can use a `Generated by`
declaration with a backtick-delimited command in its first five lines, for
example, ``Generated by `python3 -m sample.render --write`; definitions are the source.``
Plain, Markdown heading, HTML-comment and line-comment headers are recognized.
The exact header line and its position must be unchanged between the protected
primary head and final head. The header need not exist at the merge base, and no
package manifest is required. Commands run from the repository root as executable
and argument arrays under the same sandbox and deadlines as generated blocks.
Only simple whitespace-separated arguments using letters, digits, underscores
and `./:=,@%+-` are recognized; quoting, shell expansion and ambiguous headers
retain protection. No shell evaluates the header.

The scratch output file is deleted before generation, and the complete regenerated
file must match the final-head bytes exactly. A successful proof excludes all of
that file's base-coordinate preservation units and removed lines and binds the
primary head as well as the final head and merge base. Source declarations and
generator code in other files remain protected. Like block proofs, this applies
to modified text files; structural changes and opaque outputs retain their rules.
Changed or missing headers, hand edits, no-op generators, unavailable generators
and timeouts keep the existing refusal. Proof collection remains outside the
history cache; no reversal authorization or merge check changes.

GENERATEDPRIMARY-02: the code-pr domain registers agent-os's provision-managed
worker base in the existing `remediationCloneReferences` map. Provisioned worker
worktrees share that object store, including their PR heads. Only eligible proofs
fetch immutable identities locally into scratch. Missing root `package.json`
means no block declarations, while a whole-file proof can establish eligibility
without a manifest.
When no proof succeeds, failed or skipped candidates emit one `[derived-content]`
warning per repository/PR/head/path per proof attempt through the existing log channel.
The warning names a fixed failure stage/reason and the subject; subprocess
output, commands and host clone paths are excluded. A fallback failure does not
produce duplicate warnings. Missing objects, malformed manifests and failed or
mismatched generators still supply no proof.

Generators run with a sanitized environment, scratch HOME, no host credentials,
network denied and writes confined to scratch, using macOS `sandbox-exec` or
Linux `bwrap`. macOS permits reading the root directory entry and metadata of
scratch ancestors for runtime startup, without granting reads of other descendants.
Linux creates every scratch mount ancestor in parent-first order, including
nested custom temporary directories, and exposes only
the dynamic loader cache from `/etc`, rather than host configuration. Each
generator has a ten-second process-group deadline. The nominal proof deadline is
thirty seconds and checkout commands have a nominal fifteen-second cap. Proof
cancellation ends checkout process groups before scratch cleanup. No dependency installation
or network access is available to generators. Missing sandbox support, unavailable
commits, generator failures, duplicate/missing markers and byte mismatches retain
the existing refusal. This supplies evidence to the existing primary-change
predicate and adds no CI check, status, override label or host config key.

<a id="legacy-generated-preservation-lac-2101"></a>
<a id="legacy-generated-preservation"></a>

**Agent OS legacy generated JSON preservation.** After the existing
generated-content proof cannot resolve a `reversal-authorization` region refusal,
the shared collector can request a whole-blob proof for these exact paths in
`laceyenterprises/agent-os`.

- `scripts/ledger-sql-baseline.json` permits source-derived line refreshes while
  preserving author findings, counts and row order.
- `platform/app-sdk/state-machines.json` permits the producer's canonical Python
  AST inventory ordering while preserving authored declarations and other inventory.
- `modules/worker-pool/failure-classes.json` permits the producer's alphabetical
  placement of complete class entries while preserving their fields and nested arrays.

Both diffs must provide complete, readable `modified` evidence. The collector
uses the protected merge base, first closure parent and exact candidate head.
All three immutable Git trees must supply non-executable regular files whose
complete bytes agree between the history reader and the code-pr domain's
registered `remediationCloneReferences` store. The author must descend from the
merge base and the candidate must descend from the author. Rewritten history
continues through the existing preservation rules.

The collector runs one fixed argv command in the derived-proof sandbox.

```text
python3 -I <deployed-agent-os>/scripts/verify-legacy-generated-preservation.py
  --repo <registered-object-store> --repository laceyenterprises/agent-os
  --base <merge-base> --author <primary-head> --head <candidate-head>
  --path <refused-path>
```

Resolve the executable from `AGENT_OS_DEPLOY_CHECKOUT` or the configured
`roots.deploy`. The sandbox grants read-only access to the deployed producer
directories and registered Git metadata, with network disabled, bounded output,
process-group cancellation, and the existing deadlines. Linux uses
`--ro-bind-try` for these read-only mounts so absent auxiliary directories do not
prevent sandbox startup; missing dependencies needed by the verifier still fail
the proof. Branch objects supply
data to the deployed verifier. The verifier requires its inputs to be unchanged
across base, author and candidate and checks the permitted transform across the
complete artifact. Advancing deployed main can change proof acceptance for
unchanged anchors. Exit zero and exactly the version-1 JSON tuple `repository`,
`base`, `author`, `head`, and `path` are required. The predicate rebinds the tuple
and author/candidate blob IDs before treating that path as preserved. Each other
path and each remaining merge gate still has to pass.

Missing or incompatible producer, missing objects, incomplete or opaque diffs,
renames, deletions, unsupported modes or ancestry, changed producer inputs,
byte or tuple mismatches, unavailable sandbox, timeout and invalid output retain
the refusal. Proof is evaluated outside the durable history cache.

Land and deploy the Agent OS producer from
[agent-os#11208](https://github.com/laceyenterprises/agent-os/pull/11208) before
activating the reviewed consumer. A source merge alone does not supply the
deployed executable. Root owns any re-evaluation of the original PRs using
fresh live inputs and ordinary eligibility once both sides are active.
The [immutable replay results](https://github.com/laceyenterprises/adversarial-review/commit/046c0d0316865852eb123d3ed187f6da97129618) cover only source evidence.

<a id="agent-os-catalog-field-placement-lac-2229"></a>
<a id="agent-os-catalog-field-placement"></a>

**Agent OS catalog field placement.** The shared primary-change collector can prove a top-level string field moved
within `laceyenterprises/agent-os`'s `docs/data-model/catalog.json`. The
GENCONFLICT registry identifies that projection and the catalog README
specifies its ordering. The collector applies that repository and layout
directly, without taking proof policy from the PR.

The protected patch must add the field as one standalone line at an insertion
anchor the gate would otherwise refuse. The key and its
`catalog.d/fields/<key>.json` fragment must be new relative to the protected
merge base. Both heads must have the identical single-key fragment and the
same string value in the projection. The final projection must move the field
into the assembler's identity order, using the exact merge-base
`legacy-order.json` at both heads. The catalogs, order file and fragment must
round-trip in the assembler's wire format, which rejects duplicate keys even
inside other values. All files used as evidence must be ordinary Git data
files. The proof covers only that zero-width base-coordinate insertion.
Existing line checks still evaluate every other protected unit, including
domain edits and array entries. The collector requires exactly one refused
single-line insertion candidate in the catalog. If two or more such candidates
remain, it attempts no catalog field proof; the ordinary preservation and
authorization checks apply to all of them.

Daemon and hammer collection use their authenticated history reader to walk the
immutable Git trees and verify the blob hashes. A head can therefore be proved
even when an external publisher's objects have yet to reach the worker clone.
Diagnostics use that same reader; there is no separate local-clone reader.
The proof binds the protected head, final head and merge base, and is recomputed
outside the history cache. Each qualifying evaluation can require up to 15
non-recursive tree reads and eight blob reads before immutable reader cache reuse,
including three complete catalogs. Blob responses are base64 encoded through
`gh` under the history reader's `GH_LOOKUP_MAX_BUFFER` (25 MiB) output bound and
the collector's shared read deadline. This cost can recur on each closer,
daemon or hammer evaluation while another merge gate holds the PR.
No generator executes for this proof.

A failed proof emits one bounded `[catalog-field-move] proof skipped` warning
with a fixed reason such as `fragment-mismatch`, `order-changed`,
`not-identity-order` or `noncanonical-json`; it includes sanitised PR identity,
never raw catalog content or exception text. History read, auth, transient
transport, invalid-history and cancellation errors propagate to the shared
history-read failure path instead of becoming a reversal refusal. Other proof
failures retain the existing preservation and finding authorization checks.

**Agent OS stale catalog projection.** When an Agent OS PR drops
an older `docs/data-model/catalog.json` edit, the source gate can prove that
one added record in a pre-existing domain was a projection of its
`catalog.d/domains/` fragment. It obtains the assembler fingerprint from the
live PR base in `laceyenterprises/agent-os` on `main`, compares it to the
reviewed pin, and requires the same recipe and legacy ordering at the
protected merge base and both PR heads. The collector uses the reviewed
domain transformation directly on immutable regular blobs.

The protected catalog must match the full byte-for-byte replay of that single
record addition over the original merge-base catalog. The candidate catalog
must match the merge-base blob byte for byte, and complete comparisons must
show the original catalog edit and no candidate catalog change. The matching
authoritative fragment must retain the new record's key and field names, and
its source and documentation values must match. The ordinary source gate still
evaluates that fragment, sibling fragments and every other file. Missing
evidence, divergent ancestry and recipe drift retain the ordinary refusal.
The collector checks the live PR head again before returning the proof.
A successful result can include `catalogProjectionPreservation`
with the exact refs, recipe digest and input and output blob identities.
Proofs are recomputed outside the history cache.
Before any proof reads, both complete comparisons must contain a modified
`catalog.d/domains/*.json` fragment with a patch and blob identity. A qualifying
evaluation can make two live PR reads, up to three ancestry comparisons and
14 regular-data-file reads: four assembler, four legacy-order, three catalog
and three fragment reads. These require up to 48 non-recursive tree reads and
14 blob reads before immutable reader cache reuse. Each accepted data file is
bounded to 4 MiB; the reader's 25 MiB `GH_LOOKUP_MAX_BUFFER` and shared history
deadline also apply. This cost can recur on every closer, daemon or hammer
evaluation while the PR is held.

Qualifying proof failures emit one bounded `[catalog-projection] proof skipped`
warning with sanitised PR identity and a fixed reason, such as `recipe-drift`,
`order-drift`, `not-single-record` or `replay-mismatch`, without raw input or
exception text. History read, auth, transient transport, invalid-history and
cancellation errors use the same classifier as the catalog-field-move proof
and propagate to the shared history-read failure path. The conservative
ambiguity check also refuses valid noncanonical numbers (such as `1.0` or
`1e3`) and integer-like keys that JavaScript reorders, even though the assembler
accepts them; these inputs retain the ordinary gate with an `invalid-fragment`
or `invalid-order` diagnostic.

PCCSLOW-01: daemon, hammer snapshot and full-context CLI share atomic history
records under `data/primary-change-history`, keyed by repository, PR, base SHA,
head SHA, merge base, reviews and dispatcher provenance, with builder-boundary
compatibility checked on reuse and a `reversalprov-v4` identity version to
invalidate older proof records, including original-reversal refusals cached before
context-tolerant matching, insertion/mixed-restoration authorization, and
secondary/brace finding locations in historical original-reversal snapshots. Already-held PRs recompute on
their next evaluation without head/review movement or a manual cache purge. Live head/base and
merge-base metadata are checked before reuse; CI-cost evidence remains live.
Only completed successful proofs use top-level history records. HISTREADLOAD-01
also checkpoints completed immutable subreads independently under the exact head. An unresolved optional rename-proof read failure
prevents caching; a later valid proof resolves earlier failures for that source
path only. A daemon timeout cancels merge execution while the
bounded history read finishes and stores evidence for the next tick; stall logs
name the running read and elapsed seconds. The existing cache sweep removes
records older than seven days and retains at most 512 completed-store entries,
plus a separate 512-progress-directory/256 MiB allowance at sweep time, without
a new knob. Completed publication removes that head's partial progress.
Compare pages use four workers; blob pairs and tree pairs are fetched together.
Metadata-only cost reads avoid reconstructing patches they do not consume;
each page/blob/diff retains the existing output bound.

After main integration, the paginated live-base comparison still establishes
commit history and the author boundary. The reader verifies the ancestry
edges and keeps a complete changed-file inventory in the original author
merge-base coordinates. It reconstructs author and test patches on this
projected comparison. Cited reversals and live guard review carry-forward
use full patches for their additional coverage checks. The guard's base
comparison and intermediate migration snapshots use complete inventories.
Guard carry-forward hydrates full projected patches only when an authoritative
review names a different head. Without such a review, cached scoped histories
skip this work on every tick. An incomplete comparison, merge-base mismatch
or other optional hydration failure keeps preservation evidence scoped and
requires exact-head review; cancellation and history deadlines still propagate.
When older reviews exist, hydration remains transient in the completed history
record. Exact comparisons whose resolved merge base matches the requested base
also checkpoint complete patch projections in head-scoped progress. Repeated
full or scoped calls reuse those rows without tree walks or per-file checkpoint
reads; scoped calls strip unselected patch fields. Inventory-only predicates and
boolean flags reuse a separate inventory projection and cannot satisfy a later
full-patch read. Compare SHA casing does not change either projection's identity.
The existing history deadline and progress cleanup/retention still apply.
Migration proof still verifies the relevant object bytes and ancestry
separately. The history deadline and shared GitHub admission floor apply to
all these reads.

Merge-gate `fetchPrimaryChange` reads and the default context CLI never collect
refusal snapshot attribution. Commit-file removal/rename attribution is retained
alongside rename proof. When no possible destination exists, these metadata-only
diagnostic reads stop after 20 commits and report truncation; rename proof keeps
the full candidate range. For operator investigation, run
`node bin/primary-change-context.mjs OWNER/REPO PR HEAD --diagnostics` outside
merge execution. This explicitly calls `fetchPrimaryChangeContext`, evaluates
the refusal with the effective `strictNonBlockingRemediation` policy, and compares
snapshots for at most the first 20 commits from the first hammer through the
candidate head. Attribution has a separate 15-second wall-clock budget; expiry
aborts its reader and returns partial attribution with a budget error. Larger
ranges report truncation, and capped or otherwise incomplete snapshots report
an error instead of attribution. Cancellation, auth outages, transient transport
errors and reader failures propagate and stop collection. Other diagnostic
errors never change the independently computed verdict or authorize a merge.
Older cache records without `diagnosticCommitRange` fetch that range only on
explicit diagnostic requests. Snapshot results appear in the CLI evidence, are not cached,
and do not add GitHub reads to daemon, closer or in-lease hammer gates.

The [primary-change history data model](data-model/primary-change-history.md)
defines the record layout and retention. Cache access and sweeping require the
canonical runtime data owner's effective UID; `data/`, the store directory and
existing records are checked before mutation, and asynchronous publication
rechecks ownership. Hammer workers under another UID must run the snapshot or
full-context helper through `sudo -A -H -u <owner>` with the canonical owner's
runtime environment and `HAM_ROOT_DIR`. Ownership mismatches fail as history
read failures before a worker can publish a private `0600` record in the daemon
tree. No automatic ownership changes occur; pre-existing wrong-owner cache
files require operator cleanup before retrying under the canonical owner.

The hammer's `bin/primary-change-context.mjs` and `bin/hammer-context.mjs` read
primary-change GitHub evidence through `createHistoryReader` and `execGhWithRetry`.
Transport failures (including DNS, connection, proxy and TLS errors), timeouts
and HTTP 5xx receive at most three attempts. The nominal 500/1000ms backoff and
15-second per-attempt timeout scale through `src/load-aware-timeout.mjs`.

Closer diagnostics, repair and publication use that same load-aware policy:
the operator region-diagnostic budget has a nominal 15-second base; safety-stop
repair uses 15 seconds for its live PR read and 60 seconds for dispatch;
pre-receipt PR reads use 3 seconds per attempt within a 5-second total budget;
pushed-attestation API calls use 15 seconds; and the helper's timeout-sizing
subprocess uses 5 seconds. Each nominal budget is scaled once, retaining its
base at zero load. An explicitly supplied effective diagnostic budget is
honored without rescaling.

Daemon merge execution preserves typed limit metadata across catch/result
wrappers. The metered subprocess serializes proven throttles as the exact stderr
line `github-rate-limit: primary|secondary|deferred`; hammer, daemon merge and closer dispatch
recognize it before generic HTTP 403 rejection. This protocol grants retry
classification, not a new quota observation or a merge waiver. HQ-only prose
needs typed evidence from its producing transport; it cannot establish a hold.
Long cached-budget confirmation uses the exact sending token through the
unthrottled `gh` seam, with a User-Agent and inherited proxy routing. See the
[rate-limit transport contract](data-model/github-rate-limit-state.md).

Secondary rate limits require structured HTTP response evidence. The reader
honors `Retry-After`; without it a documented secondary response waits at least
60 seconds, with exponential backoff capped at five minutes. CLI stdout,
exception prose and PR content cannot establish a rate limit. Reads, retry waits and local
diffs share a nominal 90-second wall-clock context budget, scaled once through
`loadAwareTimeoutMs` (540 seconds at the default 6× maximum); attempts use only the
remaining time, and a retry whose delay cannot fit fails with the original error.
An exhausted shared GitHub quota defers instead of entering an unbounded throttle
sleep. Permanent 404, non-rate-limit 403 and 422 errors, malformed data and
process-output buffer overflows (`ERR_CHILD_PROCESS_STDIO_MAXBUFFER` / `ENOBUFS`)
are not retried, including overflows that terminate the process with SIGTERM.
Transport classification also accepts raw string rejections from wrappers.
Rejected credentials use
the helper's single forced token-refresh attempt. Exhausted reads and malformed
JSON emit head-scoped `historyReadFailed: true` evidence and a non-zero helper
exit, which the predicate treats as `history-read-failed` rather than a proven reversal. The hammer prompt's
load-aware helper process limit remains an outer supervisor bound. HAMHISTORYBUDGET-01
and HISTREADLOAD-01:
`fetchPrimaryChange` independently bounds the whole collection, including cached
history waits, CI-cost and optional preservation proofs, to the same nominal
90-second load-scaled budget. Explicit effective caller budgets are honored
without a fixed nominal clamp or a second scaling pass. It returns exact-head `readFailed` / `historyReadFailed` evidence
(`historyReadTimedOut: true` on its deadline), classified as `history-read-failed`.
The hammer supervisor has the same nominal 90-second load-scaled budget
(`read primary-change-context 90 540`). Startup and CPU sampling precede the
child deadline, so under load the supervisor may expire first: expect a
supervisor timeout or `overload-deferred` instead of helper-classified JSON.
SIGTERM can leave progress `.tmp` files until the ordinary sweep. These outcomes
remain deferrals and grant no merge authority.
Reader error wrappers retain `HISTORY_READ_TIMEOUT` even when the elapsed-time
check detects exhaustion before a deadline timer fires.
This retryable failure never authorizes a reversal or merge. The in-lease merge
executor releases custody through its existing release path; a later attempt
must revalidate the live head and all merge gates.

Native closer reads inherit the existing shared rate-budget scope. Standalone
helpers (including rescue transports using this reader) create a defer-on-quota
scope instead of sleeping until reset. A native daemon's immutable read may
outlive a shorter poll/tick deadline for cache reuse, but cannot outlive its own
load-scaled verification deadline. An external rescue's 180-second operator bound
does not replace this shared deadline. No claim is made that the reported
Agent OS #10268 transport stall was reproduced live.
Completed immutable evidence remains shared within a closure evaluation.
In-flight reads belong to each reader's deadline so timing out one reader
cannot cancel another reader's work or extend its wait.

HISTREADLOAD-01: successful immutable API pages and per-file comparisons also
checkpoint under the canonical data owner in an exact-head progress directory.
A deferred collection reuses completed work on its next attempt, including
after a process restart. It still reads live PR/review/cost state and proves
completeness, provenance and preservation. Commit account attribution and
verification projections are frozen observations for that head, not live
account-state reads; a new review/launch key alone does not refresh them.
After an account-link correction, use the canonical-owner
[manual purge procedure](data-model/primary-change-history.md#account-attribution-and-manual-purge)
before retrying. Semantic blob/tree/pagination rejection aborts sibling reads
and removes the head's progress, so a transient malformed 200 can recover on
the next evaluation. Failed or cancelled work contributes no checkpoint.
A head change selects a new progress directory. See the
[partial-read record contract](data-model/primary-change-history.md#partial-immutable-read-checkpoints-histreadload-01)
for identities, ownership and retention.

History classification reads every paginated commit before deciding whether a
hammer exists. Author-only and history-only classification skips file reconstruction;
a hammer preservation decision still reconstructs both complete author and final
snapshots. Author, cited-review and reversal-parent patch reads resolve their
exact comparison base and reconstruct all changed paths without fetching unused
commit pages. These required snapshots rebuild the inventory from tree
observations and reuse individual immutable checkpoints. A rebased citation
first resolves the old merge base and reads
patches in those coordinates. If a completed source-remediation parent proof
needs the reviewed commit list, the reader loads its complete pagination for
that proof. Identical per-path changes reuse the same diff within one reader
after each snapshot independently establishes its inventory. The search for an
original reversal across superseding review heads also uses complete paginated
commit metadata. It reuses the ordinary immutable
compare-page checkpoints on resume. A matching message or trailer set only
identifies a candidate. The verifier still reads the candidate commit's patch
and the required reviewed and parent snapshots and checks provenance and finding
coverage before approving a reversal. Missing or inconsistent commit pages
remain history-read failures.
An incomplete file list or unsupported changed object in a citation snapshot
rejects that waiver so later citations can still be evaluated. Mandatory
snapshots, detected immutable-data corruption, and infrastructure failures
remain history-read failures.
For roots with directories, HAMHISTORYTHROUGHPUT-02 first requests a recursive
tree. For an exact input SHA, the reader uses the Git tree object's SHA from
the nonrecursive response when available. Different commits that share a tree
can then reuse one recursive response within the reader's existing cache scope.
The reader still fetches and validates each commit's root independently.
Older progress checkpoints without the tree SHA use the original request ref.
A complete snapshot must explicitly report `truncated: false`, match the separately
read root entries, have unique valid paths and ancestors, and reproduce every
descendant Git tree SHA from its complete direct children (including modes).
Missing or inconsistent evidence fails closed. An explicitly truncated recursive
response falls back to the uncapped directory walker. Recursive transport failures
(including exhausted request timeouts, HTTP 5xx and child-output overflow) also
fall back, with a bounded warning naming the tree and failure. The fallback shares
the remaining global budget. Deadline exhaustion, abort, malformed JSON,
authentication failures, quota refusals and permanent API refusals propagate.
A truncated nonrecursive tree still fails
closed. Flat roots need no recursive request.
Syntactically valid legacy object modes such as `100664` select the walker after
root/path/ancestor validation, allowing it to skip unchanged legacy directories.
Tree-SHA mismatches remain refusals: missing children cannot be distinguished from
noncanonical stored tree encodings or lossily decoded non-UTF-8 names. Repositories
containing those encodings can therefore lose history evidence even when the old
walker would skip the affected directory; this compatibility limitation is retained
to avoid accepting an incomplete recursive snapshot.
The fallback settles at most eight before/after subtree pairs per wave (16 GitHub
requests), skipping equal subtrees. Both paths then diff at most eight changed
blob pairs at once. Immutable requests coalesce within the existing credential
and cancellation boundaries; sorted paths make evidence independent of request
completion order. Recursive output stays under the existing child-output limit.
Recursive collection reads and validates the entire repository, including unchanged
directories: normally two snapshots, or three for a hammer's primary/final proof.
Copying, freezing, cache byte accounting and SHA reconstruction scale with total
tree entries, whereas the walker scales with changed subtrees. The shared closure
cache retains at most 16 MiB across reads; several multi-megabyte snapshots can
evict other PRs' immutable evidence during the same tick. Output overflow selects
the walker but does not prevent the cost of the initial attempt. No new size cap
is introduced under the v1 freeze. The offline 205-commit, 353-path fixtures
each save one request when two of the three roots share a tree. Live latency
and the frequency of shared trees depend on the repository and review history.
See [the measurement results](https://github.com/laceyenterprises/adversarial-review/commit/3be46548f42dd9b0e54967af239cd73f03a2d6bc).
This reduces request volume without changing the load-scaled history budget, quota policy,
live provenance reads, reversal authorization or cancellation ownership.

Cancellation reaches metadata, subtree, blob, retry and local proof work.
Production history CLI/diff children run in an isolated process group, killed
with SIGKILL on timeout/cancellation so wrapper descendants cannot retain pipes.
Diff workers settle before their scratch directory is removed; late injected
reader results cannot continue collection. Object reads can make up to five
attempts on transient errors within the remaining history deadline, with a
load-aware 15-second cap per attempt and backoff that honors `Retry-After`.
The reader retains the HTTP status line and a redacted stderr tail within its
2,000-character diagnostic. The hammer records it in `historyReadError` with
`historyReadAttempts` when the child attempt count is available.

A blocking finding may authorize a specific reversal. A non-blocking finding may
also authorize one only when the effective `strict_non_blocking_remediation` policy
is enabled; advisory findings in non-strict mode cannot waive preservation.
Before changing author-introduced lines, the hammer runs
`bin/hammer-edit-plan.mjs OWNER/REPO PR REVIEW_ID PLAN_JSON --reviewed-head SHA`.
The prompt substitutes the controller-pinned `<<REVIEWED_SHA>>` in the option,
including when running as the database owner. Literal plan examples omit the
optional head; for a cited review on another head, supply that review's
`commit_id` as `reviewedHead`.
Without that option the CLI reads `HAM_REVIEWED_SHA`; a missing or invalid pin
refuses with `review-evidence-invalid` before reading or parsing the plan file.
Omitted, non-string or empty (including
whitespace-only) plan `reviewedHead` values are filled from the pin in memory.
A nonempty string must be a valid 40-hex SHA; the CLI normalizes it to lowercase
before passing it to the checker, even when it differs from the pin. Malformed
nonempty strings receive plan correction rather than falling back. The authoritative reviewer
login, review state and review `commit_id` matching the resolved plan head remain
mandatory. An omitted head therefore works only for a review on the pinned head.
`review-evidence-invalid` remains terminal (exit 1) and includes a value-free
`diagnostic` naming the first failed evidence predicate: `run-pin-invalid`,
`review-missing`, `review-head-mismatch`, `reviewer-untrusted`,
or `review-state-invalid`. These codes are declared in
`src/ama/hammer-edit-plan-contracts.d.ts` and enforced by the frozen
`HAMMER_REVIEW_EVIDENCE_DIAGNOSTICS` allow-list in `src/ama/hammer-edit-plan.mjs`.
The shared refusal helper throws for unknown codes without echoing the supplied
value; neither CLI nor checker can emit an arbitrary diagnostic through it.
`review-head-mismatch` compares the fetched review with the resolved plan head,
not with Git HEAD. A candidate SHA does not substitute for a cited review SHA.
An explicit older review citation only passes this pre-edit check; ancestry,
review supersession, provenance, patch coverage and exact-candidate validation
remain the final merge predicate's responsibility.
`--help` and `-h` print usage and accepted shapes with exit 0 and perform no plan
check, review read, policy read or backlog capture. Evidence and run failures remain terminal. Help is handled at the CLI entry point, separately
from the plan-check exit-code mapping.
The JSON plan names `editKind` (`author-lines`, `additive` or `in-place`), and the
affected `path`, `startLine`, `endLine` in reviewed coordinates. Cited plans also
name `kind` and one-based `findingNumber`. An uncited in-place CI test repair
instead supplies `requiredCiRepair: true` and omits both citation fields. Other edit kinds receive in-place-only correction feedback. Cited plans reject `requiredCiRepair: true` for every edit kind, preserving applicable policy refusals.
In-place repairs preserve behavior; they do not grant reversal authority.
`node bin/hammer-edit-plan.mjs --help` prints complete JSON shapes offline;
the prompt retains the field rules and directs the hammer to that usage output.
The helper reads the review and effective policy and shares `checkReversalFinding`
with the primary-change gate.
In a finding's `Lines` field, a trailing `; source path:range` is context.
The preceding line citations retain author-line coverage. The source citation
and any subsequent clauses confer no additional coverage.

HAMSELFERRORS-01 generalizes this to the **world-fact stop rule**: the closer
corrects its own mistakes once; only world facts stop closure. The central
`src/ama/hammer-stop-origin.mjs` registry covers helper usage, validation,
controller setup, phase failures and edit-plan diagnostics. Registration
documents a code's origin. MRQ-02: an unregistered but well-formed stop code is
an `infrastructure` stop. The terminal audit records it as the registered
`unregistered-stop-code` deferral (the original code in `originalReason` and
`reasonDetail`), retried through the same owned retry as every other
infrastructure stop, with no extra credit. `hammerStopOrigin()` emits one
`ama_closer.stop_code_unregistered` alert per code per UTC day. Its in-process
deduplication cache clears when the UTC day changes, retaining only that day's
keys; the alert outbox preserves durable `(code, day)` deduplication. Only a
malformed reason throws. New attempts never record `stop-reason-unregistered`.
An unregistered code seen only at launch end keeps the bounded, counted exit
refund. Each retryable hammer deferral names its continuation:
`attempts[].continuation = {kind: "redrive", owner: "watcher", headSha,
notBefore, lease: "fresh"}`, a re-drive on the same head. In-run retries and
world refusals name none.
Helper usage errors request correction with exit 21 and printed canonical usage.
The dispute helper checks required arguments before inspecting database ownership;
valid invocations still require the canonical owner before opening SQLite.
Mutations are never automatically replayed. Controller readiness observation
retries once after a 50 ms asynchronous delay before releasing the blocked shell;
after a mistakenly ended shell,
resume only after confirmed owner cleanup and fresh head/lease checks.
Exhausted closer faults write deferred audits without terminal-stop receipts.
Historical, explicitly identified hammer failures with a registered self-error
project to deferrals on read, retaining their stored outcome and immutable audit
bytes. Unknown historical reasons, mixed/structured world refusals and succeeded
audits are preserved. This lets a known prior harness fault reach ordinary
ended-launch reconciliation without rewriting history.
The dispatcher proves the charged launch ended, then atomically refunds its
series, head and lifetime charges. INCONCLUSIVERETRY-01b replaces the former
three-refund park with an owned retry; see "Inconclusive closer results" below.
Head/review changes do not erase a head's refund history; a world refusal still
wins over a later generic controller failure. This adds no merge authority.

The validator gives every local test battery a real, mode-0700 directory
under `/tmp`. If `/tmp` is unavailable for writing, it tries the caller's
system temp directory under the same 92-byte socket-path budget. It sets
`TMPDIR`, `TMP`, and `TEMP` to the chosen scratch directory and moves the
hammer's pytest base temp there. Checkouts and close receipts live in the run
workspace.

A budget refusal records `harness-fault:socket-path`. Other scratch setup
errors return `validation-environment-failed`. Runtime classification
requires that the failed command's entire nonblank output consist of one
unindented diagnostic line. The accepted forms are `OSError: AF_UNIX path too
long` and Node `listen ENAMETOOLONG:` or `bind ENAMETOOLONG:`, with an optional
`Error: ` prefix for Node. Outside the mirror the line must be on stderr.
In the mirror every failed check must qualify on the combined output of its
single failed command. TAP, pytest and spec reports, full tracebacks and
`connect ENAMETOOLONG` keep their ordinary validation handling.

The socket outcome keeps exit 75 and enters the watcher's ordinary counted
stop handling from the first occurrence. The log and validation receipt
record the root and budget for a setup refusal or the scratch path for a
runtime error. Inspect the failed command for the actual socket location,
which can be outside scratch.

Validation removes scratch after command cleanup and retains it on unconfirmed
cleanup (exit 125). A per-uid marker in each selected temp parent limits
orphan scans to once an hour, including when process inspection fails.
Reaping begins after at least 24 hours and requires matching ownership,
private permissions and a census that clears the directory of live use.

Local validation uses `hammer-validate.mjs --canonical -- <changed files>`.
Absolute paths, leading hyphens and parent traversal segments print canonical
usage and exit 64, without a validation verdict or environment-fallback receipt.
Agent OS runs `python3 scripts/ci-mirror/run-ci-mirror.py -- <changed files>`;
this repository runs selected touched/direct-importer tests through
`node test/run-tests.mjs <test files>`. That runner defaults locally to half
the available logical CPUs rounded down, clamped to one through four workers;
`AR_TEST_CONCURRENCY` overrides it, while CI retains up to eight. Selected
parallel files cap the actual worker count. Its internal deadline stays at
900 seconds when those files fit within the configured worker limit; otherwise
it is `900 * 8 / min(8, limit)` seconds. The hammer’s outer load-aware
validation budget and idle limit remain independently authoritative. The
`hammer-validate: targeted Node validation` log line records the selected file
count, configured worker limit, wall time, outer budget, and validator exit
status. Use it with the `run-bounded` timeout reason to compare duration and
timeout frequency across worker limits after deployment. Focus on selections
larger than four files and hosts with two or three logical CPUs. Generic
bounded command execution preserves arguments in every repository; callers of
direct `node --test` select concurrency explicitly with `--test-concurrency`.
Importer paths are resolved relative to each test directory, including shared
test helpers. Legacy command-style callers
derive changed paths from Git; unavailable Git comparison evidence uses the same
canonical-setup fallback below. Never synthesize pytest/PYTHONPATH.
For repositories with `pnpm-lock.yaml`, the selector reads ungated pnpm script
commands from local pull-request workflows and runs them in workflow order with
the exact `packageManager` pnpm version, supplied by
`npm exec --package=pnpm@<version>`. Only the version is enforced: an optional
`+sha*.hex` integrity suffix is accepted but is not verified by this runner.
That includes format, lint and test scripts referenced by those workflows.
It does not execute workflow setup/install steps, or jobs/steps with any `if:`
condition (GitHub expressions are not evaluated locally). Unsupported shell
expressions, workflow environment/matrix or working-directory context, and
absent script selections use the existing skipped-battery receipt below;
GitHub's exact-head required checks remain authoritative for these workflows.
Missing or floating pnpm pins fail the targeted-validation phase.
Selected pnpm batteries default to a load-scaled 1800-second nominal budget;
`--nominal-timeout` overrides it. The existing idle and process cleanup bounds
still apply. The script runner writes a private scratch startup receipt before
executing repository scripts. A failed npm launch without that receipt retries
once within the same absolute budget; exhausted startup returns 78, which the
close controller records as `validation-environment-failed` (a non-counted
closer fault), never a skipped pass. Timeouts and uncertain cleanup retain their
existing unknown outcomes. Once started, script failures remain real validation
failures without retry; script exit 78 is normalized to 1 to reserve that code
for environment faults. No registry or install operation runs in offline tests.
A missing repository-owned Python package can be an environment fault.
Bounded closer validation narrows that fallback for CI mirrors: an explicit mirror exit 42 or
any per-check receipt with `result: fail` takes precedence over import-fault
output and environment exit codes.
Unavailable canonical mirror setup is UNKNOWN when the runner cannot establish
which local checks ran. The exact-head gate still applies. Genuine test failures
require repair.

When a completed mirror battery on a clean committed candidate reports failed
checks, the closer uses its remaining validation budget to replay those checks
once in a private scratch checkout of the PR's merge base. A check qualifies as
`baseline-red` when both runs have the same command exit sequence and complete
failure output that matches after normalizing checkout and scratch roots and
recognized TAP and pytest reporter durations. Setup and import faults cannot
qualify. Checkout setup uses the remaining validation budget. The validator
logs why a comparison was declined. The receipt records both exit sequences
and the merge-base SHA. Revalidation clears the disclosure for the same head in
the current run directory. The legacy closing comment uses exact merged-head
audit evidence, which can include earlier attempts.

A passing base check, a timeout or unavailable comparison evidence preserves
the candidate failure. The validator finalizes that failure receipt before
replay. On replay timeout the remaining check processes are stopped within
the controller group and the controller confirms drain. Unconfirmed cleanup
still triggers controller teardown. Whole-battery runners
without per-check evidence and queue-v2 lanes keep the candidate failure.
When all failures are `baseline-red` and the battery is otherwise settled, the
legacy closer can publish and continue to the exact-head required GitHub checks.
The comparison creates no source custody. During an existing custody redrive,
the same result can certify the restored candidate for source-fenced publication
and its exact-head review handoff.

Canonical absolute, idle, check and SIGALRM deadlines, mirror budget stops,
unexpected kills, unconfirmed validation drain and the Telegram guard's
explicit process-inspection no-verdict use `canonical-validation-deferred`.
The exact-head receipt records UNKNOWN and names the cleanup owner. Inspect the
controller registration for group drain and lease disposition, or the
bounded-command cleanup receipt for standalone validation. Only
`telegram-responder-guard` can report the Python-lane inspection no-verdict. Reload
cases and other checks quoting that line supply no proof. An UNKNOWN receipt
takes precedence over own-package import-fault fallback. Operator cancellation
retains its own outcome even when drain is unconfirmed.

**Continuing after UNKNOWN (MRQ-20, HAMCIAUTH-01).** A timeout or load stop can
defer to declared exact-head CI when validation ran on a clean committed
checkout, cleanup is confirmed, and the final evidence contains neither a local
failure nor a Telegram process-inspection refusal. Selection coverage can be
partial. The receipt reports coverage separately from CI authority.
HAMCLEANUPEPERM-01 preserves the timeout result after observed standalone
group drain, even when signal delivery reported EPERM. If the leader closes
before escalation, the group probe must report ESRCH for cleanup to finish
early. A present or unreadable group keeps escalation armed.
If the referenced check receipt is missing, unreadable, or names a different
head, close and queue publication keep the validation deferred. The legacy
merge gate also checks that evidence again before merging.

A completed local conflict repair validates outside the lease before publication.
Revalidation keys custody to the last pushed head, or the live PR head when no
push was needed. An active conflict-publication binding keys deferred hold
lookups to its remote source head. Missing check receipts provide no evidence;
unreadable or malformed receipts fail with `invalid validation receipt`.
An eligible UNKNOWN can publish only with a clean checkout, an exact source
binding, confirmed drain and readable evidence without failed checks or an
inspection refusal. The launcher re-reads the binding after the first round.
It can start one fresh round after supervisor drain when the first round was
interrupted or returned a local-validation deferral. `source-publication-refused`
identifies a blocked source check. Verify-head reuses a passing pre-publication
battery or a CI-authoritative UNKNOWN only on the same published SHA. An UNKNOWN
can enter the exact-head CI gate with partial coverage and currently declared
required contexts. A published repair without CI authority
ends with a durable watcher continuation on the published head. Launch-bound
push evidence lets the watcher pace that head under INCONCLUSIVERETRY-01b,
using its existing backoff, notification and infrastructure refund. Repeating
validation or close after an unrecovered deferral returns 75 before another
battery starts. A changed head remains subject to ordinary validation.
Declare contexts per repository in
`roles.adversarial.merge_authority.required_check_contexts_by_repository`
(`- repository: owner/name` with `contexts: [...]`). `required_check_contexts`
applies to every repository, so a context that only one repository runs
belongs in the per-repository list. Both lists also make an absent context
read PENDING at the hammer gate and in the queue-v2 required set. The daemon
and closer read only the global list until they are given the repository.
A proved standalone CI continuation and a confirmed conflict publication mark
custody `continuedAt`. The CI-authoritative phase makes no claim of a local
pass. Retained evidence remains available and a continued launch's marker and
legacy fallback do not block normal closure. Current required contexts must all
report green on that exact head before merge.
For a queue-v2 handoff, the publish phase records `HAM-Queue-Validation` in
the authenticated audit for that exact head and launch. The queue persists
`result: unknown` with `ciAuthoritative: true`, `cleanCheckout: true`,
`cleanup: finished` and `localFailureObserved: false`. Legacy completed
UNKNOWN receipts can still use `coverageComplete: true` in place of
`cleanCheckout`. The final merge gate requires currently declared, green
contexts on the exact candidate for every UNKNOWN. Configured no-CI proof
cannot satisfy that condition.
Signed, exact-head, zero-finding clean admissions have no closer battery and
retain their CI-only UNKNOWN evidence at both admission and merge. Only
remediated UNKNOWN receipts require the completed local-evidence fields.

**Operator decision for unrecovered source.** Before requesting drain, the
validator writes an exact-target hold in the [HQ custody store](data-model/deferred-source-custody.md).
The cleanup owner retains check and cleanup receipts and an incremental Git
bundle for an unpublished commit. A bundle failure keeps the original workspace
under custody. The watcher retains the infrastructure refund and suppresses
same-head replacements while the hold is active. A clean matching-target hold
with confirmed cleanup can return to the existing per-head backoff and
notification. A timeout or load stop also needs finalized exact-head check
evidence with no local failure or inspection refusal. On a qualifying published
head with declared contexts, the watcher records `publishedHead` under the
custody lock. For older controller cleanup records that lack
`validationFinalized`, the watcher verifies the original controller's launch,
drain and lease disposition and rereads the run's exact-head check receipt.
It saves the finalized proof before continuing the hold, and retries on
later passes if the original evidence is unavailable. When the final Telegram
guard result reports unavailable process inspection, the watcher
holds the exact target and requests operator recovery even if an earlier
watcher marked the source continued. The same decision applies when a legacy
mirror recorded an environment fault and the matching check receipt identifies
the Telegram guard's exit 75 and explicit no-verdict reason. A legacy retry
entry alone does not establish unpublished source or unsafe cleanup. New retry observations record
`custodyRequired: true` for an operator hold at the retry head or
the current remote head, preserving its fallback if the marker disappears.
For a conflict replay, the validator and controller pointer use the captured
remote publication-lease head to locate custody for the local replay commit.
Corrupt retry files are preserved for recovery but
only matching custody evidence holds admission; other heads remain eligible. The validator or closer records
this deferral with the audit helper without `--final`. The `last-phase` receipt
supplies the observation for the watcher.

Teardown checks all custody markers for the ending launch across target heads,
including after publication changed the dispatch head. A continued marker with
confirmed exact-source publication can release a workspace without a bundle.
Unreadable custody fails closed. Teardown retries incomplete source retention
asynchronously at most once per hold every five minutes in the resolved
checkout under the ending launch's worker root. Missing local prerequisite
objects are omitted so the bundle can be self-contained. The retention owner
prunes its temporary ref after persisting the verified bundle receipt. A missing source receipt implies matches-target
only when source equals target and cleanliness is not explicitly false. Corrupt
source receipts remain unconfirmed. The watcher tries the lock once per pass.
For overdue release, the watcher skips launch reads while the PR has a merge
lease and spaces unresolved owner probes ten minutes apart for the same hold
and decision answer. A rejected read, transient SDK failure, or timeout lets the
next pass retry. A skipped or failed read supplies no proof of stopped ownership.
Explicit continuation waits up to one second for the lock, and the controller
retries post-publication completion three times
before ending `canonical-validation-deferred` with exit 75, without repeating
publication. Notices refresh when source or cleanup facts
change and unchanged observations retain their delivery latch. After SIGKILL,
the bounded runner allows up to one second for the group to disappear before
reporting unconfirmed cleanup with exit 125. A custody refusal during conflict
repair exits 75 with the `canonical-validation-deferred` outcome.

Confirm cleanup using the notice's launch, head and evidence directory. To
recover, inspect the Git bundle and prerequisites in `source.json` from an
operator-owned recovery checkout, verify the imported object matches
`sourceHead`, and preserve the commit identity through the outstanding guards
and normal publication gates. To discard, inspect and explicitly dispose of the
attempt under the runtime owner's custody. A custody hold applies to its
original target head. An unrelated live head can dispatch a closer or merge
through the daemon while the historical bundle remains available for recovery.

**Recover a guard that could not inspect processes.** Capability-based decisions
in the installed worker pool recognize `docker` and
`disposable-postgres-socket`. Neither establishes this guard's capability, and
the registered cross-class decision fallback is for coding tasks. The runtime
owner can use the existing approved native environment that can run the guard.
First confirm the matching cleanup receipt. Use a separate owner-controlled
checkout and verify the bundled commit, the dirty checkout's base plus full
diff, or the already published SHA against the retained attempt. Keep the
original attempt and its diagnostics intact.

From that checkout, invoke `node <review-service>/bin/hammer-validate.mjs
--canonical -- <changed files>` once with the repository's actual change
selection. Use a fresh private `HAM_RUN_DIR` outside the checkout and save
stderr there for the bounded runner's cleanup verdict. For a standalone
local recovery evaluation, use an operator shell without a live launch or
controller identity and leave `HAM_HQ_ROOT` unset. The validator prints the
per-check evidence path. Inspect the check results, selection and cleanup
evidence together. An exit code, a passing reload subtest, or a successful `ps`
probe in a different environment cannot establish a validation pass. The
Telegram guard must have a real verdict. A process-inspection no-verdict
cannot use CI continuation. For other eligible UNKNOWN reasons, require
complete exact-head coverage, passing mandatory local-only checks, finished
cleanup and the declared green exact-head contexts. Use the normal source
publication, review and merge gates with the recovered source. An exact-head
validation result is separate from publication and closure.

For an already published source on the same SHA, this standalone recovery
does not write owner-attested closure-resume evidence or release the hold.
Closure after successful recovery therefore requires an operator merge under
the normal exact-head review, validation and required-check gates, with the
recovery receipts retained for that decision. Keep automatic closer admission
paused until that merge is confirmed. Clearing the hold and resuming the same
restricted closer on the same SHA would repeat the inspection refusal.

For authorized same-head release after confirmed closure, pause admission through the runtime owner's
supported controls and archive both the custody marker and the matching
`canonical-validation-deferred` entries in the inconclusive retry record. Keep
the original evidence and audit history. Verify that both records are clear of
the active hold before resuming. Archiving the marker alone leaves an explicitly recorded custody fallback active. A combined runtime-owned release command and host-wide toolchain
incident paging remain follow-ups. Environment-unavailable deferrals with unpublished source, unconfirmed
cleanup or evidenced process-inspection denial page per affected head. Other published clean sources with confirmed
cleanup use ordinary retry backoff.
The early audit checks its resolved head, the validation remote head and the
dispatch target for dirty, unreadable or process-inspection-denied custody.
It skips clean holds and does not filter by launch ownership. A non-continued
dirty hold from an earlier launch at any candidate head can therefore park
the reporting launch's audit even when that launch's own hold is clean.
The audit launch ID names the reporter, not necessarily the custody owner.
Before recovery, inspect the candidate heads' `hold.json` markers under
`<HQ_ROOT>/dispatch/audit/deferred-source-custody/<owner>/<repo>/pr-<number>/<target-head>/`
for the owning `launchRequestId` and retained attempt evidence. This early
PR/head-scoped safety check differs from the launch-scoped audit update below.
The watcher reconciles the latest matching `canonical-validation-deferred`
audit at each dispatch/current candidate head when the launch ends. If retained
custody for that launch requires an operator decision at either head (or custody
is unreadable), it appends the `park` continuation to each matching latest audit,
even when the hold uses the other head. The latest-attempt guard prevents
overwriting a newer attempt. The original attempt remains for diagnosis, and
its reason detail and overload evidence carry forward to the park attempt.
If an ended inconclusive launch's retry record is unreadable, the watcher logs
`retry-record-unreadable`, keeps the record, and pauses that head's retry with
one operator notice. Restore a validated copy before resuming that retry.

#### Automatic retry of a retained bundle

A clean bundle with confirmed launch cleanup uses `custody-redrive` on its
original PR head after the existing owner and holds clear. Look for that reason
in the watcher wake and closer dispatch and for `nextAttemptAt` in the attempt
source receipt. The first eligible pass can dispatch immediately. Subsequent
attempts double the delay from the configured inconclusive retry base up to
its maximum. `closer_inconclusive_retry.surface_after_attempts` caps total
reservations per hold, including refunded attempts. Confirmed non-launch,
infrastructure stops such as lost leases, and unconfirmed publication
observation refund the charge and keep the retry clock. Repeat validation
deferrals, deterministic refusals and confirmed publication rejections keep
the charge. On a nonzero shell exit the controller reports the outcome from
`close-result.json` when available. `controller-shell-ended` indicates no
usable close outcome.
A custody `public-identity-refused` stop spends the slot and includes the
publisher's reason in the close result. An unreadable public identity check
returns the slot as `publish-head-read-failed` and retains pacing. The
candidate stays in custody.
A closer interrupted while its dispatch intent is still `prepared` refunds
the charge and retains pacing. An interruption after submission starts retains
the reservation pending reconciliation. If a later dispatch record has a
different key, a confirmed absence of a launch or terminal launch and retry
evidence returns the old slot and keeps its retry clock. Live or unreadable
ownership evidence keeps the reservation and the dispatch record available
for a later probe.
Fast-forward publication preserves existing PR commits under the PR-head lease.
If the base advances after validation, required CI on the published head
evaluates the resulting changes. A retained rewrite must include the validated
base, and the publisher checks that the base still matches before pushing.
Successful
publication records `matches-target` and `publishedHead` before independent
review of the published head. If the PR API still reports the source head after
the push, the closer rechecks up to twice. If the exact validated candidate
remains unconfirmed, the close result records `review-handoff-unconfirmed`
with the candidate SHA. The helper logs the observed and expected heads,
distinguishing a PR API read still at the source head from a head that diverged
from both source and candidate. A live candidate whose custody settlement fails
has a separate diagnostic. Custody stays with the bundle and the watcher can
settle it when the candidate becomes visible. An older bundle may settle when
the live head exactly matches its retained source or validated candidate.
On the original target head, disabled automatic recovery, exhausted retries,
a proven base conflict, or a failed canonical check routes to
`canonical-validation-operator-decision`.
Rescue prints `hq decision reply <launch> --custody-attempt <attempt> --answer keep-custody`.
Deploy the HQ CLI from `laceyenterprises/agent-os#11806` before floating the
watcher. On the target HQ host, run `hq decision reply --help` and confirm it
lists `--custody-attempt` before proceeding with the watcher float.
Use `hq decision show <launch>` to see the retained attempt and choices.
`keep-custody` preserves the hold while you inspect or recover the source.
Use `--answer discard-remediation` to release the attempt when its owner is
stopped and the PR lease clears. Add `--revise` to change a saved keep answer.
A clean, already published source with a finalized deferrable UNKNOWN and
required contexts resumes to exact-head CI after its owner stops or expires
and the PR lease clears. When those checks remain unsettled for five minutes
after the later of hold creation and confirmed cleanup, the watcher opens an
exact-attempt decision and sends a deduplicated page. A saved discard also
pages after five minutes, measured from the latest of those timestamps and the
answer. Inspect the owner launch and retry family, ledger availability and PR
merge lease. The watcher keeps checking and releases when ownership and lease
evidence permit it. A finalized mirror setup fault without local failure
returns to paced local retry. HQ shows a released attempt as resolved. If the watcher
reports an invalid answer, inspect the named answer and its matching decision
before retrying. An unreadable or missing exact marker must be restored before
HQ can record an answer for the hold.
Unavailable prerequisites and other inconclusive reads use the bounded retry.

#### Restore an unreadable retry record

The runtime owner first pauses closer admission and confirms no writer remains
for this PR. Use a known-good backup
that preserves all heads' attempt counts, launch IDs, backoff and custody flags;
do not delete the record to reset the budget. From this checkout, set
`RETRY_ROOT` to the adversarial-review runtime root, `RETRY_REPO` to `owner/repo`,
`RETRY_PR` to the PR number and `RETRY_BACKUP` to that backup's absolute path.
The following command validates the backup with the production reader in an
isolated directory, archives the corrupt bytes beside the original, then
atomically installs and revalidates the copy:

```bash
node --input-type=module <<'JS'
import { constants, copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { closerInconclusiveRetryFilePath, readCloserInconclusiveRetries } from './src/ama/closer-inconclusive-retry.mjs';
import { writeFileAtomic } from './src/atomic-write.mjs';
const { RETRY_ROOT: root, RETRY_REPO: repo, RETRY_PR: pr, RETRY_BACKUP: backup } = process.env;
if (!root || !repo || !backup || !/^[1-9][0-9]*$/.test(pr || '')) throw Error('Set all RETRY_* inputs');
const identity = { repo, prNumber: Number(pr) };
const stage = mkdtempSync(join(tmpdir(), 'retry-restore-'));
try {
  const staged = closerInconclusiveRetryFilePath(stage, identity);
  mkdirSync(dirname(staged), { recursive: true });
  copyFileSync(backup, staged);
  const valid = doc => !doc.__corrupt && doc.schemaVersion === 1
    && doc.repo === repo && doc.prNumber === identity.prNumber && doc.owner === 'watcher';
  if (!valid(readCloserInconclusiveRetries(stage, identity))) throw Error('Backup validation failed; original unchanged');
  const file = closerInconclusiveRetryFilePath(root, identity);
  const archive = `${file}.corrupt-${Date.now()}`;
  copyFileSync(file, archive, constants.COPYFILE_EXCL);
  writeFileAtomic(file, readFileSync(staged), { mode: 0o600 });
  if (!valid(readCloserInconclusiveRetries(root, identity))) throw Error(`Restore failed; preserve ${archive}`);
  console.log(`Validated retry record restored; original retained at ${archive}`);
} finally { rmSync(stage, { recursive: true, force: true }); }
JS
```

If there is no valid backup, retain the hold for operator reconstruction from
launch/audit evidence; never silently rebuild empty accounting. Before resuming
admission, verify the restored record retains the affected head and launches.
On the next watcher pass confirm `retry-record-unreadable` clears, then verify
the normal backoff or dispatch decision. Matching unsafe source custody remains
held until the separate source-recovery procedure above is complete.

The validator owns its timeout and process cleanup. Avoid a second shell alarm
around it. If the outer tool returns 124 or 142 first, follow the same handoff
from the available diagnostics and keep unconfirmed cleanup explicit.

After normal float and watcher/follow-up restart, SRE verifies both PID start
times and kickstarts through the registered owner if either bounce was skipped.
Observe 24 hours: no closer ends terminal on a closer-originated reason without
correction/retry; no PR reaches retry-exhausted on harness faults alone. Retain
deployed revision, PID start times and natural outcome/refund/page receipts.
No live receipt is claimed by offline tests.

### Inconclusive closer results (INCONCLUSIVERETRY-01b)

A closer result that cannot conclude is an **owned retry with backoff**. It is
never a closer failure or a charge against closer budget. Canonical validation
deferrals with unproved continuation enter the operator hold above.
`src/ama/closer-inconclusive-retry.mjs` holds the one classifier and the one
owned-retry record shared by both sites below.

| Classified as | Evidence |
|---|---|
| inconclusive | HAMSELFERRORS-01 `closer`/`infrastructure` stop origins (for example `dispatch-phase-scripts-missing`, `head-context-failed`, `validation-environment-failed`, `controller-setup-failed`, `*-timeout`); launch failures with no helper run (`spawn_never_registered`, `worker_never_started`, `scratch_missing`, `checkout_failed`, `provision_failed`, `endpoint_bootstrap_failed`, `helper_bootstrap_failed`); `github-unreachable`, UNKNOWN mergeability; `conflict-primary-failed` (the preservation proof could not run) |
| real | `world` stop origins: findings, failed required tests or validation, policy, attestation and reversal refusals, stale-head and head-change fences, and `conflict-primary-unproven` when the proof shows a primary-line conflict. Unknown reasons also stay real, keeping their existing counted handling. |

**Site 1, ended launch.** The closer's own terminal-stop or last-phase receipt
decides, and the launch failure class decides when no helper ran. The head must
be unmoved, so nothing was pushed. A recorded world refusal outranks a launch
class. An inconclusive outcome:

- refunds its series, head and lifetime charges in full;
- spends no CLOSERRETRY no-delivery key;
- records `owner` (`watcher`), `attempt`, `reason`, `nextAttemptAt` and `deadline`
  in `data/follow-up-jobs/closer-inconclusive-retries/<repo>-pr-<n>.json`.

Attempts below N retry on the next pass. From attempt N the delay doubles from
the base up to the max, and one notice goes through the existing closure-wait
page (`class=closer-inconclusive`, event `ama_closer.inconclusive_retry_surfaced`).
The record keeps the PR owned with its deadline. The former
`closer-self-error-budget-exhausted` park is gone. When a correction-required
closer fault ends the run before correction, its diagnostic last-phase receipt
still names the fault, so a `succeeded` launch that pushed and merged nothing is
classified rather than counted as an unexplained exit.

**Site 2, `closure-retry-exhausted`.** This is the executor for an R07
`retry-exhausted`/`lifetime-exhausted` decision (CLOSERRETRYREFUND-01). It
classifies each open charge of the current series on its own. A charge is a
fault when its launch is named in the owner's record, or when every stop that
launch wrote to the AMA audit (at the charge's head or the decision head, so a
closer that pushed a remediation head first is covered) has `closer` or
`infrastructure` origin, for example `predicate-verdict-unavailable`. A launch
the pipeline itself cancelled before it booted (DAEMONSUPERSEDE-01) is recorded
and refunded at cancellation. Fault charges are refunded once each, by launch
id, and recorded as owned retries, so the backoff above paces the re-armed
closer; the pass reports `closure-budget-refunded` without a page
(`needsOperator: false`). Real charges (any `world` stop, no audit, an
unreadable audit or an unknown reason) stay spent. When no fault charge is left
and the budget is still spent, it pages once, naming the PR, the reason and the
recommended next action, and the pass result reason is the typed terminal state
`closure-retry-exhausted` (or `closure-lifetime-exhausted`) with
`closureTerminal: { state, headSha, owner: 'operator', realAttempts,
recommendedAction }`, never a repeating `closure-decision-mismatch`. That action
is: inspect the closer audit, then fix the refused condition on a new head or
grant an operator re-drive. `hq merge-agent rescue --apply` runs this same
executor, so it refunds fault charges or reports the typed state.

A new review-service revision (`REVIEW_SERVICE_REVISION`, stamped on each owned
retry entry) releases that head's backoff once: the first closer after the
fixing deploy runs at once, and the next inconclusive launch paces again under
the new revision. An entry without a recorded revision is not released.

A spent closer budget is a count of attempts, not a judgement about the head.
When the exact-head review has zero findings (none blocking, none non-blocking
or demoted, both known), checks are green and the PR is MERGEABLE, the shared
decision selects the R15 daemon row whenever the review posted (evidence ref
`budget-superseded-by-zero-finding-review`). Any finding, an unknown count, a
stale review head or a daemon accountability refusal on this head keeps the
budget executor in charge. The daemon still proves every merge predicate,
including worker identity, under its lease.

Every retry is an ordinary closer dispatch. Exact-head review, attestation,
leases, required checks and the shared merge predicate all run again; the
record grants nothing.

Tunables (Node reader, `roles.adversarial.merge_authority.closer_inconclusive_retry`):
`surface_after_attempts` (N, default 3), `backoff_base_ms` (default 300000),
`backoff_max_ms` (default 3600000). Leave them unset until the Python and shell
loaders mirror the keys (sibling INCONCLUSIVERETRY-01); the defaults apply.

HAMEDITPLAN-05 classifies edit-plan errors in `HAMMER_EDIT_PLAN_ERROR_ORIGINS`.
Unknown reasons throw; no new reason can silently
default to a terminal outcome. Invalid JSON, non-object plans (including arrays),
malformed plan heads, missing/invalid citation fields, unmatched citations, invalid
edit kinds and locations, and uncovered ranges are plan errors. Invalid review
verdicts remain terminal `finding-evidence-invalid`; unreadable finding coordinates
and reversal-policy refusals retain their existing terminal or backlog outcomes.
Review authority and state are checked before correction; a malformed plan cannot
mask a review-head mismatch against the run pin. An explicit valid review witness
continues to support cross-head citations.

Use one object per invocation; for several edits, invoke the helper once per finding.
Every correction lists both parsed finding sections as
`kind#number: title (path:lines)`, the required shape and the specific field fault.
Exit 21 is a plan refusal with correction feedback: make no edit,
correct the plan once and rerun the helper. The prompt permits one correction
per run across all plans; a second shape refusal exits 1. Exit 21 here is never
a verify-head or wait-CI conflict. The first shape refusal exits the shell block
without editing. A valid cited non-blocking `in-place` plan receives exit 21 with
`correctable: allowed editKinds for kind=non-blocking are additive|author-lines (author-lines only where checkReversalFinding authorizes)`.
Re-plan as `additive`; this grants no in-place permission, even in strict mode
or with `requiredCiRepair`. Missing, invalid or unmatched finding citations receive
exit 21 and the parsed findings list.
Blocking cited in-place CI plans retain their citations and are evaluated for
policy and readable finding evidence before shape correction.
An otherwise well-formed, authorized `author-lines` plan outside the cited
finding's ranges receives exit 21 with
`correctable: plan region <path>:<start>-<end> is outside the cited finding's ranges <list>; re-plan within a cited range, or as editKind=additive if no existing author line is removed or replaced`.
The list includes each cited path and range for that finding. Re-plan within
one cited range or use a genuinely additive fix within the same correction
budget. The uncovered author-line edit is never allowed. Missing authority,
unreadable finding ranges and other policy refusals retain their outcomes.
Review evidence and policy refusals retain their terminal or deferring outcomes.
Exit 0 allows the planned edit; exit 20 means no edit:
the shell prints NO EDIT and exits 20; the advisory finding was captured in the existing findings backlog with a one-line
deferral reason. Capture failure stops remediation rather than losing the finding.
The helper runs as the existing review-state database owner when the hammer has
a different uid. Before capture it checks ownership of the database, directory,
sidecars and alert sink, and refuses with exit 78 on a mismatch. Its deferral
count comes from the canonical normalized findings classifier; unknown findings
stop before capture.
Additive tests, docs and guards may proceed only when they change no author line
and do not neutralize author behavior. `allow/additive-fix` trusts the hammer's
plan classification; the final patch and merge gates still verify the actual
change. Deferred findings are audited separately
from remediated or withdrawn findings. This pre-check does not replace final
ancestry, commit provenance, patch coverage or merge eligibility checks.
All three evaluators pass the effective policy to the primary-change predicate:
closure eligibility (`bin/ama-check.mjs`), the daemon's pre-lease and in-lease
merge checks, and the hammer's in-lease GitHub gate (`bin/hammer-merge.sh`).
The hammer gate resolves `loadConfigCached().getMergeAuthorityConfig()` on each
live gate read, just as `ama-check` does, with strict remediation enabled unless
`strictNonBlockingRemediation` is explicitly `false`. The HAM commit must carry
`Reversal-Authorized-By: <review node id or URL> finding=<n> [kind=<blocking|non-blocking>]`, `Worker-Ticket: HAM` (or `AMA-PR-<n>`),
and `Reviewed-Head` naming that review's head. The finding number is its one-based
position in the indicated section (blocking by default for legacy trailers).
Emit one trailer per finding whose fix edits primary-change lines. Multiple
trailers may cite the latest review from each authoritative reviewer family on
the Reviewed-Head; another model does not supersede that family’s final review.
Choose one literal kind (`kind=blocking` or `kind=non-blocking`). If cited reviews
have different heads, split HAM commits by reviewed head, with one `Reviewed-Head`
and its matching citations per commit.
The collector verifies authoritative
reviewer identity, review/commit ancestry inside the protected closure, live HAM
commit patches, and File/Lines coverage of each reverted base line. Base coordinates
are projected into the reviewed and commit-parent heads, accounting for line shifts.
HAMLINES-01: `Lines:` accepts single lines, hyphen/en-dash ranges, approximate
`~N-M` ranges, several ranges separated by `;` or `,`, and symbol-qualified ranges
in parentheses. Any one range must cover the complete projected span; gaps between
ranges confer no coverage. Approximate endpoints are treated as exact, without
extra tolerance, to avoid waiving uncited code. A leading range list ends at the
first explanatory note; numbers in later prose, symbols or parentheses supply
no coverage and cannot invalidate that list. Legacy symbol-qualified entries
must end with a parenthesized numeric list (optionally prefixed by `post-diff`)
and may be separated by semicolons or commas. A colon may directly follow a
leading line or range to introduce a note (`10-15: description`).
In harness output `N (RIGHT side, diff line M)`, only `N` cites a file line;
`M` is metadata, including when the annotation omits `RIGHT side,` or uses
`RIGHT,` instead.
New reviewer prompts require a plain `N-M` range first (`N-N` for one line).
Unreadable, missing or `unknown` coordinates refuse reversal authority; there is
no file-level fallback. Precise `L10-L11`, `line 10`, `lines 10-11`, `#L10`,
`10..11` and matching `File:` path-prefixed ranges retain line-level coverage.
Legacy generated-content proof additionally retains explicit secondary locations such as
`File: modules/worker-pool/post-merge-verify.json` with
`Lines: 3-3; modules/worker-pool/state-machines.json:3-3`.
A literal single brace group in File (or a secondary path) can name up to 16 exact
alternatives, for example `modules/worker-pool/{post-merge-verify,state-machines}.json`.
An unqualified range applies to the File paths; each explicit secondary range
belongs only to its own path. Secondary clauses must follow a complete numeric
list and themselves contain only literal paths and numeric ranges. Explanatory
notes stop secondary parsing. Nested braces, globs, traversal, absolute paths,
missing coordinates and paths mentioned only in Problem/Recommended fix confer
no authority. File and Lines are each bounded at 512 characters. All original
identity, ancestry, currency, patch-content and line-coverage checks still apply.
Inputs over 512 characters are refused before parsing, rather than truncated
into a potentially authorizing prefix. Invalid numeric ranges also refuse
authorization. The refusal includes the unreadable `Lines:` text (bounded).
All identity, ancestry, reviewed-head, worker-ticket,
original-authorization and segment/content proofs remain required.
API-published HAM commits with GitHub's `web-flow` committer retain the shared
identity requirement: a linked HAM author and `verified: true` / `reason: valid`.
The bounded history reader fetches compact verification separately for rename,
current reversal, and historical reversal-snapshot proofs, binding it to the
same immutable commit SHA. Missing, invalid, mismatched, or unreadable verification
cannot authorize a reversal; signatures never replace review or line coverage.
Hydrated commit reads (including failures) are shared within one history
evaluation, so multi-file rename scans fetch verification once per commit.
A fresh evaluation reads verification again. A verification SHA mismatch records
`commit-provenance` in `rejectedReversalAuthorizations`, including for historical
snapshots; an otherwise unclassified verification read error records `unverifiable`.
Equal-length replacements map by line position; unequal-length replacements
require the finding to cover the entire projected span. Insertion-only regions
remain protected. A closer citing a review in its parent ancestry must cover
the span from the first through the last nonblank line of the reviewed
insertion. Lane and rebased citations require the full introduced span. The
closer's removals must cover the remaining parent-state added-line multiset
at its projected parent coordinates (REVERSALPROV-02). In-place repairs may
still change introduced text while preserving the changed region. A one-line
finding cannot waive uncited content in a contiguous author hunk.
Unrelated regions, missing trailers and old reviews outside
the closure cannot authorize a reversal. Restoring a deleted base line requires
matching HAM additions, including when the author hunk also introduced new lines;
that restoration does not require deleting the retained author additions.
Opaque files and rename checks remain
fail-closed. Other merge safety checks remain unchanged.

<a id="completed-documentation-remediation-between-review-and-ham-lac-2355"></a>

#### Completed documentation remediation between review and HAM

When the reviewed head diverged from the first HAM parent, source authority can
account for one completed local final follow-up commit on a forward rebase. The
daemon-owned job and round must agree on the review, worker, launch and exact
published SHA. GitHub must record the exact review-to-publication force push
by the worker's fleet App after the review. Each commit of the reviewed series must match
the corresponding rebased commit by the paths, modes and blob identities on
both sides of its change. The intervening commit must be the direct parent of
the current HAM head. A later HAM commit voids this particular parent proof;
it does not carry authority forward to a multi-commit HAM repair.
The intervening commit must add or modify only regular files within the proof's
documentation path scope. This covers `docs/SPEC.md`, `docs/SPEC-*.md`, and
Markdown directly inside a nested `changes/` directory. Every file must be
named in the validated reply for a blocking finding. Those files must be
disjoint from the reviewed changes. The collector checks up to eight reviewed
commits and 64 changed entries in each comparison.

The parent comparison accounts for those exact documentation paths. All other
files still participate in the parent-patch comparison. The existing finding
projection, full cited span, strict non-blocking policy and HAM removal content
checks still apply. Missing, ambiguous, capped or mismatched evidence leaves the
ordinary refusal in place. Invalid tree data in the optional inventory also
leaves that refusal in place without aborting other reads. A stored reply that
fails the current schema also retains `reviewed-parent-patch-differs`, rather
than becoming `unverifiable`. Any damaged matching completed-job record prevents
the source-parent uniqueness proof; other jobs' ordinary round proofs remain
available. A complete non-transient GraphQL errors response with HTTP 200,
including the nonzero CLI exit that normally accompanies it, supplies no
timeline proof and retains the ordinary refusal. HTTP failures, malformed
error envelopes, transport, quota and authentication failures remain history
read failures. A transient read
failure leaves the history unreadable and uncached, so the same head can retry.
Successful proof paths are part of the returned history. The publication's
worker-job trailer marks the history as a lane candidate, so the completed
history store does not persist that record. This evidence grants no review-currency
or merge authority.

Each matching closer evaluation repeats the proof: one completed-jobs directory
scan (at most 125,000 entries and 256 matching records), up to ten force-push
timeline pages, and one publication plus two comparisons per reviewed commit
(at most 17 inventory comparisons). Each comparison caps changed entries at 64,
but may read whole-repository recursive trees or walk subtrees before reaching
that cap. Immutable reads are shared within the evaluation; this lane history
has no completed-history cache across evaluations.

The shared HAM-head read-failure classifier also propagates `authOutage` and
`HISTORY_READ_INVALID` from existing range, content-rebase and fleet-force-push
proof consumers. These become retry holds, including repeated deterministic
invalid-history failures, rather than an ordinary no-proof refusal.
See the
[PR 11584 incident report](postmortems/SEV3-source-authority-refused-after-completed-docs-remediation-2026-11-24.md).

**Verified historical reversals (REVERSALPROOF-01).** The canonical collector
records a reversal only after the shared region evaluator proves its cited
finding, review authority, HAM provenance and parent-state patch. Durable
`verified-*.json` observations in `data/primary-change-history/` survive the
disposable cache sweep and later review/head/base changes. Reuse rechecks the
live commit and maps its parent region to the recorded segment by unique patch
content, then re-evaluates the original citation and current removal/restoration
coverage. A context-only rebase or superseding review cannot erase verified
historical authority. Changed/ambiguous content and never-verified citations
still refuse; non-blocking citations still require effective strict policy.
Current-head review, CI and other merge gates remain required. These observations
are historical evidence: do not delete them as disposable cache entries.
See the [record shape and retention contract](data-model/primary-change-history.md#durable-verified-reversal-observations-reversalproof-01).

**Rebased reversals (REVERSALREBASE-01).** Without a durable verified observation,
a rebase or conflict-owner rebase
rewrites the HAM commit, so its parent no longer descends from the cited
`Reviewed-Head` and the reviewed head keeps an older merge base. When the
compare from the cited review head to the HAM parent is exactly `diverged`, the
collector still accepts the citation if the trailer is on a HAM commit in the
current history, the review is on this pull request and contains that finding
and kind, and the protected region has the same removed/added-line multisets in the
reviewed diff (`<base>...<review head>`) as in the HAM parent's diff
(REVERSALPROV-02, REVAUTHVERIFY-01). The primary diff and HAM parent share
merge-base coordinates: those protected base lines select the parent's segment,
including earlier HAM edits, before mapping its content to the reviewed patch.
The author's original added text need not survive earlier repairs. Multiplicity
matters; matches must remain unambiguous in the parent and reviewed diffs.
Repeated author segments or common individual lines do not create extra
candidates when the corresponding parent-state segment is unique.
Distinct additions disambiguate hunks with identical deletions; identical
changed-content segments still refuse ambiguous mapping. Context, offsets and
changed-line order do not establish authority.
Mapping refusals identify `region-moved` when the protected base lines no longer
select a parent segment, `content-changed-by-author` when parent/reviewed content
has no matching segment, `reviewed-parent-patch-differs` when the rebased whole-PR
diffs differ (including unrelated files or earlier HAM edits),
`not-covered-by-cited-finding` for file/line coverage failures,
or `ambiguous:<n>` for multiple matching segment candidates. The segment-level
`content-changed-by-author` label describes a content mismatch, not proof of who
made the change. The old `finding-does-not-cover-region` reason is now
`not-covered-by-cited-finding`; the old `rebased protected region patch differs or is ambiguous`
diagnostic is split into `region-moved`, `content-changed-by-author`,
`reviewed-parent-patch-differs` and `ambiguous:<n>` by the failing proof.
Without a rebase, verified ancestry and shared base coordinates project the
reviewed and parent spans directly. Earlier HAM edits may change the segment
before a cited reversal; equality of the whole segment is not required.
Finding coverage and the authorizing HAM patch's parent-state content proof
remain required. Immutable original reversal
proofs use the same parent-state mapping, including earlier HAM edits.
When an immutable original reversal is available, a rewritten parent must
match that original reversal's **parent** diff, including intervening
remediation, rather than the older cited review's diff (REVERSALPARENT-01).
Unique region mapping then enters the original authorization evaluator, which
checks the original finding against its reviewed snapshot and the original
HAM patch against its parent. Before skipping the outer finding projection,
the evaluator requires matching review node IDs and complete commit trailer
sets; disagreement refuses with `original-authorization-identity-differs`.
The immutable original review supplies coverage, including when only the outer
review body's coordinates differ. Whole-parent changed-content equivalence,
review authority, provenance, citation coverage and multiplicity still apply.
A missing document citation or a region absent from a durable verified
observation remains refused; repairing parent mapping grants neither.
Reviewed-parent content comparisons retain path, status and changed-content
multisets while ignoring context and hunk partitioning. A citation with no later
superseding authoritative review remains current by GitHub review order.
If a later review supersedes it (same family, or another family on another
head), the first such review's immutable head must contain the original HAM
commit with the same message and complete reversal content: each file's path,
previous path, status and ordered changed lines must match, retaining hunk and
context-run boundaries and newline-marker attachment. Context text/counts and
hunk offsets may drift; reordering edits, moving an edit across a context run or
hunk, or moving a newline marker to another line/side refuses the original proof.
REVERSALPROV-01 also admits a linked HAM author with a foreign linked rebase
committer when exact-SHA App validation verifies, or the immutable original
HAM commit passes the shared identity predicate and carries the same trailer
set and reversal patch identity described above. Only this provenance proof
may ignore a changed commit subject. Without either proof the citation is
rejected as `rebased-commit-unproven`. A linked foreign author, conflicting
identity trailers, or unsigned web-flow committer still fails as
`commit-provenance`; a HAM committer alone cannot establish rebase provenance.
App validation does not waive the original proof for a superseded citation.
The reviewed-parent rebase proof uses the same context-independent content
comparison. The collector verifies original HAM identity, citation freshness
at its original parent, and the parent's merge base. The evaluator rechecks finding coverage and the HAM commit's removed content
against both the original and rebased patches. It derives the protected content
from that commit's own parent diff, so earlier in-place repairs and split deletions
can be followed by a cited removal of the remaining span. The authorizing patch
must overlap the projected parent region; only removals within that region count
toward its parent-state content multiset. Identical text elsewhere in the file
supplies no authority. Full-span coverage is cached per commit to avoid repeatedly
scanning an unequal-length replacement for every base line.
A primary deletion may still be restored under its cited finding: the
authorizing commit must add back the matching deleted content with sufficient
multiplicity. This retains the existing deletion-restoration authorization.
Author and committer dates supply no freshness evidence. Missing or capped snapshot history cannot establish that
original authorization and refuses the waiver. Coordinates are translated
through matched changed content for File/Lines coverage. Insertion-only regions
map to their full introduced span and appear in reversal diagnostics when
removed without authorization. Whole-file absence for newly added files, opaque-file
preservation and renames remain independently protected. Changed, ambiguous or
missing content, an unknown review or finding, or a review superseded before
the reversal stays refused. Every refusal carries
`missingEvidence` (with collector and evaluator rejection reasons, including
missing findings and failed patch or File/Lines coverage; verified counts include
only citations that passed evaluation) into the hammer gate
JSON (`primaryChangeMissingEvidence`), the hammer's closing status and the
watcher's hold log. An original-reversal proof rejection keeps its reason code
and adds `detail` naming a missing same-message candidate, change-line mismatch
paths, or another failed proof check. Mismatches list at most five paths of at
most 160 characters each, plus `(+N more)` for omitted paths. Opaque or malformed
original candidate patches are rejected with candidate diagnostics; the search
continues through later candidates, and refuses authorization if none is valid.
The complete detail
is limited to 1200 characters and the operator summary to 4096 characters,
including a trailing `...` on truncation. Diagnostic time-budget exhaustion is
reported before the rejection details so it survives summary truncation. The
operator diagnostic budget remains 15 seconds. When a HAM head's own exact-head
self-certification failed only on reversal authorization, the closer retains
`primary-change-repair-required`. The hammer must restore the primary change or
supply valid existing authorization; a new review is never requested as recovery.
The predicate continues refusing merge until preservation evidence is valid.

**The hammer's dispute adjudication is final (HAMFINAL-01).** Operator decision,
2026-10-10, after agent-os PR 7987:

> "https://github.com/laceyenterprises/agent-os/pull/7987 also why didn't the hammer merge here. We need to investigate and fix so this doesn't happen again. Hammers judgement is final"

On PR 7987 a chunked re-review raised one real blocking finding and two false
"Malformed JSON" chunk artifacts. The hammer disputed the two, the dispute
requested a same-head re-review, the watcher skipped it as a duplicate
(`commit_id match`), the gate settled on `remediation-stopped — operator decision
required`, and the hammer stopped "pending adjudication" without remediating the
real finding. The operator hand-merged over CHANGES_REQUESTED.

For a blocking finding that is false on the exact head, the hammer preserves the
code and runs `bin/dispute-finding.mjs` with `--root-dir`, `--repo`, `--pr`,
`--head-sha`, `--review`, `--finding` and `--evidence-file`. It keeps its merge
lease. The evidence is bounded to 16,000 UTF-8 bytes and must be concrete
exact-head evidence: a fenced block quoting the repro command and its output, or
quoting the head file. Prose-only evidence is refused before anything is posted.
Before opening SQLite or performing DDL, the helper
requires its effective UID to own the existing `data/reviews.db`, its data
directory and any WAL/SHM sidecars, and the configured alert sink owner boundary
(resolved through `ADVERSARIAL_ALERT_DELIVERY_ROOT` /
`AGENT_OS_ALERT_DELIVERY_STATE_DIR`, with the pager's normal default). Missing
databases and cross-user writes fail before mutation. Run the helper as the
canonical daemon owner (for example `sudo -A -H -u <owner>` with that owner's
environment and the existing HAM GitHub identity). A different-user
hammer shell refuses with exit 78; a non-HAM GitHub identity refuses with exit 79.
Preserve evidence and record a no-merge handoff rather than switching accounts
or credentials in the worker.
The helper verifies the live head and the latest submitted authoritative review
under the shared review-currency rule (`src/ama/review-currency.mjs`); a
superseded blocking review cannot be withdrawn. HAMWITHDRAW-01 preserves
currency across a closer rebase with either an authenticated HAM base/head
attestation chain ending at the exact live head or ordered replay of the PR
commits. The chain can cross completed native
remediation rounds before or between authenticated Hammer edges to keep findings
applicable. To carry a withdrawal's evidence head or waive the exact review
head match, every native round in the chain must record an exact, proven
comment-only final publication and a suppressed re-review handoff. Daemon and
Hammer consumers read those rounds from the local review service runtime root,
bound to the repository and PR. Attestation proof of a later push requires its
own exact terminating Hammer edge. Source reversal still requires its independent
source-preservation proof and review-citation checks. A paginated comment read
must finish within ten pages of 100 comments. Ten full pages or a supplied
snapshot at the comment cap yield `hammer-provenance-comments-capped`. Partial
comments supply no proof, and independent proofs can still establish currency.
An explicit `behind` comparison refuses carry-forward from the discarded
head. An unavailable comparison supplies no ancestry evidence. The protected
round and exact Hammer comment chain can independently preserve finding applicability.
The completed-job proof reader scans at most 125,000 directory entries per
evaluation, independently of its 256 matching-record and 256 per-job round-edge limits.
Identical edges in different jobs retain their own worker receipts; source
attribution selects the round matching the publication worker.
An exhausted directory scan reports `completed-round proof scan hit the directory
entries limit` and supplies no partial round proof. Review citation checks use
proof-limit diagnostics only for reviews that could supersede the cited review;
an older diverged review cannot make an exact-head citation uncertain.
`pr-blockers` reports missing or capped evidence and tries local replay proof
only when a repository checkout is configured.

A local Comment-only final remediation can itself rebase before publishing.
When the daemon records a successful job-bound replay at that exact head,
the original review remains applicable before Hammer publication. The
Hammer starting-range check can use that same replay. A known branch reset
refuses it. A later push needs its own proof, and the new head still requires
the ordinary merge validation and source-preservation checks.

The replay proof reads at most 256 linear commits per series and preserves
empty commit positions. It compares exact paths, modes, and before/after
blob IDs in order. When upstream changed a regular file, Git must cleanly
replay each side's edit on the other's parent blob and reproduce both exact
result blobs. The proof caps these file comparisons at 256 per series
comparison. This preserves upstream context edits and detects relocated,
absorbed, or added PR edits. Rebase-only proof permits extra commits with
independently authenticated HAM identity and matching `Reviewed-Head`, worker
ticket/class and close-out trailers. For finding applicability, the review's
ordered patches can also match a strict prefix of the live branch. Every
remaining commit must have its own launch-bound publication in the same PR.
The reader uses completed remediation worker receipts matched to the commit's
job and class. A local launch must match the job's resolved reply storage key
(`replyStorageKey`, then `launchRequestId`, then `jobId`). HQ remediation needs
a matching produced head attestation. An HQ PR update needs its published
round with a non-empty `launchRequestId`
matching the produced branch-push attestation's launch. Legacy accounting-only
rounds without that identity cannot establish this proof. A multi-commit push
with only a tip receipt cannot cover unreceipted intermediate commits, even
when its recorded start head ends the reviewed prefix. For native final-fix-all
recovery, the source is the original-key repair epoch's base head. A source
after the review must be the exact publication of a completed, attributed
remediation round started on that review, with a parent proven by ordered
replay. The entire source series must replay as the live prefix. Every suffix
commit, including the epoch's bound publication head,
requires an exact repository, PR, and branch produced attestation from the
same launch and worker, with matching job and worker trailers. Native recovery
must use the original owner launch: retry-launch publications are excluded
until their distinct idempotency-key chain can be independently verified.
Non-abort replay failures are diagnostic to that proof attempt; native recovery
still runs after a failed ordinary replay, and a failed epoch cannot suppress
later epochs. Abort and timeout errors stop the evaluation. HAM and lane extras
cannot be mixed in either order. The dispute still requires the latest
authoritative review and concrete evidence at the live head. This proof grants finding applicability
only. It cannot waive the exact review head match or carry a withdrawal's
earlier evidence head. A changed PR patch, unattributed extra commit, branch
reset or later unrelated push supplies no carry-forward authority. Missing
objects, capped evidence and unavailable provenance name the missing proof
and retain no-merge status; attestation
refusals include the identity reason and any transient-read classification.
They do not imply that operator recovery is necessary.
Binary and non-regular entries use exact delta identity. A changed binary blob
does not preserve currency. Git 2.43+ must support `merge-file --object-id` to replay
contextual edits; unsupported Git reports a distinct missing-proof diagnostic.
See the service-account capability preflight in `DEPLOYMENT.md`. Commit deltas
are cached by exact tree range within one currency reader, shared across ordinary replay,
source verification and native epochs, and failed reads remain retryable.
Local proof never fetches objects or writes replayed blobs to
the object store. Daemon callers with a hydrated
target checkout can pass `reviewCurrencyCwd` to `buildAdversarialGateSnapshot`
or `projectAdversarialGateStatus`. The lower-level `createReviewCurrencyReader`
accepts the trusted local `rootDir` for completed rounds and `cwd` or a
repository-bound `git(args, input, options)` executor (which takes
precedence over `cwd`). The executor returns a `Buffer` when requested with
`options.encoding === 'buffer'`. Without either, Git uses the process working directory;
missing target objects remain missing proof. Once the authoritative review is
missing or superseded, the snapshot discards withdrawals and skips their live
comment verification.
It posts a HAM-authored comment carrying `Resolution: withdrawn-by-hammer`, the
finding identity (`sha256([title, file])`), the exact head (`Reviewed-Head`), the
reviewed head of the finding, `Evidence-SHA256` and the evidence. It rechecks the
live head, then records the same fields in `ham_finding_disputes` and wakes the
watcher. **No re-review is requested**, so the watcher's same-head duplicate
guard cannot strand the PR and no skipped audit can block it. A failed post,
untrusted identity or head race records nothing and exits non-zero; the finding
then still stands. A rerun is idempotent only for the same finding identity,
evidence head and finding reviewed head. A newer authoritative review on the
evidence head requires fresh admission even if it repeats the identity.

The withdrawal is final. The adversarial gate, the closer predicate
(`isEligibleForAmaClosure`, `bin/ama-check.mjs`) and the HAM self-cert treat a
withdrawn finding as resolved when its identity matches a blocking finding of
the cited review, its `Finding-Reviewed-Head` matches that review's head, and its
`Reviewed-Head` matches the current evaluated head. Descendant-head evidence
cannot resolve a finding after a branch reset to its reviewed ancestor.
Cross-head carry-forward uses the same currency reader for the cited review
and the withdrawal's evidence head. The evidence head additionally needs HAM
provenance or verified replay. Findings and their
dispositions are admitted together: an unproven review contributes neither,
and missing current-review proof still refuses merge. Partial withdrawals
reduce the standing blocker count. The original durable row and comment remain
bound to their original heads and digests; a proven rebase reuses that
adjudication without posting again. The withdrawal itself supplies no rebase
proof. `ama-check` requires the
local durable admission in `data/reviews.db` under `--root-dir` (default: the
adversarial-review checkout), matching the comment node ID, HAM author,
full-body digest, both heads, finding identity and evidence digest. It also
re-hashes the comment's embedded evidence. Unrecorded, edited or non-HAM
comments and missing/unreadable stores resolve nothing.
A review whose every blocking finding is withdrawn projects the gate as
`success (hammer-adjudicated)`, never as "operator decision required", and is a
settled verdict for closure. Before each merge attempt, `bin/hammer-merge.sh`
calls `bin/dismiss-withdrawn-reviews.mjs` under the held lease, after predicate
admission and the required-check gate. It reads complete live review/comment
lists and the local withdrawal store, verifies the same durable admission and
comment evidence as `ama-check`, and dismisses only authoritative
`CHANGES_REQUESTED` reviews current under this same currency rule whose complete
blocking lists are withdrawn. It rechecks the review body and live head before dismissal.
Reviews with standing or unknown findings, unproven older-head reviews, and
unrelated review vetoes remain. A read or dismissal failure refuses merge; GitHub still
enforces branch protection without an administrative bypass. A withdrawal-only
PR needs no HAM commit. `ama-check` retains dismissed review bodies as finding
authority so an interrupted merge can retry; dismissal alone resolves nothing.
When the exact-head predicate accepts terminal remediation of a complete
older-head blocker list, cleanup can also recognize a prior queued re-review
dismissal. It requires the paginated GitHub timeline to show the native bot
dismissing that review ID with the matching judged SHA and a distinct queued
head and a `changes_requested` dismissed-review state (case-insensitive).
The queued head may precede the current head. Cleanup rechecks the review
and current head and makes no dismissal write in this case. The predicate,
live merge-writer proof and any admitted HAMFINAL withdrawals still apply.
Any finding still standing is remediated and
certified as before. The hammer continues in the same run: it remediates the
remaining findings, lists each withdrawn finding in its audit as
`- **<title>** (blocking) — withdrawn-by-hammer: Evidence-SHA256 <digest> on head <sha>`,
then rebases, validates, checks required checks and merges under its lease.
Reviewer prompts on the same head still receive the trusted withdrawal comments
(recorded `resolution = 'withdrawn-by-hammer'`, trusted HAM author, recorded node
ID, head and body digest; 16,000 bytes per comment, 256,000 bytes total) and are told not to re-raise those findings
against the unchanged head. The evidence never grants merge authority beyond
resolving the named finding.
Legacy disputes with nullable resolution are omitted from this final-withdrawal
context even when their comment provenance is valid.

Neither finding-anchored reversal nor dispute raises `hq decision raise`.
Disputes no longer spend the review cap, page, or emit
`ama_finding_dispute_exhausted`; the `requests`, `refusals` and `paged` columns
remain for legacy rows.
Preservation refusals retain the merge hold. The shared R05
`primary-change-repair` decision admits the hammer through repair eligibility;
callers without that selected intent retain `primary-change-repair-required`
with `needsOperator: true` for existing recovery. Refusal observations alone do
not page.
The dispute page guard persists across restarts. Read outages remain `gate-read-failed`
and retry normal ticks after transport/auth recovery. Recovery-store or pager
failures are logged and always retain `skipMergeAgent: true`.

For a refused head, inspect the explicit diagnostic CLI evidence described above
and repair the PR branch or restore missing history/patch access. A new head re-evaluates
the predicate. If evidence recovery needs another worker, an attributable operator
can apply `merge-agent-requested` scoped to the current head and latest PR update.
The existing operator-fallback executor requires a typed primary-change repair
result and the same subject/head's selected hammer dispatch intent. Diagnostic
reason strings or nested refusal shapes cannot grant admission. Shared ownership
reconciliation, safety recovery, caps and explicit holds keep their selected
owner. Identity freshness, blocking labels and physical lease checks apply
independently; the operator request grants no merge waiver.
Before taking over a settled primary-change refusal, the watcher checks for a
live closer lease at any head, including a lease keyed to the previous head.
Both inline and background modes evaluate the closer first; newly queued/running
background work retains ownership until its gates return a result, and is not
cancelled by the label. Once the guarded operator fallback is selected, its
queue entry is aborted. Observing or submitting a newer head also aborts older
entries for that PR: queued entries are removed without launching, while running
entries retain their slot until settlement and do not retain cancelled outcomes.
The scoped operator-fallback predicate requires the
request label to remain present on the current snapshot and excludes
`remediation_pending` rows. It also rejects `merge-agent-skip`, `do-not-merge`,
`no-merge-hold`, `adversarial-merge-blocked`, `merge-agent-stuck`, and
`duplicate-family-hold`. The same predicate controls both fallback selection and
the eligibility-miss recovery routing. Timeout handoffs normalize the live
GitHub label objects into names before applying it.
Generic `operator-approved`, stale label events and read outages do not activate
this route. This is a recovery dispatch, not AMA merge eligibility or a waiver of
the primary-change predicate. OWNERPROOF-01 replaces REMORPHAN-01's tick and
reason admission with a PR-wide elapsed absence-of-owner clock. On an open,
non-draft, unheld PR, a live reviewer/remediator process, a nonterminal launch in
the session ledger, or a current-head review request younger than the bound
proves ownership. A current-head pending closer lease also proves ownership
while its watcher PID is live and its launch expiry has not elapsed. Recovery's
post-acquisition ownership probe excludes its own watcher PID from that lease
check; competing leases and other live ownership evidence still hold dispatch.
Queued jobs, other leases, refusal reasons and unreadable ledger results alone
do not prove ownership. A proven owner clears the clock; head movement does not.
After 15 minutes (`OWNERPROOF_IDLE_MINUTES` accepts a positive override),
execute only a selected reviewer or hammer dispatch after proving ownership is
absent. Historical projection, a wake or an unreadable retry chain cannot
substitute for that proof. Automatic stops and retry exhaustion retain recovery
ownership through the shared decision rather than an independent rescue table.
Each external action reserves one of two per-head attempts before launch;
proven transient waits refund that reservation. In addition to existing
coexistence/background and rate-limit waits, `stacked-base-read-failed` and
quota status read failures (`fleet-quota-status-unavailable` or
`fleet-quota-status-unreadable`) wait. The latter may arrive as
`harness-hold:<reason>` or an explicit `holdReason` with any outer reason,
including an absent one. A failed readonly captured-pass query logs a warning
and falls back to filesystem review evidence without migrating the store. Genuine
quota exhaustion and unknown holds, other refusals, exceptions and missing
receipts still consume the attempt. The next ownerless observation pages with
both durable outcomes' reasons in the message and payload, once delivery succeeds.
ORPHANDAEMONMERGE-01: when the re-derived shared decision is the clean exact-head
`daemon-merge` by `daemon`, the proven-ownerless pass runs the ordinary daemon
clean-merge attempt with every live gate (head re-read, settled exact-head review,
green checks, mergeable, merge authority, `strict_mode`, identity) and the same
audit and lease; the `ownerless-hammer-recovery` skip now applies only to hammer,
remediate and wait decisions. A landed merge settles `pr-terminal` and pages nothing.
A fail-closed daemon merge spends its attempt. An undispatched pass whose settled
decision is a daemon merge is never refunded as a wait, even when flagged
`recoveryWait`; only the recognized waits above refund. Repeated empty passes
therefore reach `recovery-attempts-exhausted` and page once.
Pending/failed review rows visit this watchdog before ordinary retry admission;
posted rows visit it through closure orchestration. A daemon merge completed on
this tick settles as terminal before the watchdog, even if the earlier PR read
was OPEN. A scoped `merge-agent-requested` retains operator fallback precedence.
HAM keeps quota admission, operator holds, merge leases and all live merge
predicates. Its primary-line edits require HAMINTENT-03 per-finding
`Reversal-Authorized-By` trailers or restoration of reverted lines. See the
[watchdog data model](data-model/orphan-watchdog.md) for migration and evidence.

HAMNOREREVIEW-01 retires LEASEDEFER-01's independent exact-head recovery rule.
A live hammer can widen a missing starting-base proof to the last reviewed SHA
and validate that whole range. After exit, HAMATTEST-02's authenticated pushed
or validated App edges carry that verdict forward; commit identity alone does
not. An explicit shared `rereview-exact-head` decision instead requests review
once per head when ownership is certainly absent, including when a closer-looking
tip or earlier ceiling would otherwise suppress it. This immediate request also
starts the PR and head idle clocks. If no owner takes over before the idle bound,
the existing two recovery attempts retain the exact-head review route and page
on exhaustion, including after a queue refusal or a failed review. Ownership probes, safety
holds, dispatch leases and retry limits remain in force; ownership never certifies
a merge.

STALECLOSER-03 shares `closerAuthoredStaleEligible` across the closer, eligible
hammer wake (also exposed to agent-os rescue). OWNERPROOF-01 does not require
closer-only ancestry for recovery dispatch. A proven
closer-only chain may carry a settled clean reviewed verdict to its current
head. Exact-head pending CI or unknown mergeability yields `retry`; green CI
and `MERGEABLE` yields `eligible`; resolved conflicts are hard misses and cannot
reopen an exhausted hammer cap. Once eligible, dispatch may persist one extra
series/target retry grant per head, while preserving the lifetime ceiling and
all ordinary authority gates. Spent grants survive head churn and fresh reviews.
Carry-forward observations are audited once per closer head; audit write
failures warn without changing authority. See the
[hammer retry ledger](data-model/hammer-retry-cap.md) and
[carried-verdict audit](data-model/closer-authored-stale.md) for durable fields.

REVIEWCARRY-01 adds a second carry-forward source for builder heads. When a
posted review's head moves and the PR's own patch is unchanged, the watcher
records a [review carry-forward](data-model/review-carry-forward.md) instead of
requesting the automatic re-review. "Unchanged" here means equal as a
normalized diff against the merge base, after excluding the paths the host
repository declares in `.adversarial-review/generated-paths` at the base. The
carried review must be settled `Comment only` or `Approved` with zero blocking
findings and no pending remediation. The closer then uses the record as the head
proof for `closerAuthoredStaleEligible`, and the daemon clean path accepts the
recorded pair and validates the live head. Exact-head CI, mergeability, strict
clean-review and live reconcile gates are unchanged. Any non-generated
difference, a blocking finding, a capped or unreadable diff, or a reset onto an
older base leaves today's exact-head re-review in place.

The watcher resolves both compares against the named PR base branch when
available, falling back to the PR base SHA only when its name is absent.
This avoids including unrelated trunk commits from a stale base SHA in the
PR's own patch. Daemon clean merges using the carried review record
`closureAuthority: daemon-review-carry-forward` in the merge audit unless an
existing docs, operator or closer authority takes precedence.

Across-head launch records prove ownership only through a nonterminal session
ledger status. A `dispatching` intent without a launch ID is uncertain; queued
reviewer/remediator records alone are not live ownership. Launch terminality
shares the closer capacity classifier, including operator triage and reaped
statuses. Unreadable, corrupt or missing launch evidence advances the same idle
clock as an absent owner. Ownership probes use PR-filtered settled directory
listings and the coexistence timeout; synchronous ledger subprocesses are
bounded by the remaining probe budget. Immutable terminal results are cached.
Every recovery writes an `outcome-unknown` entry before the external call and
settles it with bounded reason, action, timestamp and launch/review-request
results. There are no refusal or exception refunds. Legacy missing outcomes
remain explicit unknown summaries. Page enqueue failures retry without another
launch. Deduplicated delivered or dead-letter exhaustion pages end watchdog
enqueue retries. Dead-letter pages warn once and remain an operator-actionable
alert sink failure; the page guard does not assert successful transport.
SQLite state and a nonblocking flock live under
`data/follow-up-jobs/orphan-watchdog`; restarts preserve budgets and page guards.
Filesystem, flock, SQLite and malformed-evidence failures log and page through
`ama.orphan_recovery.store-error`, retaining `ama-pending` and `skipMergeAgent`.
The watchdog precedes ordinary automated recovery and comment-only CI handling
throughout grace and exhaustion. A new head gets a fresh attempt budget, while
returning to an old head preserves its budget; the PR-wide idle clock survives
both. Scoped operator merge-agent fallback keeps precedence. Recovery dispatch
runs inline even when ordinary HAM dispatch uses the background queue, including
pending-CI-only ownerless heads, so the watchdog records its outcome. HAM must
still satisfy all ordinary merge gates. See
[data-model/orphan-watchdog.md](data-model/orphan-watchdog.md), the legacy
[refusal store](data-model/ham-primary-change-refusals.md) (no production writer),
and [data-model/ham-finding-disputes.md](data-model/ham-finding-disputes.md).

### Retained repair publication followed by main integration

A bound original native repair publication can carry findings through one
two-parent integration from the same repository's `main`. The original
publication needs its exact signed produced receipt and ordered replay of the
reviewed source. Its first-parent path to the live head must contain exactly
one merge, with the second parent on the pinned base's recent first-parent
history. The reader reconstructs the merge tree from both parents and their
unique fork. One-sided and identical edits must match exactly. A shared
regular file with distinct edits must merge cleanly and reproduce the observed
blob. An extra edit, binary conflict or manual conflict resolution with no
exact replay leaves the merge unproven. Other successors on that path each
need their own authorized publication. A PR-update tip receipt cannot cover a
different intervening commit. This path grants finding applicability only.

When the diagnostic names retained repair currency, the review-service owner
can run the existing read-only report with the canonical runtime and a checkout
containing the named objects. The report retains that refusal only when no
applicable authoritative review is found; a refused candidate does not override
another applicable review. Multiple conflicting regions still produce the
integration's exact-tree-replay refusal.

```sh
npm run pr-blockers -- --repo OWNER/REPO --checkout OWNER/REPO=/path/to/checkout --json
hq attest chain --repo OWNER/REPO --pr NUMBER --json
```

Pin the live head and base from the report and check the bound repair
publication and each named successor against the canonical, signature-verified
chain. A worker-visible empty chain does not establish canonical absence.
If the owner locates an original correctly scoped signed row in a retained
backend, the existing `hq attest record --payload -` recovery accepts that
unchanged row. The owner verifies the same receipt ID and exact subject in the
canonical chain, then repeats the read-only report. A receipt can restore
missing production evidence. Replay of the source and integration must still
pass. A head change requires a fresh report.

If original authority or exact replay remains unavailable, retain the hold
and give the review-service owner the original review reference, epoch and
publication IDs, exact integration parents, and refused commits. The owner can
retain the refusal or seek separately reviewed exact-head recovery authority
for the disputed integration, using the original findings and verified custody.
The historical `--recover-comment-only` command is limited to the original
withheld head and the generated-index replay policy. It cannot recover a later
integrated head. A bot trailer, stopped job, green checks, or an all-findings
disposition cannot supply missing currency. The source, finding, required-CI,
authorization and merge gates continue to apply.

### FSR-06B: fleet-self-repair re-review requests for a trailer-only head move

`stale-review-head` on a head that moved by **trailer-only commits** (an empty
branch diff after the reviewed head — agent-os#6059's residual class) is
cleared by automation, not by a `retrigger-review` label: the agent-os
`modules/fleet-self-repair` hourly sweep (`review-head-trailer-only`) flips the
watcher's `posted` row to `pending` with

```
rereview_reason = "FSR-06B: trailer-only head move detected; request fresh adversarial review. reviewed=<sha> live=<sha>"
```

The watcher (`src/fleet-self-repair-rereview.mjs`, consumed in
`pollonce-phases.mjs`) treats that row as a *request*, never as operator
authority:

- It **re-verifies the premise from the daemon clone** — `reviewed` is an
  ancestor of `live`, `git diff --quiet reviewed live` is empty, and `live` is
  the head the tick is processing. Transient local `git` errors are retried with
  bounded backoff before the request fails closed. When the daemon has not
  cached a local checkout for the repo yet, the watcher falls back to
  `gh api repos/<owner>/<repo>/compare/<reviewed>...<live>` and requires the
  compare result to be ahead-only with an empty `files` list. Any exhausted git
  or GitHub compare error, missing object, or missing compare data is "not
  verified" (a failed diff read is never an empty diff).
- A **verified** request spawns the re-review past the remediation-round budget
  suppression and the hard review / attempt ceilings (log lines
  `FSR-06B re-review request … verified`, `reviewer spawn ALLOWED … past …`).
  It never lifts the review-cycle cap and never re-reviews a terminal closer
  head (a trailer-only closer head is already merge-covered by
  `non_reviewable_head_delta`).
- A request the watcher will not spawn is **declined** (log
  `FSR-06B re-review request DECLINED … <reason>`): the row is restored to
  `posted` with `rereview_reason = "FSR-06B declined: <reason>; reviewed=<sha>
  live=<sha>"`, so merge authority keeps the existing verdict and the next
  sweep escalates the PR to an operator instead of re-requesting every hour.
  A `pending` FSR-06B row is therefore always either spawned or declined within
  the tick that reads it.
- A request whose `live` head is no longer the PR head is stale: ordinary
  policy applies and the row is left as it is (a moved head owes its own
  review).

Operator recovery for a declined PR is unchanged: `retrigger-review
--exact-head-now` or a current-head `operator-approved` label.

### Strict non-blocking remediation — throughput note

`REVIEWGUARD-01` reads generated-path prohibitions from the live PR base
configuration. Before publication, the reviewer drops cards whose entire remedy
is an explicit edit to those paths; if no blocking findings remain, a
`Request changes` verdict line becomes `Comment only`, including when followed
by explanatory notes. For already-posted non-blocking findings, the hammer's
`bin/guard-forbidden-paths.mjs` helper emits policy resolutions and audit details
in strict mode. Unknown policies and mixed remedies remain unresolved. Cards
containing code fences are retained conservatively, while clean neighbouring
cards can still be filtered or resolved. Policy resolutions do not waive any
merge safety gate; follow the helper's audit instructions in the hammer prompt.
`REMEDIATIONLIVEPLAN-01` extends the same helper to live build packs: it reads
liveness for every `projects/<slug>/{plan.json,SPEC.md,SPEC.meta.json,prompts/**}`
path the review cites through the live-pack review gate's base-plan and dispatch
read (`livePack` in its output). A failed lookup protects every guarded pack path.
The helper recognizes an edit-only remedy from explicit protected filenames or
backtick-quoted field identifiers in an explicit protected file (including
activation-assertion fields). A protected `File` field alone grants nothing.
A mixed remedy that explicitly requests a protected edit and another action,
such as token revocation, stays on the ordinary remediation list and also
creates an operator-owned obligation for that edit.

`LIVEPACKHANDOFF-01`: unlike a generated path, nothing regenerates a
live pack file, so a blocking or non-blocking finding whose fix lies entirely in
a live pack's guarded files, the PR's own pack included, is **operator-owned**,
not resolved by policy. The helper lists it in `operatorOwned` (not in
`resolved` or `remainingBlocking`) with an
`Operator-Live-Edit-Required: live-pack-plan <path>` line in `operatorHandoff`
and no audit credit. A mixed finding remains in `remaining` or
`remainingBlocking` for its other action; exact-head proof of the operator edit
removes its operator obligation but does not grant finding credit by itself.
The hammer remediates everything else and does not merge
while a required entry remains (blocking always; non-blocking under strict
mode): it stops with `blocking-findings-present` or
`non-blocking-findings-present`, which hold and page once per head, and names
each handoff line in its single no-merge status. Remediator or author text
(pushback, `Resolved-By-Policy`, "no human input") never resolves the finding,
and the AMA audit parser ignores a live-pack deferral bullet, so a hammer that
copies one still fails the count and identity gates.
The parser checks the complete audit entry, including lines following its
finding bullet, for a live-pack deferral.

An operator's repair closes the finding only with exact-head evidence the helper
reads itself (`src/live-pack-operator-edit.mjs`, reported as
`resolved[].operatorEdit` and `operatorEditEvidence`): the PR is open and its
live head descends from the reviewed head (`HAM_REVIEWED_SHA`, compare status
`ahead`, complete commit and file lists); each protected path changed in that
range, and every range commit touching it has a GitHub-verified signature
with reason `valid`, is attributed by GitHub to a configured operator as
both author and committer, and lacks `Worker-Class`,
`Worker-Job-Id`, `Worker-Ticket` and `Closed-By` trailers; `live-pack-edit-approved` is present
and its latest label event is a `labeled` by a
`roles.adversarial.operator_logins` login; and the head and labels are
unchanged after the read. The hammer still confirms the change satisfies the
finding before counting it. Any failed, truncated or ambiguous read leaves the
finding operator-owned. The label is approval of an operator's source change,
never a worker write grant. Operator recovery when evidence is unavailable is
unchanged: an exact-head `retrigger-review` once the edit is published.

`roles.adversarial.merge_authority.strict_non_blocking_remediation` is **on by
default**. Because adversarial reviewers almost always emit at least one
non-blocking polish suggestion, this means the common `Comment only` /
`Approved`-with-polish PR is **not eligible for direct AMA close** — it surfaces
`non-blocking-findings-present` (+ `verdict-not-settled-success`) and closes via
one of:

1. **HAM terminal remediation** (preferred) — the hammer worker addresses the
   non-blocking findings on the PR branch. For a settled-success-family verdict
   where the only remaining HAM-waived reasons are
   `non-blocking-findings-present` or `non-blocking-findings-unknown` plus the
   accompanying `verdict-not-settled-success`, or for a zero-finding `Comment
   only` verdict whose sole remaining refusal reason is
   `verdict-not-settled-success`, the closer may waive those reasons on an
   active HAM session only after the predicate verifies current-head HAM authority
   from trusted inputs: HAM worker trailers, reviewed-parent/current-head match,
   non-empty verified diff, allowlisted audit-comment author, matching
   audit-comment body, and doc-currency evidence. HAMVERIFY-01 also accepts an
   entitled `HAM-Validated-Head` audit for the exact live head when the complete
   head-only ancestry is GitHub-verified and bound to trusted fleet App authors
   with GitHub's `web-flow` committer (or GitHub-signed base merges with
   `web-flow` as committer and verified/valid verification, whose second parent
   is reachable from the live base). A missing starting-base proof widens hammer responsibility
   to the last reviewed head. The versioned
   `bin/hammer-head-context.mjs` helper discovers the live PR base and retries
   transient reads at most three times with 500/1000ms backoff and a 15-second
   per-attempt timeout, both load-scaled. The procedure uses the existing load-aware
helper supervisor budget; failed starting-base
   proof widens the audit to the reviewed head, while failed validation or head
   movement releases for another hammer pass. Proven heads retain merge ownership without another review; all
   ordinary structural merge gates still apply. The zero-finding path is
   admitted only after the caller supplies a finite measured terminal-unmerged
   duration that meets the comment-only grace threshold. This active trust is
   intentionally narrower than strict `.ok`: it does not require the finding-count
   trailer to match the current non-blocking set, but `Request changes`, blocking
   findings, stale review heads, and unknown/pending remediation state still
   require strict `.ok` validation or a current-head operator override.
2. **Current-head `operator-approved`** — the operator accepts the standing
   non-blocking findings as-is.

This is deliberate (the operator directive is "remediate non-blocking findings
before close, not just blocking"). The cost is lower *direct*-close throughput
and a hard dependency on the HAM remediation path being healthy. Operators who
want the prior behavior (direct-close on `Comment only` regardless of
non-blocking findings) can set `strict_non_blocking_remediation: false` in
`config.local.yaml`; the gate then reverts to blocking-only.

### Lifecycle settlement

Lifecycle sync settles a live closer lease as `succeeded` when a merged PR's
head matches the lease head or its recorded prior heads; it never cancels HQ
for a merged PR. A foreign-head merged lease remains held for the closer's
post-merge work; the dispatch-record stale-window reaper does not release
leases, so a closer that never finishes may require operator reconciliation.
For a closed PR, lifecycle sync persists a closer-cancel
obligation before marking the PR terminal. The watcher drains at most three
obligations per tick, with one-minute spacing and five attempts per obligation.
HQ cancellation is outside the lifecycle mark. A definitive unknown HQ id or
expired pending launch settles the lease as `pr-closed-externally`; exhausted
HQ retries remain visible in `data/ama-closer-cancels/` and emit an alert.
A pending lease without a launch ID waits for its launch expiry without
spending the HQ failure budget.

### `active-remediation-job` skip

A pending or active same-PR remediation job owns the branch, so AMA defers
before writing its append-only audit attempt, prompt, or dispatch record.
A second check after lease acquisition closes the claim race and restores the
retry count because no closer launched.

### `lease-held` skip

Another watcher tick already dispatched a closer for this `(repo,
prNumber, headSha)`. **Not an error.** The existing lease file at
`data/ama-closer-leases/<repo>-pr-<n>-<head>.json` carries the original
launch request id after `hq dispatch` returns. While the owning watcher is
still inside the `hq dispatch` launch window, the lease can remain
`status: "pending"` with no `lrqId`; this is still live duplicate-dispatch
protection and must not be hand-deleted. Once `lrqId` is present, check
`hq dispatch status <lrqId>` if you want to know the closer's live state.

A closer that moves the head it already owns rekeys the lease to the new
head, records the direct source in `rekeyedFromHeadSha`, and carries the full
ancestry in `supersededHeads`. If the process is interrupted after writing the
destination but before deleting the source, that provenance is the recovery
proof: the old source lease is obsolete even if the destination has since
progressed to another owner or a terminal outcome. A terminal destination is
cleanup-only: the stale source is removed, but the retrying worker is told it
does not hold an active lease. Lease discovery ignores any lease whose
`headSha` appears in another matching lease's superseded-head ancestry, then
chooses the most recently updated remaining non-terminal lease. This prevents
orphaned pre-rekey ancestors from poisoning the watcher after chained rebases
or after the current head has already completed.

### Merge gate lease visibility

HAM's versioned `hammer-publish` phase takes the audit finding bullets from
`HAM_AUDIT_DETAILS_FILE`, decimal remediation counts from
`HAM_AUDIT_REMEDIATED_TOTAL`, `HAM_AUDIT_REMEDIATED_BLOCKING`, and
`HAM_AUDIT_REMEDIATED_NON_BLOCKING`, and a test summary from
`HAM_FAILING_TESTS_FIXED`. Also supply `HAM_DOC_CURRENCY` (`applicable`,
`not applicable`, or `skipped superproject-doc obligation`) and a single-line
`HAM_DOC_CURRENCY_REASON` naming the covered changed files and any updated docs
or skipped superproject obligations. Publication replaces standalone
`Doc-currency:` attestations in the details file with this rendered claim;
finding titles containing `Doc-currency:` are preserved. Supply these before
rendering the helper. Consumers prefer the standalone claim and retain legacy
unclassified `- Doc-currency:` validation bullets and inline audit prose as
fallbacks, excluding finding bullets and lines with
`(blocking)` or `(non-blocking)` finding classification markers. A successful
post or refresh sets `HAM_PUBLISHED_AUDIT_HEAD` to the head that the audit names.
The `hammer-merge` phase requires that marker and an owned, run-scoped `HAM_VERDICT_FILE` produced after audit publish by a successful `ama-check` call. The caller sets `HAM_VERDICT_READY_FILE` to the same path only after that call succeeds and removes the file after merge. The verdict must have
`eligible: true` and a matching current head before reading GitHub's required
check gate or attempting merge. A missing prerequisite appends a
`failed-without-merge` terminal audit. Publish and merge failures release the
base merge lease, including failures after GitHub confirms the merge; the AMA
closer lease is separate and remains available for recovery.

Before acquiring or queuing for the base merge lease, `ham_acquire_merge_lease`
reads live PR head/state/draft/labels. A changed head, closed PR, draft or operator
hold returns `merge-lease-admission-refused` (exit 20) and appends an audit with
phase `hammer-lease-admission` and reason `merge-lease-admission:<reason>`.
Operator holds and drafts use `deferred`; changed heads use `superseded`;
closed PRs use `failed-without-merge`. Transient live gates do not create
NOOWNER-01 stop holds: labels and draft state remain closure-owned gates.
Pre-lease admission produces no merge-action receipt because no held-lease merge
decision or execution occurred; the admission audit is its durable evidence.
Audit-write failure is fatal. A live `MERGED`
state returns `already-merged` (exit 20), without a refusal audit. The closer's
`evaluateHammerStopHold` owns historical terminal stops and their release;
the hammer does not re-read them for lane admission. Thus NOOWNER-01 releases
on changed inputs and REMCONFLICT-01 conflict releases admit same-head
re-dispatch to rebase under the ordinary lease and merge predicates.

Each CLI waiter binds to its acquiring process through optional
`acquisitionPid`, while the resulting holder retains its parent/caller PID.
Every invocation owns a fresh waiter ID. Timeout, runtime failure and handled
SIGINT/SIGTERM/SIGHUP clean up only that ID with bounded mutation-lock retries.
Same-host confirmed absence also prunes abandoned acquisitions with explicit
`acquisitionPid`; legacy IDs can have been adopted by another CLI and retain
their existing parent/deadline rules. Live/reused/unknown and foreign-host
processes retain their requests until the existing deadline. Holder fencing and daemon
priority are unchanged. The clean offline smoke verifies dead-child/live-parent
empty-lane progress; `cli-waiter-lifecycle` tests also cover actual fixture-child
signals, uncatchable exit recovery, unknown ownership and cleanup contention.
After normal deployment, the runtime owner should observe an organic canceled
CLI acquisition disappearing and the following live contender progressing.
Record request/holder identities and service timestamps read-only; an empty lane
alone does not establish recovery. Source publication is separate from this
runtime acceptance. See [RCA evidence](https://github.com/laceyenterprises/adversarial-review/commit/0a8a0611bf88333b67993419be8d92c8820a86bc).

The base-branch merge gate uses `data/merge-leases/<repo>__<base>.json` plus
durable waiter and attempt files. Use
`node bin/merge-lease.mjs status --repo <owner/name> --base <branch>` to inspect
the current holder, FIFO waiters, ages, and per-PR attempt counts. If the holder
PR has already merged/closed, or the holder process is dead/stale, run
`node bin/merge-lease.mjs reconcile --repo <owner/name> --base <branch>`; this
only removes the lease file through the holder identity fence and does not kill
processes or change verdicts. A predicate-refusal release leaves its provisional gate-attempt
charged. Planned yields, base advances, server rebase conflicts, lane-busy,
lease contention and explicit retryable aborts refund the provisional charge
and retain their reason and retryable count. Acquire timeouts also refund;
failed refunds remain visible as `refundFailed:true` and return exit 75.
The hammer supplies the fetched base SHA to `acquire --base-sha`. Counts and
consecutive-refusal parks belong to one PR head at one observed base. A new
head starts fresh; changed bases clear the old budget, park and backoff. Legacy
records without a base start a fresh bound budget on the first supplied base.
No new config key is needed; `AMG_MAX_GATE_ATTEMPTS` retains its existing role.

The hammer marks both post-wait and final base-containment failures retryable.
If the final server merge reports a rebase/mergeability conflict, a bounded
fresh base fetch must prove that the base differs from the pre-click base
before classifying it as a base-advance retry (exit 21). For a server
`not mergeable` refusal, the bounded post-click PR read also checks live
mergeability. At the same open head and base, explicit `UNKNOWN` defers with
`pr-mergeability-unknown` (exit 20) via the existing retryable release. A stable
`CONFLICTING` refusal remains chargeable (exit 1), with recovery through the
existing hammer stop hold and its timed escalation. The expected-head fence
and all merge predicates remain mandatory.
Server update-branch conflicts release retryably before local conflict repair.

At either admission cap, exit 70 still stops the unchanged refusal loop. The
hammer audits the cap and invokes `merge-lease recover-cap` with a refreshed
current PR snapshot: a conflicting, admissible head returns exit 21 to the
existing hammer conflict procedure without acquiring a lease. Other admissible
heads page immediately through the existing durable `observeClosureWait` path
(`merge-lease-cap` class); repeated observations reuse its receipt. The page
names closure recovery as owner and does not require an operator counter reset.
Terminal, moved, held and draft snapshots keep their admission fences. Delivery
failures propagate for retry. The closing status names these recovery actors
instead of an exact reset command. `reset-attempts` remains a fenced diagnostic
for compatibility, not the normal exit from a capped PR.

Attempt records still expire after 30 days. Lease-wait timeouts remain bounded
by the existing hammer lifetime and ownerless-recovery paths. No worker action
against live stores, PRs or pages is needed to validate this contract; use the
synthetic merge-lease, cap-recovery and rendered hammer fixtures.

<a id="cli-output-completion-lac-2094"></a>

#### CLI output completion

`merge-lease status` and its `list` alias emit one complete newline-terminated
JSON document to a pipe or regular file, including every retained attempt.
The fields remain `key`, `holder`, `waiters`, `attempts`, and `inspectedAt`,
with the existing holder/waiter/attempt fields and ages. The CLI sets
`process.exitCode` after command completion and lets Node drain stdout/stderr;
forcing `process.exit()` after `stdout.write()` can discard pending pipe bytes
while reporting success. The finite sibling CLI wrappers use the same lifecycle.
There is no buffer-size workaround, history truncation, or parse-error suppression.

Command results retain exits 0/64/70/75. Unexpected exceptions escaping
`merge-lease` command handling are diagnosed on stderr and mapped to retryable
exit 75 at the CLI boundary, allowing the diagnostic to drain.
Non-Error thrown values are formatted with a string fallback so diagnostics
do not mask the original failure. The `ama-audit` and `ama-check` entrypoints
run CLI logic only on direct invocation; importing them does not set exit status
or emit CLI output.
An asynchronous output failure such as
EPIPE produces a nonzero process failure and stderr diagnostic; consumers must
require both a successful exit and valid JSON. Output completion requires the
consumer to read: a stalled pipe can apply backpressure. Existing caller
subprocess deadlines still bound execution and can interrupt delivery; command
wait budgets and internal subprocess timeouts are unchanged.

The offline [regression evidence and sibling sweep](validation/cli-output-lifecycle.md)
cover large output, a slow reader, a closed reader, and an unread pipe killed by
the caller deadline. This changes no persistent schema/data model, config key,
lease FIFO/ownership, merge authority, lifecycle state/transition, or declared
smoke promise; `state-machines.json` and `post-merge-verify.json` are unchanged.
Source publication is not deployment or runtime acceptance. Keep CLI output completion
nonterminal until a separate accepted recovery proof from the deployed CLI
confirms complete parseable piped output and the command result, without a
service restart or merge-state mutation as part of this source change.

### Merged PR but DAG step did not advance

When AMA or merge-agent merges a PR through `gh pr merge`, the watcher records
owed `hq dag autowalk-on-merge --repo <repo> --pr <n>` work as part of the
merge lifecycle sync. The durable record is
`data/follow-up-jobs/dag-autowalk-on-merge/<repo>-pr-<n>.json`; it is removed
only after the hq command exits successfully. If a merged PR's DAG run remains
stuck, check that file first:

```bash
jq '{status, attempts, lastAttemptAt, lastError}' \
  data/follow-up-jobs/dag-autowalk-on-merge/<repo>-pr-<n>.json
```

`status: "pending"` means the watcher will retry after
`ADVERSARIAL_DAG_AUTOWALK_ON_MERGE_RETRY_MS` (default 5 minutes).
`status: "failed"` means the bounded automatic attempts
(`ADVERSARIAL_DAG_AUTOWALK_ON_MERGE_MAX_ATTEMPTS`, default 5) are exhausted;
repair the recorded root cause (`HQ_BIN`, owner/env, SQLite lock, hq timeout,
or stderr from the subcommand), then re-run the hq command manually or reset the
record for another watcher retry. The command remains self-gated by
`HQ_AUTO_DAG_WALK` and cleanly no-ops for non-DAG PRs.

### AMAFIND-01: automated recovery and safety holds

The watcher routes AMA ineligibility through `src/ama/automated-recovery.mjs`
for both posted reviews and reviewer-timeout exhaustion. The timeout-exhaustion
handoff uses the live candidate's labels for scoped fallback and hard skips,
rather than the earlier discovery snapshot: a newly applied request is eligible
for scope validation, a removed request grants no override, and newly applied
hard-stop labels retain ownership. Ordinary AMA safety gates still apply.
Recovery projects `nextAction(snapshot)`: exact-head review uses the existing
review-state CAS; findings and failed CI select remaining remediation or a final
hammer. Pending checks and unknown evidence retain a bounded observer. An explicit
hold alone returns operator ownership. Automatic safety refusals and exhausted
retries keep a recovery owner, action and anchored deadline; pages do not refuse
otherwise authorized work. Reason text is diagnostic, not a repair allowlist.
Every execution re-enters the ordinary identity, content, attestation, CI,
protection, arming and lease gates. A live closed or merged candidate never
starts recovery.

Launch recovery uses the existing closer liveness predicates and ledger adapter
(the AMACAP-01 accounting seam). Proven terminal or phantom launches release
ownership; live launches and failed ledger reads are never reclaimed.

Recovery state is durable under `data/follow-up-jobs/ama-automated-recovery/`,
keyed by repo, PR and head, and protected by a crash-releasing kernel flock.
The action cap follows `amaRetainLoopCapFor(dispatchJob.remediationPlan.maxRounds)`.
Only confirmed dispatches, triggered re-reviews, and non-cancellation action
errors spend attempts. Live ownership, deferred dispatch and read/proof waits
retain their anchored deadline without consuming attempts. Historical UNKNOWN
counters remain readable; they no longer choose eligibility or an owner.
Recovery reports include the selected action, actor, reason, head and age.
Exhaustion page age uses the first parseable selected or durable actionable
anchor, then the numeric stall timestamp, then the current observation time;
missing or malformed anchors cannot emit `ageMs=NaN`.
Existing alert debounce, delivery retry and refund behavior remain in effect.
Abort and coexistence-timeout errors propagate without charging recovery.

### AMACAP-01 / AMASCALE-01 closer launch capacity and reconciliation

`watcher.ama_closer_max_concurrent_launches` remains the configurable floor
(default 3); existing host overrides continue to raise that floor. AMASCALE-01
scales capacity as `clamp(eligible closer backlog, floor, ceiling)`. The repo-owned
`domains/code-pr.json` merge-authority policy sets
`amaCloserConcurrentLaunchCeiling` (default 32) and `closureLagSloMs` (default
1800000). These are domain policy fields, not new shared config.yaml keys;
no changes to the Python or shell strict schemas are needed. The worker-pool
admission gate remains responsible for memory and load back-pressure.

Only requested, leased, starting and running ledger launches consume capacity,
with terminal ledger evidence required before PID absence releases a slot. Parked/blocked decision launches
retain same-PR exclusivity but consume no fleet slots. Terminal launches release
capacity without releasing safety leases or authorizing retries. The backlog
census counts nonterminal closer candidates observed within six hours of their
latest attempt, including the current candidate. The first capacity deferral
records `deferredAt`; dispatch, terminal PR observations and known active owners
clear both pending markers. See the [census store contract](data-model/ama-closure-lag.md).
Live launches are compared against this
backlog-derived cap; their count does not raise a successfully observed cap.
The process-wide background dispatch queue scales with its eligible entries to
a fixed ceiling of 32 (while preserving a higher configured host floor).
Each queued run retains its own domain policy, which `maybeDispatchAmaCloser`
checks before launching a worker. The first domain processed cannot set the
shared queue's ceiling.

The daemon clean path runs before hammer capacity, including automated recovery.
No eligible inline merge waits behind `ama-closer-launch-in-progress`.

### Remediation completion to closer launch

For an open PR whose next action is a closer, the target is a launch within
10 minutes of the remediation job's `completedAt`. A completion publishes a
durable priority event. The watcher handles it before the regular poll and
listens for new events during the poll, with a 15-second fallback. It refreshes
the PR head and uses the posted-review handler, which applies the existing
review, strict-mode, ownership and launch admission checks. The regular poll
also covers completions whose priority event could not be written.
The atomic completion writer creates the queue directory before publication.
Events for unmanaged repositories or absent PRs are removed without dispatch.
Malformed JSON is moved unchanged to `data/remediation-closer-queue/dead-letter/`
with a warning naming the file; it remains there for manual inspection and does
not retry after restart. Filesystem errors and retryable decisions still defer.

The watcher gives each coexistence step at most 45 seconds before deferring
the caller. Work already in progress retains its attempt fence until it
settles. A launch-status snapshot can supply positive live ownership to
multiple PR decisions. Terminal, missing and unavailable snapshots still
require the ordinary evidence read.

`ama.closer_queue_launch` emits `remediation_complete_to_closer_launch_seconds`
on the first confirmed launch receipt for a PR and completion timestamp. The
closure health ledger retains the sample. It uses the matched ledger launch
timestamp when available and the receipt observation time otherwise. A
completion with no confirmed launch has no sample.

### Merge completion lag

`ama.closure_lag` emits `eligible_at`, `merged_at`, and `lag_ms` once per PR;
`ama.closure_queue_depth` emits the eligible unmerged queue depth and p95 lag.
Observations persist under the runtime root in `data/ama-closure-lag/`. Lifecycle
sync settles hammer merges from live terminal state. The common daemon merge
boundary records every inline success, including closer recovery, before
post-merge receipt verification. Terminal diagnostic entries survive stale
eligibility and backlog observations; reopening requires a newer OPEN
observation at a different known head. Before emitting or retrying an
undelivered per-PR breach, the monitor reads that PR live once, independently of
lifecycle sync's open-row list. Already-paged waits are re-read at most every
15 minutes, at most 10 reads per observation, so a PR that paged and then merged
outside an observed walk still leaves the queue-depth gauge and the p95.
Merged or closed state settles the entry and suppresses its page. Reads occur outside the state lock and cannot overwrite a
concurrently changed wait/head. Unreadable state logs a warning and retains
ordinary paging. A rolling
24-hour p95 includes completed lags and pending eligible waits. Exceeding the configured SLO or any eligible wait over 60 minutes creates
an automated `ama.closure_lag.slo_breach` SEV1 event naming blocking reasons.
Pages are durable and deduplicated; delivery failures retry, and a recovered p95
can start a new breach episode. PR-specific breach records are removed when
their PR is terminal or no longer present in the state, including undelivered
pages; active PR breaches retain their delivery deduplication. State access uses
asynchronous IO and atomic replacement under a nonblocking advisory lock with
a one-second acquisition budget. Observation failures are logged by callers and
dispatch falls back to the configured floor on census failure. Invalid JSON is quarantined and logged at error level before starting a fresh diagnostic ledger. See the
[closure-lag data model](data-model/ama-closure-lag.md) for fields and retention.
Diagnostics grant no merge authority.

The cap reconciles session-ledger launches within the
existing dispatched-record and lease reclaim windows. Terminal launches
immediately stop consuming capacity when the next dispatch scans the records.
CLOSERGATE-01 excludes all pre-receipt `dispatching` intents from global launch
admission and capacity, including fresh pending lease-held attempts. Unreadable,
missing or budget-skipped ledger evidence for receipted launches preserves same-PR
ownership under existing liveness rules and reserves fleet capacity while the
record is inside the bounded pending-launch window. Unreadable retry chains reserve the
same bounded capacity even when the ancestor is terminal. Live ledger
statuses still obey the age escape for workers that die without a terminal write.
Confirmed missing LRQs expire after the existing pending-launch timeout;
launch-only records with no parseable launch timestamp stay held. Before any
ledger query, the dispatch scan checks identity, record age and lease liveness.
Aged-out records release capacity without a probe or rewrite; historical cleanup
belongs to the CLI. Production PostgreSQL capacity scans share a single timeout-bounded read-only
launch snapshot restricted to eligible dispatch IDs and their transitive retries, enabled through the
watcher's retry-status wrapper and forwarded to every per-record read. A failed
snapshot is reused as unreadable evidence, without repeated PostgreSQL queries.
SQLite reads remain in-process.
Injected per-launch readers stop further probes at the one-second budget or
first unreadable result. Cancellation is checked between probes. In-flight `dispatching`
intents are never probed or rewritten, because retries may carry a previous LRQ.
New launch writes clear old `terminalLaunchStatus` and `reconciledAt` annotations.
When HQ exits with only a same-worker provision-slot lock timeout and the
holder PID is live, the closer records `dispatch-deferred-transient`, preserves
the retry budget, and releases the failed attempt's pending lease. The next
watcher poll can retry provisioning after contention clears; the refusal is
logged through `ama_closer.pending_lease_released_after_dispatch_refusal`.
A launch receipt or mixed diagnostic does not qualify for this slot-timeout
classification. Embedded newlines in the holder's `cmd` metadata are accepted;
an additional HQ diagnostic still refuses this classification. Launch receipts
retain ownership for normal reconciliation,
and competing live pending leases remain protected from duplicate dispatch.
The capacity-only `reaped`/`cancelled` statuses do not expand per-PR retry authority.
TERMLEASE-01: a terminal `superseded`, `failed-without-merge` or `deferred`
lease at the current head is reclaimed on the same dispatch pass once its launch
is terminal in the ledger or matching dispatch record, or confirmed absent from
the ledger. This needs no ownerless-recovery delay and does not depend on the
process's success exit. Live launches/retries, unreadable retry chains and
otherwise unproven liveness retain the hold; terminal `succeeded` stays sticky.
The dispatcher revalidates the observed owner under a nonblocking reclaim lock,
removes it and competes through the existing exclusive acquisition CAS, logging
`ama_closer.terminal_lease_reclaimed`. Retry, review, CI and lifetime gates remain.
Supersession is recorded on the dispatch record; its matching rekeyed lease is
released rather than terminalized at the superseding head. A replacement lease
or completed review handoff is preserved. A missing or replacement-owned lease
counts as already retired when finalizing a superseded dispatch; it is left
untouched and does not prevent recording the predecessor's terminal outcome.
The state-machine catalog hashes state projections (writers, guards and enums),
not whole files; logging-only changes need no producer hash refresh.
Inline and settled background
`ama.closure_blocker` events identify a retained terminal lease by launch ID and
outcome (including live or unproven liveness), replacing the provisional
`ama-closer-dispatch-backgrounded` status once the refusal is known.
After deployment, confirm a finished non-merge terminal lease produces the named
reclaim event and a fresh current-head launch on the same pass, while a live
launch still holds and a superseded rekey leaves no terminal lease at the new head.

Launch completion is not merge success. Capacity reconciliation leaves leases
untouched; the current PR decision path separately reconciles its own record and
lease before eligibility, inside the existing operation timeout. A terminal
`succeeded` launch on a confirmed live OPEN same
head settles as `failed-without-merge` after the readable `terminal_at` grace
(60 seconds; missing timestamps settle immediately), unless GitHub reports an
armed `autoMergeRequest`. Both synchronous lease reconciliation and watcher
dispatch read that field and retain ownership only inside the 30-minute
dispatched-lease window; observations never refresh that clock. Expiry emits
`ama_closer.auto_merge_hold_released` once per launch in the dispatch turn and settles as `failed-without-merge`,
allowing bounded CI-repair retries. A no-merge audit bypasses the hold. Audited
no-merge outcomes also release the lease. When the worker status is stale-active
but the ledger says `succeeded`, the watcher keeps raw `succeeded` for the terminal-success classifier rather than
mapping it to the retryable `unverified-terminal-success`. Live PR state,
no-merge audits and merged-signal evidence then decide retry/refund eligibility;
an advanced OPEN head is still a no-merge exit, and unknown merge evidence
retains the existing ownership hold when no live PR/audit proof resolves it.
Dispatch records still persist the mapped observation separately from
`terminalLaunchStatus`. Confirmed merges stay sticky; existing retry, series and
lifetime caps still apply. A delivered wake for a reconciled no-merge LRQ may
re-fire once for that attempt. Running hammers remain duplicates.

After deployment, verify that a retryable no-merge exit launches again on the
same head in the next watcher pass, queue-depth live launches match the ledger,
and no active-launch deferral identifies an already-terminal launch. During a
ledger outage or skipped probe, fresh reservations still appear in queue depth
until the pending-launch window expires. An OPEN PR with auto-merge armed must
retain its lease inside 30 minutes without spending another attempt; after that
bound it must release and allow a retry within caps even with red CI.
Closers can spill to `hammer-claude` through the existing harness fallback (§2a).

Preview the one-time backlog repair, then apply it against the runtime root.
Run both commands as the canonical daemon owner for that root; replace
`<daemon-user>` with the deployed runtime account. Verify the account against the daemon configuration and
ownership of the dispatch directory and its existing JSON files first. Do not
assume the interactive operator or HQ owner is also the dispatch-file owner:
atomic replacement creates a file owned by the calling user and can lock out
the daemon when run as another account.

Use these SDK-only commands only after release, producer and full-grant
readiness; see the
[reader deployment contract](producer-contract-readers.md#dispatch-lookup-activation-and-limits).
Pass the default-off read activation flag explicitly through `env` under
`sudo -H`, and pin `<hq-root>` to the value used by the watcher. Pass every SDK session or bootstrap environment variable used by the watcher (for example, `APP_CONTRACT_ENDPOINT_URL`) through the same `env` prefix.

```bash
sudo -A -H -u <daemon-user> env ADVERSARIAL_DISPATCH_READS_ENABLED=1 node bin/reconcile-ama-closer-dispatches.mjs --root-dir <runtime-root> --hq-root <hq-root> --dry-run
sudo -A -H -u <daemon-user> env ADVERSARIAL_DISPATCH_READS_ENABLED=1 node bin/reconcile-ama-closer-dispatches.mjs --root-dir <runtime-root> --hq-root <hq-root>
```

The CLI rejects retired database-source flags, including `--ledger-target`,
before reconciliation. Both commands print `source: app-sdk`, `dryRun`, and
scanned, terminal, missing, unreadable, changed, and active counts.
Verify the preview counts and recorded `app-contract` / `app-sdk` evidence
before apply; unreadable reads do not authorize rewriting records.
Apply preserves original fields, writes `state: launch-terminal`, the
ledger terminal status, and `reconciledAt`; repeated apply makes no further
changes. The normal dispatch capacity scan reconciles only launches still within
the record/lease liveness window; the CLI also visits historical dispatched records.
No cap default or shared CFG schema changes are included in this single-repo fix.

HAM reconciliation safety: apply refuses a caller whose UID differs from the dispatch-directory owner; dry-run is available to other accounts. Missing rows use the latest observation age and are never terminalized when every ledger probe is missing or a scan is unreadable. Each applied rewrite emits `ama_closer.launch_capacity_reconciled` with backend/source metadata only. The shared production snapshot uses the ledger adapter timeout; fallback per-launch SDK probes admit queries for at most one second. Unprobed, missing and unreadable receipted records preserve PR ownership and reserve fleet capacity inside the bounded pending-launch window; pre-receipt intents never reserve fleet capacity; after that window, existing liveness rules may still retain same-PR ownership without fleet capacity. Concurrent observation changes prevent a stale rewrite, and current terminal evidence is preserved.

HAM closure diagnostics hardening: explicit ineligibility or a new head resets the eligible wait and removes stale PR pages; reopened candidates start fresh. Unchanged observations skip durable writes, redundant recovery observations are omitted, and recovery reuses the first daemon result unless deferred. SEV1 payloads keep the five longest pending and completed waits with omitted counts; page text is capped at 3500 characters. Process startup warns when the configured max acts as a floor below the adaptive ceiling.

### HAMINTENT-02 final-review recovery contracts

Reversal authority follows the parsed blocking verdict, including COMMENTED or
DISMISSED REST reviews with an unchanged blocking body. The cited review must
remain the latest authoritative review in the HAM parent ancestry; a later
withdrawal revokes it. Reviews are read once per evaluation. An unreadable or
capped citation refuses only its waiver; transient reads defer the entire check.

The dispute CLI refuses an owner mismatch with exit 78 before SQLite opens.
Non-HAM posted comment provenance exits 79 after refunding its reservation.
The prompt preserves
evidence and records no-merge handoff to the canonical owner for these refusals.
It does not automatically switch accounts or tokens. Since HAMFINAL-01 a
dispute requests no re-review and never pages; exit 0 means the finding is
recorded `withdrawn-by-hammer` and the hammer's adjudication is final.

### Dispute recovery and owner routing

Hammer workers can run under a different UID than the canonical daemon. The
prompt resolves the database owner and runs the dispute CLI through the existing
`sudo -A -H -u <owner>` boundary, passing only the entitled HAM GitHub credential.
The evidence file must be readable by that owner. An unavailable owner wrapper
fails closed before database writes; do not change database ownership.

Dispute and reversal accept authoritative CHANGES_REQUESTED, COMMENTED,
DISMISSED and APPROVED reviews whose body parses as request-changes. An operator
withdrawal must publish a newer authoritative review with the finding removed:
dismissal alone does not withdraw the blocking body. The latest authoritative
review in ancestry supersedes prior findings for both paths.

Requests interrupted by the CLI alarm are reclaimable after five minutes.
Pending/in-flight review CAS results retain the freshly posted evidence.
Exhaustion enqueue claims are retried after crashes with deterministic alert
IDs; terminal outbox entries also prevent duplicate pages.

### HELDHEAD-01: unproven comment-only final-round pushes

A terminal final round whose replay proof failed records the withheld head.
When that head is still current and has no live review or closer owner, watcher
admission queues one exact-head review and audits its intent on the terminal job.
A file intent is not proof of a committed SQLite reset: admission reuses its
original `requestedAt` until the row confirms that request on the withheld head
or an exact-head reviewer. Request exceptions and commit rollbacks remain
retryable; missing terminal files or an absent archive defer the lookup. Once
armed, recovery cannot reset again. Legacy posted or pending exact-head reviews
are preserved. Only failures terminal under normal retry policy page, with a
dedicated `withheld-head-review-failed` reason and alert-delivery debounce; no
job-file `alertedAt` is committed before delivery. Shared writer/archive locking
and fresh reads protect job updates; recovery errors are isolated per subject.
The fresh verdict feeds normal AMA/hammer closure. A moved head stays held for
that recovery, and a failed bounded review pages once through operator-blocked.
A withheld-proof final round whose partial or blocked reply reports only pending
CI stops with `finalRoundOutcome.reason: 'no-proven-push'` and `ciState: null`.
The original reply retains its pending-CI evidence. Look in `stopped/` for
`max-rounds-reached` at the round cap or `no-progress` below it; the public comment
reports that stop reason. This path emits no immediate watcher wake, so HELDHEAD-01
discovers the withheld head on the next ordinary poll, up to one poll interval
later. Comment-only re-review suppression and withheld-head recovery candidacy
remain recorded. The independently proven-head pending-CI completion and wake
remain unchanged.

HAM finding authority is scoped per reviewer family on the same reviewed head. An authoritative review from any family on a newer descendant head supersedes older-head citations. Finding disputes use the same freshness rule; the hammer's withdrawal is final and requests no re-review. The hammer prompt includes the effective strict non-blocking policy; ama-check and the in-lease gate resolve module config and code-pr domain policy with the same precedence as daemon closure.

Watcher tenure review routing requires effective `worker_pool.tenure.enabled: true`
through the existing module/top-level/local/env config cascade; absent defaults
to false. `AGENT_OS_WORKER_POOL_TENURE_ENABLED` is the corresponding env projection.
Disabled routing performs no tenure lookup or tenure-specific queue write.
When enabled, for a PR whose stable build launch exposes `tenureId`, remediation that changes
the reviewed head requires an independent exact-head review outside the author's
harness family. `HAM-Validated-Head` and `HAM-Terminal-Remediation-Head` do not
waive this requirement. The watcher also applies it before a completion receipt
arrives, so every changed head of a tenured PR remains reviewable. An unavailable
build or stage launch read skips only tenure-specific queueing in that poll:
ordinary review dispatch, re-review handling and closure evaluation continue.
The watcher warns per PR/head with the read reason using a process-local
4096-entry LRU cache; evicted keys may warn again.
The unknown result is retained in suppression, so it cannot certify a closer
exemption as if tenure were absent. An available build launch without `tenureId` uses the
existing untenured behavior.
When an exact-head completion identifies another stage of the same tenure,
the reviewer also excludes that stage's harness family using the existing
reviews-next-round family predicate. A completion without a launch ID, or a
successful stage lookup with no matching indexed launch, retains opener-based
review routing without adding a stage family. A later poll can bind the stage
once its launch is visible. Live publisher custody remains a scheduling
wait until the writer releases it; it never certifies the tenured head.

Tenured remediator dispatches use the native HQ lane because the app translator
does not forward the PR alias. Both remediator and closer native commands carry
`--pr`; agent-os owns binding and stage eligibility. No worker class or credential
principal changes. Closer inputs carry `HAM_TENURE_REVIEW_REQUIRED=1`, and
`ama-check --tenure-review` is a refusal-only input for changed heads. The
in-lease check repeats the same requirement after any CI repair or rebase.
These inputs never authorize a merge. `strict_mode`, required checks, leases,
and the existing review-cycle cap still apply. If the cycle cap pauses the
independent review, the PR remains unmergeable through the HAM exemption.

The durable review request's `rereview_reason` contains
`tenure-independent-review: <previous-reviewed-sha>..<new-sha>`. Both full and
slim review prompts include that range. A later head cannot consume its range,
and a completed exact-head review is not reset by a stale closure request.
An already armed request at the same head and range retains its pending,
pending-upstream or CI-blocked admission state without a writer transaction.
Suppression reuses the poll's tenure result, including absence; an independent
suppression lookup failure retains live-writer custody, otherwise leaving the
head unsuppressed instead of rejecting the resolver or certifying an untenured
exemption. Range-prompt read errors
warn and omit that optional context without aborting reviewer startup; the
exact review head and family admission remain enforced.


### Orphan watchdog evidence boundaries

OWNERPROOF-01 does not classify refusal reasons or require closer-authored
ancestry. Current-head authoritative review evidence chooses review versus HAM
repair after the elapsed bound. Unreadable queue files are scoped by PR filename
prefix; repository matching is case-insensitive. Ledger probes use the record's
HQ root and cache immutable terminal results (up to 1,000 entries). Missing or
unreadable ledger rows remain uncertain, without proving a live owner or
refunding an attempt. Review-request errors consume the same bounded attempt as
HAM errors. Only a proven owner clears the PR-wide idle clock.

### LEASEPARK-01: certified-head contention queue

Lease acquisition timeouts and pending-required-check deferrals are written as
`deferred` AMA audit attempts, keyed by the full certified head. The closer
resumes a validated HAM head through the existing daemon merge predicate rather
than launching remediation again only while verdict misses are limited to pending
CI. Structural policy holds and operator-required refusals remain authoritative;
red CI or conflicts route back to hammer remediation. A pending-check timeout
is deferred only when pending CI is the sole live gate miss; conflicts, strict
BEHIND, closed PRs and labels retain a failed-without-merge audit.
During the remote-check wait, the hammer defers primary-change and CI-cost
evaluation until checks are green, then fetches real exact-head evidence before
allowing merge. This applies in both advisory and blocking CI-cost modes;
pending checks never supply synthetic cost approval. The other live gates
remain active throughout the wait. Required checks, primary-change, exact-head,
protective predecessors, branch protection and the autonomous execution switch
remain mandatory, including the live read inside the lease. Moving the head
invalidates the certification and removes the old audit from the active queue.
The park must have a matching existing dispatch record and an audit timestamp
at least as recent as that launch's `dispatchedAt`; stale or unanchored parks
retain the operator hold for terminal dispatches; an active repair hammer follows the normal retain path. Certified
merge resumes also require a readable retry ledger for the reviewed-head series
and a recorded launch ID; a missing launch ID retains the operator hold.
Missing, corrupt or mismatched ledgers return
`hammer-deferral-ledger-unavailable` with `needsOperator: true` before any merge
attempt, so the bounded queue cannot silently turn into indefinite retries.

Each observed deferred launch refunds the series and matching target failure
counters exactly once, deduped against ordinary retry refunds. Lifetime refunds
are limited to twelve across the entire PR by `lifetimeDeferralRefundCount`,
which survives fresh reviews; legacy ledgers without proven refund usage get no
new lifetime refunds until operator reconciliation. The separate series launch
history expires at twelve deferrals or six hours, with exponential backoff
starting at two minutes and capped at thirty minutes. Within the lifetime refund
budget, contention does not trigger retry-cap paging; after it is spent, the
normal lifetime ceiling remains enforced. An expired queue
returns `hammer-deferral-budget-exhausted` for operator handling.

The lease CLI maintains FIFO waiters and respects the caller's explicit `--wait`
window, including with `--wait-for-holder-deadline`; it never extends the worker's
command budget. Zero-wait callers return immediately. Hammer releases its lease
before sleeping on remote CI and refunds that provisional acquisition. A
predicate refusal while holding the reacquired lease remains chargeable;
lease-free CI failures retain the existing hammer recovery budgets. Pending-only
terminal deferrals refund a held acquisition. Each successful acquire clears
previous retryable-abort state. Pre-acquire and park-state GitHub reads retry
transient failures three times using the full stderr; exhausted transient
post-CI reads record a deferred lease-timeout audit. Permanent failures stay fatal.
Certified parks with pending CI skip daemon merge until the metadata checks settle.
Queue bounds and backoff use `evaluateHammerDeferralQueue`; missing or invalid
start timestamps expire the queue. Park audits are read only on certified HAM
routes; an unreadable audit explicitly requires operator recovery.
Before lease acquisition, verify-head waits at most 300 seconds for the published
`HAM_PUSHED_HEAD` to replace `HAM_PUSHED_FROM_HEAD`. If the initial read still
shows the pre-publication head, the first retry follows a two-second delay;
later retries use fifteen-second intervals, clamped to the remaining deadline.
Each visibility probe is bounded to 30 seconds or the remaining deadline,
whichever is shorter. Transport
errors and probe alarms retry within that same deadline; permanent errors and
malformed or missing head data remain fatal. Visibility probes read PR metadata
without check runs or commit statuses; the subsequent lease check reads the full
rollup on the visible head. Only successful reads with a full head SHA replace
the cached PR JSON. Exhaustion reports `published-head-timeout`
with the elapsed head/check wait times; a different live head leaves the wait
and follows the existing race path.
Publication and verify-head export `HAM_HEAD_WAITED_SECONDS` and
`HAM_REQUIRED_CHECKS_WAITED_SECONDS` so subsequent child processes inherit the
current wait totals for audit reporting. Phases that update them must run in
the persistent shell; child-process changes do not propagate back to a parent.
After reacquisition LEASEFAIR-01 re-runs the fail-closed base revalidation from
verify-head against the fetched live base before the final fresh exact-head
gate. HAMRESUMEOWED-01 retains CLEAN and known non-strict MERGEABLE BEHIND
heads with their exact-head CI, even across overlapping-file base advances.
Only a GitHub conflict or BEHIND blocked by strict/unknown protection requires
rebase and new exact-head CI. A lagging strict BEHIND can settle without a
rewrite once current-base containment is proved.

IDENTBASE-01 merge-agent rebases with a worker author remain reviewable. Do not
assume a per-head review ceiling bounds repeated new rebase heads: the combined
lifetime accounting still needs an offline cycle regression.
Local-first trailer suppression still lacks authenticated linked identity;
source-aware stale-head resume verification remains a follow-up.
## Detached closer cancellation ownership

For newly rendered closers, the closer writes data only (the audit details
file, `terminal-remediation.json` and `<run-dir>/close-plan.json`) and runs the
shipped close command in the foreground:
`/bin/bash <deployed-root>/bin/hammer-close.sh <run-dir>/close-plan.json`.
That launcher sources `inputs.sh`, resolves the launch environment, then runs
the shipped `bin/hammer-close-controller.sh` through
`hammer-controller.mjs run`; it never reads a terminal or stdin
(HAMCONTROLLERSCRIPT-01). Keep the inherited HQ launch/spawn markers. Direct
execution of a dispatched shell refuses lease acquisition. The legacy final-pass
merge-agent prompt runs the shipped `bin/merge-agent-close-controller.sh` under
the same wrapper with its validation commands as a data file, and keeps the
named acquisition receipt.

The hammer's generated `inputs.sh` sources `bin/hammer-node-runtime.sh`, which
exports the absolute Node executable from `HAM_NODE_BIN`, `AGENT_OS_NODE_BIN`,
or PATH, in that order. An omitted or empty pin uses that fallback; an invalid
explicit pin refuses startup. When a close plan omits `validationFiles`,
revalidation reads NUL-delimited git paths so whitespace and Unicode filenames
reach the validator intact. The merge-agent runs its CI-cost check as a separate
command before merge; refusal exits immediately through lease cleanup.

The controller registers before execution and watches its exact HQ launch through
the existing read adapter and producer vocabulary. Validation runs in that shell's
group. Terminal, parked or mismatched ownership stops the round at once; failed
reads stop it only after two minutes without a permitted read, widened under load
to the poll plus two read timeouts (HAMCTLPOLL-01). HAMVALTIMEOUTFLAKE-01 requires
the latest completed read to be unreadable as well as the grace window to have
expired before recording `launch-unreadable`. A scheduling stall with successful launch reads cannot preempt a
validator timeout, which records `validation-stopped` and writes no audit.
Lease acquisition and the merge click run `assert-launch`, which proceeds only on
a fresh permitted read. A stale-read gate has a bounded three-read budget sized
from the current load-aware timeout (60-second floor), and an admitted read may
finish after its deadline. The unreadable grace waits for that gate budget;
terminal evidence, signals and the absolute controller ceiling still stop at once.
FD-4 requests and replies carry a per-caller UUID so late replies cannot authorize
another step; the controller advertises the gate socket timeout before reading.
The registration's `launchReadFailures`,
`launchReadFirstFailureAt` and `launchReadLastError` separate a transient read
from a cancellation; retries cannot keep an old controller alive. TERM has two seconds before KILL,
then one second to confirm drain. A current witnessed PID/birth identity is
required for a group signal after leader exit. Unknown process inspection refuses
startup or retains `cleanup-unconfirmed` with status 125; it cannot establish
absence or release a matching lease. An empty/malformed census fails closed.

DOG-09 replaces the controller's earlier ledger-target selection.
Startup, poll and fresh-read gates use the SDK own-LRQ HCP route with provisioned
worker credentials. `HAM_HQ_ROOT`, canonical/standby DSNs and disposable test
ledger settings do not select live launch truth. There is no database fallback,
including during rollback. `launchReadSource` records `app-sdk` on successful
reads and null when unavailable, without credentials or paths. Generic non-launch
ledger readers retain their separate backend-resolution rules.

Dispatch reads require exactly `ADVERSARIAL_DISPATCH_READS_ENABLED=1`. The tracked
watcher and follow-up service templates supply it for the controller's mandatory
own-launch HCP read, which uses its provisioned worker token and needs no app
grants. App grants remain a separate operator step for app-scoped lookups.
The verified merged SDK release, producer endpoint deployment and submodule
`npm ci` prerequisites are described in the reader contract. Rollback removes
the flag from both templates and redeploys, pausing launch observations safely
and retaining ownership holds. SDK 0.8.0 empty lookups and missing snapshot rows
are unavailable (`dispatch absence scope unproven`) and cannot settle intents
or reclaim terminal leases. The pinned merged release is recorded in
`vendor/README.md`; absence needs a coordinated producer completeness contract.
A caller abort stops waiting; SDK 0.8.0 still owns
outstanding HTTP work until its own transport completes.

During cancellation the shell defers its trap release. Only after confirmed
group drain may fallback cleanup release the exact acquisition receipt's local
host/PID/PR/head/lease-ID/acquisition-time match under the existing mutation lock.
A successor holder is left intact. Normal release during CI waits is unchanged.
Inspect the private `controller-<uuid>.json` registration for drain evidence;
a canceled LRQ or absent worker lease alone is insufficient. Receipt states and
fields are in [controller data](data-model/hammer-controllers.md).

Old rendered scripts need normal retirement; this change does not reach into
already-running controllers. Controller SIGKILL, host loss and intentional group
escape remain canonical HQ teardown responsibilities. A separate scoped Agent OS
follow-up is recorded in [the recurrence RCA](validation/lac-2093.md). Source
fixtures, normal PR review and deployment precede read-only runtime-owner
observation of organic cancellation and queue progress. Do not turn that
observation into a forced production probe or manual lease/queue edit.

## CIUNKNOWN-01: cancelled checks and no-CI bootstrap

When the current open head's only non-green external checks are cancelled, the
watcher verifies the workflow run's head and requests `rerun-failed-jobs`. Durable
reservations under the explicit watcher `rootDir` at `data/ci-recovery/` cap
each check/head at one request and deduplicate checks belonging to the same
workflow. The original cancelled attempt
is treated as pending; a later cancelled attempt raises one operator decision.
Legacy `dispatch/ci-recovery/` reservations migrate lazily when their identity is
accessed, preserving budget evidence. An existing destination reservation wins;
the matching legacy file is removed after successful migration. New reservations
stay in the gitignored `data/` tree to keep the checkout clean for deployment.
Failed POSTs and failed alert delivery release their action reservation for a
later tick, after fresh workflow reads. GitHub reads use bounded retries; the
POST itself is not retried in-call. Paging uses the shared operator-decision
alert path and its durable delivery bus. See
[CI recovery reservations](data-model/ci-recovery-reservations.md) for identity,
state, retention and ambiguous-crash handling. Recovery errors log and preserve
the existing CI classification instead of aborting the candidate or daemon.
The daemon performs no recovery POST or bootstrap paging with autonomous merge
execution disabled.
Failures and pending/missing checks never enter this recovery path.

An empty rollup still means unknown. No-CI bootstrap additionally queries the
repository's workflow inventory, base branch, classic protection when applicable,
and effective ruleset rules. Unreadable APIs, configured required contexts, or a
pending adversarial status cannot authorize bootstrap. Green managed pre-push
evidence must match the repository and full head SHA and carry a valid Ed25519
runner signature verified with the deploy-owned public key in every hosting mode.
Exact-head commit statuses and check suites must also be empty. Budget-deferred evidence is
never green for bootstrap. Without evidence, the watcher pages once with
`repo has no CI`.

A settled zero-finding review stays on the merge path only for a current,
MERGEABLE head waiting on empty/no-CI evidence or cancelled-check recovery.
Conflicts, real CI failures and stale heads still fall through to capped HAM
repair, including the HMR-01 terminal-grace route. Only an explicit `ciMergePathPending: true` from the daemon
authorizes this wait; an empty candidate snapshot alone cannot bypass the
bounded closer/daemon disagreement fallback. Fresh daemon failure evidence
wins over the older candidate snapshot. The daemon and merge-agent bootstrap paths
preserve current-head review or HAM certification, safety-core, protection,
lease, and autonomous execution gates. Each merge attempt refreshes the proof;
`bin/ci-bootstrap.mjs --repo OWNER/REPO --pr NUMBER --head SHA` provides the
merge-agent's immediate pre-merge verification. Audits flag
`ciMode: no-ci-bootstrap`.

Repository stand-up should provision a minimal CI workflow (agent-os
STANDUPCI-01). This repository only handles the existing zero-CI gap; provisioning
is follow-up work in agent-os.

HAM hardening: stale CI action reservations resume after 60 seconds using fresh workflow evidence and exclusive recovery claims. Bootstrap requires signed Ed25519 evidence in every hosting mode and empty exact-head commit-status/check-suite APIs. Empty rollups with configured workflows fall through to bounded HAM escalation. Candidate side effects require explicit clean-review and execution-switch authority; timeout handoffs cannot supply that authority. The bootstrap verifier retries GitHub reads; exit 75 permits bounded retry and exit 65 means missing evidence.

### STANDUPGATE-02: audited closure when no CI is configured

The strictly zero-finding, settled-success daemon route can close an empty
check rollup only for repositories explicitly declared by the operator in
`roles.adversarial.merge_authority.no_ci_repositories` (a list of exact
`owner/repo` names, case-insensitive; default `[]`). This declaration covers
external CI that cannot be ruled out by a GitHub configuration lookup. Until the
parent Agent OS Python schema and shell loader register the key, **only the
watcher environment override is safe**:
`AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_NO_CI_REPOSITORIES`. Do not add
`no_ci_repositories` to shared `config.yaml` yet; strict non-Node readers reject
it. Parent loader parity must ship with the submodule bump before YAML enablement.

Live GitHub reads must corroborate the declaration: neither the base nor the
reviewed head contains Actions workflows or known external-CI configs
(CircleCI, Buildkite, Jenkins, Travis, Azure Pipelines, GitLab CI, Vercel,
Netlify, Bitbucket Pipelines, Drone, AppVeyor, Cloud Build, Woodpecker,
Semaphore, or Codemagic), the reviewed head has no check runs, concluded suites or commit
statuses (complete empty queued suites created by installed Apps are ignored), and the target branch has neither required-check rules nor required
workflows. Config detection includes nested paths and is best-effort; the
operator declaration remains necessary. Classic branch protection is checked
along with every page of effective ruleset rules. Configured required contexts
also refuse the exception.

A live no-CI proof substitutes the CI predicate **and waives the required
adversarial-gate branch-protection predicate for that repository's daemon call
only**. Keep `roles.adversarial.merge_authority.branch_protection.required: true`:
other repositories, configured-CI heads, and every call without proof retain
`branch-protection-missing-gate`. Listing a repository alone never waives the
gate. This is an explicit per-repository operator exception to required gate
protection, necessary because required status checks themselves rule out no CI.
GitHub's other branch rules continue to apply to the actual merge.

The daemon evaluates the real rollup and cheap eligibility gates first. It
probes only an opted-in, strictly clean settled-success empty-rollup head whose
only misses are `ci-not-green` and, optionally, `branch-protection-missing-gate`.
Conflicts, closed PRs, holds, stale heads, and unreadable gates retain their
original eligibility reasons and hammer routing without probe calls. Permanent
head refusal follows ordinary eligibility, but short-circuits a would-be probe.

Permission failures (including protection-read 403/404), unsupported CLI flags,
malformed responses, and truncated trees log a refusal and preserve the original
eligibility outcome. Only transient transport, timeout, 5xx, and rate-limit
errors defer before the lease or retry under it; bounded exhaustion records
`gate-read-failed`, `permanent: false`. After reading the base SHA, independent
reads run concurrently and all settle before returning. Production probe calls
use 1-second subprocess timeouts without inner transient retries; the daemon
owns the retry budget, within the enclosing coexistence operation's abort signal.

Under the lease, already-merged and moved/missing-head checks precede any probe.
Fresh real CI is evaluated first on each attempt. If a previously admitted
no-CI proof is revoked or CI appears, a failing gate records `gate-not-eligible`,
`permanent: false`, without a manual-close requirement. Later ticks may retry
the same head; genuinely green real CI can pass without a no-CI substitution.

`ciConfiguration` records `reason: "no CI configured"`, repository, base, head,
base head, and check timestamp in top-level daemon audit metadata (pre-lease
proof) and on the successful `daemon-merged` attempt (latest in-lease proof).
The evidence corroborates an explicit operator declaration, rather than
inferring absence of external CI from an empty rollup. Identity, attestation,
primary-change, mergeability, matching-head, hold, lease, and kill-switch gates
still apply. Successful daemon closure short-circuits hammer dispatch and
operator escalation. The shared check classifier still rejects empty or pending
rollups everywhere else.

RCA: searchlight#2 had an empty rollup, so the daemon's shared eligibility
predicate returned `ci-not-green`. The watcher log records a fallback Hammer
dispatch. The terminal-remediation
mandate requires a non-empty provenance commit (`dispatch-closer.mjs`,
`composeCloserPrompt`), and zero findings authorized no remediation diff.
This configuration exception removes that circular dependency without inventing
findings or weakening the hammer's remediation contract.

STANDUPGATE-02 probes use 15-second subprocess timeouts without inner retries, bounded by the daemon operation and recovery caps. `gh api --paginate --slurp` requires [GitHub CLI 2.51.0](https://github.com/cli/cli/compare/e83e04930641e062249dc4aba2cba5b2d35d1278...v2.51.0) or newer; older versions refuse the proof and log the unsupported flag. Top-level `ciConfigurationAdmission` records pre-lease admission; `attempts[].ciConfiguration` records the proof actually used by a successful merge. Newly concluded red CI follows normal permanent gate refusal; only empty or pending rollups permit retry after proof revocation.

HAMCIWAKE-01: `closer-commit-trailer` review-spawn suppression also supports
CI-green resume. A bounded ancestry walk must prove that every commit since the
reviewed head is a closer commit before the watcher reads that head's verdict
and findings; CI and mergeability still refer to the exact live head. A pending-only
hammer exit durably records `resumeOwed` and `resumeHead`
and logs `hammer-ci-pending-resume-owed`. HAMRESUMEOWED-01 gives these fields a
runtime consumer: `src/ama/hammer-resume.mjs`, called by the watcher closure
path. Outstanding receipts bypass posted-review no-progress backoff and receive
scheduler priority on every poll, without waiting for an unrelated wake. The
same-head receipt suppresses automatic stale-review refresh. Green exact-head
checks select the existing hammer verify-and-merge lane under normal leases,
retry/lifetime limits, remediation validation and all merge gates. The receipt
grants routing intent only. Red checks close the debt and enter normal repair;
a moved head explicitly closes the stale debt and enters normal head-change
handling. Confirmed dispatch closes the receipt once; refused or uncertain
dispatch retains it for bounded recovery. Existing retry/lifetime exhaustion
settles the debt as `resume-budget-exhausted` for ordinary capped recovery.
Settlements append head-bound
`hammer-resume` audit attempts linked by `resumeAttempt` with an idempotent
delivery key. The watcher still independently proves ancestry and reads live CI. Pending-only
CI returns an ordinary recovery wait without a hammer retry or recovery charge;
red CI still enters the capped hammer repair lane. A pending deferral marks the
lease retryable before release even if the audit append fails (hard-block exit 20
reports that write failure). The CI-green wake resumes the normal leased
verify-and-merge lane without minting a review. Each new closer head has its own
dispatch budget; the lifetime ceiling bounds repeated closer pushes across heads. The
OWNERPROOF-01 watchdog uses live ownership and elapsed time independently of
refusal reasons or closer ancestry. After the bound, absent current-head review
evidence requests review; present evidence requests HAM repair.
Local Git provenance retains its trailer fallback because it has no GitHub-linked
identity. Remote commit probes require linked closer identity. Source-aware
stale-head verification remains a follow-up. The downstream Hammer repeats
the live merge gates.

HAMUNKNOWN-02: the hammer merge procedure samples an open, exact-head
`UNKNOWN` mergeability up to three times with bounded backoff, retaining the
shared required-check polling cadence (about 60 seconds by default). This
applies both while waiting for CI and at the final pre-merge refresh. Each
sample re-evaluates the full GitHub gate; a moved head, closed PR, conflict,
red check or pending check never authorizes merge. Persistent UNKNOWN records
`deferred / pr-mergeability-unknown`, marks the merge lease retryable before
releasing it, and exits without a terminal `failed-without-merge` decision.
While required CI is pending, exhausting the mergeability sampling budget
continues polling until CI settles or `HAM_REMOTE_CI_WAIT_SECONDS` expires
(900 seconds by default); UNKNOWN defers at that deadline or once CI succeeds.
Red CI ends sampling immediately and retains its ordinary failure outcome.
Moved heads and closed PRs cannot use the retryable UNKNOWN deferral.
When UNKNOWN persists through a pending-CI deadline, the audit retains
`pr-mergeability-unknown` for queue routing and records
`remoteCiStatus: mergeability-unknown-ci-timeout` plus the last check conclusion
in `githubGate`; green CI uses `remoteCiStatus: mergeability-unknown`.
Certified HAM heads resume through the existing bounded deferral queue,
including its backoff, expiry and lifetime refund bound. Live UNKNOWN alone or
with pending CI remains a wait in that queue, without a merge or immediate
operator escalation. Red CI or conflicts still select bounded repair,
including red CI alongside UNKNOWN; a new closer dispatch waits for mergeability
to settle. Independent eligibility holds still apply.
Fresh exact-head
eligibility and merge gates remain mandatory before daemon merge or a repair
dispatch.

## LEASEFAIR-01: fair merge lease service

For an automatic exhausted-head or repair-epoch verdict, or the watcher's
exact-head stale refresh backed by a previous delivered review, the watcher
commits the reviewer claim under the same `(repo, base)` mutation lock as
native merge lease acquisition.
`native-merge-custody` means the exact PR and head already have a retained holder.
An unlocked local custody precheck runs before queueing, GitHub dedup preflight
and memory reservation, and repeats before queued preparation and execution.
Custody deferrals record a suppressed review lane and do not retain capacity
wake priority. The locked claim remains authoritative if custody changes after
the precheck. Holder liveness is probed outside the mutation lock; the locked
read uses that observation only for an unchanged lease, otherwise a matching
replacement retains custody until another poll.
`merge-lease-mutation-busy`, `merge-lease-base-unavailable` or
`merge-lease-state-unavailable` defers the claim to another poll. The last reason
logs repository rename recovery or an unreadable/invalid lease, without treating
the state as an absent holder. Missing subject base metadata uses the configured
default base branch, then `main`. The request remains pending with its existing budget. Confirmed
dead local holders and expired remote holders do not defer review. Uncertain
local process identity retains custody, including after deadline. A review that
claims first remains visible to the native under-lease owner check from the
moment its SQLite claim commits. Existing final pre-execution checks still run.

When an epoch's exact-head publisher is the final fix-all job, the watcher
waits for that job to settle. A completed exact-head handoff keeps the source
review in ordinary closure and lets the watcher restore a queued automatic
epoch or exhausted-head request to the last delivered source verdict.
An authenticated exact-head Hammer audit can also return a queued automatic
verdict to closure. The repair reservation, current reviewer claim and new
operator review request retain their own custody.

For a rescue that should go straight to closure, retain custody through the
native owned publication path or an exact-head merge lease while the authorized
closeout runs. The branch-push completion flag is audit evidence. A checkout
push outside those paths can become visible before the queue owns the new head.
After a lease release, an unreviewed successor without a proven publication
handoff remains reviewable. After deployment, observe both lease orderings and
an organic final handoff or native owned publication. See the
[Automatic repair custody recurrence report](https://github.com/laceyenterprises/adversarial-review/commit/24bfd2504afa3775ee8c461878b69b54c9b4c82b).

After ordinary deployment, check a natural exact-head closeout for a retained
automatic request while the lease is held and an authorized closeout with the
required source, findings, review and CI evidence. If the owner releases an open
PR, check that the same request is eligible on a subsequent watcher tick.

Daemon and closer acquisitions use one FIFO arrival queue per repo/base.
The legacy `priority: daemon` field identifies a role without a scheduling boost.
A live refresh retains its arrival; a confirmed dead same-host watcher loses its
reservation before selection. Queue selection, holder creation and served-waiter
removal share one lock. The current holder always finishes under its fence.

A non-terminal closer no-merge release remembers the PR's original arrival
across heads. A fresh invocation restores that order only before the release's
`nextEligibleAt` plus one configured watcher poll interval (unscaled), stored as
`queueArrivalExpiresAt`; older records derive that deadline from `nextEligibleAt`.
An absent closer returning later joins at the tail. A live registered invocation
keeps its FIFO order until its own deadline. Daemon releases preserve same-head
closer memory and its fixed expiry, just as memory on other heads is preserved.
Restoration retains the existing release backoff; ready waiters proceed while
it is delayed. Daemon no-merge releases continue to re-enter behind all existing arrivals with PR/head backoff. The delay
doubles from one second to the existing watcher poll interval, load-scaled once.
Consecutive chargeable failures through the existing
attempt cap parks the head with `repeated-no-merge-release`. Only chargeable
failures count; `release --yield` (the hammer's first CI-wait release) and
retryable aborts reset the consecutive count without clearing an existing park.
Yields and retryable aborts refund the provisional gate charge atomically with
release accounting. Non-permanent daemon failures use the yield outcome. Grants alone
do not prove gate success and preserve failure evidence. Repeated-failure parks
use the same audit, closing-status comment and page path as gate-attempt parks. Inspect
`status`/`list` for arrival time, role, position and retry evidence. `ageSeconds`
measures FIFO age; `registeredAt` and `invocationAgeSeconds` distinguish a restored
invocation from its older arrival. Inspect history for `requeue`/`park` with the release reason. Recovery uses a new head/base, hammer conflict repair, or durable closure
paging; the existing diagnostic reset command remains optional.
Only daemon reservations requeue; CLI invocations return with fresh IDs and
restore their remembered arrival without retaining an exited process's waiter.
Restored waiters measure invocation expiry from registration. Parking and
merged/terminal releases clear remembered arrivals across heads.
Merged/terminal releases do not requeue. No new config or deployment migration
is required.

Service depends on earlier ready arrivals, a progressing holder, and the next
eligible watcher pass. A live same-host holder is never forcibly preempted on age.
Existing bounded closure-wait paging still reports a stuck holder, with
"waiting for the merge lease, position N", rather than a safety-hold remedy.
LEASEFAIR-04 sizes reservations from twice the configured watcher poll interval
(default 300 seconds), applying load-aware scaling once and capping the stored
whole-second deadline below the JavaScript timer limit. The watcher loop honors
its resolved runtime `pollIntervalMs` before the shared startup-file fallback.
The shared module uses a 300-second poll interval when its config file cannot
be read or parsed; watcher startup retains its existing config validation. A
missed watcher tick must not abandon a reservation. Ineligibility, head movement
and merge completion remove the reservation immediately; a confirmed dead
same-host watcher is pruned, and uncertain identities expire at the stored deadline. Ordinary and retryable-abort holder releases request one watcher wake
for the first surviving daemon waiter's PR and exact head. The existing per-head
wake cap applies; a failed wake write falls back to the next poll. CLI acquisitions
watch the lease directory for matching holder-file changes, so both release
paths interrupt sleeping CLI waiters too. On macOS, holder removal can arrive
as an unnamed or directory-name event; a holder metadata change confirms that
wake while unchanged queue/lock activity is ignored. Watch failures fall back
to polling at a fixed 15-second ceiling, independent of host load. FIFO selection remains
under the existing mutation lock. See the
[durable waiter schema](data-model/merge-lease-waiters.md).

Posted-review cleanup: the posted-review candidate handler owns reservation cleanup even when
an operator skip or terminal candidate prevents closure dispatch. It drops the
old head before evaluating closure and keeps the current reservation only for
eligible daemon lease contention or while its concrete coexistence promise still
runs after a soft caller deadline. That entire operation owns a reservation
scope, including terminal and stacked-base exits before closure dispatch; its
settlement removes the reservation on those exits or errors and retains it only
for eligible daemon lease contention.
A process-local guard keyed by review root, repository and PR excludes competing
posted-review passes, including moved heads, until both the handler and its
concrete coexistence operation settle. A competing poll returns
`posted-review-in-flight` without reading candidates or mutating reservations;
other PRs remain eligible. The next poll can enter after success or rejection.
Malformed owner/repo identifiers and nonpositive or unsafe PR numbers fail before
guard acquisition; decimal PR number strings are accepted. The nested candidate
and concrete-operation reservation scopes are intentional: the latter must own
cleanup even after a soft deadline has released the former.
`timePostedReviewStep` logs post-deadline failures, and its `Promise.race` keeps
the work promise's rejection observed after the caller returns. Cleanup falls
back to the review row's `base_ref` or `baseBranch` when the candidate lacks a base.
A live watcher PID does not prove an acquire
is still active. Other PRs' daemon reservations, ordinary FIFO waiters and the
holder fence are preserved. Offline `daemon-waiter-lifecycle` fixtures reproduce
acquire → hold/head change → no next acquire, with both empty and held lanes;
the clean smoke also exercises next-closer progress and surviving daemon FIFO order.
It also verifies competing-poll exclusion, admission after settlement, missing
candidate-base cleanup and late failure logging without a test-owned rejection
handler on the coexistence promise.

Source tests and PR publication do not establish runtime recovery. After normal
deployment, observe a naturally scheduled hold/head-change pass and record that
its exact obsolete waiter disappears, surviving waiters retain order, and the
next eligible closer acquires under the shared fence. This is separate read-only
evidence; no queue edits, rescue-PR changes, manual merge bypass or restart are
part of this fix.

External merges can bypass that candidate evaluator. Lifecycle polling therefore
reconciles persisted daemon waiters even when there are no open review rows.
Waiter and open-row reconciliation share each PR's authenticated state read
within that poll, including failed reads; the next poll revalidates it.
It requires terminal live evidence for the exact repo/PR/head/base and removes
only the unchanged waiter snapshot under the existing lease mutation lock.
Concurrent updates, live PRs and unverified evidence retain their requests and
are reconsidered next poll. No service PID test can substitute for PR evidence;
no holder release or merge authorization is implied. After ordinary rollout,
record an organic external merge's exact waiter disappearance, surviving FIFO
order and next contender progress read-only. Do not force a merge, mutate a
production queue or restart a daemon to manufacture evidence. See the
[Terminal waiter cleanup evidence](https://github.com/laceyenterprises/adversarial-review/commit/a0f2dd69ace95bd937361cbde5d7c07631dc78d0).

The hard clean-merge operation deadline cancels lease retries. The concrete
operation withdraws its own pre-grant registration through `expectedWaiter`,
including when native acquisition fails after writing it. A same-head refresh
changes the snapshot even when its timestamp matches. The outer coexistence
deadline remains soft. An abort before registration withdraws matching
entry-time snapshots through the same CAS, preserving newer refreshes.
If the hard deadline fires during in-lease work, the
holder follows the normal fenced release with retry backoff and without
requeueing the canceled request. Cancellation before a release outcome exists
records `operation-aborted`; ordinary exceptions retain `holder-exception`,
and explicit release outcomes retain their own reason.
If the deadline fires after a normal release
has requeued the request, its returned snapshot stays with the operation
until settlement and can be withdrawn with the same CAS.
After ordinary rollout, use read-only native
status and watcher logs to confirm the affected OPEN head's abandoned
reservation disappears, the next eligible request progresses, and surviving
requests keep their FIFO order. See [the waiter cancellation change note](https://github.com/laceyenterprises/adversarial-review/commit/63557a940be1ca9f498988a7a63a721fd36e0a90).

Progress polling reparses the bounded history only when its file identity or
metadata changes, including equal-size atomic replacements at the retention
limit. Timeout evidence also retains holders without lease IDs using their PR,
head, host, PID and acquisition time as a fallback identity.

The hammer releases before its first remote-CI wait, including snapshots,
transient reads and UNKNOWN sampling/backoffs. After green CI it reacquires
through the same priority queue, so deferred daemon merges are served first.
Outside-lease validation makes the post-wait and final-click base policy match branch protection:
strict or unreadable protection requires complete current-base containment.
An administration-only protection read can fail with 403 even for an unprotected
branch. On failure, the closer reads branch metadata with the same identity; only
matching branch name, full commit SHA and boolean `protected:false` establish
non-strictness. Protected, wrong, malformed or unreadable metadata stays strict.
This includes a protected branch whose classic required-status-check endpoint
returns 404 / `Required status checks not enabled`: that response does not rule
out strict rulesets. Classic-review-only branches may therefore rebase needlessly;
this conservative fallback is intentional until effective rules can be proved.
The first verification uses the same base policy, without a mandatory update CAS.
Rendered scripts carry `hammer-procedure-source-sha256` for generation diagnosis;
this comment grants no validation, publication or merge authority.
Run optional changed-surface validation outside the lease. Save the produced
head and captured current base before `ham_release_merge_lease --yield local-validation`;
run the registered validator, then only on success with the same local HEAD set
`HAM_LOCALLY_VALIDATED_HEAD` and `HAM_LOCALLY_VALIDATED_BASE_SHA` to that saved pair.
On supported Agent OS mirrors, the selected commands inherit the registered
process group. The wrapper replaces `run_shell_command` only for the known
`(command, *, cwd, env, timeout)` signature with no parameter defaults (annotations
are allowed). Other signatures retain the original runner with a warning;
attached command capture and per-command deadline handling are then unavailable.
The supported mirror runs checks sequentially, combines stderr into stdout
(`CompletedProcess.stderr` is `None`), and does not catch `BaseException` around
checks. A concurrent mirror needs a separate receipt context before support.
A command deadline stops the battery and requests controller
cleanup, as do the outer validator deadlines. `cleanup=controller-owned`
means the validator requested teardown. Use the matching controller
registration and its final `drained` and `leaseCleanup` fields to confirm it.
Read `local-validation.*` in the private run directory even when cancellation
prevented the controller script from writing `close-result.json`. Its per-check
diagnostics point to private files beside the receipt. They retain command
output as it arrives, up to 4 MiB per command. A pending entry carries the
captured prefix when the battery stopped during that command. Treat these
files as private logs. See [receipt fields](data-model/hammer-controllers.md#local-validation-receipt).
Retention is caller-owned: passing checks delete their command logs immediately;
failed or interrupted logs remain with their receipt until diagnosis is complete.
After confirmed process drain and collection of needed incident evidence, the
run-directory owner removes those receipt/log pairs with the private run directory.
Standalone invokers must remove the printed `ham-validation-evidence-*` directory
under `HAM_RUN_DIR` (or the system temporary directory) after diagnosis and confirmed
drain. There is no automatic expiry or aggregate byte cap: the 4 MiB limit is per
command, so retained failing batteries can consume substantially more. Never
remove evidence while cleanup is unconfirmed.
The closer's CI-mirror deduplication is on by default. Set
`HAM_LOCAL_VALIDATION_CI_DEDUP=0` in the closer environment to run the entire
selected local battery without consulting GitHub for coverage. On supported
CI mirrors, a `path-glob` entry in `scripts/ci-mirror/checks*.json` can declare
`"ci_jobs": ["build", "lint"]` alongside its `name` and `command`. Use the
visible GitHub Actions check-run names and give each mapped job a unique name
within the repository. Declare a mapping only when successful completion of
every named job guarantees the equivalent check ran, including the relevant
file scope for commands that take changed paths. Set `"local_only": true` for
checks that require the local environment. Workflow-level `mirrored_by` lists
alone are insufficient because a workflow can succeed with individual work
skipped.

CI mirror registry parity: current ID-keyed `checks` registries use the canonical mirror's
`runs` and `paths`/`suite.paths` contract. Only `pre-push` contributions are
candidates for local coverage; a check also declaring `ci` maps through its
`ci.job` and `ci.name`. The corresponding exact-head Actions job must be green
and its unique named workflow step must independently be completed with
`success`. A skipped step inside a green job is not coverage. Job ID, run ID,
head and check-run name must agree. Unreadable, absent or ambiguous step evidence
runs the check locally. Per-check advisory and local-only placement remain
local, as do checks without a CI mapping. Legacy `path-glob`/`ci_jobs` manifests
retain their existing explicit-job contract; mixed schemas refuse coverage.
Additional lane names do not invalidate a `pre-push` contribution; entries without
`pre-push` are ignored. Missing `paths`/`suite.paths` defaults to an empty scope.
Malformed runs or paths keep that check local with `invalid-ci-mapping` without
discarding unrelated mappings. Unidentifiable entries cannot lend coverage.
These reads retain the existing deadline, quota reserve and ETag transport;
job details are fetched only for manifests verified against both head and base.

The closer requires byte-identical manifest copies in the checkout, at the exact
validation head, and at the live PR's pinned base SHA. New or changed manifests,
including edits to `ci_jobs` or `local_only`, stay local until they land on the
base branch. Each listed job needs a completed `success` check run for
that head SHA. Coverage reads request `filter=latest` so a successful retry
supersedes its earlier attempt; duplicate names remaining in that response
stay ambiguous. Missing, ambiguous, skipped, or unreadable evidence keeps the
selected check local. An unconfirmed mirror skip probe also executes the original
check locally and records its actual result.

Manifest pinning protects the coverage declarations, not the workflow content.
For `pull_request` runs, workflow steps can come from the PR head. Both legacy
job coverage and current named-step coverage trust that the successful workflow
still executes the equivalent command: keeping a step name while replacing its
command with a no-op can satisfy this evidence check. Workflow blobs are not
compared with base, and workflow edits do not automatically disable coverage.
Review workflow changes with this boundary in mind; operators can set
`HAM_LOCAL_VALIDATION_CI_DEDUP=0` to require the selected local battery.

GitHub reads use the same metered transport and ETag cache as the closer's PR
reads, in a non-urgent scope. They cannot consume the reserve below the polling
floor: a budget deferral runs checks locally with reason `ci-budget-deferred`.
A job-detail budget deferral stops further detail reads, preserves already
verified evidence, and marks the remaining unread jobs `ci-budget-deferred`.
Other unreadable job details keep their `ci-step-read-failed` diagnostic.
The private per-attempt receipt records local results and `ci-covered` checks
with their job names and run IDs. Current step mappings additionally record
the Actions job ID and the exact step name; legacy job mappings retain their
existing receipt shape.
`close-result.json` includes those receipts under `localValidation` when the
controller can write it. A standalone invocation in a closer run can use this
same coverage reader when its worktree is clean and the authenticated PR read
confirms its exact HEAD. Dirty or unreadable checkouts use local validation.

Source verify-head before publishing the audit. BASEFETCH-01 captures the live
base through a private temporary ref instead of mutable `FETCH_HEAD`; see the
[change note](#basefetch-01--verify-head-base-capture-and-diagnostics) for fetch
scope, stderr and the two explicit capture/validation failure reasons.
It uses the local validation base
only for the exact tested head and checks drift again; the original parallel-phase
`HAM_VALIDATION_BASE_SHA` remains unchanged. Invalid evidence or overlapping base
drift still needs validation; a new head cannot borrow the prior head's evidence.
Retest outside the lease within the existing rebase cap. The lease history records
`local-validation`, separately from `required-checks-wait`. The audit's
`rebasedOntoBase` is empty unless the captured base is proved an ancestor of the
produced head, including after first-pass FIFO acquisition.
With an explicitly non-strict rule, the exact validated head may retain its CI
when the base advance is disjoint from the PR's entire changed-file set. Both
sides of renames count. The comparison starts at the exact head/base merge-base,
not a mutable validation-base variable. Fetch/diff failures require rebase.
Overlap still requires rebase even if GitHub reports CLEAN/MERGEABLE. A live
CONFLICTING gate requires the rebase/conflict path even with disjoint path names
(for example, directory/file conflicts). Sorting/comparison errors fail closed.
LEASEFAIR-02 handles a required rebase in this same run:
rebase/publish through GitHub's existing update-branch path, fetch and detach
the exact resulting SHA, and wait once for that head's required CI while
retaining the lease for at most `HAM_CI_RETRY_WAIT_SECONDS` (default/minimum 120) wall-clock seconds of new-head CI. This
ceiling only shortens the existing deadline and is never load-scaled. Set
`HAM_CI_RETRY_WAIT_SECONDS` to a positive decimal allowance of at least 120 seconds
(up to six digits) for repositories with slower required CI; invalid or smaller
values use 120. The original absolute CI deadline still bounds the entire run.
Pending expiry retains pushed provenance and releases with the existing
exact-head pending recovery receipt. This is a fairness bound, not a guarantee
of in-run convergence for slower CI: a retry becoming green at 300 seconds parks
at the default 120 seconds, but merges with a 360-second allowance when the original
deadline has sufficient time. The offline slow-green fixtures verify both outcomes
and invalid/below-floor fallback; the shared-deadline fixture verifies an extended
allowance cannot reset the original deadline. Planned yields and pending waits
refund provisional merge-gate charges, including the reacquired lease on
pending-only expiry. Existing dispatch-ledger
deferrals are separately bounded. `certifiedContentionPark` requires a current-head
`hamTerminalRemediation.ok` and a matching dispatch receipt; a retry-pushed head
with only pushed provenance has no certified-park guarantee. Normal head recovery
still owns it; automatic operator-free redispatch is not promised here. The configured serialized allowance can accommodate measured slower CI without
changing the default fairness bound. Budget/recovery policy remains unchanged.
Both CI windows share one absolute deadline initialized
before the first wait from the nominal wait scaled once. The intervening rebase,
polling, backoffs and gate reads consume the remaining deadline. This single
serialized retry prevents cooperating mergers from overtaking the closer again. The
existing holder-fenced lease renewal runs at the retry wait boundaries so audit
expiry allows the full window; renewal never extends the CI deadline. The
single retry is independent of the initial rebase-attempt cap. Reacquisition,
base-policy probing and pre-mutation base capture recheck the original deadline;
an exhausted run that needs new validation releases without starting another
rebase or CI cycle. Rebase retries tolerate unset or empty deadline variables
without shell diagnostics; both pre-mutation and update-branch deadline expiry
release the lease before returning the timeout outcome. An unchanged already-green head that still satisfies the
base policy may close after a longer queue wait, with the fresh in-lease live
gate and exact-head merge CAS; CI patience is not a new veto on ready heads.

On public-hygiene repositories, local replay retains commit authors and uses the
configured Hammer bot as committer. Publication checks the outgoing identities.
Local replay gets a nominal
`min(300000, 30000 + 1000 * commitCount)` milliseconds, scaled once for load
and capped at 600000 milliseconds and the remaining absolute rebase/CI deadline
(`HAM_REBASE_CI_DEADLINE`, passed by verify-head in epoch seconds). Expiry before
replay emits `public-rebase-deadline-expired:` and follows the existing CI-timeout
lease release. A replay timeout emits `public-rebase-timeout:` after restoration
and stops the update-branch loop without transient or conflict retries.
Termination allows one second for SIGTERM cleanup before group SIGKILL; group
settlement and Git restoration are bounded cleanup work after the replay budget.
Preflight preserves existing `index.lock`, `HEAD.lock` and `ORIG_HEAD.lock`.
After a runner kill with confirmed group settlement, fallback removes only
these owned replay locks before aborting any rebase. A clean settled checkout
at a completed replay head detaches back to the captured original head.
Unsettled/abandoned groups never authorize lock deletion or checkout recovery.
`public-rebase-cleanup-failed:` means restoration was not proved; it takes
precedence over conflict and transient classification, stops with return 1,
and releases the lease through the existing update-branch failure path.

After retry CI succeeds, the closer republishes its head-bound remediation
audit and rebuilds the full predicate from fresh head, reviews, timeline, commit,
range and primary-change evidence. The shared `hammer-publish` phase first
re-proves and rewrites `range.json` for the retry head and renders the published
audit body. Only then does the closer reconstruct `retry-terminal-remediation.json`
with that body and pass the refreshed range to `ama-check.mjs`. A range proof
failure stops publication and predicate evaluation. It never transfers an
eligible verdict or old-head CI to the rebased head. Conflict reports `rebase-conflict`; red CI
reports `github-gate-red`; pending-only expiry reports `required-checks-pending`
with the existing resume receipt, and other expiry reports `github-gate-timeout`.
All release the lease. A post-rebase PR snapshot retries transient failures with
the update-branch retry cap and exponential backoff, retaining the last valid
snapshot. Exhaustion or a permanent failure reports `pr-refresh-failed`
and releases the lease before returning, including during the in-run CI retry.

If the final GitHub gate sees a confirmed conflict on the validated open,
non-draft head with only mergeability and possibly pending CI blocking it, the
close controller yields the lease. It uses the local conflict replay at the
current base and validates the detached result before its exact-head push.
It rebuilds the audit and predicate and waits for required checks on the
published head before trying merge again. At most two final-gate replays are
allowed per run. A changed patch or unavailable local equivalence proof requires
independent review of the published head.
Conflict markers or an exhausted replay budget record `needs-rebase-repair`
for the current head. The closure sweep can reserve one continuation for that
head. Closer and successor dispatch can repair a confirmed conflict.
Draft and closed PRs are refused. UNKNOWN, null, omitted or empty mergeability
waits for a fresh snapshot before queue preparation or closer dispatch.
Existing closer ownership and certified deferral queues are still reconciled,
including their backoff, refunds and expiry, while mergeability is unknown.
Daemon and executor merge permission still requires `MERGEABLE`.
PR node-ID resolution shares the update-branch transient retry cap and backoff;
permanent lookup failures stop immediately. Real read, publication, head-race and
authority failures continue to fail closed. A non-cooperating base writer during
the serialized retry refuses as `retry-base-not-contained` when the same
GitHub conflict/strict-BEHIND policy requires another rebase; non-strict movement
does not mutate the head. No unbounded retry loop is added.

A successful update-branch CAS can acknowledge the old head before GitHub finishes
publishing the rebase. The closer issues no second mutation for visibility lag.
Snapshot reads share the update-branch retry cap (default three), with 5/10-second
backoff. A changed SHA returned by the mutation remains the only acceptable
result on that path; an old snapshot is polled and a third head refuses. If the
mutation itself returned the old SHA, a later candidate must pass
`hammer-rebase-result.mjs`: the base is captured and fetched before the CAS, the
old and new series must be linear, nonempty and equal length (at most 256
commits), and each new commit tree must exactly equal a clean replay of its old
commit onto the preceding new parent. This includes all paths, binary contents,
whitespace, modes and intermediate remediation; no generated-file exclusions or
patch-ID normalization apply. Missing objects, conflicts, added/dropped commits,
wrong bases and unproven candidates refuse as `rebase-result-unproven`; visibility
exhaustion reports `rebase-head-timeout`. Unsupported Git replay commands fail
closed. The proof writes Git objects only, never refs, index or checkout.
Only a proven result receives a pushed provenance edge, before checkout sync
and CI. No proof carries old-head CI, findings disposition or merge authority:
publication/range proof, primary-change evidence and the exact-head live checks
remain mandatory. Known mutation-result edges are still recorded even if a
later snapshot read fails. Source publication is not deployment proof; see
[the outside-lease validation RCA](https://github.com/laceyenterprises/adversarial-review/commit/ad6019ff23028ea83fb8cac7d163760fc14e3361).
The final live head/required-check gate is refreshed under the lease, preserving
stale-head, current-review, remediation, primary-change and merge authority checks.

No migration, configuration change or new CI check is needed. Deploy through the
normal submodule float and daemon rollout; already running closers finish with
their original procedure and are never interrupted by a reservation. After
rollout, inspect waiter service order and logs for a deferred clean head taking
the first eligible acquisition ahead of closer retries. Check that the first
remote-CI wait shows no base holder. A required conflict/strict-BEHIND rebase stays in the
same closer run and holds the lease through its retry CI wait; CLEAN or known non-strict
MERGEABLE BEHIND advancement retains the validated head and does not restart CI.
The lifecycle graph is unchanged. The clean offline smoke also verifies
priority service without preemption; focused synthetic regressions cover
reacquisition, CI and current-base behavior.

## CI-cost mode (CIGUARD-01 / CIGUARDADV-01)

CIGUARDADV-01 records the 2026-10-06 operator decision, "Cost guard advisory
now", superseding the unconditional CIGUARD-01 merge refusal. The AMA cost
predicate is advisory by default: `checkCiCost` returns
`{ ok: true, advisory: <reason> }` for flagged, failed, missing, stale or
unreadable evidence. The reasons remain `ci-cost-unauthorized`,
`ci-cost-check-failed` and `ci-cost-read-failed`. Spend controls are the org
budget cap, billing read and ci-spend-alarm. Authoring CI changes still
requires operator authorization; specs must state cadence and runner OS and
justify non-Linux per-PR jobs.

Live primary-change collection also reads workflow blobs at the merge base and
candidate head, all PR files, current labels and paginated label events, plus
current-head cost check results. This operates for every repository, independent
of branch protection. The offline cost engine is vendored at
`scripts/ci-cost-guard.py` from agent-os; keep the copies identical when changing
policy. JSON mode needs only Python's standard library, while Node owns YAML
parsing through its existing js-yaml dependency. API truncation, malformed YAML,
unresolved dynamic runners/matrices and unavailable Python still produce
negative evidence; the selected mode determines whether it refuses merge.

Set `AMA_CI_COST_MODE=blocking` to restore CIGUARD-01. Only that value
(case-insensitive) selects blocking; unset and all other values select advisory.
In blocking mode, a flagged change requires `ci-cost-approved` last applied by
a human listed in `roles.adversarial.operator_logins`. An empty list authorizes nobody. Neither
`operator-approved` nor terminal HAM remediation can waive this check. A failed
or pending cost check still blocks after authorization until CI reruns green.
Missing, stale or unreadable cost evidence also refuses merge in blocking mode.
The daemon and closer reach the predicate through `checkPrimaryChange`; the
merge-agent procedure runs `bin/ci-cost-check.mjs` immediately before its
exact-head merge command. That CLI emits JSON containing both the gate result
(including an advisory reason when present) and the raw cost evidence; it exits
zero for an advisory result and nonzero for a blocking refusal. The evidence
collector still retains workflow findings, estimates and authorization results in
`primaryChange.ciCost`; `checkPrimaryChange` does not forward the advisory reason
in its own result. Required-check greenness and primary-change preservation
remain independent gates: advisory cost mode cannot make a failed required
CI check green or certify unreadable primary-change history.

Apply the mode override consistently to watcher, follow-up/closer and
merge-agent environments so all merge paths use the intended policy.
After the submodule floats into the deploy checkout, or after changing a
daemon's mode environment, restart the watcher and
follow-up daemons through the registered `scripts/os-restart.sh` operator path
so long-running processes load the new predicate. Do not admin-merge this gate
change or edit live service state to make the gate green.

Merge retries strictly read the withdrawal store and revalidate the withdrawals
that supported admission before each merge attempt. Dismissed authoritative
same-head review bodies retain finding authority: deleted or edited comments,
missing records, and unreadable stores refuse a retry. Duplicate title/file
identities in a blocker list are ambiguous and grant no withdrawal authority.
Eligibility routing uses standing blocker counts; original counts remain in
`trace.verdict.originalBlockingFindings` for audit.

PRIMARYEMPTY-01: `primary-change-unknown` is a deterministic evidence refusal, not a transient read. Daemon and closer enter the existing scoped recovery/escalation route; the durable park names `primary-change-unknown` and its remedy. After six observations the existing router pages once for that head. Genuine `primary-change-read-failed` outages still retry. CAPROUTE-01 includes legacy unknown hammer stop audits in the live-head evidence hold, including CYCLECAPHAM-01 and CIBLOCKHAM-01 routes. Each closer pass probes once; unknown or unreadable evidence keeps the hold, while a computable answer persists `primary-change-evidence` and resumes ordinary gates. The hold pages once per head through `ama_closer.hammer_stop_hold`, independently of the daemon recovery router. Proven
`primary-change-reverted` decisions retain their existing recovery contract.

Transient-only eligibility declines retain the ordinary stall clock and page after `stuckDeadlineMs`, while remaining neutral to the UNKNOWN series. Pending re-review ownership and its expiry are evaluated before settled UNKNOWN recovery.

Background mergeability probes log sample count and elapsed milliseconds; null re-reads retain the previous live snapshot. Sampling remains bounded to three probes.

The qualified missing-reversal-authorization recovery lane also admits standing
finding refusals inherited from the stale review (blocking or non-blocking).
This permits only a bounded exact-head review request; merge remains refused.
CI, protection, labels and live ownership refusals still prevent recovery.

HAMVERIFY-01: hammer publication uses GitHub's `createCommitOnBranch` API with
an entitled App token and an exact expected head for a single-parent commit
descending from the freshly fetched PR head. GitHub signs the commit and the
publisher compares the returned and fetched tree IDs with the local tree before
adopting the new SHA. API-created fleet commits have the fleet App as author,
GitHub `web-flow` as committer, and verified/valid verification. Unsigned Git
commits still require the existing independent provenance checks.

Native publication race handling: only an explicit pre-mutation `git-fallback` result authorizes the Git
publisher. Supported cases include multi-commit history, file modes the API
cannot preserve, an exact tree replay of the captured source onto the freshly
fetched PR base branch (not the possibly stale REST `base.sha`),
and a conflict repair bound to its recorded source, branch and local head.
The Git publisher independently checks ownership, the live PR head and branch,
the Git remote ref and candidate ancestry. It pushes the inspected commit with
an explicit lease on that exact branch and expected head. An identical tip is a
no-op. If the remote tip descends from the local candidate, the closer stops
with `head-changed` and preserves the concurrent commits. Missing or unreadable
proof, identity or head evidence stops with `source-publication-refused`.
Credential refresh failures retain `git-credential-refresh-failed`.
For divergent histories, a missing or malformed `HAM_BASE_HEAD` is unavailable
source evidence; a valid captured SHA different from the live source is
`head-changed`. Exact local rebase proofs require the whole replay with no
additional commits. Conflict bindings authorize only their exact recorded
head. A local rebase followed by remediation commits, a conflict repair followed
by another commit, and divergent rewrites after an earlier server-side rebase
moved the captured source are refused. Commit remediation before verify-head's
server-side rebase, or publish the exact conflict-repair head before further edits.
The different-source `head-changed` attribution does not establish an external
writer: it can also describe this run's earlier server-side rebase. Preserve
the custody record and captured/observed SHAs when attributing that stop.

Transient transport failures retain bounded retries and the original
expected-head CAS. An API timeout, malformed response, server refusal or
unverified publication stops without Git fallback. The current run retains
local commits, releases custody, and stops without starting another review.
After an API mutation failure without a returned commit SHA, the publisher
re-reads the source branch: a different valid head uses `head-changed`;
unchanged, malformed or unreadable evidence retains `source-publication-refused`.
The re-read does not establish that an ambiguous mutation had no effect, so
uncertain custody remains until controller exit. A returned commit SHA is
retained as `observedHead` even if tree verification fails, and the no-merge
note records `HAM-Observed-Head` with `HAM-CI-Validated: false`.
The publication lock intentionally spans the bounded source reads, fetches and
proof (up to the 120-second helper window). A crash before mutation can therefore
retain an unconfirmed deferral until controller exit; that conservative scheduling
hold is accepted and grants no head, review or merge authority.
The standalone merge-agent controller also requires its local rebase input to
contain the captured PR head and pins publication to that head and branch.
Its exit 20 means `source-publication-refused` for missing ancestry proof,
not necessarily an external head move. Before local conflict resolution,
capture `headRefOid` and `headRefName`; validate the resolved head and publish
with `git push --force-with-lease=refs/heads/<branch>:<captured-sha> origin <resolved-sha>:refs/heads/<branch>`
before rerunning the controller. A rejected lease preserves local work; never
refresh the source SHA merely to bypass that rejection.
The server-side rebase uses its original expected-head CAS. The identity-only
repair in Appendix E1 retains its exact-old-head lease and tree, message and
parent checks.

HAMCLOSE-01: the starting PR head is captured once in `HAM_BASE_HEAD`, before
edits. `bin/hammer-base-head.mjs` uses `execGhWithRetry`: three total transport
attempts, 15 seconds each, with 500/1000 ms backoff. Permanent errors or an
invalid SHA abort startup before edits rather than exporting an empty base.
It is trustworthy when it is the review record's reviewed head or when
App-authored comments connect that reviewed head to it through exact
`HAM-Base-Head` / `HAM-Validated-Head` or `HAM-Base-Head` / `HAM-Pushed-Head`
edges (HAMATTEST-02). The versioned publisher records the pushed pair immediately
after git/API publication, including server rebases, before CI or lease waits.
Server rebases use the expected-head-bound mutation result SHA; a later foreign
branch tip is never recorded as a hammer-produced head.
It marks CI as not validated and overrides both `GH_TOKEN` and `GITHUB_TOKEN`
with the entitled hammer App token. If API publication succeeded but scratch
synchronization failed, attest that published SHA and stop with
`published-head-sync-failed`; never force-push unsynchronized local state over it.
Scratch adoption failure: stop the current run without another push, remediation pass or source
review. The no-merge note carries the exact base/pushed pair and
`HAM-CI-Validated: false`. Publication failure reasons contain only the first
message/stderr lines (or the first line of a raw string rejection), capped at
512 characters; report that reason once rather
than copying repeated finding fragments from phase output. A published source
commit proves neither merge nor production recovery. Keep
that exact pair in a no-merge closing audit after CI, credential or other stops;
never claim `HAM-Validated-Head` until exact-head CI passes. Publication
provenance comments are distinct from the successful in-lease validation audit.
`hammerAttestationChain` reads both kinds for the closer's range proof and the
shared stale-head rule consumed by watcher closure, hammer wake and rescue.
The shared stale-head proof can bridge the reviewed head to a Hammer base
through a completed comment-only final handoff in the review service's
repository- and PR-scoped job history. The handoff binds the publication
proof and the suppressed re-review to the completed round and both endpoint
SHAs. The exact current head must end in an authenticated Hammer App edge.
Complete supplied comment rollups retain exact-head Hammer authorship even at
the comment cap; the capped pagination sentinel leaves it unknown. Neither cap
case resets retry-series exhaustion. Round-level re-review requests cannot be
hidden by contradictory job-level suppression. Cancellation and timeout errors
propagate rather than admitting a fallback findings-only proof. Subprocess
`SIGTERM` and `SIGKILL` errors propagate even when `killed` is false or absent.
Rejected currency and underlying inspection promises are evicted from the
evaluation-local caches, allowing the same reader to retry after a transient
failure. Concurrent reads still share pending work and successful results stay
cached. A retry supplies no currency proof unless the fresh inspection proves it.
All mixed-chain edges count toward the existing length limit. A completed
non-final round with a pending review can retain findings and range evidence
after a Hammer push. It supplies no stale-head waiver.
When the Hammer predicate supplies the full issue timeline, only `commented`
events count toward the 1,000-comment proof cap or carry App attestations;
labels, commits, and other timeline activity do not exhaust comment evidence.
Pushed provenance carries the verdict but never certifies CI; the closer reads
and validates current exact-head required checks before merging.
GitHub authenticates each comment's
author; a builder token cannot post or edit a hammer App comment. Commit SHAs
bind immutable content, while the reviewed head comes from the review record.
Builder-authored text, commit authors, committers and signatures are not needed
for this proof. Earlier edges remain available; retries deduplicate only the
same App-authored base/head edge.

The worker's exact reviewed starting base is reported as
`proof: reviewed-starting-base`; it does not claim any traversed App or
remediation-round edges. App-attestation and completed-remediation-round chain
proofs require at least one edge. Without a captured starting base, an exact
reviewed current head goes through ordinary comparison validation.

Completed remediation rounds provide another starting-base proof when their
completed start/result edges link the reviewed head to the captured base and
GitHub confirms every link is strictly ahead, or a diverged link is proven by
authenticated `HeadRefForcePushedEvent` records whose actors are fleet Bots
(built-in or configured App identities). The timeline read is all-or-nothing,
capped at ten pages of 100 events; incomplete, malformed or unreadable results
provide no force-push proof. Each chain follows at most ten force pushes, rejects
cycles, and uses the most recent event for a reused starting SHA after a branch
reset. Every traversed event requires a trusted Bot actor; a link succeeds at its
recorded result or when GitHub confirms that result is ahead of the event's new
head. The CLI omits absent or invalid pagination cursors.
The prompt exports `HAM_ROOT_DIR`
from dispatch's `rootDir`; the CLI reads daemon-owned state beneath
`$HAM_ROOT_DIR/data/follow-up-jobs/completed`. This is distinct from `HAM_HQ_ROOT`
and the PR worktree. Manual CLI callers must export that runtime root to use
round evidence. Missing/unreadable directories supply no round proof; if no
other starting-base proof exists, the CLI exits 65 and requests exact-head
review. Lookup opens only JSON filenames with the existing
`<sanitized-repo>-pr-<number>-` job ID prefix, compares repo names without case
sensitivity, and still validates each record's repo, PR and completed status.
It asynchronously iterates the flat directory and reads matching records without
blocking the event loop. Unrelated jobs consume no per-target proof budget.
Exceeding 256 matching records or 256 distinct round edges discards that target's
round proof. Records larger than 1 MiB are skipped. Limit warnings identify the
repository, PR and limit and recur at most hourly while their key remains cached.
Completed-round proof is attempted before lazily fetching PR comment pages for
the App-attestation fallback. Each immutable start/result comparison is evaluated
at most once per proof attempt, including non-ahead and unreadable comparisons.

The flat directory scan also stops at 125,000 entries across all repositories
and PRs. If the scan exceeds that ceiling, it discards partial round proof and
reports the `directory entries` limit.

HAMCLOSE-07 adds branch activity as a fallback when existing proofs decline.
It reads the PR's head-repository ref activity, including fork branches, through
GitHub Link cursors with a ten-page all-or-nothing bound. From the latest
departure from the reviewed SHA, every remaining event must be a contiguous
push or force push on that ref by a built-in or configured fleet Bot. Each
`after` commit must independently pass `fleetCommitIdentityMatches`: a valid
GitHub signature, web-flow committer, and trusted fleet author. A push actor
alone supplies no content authority. The complete chain structure is checked
before commit lookups run in parallel batches of at most four. Any unreadable
or untrusted commit refuses proof after the batch settles. The chain
must contain the captured hammer base (when supplied) and end at `currentHead`.
Reaching the base or an intermediate target never skips trailing activity;
untrusted pushes, other ref mutations, gaps, and a different final head refuse
proof. A distinct current head is included only when activity proves every step
to it, rather than being appended to a starting-base proof. Successful ranges
report `proof: branch-activity` and the complete validated `steps`.

Activity proof is scoped to the current hammer run. The closer does not load
activity or reconstruct the captured starting base. A deferred hammer head must
therefore have an independently provable App-attestation, completed-round or
commit-DAG chain before the closer can certify it; activity success alone does
not authorize daemon closure or waive an exact-head gate.

The audit lookup uses `gh api --paginate --slurp` to read all comment pages
as one JSON payload. `bin/hammer-audit-comment-id.mjs` parses that payload
once and searches across the pages, including pretty-printed responses.

API and CAS git publication use the same starting-base rule. Immediately before
attesting, the audit procedure confirms the remote SHA equals local HEAD. It
posts both SHA lines using the hammer token, validates the required checks at
that exact head, and merges under the shared lease. A foreign push above an
attested head has no matching edge and cannot inherit its authority. An
unproven starting base or unreadable proof requests exact-head review. The
stale-head prover and daemon also require this App chain; old prose audits
and forgeable commit identity fields cannot authorize a moved head.

HAMATTESTRETRY-01: audit delivery retries transient GraphQL server errors
(including generic execution failures, INTERNAL error types and HTTP 5xx) up to
five times with fixed 2/4/8/16-second backoff. Each attempt rereads the merge
lease and stops on loss, expiry or unreadable ownership. Failed delivery after
a successful range proof appends a deferred AMA audit attempt containing
`pendingAttestation`: reviewed base, validated head, authenticated App login and
numeric identity, and fixed validation counts. No token, error text or finding
body is stored. This survives scratch cleanup.

Before the next publish provenance check, the hammer reads the audit for the
live head. Only a matching current head, last reviewed base and authenticated
App identity permit recovery under its new lease. It rechecks the head before
posting and reuses an existing recovered edge if delivery already succeeded.
Recovery posts only the original edge; the current run still needs its own
range proof, audit, predicate and green exact-head checks. Mismatches supply no
proof and retain ordinary exact-head review fallback. An exhausted-delivery
closing status preserves `HAM_NO_MERGE_NOTE`: audit delivery failed transiently
and the next hammer will recover the edge when those inputs match. It does not
request a source re-review for a delivery failure. Both initial validated-edge
delivery failure and recovery delivery failure mark the lease release as a
retryable `audit-comment-unavailable` abort before releasing ownership. Recovery
retains the existing pending edge; head changes still request exact-head review
without that retryable delivery classification.

The prompt runs `bin/hammer-review-handoff.mjs` as `HAM_HQ_OWNER`, using
`sudo -A -H -u` when the worker differs, so lease and review state retain
canonical daemon ownership. The helper requests the existing bounded exact-head
review CAS before recording the closer lease as `handed-to-review`. A thrown
request leaves the lease dispatched and eligible for ordinary failure settlement
and capped hammer retry; it never claims a completed transfer. The request is a
local SQLite CAS, not a GitHub network mutation. This is a completed
handoff, not `failed-without-merge`. The handed lease does not block reviewers
or daemon closure. A clean review merges through the daemon; any findings,
including Comment only findings, admit another hammer through the existing
retry and lifetime caps. Reclaiming the handed lease for that hammer is locked
and still uses atomic single-claim acquisition.


CLOSERLEASEDEAD-01: startup/periodic sweeps and closure routing terminalize a
pending lease with no launch ID as `abandoned-holder-dead` when a same-host PID
is absent or its recorded process start identity differs (legacy leases use
started-after-acquisition proof), or `abandoned-timeout` strictly after
its persisted `acquiredAt + dispatchTimeoutMs` when liveness is unconfirmed.
DEADWATCHERLEASE-01 records optional `watcherStartedAt` on local acquisition.
Only positive integer local PIDs are inspected; missing/invalid PIDs and capture
failures leave the optional identity null without failing acquisition.
Conditional deletion/restoration equates an omitted legacy start identity with
null; full-snapshot `expectedLease` updates still require the exact observation.
Confirmed live local owners retain custody after expiry. Reclamation emits
`ama_closer.abandoned_lease_reclaimed` naming the owner PID and recorded start
identity under the existing reclaim fence. Startup sweeps once before polling;
the returned periodic ticker does not repeat that sweep immediately. Uncertain process/ownership
reads cannot extend that deadline; closure rechecks after a yielded ownership
probe and proceeds through ordinary next-action admission in the same pass.
The terminal receipt remains until normal exclusive reacquisition. Startup logs
the released count. CLAIMPIDSTALE-01 also treats legacy leases without
`holderHost` as local, matching pending ownership and dispatch reclaim. A dead
legacy watcher therefore leaves a terminal receipt and abandonment log at
startup or the next closure evaluation rather than an indefinite in-flight wait.
This includes legacy leases with missing or null `dispatchTimeoutMs`: dead-PID
proof does not require a timeout. Shared abandonment runs before the reaper's
age-based selector; the 30-minute dead-holder tier and 6-hour floor apply only
to leases left for that fallback, outside unresolved-intent fences.
The legacy age selector also checks start identity before retaining a live PID:
verified reuse permits age-based cleanup, while matching or unreadable identity
retains live custody.
The same hostless dead/reused-watcher proof also enters pre-receipt intent
reconciliation before the intent deadline. Entry does not prove no submission:
a legacy keyless intent still requires a successful empty closer-ticket/time
ledger query; keyed intents retain their existing receipt and absence-proof
rules. Successful absence settlement records `no-dispatch`, defers the matching
lease and refunds the intent retry increment once. Unreadable or ambiguous
evidence retains the intent fence.
Current-process leases, review handoffs, live launches and
operator holds retain their handling. Unresolved keyed dispatch intents stay
fenced for native reconciliation; abandonment alone cannot prove no submission.
`runStaleStateReaper` and its startup wrapper accept `captureProcessImpl` and
forward it to the closer-lease sweep for process start-time verification.
Omitting it uses `captureCloserProcessSync`; capture failure retains a confirmed
live owner even past the deadline. Unknown liveness keeps the persisted timeout.
The [lease data model](data-model/ama-closer-leases.md#abandoned-pending-holders-closerleasedead-01)
describes the recorded outcomes and mutation fence. After normal deployment,
observe a naturally abandoned lease recording its outcome and normal next
owner; this source change performs no live recovery or restart.

`nextAction` exposes the shared workflow alongside orchestration results;
`decideClosureOwner` projects a supplied shared decision or snapshot. Diagnostic `merge-agent-stuck` and
`retrigger-review` labels do not grant or suppress ownership; operator holds
remain enforced. LEASEDEADPID-01 shares pending/dispatched reclaim predicates
with closer dispatch: a dead local watcher's pending lease or a reclaimable
lease is treated as absent on the next ownership evaluation. LEASELIVE-01 protects
dispatched leases while their recorded launch or retry is in flight, regardless
of age, through the shared launch-status check used for closure ownership.
Known-terminal launches retain the existing 30-minute age/outcome rule; sticky
success and retry/lifetime caps are unchanged. Missing launch IDs, failed reads
and unreadable retry chains use the worker execution timeout schema ceiling
(`MAX_WORKER_EXEC_TIMEOUT_SECONDS`, currently 24 hours) plus 30 minutes, so the
fallback covers all allowed worker-class overrides without reading live config.
Both dispatch reclaim sites, the periodic stale-lease reaper, closure arbitration
and remediation exclusion use this predicate. The periodic reaper probes launch
status only once a dispatched lease reaches 30 minutes from `updatedAt` (falling
back to `acquiredAt`); younger or undatable leases cannot yet be reclaimed and
skip ledger reads. A dead watcher PID does not prove
a dispatched hammer stopped; the short dead-PID tier remains pending-only. Local PID probing
requires `holderHost` to match the current hostname or be absent on a legacy
lease; foreign-host pending leases rely only on age expiry. Both reclaim
predicates accept ISO strings or numeric epoch milliseconds for `now`. Ordinary routing
then selects the owner, including hammer for final comment-only findings in
strict mode, without an operator step. The decision leaves lease files intact;
the acquisition path reclaims them. The launch-less abandonment rule above records
terminal outcomes before routing; legacy fallback ages remain. Live pending leases and sticky succeeded
outcomes retain their holds. The daemon retries lease contention after 250 and
500 ms in the same tick, retaining its FIFO reservation when
still contended. Pending gates, uncertain/live ownership and deferred daemon
attempts record a bounded wait in `data/ama-closure-waits/` (see the
[wait data model](data-model/ama-closure-waits.md)); the default limit
is 30 minutes, adjustable through `AMA_CLOSURE_WAIT_BOUND_MS`. Exhaustion
reserves one page naming the PR, head and reason. The coexistence router keeps
that wait/page out of the independent orphan and recovery accounting. Finished
worker teardown failures remain logged cleanup debt and never change the
closure outcome.

The offline HAMCLOSE-01 test enumerates 17,280 combinations of verdict,
reviewed/untrusted/attested head, closer lease, retry and lifetime caps,
mergeability, required checks, remaining rounds and the two diagnostic labels.
It invokes the production ownership, closer eligibility, merge eligibility,
check classification, stale-head, hammer-remediability, retry-cap and rescue
adapter decisions, asserting
one named route with bounded waits and pages at exhaustion.

The JavaScript rescue classifier also accepts the authoritative ownership
projection and uses the shared decision for structured ownership inputs. Its
legacy path keeps Approved findings in remediation and treats the stuck label
as diagnostic. `buildMergeAgentDispatchJob` forwards an available ownership
projection instead of independently overriding it.

Parent-repository rescue scope remains in agent-os:
`modules/worker-pool/lib/python/cwp_helm/merge_agent_rescue_classifier.py`
still classifies Approved/Comment only with findings as inconclusive, which
`modules/worker-pool/lib/python/cwp_helm/merge_agent_rescue.py` turns into
escalation. Those two files must consume the shared `closureOwner`
answer (and the review-handoff lease) rather than treating that handled state
as a reviewer-contract violation. This repository ships the decision and
pipeline transitions; it does not edit or deploy that parent classifier.

### Empty-diff closure and capped review routing (HAMCLOSE-02)

The watcher may close an open code PR only after live metadata reports a
non-draft PR with known labels and no operator hold (`do-not-merge`,
`no-merge-hold`, or `merge-agent-skip`), zero changed files, and an empty
base/head compare. A final metadata read must retain those conditions and the
same base and head before closing with the empty-diff comment. Draft and held
subjects skip this probe; missing draft or label evidence on live reads defers
closure. In-progress placeholder drafts therefore retain their PR.

When delivered reviews reach the ceiling on a moved head, closure routing
restores the latest completed, posted first-pass or re-review with a non-null
head. Both capped closure routing and re-review admission derive their ceiling
from the greater of the current risk-class round budget and the latest follow-up
job's persisted integer `maxRounds`, plus one review. A raised legacy/operator
budget therefore keeps moved heads eligible for re-review until that ceiling
is reached. Invalid or lower persisted values retain the risk-class budget.
Remediation/closer comments never supply review head or posting time.
Without such a review pass, the router leaves the row unchanged. Stored review
bodies and verified artifact evidence count as delivery even before comment-id
backfill. Posted legacy rows without pass history retain the attempts fallback.
Generic failed rows are not revived; every routing transition logs prior status.
CEILINGPUSH-01 makes repeated observations idempotent: an already routed row
retains closure ownership without another write or transition log. The native
hammer wake admits stale-head/verdict misses for this ceiling handoff independently
of the legacy exhaustion dispatch reason or exhaustion snapshot, as
`review-ceiling-terminal-remediation`, preserving the last review's findings
at the reviewed head and targeting the live head. Active remediation and all
independent policy holds retain their existing admission rules. The closer's
ceiling route owns terminal remediation; merge still requires exact-head HAM
validation of every finding and green required checks. No extra review is
admitted. A `remediation-closeout` wake settles explicitly as
`skipped: review-ceiling-hammer-owned` in the posted-row lane. If closure cannot
act, the existing final-round durable wait records the refusal and pages once
at its 30-minute bound. After deployment, verify the next such PR reaches a
hammer lease, terminal validation and merge without an operator hand merge.
CEILINGOWNER-01 shares `reviewCeilingOwner` between capped review admission and
the next-action input. A head-bound `rereview-exact-head` recommendation cannot
override a ceiling that refuses reviewer admission: the final hammer owns the
unreviewed delta. Existing operator and exact-head orphan review exceptions
remain shared exceptions; the ceiling value and delivered-review counting are
unchanged. An injected or stale producer decision assigning review to a capped
closure row records `ama.next_action.contract_violation` once per head, then
uses the existing durable closure wait (`actor-admission`) and `needsOperator`
at exhaustion. It does not requeue an inadmissible review or enter exponential
no-progress backoff. Verify after deployment that a capped non-closer head with
an explicit rereview recommendation dispatches its final hammer; all exact-head
CI, mergeability, findings and attestation checks still apply.
The ledger and ceiling are computed only when the review head has moved.

The watcher persists the last head verified nonempty and probes again only on a
new head or a zero-file snapshot. Calls use API telemetry. Closing precedes the
single comment, so a failed close cannot duplicate comments on retry.
Read or close transport failures defer the subject before reviewer admission,
without claiming a pass, spending an attempt or caching the head as nonempty.
The next tick retries the probe.

Reverted or unknown primary changes page once per head and prevent further
hammer dispatch, including orphan recovery. The obsolete orphan primary-repair
exception is removed because unknown authorization needs operator ownership.
Read/head/cost failures wait with a bounded deadline. The caller supplies strict
policy. Immediate primary-change pages and bounded waits have separate reason
classes, deadlines and page reservations, so neither suppresses the other.
Deployment of `waits_by_class` does not migrate legacy `waits` rows. Existing
wait deadlines and page reservations restart once at the first observation of
each head/class; bounded waits can therefore incur another 30-minute default
window. The old table is retained but no longer read. See the wait data model
for schema and recovery details.
Replay coverage uses invented histories and an offline transport that rejects
unrecognized paths.

### Reviewer seat handoff (SEATIDLE-03)

Non-pipeline reviews enable admission/settlement splitting by default. The
watcher commits the post success or failure before releasing admission. The
runtime and its identity lease have ended at this boundary; process reservations
are removed before token accounting. Token-ledger lookup/retries, token artifact
writing, and reviewer-pass completion continue outside the seat. The evidence
reader can call `queryPostgresRows` / `spawnSync(psql)` (30-second subprocess
timeout) and traverse transcripts synchronously, so it runs on a separate reader
process. At most two accounting reader processes run concurrently; each active lookup has
a bounded lifetime. A blocked ledger therefore cannot block the watcher's event
loop after capacity release. A failed durable
row write retains the seat through the fallback settlement path. Exceptions
before release still reach the pool's thrown-failure circuit breaker.

The inline final-hammer handoff starts at the post callback under a separate
in-process PR fence. Discovery skips that PR while its handoff runs, and queued
candidates for it remain deferred. Other PRs can use the credential immediately.
The durable posted row remains the recovery handle after a watcher restart; all
existing current-head, closer lease, and merge-eligibility checks still apply.
Sequential pipeline domains retain their full-pass reservations.

The shared dispatch drain prepares a bounded next wave while reviewers are
busy. Preparation holds no claim or credential reservation. Completed maintenance
is keyed by route and retained for that discovery snapshot, so a multi-minute
review cannot expire it and repeat slow work at handoff. Rediscovery replaces
the candidate and its cache. Mutable CI evidence uses a short TTL; live PR state
and exact-head dedup refresh last on each admission wave before capacity is
reserved. The admitted run
consumes those results; the existing head lease, durable claim CAS, memory and
credential gates still run. Route spillover prepares the new route before the
pool rechecks capacity. Preparation errors retain the existing refusal behavior.

`reviewer seat handoff: model=... post_to_spawn_ms=...` measures from the exact
review attempt's captured durable post timestamp (`reviewer_passes.body_captured_at`)
to the next process-start callback on that model lane. It survives an empty handoff and a
later poll admission. Missing post evidence or an adapter without a process-start
callback produces no invented process gap. The older
`reviewer admission on capacity-freed ... idle_ms=...` measures only release to
runtime admission, so it excludes both the post-to-release interval and adapter
startup before the process callback. These logs describe
model lanes, not individual identities in a multi-identity pool; use the single
seat deployment for the acceptance comparison.

`reviewer settlement timing` logs split token-ledger lookup (including retry
attempts), token/artifact/pass completion, durable row settlement, and the inline
final-hammer handoff. `reviewer preflight timing` logs individual preparation
probes. Use these to attribute the observed settlement delay after deployment;
static inspection alone cannot identify which external call consumed its time.

After deployment, SRE confirms the watcher restarted. With a backlog on a single
seat, measure the post-to-spawn median over a few hours; the target is under
15 seconds. Cross-check adjacent `reviewer_passes.ended_at` / `started_at` values
as a separate execution-gap signal (they do not share the durable-post origin).
No host environment edit is required when
`ADVERSARIAL_REVIEW_ADMISSION_SETTLEMENT_SPLIT` is unset. Explicit `0`, `false`,
`no`, or `off` retain legacy settlement inside admission as an operator rollback.
No CI runner, trigger, or gate is added.

The durable post lookup uses the effective reviewer model, including fallback
routes, to match the persisted reviewer pass. Token-ledger evidence uses a
shared two-worker reader by default. Tests and embedded runtimes may use
`createReviewerEvidenceReader({ maxConcurrent })` from
`src/reviewer-token-ledger-lookup.mjs` to own an isolated accounting queue;
its limit must be a positive integer. Queue capacity is released on worker close,
including reader failure and timeout, before the next queued lookup starts.

### REBASEPROV-01: conflict-owner rebases and hammer accounting

Before publishing a HAM validation audit, `bin/hammer-head-context.mjs` can prove
that the hammer's starting head is a replay of the reviewed series on the live
base. `src/ama/reviewed-rebase.mjs` compares the ordered, complete binary patches
of linear commit series across the entire repository, regardless of the caller's
working directory, excluding base history. Whitespace, modes, renames,
binary content, missing patches and intermediate source edits remain significant.
Commit counts and patch positions must match one-to-one, including empty commits
and commits whose only changes are registered generated outputs.
On success the HAM audit records the reviewed SHA as its base edge, allowing
the daemon to reconstruct the exact-head App attestation after the worker exits.
The proof is bounded to 256 commits per series; parent topology is checked in
one bulk Git invocation per series. Missing objects, nonlinear
history, unknown policy and failed generator verification fail closed to the
existing exact-head review handoff. A fleet force-push actor cannot substitute
for a failed content proof on a diverged starting head.

Generated exceptions come only from the deployed GENCONFLICT committed-file
registry for the matching repository. Outputs rewritten relative to the replay
base must match regeneration from each replayed commit's merged sources, using
the registry's trusted-code checks. Verification copies raw Git blobs into a
temporary directory; it does not execute a branch-supplied registry or alter the
worker checkout. Unsupported trees and unavailable generators refuse coverage.
Without an installed registry, whole-patch equivalence remains available.
The closer runs the verifier with Python isolation and the owner deployment
environment. Its interpreter selection uses `HQ_PYTHON3`, then `AGENT_OS_PY`,
then `$AGENT_OS_DEPLOY_CHECKOUT/runtime/python/bin/python3`, with PATH `python3`
used only when none is configured. A configured interpreter failure never
falls back; generated coverage remains unavailable. Root selection uses
`AGENT_OS_DEPLOY_CHECKOUT` or the helper's ancestor installation, with
`--trusted-root <installed-policy-root>` available
for standalone use. The `policy` query supports inspection outside a Git checkout;
commit verification requires a checkout. Within a checkout both actions refuse
an in-worktree policy root. A missing `--trusted-root` value reports an explicit
argument error. The installed root's origin must match the repository under
validation. The installed registry classifier selects that repository's entries
and the verifier supplies the established identity when regenerating in the
originless archive. Missing commit objects are
fetched with three bounded attempts, retrying transport failures after 500ms
and 1000ms; permanent failures refuse proof immediately. DNS resolution, connect and
SSH/TLS handshake drops are transport failures; authorization failures are not.
The audit-base resolver reads the runtime `HAM_RUN_DIR/range.json`, with the
rendered dispatch directory as its fallback.
Required checks, the exact-head lease/CAS and primary-change checks still apply.

Conflicting duplicate identity trailers confer no direct hammer provenance,
regardless of order. Identical repeated identity values remain valid, including case variations. A replayed commit
with both `Worker-Class: hammer` and `Worker-Class: codex` therefore requires
independent content coverage rather than first-value or last-value selection.

The closer checks available dispatch ticket evidence before recording or charging
a new launch. The exact matching `AMA-PR-<N>` ticket confirms closer identity; a
`CONFLICT-PR-<N>-REBASE` launch is a separate owner. Its running or completed
status cannot become a hammer attempt or `failed-without-merge` outcome.
Previously misclassified launches with authoritative foreign-ticket evidence
are retired and their matching series/target/lifetime charge is refunded once.
Legacy records without `reviewedSha` use their head (or lease identity head) as
the series key; the refund still requires a matching ledger charge.
New output with unreadable ticket evidence retains an unreceipted `dispatching`
intent and pending lease for exact-key reconciliation; it cannot authorize another
spawn. Explicit foreign identities settle the new attempt as `no-dispatch` with
a superseded lease and the prior retry count. Legacy receipted records retain
their conservative charge until authoritative foreign-ticket evidence permits
a once-only refund. Ledger identity evidence takes precedence over CLI output. JSON and key/value CLI receipts both preserve ticket identity.
An accepted receipt promotes the existing pending lease to `dispatched`, retaining
its acquisition time and launch-request ID so later polls cannot launch a duplicate.
When updating this flow, keep the `hammer-dispatch` source projection in
`state-machines.json` current and run the lease-reconciliation and state-machine
tests; the projection fingerprint does not replace those behavior checks.

Agent-os follow-up: the conflict owner must preserve the original trailer block
on every replayed commit. Do not append a second `Worker-Class` identity or
replace historical `Reviewed-Head` with an unearned claim. Record a separate
rebase receipt binding repository, PR, reviewed SHA, pre/post-rebase SHAs, onto
base SHA, registry version, regenerated paths and patch-equivalence evidence.
The closer should independently verify that receipt; the receipt alone must
never grant review or merge authority. This repository recomputes coverage and
does not require that agent-os follow-up to preserve source-content safety.

After deployment, SRE confirms that the watcher restarted. On the next PR
rebased by a conflict owner after its final review, confirm that the hammer
merges it without a provenance-proof refusal or an operator hand-merge, and
that the conflict owner's completion consumes no hammer attempt.

### Dispatch configuration refusals (UNREGREPO-01)

`repo_unregistered` is a terminal configuration refusal for the current dispatch,
not transient capacity pressure. The closer persists
`dispatch-configuration-refused:repo_unregistered` as its closure blocker and
pages once per repository, across PRs, heads and watcher restarts. An operator
registers the repository using `hq repo register https://github.com/<owner>/<repo>.git`
against the same HQ root as the watcher. Code never registers it automatically.
The existing pending-lease reclaim backoff controls rechecks; a successful
dispatch clears the PR blocker. Configuration refusals release the pending
lease and consume no hammer launch credit. The repository page receipt remains
as a deduplication record; failed delivery retries on later observations.
When dispatch time is absent, the receipt uses the current timestamp so restart
deduplication still applies.
Other dispatch failures retain their existing classifications.

### Merged stacked base (UNREGREPO-01)

Before remediation or closure, the live base is compared with the repository's
live default branch. A non-default base that is the head branch of an
already-merged PR in the same repository records `stacked-base-merged` and posts
one retarget comment per PR. The operator or builder must rebase onto the
default branch and retarget the PR; the pipeline does neither automatically.
The daemon and hammer recheck before merging, including after CI waits.
Both record `deferred` for a stacked-base hold and release the merge lease,
allowing a later attempt on the same head after rebase/retarget recovery.
The hammer classifies the CLI's last non-empty output line so preceding
persistence warnings cannot turn `stacked-base-merged` into a read failure.
Unreadable base/history evidence holds with `stacked-base-read-failed` and
retries without claiming that a parent was merged. Fork branches with the same
name and closed-but-unmerged PRs do not establish a merged parent.
Local hold-store failures preserve the hold and defer comment delivery; initial
persistence failures log a warning for filesystem recovery.

## Final-round closeout recovery (FINALCLOSE-01)

A coexistence read timeout retains an owned snapshot refresh. Immutable proof
work continues in the bounded cache and a later eligible pass consumes it without
repeating reads. There is no second final-round timeout admission policy.
Background dispatch retains the per-PR queue, original decision and deadline,
then revalidates the live head and shared generation before launch.

HAMNOREREVIEW-01 keeps closure with the hammer. Publication first tries the
captured starting-base proof; if it cannot prove that base, the hammer assumes
responsibility from the last reviewed SHA, sets `HAM_BASE_HEAD` to that SHA and
publishes that full range before the merge predicate. It reuses the published
range rather than running a second probe that could discard responsibility.
If the fallback reviewed SHA is invalid or unavailable, publication returns 20
with a no-merge note and a `reviewed-head-unavailable` retryable lease-abort reason.
Head changes, failed validation and unreadable pending attestations release for
another hammer pass. They never request a review. Lease/CAS, required checks,
HAMINTENT and head-bound authenticated evidence remain mandatory.

The former LEASEDEFER-01 recovery leaf no longer requests reviews. Legacy
review-required stops release for hammer retry without waiting for a review;
real safety refusals remain held. Automated and ownerless recovery also select
hammer for current-head closer evidence. Already-rendered prompts invoking the
old handoff helper receive a terminal no-merge lease outcome for capped retry.
Historical handed-to-review records remain supported during rolling deployment.

Terminal launch evidence takes precedence over stale active worker status.
An open same-head PR without a terminal closing decision retries through the
existing cap: two charged dispatches per series, lifetime six. A final hammer
that exited without closing remains charged. A durable per-PR final-round
wait records the current head and latest blocker and pages after thirty minutes
without launch or head progress. Cap exhaustion shares that receipt across head
changes, so subsequent observations do not page again. Paging does
not grant merge authority or suppress remaining retry budget.
Immediate primary-change alerts use their own receipt and cannot consume this
final-round stall receipt. A successful launch resets the wait before checking
the stall deadline, including when dispatch succeeds on the deadline tick.
HAMCLOSEWAIT-01 also advances an existing final-round wait to a retained
running/starting closer's recorded launch or confirmed dispatched lease progress
(`updatedAt`, falling back to `acquiredAt`). Polling alone does not refresh this timestamp:
a closer with no progress for thirty minutes still pages. A future timestamp
seeds a new row at its first observation, but cannot advance an existing wait
until the timestamp is reached. Only running/starting retained dispatches supply launch progress;
stalled, blocked, unknown and succeeded-awaiting-audit-or-merged-signal holds supply none.
HAMCLOSEWAIT-02 credits a background dispatch while its process queue reports
it running, including its own pending lease. This provisional credit starts at
actual execution, excludes time queued, and lasts for the existing dispatch
timeout (15 minutes when absent). It preserves the original final-round clock:
an undispatched settlement resumes that clock and pages with the settled
reasons. An in-progress overrun pages once with `ama-closer-dispatch-overrun`,
`elapsed_ms` and `bound_ms`. Successful settlement credits the fixed launch
time. Background work logs “closer is launching” only when it carries actual
execution-start evidence; queued submissions and foreign or unconfirmed in-flight
leases without a valid progress timestamp do not emit that launch hint.
Inner lease and retriable-refusal observations use the shared final-round
wait wrapper, preserving the final-round clock and page receipt independently
of older bounded-wait rows.
Restart intent alone supplies
no progress. Other pending/uncertain ownership, held dispatches, exhausted
fallbacks, daemon failures and review handoffs retain their existing waits;
immediate pages remain immediate.

After deploy, SRE owns these checks:

1. Confirm the watcher restarted after deployment.
2. Verify the next final-round PR closes through a hammer, or pages once naming
   its head and blocker, within about thirty minutes under normal load and load
   above eighty. Confirm future-dated progress does not refresh an existing wait
   and retained stalled/blocked/unknown/succeeded-awaiting-signal dispatches preserve its original clock.
   Confirm running background dispatches use their fixed launch window, refused
   launches name their settled blocker, and overruns name elapsed time and bound.
3. Over the following day, confirm no operator hand merge was needed because
   final-round closure stalled.

## Deploy drain deferrals (DRAINDEFER-01)

Closer dispatch, drain-status reads and post-merge signal emission resolve HQ
from `dispatchContext.hqPath`, then `HQ_BIN` in the caller's execution environment,
then `.local/bin/hq` under the caller's absolute `HOME`. An unset, empty or
relative `HOME` uses the OS account home. If no absolute account home is
available, dispatch requires an explicit HQ path. A supplied environment is
independent of the watcher's process environment.

Drain refusal classification requires exit 6 and an anchored diagnostic; incidental
drain text and other exit codes keep their ordinary handling. Epoch metadata
preserves numeric, formatted and alphanumeric tokens. When autonomous execution
is disabled without an available live head, hint retirement uses the reviewed head.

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

Before ordinary admission resumes, the closer retires the drain scheduling hint
as `no-dispatch`, reason `drain-wait-ended`, so a new eligibility blocker uses
normal lane accounting. Hint cleanup is best effort and cannot refuse admission.
Other exit-6 diagnostics include dispatch preflight timeouts and worker-class
fallback refusals; these keep their existing transient/failure classification.


## Load-aware operational waits (LOADAR-01)

The closure-wait bound uses the existing load-aware helper with a 30-minute
nominal base. `AMA_CLOSURE_WAIT_BOUND_MS` replaces the base and scales identically.
Long budgets lift the helper's default one-hour absolute cap so the shared policy
can grant its full multiplier. Reviewer wall/idle/print/chunk budgets, dispatch
budgets, GitHub and ledger reads, status probes, lock waits and lease deadlines
use the same helper. Derived effective budgets and persisted merge-lease
deadlines are consumed once. The [inventory](load-aware-wait-inventory.md) records
base values and deliberately fixed exceptions. No new settings are introduced.

At the closure-wait bound, confirmed running/starting launch evidence from the
existing status read changes the notice to "still running after N minutes".
Pending reservations, unknown status and terminal success cannot establish
liveness. Immediate pages retain exhaustion wording. The thirty-second retry,
once-only page receipt, returned exhaustion flag and ownership behavior remain
unchanged. Load-scaled lease ages still retain confirmed live launches at any age.

After deployment, verify a slow live closer retains its owner and produces the
live wording at the effective bound; an unknown launch still produces exhaustion.
Use synthetic offline fixtures to verify multipliers and env overrides; no
configuration flip or migration is required.

## LEASEFAIR-03: progress-aware closer lease waits

Closers pass `--wait-by-progress` to `bin/merge-lease.mjs acquire`. The existing
900-second nominal wait is a no-progress interval; forward queue movement or
lease service restarts it, subject to a six-hour nominal ceiling. Both bounds
are load-scaled once and timer-clamped. Poll delays double from 250ms to a
fixed 15-second ceiling independent of host load; every sleep respects the
remaining budget. Holder-file changes interrupt sleep, with polling as the
best-effort wake fallback.
All roles share arrival order and dead-holder rules remain unchanged. LEASEFAIR-02's single retry holds its lease through at most `HAM_CI_RETRY_WAIT_SECONDS` (default/minimum 120) wall-clock seconds of CI;
its grant, renewal and release are included in the per-base history.

Inspect `data/merge-leases/<repo-slug>__<base>.history.jsonl` for the newest 4096
lease events, including PR, head, PID, role, timestamps and reason. Wait expiry
reports “lease wait exhausted behind PR …” with the observed holders. The run
keeps `merge-lease-wait-0.json` through `merge-lease-wait-2.json` beside the
procedure output. The deferred audit carries the same holders and wait reason.

After expiry the closer reads a fresh live head/check snapshot through the
shared closer check classifier. An open, exact, green head permits two in-run
retries, each re-entering admission. Continued green exhaustion remains deferred
with `leaseWaitExhausted: true`; the next pass retries without failure-counter
charges or deferral backoff. A moved head, terminal PR or non-green snapshot
cannot receive this green-exhaustion exemption. Final acquisition still requires
all existing base, review, required-check, audit and merge predicates.


HAMATTEST-02: when the shared rule returns `rereview-exact-head` and live
ownership is absent, the watcher immediately queues the exact-head review once
through the existing orphan request reservation. It records the decision's
reasons in watchdog evidence and logs. This decision takes precedence over
historical closer-tip identity and final-round ownership; unproven heads cannot
wait for a hammer that was never launched. Live/uncertain owners, terminal PRs,
drafts and operator holds retain their existing protections. Queue failures
remain retryable. After deployment, inspect an ownerless synthetic replay's
request marker and per-head evidence, and confirm pushed edges never satisfy
`exactHammerValidation`. No configuration, CI status or merge gate is added.

HAMATTEST-03 fixes the coexistence return order: an admitted head-bound exact-head
review decision visits the watchdog before a bounded closure wait can return. This
includes applying a background dispatch refusal. Live or uncertain ownership
still fences review; successful queueing reports `exact-head-review-queued`
and `closureOwner.owner=review`, preserving the wait reason and durable request
marker. A publication edge starting after an unreviewed intermediate head cannot
carry an older verdict; the exact-head review is the safe recovery in that case.
A complete bridge with unsettled live review evidence retains its review intent
as `selectedClosureOwner` through the wait wrapper. Both that intent and an
explicit `rereview-exact-head` decision must bind the current and reviewed heads
to the live candidate and review row. NXA-05 projects that shared workflow through
the bounded wait: a refused queue retains review intent, a discovered live hammer
retains hammer ownership, and unreadable or unclassified ownership retains closure
recovery. An overdue page does not substitute an operator hold. The watchdog's
existing ownership proof and once-per-head reservation still fence review. The rejected
verdict remains visible; only a new authoritative review or valid carried verdict
can settle it.
CEILINGOWNER-01 bounds this recommendation by the shared ceiling predicate:
an exhausted review budget belongs to the final hammer. A selected reviewer
whose capped admission refuses the head instead retains a contract-violation
wait and escalates through `needsOperator` at its existing bound.
Pending exact-head CI already records `required-checks-pending`, `resumeOwed`
and `resumeHead` in the hammer terminal audit. HAMRESUMEOWED-01 consumes that
receipt on each poll as described above. Neither that receipt nor pushed
provenance certifies CI or authorizes merge.

After deployment, SRE observes the next hammer that publishes and stops without
merging. Within one watcher poll it must merge or queue an exact-head review,
without manual rescue. Confirm the request marker and next owner, and that
suppressed auto-refresh plus stale-review-head refusals do not repeat.

## Closer credential refresh (HAMTOKEN-05)

All closer GitHub calls use `bin/metered-gh.mjs` or Node's shared metered
execution seam. `src/hammer-token.mjs` selects `HAMMER_LACEY_GH_TOKEN`, with
`MERGE_AGENT_GH_TOKEN` as the legacy fallback. The dedicated refresh command
takes precedence over a legacy static token.
It resolves the credential before
admission-cache lookup and rate-limit accounting, including when dispatch only
supplies a refresh command. Each invocation, including after a CI wait, runs
that variable's `<TOKEN_VAR>_REFRESH_COMMAND`, falling back to the launch
environment's `HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND`. The trusted command has a fixed
150-second timeout before load scaling (up to 900 seconds with the default
sixfold ceiling), clipped by any explicit caller deadline. Only allowlisted
authorization/identity refusal codes cross the diagnostic boundary; free-text
child diagnostics are discarded. After an actual throttle wait
it refreshes again immediately before execution and attributes the response to
that credential. Without a refresh command, the current token is used unchanged.

Node callers may pass an absolute Unix-millisecond `credentialDeadlineMs`
through the metered execution options. Each `session.prepare()` computes its
remaining allowance, including preparation after a throttle wait or a rejected
credential; no refresh starts after expiry. The option is consumed by the
credential session and is not forwarded to the child process. The no-merge
hold CLI supplies its shared attempt deadline and separately checks wall-clock
expiry immediately before each `gh` spawn, even when synchronous refresh has
prevented the JavaScript timeout callback from running.

The launch refresh command (`hq github-token refresh`) prints one
`export NAME=VALUE` line per variable, each value quoted as Python's
`shlex.quote` does (HAMTOKEN-06). The helper takes the token from the session's
entitled variable, falling back to `GH_TOKEN`; it also accepts a single bare
token line. Any other output is rejected as `failed (empty or invalid output)`
without echoing it, and every exported credential value is redacted.
Expiry comes from the selected token's `<TOKEN_VAR>_EXPIRES_AT`, falling back
to `GH_TOKEN_EXPIRES_AT` when the variable-specific expiry is absent.

Successful refreshes retain the latest token, expiry and exported values for
redaction in a process-local cache keyed by the credential environment object.
Later Node calls sharing that environment reuse the refreshed credential,
including refresh-command-only launches. The cache requires the same selected
variable, refresh command, launch token and launch expiry; changing any of those
inputs invalidates reuse. It does not mutate launch or ambient credentials,
share tokens across environment objects, or persist across processes. Separate
shell CLI invocations therefore refresh independently. A refresh without expiry
clears the cached expiry rather than inheriting the previous token's timestamp.

The refresh before a call is an optimisation. When it fails and the session
already holds an entitled token (from `HAMMER_LACEY_GH_TOKEN`,
`MERGE_AGENT_GH_TOKEN` or an earlier refresh; an ambient `GH_TOKEN` does not
count), the call proceeds with that token unless the refresh returned an
allowlisted authorization/identity refusal, which stops immediately. The process
writes one warning to stderr per failure streak, naming only the outcome:
`hammer-token: warning: proactive entitled token refresh failed (...); continuing with the held token`.
That warning means the refresh command is broken while the held token still
works; repair the launch refresh path before the held token expires. A successful
refresh re-enables the warning for a later failure. Without a
held token the call still fails before GitHub. When the held token's
`<TOKEN_VAR>_EXPIRES_AT` (ISO-8601, from the launch environment or the last
refresh) is more than ten minutes away, the proactive refresh is skipped.

Audit publication, gate-cap closing status and pushed-attestation preflights also
accept a refresh command alone: `HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND`,
`MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND` or the generic launch fallback. They do
not require a pre-minted token. `bin/hammer-context.mjs` explicitly enables
hammer token management for history reads as well as the initial PR snapshot,
including when it runs before inputs export `HAM_ROOT_DIR`. Other Node helpers
using `execGhWithRetry` reach the same refresh/retry seam through
`meteredExecFile`; they do not independently wrap it. Automatic closer detection
requires `HAM_ROOT_DIR` plus a hammer/legacy token or its refresh command; a
generic launch refresh command alone requires explicit `hammerToken: true`.
Closer shell `ham_gh` wrappers use `exec-hammer` to set this marker explicitly.
Service/reviewer calls with only `HAM_ROOT_DIR` and generic launch refresh retain
their own credentials.

A 401 or `Bad credentials` response forces one more refresh and one retry of the
same call. That forced refresh must succeed; it has no held-token fallback. A second rejection reports that refresh succeeded but the retry was
rejected; unavailable, failed, empty or invalid refresh output reports its own
outcome. Closer failures never invoke the watcher's broker refresh path. Token
values are redacted from returned output and errors. Use `ham_gh` and `ham_pr`
from the closer inputs; do not copy a launch token into a long-lived shell
variable or print it while diagnosing a wait. No configuration change is needed.

Binary output is redacted by matching token bytes without decoding the buffer;
unrelated bytes remain unchanged. Cancellation handlers are removed after each
child attempt, including before an authentication retry.

Cross-user finding disputes refresh in the worker account immediately before
`sudo -A -H -u` invokes the database owner. Only the resolved static credential
is forwarded using `env`; entitlement tokens and all refresh commands are
explicitly removed from the owner's child environment. No `sudo --preserve-env`
or `SETENV` permission is required, and caller-provided commands never execute
as the database owner. This one-shot handoff places the token in the `env`
arguments; never print the command array or enable shell tracing.

Closer Git authentication uses `bin/hammer-git-credential.mjs` (HAMGITTOKEN-01).
The controller installs this helper in its child's inline Git configuration,
resetting inherited credential helpers. `ham_git`, bounded verify-head fetches,
API-publication fetches and history reads use the same helper through
`hammerGitOptions`. Direct descendant Git operations, including `ls-remote`
and submodule network reads, inherit it as well. Repository remotes and host
credential stores are not changed.

Each HTTPS GitHub credential request runs the existing entitled refresh command
and parses its result with the same parser as API calls. Git never receives a
launch or minted token in its environment or arguments. The helper mints
the fresh token in memory and passes it through Git's credential protocol pipe;
`store` and `erase` persist nothing. Git tracing is disabled in this environment.
Do not enable shell tracing or print the credential protocol. Unlike the API
optimisation above, Git always mints when asked, regardless of a held expiry,
and never falls back to a held token when minting fails. No credentials, scopes,
configuration keys or merge authority are added.

A missing, failed, timed-out or malformed refresh reports the fixed reason
`git-credential-refresh-failed`; refresh stdout, stderr and command diagnostics
are discarded. The Git wrapper returns exit 76 and the phase retains that
reason rather than `merge-lease-base-read-failed`. The existing
VERIFYHEADTRANSIENT-01 classifier records a deferred infrastructure abort,
retains the closer retry owner and releases a held merge lease through its
existing retryable-abort path. Publication preserves any already-published
head and its provenance before stopping. Authentication rejection after a
successful mint remains a Git transport failure. The bounded fetch retains its
load-aware deadline, transient retry and SIGTERM cleanup before escalation.
Rebased-head submodule synchronization also uses the classified Git wrapper,
under its existing 120-second timeout, so mint failure retains the retryable
reason before lease release. API commit publication runs only with
`HAM_COMMIT_PUBLICATION_ONLY=1`; its known-published-head branch records the
pushed attestation, exports both head SHAs and retains the no-merge provenance
note before stopping on scratch refresh failure. Ordinary audit publication
does not call the API commit publisher.

After merge, SRE floats the owned submodule and bounces the relevant processes.
Acceptance requires a closer run exceeding one hour whose verify-head base
fetch succeeds, followed by no `Invalid username or token` in subsequent
`fetch-base.stderr` files. Offline fixtures simulate token age and verify that
base fetch, push and remote probes mint independently without leaking tokens
in arguments, environment dumps, remote URLs, output or written fixture files.
This change does not itself perform that live receipt.

Non-credential failures retain their original code, signal and status. Returned
output and errors still redact inherited token values using the iterative,
cycle-safe error walk (HAMREDACT-01).
The original failure path was post-publication fetch timeout -> the Node
`execFileSync` error's self-referential `.error` -> token redaction -> stack
overflow -> nontransient publication failure. HAMREDACT-01 fixed the self-cycle;
the full offline publication CLI regression now also pins exhausted retries,
reset/tree failures, bounded diagnostics, exact-head provenance and no fallback
push or new review. Both synchronous and asynchronous metered callers share
this redactor. Sibling audit: metered `finish`/`finishSync` only inspect scalar
error fields; publication's library and CLI catches share the bounded formatter.
Local scratch Git calls capture stderr rather than letting `execFileSync` echo
it again before the structured result. Outbound-body filtering rewrites text,
not error graphs. Tokens never enter persistent shell assignments, Git argv or Git configuration. Ordinary
non-hammer Git execution remains outside this opt-in credential path.

## Merged completion head identity (MERGESIGNAL-01)

A `merged` build-completion row proves merge only when its `head_sha` equals
the reviewed head before advancement, or only the target head after advancement.
The shared closer reader applies this rule to dispatch, lease reconciliation, and terminal-retry
recovery. Head comparisons trim whitespace and normalize hexadecimal casing.
Dispatch probes only the active target after advancement; an obsolete
reviewed-head signal is disregarded and cannot finalize the lease as succeeded
or suppress hammer dispatch for the target. There is no reviewed-head fallback.
Missing or foreign heads follow the absent-signal path, including normal producer-evidence checks;
they cannot establish successful merge.
Mismatches log `ama_closer.merged_signal_head_mismatch` once per repository,
pull request and expected head per process, with completion identity fields.
The `expectedHeadSha` diagnostic field names the active comparison head: the
reviewed head before advancement and the target remediation head afterwards.
Authoritative live merged state and terminal audit evidence retain their
existing behavior.

## Daily non-blocking findings batches (FINDINGSBATCH-01)

The final posted review's non-blocking findings enroll in the existing review
store when the PR is marked merged. With `strict_mode: false`, the ordinary
non-blocking-only daemon lane additionally requires durable exact-head/body
capture before its merge attempt. Capture failure returns a retryable
`findings-capture-pending` hold, without dispatching a hammer. A handed-to-review
lease respects this policy too. Strict mode on retains its existing hammer path;
all exact-head, required-check, lease and execution-switch gates still apply.

The watcher performs one successful asynchronous sweep per UTC day. A failed
startup (for example SQLite lock contention) or a fleet-stop interruption retries
on the next poll without advancing the UTC deadline; claimed batches retain their
dispatch keys. An in-flight sweep fences overlapping ticks. Claim/dispatch errors remain
durably recorded and fenced for the next daily sweep; settlement errors retry hourly. It dispatches one
normal-priority remediation worker per repository/area, using existing classes
and the existing `hq dispatch` transport. No cron, CI gate or config key is added. Hourly settlement-only passes collect worker outcomes and
observe batch PR merges without claiming new batches or dispatching workers.
Dropped findings retain no result PR reference.
Publication's `hq dispatch status` and keyed launch probes use a 30,000 ms
read nominal, scaled once through the existing `adversarial.reviewer.load_aware`
settings (180,000 ms at 6×, 600,000 ms at the configurable 20× maximum).
Publisher provisioning retains its separate 900,000 ms nominal budget.
The ticker fences overlapping passes until all batch workers finish: a hung
probe delays the entire pass and subsequent hourly settlement, including other
repositories. One publication can incur up to three sequential read bounds,
the 240,000 ms decision handoff, and one dispatch bound, plus GitHub reads and
other batch work. At 6×, those probe/handoff/dispatch budgets total 103 minutes;
at 20×, they total 334 minutes. These are per-publication budgets, not a whole-pass
deadline; workers run with bounded parallelism and may process multiple batches.
Timeout, signal and output-limit failures name the probe and cause in the
watcher log. Timeout diagnostics include the effective bound. Network
failures, timeouts and signals keep the batch pending for later collection
without spending preparation attempts. A probe whose output exceeds its cap
records `output exceeded limit` in the batch error.
Collection retries incomplete outcomes JSON locally. If it remains malformed
after preparation ends, collection records `batch-outcome-invalid-json` for
the existing timeout and custody-based release path. A launched batch with a
legacy settlement JSON error verifies terminal preparation before returning to
its original settlement path. Once numbered outcomes are valid, the collector
clears the legacy error and skips further preparation probes. A single valid
marked branch PR recovers a missing artifact PR number/head atomically, then
follows numbered settlement without needing a surviving publisher. Empty or
malformed GitHub or HQ preparation-status stdout, and literal `null` from a
GitHub publication read, log the operation and byte count and retain batch
custody. Definitive failures during legacy recovery
follow the ordinary release rules. Malformed publisher intent JSON records
`batch-publish-receipt-pending` and fences resubmission. Malformed decision
supersession stdout, including empty output or literal `null`, defers the
bound lifecycle operation to the next collection pass and preserves the stored
batch error and attempt counts. Strictly past the batch timeout, the collector
records `batch-publication-read-malformed` in `hold_json` for operator attention.
Non-applied outcomes settle without
GitHub. For applied outcomes, collection reads `state,mergedAt,body,headRefOid`
with `gh pr view` using only `outcomes.json`'s PR number in the batch repository.
The GitHub transport backs off on transient failures. If its retries are
exhausted, collection keeps the batch pending for another pass. Applied
findings require a merged batch PR or an open PR with a current-head review
attachment. Both require the exact batch ID on a marker line, which accepts
whitespace, bold and HTML-comment wrappers. Valid manifest and marker evidence
clears prior errors while the PR awaits attachment or merge. Missing or foreign
markers and unreadable PRs leave the findings unresolved.
See [the store contract](data-model/review-findings.md#non-blocking-backlog-findingsbatch-01)
for outcome validation and restart fencing. Preserve batch artifacts until their
outcomes are collected. An incomplete batch stays fenced and visible for repair.

After deploy, the SRE session verifies capture on three merged PRs with
non-blocking findings. Only then, following the operator's “Off once capture
lands” decision, it backs up host config, sets
`roles.adversarial.merge_authority.strict_mode: false`, and bounces the watcher.
The next day's batch PRs must exist, and every captured finding must eventually
be applied or dropped with a reason. These are deployment activities; source
changes and offline tests do not alter host configuration or services.

## Docs-only daemon merge (DOCSFASTPATH-01)

The watcher classifies docs-only PRs before review admission. All changed paths,
including rename sources, must be Markdown or images under `docs/`, or inert
evidence files under `docs/postmortems/evidence/` at any depth with extensions
`.json`, `.txt`, `.yaml`, `.yml`, `.diff`, `.patch`, `.log` or `.csv`.
These evidence extensions elsewhere, executable files, instructions, prompts,
personas, identities, config outside the evidence directory and any path outside
`docs/` keep full review. Paths containing `.` or `..` segments are excluded.
Instruction filenames and excluded directory names are matched case-insensitively.
Uncertain/empty/capped inventories retain full review. No label is needed.
`request-review` or the existing operator `retrigger-review` request opts out;
native requested reviewers/teams and `fast-merge-veto` also select full review.
The former broad `fast-merge:docs` authorization is retired.

Required checks must be green on the exact head. The watcher publishes the
existing gate context as a docs waiver, then uses the ordinary daemon lease and
merge predicate. That context certifies the review waiver; external CI and
mergeability remain separate gates. A live review request withdraws the waiver
with a pending status before returning to full review, including requests already
visible at poll admission or classification. A failed withdrawal retains the
fast-path wait for a later retry; it does not hand off with a stale green waiver.
Unsettled CI evidence and GitHub's `UNKNOWN` mergeability keep the waiver and
retry on the same head. A settled CI failure or definite mergeability refusal on
that head withdraws the waiver before ordinary review admission, where a first
pass can run with red external CI. While the exact-head withdrawal receipt is
current, later polls continue ordinary admission even if reviewer routing has
to wait. An explicit review request preserves an existing withdrawal receipt
for that head. The gate record retains `docsFastPathWithdrawn: true` when
queued or running review status replaces the withdrawal reason. Nullish reviewer
fields and assignment followed by a routing reset therefore keep ordinary review
admission on that head. Legacy pending withdrawal reasons remain readable.
See the [gate record contract](data-model/adversarial-gate-status.md).
A new head is classified independently.
Under the lease, each attempt revalidates live classification, review requests,
exact head, required checks and merge eligibility before signing/recording.
A base tip advance is accepted after classifying the new immutable base/head
range; a changed base branch invalidates the base-scoped lease. It records kind
`docs-fast-path` as the existing `ama-daemon` merge authority immediately before
the merge transport attempt, with
`policy=DOCSFASTPATH-01`
through the existing signer and canonical ledger before merging. Ledger delivery
failure defers without a reviewer or closer; repeat delivery reuses and verifies
the existing signed head record. The watcher executor preserves the child stdin
needed to send the signed payload. Delivery errors await child completion when
termination succeeds. A missing/invalid stdin or synchronous delivery failure
without a terminable child fails immediately; later subprocess rejection is
still observed so it cannot escape as an unhandled rejection. Failure diagnostics
retain the exit code (including numeric zero), signal and a redacted stderr tail
capped at 2,000 characters. Reformatting a record error at the daemon boundary
retains one diagnostic suffix rather than duplicating the code and stderr.
The per-head audit permits three failed record attempts, with 60-second then
120-second backoff. Repeated polls and watcher restarts retain this budget.
After the third failure the head parks as `attestation-record-retry-exhausted`
with `needsOperator`; parked/backoff ticks neither acquire a lease nor append
audit rows. A new head starts a fresh budget. Queue scheduling cannot reset it.
If the retry audit cannot be read, the attempt defers as
`attestation-retry-state-unreadable`; failed failure-audit delivery defers as
`attestation-failure-audit-unavailable`. The AMA audit records closure authority
`docs-fast-path` and the latest eligible classified base/head at terminal
settlement. Recording authorizes an attempt; a later transport failure can still
leave an unmerged head with an attestation, and retry must revalidate the live
gate before reusing it. The merge kill switch and the
remaining merge authority gates still apply.

Deploy the companion signer/ledger migration before this daemon change. No new
configuration or CI gate is needed. SRE then observes the next three docs-only
PRs: each should merge within about ten minutes of green checks, with no reviewer
pass or closer and a recorded docs-fast-path attestation. Observe one PR with a
non-`docs/` change taking the ordinary review path. These are post-deploy checks;
source tests do not claim live acceptance.

Runtime cost: one compact immutable compare per newly observed base/head pair; unchanged classifications are bounded in-memory cache hits.
Eligible merges reuse daemon check/lease/audit reads and refresh PR metadata
under the lease. Discovery reuses its existing REST supplement for base identity
and review requests; the CLI fallback also preserves requested users and teams.
Incomplete identity retains full review. Branch protection uses the existing six-hour cache. Signing and
recording occur only after checks are green and a lease is held. No process, timer,
CI job, per-tick scan or configuration key is added.

### Recovery deployment boundaries

Deployment restores the daemon's automatic reconciliation, including legacy absence settlement with its existing retry refund and lease deferral, and exact-key receipt recovery. The prior missing-column failure prevented those paths. Inspect affected intents before activation; an operator dry-run does not pin or freeze subsequent daemon reconciliation. This source change itself performs no live settlement.

Canonical identity and unidentified-row absence guarantees for closer recovery apply to PostgreSQL. The legacy SQLite ticket reader requires projected ticket/head columns: a producer-shaped SQLite ledger without them remains fenced/unsupported for ticket-wide recovery; do not interpret its unreadable result as absence. SQLite ledgers with projected columns do not supply the PostgreSQL unidentified-row guarantee.

Before deploying, verify the configured reader can SELECT launch_requests, launch_request_logical_job_claims and worker_runs, with ticket_ref and launch_request_id on claims and task_key and launch_request_id on worker_runs. Missing privileges fail closed; do not omit existing linked evidence to turn a failed grant into an apparent absence. Required CI discovers native PostgreSQL tools through pg_config --bindir or PATH and fails if unavailable. Each payload and lineage document is expanded once per candidate row into small typed identity fields; the legacy whole-table pre-16 text fallback still scales with row count and remains an explicit operational limit.


## One successor policy after deletion (NXA-07)

`nextAction(snapshot)` owns selection for all adopted closure consumers.
Compatibility owner/rescue outputs and no-progress scheduling project its
chosen action, actor, deadline and queue intent. A new reason is diagnostic
evidence, never an admission registration. Background preflight revalidates
PR facts and replaces the generation; it does not refuse repair independently
because mergeability is UNKNOWN. Deterministic safety restrictions retain
priority over CI/conflict repair.

Removed: the legacy closure/rescue tables, repair reason allowlists,
final-round resume/grace selection, daemon decline route classifiers,
and independent automated/orphan/no-progress eligibility. Retained: pure
merge predicates and structural restrictions, semantic reversal and content
proof, strict/domain and terminal hammer judgement, arming, HCP/identity,
exact-head required checks/protection, lease fencing, claim/idempotency,
terminal no-merge reconciliation, bounded retries, immutable caches/history,
wake delivery, drain observations, queues and external class-cap diagnostics.

The shared adapter matrix and handoff smoke use fabricated evidence only.
Operator/SRE acceptance still requires each earlier caller's first live hammer
observation. Missing organic evidence remains pending and is not a runtime
refusal. No worker production action is part of this change. After deletion,
rollback restores prior source revision `4d06237c`, including its matching
owner declarations and tests; there is no second permanent policy switch.


## Conditional hammer PR reads (QCP-08)

`fetchHammerPr` (`src/hammer-pr-read.mjs`) reads the PR, its head's check runs
and its commit statuses with `gh api <path> -i`, and keeps each URL's ETag with
the body it came with. Later reads send `If-None-Match`. A `304` returns that
stored body; gh reports a 304 as a non-zero exit with the headers still on
stdout, and the reader handles both forms. GitHub does not charge a 304 to the
primary rate limit, and the existing meter still records the 304's own
`X-RateLimit-*` headers. A PR read that names a new head drops the old head's
check and status entries. Any answer other than 200 or 304 drops that URL's
entry, so the next read is unconditional. An ETag outside the quoted-token
shape is never stored or sent. Output without an HTTP envelope is treated as an
unconditional 200 with no ETag.

The hammer starts `bin/hammer-pr-read.mjs` as a new process for each poll, so
inside a hammer run (`HAM_RUN_DIR` set) the entries live in one private
`pr-read-etags-<hash>.json` file per PR in that run directory, written
atomically with mode 0600. A failed write only costs a full read on the next
poll. Other callers, such as the watcher's low-budget closing tick, keep entries
in memory for at most 64 PRs. Decisions are unchanged: a 304 body is the same
representation GitHub would have returned with a 200. The poll cadence and the
number of `gh` children per poll are also unchanged.

## Worker process census contract

A mandatory controller needs read-only PID, PGID, zombie status and birth data
for its isolated shell group before releasing the readiness pipe. On the
reference macOS boundary `/bin/ps` is a setuid executable whose execution is
refused even though native process identity reads are available. Operator-shell
`ps` success does not establish worker capability. Keep the worker sandbox.

`src/controller-process-census.mjs` invokes its adjacent stdlib-only Python
helper with `-I -B`, using the existing `HQ_PYTHON3`, then `AGENT_OS_PY`, then
`python3` interpreter contract. Provision that executable in the declared worker
boundary. Darwin reads one kernel-filtered `kern.proc.pgrp.<pgid>` sysctl
snapshot of 648-byte `kinfo_proc` records, the PID/PGID/status/start time `ps`
itself reads, so `ps lstart` and the census agree to the second. Unlike per-PID
`proc_pidinfo(PROC_PIDTBSDINFO)` reads it has no same-user check, so a member
running a setuid tool (load-aware timeouts run `ps` inside the group outside a
sandbox) stays readable. Owner assertion uses `os.getpgid`.
No argv/environment census, setuid helper, root daemon, new controller API or
permission exception is required. A refusal names the helper, interpreter and
errno on the controller's stderr and states that no operator
process-introspection change is needed; the receipt keeps the errno code. Other platforms retain the existing `ps`
provider. The two-second probe timeout, 1 MiB output ceiling, controller grace,
ledger adapter, launch ownership and lease-generation fences remain in force.

QCP-08: a controller round starts the helper once in `serve` mode and sends one
`group <pgid>` request per tick, instead of starting a new Python child every
tick. Each request is a fresh kernel read; no answer is cached or replayed, so a
group signal is still gated on that tick's census. A timeout, helper exit, errno refusal, unsolicited output or malformed reply
rejects the census (`ETIMEDOUT`, `exit N`, the errno name, `EMALFORMED`).
The failed helper is retired, including if it exits or errors while idle.
A validator request arriving during a census is judged by the next census.
Owner assertion (`getpgid`) retains the one-shot helper; other platforms retain
per-tick `ps` reads.

CENSUSEIO-01: explicit `EIO`/`EINTR` and successful snapshots containing an
embryonic start time or a mismatched group are re-read with fresh buffers.
Backoff starts at 10ms, doubles and caps at 200ms. One monotonic deadline spans
all retries and `ENOMEM` growth. The caller sizes the nominal two-second kernel
budget once using `loadAwareTimeoutMs`, capped independently at 40 seconds.
A persistent helper freezes this budget for its lifetime; one second of unscaled
transport slack lets exhaustion metadata arrive before the caller times out.
No argv, environment or partial snapshot data leaves the helper.

Persistent transient failures return errno, `retryable: true`, actual `attempts`
and `elapsedMs`; one-shot stderr uses `retry-exhausted=N elapsed-ms=N` tokens.
Adapters retain `censusAttempts` and `censusElapsedMs` (legacy exhaustion tokens
remain readable). Permission denial, missing errno, malformed buffers, invalid
PID/microseconds and exhausted buffer capacities still refuse immediately.
Every successful retry must pass full snapshot validation.

After readiness, the controller tolerates failed census requests until three
consecutive failures or a load-aware nominal ten-second window is exhausted,
whichever occurs first (an admitted request may finish beyond the window).
Pending validation and merge gates wait for a fresh readable census. Separate
cancellation, launch termination and controller timeout still stop the round.
An unreadable result never grants group-signal, validation or drain authority;
a required stop signals only the direct child until group ownership is proved.
The receipt retains `reason: process-probe-unreadable` for classification and
adds structured `reasonDetail` with `requests`, kernel `attempts` (one when
unreported), `elapsedMs` and `lastErrno`. `censusFailure` retains the latest failed
series even after recovery. Lease-release and identity rules are unchanged.

`controllerGroupSnapshot` forwards an injected `execFileSyncImpl` to the native
helper on Darwin as well as to `ps` on other platforms. Invalid helper argument
counts, non-integer identities or identities at or below 1, and unsupported operations emit only
`controller census: EINVAL` on stderr and exit 2; the JavaScript caller retains
`EINVAL` as the refusal code.

An unavailable interpreter/library, permission denial, malformed output, partial
ABI read, inconsistent PID/PGID/birth or saturated bounded enumeration refuses
proof. Exited members are absent from the snapshot; zombies are excluded.
A successful empty group census requires the shell exit event before quiescence.
After lost evidence, only the live direct child can be signaled; unknown drain
retains the receipt and lease for canonical teardown. Do not use another harness,
a copied `ps`, sandbox relaxation, or live queue/lease edits as recovery.

Run the offline `controller-process-census` and `hammer-controller` fixtures in
the inherited worker boundary. They create private launch rows and lease files;
no production controller/lease is used. Record actual-provider readiness and
assert-owner, exit 0/7, TERM-ignoring descendant cleanup after shell exit,
unrelated-group preservation and initial provider-denial refusal. See
[the RCA](validation/lac-2108.md). Source merge and normal submodule adoption do
not prove a running worker has loaded these bytes. The runtime owner separately
records a new organic worker's loaded revision, launch-bound registration,
readiness, exact-head validation result and full-group drain/generation-fenced
lease release. Existing `smv-handoff` smoke is unchanged. No restart, enrollment,
live fault injection or production acceptance action is authorized by this fix.

## Truthful launch outcomes and incident scheduling (LVR-02)

Hammer and closer launches pass `hq dispatch --required-outcome terminal-audit`;
remediators pass `--required-outcome push`. Normal terminal audit writes bind
`HQ_LAUNCH_REQUEST_ID`. Before any read, the hammer exports the trusted dispatch
identity from its prompt. Context/base-head failures, fatal credential refresh
failures and rendered phase refusals write the existing local AMA audit with
`failed-without-merge` and a fixed reason. For a manual refusal before the first
GitHub call, run the deployed `bin/hammer-terminal-audit.mjs --final early-refusal`
with that identity exported before exiting; the run is ending, so `--final` also
records its `terminal-stop` progress receipt. Audit writes need no network or lease.
Repeated manual reports without `HQ_LAUNCH_REQUEST_ID` retain the first unkeyed
early-exit reason per repo/PR/head; distinct launch IDs retain separate attempts.
Do not put credential values or raw command errors into a reason.
Audits without `--final` write no `terminal-stop` progress receipt. Only the closer's last
command on a run that is ending, `bin/hammer-terminal-audit.mjs --final <reason>`,
records it; the supervisor ends a run that keeps working after that receipt.

An open PR without a terminal close audit is observed as failed with
`failure: no_work_done`; the compatibility outcome remains
`hammer-exited-without-close`. The existing bounded retry refund is unchanged.
A confirmed no-merge audit records failure too. Unknown PR or audit evidence
retains ownership for the existing bounded observation path. This changes no
merge authority and never requests another review of a hammer head.

A PR body carrying `<!-- deploy-incident:v1 id=incident-1 -->` supplies a
scheduling hint. Review admission honors its existing timeout, aged-wait and
wake protections, then serves incident PRs before ordinary lane work. Merge
waiters retain reservation lifetimes, ready-time rules and holder exclusivity,
then use incident-first FIFO across roles. Old unmarked records keep FIFO order.
The hint grants no authorization.
The lease CLI warns and continues without the hint when `--pr-state-file` is
unreadable or malformed. Daemon admission uses the live body first, then the
candidate's body, prBody or nested subject body when the live body is absent.

After normal deployment, the operator observes plan assertion
`lvr-02-review-required-outcome` once; it remains pending (75) until the deployed
closer includes the required-outcome contract. No config flip, host restart or
manual live dispatch is part of this change.

LVR-02 deployment order: the companion App Contract endpoint must forward
`required_outcome` before deploying the review-service SDK consumer. Both SDK
and direct remediator transports then require push evidence. This uses the
existing endpoint and worker-pool outcome judgement; no new dispatcher or store
is introduced. Source changes authorize no service restart.

## Queue-v2 hammer handoff (MRQ-21)

This is the queue-v2 rule beside the legacy two-path rule (hammer common path,
daemon inline merge; see `docs/STATE-MACHINE.md`). Legacy lanes are unchanged.

| Step | Owner | Result |
|---|---|---|
| Dispatch | `maybeDispatchAmaCloser` | Ordinary hammer prompt, phases and `decision-only` / `terminal-audit` launch. Bootstrap inputs add `HAM_FINALIZATION_EXECUTOR=queue-v2`, the route generation, the installed handoff argv and the closer worker identity. A durable admission for the head suppresses dispatch (`queue-handoff-acknowledged`). The dispatch result reports the queue entry for both clean reviews and hammer handoffs. |
| Close | `bin/hammer-close-controller.sh` | Publish, verify-head and exact-head audit as before, then `bin/hammer-queue-handoff.mjs`. No CI wait, predicate or merge. |
| Handoff | `src/finalization/hammer-queue-handoff.mjs` | Re-reads the live PR (open, head equal to the attested head). Builds a request bound to repo, PR, head, closer launch and the review-proof digest (reviewed head plus the audit published for the exact head). Writes `queue-handoff-request.json` in the run directory and runs the installed command with that path. The receiver accepts request files up to 1 MiB. |
| Confirm | same | The reply is not evidence. The durable `finalization_queue_handoff` receipt must carry this head, launch and review-proof digest, and the queue entry must be confirmed (`confirmQueueAdmission`). A retried launch replays an existing admission without a second delivery. |
| Terminal audit | same | `superseded` attempt, reason `queue-handoff-admitted`, with entry/ack ids and the digest. This satisfies the launch's `terminal-audit` required outcome. No closing comment is posted. |
| Merge | queue executor | Admission, live re-validation, exact-candidate checks and an expected-head squash merge under the lane fence. Transient failures park and retry the same entry. |

The receiver accounts for every applicable finding. It requires an exact-head
fix or verified withdrawal for blockers and enforces non-blocking coverage
under the default strict policy. With `strict_non_blocking_remediation: false`,
an advisory without a verified fix can be recorded as `deferred`, linked to
the authenticated audit and original finding. It receives no fix credit.

Stops: `head-changed`, `already-merged` and `pr-closed` are world facts (exit 20;
a moved head starts a fresh review lifecycle and is never re-hammered from the old
head). `queue-handoff-unadmitted` and `queue-handoff-failed` are infrastructure
deferrals (exit 75; same-head re-drive under a fresh lease). Nothing merges on any
stop.

**Composition.** `dispatchContext.queueCloser.hammerHandoffCommand` is the installed
command's argv (absolute `argv[0]`, never a shell string). It receives the request
path as its last argument, must submit the complete schema-version-1 handoff
through `createQueueCloserComposition(...).handoff(input, {routeGeneration,
deadline})` with a trusted evidence adapter (which must recompute the review-proof
digest from the live audit with `hammerReviewProof`), and print the acknowledgement
JSON on its last stdout line. Without it, migrated lanes refuse closer dispatch with
`queue-closer-composition-unavailable`. This source change installs no command,
evidence reader or route; activation stays with the canary procedure.

Queue input rendering requires a non-empty closer worker ID and worker class.
An unavailable identity refuses dispatch before launch, rather than failing
after remediation at handoff admission.

Verification after deployment (read-only): on a queue-v2 lane, a hammer launch's
close result reads `queue-handoff-admitted`, its AMA audit is `superseded` with that
reason, `finalization queue receipt` shows the entry, and the executor's merge
receipt names the same head. On a legacy lane, the close result still reads
`merged` or a registered stop.

## Per-lane finalization routing (MGQ-08)

The sole selector is `roles.adversarial.merge_authority.lane_routes`, default
`[]`. Each record requires exactly `repository`, `base`, and `executor`:

```yaml
roles:
  adversarial:
    merge_authority:
      lane_routes:
        - repository: example/review
          base: main
          executor: queue-v2
```

This is an example, not a production configuration change. Repositories are
case-insensitive full names; short Git branch refs preserve case. Duplicates
(including differently cased repository names), invalid refs, missing fields,
unknown fields and executors other than `legacy`/`queue-v2` fail validation.
An absent lane uses `legacy`; another base or repository is unaffected. Python,
Node and the shell's delegated Python loader enforce the same contract. The
existing `autonomous_merge_execution_enabled` brake remains independent; routing
never waives eligibility, current-head review, holds, complete checks or identity.

`resolveLaneRoute` is the shared resolver. `routeFinalizationWriter` protects the
clean daemon and the closer's certified-head inline writer. The rendered hammer
merge command uses `bin/legacy-lane-write.mjs`, preserving the existing entitled
metered transport, arguments and output. The installed clean producer and
hammer receiver enter the existing FIFO. A missing admission callback returns
`queue-composition-unavailable`. For a matching queue selector and durable
route, the watcher advances the FIFO under the owner fence. A queue-v2 lane
dispatches the ordinary hammer, whose controller hands off its attested head.
Before transfer, verify the loaded watcher and the required adapters through the
[whole-lane canary procedure](finalization-queue-canary-runbook.md). See also the
[queue-v2 hammer handoff](#queue-v2-hammer-handoff-mrq-21).

The native `bin/legacy-pr-write.mjs` wrapper resolves the live PR identity before
entering `runLegacyLaneWrite`. It uses a metered, owner-aware PR REST read scoped to
the requested repository and number. The response must identify that same base
repository and PR number, an open state, a valid head SHA and a valid case-sensitive
base branch. When the caller specifies `--head`, the observed SHA must match it.
The read consumes the existing load-aware 5-second evidence budget (30-second
ceiling) and passes cancellation and remaining time to the GitHub transport.
Malformed or mismatched identity (including a renamed/transferred repository's
redirected response) refuses with `malformed-or-mismatched-identity`; a valid
closed/merged PR or a different requested head refuses with
`terminal-pr-or-head-changed`. Both are temporary-failure exit 75 at the CLI.
Unreadable or expired evidence ends the invocation before the lane writer starts.
Admission is deliberately non-urgent by default: this wrapper accepts arbitrary
legacy commands and cannot establish closure eligibility. A library caller's
existing budget scope, including closer urgency, is preserved. The standalone
CLI defers below the normal floor instead of spending the closer reserve.
For external owners, this wrapper selects the installation token before starting
the identity evidence budget. Cross-owner token selection uses the shared
per-role/owner single-flight mint; its separate broker timeout covers headers and
body for each configured broker URL. The initial handoff requires known lifetime
covering the selector's 15-minute refresh skew plus the identity-read budget, so
the metered identity read can reuse the prepared cache entry. Broker failure is an owner-token auth outage,
separate from an identity evidence deadline. Other direct identity-reader callers
can still charge selection to their evidence budget; their cancellation is
rechecked after the shared mint before launching transport.
The source credential is `MERGE_AGENT_GH_TOKEN`, then `GH_TOKEN`, then
`GITHUB_TOKEN`. Only a non-empty `MERGE_AGENT_GH_TOKEN` explicitly selects
merge-agent; otherwise the shared selector infers the recorded service or reviewer
role and refuses unknown roles. Routed child environments remove home GitHub
credential aliases (including reviewer and entitled aliases) and their refresh
commands and expiry metadata, then set `GH_TOKEN` and `GITHUB_TOKEN` to the
target-owner token. Home-owner invocations retain their original environment.

Immediately before executing the wrapped command, after the lane wait and any
review-proof read, the wrapper selects again with `minValidityMs` equal to the
remaining command timeout plus termination grace and two minutes of slack.
The shared selector reuses only a cached token with sufficient known expiry;
otherwise it requests a forced broker mint and checks the returned lifetime.
Every shared-flight waiter checks its own lifetime floor. Unknown or insufficient
expiry refuses before command execution as an owner-token auth outage (exit 75).
The command has no home refresh fallback. This also means a routed one-hour run
cannot fit within a one-hour installation lifetime plus slack; request a shorter
timeout. The launch-time selection has its own broker budget before the command
timeout starts.
Merge eligibility, including stacked-base policy and its hold receipts, remains
with the existing merge authority callers. The original command and arguments pass
through the native route and issuance lock.

For thrown failures, local stderr retains the exception message (up to 1000
characters) and the last 800 characters of child stderr after token redaction.
GitHub token assignments, including entitled aliases, are redacted; filesystem
paths remain available for lock/worktree reconciliation. Numeric child exit codes
are preserved; other thrown failures exit 75. Successful command output and
returned deferred-result output retain the existing pass-through behavior.

For deployment acceptance, verify that the runtime invoking the native wrapper
loads the reviewed source after its ordinary release. For organic acceptance,
observe an eligible open PR on a legacy lane entering the native wrapper at its
exact head, resolving the live repository/base within budget, and completing
through the existing route, custody and merge checks. Retain the wrapper timing,
head and merge/issuance receipts together. A read measured after merge and a
receipt from the operator's scoped containment cannot establish native open-PR
acceptance. [The validation evidence](https://github.com/laceyenterprises/adversarial-review/commit/5d5866a9c7cb1332035cb12fe62391b4b03500f9).

HAMLANEWAIT-01 bounds the legacy shell writer's lane-lock wait by the caller's
absolute deadline (`--deadline-ms`; the closer computes a fresh now + 60 seconds
at the merge attempt, after CI and merge-lease waits). Direct library callers
retain the existing 60-second default when no deadline is supplied. The deadline
bounds only the lock/route wait and refuses an already-spent budget; the wrapped
command's own run budget is separate (LEGACYEXECCAP-01, below).
A watch on the persistent lock inode, registered before the acquisition recheck,
wakes on release; release updates its timestamp after closing the lock
descriptor. Directory watches can omit these attribute-only changes to a child.
Every wake retries the same exclusive lock and rechecks the
durable route before issuing. There is no polling sleep or added config key.
Watch/notification failures retain the deadline as the bounded fallback.

LEGACYEXECCAP-01: the wrapped command runs on its own budget once the lock is
held: `loadAwareTimeoutMs(240000, { maxMs: 600000 })`, below a typical 300 s
caller budget so this writer's expiry fires first. `--timeout-ms <n>` on
`bin/legacy-lane-write.mjs` and `bin/legacy-pr-write.mjs` (option `timeoutMs` on
`runLegacyLaneWrite`/`runLegacyPrWrite`) overrides it with a positive integer up
to 3600000; anything else exits 64. On expiry the writer sends SIGTERM, waits a
10 s grace for the child to exit and flush, then SIGKILLs it, and reads output
until close (`src/run-command-keeping-output.mjs`; execFile's own timeout closes
the pipes first, losing output and turning a Python child's exit into 120).
If descendants retain the pipes, the runner allows a further 2 s to drain after
both expiry and direct-child exit have occurred, in either order, then closes
the pipes and settles with captured output. Each stream permits up to and
including 64 MiB; only received bytes beyond that limit trigger a buffer error.
The result is `legacy writer command timed out after <ms> ms` with the captured
stdout/stderr; the bin prints that output then one reason line and exits 75.

If contention lasts through that deadline, the wrapper exits 75 with
`owner-operation-in-flight; lane-busy; waited Nms`. Only exit 75 with this refusal
is retryable lane contention. The closer records `deferred` / `lane-busy`, releases
the merge lease as a retryable abort, and reports a next-pass retry. It preserves
the deferred audit rather than posting a terminal no-merge closing status.
Recovery uses the existing lease-wait refund, once per launch, for series, target
and lifetime credit; repeated lane-busy outcomes cannot arm the automated stop.
Lane-busy launches use the ordinary two-minute exponential backoff, capped at
thirty minutes, including certified launches. The third distinct lane-busy launch
on one parked head in the review series pages through the durable closure-wait
receipt (`lane-busy` class); repeated observations and restarts reuse that page.
Failed delivery retries on the next pass. A new parked head or review series
starts a new count. This limits launch cadence and signals persistent contention
without converting contention into a final-no-merge. A bare queue-route
`owner-operation-in-flight` refusal retains its terminal classification.
The CLI emits the `; lane-busy; waited Nms` suffix only when the routing result
explicitly carries `outcome: 'lane-busy'`; the reason alone does not establish a
legacy lock-wait timeout.
Uncertified recovery rewrites only `succeeded`/`failed` launches for ordinary
repair; other launch statuses retain their existing semantics. Audit-read errors
warn for both certified and uncertified attempts; certified attempts retain
the existing merge hold.
Real predicate, head, check and other route refusals retain their existing behavior.
An earlier deterministic real refusal remains authoritative.

This applies only to the legacy writer retained alongside MGQ-10 and during its
rollback window. Queue-v2 routing/admission and migrated closer execution do not
wait through this path or gain merge authority. Deploy the reviewed source through
the ordinary release; no route flip, runtime edit or manual retry is required.
After deployment, observe natural legacy contention for a release wake or bounded
lane-busy audit followed by ordinary retry; source tests do not prove live rollout.

All registered writer invocations and queue mutations share the existing
single-host issuance flock. A configured route alone never transfers durable
ownership. `createLaneRoutingController.transfer` is the runtime-owner port:
it requires the observed `expectedGeneration`, the desired resolved config, and
a trusted drain/reconciliation adapter. A transfer increments the durable route
generation and parks the owner **before** waiting. The adapter must inventory
older/external writers as well as registered writers, prove their process trees
and requests drained, and supply authoritative results for every unresolved
intent. The operator-owned transfer composition supplies `drainAdapter.read`
with the lane, prior route, unresolved `legacyWriters` and queue `operations`.
It must return `quiescent: true`, a drain-level `sourceRef`, and `results`
keyed by exact `writer_id` and `operation_id`, each with an authoritative
`sourceRef` and `outcome` of `succeeded` or `not-applied`. The transfer
controller settles the matching `result_json` under its own lock. The
production writer boundary calls `run`; this repository exposes `transfer`
as a composition port rather than a standalone settlement command. Queue
runtime ownership must provide the trusted drain adapter before cutover.
An AMA audit of a merged target or a manual reconciliation at the same head
cannot by itself bind a remote request to an exact writer reservation.
Successful queue operations require materialized publication evidence or
an exact-candidate merge receipt before settlement. Unknown evidence leaves the
transition pending and both routes fenced. There is no automatic expiry escape.
The adapter receives a finite, scaled-once timeout clipped to the deadline.

The queue consumer honors the AMA master switch and the autonomous execution
brake. A warning identifies a tick that remains in flight across three watcher
intervals. For an ambiguous push or merge, the same watcher retries readback
after its issuance callback drains. If the outcome remains unknown or the
previous owner cannot prove drain, the lane retains its fence and queues a
durable page. Use the existing operator recovery route for that fence.

Promotion and rollback are operator work:

1. Deploy both reviewed repositories without changing production routes. Confirm
   the actual runtime owner and system-service entries in Agent OS
   `scripts/os-restart.sh`; use its registered restart path. Do not edit plists.
2. Stop/drain the old lane's writers, including independently running closers and
   writers from older builds. Retain the source refs for process/request inventory
   and authoritative GitHub outcomes. A registered count of zero alone is not
   complete inventory evidence. Reconcile successful merges and pending actions.
3. Invoke the transfer port under the runtime owner using the observed generation
   and trusted adapters. It takes the same issuance lock as mutations. Missing
   quiescence or ambiguous push/merge outcomes refuse transfer; keep the lane
   parked and use the existing operator recovery route.
4. After proven transfer, apply the reviewed single-lane selector change and
   restart the registered watcher/follow-up services. The temporary mismatch
   between cached config and durable owner refuses writes. Prove the loaded
   writer build/config generation, owner fence and effective route before relying
   on organic traffic. Other lanes retain their own ownership.
5. For rollback, fence and drain queue execution first. Reconcile every intent,
   retain receipts/outbox deliveries, and return every unfinished or parked entry
   through the existing legacy handoff adapter. `finalization_queue_route_return`
   persists stable `route-return:<entryId>` keys; the adapter must acknowledge
   durably and idempotently. A lost acknowledgement retries the same key.
   Only after all acknowledgements does the port transfer to legacy. Then reverse
   the selector change and restart/verify through the same registered path.

Read-only observations, run from the deployed service checkout under its owner:

```sh
node src/cli.mjs finalization queue status --repo example/review --base main --json
node src/cli.mjs finalization queue receipt --repo example/review --pr 101 --json
node src/finalization/queue-probe.mjs --capability routing --json
```

The status/receipt commands also accept `--root DIR` and `--config FILE`.
Routing reads use `--config FILE` before `AGENT_OS_CONFIG_PATH` for the top-level
configuration. The selected override must exist and works without `DIR/config.yaml`;
when present, that module file and domain policy retain their usual precedence.
Without either override, the module file must exist and the normal config-loader
top-level resolution applies. A missing patience deadline renders as `none`.
`queue probe` is available through the main CLI; the earlier probe entry remains
compatible. Store/schema/config failures are nonzero and visible. These commands
open the real app DB read-only and do not migrate, claim, drain, dispatch or write.
The probe uses the existing finite load-aware DB/Git waits. The activation
observation is `.capabilities.routing.available == true` and a non-null
`.runtime.build`; it proves deployed schema, strict config/resolver and routing
read adapter availability. It is not a check or promotion gate.

`runtime.build` identifies this observer. Status `running` and each probe lane's
`route.runtime` identify a build captured once by an actual registered writer;
null means pending, not the observer's build. Config generations fingerprint the
resolved effective policy; route generations are monotonic ownership fences and
change only on transfer. Status includes configured/effective routes, transfer,
owner/fence, legacy unresolved count, head/phase, old/new/base, complete stored
check snapshot/deadline, FIFO positions/reasons, parked reprobes, terminal work,
returns and lifecycle metrics. Receipt includes original signed admission,
proof/check/decision/publication/merge evidence and pending delivery keys. Missing
organic records remain null/pending. No synthetic entry or live page is created
for activation evidence. The owner records real post-deploy observations; source
validation alone does not establish deployment or canary success.

The v2 subject merge executor also requires the shared lane port when the cached
selector is empty. Missing lane composition refuses merge; an empty cached policy
cannot bypass a durable queue owner. Other domain finalizers are unchanged.

### Whole-lane canary evidence (MGQ-09)

The [canary procedure](finalization-queue-canary-runbook.md) extends the fenced
routing sequence above with pre-activation running-build/config/producer and
writer-inventory evidence, at least 20 organic entries of both admission types,
isolated fault results and reversible rollback/reactivation. The runtime-owner
`node src/finalization/queue-probe.mjs --capability canary --json` observation
joins existing store/schema/adapters with private operator evidence; it never
activates a lane. Missing evidence remains pending, and explicit operator
approval after merge is separate from source publication or JSON availability.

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


### Hammer head without a live closer (HAMVALIDORPHAN-01)

A current head with hammer validation or a recognized closer trailer belongs to
closure processing. The watcher suppresses automatic review refresh and restores
an already queued automatic request to `posted` at the latest delivered review's
original head. The same poll evaluates the normal closure route and emits its
head-bound hammer wake when dispatch becomes eligible. A failed reviewer attempt
cannot supply that original verdict identity.

The shared policy and rescue probe distinguish hammer ownership from merge
proof. A missing carry-forward chain on a recognized hammer head reports
`hammer-resume`; the fresh closer must validate and rebuild the head-bound audit
before any merge. A worker crash does not reset attempt or remediation budgets.
Existing live-owner fences, holds, CI waits, backoff and retry/lifetime limits
still apply; exhaustion follows the existing escalation. Ordinary foreign heads
and explicit exact-head review transfers retain review behavior. Fully certified
daemon merge authority is unchanged. An unreadable ownership probe grants no
Hammer ownership or verdict certification; existing recovery rules still apply.
Cancellation and operation timeouts retain their existing failure handling.

Source acceptance uses disposable synthetic watcher, closure, retry-cap and
rescue fixtures. After normal deployment, observe a naturally occurring closer
exit after publication: the next eligible poll should retain closure ownership
and dispatch a successor or report its bounded wait/escalation. Source validation
performs no live rescue, restart, ledger operation or PR mutation.

## Pending-owner fixture qualification (LEASECIPROOF-01)

Synthetic pending-lease owners must pair their injected PID liveness with
raw process-start evidence from the same fixture clock. The consumer also
checks PID reuse through `captureCloserProcessSync`; a real host process
table mixed with a fixed fixture timestamp makes ownership assertions
host-dependent. Preserve the real parser, native lease writer and lease
predicate, including a newer-process negative case. See
[the owner-proof incident and bounded replay](https://github.com/laceyenterprises/adversarial-review/commit/fefcf9e0e743859d72afea369fad4e7aff69507f).
This qualification does not establish a production custody failure or recovery.

## Exact operator absence evidence

See [the recovery contract](dispatch-absence-recovery.md) for the exact expiring producer
entitlement, selector-bound proof and native audited settlement composition.
Ordinary filtered emptiness and partial/unreadable scope stay held. Durable
query evidence retains both absence proofs; current receipt, submitter,
record/lease fences and once-only refund rules remain unchanged.

Outside-lease validation recurrence evidence and limits: [2026-10-27 RCA](https://github.com/laceyenterprises/adversarial-review/commit/8b5d5d6a830adcfe2cb1dab262c2f7ded5fd188c). Source publication does not establish deployment or runtime acceptance.

## Capture-read degradation (DOG-11)

Closer merge-capture reads that are scope-denied or unavailable use the existing
missing-capture reconciliation path. They emit `merge-capture-read-scope-denied`
or `merge-capture-read-unavailable` and retain timestamped diagnostics on an
existing dispatch record. They do not stop closer admission or rendered hammer
startup. A degraded read cannot prove clean absence or authorize a non-execution
refund. Exact-head capture, live PR state, terminal audits, required checks and
merge leases retain their independent authority. A failed capture after a remote
merge retains its successful remote audit and reconcilable lease; never reissue
the remote merge to repair capture.

DAG observations map allowed, not-live, scope-denied and unavailable answers
explicitly. Not-live proceeds. Denied, unavailable and unknown outcomes produce
a visible finding with the plan ID and read outcome for the PR editing that
plan. Unrelated PRs do not read that plan or inherit a global refusal. Existing
own-pack, gate-stamp and operator-waiver semantics remain unchanged.


### Conflict-owner review routing (REBASECURRENCY-01)

REBASECURRENCY-01: conflict-owner-review-route reads reviews.db in a read-only transaction without schema migration, retaining better-sqlite3 defaults of deferred BEGIN and a 5000ms busy timeout. Repository and commit SHA comparisons ignore case; the result preserves the requested head spelling. A current-head reviewing row (or missing reviewer head while reviewing) defers; any delivered review verdict or legacy posted row selects the existing AMA watcher route. A PR without delivered review retains PR-update. Missing DB, schema or reader is unavailable evidence, never unreviewed. This is routing evidence only: the watcher owns dispatch selection, rate caps, hammer limits and leases. Authenticated hammer rebase provenance continues to preserve review currency; the proofs and merge safety core are unchanged. Offline synthetic fixtures certify routing and currency; no new smoke command or live verification action.

`node bin/conflict-owner-review-route.mjs --root-dir <review-service-root> --repo <owner/name> --pr <number> --head-sha <sha>` returns `review-in-flight`, `hammer`, or `pr-update`, bound to the requested head. Failure exits nonzero with the unavailable notice and underlying argument or database error on stderr, and emits no routing JSON. The caller requests `bin/watcher-wake.mjs` for the hammer route; this read API does not dispatch or write review state. Deploy this reader before its worker-pool caller.

## Retryable closer merge deferrals (HAMLANEWAIT-02)

The hammer's terminal audit append also releases its matching AMA closer lease,
using the existing `terminal` status and outcome `retryable-lane-busy`,
`retryable-merge-lease-timeout`, `retryable-required-checks-pending`, or
`retryable-pr-mergeability-unknown`. This receipt is separate from releasing the
merge-write lease. Intermediate in-run lease waits do not release closer ownership.
The audit CLI accepts `--root-dir` and `--lease-head` to bind settlement to the
review-service store and original dispatch head; its launch ID must match.
For `bin/ama-audit.mjs`, the first non-empty `HQ_LAUNCH_REQUEST_ID`,
`AGENT_OS_WORKER_LRQ_ID`, then `LAUNCH_REQUEST_ID` supplies that ID, even when
the values disagree. It also overrides `launchRequestId` in `--attempt-json`.
Without an environment ID the JSON identity is retained for audit only and
cannot authorize lease release. Release requires exactly one distinct non-empty
environment launch ID; conflicting aliases preserve the lease. Clear inherited launch variables when auditing
on behalf of another launch. This CLI precedence does not relax the hammer
controller's requirement for one unambiguous launch identity.
Rekeyed heads follow that same launch. A changed owner, review handoff or sticky
success is preserved under the existing reclaim flock and expected-owner fence.

Closure evaluation (including rescue) reconciles a terminal launch before
classifying a dispatched lease as an owner. Startup/periodic recovery applies the
same settlement to its bounded lease scan. These sweeps wait at least 15 seconds
after the latest lease timestamp (`updatedAt`, falling back to `acquiredAt`) before
probing the launch ledger; missing timestamps remain probeable. Closure evaluation
has no such delay. A recorded matching retryable audit
settles immediately after a terminal launch observation; other exits retain their existing PR proof and grace rules.
The orphan watchdog also probes the lease's launch when no dispatch projection
exists. A live launch or retry remains owned, and unknown evidence fails closed.

The ordinary closure pass retries through daemon merge only when its current-head
predicates permit it, otherwise through hammer admission. Existing lane-write
waiting, deferral backoff, single-claim lease acquisition, attempt and lifetime
caps remain authoritative. No deployment setting or data migration is required.
After normal deployment, the runtime owner can observe a naturally occurring
released receipt followed by exactly one admitted retry once the lane is free.
Source tests alone do not establish live incident recovery; no live mutation or
new smoke step is authorized here.


## Dead dispatch submitters (CLOSERDISPATCHDEAD-01)

Scoped project/repository selectors use the existing paired grant and require
canonical absence before retiring dead submissions. Asynchronous lease
abandonment reconciles the intent in the same pass. SIGTERM/SIGINT synchronously
mark background submissions `dispatch-interrupted` before exit; these retain
leases and artifacts until receipt adoption or conclusive no-launch proof.
Live owners and once-only launch/refund fences remain authoritative. See the
[recovery contract](dispatch-absence-recovery.md) for fields, deployment order and offline evidence.
Existing smoke promises remain; no live operation is part of validation.

The shared closer recovery helper first reconciles pre-receipt intents, then observes a
dispatched launch's outcome, re-reads its lease, and only then abandons an
unhandled pending lease. Abandonment reuses that pass's intent reconciliation;
it does not repeat the receipt query. Recovery scope accepts both `projectRef`
and canonical `project_ref` (camelCase takes precedence), defaulting to
`adversarial-merge-authority` only when neither is supplied.

### Parked final-round pushes reach the closer (CLOSERPARKOWNER-01)

The earlier pre-claim consecutive nonblocking-cap refusal is a different edge:
it may have no completed push or closure receipt. Such a stop carries
`finalCapResult` with `successorDispatched: false`, source review head,
finding count/state pairs and an explicit operator canonical-rescue action.
Re-read the live head, findings, CI, conflicts and reviewer/worker/closer custody
before rescue. A green conflicting head still routes through R10 to the hammer;
the final fix-all branch excludes R10. Exhausted exact-head findings without
conflicts select R14's final hammer (subject to the existing final fix-all
handoff). Never interpret this terminal result as a launched successor,
proven final push, clean review or permission to bypass a lease or cap.

A completed comment-only final-round push head is owned by the closer lane, not by
exhausted-head verdict admission (EXHAUSTEDHEADOWNER-01 skips it on purpose).
Discovery's deadline check (`recoverOverdueOwnership`) ends a watcher pass only when
it can execute the selected owner (reviewer or hammer dispatch) or when recovery
changed something. When the expired action has no discovery executor (a CI observer,
an R04 `closure-recovery` reconcile, or the default selected for a lane record with
no action) the check still pages once per head and transition, logs
`CLOSERPARKOWNER-01: ... continuing the walk`, and returns so the posted-review
handler and the closer run on the same pass. Read-only symptom of the old behavior: a
watchdog `transition_pages` row for `R04-ownership`/`closure-recovery`/`ownership-unreadable`,
a lane record whose `lastRunAt` never advances, and no watcher log line for the PR.
Exhausted executable routes still stop at `recovery-exhausted` with their single page.
For a lapsed closer decision on a posted row, discovery runs one fenced
reconciliation after proving custody absent. The watchdog records that decision
and the attempt time under its PR lock. A refused or waiting result does not
trigger another live candidate read or closure dispatch until the
decision or head changes, or five minutes pass. Intervening passes continue to
the posted-review handler. Active drain defers this closer dispatch while
overdue-transition paging remains enabled.
In background dispatch mode, discovery submits through the ordinary hammer
queue instead of awaiting closer admission under the watchdog lock. That queue
deduplicates PR/head submissions and limits concurrent launches to the existing
effective closer capacity (`amaCloserMaxConcurrentLaunches`, default three,
bounded by the process ceiling of 32). Live-head mergeability sampling and
label-classification retries run after a queue slot opens; inline mode and
explicit operator rescue retain their synchronous receipt contract.

A failed candidate read or a refusal without a successor or closure wait still
pages `selected-owner-executor-unavailable` once per head/transition through
`transition_pages`, then continues ordinary discovery. A receipt does not stand
in for escalation. Raw `adversarial-merge-blocked` labels intentionally fence
discovery reconciliation, just like other enforced holds; they do not trigger
the immediate `closer-hard-stop` SEV1 page. Duplicate-family refusals retain
their existing escalation.

A closer-trailer head may bypass slow-lane backoff at the five-minute evidence
recheck cadence only until the lane records a closer decision for that head.
Stable refusals then resume ordinary exponential backoff. CI-wait admission
runs before the trailer override: an unchanged pending CI wait keeps backoff,
and a new settled CI signal permits its existing once-per-signal walk.

### Deadline-bound ownership (OWNERDEADLINE-01)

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

`probeOrphanOwnership` receives the shared next action. A matching-head
`deadline.at` that is at least `ownerlessBoundMs` old disables request-only
ownership. A live current-head reviewer, a current-head remediation process,
a live current-head launch/retry chain, or a fresh pending lease with its live
watcher still holds recovery. An explicit dispatched-lease `heartbeatAt`
inside the same bound also proves ownership. No heartbeat writer or lease
mutation is introduced. Unreadable ownership evidence permits a diagnostic
page but never a competing dispatch.
For overdue actions, any matching `targetRemediationSha`, `headSha` or
`reviewedSha` binds a dispatch record to the inspected head; a different value
in another SHA field does not discard live process or launch evidence.

`recoverOrphan` uses the earlier of its PR-wide idle anchor and the overdue
action's deadline. It does not restart the fifteen-minute clock when the
route is first inspected or when a live owner disappears after the deadline.
Queue deferrals, unsupported executors, reconcile/observe transitions,
expired recovery waits and exhausted attempts page the missing transition.
Review and hammer successors use their existing executors; a supplied
remediation executor shares the same attempt budget. A transition needing a
scoped PR update without an available executor pages for that update rather
than gaining new mutation authority. Page receipts persist in the existing
watchdog database; see the [data model](data-model/orphan-watchdog.md).
Overdue review dispatch uses the existing once-per-head `rereview` reservation
and returns its `reviewRequest` receipt to coexistence, just like immediate
exact-head review. The deadline path retains its two-attempt recovery cap.

The discovery pass reads the current-head lane record before docs fast-path,
reviewer handoff and normal admission returns. Slow-lane scheduling can still
defer a full walk. The local deadline check is independent of that schedule.
An admitted hammer recovery fetches its candidate again and refuses a moved
or terminal head before entering ordinary closure dispatch. Explicit operator
holds, drafts, terminal subjects and disabled AMA remain outside recovery.
Discovery excludes enforced holds before reading lane evidence, for both
string and GitHub object labels. The shared snapshot selector already accepts
both label forms and retains object-label actor provenance.

A valid head-scoped `merge-agent-requested` operator request bypasses the
coexistence deadline probe and reaches its existing executor admission, including
safety and live-lease checks. It is distinct from watchdog `orphanRecovery`,
which calls ordinary closure dispatch directly rather than re-entering
coexistence. Expired safety reconciliation routes still receive missing-transition
diagnostics; a deadline never waives their dispatch refusal.

After normal deployment, the runtime owner can observe an organic expired
route selecting its successor or producing one missing-transition page.
No live fault injection, worker dispatch, state edit or restart is part of
source validation. The SEV report belongs in the next batched docs PR.


## Public evidence rollout limits (PR #1583)

Managed-CI signature verification belongs to the producer's `managed_ci` host
observation. The consumer trusts that authenticated, authorized service's
`verified: true` assertion; it no longer independently verifies an Ed25519
record against a consumer-pinned key. `readGreenManagedCi` also requires the
exact requested repository and head. Missing schema, non-`found` status,
`verified: false` and foreign repo/head evidence cannot authorize daemon merge.
The retained `verifyManagedCiRecord` utility tests historical signed records;
it is not an independent production trust boundary. Activation therefore
requires the producer verifier and narrow host-observation grants, not just
consumer source publication. Offline daemon tests cover positive and negative
proofs; they do not establish live producer or grant acceptance.

Worker slots may have several historical runs. Dispatch-file consumers require
one unambiguous worker observation row and otherwise retain custody. The
own-token path requires a non-empty launch ID matching the caller's ID.
Unavailable deploy observations do not excuse reviewer failures: only explicit
producer `unreadable` state or positive freeze evidence creates a deploy-wedge
pause. Ordinary bug failures keep their charged attempt path when deploy
observation is unavailable or has unknown availability.

Reviewer quota preflight shares CLI snapshots for up to five seconds within the
same environment/transport, including concurrent preflights; failures are not
cached. This is a short process-local cache, not a durable admission receipt.
The deprecated `reviewer.quota_status_dir` (including its environment aliases)
is ignored and warns once per environment; use `hq fleet quota status --json`.
REGISTRYSESSION-02: each process calls `ensureWorkerRegistryReady()` before
synchronous governed model selection. Reviewer subprocesses, security review
children, quota grounding/readers, reviewer account and fallback routing, watcher
polls, follow-up consumers and closer routing own this readiness independently.
Async boundaries refresh again after long quota/auth reads before synchronous
selection; a caller never relies on another root or process warming its cache.
The helper prefetches `worker_registry` asynchronously
through the app SDK's registered session at reviewer startup, watcher startup
and poll boundaries, remediation consumption, and closer routing. Successful
snapshots cache for 60 seconds in the matching app connection scope (including
endpoint and explicit session identity). Environment copies with the same
connection reuse the snapshot. Synchronous registry reads only consult that
cache; they never register a session or invoke the synchronous SDK transport.
Empty, stale or unavailable cache evidence does not abort the shared prefetch
helper. REMODELFALLBACK-01 resolves each class in order: explicit existing env
pin, governed registry default, then, only when the registry snapshot is
unavailable, the `defaultModel` in the packaged
`src/adapters/agent-runtime/local/worker-model-seed.json`. The seed uses the
registry's `classes` object with `defaultModel`, `allowedModels` and optional
`defaultReasoningLevel`. It covers Codex, Claude and Gemini remediators and
reviewers, and every closer class the AMA closer can dispatch (`hammer`,
`hammer-corp`, `hammer-claude`, `hammer-claude-corp`; CLOSERSEED-01), so a
transient registry outage resolves the closer model from the seed instead of
deferring. A unit test over the seed and the exported closer class set pins
that coverage. Updating these emergency defaults is a reviewed repository change.
The seed path is relative to the resolver module; host files, another checkout,
local registries and ledgers cannot supply it. A readable registry that omits a
class fails closed; the seed cannot restore a withdrawn class. A class with an invalid
default or a selected model outside its allowlist fails closed rather than
bypassing validation with the seed. Pins retain precedence and are checked
against the available class allowlist, including the seed during an outage.
Rejected pins log the rejected model and allowlist source; operators must correct
or unset them. They retain the retryable infrastructure classification, so a
permanent pin typo will not recover through retries alone.

Failed or malformed reads are not cached, so the next prefetch can recover
immediately. Concurrent prefetches keep independent entries per connection and
session; one endpoint cannot displace another endpoint's snapshot. Seed use
logs a visible warning at most once per class per 60 seconds. Selection logs
are likewise limited per class, source and model for 60 seconds. Model metadata
and log lines use
`modelSource=env-pin`, `modelSource=registry` or `modelSource=committed-seed`.
Antigravity display-token substitution records `modelSource=runtime-display-token`
from runtime configuration rather than claiming registry/seed provenance.
Both native Codex execution and OAuth Responses recovery use the same resolved
model and provenance; recovery never inserts a literal model id. Non-blocking
Codex configuration keeps its explicit allowlisted selection; its default now
uses this resolver instead of a literal fallback.

HOSTOBSDENIAL-01 retains safe host-read refusal classes and fixed detail:
entitlement-denied names host.observations.read. Entitlement denials and
not-found registries remain non-retryable reviewer-configuration-error faults
and never permit seed fallback or infrastructure auto-recovery. Timeouts and
outages permit seed selection for the supported classes (the six reviewer and
remediator classes plus the four closer classes); unresolved
classes retain the original retryable refusal. Sync diagnostics never satisfy
readiness or suppress an async refresh.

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

If neither the registry nor the committed seed supplies a valid default, or
allowlist validation fails, resolution throws the existing retryable
`registry-unavailable` / `reviewer-model-unresolved` infrastructure fault with
`modelSource=unresolved`. The reviewer entry point validates the model before
GitHub auth, and native harnesses validate before model credential probes, so
a missing seed during an outage cannot be misreported as an OAuth failure.
Existing bounded infrastructure backoff, unspawned
remediation requeue and stored failure recovery still apply without charging
normal attempts or emitting the OAuth re-authentication notice. Classes outside
the seed, including closer-only classes, still require governed registry data
or an explicit valid pin when no readable registry withdraws the class. Model
resolution precedes pool selection; a model fault propagates as
`reviewer-model-unresolved` under automatic and pinned account policies, rather
than becoming an account hold or permitting unresolved hammer dispatch.
The prefetch returns readiness rather than deferring claims; per-class selection
after claim owns remediation requeue. Corporate Claude binds the validated
registry/seed/pin
model to broker minting and CLI invocation.
After normal deployment, SRE records read-only organic acceptance: watcher logs
stop emitting `public-registry-unavailable`, and a corporate Claude review
completes. Offline fixtures do not establish deployment acceptance. No new
configuration, CI check, smoke step, live dispatch or credential repair is added.

Stdout fallback in both HQ reviewer and OS-dispatch remediation runtimes reads
only the first 262144 bytes. Truncated, incomplete or boundary-truncated logs
cannot substitute for a review artifact. Reviews larger than this limit must
publish their canonical artifact; log paging is deferred. This bounded fallback
is an intentional compatibility limit, not a promise of full-log recovery.

The reaper requires absolute checkout paths and explicit `worktreeRoots` coverage
(including worker-base repositories) before treating its registration scan as
complete. A deployed `hq repo list --json` row containing only name, URL,
trunkBranch and commitSha is incomplete and cannot authorize half-registered
cleanup. Explicit caller-supplied repo paths remain the caller's complete scope.
The head-closer resolver accepts an explicit inventory `checkoutPath`. For a
name-only row, it verifies the registered GitHub URL matches the requested slug
and resolves `<hqRoot>/repos/<name>` only when its real path stays inside the
repository root and is an existing directory. Duplicate registrations, foreign
owners and symlink escapes fail closed to the existing GitHub fallback. Inventory
snapshots share a five-second process-local cache per root/transport, including
concurrent reads; failed reads are not cached. This checkout compatibility rule
does not establish the complete worktree coverage required by the reaper.

Original-worker teardown retains custody on missing evidence, and closer reclaim
retains unknown liveness. Both now use the existing durable closure-wait ledger:
`original-worker-evidence` and `closer-worker-evidence` have independent per-head
deadlines and once-only pages across ticks and restarts. The nominal bound is
30 minutes, scaled by load; `AMA_CLOSURE_WAIT_BOUND_MS` sets the base. Exhaustion
reports `needsOperator: true`; the closer also reports
`hammer-closer-evidence-wait-exhausted`. The runtime operator restores grants or
observation availability and inspects the retained worker; later polls still
recheck evidence and can resume normally. Failed alert delivery refunds its
receipt for retry. Expiry never authorizes teardown or a second launch, and
positive live-worker evidence retains its ordinary in-flight handling.

The release operator for agent-os#9570 owns the coordinated SDK handoff tracked
in that PR and consumer #1583: after producer merge, compare the merged archive's
SHA-256 with `vendor/README.md`, copy authoritative merged bytes if different,
and update the lockfile, `recorded.dispatchLookupSdk` provenance and
`argus-artifacts.json` together before activation. The current `coordinated-pr`
label is not merged artifact authority. Source merge must not waive that hold.


## Pending-CI hammer resume (HAMRESUMEOWED-01)

The hammer's contract is remediate → rebase when required → MERGE. A hammer
head returns to hammer validation and closure without another automatic review.
The final helper retains a CLEAN head, or a MERGEABLE BEHIND head under known
non-strict protection, whether required checks are green or still pending.
Overlapping file paths after main advances are not proof of a conflict. Rebase
only for a live GitHub conflict or BEHIND blocked by strict protection; unknown
protection stays conservative for BEHIND. The final refreshed exact-head gate
and `--match-head-commit` remain mandatory; never use `--admin`.

Retaining a head does not skip base observation: immediately before every merge
attempt, including CLEAN and non-strict BEHIND heads, the helper captures the
current base SHA through the bounded base reader. A failed read stops that
attempt as retryable `github-gate-read-failed`. A server rebase conflict is
retryable as `base-advanced-during-server-rebase` only when a subsequent read
proves movement from this fresh snapshot; an older validation snapshot is not
evidence of movement during the merge attempt.

A damaged resume audit logs a warning during stale automatic re-review
suppression and supplies no resume-based suppression. Independent scoped
merge-agent request/dispatch guards still run. The ordinary closure handler
retains its fail-closed audit read; this fallback grants no merge authority.

Synthetic incident shape (SEVDOCS-332): PR 17 stopped three times for
`required-checks-pending` after repeated base updates restarted required CI.
Each stop recorded `resumeOwed: true` for its new head; all required checks later
passed without further code repair. No consumer resumed the last head for about
two hours, and manual merge ended the stall. The consumer now preserves this
work as explicit closure debt instead of leaving it as diagnostics.

After merge and normal deployment, SRE observes the next natural
`required-checks-pending` hammer stop. When required checks become green on the
recorded `resumeHead`, verify that the next watcher poll selects hammer resume,
records `resume-dispatched`, and the normal leased helper merges without an
operator action. Confirm the merged head matches the green head and no extra
rebase occurred merely because main advanced. This live receipt is post-merge
verification; offline synthetic fixtures do not establish it.

## Repeated no-delivery closer attempts (CLOSERRETRY-01)

A closer attempt that ends with the PR open and its head unmoved delivered
neither a merge nor a push, and each attempt reloads the whole repository
context. The per-head dispatch record and the per-PR hammer cap allow one retry
after a first failure, but their refunds (exited without closing, no-work,
label-gate) could still admit a third attempt with the same failure.

`src/ama/closer-no-delivery.mjs` keeps one file per PR,
`data/follow-up-jobs/closer-no-delivery/<repo>-pr-<n>.json`, holding terminal
no-delivery attempts keyed on `(head, failure class)`. The failure class is the
hammer's classified phase outcome (for example `crashed`, `ci-red`, `conflict`),
else its no-merge outcome code, else `launch:<LRQ failure class>` or
`launch-failed`. Each attempt counts once however often a poll re-observes it.
It is identified by its launch request id, else its dispatch record's
`dispatchId`, intent key or attempt time; an attempt with none of these shares
one fixed identity, so re-observation cannot spend its retry.

- **Gate.** After the hammer cap and before the prompt write, harness
  resolution and quota probe, the closer stops when the latest failure class has
  already ended two attempts on the current head. It returns
  `closer-repeat-no-delivery-skipped` with `needsOperator: true`, the existing
  stuck signal. It adds no label.
- **Record.** Every skipped poll logs `ama_closer.repeat_no_delivery_skipped`
  with the head, class, prior attempts, last launch, `skippedCount` and
  `skipPersisted`. The ledger records entry into the skipped state, then at
  most one skip per 15 minutes per key (`CLOSER_REPEAT_SKIP_PERSIST_INTERVAL_MS`),
  so `skippedCount` counts persisted skips (`firstSkippedAt`, `lastSkippedAt`)
  and a stuck PR does not rewrite the file every poll.
- **Re-enabled by.** A new head (a new key); a different failure class that has
  not yet repeated (allowed once); the existing APPROVALREARM-01 allowance, which
  clears the head's attempts once per grant (`ama_closer.no_delivery_redrive`);
  or `npm run reset-pr -- <owner/repo> <pr>`, which moves the ledger into the
  operator reset archive and names it as `closerNoDeliveryLedger` in the receipt.
- **Spends no key.** Infrastructure-read and lane-busy deferrals, and an
  infrastructure death whose dispatch was refunded under CLOSERREUSE-01.
- **Unreadable file.** An unreadable or corrupt ledger blocks and is never
  overwritten. A re-drive replaces it.

## Awaited operator approval after exhausted retries (APPROVALREARM-01)

A closer refusal must name its required approval as an audit
`awaitedInputs` entry with `kind: operator-label` and the exact `label`.
Explicit `operator-label-required:<label>` reasons and legacy activation-gate
notes requiring `operator-approved` normalize to that entry. When the label
appears on the same open head, the hold releases with
`operator-approval-applied`. The PR retry ledger persists one pending allowance
for that head and reviewed series, even after the retry cap or recovery
deadline was spent. A confirmed closer launch consumes it and retains all
previous charges. A second refusal is capped again; label toggles, unrelated
labels and hold removals cannot replenish the grant. Every merge gate,
operator-authority check, lease and terminal-state guard still applies.

Retry admission intentionally uses unverified label presence: a worker or bot
may apply the awaited label and spend this single extra launch. This is not
operator authorization to merge; `operatorLabelActorEnforcement` and
`operatorLogins` remain enforced at the merge gate. No label provenance lookup
is added to the poll path.

Deployment reclassifies `activation-gate`, `operator-label-required:*` and
typed-only awaited-label refusals from five-minute transient backoff into
deterministic holds. Adding normalized awaited inputs changes their refusal
key: an in-flight legacy hold starts a new refusal generation and may page
again at its deadline. It does not take `transient-stop-upgrade`. Typed-only
stops default their next action to applying the named approval labels.
Watcher and closer exclude the same pipeline gate context from hold inputs.

Grant creation uses an unlocked existing-receipt check followed by the locked
check/write. Lock contention or a failed grant write logs a warning and defers
grant creation to a later poll. Confirmed new charges consume a pending receipt
under that same ledger lock, regardless of timestamp precision; idempotent
replays of already charged launches cannot consume it. After the approved
launch refuses, cap exhaustion emits one fresh operator alert, debounced by
the consumed approval receipt. A newer clean exact-head review can still take
the existing daemon merge path past a superseded stop.

Synthetic incident example: fixture PR 900001 receives two activation-gate
refusals, reaches attempt 2, then receives `operator-approved` hours later.
The next evaluation selects `operator-approval-applied` and launches once,
without a manual rebase or rescue dispatch. If that attempt refuses again,
ordinary retry exhaustion applies.

After normal deployment, SRE observes the next naturally approved capped PR:
retain its awaited-label audit, the `hammer_stop_hold_released` event naming
`operator-approval-applied`, and the retry ledger's consumed receipt bound to
the new launch. Publication and offline fixtures do not establish this live
receipt. No worker label change, service action or forced dispatch is needed.

## R07 stop supersession (STOPSTALE-02)

`src/pr-next-action.mjs` routes deterministic automated stops, retry-exhausted,
lifetime-exhausted, hammer-final-no-merge and R08 terminal no-merge with
retries remaining through one supersession helper.
A strictly newer exact-head review must be merge-eligible under the current
strict-mode policy. Normal row selection then runs with hammer history set
aside, accepting only `daemon-merge` / `daemon`; any other result retains the
original stop or retry reason, attempt and ownership. Decision refs include
`stop-superseded-by-exact-head-review` and `stop-reason:<original reason>`.

Freshness is anchored to durable evidence: `controls.stop.recordedAt`, an
active cap ledger's `alertedAt` / `targetAlertedAt` (latest when both apply),
or terminal launch `terminal_at` including every observed retry. The cap
reader projects alert time as snapshot-only `hammerCap.recordedAt`; it does
not change ledger storage. Missing, invalid or non-earlier times fail closed.
An observation clock or a repeatedly updated ledger timestamp grants no escape.
Caps remain binding for hammer dispatch; selection neither resets nor refunds
any budget. Automated hold labels and earlier safety/ownership rows still win.
An exact-head clean review after a terminal tooling stop can therefore return
to the daemon without another hammer run. The daemon still reads the live
head, required checks, primary-change evidence and attestation, and acquires
the shared merge lease. A strict-mode non-blocking finding cannot use this path.

STOPSTALE-03 preserves `alertedAt` when an alert repeats during the same
lifetime suppression, including across reviewed-head changes. Series and target
alerts retain their times only within their respective continuous suppression
episodes; a newly exhausted lifetime cap receives its own time. This prevents
a repeated alert from moving the cap's freshness boundary past a newer review.
For a lifetime stop whose alert time was already overwritten, complete confirmed
`dispatchCharges` accounting can instead prove when the budget was spent.
Every receipt must have a unique launch identity, supported charge shape and
valid timestamp; its unrefunded lifetime charge count must equal the durable
counter and reach the configured ceiling. The latest charge time (including
refunded work) is the conservative boundary. Partial, unconfirmed, duplicate or
malformed accounting retains the alert-time fallback. An independently active
target cap still contributes its own time. This changes only the snapshot's
`recordedAt`; it neither rewrites the ledger nor repairs an unknown original
alert time. Zero lifetime ceilings remain disabled.

Every evaluated supersession that retains its stop records
`supersession-not-fired:<reason>` in decision refs. Reasons distinguish an
inapplicable stop, unknown review, ineligible findings/verdict, head mismatch,
unknown stop/review time, a review that is not newer, and
`reselected:<row>:<reason>` when daemon-only reselection chooses another row.
Earlier safety/ownership rows still take precedence and do not evaluate R07.
After deployment, SRE observes the organic watcher selection and eventual merge;
an offline replay or a daemon selection alone does not prove a live merge.

Daemon execution retains required checks, mergeability, exact-head review,
strict findings policy, provenance and lease checks. In
`src/daemon-clean-merge.mjs`, `readPrimaryChange` fetches head-bound evidence;
`fetchLiveGateImpl` repeats that read and sets `requirePrimaryChange: true`
before every attempt. `src/ama/daemon-merge.mjs` evaluates the fresh gate through
`evaluateMergeEligibility`, whose shared primary-change predicate refuses
unknown, unreadable or reverted evidence, including hammer-touched histories.
A selected action is ownership, not permission to merge.

After ordinary deployment, SRE observes the stranded PR selecting
`daemon-merge` within one watcher pass and then merging. Offline synthetic
fixtures cover all four stop variants, evidence projection, unchanged cap
accounting and refusal cases. No worker live PR, service or ledger action is
part of validation.
# Hammer scratch quota recovery (HAMSCRATCHRESUME-01)

Pending quota resume owns the existing scratch even though the killed execution
is failed. The sweep and terminal reconciler hold until the intent is resolved
or a live retry owns it. A published successor resolves its parent's quota
intent even without an enqueue marker; retry edges keep an unresolved
quota-killed leaf protected independently. If the worker pool cancels with
`quota-resume-phase-inputs-missing`, AMA replaces the terminal chain once through
ordinary closer dispatch, including when the row retains its quota cause and
enqueue marker. An omitted/null single-attempt retry chain is empty for input
recovery unless explicitly unreadable. A hammer finding missing procedures records
`dispatch-phase-scripts-missing` with the terminal-audit helper before stopping.
The same bounded repair gives it a fresh scratch and lease, with one PR/head
credit and the lifetime ceiling retained. A second missing-input failure
requires operator attention and cannot loop. Current-head, required checks,
strict-mode and merge-lease predicates still apply.

After both repositories deploy and the services reload normally, SRE passively
observes the next natural quota-kill/resume closing or being replaced by a
closer that closes without a missing-phase comment. Do not induce a live quota
kill or mutate ledger/leases to test this path.

### Published-head closure order (CLOSERCIWAIT-01)

After commit publication and verify-head/revalidation, publish the audit under
lease, then source the deployed `hammer-merge.sh --wait-ci` before constructing
the exact-head predicate. This mode shares the existing load-scaled CI budget,
yields the first wait and reacquires through AMG-04; it cannot merge. With no
changed head published by this run, it returns `ci-wait-not-needed` immediately.
After `ci-settled`, refresh PR/check/review/protection/timeline/commit inputs and
bind the claim with `hammer-claim-head.mjs`. If the bounded base retry established
a new head, publish that head's audit again. Then evaluate the unchanged predicate
and source `hammer-merge.sh` without arguments. The normal phase retains the
original deadline and repeats the live exact-head gate before merging.
The CI-only pass leaves protection admission to that subsequent predicate,
preserves its reacquired lease through the predicate and final green gate, and
retains the consumed base-retry budget. Only a new rebase in the merge invocation
requires internal audit/predicate regeneration; a retry already settled by
`--wait-ci` uses the caller's refreshed evidence. If checks become pending again,
the ordinary lease-yield rules still apply.

Publication exports `HAM_AUDIT_COMMENT_BODY`. The claim binder copies this body
alongside the exported head, preserving findings and doc-currency claims, and
refuses an exported body without exactly one matching `HAM-Validated-Head` line.

Pending checks at the deadline retain `required-checks-pending` and
`remote-ci-timeout`; no premature predicate refusal consumes the run. Head values
(`POST_REMEDIATION_SHA`, `HAM_PRODUCED_HEAD`, `HAM_PUSHED_HEAD`,
`HAM_PUSHED_FROM_HEAD`) are exported by their phases. Verification transport,
probe, lease-admission and runtime failures carry stage outcomes; exhausted lease
contention retains `parked:merge-lease-timeout`, while exhausted transport probes
retain `merge-lease-probe-failed`. A controller must name every
failing non-phase step through `HAM_PROCEDURE_STEP` and an explicit failure
reason. A stale phase success passed to the terminal helper becomes the named
step failure, falling back to `procedure-step-failed`. The retry cap, supervisor
limits, preservation proof, attestation and lease fences are unchanged.

After deployment, SRE must observe a remediation-publishing closer waiting for
its exact head's checks, evaluating the predicate after green, and merging in the
same run. Offline fixtures establish ordering, not a live receipt.


### Closer scan deadlines (CLOSERSCANREAD-01)

The launch census uses nominal idle budgets of 30 seconds per pass, 10 seconds
for its batch snapshot, and 8 seconds per individual launch read. All three
scale through `loadAwareTimeoutMs`; the snapshot receives at most half the
remaining pass to preserve fallback time. A failed or timed-out batch is never
passed to the individual reader as evidence. Each launch receives its own bounded
read, including retry descendants. Unreadable ownership continues to refuse dispatch.
Individual failures retain their own reason; a batch timeout cannot turn a
definitively missing launch into an unreadable result. Both a bounded read expiry
and a thrown `ETIMEDOUT` carry `timedOut: true`.

The total budget defers untouched records without changing their durable state.
An in-process cursor starts the next census at the first deferred record; restart
starts a fresh scan. Synchronous capacity checks neither consume nor change this
census cursor and exclude inactive historical records before evaluating the pass
budget. Deferred eligible records retain the existing bounded capacity hold and
remain same-PR ownership reservations. The all-missing/read-failure safety quorum
still prevents speculative retirement of missing launches; any deferred record
also prevents missing-row retirement until a complete census proves it safe.

`ama_closer.launch_scan` logs snapshot outcome (`ok`, `timeout`, `error`, or
`unused`), elapsed milliseconds, row count, individual read count and deferred
count once per completed census. A timeout during custody recovery is retained as
`scan-snapshot-timeout` diagnostic evidence; it does not authorize a closer.
After deployment, SRE restarts the watcher through its registered restart path
and observes closer wakes within two passes. Workers do not perform that live step.

## Change notes

### DISPUTECURRENCY-01 — review applicability after lane remediation

A patch-equivalent rebase followed by launch-attributed remediation or PR
updates can preserve the cited findings for fresh adjudication on the live head.
Earlier withdrawal evidence still requires rebase-only proof.

### CAPREHEAD-02 — exhausted-cycle builder recovery

A known exhausted cycle is eligible for capped-PR maintenance: the shared
`owesExhaustedHeadVerdict` contract describes the promised new builder head.
The daemon still classifies history, then selects squash for exhausted cycles,
including builder-only histories that would otherwise select merge-main. The
worker produces one fresh builder commit above main, without closer/hammer
trailers, copied attestations or final-round provenance. The watcher classifies
that actual new head before `admitExhaustedHeadVerdict` requests its one verdict
with budgets preserved. The new head starts a separate per-head closer episode;
the existing lifetime ceilings still apply. No new persisted field, budget,
lease or gate is introduced. CAPREHEAD remains interim pending MLR.

Unknown cycle evidence fails closed with `cycle-unknown`. A dispatch or proven
live closer/builder/CAPREHEAD custody suppresses the R07 budget page for that
pass. Unknown custody, failed dispatch and all other refusals retain escalation.

After merge, the build manager confirms express float and watcher restart.
Acceptance requires natural traffic: `ama.cap_rehead.dispatched`, the new head's
`system-exhausted-head-verdict:<sha>` admission, and merge without operator
intervention. Offline fixtures do not constitute that live receipt.

### CAPREHEAD final recovery semantics

Terminal/ineligible CAPREHEAD skips, including disabled, unknown cycles, lifetime caps,
red checks and unreadable evidence, fall through to existing overdue R07
recovery/escalation. A positively live canonical CAPREHEAD launch (including a
live retry) retains custody at any head; terminal or unknown evidence cannot
suppress the existing page. Notification reads recheck that launch before
delivery. No skip grants merge, review, retry or lease authority.

The daemon resolves `squash` or `merge-main` with its canonical runtime root
before reserving and binds mode/repo/PR/branch/oldHead into an owned prompt.
A worker with a moved public head stops without publishing. It never needs a
review-module checkout or its dependencies. The optional diagnostic CLI requires
`--root-dir CANONICAL_RUNTIME_ROOT`; unknown provenance refuses classification.
Submission shares the coexistence operation deadline and retains an unacknowledged
reservation after ambiguous failure. Canonical settled verdicts are `approved`
and `comment-only`. No additional retry budget or review waiver is introduced.

Node schema comes first. Before placing either CAPREHEAD leaf in shared YAML,
land the matching Python/shell strict-reader companion in agent-os. Until then
the review-service environment kill switch is
`AGENT_OS_ROLES_ADVERSARIAL_MERGE_AUTHORITY_CAP_REHEAD_ENABLED=false`.
After ordinary submodule deployment/restart, observe one natural active-builder
notice suppression and a terminal skip reaching the existing overdue page.
No synthetic production launch, settings flip or manual reservation repair is
part of this source change.

Rescue qualification for EXHAUSTEDHEADOWNER-01: closure consumes the exact-head
`system-exhausted-head-verdict:<sha>` admission receipt after watcher provenance
classification. A missing closer carry-forward proof alone is not builder
provenance. Final-round handoffs and existing closer attempts keep their owner;
returning delivered heads retain recorded same-head/lifetime caps.

For a final-remediation reopen report, compare the exact live head at claim
with the native job's `revisionRef`, `completion.workerPushedHeadSha` and
`reReview.nextAction.head`. Inspect the commit range and any authenticated
publication connecting those endpoints. A later rescue push can preserve
the original findings through ancestry while still owing a verdict on its
own head. A closeout comment alone cannot bind the new publication.
Correlate the request reason and intent with the claim and the reviewer's
first useful output or posted review. The `FINAL round attempt` banner
identifies the prompt stage and remediation-round context. Audit exact-head
required checks and any later review or operator veto independently. See
[the watcher transition](STATE-MACHINE.md#exhausted-cycles-and-new-builder-heads-exhaustedheadowner-01)
and [the AR2027 replay](https://github.com/laceyenterprises/adversarial-review/commit/3e2a0d6408dc290cbd7f08b27c44e27b80d3930f).

HAMGITTOKEN-01 final timeout ownership: bounded submodule sync exports `HAM_GIT_SYNC_BOUNDED=1` only for its child, so the metered Git wrapper yields its default 30-second timeout to the existing outer 120-second bound. Snapshot and pushed-attestation proof calls use the exported `HAM_NODE_BIN` resolved at phase entry; extracted-function tests must run that same runtime setup. No merge, credential or cancellation predicate changes.

Both bounded Git paths use the same TERM/wait/KILL deadline owner. Submodule expiry waits for child cleanup before returning 124, rather than replacing the deadline owner with Node and losing child cleanup to SIGALRM. An offline shortened-deadline fixture verifies lock removal before return; the production submodule bound remains 120 seconds.


## Positive conflict before CI (CONFLICTBEFORECI-01)

A published `CONFLICTING`/`DIRTY` head enters bounded native repair before
waiting for absent PR checks. Initial verify-head and the pre-predicate CI wait
share the existing fenced rebase path; exit 21 releases the lane and directs
Appendix D. Reacquisition repeats cancellation, hold and immutable-head checks.
UNKNOWN alone observes; nonconflicting main movement retains outside-lease validation.
Repair preserves reviewed source and current-main semantics, stops on publication
failure, and requires new-head checks and normal merge authority. Existing native
owners retain custody. See [the governing state contract](STATE-MACHINE.md#conflictbeforeci-01--positive-conflict-precedes-absent-ci)
and [RCA/activation boundary](https://github.com/laceyenterprises/adversarial-review/commit/f92f7def43ea074a7d91b6613955cf5e34f4339a).


### Repair-fence repository identity constraint

`retire-legacy-repair.mjs` supports canonical lowercase repository selectors and
ledgers whose stored `repo` exactly matches that selector. Mixed-case or
pre-rename ledger identities refuse with `legacy-repair-reservation-mismatch`
or `cwp-repair-reservation-mismatch` according to the selected variant.
Historical aliases are used to
identify and retain competing dispatch custody. Use the normal reviewed
repository-rename recovery before attempting retirement of a noncanonical ledger.

The producer reservation read uses its `READ_EPOCHS` Node expression and
`readHammerRetryCapLedger`, a direct read with no retry mutation flock or
closer-intent lock. The optional owned-fixture integration check validates it
while both outer locks remain held. Never infer canonical absence merely from
this file read; committed producer fencing and canonical global checks remain
mandatory.
