import { codexReviewerAccountForGrounding, readCorporateCodexQuotaCooldown } from './codex-account-routing.mjs';
import { createExternalContributionHandler } from './watcher-external-contributions.mjs';
import { externalContributionsEnabled } from './watcher-title-guardrails.mjs';
import { watcherServiceTokenForRequest, checkReviewServiceIdentityAtBoot, observeReviewServiceToken } from './github-identity-boot.mjs';
import { githubTokenForTarget } from './github-owner-token.mjs';
import { createRepositoryRefresher, prewarmWatcherRepositoryTokens } from './watcher-repository-discovery.mjs';
import { ownerScopedOrgClient } from './watcher-additional-org-client.mjs';
import { ensureWorkerRegistryReady } from './adapters/agent-runtime/local/remediation.mjs';
import { prepareDispatchReadContext } from './dispatch-read-client.mjs';
import { shutdownAmaHammerBackgroundQueue } from './ama-hammer-background-dispatch.mjs';
import { resolveHqRoot } from './hq-root.mjs';
import { createOverloadRescueRetry } from './overload-rescue-retry.mjs';
import { withHoldRecordPoll } from './ama/hold-record.mjs';
import { evaluateCloserHoldsForPoll } from './ama/closer-hold-records.mjs';
import { WATCHER_POLL_INTERVAL_MS } from './watcher-poll-interval.mjs';
import { withGitHubAdapterReadTick } from './github-adapter-client.mjs';
import { createPollClosureReadCache } from './closure-evaluation-cache.mjs';
import { createWatcherLatencyMonitor, sampleWatcherPollMemory } from './watcher-latency.mjs';
import { runLowBudgetWatcherPoll } from './watcher-github-budget.mjs';
import { startRemediationCloserDrain } from './remediation-closer-queue.mjs';
import { withClosureLaunchStatusBatch } from './session-ledger-read-adapter.mjs';
import { fetchHammerPr } from './hammer-pr-read.mjs';
import { waitForReviewerHandoff } from './reviewer-admission-lifecycle.mjs';
import { withGitHubBudgetScope } from './rate-limit-throttle.mjs';
import { createHammerScratchSweepTicker } from './ama/hammer-scratch-sweep.mjs';
import { dropExportedConfigTree } from './watcher-env-scrub.mjs';
// Polls GitHub for new agent-built PRs and spawns reviewer agents.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { signalMalformedTitleFailure } from './watcher-fail-loud.mjs';
import { normalizeGithubMergeability, resolveMergeabilityWithSampling } from './github-mergeability.mjs';
import { createGitHubPRSubjectAdapter, parseSubjectExternalId } from './adapters/subject/github-pr/index.mjs';
import {
  canonicalRepositoryName, observeRepositoryIdentity, recoverRepositoryObservations,
} from './repository-identity.mjs';
import { withRepositoryStateCycle } from './repository-state-lock.mjs';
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
  FLEET_WIDE_FALSE_DEFERRAL_ALERT_DEBOUNCE_MS,
  FLEET_WIDE_FALSE_DEFERRAL_DISTINCT_LRQ_THRESHOLD,
  FLEET_WIDE_FALSE_DEFERRAL_REASON,
  FLEET_WIDE_FALSE_DEFERRAL_STATE_DIR,
  FLEET_WIDE_FALSE_DEFERRAL_WINDOW_MS,
  maybeFireFleetWideFalseDeferralAlert,
} from './fleet-wide-false-deferral-detector.mjs';
import {
  STUCK_DISPATCH_ALERT_DEBOUNCE_MS,
  STUCK_DISPATCH_ALERT_STATE_DIR,
  maybeFireMergeAgentStuckAlert,
  resolveStuckDispatchAlertDebounceMs,
} from './merge-agent-stuck-alert.mjs';
import {
  readReviewerBrokerSharedSecretBestEffort,
  resolveGeminiCredentialConcurrencyForDispatchCandidates,
  writeReviewerTokenUsageArtifactBestEffort,
} from './reviewer-runtime-support.mjs';
import {
  initReviewerRuntime,
  refreshReviewerRuntimeAdapter,
  resolveReviewerRuntimeAdapterForDomainId,
  reviewerRuntimeAdapterForRunRecord,
  reviewerRuntimeState,
} from './reviewer-runtime-adapter.mjs';
import {
  inFlightReviewerSessions,
  activeReviewerSpawns,
} from './reviewer-session-registry.mjs';
import {
  spawnReviewer,
  runWatcherGatedReviewPipeline,
  parsePipelineStageStates,
  settleReviewerAttempt,
  evaluateRoundBudgetForReview,
} from './reviewer-spawn-settle.mjs';
import {
  cancelReviewerRuntimeSession,
  processQueuedFenceCleanupJobs,
  sweepReviewerFencesOnStartup,
  waitForActiveReviewerFencesOnSigterm,
  exitAfterReviewerCleanup,
  exitForPollDeadline,
  shouldPreserveReviewersOnSigterm,
} from './reviewer-fence-sigterm.mjs';
import {
  defaultReviewerRouteFromEnv,
  applyEffectiveReviewerRoute,
  describeCrossModelReviewWaiver,
  normalizeReviewerModel,
  routeSubject,
  validateDefaultReviewerRouteConfig,
} from './adapters/subject/github-pr/routing.mjs';
import {
  loadRoleConfig,
  resetRoleConfigCache,
  resolveReviewPopulationRetryConfig,
} from './role-config.mjs';
import { validateStartupRoleRegistry } from './role-registry.mjs';
import { validateStartupDeliveryIdentity } from './adapters/comms/github-pr-comments/delivery-identity.mjs';
import { redactAndCap } from './adapters/comms/github-pr-comments/redaction.mjs';
import { isPipelineEnabled } from './domain-pipeline.mjs';
import { reconcileDuplicateFamilyLabels, runDuplicateFamilyCensusForWatcher } from './duplicate-family-state.mjs';
import { runAgyReviewerStartupChecks, warnIfAntigravityReviewerAuthUnavailable } from './watcher-agy-startup-preflight.mjs';
import { startArgusSecurityDrainForWatcherTick } from './argus-security-drain.mjs';
import { createCompositeOperatorSurface } from './adapters/operator/index.mjs';
import { createPrTrustGate, resolveTrustedIdentityAllowlist } from './untrusted-pr-gate.mjs';
import {
  MERGE_AGENT_DISPATCHED_LABEL,
  OPERATOR_APPROVED_LABEL,
  legacyLabelEventFromControlResult,
} from './adapters/operator/github-pr-label-controls/index.mjs';
import {
  computeWorkloadAwarePollDeadlineMs,
  DEFAULT_POLL_DEADLINE_FLOOR_MS,
  MAX_POLL_DEADLINE_MS,
} from './watcher-poll-guard.mjs';
import {
  compareWatcherWakeSubjectEntries,
  createWatcherWakePayloadAccessor,
  createWatcherWakeSource,
  requestWatcherWake,
} from './watcher-wake.mjs';
import { createReviewerDispatchDrain } from './watcher-reviewer-dispatch.mjs';
import { createReviewerAdmissionQueue } from './watcher-reviewer-admission.mjs';
import { attachDurableReviewerRefill } from './watcher-reviewer-refill.mjs';
import { readWatcherDrainMarker } from './watcher-drain-state.mjs';
import { createWatcherReviewerQuotaPollFactory } from './watcher-reviewer-quota.mjs';
import { domainPipelineGeminiSeatCount } from './reviewer-spawn-settle.mjs';
import { createWatcherDiscoveryBatchDrain, createWatcherDispatchPriority, reconcileWatcherPriorityDiscoveryPending } from './watcher-dispatch-priority.mjs';
import { pageOverduePendingReviews, reapRunningPassTimeouts } from './reviewer-pass-reaper.mjs';
import {
  ensureReviewStateSchema,
  listPendingMergeCloseouts,
  openReviewStateDb,
  requestReviewRereview,
} from './review-state.mjs';
import { acquireDaemonSingleton } from './daemon-singleton.mjs';
// ARC-18: review-state-db.mjs shares the db handle/statements across pollOnce and review/merge helpers.
import {
  db,
  stmtGetReviewRow, stmtHasPostedReview,
  stmtGetLatestPostedReviewBody,
  stmtCreateReviewRow,
  stmtCreateFastMergeSkippedReviewRow,
  stmtUpdateReviewRouting,
  stmtUpdateReviewLabels,
  stmtMarkInfraAutoRecoveryAttemptStarted,
  stmtMarkReviewPopulationRetryAttemptStarted,
  stmtMarkUnknownFailureRetryAttemptStarted,
  stmtMarkMalformed,
  stmtMarkAttemptStarted,
  stmtMarkReviewerPgid,
  stmtReleaseReviewerClaim,
  stmtRestoreSameHeadSuppressedReviewPosted,
  stmtMarkReviewerCommandFailedRecoveredPosted,
  stmtMarkReviewCycleCapPaused,
  stmtListFailedOrphanAutoReclaimCandidates,
  stmtAutoReclaimFailedOrphan,
  stmtMarkMerged,
  stmtMarkClosed,
  latestPostedReviewAtMs,
  countHeldOpenPrs, oldestOpenPrAwaitingFirstPassReviewAtMs, countOpenPrsAwaitingFirstPassReview, countOpenPrsAwaitingReview, readBurstScopedReviewerSpendUsd,
} from './review-state-db.mjs';
import {
  retryPendingMergeCloseouts,
  runFastMergeClosePathIsolated,
  syncPRLifecycle,
} from './pr-lifecycle-sync.mjs';
import {
  maybeDispatchAmaClosureFor,
  resolveMergeAgentCoexistenceForWatcher,
  writeAutonomousMergeDisabledAudit,
} from './ama-closure-orchestration.mjs';
import {
  createNoProgressLaneGate,
  handlePostedReviewRow,
  runQueuedReviewAdoptionPhase,
  timePostedReviewStep,
} from './posted-review-row.mjs';
import { resetNoProgressLanesForGeneration } from './watcher-no-progress-lane.mjs';
import { watcherBuildIdentity, watcherConfigGeneration } from './watcher-lane-generation.mjs';
import {
  maybeDispatchReviewerTimeoutExhaustedMergeAgent,
} from './reviewer-timeout-exhausted-dispatch.mjs';
import {
  countCompletedReviewerRereviewRounds,
  countDistinctReviewedHeadShas,
  countReviewCeilingAttempts,
  countReviewCeilingUnits,
  reviewCycleExhaustedFromRounds,
} from './review-ceiling-metrics.mjs';
import { scrapeMergeCloseout } from './closeout-scraper.mjs';
import { startWatcherStaleStateReaper } from './watcher-stale-state-reaper.mjs';
import {
  assertReviewDbWritesRoundTrip,
  isSqliteOrphanError,
  isSqliteWriteCanaryError,
} from './sqlite-orphan.mjs';
import {
  shouldBackoffReviewerSpawn,
} from './reviewer-cascade.mjs';
import {
  infraRecoverableFailureClass,
  unknownReviewerCommandFailureClass,
} from './reviewer-failure-classification.mjs';
import { quotaHoldDecision } from './quota-exhaustion.mjs';
import { isTransientGhError } from './gh-cli.mjs';
import {
  recoverReviewerRunRecords,
  createReviewerRuntimeAdapterByName,
} from './adapters/reviewer-runtime/index.mjs';
import { loadDomainRegistry } from './domain-registry.mjs';
import {
  classifyReviewerFailure,
  isReviewerSubprocessTimeout,
} from './adapters/reviewer-runtime/cli-direct/classification.mjs';
import {
  resolveRoundBudgetForJob,
  summarizePRRemediationLedger,
} from './follow-up-jobs.mjs';
import { shouldDeferReviewForActiveFollowUp } from './follow-up-active-defer.mjs';
import {
  createBranchProtectionChecker,
  warnForMissingAdversarialGateBranchProtection,
} from './branch-protection.mjs';
import {
  pollFastMergeQueue,
  reconcileProactivePhantomHandoffs,
  resolveFastMergePerPollCap,
  scanStuckMergeAgentDispatches,
  validateStartupMergeAgentConfig,
} from './follow-up-merge-agent.mjs';
import {
  resolveMergeAgentLifecycleCleanupPerPoll,
  resolveMergeAgentLifecycleCleanupRetryMs,
  retryPendingMergeAgentLifecycleCleanups,
  shouldRetryMergeAgentLifecycleCleanup,
} from './merge-agent-lifecycle-cleanup.mjs';
import {
  attemptDagAutowalkOnMerge,
  fireDagAutowalkOnMerge,
  retryPendingDagAutowalkOnMerge,
} from './dag-autowalk-on-merge.mjs';
import {
  createHeadCloserCommitSuppressionResolver,
  getHeadCloserCommitSuppression,
  getHeadCloserCommitSuppressionWithBoundedRetry,
  isTerminalCloserCommitIdentity,
} from './head-closer-commit-suppression.mjs';
import {
  alertDeliveryHeartbeatStatus,
  deliverAlert as defaultDeliverAlert,
  readAlertSinkHealth,
  scheduleAlertDrain,
} from './alert-delivery.mjs';
import { maybeFireReviewStalledAlert } from './review-freshness-detector.mjs';
import {
  buildAdversarialGateSnapshot,
  projectAdversarialGateStatus,
} from './adversarial-gate-status.mjs';
import { runTtmTrackerWatcherTick } from './ttm-tracker.mjs';
import { fastMergeAuditDir, fastMergeAuditPath } from './fast-merge-audit-storage.mjs';
import { discoverReviewSubjects, processReviewSubject } from './pollonce-phases.mjs';
import { resolveGateStatusContext } from './adversarial-gate-context.mjs';
// MSM-04 — the only agent dispatch left on the AMA surface is the hammer.
// Fully clean PRs merge through the daemon path; dirty/conflicted/red-CI PRs
// route here under the existing launch lease/idempotency machinery.
import {
  listActiveAmaCloserDispatches,
  maybeDispatchAmaCloser,
  namedAmaNoDispatchReason,
} from './ama/dispatch-closer.mjs';
import { SETTLED_SUCCESS_VERDICTS } from './ama/eligibility.mjs';
// MSM-03 — daemon clean-path merge ("Path B"). A fully-clean (zero blocking AND
// zero non-blocking findings), green, mergeable settled PR is merged INLINE by
// the daemon — a deterministic `gh pr merge` API call, no agent/hammer. Anything
// with a finding falls through to the hammer route (MSM-04) below.
import {
  DAEMON_MERGE_DISPOSITION,
  isDaemonMergeReviewAllowed,
} from './ama/daemon-merge.mjs';
import { evaluateMergeEligibility } from './ama/merge-eligibility.mjs';
import { writeAmaAuditEntry } from './ama/audit.mjs';
import { amaAuthoritativeReviewerLoginsForModel } from './ama/reviewer-authority.mjs';
import {
  decideMergeAgentCoexistence,
  isMergeAgentRequestedScoped,
  mergeAgentDispatchEnvForAction,
} from './ama/coexistence.mjs';
import { loadConfigCached } from './config-loader.mjs';
import { resolveGitHubAppBotLogin } from './github-app-identity.mjs';
import {
  RETRIGGER_REMEDIATION_LABEL,
  tryRetriggerRemediationFromLabel,
} from './follow-up-retrigger-label.mjs';
import {
  RETRIGGER_REVIEW_LABEL,
  tryRetriggerReviewFromLabel,
} from './follow-up-retrigger-review-label.mjs';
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
  subjectRefWithLinearTicket,
  addLabelToPRBestEffort,
  isReviewCycleCapFailedRow,
  isAutomaticReviewCycleCapPause,
  shouldClearReviewCycleCapForOverride,
  postReviewCycleCapEscalation,
  clearReviewCycleCapForOverride,
  reviewBodyHasStandingBlockingFindings,
  recordSuccessfulReviewCycleVerdict,
} from './review-cycle-cap-actions.mjs';
import {
  maybeInlineFinalHammerAfterReview,
  shouldInlineFinalHammerAfterReview,
  resolveFinalToHammerHandoffEnabled,
} from './final-to-hammer-handoff.mjs';
import {
  fetchReviewsForHeadForDedup,
  resolveFirstPassReviewBudgetSuppression,
  getStalePostedReviewBudgetSuppression,
  isExplicitOperatorReviewRetrigger,
} from './first-pass-review-suppression.mjs';
import { getStalePostedReviewAutoRereviewSuppression } from './stale-posted-review-rereview.mjs';
import {
  reconcileOrphanedReviewing,
  shouldReconcileStaleReviewerSession,
  shouldReconcileAdoptedReviewerSession,
  shouldReconcileReviewerSession,
  settleDurableReviewerRunState,
  probeReviewerProcessSession,
  failedOrphanAutoReclaimDecision,
  autoReclaimFailedOrphans,
  persistReviewerPgid,
} from './reviewer-orphan-reconcile.mjs';
import { recheckReviewerCleanupFindingsForWatcher, writeReviewerCleanupFindingForWatcher } from './reviewer-cleanup-findings.mjs';
import {
  markFastMergeAuditWritten,
  markFastMergeAuditError,
  retryPendingFastMergeAudits,
  recoverFastMergeVetoes,
} from './fast-merge-audit-recovery.mjs';
import {
  resolveDaemonWorkerIdentityForPr,
  readHeadAttestationChainForPr,
  resolveDaemonWorkerIdentityFromHeadAttestation,
} from './daemon-worker-identity.mjs';
import {
  runDaemonCleanMergeAttempt,
  fetchLatestHeadReviewBodiesWithRetry,
  resolveOperatorMergeAccountability,
  AMA_LIVE_REVIEW_LOOKUP_RETRY_DELAYS_MS,
} from './daemon-clean-merge.mjs';
import { resolveGeminiReviewerProcessTimeoutMs, resolveReviewerTimeoutMs } from './reviewer-timeout.mjs';
import { resolveReviewerCeilingSeconds } from './reviewer-timeout-model.mjs';
import { makeReviewPostedProbe, reconcileReviewerSessions, reviewerBotLogin } from './reviewer-reattach.mjs';
import { reconcileReviewerCommandFailedBeforeRetry } from './reviewer-command-failed-recovery.mjs';
import { shouldSkipReviewerForStaleDrift } from './stale-drift.mjs';
import { createWatcherHealthProbe } from './health-probe.mjs';
import {
  createHeartbeatPollRunner,
  createWatcherHeartbeat,
  createWatcherStallWatchdog,
  resolveWatcherHeartbeatOwnerGuardRoot,
  resolveWatcherHeartbeatPath,
  DEFAULT_WATCHER_STALL_CHECK_INTERVAL_MS,
  DEFAULT_WATCHER_STALL_EXIT_CODE,
  DEFAULT_WATCHER_STALL_WATCHDOG_MS,
} from './watcher-heartbeat.mjs';
import { orderSubjectEntriesDiscoveryFirst, orderSubjectEntriesRereviewOldestFirst } from './watcher-poll-fairness.mjs';
import {
  createPollStarvationHandler,
  createPollStarvationRestartRequester,
  createPollWatchdogBudget, trackPollHandlerProgress,
} from './watcher-poll-starvation-signal.mjs';
import { apiStatusFromError, recordApiCall } from './api-telemetry.mjs';
import {
  awaitThrottleIfNeeded, githubCredential,
  extractRateLimitObservation,
  recordResponseRateLimit,
  resolveRateLimitSharedStatePath,
} from './rate-limit-throttle.mjs';
import {
  createWatcherOctokit,
  fetchConditionalRestPage,
} from './conditional-request.mjs';
import { reviewBodyHasScopeViolationFinding } from './additive-only-scope.mjs';
import { sweepEtagCache } from './etag-cache.mjs';
import { refreshWatcherAuthenticationForTick, startWatcherAuthenticationRefreshTimer, startWatcherRecoveryTimers, createTickHcpHealthzProbe, startPendingReviewedAttestationRetryForWatcher } from './watcher-tick-preflight.mjs';
import {
  fetchPullRequestHeadAndState,
  fetchPullRequestMergeability,
  fetchReviewBodiesForHead,
} from './github-api.mjs';
import {
  computeVocabularyFatigueFindingForPR,
  detectCommitVocabularyFatigue,
  resolveVocabularyFatigueConfig,
} from './vocabulary-fatigue.mjs';
import {
  primaryReviewerQuotaCappedForRow,
  resolveGeminiReviewerModeForWatcher,
  resolveReviewerTimeoutFallbackThreshold,
  resolveStaleReviewerReconcilePerPoll,
  reviewPopulationRetryDecision,
  selectReviewerRouteForAttempt,
  shouldBypassPrimaryReviewerQuotaHold,
} from './reviewer-route-selection.mjs';
import {
  buildDuplicateReviewSkipAudit,
  createHeadDispatchLease,
  headDispatchLeaseKey,
  resolveAlreadyReviewedHeadDedup,
} from './reviewed-head-dispatch-gate.mjs';
import { createFirstPassSpilloverController } from './review-queue-depth.mjs';
import { createReviewerBurstController } from './reviewer-burst-lease.mjs';
import { reconcilePendingReviewsForSelf } from './reviewer-pre-write.mjs';
import {
  inspectWatcherExitTimeout,
  resolveAdversarialReviewStateDir,
  validateFenceConfig,
} from './reviewer-fence.mjs';
import {
  compareReviewerDispatchCandidates,
  createDetachedReviewerDispatchTracker, persistedSpawnReservationSource,
  createReviewerMemoryAdmissionSampler,
  reserveReviewerMemoryAdmission,
  resolveFirstPassReviewerPoolConfig,
  resolveReviewerMemoryPressureConfig,
  runBoundedReviewerDispatchQueue,
  sortReviewerDispatchCandidates,
} from './watcher-reviewer-pool.mjs';
import {
  DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS,
  computeReviewerLeaseExpiryAt,
  resolveReviewerLeaseRecoveryEnabled,
} from './reviewer-lease.mjs';
import {
  createRoutingTierReadinessProbeCache,
  probeRoutingTierReadiness,
} from './routing-tier-readiness.mjs';
const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// writeReviewerTokenUsageArtifactBestEffort moved to
// ./reviewer-runtime-support.mjs (ARC-18); imported back above.

