# Data Model - AMA Closure Waits

INCONCLUSIVERETRY-01b uses `class=closer-inconclusive`, keyed by the existing
PR/head, for the once-per-head owner notice from attempt N of an inconclusive
closer result. It replaces HAMSELFERRORS-01's `class=closer-self-error`, whose
old rows are inert. The durable `paged` latch survives watcher restarts and
repeated polls; failed delivery refunds the reservation for retry. The notice
does not park the PR, declare retry exhaustion or grant merge authority.
`closure-retry-exhausted` rows now page only when real attempts spent the budget.

`waitClass=overload-exhausted` reserves one immediate exhaustion page per PR/head
in the ordinary PR-keyed database. It survives watcher restart and retries failed
delivery before the closer releases the overload hold. An incident affecting N PRs
can therefore emit N pages; `alertKey=host-overload` in evidence does not change
this store's deduplication scope. The shared `sha256("host-overload")` file and
`head=host-overload` row remain supported for legacy `host-overload` callers only;
production exhaustion uses `overload-exhausted`. Inspect/reset its exact PR/head
row after verifying delivery, rather than the legacy shared latch. Individual
owner counters remain in their retry ledgers; this store grants no merge authority.

**Owner:** AMA bounded closure wait and exhaustion paging (HAMCLOSE-01)
**Store:** `data/ama-closure-waits/<sha256(repo#prNumber)>.db`
**Source of truth:** `src/ama/closure-wait.mjs`, `src/ama/closure-refresh-loop.mjs`, `src/ama/closure-recovery.mjs`
**Runtime surfaces:** `src/reviewer-ci-admission.mjs`, `src/ama-closure-orchestration.mjs`, `src/ama/dispatch-closer.mjs`, `src/follow-up-merge-agent.mjs`

## Purpose and schema

`observeClosureWait` tracks pending gates, live or uncertain ownership, lease
contention and deferred closure attempts. Each PR has a SQLite database named
by the SHA-256 hex digest of the literal `repo#prNumber` string. The canonical
daemon owns these databases. `CREATE TABLE IF NOT EXISTS` initializes
`waits_by_class`, keyed by `PRIMARY KEY(head, class)`:

| Column | SQLite definition | Meaning |
| --- | --- | --- |
| `head` | `TEXT` | Exact PR head SHA. |
| `class` | `TEXT` | `overload-exhausted` for immediate per-PR/head helper exhaustion pages, `host-overload` for legacy shared host pages, `primary-change` for immediate primary-change pages, `final-round` for final-round stalls and cap exhaustion, `lane-busy` for the third repeated legacy lane-busy launch on a head, `ci-regression-ownerless` for immediate failed-CI remediation refusals, `closer-successor` for immediate successor refusals and overdue non-enrolled receipts on an open exact head without a live closer launch or retry, `waiting-on-main` for reproduced target-branch failures, `repair-epoch-cap` for cap-successor terminal failure without publication on the same head, `closure-recovery-deadline` for deadline escalation and six-hour reminders of unresolved R04 custody (RECOVERYSTALL-01), `live-closer-handoff:<lrq>:<acquiredAt>` for one operator inspection notice per exact-head live closer acquisition, and `bounded-wait` for other waits. Lane-busy pages are immediate, retain contention refunds/backoff, retry failed delivery, and dedupe per PR/head across restarts. Primary-change receipts remain independent of final-round receipts. |
| `started` | `INTEGER NOT NULL` | First observation or latest launch/head progress in epoch milliseconds. |
| `reason` | `TEXT` | Latest wait reason, refreshed on every observation. |
| `paged` | `INTEGER DEFAULT 0` | Exhaustion page reservation: 0 available, 1 reserved/sent. |
| `last_paged` | `INTEGER` | Nullable epoch milliseconds of the latest page reservation. Added transactionally to existing stores; used for opt-in periodic reminders. |
| `closer_revision` | `TEXT` | Nullable closer code revision (`REVIEW_SERVICE_REVISION`) that first inserted the row. Later observations never rewrite it. Added transactionally to existing stores; rows written before it existed are null. CLOSERREARM-01. |
| `ci_observed_at` | `INTEGER` | Nullable epoch milliseconds of the most recent qualifying observation for a `bounded-wait` CI row. Added transactionally. Legacy rows carry no CI ownership until observed again. |

## Lifecycle and recovery

