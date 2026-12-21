# Data Model - Finalization Ledger

**Owner:** ARC-15 Merge Authority v2
**Store:** `data/reviews.db`
**Schema surface:** `migrations/20260717_finalization_ledger.sql`
**Runtime surface:** `src/finalization/ledger-store.mjs`
**Source of truth:** `src/finalization/ledger-store.mjs`, `src/finalization/queue-store.mjs`, `src/finalization/queue-admission.mjs`

## Purpose

`finalization_ledger` is the append-only, per-subject event ledger for Merge
Authority v2. It records finalization facts for a subject: head revisions,
review verdicts, check-settlement observations, attestations, remediation
dispatch/conclusion events, budget exhaustion, operator overrides, and authoritative
landing/closure facts. Escalations retain a recovery owner rather than settling
PR execution; finalization additionally requires delivery evidence.

MLR-13 adds `launch_custody_observed`, pinned to repository/PR/head with a
launch id, stable source/idempotency key and original event time. Its `custody`
payload preserves requested, admitted, deferred/refused with reason, running,
terminal and workspace observations. Worker-run terminal scope remains distinct
from launch terminal scope. Workspace evidence carries worktree, branch, head,
dirty (boolean or unknown), launch liveness and a freshness bound of at most
180 seconds. A terminal dirty holder is evidence for the MLR-06 consumer;
ingestion makes no closure or salvage decision. The off-pass Agent OS bridge
uses this store's existing `append` API and acknowledges only a committed row.
Replays retain the original sequence and event time; reuse of a key with different
custody content refuses acknowledgment. The CLI resolves the root and requires
an existing `data/reviews.db` owned by the current OS user (including root and
data directory ownership); it never creates a store. Invalid custody payloads
from a newer producer rehydrate as `unknown:launch_custody_observed` passthroughs,
while writes remain strict. They grant no freshness evidence.

The fold's `eventCount` and `eligibilityEventCount` include every row. Queue merge
issuance compares that counter and the shared workflow decision: a new holder,
including an unknown custody payload, invalidates an in-flight authorization.
Custody ingestion remains off-pass; it does not synchronously query launches.

Queue GSR receipts report `present: false` when the database or lane table is
absent. Drain returns `accepted` only if the stored token matches the request
(including an identical-token replay). Resume returns `released` only when it
deletes the matching hold. The CLI prints the receipt and exits nonzero for a
refused drain or unreleased resume, including a missing-store resume.
The `custodyFreshness(event, now)` projection returns non-fresh, unknown
liveness and no terminal dirty worktree evidence when custody data is absent,
so consumers can safely project heterogeneous event streams.

Eligibility is not stored as mutable state. Consumers replay rows for one
subject in `seq` order through `src/finalization/ledger-fold.mjs`, then pass the
projected state to `src/finalization/eligibility.mjs`.

MLR-07 composes the existing next-action snapshot observer with the append
API and `finalization_shadow` in one app-store transaction. All event types
accept the existing optional `idempotency_key`, retaining original event times
on replay. Only a changed head appends `revision_advanced`; readable review,
exact-head required-check rollup, mergeability and exhaustion observations
retain provenance. Unchanged facts do not append again when poll timestamps
advance; keys identify fact transitions and preserve returns to earlier values.
The daemon reuses one app-root connection, converging schemas once per handle.
Configured required contexts are unioned with readable branch-protection contexts;
when protection is unavailable, the configured set still applies through the
shared CI classifier (an empty rollup still fails closed). An omitted observation
domain in a lightweight snapshot leaves prior facts intact. An explicitly failed,
unknown or incomplete refresh of previously settled evidence escalates instead
of reusing earlier green evidence. Partial or failed evidence never becomes a merge.
Custody continues to arrive through the existing off-pass bridge.

Shadow `payload_json` additionally retains optional `live` evidence
(`source`, `lane`, `sourceRef`, `terminalOutcome`, proposed classification) and
`dedupeKey`, using the existing MGQ-07 unique index. No table/column migration
or session-ledger SQL is introduced. Live comparisons are observational and
never claim a queue lane or call an execution adapter. MLR-04 promotion counts
distinct organic terminal subjects once, with head-move/exhaustion landing
examples; full-history unresolved divergences and fold errors block readiness.
See the [triage guide](../finalization-shadow-divergence-triage.md).

## Table

Table: `finalization_ledger`

| Column | Type | Null | Contract |
|---|---|---:|---|
| `seq` | `INTEGER PRIMARY KEY AUTOINCREMENT` | no | Global append order for replay. |
| `domain_id` | `TEXT` | no | Subject domain, such as a repo or integration domain. |
| `subject_external_id` | `TEXT` | no | External subject id inside the domain. |
| `event_type` | `TEXT` | no | Finalization event vocabulary name. Unknown future types are preserved for forward-compatible folds. |
| `revision_ref` | `TEXT` | yes | Revision-scoped event head/reference. Subject-scoped events leave this `NULL`. |
| `at` | `TEXT` | no | ISO-8601 event time. Time enters the fold only through this data. |
| `source_ref` | `TEXT` | yes | External provenance, such as a GitHub review commit id, check-run id, or ledger row id. |
| `idempotency_key` | `TEXT` | yes | Append idempotency key for dispatch-style replay. |
| `payload_json` | `TEXT` | no | JSON object carrying type-specific fields not promoted to columns. Defaults to `{}`. |
| `recorded_at` | `TEXT` | no | SQLite write timestamp, defaulting to `datetime('now')`. |

## Indexes

- `idx_finalization_ledger_subject` on `(domain_id, subject_external_id, seq)`
  supports full subject replay in append order.
- `finalization_ledger_idempotency_unique` is a partial unique index on
  `(domain_id, subject_external_id, event_type, idempotency_key)` when
  `idempotency_key IS NOT NULL`, so replaying a dispatch append cannot duplicate
  durable work while events without idempotency keys remain unconstrained.

## Event Mapping

`src/finalization/ledger-store.mjs` stores these event fields in dedicated
columns: `type`, `subjectKey`, `revisionRef`, `at`, `sourceRef`, and
`idempotencyKey`. All remaining event-specific fields are serialized into
`payload_json`.

