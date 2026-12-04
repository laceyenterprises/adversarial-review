# Data Model - Primary Change History (PCCSLOW-01)

This store is retired. Existing records are historical audit data. The current workflow uses the exact-head review intent and ordinary closer retry. See the [change note](../changes/PRIMARYCHANGE-SIMPLIFY-01.md).


**Owner:** AMA canonical daemon data owner
**Store:** `<runtime rootDir>/data/primary-change-history/`
**Runtime surface:** retired. The record shapes below describe historical data.

## Identity and record shape

### Partial immutable-read checkpoints (HISTREADLOAD-01)

The same store also contains `progress-<sha256(JSON.stringify(key))>/`
directories. Their ordered key is `[canonical repo, numeric PR number, head SHA,
"history-progress-v1"]`. Each atomic `<sha256(JSON.stringify(readKey))>.json`
contains `{ key, readKey, value }` for one successfully completed read.
`readKey` starts with the GitHub API host (`GH_HOST`, default `github.com`),
followed by either:

- `["json", object-addressed API path, checkpoint projection]`; or
- `["file", repo, comparison base, comparison head, path, before tree entry or
  null, after tree entry or null, "myers-v1"]`; or
- `["complete-file-comparison-v1", exact compare API path]` for complete file
  rows with all patches; or
- `["complete-file-inventory-v1", exact compare API path]` for inventory-only
  rows, including exact-blob rename links.

The complete projection keys normalize the compare path's two hexadecimal
SHAs to lowercase, preserving repository spelling. They apply only when the
resolved merge base equals the requested base, ignoring hex casing.
`compareFiles` accepts a path predicate or boolean patch flag (default `true`).
A cached complete comparison supplies scoped calls by stripping patch and line
counts from unselected rows; exact-blob renames retain their zero counts and
previous filename. Inventory-only calls, including `() => false`, can reuse a
separate inventory checkpoint without reading blobs or patches. Predicate scope
is established against actual filenames, including both rename sides, never a
synthetic path. Inventory/scoped results cannot populate a full-patch checkpoint.
Required patch-only source snapshots pass `reuseProjection: false` so their
complete inventory comes from tree reconstruction and per-file checkpoints.
An incomplete citation snapshot or an unsupported changed object rejects that
candidate waiver and leaves the independently verified author evidence intact.
Required author and final snapshots, explicit immutable-data integrity failures,
and infrastructure failures still fail the history read.
`storedHistoryRead` with no compute callback performs lookup only: missing or
malformed entries return `undefined`, without publishing or rewriting a record.
Lookup retains the same cancellation, ownership and symlink checks.

JSON checkpoints retain projected commit authorship, compare pagination,
verification, trees and blobs. The checkpoint projection may differ from the
`jq` projection only by optional fields whose absence the reader tolerates;
adding required fields must change the durable read key.
Nonrecursive tree reads keep their original key when adding
the optional tree SHA, so an existing checkpoint can still supply root entries
and use the original ref for the recursive lookup. File checkpoints retain a
completed per-file comparison. Within a reader, independently reconstructed
snapshots can reuse local diff work when the repository, path and both tree
entries match. Durable checkpoints still bind the result to each exact
comparison. These are observations: the reader still
validates pagination/completeness and the collector still establishes
provenance and author-change preservation. Live PR heads/bases, reviews,
comments, labels, refs and cost evidence are never checkpointed.
Every collection checks the live head; another head selects an entirely
different directory, including for otherwise identical object paths.
Token rotation does not invalidate immutable facts owned by the same canonical
data owner; live PR/review reads remain required before preservation can pass.
Evaluation-local response sharing separately retains credential/executor isolation.
An abort, failed read or late result after cancellation is never published.
Semantic rejection of blob size/encoding, tree completeness/digest or compare
pagination aborts sibling publications and discards the head's entire progress
directory. The next evaluation fetches those observations again; timeouts and
transport failures retain completed progress.
Missing or malformed records are recomputed; unreadable or foreign-owned
records cannot supply proof. The directory and each record receive the same
effective-UID and symlink checks as completed history records.

