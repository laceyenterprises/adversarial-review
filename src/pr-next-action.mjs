import { CLOSURE_RECOVERY_DEADLINE_MS } from './ama/closure-owner-expiry.mjs';
import { isHammerOwnedHead } from './hammer-head-ownership.mjs';
import { isRemediationRoundBudgetSpent, remediationBudgetHandoffAllowed } from './remediation-round-recovery.mjs';
import { rollupInfrastructureOnly, rollupInfrastructureEvidencePending } from './ci-infrastructure.mjs';
import { repairEpochMatchesFinalPublication, repairOperatorHoldReason, repairOwnerOperatorAction } from './repair-epochs.mjs';
import { requiresNonBlockingRemediation } from './ama/effective-policy.mjs';
// ── NXA-02: one shared next action per open PR ───────────────────────────────
//
// `nextAction(snapshot)` is pure and total. It reads one frozen NXA-01 pass
// snapshot (src/merge-agent-candidate-snapshot.mjs) and returns exactly one
// owned decision. It reads no clock, environment, file, process or network:
// every time comes from the snapshot's observation clock and durable anchors.
//
// A decision is ownership, never merge authority. Every executor still runs the
// live exact-head eligibility predicate, provenance/HCP checks, required checks,
// protection policy and lease CAS before any mutation. Repair admission (a red
// or DIRTY head needing a hammer) is not merge permission.
//
// Every caller projects this decision. Reason text is diagnostic evidence,
// never an admission registry. Rollback uses a prior source revision.
import { createHash } from 'node:crypto';
import { isUnresolvedLaunchReference } from './launch-reference.mjs';
import { classifyCheckRollup } from './checks-summary.mjs';
import { hasOperatorApprovedOverride, SETTLED_SUCCESS_VERDICTS } from './ama/eligibility.mjs';
import { isDaemonMergeReviewAllowed, isFullyCleanSettledReview } from './ama/daemon-merge.mjs';
import { isTransientDaemonDecline } from './ama/daemon-decline.mjs';
import { launchRequestOwned, withLiveLaunchRetry } from './ama/launch-request-status.mjs';
import { AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS, AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS } from './ama/closer-lease.mjs';
import { OPERATOR_HOLD_LABELS } from './operator-hold-labels.mjs';
import { PROTECTIVE_PREDECESSOR_HOLD_REASONS } from './ama/protective-predecessor.mjs';
import { DISPUTE_REVIEW_REASON } from './remediation-dispute-handoff.mjs';

export const NEXT_ACTIONS = Object.freeze([
  'wait-for-CI', 'review', 'remediate', 'hammer', 'daemon-merge', 'operator-hold', 'done',
]);
export const NEXT_ACTION_ACTORS = Object.freeze([
  'ci', 'watcher', 'reviewer', 'remediator', 'hammer', 'daemon', 'closure-recovery', 'operator', 'none',
]);

// Proposed deadline targets (spec). The observer bound is the legacy pending-gate
// bound and the live-owner windows are the closer-lease reclaim ages, unscaled:
// the executing paths keep their own load-aware bounds. Recovery expiry dispatches
// or escalates through the existing admission/watchdog; it never refuses work.
export const NEXT_ACTION_DEADLINE_MS = Object.freeze({
  refresh: 60_000,
  admission: 5 * 60_000,
  recovery: CLOSURE_RECOVERY_DEADLINE_MS,
  observer: AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS,
  livePending: AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS,
  liveDispatched: AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS,
});

const AUTOMATION_ACTOR_KINDS = new Set(['automation', 'bot', 'app', 'watcher', 'hammer']);
// Daemon fail-closed reasons that concern only the daemon's own merge
// accountability. The hammer does not need it: it merges under its own lease.
const HAMMER_CLOSABLE_DAEMON_FAILURES = new Set(['worker-identity-unresolved']);
const SEMANTIC_PROOF_KINDS = new Set(['context-only-rebase']);
// DAEMONSUPERSEDE-01: a launch still waiting for admission or a workspace has
// no worker, workspace or pushes. Leased/starting/running/suspended launches
// and parked (waiting_/blocked_) workers have booted and keep their ownership.
const NOT_BOOTED_LAUNCH_STATUSES = new Set(['requested', 'admitted']);
export const CLOSER_SUPERSEDE_REASON = 'superseded-by-clean-exact-head-review';
export const CLOSER_SUPERSEDE_REF_PREFIX = 'supersede-not-booted-closer:';
const SET_ASIDE_LAUNCH = Object.freeze({ known: true, present: false, owned: null });
const SET_ASIDE_LEASE = Object.freeze({ known: true, present: false });

const text = value => (typeof value === 'string' ? value.trim() : '');
const upper = value => text(value).toUpperCase();
const lower = value => text(value).toLowerCase();
const plain = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const sameHead = (left, right) => Boolean(text(left) && text(right) && text(left) === text(right));

function observation(snapshot, name) {
  const raw = plain(snapshot?.observations?.[name]);
  const declared = ['complete', 'unknown', 'error'].includes(raw?.state) ? raw.state : 'unknown';
  const value = declared === 'complete' ? plain(raw.value) : null;
  return {
    name,
    // A "complete" observation without an object value is unusable evidence.
    state: declared === 'complete' && !value ? 'unknown' : declared,
    value,
    sourceRef: text(raw?.provenance?.sourceRef) || null,
  };
}

function timeMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed) ? parsed : null;
}

const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

function normalizeLabels(...candidates) {
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    return candidate.map((label) => {
      if (typeof label === 'string') return { name: lower(label), actorKind: null };
      const entry = plain(label) || {};
      const kind = lower(entry.actorKind ?? entry.actor_kind ?? entry.appliedBy?.kind ?? entry.actor?.type);
      return { name: lower(entry.name), actorKind: kind || null };
    }).filter(label => label.name);
  }
  return null;
}

function checksFacts(checks) {
  const value = checks.value || {};
  const runnerless = Array.isArray(value.runnerless) ? value.runnerless.length > 0 : false;
  let conclusion = upper(value.conclusion) || null;
  if (!conclusion && checks.state === 'complete') {
    const rollup = Array.isArray(value.rollup) ? value.rollup
      : Array.isArray(value.statusCheckRollup) ? value.statusCheckRollup : null;
    const requiredContexts = Array.isArray(value.requiredContexts) ? value.requiredContexts
      : Array.isArray(value.branchProtection?.requiredContexts) ? value.branchProtection.requiredContexts : [];
    // One CI classifier (CIDEDUPE-01). An empty rollup fails closed as pending.
    conclusion = rollup ? (classifyCheckRollup(rollup, { requiredContexts,
      excludeContexts: Array.isArray(value.excludeContexts) ? value.excludeContexts : null }) || 'PENDING') : null;
  }
  const rows = Array.isArray(value.rollup) ? value.rollup
    : Array.isArray(value.statusCheckRollup) ? value.statusCheckRollup : null;
  const infrastructurePending = rollupInfrastructureEvidencePending(rows, { excludeContexts: value.excludeContexts });
  const infrastructureOnly = rows ? rollupInfrastructureOnly(rows, { excludeContexts: value.excludeContexts })
    : value.infrastructureOnly === true;
  const state = infrastructureOnly || infrastructurePending ? 'PENDING' : runnerless ? 'FAILURE'
    : !conclusion ? 'UNKNOWN'
      : conclusion === 'SUCCESS' || conclusion === 'PENDING' ? conclusion : 'FAILURE';
  const transitions = (rows || []).flatMap(row => [row?.startedAt, row?.completedAt].map(timeMs)).filter(ms => ms !== null);
  return { state, runnerless, infrastructureOnly, infrastructurePending, conclusion, progressMs: transitions.length ? Math.max(...transitions) : null };
}