Writes are strict: `append()` validates events through `makeFinalizationEvent`
before inserting. Reads preserve forward compatibility: known event types are
rehydrated through the strict constructor, while unknown future event types are
returned losslessly; an unrecognized safety fact selects owned evidence refresh.

## Operational Contract

- Rows are append-only. No update or delete path is part of the Merge Authority
  v2 contract.
- A crashed executor resumes by reading and folding the subject ledger from the
  beginning.
- External facts must carry `source_ref` provenance whenever the producer has a
  durable external identifier.
- The canonical schema owner is this document plus
  `migrations/20260717_finalization_ledger.sql`; update both when the persistent
  shape changes.

## Repository/base queue (MGQ-01)

`migrations/20261023_finalization_queue.sql` adds four tables in the same app
store. `openFinalizationQueueStore` (exported from `ledger-store.mjs`) converges
the additive queue schemas in one immediate SQLite transaction, reading migration
SQL before starting that transaction. A nested call uses a savepoint within the
caller's existing transaction. A failed migration rolls back the schema changes
from that call. Existing subject events and leases
retain their meaning.
No caller or lane is activated by this migration or by opening the store.

| Table | Identity and durable fields |
|---|---|
| `finalization_queue_lane` | Primary key `(repository, base)`; monotonically increasing `generation`, `route_generation`, `owner_id`, `owner_state` (`idle`, `active`, `parked`), acquisition/heartbeat/expiry timestamps, reason, atomic readiness counter. Rows survive release so fences cannot repeat. |
| `finalization_queue_entry` | `entry_id`; unique `(repository, base, pr_number, admission_head, admission_generation)`; unique handoff, ack and readiness sequence within the lane; phase and JSON projection. |
| `finalization_queue_event` | Global append `seq`, lane, event type, event time, JSON payload. Lane index orders replay. Events are append-only; projection writes and events commit in one immediate transaction. |
| `finalization_queue_operation` | Globally unique operation id, lane, entry, owner and route generation, push or merge kind, intent JSON and nullable result JSON. Under active repository custody policy, merge intents start with `invocationPending: true`. The owner changes it to `false` under the issuance lock before invoking the merge transport. |

At takeover, an unresolved merge with `invocationPending: true` records
`not-applied` with source `queue:merge-not-invoked` and can re-evaluate the
same entry. A null result after the checkpoint, on a legacy intent without the
flag, or on a push still requires the existing drain and reconciliation.

`migrations/20261109_finalization_queue_gsr.sql` adds
`finalization_queue_gsr`: `singleton INTEGER PRIMARY KEY CHECK(singleton=1)`,
`token TEXT NOT NULL`, and `at TEXT NOT NULL`. An absent row permits issuance.
A maintenance row fences both claims and operation-intent creation in the same
immediate transaction used by the queue writer. Only a matching original token
can delete the row. Drain and resume retain entries and ambiguous operations;
MGQ reconciliation still owns their outcomes. Status and steer return receipts
without changing routing. A cold queue is held before a future lane can issue.

Repository names normalize to lowercase. Base refs are case sensitive short
branch refs; full `refs/*` aliases and malformed branch refs are rejected.
Independent repositories and bases have separate counters, owners and locks.

An acknowledgement atomically allocates readiness and stores the entry and event.
Duplicate admission/handoff/ack identities return the original entry; conflicting
content fails. The entry JSON retains admission head/generation, handoff and ack
ids, expected old head, candidate, exact base, proof, checks, decision, delivery,
reason, original acknowledgement time and patience. Signed evidence and handoff
coverage validation belong to the subsequent handoff adapter; a storage ack
alone grants no eligibility or remote mutation permission.

Patience records `startedAt`, `nominalMs=1800000`, `effectiveMs`,
`ceilingMs=3600000` and absolute `deadline`. Scaling occurs once at first ack.
Duplicate ack, readmission, phase changes, base movement and replay cannot replace
it. Per-call waits scale nominal inputs once, then clip to the remaining absolute
deadline, finite ceiling and Node timer ceiling. Expired waits return zero.
Owner expiry is caller-supplied policy time, never load-scaled patience.

Actionable phases are `acknowledged`, `ready`, `rebasing`, `publishing`,
`waiting-checks`, `finalizing`. Only their first entry by readiness sequence can
advance or issue a mutation. `merged`, `returned-to-closer`, `closed-observed`
are terminal for this admission. `parked-hold`, `parked-permission` and
`parked-infrastructure` are outside actionable order; readmission explicitly
allocates a new readiness sequence at the tail without replacing patience.
Repaired terminal admissions require a fresh admission generation.

`foldQueue` replays acknowledgements, progress, owner changes and operation
intents/results independently of the subject eligibility fold. It accepts a
snapshot for tail replay. Unknown event types do not change that projection.

### Mutation and takeover safety

`createQueueOwner` is exported from `executor-lease-store.mjs`. It resolves the
single-host `fs-ext` adapter against the actual canonical DB/root and directory
owner. Every claim, renewal, release and remote issuance uses the same per-lane
nonblocking kernel lock. Lock files under `data/finalization-queue-locks/` must
never be removed/replaced during operation. The DB and locks must share one
local filesystem/root; multi-host ownership is unsupported.

The lock spans durable intent, adapter invocation, completion/drain and result
append. A paused issuer keeps the lock: takeover returns
`owner-operation-in-flight` without transferring ownership. A process paused
outside issuance may lose its generation; on resuming it fails the DB fence
before invocation. Progress, renew and release check owner id, generation,
route generation, active state and unexpired owner time. Release preserves the
generation counter. When the watcher yields with an unresolved intent, it parks
the owner and retains the prior identity and intent for reconciliation without
waiting for owner expiry. A successor still needs the issuance lock and proven
drain and outcomes before taking ownership. Other release callers must resolve
all intents first. Operation ids deduplicate before invocation, including
retries in the same timestamp tick.

