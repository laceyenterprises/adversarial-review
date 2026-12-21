# Data Model - AMA Closure Audit

HAMSELFERRORS-01 preserves historical audit bytes. On read, explicitly identified
hammer attempts with a registered closer-originated reason project from
`failed-without-merge` to `deferred`, retaining `recordedOutcome` in the returned
view. Unknown historical reasons, daemon attempts, structured predicate refusals
and succeeded audits are never reclassified. The dispatcher still requires an
ended matching charged launch before any bounded refund; this projection grants
no merge or lease authority. New early-exit attempts record `stopOrigin`
(`closer`, `world` or `infrastructure`); creation metadata also records the
initial origin. Colon-suffixed diagnostics usually remain in the optional
`attempts[].reasonDetail`. Transient classified history stops use registered
`reason=history-read-failed` and retain their class in `reasonDetail`.
Permanent classified stops retain their suffix in `reason` for counted world
routing. Unknown runtime stops record `reason=unregistered-stop-code` and
`stopOrigin=infrastructure` (MRQ-02; older attempts retain
`reason=stop-reason-unregistered` and `stopOrigin=closer`), with the unregistered
reason preserved in optional `attempts[].originalReason` as well as `reasonDetail`.
A retryable hammer deferral carries optional `attempts[].continuation`
(`kind=redrive`, `owner=watcher`, the attempt's `headSha`, `notBefore` ISO time,
`lease=fresh`): the durable continuation the watcher owns. Readers also accept
`kind=park` with a non-empty `owner` and `operatorAction`.

`companion-submodule-pr-missing` is a world stop. Its optional
`attempts[].companionWait` records the known companion `repo`, `branch`, and,
when available, numeric `prNumber`, `submodulePath` and `baseGitlinkSha`. The
last field records the submodule pointer at the observed superproject base.

`required-checks-failed` (red required checks the closer cannot repair),
`remediation-protected-paths` (repair requires a protected path outside the PR
diff) and `doc-currency-owed` (a required canonical documentation update the
closer cannot make) are world stops. They name no `continuation`. Their attempt records `next`
(the builder-update notice) and, when the closer supplied them, `missingEvidence`
with `summary`, `failedChecks` (bounded check names), `protectedPaths` (validated
repo-relative paths) and `closerSummary` (one bounded line). Check names and the
closer summary redact credential patterns and links. Invalid or credential-shaped
paths are dropped. A later builder-owned stop from the same launch and head can
append details if the prior builder-owned attempt had no `missingEvidence`. The watcher
reads them as a deterministic, repairable refusal for the existing scoped PR-update
route.

HAMWRITERREFUND-01 adds optional `attempts[].mergeWriter` on
`hammer-gh-pr-merge` attempts. `merge-writer-intent` records the exact
`validatedHead`, `baseRef`, `baseSha` and the initial `phase: review-proof`
before calling the legacy writer. That phase records an intent checkpoint
and grants no non-invocation proof if the writer is interrupted.
The result records `phase`, `elapsedMs`, `phaseElapsedMs`, `exitCode`,
`reason`, and redacted `stdout` and `stderr` bounded to 16 KiB per stream when available. `write`
is `not-invoked`, `acknowledged`, `rejected` or `unknown`. `rejected` records
an explicit authentication rejection from spawned transport. Its `reason`
distinguishes stale from successfully refreshed credentials. A queued
acknowledgement adds `acknowledgement: queued` and carries no own-merge credit.
`readback` is `open`, `closed`,
`merged` or `unavailable`, separately from `readbackHead` and `readExit`.
`merge-writer-deferred` retains a `park` continuation owned by
`closure-recovery`. An interrupted intent retains unknown write and readback
evidence. Before a bounded transport retry the lease owner records the open
readback as another `merge-writer-intent`, keeping the hold until the next
click has its own intent. `permanent-merge-rejection` records a definitive
refusal with exact open readback and no prior unresolved click. A proven
pre-transport `legacy-writer-timeout` or `legacy-writer-preflight-refused`
settles its intent as a charged redrive with existing deferral backoff
when no prior click remains unresolved. A live exact-head lease owner may automatically append `merge-writer-reconciled`
after the fixed 16-minute drain and a fresh matching OPEN/base observation,
using the existing expected-last-attempt CAS and `reconcilesAttemptNumber`
link. The receipt remains `in_progress`, preserves the original charge, and
grants no merge success. `merge-queue-pending` carries a
queued acknowledgement without paging, drain-based retries or own-merge credit.
An operator may also append
`merge-writer-reconciled` through the runbook procedure, linking the inspected
hold with `reconcilesAttemptNumber` and the fresh readback in `mergeWriter`.
Later generic audits do not settle either hold. The closure-wait store
deduplicates pages by exact PR/head and class (`merge-writer-deferred` or
`merge-writer-audit-unreadable`). Older audits have no writer intent or hold.