An exact-head `wait-for-CI` observation naming actor `ci` renews CI ownership
only for `bounded-wait` and only on a full observation. A different same-head
wait or an anchor-only write clears that evidence. Ownership expires after one
watcher interval plus two minutes without renewal (seven minutes by default),
at the load-aware closure wait deadline, or on an exhaustion page reservation.
Updates preserve the existing budget anchor and page latch.

`tenure-evidence-unavailable` records the daemon's specific tenure read failure
in `reason`. The per-head latch covers changes in the error code and uses the
ordinary bounded wait. These observations do not spend snapshot-refresh cycles.

The optional `daemon_handoff` table stores one `execution` JSON receipt per PR
with `headSha`, `reason`, `reasons`, `handoffVerdict`, and `handoffId`. Closure
projects it into `progress.daemonExecution` until the head changes, a known
exact-head verdict differs, or the matching dispatch record's launch and retry
chain end. An unknown verdict leaves the stored receipt intact.

CLOSERREARM-01 records permanent receipts in `wait_rearms(head, class, revision,
granted, settled)`, keyed by `PRIMARY KEY(head, class, revision)`. A snapshot-refresh
wait with known prior-revision provenance can insert a pending receipt (`settled=0`)
when removing the stored same-head daemon decline selects the clean, green daemon
route. The observer retains the old wait. A later pass re-evaluates the exact head
and hands off through ordinary daemon admission. After the executor returns, one
transaction marks the receipt settled and clears the prior wait and refresh cycle.
An interrupted handoff can resume from the pending receipt. Receipts written
before `settled` was added migrate as settled. The table is created by the
re-arm writer on its first grant attempt, not by ordinary wait observations. The
pending-receipt read on a daemon candidate is one statement, and a PR with no table
has no pending handoff, so a pass that never re-armed adds no database read. A wait spent under the new revision
can page again, and each (head, revision) has one receipt. Null provenance keeps
the existing escalation. The daemon re-proves merge predicates under its lease.

`waiting-on-main` uses an anchor-only observation to retain `started` from the
first wait on the exact head. Later stop keys and branch-advance releases
retain that clock. The hammer stop hold requests an immediate page for this
class when a wait is observed at or beyond 25 hours. The page latch and
delivery retries use the existing PR/head scope.

`merge-writer-deferred` reserves one immediate closure recovery page per
PR/head. The page identifies the [AMA writer audit](ama-audit.md), base,
phase, duration and readback disposition. The existing reservation retries
failed alert delivery.

`original-worker-evidence` and `closer-worker-evidence` use separate per-head
rows for unavailable original-worker teardown evidence and unknown closer
liveness. Each retains its first observation and pages once at the configured
load-scaled bound, including across restarts. Exhaustion reports operator
recovery while retaining custody; it never authorizes reclaim or duplicate
dispatch. Later evidence reads can resume normal resolution. Alert failures
refund the page reservation using the existing transaction path.

A durable enqueue without routing retains `paged=1`. `observeClosureWait`
returns `alertDelivery: { status: "queued", reason: "alert-routing-unconfigured" }`
and emits the structured warning `ama.closure_alert_pending_routing` with
`repo`, `prNumber`, `headSha`, `waitClass`, `status` and `reason` at that handoff.
The retained latch suppresses repeat warnings on later observations.
This transient return shape differs from the closer audit's enqueue-failure
shape `{ delivered: false, reason }`; queued handoffs are not persisted there.
Use outbox health and receipts for subsequent delivery state.