An adapter invocation must include all associated requests and subprocesses in
its lifetime and must not resolve before they drain. An exception or unproven
result retains the intent. After a crash, acquiring a lock does not prove that
remote work or orphaned subprocesses stopped. Before transferring ownership,
an injected recovery adapter must stop/drain the previous execution tree and
return authoritative outcomes for **every** unresolved operation, plus source
references for both drain and outcomes. The core has no default remote recovery
adapter. Missing, partial or unreadable proof parks the lane with
`prior-operation-quiescence-unproven`; elapsed expiry never manufactures proof.
A later recovery attempt can reconcile these intents under the lock.

After drain and intent reconciliation, publication recovery consumes a live
observation with provenance: candidate head plus unchanged base resumes checks;
expected old head resumes publication with a **new** operation id after proven
non-application; an unrelated head returns to the closer. Outside base movement
returns to rebasing and clears checks under the original deadline. Unknown or
merged lifecycle observations park for the later authoritative merge receipt
reconciler. These primitives do not replace final eligibility, holds, expected
head push/merge protection, credentials or the emergency execution brake; later
executor slices compose those adapters before any live route exists.

## Durable closer handoff (MGQ-02)

`migrations/20261024_finalization_queue_handoff.sql` adds
`finalization_queue_handoff` in the same store. `openFinalizationQueueStore`
converges both additive queue migrations. No runtime route is installed.

| Column | Contract |
|---|---|
| `handoff_id` | Globally unique submitter id; conflicting reuse is refused. |
| `entry_id` | Unique reference to the acknowledged lane entry. |
| `repository`, `base`, `pr_number`, `admission_head`, `admission_generation` | Unique admission tuple. Repairs require a fresh generation. |
| `payload_digest` | SHA-256 of canonical handoff JSON, also retained in entry/event `handoffDigest`. Object-key order is irrelevant; arrays and signed fields are retained. |
| `handoff_json` | Immutable submitted identity, provenance and complete finding dispositions. |
| `evidence_json` | Immutable trusted observations, including original signed records and verification references. |
| `ack_json` | Immutable admission tuple, entry/handoff/ack ids, digest, original readiness sequence and acknowledgement time. |

`createQueueHandoffService({store, evidenceAdapter})` is a composition-only v2
port. `submit(handoff, {deadline})` returns the persisted ack;
`readAcknowledgement(admission)` and `readReceipt(admission)` read it back.
`resolveQueueHandoffStore` supplies the shared durable reader/writer. Read-back
checks the receipt digest and entry linkage, failing closed on inconsistencies.
An MGQ-01 storage-only acknowledgement has no validated handoff receipt and
cannot establish closer completion.

Handoff schema version 1 contains `lane`, `prNumber`, `head` (pushed head),
`admissionGeneration`, `handoffId`, `worker` and `closer` (each has worker id,
worker class and launch-request id), `sourceReview` (`id`, `commitId`), produced
and reviewed attestation references, primary-change intent/reference,
exact-head validation/publication references, and `dispositions`. Each
disposition retains review id/commit, finding id/severity, evidence head and
source reference. `fixed` and `withdrawn` require concrete fenced evidence.
`fixed` also requires changed paths. In production, fix credit is attested by
the entitled Hammer's exact-head audit and a patch for the named file. The file
patch provides supporting evidence and does not establish that individual finding
lines changed. `withdrawn` requires an explanation and
source path/line locations. `deferred` is an unresolved non-blocking finding
with the authenticated audit reference. It requires the production handoff's
trusted `evidence.strictNonBlockingRemediation: false` and `reviewProof`.
Old receipts may omit the policy field and continue to require fix or withdrawal
evidence for every finding.
Acknowledgement and budget exhaustion are never finding dispositions.

Optional `reviewProof` (`digest`, `head`) binds a hammer handoff (MRQ-21) to the
review evidence it relies on: the 64-hex digest of the reviewed head and the
terminal-remediation audit the hammer published for the exact head, computed by
`hammerReviewProof` in `src/finalization/hammer-queue-handoff.mjs`. When present,
`head` must equal the handoff head and the trusted observation must carry
`reviewProof` with `ok: true`, the same head and digest, and a `sourceRef`.
The production receiver also records the App audit's observation time in
`evidence.reviewProof.observedAt` and retains the service-signed produced
observation with the original reviewed record and `builderAttestation`. The produced payload binds the
closer launch, audit comment and review-proof digest. Its signature lives in
this receipt. Existing HQ head-attestation records do not change.
Receipts without the field (committed before MRQ-21) still validate unchanged.
Hammer handoffs use a stable `handoffId` and admission generation 1 per
`(lane, PR, head)`; a moved head needs a new review and a new handoff.

Canonical handoff/evidence JSON accepts ordinary and null-prototype dictionaries
with JSON values; dictionary prototypes and object-key order do not affect the
digest. Arrays retain their order and non-JSON values remain invalid. Commit SHA
syntax accepts lowercase, uppercase and mixed-case 40-character hex. Original
SHA text, signed records and exact evidence/identity comparisons are preserved;
callers must use consistent SHA spelling across matching references.

The trusted adapter's `read({handoff, timeoutMs, signal})` is supplied by runtime
composition independently of the submitting closer. It must resolve sanctioned
live PR/review, identity, signature-verification, publication, primary-change
and validation reads; paginate the **complete applicable finding inventory**;
and honor the already-sized timeout and abort signal. Its observation fields are:

- `subject`: exact lane/PR, open state, pushed head and source reference.
- `review`: source id/commit/reviewer identity, `complete: true`, source reference and every
  applicable blocking/non-blocking finding, including other applicable reviews.
  Findings retain id, review id/commit, severity, source reference and currency.
- `currency`: independently proven review-to-pushed-head currency, using the
  existing review-currency vocabulary with a source reference.
- `identities`: successful independent worker/closer launch verification,
  matched identities and source reference.
- `attestations`: references, original signed records, verifier results and
  source references. Produced binds the closer launch/class to the pushed head;
  reviewed remains pinned to the original signed review commit. `valid` means
  cryptographic verification by the trusted surface, never a submitter flag or
  a signature-shape check.
