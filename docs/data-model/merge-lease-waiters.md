# Data Model — Merge Lease Waiters

**Owner:** AMA daemon and hammer merge lane
**Store:** `data/merge-leases/<repo-slug>__<base>.waiters.json`
**Source of truth:** `src/ama/merge-lease.mjs`

The version-1 document contains `schemaVersion`, `updatedAt` and `waiters`.
Legacy bare arrays remain readable. Each waiter records `repo`, `base`, positive
integer `pr`, exact `head`, `waiterId`, `arrivedAt`, `updatedAt`, numeric `attempt`,
positive integer `holderPid`, `holderHost`, and `deadlineSeconds`.

Ordinary CLI waiters may record a positive integer `acquisitionPid`. It
identifies the acquiring CLI on `holderHost`; `holderPid` still
identifies the parent/caller that owns the resulting holder lease. Each CLI
invocation registers a fresh UUID-based waiter ID and never adopts a request by
matching parent, PR and head. Cleanup uses `removeMergeLeaseWaiter` with optional `expectedAcquisition:
{ pid, host }`: removal rechecks the ID and recorded acquisition PID/host under
the mutation lock. Missing or rebound metadata preserves the uncertain request,
including adoption by an older CLI. Canonical callers omitting this fence retain
exact-ID removal. This invocation cleans up on timeout, interruption or runtime
failure. SIGINT, SIGTERM and SIGHUP return
retryable exit 75 with `reason: "lease-wait-interrupted"` and `signal`, refund the
provisional gate attempt, and run cleanup in `finally`. Handled signals abort
the pending poll timer; refund and cleanup waits remain uncanceled. Cleanup
attempts the canonical removal under the per-base
mutation lock at most three times, separated by 250ms waits. A failed cleanup
warns; dead-acquirer pruning recovers after an uncatchable exit or lock failure.
Successful acquisition already removes its waiter under the holder lock.
[#1488](https://github.com/laceyenterprises/adversarial-review/pull/1488)

Early pruning requires a same-host PID probe returning exactly `false` (the
default probe treats only ESRCH as death). Live or reused PIDs, unknown/throwing
probes, invalid identities, missing hosts and foreign hosts cannot authorize
early pruning. No start-time mismatch authorizes pruning: a reused PID is
conservatively retained until the existing arrival deadline. Legacy rows without
`acquisitionPid` retain their existing
`holderPid` rule: older CLIs could adopt another invocation's waiter ID, so even
an apparently well-formed `cli_<pid>_<epoch-ms>_<pr>` ID cannot establish the
current acquirer's identity. A dead PID encoded there never authorizes new early
pruning; a live parent conservatively retains that row until cleanup or expiry.
Daemon reservations use the same confirmed same-host death rule for their owning watcher PID. Expiry remains the bounded fallback for uncertain identities. These
rules run under the existing mutation lock during selection and release-wake
pruning; they neither release a holder nor change its identity fence.

LEASEFAIR-01 adds optional `priority: "daemon"`. Missing priority means an
ordinary closer. All roles share incident-first arrival order, preserving insertion order for identical timestamps.
The legacy priority field identifies the role and carries no scheduling boost. Refreshing
a request retains its arrival and insertion order. Queue selection, atomic
holder creation, and served-waiter removal share the existing per-base mutation
lock, so a closer cannot read an empty queue then acquire ahead of a newly
persisted reservation. Successful acquisition persists waiter removal before
releasing that lock; it never depends on reacquiring a cleanup lock. A failed
waiter-removal write rolls back the new holder and propagates the error.

`acquireDaemonMergeLease` registers `daemon_<pr>_<head>` on every acquisition
attempt. This identity survives watcher passes. New daemon registrations also
record a UUID `registrationId` so a refresh in the same millisecond changes the
snapshot without changing FIFO arrival. Legacy rows without that field remain
readable. A dead same-host owner loses its arrival
position; a replacement watcher re-enters at the tail. A daemon
reservation expires after at least twice the watcher's configured poll interval
(default 300 seconds), scaled once by the existing load-aware timeout policy.
The stored whole-second deadline is capped at `floor((2^31 - 1) / 1000)`, so
conversion to milliseconds remains within the JavaScript timer limit. A confirmed dead same-host owning watcher is pruned before selection.
Direct `upsertMergeLeaseWaiter` callers may supply a nominal `deadlineSeconds`
for daemon waiters, scaled once like closer deadlines. An already-sized
`effectiveDeadlineSeconds` takes precedence for either class without rescaling.
Ordinary waiters retain their existing arrival-based deadline and dead-process
cleanup. Expired reservations lose their old arrival order on renewal.
Acquisition removes the matching waiter. Watcher eligibility exits, head moves,
terminal outcomes and merge completion remove the PR's obsolete reservation
immediately; only eligible lease contention retains it. An absent daemon's
reservation still expires after the stored deadline.
The cleanup boundary includes the posted-review candidate handler.
An operator skip, terminal candidate, or moved head can exit before closure ever
attempts another acquire. Only the nested daemon `lease-contended` result keeps
the current reservation. A concrete coexistence promise that outlives the caller’s
soft deadline owns its own reservation scope until settlement. Terminal and
stacked-base exits before closure dispatch, and rejected operations, remove the
reservation; eventual eligible lease contention retains it. The
long-lived watcher PID proves service liveness,
not an active acquire. Cleanup uses the existing per-base mutation lock and
removes only this PR's obsolete daemon requests; ordinary waiters, other PRs'
requests and holder fences remain intact.
Cleanup requires a resolved head; an absent head leaves existing reservations
intact while the caller's attempt handles the unresolved candidate.
[#1474](https://github.com/laceyenterprises/adversarial-review/pull/1474)

The concrete clean-merge operation captures the persisted snapshot before
holder acquisition can fail. An operation abort stops lease retries and
compares that snapshot with `expectedWaiter`. A non-cancellation acquisition
failure also withdraws the snapshot through the same CAS. Surrounding scopes
compare the reservations they observed at entry, so cleanup that settles late
preserves a refreshed or replaced request. An abort before this pass registers
a waiter withdraws its matching entry-time snapshots through that CAS.
If cancellation occurs after grant,
the holder follows its fenced release path and keeps the no-merge backoff.
The release skips requeueing the served request and preserves queued requests.
When cancellation arrives after a normal requeue, the owner compares the
snapshot returned by that release through the same CAS.

Lifecycle polling also scans daemon waiter files independently of open review
rows. An authenticated terminal PR read must match the waiter's repository,
PR, full head and base before cleanup. An authenticated open PR read must
match the repository, PR and base and supply a different full head SHA. The
canonical removal API accepts an
optional `expectedWaiter` snapshot and compares the entire row under the same
per-base mutation lock. A refresh or replacement during the remote read survives
and is verified again on a later poll, even if the review mirror is already
terminal. Open current-head requests and those with incomplete, mismatched or
unreadable evidence stay queued. Ordinary CLI waiters, other daemon requests, holders, FIFO arrival,
required checks and merge authority are unchanged. No durable fields or
migration are added.

LEASEFAIR-04 makes both ordinary holder release and retryable-abort release
request one watcher wake when the first surviving waiter is a daemon. The wake
carries that waiter's PR and exact head, and uses the existing consumer's per-head
cap. A stale fence requests no wake. A failed wake write leaves the release
successful and ordinary watcher polling supplies recovery. No holder is
preempted, including a live same-host holder past its nominal deadline.
Release-wake pruning holds the same per-base mutation lock used by waiter
registration and cleanup; there is no separate waiter-file lock to acquire.

Contention results include `queuePosition` (one-based service order, or `null`
when the requester is absent from the pruned queue). The daemon
propagates it with `waitMessage: "waiting for the merge lease, position N"` into
watcher logs and the existing bounded-wait/page receipt. The existing page
deadline does not authorize a merge or turn contention into a safety hold.

This is a compatible optional-field extension, with no migration or config key.
Fair service requires daemon and closer acquisitions to use the updated lease
library; already running closer procedures finish under their existing fences.

LEASEFAIR-03 adds the CLI's `--wait-by-progress` mode for closers. `--wait`
becomes the nominal no-progress interval (900 seconds in the procedure), with a
six-hour nominal total ceiling. The existing load-aware helper sizes each bound
once and clamps to the platform timer limit. The waiter receives that already
sized ceiling without scaling again, preserving arrival order throughout the
wait. A decreasing service position or a newly observed grant/release/steal/
expiry resets the stall timer; arrivals and holder renewals do not. The overall
ceiling remains fixed even under continuous service. Ordinary
`--wait` and the compatibility `--wait-for-holder-deadline` retain their prior
wall-clock semantics without the new flag. Dead-holder reclamation is unchanged.

Timeouts name `lease-queue-no-progress` or `lease-wait-ceiling` and report the
[holders observed](merge-lease-history.md). Green exact-head closers refresh the
live head/check snapshot and record a deferred audit before each of up to two
in-run acquisition retries. They re-enter admission on every retry. Final green
exhaustion records `leaseWaitExhausted: true`, which requests the next closer
pass without charging failure counters. This does not waive any live merge gate.

Daemon no-merge releases ordinarily re-enter behind all arrivals already present, with
optional `notBefore` from the head's persistent exponential backoff. Delayed
waiters do not block ready requests. A served holder stores its optional `waiter`
snapshot so a fenced non-terminal release can reinsert a daemon reservation at
its new arrival time. A daemon holder released after `stacked-base-read-failed`,
`stacked-base-merged`, `pr-base-moved` or `live-base-unresolved` records the
existing retry and backoff without
reinserting the served reservation. A separate daemon registration for the
same exact head retains its arrival and deadline and waits out the backoff.
A base hold recorded by either holder role prevents new daemon registration
for that exact head until backoff expires. CLI reservations are never reinserted: the acquiring
process has exited. The next invocation registers a fresh identity but restores
its PR's original closer arrival from the attempt record, including across a
head change, if it registers before the release's `nextEligibleAt` plus one
configured watcher poll interval. Later invocations join at the tail; a live
registered waiter keeps its FIFO position. Daemon releases preserve closer memory
and its fixed expiry on any head. Its `notBefore` respects both exact-head and
remembered-release backoff. Restored closer waiters carry optional `registeredAt`,
preserved on refresh, so their invocation deadline starts at registration rather than the
older FIFO arrival. Ordinary fresh waiters and daemon expiry are unchanged.
Terminal/merged releases and parking clear remembered arrivals across heads;
terminal/merged releases do not requeue. The daemon preserves transient retry
reservations and withdraws
draft, closed, terminal, moved-head or declined reservations on its next pass.
Parking removes the reservation; retry evidence survives withdrawal.

CLI status/list projects `position` (one-based arrival order), `role`
(`daemon` or `closer`) and the stored `arrivedAt`. `ageSeconds` measures FIFO age;
`registeredAt` is included for restored invocations, and `invocationAgeSeconds`
measures age since registration (falling back to arrival for ordinary waiters).
Polling starts at 250ms, doubles to a fixed 15-second ceiling independent of host load or wait budget,
and clamps each sleep to the remaining caller/stall budget. The explicit wait,
progress stall interval and six-hour nominal ceiling retain their existing sizing.
HAMLEASE-01 progress
reports have a 25-second minimum interval and appear on the next poll: the
maximum gap is 40 seconds (25 seconds plus the fixed polling ceiling), before
integer second rounding and excluding time spent in synchronous I/O. The final output
obeys the same gap bound. Signal cancellation
and fixed bounded cleanup retries retain their existing behavior.

Acquire contention `queuePosition` describes ready service order, excluding earlier delayed arrivals. A delayed candidate retains its arrival position; the status/list `position` field continues to enumerate arrival order alongside `notBefore`. Holder, waiter and release-wake mutations use the same per-base lease mutation lock; release does not reacquire that non-reentrant lock.

The CLI watches the lease directory before its first acquisition attempt and
interrupts its poll sleep when the matching holder filename changes. Unnamed
or directory-name events wake it only when the holder metadata fingerprint
changes, covering macOS holder-removal notifications without spinning on its
own queue/lock writes. Watching the directory survives atomic holder replacement;
waiter/history and other-base writes do not wake it. Both ordinary and retryable-abort release remove that
holder file, waking CLI waiters as well as the existing exact-head daemon wake.
Events arriving before sleep are latched. Wakes only request another acquisition
attempt under the existing FIFO lock; they grant no priority or lease authority.
Watch setup/delivery failures leave polling active, bounded by 15 seconds plus
local I/O. The watcher closes on every acquisition exit. No new durable files,
fields, config keys or migration are needed.

## Incident scheduling (LVR-02)

Optional boolean `deployIncident` is derived from a PR body comment
`<!-- deploy-incident:v1 id=incident-1 -->`. Missing means false. Daemon
reservations retain their lifetime and ready-time semantics. Incident requests
precede ordinary requests across roles; FIFO and stable ties remain within each group. No
holder is preempted. Renewal without a body snapshot retains the stored hint.
The daemon passes its existing PR snapshot; the hammer passes
`merge-lease acquire --pr-state-file <snapshot.json>`. No extra GitHub read or
merge permission is introduced.