Separate readers/processes may reuse completed checkpoints after a deferral.
Atomic per-read files avoid rewriting an entire growing history on every
success. The existing sweep retains at most 512 progress directories separately
from 512 completed records, with a seven-day age limit for both. Progress has an
aggregate 256 MiB serialized-file byte budget at sweep time, including orphan
`.tmp` files. Newest directories that fit are retained; other directories are
removed whole. This is a periodic retention bound, not a write quota: new
publications can temporarily exceed it between sweeps. Directory modification
time advances on publication. Publishing a completed history removes that
head's progress directory. Concurrent removal during publication loses only
cache reuse and does not fail the completed read. Repository rename planning
skips progress directories without reading their payloads; old-name progress
expires through this same sweep.
The entire collection and standalone reader default to a nominal 90 seconds
scaled once by `loadAwareTimeoutMs` (540 seconds at the default 6× policy,
subject to the helper's 3600-second inflation ceiling). An explicit effective
budget is honored without rescaling; parent deadlines still abort children.
The hammer supervisor uses the same nominal/default maximum budget; startup
and sampling precede the child's deadline, so the supervisor may terminate it
first under load. That outcome is supervisor timeout/`overload-deferred`, rather
than classified `historyReadTimedOut` JSON. SIGTERM can leave orphan `.tmp`
files, included in progress retention until the next sweep.

### Completed proof records

Each completed history read is an atomic JSON record named
`<sha256(JSON.stringify(key))>.json`. The ordered `key` array is:

| Position | Value |
|---|---|
| 0 | Repository `owner/repo` |
| 1 | Numeric PR number |
| 2 | Live base SHA |
| 3 | Requested head SHA |
| 4 | Live merge-base SHA |
| 5 | Review-response SHA-256 digest (`reviewKey`), or `null` |
| 6 | Trusted dispatcher launch head (`launchHead`), or `null` |
| 7 | History proof cache identity version: `reversalproof-v10` |

Support for consecutive Git conflict footers advanced the identity from v8 to v9 to recompute histories collected
before support for consecutive Git conflict footers. Older completed records
could select a later hammer parent when the first hammer's trailers were hidden.
Unknown and unreadable histories remain uncached. Existing immutable Git reads
can be reused during ordinary evaluation.

LANEREVERSAL-01 invalidates older cache entries that did not classify lane
remediation commits as closure work. Transient lane history carries
`laneReversalHistory: true` and is never read from or written to the disk cache.
Its `reversalAuthorizations` include `laneOwner` (the existing queue job) and
`laneIdentity` (the shared exact-SHA produced-attestation identity result).
Each evaluation rereads ownership and attestation; neither failed nor successful
lane authority becomes reusable cached evidence. Lane commits do not populate
the durable verified HAM reversal store. Ordinary hammer caching and stored
original-reversal proof remain unchanged.

Queue ownership reads skip individual missing, unreadable or malformed JSON
records; those records supply no authority and other matching receipts are
still evaluated. Directory enumeration errors other than a missing directory
remain read failures. Rebased lane proofs use the same replacement-context
preservation as hammer proofs: a deleted/re-added base line is preserved only
when the final patch shows identical context at that same base coordinate.
Exact-commit lane identity, explicit citation kind and reviewed/parent patch
identity remain required.

The JSON object contains `key` and `history`; there is no schema-version field.
`history.headSha` is the requested head and `hasHammerCommits` is a boolean.
Without hammer commits, those two fields are sufficient. With hammer commits,
history includes `primaryHead`, `mergeBase`, `primaryFiles`, `finalFiles`,
`completeFileLists` and `testRegionsChanged`. It may include `builderBoundary`,
`reversalAuthorizations`, `rejectedReversalAuthorizations`, `renameProofs` and
`primaryPathChanges`. After main integration, optional `comparisonMergeBase`
records the final head's merge base with the live base (key position 4), while
`mergeBase` remains the protected author head's merge base. `primaryFiles` and
`finalFiles` both use the protected `mergeBase` coordinates. Collection verifies
that the protected base is an ancestor of `comparisonMergeBase`, the author
head is an ancestor of the final head, and the projected final comparison
resolves exactly to `mergeBase`. Cache reuse and publication compare
`comparisonMergeBase` (or `mergeBase` when absent) to key position 4.
Unknown and unreadable projections remain uncached. The scoped patch projection advanced the
completed-record version to v10 for the optional `finalPatchesScoped` field.
When this field is true, `finalFiles` still contains every changed path,
including its status, blob SHA and exact-blob rename links. Patches and line
counts are materialized for author paths (including both rename names) and
test paths. Other rows carry inventory evidence only. Histories with cited
reversals retain full final patches, since an edited rename can need hunks
from outside the author paths. Live guard review carry-forward also uses a
full final patch, hydrated after a valid guard reversal and an authoritative
review at a different head are found. No reviews, or only exact-head reviews,
skip hydration on subsequent cache hits too. Hydration is transient; it does
not replace the scoped completed record. Incomplete or failed optional
hydration leaves scoped preservation evidence usable but cannot carry an
older review forward. Cancellation and history deadlines still fail the read.
The per-file checkpoint key still refers only to fully materialized patches.
The returned history may also carry `renameProofReadFailed`,
which prevents disk publication as described below. The identity version forces
one recomputation of older records, including cached original-reversal refusals
and proofs from before context-tolerant, structure-preserving reversal matching
and before proof-backed HAM-author reversals with a foreign rebase committer
or REVERSALPROV-02 content multiset matching across context-only rebases,
including historical original-reversal refusals before secondary/brace location support,
parent-state insertion authorization, mixed replacement restorations
and segment identity over both removed and added content. Reviewed-parent
matching uses multisets; original-commit provenance retains ordered edits,
hunk/context-run boundaries and newline-marker attachment. Evaluator coverage
uses the commit's own parent region and excludes removals elsewhere in the file;
those older records remain disposable and expire through the ordinary sweep.
New hammer-history records also include optional `diagnosticCommitRange`: an ordered array of
`{ sha: <commit SHA> }` entries from the first hammer commit through `headSha`,
including intervening remediation commits. This range pins rename-proof
candidates and supports observational refusal attribution; the range alone
never authorizes a merge. Older records without
the field remain reusable: explicit operator diagnostics fetch the range on demand.
Only `fetchPrimaryChangeContext` (the CLI's opt-in `--diagnostics` mode) performs
snapshot attribution, with the caller's effective strictness policy, a
20-commit cap and a 15-second wall-clock budget. Deadline expiry retains partial attribution with an
error; cancellation and transport/auth/read failures propagate. Capped snapshots
are errors rather than evidence of a missing region. The range is stored in full;
attribution results (`revertedRegionDiagnostics`) are returned to the operator and
are not cached here. Shared `fetchPrimaryChange` and default CLI reads do not
collect refusal-attribution snapshots, including on repeated refused-head cache hits.
MIGRENUMBERDERIVED-02 separately reads bounded immutable snapshots only when
verifying an actual migration-renumber candidate, to retain its derived chain.
They retain commit-file attribution gathered alongside rename proof instead.
Production merge gates and their refusal audits do not pay for operator
snapshot diagnostics.
File evidence and reversal citations use the collector's shapes in
`src/ama/primary-change.mjs`.
CI-cost evidence is collected live after history reuse and is never cached here.
MIGRENUMBERDERIVED-01 `migrationRenumberProofs` are likewise transient, collected
from hash-verified immutable blobs after cache reuse. Each contains
`classification: mechanical-migration-renumber`, `path`, `destination`,
`registryPath`, `primaryBlob`, `blob`, `primaryRegistryBlob`, `registryBlob`,
`primaryHead`, `headSha` and `mergeBase`. The evaluator binds all identities to
the current file comparisons and returns successful proofs as `derivedChanges`.
They are never written into history records and require no cache version bump.
For a shared registry, only candidates whose migration bodies have already
matched may be normalized together. Each pair needs exactly one tuple in each
snapshot; pair identity, tuple order and every unrelated byte remain protected.
PRIMARYDEADCODE-01 `deadCodeSources` (`{ path, ref, text }` or
`{ path, ref, error }`) are transient content reads of a refused path at each
authorizing commit's parent and at the head, collected after history reuse.
They are never written into history records; successful proofs are returned
as `derivedDeadCode`.
PRIMARYOPAQUE-01 derived-artifact proofs are also collected after history reuse
and never written into these records. Returned evidence may carry
`derivedArtifacts`, an array of `{ path, primaryBlob, blob, directory, command,
headSha, primaryHead, comparison: 'git-blob-sha1' }`. Each entry records a
successful isolated rebuild under the unchanged author-declared package script,
or the fixed recipe in an [owner-registered receipt](derived-artifact-receipts.md).
Receipt proofs additionally carry `recipe`, `mergeBase`, `receipt`, `review`, `finding`, `kind`;
the registration and proof are outside this history cache.
The evaluator binds it to the protected author blob and final head blob at the
same path and change status. Failed proofs add no authority and retry on the
next collection; existing cache keys and durable shapes do not change.
Within a closure evaluation, object-addressed transport responses can also be
reused across history readers. These shared response values are deeply frozen;
consumers cannot rewrite evidence seen by a sibling. Pending reads share only
their cancellation signal, while completed reads can serve a new operation
signal. Failed tree/blob promises are evicted from the per-reader cache. The
existing context budget still bounds a retry. This NXA-01 collection change
does not change the durable record shape, key or reversal-proof semantics.

Entries in `rejectedReversalAuthorizations` retain their existing `reason` codes.
Lane provenance refusals use the existing optional `detail` string to report
the identity-read reason, `transient=true|false`, and the credential-free
`ledgerTarget=canonical-postgres|runtime` routing mode. Original/rebased lane
candidate failures carry the same diagnostics inside the existing bounded
candidate detail. These diagnostics change no durable record shape; lane
authority and its failed reads remain uncached.
SAFETYSTOPOWNER-01 searches subsequent authoritative review snapshots when an
intermediate snapshot does not contain the original reversal. The cited finding
must still be authoritative at the original commit's parent, including when that
parent is the finding's reviewed head. Immutable commit identity, exact changed
content and cited-region coverage remain required. Version `reversalprov-v5`
recomputes earlier cached refusals at an unchanged head and review key.
An `original-reversal-not-proven-before-supersession` entry also carries optional
`detail`: no candidate with the same commit message, a change-line mismatch with
the affected paths, or the failed snapshot/provenance/ancestry/parent-patch check.
At most ten candidate failures are included. Mismatches list the first five paths
(at most 160 characters each), followed by `(+N more)` when paths are omitted.
The complete `detail` is capped at 1200 characters, including a trailing `...`
when truncated. The refusal's `missingEvidence` forwards this detail in `rejected`;
the operator-facing `summary` is capped at 4096 characters, including truncation.
Older cache records are recomputed once under the new identity, even if their
head and reviews have not moved; no manual re-read or sweep wait is needed.

The rename-related optional history fields are:

| Field | Shape and meaning |
|---|---|
| `renameProofs` | Array of `{ source, destination, commit, baseParentProof? }`. `commit` retains the complete commit identity, parents and files proving source removal, destination introduction and identical blob SHA. Sources may be added, modified or builder-renamed files; builder-renamed sources require the original merge-base name to remain removed or renamed in the final diff. Proof requires trusted hammer identity, a parent descended from `primaryHead` and a production destination for a production source. A two-parent commit additionally carries `{ parentSha, baseSha, status }` in `baseParentProof`, with `status` equal to `ahead` or `identical`, proving its second parent is in live base ancestry. The evaluator rechecks the cached proof against the final diff and `diagnosticCommitRange`. |
| `primaryPathChanges` | Array of `{ path, start: null, end: null, commits, error? }` for missing primary paths. Each removal/rename attribution has `{ sha, author, pipelineRepair: null, repairKind: null }`. This is observational evidence and never grants preservation authority. Candidate commit metadata is reused within the evaluation. Without a candidate destination, only the first 20 commits are read; larger ranges retain a truncation `error`, including when no removal was attributed. Rename proof scans retain the full candidate range. Refusals combine these records with operator snapshot attribution by path. |
| `renameProofReadFailed` | Optional `true` on returned history when a candidate read failed for a path with a possible destination and no later valid proof resolved that path. Earlier failures do not prevent caching a later proven rename. A successful proof for one path cannot clear an unresolved failure for another. Histories carrying this flag are not written to disk, so subsequent reads retry optional proof instead of caching a transient refusal. |

Reuse requires an exact key, matching head, a boolean `hasHammerCommits`, and a
matching merge base when hammer commits exist. A stored `builderBoundary` must
match an explicit caller `builderHead` when both are present; the boundary is
validated separately from the filename key. Live PR head/base, merge-base
metadata, reviews and dispatcher provenance are read before lookup. Missing,
corrupt or mismatched records trigger recomputation. Unknown, failed or
head-mismatched proofs and unresolved rename-proof read failures never publish
a completed history record; already completed immutable subreads may remain
in the separate exact-head progress directory.

### Account attribution and manual purge

Commit `author`/`committer` logins and verification projections are observations
of GitHub account state, not immutable git object bytes. This implementation
retains them in exact-head checkpoints until completion, purge or seven-day
expiry. A new review or launch key alone does not refresh those checkpoints.
Reviews and PR/cost metadata remain live, but provenance re-evaluation can reuse
these account snapshots. An email-to-account correction may therefore require
an operator purge before a same-head retry.

As the canonical runtime data owner, first wait until no collector for this
PR/head is active (including daemon and hammer helpers). Inspect `key` in the
candidate `progress-<digest>/*.json` files and verify its canonical repository,
PR number and exact head. Remove that one `progress-<digest>/` directory beneath
`<runtime rootDir>/data/primary-change-history/` with `rm -r -- <verified path>`.
If a completed refusal exists, inspect its `key` and `history.headSha` and
remove the matching ordinary `<digest>.json` too; completed records have a
separate review/launch key. Never remove `verified-*.json`, which are durable
historical reversal proofs. Retry the normal collector as the canonical owner;
it must re-read and satisfy all merge predicates. No state, lease or gate is
waived by purging disposable observations.

## Ownership and publication

Daemon and hammer CLI calls must run as the canonical runtime data owner.
Before lookup, creation, replacement or sweeping, the helper checks the
effective UID against existing `data/`, the cache directory and the relevant
record. If `data/` is absent, the runtime root is the ownership anchor.
Symlinks at those checked paths are refused. The asynchronous read checks
ownership again before publication. Wrong-owner state fails with an actionable
canonical-owner error; the collector reports `historyReadFailed: true` and
does not authorize merge from unreadable evidence.

Workers using a different UID must invoke the helper through the established
canonical-owner execution boundary, for example `sudo -A -H -u <owner>` with
that owner's runtime environment and `HAM_ROOT_DIR`. The store does not switch
users, change existing ownership, or relax permissions. Existing wrong-owner
records require operator cleanup of this disposable cache before retrying as
the canonical owner.

A writer exclusively creates `<record>.json.<uuid>.tmp` with mode `0600`, then
renames it over the destination and removes its temporary file in `finally`.
All sharing is between processes running as that same UID. Reads for the same
path share one in-process promise; separate processes may compute concurrently
and publish complete records atomically. A daemon merge timeout leaves the
bounded history read running to completion so a later attempt can reuse it.
The running-read map and elapsed-time status are process-local, not persistent.

## Retention and debugging

The watcher's existing periodic cache sweep removes files older than seven
days and all but the 512 most recently modified completed-store entries,
without live API reads or an additional cadence knob. Ordinary JSON records
and their orphan temporary files count toward that allowance. Progress
retention has the separate count and serialized-byte bounds described above.
A file removed between enumeration and stat is skipped individually; other stat errors propagate. Missing directories are
empty stores. Sweeping refuses deletion of a foreign-owned record.

The head-keyed history records are disposable derived evidence. New heads,
bases, review digests or launch heads produce new filenames; there is no
migration or PR-closure deletion hook. Operators can inspect the `key`,
`history.headSha`, optional boundary and filesystem UID/mode to diagnose a
miss. Removing obsolete records causes a fresh read, never a waiver of the
primary-change merge gate.

## Durable verified reversal observations (REVERSALPROOF-01)

The same owned directory also holds `verified-<digest>.json` observations.
These are separate from disposable history records and excluded from their
seven-day/512-entry sweep. There is no automatic expiry: deleting one removes
historical proof and can make an already authorized reversal unprovable.
They use the same canonical repository mapping, repository-state migration
fence, UID/symlink checks and atomic mode-0600 publication.

Their ordered `key` is `[repo, numeric PR, patchIdentity, 'verified-reversal-v1']`;
`digest` is SHA-256 of its JSON. `patchIdentity` is JSON containing the cited
review reference, sorted commit trailer values, and the existing ordered
commit-patch identity (paths, statuses, changed lines, context-run/hunk
boundaries and newline markers; context text and absolute offsets may differ).
The value `record` contains `authorization` (the verified review, commit,
reviewed/parent file snapshots, completeness and any original-proof evidence)
including the parent snapshot's `mergeBase`, and `regions`:
`{ path, start, end, restoringDeletion }` entries in that
authorization's parent merge-base coordinates. Review/finding references
remain in the commit's verified citations. Separate cited reviews on one commit
have separate keys.

Only the canonical persistent collector publishes an observation, after the
ordinary region evaluator has verified provenance, current review authority,
finding kind/coverage, closure ancestry and parent-state patch content.
Non-blocking observations are evaluated under strict policy; reuse still
requires the caller's effective strict policy. A trailer without a verified
region creates no observation. Collection records each direction separately:
removing introduced content versus restoring deleted base content.

On a later review/head/base, the collector looks up the live commit's patch
and trailers, rereads its provenance and protected-closure parent snapshot,
then maps each candidate region to the recorded parent segment by unique,
content-equivalent patch segments. An unchanged immutable parent and merge base
retain exact coordinates, including beside duplicate content elsewhere.
It requires a recorded region/direction,
re-evaluates the original authorization against its stored review and parent,
and checks live HAM patch coverage at the current parent's coordinates.
Unrelated parent changes do not invalidate this region proof. Changed content,
ambiguous duplicates, uncited units and changed reversal patches still refuse.
Superseding reviews do not revoke an already verified historical observation;
they remain mandatory for the independent current-head review gates.
Missing/corrupt records supply no authority and use the existing live/snapshot
proof path. Foreign-owned/unreadable state cannot supply proof.
The `reversalproof-v6` history identity recomputes older records once so current
verified authorizations are recorded without manual cache invalidation.

MIGRENUMBERDERIVED-02 extends these transient proofs to Alembic wrappers with
paired revision modules and explicit module-name registries. Each proof binds
`modulePath`, `moduleDestination`, `primaryModuleBlob`, `moduleBlob` and an
observed `chain` of `{ headSha, path, blob }` entries from the
protected author head. Every intermediate hammer snapshot is compared with
that same author baseline. These proofs remain outside cached history and
are retained in `derivedChanges` through merge receipts.

MIGRENUMBERDERIVED-03 also returns transient `migrationRenumberDiagnostics`:
up to 128 recent `{ proven: false, reason, headSha, path?, detail? }` records.
The proof collector retains its array return while recording refusal reasons on
the evidence passed to it. The predicate exposes them as a sibling
`migrationRenumberDiagnostics` field on the refusal, outside `missingEvidence`
and its bounded summary, preserving deterministic stop identity and region
history. Legacy stop keys/probes also exclude diagnostics and their summary
suffix. No migration candidates means no diagnostics, timer or load sampling.
These records are never stored in history. Collection uses
one load-scaled 90-second deadline (the shared helper's 3600-second inflation ceiling), 64 distinct snapshots,
512 reads, and complete directory trees capped at 10,000 entries. After an
oversized/truncated recursive tree, later heads use directory walks directly.

SQL-backed author proofs use `moduleOrigin: author-sql`, `sqlPath`,
`sqlDestination`, `primarySqlBlob`, `sqlBlob`, `moduleDestination`, `moduleBlob`,
`moduleIdentity` (the hash of the normalized literal data module), and
`snapshotMergeBase`. Here `primaryRegistryBlob` names the snapshot-base registry;
the author did not change that registry or own the paired ordinal module.
The registry insertion must leave every base byte intact, and embedded SQL must
match the author's SQL exactly. Literal decoding rejects JSON escaped slashes
and Unicode surrogate escapes because their Python values differ. The predicate
may exempt the protected wrapper
and SQL path, while author-owned module/registry edits retain the original
paired-module rules. Every intermediate module must have the same normalized
identity; snapshots before module introduction still preserve the author SQL
and author-equivalent wrapper, including mechanical renames. SQL-only snapshots
after the first module-bearing observation refuse proof.

Chains with mechanical filename resets additionally carry `rebased: true` and
require evidence `migrationRenumberAncestry: { primaryHead, headSha, status:
diverged }`, obtained from an immutable compare and bound to both heads. All
observed bodies remain author-equivalent; only intermediate revision/slot
metadata can differ, and no observed slot may fall below the author slot.
Otherwise chains are strictly increasing. These fields are outside cached history
and flow with successful derived-change receipts; see the full persisted shape
in [merge-action receipts](automation-merge-actions.md). The history cache shape
and identity do not change.