- `primaryChange`, `localValidation`, `publication`: successful exact-head
  observations matching submitted intent/provenance references. MRQ-20 also
  admits `localValidation.result: unknown` only with `ciAuthoritative: true`,
  `cleanCheckout: true` (or `coverageComplete: true` on legacy receipts),
  `cleanup: finished` and `localFailureObserved: false`. Production obtains the
  result from the exact-head, launch-bound App audit's `HAM-Queue-Validation`
  trailer and persists it in the admission evidence. A missing or malformed
  trailer refuses a new handoff. Final merge requires the completed evidence and
  non-empty declared green contexts on the exact candidate. A direct
  clean admission has no Hammer battery and keeps its existing CI-only evidence
  contract after signed, exact-head, zero-finding review validation.

The validator compares inventory, complete coverage, currencies, identities,
signed subjects and provenance mechanically. It never calls a model or requests
another review of terminal adjudication. Missing/unreadable evidence refuses
acknowledgement. There is no default permissive identity fallback or production
evidence adapter in this slice; later composition must supply it before routing.

One immediate transaction stores entry, readiness/deadline, event, full handoff,
evidence and ack. Failure rolls everything back. Concurrent identical submissions
return the same entry/ack; conflicting reuse fails. After commit, lost-ack retries
need no remote read and retain the original infrastructure patience. Evidence-read
and DB-lock waits each scale a nominal 5-second budget once, cap at 30 seconds
and clip to the remaining submission deadline (default 30 seconds). The actual
read timer aborts and refuses late evidence. DB wait settings are restored.
Owner expiry remains independent of submission and entry patience.

`createCloserQueueHandoffBoundary` in `src/ama/closer-queue-handoff.mjs` submits
and confirms the same durable ack before invoking an idempotent resource-release
callback. Failed publication, unconfirmed replies or store errors cannot claim
completion or release resources. A retry can confirm/release after a lost reply.
Its `dispatch()` suppresses duplicate closer launch only for a validated receipt
at that exact admission tuple; unknown reads fail closed. Later lane routing must
compose both methods. Legacy dispatch and `bin/hammer-review-handoff.mjs` remain
unchanged; the compatibility helper still marks retry and is not a queue ack.

Bot derivations attach to the entry candidate/proof and original `handoffDigest`.
They never rewrite dispositions, signed heads, subjects or signatures. The focused
fixture advances a candidate and replays events while asserting the complete
original receipt is unchanged. Rebase preservation and final eligibility belong
to their later slices; handoff storage alone grants no merge permission.

## FIFO admission and clean reviews (MGQ-03)

`migrations/20261025_finalization_queue_admission.sql` adds the app-owned
`finalization_queue_clean_review` table: `entry_id` is the primary/reference key,
`input_json` retains the immutable direct-admission request, and `evidence_json`
retains trusted signature, identity, review, publication and validation reads.
Opening the writable queue store converges all three queue migrations.

`createCleanReviewService` accepts the same provenance envelope as a handoff,
without `closer` or `dispositions`. The worker is the produced-attestation
principal. The source review must be signed at the exact admission head, have a
complete empty finding inventory and a settled-success verdict. Shared handoff
validation checks original signed subjects, producer identity, primary-change,
publication and validation evidence. No closer is dispatched or fabricated.
Missing signatures, findings or stale evidence refuse admission atomically.
The trusted reader has the same verification responsibilities as MGQ-02.

Clean and remediated entry acknowledgements allocate readiness in the same
immediate transaction/counter. No timestamp, source class or priority changes
order. Deterministic ordering uses `(readiness_seq, entry_id)`. Duplicate clean
submissions return the existing entry, including its original acknowledgement
and patience; conflicting input is refused. The immutable receipt and initial
acknowledgement event retain the original evidence and readiness position.

`createQueueAdmissionService({store,liveAdapter})` consumes validated receipts
and exposes `reconcile({fence,entryId,deadline})` and `order(lane)`. A trusted live
reader supplies fresh exact lane/PR/head/base SHA/state/complete labels, identity,
branch push rights, repository rules and existing structural eligibility inputs,
all with source references. Normal clean admission also requires the final live
current-head review read; the complete terminal-remediation receipt uses the
existing exception without another review or model judgement. An empty handoff
inventory still requires the normal final current-head review read.

The shared `evaluateMergeEligibility` evaluates structural inputs and mandatory
primary-change evidence. Admission defers CI greenness and a mergeable BEHIND
branch to their execution phases, retaining the classifier result. It does not
set checks green or authorize merge. Unknown mergeability, rules or identity
park infrastructure; denied/unknown write rights park permission. Existing
operator hold labels and unreadable/malformed labels park hold. Closed/merged
observations become `closed-observed` with their live-state reason, without a
closer or an assertion that this queue merged the PR. A foreign head returns for
fresh adjudication. Execution phases remain owned by later executor recovery.

Terminal structural returns retain the matching `primary-change-reverted` or
conflicting `pr-not-mergeable` reason, even alongside an earlier infrastructure
failure. Infrastructure-only failures still park. Admission compares valid SHA
identities case-insensitively and review IDs as strings; shared structural checks
use the equivalent primary-change head spelling without rewriting evidence.
Labels are normalized to names after complete-label validation.

Every progress event increments retained `progressVersion` (older entries begin
at zero), fencing even identical observations within the same timestamp.
Entry JSON gains `admission`: kind, observation timestamp, live subject,
structural reference/classifier result, current review where applicable,
identity and permission observations. Progress events retain this history.
New progress events also retain `priorPhase`, captured before applying
`patch.phase`. Older events may omit it and continue to replay from their patch;
no historical events are rewritten.
The writer compares the complete pre-read entry snapshot after each await;
superseded reads cannot overwrite newer holds/recovery even after a phase cycle.
The owner fence and original deadline are checked again inside the transaction.
Held/unreadable entries leave actionable order. Recovery requires fresh reads
and allocates readiness at the tail on the same entry; patience and history
survive. Repairs of terminal work require fresh evidence and a new admission
generation/entry. Duplicate wakes allocate neither another position nor patience.