function reviewFacts(reviews, head, policy, labels) {
  const value = reviews.value || {};
  // Normalized review state carries `verdict`; a raw review row carries only the
  // reviewed head and posting status, so its verdict remains unknown.
  const normalized = typeof value.verdict === 'string' || value.verdict === null;
  const reviewedHead = text(value.headSha) || text(value.reviewedHeadSha) || text(value.reviewer_head_sha) || null;
  const verdict = normalized ? lower(value.verdict) || null : null;
  const attestation = ['valid', 'invalid', 'unknown'].includes(lower(value.attestation)) ? lower(value.attestation) : null;
  const findingsPolicy = sameHead(reviewedHead, head) ? policy : {
    strictMode: policy?.strictMode,
    strictNonBlockingRemediation: requiresNonBlockingRemediation(policy) || policy?.strictMode !== false,
  };
  const clean = Boolean(verdict && SETTLED_SUCCESS_VERDICTS.has(verdict) && isDaemonMergeReviewAllowed(value, findingsPolicy));
  return {
    known: reviews.state === 'complete',
    normalized,
    reviewedHead,
    verdict,
    // A readable review state proves absence of a current-head verdict only
    // when it names a different reviewed head or carries no verdict at all.
    currentHeadVerdictAbsent: reviews.state === 'complete'
      && (normalized ? !verdict || !sameHead(reviewedHead, head) : !sameHead(reviewedHead, head)),
    clean,
    // Strict zero, independent of strict-mode demotion: no blocking and no
    // non-blocking (including demoted) findings at all.
    zeroFindings: isFullyCleanSettledReview(value),
    hasFindings: (value.blockingFindingState === 'known' && value.blockingFindingCount > 0)
      || (value.nonBlockingFindingState === 'known' && value.nonBlockingFindingCount > 0),
    operatorOverride: hasOperatorApprovedOverride({ operatorApprovedEvidence: value.operatorApprovedEvidence,
      operatorLogins: policy?.operatorLogins,
      operatorLabelActorEnforcement: clean ? policy?.operatorLabelActorEnforcement : 'enforce',
    }, { headSha: head, labels }),
    attestation,
    live: value.reviewerLive === true,
    operatorLabelFindings: value.operatorLabelFindings,
    suppressedFinalPush: value.commentOnlyFinalRoundPush === true,
    postedMs: timeMs(value.postedAt ?? value.posted_at),
  };
}

function remediationFacts(remediation) {
  const value = remediation.value || {};
  const job = plain(value.job) || (Object.hasOwn(value, 'status') ? value : null);
  const plan = plain(job?.remediationPlan);
  const completed = finite(value.completedRounds) ?? finite(plan?.currentRound);
  const max = finite(value.maxRounds) ?? finite(plan?.maxRounds);
  // A terminal attempt spent its round even if it never published. A broader
  // cycle ceiling cannot give a job more rounds than its consumer can claim.
  const spent = job ? remediationBudgetHandoffAllowed({ ...job,
    remediationPlan: plan || { currentRound: completed, maxRounds: max } })
    : completed !== null && max !== null && isRemediationRoundBudgetSpent({ currentRound: completed, maxRounds: max });
  const roundsLeft = spent ? false : typeof value.roundsLeft === 'boolean' ? value.roundsLeft
    : completed !== null && max !== null ? completed < max : null;
  const finalPush = plain(value.finalPush);
  return {
    known: remediation.state === 'complete',
    roundsLeft: remediation.state === 'complete' ? roundsLeft : null,
    nextRound: completed !== null ? completed + 1 : null,
    jobStatus: lower(job?.status) || null,
    builderHandoff: remediation.state === 'complete'
      && ['conflict-primary-unproven', 'final-fix-all'].includes(job?.closureHandoff?.reason)
      && sameHead(lower(job.closureHandoff.headSha), lower(job?.headSha)),
    handoffReason: job?.closureHandoff?.reason,
    jobId: text(job?.jobId) || null,
    // Remediation observations belong to this PR; a head move or retrigger
    // with no revision does not release its live worker's ownership.
    jobLive: remediation.state === 'complete'
      && job?.live === true
      && ['pending', 'in_progress'].includes(lower(job?.status)),
    jobClean: job?.clean === true,
    jobHead: text(job?.headSha) || null,
    jobCreatedMs: timeMs(job?.createdAt),
    jobDeadlineMs: timeMs(job?.deadlineAt ?? job?.heartbeatDeadlineAt),
    disputeHandoff: remediation.state === 'complete' ? plain(value.disputeHandoff) : null,
    finalPush: finalPush && finalPush.suppressed === true
      ? { headSha: text(finalPush.headSha) || null, launchRequestId: text(finalPush.launchRequestId) || null } : null,
  };
}

function launchFacts(launches, head) {
  const value = launches.value || {};
  const closer = plain(value.closer);
  if (!closer) return { known: launches.state === 'complete', present: false, owned: null };
  const probe = plain(closer.probe) || { ok: true, row: plain(closer.row) || { status: closer.status },
    retryChain: Array.isArray(closer.retryChain) ? closer.retryChain : undefined,
    retryChainUnreadable: closer.retryChainUnreadable === true };
  const effective = withLiveLaunchRetry(probe);
  const effectiveStatus = lower(effective?.row?.status);
  return {
    known: launches.state === 'complete',
    present: true,
    // Boot state is read from the effective (live retry descendant) row only
    // when the retry chain is readable; anything else is never "not booted".
    notBooted: launches.state === 'complete' && probe.ok === true && probe.retryChainUnreadable !== true
      && NOT_BOOTED_LAUNCH_STATUSES.has(effectiveStatus),
    forHead: !text(closer.headSha) || sameHead(closer.headSha, head),
    // true: running or parked; false: terminal with readable descendants;
    // null: unknown. Unreadable retry descendants are unknown, never absence.
    owned: launchRequestOwned(probe),
    retryChainUnreadable: probe.retryChainUnreadable === true,
    retryChainUnresolved: isUnresolvedLaunchReference({ value, provenance: { sourceRef: launches.sourceRef } }),
    outcome: lower(closer.outcome) || null,
    retryable: typeof closer.retryable === 'boolean' ? closer.retryable : null,
    attempt: finite(closer.attempt),
    rootLaunchRef: text(closer.rootLaunchRequestId) || text(closer.launchRequestId) || null,
    launchRef: text(effective?.liveRetryLaunchRequestId) || text(closer.launchRequestId) || null,
    // Every terminal retry must predate the review; a missing terminal time
    // cannot prove freshness. Never substitute requested/updated/observed time.
    terminalMs: [closer.terminalAt ?? effective?.row?.terminal_at,
      ...(probe.retryChain || []).map(row => row.terminal_at)]
      .map(timeMs).reduce((latest, at) => latest === null || at === null ? null : Math.max(latest, at), 0),
    deadlineMs: timeMs(closer.deadlineAt ?? closer.heartbeatDeadlineAt),
  };
}