An immediate transaction inserts the head/class with `INSERT OR IGNORE`, updates its
reason and compares elapsed time against the wait bound. Later ticks, changed
reasons and process restarts retain the original `started`. A new head starts
its own boundary for each class. Immediate primary-change observations exhaust
immediately without starting or consuming the bounded-wait or final-round clock or page.
Final-round observations can seed the deadline from completion of the final
remediation push. Launch progress resets the deadline before exhaustion is
evaluated, so a successful launch at the deadline does not emit a stall page.
HAMCLOSEWAIT-01: a retained running/starting dispatch supplies `closerProgressAt` from
its recorded launch; confirmed dispatched lease ownership supplies `updatedAt`,
falling back to `acquiredAt`. The later of this timestamp and final-round
completion advances an existing final-round `started` as well as seeding a new
row. A future timestamp seeds a new row at observation time, but is ignored
when advancing an existing row until the timestamp is reached. Only running/starting retained dispatches supply launch progress; stalled,
blocked, unknown and succeeded-awaiting-audit-or-merged-signal holds supply none. Repeated
observations of the same timestamp do not extend the deadline;
the load-aware thirty-minute base without further progress still pages. Pending or uncertain
ownership and other blockers retain their existing clocks and page receipts.
HAMCLOSEWAIT-02 adds an ephemeral `launchWait: { startedAt, boundMs }` observation
for a running process-queue background dispatch, including its own pending lease.
It uses actual execution start and the dispatch timeout (15-minute fallback),
never queue submission or poll time. It returns that launch boundary without
advancing the durable `started`; refusal resumes the original debt with settled
reasons. At its own bound the dispatch pages once with an explicit overrun and
elapsed milliseconds. Successful settlement supplies fixed launch progress
through the existing timestamp path. Queued, cancelled or restarted intent alone
cannot supply launch credit. There is no store schema change.
Explicit immediate observations still page regardless of launch progress.
For `final-round`, head movement replaces prior class rows and restarts the
deadline while carrying the maximum `paged` value forward. Final-round stalls
and cap exhaustion therefore share one receipt per PR, including across heads;
an immediate primary-change alert cannot consume it.
LOADAR-01: the nominal bound is 30 minutes; a finite positive
`AMA_CLOSURE_WAIT_BOUND_MS` overrides that base. The existing load-aware timeout
helper scales either base at observation time, honoring the shared policy and
multiplier without the helper's default one-hour cap. Invalid or nonpositive
values retain the nominal default. A background launch boundary is already sized
by its dispatcher and is consumed without another multiplier. Observations return a 30-second `retryAfterMs`.

Confirmed running/starting status from the existing live-status read supplies
`launchAlive`; a running in-process background dispatch also proves liveness.
At the bound that evidence changes the notice to "still running after N minutes".
Unknown or terminal evidence retains "closure wait exhausted"; immediate pages
retain their exhaustion wording. The returned `exhausted` flag, wait debt,
once-only receipt, retry cadence and ownership behavior remain unchanged.

At exhaustion, an atomic `paged=0 → 1` update reserves one SEV1 alert before
delivery. The alert names repo, PR, head and reason, with source
`hamclose-closure-wait` and deduplication key
`hamclose:<repo>:<prNumber>:<head>:<class>`.
For `repair-epoch-cap`, the head is the failed successor’s reservation SHA or
the requested head for a PR-wide cap refusal or above-cap operator replacement.
A durable enqueue keeps
`paged=1` while the watcher resolves routing and retries transport failures.
A thrown handoff error resets `paged` to 0 so a later observation can retry
without restarting the deadline. An interrupted process after reservation can
leave `paged=1` without a delivered alert; this store has no automatic reservation
expiry for ordinary once-only classes. Operators must verify delivery before
resetting that head/class reservation.

RECOVERYSTALL-01 opts `closure-recovery-deadline` into `repeatAfterMs=21600000`.
An immediate transaction reserves a reminder when `paged=0`, `last_paged` is
missing on a legacy receipt, or six hours have passed since that timestamp.
The first upgraded observation of a legacy paged receipt can therefore emit
one immediate reminder. Reservation does not move `started` or the recovery
deadline. Delivery deduplication keys for this class append the reservation
timestamp, so the previous delivered alert cannot suppress a later reminder.
A thrown delivery restores the previous reservation values only if this
reservation is still current. An interrupted reservation becomes eligible again
after six hours. Other classes retain their once-only behavior.

The same database initializes `recovery_custody` for expired R04 execution:
`head TEXT PRIMARY KEY`, `attempts INTEGER NOT NULL`, `deadline TEXT`,
`observed INTEGER NOT NULL`, `evidence TEXT NOT NULL`. One atomic upsert increments
attempts per custody refresh, retaining the original decision deadline and the
latest observation time and JSON evidence. Evidence contains lease status,
launch identity/status when known, tri-state ownership, readability and a named
reason; it contains no PR content. Reads revalidate the lease after yielding.
This table records diagnosis only: retirement and replacement dispatch still
use the existing per-PR intent lock and lease CAS. Rows persist across restarts
and are not pruned. Closure status exposes these fields as `closureRecovery`
deadline, attempts, lastAttemptAt and lastEvidence.
Directory creation, database open, schema, write or close failures emit a warning
and return the freshly reconciled decision without a `closureRecovery` diagnostic
record. Unavailable diagnostics cannot prevent closer admission or establish
custody; the lease and launch observations remain authoritative.
The existing pipeline-health expired-next-action entries expose the same
persisted evidence as `recoveryCustody`, read without creating or mutating a
database; absent or unreadable diagnostic stores leave that optional field absent.
These database reads run only after sorting and selecting the oldest 50 entries;
aggregate expired counts still cover all eligible lane records.

