# Data Model - CI Recovery Reservations

**Owner:** adversarial-review watcher CI recovery
**Store:** `<watcher rootDir>/data/ci-recovery/`
**Source of truth:** `src/ci-recovery.mjs`
**Runtime surface:** `src/reviewer-ci-admission.mjs`, `src/daemon-clean-merge.mjs`, `src/merge-agent-candidate.mjs` (re-exported by `src/follow-up-merge-agent.mjs`), `src/reviewer-timeout-exhausted-dispatch.mjs`, `src/ama-closure-orchestration.mjs`, `src/follow-up-remediation.mjs`

## Identity and records

Each filename is the SHA-256 hex digest of an identity string followed by
`.json`. Atomic exclusive publication (temporary file plus hard link, mode `0600`) serializes callers and preserves
budgets across process restarts. All callers must supply the same watcher
`rootDir`; `HQ_ROOT` is only the managed attestation root, never a budget root.
Without a watcher root, recovery and paging do nothing.

New records also store their complete unhashed `identity`. Repository rename
replay moves that identity and its digest filename while retaining the budget.
Older digest-only records resolve their exact historical key on access. If a
historical name has been reused by another repository ID, ambiguous legacy
evidence refuses recovery instead of combining the two repositories. See
[repository identity](repository-identities.md).

| Identity | Fields | Contract |
|---|---|---|
| `rerun:<lowercase repo>:<headSha>:<runId>:<trimmed lowercase check>` | `runId`, `attempt`, `headSha`, `check`, `requestedAt` | Records the first observed cancelled or infrastructure-failed run/attempt for a check/head. This observation alone does not consume the POST budget. |
| `workflow-rerun:<lowercase repo>:<headSha>:<runId>` | `runId`, `attempt`, `state`, `reservedAt` | Deduplicates cancelled and infrastructure-failed checks in one workflow. `reserved` holds an in-flight request; `posted` means the POST succeeded. |
| `page:<lowercase repo>:<prNumber>:<headSha>:<dedupeKey>` | `reason`, `state`, `reservedAt` | `reserved` holds delivery; `posted` means the shared operator-decision alert path accepted delivery. |
| `missing-ci:<lowercase repo>:<headSha>` | `prNumber`, `state`, `reservedAt`, optional `closedAt` and `triggeredAt` | `reserved` holds the attempt. `closedAt` records an acknowledged close of this PR by recovery. `close-unconfirmed` holds the head budget after an ambiguous close. `posted` and `triggeredAt` record a completed recovery. Older posted records still count against the head budget. |
| `required-workflow:<lowercase repo>:<prNumber>:<headSha>:<lowercase context>` | `repo`, `prNumber`, `headSha`, `context`, `state`, `reservedAt`, optional `workflow`, `failure`, `credentialIdentity` and `failureMessage` | `reserved` consumes the start budget. `started` records an acknowledged dispatch. `workflow-start-failed` and `workflow-start-unconfirmed` record the failure class and retain the budget. A confirmed GitHub 403 on the initial attempt can make the workflow eligible for one retry. Confirmed HTTP rejections record `workflow-start-failed` even after fence loss. A `started` receipt clears prior failure metadata. The response message is redacted and capped at 1000 characters. `workflow-not-found` and `workflow-ambiguous` record discovery refusals. `workflow-already-reserved` records a budget already taken through another context. |
| `required-workflow-file:<lowercase repo>:<prNumber>:<headSha>:<workflow filename>` | `repo`, `prNumber`, `headSha`, `workflow`, `state`, `reservedAt` | Optional `attempt` and `failure` identify the reserved attempt and whether GitHub rejected it with 403. The rejection is persisted before context outcomes and reporting. The retry claim leaves this file intact. Legacy file reservations use the matching context’s 403 receipt. |
| `required-workflow-file:<lowercase repo>:<prNumber>:<headSha>:<workflow filename>:retry:<rejected attempt>` | Same fields as the file reservation | Exclusive claim that consumes the single retry before transport. An existing claim suppresses admission even if older code stopped before updating the primary file. A legacy 403 without an attempt ID uses `legacy` as the rejected attempt. |

`recoverInfrastructureChecks` admits only all-zero-step failed Actions checks,
with no pending/missing contexts. It re-reads the latest jobs page and requires
every targeted job ID and head still match the recorded zero-step failure.
The ordinary workflow snapshot and open/current-head read then guard the POST.
Closure owns the request while selecting the CI observer; reviewer admission
and the remediation wait's five-minute probe use the same reservations. A
second infrastructure failure on a higher attempt pages once with
`required-checks-infrastructure-again`; it never authorizes repeated reruns or
merge. Restored billing may still need an operator rerun after this one
recovery attempt was consumed during the outage. Conflict repair takes
precedence over the infrastructure observer, subject to existing safety gates.

A rejected rerun POST or alert delivery removes its exclusive action reservation.
A later tick re-reads the PR head and workflow before retrying. Read calls use
bounded GitHub retries; POST is attempted once per tick, because its response
may be lost after GitHub accepts it. A queued/in-progress run prevents a second
POST. A higher attempt on the same workflow run for an existing check/head
pages once instead of requesting another rerun.