function leaseFacts(leases, head) {
  const value = leases.value || {};
  const lease = plain(value.closer);
  if (!lease) return { known: leases.state === 'complete', present: false };
  const status = lower(lease.status) || null;
  const atMs = timeMs(lease.updatedAt) ?? timeMs(lease.acquiredAt);
  const windowMs = status === 'pending' ? NEXT_ACTION_DEADLINE_MS.livePending
    : status === 'dispatched' ? NEXT_ACTION_DEADLINE_MS.liveDispatched : null;
  return {
    known: leases.state === 'complete',
    present: true,
    forHead: !text(lease.headSha) || sameHead(lease.headSha, head),
    status,
    terminalOutcome: lower(lease.terminalOutcome) || null,
    lrqRef: text(lease.lrqId) || null,
    deadlineMs: timeMs(lease.deadlineAt) ?? (atMs !== null && windowMs !== null ? atMs + windowMs : null),
  };
}

// Diagnostics need the owner's deadline, which can differ from the successor
// recovery deadline. Keep explicit deadlines and lease-window defaults in the
// same projection used by nextAction rather than reimplementing their rules.
export function closerLeaseDeadline(lease) {
  return iso(leaseFacts({ state: 'complete', value: { closer: lease } }, lease?.headSha).deadlineMs);
}

function snapshotFacts(snapshot) {
  const sources = Object.fromEntries(['pr', 'candidate', 'checks', 'reviews', 'remediation', 'launches',
    'leases', 'controls', 'policy', 'progress', 'history'].map(name => [name, observation(snapshot, name)]));
  const prValue = sources.pr.value || {};
  const head = text(prValue.headRefOid) || text(prValue.headSha) || text(snapshot?.head) || null;
  const prState = upper(prValue.state);
  const policyValue = sources.policy.value || {};
  const controlsValue = sources.controls.value || {};
  const progressValue = sources.progress.value || {};
  const labels = normalizeLabels(controlsValue.labels, prValue.labels, sources.candidate.value?.labels);
  return {
    sources,
    head,
    observedMs: timeMs(snapshot?.observedAt),
    pr: {
      known: sources.pr.state === 'complete' && ['OPEN', 'MERGED', 'CLOSED'].includes(prState),
      merged: prState === 'MERGED',
      closed: prState === 'CLOSED',
      draft: prValue.isDraft === true,
      mergeable: upper(prValue.mergeable) || null,
      mergeState: upper(prValue.mergeStateStatus) || null,
    },
    labels,
    checks: checksFacts(sources.checks),
    review: reviewFacts(sources.reviews, head, policyValue, labels),
    remediation: remediationFacts(sources.remediation),
    launch: launchFacts(sources.launches, head),
    lease: leaseFacts(sources.leases, head),
    policy: sources.policy.state === 'complete' ? policyValue : null,
    controls: sources.controls.state === 'complete' ? controlsValue : null,
    progress: sources.progress.state === 'complete' ? progressValue : null,
  };
}

// Durable anchors only: the latest progress/first-actionable evidence at or
// before the observation. Future stamps (clock skew) are ignored. Without a
// durable anchor the observation time is used and labelled non-durable.
function anchorFor(snapshot, facts, extraMs = []) {
  const anchors = plain(snapshot?.anchors) || {};
  const observed = facts.observedMs;
  const durable = [...Object.values(anchors).map(timeMs), ...extraMs]
    .filter(ms => ms !== null && (observed === null || ms <= observed));
  if (durable.length) return { ms: Math.max(...durable), source: 'durable' };
  return { ms: observed, source: observed === null ? 'none' : 'observed' };
}

function deadline(snapshot, facts, kind, { atMs = null, extraMs = [] } = {}) {
  if (kind === null) return null;
  const anchor = anchorFor(snapshot, facts, extraMs);
  const budgetMs = NEXT_ACTION_DEADLINE_MS[kind] ?? null;
  const at = atMs ?? (anchor.ms !== null && budgetMs !== null ? anchor.ms + budgetMs : null);
  return Object.freeze({ at: iso(at), anchoredAt: iso(anchor.ms), anchorSource: atMs !== null ? 'owner' : anchor.source,
    class: kind, budgetMs });
}

function evidenceRefs(facts, extra = []) {
  const refs = Object.values(facts.sources).map(source =>
    `${source.name}:${source.state}${source.sourceRef ? `:${source.sourceRef}` : ''}`);
  return Object.freeze([...refs, ...extra.filter(Boolean)]);
}

function decisionKey(snapshot, fields) {
  return createHash('sha256').update(JSON.stringify([text(snapshot?.subjectKey) || null, fields.head,
    fields.action, fields.actor, fields.reason, fields.round ?? null, fields.attempt ?? null,
    fields.deadline?.anchoredAt ?? null])).digest('hex').slice(0, 32);
}

// Rows in policy order. Each returns a partial decision or null. A row whose
// guard evidence is unknown never falls through to a later, more permissive row;
// it returns the owned snapshot refresh instead.
const DISPATCH_ACTORS = new Set(['reviewer', 'remediator', 'hammer']);

// DAEMONSUPERSEDE-01: an owner that has done nothing yet does not outrank a
// completed clean verdict. A closer launch that has not booted (or one this
// head's clean review already superseded and cancelled) is set aside, and the
// whole policy is re-run without it. Only the ordinary R15 daemon row on a
// zero-finding exact-head review may take the PR; every hold, stop, cap,
// safety refusal, live remediator/reviewer and CI row still wins first.
function supersedeNotBootedCloser(facts, options) {
  const { launch, lease, review, progress, head } = facts;
  if (options.closerSetAside || !lease.known || !launch.present || !launch.forHead || !launch.launchRef) return null;
  if (!review.known || !review.clean || !review.zeroFindings || review.currentHeadVerdictAbsent
    || !sameHead(review.reviewedHead, head)) return null;
  const marker = plain(progress?.closerSuperseded);
  const cancelled = launch.owned === false && Boolean(marker) && sameHead(marker.headSha, head)
    && text(marker.launchRequestId) === launch.launchRef;
  // A matching deferred terminal lease records a previously parked closer.
  // Resuming its launch through requested/admitted does not erase that custody.
  const resumed = [launch.launchRef, launch.rootLaunchRef].includes(lease.lrqRef)
    && lease.status === 'terminal' && lease.terminalOutcome === 'deferred';
  if (!(launch.owned === true && launch.notBooted === true && !resumed) && !cancelled) return null;
  const next = selectRow({ ...facts, launch: SET_ASIDE_LAUNCH,
    lease: lease.status === 'handed-to-review' ? lease : SET_ASIDE_LEASE }, { ...options, closerSetAside: true });
  if (next.row !== 'R15-daemon' || next.action !== 'daemon-merge' || next.reason !== 'clean-exact-head') return null;
  return { ...next, refs: [...(next.refs || []), `${CLOSER_SUPERSEDE_REF_PREFIX}${launch.launchRef}`,
    cancelled ? 'closer-supersede:cancelled' : 'closer-supersede:not-booted'] };
}

