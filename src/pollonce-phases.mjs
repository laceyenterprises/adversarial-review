import { AsyncLocalStorage } from 'node:async_hooks';
import { redactAndCap } from './adapters/comms/github-pr-comments/redaction.mjs';
import { factoryCustodyHold } from './factory-custody.mjs';
import { resolveGrokReviewerModeWithSource } from './role-config.mjs';
import { applyGrokReviewerRoute } from './adapters/subject/github-pr/routing.mjs';
import { observeOperatorLabelReviewWake } from './operator-label-review-wake.mjs';
import { readHammerRetryCapLedger, evaluateHammerRetryCap } from './ama/hammer-retry-cap.mjs';
import { repositoryObservationCache } from './repository-state-cache.mjs';
import { observeTtmReviewLane } from './ttm-owner.mjs';
import { maybeRunDocsFastPath } from './docs-fast-path.mjs';
import { applyReviewerArm, applyReviewerArmEffectiveRoute, reviewerArmExecution } from './osg-reviewer-arm.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { codexReviewerAccountForGrounding, readCorporateCodexQuotaCooldown } from './codex-account-routing.mjs';
import { createReviewerPreflight, reviewerHandoffPending, waitForReviewerHandoff, startReviewerHandoff } from './reviewer-admission-lifecycle.mjs';
import { reviewerCredentialKey, selectClaudeAccountLaneFromSnapshot, readCorporateClaudeQuotaCooldown } from './claude-account-routing.mjs';
import { reviewerTimeoutBudget, REVIEWER_TIMEOUT_REPEATED_REASON } from './reviewer-timeout-budget.mjs';
import { createReviewerQuotaBlockLogger } from './reviewer-quota-block-log.mjs';
import { meteredExecFile } from './metered-gh.mjs';
import {
  pendingExplicitReviewIntent, pendingPrimaryReversalReviewIntent, reconcileExplicitReviewIntents, explicitReviewRefusalBody, primaryReversalReviewContext,
  settleExplicitReviewIntent, consumeExplicitReviewIntent, refuseFailedExplicitReviewDispatch,
  requeueUnstartedExplicitReviewDispatch, priorityReviewIntent, handoffAutomaticReview, isRemediationReviewIntent,
} from './explicit-review-intent.mjs';
import { maybeDeliverOperatorDecisionNotice } from './operator-decision-notice.mjs';
import { readAmaCloserLease } from './ama/closer-lease.mjs';
import { observeClosureWait } from './ama/closure-wait.mjs';
import { handoffWakeLegacy, handoffWakeShadowEvidence, shadowNextActionLater } from './pr-next-action-consumer.mjs';
import { CODE_PR_DOMAIN_ID } from './identity-shapes.mjs';
import { closeEmptyPullRequest } from './empty-pr-close.mjs';
import { BUDGET_EXHAUSTED_CLOSURE_REASON, routeCappedReviewToClosure, routeBudgetExhaustedReviewToClosure, logBudgetClosureOnce, hammerHandoffReviewBypass, resolveMaxRemediationRounds } from './hamclose-review-admission.mjs';
import { recoverOwnerlessReview, recoverOverdueOwnership } from './ownerproof-review-recovery.mjs';
import { isOperatorHeld } from './operator-hold-labels.mjs';
import { HAMMER_REVIEW_CYCLE_PARKED, readHammerReviewPark } from './hammer-review-cycle-cap.mjs';
import { dismissSupersededReviewsForQueuedRereview } from './queued-review-dismissal.mjs';
import { summarizeChecksConclusion } from './checks-summary.mjs';
// HELDHEAD-01: admit withheld-head recovery without interrupting other subjects.
// ARC-18: extracted per-PR processing phase of pollOnce (watcher.mjs).
//
// `processReviewSubject` is the body of the per-PR loop that pollOnce runs for
// every discovered subject: route + fast-merge-skip evaluation, claim CAS,
// reviewer dispatch/spawn, and settle. It is called once per subject entry from
// pollOnce's per-domain/per-repo loop. The behavior is byte-for-byte the former
// inline loop body; the only control-flow change is that the loop's `continue`
// statements became `return` (each invocation processes exactly one subject, so
// `return` ends this subject the way `continue` advanced the loop).
//
// State the phase reads and mutates is threaded through `ctx` (queues, counters,
// per-tick config, the octokit handle, operator surface, and watcher-owned
// helpers/constants). Leaf helpers and prepared statements are imported directly
// from their owning modules — this module never imports watcher.mjs (no cycle).

import { transferGeminiFallbackSession } from './gemini-fallback-session.mjs';
import { transferReviewerFallbackSession } from './reviewer-fallback-session.mjs';
import { readReviewerGeminiPoolAvailability, readReviewerGeminiQuotaCooldown } from './agy-reviewer-identities.mjs';
import { reviewerRuntimeState } from './reviewer-runtime-adapter.mjs';
import { recordNoProgressLaneRun, maybeFireOperatorDecisionRequiredAlert } from './watcher-no-progress-lane.mjs';
import {
  recoverWithheldFinalRoundHead, withheldHeadRecoveryCandidates,
  findFinalRemediationPushJob, isCompletedFinalRemediationJob,
} from './comment-only-final-round.mjs';
import { readFinalRemediationIntegration } from './final-remediation-integration.mjs';
import { readClosureImmutable } from './closure-evaluation-cache.mjs';
import { parkExhaustedReview } from './review-retry-exhaustion.mjs';
import { createLabelControlObservationCache, observeOperatorLabelWakes } from './operator-label-wake.mjs';
import { randomUUID } from 'node:crypto';
import { resolveBuilderProvenanceRoutingAsync } from './builder-provenance-routing.mjs';
import {
  MERGE_AGENT_DISPATCHED_LABEL,
  OPERATOR_APPROVED_LABEL,
  legacyLabelEventFromControlResult,
} from './adapters/operator/github-pr-label-controls/index.mjs';
import {
  FAST_MERGE_CATEGORY_BY_LABEL,
  buildFastMergeAuditEntry,
  evaluateFastMergeDiffShape,
  fastMergeDecisionFromLabels,
  fetchFastMergeAuthorizationFromTimeline,
  fetchFastMergeChangedFiles,
  fetchLivePRHeadSha,
  fetchLivePRLabels,
  writeFastMergeAuditEntry,
  writeFastMergeAuditPayload,
} from './adapters/subject/github-pr/fast-merge.mjs';
import {
  applyEffectiveReviewerRoute,
  describeCrossModelReviewWaiver,
  REVIEWER_ROUTE_BY_MODEL,

  routeExcludesReviewer,
  routeSubject,
} from './adapters/subject/github-pr/routing.mjs';
import { observeHoldRelease, ensureHoldReleaseSchema, holdReleaseRoute, markHoldReleaseRouted } from './operator-hold-release.mjs';
import { clearNoProgressLane } from './watcher-no-progress-lane.mjs';
import { queueFollowUpForRecoveredPostedReview } from './reviewer-pass-reaper.mjs';
import { projectAdversarialGateStatus, resolveSettledReviewVerdict } from './adversarial-gate-status.mjs';
import { labelsContainDuplicateFamilyHold } from './duplicate-family-gate.mjs';
import { amaAuthoritativeReviewerLoginsForModel } from './ama/reviewer-authority.mjs';
import { runDaemonCleanMergeAttempt } from './daemon-clean-merge.mjs';
import { loadDomainConfig } from './domain-config.mjs';
import { resolveMergeAuthorityConfigFromDomain } from './domain-policy.mjs';
import {
  ARGUS_SECURITY_QUEUED_STATUS,
  LEGACY_UNROUTABLE_BOT_STATUS,
  isArgusSecurityRouteEnabled,
  routeSecuritySurfaceToArgus,
} from './argus-security-route.mjs';
import { findArgusJob } from './argus-security-queue.mjs';
import { isUnroutableBotAuthor } from './bot-author.mjs';
import { resolveClaudeLaunchctlUidFromConfig } from './claude-launchctl-uid.mjs';
import { loadConfigCached } from './config-loader.mjs';
import { maybeAutoAdjudicateDependencyBotArgusJob } from './dependency-bot-autoadjudication.mjs';
import { isPipelineEnabled } from './domain-pipeline.mjs';
import {
  markFastMergeAuditError,
  markFastMergeAuditWritten,
} from './fast-merge-audit-recovery.mjs';
import { maybeInlineFinalHammerAfterReview } from './final-to-hammer-handoff.mjs';
import {
  applyReviewerWorkerClassFallbackToRoute,
  resolveReviewerWorkerClassWithFallback,
  reviewWorkerClassFallback,
} from './review-worker-class-fallback.mjs';
import { geminiRemediatedReviewerExclusions } from './gemini-remediated-head.mjs';
import { readPrTenure, tenureReviewRange, queueTenureReview, tenureReviewerAllowed } from './pr-tenure.mjs';
import { packTokensForSubject } from './reviewer-burst-lease.mjs';
import {
  fetchReviewsForHeadForDedup,
  getStalePostedReviewBudgetSuppression,
  isExplicitOperatorReviewRetrigger,
  isExactHeadReviewRecoveryRequested,
  isOrphanHeadReviewRequested,
  resolveFirstPassReviewBudgetSuppression,
} from './first-pass-review-suppression.mjs';
import {
  isFleetSelfRepairTrailerOnlyRereviewReason,
  declineFleetSelfRepairTrailerOnlyRereview,
  resolveFleetSelfRepairTrailerOnlyRereview,
} from './fleet-self-repair-rereview.mjs';
import {
  resolveRoundBudgetForJob,
  summarizePRRemediationLedger,
} from './follow-up-jobs.mjs';
import { hasInProgressCommentOnlyFinalRound } from './comment-only-final-round.mjs';
import {
  RETRIGGER_REMEDIATION_LABEL,
  tryRetriggerRemediationFromLabel,
} from './follow-up-retrigger-label.mjs';
import {
  RETRIGGER_REVIEW_LABEL,
  tryRetriggerReviewFromLabel,
} from './follow-up-retrigger-review-label.mjs';
import { reportRetriggerReviewFailure } from './retrigger-review-failure.mjs';
import { fetchPullRequestHeadAndState } from './github-api.mjs';
import {
  createHeadCloserCommitSuppressionResolver,
  createImmutableCommitCache,
  getHeadCloserCommitSuppressionWithBoundedRetry,
} from './head-closer-commit-suppression.mjs';
import { checkHcpHealthz } from './hcp-health.mjs';
import { handlePostedReviewRow } from './posted-review-row.mjs';
import {
  adoptBouncedReviewerBeforeAdmission,
  DAEMON_BOUNCE_FAILURE_CLASS,
  reconcileDaemonBounceBeforeRetry,
  isDaemonBounceFailure,
} from './daemon-bounce-recovery.mjs';
import { settleDaemonBouncePostedReview } from './daemon-bounce-posted-review.mjs';
import {
  QUOTA_EXHAUSTED_FAILURE_CLASS,
  quotaHoldDecision,
} from './quota-exhaustion.mjs';
import {
  countCompletedReviewerRereviewRounds,
  reviewCycleExhaustedFromRounds,
  countReviewCeilingAttempts,
  countReviewCeilingUnits,
} from './review-ceiling-metrics.mjs';
import {
  addLabelToPRBestEffort,
  clearReviewCycleCapForOverride,
  isAutomaticReviewCycleCapPause,
  isReviewCycleCapFailedRow,
  postReviewCycleCapEscalation,
  shouldClearReviewCycleCapForOverride,
  subjectRefWithLinearTicket,
} from './review-cycle-cap-actions.mjs';
import {
  PAUSED_FOR_REDESIGN_LABEL,
  REVIEWER_CYCLE_CAP_REACHED_LABEL,
  buildReviewCycleCapEscalationComment,
  markReviewCycleEscalated,
  recentReviewCycleVerdicts,
  resolveReviewCycleCapConfig,
  shouldEscalateReviewCycle,
} from './review-cycle-cap.mjs';
import {
  db,
  stmtAssignDiscoveredReviewer,
  stmtCreateFastMergeSkippedReviewRow,
  stmtCreateReviewRow,
  stmtFinalizePendingTerminalFailure,
  stmtGetReviewRow,
  stmtHasCompletedReview,
  stmtHasPostedReview,
  stmtRecordReviewDiscoveryWait,
  stmtObserveReviewDraft,
  stmtMarkAttemptStarted,
  stmtMarkInfraAutoRecoveryAttemptStarted,
  stmtMarkDaemonBounceRecoveryAttemptStarted,
  stmtMarkTokenRefreshRecoveryAttemptStarted,
  stmtMarkArgusSecurityQueued,
  stmtMarkMalformed,
  stmtMarkUnroutableBot,
  stmtRecordArgusClassifiedHead,
  stmtMarkMergedPendingReviewSkipped,
  stmtMarkRereviewCiBlocked,
  stmtMarkRereviewCiBlockedRecheck,
  stmtMarkReviewCycleCapPaused,
  stmtMarkReviewPopulationRetryAttemptStarted,
  stmtMarkReviewerCommandFailedRecoveredPosted,
  stmtMarkUnknownFailureRetryAttemptStarted,
  stmtReviewRowInTerminalFailureState,
  stmtReleaseReviewerClaim,
  stmtReleaseUnsettledPostedReview,
  stmtRestoreReviewedHeadDedupSuppressedReviewPosted,
  stmtRestoreSameHeadSuppressedReviewPosted,
  stmtUpdateReviewLabels,
  stmtUpdateReviewRouting,
} from './review-state-db.mjs';
import {
  conflictingRereviewOwner,
  recordReviewLatencyEvent,
  requestReviewRereview,
  persistPRStateToMirror,
} from './review-state.mjs';
import { selectConflictingRereviewOwner, wakeConflictingRereviewOwner } from './conflicting-rereview.mjs';
import { fetchMergeAgentCandidateSnapshot } from './merge-agent-candidate-snapshot.mjs';
import { isGithubMergeConflict } from './github-mergeability.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from './review-statuses.mjs';
import { inspectRemediationCiRegression } from './remediation-ci-regression.mjs';
import {
  consumeRereviewWakes,
} from './rereview-wake.mjs';
import {
  buildDuplicateReviewSkipAudit,
  headDispatchLeaseKey,
  resolveAlreadyReviewedHeadDedup,
  restorePendingReviewedHeadDedupRow,
} from './reviewed-head-dispatch-gate.mjs';
import {
  markCascadeCapExhaustedAlerted,
  readCascadeState,
  recordCascadeFailure,
  releaseReviewerCredentialProbe,
  shouldBackoffReviewerSpawn,
  shouldPauseReviewerModel,
} from './reviewer-cascade.mjs';
import { reconcileReviewerCommandFailedBeforeRetry } from './reviewer-command-failed-recovery.mjs';
import {
  infraRecoverableFailureClass,
  unknownReviewerCommandFailureClass,
} from './reviewer-failure-classification.mjs';
import { nextReviewerPassAttemptNumber } from './reviewer-pass-tokens.mjs';
import { computeReviewerLeaseExpiryAt, extendReviewerLeaseForPlan } from './reviewer-lease.mjs';
import {
  persistReviewerPgid,
  settleDurableReviewerRunState,
  shouldReconcileReviewerSession,
} from './reviewer-orphan-reconcile.mjs';
import { writeReviewerCleanupFinding } from './reviewer-cleanup-findings.mjs';
import { reconcileReviewerSessions, reviewerBotLogin } from './reviewer-reattach.mjs';
import {
  applyAfhReviewerRouteForAttempt,
  primaryReviewerQuotaCappedForRow,
  resolveGeminiReviewerModeForWatcher,
  reviewPopulationRetryDecision,
  invalidateReviewerRouteCache,
  reviewerExecFailureBlocksSpill,
  selectReviewerRouteForAttempt,
  shouldBypassPrimaryReviewerQuotaHold,
} from './reviewer-route-selection.mjs';
import { invalidationReasonForGrounding } from './context/hot-path-cache.mjs';
import {
  guardRereviewCiBeforeReviewer,
} from './reviewer-ci-admission.mjs';
import { recordTtmRereviewCiAdmission } from './ttm-tracker.mjs';
import {
  createAfhReviewerGroundingCache,
  describeAfhReviewerFallback,
} from './afh-reviewer-fallback.mjs';
import {
  domainPipelineGeminiSeatCount,
  evaluateRoundBudgetForReview,
  parsePipelineStageStates,
  readReviewerQuotaDecision,
  runWatcherGatedReviewPipeline,
  settleReviewerAttempt,
  spawnReviewer,
} from './reviewer-spawn-settle.mjs';
import { maybeDispatchReviewerTimeoutExhaustedMergeAgent } from './reviewer-timeout-exhausted-dispatch.mjs';
import { admitExhaustedHeadVerdict, claimWithExhaustedHeadMergeCustody, exhaustedHeadMergeCustodyDeferral,
  isAutomaticClosureReviewRequested, isExhaustedHeadVerdictRequested, isRepairEpochReviewRequested,
  exhaustedHeadVerdictReason, isSystemExhaustedHeadVerdictRequested } from './exhausted-head-verdict.mjs';
import { reconcileRepairOwner, bindRepairHead, repairReservationOwnsPr } from './repair-epochs.mjs';
import { finalFixAllQueueOwner } from './ama/final-fix-all.mjs';
import { refundReviewHarnessFault } from './review-harness-retry.mjs';
import { isReviewCycleCapRoutedToHammer, maybeRouteReviewCycleCapToHammer } from './review-cycle-cap-hammer.mjs';
import { latestReviewedHeadSha, maybeRouteCiBlockedToHammer } from './ci-blocked-hammer.mjs';
import { hammerHeadOwnership } from './hammer-head-ownership.mjs';
import { restoreHammerOwnedReview } from './closer-head-rereview-decline.mjs';
import { handOffRetriggerWithoutJob } from './retrigger-no-job-handoff.mjs';
import { resolveReviewerTimeoutMs, resolveGeminiReviewerProcessTimeoutMs } from './reviewer-timeout.mjs';
import { resolveReviewerCeilingSeconds, usesStreamedReviewerCeiling } from './reviewer-timeout-model.mjs';
import { loadRoleConfig, resolveReviewPopulationRetryConfig } from './role-config.mjs';
import { shouldSkipReviewerForStaleDrift } from './stale-drift.mjs';
import { getStalePostedReviewAutoRereviewSuppression } from './stale-posted-review-rereview.mjs';
import { carryStalePostedReviewForward } from './review-carry-forward.mjs';
import { requeuePostedReviewWithoutHead } from './posted-review-head-repair.mjs';
import { computeVocabularyFatigueFindingForPR } from './vocabulary-fatigue.mjs';
import { signalMalformedTitleFailure } from './watcher-fail-loud.mjs';
import {
  reserveReviewerMemoryAdmission,
  reviewerDispatchPassKind,
  reviewerDispatchEnqueuedAt,
  reviewerDispatchWaitPriority,
  reviewerSafetyPassKind,
} from './watcher-reviewer-pool.mjs';
import { watcherWakeMatchesSubject } from './watcher-wake.mjs';
import { createLogChangeGate } from './log-change-gate.mjs';

const DEFAULT_REVIEWER_MODEL_FALLBACK_ALERT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_REVIEWER_MODEL_FALLBACK_ALERT_THRESHOLD = 5;
const reviewerModelFallbackAlertState = {
  events: [],
  lastAlertMs: null,
};
// Process-local diagnostics only; retry the read on every enabled poll.
// Evicted PR/head keys may warn again; retain at most 4096 recently used keys.
const tenureRoutingWarnings = createLogChangeGate({ maxEntries: 4096 });
// Reuse local Git commit objects by full SHA across polls. GitHub identity
// and verification are read live.
const closerCommitCache = createImmutableCommitCache();

