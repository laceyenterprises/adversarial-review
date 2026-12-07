# Hammer publication ownership

Owner: `src/ama/hammer-publication-ownership.mjs`.
Store: `data/hammer-publication-ownership/<sha256(repo#pr)>.json`, mode 0600,
with a persistent sibling flock inode. Schema version 1 stores repo, prNumber,
controllerRecord, controllerPid, startedAt, recordedAt, heads, publishing and
optional closed and uncertain. The controller token is never copied to this store.
An observe-mode source publication that changes out-of-diff paths also records
the `scopeObservation` for its returned head. Each publication clears the prior
observation when writing intent, including same-controller re-entry; a result
without an observation leaves it absent even though `heads` retains earlier
owned heads. A reduced publication also records `excludedProtectedPaths` for
the returned head. Independent re-review uses the
[head-specific observation and PR history](follow-up-jobs.md#remediation-scope-observation).

The publisher takes an exclusive PR lock and writes intent before mutating the
remote ref. The Git publisher records the returned head after push, under the
same exclusive lock. For API-created commits and server rebases, the returned
exact head is also recorded before releasing the lock. An exception sets
`uncertain` only after mutation begins; a returned `mutationUncertain` sets it
only without an `observedHead`. Pre-mutation refusals leave custody certain.
Reviewer ownership reads take the shared lock before testing exact heads.
An old-head acknowledgment retains the lock through visibility polling and
the existing exact full-tree replay proof. An ambiguous failure retains typed
`closer-publication-unconfirmed` deferral only while its controller is active.
A conflicting read defers with `closer-publication-in-progress`; it confers no
head ownership. A publisher crash that releases flock with `publishing: true`
retains the unconfirmed deferral until its controller ends. Subsequent passes
classify the exact returned head, while a
foreign push retains normal review admission.
Probe deferrals leave queued automatic requests pending; they never record a
permanent closer-head re-review decline.

`active-closer-published-head` requires a matching running controller registration,
a live controller PID and a receipt younger than six hours. Controller exit
ends this custody; `merge-lease release --merged` marks the record closed and
empties heads when retirement succeeds. Retirement failure, including lock
contention, emits a warning without changing the successful lease release or
its JSON output. A retained record remains subject to the existing controller
liveness and six-hour lifetime checks; the CLI does not retry the merge or
lease release for this cleanup failure. An exact live closer merge lease also
provides `active-closer-merge-lease`; a daemon lease does not. These reasons are
scheduling evidence only, never a verdict, validation certificate or merge
permission. Explicit operator re-review keeps its existing bypass.

## Successful publication evidence

The publisher records successful publication under the same exclusive PR
lock, before scratch synchronization, CI, or comment delivery. The controller
registration must bind the current launch and run to the repository and PR.
An API-created commit qualifies after its tree matches the scratch candidate
and the PR source belongs to the target repository. A Git push qualifies when
its porcelain output confirms the update of that exact source ref on the
matching GitHub HTTPS remote. A server rebase qualifies when its successful
mutation identifies the target PR and repository and returns a changed head
or settles it through the existing exact replay proof. Intent, unchanged
results, and observations of uncertain or foreign publications confer only
their existing custody semantics.

**Store** `<HQ root>/dispatch/<launchRequestId>/hammer-publications/<runId>/<sha256(repo#pr)>.json`.
The HQ root uses the same resolution as the progress receipts. Hash the
lowercase `owner/repo`, `#`, and the decimal PR number as UTF-8 and encode the
digest as lowercase hex. The version 1 JSON object contains `schemaVersion`,
`launchRequestId`, `runId`, lowercase `repo`, numeric `prNumber`, and a
`publications` array. Each entry contains the exact lowercase 40-character
`headSha` and `publishedAt`, the producer's UTC ISO timestamp at successful
verification. Entries are listed in verification order.

The mode-0600 atomic update keeps the first entry and timestamp for each head.
The producer caps each file at 64 heads and 8 KiB and reads through short reads
up to EOF or the byte limit plus one. If the cap is reached or the store is
malformed or unavailable, the existing entries are retained and publication
handling continues. The `HAM publication evidence unavailable` warning includes
a fixed reason (`head-limit`, `byte-limit`, `invalid-file-type`, `invalid-json`,
`invalid-evidence` or `unexpected-error`) or a standard system error code such
as `EACCES` or `ELOOP`. The warning excludes paths, contents and raw error text.
The dispatch directory retains this evidence after scratch cleanup and custody
retirement, under the existing dispatch retention policy.

Closeout can select an entry by the exact launch, run, repo, PR and refusal
head, then check its time and the applicable live PR and refusal evidence.
The receipt establishes publication only. The first `remediation-pushed`
milestone continues to drive the watchdog.