function selectRow(facts, options = {}) {
  const { daemonAfterSupersededStop = false } = options;
  const { pr, review, remediation, launch, lease, checks, policy, controls, progress, head } = facts;
  const refresh = (reason, refs = []) => ({ row: 'R16-refresh', action: 'wait-for-CI', actor: 'watcher', reason,
    deadlineKind: 'refresh', queue: 'observe', refs });

  // R00: nothing below is decidable without the PR's state and head.
  if (!pr.known || !head) return refresh('pr-unknown');
  // R01: only confirmed merged/closed PRs are done.
  if (pr.merged || pr.closed) {
    return { row: 'R01-terminal', action: 'done', actor: 'none', reason: pr.merged ? 'merged' : 'closed',
      deadlineKind: null, queue: 'none' };
  }
  // R02: explicit hold, draft or disabled-policy intent. Hold labels with
  // automation provenance are automatic stops (R07), not operator intent.
  const holdLabels = (facts.labels || []).filter(label => OPERATOR_HOLD_LABELS.includes(label.name));
  const explicitHold = holdLabels.find(label => !AUTOMATION_ACTOR_KINDS.has(label.actorKind));
  if (explicitHold) {
    return { row: 'R02-hold', action: 'operator-hold', actor: 'operator', reason: 'hold-label', deadlineKind: null,
      queue: 'none', refs: [`label:${explicitHold.name}:${explicitHold.actorKind || 'provenance-unknown'}`] };
  }
  if (pr.draft) return { row: 'R02-hold', action: 'operator-hold', actor: 'operator', reason: 'draft', deadlineKind: null, queue: 'none' };
  if (policy?.mergeDisabledForRepository === true) {
    return { row: 'R02-hold', action: 'operator-hold', actor: 'operator', reason: 'merge-disabled-for-repository',
      deadlineKind: null, queue: 'none' };
  }
  if (policy?.autonomousMergeExecutionEnabled === false) {
    return { row: 'R02-hold', action: 'operator-hold', actor: 'operator', reason: 'merge-execution-disabled',
      deadlineKind: null, queue: 'none' };
  }

  // R03: a proven live owner keeps the PR until its own deadline. Terminal
  // launch evidence outranks a stale lease or worker projection.
  const leaseRef = `lease:${lease.status || 'unknown'}:${lease.lrqRef || 'unassigned'}`;
  const leaseForHead = lease.present && lease.forHead;
  const leaseInFlight = leaseForHead && ['pending', 'dispatched'].includes(lease.status);
  const launchForHead = launch.present && launch.forHead;
  const superseding = supersedeNotBootedCloser(facts, options);
  if (superseding) return superseding;
  if (launchForHead && launch.owned === true) {
    return { row: 'R03-live-owner', action: 'hammer', actor: 'hammer', reason: 'live-owner', deadlineKind: 'liveDispatched',
      deadlineAtMs: launch.deadlineMs ?? lease.deadlineMs, queue: 'owned', refs: [`launch:${launch.launchRef || 'unidentified'}`] };
  }
  if (remediation.jobLive && remediation.jobStatus === 'in_progress') {
    return { row: 'R03-live-owner', action: 'remediate', actor: 'remediator', reason: 'live-owner', deadlineKind: 'liveDispatched',
      deadlineAtMs: remediation.jobDeadlineMs, queue: 'owned', round: remediation.nextRound };
  }
  if (review.live) {
    return { row: 'R03-live-owner', action: 'review', actor: 'reviewer', reason: 'live-owner', deadlineKind: 'liveDispatched', queue: 'owned' };
  }
  // Repair reservation is durable branch custody while synchronous provision
  // or publication is in flight. It reuses remediation's owner and never
  // grants review/merge eligibility. Explicit holds and live owners win above.
  const repairEpoch = progress?.repairEpoch;
  const completedRepairPublication = repairEpochMatchesFinalPublication(repairEpoch, remediation.finalPush, head);
  if (repairEpoch?.id && !repairEpoch.reviewHead && !repairEpoch.terminalAt) {
    const repairHold = repairOperatorHoldReason(repairEpoch);
    if (repairHold) {
      // REPAIROWNERSCOPE-02: an overdue owner hold names the operator action.
      const ownerAction = repairHold === 'repair-owner-unproven' ? repairOwnerOperatorAction(progress.repairEpoch) : null;
      return { row: 'R02-hold', action: 'operator-hold', actor: 'operator',
        reason: repairHold, deadlineKind: null, queue: 'none',
        refs: [`repair-epoch:${progress.repairEpoch.id}`, ...(ownerAction ? [`operator-action:${ownerAction.action}`,
          `repair-owner-scope:${ownerAction.project || 'unrecorded'}`] : [])] };
    }
    if (!completedRepairPublication) return { row: 'R03-live-owner', action: 'remediate', actor: 'remediator',
      reason: 'repair-in-place-owned', deadlineKind: 'liveDispatched',
      extraAnchorMs: [timeMs(progress.repairEpoch.reservedAt)], queue: 'owned',
      refs: [`repair-epoch:${progress.repairEpoch.id}`] };
  }
  // R04: ownership reconciliation. Unreadable lease/launch evidence never
  // licenses a speculative launch; the recovery owner re-reads it. A launch
  // needs this head's lease, so with no lease an unreadable ledger owns nothing.
  const reconcile = (reason, refs) => ({ row: 'R04-ownership', action: 'hammer', actor: 'closure-recovery', reason,
    deadlineKind: 'recovery', queue: 'reconcile', refs });
  if (!lease.known) return reconcile('ownership-unreadable', ['lease:unreadable']);
  const leaseReferencesLaunch = leaseForHead && lease.lrqRef && ['pending', 'dispatched', 'terminal'].includes(lease.status);
  if ((launchForHead && launch.owned === null) || (leaseReferencesLaunch && !launch.known)) {
    return reconcile('ownership-unreadable', [leaseRef, launch.retryChainUnresolved ? 'launch:retry-chain-unresolved'
      : launch.retryChainUnreadable ? 'launch:retry-chain-unreadable' : 'launch:unreadable']);
  }
  if (leaseInFlight && !(launchForHead && launch.owned === false)) {
    // In flight with no recorded launch: live until the lease window lapses.
    if (lease.deadlineMs !== null && facts.observedMs !== null && facts.observedMs < lease.deadlineMs) {
      return { row: 'R03-live-owner', action: 'hammer', actor: 'hammer', reason: 'live-owner',
        deadlineKind: lease.status === 'pending' ? 'livePending' : 'liveDispatched', deadlineAtMs: lease.deadlineMs,
        queue: 'owned', refs: [leaseRef] };
    }
    return reconcile('lease-expired', [leaseRef]);
  }

  // Keep established owners and ownership reconciliation above. New work
  // requires a readable execution switch; absence is not implicit enablement.
  if (policy?.autonomousMergeExecutionEnabled !== true) return refresh('policy-unknown');

  // Queue ownership survives admission delay and spent review rounds. A fresh
  // builder head, rather than another closer replay, resolves this work order.
  // Live closer/reviewer custody and unreadable ownership still fence admission.
  if (remediation.builderHandoff && sameHead(lower(remediation.jobHead), lower(head))
    && remediation.jobStatus === 'pending') {
    return { row: 'R14-findings', action: 'remediate', actor: 'remediator',
      reason: remediation.handoffReason, deadlineKind: 'admission',
      queue: 'dispatch', round: remediation.nextRound,
      refs: [`remediation:${remediation.jobId}`] };
  }

  // R05: existing structural restriction recovery (empty-diff closure and the
  // primary-change preservation gate) and deterministic safety refusals.
  if (progress?.diffEmpty === true) {
    return { row: 'R05-structural', action: 'hammer', actor: 'closure-recovery', reason: 'empty-diff-close',
      deadlineKind: 'recovery', queue: 'reconcile' };
  }
  const refusal = plain(controls?.safetyRefusal);
  const execution = sameHead(progress?.daemonExecution?.headSha, head) ? progress.daemonExecution : null;
  const executionReasons = execution ? [execution.reason, ...(execution.reasons || [])] : [];
  // Existing mutation-time refusals are evidence for recovery, never permission
  // to launch CI/conflict repair around identity, protection or capability rules.
  const safetyReason = executionReasons.find(reason => [
    'branch-protection-missing-gate', 'lease-not-held', 'builder-token-merge-refused',
    'duplicate-family-unresolved', 'operator-approval-no-longer-current',
    'permanent-merge-rejection', 'unclassified-merge-failure',
  ].includes(reason) || PROTECTIVE_PREDECESSOR_HOLD_REASONS.has(reason));
  // FAILCLOSEDHAMMER-01 (SEV1): a daemon-only accountability failure on a
  // clean, green, MERGEABLE exact head hands the close to the hammer, which
  // merges under its own lease and head attestation. Anywhere else it remains a
  // refusal: it never licenses CI, conflict or findings repair around identity.
  const cleanExactHead = review.known && review.clean && sameHead(review.reviewedHead, head)
    && !['invalid', 'unknown'].includes(review.attestation)
    && checks.state === 'SUCCESS' && pr.mergeable === 'MERGEABLE' && pr.mergeState !== 'DIRTY';
  const daemonFailure = Boolean(execution && HAMMER_CLOSABLE_DAEMON_FAILURES.has(execution.reason)
    && !isTransientDaemonDecline(execution));
  const identityRefusal = daemonFailure && !cleanExactHead;
  if ((refusal && refusal.deterministic === true) || safetyReason || identityRefusal) {
    return { row: 'R05-structural', action: 'hammer', actor: 'closure-recovery', reason: 'safety-refusal',
      deadlineKind: 'recovery', queue: 'reconcile', refs: [`refusal:${text(refusal?.reason) || safetyReason || execution?.reason || 'unnamed'}`] };
  }
  const primary = plain(progress?.primaryChange);
  if (primary && primary.ok === false && (!text(primary.headSha) || sameHead(primary.headSha, head))) {
    const primaryReason = text(primary.reason) || 'primary-change-unknown';
    const refs = [`primary-change:${primaryReason}`];
    if (['primary-change-read-failed', 'history-read-failed'].includes(primaryReason)) {
      return { row: 'R05-structural', action: 'hammer', actor: 'closure-recovery', reason: 'primary-change-unreadable',
        deadlineKind: 'recovery', queue: 'reconcile', refs };
    }
    if (['primary-change-reverted', 'primary-change-unknown'].includes(primaryReason)) {
      return { row: 'R05-structural', action: 'hammer', actor: 'hammer', reason: 'primary-change-repair',
        deadlineKind: 'admission', queue: 'dispatch', refs };
    }
    return refresh('structural-restriction-pending', refs);
  }

  // R06: a merge receipt is not a merge. Only the remote PR state confirms it.
  const receipt = plain(progress?.mergeReceipt);
  if (receipt && receipt.merged === true && (!text(receipt.headSha) || sameHead(receipt.headSha, head))) {
    return { row: 'R06-merge-receipt', action: lower(receipt.path) === 'daemon-merge' ? 'daemon-merge' : 'hammer',
      actor: 'closure-recovery', reason: 'merge-receipt-unconfirmed', deadlineKind: 'recovery', queue: 'reconcile',
      refs: [`receipt:${lower(receipt.path) || 'unknown-path'}`] };
  }

  // R07 stops and R08 terminal retries share one daemon-only supersession path. The recursive
  // selection sets aside hammer history, never refunds it or admits dispatch.
  // CLOSERRETRYREFUND-01: a spent closer budget is a count of attempts, not a
  // judgement about the head. A zero-finding exact-head review therefore
  // reaches the daemon whenever it posted; the daemon re-proves every gate.
  const stopped = (row, recordedMs, forHead = true, { budgetOnly = false } = {}) => {
    const notFired = reason => ({ ...row,
      refs: [...(row.refs || []), `supersession-not-fired:${reason}`] });
    if (daemonAfterSupersededStop) return notFired('stop-retained-during-reselection');
    if (!forHead) return notFired('stop-not-applicable');
    if (!review.known) return notFired('review-unknown');
    if (!review.clean) return notFired('review-not-daemon-eligible');
    if (!sameHead(review.reviewedHead, head)) return notFired('review-head-mismatch');
    const cleanBudgetOnly = budgetOnly && review.zeroFindings && !review.currentHeadVerdictAbsent;
    if (!cleanBudgetOnly) {
      if (recordedMs === null) return notFired('stop-time-unknown');
      if (review.postedMs === null) return notFired('review-time-unknown');
      if (review.postedMs <= recordedMs) return notFired('review-not-newer');
    }
    const next = selectRow(facts, { ...options, daemonAfterSupersededStop: true });
    if (next.action === 'daemon-merge' && next.actor === 'daemon') {
      return { ...next, refs: [...(next.refs || []), ...(row.refs || []),
        `stop-reason:${row.reason}`, cleanBudgetOnly ? 'budget-superseded-by-zero-finding-review'
          : 'stop-superseded-by-exact-head-review'] };
    }
    return notFired(`reselected:${next.row}:${next.reason}`);
  };
  const stop = plain(controls?.stop);
  const automatedHold = (facts.labels || []).find(label => OPERATOR_HOLD_LABELS.includes(label.name));
  if ((!daemonAfterSupersededStop && stop?.deterministic === true) || automatedHold) {
    return stopped({ row: 'R07-stop', action: 'hammer', actor: 'closure-recovery', reason: 'automated-stop',
      deadlineKind: 'recovery', queue: 'reconcile',
      refs: [stop ? `stop:${text(stop.fingerprint) || 'unfingerprinted'}` : `label:${automatedHold.name}:automation`] },
    timeMs(stop?.recordedAt), !automatedHold && stop?.deterministic === true
      && (!text(stop.headSha) || sameHead(stop.headSha, head)));
  }
  const custody = plain(progress?.custodyRedrive);
  if (custody && sameHead(custody.head, head)) {
    const waiting = timeMs(custody.nextAttemptAt) > facts.observedMs;
    return { row: 'R08-retry', action: 'hammer', actor: 'hammer',
      reason: waiting ? 'custody-redrive-backoff' : 'custody-redrive',
      deadlineKind: waiting ? 'observer' : 'admission', queue: waiting ? 'observe' : 'dispatch',
      attempt: custody.attempt, refs: [`custody:${custody.id}`] };
  }
  if ((checks.infrastructureOnly || checks.infrastructurePending)
    && (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY')) {
    return { row: 'R10-conflict', action: 'hammer', actor: 'hammer', reason: 'conflict-rebase', deadlineKind: 'admission', queue: 'dispatch' };
  }
  if (checks.infrastructureOnly || checks.infrastructurePending) return { row: 'R11-pending', action: 'wait-for-CI', actor: 'ci',
    reason: checks.infrastructureOnly ? 'ci-infrastructure' : 'ci-infrastructure-evidence-pending', deadlineKind: 'observer', queue: 'observe' };
  const cap = plain(policy?.hammerCap);
  if (!daemonAfterSupersededStop && cap?.operatorApprovalApplied === true && sameHead(cap.headSha, head)) {
    return { row: 'R07-approval', action: 'hammer', actor: 'hammer', reason: 'operator-approval-applied',
      deadlineKind: 'admission', queue: 'dispatch' };
  }
  if (!daemonAfterSupersededStop && (cap?.lifetimeExhausted === true
    || (cap?.retryExhausted === true && (!text(cap.headSha) || sameHead(cap.headSha, head))))) {
    return stopped({ row: 'R07-stop', action: 'hammer', actor: 'closure-recovery',
      reason: cap.lifetimeExhausted === true ? 'lifetime-exhausted' : 'retry-exhausted', deadlineKind: 'recovery', queue: 'reconcile' },
    timeMs(cap.recordedAt), true, { budgetOnly: true });
  }
  if (!daemonAfterSupersededStop && launchForHead && launch.owned === false && launch.outcome === 'no-merge' && launch.retryable === false) {
    // The hammer's final adjudication on this head; a new head is new work.
    return stopped({ row: 'R07-stop', action: 'hammer', actor: 'closure-recovery', reason: 'hammer-final-no-merge',
      deadlineKind: 'recovery', queue: 'reconcile', attempt: launch.attempt }, launch.terminalMs);
  }
  // HAMRESUMEOWED-01: normal ownership, safety and cap rows above still win.
  // Waiting must not spend another hammer launch. Green resumes validation and
  // merge under the existing leases; this receipt never certifies remediation.
  const resume = plain(progress?.hammerResume);
  if (resume && sameHead(resume.headSha, head)) {
    // CONFLICTBEFORECI-01: pull_request checks may never start on a conflict.
    // Ownership, stops and safety rows above still fence this repair.
    if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') {
      return { row: 'R10-conflict', action: 'hammer', actor: 'hammer', reason: 'conflict-rebase',
        deadlineKind: 'admission', queue: 'dispatch' };
    }
    if (checks.state !== 'FAILURE' && (checks.state !== 'SUCCESS' || pr.mergeable === 'UNKNOWN')) {
      return { row: 'R11-pending', action: 'wait-for-CI', actor: 'ci',
        reason: checks.state === 'PENDING' ? 'checks-pending'
          : checks.state !== 'SUCCESS' ? 'checks-unknown' : 'mergeability-unknown',
        deadlineKind: 'observer', queue: 'observe', extraAnchorMs: [checks.progressMs] };
    }
    if (checks.state === 'SUCCESS') return { row: 'R08-resume', action: 'hammer', actor: 'hammer',
      reason: 'required-checks-resume', deadlineKind: 'admission', queue: 'dispatch',
      refs: [`hammer-resume:${resume.attemptNumber}`] };
  }
  const handedToReview = leaseForHead && lease.status === 'handed-to-review';
  const terminalReview = progress?.terminalReview;
  const strictMode = policy?.strictMode !== false;
  const exactHeadFindingsUncleared = strictMode && sameHead(review.reviewedHead, head) && !review.zeroFindings;
  const terminalReceipt = terminalReview?.validated === true && sameHead(terminalReview.headSha, head)
    && sameHead(terminalReview.reviewedHeadSha, review.reviewedHead) && !handedToReview;
  // A terminal receipt can cover findings from a superseded review. A review
  // of the current head must establish its own zero-finding result.
  const terminalHead = terminalReceipt && !exactHeadFindingsUncleared;
  const closerCarry = plain(progress?.closerAuthoredStale);
  const closerPair = Boolean(closerCarry && sameHead(closerCarry.currentHead, head)
    && sameHead(closerCarry.reviewedHead, review.reviewedHead));
  const exactHeadReviewRequested = closerPair && closerCarry.decision === 'rereview-exact-head'
    && !terminalHead;
  // Certified terminal evidence proceeds through the CI and review gates below.
  // R08: terminal no-merge with retry remaining (exit zero is not merged).
  const approvedHead = review.known && review.operatorOverride && review.attestation !== 'invalid'
    && (!strictMode || review.zeroFindings)
    && checks.state === 'SUCCESS' && pr.mergeable === 'MERGEABLE';
  // Approval must not reselect a daemon that exhausted its transport budget.
  // Other heads still pass review/source proof before daemon repair at R15.
  if (execution?.reason === 'merge-retry-budget-exhausted' && approvedHead) {
    return { row: 'R08-retry', action: 'hammer', actor: 'hammer', reason: 'retry-no-merge',
      deadlineKind: 'admission', queue: 'dispatch' };
  }
  // After recovery expires, a terminal lease and a freshly readable terminal
  // launch return ownership to hammer even when historical validation exists.
  // Unreadable descendants, live owners, holds and caps already won above.
  const terminalRecoveryExpired = facts.recoveryExpired && leaseForHead && lease.status === 'terminal';
  // An ended launch cannot displace its exact-head review handoff with another
  // retry. The ordinary review row below still applies admission and ceilings.
  if (!daemonAfterSupersededStop && launchForHead && launch.owned === false && launch.outcome === 'no-merge' && launch.retryable === true
    && (!terminalHead || terminalRecoveryExpired) && !exactHeadReviewRequested) {
    return stopped({ row: 'R08-retry', action: 'hammer', actor: 'hammer', reason: 'retry-no-merge', deadlineKind: 'admission',
      queue: 'dispatch', attempt: launch.attempt !== null ? launch.attempt + 1 : null }, launch.terminalMs);
  }

  // A label-only review has no remediation actor to admit. Preserve established
  // live owners above, but never invent a missing job for an operator waiver.
  if (review.known && sameHead(review.reviewedHead, head)
    && review.operatorLabelFindings?.allGated && review.operatorLabelFindings.gated?.length) {
    return { row: 'R02-hold', action: 'operator-hold', actor: 'operator',
      reason: review.operatorLabelFindings.gated[0].reason, deadlineKind: null, queue: 'none' };
  }

  // R09: live PR remediation, a new finding's bounded admission wait, or
  // non-final pushed-head closeout owns CI repair. Terminal history alone does not.
  if (checks.state === 'FAILURE') {
    if (checks.runnerless) {
      return { row: 'R09-ci-red', action: 'hammer', actor: 'hammer', reason: 'ci-runnerless', deadlineKind: 'admission', queue: 'dispatch' };
    }
    if (remediation.roundsLeft === null) return refresh('rounds-unknown', ['checks:failure']);
    if (!remediation.roundsLeft) {
      return { row: 'R09-ci-red', action: 'hammer', actor: 'hammer', reason: 'ci-red-final', deadlineKind: 'admission', queue: 'dispatch' };
    }
    const jobWillBeCreated = review.known && review.verdict && !review.clean && review.hasFindings
      && sameHead(review.reviewedHead, head) && review.postedMs !== null
      && (!sameHead(remediation.jobHead, head)
        || (remediation.jobCreatedMs !== null && remediation.jobCreatedMs < review.postedMs));
    // NXA-04: the completed round produced this unreviewed head. The watcher
    // must retain admission intent so red CI can requeue its remaining round.
    const nonFinalCloseout = remediation.jobStatus === 'completed'
      && sameHead(remediation.jobHead, head) && review.known
      && Boolean(review.reviewedHead) && !sameHead(review.reviewedHead, head);
    if (remediation.jobLive || nonFinalCloseout || (jobWillBeCreated && !facts.admissionExpired)) {
      return { row: 'R09-ci-red', action: 'remediate', actor: 'remediator', reason: 'ci-red', deadlineKind: 'admission',
        queue: 'dispatch', round: remediation.nextRound };
    }
    return { row: 'R09-ci-red', action: 'hammer', actor: 'hammer', reason: 'ci-red-clean-verdict',
      deadlineKind: 'admission', queue: 'dispatch' };
  }
  // R10: confirmed conflict or DIRTY needs a rebase owner.
  if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') {
    return { row: 'R10-conflict', action: 'hammer', actor: 'hammer', reason: 'conflict-rebase', deadlineKind: 'admission', queue: 'dispatch' };
  }
  // R11: pending checks or uncomputed mergeability go to the bounded observer.
  if (checks.state === 'PENDING' || pr.mergeable === 'UNKNOWN') {
    return { row: 'R11-pending', action: 'wait-for-CI', actor: 'ci',
      reason: checks.state === 'PENDING' ? 'checks-pending' : 'mergeability-unknown', deadlineKind: 'observer', queue: 'observe',
      extraAnchorMs: [checks.progressMs] };
  }
  // R12: a proven, suppressed final-round push is owned by the final hammer.
  if (review.suppressedFinalPush || (remediation.finalPush && sameHead(remediation.finalPush.headSha, head))) {
    return { row: 'R12-final-push', action: 'hammer', actor: 'hammer', reason: 'suppressed-final-push',
      deadlineKind: 'admission', queue: 'dispatch' };
  }

  // R13: an unproven head gets an exact-head review. Context-only rebase proof
  // must be semantic; ancestry, inherited trailers or ticket ownership are not.
  if (!review.known) return refresh('reviews-unknown');
  // Earlier rows retain ownership, holds, caps, safety refusals and CI repair.
  // The daemon already refused this exact head, so neither daemon row below may
  // select it again in this pass: that was the ownerless loop.
  if (daemonFailure && cleanExactHead) {
    return { row: 'R15-daemon-failed-closed', action: 'hammer', actor: 'hammer', reason: 'daemon-failed-closed',
      deadlineKind: 'admission', queue: 'dispatch', refs: [`daemon:${execution.reason}`] };
  }
  // Preserve the daemon's existing attributable, exact-head approval lane.
  // Earlier ownership, stops, caps, structural and CI rows still take priority;
  // the executor revalidates the live approval under the same actor policy.
  if (approvedHead) {
    return { row: 'R13-approved-head', action: 'daemon-merge', actor: 'daemon', reason: 'clean-exact-head',
      deadlineKind: 'admission', queue: 'daemon' };
  }
  const proof = plain(progress?.contentProof);
  // HAMATTEST-02 closer carry is accepted only for this exact head pair.
  const carryable = review.currentHeadVerdictAbsent && Boolean(review.verdict);
  const semanticCarry = carryable && Boolean(proof && SEMANTIC_PROOF_KINDS.has(lower(proof.kind))
    && proof.semantic === true && sameHead(proof.fromHead, review.reviewedHead) && sameHead(proof.toHead, head));
  const attestedCarry = carryable && closerPair && closerCarry.carryForward === true
    && closerCarry.decision !== 'rereview-exact-head' && !handedToReview;
  const carried = semanticCarry || attestedCarry || terminalHead;
  // Admission and the producer use the same ceiling ownership contract. Every
  // request for review here, including an explicit head-bound closer decision
  // or invalid attestation, must have an actor that admission can actually run.
  const exactHeadReview = reason => ({ row: 'R13-review',
    action: policy?.reviewCeilingReached === true && !policy?.exhaustedBuilderHead ? 'hammer' : 'review',
    actor: policy?.reviewCeilingReached === true && !policy?.exhaustedBuilderHead ? 'hammer' : 'reviewer',
    reason: policy?.reviewCeilingReached === true && !policy?.exhaustedBuilderHead ? 'review-ceiling' : reason,
    deadlineKind: 'admission', queue: 'dispatch' });
  if (review.attestation === 'invalid') {
    return exactHeadReview('attestation-invalid');
  }
  // HAMATTEST-03 recommendations remain bounded by reviewer admission.
  if (exactHeadReviewRequested) {
    return exactHeadReview('exact-head-review');
  }
  const dispute = remediation.disputeHandoff;
  if (sameHead(dispute?.headSha, head) && !remediation.jobLive
    && sameHead(review.reviewedHead, head) && review.verdict === 'request-changes') {
    return { ...exactHeadReview(DISPUTE_REVIEW_REASON),
      extraAnchorMs: [timeMs(dispute.completedAt)], refs: [`remediation:${dispute.jobId}`] };
  }
  // A suppressed hammer head retains its closer even when an automatic
  // refresh lost the posted row or the attestation chain cannot carry a verdict.
  // Live/uncertain ownership, holds and retry caps have already won above.
  if (review.currentHeadVerdictAbsent && !carried && !handedToReview
    && isHammerOwnedHead(progress?.hammerHead, head)) {
    return { row: 'R08-retry', action: 'hammer', actor: 'hammer', reason: 'hammer-owned-head',
      deadlineKind: 'admission', queue: 'dispatch',
      attempt: launchForHead && launch.attempt !== null ? launch.attempt + 1 : null };
  }
  if (review.currentHeadVerdictAbsent && !carried) {
    return exactHeadReview(handedToReview ? 'handed-to-review'
      : review.reviewedHead && review.verdict ? 'stale-verdict' : 'exact-head-review');
  }
  if (!review.verdict && !terminalHead) return refresh('verdict-unknown');

  // R14: findings go to a remaining remediation round or the final hammer.
  if (!review.clean && !terminalHead) {
    if (handedToReview || attestedCarry || (terminalReceipt && exactHeadFindingsUncleared)) {
      return { row: 'R14-findings', action: 'hammer', actor: 'hammer', reason: 'review-findings-final', deadlineKind: 'admission', queue: 'dispatch' };
    }
    if (remediation.roundsLeft === null) return refresh('rounds-unknown');
    return remediation.roundsLeft
      ? { row: 'R14-findings', action: 'remediate', actor: 'remediator', reason: 'review-findings', deadlineKind: 'admission',
        queue: 'dispatch', round: remediation.nextRound }
      : { row: 'R14-findings', action: 'hammer', actor: 'hammer', reason: 'review-findings-final', deadlineKind: 'admission', queue: 'dispatch' };
  }
  // R15: a valid clean (or carried terminal-head) review on a green, mergeable
  // head is the daemon's. Execution still re-proves every merge predicate.
  if (execution) {
    if (execution.reason === 'merge-retry-budget-exhausted') {
      return { row: 'R08-retry', action: 'hammer', actor: 'hammer', reason: 'retry-no-merge',
        deadlineKind: 'admission', queue: 'dispatch' };
    }
    // Unchanged declines retain refresh accounting. Changed live gate facts
    // supersede transient evidence in reviseClosureNextAction before retrying.
    return refresh('snapshot-refresh', [`daemon:${text(execution.reason) || 'unknown'}`]);
  }
  if (checks.state === 'SUCCESS' && pr.mergeable === 'MERGEABLE' && review.attestation !== 'unknown') {
    return { row: 'R15-daemon', action: 'daemon-merge', actor: 'daemon', reason: carried ? 'carried-clean-head' : 'clean-exact-head',
      deadlineKind: 'admission', queue: 'daemon' };
  }
  // R16: every other combination is an owned snapshot refresh.
  return refresh(checks.state === 'UNKNOWN' ? 'checks-unknown' : review.attestation === 'unknown' ? 'attestation-unknown' : 'snapshot-refresh');
}