function resolvePositiveIntegerEnv(env, name, fallback) {
  const parsed = Number(env?.[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function reviewerModelFallbackAlertConfig(env = process.env) {
  return {
    windowMs: resolvePositiveIntegerEnv(
      env,
      'ADVERSARIAL_REVIEWER_MODEL_FALLBACK_ALERT_WINDOW_MS',
      DEFAULT_REVIEWER_MODEL_FALLBACK_ALERT_WINDOW_MS,
    ),
    threshold: resolvePositiveIntegerEnv(
      env,
      'ADVERSARIAL_REVIEWER_MODEL_FALLBACK_ALERT_THRESHOLD',
      DEFAULT_REVIEWER_MODEL_FALLBACK_ALERT_THRESHOLD,
    ),
  };
}

export function recordReviewerModelFallbackForAlert({
  repoPath,
  prNumber,
  fallback,
  nowMs = Date.now(),
  state = reviewerModelFallbackAlertState,
  config = reviewerModelFallbackAlertConfig(),
  log = console,
} = {}) {
  const parsedPrNumber = Number(prNumber);
  if (!fallback || !repoPath || !Number.isInteger(parsedPrNumber) || parsedPrNumber <= 0) {
    return { alerted: false, distinctSubjects: 0 };
  }
  const windowMs = Number(config.windowMs);
  const threshold = Number(config.threshold);
  if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isInteger(threshold) || threshold <= 0) {
    return { alerted: false, distinctSubjects: 0 };
  }
  const cutoffMs = nowMs - windowMs;
  const events = Array.isArray(state.events) ? state.events : [];
  state.events = events.filter((event) => Number(event.atMs) >= cutoffMs);
  state.events.push({
    atMs: nowMs,
    subject: `${repoPath}#${parsedPrNumber}`,
    fromReviewerModel: fallback.fromReviewerModel || null,
    toReviewerModel: fallback.toReviewerModel || null,
    failureClass: fallback.failureClass || null,
  });

  const distinctSubjects = new Set(state.events.map((event) => event.subject)).size;
  const windowSeconds = Math.round(windowMs / 1000);
  const lastAlertMs = typeof state.lastAlertMs === 'number' ? state.lastAlertMs : NaN;
  if (
    distinctSubjects < threshold
    || (Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < windowMs)
  ) {
    return { alerted: false, distinctSubjects };
  }
  state.lastAlertMs = nowMs;
  const classes = [...new Set(state.events.map((event) => event.failureClass).filter(Boolean))].join(',') || 'unknown';
  const routes = [...new Set(state.events.map((event) => `${event.fromReviewerModel || '?'}->${event.toReviewerModel || '?'}`))]
    .join(',');
  log.warn?.(
    `[watcher] reviewer-lane-fallback-rate-high distinctSubjects=${distinctSubjects} ` +
      `threshold=${threshold} windowSeconds=${windowSeconds} classes=${classes} routes=${routes}`
  );
  return { alerted: true, distinctSubjects };
}

export async function reconcileEligibleReviewingClaimInline({
  reviewDb = db,
  octokit,
  rootDir,
  repoPath,
  prNumber,
  row,
  now = new Date(),
  log = console,
  leaseRecoveryMaxAttempts,
  onTerminalDeadSession,
  onCleanupFinding,
} = {}) {
  const parsedPrNumber = Number(prNumber);
  if (!repoPath || !Number.isInteger(parsedPrNumber) || parsedPrNumber <= 0) {
    return { attempted: false, reconciled: 0, skipped: 0, row };
  }
  if (row?.review_status !== 'reviewing') {
    return { attempted: false, reconciled: 0, skipped: 0, row };
  }
  const shouldReconcile = shouldReconcileReviewerSession(row, now, { rootDir });
  if (!shouldReconcile) {
    return { attempted: false, reconciled: 0, skipped: 0, row };
  }

  const result = await reconcileReviewerSessions({
    db: reviewDb,
    octokit,
    rootDir,
    now,
    log,
    maxRows: 1,
    leaseRecoveryMaxAttempts,
    shouldReconcileRow: (candidate, reconcileNow) =>
      String(candidate?.repo || '') === String(repoPath) &&
      Number(candidate?.pr_number) === parsedPrNumber &&
      shouldReconcileReviewerSession(candidate, reconcileNow, { rootDir }),
    onTerminalDeadSession: onTerminalDeadSession || ((event) => settleDurableReviewerRunState({
      rootDir,
      sessionUuid: event?.row?.reviewer_session_uuid,
      state: event?.state,
      settledAt: event?.settledAt,
      reason: event?.reason,
      log,
    })),
    onCleanupFinding: onCleanupFinding || ((finding) => writeReviewerCleanupFinding(rootDir, finding, { log })),
  });
  const refreshed = reviewDb.prepare(
    'SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?'
  ).get(repoPath, parsedPrNumber);
  if (result.reconciled > 0) {
    log.warn?.(
      `[watcher] inline stale reviewer claim reconcile for ${repoPath}#${parsedPrNumber}: ` +
      `reviewing -> ${refreshed?.review_status || 'missing'} before spawn suppression`
    );
  }
  return {
    attempted: true,
    reconciled: result.reconciled || 0,
    skipped: result.skipped || 0,
    row: refreshed || row,
  };
}

// MAL-01: a PR that carries no worker prefix is not necessarily MALFORMED.
//
// `routeSubject` returns no route when the title has no creation-time worker
// prefix, and every such PR was then recorded `review_status='malformed'` with
// the message "Malformed PR title: <title>". For a fleet worker that skipped
// `hq pr open`, that is accurate and actionable: fix the title.
//
// For a bot it is a category error. Dependabot owns its own titles
// (`chore(deps): bump X from A to B`) and can never carry a worker prefix, so
// the finding is unfixable by construction, and retitling would break
// Dependabot's own update flow.
//
// Measured 2026-08-24: of 51 malformed rows in reviews.db, 33 (65%) were
// `chore(deps...` bot PRs. Every Dependabot PR is silently excluded from review
// AND generates a permanent `review:malformed_pr_title` ticket that no operator
// action can clear.
//
// This records them under a distinct status so they stop asserting a defect that
// does not exist. It deliberately did NOT decide what SHOULD review a dependency
// PR — that is ASR-04, below.
// The predicate itself moved to the pure leaf `bot-author.mjs` (ASR-02) so the
// security-surface classifier can share this exact login set without importing
// this module, which opens `reviews.db` at module scope. Re-exported here
// because the semantics remain part of this module's malformed-vs-bot decision
// and callers/tests already import it from here.
export { isUnroutableBotAuthor };

/**
 * ASR-04 — record that Argus owns this PR.
 *
 * Shared by the two writers (first classification in the unroutable branch, and
 * recovery of a legacy row in the dispatch loop) so the row shape cannot drift
 * between them.
 */
export function markArgusSecurityQueuedRow({
  repoPath,
  prNumber,
  reasonSummary = '',
  at = new Date().toISOString(),
  statement = stmtMarkArgusSecurityQueued,
} = {}) {
  statement.run(
    `Routed to the Argus security queue (${reasonSummary || 'no trigger'}).`,
    at,
    repoPath,
    prNumber
  );
  return ARGUS_SECURITY_QUEUED_STATUS;
}

export async function enforceHcpPreSpawnReadiness({
  repoPath,
  prNumber,
  rootDir,
  statements,
  attemptAt,
  maxRemediationRounds,
  getHcpHealthzForTick = checkHcpHealthz,
  settleReviewerAttemptImpl = settleReviewerAttempt,
  logger = console,
} = {}) {
  const hcpHealthz = await getHcpHealthzForTick();
  if (hcpHealthz.ready) return { proceed: true, hcpHealthz };
  logger.log?.(
    `[watcher] Skipping reviewer spawn for ${repoPath}#${prNumber}: ` +
    `HCP healthz not ready (${hcpHealthz.reason}). ` +
    `Deferring via transient-failure backoff; no attempt budget consumed.`
  );
  settleReviewerAttemptImpl({
    rootDir,
    repoPath,
    prNumber,
    statements,
    result: {
      ok: false,
      failureClass: hcpHealthz.failureClass || 'hcp-unavailable',
      error: hcpHealthz.failureMessage
        || `HCP healthz reported ${hcpHealthz.reason}.`,
    },
    failureAt: attemptAt,
    maxRemediationRounds,
  });
  return { proceed: false, hcpHealthz };
}

// ASR-04 — the disposition for a PR whose title carries no worker prefix.
//
// Renamed from `markMalformedTitleTerminalState`, because it no longer always
// writes terminal state and a name that says it does would hide the exact
// property this ticket exists to establish: a bot PR is now ROUTED, and routed
// rows stay live.
//
// Three outcomes, and the boundary between them is the whole ticket:
//
//   malformed              A HUMAN PR with a bad title prefix. Unchanged, and
//                          deliberately so — that finding is accurate and
//                          actionable ("fix your title"), and blurring it into
//                          the bot branch would destroy the distinction the bot
//                          branch was created to make.
//   argus-security-queued  A bot PR whose security review is ON THE QUEUE. Not
//                          terminal.
//   deferred               A bot PR the enqueue could not confirm this tick (no
//                          head yet, or the queue write failed). Writes NOTHING.
//                          Writing terminal here is the bug: the row keeps its
//                          non-terminal status and the next tick retries. A PR
//                          the route could not process is a PR the route has not
//                          finished with, not a PR it has refused.
//
// The `unroutableBot && !argusRouteEnabled` case is the kill switch, and it is
// the ONLY remaining writer of the terminal bot status. It logs every time.
export function markUnroutableTitleDisposition({
  prTitle,
  failureAt,
  repoPath,
  prNumber,
  unroutableBot = false,
  argusRouteEnabled = true,
  argusSecurityQueued = false,
  argusReasonSummary = '',
  markMalformedStatement = stmtMarkMalformed,
  markUnroutableBotStatement = stmtMarkUnroutableBot,
  markArgusSecurityQueuedStatement = stmtMarkArgusSecurityQueued,
  logger = console,
} = {}) {
  if (unroutableBot) {
    if (argusSecurityQueued) {
      return markArgusSecurityQueuedRow({
        repoPath,
        prNumber,
        reasonSummary: argusReasonSummary,
        at: failureAt,
        statement: markArgusSecurityQueuedStatement,
      });
    }
    if (!argusRouteEnabled) {
      logger.warn?.(
        `[watcher] ARGUS_ROUTE_DISABLED ${repoPath}#${prNumber}: ` +
          'ADVERSARIAL_ARGUS_SECURITY_ROUTE is off, so this bot-authored PR is going ' +
          'terminal `unroutable-bot-author` and no security review will be queued for it'
      );
      markUnroutableBotStatement.run(
        `Unroutable bot-authored PR (no worker prefix is possible): ${prTitle}`,
        failureAt,
        failureAt,
        repoPath,
        prNumber
      );
      return LEGACY_UNROUTABLE_BOT_STATUS;
    }
    return 'deferred';
  }
  markMalformedStatement.run(
    `Malformed PR title: ${prTitle}`,
    failureAt,
    failureAt,
    repoPath,
    prNumber
  );
  return 'malformed';
}


// AFH-04 — alternate schedulers retain the bounded TTL cache below. The watcher
// injects getAfhReviewerGroundingForTick with a snapshot pinned for its whole
// poll (STARTADMIT-01), shared with worker-class fallback and posted handlers.
// Constructing this fallback cache is pure; no I/O until its first call.
// Disable the AFH hop with ADVERSARIAL_AFH_REVIEWER_FALLBACK=0.
function emitReviewCacheLatencyEvent(event, { reviewDb = db, logger = console } = {}) {
  if (!event?.event) return;
  try {
    const eventAt = event.at || new Date().toISOString();
    const minuteBucket = String(eventAt).slice(0, 16);
    const cache = event.cache || 'unknown';
    recordReviewLatencyEvent(reviewDb, {
      repo: event.repo || null,
      prNumber: event.prNumber ?? null,
      eventType: event.event,
      at: eventAt,
      source: 'watcher-cache',
      sourceRef: cache,
      idempotencyKey: `watcher-cache:${cache}:${event.event}:${minuteBucket}`,
      reason: event.reason || null,
      payload: event,
    });
  } catch (err) {
    logger?.warn?.(`[watcher] cache-event-write-failed ${event.event}: ${err?.message || err}`);
  }
}

const defaultAfhReviewerGroundingForTick = createAfhReviewerGroundingCache({
  emitCacheEvent: (event) => emitReviewCacheLatencyEvent(event),
});
const previousAfhGroundingByProbeKey = repositoryObservationCache(new Map());
const logReviewerQuotaBlock = createReviewerQuotaBlockLogger();

// A terminal reviewer failure does NOT always land as review_status='failed'.
//
// When reviewer lease recovery is enabled, settleReviewerFailure writes
// stmtReleaseReviewLease instead of stmtMarkFailed, and the two differ in
// exactly the field every retry cap below keys on:
//
//   stmtMarkFailed          SET review_status = 'failed' , review_attempts += 1
//   stmtReleaseReviewLease  SET review_status = 'pending', review_attempts += 1
//
// Both set failed_at and failure_message; only the status differs. So with lease
// recovery on, review_attempts kept incrementing while NO gate ever read it,
// because each gate required review_status === 'failed'. The attempt counter
// became decorative and the reviewer respawned forever on an input that could
// never succeed.
//
// agent-os#5486: 138 consecutive spawns, all on the same head dbc9e5b3b1bf, all
// failure-class=unknown, zero verdicts ever posted, and zero "retry cap
// exhausted" lines despite a cap of 3.
//
// The head check is what keeps this narrow: a lease-released row whose head has
// MOVED is a legitimate fresh review and must not inherit the old attempt count.
// Only a released row still pointing at the same head it already failed on is a
// crash loop.
export function reviewRowInTerminalFailureState(row, currentHeadSha) {
  if (!row) return false;
  // Retain the classifier's attempt/head evidence guards. CASes retain their
  // existing snapshot guards, including legacy incomplete bounce evidence.
  if (row.review_status === 'pending' && (
    (!(Number(row.review_attempts || 0) > 0) && !isDaemonBounceFailure(row)) ||
    !row.reviewer_head_sha || !currentHeadSha
  )) return false;
  // Explicit failures retain the existing missing-head compatibility guard.
  if (row.review_status === 'failed' && row.reviewer_head_sha && currentHeadSha &&
      String(row.reviewer_head_sha) !== String(currentHeadSha)) return false;
  return Boolean(stmtReviewRowInTerminalFailureState.get(
    row.review_status ?? null,
    row.failed_at || null,
    row.reviewer_head_sha ? String(row.reviewer_head_sha) : null,
    currentHeadSha ? String(currentHeadSha) : null,
  ).terminal_failure);
}

export function finalizePendingTerminalFailureState(row, {
  markTerminalPendingFailure = stmtFinalizePendingTerminalFailure,
} = {}) {
  if (!row || row.review_status !== 'pending') return 0;
  if (!row.repo || row.pr_number === undefined || row.pr_number === null) return 0;
  if (!row.failed_at || !row.reviewer_head_sha) return 0;
  return markTerminalPendingFailure.run(
    row.repo,
    row.pr_number,
    row.failed_at,
    row.failure_message ?? null,
    row.reviewer_head_sha,
  ).changes;
}

const REVIEWER_WORKER_CLASS_BY_MODEL = Object.freeze({
  claude: 'claude-code',
  'claude-code': 'claude-code',
  codex: 'codex',
  gemini: 'gemini',
});

function reviewerWorkerClassForRoute(route) {
  const explicit = String(route?.reviewerWorkerClass || route?.workerClass || '').trim().toLowerCase();
  if (explicit) return explicit;
  const reviewerModel = String(route?.reviewerModel || '').trim().toLowerCase();
  return REVIEWER_WORKER_CLASS_BY_MODEL[reviewerModel] || reviewerModel;
}

export async function resolveClaudeRuntimeProbeUidForWatcher({
  loadConfigImpl = loadConfigCached,
  execFileImpl = undefined,
  env = process.env,
  logger = console,
} = {}) {
  return resolveClaudeLaunchctlUidFromConfig({ loadConfigImpl, execFileImpl, env, logger });
}

export async function discoverReviewSubjects(subjectAdapter, repoPath, watcherHeartbeat) {
  try {
    const subjectRefs = await subjectAdapter.discoverSubjects();
    watcherHeartbeat?.markPollProgress?.();
    return subjectRefs;
  } catch (err) {
    if (['REPOSITORY_STATE_BUSY', 'REPOSITORY_IDENTITY_CONFLICT'].includes(err.code)) throw err;
    console.error(`[watcher] Failed to fetch PRs for ${repoPath}:`, err.message);
    return null;
  }
}

export const explicitNoticePass = new AsyncLocalStorage();

function reconcileReviewNotices(octokit, { repo: repoPath, prNumber, ...options }) {
  const attempted = explicitNoticePass.getStore();
  return reconcileExplicitReviewIntents(db, {
    repo: repoPath, prNumber, ...options,
    notify(intent) {
      const pending = intent.state === 'pending', key = `${repoPath}#${prNumber}`;
      if (pending && attempted?.has(key)) return false;
      if (pending) attempted?.add(key);
      return postReviewCycleCapEscalation(octokit, {
        repoPath, prNumber, body: explicitReviewRefusalBody(intent),
        ...(pending && { commentId: intent.notice_comment_id,
          previousBody: explicitReviewRefusalBody({ ...intent, wait_json: intent.notified_wait_json }) }),
      });
    },
  });
}

export async function processReviewSubject(entry, ctx) {
  const { subject, prNumber } = entry;
  if (subject.externalAuthorBlock || subject.externalContribution) return;
  const { repoPath, operatorSurface } = ctx;
  let wait = ['discovery-interrupted', 'watcher'];
  try {
    wait = await runReviewSubjectPhases(entry, ctx);
  } finally {
    if (!subject.terminal && Array.isArray(wait)) {
      try {
        const ref = subject.ref ?? entry.subjectRef;
        const domainId = ctx.domainId || entry.domainId || ref?.domainId || subject.domainId
          || ctx.WATCHER_PRIMARY_DOMAIN_ID || CODE_PR_DOMAIN_ID;
        const [reason, owner, repair] = wait;
        const draft = reason === 'draft' || (subject.isDraft ?? subject.draft) === true;
        // A live probe can find a draft after discovery reported it ready.
        if (reason === 'draft' && (subject.isDraft ?? subject.draft) !== true) {
          stmtObserveReviewDraft.run({ repo: repoPath, prNumber, domainId, draft: 1,
            primaryDomainId: ctx.WATCHER_PRIMARY_DOMAIN_ID || CODE_PR_DOMAIN_ID });
        }
        const recorded = stmtRecordReviewDiscoveryWait.run({
          repo: repoPath, prNumber, domainId, subjectId: ref?.subjectExternalId ?? null,
          head: ref?.revisionRef || subject.headSha || null, now: new Date().toISOString(),
          ticket: operatorSurface.extractLinearTicketId(subject.title || ''),
          labels: JSON.stringify(Array.isArray(subject.labels) ? subject.labels : []),
          draft: Number(draft),
          reason: `[${reason}] owner=${owner}`,
        });
        if (recorded.changes === 1) {
          console.log(`[watcher] review discovery wait for ${repoPath}#${prNumber}: ${reason} owner=${owner}`);
        }
        await reconcileReviewNotices(ctx.octokit, { repo: repoPath, prNumber,
          waitHeadSha: subject.headSha, wait: { reason, ...repair } });
      } catch (error) {
        console.warn(`[watcher] review discovery wait could not be recorded for ${repoPath}#${prNumber}: ${error?.message || error}`);
      }
    }
  }
}

async function runReviewSubjectPhases(entry, ctx) {
  let { subject } = entry;
  const { prNumber } = entry;
  const {
    octokit,
    operatorSurface,
    readCurrentSubject,
    healthProbe,
    healthTick,
    afterClaim,
    watcherDrain,
    reviewerPoolConfig,
    reviewerMemoryPressureConfig,
    reviewerDispatchCandidates,
    firstPassSpilloverController = null,
    reviewerBurstController = null,
    postedReviewHandlers,
    mergeAgentCandidateBranchProtectionCache = null,
    reviewerFleetQuotaStatusCache,
    reviewerMemoryReservationState,
    reviewerMemoryAdmissionSampleForTick,
    getRoutingTierReadinessForTick,
    getHcpHealthzForTick = checkHcpHealthz,
    getAfhReviewerGroundingForTick,
    reviewerCommandFailedReviewProbe,
    domainId,
    domainReviewerRuntimeAdapter,
    domainAdapterSet,
    owner,
    repo,
    repoPath,
    activeMergeAgentPRs,
    currentRepoPRs,
    ROOT,
    watcherGeneration,
    execFileAsync,
    WATCHER_PRIMARY_DOMAIN_ID,
    reviewerHeadDispatchLease,
    INFRA_AUTO_RECOVER_CAP,
    REVIEW_UNKNOWN_FAILURE_MAX_RETRIES,
    QUOTA_EXHAUSTED_BACKOFF_MS,
    withApiTelemetry,
    handlePollError,
    markWatcherReviewHeartbeat,
    markWatcherSpawnDecision = () => {},
    deliverAlertFn,
    adversarialGateProvider = null,
    resolveHardReviewCeiling,
    resolveHardReviewAttemptCeiling,
    reconcilePendingDraftsBeforeSpawn,
    resolvePendingDraftRespawnAgeSeconds,
    isFastMergeSkipEnabled,
    normalizeReviewPopulationRetryConfig,
    shouldDeferReviewForActiveFollowUp,
    enqueueReviewerDispatchCandidate = candidate => reviewerDispatchCandidates.push(candidate),
    readWatcherDrainState = () => watcherDrain,
    wakePayload = null,
    retainedWatcherWakes = null,
    admissionSettlementSplitEnabled = false,
    consumeRereviewWakesImpl = consumeRereviewWakes,
    runDaemonCleanMergeAttemptImpl = runDaemonCleanMergeAttempt,
    findArgusJobImpl = findArgusJob,
    maybeAutoAdjudicateDependencyBotArgusJobImpl = maybeAutoAdjudicateDependencyBotArgusJob,
  } = ctx;
      const wakeIdentity = { repoPath, prNumber, headSha: subject.headSha };
      retainedWatcherWakes?.observe({ ...wakeIdentity, terminal: subject.terminal });
      const retainWakeForCapacity = () => {
        if (retainedWatcherWakes?.matches(wakeIdentity) || watcherWakeMatchesSubject(wakePayload, wakeIdentity)) {
          return retainedWatcherWakes?.retain(wakeIdentity) === true;
        }
        return false;
      };
      const prTitle = subject.title || '';
      const effectiveDomainId = domainId || entry.domainId || subject.domainId || WATCHER_PRIMARY_DOMAIN_ID || 'code-pr';
      const linearTicketId = operatorSurface.extractLinearTicketId(prTitle);
      const staleDriftSkip = shouldSkipReviewerForStaleDrift({
        number: prNumber,
        labels: subject.labels,
      });
      const prLabelNames = (Array.isArray(subject.labels) ? subject.labels : [])
        .map((l) => (typeof l === 'string' ? l : l?.name || ''))
        .filter(Boolean);
      if (subject.headSha) {
        currentRepoPRs.push({
          repo: repoPath,
          prNumber,
          headSha: subject.headSha,
          labels: subject.labels,
        });
      }
      if (prLabelNames.includes(MERGE_AGENT_DISPATCHED_LABEL)) {
        activeMergeAgentPRs.push({ repo: repoPath, prNumber, headSha: subject.headSha || null });
      }
      // The discovery census also caches misses for the ordering passes.
      let existing = Object.hasOwn(entry, 'current') ? entry.current : stmtGetReviewRow.get(repoPath, prNumber);
      // ARC-03 review finding: review rows are keyed (repo, pr) but carry a
      // domain identity. Only the owning domain may process a row — without
      // this guard, a second github-pr domain would drive another domain's
      // record through its own handlers (gate/identity corruption, duplicate
      // downstream actions). A non-owning domain skips the PR this tick.
      if (
        existing &&
        String(existing.domain_id || WATCHER_PRIMARY_DOMAIN_ID) !== String(domainId)
      ) {
        return;
      }
      // Refresh draft evidence before any discovery deferral can return.
      const draft = subject.isDraft ?? subject.draft;
      if (typeof draft === 'boolean') {
        stmtObserveReviewDraft.run({ repo: repoPath, prNumber, domainId: effectiveDomainId, draft: Number(draft),
          primaryDomainId: WATCHER_PRIMARY_DOMAIN_ID || CODE_PR_DOMAIN_ID });
      }
      const observeLabelControl = createLabelControlObservationCache(operatorSurface);
      // Consume attributable label requests through the review-row CAS.
      const consumeReviewRetrigger = async () => {
        const reportFailure = failure => reportRetriggerReviewFailure({
          rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha || 'unknown-head',
          deliverAlert: deliverAlertFn, ...failure,
        });
        let result;
        try {
          const labelControl = await observeLabelControl(
            subject.ref,
            subject.ref.revisionRef,
            RETRIGGER_REVIEW_LABEL
          );
          const labelEvent = legacyLabelEventFromControlResult(
            labelControl,
            RETRIGGER_REVIEW_LABEL
          );
          const actor = labelEvent?.actor?.toLowerCase();
          const operatorLabelAppliedAt = actor && !actor.endsWith('[bot]') && !actor.includes('/')
            && loadConfigCached().getMergeAuthorityConfig().operatorLogins.some(login => login.toLowerCase() === actor)
            ? labelEvent.createdAt : null;
          result = await tryRetriggerReviewFromLabel({
            rootDir: ROOT,
            repo: repoPath,
            prNumber,
            labelActor: labelEvent?.actor || 'unknown',
            labelEvent,
            operatorLabelAppliedAt,
            inFlightRevisionRef: existing?.review_status === 'reviewing' ? existing.revision_ref : null,
            labelControlReason: labelControl?.reason,
            revisionRef: subject.ref.revisionRef,
            execFileImpl: execFileAsync,
          });
        } catch (err) {
          await reportFailure({ error: err });
          return;
        }
        if (await reportFailure({ result })) return;
        console.log(
          `[watcher] retrigger-review label on ${repoPath}#${prNumber}: ${result.outcome}` +
            (result.detail ? ` (${result.detail})` : '')
        );
      };
      const readReviewPark = () => readHammerReviewPark({ db, repo: repoPath, prNumber });
      let hammerReviewPark = !subject.terminal && readReviewPark();
      if (hammerReviewPark) {
        if (prLabelNames.includes(RETRIGGER_REVIEW_LABEL)) {
          await consumeReviewRetrigger();
          hammerReviewPark = readReviewPark();
          // The next poll processes the newly queued row with a fresh snapshot.
          if (!hammerReviewPark) return;
        }
        await observeClosureWait({ rootDir: ROOT, repo: repoPath, prNumber,
          headSha: hammerReviewPark.head_sha, waitClass: HAMMER_REVIEW_CYCLE_PARKED,
          immediate: true, reason: hammerReviewPark.reason,
          onAlertFailure: error => console.warn(`[watcher] hammer review cycle page failed: ${error.message}`) });
        if (readReviewPark()) return [HAMMER_REVIEW_CYCLE_PARKED, 'operator'];
        return;
      }
      if (!subject.terminal && isDaemonBounceFailure(existing)) {
        const latest = stmtGetReviewRow.get(repoPath, prNumber);
        if (latest?.review_status === 'reviewing' && isDaemonBounceFailure(latest)) {
          return ['reviewer-in-flight', 'watcher-recovery'];
        }
        const custody = await adoptBouncedReviewerBeforeAdmission({
          db, rootDir: ROOT, row: latest, headSha: subject.headSha,
        });
        if (custody.handled) {
          console.log(`[watcher] reviewer bounce custody repo=${repoPath} pr=${prNumber} reason=${custody.reason}`);
          return [custody.reason, 'watcher-recovery'];
        }
      }
      const observeReviewLane = decision => observeTtmReviewLane(db, {
        repo: repoPath, prNumber, headSha: subject.headSha, ...decision,
      });
      const reconcileExplicitRequests = (headSha = null, terminal = false) => reconcileReviewNotices(octokit, {
        repo: repoPath, prNumber, headSha, terminal,
      });
      const observeExplicitWait = async reason => {
        try {
          await reconcileReviewNotices(octokit, { repo: repoPath, prNumber,
            waitHeadSha: subject.headSha, wait: { reason } });
        } catch (error) {
          console.warn(`[watcher] explicit wait observation failed for ${repoPath}#${prNumber}: ${error.message}`);
        }
      };
      const reviewIntentIdentity = { repo: repoPath, prNumber, headSha: subject.headSha };
      const pendingReviewIntent = () => pendingExplicitReviewIntent(db, reviewIntentIdentity);
      const explicitIntentForHead = () => priorityReviewIntent(pendingReviewIntent());
      // Settle head movement against a live read because discovery can predate the request.
      await reconcileExplicitRequests(null, Boolean(subject.terminal));
      if (effectiveDomainId === CODE_PR_DOMAIN_ID) {
        await dismissSupersededReviewsForQueuedRereview(db, {
          repo: repoPath, prNumber, headSha: subject.headSha,
          terminal: Boolean(subject.terminal), execFileImpl: execFileAsync,
          onLiveHead: fresh => reconcileExplicitRequests(
            fresh.headRefOid, fresh.state !== 'open' || Boolean(fresh.mergedAt)),
        });
      }
      if (!subject.terminal) observeReviewLane({});
      if (draft === true) return ['draft', 'pr-author'];
      if (!subject.terminal) {
        try {
          const loaded = loadConfigCached();
          const authority = resolveMergeAuthorityConfigFromDomain(loadDomainConfig(ROOT, effectiveDomainId),
            loaded.getMergeAuthorityConfig(), { fallbackSources: loaded.sources || {} });
          const recovered = await recoverOverdueOwnership({
            rootDir: ROOT, repo: repoPath, prNumber, subject,
            reviewStateRow: existing?.reviewer === '' ? null : existing,
            domainId: effectiveDomainId, enabled: authority?.enabled,
            allowCloserReconciliation: !readWatcherDrainState().active && !pendingReviewIntent(),
            execFileImpl: execFileAsync, logger: console,
          });
          // Pending review recovery and exhausted routes own this pass too;
          // admission must not reuse the row captured before recovery acted.
          if (recovered?.outcome === 'ama-dispatched') return ['ama-dispatched', 'ama-closer'];
          if (recovered?.outcome != null) {
            // Recovery's live read may disagree with the discovery snapshot.
            if (effectiveDomainId === CODE_PR_DOMAIN_ID && recovered.observedHeadSha && !recovered.repairOwned) {
              try {
                await reconcileRepairOwner({ rootDir: ROOT, repo: repoPath, prNumber,
                  headSha: recovered.observedHeadSha, includeReviewedHead: true, execFileImpl: execFileAsync });
              } catch (error) {
                console.error(`[watcher] repair observation deferred for ${repoPath}#${prNumber}: ${error.message}`);
              }
            }
            return ['ownership-recovery', 'watcher-recovery'];
          }
        } catch (error) {
          console.warn(`[watcher] OWNERDEADLINE-01 deadline recovery deferred for ${repoPath} PR ${prNumber}: ${error.message}`);
        }
      }
      // Waiting observation precedes even an in-process handoff deferral.
      if (reviewerHandoffPending(repoPath, prNumber)) return ['reviewer-handoff-pending', 'watcher'];
      if (effectiveDomainId === CODE_PR_DOMAIN_ID && !subject.terminal) {
        const docsWait = await maybeRunDocsFastPath({ subject, reviewRow: existing, rootDir: ROOT,
          repoPath, prNumber, execFileImpl: execFileAsync,
          loadCfg: () => {
            const loaded = loadConfigCached();
            return resolveMergeAuthorityConfigFromDomain(loadDomainConfig(ROOT, effectiveDomainId),
              loaded.getMergeAuthorityConfig(), { fallbackSources: loaded.sources || {} });
          }, readReviewRow: () => stmtGetReviewRow.get(repoPath, prNumber) });
        if (docsWait) return docsWait === 'terminal' ? docsWait : [docsWait, 'watcher-docs-fast-path'];
      }
      // Run before admission refusals so unavailable capacity, credentials,
      // CI, routing, or a retained claim cannot strand the transfer silently.
      const handoffLease = subject.headSha && readAmaCloserLease(ROOT, {
        repo: repoPath, prNumber, headSha: subject.headSha,
      });
      const handoffAwaitingReview = !subject.terminal && handoffLease?.status === 'handed-to-review'
        && !(existing?.reviewer_head_sha === subject.headSha && ['posted'].includes(existing?.review_status));
      if (handoffAwaitingReview) {
        try {
          await observeClosureWait({ rootDir: ROOT, repo: repoPath, prNumber,
            headSha: subject.headSha, reason: `handed-to-review:${subject.headSha}` });
        } catch (error) {
          console.warn(`[watcher] handoff wait observation failed: ${error?.message || error}`);
        }
        // NXA-02 observational shadow of the handoff wake; no effect.
        void shadowNextActionLater({ source: 'watcher-handoff-wake', legacy: () => handoffWakeLegacy(subject.headSha),
          repo: repoPath, prNumber, rootDir: ROOT, evidence: () => handoffWakeShadowEvidence({
            subjectKey: `${repoPath}#${prNumber}`, headSha: subject.headSha, isDraft: draft, lease: handoffLease,
            reviewRow: existing, observedAt: new Date().toISOString() }) });
      }
      try {
        const loaded = loadConfigCached();
        const authority = resolveMergeAuthorityConfigFromDomain(
          loadDomainConfig(ROOT, effectiveDomainId), loaded.getMergeAuthorityConfig(),
          { fallbackSources: loaded.sources || {} });
        const ownershipRecovery = await recoverOwnerlessReview({ rootDir: ROOT, repo: repoPath, prNumber,
          reviewStateRow: existing?.reviewer === '' ? null : existing,
          domainId: effectiveDomainId, enabled: authority?.enabled,
          execFileImpl: execFileAsync, logger: console });
        if (ownershipRecovery?.outcome === 'ama-dispatched') return ['ama-dispatched', 'ama-closer'];
        existing = stmtGetReviewRow.get(repoPath, prNumber) || existing;
      } catch (error) {
        console.warn(`[watcher] OWNERPROOF-01 review ownership probe deferred for ${repoPath} PR ${prNumber}: ${error.message}`);
      }
      const exhaustedHoldEvent = 'exhausted_head_verdict_suppressed';
      const exhaustedHoldKey = `operator-hold:${repoPath}#${prNumber}@${subject.headSha?.toLowerCase()}`;
      const exhaustedHoldReason = 'exhausted-head-operator-hold';
      const hasExhaustedHoldEvent = () => db.prepare(`SELECT 1 FROM review_latency_events
        WHERE event_type = ? AND idempotency_key = ?`).get(exhaustedHoldEvent, exhaustedHoldKey);
      const recordExhaustedHold = () => {
        if (hasExhaustedHoldEvent()) return;
        recordReviewLatencyEvent(db, {
          repo: repoPath, prNumber, revisionRef: subject.headSha, eventType: exhaustedHoldEvent,
          source: 'watcher', reason: exhaustedHoldReason, idempotencyKey: exhaustedHoldKey,
        });
      };
      const exhaustedRoundBudget = (ledger, effectiveRoundBudget) => reviewCycleExhaustedFromRounds({
        effectiveRoundBudget,
        completedRemediationRounds: ledger.completedRoundsForPR,
        completedRereviewRounds: countCompletedReviewerRereviewRounds({ db, rootDir: ROOT, repoPath, prNumber }),
      });
      const cycleCappedForVerdict = () => isReviewCycleCapRoutedToHammer({
        db, repoPath, prNumber, reviewRow: existing, labelNames: prLabelNames,
      });
      const unclaimedVerdict = row => row?.rereview_requested_at && !['posted', 'reviewing'].includes(row.review_status);
      const automaticExhaustedHead = row => unclaimedVerdict(row)
        && isSystemExhaustedHeadVerdictRequested(row, subject.headSha) && !explicitIntentForHead();
      let holdReleaseId = null;
      let holdObservationFailed = false;
      const observeRelease = args => {
        try { return observeHoldRelease(args); }
        catch (err) { holdObservationFailed = true; throw err; }
      };
      // Compare before any early return or label refresh. Retain unrouted
      // release intent across read errors; the ordinary handlers own execution.
      // Routing is best-effort and must never suppress those handlers on error.
      try {
        const release = !subject.terminal && observeRelease({
          db, repo: repoPath, prNumber, headSha: subject.headSha, liveLabels: subject.labelsKnown === false ? undefined : subject.labels,
        });
        if (!release && existing && ['pending', 'pending-upstream', 'failed'].includes(existing.review_status)) {
          ensureHoldReleaseSchema(db);
          holdReleaseId = db.prepare(`SELECT id FROM operator_hold_releases WHERE repo = ? AND pr_number = ?
            AND head_sha = ? AND cancelled_at IS NULL
            AND (routed_at IS NULL OR routed_at > COALESCE(?, '')) ORDER BY id DESC LIMIT 1`).get(repoPath, prNumber, subject.headSha, existing.reviewer_started_at)?.id || null;
        }
        if (release && !staleDriftSkip) {
          holdReleaseId = release.id;
          const settled = resolveSettledReviewVerdict(ROOT, {
            repo: repoPath, prNumber, reviewRow: existing, currentHeadSha: subject.headSha,
          });
          let candidate = {};
          {
            const { stdout } = await withApiTelemetry('hold-release-routing', { repo: repoPath, prNumber }, () => meteredExecFile(execFileAsync, 'gh', ['pr', 'view', String(prNumber), '--repo', repoPath,
              '--json', 'state,headRefOid,labels,mergeable,mergeStateStatus,statusCheckRollup'],
            { timeout: loadAwareTimeoutMs(15000), maxBuffer: 5 * 1024 * 1024 }));
            const live = JSON.parse(stdout);
            if (['CLOSED', 'MERGED'].includes(String(live.state).toUpperCase())) {
              markHoldReleaseRouted({ db, release, route: { stage: 'pr-terminal', action: 'none' } });
              return 'terminal';
            }
            // A re-applied hold cancels this intent before any action is armed.
            observeRelease({ db, repo: repoPath, prNumber, headSha: live.headRefOid, liveLabels: live.labels });
            if (!Array.isArray(live.labels) || String(live.state).toUpperCase() !== 'OPEN' || live.headRefOid !== subject.headSha
              || isOperatorHeld(live.labels)) return ['hold-release-recheck', 'watcher'];
            candidate = { ...live, checksConclusion: summarizeChecksConclusion(live.statusCheckRollup) };
          }
          const ledger = summarizePRRemediationLedger(ROOT, { repo: repoPath, prNumber });
          const budget = resolveRoundBudgetForJob({ linearTicketId, riskClass: ledger.latestRiskClass }, { rootDir: ROOT });
          const effectiveRoundBudget = resolveMaxRemediationRounds({
            roundBudget: budget.roundBudget, latestMaxRounds: ledger.latestMaxRounds,
          });
          let route = holdReleaseRoute({ row: existing, headSha: subject.headSha, settled, candidate,
            roundsLeft: ledger.completedRoundsForPR < Math.max(budget.roundBudget, Number(ledger.latestMaxRounds) || 0),
            cycleCapped: isReviewCycleCapFailedRow(existing) || prLabelNames.includes('reviewer-cycle-cap-reached'),
          });
          if (route.action === 'remediation' && !settled.remediationPending) {
            const pass = db.prepare(`SELECT * FROM reviewer_passes WHERE repo = ? AND pr_number = ?
              AND head_sha = ? AND status = 'completed' AND pass_kind IN ('first-pass', 'rereview')
              ORDER BY ended_at DESC LIMIT 1`).get(repoPath, prNumber, subject.headSha);
            // Settled findings can come from a job or posted review before body
            // capture succeeds. Re-review that head instead of retrying forever.
            if (!pass?.body_md) route = { stage: 'rereview', action: 'review', unknown: true };
            else queueFollowUpForRecoveredPostedReview({ rootDir: ROOT, row: pass, reviewRow: existing,
              reviewPostedAt: existing.posted_at, defaultBaseBranch: subject.baseRefName || 'main' });
          }
          // Keep same-head failure evidence for the ordinary bounded retry
          // gates, including infrastructure recovery. A label toggle is not
          // an operator retrigger and must never reset a failed attempt.
          if (route.action === 'review' && reviewRowInTerminalFailureState(existing, subject.headSha)) {
            route = { stage: 'review-failed', action: 'none' };
          }
          // CI-parked rows remain owned by the existing CI-admission path.
          // The exhausted-head classifier must restore the verdict-only request.
          if (route.action === 'review' && ['posted', 'failed'].includes(existing?.review_status)
            && (effectiveDomainId !== CODE_PR_DOMAIN_ID
              || existing.reviewer_head_sha?.toLowerCase() === subject.headSha?.toLowerCase()
              || !(exhaustedRoundBudget(ledger, effectiveRoundBudget) || cycleCappedForVerdict()))) {
            requestReviewRereview({ rootDir: ROOT, db, repo: repoPath, prNumber,
              targetRevisionRef: subject.headSha, requestedAt: release.released_at, preserveBudgets: true,
              reason: `hold-release:${release.id}: current-head review stage unknown`,
            });
            existing = stmtGetReviewRow.get(repoPath, prNumber);
          }
          if (route.action !== 'none') clearNoProgressLane(ROOT, { repo: repoPath, prNumber }, { logger: console });
          markHoldReleaseRouted({ db, release, route });
        }
      } catch (err) {
        console.warn(`[watcher] hold-release read/route deferred for ${repoPath}#${prNumber}; continuing ordinary handlers: ${err?.message || err}`);
        holdReleaseId = null;
      }
      if (staleDriftSkip) {
        console.log(staleDriftSkip.message);
        return ['stale-drift', 'pr-author'];
      }
      // REBASETRAILER-01: one memoized head-producer read per poll. The review
      // refresh suppression and the gate below both consume this decision.
      let prTenure = null;
      let prTenureReadError = null;
      let tenureReviewRequired = false;
      const warnTenureReadError = error => {
        const key = `${repoPath}#${prNumber}@${subject.headSha}`;
        if (!tenureRoutingWarnings.note(key, 'unavailable').changed) return;
        console.warn(`[watcher] tenure review routing unavailable for ${key}; continuing ordinary handlers: ${error?.message || error}`);
      };
      if (effectiveDomainId === CODE_PR_DOMAIN_ID && existing && !subject.terminal
        && loadRoleConfig().get('worker_pool.tenure.enabled', false) === true) {
        try {
          prTenure = await (ctx.readPrTenure || readPrTenure)({
            repo: repoPath, prNumber, headSha: subject.headSha, rootDir: ROOT });
          const previousHead = (existing.review_status !== 'posted'
            && tenureReviewRange(existing.rereview_reason, subject.headSha)?.previousHead)
            || existing.reviewer_head_sha || latestReviewedHeadSha({ db, repoPath, prNumber });
          tenureReviewRequired = Boolean(prTenure && previousHead && previousHead !== subject.headSha);
          const alreadyQueued = existing.revision_ref === subject.headSha
            && tenureReviewRange(existing.rereview_reason, subject.headSha)?.previousHead === previousHead;
          if (tenureReviewRequired && ['posted', 'pending', 'pending-upstream', 'ci-blocked'].includes(existing.review_status)
            && (existing.review_status === 'posted' || !alreadyQueued)) {
            queueTenureReview({ db, repo: repoPath, prNumber, previousHead, headSha: subject.headSha,
              request: args => requestReviewRereview({ rootDir: ROOT, db, ...args }) });
            existing = stmtGetReviewRow.get(repoPath, prNumber);
          }
        } catch (error) {
          prTenureReadError = error instanceof Error ? error : new Error(String(error));
          tenureReviewRequired = false;
          warnTenureReadError(prTenureReadError);
        }
      }
      let headCloserCommitSuppressionResolver = null;
      const resolveHeadCloserCommitSuppression = () => (headCloserCommitSuppressionResolver
        ||= createHeadCloserCommitSuppressionResolver({
          repoPath, prNumber, headSha: subject.headSha, execFileImpl: execFileAsync, logger: console,
          commitCache: closerCommitCache,
          readPrTenureImpl: async () => {
            if (prTenureReadError) throw prTenureReadError;
            return prTenure;
          },
          onTenureReadError: warnTenureReadError,
        }))();
      async function projectGateStatusSafe(reviewRow) {
        if (!subject.headSha) return null;
        try {
          // A posted review on an older head: if the closer produced this head,
          // its refresh is suppressed, so the gate must not wait for a re-review.
          const closerProducedHead = reviewRow?.review_status === 'posted' && reviewRow.pr_state !== 'merged'
            && reviewRow.reviewer_head_sha && reviewRow.reviewer_head_sha !== subject.headSha && !subject.terminal
            ? await resolveHeadCloserCommitSuppression().catch(() => null) : null;
          const operatorApproval = prLabelNames.includes(OPERATOR_APPROVED_LABEL)
            ? await operatorSurface.observeOperatorApproved(
              subject.ref,
              subject.ref.revisionRef
            )
            : null;
          const operatorApprovalEvent = legacyLabelEventFromControlResult(
            operatorApproval,
            OPERATOR_APPROVED_LABEL
          );
          const projected = await projectAdversarialGateStatus(ROOT, {
            repo: repoPath,
            prNumber,
            headSha: subject.headSha,
            labels: subject.labels,
            prUpdatedAt: subject.updatedAt || null,
            prAuthor: subject.authorRef || null,
            reviewRow,
            execFileImpl: execFileAsync,
            operatorApprovalEvent,
            domainId,
            gateProvider: adversarialGateProvider,
            closerProducedHead,
          });
          // The suffix is load-bearing, not decoration. `success (remediation-stopped)`
          // reads as convergence in a log skim, but it means the pipeline gave up with
          // findings still standing. Anyone (human or agent) grepping this line for
          // "success" must see that the merge is theirs to justify.
          console.log(
            `[watcher] adversarial gate for ${repoPath}#${prNumber}: ${projected.decision.state}` +
              ` (${projected.decision.reason})` +
              (projected.decision.operatorDecisionRequired
                ? ' — NOT CONVERGED: findings unresolved, operator decision required'
                : '')
          );
          // Waiver labels page immediately alongside ordinary remediation;
          // other decisions wait for the closer outcome. Delivery stays fail-soft.
          try {
            await maybeDeliverOperatorDecisionNotice({ rootDir: ROOT, repo: repoPath,
              prNumber, headSha: subject.headSha, decision: projected.decision, reviewRow,
              latestLiveJob: projected.snapshot?.latestJob,
              // GitHub subject terminal means PR closure, not review completion
              // (stateFromSnapshot in the GitHub-PR subject adapter).
              terminal: subject.terminal || ['merged', 'closed'].includes(reviewRow?.pr_state),
              handoffAwaitingReview, deliverAlertFn,
              readLivePR: () => fetchPullRequestHeadAndState(repoPath, prNumber, { execFileImpl: execFileAsync }),
            });
          } catch (err) {
            console.error(`[watcher] operator-decision alert delivery failed for ${repoPath}#${prNumber}: ${err?.message || err}`);
          }
          return projected;
        } catch (err) {
          console.error(
            `[watcher] adversarial gate projection failed for ${repoPath}#${prNumber}:`,
            err?.message || err
          );
          return null;
        }
      }

      if (
        existing?.pr_state === 'merged' &&
        (
          existing.review_status === 'pending' ||
          existing.review_status === 'pending-upstream' ||
          existing.review_status === 'reviewing'
        )
      ) {
        const settledAt = existing.merged_at || new Date().toISOString();
        const result = stmtMarkMergedPendingReviewSkipped.run(
          'Skipped reviewer spawn because PR is already merged.',
          settledAt,
          repoPath,
          prNumber
        );
        if (result.changes === 1) {
          console.log(
            `[watcher] merged pending review for ${repoPath}#${prNumber} marked skipped; no reviewer spawn needed`
          );
          existing = stmtGetReviewRow.get(repoPath, prNumber);
        }
      }

      if (existing?.pr_state === 'merged') {
        await projectGateStatusSafe(existing);
        return 'terminal';
      }

      const inlineReviewerReconcile = await reconcileEligibleReviewingClaimInline({
        reviewDb: db,
        octokit,
        rootDir: ROOT,
        repoPath,
        prNumber,
        row: existing,
        leaseRecoveryMaxAttempts: INFRA_AUTO_RECOVER_CAP,
      });
      if (inlineReviewerReconcile.attempted) {
        existing = inlineReviewerReconcile.row || stmtGetReviewRow.get(repoPath, prNumber);
      }

      // ASR-04 — classify this head's security surface and enqueue an Argus
      // review if any trigger fires. Never throws, never changes control flow,
      // never writes a terminal row.
      //
      // The drain and terminal guards live here rather than at the call sites so
      // both callers get them: a draining watcher starts no new work, and a
      // merged/closed PR is not work at all (the pipeline has been burned before
      // by daemons acting on already-terminal PRs).
      const argusRouteEnabled = isArgusSecurityRouteEnabled(process.env);
      async function routeSecuritySurfaceSafe(reviewRow) {
        if (!argusRouteEnabled) return null;
        if (subject.terminal || watcherDrain.active) return null;
        if (reviewRow?.pr_state === 'merged' || reviewRow?.pr_state === 'closed') return null;
        try {
          const routed = await routeSecuritySurfaceToArgus({
            rootDir: ROOT,
            repoPath,
            prNumber,
            headSha: subject.headSha || subject.ref?.revisionRef || null,
            authorRef: subject.authorRef || null,
            lastClassifiedHeadSha: reviewRow?.argus_classified_head_sha || null,
            // A `null` return means the fetch FAILED; the route keeps that
            // distinct from an empty diff. The adapter's own warning is
            // suppressed because its text names the fast-merge path, which is
            // not why we are reading the file list here.
            fetchChangedFiles: () => fetchFastMergeChangedFiles(octokit, {
              owner,
              repo,
              prNumber,
              withApiTelemetry,
              logger: { warn: () => {} },
            }),
          });
          // The memo only sticks if the row exists yet. When it does not (first
          // tick of a brand-new PR), this is a no-op and the next tick
          // re-classifies — one extra file-list read, never a skipped review.
          if (routed.recordClassifiedHead && routed.headSha) {
            stmtRecordArgusClassifiedHead.run(routed.headSha, repoPath, prNumber);
          }
          return routed;
        } catch (err) {
          // Belt and braces on top of the route's own internal handling: an
          // additive security hop must not be able to abort the review tick.
          console.error(
            `[watcher] argus security route threw for ${repoPath}#${prNumber}: ${err?.message || err}`
          );
          return null;
        }
      }

      // ASR-04 — a PR the Argus security route owns.
      //
      // This is NOT the terminal early-return below it. The row is live, and its
      // per-tick job is to keep the queue bound to the CURRENT head: a security
      // review is a statement about the exact tree it read, so a new head has to
      // re-enqueue. The dispatch loop still has nothing to do — no worker prefix
      // still means no adversarial reviewer — so it projects the gate and returns
      // exactly as the terminal statuses do.
      //
      // The legacy status is folded into the same branch on purpose: that fold IS
      // the recovery. #909 and #910 are rows stuck in it, and self-healing them
      // here means the fix reaches every stranding on the next tick after deploy —
      // including one a reopened PR drags back into the open set months from now,
      // which a one-shot backfill would miss. `npm run argus:backfill` is the
      // immediate operator lever; this branch is the durable guarantee.
      if (
        existing?.review_status === ARGUS_SECURITY_QUEUED_STATUS ||
        (argusRouteEnabled && existing?.review_status === LEGACY_UNROUTABLE_BOT_STATUS)
      ) {
        const routed = await routeSecuritySurfaceSafe(existing);
        // Re-stamp the row when it is still carrying the legacy status, and when
        // a genuinely new job was created so `last_attempted_at` and the note
        // describe the head actually queued. A duplicate on an unchanged head
        // writes nothing.
        if (
          routed?.queued
          && (existing.review_status !== ARGUS_SECURITY_QUEUED_STATUS || routed.outcome === 'enqueued')
        ) {
          markArgusSecurityQueuedRow({
            repoPath,
            prNumber,
            reasonSummary: routed.summary,
          });
          existing = stmtGetReviewRow.get(repoPath, prNumber);
        }
        if (routed?.queued && isUnroutableBotAuthor(subject.authorRef || null)) {
          let argusJobRecord = null;
          try {
            argusJobRecord = findArgusJobImpl(ROOT, {
              repo: repoPath,
              prNumber,
              headSha: routed.headSha || subject.headSha || subject.ref?.revisionRef || null,
            });
          } catch (err) {
            console.warn(
              `[watcher] dependency bot auto-adjudication skipped for ${repoPath}#${prNumber}: ` +
                `Argus job lookup failed (${err?.message || err})`
            );
          }
          // ARGUSDRAIN-01: `completed` too, so a bump the Argus drain approved
          // reaches the same daemon merge path (the adjudicator decides which).
          if (argusJobRecord?.bucket === 'pending' || argusJobRecord?.bucket === 'completed') {
            let mergeAuthorityConfig = null;
            try {
              const loadedConfig = loadConfigCached();
              mergeAuthorityConfig = resolveMergeAuthorityConfigFromDomain(
                loadDomainConfig(ROOT, effectiveDomainId),
                loadedConfig.getMergeAuthorityConfig(),
                { fallbackSources: loadedConfig.sources || {} },
              );
            } catch (err) {
              console.warn(
                `[watcher] dependency bot auto-adjudication skipped for ${repoPath}#${prNumber}: ` +
                  `merge-authority config load failed (${err?.message || err})`
              );
            }
            if (mergeAuthorityConfig?.enabled) {
              const adjudication = await maybeAutoAdjudicateDependencyBotArgusJobImpl({
                rootDir: ROOT,
                jobRecord: argusJobRecord,
                title: prTitle,
                authorRef: subject.authorRef || null,
                candidate: {
                  headSha: routed.headSha || subject.headSha || null,
                  baseBranch: subject.baseRefName || subject.baseBranch || mergeAuthorityConfig.defaultBaseBranch || 'main',
                  prState: subject.state || 'open',
                },
                gateSnapshot: null,
                mergeabilityForGate: null,
                cfg: mergeAuthorityConfig,
                currentPrHeadSha: routed.headSha || subject.headSha || null,
                runDaemonCleanMergeAttemptImpl,
                logger: console,
                env: process.env,
              });
              if (adjudication?.attempted) {
                console.log(
                  `[watcher] dependency bot auto-adjudication for ${repoPath}#${prNumber}: ` +
                    `${adjudication.decision?.autoMergeEligible ? 'approved' : 'withheld'} ` +
                    `(${adjudication.reason})` +
                    (adjudication.merge?.disposition ? `; merge=${adjudication.merge.disposition}` : '')
                );
              }
            }
          }
        }
        await projectGateStatusSafe(existing);
        return;
      }

      // 'failed-orphan' is only eligible through the guarded auto-reclaim pass
      // at the top of the tick (expired lease + no live reviewer process) or
      // the explicit operator reset path. The generic PR dispatch loop must
      // still skip any failed-orphan row that reaches this point.
      //
      // `unroutable-bot-author` stays listed for the kill-switch case only: with
      // ADVERSARIAL_ARGUS_SECURITY_ROUTE off, the branch above declines the row
      // and it must keep the pre-ASR-04 terminal behaviour it was written under.
      if (
        existing?.review_status === 'malformed' ||
        existing?.review_status === 'unroutable-bot-author' ||
        existing?.review_status === 'failed-orphan'
      ) {
        await projectGateStatusSafe(existing);
        return;
      }

      if (subject.terminal) {
        return;
      }

      db.exec('CREATE TABLE IF NOT EXISTS nonempty_pr_heads (repo TEXT, pr_number INTEGER, head TEXT, PRIMARY KEY(repo, pr_number))');
      const nonemptyHead = db.prepare('SELECT head FROM nonempty_pr_heads WHERE repo=? AND pr_number=?').get(repoPath, prNumber)?.head;
      if (effectiveDomainId === CODE_PR_DOMAIN_ID && !isOperatorHeld(prLabelNames)
        && subject.isDraft !== true && subject.draft !== true
        && !pendingPrimaryReversalReviewIntent(db, { repo: repoPath, prNumber, headSha: subject.headSha })
        && (!existing?.reviewer_head_sha || existing.reviewer_head_sha === subject.headSha)
        && (subject.changedFiles === 0 || subject.changed_files === 0 || nonemptyHead !== subject.headSha)) {
        const emptyClose = await closeEmptyPullRequest({ repo: repoPath, prNumber,
          headSha: subject.headSha, execFileImpl: execFileAsync,
          withApiTelemetry });
        if (emptyClose.closed || emptyClose.terminal) return 'terminal';
        if (emptyClose.draft) return ['draft', 'pr-author'];
        let nonempty = emptyClose.nonempty;
        if (emptyClose.initialMetadataFailed && readCurrentSubject) {
          // The optional CLI probe can fail on an ordinary nonempty PR. Read
          // through the subject adapter without reusing tick-start discovery.
          const current = await readCurrentSubject(subject.ref).catch(error => {
            console.warn(`[watcher] independent PR read deferred for ${repoPath} PR ${prNumber}: ${error.message}`);
            return null;
          });
          if (current?.ref?.subjectExternalId === subject.ref.subjectExternalId) {
            if (['closed', 'merged'].includes(current.state)) return 'terminal';
            if (current.headSha && current.headSha !== subject.headSha) return ['empty-diff-head-changed', 'watcher'];
            if (current.state === 'open' && current.isDraft === true) return ['draft', 'pr-author'];
            nonempty = current.state === 'open' && current.headSha === subject.headSha
              && Number.isInteger(current.changedFiles) && current.changedFiles > 0;
          }
        }
        if (nonempty) {
          db.prepare('INSERT INTO nonempty_pr_heads(repo,pr_number,head) VALUES (?,?,?) ON CONFLICT(repo,pr_number) DO UPDATE SET head=excluded.head').run(repoPath, prNumber, subject.headSha);
        } else if (emptyClose.reason) {
          return [`empty-diff-${emptyClose.reason}`, 'watcher'];
        }
      }

      // ASR-04 — ADDITIVE, and this is the half of the ticket that is easiest to
      // lose. A HUMAN PR that bumps a dependency carries the same supply-chain
      // risk as a bot one, so the manifest trigger routes on the FILE, not the
      // author: this runs for every open, routable PR too.
      //
      // The result is deliberately unused except by the unroutable branch far
      // below. Argus reviews the dependency surface; it does not divert or
      // replace the code review, and a manifest-touching human PR gets BOTH.
      //
      // Placed here — before the label-control and posted-review hops, each of
      // which can return early — so no PR loses its security classification to a
      // branch taken for an unrelated reason. Cost is one file-list read per new
      // head, memoized in `argus_classified_head_sha`; a steady-state tick spends
      // no GitHub calls here at all.
      const argusOutcome = await routeSecuritySurfaceSafe(existing);
      if (existing?.review_status === 'posted' && !String(existing.reviewer_head_sha || '').trim()
        && requeuePostedReviewWithoutHead({ db, repo: repoPath, prNumber, headSha: subject.headSha })) {
        existing = stmtGetReviewRow.get(repoPath, prNumber) || existing;
      }
      if (handoffAwaitingReview) {
        try {
          const requestRow = { revision_ref: subject.headSha,
            rereview_requested_at: new Date().toISOString(),
            rereview_reason: `system-orphan-head-review:${subject.headSha}` };
          if (hammerHandoffReviewBypass({ db, rootDir: ROOT, repo: repoPath,
            prNumber, headSha: subject.headSha, row: requestRow })) {
            requestReviewRereview({ rootDir: ROOT, db, repo: repoPath, prNumber,
              targetRevisionRef: subject.headSha, requestedAt: requestRow.rereview_requested_at,
              reason: requestRow.rereview_reason, preserveBudgets: true });
            existing = stmtGetReviewRow.get(repoPath, prNumber) || existing;
          } else if (existing?.review_status === 'failed' && !isExplicitOperatorReviewRetrigger(existing)) {
            // The transferred attempt is spent. The shared wait owns its
            // failure; generic infrastructure retries must not spawn again.
            return;
          }
        } catch (error) {
          console.warn(`[watcher] handoff admission failed: ${error?.message || error}`);
        }
      }

      const transferredHeadReview = hammerHandoffReviewBypass({ db, rootDir: ROOT,
        repo: repoPath, prNumber, headSha: subject.headSha, row: existing });
      if (effectiveDomainId === CODE_PR_DOMAIN_ID) {
        try {
          await observeOperatorLabelReviewWake({ rootDir: ROOT, db, repo: repoPath, prNumber,
            headSha: subject.headSha, labelNames: prLabelNames, subjectRef: subject.ref,
            observeLabelControlImpl: observeLabelControl });
        } catch (error) {
          console.warn(`[watcher] operator waiver observation deferred for ${repoPath}#${prNumber}: ${error.message}`);
        }
        existing = stmtGetReviewRow.get(repoPath, prNumber) || existing;
      }
      try {
        await observeOperatorLabelWakes({
          rootDir: ROOT, repo: repoPath, prNumber, subjectRef: subject.ref,
          headSha: subject.headSha, labelNames: prLabelNames, operatorSurface,
          observeLabelControlImpl: async (ref, head, label) => {
            const observation = observeLabelControl(ref, head, label);
            // The consumer reports the cached read failure for this label.
            return label === RETRIGGER_REVIEW_LABEL ? observation.catch(() => null) : observation;
          },
        });
      } catch (err) {
        console.warn(`[watcher] operator label wake failed for ${repoPath}#${prNumber}: ${err?.message || err}`);
      }

      // PR-side `retrigger-remediation` label (post-2026-05-06):
      // mobile-friendly operator surface that mirrors
      // `npm run retrigger-remediation`. Operator applies the label
      // on a halted PR; watcher detects it here, bumps maxRounds,
      // requeues the latest follow-up job, and removes the label.
      // Active jobs leave the label in place for the next tick.
      if (prLabelNames.includes(RETRIGGER_REMEDIATION_LABEL)) {
        try {
          const labelControl = await observeLabelControl(
            subject.ref,
            subject.ref.revisionRef,
            RETRIGGER_REMEDIATION_LABEL
          );
          const labelEvent = legacyLabelEventFromControlResult(
            labelControl,
            RETRIGGER_REMEDIATION_LABEL
          );
          const result = await tryRetriggerRemediationFromLabel({
            rootDir: ROOT,
            repo: repoPath,
            prNumber,
            labelActor: labelEvent?.actor || 'unknown',
            labelEvent,
            revisionRef: subject.ref.revisionRef,
            execFileImpl: execFileAsync,
            // NOOWNER-01: with no follow-up job, hand off instead of leaving the label.
            noJobHandoffImpl: () => handOffRetriggerWithoutJob({
              rootDir: ROOT, db, repoPath, prNumber,
              existing: stmtGetReviewRow.get(repoPath, prNumber) || existing,
              subjectRef: subject.ref, currentRevisionRef: subject.ref.revisionRef,
              labelNames: prLabelNames, execFileImpl: execFileAsync,
            }),
          });
          console.log(
            `[watcher] retrigger-remediation label on ${repoPath}#${prNumber}: ${result.outcome}` +
              (result.detail ? ` (${result.detail})` : '')
          );
        } catch (err) {
          console.error(
            `[watcher] retrigger-remediation label processing failed for ${repoPath}#${prNumber}:`,
            err?.message || err
          );
        }
      }

      if (prLabelNames.includes(RETRIGGER_REVIEW_LABEL)) await consumeReviewRetrigger();

      if (!subject.terminal && readReviewPark()) return [HAMMER_REVIEW_CYCLE_PARKED, 'operator'];
      if (
        isAutomaticReviewCycleCapPause(existing) &&
        !prLabelNames.includes(REVIEWER_CYCLE_CAP_REACHED_LABEL)
      ) {
        const labelAdd = await addLabelToPRBestEffort(octokit, {
          repoPath,
          prNumber,
          label: REVIEWER_CYCLE_CAP_REACHED_LABEL,
          logger: console,
        });
        if (labelAdd.added) {
          prLabelNames.push(REVIEWER_CYCLE_CAP_REACHED_LABEL);
        }
      }

      if (shouldClearReviewCycleCapForOverride({ reviewRow: existing, labelNames: prLabelNames })) {
        try {
          await clearReviewCycleCapForOverride({
            db,
            octokit,
            repoPath,
            prNumber,
            headSha: subject.headSha || subject.ref?.revisionRef || null,
            labelNames: prLabelNames,
            logger: console,
          });
          prLabelNames.splice(0, prLabelNames.length, ...prLabelNames.filter(
            (label) => label !== REVIEWER_CYCLE_CAP_REACHED_LABEL
          ));
          existing = stmtGetReviewRow.get(repoPath, prNumber);
        } catch (err) {
          console.error(
            `[watcher] review-cycle-cap override cleanup failed for ${repoPath}#${prNumber}:`,
            err?.message || err
          );
        }
      }

      // Both exhausted-head admission and capped closure use the same snapshot.
      let remediationBudget = null;
      const resolveRemediationBudget = () => {
        if (!remediationBudget) {
          const ledger = summarizePRRemediationLedger(ROOT, { repo: repoPath, prNumber });
          const budget = resolveRoundBudgetForJob({ linearTicketId, riskClass: ledger.latestRiskClass }, { rootDir: ROOT });
          remediationBudget = { ledger, effectiveRoundBudget: resolveMaxRemediationRounds({
            roundBudget: budget.roundBudget, latestMaxRounds: ledger.latestMaxRounds,
          }) };
        }
        return remediationBudget;
      };
      const selectRebaseOwner = (headSha, completedRounds, maxRounds) =>
        selectConflictingRereviewOwner({ rootDir: ROOT, repoPath, prNumber, headSha, completedRounds, maxRounds });
      const wakeRebaseOwner = (owner, row, preparedSnapshot) => wakeConflictingRereviewOwner({
        owner, rootDir: ROOT, db, repoPath, prNumber, headSha: row.reviewer_head_sha,
        row, execFileImpl: execFileAsync, preparedSnapshot, maxRounds: resolveRemediationBudget().effectiveRoundBudget,
      });
      const readFinalRemediationPush = () =>
        findFinalRemediationPushJob(ROOT, { repo: repoPath, prNumber, headSha: subject.headSha });
      const readDeliveredHead = () => latestReviewedHeadSha({ db, repoPath, prNumber });
      // EXHAUSTEDHEADOWNER-01: one delivered verdict per distinct builder head.
      // The request CAS coalesces ticks and refuses to overwrite a live claim.
      let repairEpoch = null;
      if (effectiveDomainId === CODE_PR_DOMAIN_ID && !subject.terminal) {
        try {
          repairEpoch = await reconcileRepairOwner({ rootDir: ROOT, repo: repoPath, prNumber,
            headSha: subject.headSha, includeReviewedHead: true });
          const refund = refundReviewHarnessFault({ rootDir: ROOT, db, row: existing });
          existing = refund.row;
          if (refund.wait) return;
        } catch (error) {
          // A corrupt per-PR ledger or a busy writer defers this subject only.
          console.error(`[watcher] repair/refund observation deferred for ${repoPath}#${prNumber}: ${error.message}`);
          return ['repair-observation-unavailable', 'watcher'];
        }
      }
      // A reservation owns the PR through publication. On a moved head, only
      // a publication attested by its launch or retry can start the repair review.
      if (repairReservationOwnsPr(repairEpoch, subject.headSha)) {
        // REBASEDREVIEWSTRAND-01: a pending review filtered here names its reason each pass.
        if (['pending', 'pending-upstream'].includes(existing?.review_status)) {
          console.log(`[watcher] review-wait-decision repo=${repoPath} pr=${prNumber} admission="discovery" `
            + `decision=repair-reservation-owns-pr reason=repair-reservation-owns-pr epoch=${repairEpoch.id}`);
        }
        return ['repair-reservation-owns-pr', `repair-epoch:${repairEpoch.id}`,
          { epochId: repairEpoch.id, ownerState: repairEpoch.ownerState || 'unknown' }];
      }
      // A repair launch may publish before its final fix-all job settles.
      // Keep its verdict request behind that job until the terminal handoff
      // has either proved closure or relinquished custody.
      const repairFinalFixAllPending = () => {
        if (!repairEpoch?.publicationLaunch
          || repairEpoch.publicationHead?.toLowerCase() !== subject.headSha?.toLowerCase()) return false;
        const owner = finalFixAllQueueOwner(ROOT, { repo: repoPath, prNumber });
        const launch = owner?.remediationWorker?.launchRequestId;
        return Boolean(launch && [repairEpoch.ownerLaunch, repairEpoch.publicationLaunch].includes(launch)
          && owner.revisionRef?.toLowerCase() === repairEpoch.baseHead?.toLowerCase());
      };
      if (existing?.review_status !== 'reviewing' && !tenureReviewRequired
        && !explicitIntentForHead() && !isExplicitOperatorReviewRetrigger(existing)
        && repairFinalFixAllPending()) {
        return ['final-fix-all-handoff-pending', 'remediation'];
      }
      const finalRemediationPush = effectiveDomainId === CODE_PR_DOMAIN_ID && !subject.terminal
        ? readFinalRemediationPush() : null;
      const canObserveIntegration = !finalRemediationPush && effectiveDomainId === CODE_PR_DOMAIN_ID
        && !subject.terminal && !tenureReviewRequired && !explicitIntentForHead() && !transferredHeadReview
        && !isExplicitOperatorReviewRetrigger(existing) && !isOrphanHeadReviewRequested(existing, subject.headSha)
        && (existing?.review_status === 'posted'
          || (['pending', 'pending-upstream', 'ci-blocked'].includes(existing?.review_status)
            && isAutomaticClosureReviewRequested(existing, subject.headSha, readDeliveredHead)));
      const integrationSourceHead = canObserveIntegration
        ? (existing.review_status === 'posted' ? existing.reviewer_head_sha : readDeliveredHead()) : null;
      const integratedHandoff = integrationSourceHead && integrationSourceHead !== subject.headSha
        && !shouldDeferReviewForActiveFollowUp({ rootDir: ROOT, repo: repoPath, prNumber,
          currentRevisionRef: subject.headSha }).defer
        ? await readClosureImmutable(readFinalRemediationIntegration,
          [ROOT, repoPath, prNumber, subject.headSha, integrationSourceHead], () => readFinalRemediationIntegration({
            rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha, reviewedHead: integrationSourceHead,
            execFileImpl: execFileAsync,
          })) : null;
      const finalRemediationCompleted = Boolean(integratedHandoff) || isCompletedFinalRemediationJob(finalRemediationPush);
      const operatorHeldForVerdict = isOperatorHeld(subject.labelsKnown === false ? existing?.labels_json : prLabelNames);
      const queuedVerdictHead = existing?.rereview_reason?.split(':').at(-1);
      const movedVerdict = !repairEpoch && unclaimedVerdict(existing) && queuedVerdictHead?.toLowerCase() !== subject.headSha?.toLowerCase()
        && existing.rereview_reason === exhaustedHeadVerdictReason(queuedVerdictHead);
      // Queuing clears reviewer_head_sha. Use the delivered head when a parked
      // verdict is superseded by another push.
      const verdictSource = movedVerdict
        ? readDeliveredHead() || existing.reviewer_head_sha : existing?.reviewer_head_sha;
      const canAdmitExhaustedVerdict = effectiveDomainId === CODE_PR_DOMAIN_ID && (verdictSource || repairEpoch)
        && verdictSource?.toLowerCase() !== subject.headSha?.toLowerCase() && !subject.terminal
        && !isExhaustedHeadVerdictRequested(existing, subject.headSha)
        && (repairEpoch ? !explicitIntentForHead() && !isExplicitOperatorReviewRetrigger(existing) : !pendingReviewIntent())
        && !finalRemediationCompleted;
      // Once suppression is recorded, skip reclassification only while held.
      let exhaustedVerdictHeld = canAdmitExhaustedVerdict && !repairEpoch
        && operatorHeldForVerdict && hasExhaustedHoldEvent();
      if (canAdmitExhaustedVerdict && !exhaustedVerdictHeld) {
        const { ledger, effectiveRoundBudget } = resolveRemediationBudget();
        const loaded = loadConfigCached();
        const authority = resolveMergeAuthorityConfigFromDomain(loadDomainConfig(ROOT, effectiveDomainId),
          loaded.getMergeAuthorityConfig(), { fallbackSources: loaded.sources || {} });
        const lifetimeExhausted = evaluateHammerRetryCap(readHammerRetryCapLedger(ROOT, { repo: repoPath, prNumber }), {
          jobKey: subject.headSha, headSha: subject.headSha, lifetimeDispatchCeiling: authority.hammerLifetimeDispatchCeiling,
        }).lifetimeCapExhausted;
        try {
          existing = await admitExhaustedHeadVerdict({
            lifetimeExhausted,
            repairEpoch,
            bindRepair: epoch => bindRepairHead({ rootDir: ROOT, repo: repoPath, prNumber,
              headSha: subject.headSha, epochId: epoch.id }),
            exhausted: exhaustedRoundBudget(ledger, effectiveRoundBudget) || cycleCappedForVerdict(),
            headSha: subject.headSha, row: existing, reviewedHeadSha: verdictSource,
            countDelivered: () => countReviewCeilingUnits({ db, rootDir: ROOT, repoPath, prNumber, headSha: subject.headSha }),
            classifyCloser: resolveHeadCloserCommitSuppression,
            request: args => {
              if (!repairEpoch && operatorHeldForVerdict) {
                exhaustedVerdictHeld = true;
                recordExhaustedHold();
                return;
              }
              requestReviewRereview({ rootDir: ROOT, db, repo: repoPath, prNumber, ...args });
            },
            readRow: () => stmtGetReviewRow.get(repoPath, prNumber),
          });
        } catch (error) {
          console.warn(`[watcher] exhausted-head verdict admission unresolved for ${repoPath}#${prNumber}: ${error?.message || error}`);
          return ['exhausted-head-verdict-unavailable', 'watcher'];
        }
      }
      const queuedVerdictHeld = operatorHeldForVerdict && automaticExhaustedHead(existing);
      if (queuedVerdictHeld) recordExhaustedHold();
      if (exhaustedVerdictHeld || queuedVerdictHeld || (operatorHeldForVerdict && movedVerdict && !explicitIntentForHead())) {
        observeReviewLane({ suppressed: true, reason: exhaustedHoldReason });
        return [exhaustedHoldReason, 'operator'];
      }
      const exhaustedHeadVerdict = isExhaustedHeadVerdictRequested(existing, subject.headSha);
      const cycleCapConfig = resolveReviewCycleCapConfig({
        loadConfigImpl: loadConfigCached,
        logger: console,
      });
      // CYCLECAPHAM-01: a capped PR goes to the hammer for final adjudication on
      // every tick, instead of waiting on an operator label.
      const routeReviewCycleCapToHammer = async (row) => {
        if (tenureReviewRequired) return { handled: false };
        const result = await maybeRouteReviewCycleCapToHammer({
          rootDir: ROOT,
          db,
          repoPath,
          prNumber,
          existing: row,
          subjectRef: subject.ref,
          currentRevisionRef: subject.ref?.revisionRef || subject.headSha || null,
          labelNames: prLabelNames,
          cap: cycleCapConfig.cap,
          execFileImpl: execFileAsync,
        });
        if (result.handled && row) {
          // The route awaits external ownership reads. Settle only if its row
          // snapshot still matches; a newer request or claim keeps its receipt.
          handoffAutomaticReview(db, reviewIntentIdentity, 'review-cycle-cap-hammer', () =>
            db.prepare(`SELECT 1 FROM reviewed_prs WHERE repo=? AND pr_number=?
              AND pr_state='open' AND review_status=? AND revision_ref IS ?
              AND reviewer_head_sha IS ? AND rereview_requested_at IS ? AND rereview_reason IS ?`)
              .get(repoPath, prNumber, row.review_status, row.revision_ref ?? null,
                row.reviewer_head_sha ?? null, row.rereview_requested_at ?? null, row.rereview_reason ?? null));
        }
        return result;
      };
      // CAPROUTE-01: route before generic failed-row retry admission. A cap
      // failure is an ownership handoff, including when revision_ref is stale.
      if (!integratedHandoff && !explicitIntentForHead() && !isExplicitOperatorReviewRetrigger(existing) && !isOrphanHeadReviewRequested(existing, subject.headSha)
        && !transferredHeadReview && !exhaustedHeadVerdict) {
        if ((await routeReviewCycleCapToHammer(stmtGetReviewRow.get(repoPath, prNumber))).handled) {
          return ['review-cycle-cap', 'hammer'];
        }
      }

      // Auto-refresh stale posted reviews when the PR HEAD has moved.
      //
      // Without this, a `posted` review row sits forever even when the
      // PR has been updated — D3 (downstream gate) sees the posted
      // review is on an older head SHA and reports `stale review`,
      // which blocks D4 from reaching `ready_to_merge`. Before this
      // change the only recovery was operator-applied `retrigger-review`
      // label, which doesn't scale to a backlog of PRs after a deploy.
      //
      // Confirmed root cause of the 20/23 D4 pending records observed
      // at 2026-05-16T22:37Z that cited "stale review(s) on prior
      // commits": 4 of 9 sampled PRs had `posted` rows with
      // `reviewer_head_sha` != current PR head. The CAS in
      // `stmtMarkAttemptStarted` reclaims only `pending` and
      // `pending-upstream`, never `posted` or generic `failed` — so
      // those rows stay stale until manual `retrigger-review`.
      //
      // This auto-refresh calls `requestReviewRereview`, whose own CAS
      // refuses to flip `reviewing` (the watcher already has an active
      // reviewer) — so a head change mid-tick can't race a duplicate
      // spawn. The retrigger only fires when `reviewer_head_sha` is
      // strictly different from the current `subject.headSha` and the
      // PR is non-terminal, so we don't thrash a PR whose head matches.
      // ...UNLESS the merge-agent is provably still converging for THIS head.
      // That suppression is state-aware rather than raw-label-based so stale
      // labels and `awaiting-rereview` handoffs still re-arm review.
      let cappedClosure = false;
      if (!integratedHandoff && !tenureReviewRequired && !explicitIntentForHead() && effectiveDomainId === CODE_PR_DOMAIN_ID && existing?.reviewer_head_sha !== subject.headSha && !transferredHeadReview && !exhaustedHeadVerdict) {
        const { effectiveRoundBudget, ledger } = resolveRemediationBudget();
        cappedClosure = routeCappedReviewToClosure({ db, stmtGetReviewRow, repo: repoPath,
          prNumber, headSha: subject.headSha, row: existing,
          roundBudget: effectiveRoundBudget, completedRoundTimestamps: ledger.completedRoundTimestamps,
          ceiling: resolveHardReviewCeiling(effectiveRoundBudget) });
      }
      if (cappedClosure) {
        existing = stmtGetReviewRow.get(repoPath, prNumber);
        // Posted rows leave admission below. Settle closeout wakes against the
        // ceiling handoff here, so pickup records the hammer owner explicitly.
        try {
          consumeRereviewWakesImpl({ rootDir: ROOT, db, repo: repoPath, prNumber,
            reviewRow: existing, currentHeadSha: subject.headSha,
            subjectTerminal: Boolean(subject.terminal), log: ctx.log || console });
        } catch (error) {
          (ctx.warn || console.warn)(`[watcher] ceiling closeout wake drain failed for ${repoPath}#${prNumber}: ${error?.message || error}`);
        }
      }
      // Reconcile certain budget refusals before CI admission, retry logging or
      // scheduling. The posted handler re-evaluates the shared next action from
      // live evidence on every pass, including expired/satisfied observer waits.
      if (!integratedHandoff && !tenureReviewRequired && effectiveDomainId === CODE_PR_DOMAIN_ID && !subject.terminal
        && ['pending', 'pending-upstream', 'ci-blocked'].includes(existing?.review_status)
        && !explicitIntentForHead() && !isExactHeadReviewRecoveryRequested(existing)
        && !isFleetSelfRepairTrailerOnlyRereviewReason(existing?.rereview_reason)
        && !isOrphanHeadReviewRequested(existing, subject.headSha) && !transferredHeadReview && !exhaustedHeadVerdict) {
        const suppression = resolveFirstPassReviewBudgetSuppression({
          rootDir: ROOT, domainId, repoPath, prNumber, linearTicketId,
          reviewRow: existing, currentHeadSha: subject.headSha, labelNames: prLabelNames, logger: console, db,
        });
        if (routeBudgetExhaustedReviewToClosure({ db, repo: repoPath, prNumber,
          headSha: subject.headSha, row: existing, suppression })) {
          existing = stmtGetReviewRow.get(repoPath, prNumber);
        }
      }
      // A completed final-round push owes closure, not another reviewer.
      // Restore queued rows too: an earlier stale-head refresh may already
      // have parked this head behind the final-push reviewer suppression.
      let finalRoundCloserOwned = false;
      const finalRoundCloserReason = integratedHandoff
        ? 'completed-final-remediation-main-integration' : 'completed-comment-only-final-round';
      if (!tenureReviewRequired && effectiveDomainId === CODE_PR_DOMAIN_ID && existing && !subject.terminal
        && ['posted', 'pending', 'pending-upstream', 'ci-blocked'].includes(existing.review_status)
        && !explicitIntentForHead()
        && (!isExactHeadReviewRecoveryRequested(existing)
          || isAutomaticClosureReviewRequested(existing, subject.headSha, readDeliveredHead))
        && !isOrphanHeadReviewRequested(existing, subject.headSha) && !transferredHeadReview
        && (!exhaustedHeadVerdict || (finalRemediationCompleted && !existing.failed_at))) {
        const finalPush = finalRemediationPush || integratedHandoff;
        const handoff = finalPush?.reReview?.nextAction;
        const deadlineMs = Date.parse(handoff?.deadline?.at || '');
        const overdueHandoff = finalPush?.status === 'completed' && handoff?.action === 'hammer'
          && ['hammer', 'closer'].includes(handoff.actor)
          && Number.isFinite(deadlineMs) && deadlineMs <= Date.now();
        if ((finalRemediationCompleted || overdueHandoff) && finalPush.revisionRef) {
          const queued = existing.review_status !== 'posted';
          if (queued) {
            handoffAutomaticReview(db, reviewIntentIdentity, 'completed-final-remediation-closure',
              () => readDeliveredHead() === finalPush.revisionRef && restoreHammerOwnedReview({ db, repoPath, prNumber, reviewRow: existing,
                reviewedHeadSha: finalPush.revisionRef, headSha: subject.headSha }));
            existing = stmtGetReviewRow.get(repoPath, prNumber);
          }
          finalRoundCloserOwned = existing?.review_status === 'posted'
            && existing.reviewer_head_sha === finalPush.revisionRef;
          if (finalRoundCloserOwned && queued) {
            console.log(`[watcher] owning lane=closer for ${repoPath}#${prNumber}@${subject.headSha}: ` +
              `${overdueHandoff ? 'expired-remediation-handoff' : finalRoundCloserReason}; re-evaluating normal closure gates`);
          }
        }
      }
      // Resolve ownership before review refresh, CI admission, quota and budgets.
      // Queued rows must reach the same posted-review closeout in this poll.
      let hammerSuppression = null;
      if (!finalRoundCloserOwned && effectiveDomainId === CODE_PR_DOMAIN_ID && existing && !subject.terminal
        && ['posted', 'pending', 'pending-upstream', 'ci-blocked'].includes(existing.review_status)
        && (existing.review_status !== 'posted' || existing.reviewer_head_sha !== subject.headSha)
        && !explicitIntentForHead()
        && !isExplicitOperatorReviewRetrigger(existing)
        && !isOrphanHeadReviewRequested(existing, subject.headSha) && !transferredHeadReview) {
        try {
          const suppression = await resolveHeadCloserCommitSuppression();
          // The automatic marker is a scheduling decision. Only the
          // authenticated exact-head audit can supersede it here. Live
          // publishers and merge holders retain their separate claim fences.
          hammerSuppression = !exhaustedHeadVerdict
            || (suppression?.reason === 'hammer-validated-head' && !existing.failed_at && readDeliveredHead())
            ? suppression : null;
          if (hammerSuppression) observeReviewLane(hammerSuppression);
          if (hammerHeadOwnership(hammerSuppression, subject.headSha)) {
            handoffAutomaticReview(db, reviewIntentIdentity, 'hammer-owned-head',
              () => restoreHammerOwnedReview({ db, repoPath, prNumber, reviewRow: existing,
                reviewedHeadSha: readDeliveredHead(), headSha: subject.headSha }));
            existing = stmtGetReviewRow.get(repoPath, prNumber);
          }
        } catch (error) {
          console.warn(`[watcher] hammer head ownership unresolved for ${repoPath}#${prNumber}: ${error?.message || error}`);
          return;
        }
      }
      const postedReviewHeadMoved =
        existing?.review_status === 'posted' &&
        existing.reviewer_head_sha &&
        subject.headSha &&
        existing.reviewer_head_sha !== subject.headSha &&
        !subject.terminal && !cappedClosure;
      const finalRoundInProgress = postedReviewHeadMoved &&
        hasInProgressCommentOnlyFinalRound(ROOT, {
          repo: repoPath, prNumber, reviewedHead: existing.reviewer_head_sha,
        });
      let stalePostedReviewSuppression = { suppressed: false, reason: null };
      const finalRoundSuppression = finalRoundCloserOwned
        ? { suppressed: true, reason: finalRoundCloserReason } : null;
      let stalePostedReviewCloserSuppression = finalRoundSuppression || hammerSuppression || { suppressed: false, reason: null };
      try {
        const recoveryMatches = !subject.terminal ? withheldHeadRecoveryCandidates(ROOT, {
          repo: repoPath, prNumber, headSha: subject.headSha, reviewRow: existing,
        }) : [];
        const withheldHeadRecovery = recoveryMatches.length > 0;
        const recoveryArmed = recoveryMatches.some(({ job }) => {
          const intent = job.completion?.withheldHeadReReview;
          return intent && ((existing?.rereview_requested_at === intent.requestedAt && existing?.revision_ref === subject.headSha) ||
            existing?.reviewer_head_sha === subject.headSha);
        });
        const needsRecoveryProbes = withheldHeadRecovery && !recoveryArmed;
        stalePostedReviewSuppression = !finalRoundCloserOwned && (postedReviewHeadMoved || needsRecoveryProbes)
          ? await getStalePostedReviewAutoRereviewSuppression({
            rootDir: ROOT,
            repoPath,
            prNumber,
            subjectRef: subject.ref,
            currentRevisionRef: subject.ref.revisionRef,
            currentHeadSha: subject.headSha,
            labelNames: prLabelNames,
            operatorSurface,
            domainId,
            execFileImpl: execFileAsync,
            logger: console,
          })
          : { suppressed: false, reason: null };
        stalePostedReviewCloserSuppression = finalRoundSuppression || hammerSuppression || (
          (postedReviewHeadMoved || needsRecoveryProbes) && !stalePostedReviewSuppression.suppressed
            ? await resolveHeadCloserCommitSuppression()
            : { suppressed: false, reason: null });
        if (withheldHeadRecovery && !subject.terminal && !stalePostedReviewSuppression.suppressed &&
            !stalePostedReviewCloserSuppression.suppressed) {
          const recovered = db.transaction(() => recoverWithheldFinalRoundHead({
            rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha,
            reviewRow: stmtGetReviewRow.get(repoPath, prNumber), matches: recoveryMatches,
            terminalFailure: reviewRowInTerminalFailureState(existing, subject.headSha) &&
              !infraRecoverableFailureClass(existing) &&
              !(unknownReviewerCommandFailureClass(existing) && Number(existing?.review_attempts || 0) < REVIEW_UNKNOWN_FAILURE_MAX_RETRIES) &&
              !['wait', 'retry'].includes(reviewPopulationRetryDecision({ ...existing, review_status: 'failed' }, {
                config: normalizeReviewPopulationRetryConfig(resolveReviewPopulationRetryConfig()), headSha: subject.headSha,
              }).action),
            request: (options) => requestReviewRereview({ ...options, db, inTransaction: true }),
          })).immediate();
          if (recovered?.page) {
            const identity = { repo: repoPath, prNumber };
            const fingerprint = `withheld-head-review:${subject.headSha}`;
            recordNoProgressLaneRun(ROOT, identity, {
              headSha: subject.headSha, fingerprint,
              watcherGeneration,
              progressClass: 'operator-decision-required',
              operatorReason: 'withheld-head-review-failed',
            });
            await maybeFireOperatorDecisionRequiredAlert({
              rootDir: ROOT, identity, headSha: subject.headSha, fingerprint,
              operatorReason: 'withheld-head-review-failed', noProgressTicks: 1,
              thresholdTicks: 1, deliverAlertFn,
            });
          }
          if (recovered?.triggered) existing = stmtGetReviewRow.get(repoPath, prNumber);
        }
      } catch (error) {
        console.warn(`[watcher] Withheld-head recovery deferred for ${repoPath}#${prNumber}@${subject.headSha}: ${error?.message || error}`);
      }
      const stalePostedReviewBudgetSuppression =
        postedReviewHeadMoved && existing?.review_status === 'posted' &&
          !stalePostedReviewSuppression.suppressed &&
          !stalePostedReviewCloserSuppression.suppressed
          ? getStalePostedReviewBudgetSuppression({
            rootDir: ROOT,
            domainId,
            repoPath,
            prNumber,
            linearTicketId,
            reviewRow: existing,
            currentHeadSha: subject.headSha,
            labelNames: prLabelNames,
            logger: console,
            db,
          })
          : { suppressed: false, reason: null };
      const observedSuppression = [stalePostedReviewSuppression, stalePostedReviewCloserSuppression,
        stalePostedReviewBudgetSuppression].find(decision => decision.suppressed);
      if (postedReviewHeadMoved && observedSuppression) observeReviewLane(observedSuppression);
      if (postedReviewHeadMoved && stalePostedReviewSuppression.suppressed) {
        console.log(
          `[watcher] auto-refresh SUPPRESSED for ${repoPath}#${prNumber}: ` +
            `head moved ${existing.reviewer_head_sha.slice(0, 12)} → ${subject.headSha.slice(0, 12)} ` +
            `because ${stalePostedReviewSuppression.reason}; leaving posted review to the merge-agent`
        );
      } else if (postedReviewHeadMoved && stalePostedReviewCloserSuppression.suppressed) {
        const message = `[watcher] auto-refresh SUPPRESSED for ${repoPath}#${prNumber}: ` +
            `head moved ${existing.reviewer_head_sha.slice(0, 12)} → ${subject.headSha.slice(0, 12)} ` +
            `because ${stalePostedReviewCloserSuppression.reason}; leaving posted review intact`;
        if (finalRoundCloserOwned) logBudgetClosureOnce({ repo: repoPath, prNumber, headSha: subject.headSha, message });
        else console.log(message);
      } else if (postedReviewHeadMoved && stalePostedReviewBudgetSuppression.suppressed) {
        const budgetDetail =
          stalePostedReviewBudgetSuppression.reason === 'remediation-round-budget-exhausted'
            ? ` (${stalePostedReviewBudgetSuppression.completedRoundsForPR}/${stalePostedReviewBudgetSuppression.roundBudget} rounds, ` +
              `risk=${stalePostedReviewBudgetSuppression.riskClass || 'unknown'})`
            : '';
        logBudgetClosureOnce({ repo: repoPath, prNumber, headSha: subject.headSha,
          message: `[watcher] auto-refresh SUPPRESSED for ${repoPath}#${prNumber}: ` +
            `head moved ${existing.reviewer_head_sha.slice(0, 12)} → ${subject.headSha.slice(0, 12)} ` +
            `because ${stalePostedReviewBudgetSuppression.reason}${budgetDetail}; ` +
            `leaving posted review intact and routing exhausted close through AMA/HAM`,
        });
      } else if (postedReviewHeadMoved && finalRoundInProgress) {
        console.log(`[watcher] auto-refresh SUPPRESSED for ${repoPath}#${prNumber}: comment-only final round is in progress`);
      } else if (postedReviewHeadMoved && existing?.review_status === 'posted'
        && await carryStalePostedReviewForward({ rootDir: ROOT, repo: repoPath, prNumber, reviewRow: existing,
          currentHead: subject.headSha, baseRef: subject.baseRefName || subject.baseSha,
          resolveSettledReview: () => resolveSettledReviewVerdict(ROOT, { repo: repoPath, prNumber,
            reviewRow: existing, currentHeadSha: existing.reviewer_head_sha }) })) {
        // REVIEWCARRY-01: own patch unchanged except declared generated paths; the
        // recorded carry-forward leaves the posted review to the closers.
      } else if (postedReviewHeadMoved && existing?.review_status === 'posted') {
        try {
          const refreshResult = requestReviewRereview({
            rootDir: ROOT,
            repo: repoPath,
            prNumber,
            targetRevisionRef: subject.headSha,
            reason: `auto-refresh: posted review on stale head ${existing.reviewer_head_sha.slice(0, 12)}; current head is ${subject.headSha.slice(0, 12)}`,
          });
          if (refreshResult.triggered) {
            console.log(
              `[watcher] auto-refresh stale posted review for ${repoPath}#${prNumber}: ` +
                `${existing.reviewer_head_sha.slice(0, 12)} → ${subject.headSha.slice(0, 12)}`
            );
            // Re-read the row so the rest of the iteration sees the
            // reset state; fall through to the spawn path below
            // (status is now 'pending' and the CAS will claim it).
            existing = stmtGetReviewRow.get(repoPath, prNumber);
          }
        } catch (err) {
          console.error(
            `[watcher] auto-refresh for ${repoPath}#${prNumber} failed:`,
            err?.message || err
          );
        }
      }

      if (existing?.review_status === 'posted') {
        const runPostedReviewHandler = async ({ preparedCandidate = null } = {}) => {
          await waitForReviewerHandoff(repoPath, prNumber);
          return handlePostedReviewRow({
          preparedCandidate,
          rootDir: ROOT,
          repoPath,
          prNumber,
          existing,
          subjectRef: subject.ref,
          currentRevisionRef: subject.ref.revisionRef,
          labelNames: prLabelNames,
          projectGateStatusSafe,
          execFileImpl: execFileAsync,
          operatorSurface,
          domainId,
          branchProtectionCache: mergeAgentCandidateBranchProtectionCache,
        });
        };
        postedReviewHandlers.push({
          repoPath,
          prNumber,
          finalRoundCloserOwned,
          closerTrailerHead: postedReviewHeadMoved && stalePostedReviewCloserSuppression.reason === 'closer-commit-trailer',
          budgetExhaustedCloserOwned: existing.rereview_reason === BUDGET_EXHAUSTED_CLOSURE_REASON,
          // WPS-01: the head this handoff was queued against. The no-progress
          // lane keys its series on (repo, pr, head) so a new push always resets
          // the series and a PR that starts moving is never held back.
          //
          // `subject.headSha`, NOT `entry.headSha`. `entry` is the subjectEntry
          // built in watcher.mjs as `{ subjectRef, subject, prNumber }` (+ a
          // later `current`) -- it carries no `headSha`, so `entry.headSha` is
          // always undefined and this collapses to `null`. That is not inert:
          // `recordNoProgressLaneRun` skips the ledger write on a null head, so
          // the whole no-progress lane silently stops demoting anything and
          // every unadvanceable PR is re-walked at full speed -- the exact
          // starvation this ticket exists to remove. The file uses
          // `subject.headSha` in 29 other places, including the adjacent
          // handoff-context blocks.
          headSha: subject.headSha || null,
          ...(stalePostedReviewCloserSuppression.suppressed
            ? {
                stalledProducerHints: {
                  'verdict-not-settled-success': {
                    exists: false,
                    reason: `auto-refresh-suppressed:${stalePostedReviewCloserSuppression.reason}`,
                    source: finalRoundCloserOwned ? 'comment-only-final-round' : 'head-closer-commit-suppression',
                  },
                },
              }
            : {}),
          run: runPostedReviewHandler,
        });
        return;
      }

      if (watcherDrain.active) {
        if (existing) {
          await projectGateStatusSafe(existing);
        }
        return ['watcher-drain', 'watcher-operator'];
      }

      const rebaseOwner = conflictingRereviewOwner(existing, existing?.reviewer_head_sha);
      if (rebaseOwner && subject.headSha && !subject.terminal) {
        let live;
        try {
          live = await fetchMergeAgentCandidateSnapshot(repoPath, prNumber, { execFileImpl: execFileAsync });
        } catch (error) {
          console.warn(`[watcher] Conflict re-review evidence unavailable for ${repoPath}#${prNumber}@${subject.headSha}: ${error.message}`);
          return;
        }
        if (live.state !== 'OPEN' || live.headRefOid !== subject.headSha) return;
        const sameHead = existing.reviewer_head_sha === live.headRefOid;
        const conflicting = isGithubMergeConflict(live);
        const conflictResolved = live.mergeable === 'MERGEABLE' && !conflicting;
        if (!sameHead || conflictResolved) {
          const refresh = requestReviewRereview({ rootDir: ROOT, db, repo: repoPath, prNumber, conflictResolved,
            preserveBudgets: sameHead, targetRevisionRef: live.headRefOid,
            reason: 'auto-refresh: conflicting re-review head changed or is mergeable.' });
          if (refresh.reason === 'comment-only-verdict-settled' && readDeliveredHead() === live.headRefOid) {
            restoreHammerOwnedReview({ db, repoPath, prNumber, reviewRow: existing,
              reviewedHeadSha: live.headRefOid, headSha: live.headRefOid });
          }
        } else if (conflicting && live.mergeable !== 'UNKNOWN') {
          const { ledger, effectiveRoundBudget } = resolveRemediationBudget();
          const owner = rebaseOwner === 'hammer' ? rebaseOwner
            : selectRebaseOwner(live.headRefOid, ledger.completedRoundsForPR, effectiveRoundBudget);
          if (owner !== rebaseOwner) {
            const changed = db.prepare(`UPDATE reviewed_prs SET failure_message = '[head-conflicting] hammer'
              WHERE repo = ? AND pr_number = ? AND pr_state = 'open' AND review_status = 'ci-blocked'
                AND reviewer_head_sha = ? AND failure_message = '[head-conflicting] remediator'`)
              .run(repoPath, prNumber, live.headRefOid);
            if (changed.changes !== 1) return;
            existing = stmtGetReviewRow.get(repoPath, prNumber);
            await projectGateStatusSafe(existing);
          }
          await wakeRebaseOwner(owner, existing, live);
        }
        return;
      }

      // CI reconciliation does not need a reviewer seat or a routing decision.
      // A quota hold must never hide a repaired head from the review queue.
      if (existing?.review_status === REREVIEW_CI_BLOCKED_STATUS && !subject.terminal) {
        let ciBlockedRow = stmtGetReviewRow.get(repoPath, prNumber);
        const pendingRevisionRef = subject.ref?.revisionRef || subject.headSha || null;
        try {
          consumeRereviewWakesImpl({
            rootDir: ROOT, repo: repoPath, prNumber, reviewRow: ciBlockedRow,
            currentHeadSha: subject.headSha || pendingRevisionRef,
            subjectTerminal: false, log: console,
          });
        } catch (err) {
          console.error(`[watcher] rereview wake drain for ${repoPath}#${prNumber} failed:`, err?.message || err);
        }
        ciBlockedRow = stmtGetReviewRow.get(repoPath, prNumber);
        if (ciBlockedRow?.review_status !== REREVIEW_CI_BLOCKED_STATUS) return;
        // CIBLOCKSTALE-01: probe the live head on EVERY poll, before hammer
        // ownership, closer suppression or follow-up deferral can retain a
        // stale parking marker. The inspector shares external-CI admission's
        // classifier and excludes our own pending gate.
        const ciGate = await inspectRemediationCiRegression({
          repo: repoPath, prNumber, execFileImpl: execFileAsync,
          env: process.env, log: console, cfg: domainAdapterSet?.domainConfig,
        });
        const currentHeadSha = subject.headSha || pendingRevisionRef;
        const checkedCurrentHead = Boolean(currentHeadSha && ciGate.headSha &&
          String(ciGate.headSha) === String(currentHeadSha));
        if (checkedCurrentHead && ciGate.state === 'green') {
          const refreshResult = requestReviewRereview({
            rootDir: ROOT, db, repo: repoPath, prNumber,
            targetRevisionRef: pendingRevisionRef,
            reason: `auto-refresh: ci-blocked current head ${currentHeadSha} has green external CI.`,
          });
          ciBlockedRow = stmtGetReviewRow.get(repoPath, prNumber);
          if (refreshResult.triggered) {
            console.log(`ci-blocked released: head ${currentHeadSha} green`);
          }
          // Re-enter normal FIFO discovery next poll. A release is not a
          // priority wake or an inline reviewer claim.
          await projectGateStatusSafe(ciBlockedRow);
          return;
        }
        // Red/pending heads remain unclaimable. Rebind a moved head only when
        // the CI response confirms the discovery snapshot, so old-head CI can
        // neither release nor pin the row. Unknown/racing responses retry next poll.
        const recheck = stmtMarkRereviewCiBlockedRecheck.run(
          new Date().toISOString(), checkedCurrentHead ? currentHeadSha : null,
          checkedCurrentHead ? pendingRevisionRef : null,
          repoPath, prNumber, ciBlockedRow.reviewer_head_sha ?? null,
        );
        ciBlockedRow = stmtGetReviewRow.get(repoPath, prNumber);
        if (!checkedCurrentHead || recheck.changes !== 1) {
          await projectGateStatusSafe(ciBlockedRow);
          return;
        }
        const activeFollowUp = shouldDeferReviewForActiveFollowUp({
          rootDir: ROOT, repo: repoPath, prNumber, currentRevisionRef: pendingRevisionRef,
        });
        if (activeFollowUp.defer) {
          console.log(
            `[watcher] Deferring CI-blocked hammer for ${repoPath}#${prNumber}: active follow-up job` +
              (activeFollowUp.jobId ? ` ${activeFollowUp.jobId}` : '') +
              ` is ${activeFollowUp.latestJobStatus}`
          );
          await projectGateStatusSafe(ciBlockedRow);
          return;
        }
        const hammerRoute = await maybeRouteCiBlockedToHammer({
          ciAdmission: { hammerOwner: true, reason: 'ci-blocked-owner-reconcile', ciGate },
          rootDir: ROOT, db, repoPath, prNumber, existing: ciBlockedRow,
          subjectRef: subject.ref, currentRevisionRef: pendingRevisionRef,
          labelNames: prLabelNames, execFileImpl: execFileAsync,
        });
        if (!hammerRoute?.prTerminal) await projectGateStatusSafe(ciBlockedRow);
        return;
      }

      if (domainId === 'code-pr') {
        const reconciled = await resolveBuilderProvenanceRoutingAsync(subject, {
          repo: repoPath, prNumber, rootDir: ROOT,
          ...(ctx.readBuilderProvenance ? { readProvenance: ctx.readBuilderProvenance } : {}),
        });
        if (reconciled.deferClaim) {
          console.warn(`[watcher] builder provenance read failed for ${repoPath}#${prNumber}; deferring claim until next tick`);
          return ['builder-provenance-unavailable', 'watcher'];
        }
        subject = reconciled.subject;
      }
      let crossModelWaiverReason = null;
      // GEMINIREMEDIATE-01: a PR gemini has remediated is never reviewed by gemini.
      let baseRoute = routeSubject(subject, {
        domainId,
        geminiReviewerMode: 'off',
        excludedReviewerModels: [...new Set([
          ...geminiRemediatedReviewerExclusions({ rootDir: ROOT, repo: repoPath, prNumber }),
          ...(tenureReviewRequired ? ['codex', 'claude', 'gemini', 'grok']
            .filter(model => !tenureReviewerAllowed(prTenure, model)) : []),
        ])],
      });
      // CFG-02 round-1 review B3 fix (2026-05-30): routeSubject can now
      // return a tagged `configBroken: true` sentinel when a runtime
      // edit to config.yaml violates the strict schema (instead of
      // throwing and aborting the whole tick). Skip this PR with a
      // loud log so the operator sees the bad config and fixes it;
      // the boot-time validator (validateDefaultReviewerRouteConfig)
      // would have caught the same edit at daemon restart, so this
      // path is the runtime-edit-during-tick fallback.
      if (baseRoute && baseRoute.configBroken) {
        console.warn(
          `[watcher] routeSubject returned config-broken for ${repoPath}#${prNumber}: ` +
          `${baseRoute.error?.message || baseRoute.error || 'unknown config error'} — ` +
          `skipping this PR for the tick; fix the config and restart the watcher to recover`
        );
        return ['reviewer-route-config-broken', 'watcher-operator'];
      }
      if (!baseRoute) {
        if (!existing) {
          stmtCreateReviewRow.run(
            repoPath,
            prNumber,
            domainId,
            subject.ref.subjectExternalId,
            subject.ref.revisionRef || subject.headSha || null,
            new Date().toISOString(),
            'malformed-title',
            'open',
            null,
            'pending',
            JSON.stringify(Array.isArray(subject.labels) ? subject.labels : [])
          );
        }

        const unroutableBot = isUnroutableBotAuthor(subject.authorRef);

        // ASR-04: the "fix your title" notice is for an author who CAN fix it.
        // Dependabot owns its own titles and retitling would break its update
        // flow, so posting the notice — and raising the MALFORMED_PR_TITLE
        // signal behind it — asserts a defect that does not exist and pages on
        // it. That was already the category error MAL-01 named; now that the bot
        // PR has somewhere real to go, the false alarm goes with it.
        //
        // Kill-switch case excepted: with the route off, a bot PR really is
        // stuck, and suppressing the only signal that says so would make the
        // rollback lever silent.
        if (!unroutableBot || !argusRouteEnabled) {
          await signalMalformedTitleFailure(octokit, {
            repoPath,
            owner,
            repo,
            prNumber,
            prTitle,
            revisionRef: subject.ref.revisionRef,
            rootDir: ROOT,
          });
        }

        // Malformed titles are terminal in watcher state to avoid ambiguous
        // retitle retries. A bot PR is NOT: `argusOutcome.queued` means a
        // security review for this exact head is on the queue, so the row is
        // recorded as routed, not as finished. When the enqueue could not be
        // confirmed this tick the disposition writes nothing at all and the row
        // stays live for the next one — never terminal, which is the bug.
        const failureAt = new Date().toISOString();
        const disposition = markUnroutableTitleDisposition({
          prTitle,
          failureAt,
          repoPath,
          prNumber,
          unroutableBot,
          argusRouteEnabled,
          argusSecurityQueued: argusOutcome?.queued === true,
          argusReasonSummary: argusOutcome?.summary || '',
        });
        if (disposition === 'deferred') {
          console.warn(
            `[watcher] argus security route has not confirmed a queued review for ` +
              `${repoPath}#${prNumber} (${argusOutcome?.outcome || 'no-result'}); ` +
              'leaving the row non-terminal and retrying on the next tick'
          );
        }
        // Store normalized label names in reviewed_prs.labels_json. Readers
        // still accept the older GitHub label-object shape for historical rows.
        if (!holdObservationFailed && subject.labelsKnown !== false) stmtUpdateReviewLabels.run(JSON.stringify(Array.isArray(subject.labels) ? subject.labels : []), repoPath, prNumber);
        await projectGateStatusSafe(stmtGetReviewRow.get(repoPath, prNumber));
        if (disposition === 'deferred') return ['argus-security-enqueue-unconfirmed', 'argus'];
        return;
      }
      // GMW-02 — layer the gemini always-on / fallback third-reviewer selection
      // on top of the resolved cross-model baseRoute using the same effective
      // route helper exported to operator surfaces, then let the existing
      // reviewer-timeout fallback apply on the (possibly gemini-pinned) result.
      // The integrity hard guard inside the effective helper also strips any
      // gemini-on-gemini route that an operator `roles.reviewer=gemini` pin
      // could otherwise produce.
      const geminiModeResolution = resolveGeminiReviewerModeForWatcher({ env: process.env });
      const geminiCooldown = readReviewerGeminiQuotaCooldown({ rootDir: ROOT, adapter: domainReviewerRuntimeAdapter || reviewerRuntimeState.adapter });
      const geminiReviewerMode = geminiCooldown ? 'off' : geminiModeResolution.mode;
      console.log(
        `[watcher] gemini-mode resolved=${geminiReviewerMode} ` +
          `source=${geminiCooldown ? 'quota-cooldown' : geminiModeResolution.source || 'unknown'} ` +
          (geminiCooldown?.identities
            ? `identities=${geminiCooldown.identities.map(({ user, resetAt }) => `${user}:${resetAt}`).join(',')} `
            : geminiCooldown ? `resetAt=${geminiCooldown.resetAt} ` : '') +
          `topPath=${geminiModeResolution.topPath || '<unknown>'}`
      );
      if (geminiModeResolution.error) {
        console.error(
          `[watcher] gemini reviewer-mode resolve failed for ${repoPath}#${prNumber}: ` +
            `${geminiModeResolution.error?.message || geminiModeResolution.error}; ` +
            `fail-closed to reviewer.gemini.mode=off`
        );
      }
      baseRoute = await applyReviewerArm({ baseRoute, domainId, repoPath, prNumber,
        reviewerMode: geminiReviewerMode,
        routeTable: domainAdapterSet.routeTable,
        primaryReviewerQuotaCapped: geminiReviewerMode === 'fallback'
          && primaryReviewerQuotaCappedForRow(existing, { expectedReviewerModel: baseRoute.reviewerModel }),
      });
      let geminiBaseRoute = applyReviewerArmEffectiveRoute({
        builderClass: baseRoute.builderClass,
        baseRoute,
        mode: geminiReviewerMode,
        primaryReviewerQuotaCapped:
          geminiReviewerMode === 'fallback'
            ? primaryReviewerQuotaCappedForRow(existing, {
                expectedReviewerModel: baseRoute.reviewerModel,
              })
            : false,
        routeTable: baseRoute.routeTable,
      });
      if (geminiBaseRoute.geminiReviewerSelection) {
        console.log(
          `[watcher] reviewer-preference ${repoPath}#${prNumber} → gemini ` +
            `(${geminiBaseRoute.geminiReviewerSelection.reason}; mode=${geminiReviewerMode}; ` +
            `mode-source=${geminiModeResolution.source || 'unknown'}; ` +
            `replaced reviewer=${geminiBaseRoute.geminiReviewerSelection.replacedReviewerModel})`
        );
      } else if (geminiBaseRoute.reviewerReassignment) {
        console.log(
          `[watcher] reviewer-reassignment ${repoPath}#${prNumber}: ` +
            `${geminiBaseRoute.reviewerReassignment.from} -> ${geminiBaseRoute.reviewerReassignment.to} ` +
            `(${geminiBaseRoute.reviewerReassignment.reason}; mode=${geminiReviewerMode})`
        );
      } else if (geminiBaseRoute.geminiIntegrityGuard) {
        console.warn(
          `[watcher] reviewer-integrity-guard ${repoPath}#${prNumber}: blocked gemini from ` +
            `reviewing a ${geminiBaseRoute.geminiIntegrityGuard.builderClass}-built PR; ` +
            `fell back to reviewer=${geminiBaseRoute.geminiIntegrityGuard.fellBackTo}`
        );
      }
      const grokModeResolution = resolveGrokReviewerModeWithSource({ env: process.env });
      const grokReviewerMode = grokModeResolution.mode;
      if (domainId === 'code-pr') geminiBaseRoute = applyGrokReviewerRoute({
        builderClass: baseRoute.builderClass, baseRoute: geminiBaseRoute, mode: grokReviewerMode,
        primaryReviewerQuotaCapped: primaryReviewerQuotaCappedForRow(existing, {
          expectedReviewerModel: geminiBaseRoute.reviewerModel,
        }),
      });
      if (grokModeResolution.error) console.error(
        `[watcher] grok reviewer-mode resolve failed; fail-closed to off: ${grokModeResolution.error.message}`
      );
      if (geminiBaseRoute.grokReviewerSelection) console.log(
        `[watcher] reviewer-preference ${repoPath}#${prNumber} → grok ` +
        `(${geminiBaseRoute.grokReviewerSelection.reason}; mode=${grokReviewerMode}; ` +
        `mode-source=${grokModeResolution.source}; ` +
        `replaced reviewer=${geminiBaseRoute.grokReviewerSelection.replacedReviewerModel})`
      );
      // AFH-04 — ordered reviewer fallback (codex → gemini → claude LAST RESORT)
      // on the AFH-02 soft/hard provider-grounding signal. The read is memoized
      // per tick and fail-open: an unavailable/unreadable `hq fleet quota status
      // --json` yields a snapshot with `available: false`, which leaves the
      // configured primary/gemini route untouched. The local Claude bridge probe
      // is keyed by the configured operator/admin UID resolved here, not guessed
      // inside the module-scope cache. It can never throw here.
      let afhGrounding = null;
      const emitCacheEvent = (event) => emitReviewCacheLatencyEvent(event);
      {
        const readAfhGrounding = typeof getAfhReviewerGroundingForTick === 'function'
          ? getAfhReviewerGroundingForTick
          : defaultAfhReviewerGroundingForTick;
        let groundingProbeKey = 'quota-only';
        try {
          const claudeRuntimeProbeUid = await resolveClaudeRuntimeProbeUidForWatcher({
            execFileImpl: execFileAsync,
            env: process.env,
            logger: console,
          });
          groundingProbeKey = claudeRuntimeProbeUid === null
            ? 'quota-only'
            : `claude-runtime-uid:${claudeRuntimeProbeUid}`;
          afhGrounding = await readAfhGrounding(
            claudeRuntimeProbeUid === null ? {} : { claudeRuntimeProbeUid }
          );
          const previousAfhGrounding = previousAfhGroundingByProbeKey.get(groundingProbeKey) || null;
          const groundingInvalidation = invalidationReasonForGrounding(previousAfhGrounding, afhGrounding);
          if (groundingInvalidation) invalidateReviewerRouteCache(groundingInvalidation, console, emitCacheEvent);
          previousAfhGroundingByProbeKey.set(groundingProbeKey, afhGrounding);
        } catch (err) {
          afhGrounding = null;
          previousAfhGroundingByProbeKey.set(groundingProbeKey, null);
          console.warn(
            `[watcher] afh-reviewer-grounding read failed for ${repoPath}#${prNumber}: ` +
              `${err?.message || err}; failing open to the configured reviewer route`
          );
        }
      }
      const blockedCodexCorporate = () => Boolean(readCorporateCodexQuotaCooldown(ROOT));
      const refreshCodexAccount = () => codexReviewerAccountForGrounding(afhGrounding, {
        corporateExhausted: blockedCodexCorporate(),
      });
      if (afhGrounding?.codexAccountSelection) afhGrounding = {
        ...afhGrounding, codexAccountSelection: refreshCodexAccount(),
      };
      const blockedClaudeWorkerClasses = () => readCorporateClaudeQuotaCooldown(ROOT)
        ? ['claude-reviewer-corp'] : [];
      const refreshClaudeAccount = (selection = afhGrounding?.claudeAccountSelection) => {
        if (afhGrounding?.staleIfError) {
          return { ...selection, hold: true, reason: 'claude-account-evidence-unknown' };
        }
        if (selection?.pooled) return selection;
        if (!blockedClaudeWorkerClasses().length) return selection;
        if (selection?.provider && reviewerCredentialKey('claude', selection.provider) === 'claude') return selection;
        if (afhGrounding?.staleIfError || !afhGrounding?.claudeAccountSnapshot) {
          return { ...selection, hold: true, reason: 'claude-account-evidence-unknown' };
        }
        return selectClaudeAccountLaneFromSnapshot(afhGrounding.claudeAccountSnapshot, {
          workerClass: 'claude-reviewer', model: afhGrounding.claudeAccountModel,
          blockedWorkerClasses: blockedClaudeWorkerClasses(),
        });
      };
      if (afhGrounding?.claudeAccountSelection) afhGrounding = {
        ...afhGrounding, claudeAccountSelection: refreshClaudeAccount(),
      };
      const geminiPoolAvailability = await readReviewerGeminiPoolAvailability({
        adapter: domainReviewerRuntimeAdapter || reviewerRuntimeState.adapter,
      });
      if (geminiPoolAvailability) afhGrounding = { ...afhGrounding, geminiPoolAvailability };
      const afhSelection = applyAfhReviewerRouteForAttempt({
        subject,
        baseRoute: geminiBaseRoute,
        grounding: afhGrounding,
        geminiReviewerMode,
        grokReviewerMode,
        routeTable: baseRoute.routeTable,
      });
      const afhBaseRoute = afhSelection.route;
      if (afhSelection.decision.applied) {
        emitCacheEvent({
          event: 'fallback_route',
          cache: 'reviewer-route',
          repo: repoPath,
          prNumber,
          headSha: subject.headSha || subject.ref?.revisionRef || null,
          fromReviewerModel: afhSelection.decision.fromReviewerModel,
          toReviewerModel: afhSelection.decision.toReviewerModel,
          reason: afhSelection.decision.reason,
        });
        console.warn(
          `[watcher] reviewer-selection ${repoPath}#${prNumber} ` +
            `${describeAfhReviewerFallback(afhSelection.decision)}`
        );
      }
      let route = selectReviewerRouteForAttempt({
        subject,
        baseRoute: afhBaseRoute,
        rootDir: ROOT,
        repoPath,
        prNumber,
        currentRow: existing,
        headSha: subject.headSha || subject.ref?.revisionRef || null,
        afhGrounding,
        emitCacheEvent,
      });
      const preferredReviewerModel = route.reviewerModel;
      if (route.quotaBlocked && logReviewerQuotaBlock({ repoPath, prNumber, route })) {
        retainWakeForCapacity();
        return ['reviewer-quota-blocked', 'watcher'];
      }
      const getClaudeAccountSelection = () => refreshClaudeAccount(route.claudeAccountSelection || afhGrounding?.claudeAccountSelection);
      let depthSpillReserved = false;
      let dispatchHasPriorPostedReview;
      let depthPassKind;
      const getDispatchHasPriorPostedReview = () => {
        dispatchHasPriorPostedReview ??=
          entry.hasPriorPostedReview ?? Boolean(stmtHasPostedReview.get(repoPath, prNumber));
        return dispatchHasPriorPostedReview;
      };
      const getDepthPassKind = () => {
        depthPassKind ??= reviewerDispatchPassKind({
          current: existing,
          hasPriorPostedReview: getDispatchHasPriorPostedReview(),
        });
        return depthPassKind;
      };

      // RWF-01: review-dispatch worker-class fallback (quota trigger)
      // RSP-01: plus the queue-depth trigger, when the break-glass lever is
      // armed and this tick still has spill budget. Depth routing is deferred
      // until pool admission confirms Gemini saturation in its live lane order.
      // `depthPressure()` is
      // `{ engaged: false }` on every host that has not armed it, which makes
      // the resolver take its pre-RSP-01 path unchanged.
      // RPL-07: plus the operator burst lease, scoped to this subject's repo and
      // (optionally) its pack. `pressure()` is `{ engaged: false }` whenever no
      // lease is active or this subject is out of its scope, which is every
      // subject on a host with no lease.
      async function applyWorkerFallback(depthPressure = null) {
        const reviewerAuthorClass = subject.builderClass || route.builderClass;
        const primaryReviewerWorkerClass = reviewerWorkerClassForRoute(route);
        const discoveryDepthEngaged = ['first-pass', 'rereview'].some(
          (kind) => firstPassSpilloverController?.depthPressure?.(kind)?.engaged,
        );
        let fallbackWorkerClasses;
        if (depthPressure?.reason === 'review-max-wait') {
          const spillModel = route.geminiReviewerSelection?.replacedReviewerModel
            || (reviewerAuthorClass === 'codex' ? 'claude' : 'codex');
          if (routeExcludesReviewer(route, spillModel)) {
            return { fellBack: false, reason: 'spill-target-excluded' };
          }
          fallbackWorkerClasses = [spillModel === 'claude' ? 'claude-code' : spillModel];
        } else {
          fallbackWorkerClasses = reviewWorkerClassFallback(process.env)
            .filter((workerClass) => !routeExcludesReviewer(route, workerClass));
        }
        let cascadeState;
        const rwfDecision = await resolveReviewerWorkerClassWithFallback({
          reviewerRuntimeAdapter: domainReviewerRuntimeAdapter || reviewerRuntimeState.adapter,
          authorClass: reviewerAuthorClass,
          primary: primaryReviewerWorkerClass,
          fallbackWorkerClasses,
          discretionarySpillRefusal: ({ reviewerModel, codexBrokerProvider }) => {
            cascadeState ??= readCascadeState(ROOT, { repo: repoPath, prNumber });
            return reviewerExecFailureBlocksSpill({
              cascadeState,
              currentRow: existing,
              headSha: subject.headSha || subject.ref?.revisionRef || null,
              reviewerModel,
              codexBrokerProvider,
            }) ? 'spill-target-exec-failure-threshold' : null;
          },
          depthPressure,
          blockedClaudeWorkerClasses: blockedClaudeWorkerClasses(),
          blockedCodexCorporate: blockedCodexCorporate(),
          // Discovery must leave an engaged depth lane on its preferred route
          // until the pool checks saturation. Spending burst here would bypass
          // that check and charge the wrong lever before depth can run.
          burstPressure: depthPressure
            || (discoveryDepthEngaged
              && firstPassSpilloverController?.depthPressure?.(getDepthPassKind())?.engaged)
            ? null : reviewerBurstController?.pressure?.({
            repo: repoPath,
            // Thunk: only a repo-in-scope, pack-scoped lease ever pays for this.
            packTokens: () => packTokensForSubject({
              labels: prLabelNames,
              linearTicketId,
              title: prTitle,
              branch: subject.headRefName || '',
            }),
          }) ?? null,
          execFileImpl: execFileAsync,
          fleetQuotaStatus: afhGrounding?.fleetQuotaStatus,
          ...(reviewerFleetQuotaStatusCache
            ? {
                fleetQuotaStatusCache: reviewerFleetQuotaStatusCache,
                fleetQuotaStatusCacheTtlMs: Infinity,
              }
            : {}),
        });

        if (rwfDecision.quotaBlocked) {
          route = { ...route, quotaBlocked: true, quotaGrounding: rwfDecision.quotaGrounding };
        } else if (route.quotaBlocked) {
          route = { ...route, quotaBlocked: false, quotaGrounding: null };
        }
        if (rwfDecision.reason === 'fleet-quota-status-unavailable') {
          console.warn(
            `[watcher] review-worker-class-fallback-fail-open repo=${repoPath} pr=${prNumber} ` +
            `source=quota-status error=${JSON.stringify(rwfDecision.error || '')}`
          );
        }

        // Account admission also applies when Claude remains the primary route.
        if (!rwfDecision.fellBack && ['claude', 'codex'].includes(route.reviewerModel)) {
          route = applyReviewerWorkerClassFallbackToRoute({ route, decision: rwfDecision }).route;
        }
        if (rwfDecision.fellBack) {
          const appliedFallback = applyReviewerWorkerClassFallbackToRoute({
            route,
            decision: rwfDecision,
            reviewerRouteByModel: REVIEWER_ROUTE_BY_MODEL,
            authorClass: reviewerAuthorClass,
          });
          if (appliedFallback.applied) {
            const previousRoute = route;
            const selected = appliedFallback.route;
            if (['queue-depth-pressure', 'review-max-wait', 'burst-lease-pressure'].includes(rwfDecision.reason)
              && ['claude', 'codex'].includes(selected.reviewerModel)) {
              // The spill decision uses discovery evidence. Recheck the selected
              // account before reserving spill capacity or claiming a review.
              const quota = await readReviewerQuotaDecision({
                reviewerModel: selected.reviewerModel,
                codexBrokerProvider: selected.codexBrokerProvider,
                claudeBrokerProvider: refreshClaudeAccount(selected.claudeAccountSelection || afhGrounding?.claudeAccountSelection)?.provider,
              }).catch(() => null);
              if (quota?.quotaReason === 'quota-unverifiable-credit-capable') {
                const { decision, route: recovered } = applyAfhReviewerRouteForAttempt({
                  subject, baseRoute: selected,
                  grounding: afhGrounding, geminiReviewerMode, grokReviewerMode, routeTable: baseRoute.routeTable,
                  quotaProbeUnavailable: true,
                });
                if (decision.applied) {
                  // The pool will size the final route, including any Gemini
                  // seat, on its next capacity check.
                  route = {
                    ...recovered, reviewerWorkerClass: undefined, workerClass: undefined,
                    reviewWorkerClassFallback: undefined,
                  };
                  console.warn(`[watcher] reviewer-admission ${repoPath}#${prNumber} ${describeAfhReviewerFallback(decision)}`);
                  return { ...rwfDecision, fellBack: false, reason: decision.reason };
                }
                console.warn(`[watcher] reviewer-admission ${repoPath}#${prNumber} declined=${selected.reviewerModel} `
                  + `state=probe-error preferred=${route.reviewerModel} afh_reason=${decision.reason}`);
                return { ...rwfDecision, fellBack: false, reason: 'quota-probe-unavailable' };
              }
            }
            // Pressure is only a snapshot. Another PR in this poll can consume
            // the last unit before this one commits its fallback route.
            const burstAdmitted = rwfDecision.reason !== 'burst-lease-pressure'
              || reviewerBurstController?.recordBurstAdmission?.({
                repo: repoPath,
                prNumber,
                headSha: subject.headSha || subject.ref?.revisionRef || null,
                fromWorkerClass: rwfDecision.from,
                toWorkerClass: rwfDecision.to,
              }) === true;
            if (!burstAdmitted) {
              console.warn(
                `[watcher] review-worker-class-fallback-skipped repo=${repoPath} pr=${prNumber} ` +
                'reason=burst-review-cap-exhausted'
              );
            } else {
              route = appliedFallback.route;
              // Charge the depth lever's budget/cost ledger only for a spill that
              // really landed on a route — the operator is owed the number of
              // non-primary reviews the lever BOUGHT, not the number it attempted.
              if (rwfDecision.reason === 'review-max-wait') {
                console.warn(`[watcher] review-wait-spill repo=${repoPath} pr=${prNumber} `
                  + `pass_kind=${getDepthPassKind()} wait_seconds=${depthPressure.waitSeconds} to=${rwfDecision.to}`);
              }
              if (['queue-depth-pressure', 'review-max-wait'].includes(rwfDecision.reason)) {
                depthSpillReserved = firstPassSpilloverController?.recordSpill?.({
                  repo: repoPath,
                  prNumber,
                  fromWorkerClass: rwfDecision.from,
                  toWorkerClass: rwfDecision.to,
                  passKind: getDepthPassKind(),
                  reason: rwfDecision.reason,
                  waitSeconds: Math.max(0, Date.now() - Date.parse(current?.head_wait_started_at || current?.rereview_requested_at || current?.reviewed_at)) / 1000,
                }) === true;
              }
              if (['queue-depth-pressure', 'review-max-wait'].includes(rwfDecision.reason) && !depthSpillReserved) {
                route = previousRoute;
                return { ...rwfDecision, fellBack: false, reason: 'spill-budget-exhausted' };
              }
              console.warn(
                `[watcher] review-worker-class-fallback repo=${repoPath} pr=${prNumber} ` +
                `from=${rwfDecision.from} to=${rwfDecision.to} reason=${rwfDecision.reason} ` +
                `primaryState=${rwfDecision.primaryState}` +
                (rwfDecision.queueDepth === undefined
                  ? ''
                  : ` queueDepth=${rwfDecision.queueDepth} queueDepthThreshold=${rwfDecision.queueDepthThreshold}`) +
                (rwfDecision.burstLeaseId === undefined
                  ? ''
                  : ` burstLeaseId=${rwfDecision.burstLeaseId} burstSlots=${rwfDecision.burstSlots}`)
              );
            }
          } else {
            console.warn(
              `[watcher] review-worker-class-fallback-skipped repo=${repoPath} pr=${prNumber} ` +
              `workerClass=${rwfDecision.workerClass} reason=${appliedFallback.reason}`
            );
          }
        }

        return rwfDecision;
      }
      await applyWorkerFallback();
      if (logReviewerQuotaBlock({ repoPath, prNumber, route })) {
        retainWakeForCapacity();
        return ['reviewer-quota-blocked', 'watcher'];
      }

      if (route.reviewerModelFallback) {
        console.warn(
          `[watcher] reviewer-model-fallback repo=${repoPath} pr=${prNumber} ` +
            `head=${route.reviewerModelFallback.headSha || '<unknown>'} ` +
            `from=${route.reviewerModelFallback.fromReviewerModel} ` +
            `to=${route.reviewerModelFallback.toReviewerModel} ` +
            `class=${route.reviewerModelFallback.failureClass} ` +
            `count=${route.reviewerModelFallback.failureCount}/${route.reviewerModelFallback.threshold} ` +
            `reason=${route.reviewerModelFallback.reason}`
        );
        recordReviewerModelFallbackForAlert({
          repoPath,
          prNumber,
          fallback: route.reviewerModelFallback,
          log: console,
        });
      } else if (route.reviewerModelFallbackSkipped) {
        console.warn(
          `[watcher] reviewer-model-fallback-skipped repo=${repoPath} pr=${prNumber} ` +
            `head=${route.reviewerModelFallbackSkipped.headSha || '<unknown>'} ` +
            `model=${route.reviewerModelFallbackSkipped.fromReviewerModel} ` +
            `class=${route.reviewerModelFallbackSkipped.failureClass} ` +
            `count=${route.reviewerModelFallbackSkipped.failureCount}/${route.reviewerModelFallbackSkipped.threshold} ` +
            `reason=${route.reviewerModelFallbackSkipped.reason}`
        );
      }

      function updateCrossModelWaiverReason() {
        crossModelWaiverReason = route.afhReviewerFallback?.lastResort
          && route.afhReviewerFallback.toReviewerModel === route.reviewerModel
          ? (
              `AFH last-resort reviewer fallback switched reviewer=${route.afhReviewerFallback.fromReviewerModel} ` +
              `to reviewer=${route.afhReviewerFallback.toReviewerModel} because every cross-model reviewer ` +
              `(including gemini) is grounded (${route.afhReviewerFallback.reason}); ` +
              `reviewer=${route.afhReviewerFallback.toReviewerModel} matches builder=${route.builderClass}, ` +
              'so the cross-model guarantee is waived until a provider recovers.'
            )
          : route.timeoutFallback?.toReviewerModel === route.reviewerModel
          ? (
              `reviewer-timeout fallback switched reviewer=${route.timeoutFallback.fromReviewerModel} ` +
              `to reviewer=${route.timeoutFallback.toReviewerModel} after ` +
              `${route.timeoutFallback.timeoutFailures} timeout failures; ` +
              (route.timeoutFallback.sameModelAsBuilder
                ? `reviewer=${route.timeoutFallback.toReviewerModel} matches builder=${route.timeoutFallback.builderClass}, so cross-model guarantee is waived for this recovery pass.`
                : 'cross-model guarantee remains intact for this recovery pass.')
            )
          : route.reviewWorkerClassFallback?.lastResort
          ? (
              `review-worker-class fallback switched worker=${route.reviewWorkerClassFallback.fromWorkerClass} ` +
              `to worker=${route.reviewWorkerClassFallback.toWorkerClass} because the selected reviewer was ` +
              `grounded (${route.reviewWorkerClassFallback.reason}); reviewer=${route.reviewerModel} ` +
              `matches builder=${route.builderClass}, so the cross-model guarantee is waived for this recovery pass.`
            )
          : describeCrossModelReviewWaiver(
              route.builderClass,
              route.reviewerModel,
              process.env
            );
        if (crossModelWaiverReason) {
          console.warn(
            `[watcher] cross-model-review-waived repo=${repoPath} pr=${prNumber} ${crossModelWaiverReason}`
          );
        }
      }
      updateCrossModelWaiverReason();

      // The stale-drift check already ran at the top of the per-PR loop.

      let liveLabels = null;
      const preRoutingUpdateRow = existing;
      if (!existing || (existing.reviewer === '' && !existing.rereview_requested_at && !pendingReviewIntent())) {
        liveLabels = await fetchLivePRLabels(octokit, {
          owner,
          repo,
          prNumber,
        });
        if (liveLabels) {
          const fastMergeDecision = fastMergeDecisionFromLabels(liveLabels);
          const duplicateFamilyHeld = labelsContainDuplicateFamilyHold(liveLabels);
          if (fastMergeDecision.hasFastMergeLabel && !fastMergeDecision.hasVeto && !duplicateFamilyHeld) {
            const authorizedHeadSha = await fetchLivePRHeadSha({
              owner,
              repo,
              prNumber,
              fallbackHeadSha: subject.headSha || null,
            });
            const timelineAuthorization = authorizedHeadSha
              ? await fetchFastMergeAuthorizationFromTimeline(octokit, {
                owner,
                repo,
                prNumber,
                liveHeadSha: authorizedHeadSha,
                allowedLabelNames: fastMergeDecision.labelNames.filter(
                  (name) => Object.prototype.hasOwnProperty.call(FAST_MERGE_CATEGORY_BY_LABEL, name)
                ),
              })
              : null;
            const changedFiles = authorizedHeadSha && timelineAuthorization
              && timelineAuthorization.authorizedHeadSha === authorizedHeadSha
              ? await fetchFastMergeChangedFiles(octokit, {
                owner,
                repo,
                prNumber,
                withApiTelemetry,
              })
              : null;
            const shapeCheck = changedFiles
              ? evaluateFastMergeDiffShape(changedFiles, fastMergeDecision.categories)
              : null;
            if (
              authorizedHeadSha
              && timelineAuthorization
              && timelineAuthorization.authorizedHeadSha === authorizedHeadSha
              && shapeCheck
              && !shapeCheck.ok
            ) {
              const authorizedAt = timelineAuthorization.authorizedAt;
              writeFastMergeAuditEntry(ROOT, {
                action: 'would-have-skipped-shape-mismatch',
                repo: repoPath,
                prNumber,
                categories: fastMergeDecision.categories,
                labels: liveLabels,
                changedFiles: shapeCheck.files,
                shapeCheck,
                authorizedHeadSha,
                authorizedAt,
                skippedAt: null,
              });
              console.log(
                `[watcher] Fast-merge labels present for ${repoPath}#${prNumber} but diff shape failed (${shapeCheck.reason}); using normal review path`
              );
            } else if (
              authorizedHeadSha
              && timelineAuthorization
              && timelineAuthorization.authorizedHeadSha === authorizedHeadSha
              && shapeCheck?.ok
              && isFastMergeSkipEnabled()
            ) {
              const authorizedAt = timelineAuthorization.authorizedAt;
              const skippedAt = new Date().toISOString();
              const auditEntry = buildFastMergeAuditEntry({
                action: 'skipped',
                repo: repoPath,
                prNumber,
                categories: fastMergeDecision.categories,
                labels: liveLabels,
                changedFiles: shapeCheck.files,
                shapeCheck,
                authorizedHeadSha,
                authorizedAt,
                skippedAt,
              });
              const skipped = stmtCreateFastMergeSkippedReviewRow.run(
                repoPath,
                prNumber,
                domainId,
                subject.ref.subjectExternalId,
                authorizedHeadSha || subject.ref.revisionRef || subject.headSha || null,
                skippedAt,
                route.reviewerModel,
                linearTicketId,
                JSON.stringify(liveLabels),
                authorizedHeadSha,
                'pending',
                JSON.stringify(auditEntry),
                null
              );
              if (skipped.changes !== 1) return ['fast-merge-row-changed', 'watcher'];
              try {
                writeFastMergeAuditPayload(ROOT, auditEntry);
                markFastMergeAuditWritten({ repo: repoPath, prNumber });
              } catch (err) {
                markFastMergeAuditError({ repo: repoPath, prNumber, err });
                console.error(
                  `[watcher] fast-merge skip audit write failed for ${repoPath}#${prNumber}: ${err?.message || err}`
                );
              }
              console.log(
                `[watcher] Fast-merge skip for ${repoPath}#${prNumber}: ` +
                  `${fastMergeDecision.categories.join(',')} @ ${authorizedHeadSha.slice(0, 12)}`
              );
              await projectGateStatusSafe(stmtGetReviewRow.get(repoPath, prNumber));
              return;
            } else if (
              authorizedHeadSha
              && timelineAuthorization
              && timelineAuthorization.authorizedHeadSha === authorizedHeadSha
              && shapeCheck?.ok
              && !isFastMergeSkipEnabled()
            ) {
              const authorizedAt = timelineAuthorization.authorizedAt;
              writeFastMergeAuditEntry(ROOT, {
                action: 'would-have-skipped',
                repo: repoPath,
                prNumber,
                categories: fastMergeDecision.categories,
                labels: liveLabels,
                changedFiles: shapeCheck.files,
                shapeCheck,
                authorizedHeadSha,
                authorizedAt,
                skippedAt: null,
              });
              console.log(
                `[watcher] Fast-merge audit-only for ${repoPath}#${prNumber}: ` +
                  `would have skipped ${fastMergeDecision.categories.join(',')} @ ${authorizedHeadSha.slice(0, 12)}`
              );
            } else if (authorizedHeadSha) {
              console.log(
                `[watcher] Fast-merge labels present for ${repoPath}#${prNumber} but authorization or diff shape cannot corroborate the current head; using normal review path`
              );
            }
          }
        }
      }
      if (!existing) {
        stmtCreateReviewRow.run(
          repoPath,
          prNumber,
          domainId,
          subject.ref.subjectExternalId,
          subject.ref.revisionRef || subject.headSha || null,
          new Date().toISOString(),
          route.reviewerModel,
          'open',
          linearTicketId,
          'pending',
          JSON.stringify(Array.isArray(liveLabels) ? liveLabels : (Array.isArray(subject.labels) ? subject.labels : []))
        );
      }

      if (existing?.reviewer === '') {
        stmtAssignDiscoveredReviewer.run(route.reviewerModel, subject.ref.revisionRef || subject.headSha || null,
          liveLabels ? JSON.stringify(liveLabels) : null, repoPath, prNumber, domainId);
      }
      let current = stmtGetReviewRow.get(repoPath, prNumber);
      const pendingRevisionRef = subject.ref?.revisionRef || subject.headSha || null;
      if (current?.review_status === 'failed' && current.reviewer_head_sha &&
          subject.headSha && current.reviewer_head_sha !== subject.headSha && !subject.terminal) {
        try {
          const rearmed = requestReviewRereview({
            rootDir: ROOT, db, repo: repoPath, prNumber,
            targetRevisionRef: pendingRevisionRef,
            expectedFailedHead: current.reviewer_head_sha,
            reason: 'Failed review superseded by a new PR head.',
          });
          if (!rearmed.triggered) {
            console.warn(`[watcher] Failed review re-arm blocked for ${repoPath}#${prNumber}: ${rearmed.reason}`);
            return;
          }
          current = rearmed.reviewRow;
          existing = current;
        } catch (error) {
          console.warn(`[watcher] Failed review re-arm failed for ${repoPath}#${prNumber}: ${error?.message || error}`);
          return;
        }
      }

      // RPL-04: drain this PR's durable rereview wake requests here, in the
      // admission lane, because this is the first point in the tick where the
      // review row and the live head are both known. The drain records what
      // admission found — it never mutates review state, so it cannot claim a
      // row, spawn a reviewer, or re-drive a terminal PR. A request the drain
      // cannot settle stays pending with a named hold reason and is retried on
      // the next tick; ordinary polling remains the fallback either way.
      try {
        consumeRereviewWakesImpl({
          rootDir: ROOT,
          repo: repoPath,
          prNumber,
          reviewRow: current,
          currentHeadSha: pendingRevisionRef,
          subjectTerminal: Boolean(subject.terminal),
          log: console,
        });
      } catch (err) {
        console.error(
          `[watcher] rereview wake drain for ${repoPath}#${prNumber} failed:`,
          err?.message || err
        );
      }
      if (
        current?.review_status === 'pending' &&
        pendingRevisionRef &&
        String(current.revision_ref || '') !== String(pendingRevisionRef) &&
        !isExhaustedHeadVerdictRequested(current, subject.headSha) &&
        !subject.terminal
      ) {
        try {
          const beforeRevisionRef = current.revision_ref || null;
          const refreshResult = requestReviewRereview({
            rootDir: ROOT,
            repo: repoPath,
            prNumber,
            targetRevisionRef: pendingRevisionRef,
            reason:
              `auto-refresh: pending review queued on stale head ` +
              `${beforeRevisionRef ? String(beforeRevisionRef).slice(0, 12) : '<unset>'}; ` +
              `current head is ${String(pendingRevisionRef).slice(0, 12)}`,
          });
          const refreshed = stmtGetReviewRow.get(repoPath, prNumber);
          if (
            refreshResult.status === 'already-pending' &&
            String(refreshed?.revision_ref || '') === String(pendingRevisionRef)
          ) {
            console.log(
              `[watcher] auto-refresh stale pending review for ${repoPath}#${prNumber}: ` +
                `${beforeRevisionRef ? String(beforeRevisionRef).slice(0, 12) : '<unset>'} → ` +
                `${String(pendingRevisionRef).slice(0, 12)}`
            );
          }
        } catch (err) {
          console.error(
            `[watcher] pending review head refresh for ${repoPath}#${prNumber} failed:`,
            err?.message || err
          );
        }
      }
      if (current?.review_status === REREVIEW_CI_BLOCKED_STATUS) {
        await projectGateStatusSafe(current);
        return;
      }
      await projectGateStatusSafe(current);
      const activeFollowUp = shouldDeferReviewForActiveFollowUp({
        rootDir: ROOT,
        repo: repoPath,
        prNumber,
        currentRevisionRef: subject.ref?.revisionRef || subject.headSha || null,
      });
      if (activeFollowUp.defer) {
        console.log(
          `[watcher] Deferring reviewer for ${repoPath}#${prNumber}: active follow-up job` +
            (activeFollowUp.jobId ? ` ${activeFollowUp.jobId}` : '') +
            ` is ${activeFollowUp.latestJobStatus}`
        );
        return;
      }
      const timeoutBudget = reviewerTimeoutBudget(readCascadeState(ROOT, { repo: repoPath, prNumber }), {
        headSha: subject.headSha, row: current,
      });
      if (timeoutBudget.parked) {
        // The existing label-gated exhaustion handoff remains available even
        // for a parked head; parking never grants merge authority itself.
        const handoff = await maybeDispatchReviewerTimeoutExhaustedMergeAgent({
          rootDir: ROOT, repoPath, prNumber, existing: current,
          subjectRef: subject.ref, currentRevisionRef: subject.ref.revisionRef,
          labelNames: prLabelNames, execFileImpl: execFileAsync, operatorSurface, domainId,
        });
        if (handoff.handled) return;
        // Preserve the timeout classifier and claim identity; only settle the
        // failed row observed by discovery, never overwrite a racing live claim.
        const reason = REVIEWER_TIMEOUT_REPEATED_REASON;
        if (current?.review_status === 'failed' && current?.failure_message?.includes(`[${reason}]`)) return;
        const message = String(current?.failure_message || '[reviewer-timeout] Reviewer timed out');
        const parkedMessage = message.includes(`[${reason}]`) ? message
          : `[reviewer-timeout] [${reason}] timeouts=${timeoutBudget.count}/${timeoutBudget.limit}; reviewer build=${timeoutBudget.reviewerBuildId}\n${message}`;
        const parked = db.prepare(`UPDATE reviewed_prs SET review_status = 'failed', failure_message = ?,
            reviewer_lease_expires_at = NULL, failed_at = COALESCE(failed_at, ?)
          WHERE repo = ? AND pr_number = ? AND review_status IN ('failed', 'pending', 'pending-upstream')
            AND reviewer_head_sha IS ? AND reviewer_session_uuid IS ? AND failure_message IS ?`).run(
          parkedMessage, new Date().toISOString(), repoPath, prNumber, current?.reviewer_head_sha || null,
          current?.reviewer_session_uuid || null, current?.failure_message || null,
        );
        if (parked.changes === 1) {
          markWatcherSpawnDecision({ repo: repoPath, pr_number: prNumber, decision: reason,
            failure_class: reason, reviewer_head_sha: subject.headSha });
          await parkExhaustedReview({ rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha,
            reason, operatorReason: reason,
            fingerprint: `${reason}:${timeoutBudget.reviewerBuildId}:${timeoutBudget.rearmAt || ''}`,
            watcherGeneration, deliverAlertFn });
        }
        return;
      }
      const cascadeGate = shouldBackoffReviewerSpawn(ROOT, {
        repo: repoPath,
        prNumber,
        reviewerModel: route.reviewerModel,
      });
      if (cascadeGate.shouldBackoff) {
        markWatcherSpawnDecision({
          repo: repoPath,
          pr_number: prNumber,
          decision: 'cascade-backoff-hold',
          failure_class: cascadeGate.state?.lastFailureClass || null,
          next_retry_after: cascadeGate.state?.nextRetryAfter || null,
        });
        return observeExplicitWait('cascade-backoff-hold');
      }
      const credentialOutagePreflight = shouldPauseReviewerModel(ROOT, reviewerCredentialKey(route.reviewerModel, getClaudeAccountSelection()?.provider), {
        reserve: false,
      });
      if (credentialOutagePreflight.paused) {
        retainWakeForCapacity();
        markWatcherSpawnDecision({
          repo: repoPath,
          pr_number: prNumber,
          decision: 'reviewer-credential-outage-hold',
          failure_class: 'oauth-broken',
          next_retry_after: credentialOutagePreflight.nextProbeAfter ||
            credentialOutagePreflight.state?.nextProbeAt ||
            null,
        });
        return observeExplicitWait('reviewer-credential-outage-hold');
      }
      const cascadeRetryDue = Boolean(cascadeGate.state?.nextRetryAfter) || timeoutBudget.changed;
      const timeoutExhaustionHandoff = await maybeDispatchReviewerTimeoutExhaustedMergeAgent({
        rootDir: ROOT,
        repoPath,
        prNumber,
        existing: current,
        subjectRef: subject.ref,
        currentRevisionRef: subject.ref.revisionRef,
        labelNames: prLabelNames,
        execFileImpl: execFileAsync,
        operatorSurface,
        domainId,
      });
      if (timeoutExhaustionHandoff.handled) {
        return;
      }

      const inTerminalFailure = reviewRowInTerminalFailureState(current, subject?.headSha || null);
      const infraRecoveryClass = inTerminalFailure
        ? infraRecoverableFailureClass(current)
        : null;
      const unknownFailureClass = inTerminalFailure && !infraRecoveryClass
        ? unknownReviewerCommandFailureClass(current)
        : null;
      const reviewPopulationRetryConfig = normalizeReviewPopulationRetryConfig(resolveReviewPopulationRetryConfig());
      // The decision helper consumes an explicit failure. Normalize only after
      // proving the durable row is failed or a same-head lease-released failure.
      const populationRetry = inTerminalFailure && !infraRecoveryClass && !unknownFailureClass
        ? reviewPopulationRetryDecision({ ...current, review_status: 'failed' }, {
          config: reviewPopulationRetryConfig,
          headSha: subject?.headSha || null,
        })
        : { matched: false, retryable: false };
      const unknownFailureAttempts = Number(current?.review_attempts || 0);
      const unknownFailureRetryable = Boolean(
        unknownFailureClass && unknownFailureAttempts < REVIEW_UNKNOWN_FAILURE_MAX_RETRIES
      );
      if (populationRetry.matched && populationRetry.action === 'wait') {
        console.log(
          `[watcher] Holding review-population retry for ${repoPath}#${prNumber}: ` +
            `class=${populationRetry.failureClass} attempts=${populationRetry.attempts}/${populationRetry.maxAttempts}; ` +
            `waiting until ${new Date(populationRetry.waitUntilMs).toISOString()}`
        );
        return observeExplicitWait('review-population-retry-backoff');
      }
      const reviewPopulationRetryable = Boolean(
        populationRetry.matched && populationRetry.action === 'retry'
      );
      if (inTerminalFailure && !infraRecoveryClass && !unknownFailureRetryable && !reviewPopulationRetryable) {
        if (unknownFailureClass) {
          finalizePendingTerminalFailureState(current);
          await parkExhaustedReview({
            rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha,
            reason: `unknown reviewer failure attempts=${unknownFailureAttempts}/${REVIEW_UNKNOWN_FAILURE_MAX_RETRIES}`,
            watcherGeneration, deliverAlertFn,
          });
          return;
        }
        if (populationRetry.matched && populationRetry.action === 'exhausted') {
          finalizePendingTerminalFailureState(current);
          await parkExhaustedReview({
            rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha,
            reason: `${populationRetry.failureClass} attempts=${populationRetry.attempts}/${populationRetry.maxAttempts}`,
            watcherGeneration, deliverAlertFn,
          });
          return;
        }
        finalizePendingTerminalFailureState(current);
        await parkExhaustedReview({
          rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha,
          reason: 'failure is not infrastructure-recoverable; leaving evidence intact',
          watcherGeneration, deliverAlertFn,
        });
        return;
      }
      if (infraRecoveryClass === 'reviewer-command-failed') {
        const reconciliation = await reconcileReviewerCommandFailedBeforeRetry({
          row: current,
          findPostedReview: reviewerCommandFailedReviewProbe,
          markPosted: ({ postedAt, row, postedReview }) => {
            const reviewedHead = String(postedReview?.commit_id || row.reviewer_head_sha || '').trim() || null;
            const changes = stmtMarkReviewerCommandFailedRecoveredPosted.run(
              postedAt,
              reviewedHead,
              row.repo,
              row.pr_number,
              row.reviewer_session_uuid,
              row.reviewer_started_at,
              reviewedHead,
            ).changes;
            if (changes !== 1) {
              const released = stmtReleaseUnsettledPostedReview.run(reviewedHead, row.repo, row.pr_number, row.reviewer_session_uuid);
              const reason = reviewedHead ? 'posted-settlement-claim-mismatch' : 'posted-settlement-missing-reviewed-head';
              console.warn(`[watcher] ${reason} repo=${row.repo} pr=${row.pr_number} `
                + `released_to_pending=${released.changes === 1} source=command-failed-recovery`);
            }
            if (changes === 1) {
              markWatcherReviewHeartbeat({ repo: row.repo, pr_number: row.pr_number, posted_at: postedAt });
            }
            return changes;
          },
          settleRunRecord: ({ sessionUuid, state, settledAt, reason }) => settleDurableReviewerRunState({
            sessionUuid,
            state,
            settledAt,
            reason,
          }),
          resolveReviewerLogin: reviewerBotLogin,
          log: console,
        });
        if (reconciliation.handled) {
          return;
        }
      }
      // A bounce timeout cannot release a live reviewer claim. Confirm exit and
      // reconcile late posts before the infra CAS replaces the original session.
      if (infraRecoveryClass === DAEMON_BOUNCE_FAILURE_CLASS) {
        const bounceRecovery = await reconcileDaemonBounceBeforeRetry({
          row: current,
          rootDir: ROOT,
          findPostedReview: reviewerCommandFailedReviewProbe,
          resolveReviewerLogin: reviewerBotLogin,
          markPosted: ({ row, postedAt, postedReview }) => {
            const changes = settleDaemonBouncePostedReview({
              db, rootDir: ROOT, row, postedAt, postedReview,
              defaultBaseBranch: subject.baseRefName || subject.baseBranch || 'main',
            });
            if (changes === 1) {
              markWatcherReviewHeartbeat({ repo: row.repo, pr_number: row.pr_number, posted_at: postedAt });
            }
            return changes;
          },
          settleRunRecord: (event) => settleDurableReviewerRunState(event),
        });
        if (bounceRecovery.handled) {
          console.log(
            `[watcher] Holding daemon-bounce re-queue for ${repoPath}#${prNumber}: ` +
              `${bounceRecovery.reason}; preserving original claim without consuming infra auto-recover attempt`
          );
          if (bounceRecovery.reason !== 'marked-posted') return observeExplicitWait(bounceRecovery.reason);
          return;
        }
      }
      // HRR graceful-degradation for hard provider usage caps. A quota-exhausted
      // reviewer cannot succeed until the provider's cap window lifts, so retrying
      // before then would only burn the bounded infra auto-recover budget against a
      // wall. Hold the row until the provider-reported reset (or a fixed fallback
      // window since the last failure) elapses — WITHOUT consuming an attempt — then
      // let normal bounded recovery resume. Applies to both harnesses we know the
      // shape for (codex / claude), since the failure_message tag carries the cap.
      if (infraRecoveryClass === QUOTA_EXHAUSTED_FAILURE_CLASS) {
        const quotaHold = quotaHoldDecision(current, {
          fallbackBackoffMs: QUOTA_EXHAUSTED_BACKOFF_MS,
        });
        if (quotaHold.hold) {
          if (shouldBypassPrimaryReviewerQuotaHold(route, preRoutingUpdateRow)) {
            console.log(
              `[watcher] Bypassing quota hold for ${repoPath}#${prNumber}: ` +
                `reviewer=${route.reviewerModel} ` +
                `mode=${route.grokReviewerSelection?.mode || route.geminiReviewerSelection?.mode || geminiReviewerMode} ` +
                `selected while replaced reviewer is capped`
            );
          } else {
            console.log(
              `[watcher] Holding quota-exhausted review ${repoPath}#${prNumber}: ` +
                `provider usage cap not yet cleared (waiting until ` +
                `${new Date(quotaHold.waitUntilMs).toISOString()} [${quotaHold.source}]); ` +
                `not consuming infra auto-recover attempt`
            );
            return observeExplicitWait('quota-blocked');
          }
        }
      }
      const infraRecoveryAttempts = Number(current?.infra_auto_recover_attempts || 0);
      // TOKDZ-01: a token-refresh refusal is a hold, never a strand. Rows that
      // reached the cap under the pre-hold accounting stay recoverable.
      const tokenRefreshRecovery = infraRecoveryClass === 'token-refresh-pending';
      if (infraRecoveryClass && !tokenRefreshRecovery && infraRecoveryAttempts >= INFRA_AUTO_RECOVER_CAP) {
        const alertedAt = new Date().toISOString();
        const repeatExhaustion = infraRecoveryAttempts > INFRA_AUTO_RECOVER_CAP;
        const exhaustionSummary = repeatExhaustion
          ? 'REPEAT infra auto-recovery cap exhaustion after reset'
          : 'infra auto-recovery cap exhausted';
        const alertMark = markCascadeCapExhaustedAlerted(ROOT, {
          repo: repoPath,
          prNumber,
          alertedAt,
          failureClass: infraRecoveryClass,
          attempts: infraRecoveryAttempts,
          cap: INFRA_AUTO_RECOVER_CAP,
          reason: current?.failure_message || cascadeGate.state?.lastFailureReason || null,
        });
        if (alertMark.marked && typeof deliverAlertFn === 'function') {
          try {
            await deliverAlertFn(
              `Adversarial reviewer ${exhaustionSummary} for ` +
              `${repoPath}#${prNumber}: class=${infraRecoveryClass} ` +
              `attempts=${infraRecoveryAttempts}/${INFRA_AUTO_RECOVER_CAP}. ` +
              `Retry backoff remains active; inspect cascade-state for the persisted reason.`,
              {
                event: 'adversarial_review.cascade_cap_exhausted',
                payload: {
                  repo: repoPath,
                  pr_number: prNumber,
                  failure_class: infraRecoveryClass,
                  attempts: infraRecoveryAttempts,
                  cap: INFRA_AUTO_RECOVER_CAP,
                  next_retry_after: cascadeGate.state?.nextRetryAfter || null,
                  last_failure_reason: cascadeGate.state?.lastFailureReason || current?.failure_message || null,
                },
              },
            );
          } catch (err) {
            console.error(
              `[watcher] cascade-cap alert delivery failed for ${repoPath}#${prNumber}: ` +
                `${err?.message || err}`
            );
          }
        }
        if (!cascadeRetryDue) {
          finalizePendingTerminalFailureState(current);
          markWatcherSpawnDecision({
            repo: repoPath,
            pr_number: prNumber,
            decision: 'infra-cap-exhausted',
            failure_class: infraRecoveryClass,
            attempts: infraRecoveryAttempts,
            cap: INFRA_AUTO_RECOVER_CAP,
          });
          console.log(
            `[watcher] ${exhaustionSummary} for ${repoPath}#${prNumber}: ` +
              `class=${infraRecoveryClass} attempts=${infraRecoveryAttempts}/${INFRA_AUTO_RECOVER_CAP}; ` +
              `leaving failure evidence for operator inspection`
          );
          return;
        }
        console.warn(
          `[watcher] ${exhaustionSummary} for ${repoPath}#${prNumber}: ` +
            `class=${infraRecoveryClass} attempts=${infraRecoveryAttempts}/${INFRA_AUTO_RECOVER_CAP}; ` +
            `scheduled cascade retry is due, so retrying instead of parking`
        );
      }
      if (infraRecoveryClass) {
        const infraRecoveryReadiness = await getRoutingTierReadinessForTick();
        if (!infraRecoveryReadiness.ready) {
          const failedAt = new Date().toISOString();
          const failureMessage = infraRecoveryReadiness.failureMessage
            || `Routing-tier readiness probe reported ${infraRecoveryReadiness.reason}.`;
          const cascadeState = recordCascadeFailure(ROOT, {
            repo: repoPath,
            prNumber,
            failedAt,
            failureClass: infraRecoveryReadiness.failureClass || infraRecoveryClass,
            failureReason: failureMessage,
          });
          markWatcherSpawnDecision({
            repo: repoPath,
            pr_number: prNumber,
            decision: 'infra-retry-routing-tier-not-ready',
            failure_class: cascadeState.lastFailureClass,
            next_retry_after: cascadeState.nextRetryAfter,
            reason: cascadeState.lastFailureReason,
          });
          console.log(
            `[watcher] Skipping infra auto-recovery for ${repoPath}#${prNumber}: ` +
              `routing tier not ready (${infraRecoveryReadiness.reason}); ` +
              `advanced transient backoff to ${cascadeState.nextRetryAfter}; ` +
              `leaving review_status='failed' evidence intact`
          );
          return;
        }
      }

      if (!existing) {
        console.log(
          `[watcher] New PR ${repoPath}#${prNumber}: "${prTitle}" → ${route.reviewerModel}` +
            (linearTicketId ? ` (${linearTicketId})` : '')
        );
      } else {
        console.log(
          `[watcher] Retrying PR ${repoPath}#${prNumber}: "${prTitle}" → ${route.reviewerModel}` +
            (linearTicketId ? ` (${linearTicketId})` : '') +
            ` | previous status=${current?.review_status || existing.review_status}`
        );
      }
      // Store normalized label names in reviewed_prs.labels_json. Readers
      // still accept the older GitHub label-object shape for historical rows.
      if (!holdObservationFailed && subject.labelsKnown !== false) stmtUpdateReviewLabels.run(JSON.stringify(Array.isArray(subject.labels) ? subject.labels : []), repoPath, prNumber);

      // HAMATTEST-02: the bounded exact-head recovery request must reach an
      // actor even when earlier heads exhausted the ordinary review budget.
      const handoffReviewAdmission = Boolean(primaryReversalReviewContext(pendingPrimaryReversalReviewIntent(db, {
        repo: repoPath, prNumber, headSha: subject.headSha,
      }), subject.headSha))
        || isExhaustedHeadVerdictRequested(current, subject.headSha)
        || isOrphanHeadReviewRequested(current, subject.headSha)
        || hammerHandoffReviewBypass({ db, rootDir: ROOT,
        repo: repoPath, prNumber, headSha: subject.headSha, row: current });
      const roundBudgetDecision = evaluateRoundBudgetForReview({
        rootDir: ROOT,
        repo: repoPath,
        prNumber,
        linearTicketId,
        reviewStatus: existing?.review_status || 'pending',
        reviewAttempts: existing?.review_attempts || 0,
      });
      if (roundBudgetDecision.skip && !handoffReviewAdmission && !tenureReviewRequired) {
        return;
      }

      // FSR-06B: fleet-self-repair may have re-armed this row for a trailer-only
      // head move. Verify that premise against the daemon clone ONCE here. A
      // verified request lifts the round-budget suppression and the hard review
      // ceilings below (automation never gets the operator `retrigger-review:`
      // bypass); a request the watcher will not spawn is DECLINED — the row is
      // restored to `posted` with the reason recorded — so it never parks
      // silently as `pending`. See ./fleet-self-repair-rereview.mjs.
      const fleetSelfRepairRereview = await resolveFleetSelfRepairTrailerOnlyRereview({
        reviewRow: existing,
        repoPath,
        prNumber,
        currentHeadSha: subject.headSha,
        execFileImpl: execFileAsync,
        logger: console,
      });
      const declineFleetSelfRepairRereview = (reason) => {
        if (!fleetSelfRepairRereview.requested || fleetSelfRepairRereview.stale) return;
        handoffAutomaticReview(db, reviewIntentIdentity, 'fleet-self-repair-declined', () =>
          declineFleetSelfRepairTrailerOnlyRereview({
            db,
            repoPath,
            prNumber,
            reason,
            reviewedHeadSha: fleetSelfRepairRereview.reviewedHeadSha,
            liveHeadSha: fleetSelfRepairRereview.liveHeadSha || subject.headSha,
            logger: console,
          }).declined);
      };

      if (!explicitIntentForHead() && !isExplicitOperatorReviewRetrigger(existing) && !isOrphanHeadReviewRequested(existing, subject.headSha)
        && !handoffReviewAdmission && !tenureReviewRequired) {
        // The HAM head suppresses reviewers, not reconciliation of its owner.
        // The cap route still passes through the closer's eligibility/lease gates.
        if ((await routeReviewCycleCapToHammer(current)).handled) return;
        const closerSpawnSuppression = await resolveHeadCloserCommitSuppression();
        if (closerSpawnSuppression.suppressed) {
          observeReviewLane(closerSpawnSuppression);
          console.log(
            `[watcher] reviewer spawn SUPPRESSED for ${repoPath}#${prNumber}: ` +
              `${closerSpawnSuppression.reason} on head ${String(subject.headSha || '').slice(0, 12) || 'unknown'}`
          );
          // A publication probe has not established ownership of this head.
          // Keep automatic requests pending so an unrelated push is reviewed
          // once the remote mutation has been reconciled.
          if (['closer-publication-in-progress', 'closer-publication-unconfirmed']
            .includes(closerSpawnSuppression.reason)) return;
          // Standing policy: a terminal closer head is never re-reviewed, and a
          // trailer-only closer head is already merge-covered by
          // non_reviewable_head_delta — restore the verdict instead of parking.
          declineFleetSelfRepairRereview(`terminal-closer-head:${closerSpawnSuppression.reason}`);
          // NOOWNER-01: the same for an AMA-recovery request, so the row never
          // sits pending with no reviewer and no closer (agent-os PR 8022).
          handoffAutomaticReview(db, reviewIntentIdentity, 'terminal-closer-head', () =>
            restoreHammerOwnedReview({
              db, repoPath, prNumber, reviewRow: stmtGetReviewRow.get(repoPath, prNumber),
              headSha: subject.headSha, reviewedHeadSha: latestReviewedHeadSha({ db, repoPath, prNumber }),
            }));
          return;
        }

        const firstPassBudgetSuppression = resolveFirstPassReviewBudgetSuppression({
          rootDir: ROOT,
          domainId,
          repoPath,
          prNumber,
          linearTicketId,
          reviewRow: existing,
          currentHeadSha: subject.headSha,
          labelNames: prLabelNames,
          logger: console,
          db,
        });
        if (firstPassBudgetSuppression.reason === 'same-head-review-in-flight') {
          healthProbe?.recordInFlight?.(healthTick, { repo: repoPath, prNumber });
        }
        // The review-cycle cap is the runaway breaker and is never lifted for
        // automation; every other budget reason yields to a verified FSR-06B
        // request (an empty delta cannot spend a remediation round on anything).
        const fleetSelfRepairBypassesBudgetSuppression =
          firstPassBudgetSuppression.suppressed &&
          fleetSelfRepairRereview.honored &&
          firstPassBudgetSuppression.reason !== 'review-cycle-cap-paused';
        if (fleetSelfRepairBypassesBudgetSuppression) {
          console.log(
            `[watcher] reviewer spawn ALLOWED for ${repoPath}#${prNumber} past ` +
              `${firstPassBudgetSuppression.reason}: verified FSR-06B trailer-only re-review request`
          );
        } else if (firstPassBudgetSuppression.suppressed) {
          observeReviewLane(firstPassBudgetSuppression);
          const budgetDetail =
            firstPassBudgetSuppression.reason === 'remediation-round-budget-exhausted'
              ? ` (${firstPassBudgetSuppression.completedRoundsForPR}/${firstPassBudgetSuppression.roundBudget} rounds, ` +
                `risk=${firstPassBudgetSuppression.riskClass || 'unknown'})`
              : '';
          let rowActionDetail = 'leaving existing review row intact';
          if (firstPassBudgetSuppression.reason === 'same-head-already-reviewed') {
            const restored = handoffAutomaticReview(db, reviewIntentIdentity, 'same-head-budget-restore', () =>
              stmtRestoreSameHeadSuppressedReviewPosted.run(
                new Date().toISOString(), repoPath, prNumber, subject.headSha
              ).changes === 1);
            rowActionDetail = restored
              ? "restored review_status='posted'"
              : "same-head restore skipped by CAS";
          }
          console.log(
            `[watcher] reviewer spawn SUPPRESSED for ${repoPath}#${prNumber}: ` +
              `${firstPassBudgetSuppression.reason}${budgetDetail}; ${rowActionDetail}`
          );
          declineFleetSelfRepairRereview(firstPassBudgetSuppression.reason);
          return observeExplicitWait(firstPassBudgetSuppression.reason);
        }
      }

      const cycleCapDecision = shouldEscalateReviewCycle(db, {
        repo: repoPath,
        prNumber,
        headSha: subject.headSha || null,
        cap: cycleCapConfig.cap,
        windowHours: cycleCapConfig.windowHours,
        now: new Date().toISOString(),
      });
      if (cycleCapDecision.escalate && !handoffReviewAdmission) {
        const intent = pendingReviewIntent();
        if (intent) {
          settleExplicitReviewIntent(db, intent, 'review-cycle-cap-paused');
          await reconcileExplicitRequests();
        }
        const escalatedAt = new Date().toISOString();
        const recentVerdicts = recentReviewCycleVerdicts(db, {
          repo: repoPath,
          prNumber,
          limit: cycleCapConfig.cap,
        });
        const body = buildReviewCycleCapEscalationComment({
          cap: cycleCapConfig.cap,
          recentVerdicts,
        }) + (tenureReviewRequired
          ? '\n\nThis tenured remediation head still requires independent exact-head review. The cycle cap pauses automatic review; HAM validation cannot authorize merging this unreviewed head.'
          : '');
        if (!cycleCapDecision.alreadyEscalated) {
          try {
            await postReviewCycleCapEscalation(octokit, {
              repoPath,
              prNumber,
              body,
            });
            // Persist the dedupe marker the instant the comment posts,
            // before the label add, so a transient label-add failure cannot
            // re-post the escalation comment on the next tick.
            const escalationMark = markReviewCycleEscalated(db, {
              repo: repoPath,
              prNumber,
              headSha: subject.headSha || null,
              escalatedAt,
            });
            if (!escalationMark?.marked && escalationMark?.reason === 'missing-head-sha') {
              // Loud so the silent no-op is observable: with no head SHA the
              // escalation dedupe never engages, so the comment can re-post
              // every tick.
              console.warn(
                `[watcher] review-cycle-cap escalation marker NOT persisted for ${repoPath}#${prNumber}: ` +
                  'missing head SHA (escalation dedupe disabled; comment may re-post)'
              );
            }
            await addLabelToPRBestEffort(octokit, {
              repoPath,
              prNumber,
              label: REVIEWER_CYCLE_CAP_REACHED_LABEL,
              logger: console,
            });
            console.warn(
              `[watcher] review-cycle-cap reached for ${repoPath}#${prNumber}: ` +
                `next_count=${cycleCapDecision.count} cap=${cycleCapConfig.cap}; ` +
                `posted escalation and added ${REVIEWER_CYCLE_CAP_REACHED_LABEL}`
            );
          } catch (err) {
            console.error(
              `[watcher] review-cycle-cap escalation failed for ${repoPath}#${prNumber}:`,
              err?.message || err
            );
            return;
          }
        } else {
          console.log(
            `[watcher] review-cycle-cap already escalated for ${repoPath}#${prNumber}; ` +
              `automatic review remains paused`
          );
        }
        const alreadyCapPaused = isReviewCycleCapFailedRow(current);
        if (!alreadyCapPaused) {
          stmtMarkReviewCycleCapPaused.run(
            escalatedAt,
            tenureReviewRequired
              ? `[review-cycle-cap] ${cycleCapConfig.cap} successive review/remediation cycles without converging; automatic review paused; independent exact-head review remains required for this tenured remediation head`
              : `[review-cycle-cap] ${cycleCapConfig.cap} successive review/remediation cycles without converging; routed to the hammer for final adjudication (no further review cycle); operator overrides: operator-approved, merge-agent-requested, ${PAUSED_FOR_REDESIGN_LABEL}`,
            repoPath,
            prNumber,
          );
        }
        await routeReviewCycleCapToHammer(stmtGetReviewRow.get(repoPath, prNumber));
        return;
      }

      const mergeCustodyBase = () => {
        if (subject.baseRefName || subject.baseBranch) return subject.baseRefName || subject.baseBranch;
        const loadedConfig = loadConfigCached();
        return resolveMergeAuthorityConfigFromDomain(
          loadDomainConfig(ROOT, effectiveDomainId), loadedConfig.getMergeAuthorityConfig(),
          { fallbackSources: loadedConfig.sources || {} },
        ).defaultBaseBranch || 'main';
      };
      const mergeCustodyDeferral = () => effectiveDomainId === CODE_PR_DOMAIN_ID && !tenureReviewRequired
        ? exhaustedHeadMergeCustodyDeferral({
          row: stmtGetReviewRow.get(repoPath, prNumber), hasPriorityIntent: explicitIntentForHead,
          readDeliveredHead,
          rootDir: ROOT, repo: repoPath, prNumber, headSha: subject.headSha,
          base: mergeCustodyBase(),
        }) : null;
      const deferForMergeCustody = () => {
        const reason = mergeCustodyDeferral();
        if (reason) {
          observeReviewLane({ suppressed: true, reason });
          console.log(`[watcher] Deferring reviewer preflight for ${repoPath}#${prNumber}@${subject.headSha}: ${reason}`);
        }
        return reason;
      };
      // Avoid enqueueing a retained wake, GitHub dedup reads and memory/seat
      // reservations for a system verdict that native merge custody fences.
      const initialCustodyDeferral = deferForMergeCustody();
      if (initialCustodyDeferral) return observeExplicitWait(initialCustodyDeferral);
      const preflight = createReviewerPreflight();
      let preflightConsumed = false;
      let preparation = null;
      let preparedCustodyHold;
      const checkAdmissionCustody = () => factoryCustodyHold(repoPath, 'review-admission', { admission: true });
      const preflightInputs = () => {
        const ledger = summarizePRRemediationLedger(ROOT, { repo: repoPath, prNumber });
        const completedRemediationRounds = Math.max(0, Number(ledger.completedRoundsForPR) || 0);
        const hasPriorCompletedReview = Boolean(stmtHasCompletedReview.get(repoPath, prNumber));
        const passKind = reviewerSafetyPassKind({ current, hasPriorPostedReview: dispatchHasPriorPostedReview,
          hasPriorCompletedReview, completedRemediationRounds });
        const intent = explicitIntentForHead();
        return { passKind: intent ? 'rereview' : passKind,
          reviewKind: hasPriorCompletedReview || dispatchHasPriorPostedReview || current?.posted_at ? 'rereview' : 'first-pass',
          // Older rescue builds wrote this intent only when no row existed.
          // Keep its dispatch fences without parking an actual first review on red CI.
          ciPassKind: intent && intent.actor !== 'merge-agent-rescue' ? 'rereview' : passKind };
      };
      const preflightTasks = () => ({
        freshness: () => fetchPullRequestHeadAndState(repoPath, prNumber, { execFileImpl: execFileAsync }),
        dedup: () => resolveAlreadyReviewedHeadDedup({ repoPath, prNumber,
          headSha: subject?.headSha || null,
          explicitReviewIntent: explicitIntentForHead(),
          reviewerLogins: amaAuthoritativeReviewerLoginsForModel(route.reviewerModel),
          fetchReviewsForHeadImpl: fetchReviewsForHeadForDedup, logger: console }),
        triage: () => operatorSurface.syncTriageStatus(
          subjectRefWithLinearTicket(subject.ref, linearTicketId, subject.labels), 'in-review'),
        drafts: () => reconcilePendingDraftsBeforeSpawn({ repoPath, prNumber,
          botTokenEnv: route.botTokenEnv, currentHeadSha: subject?.headSha || null,
          respawnAgeSeconds: resolvePendingDraftRespawnAgeSeconds(), now: new Date() }),
        hcp: () => getHcpHealthzForTick(),
        ci: async () => {
          const { ciPassKind, reviewKind } = preflightInputs();
          const headSha = subject?.headSha || null;
          const requestedAt = ciPassKind === 'rereview' ? stmtGetReviewRow.get(repoPath, prNumber)?.rereview_requested_at : null;
          const admission = await guardRereviewCiBeforeReviewer({ rootDir: ROOT, repo: repoPath, prNumber,
            passKind: ciPassKind, reviewKind, reviewerHeadSha: headSha,
            baseBranch: subject?.baseRefName || subject?.baseBranch,
            execFileImpl: execFileAsync, env: process.env, log: console, cfg: domainAdapterSet?.domainConfig });
          try {
            recordTtmRereviewCiAdmission(db, { repo: repoPath, prNumber, headSha, requestedAt,
              admission, observedAt: new Date().toISOString() });
          } catch (error) {
            console.warn(`[watcher] Could not record re-review CI evidence for ${repoPath}#${prNumber}: ${error.message}`);
          }
          return admission;
        },
        fatigue: () => preflightInputs().passKind === 'rereview'
          ? computeVocabularyFatigueFindingForPR({ repoPath, prNumber, headSha: subject?.headSha,
            baseSha: subject?.baseSha }) : null,
        closer: () => preflightInputs().passKind === 'rereview'
          ? getHeadCloserCommitSuppressionWithBoundedRetry({ repoPath, prNumber,
            headSha: subject?.headSha || null, logger: console, commitCache: closerCommitCache }) : null,
      });
      const readPreflight = name => preflight[preflightConsumed ? 'take' : 'read'](
        `${route.reviewerModel}:${route.botTokenEnv}:${name}`, async () => {
          const startedAt = Date.now();
          try { return await preflightTasks()[name](); }
          finally { console.log(`[watcher] reviewer preflight timing repo=${repoPath} pr=${prNumber} step=${name} elapsed_ms=${Date.now() - startedAt}`); }
        }, { ttlMs: ['freshness', 'dedup'].includes(name) ? 0 : ['ci', 'hcp'].includes(name) ? 10_000 : Infinity });
      const dispatchCandidate = {
        repoPath,
        prNumber,
        reviewerModel: route.reviewerModel,
        get claudeAccountSelection() { return getClaudeAccountSelection(); },
        // CCX-08: the Gemini cap counts added agy identities only for
        // candidates whose runtime can lease one; null means the primary.
        reviewerRuntimeAdapter: domainReviewerRuntimeAdapter || null,
        // A pipeline stage can run Gemini under a non-Gemini route; it leases
        // an identity too, so it counts against the Gemini cap.
        pipelineGeminiSeats: domainPipelineGeminiSeatCount(domainAdapterSet?.domainConfig),
        subject,
        current,
        hasPriorPostedReview: getDispatchHasPriorPostedReview(),
        depthPassKind: getDepthPassKind(),
        sameHeadTimeoutRetry: timeoutBudget.total > 0,
        retainedWakePriority: retainedWatcherWakes?.matches(wakeIdentity) === true,
        wakePriority: watcherWakeMatchesSubject(wakePayload, {
          repoPath,
          prNumber,
          headSha: subject?.headSha,
        }) || retainedWatcherWakes?.matches(wakeIdentity) === true,
        pendingSince: current?.head_wait_started_at || current?.rereview_requested_at || current?.reviewed_at || current?.last_attempted_at || null,
        enqueuedAt: reviewerDispatchEnqueuedAt(current),
        preferredRoute: route,
        retainWakeForCapacity() {
          if (retainWakeForCapacity()) this.retainedWakePriority = true;
        },
        refundDepthSpill(reason = 'not-started') {
          if (!depthSpillReserved) return;
          firstPassSpilloverController?.refundSpill?.({ repo: repoPath, prNumber, reason });
          depthSpillReserved = false;
          // REVIEWSPILLSTALL-01: a started candidate leaves the queue on
          // refusal, so its route never returns to the saturated primary. Only
          // a still-queued snapshot that lost its reservation is restored.
          if (preflightConsumed) return;
          route = this.preferredRoute;
          this.syncDepthSpillRoute(reason);
        },
        // A pool-deferred spill keeps its reservation and alternate route;
        // run() commits it at spawn or refunds it with the refusal reason.
        retainDepthSpill(reason = 'not-started') {
          if (!depthSpillReserved) return false;
          console.log(`[watcher] review-queue-depth-spill-retained repo=${repoPath} pr=${prNumber} `
            + `reviewer=${this.reviewerModel} reason=${reason}`);
          return true;
        },
        syncDepthSpillRoute(reason) {
          const from = this.reviewerModel;
          this.reviewerModel = route.reviewerModel;
          updateCrossModelWaiverReason();
          if (from !== this.reviewerModel) console.log(
            `[watcher] review-queue-depth-route repo=${repoPath} pr=${prNumber} `
            + `from=${from} to=${this.reviewerModel} reason=${reason}`
          );
        },
        async reevaluateDepthSpill(waitPressure = null) {
          if (depthSpillReserved) return;
          const decision = await applyWorkerFallback(waitPressure || firstPassSpilloverController?.depthPressure?.(getDepthPassKind()) || null);
          const refusalReasons = ['spill-target-excluded', 'spill-target-exec-failure-threshold'];
          if (refusalReasons.includes(decision.reason)) {
            this.spillDecisionReason = decision.reason;
          } else if (waitPressure || decision.fellBack || !refusalReasons.includes(this.spillDecisionReason)) {
            this.spillDecisionReason = decision.claudeAccountHoldReason || decision.reason;
          }
          this.syncDepthSpillRoute(waitPressure?.reason || 'queue-depth-pressure');
          await this.prepareAdmission();
          if (depthSpillReserved) firstPassSpilloverController?.handoffSpill?.({ repo: repoPath, prNumber });
        },
        // A head this process is already dispatching cannot start a second
        // reviewer, so it must not reserve a spill slot another PR could use.
        admissionBlockReason: () => (readReviewPark() ? HAMMER_REVIEW_CYCLE_PARKED
          : reviewerHandoffPending(repoPath, prNumber) ? 'inline-final-hammer-pending'
          : reviewerHeadDispatchLease.has?.(headDispatchLeaseKey({ repoPath, prNumber, headSha: subject?.headSha }))
            ? 'head-dispatch-lease-held' : null),
        admissionBlocked() { return this.admissionBlockReason() !== null; },
        prepareAdmission() {
          if (preparation) return preparation;
          preparation = (async () => {
            preparedCustodyHold = await checkAdmissionCustody();
            if (preparedCustodyHold || reviewerHandoffPending(repoPath, prNumber) || deferForMergeCustody()) return;
            // Retain completed maintenance across a multi-minute review.
            // Refresh mutable live evidence before consuming the snapshot.
            // Do not reconcile drafts or update triage for a closed, moved or
            // already-reviewed subject. run() retains the authoritative refusal.
            const [dedup, freshness] = await Promise.allSettled([readPreflight('dedup'), readPreflight('freshness')]);
            if (dedup.status === 'rejected' || freshness.status === 'rejected'
              || dedup.value.alreadyReviewed || freshness.value.state !== 'open'
              || freshness.value.mergedAt
              || (freshness.value.headRefOid && freshness.value.headRefOid !== subject?.headSha)) return;
            // Existing run() handlers consume failures before claim/spawn.
            await Promise.allSettled(Object.keys(preflightTasks())
              .filter(name => !['freshness', 'dedup'].includes(name)).map(readPreflight));
            // Fetch live state last, so slow reconciliation cannot age the
            // freshness snapshot before the pool consumes it.
            for (const name of ['freshness', 'dedup']) preflight.invalidate(`${route.reviewerModel}:${route.botTokenEnv}:${name}`);
            await Promise.allSettled([readPreflight('freshness'), readPreflight('dedup')]);
          })().finally(() => { preparation = null; });
          return preparation;
        },
        observeExplicitWait,
        async run() {
          preflightConsumed = true;
          const custodyHold = preparedCustodyHold || await checkAdmissionCustody();
          preparedCustodyHold = undefined;
          if (custodyHold) {
            this.refundDepthSpill('factory-custody-held');
            return { dispatched: false, reason: 'factory-custody-held' };
          }
          const custodyDeferral = deferForMergeCustody();
          if (custodyDeferral) {
            this.refundDepthSpill(custodyDeferral);
            return { dispatched: false, reason: custodyDeferral };
          }
          // Check the final route after quota/depth/account fallbacks, before
          // claiming the row or spawning any reviewer.
          if (tenureReviewRequired && !tenureReviewerAllowed(prTenure, route.reviewerModel)) {
            this.refundDepthSpill('tenure-author-family');
            return { dispatched: false, reason: 'tenure-author-family' };
          }
          if (tenureReviewRequired && (await resolveHeadCloserCommitSuppression())?.suppressed) {
            this.retainWakeForCapacity();
            this.refundDepthSpill('tenure-live-writer');
            return { dispatched: false, reason: 'tenure-live-writer' };
          }
          if (reviewerHandoffPending(repoPath, prNumber)) {
            this.retainWakeForCapacity();
            this.refundDepthSpill('inline-final-hammer-pending');
            return { dispatched: false, reason: 'inline-final-hammer-pending' };
          }
          if (readWatcherDrainState().active) {
            this.retainWakeForCapacity();
            this.refundDepthSpill('watcher-drain-active');
            return { dispatched: false, reason: 'watcher-drain-active' };
          }
          if (route.reviewerModel === 'codex') {
            const account = refreshCodexAccount();
            if (account.hold) {
              this.refundDepthSpill('codex-account-hold');
              this.retainWakeForCapacity();
              return { dispatched: false, reason: account.reason };
            }
            route = { ...route, codexBrokerProvider: account.provider };
          }
          if (logReviewerQuotaBlock({ repoPath, prNumber, route })) {
            this.refundDepthSpill('quota-blocked');
            this.retainWakeForCapacity();
            return { dispatched: false, reason: 'quota-blocked' };
          }
          // Pool admission can defer a release for several ticks. Fence the
          // release-driven review before the claim spends any attempt budget.
          if (holdReleaseId) {
            try {
              const live = await fetchPullRequestHeadAndState(repoPath, prNumber, { execFileImpl: execFileAsync });
              if (isOperatorHeld(live.labels)) observeHoldRelease({ db, repo: repoPath, prNumber,
                headSha: live.headRefOid || subject.headSha, liveLabels: live.labels });
              const intent = db.prepare('SELECT cancelled_at FROM operator_hold_releases WHERE id = ?').get(holdReleaseId);
              if (intent?.cancelled_at || !Array.isArray(live.labels) || isOperatorHeld(live.labels)) {
                this.refundDepthSpill('hold-release-cancelled');
                return { dispatched: false, reason: 'hold-release-cancelled' };
              }
            } catch (err) {
              this.refundDepthSpill('hold-release-read-deferred');
              console.warn(`[watcher] hold-release freshness read deferred for ${repoPath}#${prNumber}: ${err.message}`);
              return { dispatched: false, reason: 'hold-release-read-deferred' };
            }
          }
          const releaseAdmissionCapacity = this.admissionReleaseCapacity || null;
          // REVIEW-DEDUP (idempotency lease): one (pr, head) dispatch per
          // window. A second pool worker racing the same head is turned away
          // here before it can fetch, claim, or spawn.
          const dispatchLeaseKey = headDispatchLeaseKey({
            repoPath,
            prNumber,
            headSha: subject?.headSha,
          });
          if (!reviewerHeadDispatchLease.tryAcquire(dispatchLeaseKey)) {
            console.log(
              `[watcher] reviewer dispatch SKIPPED for ${repoPath}#${prNumber}: ` +
                `(pr, head) dispatch lease already held this window (${dispatchLeaseKey}); ` +
                `another pool worker owns this head`
            );
            this.refundDepthSpill('head-dispatch-lease-held');
            return { dispatched: false, reason: 'head-dispatch-lease-held' };
          }

          let reservation = null;
          let reservationReleased = false;
          let reviewerSpawned = false;
          let credentialProbeReservation = null;
          let credentialProbeKey = null;
          let reviewerProcessStarted = false;
          let reviewerRefusedModel = false;
          const mayRequeueReviewIntent = () => !reviewerProcessStarted && !reviewerRefusedModel;
          let forcedReviewIntent = null;
          let dispatchReviewIntent = null;
          const releaseReviewerReservation = () => {
            if (!reservation?.admit || reservationReleased) return;
            reservationReleased = true;
            reservation.release();
          };
          try {
            // REVIEW-DEDUP (authoritative reviewed-head gate): never dispatch a
            // review for a head that already has a completed review (GitHub
            // per-review commit_id === head). This composes WITH — never replaces
            // — attestation consumption, and runs before any claim/spawn so a
            // duplicate consumes no attempt budget and no re-review ceiling.
            const reviewedHeadDedup = await readPreflight('dedup');
            forcedReviewIntent = explicitIntentForHead();
            if (reviewedHeadDedup.reason === 'explicit-review-intent' && !forcedReviewIntent) {
              await reconcileExplicitRequests();
              return { dispatched: false, reason: 'explicit-review-intent-no-longer-pending' };
            }
            if (reviewedHeadDedup.alreadyReviewed && !forcedReviewIntent) {
              observeReviewLane({ suppressed: true, reason: 'same-head-already-reviewed' });
              console.log(buildDuplicateReviewSkipAudit({
                repoPath,
                prNumber,
                headSha: subject?.headSha || null,
                reviewId: reviewedHeadDedup.reviewId,
              }));
              let restore;
              handoffAutomaticReview(db, reviewIntentIdentity, 'same-head-already-reviewed', () => {
                restore = restorePendingReviewedHeadDedupRow({
                  restoreStatement: stmtRestoreReviewedHeadDedupSuppressedReviewPosted,
                  repoPath,
                  prNumber,
                  headSha: subject?.headSha || null,
                  reviewSubmittedAt: reviewedHeadDedup.reviewSubmittedAt,
                });
                return restore.restored;
              });
              if (restore?.attempted) {
                console.log(
                  `[watcher] reviewed-head dedup row repair for ${repoPath}#${prNumber}: ` +
                    (restore.restored
                      ? `restored review_status='posted' posted_at=${restore.postedAt}`
                      : 'restore skipped by CAS')
                );
              }
              return { dispatched: false, reason: 'already-reviewed-head' };
            }
            const deliveredHead = readDeliveredHead();
            if (!tenureReviewRequired && !forcedReviewIntent && Boolean(deliveredHead)
              && isAutomaticClosureReviewRequested(current, subject.headSha, () => deliveredHead)) {
              const owner = await getHeadCloserCommitSuppressionWithBoundedRetry({
                repoPath, prNumber, headSha: subject.headSha, logger: console, commitCache: closerCommitCache,
              });
              if (owner?.suppressed && ['closer-publication-in-progress', 'closer-publication-unconfirmed',
                'active-closer-published-head', 'hammer-validated-head'].includes(owner.reason)
                && !explicitIntentForHead()
                && isAutomaticClosureReviewRequested(stmtGetReviewRow.get(repoPath, prNumber), subject.headSha, () => deliveredHead)) {
                observeReviewLane(owner);
                return { dispatched: false, reason: owner.reason };
              }
            }

            reservation = await reserveReviewerMemoryAdmission({
              reviewerModel: route.reviewerModel,
              reservationState: reviewerMemoryReservationState,
              getMemoryPressureSample: reviewerMemoryAdmissionSampleForTick,
              memoryPressureConfig: reviewerMemoryPressureConfig,
              logger: console,
            });
            const { estimatedReviewerRssMb, memoryDecision, reservedMbBeforeAdmission } = reservation;
            if (!memoryDecision.admit) {
              console.log(
                `[watcher] Deferring reviewer for ${repoPath}#${prNumber}: ${memoryDecision.reason} ` +
                  `available=${memoryDecision.availableMb ?? 'unknown'}MB ` +
                  `reserved=${memoryDecision.reservedMb ?? reservedMbBeforeAdmission}MB ` +
                  `estimated=${memoryDecision.estimatedReviewerRssMb ?? estimatedReviewerRssMb}MB ` +
                  `projected=${memoryDecision.projectedHeadroomMb ?? 'unknown'}MB`
              );
              this.retainWakeForCapacity();
              return { dispatched: false, reason: 'memory-admission-deferred' };
            }

            observeReviewLane({ suppressed: false });
            const attemptAt = new Date().toISOString();
            let reviewerSessionUuid = randomUUID();
            // After ARA-06's operator-surface carve, the per-PR loop iterates
            // typed `subject` (SubjectState) values from the subject adapter
            // — there is no `pr` GitHub-PR object in scope here. The handle
            // we need for reviewer execution is the head SHA we observed at
            // claim time, which is `subject.headSha`. (Was: `pr?.head?.sha`, which raised
            // `ReferenceError: pr is not defined` on every poll cycle for any
            // PR that reached the claim site, silently blocking review spawns.)
            const reviewerHeadSha = subject?.headSha || null;
            const reviewerTimeoutMs = usesStreamedReviewerCeiling(route.reviewerModel)
              ? resolveReviewerCeilingSeconds({ changedLines: Number.MAX_SAFE_INTEGER }) * 1000
              : route.reviewerModel === 'gemini' ? resolveGeminiReviewerProcessTimeoutMs() : resolveReviewerTimeoutMs();
            const reviewerLeaseExpiresAt = computeReviewerLeaseExpiryAt(attemptAt, reviewerTimeoutMs);
            // Queued and release-driven claims snapshot under the same write lock
            // as their CAS so a freshness refusal can refund the exact claim.
            let preClaimRow = null;
            const releaseUnexecutedReviewClaim = () => {
              // Undo all claim and routing mutations in one session-guarded
              // UPDATE. Releasing to plain pending would erase failure evidence
              // and let the next tick bypass the bounded retry CAS.
              const columns = [
                'review_status', 'reviewer_head_sha', 'failed_at', 'failure_message',
                'quota_reset_at_utc', 'last_attempted_at', 'revision_ref',
                'review_population_retry_last_at', 'review_population_retry_head_sha',
                'review_attempts', 'infra_auto_recover_attempts', 'review_population_retry_attempts',
                'reviewer_session_uuid', 'reviewer_started_at', 'reviewer_timeout_ms',
                'reviewer_lease_expires_at', 'reviewer_pgid',
                'reviewer', 'linear_ticket', 'codex_broker_provider',
              ];
              return db.prepare(`UPDATE reviewed_prs SET ${columns.map(column => `${column} = ?`).join(', ')}
                WHERE repo = ? AND pr_number = ? AND review_status = 'reviewing'
                AND reviewer_session_uuid = ?`).run(
                ...columns.map(column => preClaimRow[column]), repoPath, prNumber, reviewerSessionUuid);
            };
            // TOKDZ-01: a token-refresh row is reclaimed by its own CAS, which
            // never checks or charges infra_auto_recover_attempts.
            // Queue admission can outlive another watcher's timeout settlement.
            // Recheck the shared budget immediately before the single-claim CAS.
            const claimRow = stmtGetReviewRow.get(repoPath, prNumber);
            const checkExhaustedHold = automaticExhaustedHead(claimRow);
            if (checkExhaustedHold) {
              const live = await readPreflight('freshness').catch(() => null);
              if (live?.headRefOid === reviewerHeadSha && isOperatorHeld(live.labels) && !explicitIntentForHead()) {
                if (holdReleaseId) observeHoldRelease({ db, repo: repoPath, prNumber,
                  headSha: live.headRefOid, liveLabels: live.labels });
                recordExhaustedHold();
                observeReviewLane({ suppressed: true, reason: exhaustedHoldReason });
                return { dispatched: false, reason: exhaustedHoldReason };
              }
            }
            if (reviewerTimeoutBudget(readCascadeState(ROOT, { repo: repoPath, prNumber }), {
              headSha: reviewerHeadSha, row: claimRow,
            }).parked) return { dispatched: false, reason: REVIEWER_TIMEOUT_REPEATED_REASON };
            const claimBranch = tokenRefreshRecovery ? 'token-refresh'
              : infraRecoveryClass === DAEMON_BOUNCE_FAILURE_CLASS ? 'daemon-bounce'
              : infraRecoveryClass ? 'infra'
              : reviewPopulationRetryable ? 'review-population'
              : unknownFailureRetryable ? 'unknown-failure' : 'pending';
            const claimReviewer = db.transaction(() => readReviewPark()
              ? { changes: 0, parked: true } : tokenRefreshRecovery
              ? stmtMarkTokenRefreshRecoveryAttemptStarted.run(
                attemptAt,
                reviewerSessionUuid,
                reviewerHeadSha,
                pendingRevisionRef,
                reviewerTimeoutMs,
                reviewerLeaseExpiresAt,
                repoPath,
                prNumber,
                current?.failed_at || null,
                current?.reviewer_head_sha || null
              )
              : infraRecoveryClass === DAEMON_BOUNCE_FAILURE_CLASS
              ? stmtMarkDaemonBounceRecoveryAttemptStarted.run(
                attemptAt,
                reviewerSessionUuid,
                reviewerHeadSha,
                pendingRevisionRef,
                reviewerTimeoutMs,
                reviewerLeaseExpiresAt,
                repoPath,
                prNumber,
                current.reviewer_session_uuid,
                current.reviewer_started_at,
                current.failed_at,
                current.reviewer_head_sha,
                INFRA_AUTO_RECOVER_CAP
              )
              : infraRecoveryClass
              ? stmtMarkInfraAutoRecoveryAttemptStarted.run(
                attemptAt,
                reviewerSessionUuid,
                reviewerHeadSha,
                pendingRevisionRef,
                reviewerTimeoutMs,
                reviewerLeaseExpiresAt,
                repoPath,
                prNumber,
                current?.failed_at || null,
                current?.reviewer_head_sha || null,
                INFRA_AUTO_RECOVER_CAP,
                cascadeRetryDue ? 1 : 0,
                current?.failure_message ?? null
              )
              : reviewPopulationRetryable
                ? stmtMarkReviewPopulationRetryAttemptStarted.run(
                  attemptAt,
                  reviewerSessionUuid,
                  reviewerHeadSha,
                  pendingRevisionRef,
                  reviewerTimeoutMs,
                  reviewerLeaseExpiresAt,
                  reviewerHeadSha,
                  attemptAt,
                  reviewerHeadSha,
                  repoPath,
                  prNumber,
                  reviewerHeadSha,
                  reviewerHeadSha,
                  reviewPopulationRetryConfig.maxAttempts
                )
              : unknownFailureRetryable
                ? stmtMarkUnknownFailureRetryAttemptStarted.run(
                  attemptAt,
                  reviewerSessionUuid,
                  reviewerHeadSha,
                  pendingRevisionRef,
                  reviewerTimeoutMs,
                  reviewerLeaseExpiresAt,
                  repoPath,
                  prNumber,
                  reviewerHeadSha,
                  REVIEW_UNKNOWN_FAILURE_MAX_RETRIES
                )
              : stmtMarkAttemptStarted.run(
                attemptAt,
                reviewerSessionUuid,
                reviewerHeadSha,
                pendingRevisionRef,
                reviewerTimeoutMs,
                reviewerLeaseExpiresAt,
                reviewerHeadSha,
                repoPath,
                prNumber
              )).immediate;
            const claimWithSnapshot = (holdReleaseId || reviewerPoolConfig.enabled || checkExhaustedHold) ? db.transaction(() => {
              preClaimRow = stmtGetReviewRow.get(repoPath, prNumber);
              return claimReviewer();
            }).immediate : claimReviewer;
            let result;
            if (effectiveDomainId === CODE_PR_DOMAIN_ID && claimBranch === 'pending'
              && /^[a-f0-9]{40}$/i.test(reviewerHeadSha || '') && !tenureReviewRequired) {
              result = claimWithExhaustedHeadMergeCustody({
                db, rootDir: ROOT, repo: repoPath,
                base: mergeCustodyBase(),
                prNumber, headSha: reviewerHeadSha, hasPriorityIntent: explicitIntentForHead,
                readRow: () => stmtGetReviewRow.get(repoPath, prNumber), readDeliveredHead,
                closureDeferral: row => {
                  // Completion can settle during preflight. Recheck after
                  // re-reading the claim and priority receipt in the CAS.
                  if (isRepairEpochReviewRequested(row, reviewerHeadSha) && repairFinalFixAllPending()) {
                    return 'final-fix-all-handoff-pending';
                  }
                  const job = readFinalRemediationPush();
                  return isCompletedFinalRemediationJob(job) && job.revisionRef === readDeliveredHead()
                    ? 'completed-final-remediation-closure' : null;
                },
              }, row => {
                if (holdReleaseId || reviewerPoolConfig.enabled || checkExhaustedHold) preClaimRow = row;
                return claimReviewer();
              });
            } else {
              result = { claim: claimWithSnapshot() };
            }
            if (result.reason) {
              console.log(`[watcher] Deferring reviewer claim for ${repoPath}#${prNumber}@${reviewerHeadSha}: ${result.reason}`);
              observeReviewLane({ suppressed: true, reason: result.reason });
              return { dispatched: false, reason: result.reason };
            }
            const { claim } = result;
            if (claim.parked) return { dispatched: false, reason: HAMMER_REVIEW_CYCLE_PARKED };
            if (claim.changes === 0) {
              const afterClaim = stmtGetReviewRow.get(repoPath, prNumber);
              const unchangedShape = afterClaim && current &&
                ['review_status', 'reviewer_session_uuid', 'failed_at'].every(
                  field => afterClaim[field] === current[field]
                );
              // PENDINGCLAIM-03: mirror each selected CAS's WHERE, not the
              // stricter admission classifier. These helpers affect logs only.
              // PENDINGCLAIM-04: row columns come from the post-CAS re-read; the
              // snapshot predates the reviewer wait, during which the PR can
              // merge. The branch and its failure message stay the snapshot's.
              const row = afterClaim;
              const terminalRow = evidence => row?.review_status === 'failed' ||
                (row?.review_status === 'pending' && Boolean(row.failed_at) && evidence);
              const message = (current?.failure_message ?? '').toLowerCase();
              const claimableByBranch = {
                pending: () => ['pending', 'pending-upstream'].includes(row?.review_status) &&
                  row.pr_state !== 'merged',
                'token-refresh': () => (
                  ['failed', 'pending-upstream'].includes(row?.review_status) ||
                  (row?.review_status === 'pending' && Boolean(row.failed_at && row.reviewer_head_sha))
                ) && row.pr_state !== 'merged' && (
                  message.startsWith('[token-refresh-pending]') ||
                  message.includes('broker claude reviewer token expires too soon for subprocess handoff')
                ),
                'daemon-bounce': () => terminalRow(true) && row.pr_state !== 'merged' &&
                  message.startsWith('[daemon-bounce]') &&
                  (row.infra_auto_recover_attempts ?? 0) < INFRA_AUTO_RECOVER_CAP,
                infra: () => terminalRow(Boolean(row?.failed_at && row?.reviewer_head_sha)) &&
                  ((row.infra_auto_recover_attempts ?? 0) < INFRA_AUTO_RECOVER_CAP || cascadeRetryDue),
                'review-population': () => terminalRow(row?.reviewer_head_sha != null &&
                  reviewerHeadSha != null && row.reviewer_head_sha === reviewerHeadSha) && (
                  (row.review_population_retry_head_sha ?? '') !== (reviewerHeadSha ?? '') ||
                  row.review_population_retry_attempts < reviewPopulationRetryConfig.maxAttempts
                ) && /no github review[\s\S]*found|generated-but-not-posted|generated but not posted/.test(message),
                'unknown-failure': () => terminalRow(row?.reviewer_head_sha != null &&
                  reviewerHeadSha != null && row.reviewer_head_sha === reviewerHeadSha) &&
                  row.review_attempts < REVIEW_UNKNOWN_FAILURE_MAX_RETRIES &&
                  /command failed with code |command exited with code |non-zero exit code |non-zero exit /.test(message) &&
                  (message.startsWith('[unknown]') || !/^\[[\s\S]*\]/.test(message)),
              };
              const stillClaimable = claimableByBranch[claimBranch]();
              console.log(unchangedShape && stillClaimable
                ? `[watcher] claim-shape-mismatch branch=${claimBranch} status=${afterClaim.review_status} repo=${repoPath} pr=${prNumber}`
                : `[watcher] Lost claim race on ${repoPath}#${prNumber} snapshot_status=${current?.review_status ?? 'missing'} — another watcher is handling this PR (or its row is now in a non-claimable state). Skipping.`
              );
              return { dispatched: false, reason: 'claim-race-lost' };
            }
            if (route.reviewerModel === 'codex') {
              const account = refreshCodexAccount();
              if (account.hold) {
                if (preClaimRow) releaseUnexecutedReviewClaim();
                else stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                this.refundDepthSpill('codex-account-hold');
                this.retainWakeForCapacity();
                return { dispatched: false, reason: account.reason };
              }
              route = { ...route, codexBrokerProvider: account.provider };
            }
            // Stamp account attribution for every successful claim, including
            // new PRs and infra retries, before any reviewer can fail.
            const routingUpdate = stmtUpdateReviewRouting.run(route.reviewerModel, linearTicketId,
              route.reviewerModel === 'codex' ? route.codexBrokerProvider || 'codex' : null,
              repoPath, prNumber, reviewerSessionUuid
            );
            if (routingUpdate.changes !== 1) return { dispatched: false, reason: 'claim-race-lost' };
            console.log(`[watcher] reviewer-route-admitted ${repoPath}#${prNumber} head=${reviewerHeadSha || 'unknown'} `
              + `session=${reviewerSessionUuid} preferred=${preferredReviewerModel} reviewer=${route.reviewerModel}`);
            markWatcherSpawnDecision({
              repo: repoPath,
              pr_number: prNumber,
              decision: 'claimed',
              reviewer_model: route.reviewerModel,
              failure_class: infraRecoveryClass || populationRetry.failureClass || unknownFailureClass || null,
              previous_status: current?.review_status || existing?.review_status || null,
            });
            if (tokenRefreshRecovery) {
              console.log(
                `[watcher] Claimed token-refresh-held review ${repoPath}#${prNumber} ` +
                  `(class=${infraRecoveryClass}, uncharged; infra attempts stay ${infraRecoveryAttempts}/${INFRA_AUTO_RECOVER_CAP})`
              );
            } else if (infraRecoveryClass) {
              const claimedInfraAttempts = Number(stmtGetReviewRow.get(repoPath, prNumber)?.infra_auto_recover_attempts || 0);
              console.log(
                `[watcher] Claimed infra-failed review ${repoPath}#${prNumber} ` +
                  `(class=${infraRecoveryClass}, infra attempt ${claimedInfraAttempts}/${INFRA_AUTO_RECOVER_CAP})`
              );
            }
            if (unknownFailureRetryable) {
              console.log(
                `[watcher] Claimed unknown-failed review ${repoPath}#${prNumber} ` +
                  `(attempt ${unknownFailureAttempts + 1}/${REVIEW_UNKNOWN_FAILURE_MAX_RETRIES})`
              );
            }
            if (reviewPopulationRetryable) {
              console.log(
                `[watcher] Claimed review-population retry ${repoPath}#${prNumber} ` +
                  `(class=${populationRetry.failureClass}, attempt ${populationRetry.attempts + 1}/${reviewPopulationRetryConfig.maxAttempts})`
              );
            }
            if (afterClaim) {
              try {
                await afterClaim({
                  repoPath,
                  prNumber,
                  reviewerHeadSha,
                  reviewerSessionUuid,
                });
              } catch (err) {
                console.warn(
                  `[watcher] afterClaim observer failed for ${repoPath}#${prNumber}; continuing reviewer spawn:`,
                  err?.message || err
                );
              }
            }

            // Freshness re-check (2026-05-18): `subject` was populated from the
            // per-adapter snapshot cache that `discoverSubjects` warmed at the
            // START of the tick. Long ticks (5-min reviewer timeouts × multiple
            // PRs) can take 30+ min, by which time a PR may have been closed,
            // merged, or admin-resolved by the operator. Spawning a reviewer
            // for a PR that's no longer open is wasted work that also delays
            // the next PR's spawn in the serial loop. Re-fetch state directly
            // from GitHub right before the spawn and skip if no longer open.
            try {
              const freshPR = afterClaim
                ? await fetchPullRequestHeadAndState(repoPath, prNumber, { execFileImpl: execFileAsync })
                : await readPreflight('freshness');
              await reconcileExplicitRequests(freshPR.headRefOid || null, freshPR.state !== 'open' || Boolean(freshPR.mergedAt));
              if (freshPR.mergedAt) {
                console.log(
                  `[watcher] PR ${repoPath}#${prNumber} was merged since tick-start snapshot — marking row + skipping reviewer spawn`
                );
                retainedWatcherWakes?.drop(wakeIdentity);
                persistPRStateToMirror(ROOT, { db, repo: repoPath, prNumber, prState: 'merged', mergedAt: freshPR.mergedAt });
                return { dispatched: false, reason: 'pr-merged-before-spawn' };
              }
              if (freshPR.state !== 'open') {
                console.log(
                  `[watcher] PR ${repoPath}#${prNumber} was closed since tick-start snapshot (state=${freshPR.state}) — marking row + skipping reviewer spawn`
                );
                retainedWatcherWakes?.drop(wakeIdentity);
                persistPRStateToMirror(ROOT, { db, repo: repoPath, prNumber, prState: 'closed', closedAt: new Date().toISOString() });
                return { dispatched: false, reason: 'pr-closed-before-spawn' };
              }
              const heldBeforeSpawn = isOperatorHeld(freshPR.labels);
              const exhaustedHoldBeforeSpawn = checkExhaustedHold && freshPR.headRefOid === reviewerHeadSha
                && heldBeforeSpawn && !explicitIntentForHead();
              if (exhaustedHoldBeforeSpawn || (holdReleaseId && (!Array.isArray(freshPR.labels) || heldBeforeSpawn))) {
                // This claim never executed. Restore the complete pre-claim
                // state for this exact session, without granting a retry.
                if (holdReleaseId && heldBeforeSpawn) observeHoldRelease({ db, repo: repoPath, prNumber,
                  headSha: freshPR.headRefOid || subject.headSha, liveLabels: freshPR.labels });
                releaseUnexecutedReviewClaim();
                reviewerHeadDispatchLease.release(dispatchLeaseKey);
                if (exhaustedHoldBeforeSpawn) {
                  recordExhaustedHold();
                  observeReviewLane({ suppressed: true, reason: exhaustedHoldReason });
                  return { dispatched: false, reason: exhaustedHoldReason };
                }
                return { dispatched: false, reason: 'hold-reapplied-before-spawn' };
              }
              const freshHeadSha = freshPR.headRefOid || null;
              if (
                reviewerHeadSha &&
                freshHeadSha &&
                String(freshHeadSha) !== String(reviewerHeadSha)
              ) {
                console.log(
                  `[watcher] PR ${repoPath}#${prNumber} head moved since reviewer claim ` +
                  `${String(reviewerHeadSha).slice(0, 12)} → ${String(freshHeadSha).slice(0, 12)} — ` +
                  'releasing claim and skipping stale reviewer spawn'
                );
                retainedWatcherWakes?.drop(wakeIdentity);
                stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                return { dispatched: false, reason: 'head-moved-before-spawn' };
              }
            } catch (err) {
              if (holdReleaseId) {
                releaseUnexecutedReviewClaim();
                reviewerHeadDispatchLease.release(dispatchLeaseKey);
                return { dispatched: false, reason: 'hold-release-read-deferred' };
              }
              if (reviewerPoolConfig.enabled) {
                releaseUnexecutedReviewClaim();
                this.retainWakeForCapacity();
                console.warn(`[watcher] queued reviewer freshness read deferred for ${repoPath}#${prNumber}: ${err?.message || err}`);
                return { dispatched: false, reason: 'freshness-read-deferred' };
              }
              // Non-fatal — proceed with spawn rather than block. A failed
              // freshness check is no worse than not having one at all.
              console.warn(
                `[watcher] freshness re-check failed for ${repoPath}#${prNumber}; proceeding with spawn:`,
                err?.message || err
              );
            }
            await readPreflight('triage');
            const preSpawnReconciliation = await readPreflight('drafts');
            if (preSpawnReconciliation.skipSpawn) {
              console.log(
                `[watcher] Skipping reviewer spawn for ${repoPath}#${prNumber}: ` +
                `fresh pending draft retained for ${preSpawnReconciliation.selfLogin} ` +
                `until ${preSpawnReconciliation.respawnDeadlineUtc || 'unknown deadline'}`
              );
              stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
              return { dispatched: false, reason: 'fresh-pending-draft-retained' };
            }

            // Final-round inputs come from the durable per-PR follow-up ledger,
            // not from `reviewed_prs.review_attempts`. Two reasons (reviewer
            // blocking issues #1 and #2):
            //
            //   1. `review_attempts` is incremented for failed posts / OAuth
            //      crashes / reviewer timeouts as well as successful posts. A
            //      transient post failure should not count as a remediation
            //      cycle and must not silently trip the lenient threshold.
            //
            //   2. An elevated legacy/operator cap must continue to describe
            //      the active PR cycle when it is higher than the current
            //      risk-class tier. Otherwise a PR that already consumed more
            //      rounds than the new tier allows would be silently cut off.
            //
            // `summarizePRRemediationLedger` reads currentRound from terminal
            // follow-up jobs (the only place a remediation cycle is actually
            // recorded as completed) and the latest job's persisted maxRounds.
            const ledger = summarizePRRemediationLedger(ROOT, {
              repo: repoPath,
              prNumber,
            });
            const roundBudget = resolveRoundBudgetForJob({
              linearTicketId,
              riskClass: ledger.latestRiskClass,
            }, { rootDir: ROOT });
            const reviewAttemptNumber = ledger.completedRoundsForPR + 1;
            const maxRemediationRounds = resolveMaxRemediationRounds({
              roundBudget: roundBudget.roundBudget, latestMaxRounds: ledger.latestMaxRounds,
            });
            const completedRemediationRounds = Number.isFinite(Number(ledger.completedRoundsForPR))
              ? Math.max(0, Math.floor(Number(ledger.completedRoundsForPR)))
              : 0;
            const passKind = forcedReviewIntent ? 'rereview' : reviewerSafetyPassKind({
              current,
              hasPriorPostedReview: dispatchHasPriorPostedReview,
              hasPriorCompletedReview: Boolean(stmtHasCompletedReview.get(repoPath, prNumber)),
              completedRemediationRounds,
            });
            const reviewDbAttemptNumber = nextReviewerPassAttemptNumber(ROOT, {
              repo: repoPath,
              prNumber,
              passKind,
              fallbackReviewAttempts: current?.review_attempts || 0,
            });
            const ciAdmission = await readPreflight('ci');
            if (!ciAdmission.proceed) {
              if (depthSpillReserved) {
                firstPassSpilloverController?.refundSpill?.({
                  repo: repoPath,
                  prNumber,
                  toWorkerClass: reviewerWorkerClassForRoute(route),
                  reason: ciAdmission.reason,
                });
                depthSpillReserved = false;
              }
              if (ciAdmission.reason === 'head-conflicting') {
                const owner = selectRebaseOwner(reviewerHeadSha, completedRemediationRounds, maxRemediationRounds);
                const parked = stmtMarkRereviewCiBlocked.run(attemptAt, `[head-conflicting] ${owner}`,
                  attemptAt, reviewerHeadSha, pendingRevisionRef, reviewerSessionUuid, repoPath, prNumber);
                if (parked.changes === 1) {
                  console.log(`[watcher] head-conflicting repo=${repoPath} pr=${prNumber} head=${reviewerHeadSha} owner=${owner}`);
                  await wakeRebaseOwner(owner, stmtGetReviewRow.get(repoPath, prNumber));
                } else stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
              } else if (ciAdmission.parkReview && ciAdmission.parkReviewStatus === REREVIEW_CI_BLOCKED_STATUS) {
                const failureMessage = ciAdmission.failureMessage
                  || `[ci-regression-no-job] Review for ${repoPath}#${prNumber} is parked because external CI failed and no follow-up job exists to requeue.`;
                const parked = stmtMarkRereviewCiBlocked.run(
                  attemptAt,
                  failureMessage,
                  attemptAt,
                  reviewerHeadSha,
                  pendingRevisionRef,
                  reviewerSessionUuid,
                  repoPath,
                  prNumber
                );
                if (parked.changes === 1) {
                  console.warn(
                    `[watcher] Parked CI-blocked review for ${repoPath}#${prNumber}: ` +
                      `failed external CI with no remediation job left (${ciAdmission.reason}).`
                  );
                  // CIBLOCKHAM-01: the hammer owns the red head from this tick.
                  await maybeRouteCiBlockedToHammer({
                    ciAdmission, rootDir: ROOT, db, repoPath, prNumber,
                    existing: stmtGetReviewRow.get(repoPath, prNumber) || current,
                    subjectRef: subject.ref, currentRevisionRef: subject.headSha || pendingRevisionRef,
                    labelNames: prLabelNames, execFileImpl: execFileAsync,
                  });
                } else {
                  stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                }
              } else {
                stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
              }
              markWatcherSpawnDecision({
                repo: repoPath,
                pr_number: prNumber,
                decision: ciAdmission.reason,
                failure_class: ciAdmission.reason?.startsWith('ci-regression')
                  ? 'ci-regression'
                  : null,
                previous_status: current?.review_status || existing?.review_status || null,
                reviewer_head_sha: reviewerHeadSha,
              });
              return { dispatched: false, reason: ciAdmission.reason };
            }
            const vocabularyFatigueFinding = await readPreflight('fatigue');
            if (vocabularyFatigueFinding) {
              console.log(
                `[watcher] vocabulary fatigue ${repoPath}#${prNumber}: ` +
                  `stem=${vocabularyFatigueFinding.stem} ` +
                  `count=${vocabularyFatigueFinding.count}/${vocabularyFatigueFinding.window}`
              );
            }

            const hcpPrecheck = await enforceHcpPreSpawnReadiness({
              repoPath,
              prNumber,
              rootDir: ROOT,
              statements: ctx.statements,
              attemptAt,
              maxRemediationRounds,
              getHcpHealthzForTick: () => readPreflight('hcp'),
            });
            if (!hcpPrecheck.proceed) {
              this.retainWakeForCapacity();
              return { dispatched: false, reason: 'hcp-precheck-not-ready' };
            }

            // A published hammer head needs its own review. Reviewer admission
            // still follows publication custody and the review budgets:
            //
            // (1) A live closer can suppress competing review while it owns
            //     publication. The exact-head handoff releases that custody.
            //
            // (2) Hard review ceiling — independently, never land more than
            //     (round budget + 1) reviews for one PR, so the adversarial
            //     review count is bounded even if (1) is bypassed.
            //
            // (3) Hard attempt ceiling — failed/running attempts are not
            //     reviews and must not spend (2), but they still need their own
            //     larger fuse so a broken reviewer path cannot retry forever.
            const priorHead = readDeliveredHead();
            const recordedReversal = primaryReversalReviewContext(pendingPrimaryReversalReviewIntent(db, {
              repo: repoPath, prNumber, headSha: reviewerHeadSha,
            }), reviewerHeadSha);
            let reversalReview = recordedReversal || (priorHead && priorHead !== reviewerHeadSha
              ? { headSha: reviewerHeadSha, reviewedHead: priorHead, unavailable: true } : null);
            if (reversalReview?.reviewedHead) {
              const prior = db.prepare(`SELECT body_md FROM reviewer_passes WHERE repo = ? AND pr_number = ?
                AND head_sha = ? AND pass_kind IN ('first-pass', 'rereview')
                AND status = 'completed' AND gh_comment_id IS NOT NULL
                ORDER BY attempt_number DESC LIMIT 1`).get(repoPath, prNumber, reversalReview.reviewedHead);
              if (prior?.body_md) reversalReview = { ...reversalReview, previousReview: prior.body_md.slice(0, 12000) };
            }
            let skipReviewerSpawnReason = null;
            if (forcedReviewIntent && !recordedReversal) {
              const budget = resolveFirstPassReviewBudgetSuppression({
                rootDir: ROOT, domainId, repoPath, prNumber, linearTicketId,
                reviewRow: existing, currentHeadSha: reviewerHeadSha, labelNames: prLabelNames, db,
              });
              if (budget.suppressed && budget.reason !== 'same-head-already-reviewed') {
                skipReviewerSpawnReason = budget.reason;
              }
            }
            if (passKind === 'rereview') {
              // A durable explicit intent is subject to the normal ceilings, so
              // its operator marker only bypasses closer-head suppression.
              const explicitOperatorReviewRetrigger = isExplicitOperatorReviewRetrigger(current);
              const orphanHeadReview = isOrphanHeadReviewRequested(current, reviewerHeadSha);
              const handoffReviewBypass = !forcedReviewIntent && (isExhaustedHeadVerdictRequested(current, reviewerHeadSha) || orphanHeadReview || hammerHandoffReviewBypass({ db, rootDir: ROOT, repo: repoPath,
                prNumber, headSha: reviewerHeadSha, row: current }));
              const closerHead = await readPreflight('closer');
              if (closerHead?.suppressed && !explicitOperatorReviewRetrigger && !orphanHeadReview && !handoffReviewBypass
                && !(recordedReversal && !['closer-publication-in-progress', 'closer-publication-unconfirmed'].includes(closerHead.reason))) {
                console.log(
                  `[watcher] Skipping re-review for ${repoPath}#${prNumber}: head ` +
                  `${String(reviewerHeadSha || '').slice(0, 12)} is a terminal closer commit ` +
                  `(${closerHead.reason}); hammer remediation is terminal — deferring to the ` +
                  `close path. No attempt budget consumed.`,
                );
                skipReviewerSpawnReason = 'terminal-closer-head';
              } else if (closerHead?.suppressed) {
                console.log(
                  `[watcher] Allowing explicit re-review for ${repoPath}#${prNumber}: head ` +
                  `${String(reviewerHeadSha || '').slice(0, 12)} is a terminal closer commit ` +
                  `(${closerHead.reason}), but an exact-head operator, orphan or hammer handoff owns this pass.`
                );
              }

              const hardReviewCeiling = resolveHardReviewCeiling(maxRemediationRounds);
              const hardReviewAttemptCeiling = resolveHardReviewAttemptCeiling(maxRemediationRounds);
              // FSR-06B: a VERIFIED trailer-only re-review request (empty delta
              // from the reviewed head, checked against local git above) may
              // pass both fuses once, exactly like an operator retrigger.
              const fleetSelfRepairTrailerOnlyBypass = !forcedReviewIntent && fleetSelfRepairRereview.honored;
              const reviewCeilingBypassDetail = recordedReversal ? 'the bounded reversal review owns this head' : explicitOperatorReviewRetrigger
                ? 'rereview_reason is an operator retrigger marker'
                : 'rereview_reason is a verified FSR-06B trailer-only re-review request';
              // REVIEW-DEDUP: both fuses apply to the current proposed head.
              // A completed or failed review of a stale head is audit history,
              // not a reason to deny the required exact-head review after
              // remediation. Same-head passes remain bounded by both fuses.
              const priorReviewCount = countReviewCeilingUnits({
                db,
                rootDir: ROOT,
                repoPath,
                prNumber,
                headSha: reviewerHeadSha,
                fallbackReviewAttempts: Number(current?.review_attempts || 0),
              });
              if (
                !skipReviewerSpawnReason &&
                priorReviewCount >= hardReviewCeiling &&
                (forcedReviewIntent || !explicitOperatorReviewRetrigger) &&
                !fleetSelfRepairTrailerOnlyBypass && !handoffReviewBypass && !recordedReversal
              ) {
                console.log(
                  `[watcher] Skipping re-review for ${repoPath}#${prNumber}: hard review ` +
                  `ceiling reached (${priorReviewCount} review ceiling units >= ${hardReviewCeiling}); ` +
                  `adversarial reviews are capped per PR — deferring to the close path. ` +
                  `No attempt budget consumed.`,
                );
                skipReviewerSpawnReason = 'hard-review-ceiling';
              } else if (!skipReviewerSpawnReason && priorReviewCount >= hardReviewCeiling) {
                console.log(
                  `[watcher] Allowing explicit re-review for ${repoPath}#${prNumber}: ` +
                  `hard review ceiling reached (${priorReviewCount} review ceiling units >= ` +
                  `${hardReviewCeiling}), but ${reviewCeilingBypassDetail}.`
                );
              }
              const priorReviewAttemptCount = countReviewCeilingAttempts({
                db,
                rootDir: ROOT,
                repoPath,
                prNumber,
                headSha: reviewerHeadSha,
                fallbackReviewAttempts: Number(current?.review_attempts || 0),
              });
              if (
                !skipReviewerSpawnReason
                && priorReviewAttemptCount >= hardReviewAttemptCeiling
                && (forcedReviewIntent || !explicitOperatorReviewRetrigger)
                && !fleetSelfRepairTrailerOnlyBypass && (!handoffReviewBypass || isExhaustedHeadVerdictRequested(current, reviewerHeadSha))
              ) {
                console.log(
                  `[watcher] Skipping re-review for ${repoPath}#${prNumber}: hard review ` +
                  `attempt ceiling reached (${priorReviewAttemptCount} reviewer attempts >= ` +
                  `${hardReviewAttemptCeiling}); failed/running attempts are capped separately ` +
                  `from landed reviews — deferring to the close path. No attempt budget consumed.`,
                );
                skipReviewerSpawnReason = 'hard-review-attempt-ceiling';
              } else if (!skipReviewerSpawnReason && priorReviewAttemptCount >= hardReviewAttemptCeiling) {
                console.log(
                  `[watcher] Allowing explicit re-review for ${repoPath}#${prNumber}: ` +
                  `hard review attempt ceiling reached (${priorReviewAttemptCount} reviewer attempts >= ` +
                  `${hardReviewAttemptCeiling}), but ${reviewCeilingBypassDetail}.`
                );
              }
            }

            if (skipReviewerSpawnReason) {
              const pendingIntent = pendingReviewIntent();
              const refusedIntent = forcedReviewIntent || (isRemediationReviewIntent(pendingIntent) ? pendingIntent : null);
              if (refusedIntent) {
                settleExplicitReviewIntent(db, refusedIntent, skipReviewerSpawnReason);
                await reconcileExplicitRequests();
              }
              stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
              console.log(
                `[watcher] Released reviewer claim for ${repoPath}#${prNumber} after ` +
                `${skipReviewerSpawnReason}; continuing to watcher close/maintenance path.`
              );
              // An FSR-06B request that a fuse refused must not park as pending.
              declineFleetSelfRepairRereview(skipReviewerSpawnReason);
              return { dispatched: false, reason: skipReviewerSpawnReason };
            } else {
              const selectedClaudeAccount = getClaudeAccountSelection();
              if (route.reviewerModel === 'claude' && (!selectedClaudeAccount || selectedClaudeAccount.hold)) {
                stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                this.retainWakeForCapacity();
                return { dispatched: false, reason: selectedClaudeAccount?.reason || 'claude-account-evidence-unknown' };
              }
              credentialProbeKey = reviewerCredentialKey(route.reviewerModel, selectedClaudeAccount?.provider);
              const credentialOutageGate = shouldPauseReviewerModel(ROOT, credentialProbeKey);
              if (credentialOutageGate.probe) credentialProbeReservation = credentialOutageGate;
              if (credentialOutageGate.paused) {
                stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                markWatcherSpawnDecision({
                  repo: repoPath,
                  pr_number: prNumber,
                  decision: 'reviewer-credential-outage-hold',
                  failure_class: 'oauth-broken',
                  next_retry_after: credentialOutageGate.nextProbeAfter ||
                    credentialOutageGate.state?.nextProbeAt ||
                    null,
                });
                this.retainWakeForCapacity();
                return { dispatched: false, reason: 'reviewer-credential-outage-hold' };
              }
              if (credentialOutageGate.probe) {
                console.log(
                  `[watcher] Allowing reviewer credential outage probe for ${repoPath}#${prNumber}: ` +
                  `${route.reviewerModel} hold expired` +
                  (credentialOutageGate.nextProbeAfter ? ` at ${credentialOutageGate.nextProbeAfter}` : '')
                );
              }
              // Count only work that made it through defer, budget, dedupe,
              // claim, freshness, and routing checks and is about to enter the
              // actual spawn path.  Pending rows held by an active follow-up,
              // a backoff, or a terminal closer are not a watcher no-progress
              // incident.
              healthProbe?.recordOpenPending?.(healthTick, {
                repo: repoPath,
                prNumber,
                hasCompletedReviewRound: Boolean(stmtHasCompletedReview.get(repoPath, prNumber))
                  || Boolean(dispatchHasPriorPostedReview || current?.posted_at)
                  || completedRemediationRounds > 0,
              });
              dispatchCandidate.spawnClaudeAccountSelection = selectedClaudeAccount;
              // A previous dispatch may have capped corporate quota since the tick's snapshot.
              // Share the refreshed account with both fallback selection stages.
              afhGrounding = { ...afhGrounding, codexAccountSelection: refreshCodexAccount() };
              const spawnReviewerArgs = {
                verdictOnly: !recordedReversal && isExhaustedHeadVerdictRequested(current, reviewerHeadSha),
                ...(reversalReview ? { primaryReversalReview: reversalReview } : {}),
                ...reviewerArmExecution(route),
                ...(route.reviewerArmDefaultRoute ? { reviewerArmDefaultRoute: route.reviewerArmDefaultRoute } : {}),
                branch: subject.headRefName || subject.branch || null,
                claudeAccountSelection: selectedClaudeAccount || null,
                repo: repoPath,
                prNumber,
                reviewerModel: route.reviewerModel,
                geminiQuotaFallbackRoute: selectReviewerRouteForAttempt({
                  subject,
                  baseRoute: applyAfhReviewerRouteForAttempt({
                    subject,
                    baseRoute: applyGrokReviewerRoute({
                      builderClass: baseRoute.builderClass,
                      baseRoute: applyEffectiveReviewerRoute({
                        builderClass: baseRoute.builderClass, baseRoute, mode: 'off',
                        primaryReviewerQuotaCapped: false, routeTable: baseRoute.routeTable,
                      }),
                      mode: domainId === 'code-pr' ? grokReviewerMode : 'off',
                      primaryReviewerQuotaCapped: primaryReviewerQuotaCappedForRow(existing, {
                        expectedReviewerModel: baseRoute.reviewerModel,
                      }),
                      routeTable: baseRoute.routeTable,
                    }),
                    grounding: afhGrounding, geminiReviewerMode: 'off', grokReviewerMode, routeTable: baseRoute.routeTable,
                  }).route,
                  rootDir: ROOT, repoPath, prNumber, currentRow: existing,
                  headSha: reviewerHeadSha, afhGrounding, emitCacheEvent,
                }),
                onGeminiQuotaFallback: ({ reviewerModel, codexBrokerProvider, reviewerSessionUuid: nextSessionUuid, quotaBlocked, modelRefused }) => {
                  if (quotaBlocked) throw new Error('Gemini fallback route is quota blocked');
                  if (tenureReviewRequired && !tenureReviewerAllowed(prTenure, reviewerModel)) {
                    throw new Error('tenure-author-family');
                  }
                  transferGeminiFallbackSession(db, {
                    repo: repoPath, prNumber, previousSessionUuid: reviewerSessionUuid,
                    reviewerSessionUuid: nextSessionUuid, reviewerModel, codexBrokerProvider, explicitIntent: dispatchReviewIntent,
                  });
                  reviewerSessionUuid = nextSessionUuid;
                  reviewerRefusedModel ||= Boolean(modelRefused);
                  reviewerProcessStarted = false;
                  if (credentialProbeReservation?.probe) {
                    releaseReviewerCredentialProbe(ROOT, credentialProbeKey, credentialProbeReservation);
                    credentialProbeReservation = null;
                  }
                },
                rootDir: ROOT,
                codexBrokerProvider: route.codexBrokerProvider || 'codex',
                botTokenEnv: route.botTokenEnv,
                linearTicketId,
                labels: Array.isArray(subject.labels) ? subject.labels : [],
                builderTag: route.tag,
                crossModelReviewWaived: Boolean(crossModelWaiverReason),
                crossModelReviewWaiverReason: crossModelWaiverReason,
                reviewerHeadSha,
                reviewAttemptNumber,
                reviewDbAttemptNumber,
                completedRemediationRounds,
                passKind,
                // Queue admission uses delivered-comment evidence for fair
                // depth accounting; passKind above conservatively retains
                // rereview safety gates when capture lost the comment id.
                dispatchPassKind: reviewerDispatchPassKind(dispatchCandidate),
                pipelineGeminiSeats: dispatchCandidate.pipelineGeminiSeats,
                maxRemediationRounds,
                advisoryFindings: vocabularyFatigueFinding ? [vocabularyFatigueFinding] : [],
                reviewerSessionUuid,
                reviewerTimeoutMs,
                workspacePath: null,
                domainId,
                afhReviewerFallback: route.afhReviewerFallback || null,
                reviewerRuntimeAdapterOverride: domainReviewerRuntimeAdapter,
                onReviewerRuntimeStarted: () => {
                  dispatchCandidate.markAdmissionStarted?.();
                  if (depthSpillReserved) {
                    firstPassSpilloverController?.commitSpill?.({ repo: repoPath, prNumber });
                    depthSpillReserved = false;
                  }
                },
                onReviewerTimeoutPlan: ({ timeoutMs, sessionUuid }) => {
                  if (sessionUuid !== reviewerSessionUuid || !extendReviewerLeaseForPlan(db, {
                    repo: repoPath, prNumber, sessionUuid, timeoutMs,
                  })) throw new Error('Gemini chunk plan no longer owns the review claim');
                },
                onReviewerPgid: ({ pgid, spawnedAt }) => {
                  dispatchCandidate.markAdmissionStarted?.();
                  dispatchCandidate.markReviewerSpawned?.();
                  reviewerProcessStarted = true;
                  retainedWatcherWakes?.drop(wakeIdentity);
                  healthProbe?.recordSpawn?.(healthTick, {
                    repo: repoPath,
                    prNumber,
                    at: spawnedAt,
                  });
                  persistReviewerPgid({
                    pgid,
                    reviewerSessionUuid,
                    repoPath,
                    prNumber,
                    startedAt: spawnedAt,
                    reviewerTimeoutMs,
                    handlePollErrorImpl: handlePollError,
                  });
                },
              };
              // An admission hold on the replacement must not turn the
              // primary's model refusal into a retryable same-head failure.
              const settleReplacementResult = result => {
                if (result.ok || reviewerProcessStarted || !reviewerRefusedModel
                  || result.failureClass === 'reviewer-model-unavailable') return result;
                const detail = redactAndCap([result.failureClass, result.error].filter(Boolean).join(': ')
                  .replace(/\s+/gu, ' ').trim(), 300) || 'unknown failure';
                console.warn(`[watcher] Replacement reviewer could not start for ${repoPath}#${prNumber}: ${detail}`);
                return { ok: false, failureClass: 'reviewer-model-unavailable',
                  error: 'Reviewer model was refused and its replacement could not start.' };
              };
              let reviewRowSettled = false;
              let reviewRowPosted = false;
              let handoffPromise = null;
              const handoff = result => {
                if (handoffPromise) return handoffPromise;
                handoffPromise = startReviewerHandoff(repoPath, prNumber, async () => {
                  const startedAt = Date.now();
                  try {
                    return await maybeInlineFinalHammerAfterReview({ rootDir: ROOT, repoPath, prNumber,
                      result, passKind, completedRemediationRounds, maxRemediationRounds,
                      subjectRef: subject.ref, currentRevisionRef: subject.ref.revisionRef,
                      labelNames: prLabelNames, projectGateStatusSafe, execFileImpl: execFileAsync,
                      operatorSurface, logger: console, handlePostedReviewRowImpl: handlePostedReviewRow });
                  } finally {
                    console.log(`[watcher] reviewer settlement timing repo=${repoPath} pr=${prNumber} step=inline-final-hammer elapsed_ms=${Date.now() - startedAt}`);
                  }
                });
                void handoffPromise.finally(() => dispatchCandidate.onAdmissionReady?.()).catch(() => {});
                return handoffPromise;
              };
              const pipelineEnabled = isPipelineEnabled(domainAdapterSet.domainConfig);
              if (spawnReviewerArgs.reviewerArm) spawnReviewerArgs.onReviewerArmFallback = (fallback) => {
                if (tenureReviewRequired && !tenureReviewerAllowed(prTenure, fallback.reviewerModel)) {
                  throw new Error('tenure-author-family');
                }
                // Arm admission fails before runtime start: retain the same
                // session and do not touch Gemini quota/probe reservations.
                transferReviewerFallbackSession(db, {
                  ...fallback, repo: repoPath, prNumber, previousSessionUuid: reviewerSessionUuid,
                  explicitIntent: dispatchReviewIntent,
                });
                reviewerSessionUuid = fallback.reviewerSessionUuid;
                reviewerProcessStarted = false;
              };
              if (admissionSettlementSplitEnabled && !pipelineEnabled) spawnReviewerArgs.onPostOperationSettled = (postedResult) => {
                if (reviewRowSettled) return;
                reviewerRefusedModel ||= postedResult.failureClass === 'reviewer-model-unavailable';
                postedResult = settleReplacementResult(postedResult);
                // Account/seat holds can settle through this callback without
                // ever starting a process. Keep the claim for intent requeue.
                if (dispatchReviewIntent && !postedResult.ok && mayRequeueReviewIntent()) return;
                // Size failures include an awaited PR-update handoff. Leave
                // those to the caller settlement path below, which retains
                // the head reservation until the receipt and alert are saved.
                if (!postedResult.ok && ['reviewer-prompt-too-large', 'reviewer-chunk-budget-exceeded'].includes(postedResult.failureClass)) return;
                const rowSettlementStartedAt = Date.now();
                const settlement = settleReviewerAttempt({
                  rootDir: ROOT,
                  repoPath,
                  prNumber,
                  result: postedResult,
                  reviewerSessionUuid,
                  reviewerHeadSha,
                  env: process.env,
                  maxRemediationRounds,
                  reviewerModel: postedResult.effectiveReviewerModel || route.reviewerModel,
                  markReviewHeartbeat: markWatcherReviewHeartbeat,
                });
                console.log(`[watcher] reviewer settlement timing repo=${repoPath} pr=${prNumber} step=durable-row-settlement elapsed_ms=${Date.now() - rowSettlementStartedAt}`);
                reviewRowSettled = true;
                reviewRowPosted = settlement?.posted !== false;
                dispatchCandidate.durablePostedAt = postedResult.durablePostedAt;
                if (reviewRowPosted) handoff(postedResult);
                releaseReviewerReservation();
                releaseAdmissionCapacity?.({ dispatched: true });
              };
              // ARC-13: when the domain enables the sequential review pipeline
              // (default OFF), drive the two-stage pipeline instead of a single
              // review and post the Win 2 rollup. Gate-off is byte-identical:
              // the else-branch is the unchanged v1 single `spawnReviewer` call.
              const waitThresholdExceeded = reviewerDispatchWaitPriority(dispatchCandidate) !== null;
              if (dispatchCandidate.retainedWakePriority || waitThresholdExceeded) {
                console.log(`[watcher] reviewer priority dispatch ${repoPath}#${prNumber}: `
                  + `retained_wake=${Boolean(dispatchCandidate.retainedWakePriority)} `
                  + `wait_threshold_exceeded=${waitThresholdExceeded}`);
              }
              const intentBeforeDispatch = pendingReviewIntent();
              const priorityBeforeDispatch = priorityReviewIntent(intentBeforeDispatch);
              if (priorityBeforeDispatch && priorityBeforeDispatch.request_id !== forcedReviewIntent?.request_id) {
                stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                return { dispatched: false, reason: 'explicit-review-intent-changed' };
              }
              dispatchReviewIntent = forcedReviewIntent || intentBeforeDispatch;
              if (dispatchReviewIntent) {
                const consumed = db.transaction(() => consumeExplicitReviewIntent(db, dispatchReviewIntent, {
                  headSha: reviewerHeadSha, sessionUuid: reviewerSessionUuid,
                })).immediate();
                if (!consumed) {
                  stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                  await reconcileExplicitRequests();
                  return { dispatched: false, reason: 'explicit-review-intent-no-longer-pending' };
                }
                console.log(`[watcher] ${forcedReviewIntent ? 'explicit re-review' : 'remediation review'} intent consumed for ${repoPath}#${prNumber}`
                  + ` head=${reviewerHeadSha} request=${dispatchReviewIntent.request_id}`);
              }
              reviewerSpawned = true;
              let result;
              try {
                result = pipelineEnabled
                  ? await runWatcherGatedReviewPipeline({
                    domainConfig: domainAdapterSet.domainConfig,
                    domainId,
                    repoPath,
                    prNumber,
                    reviewerHeadSha,
                    riskClass: ledger.latestRiskClass,
                    reviewAttemptNumber,
                    spawnReviewerArgs,
                    stageStates: parsePipelineStageStates(ledger.pipeline_stage_states_json),
                  })
                  : await spawnReviewer(spawnReviewerArgs);
              } catch (error) {
                if (!reviewerRefusedModel || reviewerProcessStarted) {
                  if (dispatchReviewIntent) {
                    if (mayRequeueReviewIntent()) {
                      requeueUnstartedExplicitReviewDispatch(db, dispatchReviewIntent, reviewerSessionUuid);
                      stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                    } else refuseFailedExplicitReviewDispatch(db, dispatchReviewIntent, reviewerSessionUuid);
                    await reconcileExplicitRequests();
                  }
                  if (mayRequeueReviewIntent()) dispatchCandidate.retainWakeForCapacity?.();
                  if (credentialProbeReservation?.probe && !reviewerProcessStarted) {
                    try {
                      releaseReviewerCredentialProbe(ROOT, credentialProbeKey, credentialProbeReservation);
                    } catch (releaseError) {
                      console.warn(`[watcher] Credential probe release failed: ${releaseError?.message || releaseError}`);
                    }
                  }
                  throw error;
                }
                result = settleReplacementResult({ ok: false, error: error?.message || String(error) });
              }
              reviewerRefusedModel ||= result.failureClass === 'reviewer-model-unavailable';
              result = settleReplacementResult(result);
              // The non-split path has no early post callback to forward this
              // timestamp to admission's post-to-spawn handoff metric.
              if (Number.isFinite(result.durablePostedAt)) dispatchCandidate.durablePostedAt = result.durablePostedAt;
              if (result.ok && depthSpillReserved) {
                // A runtime may settle without the start callback. A successful
                // result still consumed the reserved spill.
                firstPassSpilloverController?.commitSpill?.({ repo: repoPath, prNumber });
                depthSpillReserved = false;
              }
              // Some runtime adapters settle without a process-start callback.
              // A failed launch keeps even a fresh, already-consumed wake alive.
              if (result.ok) retainedWatcherWakes?.drop(wakeIdentity);
              else if (mayRequeueReviewIntent()) dispatchCandidate.retainWakeForCapacity?.();
              if (!result.ok && mayRequeueReviewIntent() && dispatchReviewIntent) {
                requeueUnstartedExplicitReviewDispatch(db, dispatchReviewIntent, reviewerSessionUuid);
                stmtReleaseReviewerClaim.run(reviewerSessionUuid, repoPath, prNumber);
                await reconcileExplicitRequests();
              }
              if (!result.ok && reviewerRefusedModel && dispatchReviewIntent) {
                refuseFailedExplicitReviewDispatch(db, dispatchReviewIntent, reviewerSessionUuid);
                await reconcileExplicitRequests();
              }
              if (!result.ok && credentialProbeReservation?.probe && !reviewerProcessStarted) {
                try {
                  releaseReviewerCredentialProbe(ROOT, credentialProbeKey, credentialProbeReservation);
                } catch (releaseError) {
                  console.warn(`[watcher] Credential probe release failed: ${releaseError?.message || releaseError}`);
                }
              }

              if (!reviewRowSettled) {
                if (!result.ok && mayRequeueReviewIntent() && dispatchReviewIntent) {
                  return { dispatched: false, reason: 'explicit-review-launch-deferred' };
                }
                const settlement = await settleReviewerAttempt({
                  rootDir: ROOT,
                  repoPath,
                  prNumber,
                  result,
                  reviewerSessionUuid,
                  reviewerHeadSha,
                  builderTag: route.tag,
                  onSizeFailureSettled: () => {
                    releaseReviewerReservation();
                    releaseAdmissionCapacity?.({ dispatched: true });
                  },
                  env: process.env,
                  maxRemediationRounds,
                  reviewerModel: result.effectiveReviewerModel || route.reviewerModel,
                  // ARC-18: watcher owns the heartbeat singleton; thread it in.
                  markReviewHeartbeat: markWatcherReviewHeartbeat,
                });
                reviewRowPosted = settlement?.posted !== false;
              }
              try {
                if (!result.ok && result.failureClass === 'quota-probe-unavailable') {
                  return { dispatched: false, reason: result.failureClass };
                }
                if (reviewRowPosted) await handoff(result);
              } finally {
                releaseAdmissionCapacity?.({
                  dispatched: result.failureClass !== 'quota-probe-unavailable',
                });
              }
            }
          } finally {
            if (credentialProbeReservation?.probe && !reviewerSpawned) {
              try {
                releaseReviewerCredentialProbe(ROOT, credentialProbeKey, credentialProbeReservation);
              } catch (releaseError) {
                console.warn(`[watcher] Credential probe release failed: ${releaseError?.message || releaseError}`);
              }
            }
            this.refundDepthSpill('reviewer-not-spawned');
            releaseReviewerReservation();
            reviewerHeadDispatchLease.release(dispatchLeaseKey);
            // The detached tracker signals capacity only after this run has
            // settled and the pool's credential reservation has been released.
          }
        },
        supportsAdmissionSplit: Boolean(admissionSettlementSplitEnabled) && !isPipelineEnabled(domainAdapterSet.domainConfig),
      };
      if (depthSpillReserved) {
        firstPassSpilloverController?.handoffSpill?.({ repo: repoPath, prNumber });
      }
      if (reviewerPoolConfig.enabled) {
        enqueueReviewerDispatchCandidate(dispatchCandidate);
      } else {
        await dispatchCandidate.run();
      }
}