const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
let watcherLaneGeneration = null;
// Fail fast during watcher bootstrap; a bad gate-context override should not
// leave reviews running while commit-status publication silently stops later.
resolveGateStatusContext(process.env);

// ARC-03: enumerate the domain registry instead of assuming a single hardcoded
// `code-pr` domain. loadDomainRegistry is fail-loud, so a malformed domain
// config aborts startup rather than silently stranding a subject type. code-pr
// is the only `enabled` domain in production config; the poll loop pumps every
// enabled domain through its own adapter set.
const domainRegistry = loadDomainRegistry(ROOT);
// ARC-03 review finding: the registry is re-read at each poll tick (see
// refreshEnabledDomains) so enabling/adding a domain does not require a
// daemon restart. Startup stays fail-loud; per-tick refresh fails soft and
// keeps the last-known-good list.
let ENABLED_DOMAINS = domainRegistry.enabledDomains;
function refreshEnabledDomains({ logger = console } = {}) {
  try {
    const fresh = loadDomainRegistry(ROOT).enabledDomains;
    if (fresh.length > 0) ENABLED_DOMAINS = fresh;
    else logger.warn('[watcher] domain registry refresh yielded zero enabled domains; keeping previous list');
  } catch (err) {
    logger.warn(`[watcher] domain registry refresh failed; keeping previous list: ${err?.message || err}`);
  }
  return ENABLED_DOMAINS;
}
if (ENABLED_DOMAINS.length === 0) {
  throw new Error(
    '[watcher] domain registry has no enabled domains; refusing to start with nothing to review'
  );
}
// The watcher's GitHub-PR poll path serves the `github-pr` subject channel.
// Resolve that domain from the registry rather than hardcoding 'code-pr'; it is
// also the reviewer-runtime singleton's domain and the default for identity
// construction on the GitHub-PR paths.
const WATCHER_PRIMARY_DOMAIN_ID = (
  ENABLED_DOMAINS.find((domain) => domain.config.subjectChannel === 'github-pr') || ENABLED_DOMAINS[0]
).id;

// Reviewer-runtime adapter lifecycle (state + resolve/refresh/per-record
// functions) moved to ./reviewer-runtime-adapter.mjs (ARC-18); the three
// externally-called functions and the reviewerRuntimeState object are imported
// back above. Initialize the process-wide adapter now that the primary domain
// id is derived, before the poll loop or any reviewer lookup runs.
initReviewerRuntime({ rootDir: ROOT, primaryDomainId: WATCHER_PRIMARY_DOMAIN_ID });

// ── DB setup ────────────────────────────────────────────────────────────────

// The review-state SQLite handle (`db`) and all prepared statements moved to
// ./review-state-db.mjs (ARC-18); `db` + the stmt* handles are imported back
// near the top of this file. openReviewStateDb / ensureReviewStateSchema are
// still imported and used directly below for the per-call localDb path.
const watcherHealthProbe = createWatcherHealthProbe();
const WATCHER_DRAIN_FILE = join(ROOT, 'data', 'watcher-drain.json');
const ADVERSARIAL_REVIEW_STATE_DIR = resolveAdversarialReviewStateDir(ROOT, process.env);
const WATCHER_DRAIN_MAX_MS = 60 * 60 * 1000;

const REVIEWER_LEASE_RECOVERY_ENABLED = resolveReviewerLeaseRecoveryEnabled({ watcherConfig: config });
const DEFAULT_PENDING_DRAFT_RESPAWN_AGE_SECONDS = 900;
const PENDING_DRAFT_RESPAWN_AGE_MIN_SECONDS_FENCE_ON = 60;
const PENDING_DRAFT_RESPAWN_AGE_MIN_SECONDS_FENCE_OFF = 300;
const PENDING_DRAFT_RESPAWN_AGE_MAX_SECONDS = 1800;
const ETAG_CACHE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const REVIEWER_IDENTITY_BY_BOT_TOKEN_ENV = Object.freeze({
  GH_GROK_REVIEWER_TOKEN: 'grok-reviewer',
  GH_CLAUDE_REVIEWER_TOKEN: 'claude-reviewer-lacey',
  GH_CODEX_REVIEWER_TOKEN: 'codex-reviewer-lacey',
  GH_GEMINI_REVIEWER_TOKEN: 'gemini-reviewer-lacey',
});
let lastEtagCacheSweepAtMs = 0;