The transition from the legacy `waits` table deliberately accepts a one-time
reset: existing rows are not migrated, and the old table remains on disk but
is no longer read. Each head/class starts its deadline and page reservation
on its first new observation. Active bounded waits may therefore incur another
30-minute default window, and prior page reservations do not suppress new
class-specific pages. Subsequent process restarts preserve `waits_by_class` rows.

This store measures wait debt; it grants no merge or dispatch authority and
does not consume the independent orphan/recovery attempt budgets. No automatic
row pruning, completion reset or database deletion is implemented. Retained
rows continue to describe prior heads and repeat observations use their original
deadline and reservation. Each call closes its connection after observation and
any alert attempt. Offline tests inject the pager and use temporary databases.

### Shared decision anchors (NXA-05)

When a closer snapshot lacks durable progress timestamps, an anchor-only call
uses the existing `bounded-wait` row's first `started` value for the shared
next-action deadline. Later polls reuse it. This observation never reserves a
page or sends an alert, even if overdue. Persistence failure is diagnostic and
cannot refuse execution. Ordinary observations retain existing delivery,
debounce, refund and retry behavior and report the selected action and actor.
There is no new table, column or migration.

### Snapshot-refresh cycles (CLOSERREFRESHLOOP-01)

For a durable snapshot-refresh wait without same-head daemon execution, an
expired deadline starts one 60-second retry window for the current episode.
The same per-PR database lazily creates `snapshot_refresh_retry`:

| Column | SQLite definition | Meaning |
| --- | --- | --- |
| `head` | `TEXT PRIMARY KEY` | Exact PR head SHA. |
| `started` | `INTEGER NOT NULL` | Start of the retry window in epoch milliseconds. |
| `wake_requested` | `INTEGER NOT NULL DEFAULT 0` | Set to 1 once the watcher wake file is written successfully. |

The retry anchor and wake receipt survive restart. Existing rows without
`wake_requested` migrate as unconfirmed, preserving `started`. Failed wake
writes are reattempted on subsequent passes within the window without
extending its deadline. A settled non-refresh outcome deletes the current
head's retry row. Background submissions preserve it. Other heads have
independent rows, with no age-based pruning.

At expiry, closure returns `snapshot-refresh-deadline-exhausted` and
`needsOperator: true`. The matching `waits_by_class` class pages immediately
through `observeClosureWait`, using its per-PR/head reservation and
delivery-refund rules. Resetting the retry row preserves the page receipt.

The same per-PR database also initializes `refresh_cycle` on observation. This
additive table retains one row (`id INTEGER PRIMARY KEY CHECK(id=1)`) with
`head TEXT NOT NULL`, `fingerprint TEXT NOT NULL` and `cycles INTEGER NOT NULL`.
The SHA-256 fingerprint covers PR/check/review observation states and values,
plus the same-head daemon decline reason and detail reasons, excluding pass
generation, observation clock and provenance. Object key order and unordered
label, check-rollup, required-context and decline-detail arrays are canonical;
all entry fields are retained, and other arrays keep their order. Both decline
reason and detail reasons are excluded for executions from older heads. The
canonical encoding change can restart an existing counter once at deployment;
it does not clear the independent successful page receipt.

Each settled snapshot-refresh outcome outside the deadline retry path increments the unchanged head/fingerprint
count, capped at three. Head or fact changes replace the row with count one;
a settled non-refresh outcome deletes it. Background queue submissions leave
it untouched, so submission/settlement alternation cannot erase the debt.
SQLite immediate transactions serialize observations; closing/reopening the
database preserves the count across watcher restarts. Consumed background
outcomes count once in the ordinary result wrapper, not again at settlement.