Live reads and SQLite writer waits use nominal 5-second budgets scaled once,
clipped to the original entry/submission deadline with a 30-second finite ceiling
and Node timer cap. Clean submission defaults to a 30-second absolute bound;
entry patience remains nominal 30 minutes with a 60-minute ceiling. Read timers
abort and reject late evidence; SQLite busy settings are restored. Expired
admission returns ownership to closure evaluation and enqueues a durable page.
A fresh submission can establish new evidence for a new generation. A Hammer
submission also needs a fresh launch.
Owner expiry is independent of admission patience.
For entries without a checks/merge infrastructure probe schedule, the watcher
uses persisted `updatedAt` to space admission probes by one minute, waking at
original patience expiry if sooner. A repeated parked observation advances
`updatedAt` through ordinary progress. The one-minute cadence and original
60-minute patience ceiling limit these scheduling events to about 60 per entry.
Expiry records `admission-deadline-expired` without remote I/O and ends
admission probes for that entry. When a production
watcher encounters its own parked issuance intent, it retries authoritative
readback up to three times inside the owner recovery budget. Positive publication
or terminal merge evidence can settle the intent. An unproven outcome keeps the
lane fenced and enqueues a page keyed to the operation.

`resolveQueueAdmissionAdapters` and `resolveCleanReviewStore` also serve the
read-only deployed probe. It compares the real clean-review schema, resolves
actual receipt statements and reports counts by source/disposition plus a
bounded sample of at most 100 recent receipts. Availability establishes installed
storage/adapter capability, not live-reader composition, running watcher version,
execution routing or authority. Organic admission evidence can remain pending.

## Mechanical rebase and publication (MGQ-04)

`createQueueRebaseService` extends the existing entry JSON and progress events;
there is no additional table or migration. `rebase` contains the isolated workspace
id, head repository/ref, source receipt digest, source admission head, preflight
and last live observations, prior derivations, an author divergence warning and
stable author/operator notice intents. `publication` records the observed head,
exact base, source reference and observation time. A successful drained Git push
uses `git:push:<candidate>:refs/heads/<head-ref>` as source reference even when the
immediate API read still shows the old head; `lastObservation` retains the actual
API snapshot separately. These fields are observations
and delivery intents; storing a notice does not assert that it was delivered.
The later delivery composition owns transport and acknowledgements.

Before the owner journals a push intent, the entry persists `expectedOldHead`,
`candidate`, `exactBase`, complete proof and source receipt reference. The proof
kind is `queue-ordered-binary-v1`: one-to-one contiguous linear commits, at most
256, byte-identical ordered binary patches, unchanged author and message bytes,
no empty commits, exact replay base, and no generated-file exclusions. Full-index
patches include blob identities and hunk offsets: a conflict-free rebase touching
an upstream-modified file also fails proof. Supported rebases change disjoint
files; this deliberately conservative proof is not being relaxed. Complete
original commit objects (including historical signature headers) are retained as
`sourceCommits[].raw`, encoded as byte-preserving Latin-1 strings in JSON.
Signed produced/reviewed records and finding dispositions remain in the immutable
admission receipt at their original SHAs. Rewritten commits receive no borrowed
signature. `noop: true` records an already-current, nonempty change series without
creating a commit or issuing a push. Rewritten commits default to committer
`Queue Rebase <queue@example.invalid>`; this synthetic committer does not assert
the original signer or entitled runner identity. The immutable receipt and
operation provenance retain those identities separately.

The Git adapter initializes an isolated repository beneath
`data/finalization-git/<hash(repo,PR,admission-head)>-<unique>/`. Disposable working
repositories have disabled hooks, user/system Git configuration, signing,
autostash, rerere and submodule recursion. Raw patch output uses a byte-preserving
encoding, explicit full indexes, binary output, paths, whitespace and submodule
coverage. Failed preparation deletes its unreturned workspace in a `finally`.
Successful workspaces persist for restart verification; there is no automatic
retention sweep. Operator cleanup must preserve candidates and prior workspaces
until terminal-entry reconciliation, absence of unresolved operations and evidence
retention permit removal. A crash before preparation returns can still orphan a
workspace; production routing needs retention management.
The service first reconciles authoritative closed/merged state, even when a
receipt or workspace is unreadable. For open work it always recomputes persisted
proof before publishing or resuming; missing objects or
unprovable changes return to the closer. Conflicts are never resolved, and no
artifact generator is invoked. The API tree publisher is not a rebase executor.

Live preflight reuses admission's shared structural eligibility and hold policy,
plus explicit head-repository branch-write, force-push, fork/maintainer-edit rights
and rules provenance. Missing/denied rights park outside FIFO with a named
`author-and-operator` notice intent; unknown holds park as holds. A prior proven
candidate may be the source of another mechanical replay after an outside base
advance, retaining the full derivation chain and original patience. It does not
manufacture a current-head review or modify source signatures. Admission accepts
a published candidate only after recomputing the persisted proof from local Git
objects and matching the immutable receipt digest. A parked entry rejoins the
FIFO tail with its original patience; execution resumes a retained verified
candidate through `ready → rebasing → publishing` without preparing a new SHA.

The owner issuance lock spans the last live read and complete Git subprocess.
Publication uses the exact immutable candidate and
`--force-with-lease=refs/heads/<head-ref>:<expectedOldHead>`. An explicit remote
single-ref porcelain `[rejected]` or `[remote rejected]` refusal is persisted as
not-applied, including stale-info and protected-branch/pre-receive refusals. An
explicit successful drained push settles the intent with Git provenance without
requiring immediate API consistency; missing lifecycle evidence then parks the
entry without leaving an unresolved intent. An unrelated author head returns
to the closer. A timeout, unreadable response or unknown transport outcome leaves
the existing owner intent unresolved. Takeover still requires external stop/drain
and authoritative outcome evidence for every outstanding request; observing the
old head alone cannot prove remote quiescence.

After reconciliation, a live candidate at the exact base resumes checks without
a new commit/push. An old head permits reuse of the persisted candidate only when
there is no earlier intent or the matching intent is proven not-applied. A prior
successful result followed by an old-head observation parks instead of repushing.
An unrelated head returns to the closer. A changed base invalidates checks and
replays under the original deadline. Publication observations and prior phases
remain replayable through the existing append-only progress events.