// Drain and capacity apply once, after semantic selection, and only to a new
// unowned agent dispatch. Drain wins over capacity. The decision keeps its
// action, actor, reason and queue intent; only the deferral is recorded.
function constraintFor(facts, selected) {
  if (selected.queue !== 'dispatch' || !DISPATCH_ACTORS.has(selected.actor)) return null;
  const drain = plain(facts.policy?.drain);
  if (drain?.active === true) return { by: 'drain', ref: `drain:${text(String(drain.epoch ?? '')) || 'epoch-unknown'}` };
  const capacity = plain(plain(facts.policy?.capacity)?.[selected.actor]);
  const inFlight = finite(capacity?.inFlight);
  const capLimit = finite(capacity?.cap);
  if (inFlight !== null && capLimit !== null && inFlight >= capLimit) {
    return { by: 'capacity', ref: `capacity:${text(capacity.workerClass) || selected.actor}:${inFlight}/${capLimit}` };
  }
  return null;
}

// One expiry rule for every recovery row. Only recoveries with readable absence
// and no input/safety blocker can enter hammer admission. All other rows retain
// recovery ownership for the watchdog's once-per-transition escalation.
function recoverLapsedRow(facts, selected) {
  if (!facts.recoveryExpired || selected.actor !== 'closure-recovery') return selected;
  const { lease, launch, policy, controls, remediation, review } = facts;
  const cap = policy?.hammerCap;
  const absent = lease.known && launch.known && (!launch.present || launch.owned === false)
    && !launch.retryChainUnreadable && !remediation.jobLive && !review.live
    && !(lease.present && ['pending', 'dispatched'].includes(lease.status)
      && !(launch.forHead && launch.owned === false)
      && (lease.deadlineMs === null || facts.observedMs < lease.deadlineMs));
  const blocked = policy?.autonomousMergeExecutionEnabled !== true
    || controls?.safetyRefusal?.deterministic === true || controls?.stop?.deterministic === true
    || (facts.labels || []).some(label => OPERATOR_HOLD_LABELS.includes(label?.name || label))
    || facts.progress?.primaryChange?.ok === false || facts.progress?.diffEmpty === true
    || (launch.forHead && launch.outcome === 'no-merge' && launch.retryable === false)
    || cap?.lifetimeExhausted === true
    || (cap?.retryExhausted === true && (!text(cap.headSha) || sameHead(cap.headSha, facts.head)));
  // A read/structural refusal needs new evidence, and stops/caps need input.
  // Never erase those facts merely because their recovery clock expired.
  if (!absent || blocked || !['lease-expired', 'merge-receipt-unconfirmed'].includes(selected.reason)) return selected;
  return { ...selected, action: 'hammer', actor: 'hammer', queue: 'dispatch',
    refs: [...(selected.refs || []), 'recovery-deadline-lapsed'] };
}