At three cycles, the result carries `closureBlocker`:
`snapshot-refresh-no-progress: daemon:<stored reason> cycles=3`,
`needsOperator: true` and the existing bounded wait. The `snapshot-refresh`
wait class pages immediately through `observeClosureWait`; its per-PR/head
reservation and delivery-refund rules apply. A missing stored decline is named
`unknown`. Failed page delivery retains the saturated count for retry. Resetting
the counter never resets a successful page receipt. The table measures a loop;
it grants no authority and changes no lease or retry budget.

### Closure decision mismatches (PRIMARYREPAIRDISPATCH-01)

The same database initializes `decision_mismatch_cycle` with one row:
`id INTEGER PRIMARY KEY CHECK(id=1)`, `head TEXT NOT NULL`, and
`cycles INTEGER NOT NULL`. Each consumed `closure-decision-mismatch` increments
the count, capped at two. A different head replaces it with count one. Decision
key changes, queue submissions and process restarts retain same-head debt.
There is no completion reset or migration of older observations.

The first mismatch permits one successor resolution from the complete replacement
snapshot. The second, whether in that attempt or a later background tick, returns
`closure-decision-mismatch-escalated`, `needsOperator: true`, and
`closureBlocker: closure-decision-mismatch-no-progress: head=<head> cycles=2`.
It pages immediately using the `closure-decision-mismatch` wait class and the
existing per-PR/head reservation. Failed delivery leaves the saturated count
and refunds the page receipt for retry. This counter grants no merge or dispatch
authority and leaves caps and leases unchanged. Synthetic tests inject paging.

### Actor admission disagreements (CEILINGOWNER-01)

An impossible review assignment to a capped closure row uses `waits_by_class`
with class `actor-admission`. The existing first-observation clock, bounded
retry and once-only page reservation apply. `observeClosureWait` also returns
`firstObserved`, derived from the insert result; the caller uses it to emit one
`ama.next_action.contract_violation` diagnostic per PR/head across restarts.
At the ordinary closure-wait bound the result carries `needsOperator: true`.
The watchdog cannot requeue this refused actor while the wait owns escalation.
There is no new table, column, admission gate or configuration key.

The pipeline-health expired-next-action reader defaults to the current clock
when called without options. Its total counts ledgers with next actions except
PRs known closed or merged in the supplied review-row snapshot; missing review
rows remain included. Retained historical files do not inflate that active total.
A matching recovery snapshot with unavailable observations still enforces the
custody deadline, reporting an unknown launch identity without inventing one.
These read-side rules add no store fields or merge/dispatch authority.

## Exhausted closure budgets

`closure-retry-exhausted` uses the existing head/class page reservation.
`closure-lifetime-exhausted` carries that reservation across heads, as the
existing final-round class does, because the lifetime cap belongs to the PR.
Both page immediately after shared selection proves no automatic budget owner.
Failed delivery refunds the reserved page. No table or lifecycle enum changes.

## Live closer inspection receipt (HAMWORKPROGRESS-02)

HAMWORKPROGRESS-02: live R03 hammer custody also receives an operator inspection
handoff after thirty wall-clock minutes from the current dispatched lease's
acquisition or the current launch's durable request time, whichever is later,
independent of load-scaled execution budgets and renewed heartbeat
or decision timestamps. This is a progress-unverified notice, not a stalled or
terminal verdict: AR's ownership snapshot cannot certify active validation or
source writing. Execution remains owned; long validators, writers, WIP and
uncertain effects retain their lease and process custody. No cancel, signal,
lease release, successor dispatch or merge is authorized by this notice.
The shared lease projection retains watcherPid and holderHost for generation
comparison. Complete current-head launch/retry evidence and matching acquisition/launch/holder
identity are required. Parked, suspended, unknown, non-merge and claimed retry
owners keep their existing path. The existing closure-wait store deduplicates one
notice per head/launch/acquisition across watcher restarts, retries failed delivery,
and reports await-operator without changing the shared execution decision.
Operators inspect outcome receipts and active work before using supported HQ
lifecycle controls. Source publication alone does not prove autonomous closure.

The non-persistent dispatch observation `merge-writer-head-superseded` carries
`candidateSuperseded: true` and the verified `observedHeadSha`. It invalidates
only the old admission candidate and asks the next pass for fresh metadata;
it does not certify the old writer execution, cancel a worker or mint a merge
receipt. A same-head closed/merged observation uses the existing target
finalizer and retains ambiguous writer evidence.