Nominal live-read/SQLite budgets are 5 seconds with a 30-second ceiling. Git calls
use 30 seconds nominal and a 60-second ceiling; all clip to remaining persisted
patience and timer limits, scaling only nominal values once. Timeout kills the
Git process group and waits for its close; this local drain does not substitute
for remote quiescence after ambiguous transport failure. Owner expiry is separate.
The default target resolver uses canonical SSH repository remotes. Network Git
requires an explicitly injected per-operation entitled runner; the built-in
adapter refuses network execution without it and never falls back to ambient
SSH credentials. Local disposable transports use the bounded Git runner. Trusted
composition supplies fresh live rights/policy evidence and the existing
credential mechanism; no credentials enter receipts or repository configuration.
The existing finalization policy `autonomousExecutionDisabled` intercepts local
preparation and is rechecked under the issuance lock immediately before push.

### Retained payload cost

`priorDerivations` still stores complete prior proofs and rebase observations.
Progress events append the complete patched `rebase` value, including those raw
commits and live snapshots, so storage grows with derivations and wakes. This
slice remains unwired. Digest-addressed proof storage and narrower event patches
are deferred: they require a durable evidence lookup and replay compatibility
contract, rather than dropping proof bytes from an existing audit history.
Resolve that retention/compaction work before production queue routing.


Recovery verifies every contiguous derivation from the admission head, including
prior workspaces, before accepting either the current candidate or its proven
expected old head. This includes a park after a second candidate was prepared
but before publication. A computed proof mismatch returns to the closer;
unavailable Git execution parks as infrastructure, and expired patience parks
before proof execution. Both already-published paths recheck live holds and
permissions before advancing to checks. Deterministic workspace, remote, runner
or deadline refusals before transport invocation settle `not-applied` with
`git:push-not-spawned`; failures after invocation still require authoritative
results or drain reconciliation. Ambient author/committer environment variables
and `EMAIL` are removed from local Git execution so replay retains the source
author and uses the synthetic committer.

### Candidate checks and infrastructure parking (MGQ-05)

`migrations/20261026_finalization_queue_checks.sql` adds
`finalization_queue_check_page(cause_key PRIMARY KEY, entry_id, payload_json,
receipt_json)`. The payload is an immutable infrastructure incident identity
(entry, dependency, candidate, exact base and reason); a null receipt means the
existing alert bus has not acknowledged enqueue. Parking and page intent commit
in one app-store transaction. The lane is released before enqueue; delivery
retries use the same cause key in `finalization.queue.infrastructure`, including
a crash after enqueue but before saving its receipt. The existing bus owns
transport, Sentinel escalation, retry/dead-letter and delivered deduplication.
The table is an enqueue receipt journal, not a second pager transport. Retain it
with the entry audit; do not erase it to retry delivery.

The entry JSON gains `infrastructure`: dependency/head/base/reason/causeKey,
parkedAt, nextProbeAt, probeDeadline, recovered and recoveredAt. `checks` records
candidate head and base, requiredSet (normalized contexts, source and SHA-256
version), complete paginated API source references, latest run/status IDs, URLs,
normalized recency/start/completion timestamps and results. REST check-run
`createdAt` uses `started_at`, then `completed_at`; both can be null for an
unstarted run. An undated run is retained without deduplication, so a queued run
cannot disappear behind a completed success. Legacy statuses require
`created_at`. A failed final read preserves
the last snapshot as diagnostic evidence with `complete: false`; it is not green
authority. Local validation and original signatures remain in the immutable
admission receipt at their actual source SHAs.

The read-only check reader unions the existing configured required names with a
complete, versioned policy/rules observation supplied by composition. It reads
all check-run pages with `filter=all`, verifies the advertised total, and reads
all legacy status pages. Duplicate/malformed IDs, partial pages, a changing
required set, wrong check-run SHA and unavailable policy refuse certification.
Latest available creation/start/completion timestamp selects reruns within each
check producer or legacy status context; numeric REST IDs or GraphQL
`databaseId` values break ties even when GraphQL `id` is opaque.
A green status or another App cannot
replace a failed check-run producer that uses the same name. Legacy status
SHA provenance comes from the immutable commit endpoint. The shared
`classifyCheckRollup` remains the only CI classifier. Completed red returns to
the closer; empty/missing/pending/unreadable/unknown results remain waits. Only an
existing explicit per-repository no-CI policy with a fresh exact-head proof can
substitute for empty CI; an empty API result alone cannot.

The entitled GET transport accepts either SHA hex casing and combines repeated
Link header lines. A next link must retain the GitHub origin, exact candidate,
endpoint kind, page size and filter; canonical `/repositories/<id>/commits/...`
paths may supply the page number. Subsequent reads still use the original named
repository path. Malformed links and duplicate next relationships refuse the
observation.

`createQueueChecksService` consumes the acknowledgement's persisted 1,800,000ms
nominal patience, sampled/scaled once and capped at 3,600,000ms. Polls, restarts
and base changes retain its original absolute deadline. Initial SQLite reads and post-expiry bookkeeping use nonblocking locks. Every
new read/SQLite wait has a finite ceiling and clips to the remaining budget; `readQueueEvidence`
applies `timerDelayMs` to effective timers without scaling again. Owner expiry
and the fixed 60-second reprobe cadence are independent policies. Infrastructure
expiry parks outside FIFO and releases the lane, with no remediation dispatch
or budget charge. Base movement before expiry invalidates checks and returns to
rebase; an author push returns to the closer. Authoritative terminal observations
reconcile without dispatch.

Recovery persists one bounded read-only reprobe window before I/O. It cannot
reset entry patience. It requires green checks at the retained published
candidate/base, the immutable receipt, recomputation of every derivation, then
fresh lifecycle/holds/identity/permissions/structural eligibility. A no-op
candidate retains the ordinary final current-head review read; it cannot borrow
the rewritten-head derivation exception. Terminal observations after proof
reconcile without assigning readiness. A successful
reprobe rejoins readiness at the tail. Once first, it resumes the already
published candidate without rebase/push and gets one bounded observation; an
expired original deadline permits no new CI wait. Any unavailable dependency
parks immediately again. A changed base after expiry remains parked rather than
obtaining another rebase budget. Final merge authority and immediate live reads
belong to the subsequent executor slice.

When classic protection and active rulesets pin the same check context to
multiple Apps, the snapshot must include the latest successful result from
each required App. A result from another App cannot fill a missing pin.