export function isClosureRecoveryDecision(decision) {
  return decision?.actor === 'closure-recovery' || decision?.deadline?.class === 'recovery';
}

/**
 * The shared decision contract.
 * @param {object} snapshot frozen NXA-01 pass snapshot
 * @returns {Readonly<{action:string, actor:string, reason:string, deadline:object|null, head:string|null,
 *   round?:number|null, evidenceRefs:string[], decisionKey:string, row:string,
 *   queue:{intent:string, deferredBy:string|null}, generation:number|null, passId:string|null}>}
 */
export function nextAction(snapshot) {
  let facts;
  let selected;
  try {
    facts = snapshotFacts(snapshot);
    const admission = deadline(snapshot, facts, 'admission');
    facts.admissionExpired = facts.observedMs !== null && admission.at !== null
      && facts.observedMs >= timeMs(admission.at);
    const recovery = deadline(snapshot, facts, 'recovery');
    facts.recoveryExpired = facts.observedMs !== null && recovery.at !== null
      && facts.observedMs >= timeMs(recovery.at);
    selected = recoverLapsedRow(facts, selectRow(facts));
  } catch {
    // Totality: malformed evidence is an owned refresh, never an exception.
    facts = snapshotFacts(null);
    selected = { row: 'R16-refresh', action: 'wait-for-CI', actor: 'watcher', reason: 'snapshot-malformed',
      deadlineKind: 'refresh', queue: 'observe' };
  }
  const constraint = constraintFor(facts, selected);
  const decided = {
    action: selected.action,
    actor: selected.actor,
    reason: selected.reason,
    deadline: deadline(snapshot, facts, selected.deadlineKind, {
      atMs: selected.deadlineAtMs ?? null, extraMs: (selected.extraAnchorMs || []).filter(ms => ms !== null) }),
    head: facts.head,
    ...(selected.round !== undefined ? { round: selected.round } : {}),
    attempt: selected.attempt ?? null,
  };
  return Object.freeze({
    ...decided,
    evidenceRefs: evidenceRefs(facts, [...(selected.refs || []), constraint?.ref]),
    decisionKey: decisionKey(snapshot, decided),
    row: selected.row,
    queue: Object.freeze({ intent: selected.queue, deferredBy: constraint?.by ?? null }),
    generation: finite(snapshot?.generation),
    passId: text(snapshot?.passId) || null,
  });
}