A closer's `validation-failed` attempt is written to the live head's audit and
includes `validationFailure.testNames` and `validationFailure.outputTail`.
Both fields are bounded and redacted before entering the ordinary retry prompt.
The attempt consumes normal remediation budget.

`recordHammerEarlyFailure` checks failure-code syntax (`^[a-z][a-z0-9:-]*$`)
before recording; it preserves the accepted value without normalization.
Registered conflict-resolver failures are world-origin terminal failures,
not closer deferrals. Historical audit bytes are not rewritten.

A helper load timeout records `outcome=deferred`, `reason=overload-deferred`
and `overloadEvidence` (phase, deadline seconds, scaled budget seconds,
multiplier and nullable load per core) on the launch-bound attempt. Generic
outer failures preserve this observation without writing terminal-stop
progress; authoritative policy/owner/head fences keep precedence.

COMPANIONFLOAT-01: a pure companion dependency terminal attempt records
`companionWait: { repo, prNumber, submodulePath, mergeCommit }`, with a null
merge commit until known. The stop reader preserves this object and extracts
legacy PR URL evidence from closing status/next without truncation. Its retry
candidates preserve target head, launch ID, audit job key and pure-companion
classification for exact-charge accounting. Closing status names automated
closure recovery and the companion-merge/base-gitlink event. Mixed blockers
retain their actual reason and ordinary accounting. See the
[companion hold contract](hammer-stop-hold.md#companion-dependency-waits-companionfloat-01).

A `companion-submodule-pr-missing` audit may carry known companion identity.
The terminal CLI warns on malformed companion JSON and records the stop with
no companion metadata. Legacy `baseGitlinkSha` values are audit evidence only.

**Owner:** AMA merge authority
**Store:** `$HQ_ROOT/dispatch/audit/adversarial-merge-authority/`
**Source of truth:** `src/ama/audit.mjs`
**Runtime surface:** `bin/ama-audit.mjs`, `bin/hammer-terminal-audit.mjs`, `src/ama/hammer-terminal-audit.mjs`, `bin/hammer-publish.sh`, `bin/hammer-pending-attestation.mjs`, `src/ama/hammer-pending-attestation.mjs`, `templates/hammer-prompt.md`, `bin/hammer-merge.sh`, `bin/hammer-verify-head.sh`, `src/ama/daemon-merge.mjs`, `src/ama/closing-keywords.mjs`, `src/ama/no-ci-configured.mjs`, `src/daemon-clean-merge.mjs`, `src/ama/hammer-stop-hold.mjs`

## Purpose

A `waiting-on-main` early stop records `baselineFailureBase`, the exact target
branch SHA where local mirror failures reproduced. The audit is keyed to the
live PR head so the watcher can check the branch ref before retrying.

Legacy hammer terminal attempts can include `baselineRedChecks` when the
exact-head validation attempt allowed continuation after a merge-base
comparison. A new canonical validation attempt clears the previous disclosure
for the same head in that run directory.
Each entry gives the check `name`, the failing `candidate` and `base` results
with their command `exitStatuses`, and `base.head` for the merge-base SHA.
The attempt's `localCiStatus` is `baseline-red`. The post-merge closing comment
uses this evidence from the audit history for the exact merged head, including
earlier pending CI waits. Revalidation in a later run preserves those immutable
audit attempts.

Closer dispatch anchors its audit on the reviewed SHA. Missing review provenance
refuses new dispatch before constructing an audit, lease, prompt or merge input:
`ama-reviewed-head-unavailable` when a current head is known, otherwise
`ama-head-unavailable`. Existing closer custody reconciles first. The existing
closure-wait store reserves an immediate `ama_closer.ownerless` alert per PR/head
and reason (using `unknown-head` only when no head is known). Failed delivery
refunds the reservation for retry and stays visible in the structured result.
Nullable `reviewedHead`/`reviewSha` in historical bootstrap audits are diagnostic
metadata only; they never certify review provenance.

One JSON document records closure attempts for a `(repo, prNumber, headSha)`
tuple. Its filename is `<repo-with-slashes-replaced>-pr-<number>-<head>.json`.
The writer serializes appends with a sibling lock file and writes JSON atomically
at mode `0640`.

| Field | Shape | Contract |
|---|---|---|
| `schemaVersion` | number | Current value is `1`. |
| `repo`, `prNumber`, `headSha` | string, number, string | Immutable record identity. |
| `createdAt`, `updatedAt` | ISO timestamps | First write and latest append. |
| `status` | string | Latest attempt outcome. A publication awaiting review projects `superseded`. `succeeded` stays sticky. |
| `attempts` | array | Immutable ordered attempt history. |
| `appendedRecords` | optional array | Compatibility evidence recovered from trailing JSONL after the leading JSON document. Parsed lines retain their original shape; malformed lines become `{ unparsed: string }` with at most 2000 characters. Preserved by subsequent atomic rewrites, without changing `status` or numbering `attempts`. |
| `attempts[].attemptNumber` | positive integer | Sequential, starting at `1`. |
| `attempts[].awaitedInputs` | optional array of `{ kind: "operator-label", label }` | APPROVALREARM-01: exact approval inputs named by the refusal; normalized by the writer from typed inputs, explicit operator-label-required markers or a legacy activation-gate requirement. Bare label mentions grant nothing. The stop reader also normalizes legacy audit notes. |
| `attempts[].startedAt` | ISO timestamp | Append time. |
| `attempts[].reviewServiceRevision` | string or null | HOLDGATEVERSION-01: loaded review-service checkout commit (`git:<sha>`) or packaged version (`package:<version>`), captured by the audit writer unless supplied by the producer. Missing legacy provenance remains unknown. Deterministic stop holds retain this decision baseline across deployment. |
| `attempts[].gatePredicateVersion` | optional string | Producer-supplied predicate version, retained by deterministic hold readers alongside the service revision. |
| `attempts[].outcome` | string | `in_progress`, `deferred`, `superseded`, `published-awaiting-exact-head-review`, `succeeded`, or `failed-without-merge`. A publication awaiting review names the publishing `launchRequestId` and records the confirmed live SHA as the document's `headSha`. Other attempt fields carry caller evidence, including `closingStatus` for gate-cap parks. |
| `attempts[].alertDelivery` | optional object | A custody-evidence alert enqueue failure during admission. Contains `delivered: false` and `reason` (`alert-delivery-failed`, or `alert-routing-unconfigured` in legacy records). A durable alert pending routing keeps its reservation and does not produce this audit advisory. |
| `attempts[].reason`, `attempts[].reasonDetail`, `attempts[].historyReadError`, `attempts[].historyReadAttempts` | optional string, string, string, non-negative integer | Transient classified stops use registered `reason=history-read-failed` with `history-read-failed:transient:<detail>` in `reasonDetail`, yielding an uncounted `deferred` audit. Permanent stops retain `history-read-failed:permanent:<detail>` in `reason` and a counted audit. `historyReadError` retains the bounded, redacted diagnostic; `historyReadAttempts` counts child invocations when available. |
| `attempts[].waited_s` | optional number or null | Merge-lease timeout elapsed seconds from the lease CLI; missing or null duration evidence is recorded as JSON `null` so the deferred audit remains valid. |
| `attempts[].configured_s` | optional number | Procedure-enforced merge-lease wait budget in seconds for a timeout attempt. |
| `attempts[].pendingAttestation` | optional object | Hammer audit-delivery failure after a successful range proof: `baseHead` (last reviewed SHA), `validatedHead` (document head), `identity` (`login`, numeric `databaseId`), and `validationSummary` (`rangeVerified: true`, non-negative `total`, `blocking`, `nonBlocking` counts). Fixed fields only; no secrets, stderr or arbitrary bodies. |
| `attempts[].attemptPhase`, `attempts[].path` | optional strings | Per-attempt producer provenance. Daemon phases are `daemon-pre-merge`, `daemon-merged`, `daemon-deferred`, and `daemon-failed`; `path` names its closure authority, including `ham-terminal-remediation` for a daemon call on a HAM-certified head. Hammer phases include `hammer-gh-pr-merge`, `hammer-gate-attempt-cap` and `hammer-lease-admission`. Document-level authority alone does not identify the producer of a marked attempt. |
| `attempts[].guardReversals` | optional array of `{ authorization, paths, failedCheckRun, passingCheckRun, failedHead, passingHead }` | Independently verified required-guard reversal authority from the latest completed in-lease eligibility evaluation. Daemon terminal attempts retain it on both success and failure, including when an independent gate such as CI refuses merge. Omitted when that evaluation returns no verified reversals. `authorization` is `Reversal-Authorized-By: guard:<check name>`; paths, run IDs and exact head SHAs identify the proof. This evidence does not waive other merge gates. |
| `attempts[].derivedChanges` | optional array | MIGRENUMBERDERIVED-01 mechanical migration renumber proofs from the latest in-lease eligibility evaluation. Same proof shape as [merge-action receipts](automation-merge-actions.md), including MIGRENUMBERDERIVED-03 author-SQL fields and `rebased` non-monotonic chains admitted only with head-bound transient `migrationRenumberAncestry` and no slot below the author's original slot; retained on daemon terminal attempts. Hammer attempts retain the evidence in `githubGate.derivedChanges`. This classification does not waive other merge gates. |
| `attempts[].mergeDiagnostics` | optional object | Daemon merge failures can record `exitCode` (a number, system error code, or null), `signal` (string or null), and bounded tails of stderr and stdout. When stderr is empty, its tail can come from the transport error message. The diagnostics omit Node's command echo and its proposed merge commit body. |
| `reconciliation.needsRepair` | boolean | Latest append's repair signal. Present on records auto-created by append. |
| `reconciliation.lastVerifiedAt` | ISO timestamp | Latest append time. Present on records auto-created by append. |
| `closingKeywordRewrites` | optional array | Title and body rewrites computed by the daemon; absent on older records. Each item is `{original, referencedNumber, referencedRepo, replacement}`. |
| `attempts[].closingKeywordRewrites` | optional array | Per-attempt message rewrites, including hammer shell attempts. Same item shape as the top-level field. |
| `attempts[].closureResume` | optional object | CLOSERGATES-01 closure-resume receipt, written only on an attempt with `outcome: deferred`, `reason: closure-gate-read-unavailable`, `attemptPhase: hammer-closure-resume`: `schemaVersion` (1), `validatedHead` (document head, whose validation audit the run published), `reviewedHead`, `baseHead` (or `null`), `validation` (`auditPublishedHead`, `auditCommentSha256`), `gate` (the exhausted closure gate), `launchRequestId`, optional `detail` (last 300 characters of the transient failure). Live only while it is the latest settled attempt for its head; the closer reads it through `src/ama/closure-resume.mjs` to dispatch a closure-only launch. A moved head has a different audit file and never sees it. Routing intent only; never merge authorization. |
| `attempts[].resumeOwed` | optional boolean | Hammer terminal attempts set this to `true` only for `reason: required-checks-pending`; other reasons write `false`. Durable merge-resume debt consumed by the watcher closure scheduler and `src/ama/hammer-resume.mjs` after the bounded worker defers for pending CI. Older and non-hammer attempts may omit it. |
| `attempts[].resumeHead` | optional string or null | Producer attempts record the exact validated SHA when `resumeOwed` is `true`, otherwise `null`; settlement attempts retain the original SHA. The consumer resumes only while the live head equals this SHA. Routing intent only; never merge authorization. |
| `attempts[].resumeAttempt` | optional positive integer | Settlement attempts link the immutable pending-CI producer by its `attemptNumber`; absent on producer and older attempts. |
| `attempts[].waitNote` | optional string | Terminal hammer merge phase formats the published-head and required-check elapsed seconds into a diagnostic note on every terminal append. |
| `attempts[].headWaitedSeconds` | optional non-negative integer | Elapsed published-head visibility wait in seconds, measured by verify-head and persisted by the terminal merge phase. `0` means the wait never started. |
| `attempts[].requiredChecksWaitedSeconds` | optional non-negative integer | Elapsed exact-head required-check wait in seconds, measured and persisted by the merge phase. `0` means the wait never started. |
| `attempts[].remoteCiStatus` | optional string | UNKNOWN deferral uses `mergeability-unknown` when checks passed and `mergeability-unknown-ci-timeout` when CI remained unsettled at the deadline. The reason stays `pr-mergeability-unknown` for recovery routing. Deadline expiry before the next read preserves this classification from the last validated-head snapshot when no other hold is present. |
| `attempts[].githubGate` | optional object | Last exact-head gate snapshot, including `checksConclusion`, `state`, `headMatches`, and mergeability; preserves pending or unreadable CI evidence alongside UNKNOWN deferral. |
| `attempts[].githubGate.reviewValidatedAt` | optional ISO timestamp or null | Authenticated HAM audit publication time used as the terminal review-proof cutoff; null when no terminal review proof is required. |
| `attempts[].githubGate.terminalReviewProof`, `attempts[].eligibilityTrace.trace.hamTerminalRemediation.terminalReviewProof` | optional `{ ok, reason?, reviewId?, family?, operatorLogin?, needsOperator? }` or null | HAMLATEAUDIT-01 compares each authoritative family's applicable review head/body before authenticated audit publication with current evidence. `ok:false` refuses terminal authority with `review-changed-since-validation`, `live-head-moved-before-merge`, `terminal-review-evidence-unavailable` or `terminal-review-issuer-unverifiable` (permanent issuer gaps, with `needsOperator:true`). Identical same-head comments preserve proof. Timestamp ties cannot establish prior consideration. `hamTerminalRemediation.auditComment.createdAt` binds the cutoff to the audited proof. The operator veto gate adds `operator-review-changes-requested` for a standing any-head operator veto (survives rebases), with `reviewId` and `operatorLogin` when the live snapshot identifies it. The post-admission refusal can appear in `attempts[].reason` when the earlier GitHub gate snapshot was still green. Merge boundaries recompute review currency. The projection carries no review body. |
| `attempts[].eligibilityTrace.trace.headMatch.terminalAuthority` | optional `{ reviewedHead, headSha }` | The reviewed SHA and the already-published public HAM head bound by the exhausted-budget predicate. The in-lease writer uses its own fresh predicate output and rechecks live head, reviews and CI. The persisted audit pair records that decision for diagnosis. |
| `attempts[].eligibilityTrace.trace.hamTerminalRemediation` public audit and doc-currency diagnostics | optional booleans | `publicTerminalAudit` records verified private attribution, public publisher and authenticated audit range. `unresolvedBlockingClaim` records a claimed blocker that lacks an addressed disposition. `docCurrency.changedFilesMatch`, `docCurrency.auditListsChangedFiles` and `docCurrency.statusOk` show which parts of the claim matched the verified diff and the audit body. The trace does not expose the private ticket. |
| `closureAuthority`, `reviewer`, `riskClass`, `flagState`, `ciMode` | optional provenance | Watcher-owned metadata, or caller-provided metadata when an append creates a missing record. `ciMode` is `github-checks` or `no-ci-bootstrap`. |
| `autonomousMergeAccountability` for KB merges | optional exact-head provenance | `label: kb-repository-declaration`, `actor: kb-repos`, `reason: kb-repository-unconfirmed-committers`, `headSha`, `eventId`, and `observedAt`. `inputs` records `kbRepository`, `kbPolicyHash`, `reviewedHead`, `review` (verdict and both finding counts), `workerIdentityReason`, and distinct `unconfirmedCommitters` from the complete immutable base-to-head comparison. The comparison must match the PR's commit count and end at the clean reviewed head. |
| `closureAuthority: daemon-review-carry-forward` | optional provenance value | Daemon clean merge authorized by a recorded generated-only review carry-forward. Existing docs, operator and closer authorities take precedence. Exact-head clean reviews retain their ordinary authority. |
| `ciConfigurationAdmission`, `attempts[].ciConfiguration` | optional `{ reason, repo, base, head, baseHead, checkedAt }` | Only the operator-authorized no-CI daemon route. Top-level admission metadata holds the pre-lease proof; the successful `daemon-merged` attempt holds its latest in-lease proof. All identity fields are strings; `checkedAt` is an ISO timestamp and `reason` is `no CI configured`. |

`harnessResolution` and `attempts[].harnessResolution` record the closer's
physical `workerClass`, resolver `reason`, `hold` boolean, and quota provenance:
`evidenceSource`, `evidenceAgeMs`, `evidenceReadAt` (epoch milliseconds), and
`liveReadReason`. Evidence fields are null when unavailable. Optional `diagnostics` is an array
of producer/field strings explaining unreadable or unavailable account evidence;
it does not change the hold reason, admission policy or retry authority. Snapshot use is
recorded even when the class stays unchanged. Resolver holds write a `deferred`
attempt with `reason: harness-hold:<resolver reason>`; genuine exhausted fallback
sets preserve `all-fallbacks-grounded`. The same reason is returned to dispatch
callers, along with `holdReason`. See the
[quota snapshot contract](ama-closer-quota-snapshot.md).

ITP-14 adds optional `harnessResolution.accountProposal` (and the same nested
field per attempt): `{ identity, tokenAccountId, brokerProvider, reason,
evidenceGeneration }`. Account/provider/generation are null when no selection
was proposed. Both corporate and primary keep the canonical hammer role;
`fellBack` denotes only an eligible declared cross-family role change. These
fields convey no merge authority and are not a lease receipt. Managed dispatch
revalidates admission and owns the actual durable account binding. Pool holds
use the existing `deferred` audit outcome and `harness-hold:<reason>`; the legacy
quota snapshot is not an alternative source of pooled admission evidence.

ITPPOOLCONFLICT-01 adds optional `conflictKey` to `harnessResolution` and its
`accountProposal`, also retained per attempt. A legacy/new policy conflict
records `reason: pool-config-conflict`, `hold: false`, and the conflicting config
key path, never its value. No account/provider/generation is selected. The closer
continues on its class route and records the ordinary dispatch outcome;
the conflict does not create a deferred attempt or a new lifecycle state.

OSG-14 resolves the optional remediator arm before the closer writes its audit.
`harnessResolution.workerClass` is the selected physical execution class.
When an arm applies, optional `harnessResolution.modelResolution` contains
`resolvedModel`, `resolvedReasoningLevel` (string or null) and
`source: 'osg-remediator'`; `accountProposal` then describes that arm's proposed account.
Optional `harnessResolution.osgRemediator` retains the
[route observation](osg-remediator.md), including fallback reasons when no arm
applies. These fields also appear in `attempts[].harnessResolution`. Existing
harness holds skip OSG and retain the deferred audit; no lifecycle states or
merge authority change.

```mermaid
erDiagram
  AMA_AUDIT ||--|{ AMA_ATTEMPT : records
  AMA_AUDIT ||--o| RECONCILIATION : tracks
  AMA_AUDIT {
    int schemaVersion
    string repo
    int prNumber
    string headSha
    string status
  }
  AMA_ATTEMPT {
    int attemptNumber
    string startedAt
    string outcome
    string waitNote
    int headWaitedSeconds
    int requiredChecksWaitedSeconds
  }
  RECONCILIATION {
    boolean needsRepair
    string lastVerifiedAt
  }
```

`appendAmaAuditAttempt` may create a missing head record. That first append
includes the reconciliation block and any supplied provenance metadata. Later
appends preserve existing metadata and update reconciliation. A successful
record cannot be demoted by a later append.

`parseAmaAuditDocument` accepts a valid leading object followed by non-empty
JSONL lines and exposes them as `appendedRecords`; unrelated parse failures
still throw. This is recovery for historical hand-appended hammer evidence,
not a second writer protocol. Records can carry `outcome`, `reason`, `head` /
`currentHead` / `headSha` / `validatedHead`, `closingStatus`, `next`, and
`timestamp` / `recordedAt` without the numbered-attempt shape.

The [hammer stop hold](hammer-stop-hold.md) reads both arrays for the live and
reviewed heads, choosing the latest matching hammer terminal decision by
`startedAt` / `timestamp` / `recordedAt`, then array order. Explicit hammer
phases (`hammer-*` or `before-hammer-*`) are accepted only with no path or a
hammer path (`hammer`, `ham-terminal-remediation`); other explicit phases are
excluded. A path without a phase must be a hammer path. Legacy entries with
neither marker are accepted only when document `closureAuthority` is absent
or a hammer path. Explicit hammer provenance wins over document metadata;
daemon attempts never set or clear a hammer decision. A latest hammer
`failed-without-merge` or legacy `no-merge` starts a hold; a later hammer defer
or success clears it.

Pre-acquire live admission refusals append an attempt with
`attemptPhase: hammer-lease-admission`, `reason: merge-lease-admission:<reason>`,
`reviewedHead` and `validatedHead`. Reasons are `head-changed`, `pr-not-open`,
`pr-is-draft` or `operator-hold`. Confirmed already-merged PRs produce no refusal
record. `operator-hold` and `pr-is-draft` outcomes are `deferred`; `head-changed`
is `superseded`; `pr-not-open` is `failed-without-merge`. Thus transient live gates
do not create hammer stop holds. These attempts use the existing audit fields
and sticky-success guard. Admission has no held-lease merge decision and is
exempt from merge-action receipts; its audit records the refusal.
The hammer itself never uses historical
terminal stops as admission input after the closer releases a hold.

The pre-merge stacked-base check records `outcome: deferred` with
`reason: stacked-base-merged` or `stacked-base-read-failed` and releases the
merge lease. A merged-parent hold must not create a `failed-without-merge`
stop: retargeting can restore eligibility without changing the PR head.
The hammer reads the CLI's last non-empty output line as the reason, preserving
the merged-parent classification when preceding persistence diagnostics exist.

`src/ama/hammer-resume.mjs` reads outstanding `resumeOwed` / `resumeHead`
receipts for each PR. The posted-review scheduler bypasses no-progress backoff
and prioritizes these subjects every poll, so no unrelated wake is required.
Automatic stale-review refresh also preserves the recorded hammer head. Closure
reconciles the receipt against current PR state/head and shared exact-head CI:
pending waits without another launch; green selects the normal leased hammer
verify-and-merge path; red returns to normal remediation; head movement returns
to normal head-change handling. The receipt carries no verdict or CI authority.
Existing dispatch/target/lifetime limits, safety holds, live ownership and merge
predicates still apply. Missing audit markers do not suppress normal evaluations.

Settlement appends `attemptPhase: hammer-resume`, `resumeOwed: false`, the
original `resumeHead`, and `resumeAttempt` (the producer's `attemptNumber`).
`reason` is `resume-dispatched`, `resume-head-moved`, `resume-checks-red`, or
`resume-pr-terminal`, or `resume-budget-exhausted`. Exhausted existing hammer budgets
settle the debt and leave ordinary capped recovery ownership. Confirmed dispatch records `outcome: in_progress` and
`launchRequestId`; other settlements record `outcome: superseded`. The immutable
producer remains in history. `deliveryKey: hammer-resume:<resumeAttempt>` makes
settlement idempotent under the audit writer's lock. A later terminal helper
result supersedes older debt; a new pending stop creates a new bounded attempt.
A refused/uncertain dispatch keeps the debt for ordinary recovery. Sticky success
cannot be demoted.

Archived audits can contain preservation refusals, `regions` and
`primaryHeadInsertions`. These are historical diagnostics. A matching legacy
stop re-enters normal closer admission after backoff.

`closingKeywordRewrites` records the explicit merge subject and body sanitization,
with title rewrites before body rewrites. `original` and `replacement` are raw
author-text snippets (including whitespace), not trusted commands or markup;
consumers must escape them when rendering. `referencedNumber` is numeric and
`referencedRepo` is `null` for local `#N` / `GH-N`, or the referenced owner/repo
for qualified and GitHub URL references. Actual self-PR references are exempt.
An empty array means no supported closing-keyword adjacency was rewritten; it
is not proof that other merge surfaces or individual commits are sanitized.
The top-level field describes the daemon's bootstrap message; immutable
attempt entries are authoritative for later attempts.

The hammer exports `HAM_AMA_TRAILERS` from the canonical dispatch-time
`composeAmaTrailers` block, preserving reviewer family, eligibility reason and
`ama-audit:<repo>:pr-<number>:head-<sha>` trace identity. Its message helper fails
closed when that block is missing; it never synthesizes substitute provenance.
No-CI evidence corroborates the operator's explicit repository declaration in
`roles.adversarial.merge_authority.no_ci_repositories`; it is not inferred from
an empty rollup alone. Live reads cover base/head Actions and known external-CI
configs, head check suites and commit statuses, all effective rule pages, and
classic branch protection. Live proof waives required adversarial-gate protection
only for the declared repository's daemon call; the domain policy still applies
to every call without proof.
Top-level evidence records admission intent, not proof of a successful merge;
only the successful attempt records the proof used at closure. In-lease
transient configuration lookup errors write `reason: gate-read-failed`,
`permanent: false` and omit `manualCloseRequired`. Permanent probe errors refuse
proof instead of deferring. Revoked proof or newly appearing CI records
`reason: gate-not-eligible`, `permanent: false` with the real eligibility reasons
and omits `manualCloseRequired`, permitting a later same-head retry.

Lease-admission attempts (`attemptPhase: hammer-lease-admission`) record live
head/state/draft/label refusals but neither set nor clear a hammer stop decision.
The stop reader skips them even when their outcome is deferred or failed.

HAMATTESTRETRY-01 records pending edges with `attemptPhase: hammer-audit-comment`,
`outcome: deferred`, and `reason: audit-comment-unavailable`. Recording requires
this run's successful reviewed-to-validated range proof. Recovery reads only the
matching repo/PR/head audit and selects a pending edge from that producer phase.
The current live head, last reviewed base and authenticated App login plus
numeric identity must match before posting under the next hammer's lease.
The pending object alone is never provenance: the unchanged App-comment parser
must accept the recovered comment before the normal range proof can succeed.
These immutable historical attempts need no new lifecycle state or config key.

## Docs fast path authority (DOCSFASTPATH-01)

The existing daemon audit may carry `closureAuthority=docs-fast-path`,
`mergeAccountability=docs-fast-path`, and `docsFastPath={headSha,baseSha,baseBranch}`.
No reviewer or finding count is invented. A failed attestation delivery appends
`outcome=deferred`, `reason=attestation-record-failed`, `permanent=false`
and diagnostic `error`, then releases the lease for a later retry. The signed
`docs-fast-path` attestation lives in the canonical head-attestation ledger,
through the existing sign/record interface. Live classification and merge
eligibility are checked under the lease before recording on every transport
attempt. A moving base tip requires a fresh docs-only range on the same base
branch. Before recording, an `in_progress` write refreshes top-level
`docsFastPath` metadata to the latest eligible range, including its base SHA;
terminal appends preserve this metadata and the ordinary attempt history.
A failed metadata write defers without attesting or merging. Recording authorizes
an attempt, so a transport failure after recording
can still leave an unmerged head with an attestation.

For a pre-merge attestation failure, the attempt also records `exitCode`
(number or null), `signal` (string or null), `stderrTail` (redacted, at most
2,000 characters), `error` (bounded redacted message and diagnostics),
`retryAfter` (ISO timestamp or null), `needsOperator` (boolean), and
`parkReason` (null or `attestation-record-retry-exhausted`). The daemon
counts `attestation-record-failed` attempts on this exact head, including older
non-permanent `failed-without-merge` entries. The first two failures set
`retryAfter` to 60 then 120 seconds later; the third sets `needsOperator=true`
and null `retryAfter`. Later observations return
`attestation-record-retry-exhausted` without audit writes or lease acquisition.
A new head has independent history. An unreadable audit defers without recording.

## Stable-key queue deliveries (MGQ-06)

`appendAmaAuditAttempt` treats a non-empty `attempt.deliveryKey` as an outbox
idempotency key: when an existing attempt already carries the same key it
returns `{ filePath, doc, replay: true }` without rewriting the file. The v2
queue delivers one `succeeded` attempt per merge with `closureAuthority:
merge-queue-v2` metadata on a newly created record and attempt fields
`attemptPhase: queue-squash-merge`, `reviewedHead`, `validatedHead`,
`rebasedOntoBase`, `mergeMethod`, `mergeCommitSha`, `mergedAt`, `mergedBy`,
`receiptDigest` and `queueEntryId`. Attempts without a delivery key keep their
existing append semantics.

## Launch outcome evidence (LVR-02)

`attempts[].launchRequestId` records the producing launch. For
`bin/ama-audit.mjs`, the first non-empty `HQ_LAUNCH_REQUEST_ID`,
`AGENT_OS_WORKER_LRQ_ID`, then `LAUNCH_REQUEST_ID` wins, including when they
disagree, and overwrites any identity from an attempt input file. Without an
environment identity the CLI retains an input-file identity for audit only;
it cannot authorize closer-lease release. Release also requires exactly one
distinct non-empty environment launch ID; conflicting aliases preserve the
lease even though audit metadata retains the precedence above. Clear inherited launch variables
when auditing on behalf of another launch. Other producers retain their own
identity policies.
LVR-01 checks this attempt-local identity and outcome, rather than inheriting a
sticky document status from another launch. Manual callers without a launch
identity retain the existing audit format.

Credential refresh failures that prevent a call, missing starting PR state,
manual pre-call refusals and rendered phase failures append
`failed-without-merge` before returning. Early audits use the dispatch target
head until a valid current head is known, a fixed reason code and
`attemptPhase: hammer-early-exit`. They require neither GitHub nor a merge
lease. Repeated wrappers preserve this launch's existing terminal reason.
Without `HQ_LAUNCH_REQUEST_ID`, repeated `hammer-early-exit` reports preserve
the first unkeyed terminal attempt for this repo/PR/head. Keyed launches remain
independent of manual reports and other launches.
Optional proactive refresh failure with a usable held credential creates no
terminal failure. Raw transport output and credentials never enter these
records. An unavailable audit is reported as an error; sticky succeeded
protection still applies.


HAMLANEWAIT-01 uses the existing `deferred` outcome with reason `lane-busy` for
legacy lane-lock `owner-operation-in-flight` exit 75. It is not a terminal
no-merge attempt. No schema or migration changes; the wrapper reports measured
`waitedMs` in its refusal diagnostic. Other refusals keep their prior outcomes.

## Hammer captured-base provenance

Hammer's existing `rebasedOntoBase` string records the captured base only when
`git merge-base --is-ancestor` proves it is contained in the produced head after
FIFO acquisition. Otherwise verification leaves it empty, including first-pass
retention followed by base advancement while waiting for the lease. Capturing a
base tip alone is not evidence of a rebase. The merge phase's own successful
server-side rebase continues to record its proved target. This tightens evidence
semantics without changing the audit schema or granting merge authority.

## Published-head CI and step outcomes (CLOSERCIWAIT-01)

No store shape changes. `hammer-merge.sh --wait-ci` shares the ordinary CI wait
and absolute deadline before the final predicate. Its successful phase outcomes
are `ci-settled` and `ci-wait-not-needed`; these are not terminal-stop reasons.
A pending deadline retains the existing deferred `required-checks-pending`
attempt, `remoteCiStatus: remote-ci-timeout`, and exact-head resume evidence.
Lease contention retains `parked:merge-lease-timeout`. Verify-head failures name
the failed probe/admission/runtime operation instead of `verify-head-error`.
The terminal helper normalizes stale phase successes to the exported
`HAM_PROCEDURE_STEP` plus `-failed`, or `procedure-step-failed` if absent. Explicit
failure reasons and existing authoritative terminal outcomes retain their meaning.
