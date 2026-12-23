# Data Model - Hammer Retry Cap Ledger

`repairEpochs` is an optional ordered array. After two non-void entries,
ordinary admission allows one epoch marked `capSuccessor` per `baseHead`
and at most two counted cap successors per PR. A published head preserves
successor spend. Proven never-started epochs are excluded from both bounds. A
qualifying operator supersession may still replace a pending epoch through
the existing custody fence. When a cap successor ends on its reservation head
without publishing, the watcher records `ownerFailure` with the terminal launch
and observes the existing `repair-epoch-cap` page on that retirement pass.
`ownerFailurePagedAt` records successful alert handoff or durable enqueue.
If handoff throws, review admission continues and a later observation can retry.
PR-wide budget refusals and authorized above-cap replacements share the same
head-scoped alert latch.
Each reservation records `id`, dispatch idempotency `ownerKey`, `baseHead`,
exhaustion `cause`, `reservedAt`, `priorSpend` (series/head/lifetime counters),
`refundedSpend` and nullable `reviewHead`. It shares the existing retry-ledger
flock and closer intent lock with dispatch. A new native reservation records the
exact `dispatchProjectRef` after an authenticated preflight proves read access
for that project and the ledger repository. A refused preflight writes no
epoch or attempt, and preserves any predecessor. It stores no proof receipt.
An existing reservation keeps its original scope on replay. Legacy entries can
omit the field. A changed builder
head with a verified publication by the reservation launch or its retry binds
once, recording `boundAt` and starting new series/head/lifetime episode counters.
Confirmed `dispatchCharges` remain intact. The review-request reason
`system-repair-epoch:<id>:<head>` records admission; request/claim CAS and the
delivered-pass journal prevent duplicate review. Live/unknown reservations
exclude another writer. A replay requires the same `ownerKey` and `baseHead`.
Native follow-up custody can satisfy the reservation's queue check only through
the existing [pre-spawn claim](follow-up-jobs.md#live-pr-owner-admission-snapshot-remediationowner-01).
An HQ-owner retained final-fix submission can replay an existing `ffa-` epoch
after fresh scoped absence, a strict queue-ownership check and a compare-and-read
under the reservation lock. The comparison requires the same unbound epoch ID,
owner key, project and exact base head. It writes no epoch or observation. The
accepted Worker Pool launch supplies the same key through normal owner lookup.
The helper checks that the PR is still open at that head with a bounded,
repository-scoped GitHub identity read before owner reconciliation and again
after scoped absence, before the final custody check and replay. A missing,
failed, closed or changed live identity refuses recovery. The review row's
`revision_ref` and `reviewer_head_sha` retain the delivered review's revision;
they can precede the published final remediation and are not live-head proof.
Before admission, the watcher spaces completed observations of a pending
reservation by at least 30 seconds, recording `ownerObservedAt`,
`ownerState` (`live`, `decision-held`, `unknown`, `absent`, `absent-unfenced`, or `terminal`)
and nullable `ownerLaunch`. The optional `ownerLookupError` records
`dispatch-read-disabled` when the local dispatch read switch blocks the lookup.
A subsequent completed observation clears it unless reads are still disabled.
Canonical exact-key absence increments
`absentObservations`. An unknown or positive ownership observation clears it,
except that an unknown observation preserves an existing `absent-unfenced`
state and count for reservations other than unscoped CWP conflicts. Intent
try-lock contention alone defers an unscoped CWP observation without writing
the ledger; its state, count and observation time remain unchanged. After two
consecutive absence proofs and ten minutes from `reservedAt`, the watcher
sets `absent-unfenced`, retains the reservation, projects operator-required
custody in next-action/TTM, and sends a deduplicated SEV1 page. After the
automatic remediation round budget is spent, an operator-directed PR update can
supersede that reservation after another successful canonical absence read.
Unscoped CWP conflict reservations instead return
`repair-cwp-enqueue-fence-required` and keep custody until the committed
owner/epoch enqueue-fence retirement procedure completes.
The ledger writes `terminalAt` and `supersededBy: {kind, launch, at}` on the
predecessor and `supersedesEpochId` on the successor in one write. The
supersession kind is `operator-repair`. `launch` is the successor's dispatch
idempotency key, available before enqueue. The successor's `baseHead` is the
exact PR head to use for the publication lease. The transition preserves
prior spend, refunds and cap history.

An exact launch family with unresolved decision custody and no active
continuation records `decision-held`. Its optional `ownerLive` field is `true`
for a running process observation, `false` for complete matched worker evidence
of closed processes, and `null` when evidence is inconclusive. Older epochs
acquire these fields on observation. An unavailable launch read clears the
liveness observation and retains recorded decision custody. The decision-held
page also asks the operator to verify the loaded watcher’s dispatch-read switch
when the lookup reports `dispatch-read-disabled`. A live or queued
continuation restores ordinary repair ownership. A decision hold fences
review and replacement, including after verified publication. Expiry retains
the reservation, publication proof and spend while decision custody persists.
Complete terminal launch/retry evidence at the reservation base head retires
custody with `terminalAt`, `terminalLaunch` and `terminalReason: owner-terminal-at-base`.
At terminal retirement, the ledger also records `voidReason: owner-never-started`
and `voidEvidence: {launchId, terminalState, observedAt}` when the canonical
keyed owner read and launch-family read explicitly prove no lease or worker run
and the epoch has neither publication field. Missing, ambiguous or conflicting
start evidence leaves the terminal epoch counted. A void epoch stays in history.
A same-key replay at the original head can reserve a fresh epoch after normal
scope preflight and custody checks. The new epoch carries `voidedOwnerLaunches`,
the launch IDs already voided under its key, so a later keyed lookup can
identify its own launch. A reply containing only old launches proves no absence.
At a moved head, a successful missing-produced-attestation or foreign-publisher
read plus a terminal owner chain retires with `terminalReason:
foreign-head-after-terminal`, without binding or resetting counters. Unreadable
or invalid attestation evidence retains custody. Verified `publicationHead` and
`publicationLaunch` persist under the same snapshot check and flock, remaining
available across skipped admission ticks; head matching ignores case. The keyed
row and retry root must agree with the reservation key. Explicit ambiguity or
conflicting repository/head identity refuses ownership. Null repository and
absent head are non-contradicting; a repository basename is accepted for the
qualified reservation repository. A scoped keyed read
sends the stored project and the ledger repository to the existing producer.
Legacy CWP conflict reservations without a project use an exact key and
qualified repository, with absence available after ten minutes. The producer's
`cwp-repository-dispatch-read` grant owns the native submission-lock check;
AR validates the grant and exact selector without a separate lock attestation.
AR's closer intent check requires no unsettled local submission. An explicit
selector refusal or unproven absence scope permits one key-only fallback to
prove positive ownership, never absence. Transport failures retain custody
without a key-only fallback. Other legacy reservations use
the unscoped key.

When a legacy reservation's owner resolves to `live`, `decision-held` or
`terminal`, the reconciler records the dispatch project named by that owner
launch's own record, once, as `dispatchProjectRef` with
`dispatchProjectDerivedAt` (REPAIROWNERSCOPE-01). Subsequent exact-key reads use
that stored project and the ledger repository. An omitted or malformed
`project_ref` prevents scope derivation, but compatible launch and retry evidence
can still establish the owner state. An unresolved owner, an absent
or malformed launch record, or a record that contradicts a stored scope cannot
provide a derived scope. Unproven ownership stays `unknown` and uses the overdue
escalation below. Point-in-time absence and unreadable evidence retain custody.
Only canonical exact-key absence counts toward
`absent-unfenced`. An unbound reservation with no verified publication and
`ownerState: unknown` observed at least ten minutes after `reservedAt`
projects operator custody and uses the existing closure-wait store to deduplicate
the `repair-owner-unproven` page per reservation. The decision uses the existing
observation fields. A delayed pre-enqueue submitter can
still launch after a point-in-time absence read. Retirement compares the full
observed reservation under the ledger flock and cannot retire a bound head.
An HQ-owner command can also retire a legacy unscoped reservation at its
unchanged open base head. It sets `terminalAt` and `terminalReason:
canonical-enqueue-fenced` and stores the version 1 `enqueueFenceReceipt` read
from the canonical ledger. The receipt binds the exact epoch, owner key, base
head, reservation digest, operator and original submitter proof. An original
CWP conflict reservation can retire at a distinct current head. Its receipt
also binds the checked current head, PR branch and both canonical fence keys.
The `native-auto-merge-conflict-dispatch` submitter binds the retained worker ID,
job and result digests, and exact boot trace offset and digest. When the original
evidence is unavailable, `--ledger-absence` uses a `canonical-cwp-ledger-absence`
submitter with fresh canonical family absence and clear competing custody.
The retirement reader independently checks PR-wide HQ ownership for both CWP
variants; the ledger-absence check runs under the native submission lock.
The receipt grants no review head or launch identity. Retirement retains
the epoch entry, charge counters, refunds and other history.
Retired reservations no longer appear in next-action or TTM ownership, allowing
the existing ownerless clock/page and bounded successor.
The existing closure-wait store deduplicates the final cap page across heads.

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

`reviewHarnessRefunds` maps the SHA-256 identity of a failed reviewer claim to
`{id, headSha, failure, reservedAt, nextRetryAt}`. The identity includes failed
time, raw failure message, session and head. Reservation precedes a review-row
CAS; the CAS credits one review attempt and at most one infrastructure recovery
attempt and retains `pending-upstream` ownership. Its failure message records
`[harness-budget-refunded:<id>]`, preventing double credit after interruption.
At most three receipts may be reserved per PR across all heads; subsequent
failures retain their charges and reach ordinary infrastructure cap/alert
handling. Ledger failure text is truncated to 512 characters; the refunded
review row's failure message is capped at 4096 characters including its intact
receipt marker. The pass journal retains raw evidence. The marker preserves
retry pacing even when truncation removes the original fault text.
Already-applied receipts are read-only,
without a flock or ledger rewrite. A marker whose ledger receipt is missing
emits a warning identifying the PR and receipt, returns a null receipt without
waiting, and never credits the failure again. Retry pacing reuses the closer
inconclusive backoff, counting same-head receipts case-insensitively while
preserving stored SHA spelling. Real findings, bare signal exits (142/143),
and unqualified timeouts are not refunds. An unreadable or busy ledger defers
only its PR's admission.

`selfErrorRefunds` (optional) maps each dispatch head to the most recent (up to
32) charged launch IDs refunded for inconclusive closer outcomes: closer-originated
helper/validation/controller faults (HAMSELFERRORS-01) and inconclusive ended or
never-started launches (INCONCLUSIVERETRY-01b). The map survives series/head resets. Each refund
atomically credits series, target and lifetime counters and `dispatchCharges`'s
budget flags, and records the launch in `unexecutedLaunchRequestIds` to prevent
other refund paths from crediting it twice. A missing/mismatched/unproven charge
never refunds. Refunds are not capped. The owned-retry record
([closer-inconclusive-retries](closer-inconclusive-retries.md)) paces retries with
backoff, and its `(head, closer-inconclusive)` closure-wait receipt pages once. This is separate from PR retry exhaustion and grants no merge authority.

`hostRestartVoids` (optional, HOSTRESTARTROUNDVOID-01) records charged launches
that the orchestrator settled with the non-charging terminal class
`worker_lost_to_host_restart`, read from the launch row's structured
`failure_class` field only. Like a no-work refund, the void credits every budget
the charge has not already had back (series, target, lifetime and any transient
grant), once per charge, and voids the dispatch's `hammer` round in the
[PR round ledger](pr-round-ledger.md). Every other terminal class keeps its
charge on this path. Round voiding and per-head re-dispatch credit require a
successful refund or an existing matching `hostRestartVoids` / `noWorkRefunds`
receipt. Missing or corrupt ledgers, unproven charges and invalid counters
leave the round and per-head bound charged; the next observation retries
before any other failure accounting or successor dispatch.


`overloadDeferral` is the version 1 Agent OS wire receipt, retained across
replacement launches and review/head resets for the same PR owner. It carries
`owner`, `outcome=overload-deferred`, phase/deadline/load `evidence`,
`deferralCount`, `maxDeferrals=5`, `nextRetryAt` (epoch seconds or null),
`overloadAlert` and `alertKey=host-overload`. Existing ledger locking serializes
updates. A launch increments debt once, even when multiple observations see
its deferred audit. Retry windows are 30, 60, 120 and 240 seconds; the fifth
deferral emits one PR/head alert with phase/load evidence and releases the
overload hold to ordinary closer selection. `lastOverloadDeferral` archives the
exhausted receipt across later launches and head/series changes; it records `jobKey` and `exhaustedAt` (ISO time). Only the same job within 30 minutes of the original exhaustion inherits exhaustion and suppresses further overload refunds. `overloadDeferral` is null after release, with
`leaseWaitExhausted=true` and `deferralNextAt=null` allowing normal selection.
A later overload in the same job within 30 minutes inherits the archived exhausted count, so it immediately follows
page deduplication and release again without re-arming a multi-cycle backoff hold.
Its ordinary attempt remains charged.
Existing attempt/lifetime/target caps and lease checks still apply. Alert or
ledger-write failure remains retryable by the existing AMA pass. This debt is
distinct from failure charges.

## Stop repair lineage (STOPHOLDREPAIR-01)

The optional `stopRepairReservations` object is keyed by repair dispatch key.
Each entry is `{ headSha, refusal }`, where `refusal` is the complete original
gate refusal, including its identity, reasons, evidence, repairability and next
action. The existing PR ledger lock writes this reservation after charging the
ordinary series/target/lifetime budgets and before HQ submission. The map
survives every ordinary head/series reset with the permanent charge fields.
Legacy ledgers without it remain readable. It shares this ledger's retention;
no independent reset, TTL or refund is introduced.

Before another scoped repair submission, the dispatcher checks ancestry against
recorded source heads using immutable comparison metadata. A failing descendant
is surfaced as `repair-descendant-still-refused` with both original and current
refusals and no new launch. Unreadable ancestry refuses submission. This
conservative bound covers later failing descendants as well; passing heads use
normal closure. Same-head/key dedupe remains the recovery receipt's authority,
and existing budgets still bound other keys.

## Non-closer head series reset (CLOSERPROOF-01)

A series belongs to the heads the closer authored. When the PR head moves to a
commit the closer did not author, such as another worker's rebase of the
hammer's commit, the series exhaustion recorded for an earlier head does not
carry over. `resetHammerSeriesForNonCloserHead` decides this only from the
shared proof (`proveCloserAuthoredStaleHead`): `hammer-app-attestation-missing`
anchored at the ledger's `jobKey`, with `currentHeadHammerAttested: false`
(no authenticated hammer edge ends at the exact SHA, compared
case-insensitively). Commit trailers and author
fields are never read. The closure orchestration calls it before evaluating the
owner cap, under the existing PR-scoped lock.

The reset's `jobKey` is the proof's reviewed head (`originalReviewedHead`, the
review row's `reviewer_head_sha`), because the proof compared that head and
dispatch recorded the hammer series under it. The owner cap is evaluated under
`reviewState.headSha`, the gate's evidence head. When the two differ, the cap
already starts a fresh series for the evidence head, so the reset has nothing to
clear there.

A reset sets `attemptCount: 0`, `dispatchHeads: []` and
`closerDispatchedHeads: []`, clears the series suppression fields
(`suppressed`, `suppressedJobKey`, `suppressedHeadSha`,
`suppressedAttemptCount`, `alertedAt`) and drops the series `retryable`
refunds. `suppressionState` is cleared unless a target suppression is still in
force. Before clearing the series it persists the effective lifetime count
(`lifetimeAttemptCount`, which legacy ledgers derive from `attemptCount`), so a
reset never refunds lifetime budget. Lifetime suppression, target fields and
charge receipts are unchanged.

"A head the hammer was dispatched for" means confirmed dispatch evidence: a
`dispatchCharges` entry whose `headSha` is that head, or the head in
`closerDispatchedHeads`. The dispatch recorder alone appends to
`closerDispatchedHeads` (per series, like `dispatchHeads`); the cap-suppression
writer carries it unchanged. `dispatchHeads`, `lastDispatchedHeadSha` and
`suppressedHeadSha` are not dispatch evidence, because the suppression writer
also stamps a head the closer merely refused. A non-closer head that was only
refused therefore still gets its one reset.
The optional `nonCloserHeadResets` map, keyed by head SHA, records
`{ resetAt, jobKey, reason, priorAttemptCount, priorSuppressed,
priorSuppressedHeadSha }`. It survives every later write, so each head resets at
most once. Nothing resets for a proven or unknown proof, a proof anchored at
another head, a head the hammer was dispatched for, a lifetime-suppressed or
corrupt ledger, or a series with nothing spent. A hammer push on top of the new
head is attested, so it never resets.

## Missing phase input replacement (HAMSCRATCHRESUME-01)

The optional PR-scoped `phaseInputsReplacement` receipt stores
`{ launchRequestId, refundedAt, budgets: { pr, head } }`. It survives target
and review-series changes. A complete terminal launch chain with the named
quota-resume failure or a matching launch-bound missing-phase audit authorizes
one fresh closer. The exact `dispatchCharges` entry must exist. Matching PR and
head/epoch counters are credited once and `refundedBudgets` prevents overlapping
credits. The lifetime ceiling remains charged. Missing/corrupt accounting,
unknown/live descendants and a second broken replacement refuse recovery.
Monotonic dispatch-record `retryCount` is retained; `unexecutedRefundCount`
accounts for the one dispatch repair. This is an input repair, not a no-work
execution verdict.
For a single-attempt adapter response, an omitted or null retry chain is treated
as empty unless explicitly marked unreadable. The launch identity and terminal
audit/refusal evidence are still required; live or unreadable retries refuse
replacement.

## Operator approval re-arm (APPROVALREARM-01)

A terminal closer refusal records `awaitedInputs: [{ kind: "operator-label",
label }]`. The audit writer extracts explicit `operator-label-required:<label>`
reasons and the legacy activation-gate requirement for `operator-approved`;
other producers may supply the typed input directly. Bare label mentions do
not establish a requirement. All named inputs must appear on the same live,
open head before the closer can re-arm.

The existing PR ledger adds optional `operatorApprovalRearms`, keyed by exact
head SHA. Each receipt records `state: pending | consumed`,
`reason: operator-approval-applied`, the reviewed `jobKey`, refusal `stopKey`,
`awaitedInputs` and `grantedAt`. A confirmed launch adds `consumedAt`,
`launchRequestId` and `dispatchKey`. Creation uses the existing PR-scoped lock.
Missing legacy maps mean no grants; corrupt ledgers/counters cannot grant.
Receipts survive suppression writes, target changes and fresh review series,
so label toggles and returning to an old head cannot replenish the allowance.

For an exhausted ledger on the last dispatched head and same review series,
a pending receipt admits one extra dispatch through the series, target,
lifetime and dispatch-record retry caps. Counters are never decremented: the
confirmed launch increments them normally and atomically consumes the receipt.
Ledger lock ordering, rather than producer timestamps, determines consumption;
already recorded charge identities return before consumption. A failed
pre-launch admission leaves the allowance pending. A second refusal is capped
again. An unused receipt applies only to its exact head and review series;
it cannot enable another head or enable a disabled hammer (ceiling zero).
Ordinary terminal-state, operator hold, identity, lease, capacity, CI and merge
predicates remain authoritative. Label presence grants retry admission only;
a worker/bot-applied label may spend it, while the merge gate still checks
operator authority. A consumed receipt also identifies a fresh cap-alert episode. No config or label is added.

## Closer-revision re-arm (CLOSERREARM-01)

Each `dispatchCharges[key]` records `closerRevision`, the running
adversarial-review code revision (`REVIEW_SERVICE_REVISION`, a `git:<sha>` or
`package:<version>` string, or null when the process cannot name one). A budget
spent by one revision of the closer's code stays spent after that code is fixed,
so the existing PR ledger adds optional `closerRevisionRearms`, keyed by
`<headSha>@<closerRevision>`. Each receipt records `state: pending | consumed`,
`reason: closer-revision-changed`, the reviewed `jobKey`, `headSha`,
`closerRevision`, `spentRevisions` and `grantedAt`; a confirmed launch adds
`consumedAt`, `launchRequestId` and `dispatchKey`.

The closure pass and closer entry point first check eligibility with an
unlocked read, then confirm it under the PR-scoped lock before writing: the series or target budget is exhausted
for the head, the lifetime ceiling is not (the lifetime cap still applies and a
pending receipt never lifts it), the running revision is known, every unrefunded
charge in the current series or exact target epoch carries a recorded revision,
and none equals the running one. The series and target use their respective
refund flags. Receipt recovery uses the producer revision from the dispatch
intent and records missing legacy provenance as null. A charge with no recorded revision proves no change, so
ledgers spent before this field existed re-arm nothing. The receipt is permanent
and survives suppression writes, head changes and fresh review series: the same
(head, revision) never re-arms twice, and a different head or review series is
not covered by it. A pending receipt makes `evaluateHammerRetryCap` report
`closerRevisionRearmApplied` and not exhausted for that head and revision only;
counters are never decremented, so the next confirmed launch increments them
and consumes the receipt, and the budget reads exhausted again. A consumed
receipt also identifies a fresh cap-alert episode. No config, label or gate is
added; every merge predicate, the merge lease and the queue-owner lock are
unchanged.

### Lifetime re-arm (CLOSERREARM-02)

The lifetime ceiling is also a count of attempts made by closer code, so the
same table holds one receipt per (PR, revision) keyed `lifetime:<closerRevision>`
with `scope: lifetime`, `reason: closer-revision-changed`, `headSha` (the head the
grant was made on), `jobKey`, `closerRevision`, `spentRevisions` and `grantedAt`;
the confirmed launch that spends it adds `consumedAt`, `consumedHeadSha`,
`launchRequestId` and `dispatchKey`. The two key shapes cannot collide because a
head key always contains `@`.

A grant is written, under the PR-scoped lock, only when the lifetime ceiling is
spent, the running revision is known, no receipt exists for (PR, running
revision), the unrefunded-lifetime charges in `dispatchCharges` are exactly as
many as `lifetimeAttemptCount` and every one records a revision that differs from
the running one, and no consumed lifetime receipt names the current head as its
`headSha` or `consumedHeadSha`. Granting under a new revision marks prior pending
lifetime receipts `superseded` with `supersededBy` and `supersededAt`. A charge
with no recorded revision, a counted charge with no record, or a ledger that
predates revisions re-arms nothing. `evaluateHammerRetryCap` applies a `pending`
receipt for the running revision on an uncovered head if that revision has yet
to record a counted charge. A confirmed charge consumes its revision's `pending`
or `superseded` receipt, including charges admitted by ordinary admission or
operator approval. Its grant and dispatch heads also fence receipts already
pending for other revisions. For older ledgers, a charge with a matching
superseded receipt covers the same two heads. The lifetime ceiling and existing
charge counters retain their ordinary accounting.

## Companion and target-branch wait credits

`src/ama/companion-stop-wait.mjs` credits only exactly matched dispatch charges
whose terminal audit names solely a companion dependency wait. Matching requires
the launch ID, audit job key and target head. A genuine blocker for the same
launch prevents credit. Unmatched legacy or unreadable accounting stays charged.
Each `dispatchCharges[key]` may add `companionWaitRefund: { stopKey, refundedAt }`.
Pure `waiting-on-main` audits use the same match and write
`mainWaitRefund: { stopKey, refundedAt }` after fresh target-branch movement.
At most two charges receive `mainWaitRefund` per PR head, across stop keys,
review series and restarts. Later launches stay charged.
Existing `refundedBudgets` tracks PR, current head/epoch and lifetime credits;
series changes cannot credit unrelated counters. Refunded launches join
`unexecutedLaunchRequestIds` to prevent sibling consumers crediting them again.
Repeated polls leave counters unchanged. The dispatch-record retry bound
subtracts both kinds of credited head charges via `dependencyWaitRefundCount`
without resetting monotonic
`retryCount`. Ordinary caps still block genuine failures after float, and
ordinary lease admission retains single-flight dispatch.


## Actions infrastructure refunds (CIBLOCKINFRA-01)

After successful current-head replacement checks, only an audited all-
infrastructure CI launch with a matching `dispatchCharges` entry is refunded.
The existing `refundedBudgets` credits prevent double refunds across readers
and restarts. PR and target counts require matching charge scope; target
credit also requires the same target epoch. Lifetime credit remains attached
to the exact launch. Unverifiable legacy charges are not credited.

`dispatchCharges[key].ciInfrastructureRefund` records
`{ reason: 'checks-executed-again', stopKey, refundedAt }`. These charge
receipts survive series resets. Suppression is recomputed from the remaining
charges; real failures retain their budget cost.

**Owner:** AMA hammer dispatch retry and redrive caps
**Store:** `data/follow-up-jobs/hammer-retry-cap/`
**Source of truth:** `src/ama/hammer-retry-cap.mjs`
**Runtime surface:** `src/repair-epochs.mjs`, `src/review-harness-retry.mjs`, `src/ama/operator-hold-refund.mjs`, `src/ama/dispatch-closer.mjs`, `src/ama/dead-hammer-rearm.mjs`, `src/ama-closure-orchestration.mjs`

## Purpose

SAFETYSTOPOWNER-01 uses this same ledger for scoped safety-stop PR updates.
`reserveHammerRepairDispatch` evaluates all existing caps and writes a normal
dispatch charge under the existing PR lock before submission. Its deterministic
key binds the recovery head and refusal key. An already charged key refuses
another reservation; interrupted or uncertain submissions retain the charge.
No cap is reset, suppression bypassed, lease changed or refund introduced.

`data/follow-up-jobs/hammer-retry-cap/` records per-PR hammer dispatch counts
for the AMA closer. The ledger bounds three related retry loops:

- per-series hammer dispatches for the same reviewed head;
- lifetime hammer dispatches for the PR across fresh-review resets;
- target-redrive hammer dispatches against the same live remediation target SHA
  across different reviewed-head job keys.

The file is keyed only by `(repo, PR)`, not by head SHA, so hammer-created head
churn cannot reset quota protection. Fresh adversarial reviews may reset the
per-series counter, but they do not reset the lifetime counter. Target-redrive
state resets only when the live remediation target SHA changes.

Interrupted dispatch recovery adds optional `chargedDispatchKeys` (unique attempt keys). Receipt
recovery and ordinary receipt persistence charge a key once, before writing the
local receipt. Keys survive review/head resets and are not truncated while the
PR ledger is retained. Reconciliation retains existing suppression/page markers
and refuses to overwrite a corrupt retry ledger. Proven no-submission settlement
rolls back only the intent's pre-increment; it does not refund a launch charge.

## Files

Directory: `data/follow-up-jobs/hammer-retry-cap/`

| File | Shape | Contract |
|---|---|---|
| `<repo-slug>-pr-<number>.json` | Hammer retry cap ledger | One current ledger per `(repo, PR)`. The repo slug replaces `/` with `__` and then strips unsafe filename characters. |

## Hammer Retry Cap Ledger

| Field | Shape | Contract |
|---|---|---|
| `schemaVersion` | number | Current value is `3`. Version `3` adds permanent charge/refund identities and target epochs. Version `2` introduced the target-redrive fields: `targetRemediationSha`, `targetAttemptCount`, `targetSuppressed`, and `targetAlertedAt`. |
| `repo` | string | Repository full name, such as `owner/repo`. |
| `prNumber` | positive integer | Pull request number. |
| `jobKey` | string or null | Stable reviewed-head key for the current per-series counter. A changed known job key resets `attemptCount`, `dispatchHeads`, ordinary retry refunds, and the three per-series deferral fields below. Lifetime refund usage survives. |
| `attemptCount` | non-negative integer | Confirmed hammer dispatches in the current reviewed-head series, less ordinary retry, contention, durable non-execution and independently observed operator-label deferral refunds. Dispatches increment only after launch succeeds. |
| `lifetimeAttemptCount` | non-negative integer | Confirmed hammer dispatches for the PR across all reviewed-head series, less ordinary contention refunds (at most twelve for the entire PR), green lease-wait / legacy lane-busy refunds and proven hold-only non-execution refunds. Missing legacy values are seeded from `attemptCount`; non-finite present values fail closed to the lifetime ceiling. |
| `targetRemediationSha` | string or null | Live PR head SHA targeted by HAM remediation. This may differ from `jobKey` when the review is stale and the exhausted-lane hammer runs against a newer head. |
| `targetAttemptCount` | non-negative integer | Confirmed hammer dispatches against `targetRemediationSha` across job keys. A changed known target SHA resets the count; missing legacy values are backfilled from `attemptCount` on suppression writes and from the evaluated target count on dispatch writes. |
| `retryable` | non-negative integer, optional | Dispatches refunded because the hammer exited `succeeded` without closing its PR (HAMBG-02), or its launch failed for an infrastructure reason and it pushed nothing (CLOSERREUSE-01). `attemptCount` and the matching `targetAttemptCount` go down by one, and `retryable` goes up by one. At most `HAMMER_EXITED_WITHOUT_CLOSE_RETRY_BUDGET` (1) per series. Belongs to the series: a fresh-review job-key change resets it, on a dispatch write and on a suppression write alike. Absent until the first refund. Not the same counter as the base-branch merge gate's `retryable` (HAMGATE-01, `data/merge-leases/`): the two live in different stores and have separate budgets. |
| `retryableLaunchRequestIds` | string array, optional | Launch request ids already refunded, so a launch observed on several ticks is refunded once. Retained for the series; reset with `retryable`. RCV-08 full refunds use permanent `noWorkRefunds` instead. |
| `unexecutedLaunchRequestIds` | array of strings, optional | HAMREFUND-01, LABELGATE-01 and HOLDRELEASE-01 refunded launch identities, permanent for the retained PR ledger. Preserved across dispatches, suppression writes and fresh-review resets; absent legacy values mean no recorded non-execution refunds. |
| `operatorHoldRefundStopKeys` | string array, optional | Audit stop keys already refunded by HOLDRELEASE-01. Preserved across dispatches, suppression writes and fresh-review resets; not truncated, so older stops cannot be refunded again after launch history rolls off. Missing legacy values mean no recorded hold refunds. |
| `operatorHoldRefundedAt` | ISO-8601 string, optional | Latest successful hold-only refund timestamp. Preserved with the stop-key history across dispatches, suppression and fresh-review resets. |
| `transientRetryHeads` | object of head SHA to positive integer grant count, optional | Spent closer-authored stale-head retry grants. Default limit is one grant per head. Retained for the PR's lifetime across target churn, dispatch/suppression writes and fresh-review job-key resets; unlike refunded launch history, this map is never truncated to ten heads. Absent legacy values mean no grants recorded. |
| `lastTransientRetryAt` | ISO-8601 string or null, optional | Timestamp supplied for the latest transient retry grant, or null if none was supplied. Preserved with grant history on later dispatch/suppression writes and fresh-review resets. |
| `deferralLaunches` | string array | Launch IDs observed in ordinary deferral backoff for this review series. Includes ended, proven preflight writer refusals and stale credential rejections with no refreshed call. Those entries pace retry without crediting any charge or modifying its refund receipt. The same list deduplicates refundable deferrals across ticks. Resets on a changed known job key. At twelve deferrals the queue expires. |
| `overloadDeferral` | object or null, optional | Active v1 overload wire receipt; cleared on exhaustion release. Only same-job overloads within 30 minutes of exhaustedAt inherit the archived count. A new job or expired window starts a new bounded deferral cycle; ordinary lifetime refund caps still apply. |
| `lastOverloadDeferral` | object, optional | Archived exhausted receipt with `jobKey` and `exhaustedAt`; only the same job within 30 minutes of the original exhaustion inherits exhaustion and remains charged. Later incidents receive fresh bounded backoff. |
| `leaseWaitExhausted` | boolean, optional | Also true after overload release, with `deferralNextAt=null` for ordinary capped selection. Whether the latest deferral is proven green exact-head merge-lease wait exhaustion or HAMLANEWAIT-01 legacy lane-busy contention. When true, ordinary contention queue expiry does not apply. Green lease waits skip backoff; legacy lane-busy waits use `deferralNextAt`. Preserved in the same reviewed-head series; reset on a changed known job key. |
| `leaseWaitLaunches` | string array, optional | Lease-wait or legacy lane-busy launch IDs already observed and refunded, retaining the newest 64 for deduplication across ticks and other refund paths. Preserved in the same reviewed-head series; reset on a changed known job key. |
| `laneBusyDeferral` | object or null, optional | Latest lane-busy parked `headSha` and `launches` (newest 64 distinct launch IDs). Resets on a changed parked head or reviewed job key, and clears on a non-lane deferral. Same-head observations dedupe through the shared refund history. Selects two-minute exponential backoff capped at thirty minutes, without consuming failure credit. The third distinct launch pages through the existing closure-wait receipt, deduped per PR/head and `lane-busy` class across restarts. |
| `deferralStartedAt` | ISO-8601 string or null | First observed deferral in this series; anchors the six-hour queue deadline. Resets with the job key. |
| `deferralNextAt` | ISO-8601 string or null | Earliest resume time after the latest newly observed deferral; two-minute exponential backoff capped at thirty minutes. Resets with the job key. |
| `lifetimeDeferralRefundCount` | integer in 0..12 | Contention lifetime refunds consumed across all series. Never reset by a fresh review or suppression write. New ledgers start at zero. Missing or malformed legacy values are treated as twelve (refunds exhausted); only operator reconciliation can restore unproven refund capacity. |
| `dispatchCharges` | map of native attempt key to charge | Permanent launch, attempt (1), optional `closerRevision` (running closer code revision, CLOSERREARM-01), reviewed series, target SHA/epoch, ISO-8601 `chargedAt` (defaults to the current time when `now` is omitted/null), consumer version, effective wait snapshot, optional consumed transient grant identity and per-budget partial-credit flags. Written atomically with counters. Duplicate native keys/LRQs do not charge again. |
| `dispatchCharges[key].lateVerdictProbedAt` | ISO-8601 string, optional | Reserved under the PR ledger lock before a late verdict read. Limits repeat probes for an unresolved charge to once per five minutes across polls and restarts. |
| `dispatchCharges[key].workStartedVerdictId` | string, optional | Proven RCV-07 `work_started` verdict ID for this launch and attempt. Ends late verdict probes for the charge without crediting any budget. |
| `noWorkRefunds` | map of charge key to receipt | Permanent verdict ID, launch/attempt, series/head, refund time and actual refunded budget flags. Stored with counter decrements; never a recent-history ring. |
| `hostRestartVoids` | map of charge key to receipt, optional | HOSTRESTARTROUNDVOID-01. Permanent receipt for a charged launch whose launch row carries the non-charging terminal class `worker_lost_to_host_restart`: `terminalClass`, launch, series/head, refund time and the budget flags actually credited. Written atomically with the counter decrements, the `dispatchCharges` credit flags and `unexecutedLaunchRequestIds`. Survives series/head resets. Absent on ledgers with no such launch. A charge with either this receipt or a `noWorkRefunds` receipt is never credited again by either path. |
| `closerRevisionRearms` | map of `<head>@<closerRevision>` or `lifetime:<closerRevision>` to receipt, optional | CLOSERREARM-01 / -02. Permanent one-attempt re-arm for an exhausted budget when a different closer code revision runs; the `lifetime:` key is per PR and carries `scope: lifetime`. `state` is `pending` until a confirmed launch consumes it. Never reset by a head or series change; ledgers without it have no re-arm. |
| `targetChargeEpoch` | string | New identity when the target changes, including changes stamped by suppression. Returning to an old SHA cannot make its old verdict debit the new epoch. |
| `pendingTransientCharge` | object or null | Grant UUID, head and series awaiting its next confirmed dispatch. Only that dispatch consumes/binds the grant. |
| `dispatchHeads` | string array | Unique dispatched head SHAs observed in the current reviewed-head series. Resets on a fresh-review job-key change. |
| `lastDispatchedHeadSha` | string or null | Most recent head SHA used for a confirmed hammer dispatch. |
| `suppressed` | boolean | `true` once any cap has blocked hammer dispatch for the ledger's current state. |
| `lifetimeSuppressed` | boolean | `true` once the lifetime cap has blocked dispatch. This flag is not cleared by job-key changes. |
| `targetSuppressed` | boolean | `true` once the target-redrive cap has blocked dispatch for `targetRemediationSha`. A changed known target SHA clears stale target suppression. |
| `suppressionState` | string or null | Operator-visible suppression state. Values are `hammer-retry-cap-exhausted-needs-operator`, `hammer-lifetime-ceiling-reached-needs-operator`, or `hammer-target-redrive-cap-exhausted-needs-operator`. |
| `suppressedJobKey` | string or null | Job key associated with the suppression stamp. |
| `suppressedHeadSha` | string or null | Head SHA associated with the suppression stamp. |
| `suppressedAttemptCount` | non-negative integer or null | Per-series attempt count observed when suppression was stamped. |
| `alertedAt` | string or null | ISO-8601 timestamp for the first successful operator alert in the continuous per-series or lifetime suppression episode. Repeated successful alerts preserve it. Lifetime suppression preserves it across job-key changes; a new series or newly exhausted lifetime cap records a new time. |
| `targetAlertedAt` | string or null | ISO-8601 timestamp for the first successful operator alert in a continuous target-redrive suppression episode. Repeated alerts preserve it; a target SHA change resets it. |
| `createdAt` | string or null | ISO-8601 timestamp from the first write when available. |
| `updatedAt` | string or null | ISO-8601 timestamp from the latest write when available. |

## Operational Contract

STOPSTALE-03 projects a lifetime stop's freshness boundary from complete
confirmed `dispatchCharges` when available: unique launch IDs, supported charge
shape, valid charge times and an unrefunded count equal to
`lifetimeAttemptCount` at or above the configured positive ceiling. The latest
charge time, including refunded charges, bounds a superseding exact-head review.
Otherwise `alertedAt` remains the fallback. An active target suppression still
requires its own alert time. This read-only projection tolerates timestamps
overwritten by older re-alert writers without modifying stored evidence or
refunding any budget. R07 supersession remains daemon-only and retains all live
merge gates. The schema and retention policy are unchanged.

HOLDRELEASE-01 refunds only hold-only terminal stops on the last dispatched
head and current audit job key, with a launch identity and explicit
`noExecution: true`, `workerState: never-spawned`, or `executionStarted: false`
evidence. It rejects corrupt counters, already-refunded stop keys and launch
identities, and a dispatch newer than the stop. Each eligible stop reduces
`attemptCount`, `lifetimeAttemptCount` and the matching `targetAttemptCount`
once, never below zero. Suppression flags clear so ordinary cap classification
can re-evaluate remaining charges. No real execution is refunded. Launch IDs are shared permanently with other refund consumers; permanent stop keys
also retain hold-refund deduplication.

Current in-repo hammer audit producers do not emit this no-execution evidence.
This refund path is inert for their audits until a producer supplies both the
explicit evidence and launch identity; a hold-only reason alone never qualifies.

- Missing ledger files are treated as no prior attempts.
- Read or parse failures fail closed by returning a synthetic exhausted ledger;
  corrupt files must page the operator rather than silently resetting counts.
- Ordinary hammer accounting counts confirmed launches. Scoped safety-stop
  repairs reserve a charge before submission, including interrupted attempts.
  Interrupted ordinary pre-launch work
  does not create phantom attempts that need reclaiming.
- Ordinary exited-without-close/infrastructure refunds never touch
  `lifetimeAttemptCount`, and are refused once the series is suppressed or their
  budget is spent. Contention deferrals separately refund `attemptCount` and the
  matching `targetAttemptCount` once per charged launch, for up to twelve
  deferrals per series. They reduce `lifetimeAttemptCount` only while the
  PR-wide `lifetimeDeferralRefundCount` is below twelve, and increment that
  durable usage counter. Fresh reviews cannot replenish lifetime refunds, so
  excluding proven hold-only non-execution refunds, the total launch ceiling is
  bounded by the normal lifetime ceiling plus twelve, excluding proven green lease-wait exhaustion and legacy lane-busy contention.
  Both refund paths refuse a launch already refunded by the other path.
- RCV-08 consumes the RCV-07 `ExecutionVerdict.export` contract through the canonical
  SQLite/Postgres read adapter. Only schema 1 / `cwp-execution/1` `no_work` with
  an exact launch/attempt identity and credential-free ledger evidence references
  authorizes a full refund. Failure classes, signal names, absent logs and 429
  text cannot authorize it. Unknown, productive progress and post-progress quota
  failures remain charged. Existing live OPEN head, no terminal audit, missing
  merge-signal and readable provenance checks remain in the closer path.
- Full refunds return the recorded lifetime charge and the current matching
  series/target epoch charges, plus a transient grant only when that launch
  consumed it. A delayed old-head refund never decrements the replacement
  head/series. Counters and the permanent per-charge receipt commit in one
  verified atomic write under a stable-inode PR-scoped flock. Every sibling
  writer, including hold-stop refunds, participates; busy writers retry through
  existing observation/error paths. A crash after rename replays the receipt.
  A later verdict returns only allowances not already credited by a legacy refund. Legacy charges without a recorded launch binding are not guessed or backfilled.
  The repeat-no-delivery sweep probes charges for attempts that still count
  after inconclusive and refunded launches are excluded.
  Existing bounded exit-only and lease/label/hold deferrals retain their own
  semantics and cannot double-credit a full no-work refund.
- Per-series suppression clears when a known fresh reviewed-head job key
  arrives. STALECLOSER-03 also permits `grantTransientHammerRetry` to reopen an
  exhausted series/target cap once per closer-authored stale head: dispatch must
  first receive an eligible shared predicate for the exact live target head.
  That predicate requires a proven closer-only chain, a settled clean carried
  verdict, green exact-head CI and `MERGEABLE` mergeability. Pending CI or unknown
  mergeability retry without granting; resolved conflicts are hard misses.
  All ordinary dispatch and merge authority gates still apply.
- A grant requires a readable existing ledger, a head SHA, the same known review
  series, an exhausted series/target cap, unused per-head grant capacity and room
  below the configured lifetime ceiling. It atomically persists the spent grant
  and timestamp, lowers `attemptCount` (and a matching `targetAttemptCount`) to at
  most one, and clears `suppressed`, `targetSuppressed`, `suppressionState` and the
  three suppression stamps. It preserves alert timestamps, lifetime counts and
  lifetime suppression; it never grants once the lifetime ceiling is exhausted.
  The grant is spent if the subsequent launch does real or unknown work; a producer-certified no-work launch returns its recorded grant once. Confirmed launches
  consume the reopened slot and increment the lifetime counter normally.
- Target-redrive suppression is scoped to the live target SHA. When the target
  SHA changes, target suppression and `targetAlertedAt` reset so a genuinely new
  target is not blocked by stale target state.
- Operator alerts are debounced by `alertedAt` and `targetAlertedAt`. A failed
  alert write leaves the relevant timestamp null so a later suppression tick can
  retry delivery.
- Ledger writes are atomic JSON rewrites. Operators may repair or clear a file,
  but malformed numeric counters fail closed rather than re-arming quota burn.
- The two refund kinds share one budget per series, and
  `retryableLaunchRequestIds` keeps either from refunding a launch twice. The
  infrastructure reasons (`src/ama/dead-hammer-rearm.mjs`) are the LRQ failure
  classes `oauth_access_token_revoked` and `adapter_boot_crash`, and
  `process_exited_after_progress` or `worker_killed` with the provider's API
  429 in the worker's own output. The first two are refunded only when the
  next dispatch resolves to a different harness class; otherwise the death
  stays charged (`infra-cause-persists`), keeping the refund for an exit that a
  re-dispatch could help. A 429 death is refunded without that check.

Deferral fields are preserved on suppression writes within a series. A changed
known job key clears only the series queue, including on suppression writes.

Queue bounds and backoff are evaluated by `evaluateHammerDeferralQueue`; missing or invalid `deferralStartedAt` fails closed as expired.

LABELGATE-01 reuses the non-execution refund operation for an executed hammer
that deferred at an operator-label gate. The closer requires a matching live
exact-head gate and a latest typed deferred audit at or after the recorded
launch. `unexecutedLaunchRequestIds` dedupes this credit against later
HAMREFUND-01 reconciliation; lifetime charges remain intact. Ordinary exited-without-close refunds also check this durable launch history,
preventing another credit even when a dispatch marker is absent. The dispatch
record retains `labelGateRefundedLaunchRequestId` to prevent duplicate per-head
admission credit.

LEASEFAIR-03: a `deferred` / `merge-lease-timeout` audit with
`leaseWaitExhausted: true` means a fresh exact-head green snapshot followed a
progress-aware lease wait. This is contention, so `deferHammerRetryDispatch`
refunds series, target and lifetime failure charges once per launch, sets
`leaseWaitExhausted: true` and `deferralNextAt` to now, and retains up to 64
`leaseWaitLaunches`. The next pass does not apply contention backoff or expiry.
These refunds do not consume the ordinary lifetime deferral refund allowance.
Legacy lane-busy uses the same refund but retains `laneBusyDeferral` and exponential
`deferralNextAt` backoff; the third distinct same-head launch pages through
`observeClosureWait`, without arming a stop or expiring refundable contention.
Green lease identities are separate from `deferralLaunches`, so they do not
consume the ordinary queue count or start its six-hour deadline. Other deferrals
retain their existing bounded budget; a later real failure is charged normally. Daemon recovery still applies its live eligibility predicates.

Historical `canonical-validation-deferred` outcomes retain infrastructure
refunds and ordinary inconclusive retry pacing. A `validation-failed` attempt
counts as an ordinary failure and follows the existing repairable-stop backoff.

## Read-only activation

`node bin/recovery-status.mjs --json` reports source health, observed runtime
consumer versions and ages, configured values/resolution, charge/refund coverage,
and effective spawn wait evidence. Missing receipts remain inactive; an organic
charge observation older than 24 hours is stale. Refund counts are observations,
not fabricated organic execution. See the RCV-08 runbook for operator deployment.