/**
 * DAEMONSUPERSEDE-01: the closer launch a daemon-merge decision supersedes.
 * `pending` is true while that launch has not been cancelled yet.
 * @returns {{launchRequestId:string, pending:boolean}|null}
 */
export function closerSupersedeOf(decision) {
  if (decision?.action !== 'daemon-merge' || decision.actor !== 'daemon') return null;
  const refs = Array.isArray(decision.evidenceRefs) ? decision.evidenceRefs : [];
  const ref = refs.find(entry => typeof entry === 'string' && entry.startsWith(CLOSER_SUPERSEDE_REF_PREFIX));
  const launchRequestId = ref ? ref.slice(CLOSER_SUPERSEDE_REF_PREFIX.length) : '';
  return launchRequestId ? { launchRequestId, pending: refs.includes('closer-supersede:not-booted') } : null;
}

// Diagnostic blockers use the same exact-head liveness proof as selection.
export function hasLiveRemediationJob(snapshot) {
  return snapshotFacts(snapshot).remediation.jobLive;
}

// ── Snapshot derivation for consumers that already read their evidence ──────
// Same observation format as the NXA-01 collector, built synchronously from
// values the consumer already holds (no new reads). When the consumer has the
// pass snapshot, its passId/generation/anchors/observedAt and every observation
// the consumer does not supply are kept, so all consumers in a pass share it.
export const SHADOW_SOURCE_REF = 'consumer-evidence';