Successful state updates use a sibling `.json.posted` temporary file and atomic
rename. If persistence fails after an accepted action, the original reservation
remains held. Legacy records with no `state` remain consumed for compatibility.
Reserved actions older than 60 seconds are resumable. A workflow retry requires
fresh exact-head evidence that the original attempt remains cancelled or infrastructure-failed. Queued
or higher attempts never receive a duplicate POST. Page retries use the shared
durable, debounced alert path. Exclusive minute-scoped resume claims serialize
concurrent ticks, including after interrupted recovery. Invalid JSON records
use their file modification time as the grace-period origin. A corrupt page
can resume after the grace period. A corrupt trigger reservation continues to
defer because it cannot prove the PR number or close ownership.

## Missing-CI trigger recovery

GitHub can fail to deliver a head's `pull_request` trigger. When a head has zero
check runs, zero external commit statuses and zero workflow runs, the pipeline's
own gate context aside, `recoverMissingCi` waits the next-action `observer`
bound (`AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS`) from the later of the
head's committer date and its first eligible observation. The observation is
process-local. An observed draft clears the head's observation, and a watcher
restart starts a fresh observation window for heads without an episode.
Failed or unresolved mergeability, drafts and skip-CI markers defer recovery.
The first workflow listing page must contain an active workflow. That listing
does not expose event or path filters, so it cannot prove that an active workflow
is configured to run on a given PR. Recovery re-reads all three sources of
CI evidence before attempting a close.

The closure pass calls recovery beside infrastructure recovery, under the same
`autonomous_merge_execution_enabled` switch. A fresh attempt revalidates an
open, non-draft, mergeable PR at the exact head and closes it once. It records
`closedAt` only after GitHub acknowledges the close. An unacknowledged close
atomically records `close-unconfirmed` before attempting to page with
`missing-ci-close-unconfirmed` for operator inspection. Later passes retain the
head budget and skip GitHub reads and recovery actions for that episode,
including after a manual reopen. A fresh or unproven reservation cannot reopen
a closed PR. A resumed attempt with a close
receipt may reopen that same PR and head, or settle the episode if the PR
is already open. Skipped fresh attempts release the reservation.

The idempotent reopen uses bounded transient retries. If it still fails, the
episode stays `reserved` with `closedAt` and recovery raises
`missing-ci-reopen-failed`. The normal closure scan observes open PRs, so the
page asks the operator to inspect and reopen a PR that is still closed. A
process interruption before the close receipt is persisted also requires
operator inspection if the PR remains closed.

After the existing five-minute recovery window, a head that still has no CI pages
once through the shared operator-decision alert (`missing-ci-after-recovery`). A
reserved page remains resumable after the grace period. Only a posted page
suppresses later delivery. Trigger and page lookups resolve historical repository
names before re-reading GitHub evidence. Active reservations defer reads during
their grace period. If CI started, nothing is reported. The recovery never
writes a check, merges, or changes review policy.

## Required workflow dispatch

The daemon, hammer and queue executor share one reservation store. A closer
reserves the context and workflow before sending the dispatch. A confirmed
GitHub 403 on the initial request permits one fenced retry per workflow on the
same head. A crash, other failure or expired lease leaves the applicable
attempt consumed. An updated PR head uses its own keys. GitHub's ordinary
rollup provides the check result.

## Legacy store migration

Reservations formerly lived in `<watcher rootDir>/dispatch/ci-recovery/`.
Before reserving an identity, the watcher lazily migrates its matching legacy
`.json` file into `data/ci-recovery/`, preserving its contents and budget evidence.
Exclusive hard-link publication never replaces an existing destination
reservation; the destination wins when both stores contain the same identity.
After publication succeeds or the destination already exists, the matching
legacy file is removed. Other migration errors propagate without removing the
legacy file. Unvisited identities remain in the legacy directory until accessed;
there is no bulk startup migration. New reservations use only the gitignored
`data/` tree so runtime state does not dirty the checkout or block deployment.

## Retention and failure handling

There is no automatic garbage collection. Keep records while that PR head can
still be revisited. After the PR is terminal and its head is no longer eligible,
the operator may remove its records and leftover `.posted` files. Deleting live
records resets the budget and can permit another request. The watcher owns this
store; it must not be placed in the HQ-owned dispatch tree.

Recovery/bootstrap errors are logged by daemon and candidate callers and retain
the existing fail-closed CI classification. They never authorize a merge. The
daemon checks the autonomous execution switch before recovery POSTs or bootstrap
paging. The shared alert path owns transport retries and durable delivery.

## Bootstrap provenance

AMA audit metadata records `ciMode` as `github-checks` or `no-ci-bootstrap`.
Merge-agent dispatch records written by `src/follow-up-merge-agent.mjs` also
carry `ciMode` and `ciBootstrap` (null, or `{mode, noCi?, headSha?}`). Only a
`no-ci-bootstrap` mode bound to the exact current head can replace ordinary CI
for an otherwise eligible clean or HAM-certified merge; every attempt refreshes
repository and managed-attestation evidence. Bootstrap always requires a valid Ed25519 runner signature and a configured public key, regardless of hosting mode. Exact-head statuses and check suites must also be empty.