// Stuck-pre-spawn alert debounce. Once we've alerted on a particular
// (repo, PR, dispatchedAt) tuple, suppress the next alert for this
// many milliseconds. Operator confirmed 30-min stuck threshold; a
// 60-min debounce means at most ~1 alert per hour per stuck PR even
// if the watcher tick keeps observing it. State lives in a tiny
// sidecar JSON file alongside the merge-agent dispatch records.
// STUCK_DISPATCH_ALERT_* constants, resolveStuckDispatchAlertDebounceMs, and
// maybeFireMergeAgentStuckAlert moved to ./merge-agent-stuck-alert.mjs (ARC-18);
// all four are imported back above.
// FAST_MERGE_* label/category/default-actor/submodule constants moved to
// ./adapters/subject/github-pr/fast-merge.mjs (ARC-18); FAST_MERGE_CATEGORY_BY_LABEL
// is imported back above for the inline pollOnce label-name membership check.
function resolveWatcherDrainMaxMs(env = process.env, options = {}) {
  const cfgValue = loadRoleConfig({
    env,
    topPath: options.topPath,
    modulePaths: options.modulePaths,
    loaderImpl: options.loaderImpl,
    contextKey: 'watcher.max_drain_wait_ms',
  }).get('watcher.max_drain_wait_ms', WATCHER_DRAIN_MAX_MS);
  const parsed = Number(cfgValue);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : WATCHER_DRAIN_MAX_MS;
}

function apiStatusFromResult(result, fallback = 200) {
  if (Number.isFinite(Number(result?.status))) return Math.trunc(Number(result.status));
  return fallback;
}