function freezeDeep(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint' ? undefined : value;
  }
  if (seen.has(value)) return undefined;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return undefined;
  seen.add(value);
  const copy = Array.isArray(value) ? value.map(item => freezeDeep(item, seen)) : {};
  if (!Array.isArray(value)) {
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!Object.hasOwn(descriptor, 'value')) continue;
      const item = freezeDeep(descriptor.value, seen);
      if (item !== undefined) copy[key] = item;
    }
  }
  seen.delete(value);
  return Object.freeze(copy);
}

export function deriveNextActionSnapshot({ base = null, subjectKey = null, head = null, observedAt = null,
  anchors = null, observations = {} } = {}) {
  const baseObservations = plain(base?.observations) || {};
  const merged = { ...baseObservations };
  for (const [name, value] of Object.entries(observations || {})) {
    if (value === undefined) continue;
    merged[name] = value && typeof value === 'object' && ['complete', 'unknown', 'error'].includes(value.state) && Object.hasOwn(value, 'value')
      ? value
      : { state: value === null ? 'unknown' : 'complete', value, provenance: { sourceRef: SHADOW_SOURCE_REF } };
  }
  return freezeDeep({
    subjectKey: base?.subjectKey ?? subjectKey,
    head: text(head) || base?.head || null,
    passId: base?.passId ?? null,
    generation: base?.generation ?? null,
    observedAt: base?.observedAt ?? observedAt,
    derivedFrom: base ? { passId: base.passId ?? null, generation: base.generation ?? null } : null,
    anchors: { ...(head && base?.head && head !== base.head ? {} : plain(base?.anchors) || {}), ...(plain(anchors) || {}) },
    observations: merged,
  });
}

export const __testables__ = Object.freeze({ snapshotFacts, selectRow, anchorFor });