`createEntitledQueueCheckRequest` uses the existing broker export/parser and
held-token behavior around each operation. An optional early-refresh failure
retains the entitled credential; rejected/absent credentials require successful
refresh. Refresh subprocess timeouts and API timeouts consume the same remaining
operation budget. Ambient login credentials cannot substitute. Credentials,
broker output and unredacted diagnostics never enter persisted observations.

`resolveQueueChecksAdapter` is a read-only deployed store projection. The checks
probe verifies the shipped schema, resolves this adapter and hashes actual
runtime modules. It reports bounded stored observations and enqueue counts;
missing organic evidence stays pending. Live policy, credential, pager and owner
composition and per-lane routing remain explicit later integration work. No
production route, CI check, new config setting or smoke step is installed.

### Final eligibility, merge receipts and delivery outbox (MGQ-06)

`migrations/20261027_finalization_queue_merge.sql` adds two additive tables.
`finalization_queue_merge_receipt(entry_id PRIMARY KEY, repository, base,
pr_number, candidate, merge_sha, operation_id UNIQUE, receipt_digest,
receipt_json)` holds one immutable receipt per merged entry.
`finalization_queue_delivery(delivery_key PRIMARY KEY, entry_id, kind,
payload_json, attempts, last_error, receipt_json, UNIQUE(entry_id, kind))` is
the outbox; a null `receipt_json` is a pending delivery and a partial index
keeps pending rows cheap to scan. Retain both with the entry audit; never erase
a row to retry delivery.

`createQueueMergeService().finalize` accepts only a `finalizing` entry with an
exact published candidate. Immediately before mutation it rereads, in order:
the existing emergency execution brake (an unreadable policy counts as
engaged), the per-subject v2 ledger fold (settled subjects, unresolved recovery
and explicit holds park), the immutable admission receipt and its digest against
`rebase.sourceReceiptDigest`, live lifecycle/head/base, the shared admission
predicate (holds, identity, branch rights, primary change and existing
structural eligibility through `evaluateMergeEligibility`), the recomputed
derivation proof, a complete exact-candidate check snapshot through the shared
classifier, and the identity surface. The identity read is mandatory here:
absence is not local mode, because the receipt attributes the merging bot
(`login`, `producerClass` in `closer-hammer|ama-daemon`, `sourceRef`). The owner
fence and route generation are asserted on every write. The lane fence replaces
only the legacy merge-lease execution input (`leaseHeld`); no other condition is
skipped. Each read uses `queueWaitMs(5s nominal, 30s ceiling)` clipped to the
entry's persisted deadline; nothing rescales or extends `patience`.

Outcomes before mutation: head change returns to the closer; base change
(`baseSha` differs or `BEHIND`) clears `checks` and `decision` and returns to
`rebasing` under the original deadline; a no-longer-green rerun returns
`finalizing → waiting-checks` (the only backward actionable transition the store
permits besides `rebasing`); completed red returns; holds and the brake park as
`parked-hold`; unavailable identity/receipt/observation/Git and an expired
deadline park as `parked-infrastructure` with the MGQ-05 cause journal and lane
release. Merged or closed PRs reconcile as `closed-observed`.

A passing read persists `decision` (`kind: eligible`, head/base, labels, check
reason and required-set version, structural source, primary change, proof and
receipt digests, admission kind, subject-ledger event count, attribution of
bot/closer/worker, `id: decision:<digest>`), then the owner journals the merge
intent `merge:<sha256(entryId, candidate, exactBase, progressVersion)>` before
invocation. Under the issuance lock the service rechecks the brake, entry
snapshot, settled merges, subject-ledger event count and a last live read, then
calls the existing squash expected-head surface with an already-clipped timeout
(at most 60s). A reply is never success evidence. `reconcileQueueMergeObservation`
requires live `merged` state at the candidate, a structured `mergeCommitSha`
(matching any reported SHA), `mergedAt` and `mergedBy` equal to the attributed
bot. A merged foreign head or foreign merger settles not-applied and reconciles
`closed-observed` with no receipt or deliveries. A missing SHA, lagging open
state or unknown reply leaves the intent unresolved; only owner takeover with
proven drain (`observeQueueMergeOperation`, which never invokes a merge) may
settle it. A settled succeeded operation found on restart records the receipt
without another merge.

The receipt records old (admission) head, expected old head, candidate/new head,
exact base, rebase provenance (source receipt digest, publication, proof kind,
no-op flag, digest, fork, replayed commits, derivation hop count), the complete
final check snapshot, the final decision, merge operation/method/SHA/time/merger,
attribution and the owner fence, plus `digest`. The `merged` phase, receipt,
delivery rows and a subject-ledger `merge_observed` event (actual merged
revision/principal, `sourceRef: github:merge:<sha>`, appended once) commit in one transaction. The
entry gains `merge` and `delivery: { receiptDigest, keys }`. The lane is
released before delivery.

Remediated admission receipts carry the closer under `receipt.handoff.closer`;
clean-review receipts carry `receipt.input` and prohibit closer adjudication, so
their decision and merge receipt deliberately record `closer: null`.

Delivery keys are `delivery:<kind>:<entryId>:<mergeSha>`. Kinds are
`merge-action-receipt` (the existing OPSEV1-03 accounting writer, keyed
filename, `producerClass` from the attributed bot) and `closure-audit` (the
existing AMA audit, one `succeeded` attempt per key). Each delivery is bounded
(5s nominal, 30s ceiling, scaled once), records `attempts` and a sanitized
`last_error` code, and settles only on a receipt whose id equals the key. Both
adapters are idempotent by key, so a crash after the external write but before
the outbox receipt replays without duplicating accounting. Missing adapters or
failures remain visible as pending after the lane advances.
Outbox reads and status writes retain the queue store's configured SQLite busy
timeout (normally 5s, load-scaled with a 30s ceiling) after lane release, allowing
transient writers to finish before treating database contention as an error.

`resolveQueueMergeAdapter` is the read-only deployed projection used by the
`merge` probe: receipt/delivery/pending counts, unresolved merge operations,
recent receipts (bot login and `recordedAt` projected from `merge.mergedAt`)
and pending delivery keys with attempts and last
error. Live identity, merge surface, delivery and owner recovery composition and
per-lane routing remain later integration work; an entry recovered after its
original deadline cannot merge because the owner refuses issuance past it.