async function withApiTelemetry(category, { repo = null, prNumber = null, successStatus = 200 } = {}, action) {
  const startedAt = Date.now(), credential = githubCredential({ token: process.env.GITHUB_TOKEN || null }); // Match the watcher Octokit credential.
  try {
    await awaitThrottleIfNeeded('core', credential);
    const result = await action();
    await recordResponseRateLimit({ ...extractRateLimitObservation(result?.headers), credential });
    recordApiCall({
      category,
      repo,
      prNumber,
      status: apiStatusFromResult(result, successStatus),
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (err) {
    await recordResponseRateLimit({ ...extractRateLimitObservation(err?.response?.headers), credential });
    recordApiCall({
      category,
      repo,
      prNumber,
      status: apiStatusFromError(err),
      durationMs: Date.now() - startedAt,
    });
    throw err;
  }
}


function isFastMergeSkipEnabled() {
  return process.env.FML_WATCHER_SKIP_ENABLED === 'true';
}

function resolveSigtermFenceMode(env = process.env) {
  return String(env.ADVERSARIAL_REVIEW_SIGTERM_FENCE || 'on').trim().toLowerCase() === 'off'
    ? 'off'
    : 'on';
}

function resolveReviewerIdentity({ reviewerModel, botTokenEnv } = {}) {
  if (REVIEWER_IDENTITY_BY_BOT_TOKEN_ENV[botTokenEnv]) {
    return REVIEWER_IDENTITY_BY_BOT_TOKEN_ENV[botTokenEnv];
  }
  const normalizedModel = String(reviewerModel || '').trim().toLowerCase();
  if (normalizedModel === 'grok') return 'grok-reviewer';
  if (normalizedModel === 'codex') return 'codex-reviewer-lacey';
  if (normalizedModel === 'gemini') return 'gemini-reviewer-lacey';
  return 'claude-reviewer-lacey';
}

function resolvePendingDraftRespawnAgeSeconds(env = process.env, options = {}) {
  const raw = loadRoleConfig({
    env,
    topPath: options.topPath,
    modulePaths: options.modulePaths,
    loaderImpl: options.loaderImpl,
    contextKey: 'watcher.pending_draft_review_respawn_age_seconds',
  }).get(
    'watcher.pending_draft_review_respawn_age_seconds',
    DEFAULT_PENDING_DRAFT_RESPAWN_AGE_SECONDS
  );
  const rawText = raw === undefined ? null : String(raw).trim();
  const parsed = raw === undefined
    ? DEFAULT_PENDING_DRAFT_RESPAWN_AGE_SECONDS
    : Number(rawText);
  const fenceMode = resolveSigtermFenceMode(env);
  const min = fenceMode === 'off'
    ? PENDING_DRAFT_RESPAWN_AGE_MIN_SECONDS_FENCE_OFF
    : PENDING_DRAFT_RESPAWN_AGE_MIN_SECONDS_FENCE_ON;

  if (
    !Number.isInteger(parsed) ||
    (rawText !== null && String(parsed) !== rawText)
  ) {
    const err = new Error(
      `ADVERSARIAL_REVIEW_PENDING_DRAFT_RESPAWN_AGE_SECONDS must be an integer seconds value; got ${JSON.stringify(raw)}`
    );
    err.logKey = 'respawn_age_out_of_range';
    throw err;
  }
  if (fenceMode === 'off' && parsed < PENDING_DRAFT_RESPAWN_AGE_MIN_SECONDS_FENCE_OFF) {
    const err = new Error(
      `ADVERSARIAL_REVIEW_PENDING_DRAFT_RESPAWN_AGE_SECONDS=${parsed} is below the fence-off floor ` +
      `${PENDING_DRAFT_RESPAWN_AGE_MIN_SECONDS_FENCE_OFF}s while ADVERSARIAL_REVIEW_SIGTERM_FENCE=off`
    );
    err.logKey = 'respawn_age_below_fence_off_floor';
    throw err;
  }
  if (parsed < min || parsed > PENDING_DRAFT_RESPAWN_AGE_MAX_SECONDS) {
    const err = new Error(
      `ADVERSARIAL_REVIEW_PENDING_DRAFT_RESPAWN_AGE_SECONDS=${parsed} is outside the safe range ` +
      `[${min}, ${PENDING_DRAFT_RESPAWN_AGE_MAX_SECONDS}] for ADVERSARIAL_REVIEW_SIGTERM_FENCE=${fenceMode}`
    );
    err.logKey = 'respawn_age_out_of_range';
    throw err;
  }
  return parsed;
}

function emitWatcherTickReconciliationEvent({
  log = console,
  repoPath,
  prNumber,
  identity,
  listed,
  pendingMine,
  cleared,
  retained,
  retainedReason,
  respawnAgeSeconds,
  respawnDeadlineUtc,
  skippedReason,
} = {}) {
  log.log?.(JSON.stringify({
    schemaVersion: 1,
    event: 'watcher_tick_reconciliation',
    repo: repoPath,
    pr: prNumber,
    identity: identity || null,
    listed,
    pendingMine,
    cleared,
    retained,
    retainedReason: retainedReason || null,
    respawnAgeSeconds,
    respawnDeadlineUtc: respawnDeadlineUtc || null,
    skippedReason: skippedReason || null,
  }));
}

async function reconcilePendingDraftsBeforeSpawn({
  repoPath,
  prNumber,
  botTokenEnv,
  selfLogin = null,
  currentHeadSha,
  respawnAgeSeconds = resolvePendingDraftRespawnAgeSeconds(),
  now = new Date(),
  fetchImpl = globalThis.fetch,
  reconcileImpl = reconcilePendingReviewsForSelf,
  log = console,
} = {}) {
  const token = process.env[botTokenEnv];
  const resolvedSelfLogin = selfLogin || resolveGitHubAppBotLogin({
    identity: resolveReviewerIdentity({ botTokenEnv }),
    botTokenEnv,
    log,
  });
  const reconciliation = await reconcileImpl({
    repo: repoPath,
    prNumber,
    token,
    tokenEnv: botTokenEnv,
    selfLogin: resolvedSelfLogin,
    currentHeadSha,
    respawnAgeSeconds,
    now,
    fetchImpl,
    log,
  });
  emitWatcherTickReconciliationEvent({
    log,
    repoPath,
    prNumber,
    identity: reconciliation?.selfLogin ?? null,
    listed: reconciliation?.listed ?? 0,
    pendingMine: reconciliation?.pendingMine ?? 0,
    cleared: reconciliation?.cleared ?? 0,
    retained: reconciliation?.retained ?? 0,
    retainedReason: reconciliation?.retainedReason ?? null,
    respawnAgeSeconds,
    respawnDeadlineUtc: reconciliation?.respawnDeadlineUtc ?? null,
    skippedReason: reconciliation?.skippedReason ?? null,
  });
  return {
    ...reconciliation,
    skipSpawn: reconciliation?.shouldSpawn === false,
  };
}

// normalizeLabelName + fastMergeDecisionFromLabels moved to
// ./adapters/subject/github-pr/fast-merge.mjs (ARC-18).

function maybeSweepConditionalRequestCache({
  rootDir = ROOT,
  logger = console,
  nowMs = Date.now(),
} = {}) {
  if ((nowMs - lastEtagCacheSweepAtMs) < ETAG_CACHE_SWEEP_INTERVAL_MS) return [];
  lastEtagCacheSweepAtMs = nowMs;
  try {
    const deleted = sweepEtagCache(rootDir, { nowMs });
    if (deleted.length > 0) {
      logger.log?.(`[watcher] pruned ${deleted.length} expired conditional-request cache entries`);
    }
    return deleted;
  } catch (err) {
    logger.warn?.(
      `[watcher] conditional-request cache sweep failed; continuing poll tick: ${err?.message || err}`
    );
    return [];
  }
}

// fetchLivePRLabels, fetchLivePRHeadSha, and fetchFastMergeAuthorizationFromTimeline
// (plus the timeline/label/actor pure helpers and FAST_MERGE_TIMELINE_MAX_PAGES)
// moved to ./adapters/subject/github-pr/fast-merge.mjs (ARC-18); all three are
// imported back above. fetchFastMergeChangedFiles (below) stays for now because it
// threads watcher-owned API throttle/telemetry state (withApiTelemetry).

// fetchFastMergeChangedFiles (and FAST_MERGE_CHANGED_FILES_MAX_PAGES) moved to
// ./adapters/subject/github-pr/fast-merge.mjs (ARC-18); imported back above. It
// takes the watcher's withApiTelemetry as a parameter (passed at the pollOnce
// call site) so the API throttle/telemetry seam stays watcher-owned for now.

// normalizeChangedFile, isMarkdownOrDocsPath, isTestFixturePath,
// isKnownSubmodulePath, fastMergeFileMatchesCategory, evaluateFastMergeDiffShape,
// buildFastMergeAuditEntry, writeFastMergeAuditPayload, and writeFastMergeAuditEntry
// moved to ./adapters/subject/github-pr/fast-merge.mjs (ARC-18); the ones the
// watcher still calls (evaluateFastMergeDiffShape, buildFastMergeAuditEntry,
// writeFastMergeAuditPayload, writeFastMergeAuditEntry) are imported back above.


// Fleet-wide false-deferral alert.
//
// Defense-in-depth against the 2026-05-18 bug class — see adversarial-
// review#129 + agent-os#669/#670. The merge-agent's prepareOriginalWorker
// guard returns `dispatch-deferred` with reason `original-worker-run-
// row-missing-but-worktree-present` when it can't find a worker_run row
// matching the worker's workspace.json LRQ. The intended use of that
// guard is to refuse dispatch on an orphaned worker dir; the unintended
// use is to silently mask a wrong-DB-path bug for hours because the
// query returns 0 rows from a stale snapshot. The 2026-05-18 stall took
// >6h to detect because each individual deferral looked benign.
//
// This alert watches for the SIGNATURE: many distinct LRQs hitting the
// same deferral reason in a short window. One stuck LRQ is fine; many
// distinct LRQs simultaneously deferring is the fleet-wide pattern.
//
// Threshold + window: 3 distinct LRQs in 30 min. Set conservatively —
// false positives cost operator attention, so prefer to miss a one-off
// vs page on routine teardown skew. The 2026-05-18 incident would have
// crossed this threshold within ~6 min (vs ~6h to detect manually).
// FLEET_WIDE_FALSE_DEFERRAL_* constants moved to
// ./fleet-wide-false-deferral-detector.mjs (ARC-18); the five that form the
// module's public surface are imported back above.

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveHardReviewCeiling(maxRemediationRounds) {
  if (maxRemediationRounds == null || maxRemediationRounds === '') return 4;
  const numericRounds = Number(maxRemediationRounds);
  return Number.isFinite(numericRounds)
    ? Math.max(0, Math.floor(numericRounds)) + 1
    : 4;
}

function resolveHardReviewAttemptCeiling(maxRemediationRounds) {
  return resolveHardReviewCeiling(maxRemediationRounds) + 2;
}

// The fleet-wide false-deferral detector (lock helpers, degraded-alert
// reporting, fail-closed, and maybeFireFleetWideFalseDeferralAlert) moved to
// ./fleet-wide-false-deferral-detector.mjs (ARC-18);
// maybeFireFleetWideFalseDeferralAlert is imported back above.


function readWatcherDrainState({
  drainFile = WATCHER_DRAIN_FILE,
  now = new Date(),
  drainMaxMs = resolveWatcherDrainMaxMs(),
} = {}) {
  return readWatcherDrainMarker({ drainFile, now, drainMaxMs });
}

// ── Inode-orphan recovery ───────────────────────────────────────────────────
//
// SQLite returns SQLITE_READONLY_DBMOVED when the file behind a long-
// open database connection has been replaced on disk (the inode the
// connection holds no longer matches the path). better-sqlite3 surfaces
// it as `err.code === 'SQLITE_READONLY_DBMOVED'`. This is a real bite
// in operations because the watcher opens the DB once at module load
// time and reuses it for the process's lifetime — anything that
// replaces `data/reviews.db` (git checkout that touches the file, an
// adversarial-review submodule reset, a `restore.sh` run, a backup
// rollback) leaves the watcher writing to the orphaned inode forever.
// The classic scar from PR #18: a 6-hour readonly-loop window where
// every poll's writes silently failed and the reviews-ledger lost
// dozens of rows.
//
// All prepared statements are bound to the connection above, so we
// can't fix an orphaned handle in place. The cleanest recovery is to
// exit cleanly and let launchd's KeepAlive respawn us with a fresh
// connection. ThrottleInterval=30 in the plist caps the respawn rate.
//
// We use exit code 75 (BSD `EX_TEMPFAIL`) for documentation only;
// KeepAlive=true respawns regardless of exit code.
const SQLITE_ORPHAN_EXIT_CODE = 75;

let watcherHeartbeat = null;
let overloadRescueRetry = null;

// Synchronous exit also covers fatal exceptions and SQLite-orphan exits.
process.on('exit', () => { overloadRescueRetry?.abort(); });

function markWatcherReviewHeartbeat(details = {}) {
  watcherHeartbeat?.markReview?.(details);
}

function exitForSqliteOrphan(err, contextLabel) {
  const reason = isSqliteWriteCanaryError(err)
    ? 'SQLite DB write canary failed'
    : 'SQLite database file was replaced on disk while we held it open';
  console.error(
    `[watcher] FATAL: ${reason} ` +
    `(${err?.code || 'sqlite-health-failure'} in ${contextLabel}); exiting so launchd KeepAlive can respawn ` +
    `us with a fresh handle. Original error: ${err?.message || err}`
  );
  // Allow the log line to flush before exit.
  process.exitCode = SQLITE_ORPHAN_EXIT_CODE;
  // setImmediate → next tick gives stdout/stderr a chance to flush
  // before the process disappears. process.exit immediately would
  // sometimes truncate the message.
  setImmediate(() => process.exit(SQLITE_ORPHAN_EXIT_CODE));
}

function handlePollError(err, source = 'pollOnce') {
  if (isSqliteOrphanError(err)) {
    exitForSqliteOrphan(err, source);
    return;
  }
  console.error(`[watcher] Poll error (source=${source}):`, err);
}

// Belt-and-suspenders: in case a synchronous SqliteError escapes a
// catch (e.g. from an unawaited promise chain or a setInterval handler
// that re-throws synchronously), catch it at the process level and
// route through the same recovery.
process.on('uncaughtException', (err) => {
  if (isSqliteOrphanError(err)) {
    exitForSqliteOrphan(err, 'uncaughtException');
    return;
  }
  exitAfterReviewerCleanup({
    code: 1,
    reason: 'uncaughtException',
    source: 'uncaughtException',
    err,
    message: 'uncaughtException; preserving in-flight reviewer runtime sessions before exit',
  });
});
process.on('unhandledRejection', (err) => {
  if (isSqliteOrphanError(err)) {
    exitForSqliteOrphan(err, 'unhandledRejection');
    return;
  }
  exitAfterReviewerCleanup({
    code: 1,
    reason: 'unhandledRejection',
    source: 'unhandledRejection',
    err,
    message: 'unhandledRejection; preserving in-flight reviewer runtime sessions before exit',
  });
});
process.on('SIGTERM', () => {
  shutdownAmaHammerBackgroundQueue();
  void overloadRescueRetry?.stop();
  const drainState = readWatcherDrainState();
  const preserveInFlightReviewers = shouldPreserveReviewersOnSigterm(drainState);
  if (resolveSigtermFenceMode(process.env) === 'off') {
    const message = preserveInFlightReviewers
      ? `SIGTERM received${drainState?.active ? ` during active drain (reason=${drainState?.reason || 'unknown'})` : ''}; preserving in-flight reviewer subprocesses for the next watcher to reattach`
      : 'SIGTERM received; cancelling active reviewer runtime sessions before exit';
    exitAfterReviewerCleanup({
      code: 143,
      reason: preserveInFlightReviewers ? 'SIGTERM-preserve-reviewers' : 'SIGTERM',
      source: 'SIGTERM',
      message,
      preserveInFlightReviewers,
    });
    return;
  }
  const message = preserveInFlightReviewers
    ? `SIGTERM received${drainState?.active ? ` during active drain (reason=${drainState?.reason || 'unknown'})` : ''}; preserving in-flight reviewer subprocesses for the next watcher to reattach`
    : 'SIGTERM received; cancelling active reviewer runtime sessions before exit';
  // Preserve-mode means the reviewer is expected to survive the watcher exit.
  // A grace timeout therefore emits audit only; cleanup is reserved for truly
  // stale fences or non-preserve shutdown paths.
  void waitForActiveReviewerFencesOnSigterm({
    queueCleanupOnGraceExpiry: !preserveInFlightReviewers,
  })
    .catch((err) => {
      console.error('[watcher] fence wait failed during SIGTERM:', err?.message || err);
      return { status: 'fence-wait-error', outstanding: [] };
    })
    .finally(() => {
      exitAfterReviewerCleanup({
        code: 143,
        reason: preserveInFlightReviewers ? 'SIGTERM-preserve-reviewers' : 'SIGTERM',
        source: 'SIGTERM',
        message,
        preserveInFlightReviewers,
      });
    });
});
process.on('SIGINT', () => {
  shutdownAmaHammerBackgroundQueue();
  void overloadRescueRetry?.stop();
  exitAfterReviewerCleanup({
    code: 130,
    reason: 'SIGINT',
    source: 'SIGINT',
    message: 'SIGINT received; preserving active reviewer runtime sessions before exit',
  });
});

// Bounded auto-recovery of infrastructure-class reviewer failures (2026-06-13
// codex-fleet-spawn incident): failed rows stay operator-visible until the
// normal dispatch path rediscovers the PR and wins the atomic reviewing claim.
// The counter below bounds those claim-path recoveries so a persistent infra
// failure eventually remains terminal instead of retrying forever.
const INFRA_AUTO_RECOVER_CAP = DEFAULT_REVIEWER_LEASE_RECOVERY_MAX_ATTEMPTS;
const DEFAULT_REVIEW_UNKNOWN_FAILURE_MAX_RETRIES = 3;
function resolveReviewUnknownFailureMaxRetries(env = process.env) {
  const raw = env.REVIEW_UNKNOWN_FAILURE_MAX_RETRIES;
  if (raw == null || raw === '') return DEFAULT_REVIEW_UNKNOWN_FAILURE_MAX_RETRIES;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_REVIEW_UNKNOWN_FAILURE_MAX_RETRIES;
  return parsed;
}
const REVIEW_UNKNOWN_FAILURE_MAX_RETRIES = resolveReviewUnknownFailureMaxRetries();
// Quota-exhaustion (hard provider usage cap) graceful-degradation backoff.
// Hold failed rows until the reported reset (or this fallback window) clears
// without consuming the bounded infrastructure auto-recovery budget.
const DEFAULT_QUOTA_EXHAUSTED_BACKOFF_MS = 15 * 60 * 1000;
function resolveQuotaExhaustedBackoffMs(env = process.env) {
  const raw = env.ADVERSARIAL_QUOTA_EXHAUSTED_FALLBACK_BACKOFF_MS;
  if (raw == null || String(raw).trim() === '') return DEFAULT_QUOTA_EXHAUSTED_BACKOFF_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_QUOTA_EXHAUSTED_BACKOFF_MS;
  return Math.floor(parsed);
}
const QUOTA_EXHAUSTED_BACKOFF_MS = resolveQuotaExhaustedBackoffMs();

const DEFAULT_REVIEW_POPULATION_RETRY_CONFIG = Object.freeze({
  maxAttempts: 1,
  backoffSeconds: 45,
});
function normalizeReviewPopulationRetryConfig(config = {}) {
  const maxAttempts = Number(config.maxAttempts);
  const backoffSeconds = Number(config.backoffSeconds);
  return {
    maxAttempts: Number.isInteger(maxAttempts) && maxAttempts >= 0
      ? maxAttempts
      : DEFAULT_REVIEW_POPULATION_RETRY_CONFIG.maxAttempts,
    backoffSeconds: Number.isFinite(backoffSeconds) && backoffSeconds >= 0
      ? Math.floor(backoffSeconds)
      : DEFAULT_REVIEW_POPULATION_RETRY_CONFIG.backoffSeconds,
  };
}

// REVIEW-DEDUP: in-process (pr, head_sha) lease shared across the tick's
// reviewer-pool workers so two concurrent workers can't both dispatch a review
// for the same head in one window. Cross-process double-dispatch is already
// blocked by the durable `reviewing` claim CAS; this closes the intra-process
// pool race that the CAS alone cannot (both workers read `pending`, both fetch,
// both claim in sequence).
const reviewerHeadDispatchLease = createHeadDispatchLease();
// Discovery and settlement share candidates and memory reservations across polls.
const reviewerDispatchCandidates = [];
const reviewerAdmission = createReviewerAdmissionQueue({ candidates: reviewerDispatchCandidates, startedAt: Date.now() - Math.floor(process.uptime() * 1000) });
// Startup and settlement reuse the same policy, runtime and adapter contexts.
let startupReviewerAdmissionPending = true;
const beginReviewerQuotaPoll = createWatcherReviewerQuotaPollFactory();
const reviewerRefillContexts = new Map();
const pollClosureReads = createPollClosureReadCache(processReviewSubject);
attachDurableReviewerRefill({ db, contexts: reviewerRefillContexts, admission: reviewerAdmission,
  processSubject: pollClosureReads.processSubject,
  readScope: () => ({ repos: activeRepos, domains: ENABLED_DOMAINS.map(domain => domain.id), primaryDomainId: WATCHER_PRIMARY_DOMAIN_ID }),
});
const reviewerMemoryReservationState = { reservedMb: 0 };
const detachedReviewerDispatchTracker = createDetachedReviewerDispatchTracker({
  onCapacityFreed: async ({ candidate } = {}) => {
    // The tracker has removed the completed dispatch's credential reservation.
    // Both direct admission and the durable discovery wake follow that release.
    reviewerAdmission.capacityFreed({ candidate });
    try {
      // Refusals should hand capacity to the retained queue without causing a
      // discovery loop. Preserve the durable wake only for an admitted spawn.
      const outcome = await candidate?.admissionOutcome;
      if (!outcome?.dispatched) return;
      requestWatcherWake({ rootDir: ROOT, reason: 'reviewer-capacity-freed' });
    } catch (wakeError) {
      console.warn(`[watcher] reviewer capacity wake failed: ${wakeError?.message || wakeError}`);
    }
  },
  activeReviewerSpawns,
  timeoutMs: record => {
    // Streamed reviewers retain their process ceiling; only Gemini claims
    // persist the chunk-plan budget used by detached reservation expiry.
    if (normalizeReviewerModel(record?.reviewerModel) !== 'gemini') {
      return resolveReviewerCeilingSeconds({ changedLines: Number.MAX_SAFE_INTEGER }) * 1000;
    }
    const row = stmtGetReviewRow.get(record?.repo ?? record?.repoPath, record?.pr ?? record?.prNumber);
    if (row?.review_status === 'reviewing' && row.reviewer_timeout_ms > 0
      && (!record?.reviewerSessionUuid || row.reviewer_session_uuid === record.reviewerSessionUuid)) {
      return row.reviewer_timeout_ms;
    }
    return resolveGeminiReviewerProcessTimeoutMs();
  },
  isProcessAlive,
  ...persistedSpawnReservationSource({ stateDir: ADVERSARIAL_REVIEW_STATE_DIR, runStateRootDir: ROOT }),
  logger: console,
});
// ── Operator surface ─────────────────────────────────────────────────────────
function createWatcherOperatorSurface() {
  return createCompositeOperatorSurface({
    controls: {
      execFileImpl: execFileAsync,
      actorTrustGate: createPrTrustGate({ execFileImpl: execFileAsync }),
    },
    triage: {
      stateNames: {
        inReview: config.linearStates?.inReview ?? 'In Review',
        inProgress: config.linearStates?.inProgress ?? 'In Progress',
        done: config.linearStates?.done ?? 'Done',
        cancelled: config.linearStates?.cancelled ?? 'Cancelled',
      },
      logger: console,
    },
  });
}

// ── Org repo discovery ───────────────────────────────────────────────────────

let activeRepos = config.repos ?? [];
let externalContributionHandler = null;
const withWatcherClosureStatus = run => withClosureLaunchStatusBatch(ROOT, () => listActiveAmaCloserDispatches(ROOT)
  .map(record => record.launchRequestId).filter(Boolean), run);
const adversarialGateBranchProtectionChecker = createBranchProtectionChecker({
  execFileImpl: execFileAsync,
});

const refreshRepositories = createRepositoryRefresher({ config, db, rootDir: ROOT,
  additionalStateDir: ADVERSARIAL_REVIEW_STATE_DIR, recordApiCall, apiStatusFromResult,
  apiStatusFromError, deliverAlert: defaultDeliverAlert, clientForOrg: ownerScopedOrgClient,
  additionalOrgs: () => loadConfigCached({ env: process.env }).getAdditionalWatchedOrgs() });
async function refreshOrgRepos(octokit) {
  activeRepos = await refreshRepositories(octokit, activeRepos);
  await prewarmWatcherRepositoryTokens(activeRepos);
}

// ── Lifecycle sync, post-review adoption phase, reviewer-timeout handoff ──────
//
// ARC-18: `syncPRLifecycle` moved to ./pr-lifecycle-sync.mjs;
// `runQueuedReviewAdoptionPhase` moved to ./posted-review-row.mjs;
// `maybeDispatchReviewerTimeoutExhaustedMergeAgent` + `isReviewerTimeoutExhaustedRow`
// moved to ./reviewer-timeout-exhausted-dispatch.mjs. pollOnce imports the two it
// calls (runQueuedReviewAdoptionPhase, maybeDispatchReviewerTimeoutExhaustedMergeAgent)
// back (see imports above) and re-exports them.

/**
 * Poll for reviewable subjects once.
 *
 * `afterClaim` is a test-only observer used by the watcher claim-loop
 * regression test to inspect the durable row immediately after a successful
 * compare-and-swap claim. Production callers should leave it unset; observer
 * failures are logged and ignored so a mistaken callback cannot suppress
 * operator sync or reviewer spawn.
 */
let watcherLatencyMonitor;
let repositoryGeneration = 0;
function prepareReviewerAdmissionForPoll() {
  const reviewerBurstController = createReviewerBurstController({ rootDir: ROOT, logger: console, readSpendUsd: readBurstScopedReviewerSpendUsd }), reviewerPoolConfig = resolveFirstPassReviewerPoolConfig({ watcherConfig: config, burstSlots: reviewerBurstController.slots() }); // RPL-07: burstSlots is 0 unless an operator lease is active, leaving steady-state capacity untouched
  const reviewerDispatchSingleWaveSettleGraceMs = Math.max(
    0,
    Number.parseInt(
      String(process.env.ADVERSARIAL_REVIEWER_DISPATCH_SINGLE_WAVE_SETTLE_GRACE_MS || ''),
      10,
    ) || 0,
  ) || undefined;
  const admissionSettlementSplitEnabled = !['0', 'false', 'no', 'off'].includes(String(process.env.ADVERSARIAL_REVIEW_ADMISSION_SETTLEMENT_SPLIT ?? '').trim().toLowerCase());
  console.log(`[watcher] reviewer admission settlement split ${admissionSettlementSplitEnabled ? 'enabled' : 'disabled'} (ADVERSARIAL_REVIEW_ADMISSION_SETTLEMENT_SPLIT=${process.env.ADVERSARIAL_REVIEW_ADMISSION_SETTLEMENT_SPLIT ?? '<unset>'})`);
  const firstPassSpilloverController = createFirstPassSpilloverController({ rootDir: ROOT, readHeld: countHeldOpenPrs, readDepth: countOpenPrsAwaitingReview, readRereviewDepth: countOpenPrsAwaitingReview, logger: console }); // RSP-01/RSPREREVIEW-01: disarmed unless CFG arms it
  const drainReviewerDispatchCandidates = reviewerAdmission.drain;
  reviewerAdmission.setDrain(createReviewerDispatchDrain({
    reviewerPoolConfig, reviewerDispatchCandidates, firstPassSpilloverController,
    detachedReviewerDispatchTracker, readWatcherDrainState,
    resolveGeminiCredentialConcurrencyForDispatchCandidates,
    singleWaveSettleGraceMs: reviewerDispatchSingleWaveSettleGraceMs,
    splitPostReviewSettlement: admissionSettlementSplitEnabled,
  }));
  return { reviewerBurstController, reviewerPoolConfig, firstPassSpilloverController, admissionSettlementSplitEnabled, drainReviewerDispatchCandidates };
}

async function pollOnce(octokit, options = {}) {
  return pollClosureReads.run(async () => {
    const auth = await refreshWatcherAuthenticationForTick({ log: console });
    if (options.requireServiceToken && !await observeReviewServiceToken('watcher', Boolean(process.env.GITHUB_TOKEN), auth.service)) {
      throw Object.assign(new Error('GitHub service token unavailable'), { code: 'service-token-unavailable' });
    }
    recoverRepositoryObservations({ db, rootDir: ROOT, additionalStateDir: ADVERSARIAL_REVIEW_STATE_DIR });
    const admission = await withRepositoryStateCycle(ROOT, async () => {
      resetRoleConfigCache();
      const prepared = prepareReviewerAdmissionForPoll();
      const { drainReviewerDispatchCandidates } = prepared;
      await drainReviewerDispatchCandidates('poll-start retained candidates');
      return prepared;
    });
    await withGitHubBudgetScope({}, () => refreshOrgRepos(octokit));
    activeRepos = [...new Set(activeRepos.map(name => canonicalRepositoryName(db, name)))];
    const generation = db.prepare('SELECT count(*) AS n FROM repository_rename_audit').get().n;
    if (generation !== repositoryGeneration) {
      // Candidates capture closures with repo-specific policy and adapter caches.
      // Durable pending rows refill them under the new identity on this tick.
      reviewerDispatchCandidates.splice(0);
      reviewerRefillContexts.clear();
      startupReviewerAdmissionPending = true;
      repositoryGeneration = generation;
    }
    watcherLatencyMonitor ??= createWatcherLatencyMonitor();
    return await withRepositoryStateCycle(ROOT, () => withHoldRecordPoll(() => watcherLatencyMonitor.poll(() => withGitHubAdapterReadTick(() => withGitHubBudgetScope({}, () => pollOnceWithinBudget(octokit, options, admission))))));
  }).finally(sampleWatcherPollMemory);
}
async function pollOnceWithinBudget(
  octokit,
  {
    healthProbe = watcherHealthProbe,
    ensureWorkerRegistryReadyImpl = ensureWorkerRegistryReady,
    afterClaim = null, wakePayload = null, consumeWakePayload = null,
  } = {},
  { reviewerBurstController, reviewerPoolConfig, firstPassSpilloverController, admissionSettlementSplitEnabled, drainReviewerDispatchCandidates }
) {
  // CFG-09: per-tick boundary for the role-config cascade cache. Drop
  // the cached AgentOSConfig so this tick re-resolves env + config.yaml
  // before `routeSubject` / `pickRemediationWorkerClass` consult it.
  // Cache-hit reuse happens within the tick (multiple PRs in this loop
  // see the same cached config); operator env rotations between ticks
  // propagate after this reset, not at next file-mtime change.
  await ensureWorkerRegistryReadyImpl().catch(error => console.warn(error.message));
  resetRoleConfigCache();
  refreshReviewerRuntimeAdapter();
  assertReviewDbWritesRoundTrip(db);
  watcherHeartbeat?.markPollProgress?.();
  const wakePayloadForPoll = createWatcherWakePayloadAccessor({ initialPayload: wakePayload, consumeWakePayload });
  const healthTick = healthProbe?.beginTick?.();
  const reviewerMemoryPressureConfig = resolveReviewerMemoryPressureConfig();
  const { retainedWatcherWakes, priorityDiscoveryPending } = createWatcherDispatchPriority({ rootDir: ROOT, db });
  const postedReviewHandlers = [], holdSubjects = [];
  const mergeAgentCandidateBranchProtectionCache = new Map();
  const postReviewMaintenanceHandlers = [], reviewerTickCaches = { fleetQuotaStatus: new Map() }, reviewerQuotaPoll = beginReviewerQuotaPoll(execFileAsync);
  const reviewerMemoryAdmissionSampleForTick = createReviewerMemoryAdmissionSampler({
    logger: console,
    memoryPressureConfig: reviewerMemoryPressureConfig,
  });
  const getRoutingTierReadinessForTick = createRoutingTierReadinessProbeCache();
  const getHcpHealthzForTick = createTickHcpHealthzProbe();
  const reviewerCommandFailedReviewProbe = makeReviewPostedProbe(octokit);
  const drainReviewerDispatchCandidatesIfBatchReady = createWatcherDiscoveryBatchDrain({
    priorityDiscoveryPending, reviewerDispatchCandidates, batchSize: Math.max(1, reviewerPoolConfig.maxConcurrent || 1),
    countOpenPrsAwaitingFirstPassReview, drain: drainReviewerDispatchCandidates,
  });
  try {
    watcherHeartbeat?.markPollProgress?.();
    if (await runLowBudgetWatcherPoll({ db, activeRepos, rootDir: ROOT,
      deliverAlert: defaultDeliverAlert,
      domainId: WATCHER_PRIMARY_DOMAIN_ID, execFileImpl: execFileAsync,
      handlePostedReviewRow, createWatcherOperatorSurface, projectAdversarialGateStatus,
      markMerged: (...args) => stmtMarkMerged.run(...args), markClosed: (...args) => stmtMarkClosed.run(...args),
    })) return;
    maybeSweepConditionalRequestCache({ rootDir: ROOT, logger: console });
    startPendingReviewedAttestationRetryForWatcher({
      rootDir: ROOT,
      hqPath: process.env.HQ_BIN || 'hq',
      execFileImpl: execFileAsync,
      env: process.env,
      log: console,
    });
    const operatorSurface = createWatcherOperatorSurface();
    watcherHeartbeat?.markPollProgress?.();
    let watcherDrain = readWatcherDrainState();
  // Build domain/repo policy contexts before discovery so startup can refill
  // durable pending rows through the ordinary admission and spawn guards.
  refreshEnabledDomains({ logger: console });
  const domainAdapterSets = ENABLED_DOMAINS.map((domain) => ({
    domainId: domain.id,
    domainConfig: domain.config,
    reviewerRuntimeAdapter: resolveReviewerRuntimeAdapterForDomainId(domain.id),
  }));
  const domainRepoWork = [];
  for (const domainAdapterSet of domainAdapterSets) {
    if (!domainAdapterSet.reviewerRuntimeAdapter) {
      console.warn(
        `[watcher] domain ${domainAdapterSet.domainId} has no usable reviewer-runtime adapter this tick; skipping`
      );
      continue;
    }
    const domainRepos = domainAdapterSet.domainConfig.subjectChannel === 'github-pr'
      ? activeRepos
      : [];
    for (const repoPath of domainRepos) {
      domainRepoWork.push({ domainAdapterSet, repoPath });
    }
  }

  reviewerRefillContexts.clear();
  let fleetIdentities;
  const canReviewExternal = () => !readWatcherDrainState().active
    && (detachedReviewerDispatchTracker.activeCounts().get('__total__') || 0) < reviewerPoolConfig.maxConcurrent;
  async function externalReviewAccount() {
    const grounding = await reviewerQuotaPoll.getGrounding();
    const corporateExhausted = Boolean(readCorporateCodexQuotaCooldown(ROOT));
    const account = codexReviewerAccountForGrounding(grounding, { corporateExhausted });
    if (account.hold || account.pooled || (corporateExhausted && account.provider === 'codex-corp')) return null;
    return account.provider;
  }
  for (const { domainAdapterSet, repoPath } of domainRepoWork) {
    const domainId = domainAdapterSet.domainId;
    const domainReviewerRuntimeAdapter = domainAdapterSet.reviewerRuntimeAdapter;
    const [owner, repo] = repoPath.split('/');
    const externalEnabled = externalContributionsEnabled(config, repoPath);
    if (externalEnabled) fleetIdentities ??= resolveTrustedIdentityAllowlist();
    if (externalEnabled && !externalContributionHandler) {
      const runtime = createReviewerRuntimeAdapterByName('cli-direct', {
        rootDir: ROOT, reviewerProcessPath: join(ROOT, 'src', 'external-advisory-reviewer.mjs'),
      });
      externalContributionHandler = createExternalContributionHandler({
        db, rootDir: ROOT, octokit, execFileImpl: execFileAsync,
        async spawnReviewer({ repo, prNumber, headSha, sessionUuid, eventId, codexBrokerProvider }) {
          const pending = runtime.spawnReviewer({ model: 'codex', sessionUuid, subjectContext: {
            repo, prNumber, reviewerModel: 'codex', reviewerHeadSha: headSha,
            botTokenEnv: 'GH_CODEX_REVIEWER_TOKEN', externalAdvisoryEventId: eventId, codexBrokerProvider,
          } });
          detachedReviewerDispatchTracker.track({ candidate: { repoPath: repo, prNumber, reviewerModel: 'codex' }, promise: pending });
          const result = await pending;
          if (!result.ok) throw new Error(`reviewer exited with status ${result.exitCode}`);
        },
      });
    }
    const subjectAdapter = createGitHubPRSubjectAdapter({
      octokit,
      repos: [repoPath],
      externalContributions: externalEnabled ? {
        classifyAuthor: pr => externalContributionHandler.classifyAuthor(pr, fleetIdentities),
        // Multiple domains may discover the same PR, but the primary owns intake.
        observe: domainId === WATCHER_PRIMARY_DOMAIN_ID
          ? snapshot => externalContributionHandler.observe(snapshot, { fleetIdentities,
            canReview: canReviewExternal, reviewAccount: externalReviewAccount })
          : () => {},
      } : null,
      rootDir: ROOT,
      observeRepository: repository => observeRepositoryIdentity({ db, rootDir: ROOT,
        additionalStateDir: ADVERSARIAL_REVIEW_STATE_DIR, repository }),
      execFileImpl: execFileAsync,
      recordApiCall,
      // ARC-19: inject workspace preparation lazily from the composition root.
      prepareWorkspaceForJobImpl: async (...args) => {
        const { prepareWorkspaceForJob } = await import('./follow-up-remediation.mjs');
        return prepareWorkspaceForJob(...args);
      },
    });

    const activeMergeAgentPRs = [], currentRepoPRs = [];
    const reviewContext = {
      octokit,
      operatorSurface,
      readCurrentSubject: ref => subjectAdapter.fetchState(ref, { fresh: true }),
      healthProbe,
      healthTick,
      afterClaim,
      get watcherDrain() { return readWatcherDrainState(); },
      reviewerPoolConfig,
      reviewerMemoryPressureConfig,
      reviewerDispatchCandidates,
      enqueueReviewerDispatchCandidate: reviewerAdmission.enqueue,
      readWatcherDrainState,
      firstPassSpilloverController,
      reviewerBurstController, postedReviewHandlers,
      mergeAgentCandidateBranchProtectionCache,
      reviewerFleetQuotaStatusCache: reviewerTickCaches.fleetQuotaStatus,
      getAfhReviewerGroundingForTick: reviewerQuotaPoll.getGrounding,
      reviewerMemoryReservationState,
      reviewerMemoryAdmissionSampleForTick,
      getRoutingTierReadinessForTick,
      getHcpHealthzForTick,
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
      watcherGeneration: watcherLaneGeneration,
      execFileAsync: reviewerQuotaPoll.execFile,
      WATCHER_PRIMARY_DOMAIN_ID,
      reviewerHeadDispatchLease,
      INFRA_AUTO_RECOVER_CAP,
      REVIEW_UNKNOWN_FAILURE_MAX_RETRIES,
      QUOTA_EXHAUSTED_BACKOFF_MS,
      withApiTelemetry,
      handlePollError,
      markWatcherReviewHeartbeat,
      markWatcherSpawnDecision: (extra) => watcherHeartbeat?.markSpawnDecision?.(extra), deliverAlertFn: defaultDeliverAlert,
      resolveHardReviewCeiling,
      resolveHardReviewAttemptCeiling,
      reconcilePendingDraftsBeforeSpawn,
      resolvePendingDraftRespawnAgeSeconds,
      isFastMergeSkipEnabled,
      normalizeReviewPopulationRetryConfig,
      shouldDeferReviewForActiveFollowUp,
      get wakePayload() { return wakePayloadForPoll(); }, retainedWatcherWakes, admissionSettlementSplitEnabled,
      pipelineGeminiSeats: domainPipelineGeminiSeatCount(domainAdapterSet.domainConfig),
      supportsAdmissionSplit: admissionSettlementSplitEnabled && !isPipelineEnabled(domainAdapterSet.domainConfig),
      hasPriorPostedReview: row => Boolean(stmtHasPostedReview.get(row.repo, row.pr_number)),
    };
    reviewerRefillContexts.set(`${domainId}:${repoPath}`, { subjectAdapter, context: reviewContext });
  }
    await retryPendingMergeAgentLifecycleCleanups();
    // Lifecycle sync is the health surface's authoritative "is this PR still
    // open?" mirror. It must refresh before the per-PR discovery/retry sweep:
    // under incident backlog that sweep can spend minutes enqueueing reviewer
    // work before the adoption phase gets a turn.
    await syncPRLifecycle(octokit, operatorSurface, WATCHER_PRIMARY_DOMAIN_ID);
    watcherHeartbeat?.markPollProgress?.();
    recheckReviewerCleanupFindingsForWatcher(ROOT, console);
    const reattach = await reconcileReviewerSessions({
      rootDir: ROOT,
      db,
      octokit,
      maxRows: resolveStaleReviewerReconcilePerPoll(),
      shouldReconcileRow: (row, now) => shouldReconcileReviewerSession(row, now),
      leaseRecoveryEnabled: REVIEWER_LEASE_RECOVERY_ENABLED,
      leaseRecoveryMaxAttempts: INFRA_AUTO_RECOVER_CAP,
      defaultBaseBranch: config.adversarialGateBaseBranch,
      defaultBaseBranchByRepo: config.adversarialGateBaseBranches,
      onTerminalDeadSession: ({ row, state, settledAt }) => settleDurableReviewerRunState(
        { sessionUuid: row?.reviewer_session_uuid, state, settledAt },
      ),
      onCleanupFinding: (finding) => writeReviewerCleanupFindingForWatcher(ROOT, finding, console),
    });
  if (reattach.skipped > 0) {
    console.log(
      `[watcher] stale reviewer reattach capped: reconciled=${reattach.reconciled} skipped=${reattach.skipped}`
    );
  }
  const orphanReclaim = await autoReclaimFailedOrphans({
    maxRows: resolveStaleReviewerReconcilePerPoll(),
    findPostedReview: makeReviewPostedProbe(octokit),
    log: console,
  });
  if (orphanReclaim.skipped > 0) {
    console.log(
      `[watcher] failed-orphan auto-reclaim skipped=${orphanReclaim.skipped} reclaimed=${orphanReclaim.reclaimed}`
    );
  }

  const passReaper = reapRunningPassTimeouts({ db, rootDir: ROOT, log: console, defaultBaseBranch: config.adversarialGateBaseBranch || 'main', defaultBaseBranchByRepo: config.adversarialGateBaseBranches || {} });
  if (passReaper.reaped > 0) {
    console.log(`[watcher] reaped ${passReaper.reaped} stuck reviewer_passes`);
  }

  await warnForMissingAdversarialGateBranchProtection(activeRepos, {
    checker: adversarialGateBranchProtectionChecker,
    baseBranches: config.adversarialGateBaseBranches || {},
    defaultBaseBranch: config.adversarialGateBaseBranch || 'main',
    logger: console,
  });

  // Fast-merge recovery is review-adoption work: vetoes or removed fast-merge
  // labels requeue previously skipped rows into the normal reviewer CAS, and
  // the established contract expects those rows to be claimed in the same tick.
  retryPendingFastMergeAudits();
  await recoverFastMergeVetoes(octokit);
  watcherHeartbeat?.markPollProgress?.();
  await runFastMergeClosePathIsolated({ repos: activeRepos });
  watcherHeartbeat?.markPollProgress?.();

  watcherDrain = readWatcherDrainState();
  if (watcherDrain.active) {
    console.log(
      `[watcher] Review drain active — skipping new review spawns` +
        (watcherDrain.requestedBy ? ` requested_by=${watcherDrain.requestedBy}` : '') +
        (watcherDrain.expiresAt ? ` expires_at=${watcherDrain.expiresAt}` : '') +
        ` reason="${watcherDrain.reason}"`
    );
  }
  // Startup refill must observe lifecycle/session recovery before claiming rows.
  // Keep it pending during drain mode so the first resumed poll still refills.
  if (startupReviewerAdmissionPending && !watcherDrain.active) {
    await drainReviewerDispatchCandidates('startup durable pending');
    startupReviewerAdmissionPending = false;
  }
  // ARGUSDRAIN-01: start Argus security reviews in the background (never awaited).
  startArgusSecurityDrainForWatcherTick({ rootDir: ROOT, watcherDrainActive: watcherDrain.active, logger: console });

  const discoveryRepos = new Set(domainRepoWork.map(({ repoPath }) => repoPath));
  for (const identity of priorityDiscoveryPending) {
    if (!discoveryRepos.has(identity.slice(0, identity.lastIndexOf('#')))) priorityDiscoveryPending.delete(identity);
  }
  for (const { domainAdapterSet, repoPath } of domainRepoWork) {
    const { subjectAdapter, context: refillContext } = reviewerRefillContexts.get(`${domainAdapterSet.domainId}:${repoPath}`);
    // Maintenance scans consume discovery snapshots only. Durable refill can
    // process the same PR before or during discovery, so keep its collectors separate.
    const reviewContext = { ...refillContext, activeMergeAgentPRs: [], currentRepoPRs: [] };
    const { activeMergeAgentPRs, currentRepoPRs } = reviewContext;
    const subjectRefs = await discoverReviewSubjects(subjectAdapter, repoPath, watcherHeartbeat);
    if (subjectRefs === null) {
      reconcileWatcherPriorityDiscoveryPending(priorityDiscoveryPending, { repoPath, discoveredPrNumbers: new Set() });
      continue;
    }

    await retainedWatcherWakes.reconcileMissing({
      repoPath,
      discoveredPrNumbers: new Set(subjectRefs.map((ref) => parseSubjectExternalId(ref.subjectExternalId).prNumber)),
      readLive: (prNumber) => fetchPullRequestHeadAndState(repoPath, prNumber, { execFileImpl: execFileAsync }),
    });
    let subjectEntries = (await Promise.all(subjectRefs.map(async (subjectRef) => {
      try {
        const fetched = await subjectAdapter.fetchState(subjectRef);
        watcherHeartbeat?.markPollProgress?.();
        const subject = fetched.ref ? fetched : {
          ...fetched,
          ref: { ...subjectRef, revisionRef: fetched.headSha ?? subjectRef.revisionRef },
        };
        const { prNumber } = parseSubjectExternalId(subject.ref.subjectExternalId);
        return { subjectRef, subject, prNumber };
      } catch (err) {
        if (['REPOSITORY_STATE_BUSY', 'REPOSITORY_IDENTITY_CONFLICT'].includes(err.code)) throw err;
        console.error(`[watcher] Failed to fetch subject state for ${subjectRef.subjectExternalId}:`, err.message);
        return null;
      }
    }))).filter(Boolean);
    reconcileWatcherPriorityDiscoveryPending(priorityDiscoveryPending, {
      repoPath, discoveredPrNumbers: new Set(subjectEntries.map(({ prNumber }) => prNumber)),
    });
    subjectEntries = subjectEntries
      .map((entry) => ({
        ...entry,
        current: stmtGetReviewRow.get(repoPath, entry.prNumber),
        hasPriorPostedReview: Boolean(stmtHasPostedReview.get(repoPath, entry.prNumber)),
      }))
      .sort((a, b) =>
        compareWatcherWakeSubjectEntries(wakePayloadForPoll(), repoPath, a, b, compareReviewerDispatchCandidates)
      );

    // WPS-01: never-reviewed PRs go first; rationale in watcher-poll-fairness.mjs.
    subjectEntries = orderSubjectEntriesDiscoveryFirst(subjectEntries, {
      repoPath,
      logger: console,
    });
    subjectEntries = orderSubjectEntriesRereviewOldestFirst(subjectEntries, { repoPath, logger: console });
    const duplicateFamilyCensus = await runDuplicateFamilyCensusForWatcher({ db, octokit, subjectEntries, repoPath, rootDir: ROOT, env: process.env });
    await reconcileDuplicateFamilyLabels({ db, octokit, repoPath, logger: console, census: duplicateFamilyCensus, cfg: loadConfigCached({ env: process.env }).getMergeAuthorityConfig() });
    holdSubjects.push(...subjectEntries.map(entry => ({ repoPath, prNumber: entry.prNumber,
      headSha: entry.subject?.headSha, reviewedSha: entry.current?.reviewer_head_sha, holdMetadata: entry.subject })));
    for (const subjectEntry of subjectEntries) {
      await processReviewSubject(subjectEntry, { ...reviewContext });
      watcherHeartbeat?.markPollProgress?.();
      priorityDiscoveryPending.delete(`${repoPath}#${subjectEntry.prNumber}`);
      firstPassSpilloverController.refundPendingSpill({ repo: repoPath, prNumber: subjectEntry.prNumber });
      await drainReviewerDispatchCandidatesIfBatchReady('continuing reviewer discovery');
    }

    postReviewMaintenanceHandlers.push({
      repoPath,
      async run() {
      // Proactive stuck-merge-agent scan — independent of PR revisit timing.
      // Scope only to PRs whose lifecycle is still active in this tick:
      // current snapshots with `merge-agent-dispatched`, plus a same-head
      // label-add retry for a PR still seen open in this tick. Historical and
      // merged-PR cleanup records are intentionally ignored.
      try {
        const stuckReports = scanStuckMergeAgentDispatches({
          rootDir: ROOT,
          repo: repoPath,
          activePRs: activeMergeAgentPRs, currentPRs: currentRepoPRs,
          hqPath: null,
        });
        for (const report of stuckReports) {
          const dispatched = {
            decision: 'skip-already-dispatched',
            stuckDetail: report.stuckDetail,
            launchRequestId: report.launchRequestId,
          };
          console.log(
            `[watcher] proactive-stuck-scan ${report.repo}#${report.prNumber}: `
            + `lrq=${report.launchRequestId} `
            + `stuck=${report.stuckDetail.stuckForMinutes}min `
            + `refusals=${report.stuckDetail.refusalCount} `
            + `primary=${report.stuckDetail.primaryReason || 'unknown'}`
          );
          if (report.stuckDetail.stuckForMinutes >= 30) {
            try {
              await maybeFireMergeAgentStuckAlert({
                rootDir: ROOT,
                repoPath: report.repo,
                prNumber: report.prNumber,
                dispatched,
                deliverAlertFn: defaultDeliverAlert,
                logger: console,
              });
            } catch (alertErr) {
              console.error(
                `[watcher] proactive-stuck-scan alert delivery failed for `
                + `${report.repo}#${report.prNumber}: ${alertErr?.message || alertErr}`
              );
            }
          }
        }
      } catch (scanErr) {
        console.error(
          `[watcher] proactive-stuck-scan raised for ${repoPath}: ${scanErr?.message || scanErr}`
        );
      }
      try {
        const phantomResult = await reconcileProactivePhantomHandoffs({
          rootDir: ROOT,
          repo: repoPath,
          currentPRs: currentRepoPRs,
          runtimeEnv: process.env,
          ghExecFileImpl: execFileAsync,
          execFileImpl: execFileAsync,
        });
        if (phantomResult.inspected > 0) {
          console.log(
            `[watcher] proactive-phantom-handoff ${repoPath}: `
            + `inspected=${phantomResult.inspected} `
            + `grace_started=${phantomResult.graceStarted} `
            + `escalated=${phantomResult.escalated}`
          );
        }
      } catch (scanErr) {
        console.error(
          `[watcher] proactive-phantom-handoff raised for ${repoPath}: ${scanErr?.message || scanErr}`
        );
      }
      },
    });
  }

  await withWatcherClosureStatus(() => runQueuedReviewAdoptionPhase({
    drainReviewerDispatchCandidates,
    postedReviewHandlers: postedReviewHandlers.map(handler => trackPollHandlerProgress(handler, watcherHeartbeat)),
    postReviewMaintenanceHandlers: postReviewMaintenanceHandlers.map(handler => trackPollHandlerProgress(handler, watcherHeartbeat)),
    octokit,
    operatorSurface,
    primaryDomainId: WATCHER_PRIMARY_DOMAIN_ID,
    postedReviewPriorityTargets: wakePayloadForPoll() || [],
    noProgressLaneGate: createNoProgressLaneGate({ rootDir: ROOT, watcherGeneration: watcherLaneGeneration }),
  }));
    await pageOverduePendingReviews({ db, rootDir: ROOT, hqRoot: resolveHqRoot(), repos: activeRepos, deliverAlert: defaultDeliverAlert });
  } finally {
    try {
      await evaluateCloserHoldsForPoll({ rootDir: ROOT, hqRoot: resolveHqRoot(), subjects: holdSubjects, deliverAlertImpl: defaultDeliverAlert, logger: console });
    } catch (error) { console.warn('[watcher] hold evaluation failed:', error?.code || 'hold-read-error'); }
    reviewerQuotaPoll.logReads();
    try {
      await healthProbe?.finishTick?.(healthTick, {
        // Only waiting PRs need inherited-spawn reconciliation. In particular,
        // disabled/quiet/early-return ticks need no extra synchronous scan.
        inFlightReviewers: healthTick?.pendingSet?.size > 0
          ? detachedReviewerDispatchTracker.liveSpawnEntries() : [],
      });
    } catch (err) {
      console.error('[watcher] health probe finalize failed:', err?.message || err);
    }
    // Review-freshness liveness pager. RCA: the 2026-07-14 and 2026-07-26/27
    // review stalls both read as "green" because reviewer dispatch succeeded
    // while no review actually landed. This pages the pipeline's own alert
    // channel keyed on the real MAX(posted_at) in SQLite — never a maskable
    // per-PR status — whenever no review has posted within the freshness window
    // while open PRs still await one. Fail-open: a pager fault never breaks the
    // tick.
    await runTtmTrackerWatcherTick({ db, rootDir: ROOT, hqRoot: resolveHqRoot(process.env),
      logger: console, deliverAlertFn: defaultDeliverAlert });
    try {
      await maybeFireReviewStalledAlert({
        deliverAlertFn: defaultDeliverAlert,
        pendingReviewCount: countOpenPrsAwaitingFirstPassReview(),
        oldestPendingSinceMs: oldestOpenPrAwaitingFirstPassReviewAtMs(),
        held: countHeldOpenPrs(),
        lastPostedReviewMs: latestPostedReviewAtMs(),
        logger: console,
      });
    } catch (freshnessErr) {
      console.error(
        `[watcher] review-freshness pager raised: ${freshnessErr?.message || freshnessErr}`
      );
    }
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

function isProcessAlive(pid) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) return false;
  try {
    process.kill(numericPid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function resolveWatcherHandoffEnabled({ loadConfigImpl = loadConfigCached, env = process.env } = {}) {
  try {
    return loadConfigImpl({ env }).getHandoffConfig().enabled === true;
  } catch (err) {
    console.error(`[watcher] WARN handoff config disabled for this poll sleep: ${err?.message || err}`);
    return false;
  }
}

async function main() {
  dropExportedConfigTree();
  const singleton = acquireDaemonSingleton({
    rootDir: ROOT,
    daemonName: 'watcher',
    logger: { log: (msg) => console.log(`[watcher] ${msg}`) },
  });
  process.once('exit', () => singleton.release());
  (await import('./ama/release-legacy-validation-holds.mjs')).releaseLegacyValidationHoldsAtStartup();
  await ensureWorkerRegistryReady().catch(error => console.warn(error.message));
  void checkReviewServiceIdentityAtBoot('watcher').catch(() => console.warn('[watcher] boot identity probe failed'));
  process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH = resolveRateLimitSharedStatePath(process.env, ROOT);
  try {
    // CFG-02: warm public observations before validating worker routes and config.
    if (process.env.ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED === '1' || process.env.ADVERSARIAL_DISPATCH_READS_ENABLED === '1') {
      const ready = await prepareDispatchReadContext({env: process.env});
      if (!ready.ok) console.warn('[public-observations] startup session unavailable; authoritative reads remain held');
    }
    validateDefaultReviewerRouteConfig(process.env);
    validateStartupMergeAgentConfig(process.env);
    // ARC-12: the role registry (roles.registry) is validated at boot so a
    // malformed role or a workerClass outside the hq-published roster fails
    // loud here, not at first pipeline dispatch. Empty by default (no roles),
    // so this is a no-op until a domain opts into the registry.
    validateStartupRoleRegistry({ env: process.env });
    // ARC-12 (review #631): every registered role must have a bound comms
    // delivery identity at boot — fail loud here, not after a review runs.
    validateStartupDeliveryIdentity({ env: process.env });
    resolveWatcherDrainMaxMs(process.env);
    resolvePendingDraftRespawnAgeSeconds(process.env);
    resolveStuckDispatchAlertDebounceMs(process.env);
    validateFenceConfig(process.env);
    await runAgyReviewerStartupChecks({ env: process.env });
    if (resolveSigtermFenceMode(process.env) !== 'off') {
      const exitTimeoutCheck = inspectWatcherExitTimeout(process.env);
      if (!exitTimeoutCheck.ok) {
        console.error(`[watcher] WARN config key=plist_exit_timeout_below_grace: ${exitTimeoutCheck.warning}`);
      }
    }
  } catch (err) {
    console.error(`[watcher] FATAL config${err?.logKey ? ` key=${err.logKey}` : ''}: ${err?.message || err}`);
    throw err;
  }

  try {
    watcherLaneGeneration = { buildIdentity: watcherBuildIdentity(ROOT),
      configGeneration: watcherConfigGeneration({ watcher: config, roles: loadRoleConfig().values }) };
    resetNoProgressLanesForGeneration(ROOT, watcherLaneGeneration);
  } catch (error) {
    console.warn(`[watcher] no-progress lane: startup generation unavailable; preserving backoff (${error.message})`);
  }

  const octokit = createWatcherOctokit({
    auth: process.env.GITHUB_TOKEN,
    // Read the live token per request so the long-lived poll octokit picks up
    // each broker refresh (App installation tokens expire ~1h) instead of
    // 401-ing on a stale snapshot. See refreshWatcherGithubToken.
    authProvider: options => githubTokenForTarget({ token: watcherServiceTokenForRequest(), target: options }),
  });
  const intervalMs = config.pollIntervalMs ?? WATCHER_POLL_INTERVAL_MS;
  overloadRescueRetry = createOverloadRescueRetry({ rootDir: ROOT });
  const configuredDeadlineMs = config.pollDeadlineMs;
  // Always resolve a stable heartbeat path (env override → HQ_ROOT →
  // rootDir default) so the file is written every poll and the external
  // adversarial-watcher-watchdog has a fixed path to poll for liveness.
  const heartbeatPath = resolveWatcherHeartbeatPath({ env: process.env, rootDir: ROOT });
  const heartbeatOwnerGuardRootDir = resolveWatcherHeartbeatOwnerGuardRoot({
    env: process.env,
    rootDir: ROOT,
    filePath: heartbeatPath,
  });
  const configuredStallMs = Number(process.env.ADVERSARIAL_WATCHER_STALL_WATCHDOG_MS);
  const stallWatchdogMs = Number.isFinite(configuredStallMs) && configuredStallMs > 0
    ? configuredStallMs
    : Math.max(DEFAULT_WATCHER_STALL_WATCHDOG_MS, intervalMs * 3);
  const configuredStallCheckMs = Number(process.env.ADVERSARIAL_WATCHER_STALL_CHECK_INTERVAL_MS);
  const stallWatchdogCheckMs = Number.isFinite(configuredStallCheckMs) && configuredStallCheckMs > 0
    ? configuredStallCheckMs
    : Math.min(DEFAULT_WATCHER_STALL_CHECK_INTERVAL_MS, Math.max(1_000, Math.floor(stallWatchdogMs / 4)));

  if (Object.prototype.hasOwnProperty.call(config, 'fallbackReviewer')) {
    console.error(
      '[watcher] config.fallbackReviewer is no longer supported. Remove it from config.json; malformed titles now fail loud and are never auto-routed.'
    );
    process.exit(1);
  }

  // Reconcile any rows stuck in 'reviewing' from a previous watcher
  // run against GitHub first. Only after that should daemon-bounce
  // recovery mark any still-reviewing rows as failed.
  await processQueuedFenceCleanupJobs();
  await sweepReviewerFencesOnStartup();
  await processQueuedFenceCleanupJobs();
  await reconcileOrphanedReviewing(octokit);
  refreshReviewerRuntimeAdapter();
  await recoverReviewerRunRecords({
    rootDir: ROOT,
    adapter: reviewerRuntimeState.adapter,
    adapterForRecord: (record) => reviewerRuntimeAdapterForRunRecord(record, { rootDir: ROOT, logger: console }),
    db,
    log: console,
    leaseRecoveryEnabled: REVIEWER_LEASE_RECOVERY_ENABLED,
  });

  // Offline-period resilience: after a host outage (macOS upgrade + os-restart,
  // a GitHub rate-limit storm, or any long watcher-down window) reviewer passes
  // can be stranded `status='running'` and AMA closer leases stranded
  // `pending|dispatched`/`terminalOutcome=null`. Age-gated reaping releases
  // both so PRs re-review and closers re-dispatch instead of wedging until a
  // manual rescue. Never throws — a reaper failure must not block polling.
  // CLR-02: startup sweep + the ticker that repeats it from the poll loop.
  const staleStateReaperTicker = await startWatcherStaleStateReaper({
    rootDir: ROOT, db, env: process.env, logger: console, isProcessAlive,
  });
  const hammerScratchSweepTicker = createHammerScratchSweepTicker({ rootDir: ROOT, logger: console });
  await hammerScratchSweepTicker.tick();

  const pollStarvation = createPollWatchdogBudget({ env: process.env, intervalMs,
    getDeadlineMs: () => Number.isFinite(configuredDeadlineMs) && configuredDeadlineMs > 0
      ? Math.min(configuredDeadlineMs, MAX_POLL_DEADLINE_MS) : computeWorkloadAwarePollDeadlineMs({
        activeRepoCount: activeRepos.length, reviewerTimeoutMs: resolveReviewerTimeoutMs(),
      }),
  });
  const watchMode = config.org
    ? `org: ${config.org} (dynamic discovery, refresh every ${(config.repoRefreshIntervalMs ?? 3_600_000) / 60_000}m)`
    : `repos: ${activeRepos.join(', ')}`;
  const deadlineLabel = Number.isFinite(configuredDeadlineMs) && configuredDeadlineMs > 0
    ? `${configuredDeadlineMs / 1000}s (configured)`
    : `workload-aware (default floor ${DEFAULT_POLL_DEADLINE_FLOOR_MS / 1000}s, ceiling ${MAX_POLL_DEADLINE_MS / 1000}s)`;
  console.log(
    `[watcher] Starting — ${watchMode} | poll interval: ${intervalMs / 1000}s | ` +
    `poll deadline: ${pollStarvation.deadlineMs / 1000}s (${deadlineLabel}) | stall watchdog: ${stallWatchdogMs / 1000}s | ` +
    `poll-starvation respawn: ${pollStarvation.starvationMs / 1000}s × ${pollStarvation.checksRequired} checks`);

  watcherHeartbeat = createWatcherHeartbeat({
    rootDir: ROOT,
    filePath: heartbeatPath,
    ownerGuardRootDir: heartbeatOwnerGuardRootDir,
    logger: console,
    statusProvider: () => ({
      detached_reviewer_dispatches: detachedReviewerDispatchTracker.liveEntries(),
      ...alertDeliveryHeartbeatStatus(),
    }),
  });
  watcherHeartbeat.persist('startup');
  const stallWatchdog = createWatcherStallWatchdog({
    heartbeat: watcherHeartbeat,
    stallMs: stallWatchdogMs,
    checkIntervalMs: stallWatchdogCheckMs,
    starvationMs: () => pollStarvation.starvationMs,
    starvationChecksRequired: pollStarvation.checksRequired,
    exitCode: DEFAULT_WATCHER_STALL_EXIT_CODE,
    logger: console,
    // WPS-01: persist/page a STARVED in-flight poll, then respawn via the
    // reviewer-preserving shutdown path so launchd recovers discovery.
    onStarvation: createPollStarvationHandler({
      getHeartbeat: () => watcherHeartbeat,
      deliverAlertFn: defaultDeliverAlert,
      requestRestartFn: createPollStarvationRestartRequester({
        exitAfterReviewerCleanup,
        exitCode: DEFAULT_WATCHER_STALL_EXIT_CODE,
      }),
      logger: console,
    }),
    onStall: ({ exitCode, stalledForMs, heartbeat }) => {
      exitAfterReviewerCleanup({
        code: exitCode,
        reason: 'watcher stall watchdog',
        source: 'watcher stall watchdog',
        err: new Error(
          `watcher poll counter stalled for ${stalledForMs}ms ` +
          `(poll_counter=${heartbeat.poll_counter}, last_poll_at=${heartbeat.last_poll_at || 'null'})`
        ),
        message:
          'FATAL: watcher made no poll-counter progress while idle; preserving in-flight reviewer runtime sessions so launchd can respawn',
      });
    },
  });
  stallWatchdog.start();

  const watcherWakeSource = createWatcherWakeSource({ rootDir: ROOT, logger: console, consumeExistingOnStart: true });
  const decideRemediationCloser = ({ repo, prNumber, headSha }) =>
    withGitHubBudgetScope({}, () => timePostedReviewStep('remediation-closer', `${repo}#${prNumber}`, console, async ({ signal }) => {
      const repoPath = canonicalRepositoryName(db, repo);
      if (!activeRepos.includes(repoPath)) return;
      const existing = stmtGetReviewRow.get(repoPath, prNumber);
      if (existing?.review_status !== 'posted') return;
      const pr = await fetchHammerPr(repoPath, prNumber, { withChecks: false, optional: true, signal });
      if (!pr || pr.state !== 'OPEN' || pr.isDraft || !pr.headRefOid || (headSha && headSha !== pr.headRefOid)) return;
      await waitForReviewerHandoff(repoPath, prNumber);
      signal.throwIfAborted();
      const domainId = existing.domain_id || WATCHER_PRIMARY_DOMAIN_ID;
      const subjectRef = { domainId, subjectExternalId: `${repoPath}#${prNumber}`, revisionRef: pr.headRefOid };
      const labelNames = (pr.labels || []).map(label => label.name);
      const operatorSurface = createWatcherOperatorSurface();
      const closerHead = createHeadCloserCommitSuppressionResolver({ repoPath, prNumber, headSha: pr.headRefOid, execFileImpl: execFileAsync });
      const result = await handlePostedReviewRow({
        rootDir: ROOT, repoPath, prNumber, existing, domainId, subjectRef,
        currentRevisionRef: pr.headRefOid, expectedHead: pr.headRefOid, labelNames, operatorSurface,
        projectGateStatusSafe: async reviewRow => projectAdversarialGateStatus(ROOT, {
          repo: repoPath, prNumber, headSha: pr.headRefOid, labels: pr.labels, prAuthor: pr.author, reviewRow, domainId,
          closerProducedHead: reviewRow.reviewer_head_sha && reviewRow.reviewer_head_sha !== pr.headRefOid
            ? await closerHead().catch(() => null) : null,
          operatorApprovalEvent: labelNames.includes(OPERATOR_APPROVED_LABEL)
            ? legacyLabelEventFromControlResult(await operatorSurface.observeOperatorApproved(subjectRef, pr.headRefOid), OPERATOR_APPROVED_LABEL)
            : null,
        }),
      });
      const closure = result?.amaClosureResult;
      if (['posted-review-in-flight', 'candidate-fetch-deadline', 'coexistence-deadline', 'review-row-reread-failed']
        .includes(result?.outcome) || closure?.reason === 'ama-coexistence-operation-timeout'
        || (closure?.nextAction?.action === 'hammer' && ['dispatch', 'reconcile'].includes(closure.nextAction.queue?.intent))) {
        return closure?.retryAfterMs || false;
      }
    }, undefined, { deadlineMs: 90_000 }));
  const remediationCloser = startRemediationCloserDrain({ rootDir: ROOT, decide: decideRemediationCloser,
    runBatch: run => withGitHubAdapterReadTick(() => withWatcherClosureStatus(run)) });
  const runHeartbeatPoll = createHeartbeatPollRunner({
    remediationCloser, pollStarvation, watcherHeartbeat, stallWatchdog,
    scheduleAlertDrain, readAlertSinkHealth, staleStateReaperTicker,
    hammerScratchSweepTicker, watcherWakeSource,
    pollOnceOptions: { pollOnceImpl: (client, options) => pollOnce(client, { ...options, requireServiceToken: true }), octokit, errorHandler: handlePollError, onTimeout: exitForPollDeadline },
  });

  const { createProductionQueue } = await import('./finalization/queue-production.mjs');
  const finalizationQueue = createProductionQueue({ rootDir: ROOT, stallWarningMs: 3 * intervalMs });
  const advanceFinalizationQueue = () => void finalizationQueue.tick().catch(error =>
    console.warn(`[finalization-queue] tick unavailable: ${
      redactAndCap(error?.message || error?.name || error, 500).replace(/\s+/g, ' ')}`));
  // Share the watcher's lifetime, independently of discovery latency. The
  // single-flight tick returns before opening the store on legacy-only config.
  advanceFinalizationQueue();
  setInterval(advanceFinalizationQueue, intervalMs).unref();

  const { createFindingBatchTicker } = await import('./findings-batch.mjs');
  const findingBatchTicker = createFindingBatchTicker({ db, rootDir: ROOT });
  startWatcherAuthenticationRefreshTimer({ log: console });
  startWatcherRecoveryTimers({ overloadRescueRetry });

  (async function pollLoop() {
    let nextStart = Date.now();
    await runHeartbeatPoll('startup pollOnce');
    void findingBatchTicker.tick().catch(error => console.warn(`[findings-batch] daily sweep failed: ${error.message}`));
    nextStart += intervalMs;
    while (true) {
      // Fixed-rate cadence: subtract elapsed work from the next
      // sleep so cadence is start-to-start, not finish-to-start.
      // Math.max(0, ...) means a poll that ran longer than the
      // interval starts the next pass immediately rather than
      // sleeping for a negative delay.
      const sleepMs = Math.max(0, nextStart - Date.now());
      // The wake source owns the interval-sleep timer, so it MUST remain
      // referenced. Handoff config gates handoff actions, not the local wake
      // file itself: HAM uses this same hook to shorten close latency even when
      // cross-daemon handoffs are disabled.
      const wake = await watcherWakeSource.wait(sleepMs);
      const source = wake.woken
        ? `wake pollOnce (${wake.payload?.reason || 'watcher-wake'})`
        : 'scheduled pollOnce';
      await runHeartbeatPoll(source, { wakePayload: wake.payload || null });
      void findingBatchTicker.tick().catch(error => console.warn(`[findings-batch] daily sweep failed: ${error.message}`));
      if (wake.woken) {
        nextStart = Date.now();
      }
      nextStart += intervalMs;
    }
  })().catch((err) => {
    // Should be unreachable — safePollOnce never rejects, it returns
    // a typed result. This is a backstop for an unexpected throw in
    // the loop scaffolding itself.
    console.error('[watcher] poll loop crashed unexpectedly:', err);
    process.exit(1);
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error('[watcher] startup failed:', err);
    process.exit(1);
  });
}

export {
  amaAuthoritativeReviewerLoginsForModel,
  resolveDaemonWorkerIdentityForPr,
  resolveDaemonWorkerIdentityFromHeadAttestation,
  readHeadAttestationChainForPr,
  classifyReviewerFailure,
  createWatcherOctokit,
  createWatcherHeartbeat,
  createWatcherStallWatchdog,
  resolveWatcherHandoffEnabled,
  attemptDagAutowalkOnMerge,
  cancelReviewerRuntimeSession,
  clearReviewCycleCapForOverride,
  fireDagAutowalkOnMerge,
  DEFAULT_PENDING_DRAFT_RESPAWN_AGE_SECONDS,
  probeRoutingTierReadiness,
  evaluateRoundBudgetForReview,
  fetchConditionalRestPage,
  fastMergeDecisionFromLabels,
  fetchLivePRHeadSha,
  fetchLivePRLabels,
  computeVocabularyFatigueFindingForPR,
  detectCommitVocabularyFatigue,
  countCompletedReviewerRereviewRounds,
  countDistinctReviewedHeadShas,
  countReviewCeilingAttempts,
  countReviewCeilingUnits,
  reviewCycleExhaustedFromRounds,
  createHeadCloserCommitSuppressionResolver,
  getStalePostedReviewAutoRereviewSuppression,
  getStalePostedReviewBudgetSuppression,
  getHeadCloserCommitSuppression,
  getHeadCloserCommitSuppressionWithBoundedRetry,
  handlePostedReviewRow,
  isExplicitOperatorReviewRetrigger,
  isTerminalCloserCommitIdentity,
  maybeDispatchReviewerTimeoutExhaustedMergeAgent,
  maybeDispatchAmaClosureFor,
  maybeInlineFinalHammerAfterReview,
  runDaemonCleanMergeAttempt,
  resolveOperatorMergeAccountability,
  writeAutonomousMergeDisabledAudit,
  resolveFirstPassReviewBudgetSuppression,
  refreshReviewerRuntimeAdapter,
  resolveReviewerRuntimeAdapterForDomainId,
  reviewerRuntimeAdapterForRunRecord,
  resolveMergeAgentCoexistenceForWatcher,
  maybeFireFleetWideFalseDeferralAlert,
  maybeFireMergeAgentStuckAlert,
  pollOnce,
  persistReviewerPgid,
  resolveGeminiCredentialConcurrencyForDispatchCandidates,
  readReviewerBrokerSharedSecretBestEffort,
  resolveReviewUnknownFailureMaxRetries,
  readWatcherDrainState,
  reconcilePendingDraftsBeforeSpawn,
  reconcileOrphanedReviewing,
  autoReclaimFailedOrphans,
  failedOrphanAutoReclaimDecision,
  probeReviewerProcessSession,
  recoverFastMergeVetoes,
  runQueuedReviewAdoptionPhase,
  resolvePendingDraftRespawnAgeSeconds,
  resolveVocabularyFatigueConfig,
  resolveReviewerIdentity,
  isAutomaticReviewCycleCapPause,
  postReviewCycleCapEscalation,
  addLabelToPRBestEffort,
  shouldClearReviewCycleCapForOverride,
  reviewBodyHasStandingBlockingFindings,
  recordSuccessfulReviewCycleVerdict,
  resolveFinalToHammerHandoffEnabled,
  resolveStuckDispatchAlertDebounceMs,
  resolveWatcherDrainMaxMs,
  resolveFirstPassReviewerPoolConfig,
  resolveHardReviewCeiling,
  resolveHardReviewAttemptCeiling,
  shouldInlineFinalHammerAfterReview,
  runFastMergeClosePathIsolated,
  runBoundedReviewerDispatchQueue,
  reserveReviewerMemoryAdmission,
  resolveMergeAgentLifecycleCleanupPerPoll,
  resolveMergeAgentLifecycleCleanupRetryMs,
  resolveSigtermFenceMode,
  resolveStaleReviewerReconcilePerPoll,
  resolveReviewerTimeoutFallbackThreshold,
  sortReviewerDispatchCandidates,
  retryPendingMergeAgentLifecycleCleanups,
  retryPendingDagAutowalkOnMerge,
  retryPendingMergeCloseouts,
  handlePollError,
  primaryReviewerQuotaCappedForRow,
  reviewPopulationRetryDecision,
  shouldBypassPrimaryReviewerQuotaHold,
  resolveGeminiReviewerModeForWatcher,
  selectReviewerRouteForAttempt,
  shouldDeferReviewForActiveFollowUp,
  shouldRetryMergeAgentLifecycleCleanup,
  shouldPreserveReviewersOnSigterm,
  shouldReconcileAdoptedReviewerSession,
  shouldReconcileReviewerSession,
  shouldReconcileStaleReviewerSession,
  STUCK_DISPATCH_ALERT_DEBOUNCE_MS,
  STUCK_DISPATCH_ALERT_STATE_DIR,
  FLEET_WIDE_FALSE_DEFERRAL_REASON,
  FLEET_WIDE_FALSE_DEFERRAL_WINDOW_MS,
  FLEET_WIDE_FALSE_DEFERRAL_DISTINCT_LRQ_THRESHOLD,
  FLEET_WIDE_FALSE_DEFERRAL_ALERT_DEBOUNCE_MS,
  FLEET_WIDE_FALSE_DEFERRAL_STATE_DIR,
  WATCHER_DRAIN_FILE,
  WATCHER_DRAIN_MAX_MS,
  settleReviewerAttempt,
  sweepReviewerFencesOnStartup,
  processQueuedFenceCleanupJobs,
  validateFenceConfig,
  waitForActiveReviewerFencesOnSigterm,
  warnIfAntigravityReviewerAuthUnavailable,
  writeFastMergeAuditEntry,
  writeReviewerTokenUsageArtifactBestEffort,
};