### Lane routing and transfer journal (MGQ-08)

`20261029_finalization_queue_routing.sql` adds three app-owned tables, without
selecting any lane. `finalization_queue_route(repository,base,executor,
config_generation,runtime_json,transition_json,updated_at)` records the effective
executor and a pending transfer. The existing lane's `route_generation` fences
ownership; transfer increments it before awaiting drain and reconciles under the
same persistent issuance flock as queue mutations. A transition blocks both
routes. Owner parking/release events preserve ledger replay. Config generation
is a canonical effective-policy SHA-256 fingerprint, separate from that counter.

`finalization_queue_legacy_writer(writer_id,repository,base,route_generation,kind,
intent_json,result_json)` journals registered daemon/closer invocation before
its callback. A normal drained return settles it; exceptions and uncertain
attempt outcomes retain ambiguity. Legacy retains its existing lease/retry
semantics; unresolved legacy evidence blocks ownership transfer. Older/external
writers still require trusted complete drain inventory, regardless of this count.
During transfer the runtime owner's `drainAdapter.read` returns quiescence
and source references for each exact unresolved reservation by `writer_id`.
Only `createLaneRoutingController.transfer` settles those results in the
transfer transaction. An observed PR head or base does not identify a writer
reservation or prove that its remote request drained. See the
[lane transfer runbook](../RUNBOOK-ama-closure.md#per-lane-finalization-routing-mgq-08).

For the native PR wrapper, the repository/base key and subject PR number/head
come from a bounded live identity check before the native writer enters the
issuance boundary. This transient read creates no writer intent or stacked-base
hold. Unavailable, terminal or mismatched identity stops before journal entry
creation. The existing stacked-base eligibility guard owns its hold receipts.

`finalization_queue_route_return(entry_id,delivery_key,payload_json,receipt_json)`
retains rollback handoffs with stable `route-return:<entryId>` keys. After proven
drain and operation reconciliation, the legacy adapter durably acknowledges each
unfinished/parked entry. Acknowledgement and `returned-to-closer` progress commit
together; a crash/lost acknowledgement reuses the same key. Receipts, immutable
admissions, existing delivery outbox and original patience remain retained.

The read-only routing/status adapters prepare actual deployed statements and
compare shipped routing table/index definitions. Status/receipt use one DB read
transaction, resolve effective config through the existing domain/config cascade,
and project original admission/check/proof/decision/merge/delivery data. Lifecycle
metrics reuse the existing durable-event metric builder. Runtime observer build
and last registered writer build are distinct; a never-observed writer is null.
No read path converges schema or transfers ownership. See the closure runbook's
per-lane routing section for operator transfer, rollback and pending composition.

## Canary observation joins (MGQ-09)

The read-only [canary projection](finalization-queue-canary.md) joins these queue
records to privately supplied operator observations without schema changes or
an additional execution authority. Counts require unique organic observations,
immutable admission receipts and live admission provenance in one lane/window.
Runtime, recovery and rollback evidence remain separately sourced; missing
observations never become successful execution or operator approval.

## Workflow event payloads and finalization

MLR-06 extends `payload_json` through the existing strict append API; no table
or column migration is needed. Every new event requires `sourceRef` and an
idempotency key. The `workflow` projection retains these facts across heads:

| Event | Payload and replay rule |
|---|---|
| `decision_anchored` | Episode, anchor time, nominal/effective/ceiling milliseconds, policy/code version and load evidence. First anchor wins; polls cannot slide it. Admitted work starts its runtime episode at `admittedAt`, never at request time. |
| `work_consumed` | Stable work/operation identity and typed useful conclusion. Deduplicate by work identity across heads/stages/owners. Dispatch, admission refusal and kills add no debit. |
| `worker_killed` | Operation and machine cause. Reconcile effects before replacement work; preserve independently proven useful work. |
| `operation_requested`, `operation_observed` | Intent precedes issuance; an unknown result requires readback. Only authoritative absent evidence permits retry. |
| `provenance_observed` | Revision, immutable builder boundary, primary-change status, hammer commits and merge-main history. Merge-main after hammer, or a changed builder boundary, permanently makes primary evidence unknown. |
| `mergeability_observed` | Exact revision and mergeability. DIRTY/CONFLICTING select owned repair before CI waiting; hammer provenance requires merge-main rather than conflict-rebase. |
| `custody_patch_recorded`, `custody_recovered` | Record complete durable WIP before teardown. Recovery requires the same source holder, a patch, acknowledged successor and completed branch release. Held/failed teardown never releases custody. |
| `merge_observed`, `delivery_observed` | Landing records actual principal/revision and a plan disposition. Only a matching PMA plan-run receipt with verified activation (or explicit not-required disposition) permits `finalized`. Queue landing conservatively requires delivery until PMA supplies proof. |
| `page_delivered` | One acknowledged page per durable episode through the existing alert outbox. Queued/failed delivery retries the same key. |
| `evidence_refreshed` | A sourced compatible producer generation resolves unknown safety semantics; ordinary review/check facts cannot erase unknown facts. |

Exact-head review requests reuse `operation_requested` with action
`request-reexact-review` and subject-scoped operation ID
`final-remediator-review:<head>`. `operation_observed` with outcome `completed`
means the local queue accepted the request, not that a reviewer finished; its
result retains request ID, head and intent state. The existing
`explicit_review_intents` table owns queue deduplication, consumption and
head-change cancellation. No round debit or new table is introduced.
Shadow stores the would-request decision, operation ID and publication evidence
reference in `v2Decision` without creating either a live operation or an intent.

`projectWorkflow` derives owner, next action, deadline, overdue milliseconds,
reason, evidence, generation, code/policy version, freshness and page acknowledgement
from the same folded decision. Merged subjects retain a delivery owner. Explicit
operator holds survive head/code changes until an authenticated release.

The app-owned SQLite ledger remains authoritative. Agent OS adapters do not
write session-ledger SQL or create another ledger. Host custody teardown, PMA
run admission/observation and the existing pager are explicit injected ports;
unavailable composition retains owned recovery. No source test invokes them live.
