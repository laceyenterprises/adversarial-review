import { readPrTenure } from '../pr-tenure.mjs';
import { isLivePackDeferralText } from '../kernel/remediation-reply.mjs';
import { isGitHubRateLimitError } from '../rate-limit-throttle.mjs';
import { observeDeferredSourceDecision, requestCloserSuccessor, settleCloserSuccessor } from './closer-successor.mjs';
import { DEFERRED_SOURCE_HOLD, deferredSourceRetained, deferredSourceNeedsOperator, deferredSourceParkContinuation,
  readDeferredSourceHold, retainDeferredCommit, readDeferredSourceHoldsForLaunch, readDeferredSourceRedrive,
  deferredSourceRedriveEnabled, deferredSourceRedriveObservation, reserveDeferredSourceRedrive, refundDeferredSourceRedrive,
  settleDeferredSourceRedrive,
  completeDeferredSourceRedrive, reclaimExpiredDeferredSourceOwner } from './deferred-source-custody.mjs';
import { samePrHammerHolderWorktreePaths } from './branch-holder-paths.mjs';
export { samePrHammerHolderWorktreePaths } from './branch-holder-paths.mjs';
import { isZeroOutputRefusal, escalateZeroOutputRefusal } from './zero-output-refusal.mjs';
import { finalFixAllQueueOwner } from './final-fix-all.mjs';
import { isRemediationRoundBudgetSpent } from '../remediation-round-recovery.mjs';
import { isVoidTerminalClass } from '../pr-round-ledger.mjs';
import { classifyHammerExit, hammerNoMergeDetails } from './hammer-outcome.mjs';
import { appendCloserOutcome } from './closer-outcomes.mjs';
import { ownershipReadBudgets as closerScanBudgets, boundedOwnershipRead as boundedCloserScanRead } from '../ownership-read.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES } from './hammer-phase-outcome.mjs';
import { HAMMER_WRITER_HOLD, writerHoldDrainElapsed, writerHoldOpenUnchanged, hammerWriterInputsChanged, observeHammerWriterHold, pageHammerWriterHold, readHammerWriterHold } from './hammer-writer-hold.mjs';
import { readLivePullRequestIdentity } from '../github-pr-identity.mjs';
import { COMPANION_PR_MISSING, HAMMER_CLOSER_FAULTS, UNREGISTERED_STOP_CODE } from './hammer-stop-origin.mjs';
import { readLaunchWorldRefusal, worldRefusalLeaseOutcome } from './closer-head-pin.mjs';
import { refundCloserSelfError } from './hammer-retry-cap.mjs';
import { CLOSER_INCONCLUSIVE_BACKOFF_REASON, CLOSER_INCONCLUSIVE_WAIT_CLASS, classifyCloserOutcome,
  closerInconclusiveNotice, closerInconclusiveRetryPolicy, evaluateCloserInconclusiveRetryGate,
  markCloserInconclusiveRetrySurfaced, readCloserInconclusiveRetries, recordCloserInconclusiveRetry,
} from './closer-inconclusive-retry.mjs';
import { repositoryObservationCache } from '../repository-state-cache.mjs';
import { withRepositoryStateCycle } from '../repository-state-lock.mjs';
import { infrastructureOnlyFailures, recordedCiFailures } from '../ci-infrastructure.mjs';
import { readWorkerDispatchFiles, readHostIdentitySync } from '../dispatch-files-client.mjs';
import { readWorkerObservation } from '../dispatch-read-client.mjs';
import { loadAppSdkSync } from '../app-sdk-loader.mjs';
import { prepareQueueCloserDispatch, queueAdmissionCallback } from '../finalization/queue-closer.mjs';
import { hammerQueueInputs } from '../finalization/hammer-queue-command.mjs';
import { routeFinalizationWriter } from '../finalization/queue-routing-boundary.mjs';
import { readExecutionVerdictsFromLedgerAsync } from '../session-ledger-read-adapter.mjs';
import { validNoWorkVerdict } from '../execution-verdict.mjs';
import { resolveOsgRemediatorRoute } from '../osg-remediator.mjs';
import { randomUUID } from 'node:crypto';
import { closureOwnerStopped } from './closure-owner-expiry.mjs';
import { captureCloserProcess } from './dispatch-submitter.mjs';
import { closerLaunchMatches, isPreReceiptIntent, isTerminalCloserPullRequest, reconcilePreReceiptIntent, tryAcquireCloserIntentLock, withCloserIntentWriteLock } from './pre-receipt-intent.mjs';
import { pendingRepairEpoch, repairEpochMatchesFinalPublication, repairOperatorHoldReason } from '../repair-epochs.mjs';
import { refreshClosureRecoveryCustody } from './closure-recovery.mjs';
import { loadAwareTimeoutMs, timerDelayMs, progressingOperationTimeoutMs } from '../load-aware-timeout.mjs';
import { readDispatchReceipt, parseDispatchJsonOutput } from '../producer-contracts/dispatch-receipt.mjs';
import { isHamWorkerTicket } from './ham-provenance.mjs';
import { guardStackedBase } from './stacked-base.mjs';
import { dispatchConfigurationRefusal, pageDispatchConfigurationRefusal } from './dispatch-configuration-refusal.mjs';
import { HAMMER_PHASES, renderHammerBootstrap, renderHammerProcedure, splitHammerPrompt } from '../hammer-procedure.mjs';
import { meteredExecFile, meteredExecFileSync } from '../metered-gh.mjs';
import { filterGitHubBody } from '../github-outbound-body.mjs';
import { dependencyWaitRefundCount } from './companion-stop-wait.mjs';
import { observeClosureWait } from './closure-wait.mjs';
import { hammerDispatchMismatch, closureDecisionMatches, hasHammerDispatchIntent, reconcileRepairClosureDecision, resolveClosureNextAction, reviseClosureNextAction, bindClosureNextAction } from './closure-next-action.mjs';
import { createHistoryReader } from './history-reader.mjs';
import { exactHammerValidation, fetchHammerHeadRange } from './hammer-head-validation.mjs';
import { OPERATOR_LABEL_GATES, operatorGatedRemediationInstructions, resolveOperatorLabelGateFailuresWithRetry, holdForOperatorLabels, sweepOperatorLabelHolds } from './operator-label-gates.mjs';
import { AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_STATUSES, isTerminalLaunchRequestStatus, withLiveLaunchRetry, launchRequestParked, launchRequestMeaning, launchRequestOwned, launchRequestInFlight, launchRequestQuotaResumePending } from './launch-request-status.mjs';
import { missingPhaseInputsOutcome } from './phase-inputs-recovery.mjs';
import { probeOrphanOwnership, ownerlessBoundMs } from './orphan-watchdog.mjs';
import { isOperatorHeld } from '../operator-hold-labels.mjs';
import { observeCloserBacklog } from './closure-lag.mjs';
import { effectiveCloserCap, launchHoldsCloserCapacity, warnCloserFloor } from './closure-capacity.mjs';
import {
  HAMMER_OWNER_ROUTES,
  composeCiBlockedHammerPrompt,
  composeReviewCycleCapHammerPrompt,
  hammerOwnerRouteOf,
} from './review-cycle-cap-route.mjs';
import { fetchPrimaryChange } from './primary-change.mjs';
/**
 * AMA-03 — Adversarial Merge Authority closer dispatch path.
 *
 * The watcher's settled-success hook calls `maybeDispatchAmaCloser`
 * BEFORE the existing merge-agent dispatch. When AMA is enabled and the
 * canonical eligibility predicate from SPEC §4.2 returns `eligible:true`,
 * this module dispatches a hammer worker via `hq dispatch` and returns
 * `{ dispatched: true, lrqId, dispatchId }`. The caller skips the
 * merge-agent dispatch on that tick.
 *
 * When `cfg.enabled === false`, this module is a no-op. Enabled calls
 * reconcile terminal ownership before eligibility; an eligibility refusal
 * returns `{ dispatched: false, reason }` and the caller falls through to
 * the existing merge-agent dispatch path
 * (preserved verbatim until AMA-06A/06N flips that around).
 *
 * Default-off discipline (SPEC §4.8):
 *
 *   - With no operator config, `cfg.enabled` is `false` per the
 *     AMA-01 schema defaults. The whole dispatch path is dark.
 *   - There is NO `enabled=true` fallthrough that overrides
 *     eligibility — the predicate is the only gate.
 *
 * @module ama/dispatch-closer
 */

import { execFile, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { resolveHomePath } from '../account-home.mjs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { writeFileAtomic } from '../atomic-write.mjs';
import { terminalReviewProofMatches } from './reviewer-authority.mjs';
import { closerReviewProof, readCloserReviewProof } from './closer-review-proof.mjs';
import { createReviewCurrencyReader } from './review-currency.mjs';
import { findActiveRemediationJob } from './active-remediation-job.mjs';
import { listSettledJsonNames } from './dispatch-dir-names.mjs';
import { amaCloserDispatchDir, amaCloserDispatchFilePath, amaCloserPromptDir, readAmaCloserDispatchRecord, readAmaCloserDispatchRecordsForPR } from './dispatch-record-read.mjs';
export { amaCloserDispatchDir, amaCloserDispatchFilePath, readAmaCloserDispatchRecord } from './dispatch-record-read.mjs';
import { createLogChangeGate } from '../log-change-gate.mjs';
import { ENUM_ROLES_ADVERSARIAL_ORCHESTRATION_MODE } from '../config-loader.mjs';
import {
  readBuildCompletionProducerEvidence,
  readBuildCompletionProducerEvidenceAsync,
  readBuildCompletionSignalForPr,
  readBuildCompletionSignalForPrAsync,
  readLatestWorkerRunStatusFromLedgerAsync,
  readLaunchRequestStatusFromLedger,
  readLaunchRequestStatusFromLedgerAsync,
  readLaunchRequestSnapshotFromLedgerAsync,
  readLaunchRequestByIdempotencyKeyAsync,
  readLaunchRequestsForTicketSinceAsync,
} from '../session-ledger-read-adapter.mjs';
import {
  dismissStandingChangesRequestedReviewsForHead,
  fetchPullRequestRollup,
} from '../github-api.mjs';
import { execGhWithRetry, isTransientGhError } from '../gh-cli.mjs';
import {
  fetchHeadCloserVerifiedCommit,
  isTerminalCloserCommitIdentity,
} from '../head-closer-commit-suppression.mjs';
import {
  beginReviewerPass,
  completeReviewerPass,
  readBestReviewerEvidenceTokenUsage,
  readWorkerRunTokenUsageResult,
} from '../reviewer-pass-tokens.mjs';
import {
  amaAuditFilePath,
  amaAuditTraceRef,
  appendAmaAuditAttempt,
  composeAmaTrailers,
  readAmaAuditEntry,
  writeAmaAuditEntry,
} from './audit.mjs';
import {
  AMA_CLOSER_DISPATCH_TRANSIENT_RETRY_DELAYS_MS,
  AMA_CLOSER_TOKEN_ROLLUP_POLL_DELAYS_MS,
  AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS,
  AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS,
  AMA_CLOSER_LEASE_STATUS,
  AMA_CLOSER_RECLAIMABLE_TERMINAL_OUTCOMES,
  AMA_CLOSER_RETRYABLE_DEFERRAL_REASONS,
  retryableAmaCloserDeferralOutcome,
  amaCloserPendingLeaseExpiryMs,
  isAmaCloserPidAlive as isPidAlive,
  isReclaimablePendingAmaCloserLease,
  isReclaimableDispatchedAmaCloserLease,
  isReclaimableDispatchedAmaCloserLeaseAsync,
  isReclaimableTerminalAmaCloserLease,
  deleteAmaCloserLeaseIfCurrent, restoreAmaCloserLeaseIfCurrent,
  acquireAmaCloserLease,
  deleteAmaCloserLease,
  readAmaCloserLease,
  findLiveAmaCloserLease,
  readAmaCloserDispatchLease, listAmaCloserLeaseNames,
  updateAmaCloserLease,
} from './closer-lease.mjs';
export {
  isReclaimableDispatchedAmaCloserLease,
  AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS,
  AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS,
} from './closer-lease.mjs';
import { isEligibleForAmaClosure } from './eligibility.mjs';
import {
  attemptDaemonCleanMerge,
  classifyDaemonMergeError,
  daemonMergeBackoffMs,
  DAEMON_MERGE_DEFAULTS,
  DAEMON_MERGE_DISPOSITION,
  DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS,
  isDaemonMergeReviewAllowed,
  sameFullReviewHead,
} from './daemon-merge.mjs';
import { resolveRequiredCheckContextsFromCfg } from './required-check-contexts.mjs';
import { declaredRequiredContexts } from './local-validation-unknown.mjs';
import { resolveCloserDispatchHarness, resolveHarnessAfterResolverError } from './harness-fallback.mjs';
import { codexWorkerAccountPolicy } from '../role-config.mjs';
import { logCodexWorkerDispatch } from '../codex-account-routing.mjs';
import { acquireDaemonMergeLease, acquireMergeLease, readMergeLeaseHolders, releaseMergeLease, releaseMergedPrMergeLeases, withDaemonMergeReservation } from './merge-lease.mjs';
export { formatHamGateAttemptCapClosingStatus } from './merge-lease.mjs';
import {
  hasMergedDependentProtectingPr,
  protectivePredecessorMergeWindowFinding,
} from './protective-predecessor.mjs';
import {
  HAMMER_RETRY_CAP_EXHAUSTED_REASON,
  HAMMER_RETRY_CAP_LIFETIME_EXHAUSTED_REASON,
  HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE,
  HAMMER_RETRY_CAP_SUPPRESSION_STATE,
  HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
  HAMMER_TARGET_REDRIVE_CAP_EXHAUSTED_REASON,
  HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE,
  evaluateHammerRetryCap,
  rearmOperatorApprovedCloser,
  evaluateHammerDeferralQueue,
  normalizeHammerLifetimeDispatchCeiling,
  markHammerRetryCapExhausted,
  readHammerRetryCapLedger,
  recordHammerRetryDispatch,
  refundUnexecutedHammerDispatch,
  refundMissingPhaseInputsDispatch,
  deferHammerRetryDispatch,
  releaseHammerOverloadDeferral,
  refundHammerRetryDispatch,
  voidHostRestartLostHammerDispatch,
} from './hammer-retry-cap.mjs';
import {
  HAMMER_EXITED_WITHOUT_CLOSE,
  HAMMER_OUTCOME_UNCONFIRMED,
  classifySucceededHammerOutcome,
  hasHamNoMergeAuditCommentForHead,
  isLeaseOfRecordedLaunch,
  selectNewerHammerLaunchRecord,
} from './hammer-outcome-truth.mjs';
import { deliverAlert } from '../alert-delivery.mjs';
import { isUnsupportedHqPriorityFlagError } from '../merge-agent-hq-exec.mjs';
import { isHammerWorkerClass } from './hammer-worker-class.mjs';
import { resolveNodeBin } from '../node-interpreter.mjs';
import { resolveCloserPassAttempt } from './closer-pass-attempt.mjs';
import { projectCloserPassAfterOutcome, projectCloserPassStatus } from './closer-pass-projection.mjs';
import { maybeRearmInfraDeadHammer } from './dead-hammer-rearm.mjs';
import { CLOSURE_RESUME_FILE, composeClosureResumePrompt, readClosureResume } from './closure-resume.mjs';
import {
  CLOSER_REPEAT_SKIPPED_EVENT,
  CLOSER_REPEAT_SKIPPED_REASON,
  applyCloserOperatorRedrive,
  closerNoDeliveryAttemptKey,
  evaluateCloserNoDeliveryGate,
  readCloserNoDeliveryLedger,
  recordCloserNoDeliveryAttempt,
  recordCloserRepeatSkipped,
} from './closer-no-delivery.mjs';
import {
  evaluateHammerStopHold, isRepairableNoMerge, WAITING_ON_MAIN,
  isInfrastructureStop,
  canEnrichCiInfrastructureStop,
  HAMMER_TRANSIENT_STOP_HOLD_REASON,
  HAMMER_STOP_HOLD_REASON,
  readHammerStopForHead,
} from './hammer-stop-hold.mjs';
import {
  notePrelaunchRefusalSlowRetry,
  planPrelaunchRefusalSlowRetry,
  PRELAUNCH_REFUSAL_SLOW_RETRY_WAIT_REASON,
} from './prelaunch-refusal-retry.mjs';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const SUBMODULE_ROOT = resolve(__dirname, '..', '..');
const AGENT_OS_ROOT = resolve(SUBMODULE_ROOT, '..', '..');

export function resolveCloserHqPath(dispatchContext = {}, env = process.env) {
  // The per-user install location follows the daemon user's home, not a fixed account.
  const hqPath = dispatchContext?.hqPath || env?.HQ_BIN || resolveHomePath(env, '.local', 'bin', 'hq');
  if (!hqPath) throw new Error('Closer HQ executable requires an absolute account home or an explicit HQ path');
  return hqPath;
}
const DEFAULT_HQ_ROOT = process.env.HQ_ROOT || process.env.AGENT_OS_HQ_ROOT || null;
const DEFAULT_PROJECT = 'adversarial-merge-authority';
const HAMMER_TEMPLATE_PATH = join(SUBMODULE_ROOT, 'templates', 'hammer-prompt.md');
export const HAM_TERMINAL_REMEDIATION_AUDIT_MARKER = '<!-- hq:ham-terminal-remediation:audit -->';
const HARNESS_FALLBACK_ALERT_OWNER_WRITE_SCRIPT = `
import { chmodSync, closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const args = process.argv[1] === '[eval]' ? process.argv.slice(2) : process.argv.slice(1);
const [statePath, recordRaw] = args;
const dir = dirname(statePath);
mkdirSync(dir, { recursive: true, mode: 0o2775 });
try { chmodSync(dir, 0o2775); } catch {}
const tmpPath = join(dir, \`.\${basename(statePath)}.\${process.pid}.\${Date.now()}.\${Math.random().toString(16).slice(2)}.tmp\`);
try {
  const fd = openSync(tmpPath, 'wx', 0o664);
  try {
    writeFileSync(fd, \`\${JSON.stringify(JSON.parse(recordRaw), null, 2)}\\n\`, 'utf8');
  } finally {
    closeSync(fd);
  }
  try { chmodSync(tmpPath, 0o664); } catch {}
  renameSync(tmpPath, statePath);
  try { chmodSync(statePath, 0o664); } catch {}
  process.stdout.write(statePath);
} catch (err) {
  try { rmSync(tmpPath, { force: true }); } catch {}
  throw err;
}
`;

// AMA closer dispatch ADMISSION priority (agent-os worker-pool `hq dispatch
// --priority`). This selects the admission LANE ONLY. It never affects merge
// eligibility: a lane-bypassed hammer still runs the full merge-eligibility
// predicate (verdict / CI-green-at-head / identity / mergeable / lease) before
// it merges.
//
// Split by whether the dispatch is actually using the heavy HAM
// terminal-remediation prompt:
//
//   - No terminal-remediation prompt — the daemon-fail-closed clean-review
//     fallback and the mechanical-gate closers (wait on required CI,
//     rebase/mergeability repair, then click merge). These are the
//     pipeline-critical "validate-gate-and-click" merges. They ride the reserved
//     critical admission lane (`admission.priority_lane`, default capacity 1) so
//     a clean PR is not starved by the dynamic CPU-load dispatch cap — the same
//     reserved lane the operator escape-hatch `merge-agent-requested` merge-agent
//     dispatch already uses. The worker-pool grants the load-cap bypass to
//     `critical` rows only (cwp_dispatch admit_pass
//     `_priority_can_bypass_active_cap`).
//
//   - Terminal-remediation prompt selected — the hammer spawns a coding session
//     to remediate findings/checks/mergeability on the reviewed head, pushing a
//     non-empty HAM provenance commit; this is the longest-running close.
//     Reserving the single critical slot for those would convert a per-PR delay
//     into fleet-wide critical-lane starvation, so it stays `normal` (subject to
//     the load cap like any other coding worker).
//
// NOTE: a fully-clean, eligible, green, mergeable PR is closed inline by the
// daemon path BEFORE this dispatch surface is reached (`daemon-clean-route`).
// The exception is the daemon's own accountability refusal
// (FAILCLOSEDHAMMER-01, `daemon-failed-closed`), which the shared decision
// hands here as a selected hammer under the same caps and lease.
const CLOSER_VALIDATE_AND_CLICK_DISPATCH_PRIORITY = 'critical';
const CLOSER_FINDINGS_REMEDIATION_DISPATCH_PRIORITY = 'normal';
const AMA_LIVE_PR_PROBE_TIMEOUT_MS = 30_000;
const AMA_LIVE_PR_PROBE_TRANSIENT_RETRY_DELAYS_MS = [250, 1_000];
const AMA_UNRESOLVED_FORK_HEAD_WINDOW_MS = 6 * 60 * 60 * 1000;
export const HARNESS_FALLBACK_ALERT_DEBOUNCE_MS = 60 * 60 * 1000;
const HARNESS_FALLBACK_ALERT_STATE_DIRNAME = 'ama-harness-fallback-alerts';
const HARNESS_FALLBACK_ALERT_STATE_DIR_MODE = 0o2775;
const HARNESS_FALLBACK_ALERT_STATE_FILE_MODE = 0o664;

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
}
const FINAL_HAMMER_TERMINAL_REMEDIATION_WAIVER_REASONS = new Set([
  'blocking-findings-present',
  'blocking-findings-unknown',
  'non-blocking-findings-present',
  'non-blocking-findings-unknown',
  'verdict-not-settled-success',
]);

const AMA_CLOSER_MERGE_RETRY_CAP = DAEMON_MERGE_DEFAULTS.retryCap;
const AMA_CLOSER_MERGE_BACKOFF_BASE_MS = 250;

export function resolveAmaCloserDispatchPriority({
  useHammerTerminalRemediationPrompt,
  repo,
  prNumber,
  mergedProtectiveDependents = [],
} = {}) {
  const protectiveBoost = hasMergedDependentProtectingPr({
    repo,
    prNumber,
    mergedDependents: mergedProtectiveDependents,
  });
  if (protectiveBoost) {
    return {
      priority: CLOSER_VALIDATE_AND_CLICK_DISPATCH_PRIORITY,
      reason: 'protective-predecessor-for-merged-dependent',
      protectiveBoost,
    };
  }
  return {
    priority: useHammerTerminalRemediationPrompt
      ? CLOSER_FINDINGS_REMEDIATION_DISPATCH_PRIORITY
      : CLOSER_VALIDATE_AND_CLICK_DISPATCH_PRIORITY,
    reason: useHammerTerminalRemediationPrompt
      ? 'findings-remediation'
      : 'validate-and-click',
    protectiveBoost: null,
  };
}

export function terminalHammerReviewCycleExhausted(reviewState) {
  if (reviewState?.reviewCycleExhausted !== true) return false;
  const verdict = String(reviewState?.verdict || '')
    .trim()
    .toLowerCase()
    .replaceAll('_', '-');
  if (verdict !== 'request changes' && verdict !== 'request-changes') return true;
  // Codex-first ownership (#868/#869/#871): the terminal Hammer must never
  // preempt a remediator that still owns the reviewed head. The correct signal
  // for "Codex still owns it" is `remediationPending`, which the gate projection
  // sets ONLY while a follow-up job for this PR is `pending`/`in-progress`. A
  // terminal job (`completed`/`failed`/`stopped`) releases ownership, which is
  // exactly when the terminal rescue lane is supposed to take over.
  //
  // DEADLOCK FIX (2026-08-22, this is the regression #871 introduced): #871
  // instead required the reviewed head itself to appear in
  // `completedRemediationRevisionRefs`. A follow-up job's `revisionRef` is the
  // head the job was created AGAINST, and a completed remediation round pushes a
  // NEW head which is what the next round reviews. So the terminal reviewed head
  // is, by construction, never in the completed set. Combined with the
  // `reviewCycleExhausted === true` precondition above — the round budget is
  // spent, so no further remediation job for the reviewed head can ever be
  // claimed — that made the condition UNSATISFIABLE exactly when terminal Hammer
  // authority is needed. Every PR whose terminal verdict was `request-changes`
  // parked in AWAIT_OPERATOR_ACTION and spun the AMA retain-loop cap forever.
  // See agent-os docs/postmortems/INCIDENT-SEV1-terminal-hammer-revision-ref-deadlock-2026-08-22.md
  if (reviewState?.remediationPending === true) return false;
  // A terminal queue ceiling can be spent by failed dispatches as well as
  // worker completions. It grants repair ownership for this exact head, never
  // a clean verdict or permission to merge findings.
  const terminalBudget = reviewState?.terminalRemediationBudget;
  if (/^[a-f0-9]{40}$/i.test(terminalBudget?.headSha || '')
    && terminalBudget.headSha === reviewState?.headSha
    && ['completed', 'failed', 'stopped'].includes(terminalBudget?.status)
    && isRemediationRoundBudgetSpent(terminalBudget)) return true;
  const hasRemediationRoundEvidence = Object.prototype.hasOwnProperty.call(
    reviewState || {},
    'completedRemediationRounds',
  );
  if (!hasRemediationRoundEvidence) return true;
  const completedRemediationRounds = Number(reviewState?.completedRemediationRounds);
  return Number.isFinite(completedRemediationRounds) && completedRemediationRounds > 0;
}

export function namedAmaNoDispatchReason(reason, reasons = []) {
  if (reason === 'not-eligible') {
    const why = Array.isArray(reasons) && reasons.length
      ? String(reasons[0] || '').trim()
      : '';
    return `not-eligible:${why || 'unknown'}`;
  }
  return reason;
}

// INCONCLUSIVERETRY-01b: the watcher owns an inconclusive ended launch. Record
// it, surface it once from attempt N on, and pace the next ordinary dispatch.
// The canonical-validation hold is resolved separately from ordinary backoff.
async function ownInconclusiveCloserRetry({ rootDir, hqRoot, repo, prNumber, headSha, launchRequestId, reason,
  currentHeadSha = headSha, sourcePublished = false, cfg, now, deliverAlertImpl, logger }) {
  if (Number.isFinite(now)) now = new Date(now).toISOString();
  let custodyRequired = false;
  if (reason === 'canonical-validation-deferred') {
    const candidates = new Set([headSha, currentHeadSha]);
    const holds = [...candidates].map(candidate => readDeferredSourceHold(hqRoot,
      { repo, prNumber, headSha: candidate }, { includeContinued: true }))
      .filter(hold => deferredSourceNeedsOperator(hold, { liveHead: currentHeadSha,
        requiredContexts: declaredRequiredContexts(cfg, repo), retryPolicy: closerInconclusiveRetryPolicy(cfg) }));
    custodyRequired = holds.length > 0;
    // Custody and audit may be keyed by different heads of this launch.
    for (const candidate of holds.some(hold => hold.unreadable || hold.launchRequestId === launchRequestId) ? candidates : []) {
      try {
        const prior = readAmaAuditEntry(hqRoot, repo, prNumber, candidate)?.attempts?.at(-1);
        if (prior?.reason !== reason || prior.launchRequestId !== launchRequestId || prior.outcome !== 'deferred'
          || prior.continuation?.kind === 'park' || !Number.isInteger(prior.attemptNumber)) continue;
        // Deliberate carry-forward contract: attemptPhase and stopOrigin identify
        // the producer; reasonDetail and overloadEvidence retain its diagnostics.
        // originalReason is emitted only for unregistered-stop-code, never this
        // registered canonical-validation-deferred reason. New diagnostics on
        // this path must be added here and to the reconciliation regression test.
        appendAmaAuditAttempt({ hqRoot, repo, prNumber, headSha: candidate, now,
          expectedLastAttemptNumber: prior.attemptNumber,
          attempt: { outcome: 'deferred', reason, launchRequestId, attemptPhase: prior.attemptPhase,
            reasonDetail: prior.reasonDetail, overloadEvidence: prior.overloadEvidence,
            stopOrigin: prior.stopOrigin, continuation: deferredSourceParkContinuation } });
      } catch (error) {
        logger?.warn?.(`[ama-closer] deferred source audit update failed for ${repo}#${prNumber}: ${error.message}`);
      }
    }
  }
  try {
    const owned = recordCloserInconclusiveRetry(rootDir, { repo, prNumber }, { headSha, launchRequestId,
      reason, now, sourcePublished, custodyRequired, policy: closerInconclusiveRetryPolicy(cfg) });
    if (owned.recorded) logAmaCloserDispatchEvent(logger, 'ama_closer.inconclusive_owned_retry', {
      repo, prNumber, headSha, launchRequestId, ...owned.entry, launches: undefined });
    else if (owned.reason === 'retry-record-unreadable') {
      logger?.warn?.(`[ama-closer] ${owned.reason} for ${repo}#${prNumber} at ${headSha}`);
      if (currentHeadSha === headSha) {
        try {
          await observeClosureWait({ rootDir, repo, prNumber, headSha, waitClass: 'retry-record-unreadable',
            reason: 'Closer retry record is unreadable. Preserve it and restore the validated retry record before retrying this head.',
            immediate: true, now: Date.parse(now),
            pageImpl: message => deliverAlertImpl(message, { event: 'ama_closer.inconclusive_retry_record_unreadable',
              payload: { repo, prNumber, headSha } }) });
        } catch (error) {
          logger?.warn?.(`[ama-closer] retry-record-unreadable notice failed for ${repo}#${prNumber}: ${error.message}`);
        }
        if (!custodyRequired) return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
          needsOperator: true, reason: owned.reason });
      }
    }
  } catch (error) {
    logger?.warn?.(`[ama-closer] inconclusive retry record failed for ${repo}#${prNumber}: ${error?.message || error}`);
    if (reason === UNREGISTERED_STOP_CODE && currentHeadSha === headSha) {
      try {
        await observeClosureWait({ rootDir, repo, prNumber, headSha, waitClass: 'retry-record-unwritable',
          reason: 'Closer retry record could not be written. Restore write access before retrying this head.',
          immediate: true, now: Date.parse(now),
          pageImpl: message => deliverAlertImpl(message, { event: 'ama_closer.inconclusive_retry_record_unwritable',
            payload: { repo, prNumber, headSha } }) });
      } catch (noticeError) {
        logger?.warn?.(`[ama-closer] retry-record-unwritable notice failed for ${repo}#${prNumber}: ${noticeError.message}`);
      }
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
        needsOperator: true, reason: 'retry-record-unwritable' });
    }
  }
  if (custodyRequired) return null;
  return currentHeadSha === headSha
    ? gateInconclusiveCloserRetry({ rootDir, repo, prNumber, headSha, now, deliverAlertImpl, logger }) : null;
}

// Refund an inconclusive launch's charge in full. Best effort: a missed refund
// leaves the charge for the closure-budget escalation to repair, because the
// launch is still recorded as inconclusive by its owner.
function refundInconclusiveCloserLaunch({ rootDir, repo, prNumber, jobKey, record, dispatchIdentity, updateRecord, now, logger }) {
  let refund;
  try {
    refund = refundCloserSelfError(rootDir, { repo, prNumber }, { jobKey,
      headSha: record.targetRemediationSha || record.headSha, launchRequestId: record.launchRequestId, now });
  } catch (error) {
    logger?.warn?.(`[ama-closer] inconclusive refund failed for ${repo}#${prNumber}: ${error?.message || error}`);
    return { refunded: false, reason: 'refund-failed' };
  }
  if (refund.refunded || refund.reason === 'already-refunded') {
    updateRecord(rootDir, dispatchIdentity, current => (
      current?.launchRequestId === record.launchRequestId
        && current.selfErrorRefundedLaunchRequestId !== record.launchRequestId
        ? { ...current, selfErrorRefundedLaunchRequestId: record.launchRequestId,
          unexecutedRefundCount: Number(current.unexecutedRefundCount || 0) + 1 } : null));
  }
  return refund;
}

// HOSTRESTARTROUNDVOID-01: a closer the orchestrator settled as lost to a host
// restart (structured launch-row terminal class) spends no PR round, hammer
// retry or per-head re-dispatch. Best effort: an unreadable launch row or a
// busy ledger leaves everything charged until a later pass re-observes it.
async function voidHostRestartLostCloser({ rootDir, hqRoot, repo, prNumber, record, dispatchIdentity,
  updateRecord, launchRequestProbe, readLaunchRequestStatusImpl, dispatchContext, logger }) {
  let probe = launchRequestProbe;
  try {
    if (!probe?.ok) probe = await readLaunchRequestStatusImpl({ launchRequestId: record.launchRequestId,
      ledgerTarget: dispatchContext.ledgerTarget || null, ledgerDbPath: dispatchContext.ledgerDbPath || null,
      env: process.env, hqRoot, rootDir });
    if (!probe?.ok) return { probe: launchRequestProbe, outcome: null };
    const outcome = voidHostRestartLostHammerDispatch(rootDir, { repo, prNumber }, {
      launchRequestId: record.launchRequestId, dispatchKey: record.dispatchIdempotencyKey,
      headSha: record.headSha, terminalClass: probe.row?.failure_class, now: dispatchContext.dispatchedAt });
    if (outcome.voided) {
      updateRecord(rootDir, dispatchIdentity, current => (
        current?.launchRequestId === record.launchRequestId
          && current.hostRestartVoidedLaunchRequestId !== record.launchRequestId
          ? { ...current, hostRestartVoidedLaunchRequestId: record.launchRequestId,
            unexecutedRefundCount: Number(current.unexecutedRefundCount || 0) + 1 } : null));
    }
    if (outcome.refunded) logAmaCloserDispatchEvent(logger, 'ama_closer.host_restart_void', {
      repo, prNumber, headSha: record.headSha || null, launchRequestId: record.launchRequestId, ...outcome });
    return { probe, outcome };
  } catch (error) {
    logger?.warn?.(`[ama-closer] host-restart void failed for ${repo}#${prNumber}; retry next pass: ${error?.message || error}`);
    return { probe, outcome: null };
  }
}

async function gateInconclusiveCloserRetry({ rootDir, repo, prNumber, headSha, now, deliverAlertImpl, logger }) {
  const identity = { repo, prNumber };
  const { wait, retryAfterMs, entry } = evaluateCloserInconclusiveRetryGate(
    readCloserInconclusiveRetries(rootDir, identity), { headSha, now });
  if (!entry) return null;
  if (entry.attempt >= entry.surfaceAfterAttempts && !entry.surfacedAt) {
    try {
      await observeClosureWait({ rootDir, repo, prNumber, headSha, reason: closerInconclusiveNotice({ entry }),
        waitClass: CLOSER_INCONCLUSIVE_WAIT_CLASS, immediate: true, now: Date.parse(now),
        pageImpl: message => deliverAlertImpl(message, { event: 'ama_closer.inconclusive_retry_surfaced',
          payload: { repo, prNumber, headSha, owner: entry.owner, attempt: entry.attempt,
            reason: entry.reason, nextAttemptAt: entry.nextAttemptAt } }) });
      markCloserInconclusiveRetrySurfaced(rootDir, identity, { headSha, now });
    } catch (error) {
      logger?.warn?.(`[ama-closer] inconclusive retry notice failed; retry next pass: ${error?.message || error}`);
    }
  }
  if (!wait) return null;
  return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
    reason: CLOSER_INCONCLUSIVE_BACKOFF_REASON, retryAfterMs,
    ownedRetry: { owner: entry.owner, attempt: entry.attempt, reason: entry.reason,
      nextAttemptAt: entry.nextAttemptAt, deadline: entry.deadline } });
}

async function gateDeferredSourceCustody({ rootDir, hqRoot, repo, prNumber, headSha, now, cfg, deliverAlertImpl, logger }) {
  const held = await observeDeferredSourceDecision({ rootDir, hqRoot, repo, prNumber, headSha, now, logger,
    enabled: deferredSourceRedriveEnabled(cfg),
    requiredContexts: declaredRequiredContexts(cfg, repo), retryPolicy: closerInconclusiveRetryPolicy(cfg),
    pageImpl: (message, options) => deliverAlertImpl(message, { ...options, event: 'ama_closer.deferred_source_decision' }) });
  return held && noAmaDispatch({ ...held, dispatched: false, skipMergeAgent: true, recoveryWait: true });
}

function noAmaDispatch(result) {
  const reason = String(result?.reason || 'unknown');
  return {
    ...result,
    namedReason: result?.namedReason || namedAmaNoDispatchReason(reason, result?.reasons),
  };
}

async function deferUnknownCloserCustody({ rootDir, repo, prNumber, headSha, now,
  env, pageImpl, onAlertFailure }) {
  const evidenceWait = await observeClosureWait({ rootDir, repo, prNumber, headSha,
    reason: 'hammer-closer-liveness-unknown', waitClass: 'closer-worker-evidence',
    now, env, pageImpl, onAlertFailure });
  return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
    reason: evidenceWait.exhausted ? 'hammer-closer-evidence-wait-exhausted' : 'hammer-closer-in-flight',
    needsOperator: evidenceWait.exhausted, evidenceWait });
}

function normalizeAmaLivePrProbeResult(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const state = String(raw.state || raw.prState || '').trim().toUpperCase();
  if (!['OPEN', 'MERGED', 'CLOSED'].includes(state)) return null;
  let headBranchExists = raw.headBranchExists;
  if (headBranchExists !== true && headBranchExists !== false) {
    headBranchExists = raw.headRefExists;
  }
  if (headBranchExists !== true && headBranchExists !== false) {
    headBranchExists = raw.branchExists;
  }
  return {
    state,
    headBranchExists: headBranchExists === true ? true : headBranchExists === false ? false : null,
    headRefName: typeof raw.headRefName === 'string' ? raw.headRefName : null,
    headRefOid: typeof raw.headRefOid === 'string' ? raw.headRefOid : null,
    autoMergeRequest: raw.autoMergeRequest ?? null,
    unresolvedForkHead: raw.unresolvedForkHead === true,
    ...(Array.isArray(raw.labels) ? { labels: raw.labels } : {}),
    ...(typeof raw.isDraft === 'boolean' ? { isDraft: raw.isDraft } : {}),
    ...(raw.headBranchProbeError ? { headBranchProbeError: String(raw.headBranchProbeError) } : {}),
  };
}

function githubRepoHttpUrl(repo) {
  const slug = String(repo || '').trim();
  if (!slug || !slug.includes('/')) return null;
  return `https://github.com/${slug}.git`;
}

function githubHeadRepositoryHttpUrl(headRepository) {
  if (typeof headRepository === 'string') {
    const value = headRepository.trim();
    if (/^https?:\/\//u.test(value)) return value;
    return githubRepoHttpUrl(value);
  }
  if (!headRepository || typeof headRepository !== 'object') return null;
  const httpUrl = String(headRepository.url || '').trim();
  if (httpUrl) return httpUrl;
  const nameWithOwner = String(headRepository.nameWithOwner || '').trim();
  if (nameWithOwner) return githubRepoHttpUrl(nameWithOwner);
  const name = String(headRepository.name || '').trim();
  const owner = typeof headRepository.owner === 'object' && headRepository.owner
    ? String(headRepository.owner.login || headRepository.owner.name || '').trim()
    : '';
  if (owner && name) return githubRepoHttpUrl(`${owner}/${name}`);
  return null;
}

async function execAmaLivePrProbeCommandWithTransientRetry(
  execFileImpl,
  cmd,
  args,
  options,
  {
    sleepImpl = sleep,
    retryDelaysMs = AMA_LIVE_PR_PROBE_TRANSIENT_RETRY_DELAYS_MS,
    signal = null,
  } = {},
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      throwIfAborted(signal);
      return await meteredExecFile(execFileImpl, cmd, args, options);
    } catch (err) {
      throwIfAborted(signal);
      if (attempt >= retryDelaysMs.length || !isTransientHqDispatchError(err)) {
        throw err;
      }
      await sleepImpl(Number(retryDelaysMs[attempt]) || 0, signal);
    }
  }
}

async function defaultAmaLivePrProbe({
  execFileImpl,
  repo,
  prNumber,
  sleepImpl,
  retryDelaysMs,
  signal = null,
  custody = false,
}) {
  throwIfAborted(signal);
  const { stdout } = await execAmaLivePrProbeCommandWithTransientRetry(execFileImpl, 'gh', [
    'pr',
    'view',
    String(prNumber),
    '--repo',
    repo,
    '--json',
    `state,headRefName,headRefOid,headRepository,isCrossRepository,autoMergeRequest${custody ? ',labels,isDraft' : ''}`,
  ], {
    env: process.env,
    timeout: loadAwareTimeoutMs(AMA_LIVE_PR_PROBE_TIMEOUT_MS),
    maxBuffer: 1024 * 1024,
    ...(signal ? { signal } : {}),
  }, {
    sleepImpl,
    retryDelaysMs,
    signal,
  });
  throwIfAborted(signal);
  const payload = JSON.parse(stdout || '{}');
  const state = String(payload?.state || '').trim().toUpperCase();
  let headBranchExists = null;
  let headBranchProbeError = null;
  const headRefName = String(payload?.headRefName || '').trim();
  const hasHeadRepository = Object.prototype.hasOwnProperty.call(payload || {}, 'headRepository');
  // GitHub can transiently omit the head repository. Confirm branch existence
  // against the base repository only when the PR is not identified as a fork.
  const repoUrl = githubHeadRepositoryHttpUrl(payload?.headRepository)
    || ((!hasHeadRepository || payload?.headRepository === null) && payload?.isCrossRepository !== true
      ? githubRepoHttpUrl(repo) : null);
  if (state === 'OPEN' && headRefName && repoUrl) {
    try {
      const probe = await execAmaLivePrProbeCommandWithTransientRetry(execFileImpl, 'git', [
        'ls-remote',
        '--exit-code',
        '--heads',
        repoUrl,
        `refs/heads/${headRefName}`,
      ], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        timeout: loadAwareTimeoutMs(AMA_LIVE_PR_PROBE_TIMEOUT_MS),
        maxBuffer: 1024 * 1024,
        ...(signal ? { signal } : {}),
      }, {
        sleepImpl,
        retryDelaysMs,
        signal,
      });
      throwIfAborted(signal);
      if (String(probe?.stdout || '').trim()) {
        headBranchExists = true;
      } else {
        headBranchProbeError = 'git ls-remote returned empty output without exit code 2';
      }
    } catch (err) {
      throwIfAborted(signal);
      if (Number(err?.code) === 2) {
        headBranchExists = false;
      } else {
        headBranchExists = null;
        headBranchProbeError = String(err?.message || err);
      }
    }
  }
  return normalizeAmaLivePrProbeResult({
    state,
    headRefName,
    headRefOid: typeof payload?.headRefOid === 'string' ? payload.headRefOid : null,
    autoMergeRequest: payload?.autoMergeRequest ?? null,
    headBranchExists,
    headBranchProbeError,
    labels: payload.labels, isDraft: payload.isDraft,
    unresolvedForkHead: payload?.isCrossRepository === true && !repoUrl,
  });
}

async function probeAmaLivePrForMergeDispatch({
  dispatchContext,
  execFileImpl,
  repo,
  prNumber,
  signal = null,
  custody = false,
}) {
  const probeImpl = dispatchContext?.livePrProbeImpl || defaultAmaLivePrProbe;
  try {
    throwIfAborted(signal);
    return normalizeAmaLivePrProbeResult(await probeImpl({
      dispatchContext,
      execFileImpl,
      repo,
      prNumber,
      signal,
      custody,
    }));
  } catch (err) {
    throwIfAborted(signal);
    return {
      state: null,
      headBranchExists: null,
      error: String(err?.message || err),
    };
  }
}

// In-memory debounce for the exhaustion page, keyed on the stable suppression
// series (repo + PR + jobKey). The persisted `alertedAt` on the ledger is the
// cross-restart source of truth, but if the suppression WRITE persistently fails
// (disk full / permissions), `alertEmitted` never lands on disk and every tick
// would re-page — an alert storm. This process-local set suppresses the re-page
// within the long-lived follow-up daemon even when the ledger write keeps failing.
// A fresh review series or consumed operator approval starts a new alert episode.
// A daemon restart clears it, which at most re-pages once (not a storm) and
// correctly re-surfaces a still-broken disk.
const HAMMER_RETRY_CAP_ALERTED_SERIES = repositoryObservationCache(new Set());

export function _resetHammerRetryCapAlertDebounceForTests() {
  HAMMER_RETRY_CAP_ALERTED_SERIES.clear();
}

/**
 * Fail loud when the per-PR hammer retry cap is exhausted.
 *
 * Emits a GBI / alert-bus operator alert naming the repo + PR + head + attempt
 * count, marks the PR suppressed (PR-scoped, anchored to the stable job key so
 * head churn can't clear it), and returns the non-dispatch result. Fail-open: if
 * the alert transport is down the suppression + log still happen and the closer
 * never crashes — the ledger records that the alert did NOT go out so a later
 * tick retries it. If instead the ledger WRITE fails, an in-memory series
 * debounce prevents the operator page from storming every tick while the disk
 * problem persists (the persist failure is logged distinctly).
 */
async function suppressHammerRetryCapExhaustion({
  rootDir,
  identity,
  repo,
  prNumber,
  jobKey,
  headSha,
  attemptCount,
  cap,
  lifetime = false,
  target = false,
  workerClass,
  existingRecord,
  alertAlreadyEmitted,
  gateReasons = [],
  finalRound = false,
  hammerStop = null,
  deliverAlertImpl,
  logger,
  now,
}) {
  const attemptTotal = Number(attemptCount || 0);
  const suppressionReason = lifetime
    ? HAMMER_RETRY_CAP_LIFETIME_EXHAUSTED_REASON
    : target
    ? HAMMER_TARGET_REDRIVE_CAP_EXHAUSTED_REASON
    : HAMMER_RETRY_CAP_EXHAUSTED_REASON;
  const suppressionState = lifetime
    ? HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE
    : target
    ? HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE
    : HAMMER_RETRY_CAP_SUPPRESSION_STATE;
  const eventName = lifetime
    ? 'hammer_lifetime_ceiling_reached'
    : target
    ? 'ama_closer.hammer_target_redrive_cap_exhausted'
    : 'ama_closer.hammer_retry_cap_exhausted';
  const effectiveCap = Number.isFinite(Number(cap)) ? Number(cap) : HAMMER_RETRY_CAP_TOTAL_DISPATCHES;
  const approval = readHammerRetryCapLedger(rootDir, identity)?.operatorApprovalRearms?.[headSha];
  // A consumed approval is a new exhaustion episode, even in this process.
  const approvalEpisode = approval?.state === 'consumed' ? `\0approval\0${headSha}` : '';
  const alertSeriesKey = (lifetime
    ? `${repo}\0${prNumber}\0lifetime`
    : target
    ? `${repo}\0${prNumber}\0target\0${headSha || ''}`
    : `${repo}\0${prNumber}\0${jobKey || ''}`) + approvalEpisode;
  const shouldEmitExhaustionEvent =
    !alertAlreadyEmitted && !HAMMER_RETRY_CAP_ALERTED_SERIES.has(alertSeriesKey);
  if (shouldEmitExhaustionEvent) {
    logAmaCloserDispatchEvent(logger, eventName, {
      repo,
      prNumber,
      headSha,
      jobKey,
      attemptCount: attemptTotal,
      cap: effectiveCap,
      suppressionState,
      message:
        `${suppressionReason}; PR not closing — operator intervention required; `
        + 'further hammer dispatch suppressed to protect quota',
    });
  }

  // Only page the operator ON THE TRANSITION (first exhaustion) or when a prior
  // suppressed tick failed to deliver the alert. Repeated suppressed ticks must
  // not re-page — debounced by the persisted `alertedAt` (cross-restart) AND an
  // in-memory series guard (survives a persistently-failing ledger write).
  let alertEmitted = alertAlreadyEmitted;
  if (
    !alertAlreadyEmitted
    && !HAMMER_RETRY_CAP_ALERTED_SERIES.has(alertSeriesKey)
    && typeof deliverAlertImpl === 'function'
  ) {
    const shortHead = String(headSha || 'unknown').slice(0, 12);
    const text =
      `Adversarial-review ${suppressionReason} for ${repo}#${prNumber} `
      + `(head ${shortHead}, ${attemptTotal}/${effectiveCap} hammer terminal-remediation dispatches). `
      + (gateReasons.length ? `Daemon failing gates: ${gateReasons.join(', ')}. ` : '')
      // NOOWNER-01: name the predicate the last hammer stopped on.
      + (hammerStop?.predicate
        ? `Last hammer stop on head ${String(hammerStop.headSha || headSha || 'unknown').slice(0, 12)}: `
          + `${hammerStop.predicate}. `
        : '')
      + 'PR not closing — operator intervention required; further hammer dispatch '
      + 'suppressed to protect quota.';
    try {
      const deliver = finalRound || existingRecord?.dispatchReason === 'exhausted-final-hammer'
        ? async (text, options) => observeClosureWait({ rootDir, repo, prNumber, headSha,
          reason: text, now: Date.parse(now) || Date.now(), waitClass: 'final-round', immediate: true,
          pageImpl: message => deliverAlertImpl(message, options) })
        : deliverAlertImpl;
      await deliver(text, {
        event: eventName,
        payload: {
          repo,
          prNumber,
          headSha,
          jobKey,
          attemptCount: attemptTotal,
          cap: effectiveCap,
          suppressionState,
          hammerStopPredicate: hammerStop?.predicate || null,
        },
      });
      alertEmitted = true;
      // Record in-process that this series has been paged, so a failing ledger
      // write below cannot cause a re-page storm on subsequent ticks.
      HAMMER_RETRY_CAP_ALERTED_SERIES.add(alertSeriesKey);
    } catch (alertErr) {
      // Fail-open: never let a down alert transport crash the closer. The
      // suppression state below still lands, and alertEmitted stays false so a
      // later tick retries the page.
      logger?.error?.(JSON.stringify({
        event: 'ama_closer.hammer_retry_cap_alert_failed',
        repo,
        prNumber,
        headSha,
        error: alertErr?.message || String(alertErr),
      }));
    }
  }

  try {
    markHammerRetryCapExhausted(rootDir, identity, {
      jobKey,
      headSha,
      attemptCount: attemptTotal,
      alertEmitted,
      lifetime,
      target,
      now,
    });
  } catch (persistErr) {
    // Even if the suppression ledger write fails we must not crash; log and fall
    // through with the non-dispatch decision. The cap still holds this tick, and
    // the in-memory series guard above stops the operator page from storming on
    // subsequent ticks while the write keeps failing — but the durable
    // suppression state did NOT land, so surface that distinctly for the operator.
    logger?.error?.(JSON.stringify({
      event: 'ama_closer.hammer_retry_cap_persist_failed',
      repo,
      prNumber,
      jobKey,
      alertEmitted,
      message:
        'hammer retry-cap suppression state failed to persist; cap held in-memory '
        + 'this process but will NOT survive a daemon restart until the ledger '
        + 'write succeeds — operator should check disk/permissions',
      error: persistErr?.message || String(persistErr),
    }));
  }

  return noAmaDispatch({
    dispatched: false,
    // skipMergeAgent keeps the watcher from falling through to a merge-agent
    // dispatch (coexistence treats this as ama-pending, not a recoverable
    // failure) — suppression must stop ALL automated dispatch, not swap lanes.
    skipMergeAgent: true,
    reason: suppressionReason,
    needsOperator: true,
    suppressionState,
    attemptCount: attemptTotal,
    alertEmitted,
    ...(hammerStop?.predicate ? { hammerStopPredicate: hammerStop.predicate } : {}),
    workerClass: existingRecord?.workerClass || workerClass,
    dispatchId: existingRecord?.dispatchId || existingRecord?.launchRequestId || null,
    launchRequestId: existingRecord?.launchRequestId || null,
    promptPath: existingRecord?.promptPath || null,
  });
}

function normalizeHammerCloserWorkerIdScope(scope) {
  const normalized = String(scope || '').trim().toLowerCase();
  if (!normalized) return null;
  const hex = normalized.match(/[0-9a-f]{7,40}/u)?.[0];
  if (hex) return hex.slice(0, 12);
  const slug = normalized
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 24);
  return slug || null;
}

function hammerCloserWorkerId(prNumber, scope = null) {
  const normalized = String(prNumber || '').trim();
  if (!/^[0-9]+$/.test(normalized)) return null;
  const suffix = normalizeHammerCloserWorkerIdScope(scope);
  return suffix ? `hammer-ama-pr-${normalized}-${suffix}` : `hammer-ama-pr-${normalized}`;
}

function hammerCloserWorkerIdFromRecord(prNumber, record = null, fallbackScope = null) {
  const workerId = String(record?.workerId || '').trim();
  if (isSamePrHammerCloserWorkerId(workerId, prNumber)) return workerId;
  return hammerCloserWorkerId(prNumber, fallbackScope);
}

// Keep each run's evidence under watcher-owned state, with no shared scratch names.
export function createHammerScratchDir(promptDir) {
  mkdirSync(promptDir, { recursive: true });
  const scratchDir = mkdtempSync(join(promptDir, 'hammer-scratch-'));
  chmodSync(scratchDir, 0o700);
  return scratchDir;
}

export function hammerScratchEnvironment(scratchDir, env = process.env) {
  // The prompt directory lives inside the service checkout, so a cwd-relative
  // git started in scratch would otherwise walk up and act on that checkout.
  // Fence discovery at the prompt directory and its parent (covers a git
  // started in the prompt directory itself); inherited ceilings still apply.
  const promptDir = dirname(resolve(scratchDir));
  const ceilings = [promptDir, dirname(promptDir), env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(':');
  // pytest parses PYTEST_ADDOPTS with shlex, so quote paths containing spaces.
  // A fixed basetemp is replaced on each invocation, retaining one test tree.
  return { ...env, TMPDIR: scratchDir, GIT_CEILING_DIRECTORIES: ceilings,
    PYTEST_ADDOPTS: [env.PYTEST_ADDOPTS, `--basetemp=${JSON.stringify(join(scratchDir, 'tmp-tests'))}`,
      '-o tmp_path_retention_count=1'].filter(Boolean).join(' ') };
}

export function hammerScratchLeaseHeld(rootDir, record, _options = {}) {
  if (!rootDir || !record?.repo || !record.headSha) return false;
  if (readMergeLeaseHolders({ rootDir, repo: record.repo, prNumber: record.prNumber }).length) return true;
  const lease = readAmaCloserDispatchLease(rootDir, record);
  if (!lease) return false;
  if (lease.status === AMA_CLOSER_LEASE_STATUS.PENDING) return true;
  // Keep closeout scripts until custody is durably settled, including this
  // very launch's lease. Terminal process status alone is insufficient.
  return lease.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED;
}

export function cleanupHammerScratchDir(record, logger = console, options = {}) {
  const scratchDir = record?.scratchDir;
  // Records from before HAMTMP-01 have no directory. Restrict removal to the
  // exact child namespace we create; never follow a record outside prompt state.
  if (!scratchDir || !record.promptDir
    || dirname(resolve(scratchDir)) !== resolve(record.promptDir)
    || !basename(scratchDir).startsWith('hammer-scratch-')) return false;
  // Cancellation can settle a run before its subprocess finishes draining.
  // Retry later rather than unlink files under a recorded live process.
  const pid = record.pid ?? record.worker_process_pid;
  if (pid != null && isPidAlive(pid, options.processKillImpl) !== false) return false;
  try {
    if (hammerScratchLeaseHeld(options.rootDir, record, options)) return false;
    rmSync(scratchDir, { recursive: true, force: true });
    return true;
  }
  catch (err) {
    const message = `hammer scratch cleanup failed: ${err.message}`;
    if (typeof logger?.warn === 'function') logger.warn(message);
    else if (typeof logger?.error === 'function') logger.error(message);
    else if (typeof logger === 'function') logger(message);
    return false;
  }
}

// Terminal scratch is eligible only after closure custody settles. In particular,
// merged-PR reconciliation writes outcome=succeeded without changing the last
// observed worker status. Do not broaden the authority status sets for cleanup.
const HAMMER_SCRATCH_TERMINAL_STATUSES = new Set([
  'merged', 'closed', 'stopped', 'reaped', 'rejected',
  'succeeded', 'completed', 'failed', 'failed-without-merge', 'superseded',
  'cancelled', 'canceled', 'terminal', 'not-found', 'unverified-terminal-success',
  'operator_triage_required', 'reaped_stuck_requested', 'pr-closed-externally',
  'no-merge', 'pr-merged-externally', 'no-merge:pr-closed-externally',
]);

export function isTerminalHammerScratchRecord(record) {
  if (!record || isPreReceiptIntent(record) || launchRequestMeaning(record.lastObservedStatus).parked) return false;
  return record.state === 'operator-escalated' || record.state === 'dispatch-configuration-refused' || record.state === 'launch-terminal' || record.state === 'dispatch-failed'
    || [record.state, record.lastObservedStatus, record.outcome, record.terminalOutcome]
      .some(value => HAMMER_SCRATCH_TERMINAL_STATUSES.has(normalizeWorkerRunStatus(value))
        || normalizeWorkerRunStatus(value).startsWith('no-merge:'));
}

async function cleanupHammerCloserWorker({
  prNumber,
  workerClass,
  existingRecord = null,
  hqPath,
  hqRoot,
  execFileImpl,
  logger = console,
  reason,
  cleanupScratchImpl = cleanupHammerScratchDir,
}) {
  const effectiveWorkerClass = String(existingRecord?.workerClass || workerClass || '').trim();
  if (!isHammerWorkerClass(effectiveWorkerClass)) return null;
  const workerId = hammerCloserWorkerIdFromRecord(prNumber, existingRecord);
  if (!workerId) return null;
  const holdIdentity = { repo: existingRecord?.repo, prNumber, launchRequestId: existingRecord?.launchRequestId };
  const holds = readDeferredSourceHoldsForLaunch(hqRoot, holdIdentity);
  for (const hold of holds) {
    if (!hold.unreadable && !deferredSourceRetained(hold)) {
      try { await retainDeferredCommit(hold, process.env, { workerRoot: join(hqRoot, 'workers', workerId) }); }
      catch { /* Retain the workspace if recovery still fails. */ }
    }
  }
  const currentHolds = holds.length ? readDeferredSourceHoldsForLaunch(hqRoot, holdIdentity) : holds;
  if (currentHolds.some(hold => !deferredSourceRetained(hold))
    || holds.some(hold => !deferredSourceRetained(hold)
      && !currentHolds.some(current => current.path === hold.path && current.attempt === hold.attempt))) {
    return { ok: false, workerId, reason, error: 'deferred-source-retained-in-workspace' };
  }
  const args = ['worker', 'tear-down', workerId, '--force', '--root', hqRoot];
  for (let attempt = 0; attempt <= AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await execFileImpl(hqPath, args, {
        env: process.env,
        cwd: AGENT_OS_ROOT,
        maxBuffer: 1024 * 1024,
        timeout: loadAwareTimeoutMs(60_000),
        killSignal: 'SIGTERM',
      });
      logger.info?.(JSON.stringify({
        event: 'ama_closer.hammer_worker_cleanup',
        workerId,
        reason,
        status: 'ok',
        attempts: attempt + 1,
      }));
      cleanupScratchImpl(existingRecord, logger);
      return { ok: true, workerId, reason, attempts: attempt + 1 };
    } catch (err) {
      const error = String(err?.stderr || err?.message || err);
      if (isWorkerTearDownNotFoundError(error)) {
        logger.info?.(JSON.stringify({
          event: 'ama_closer.hammer_worker_cleanup',
          workerId,
          reason,
          status: 'not-found',
          attempts: attempt + 1,
        }));
        cleanupScratchImpl(existingRecord, logger);
        return { ok: true, workerId, reason, alreadyAbsent: true, attempts: attempt + 1 };
      }
      const transient = isTransientHqDispatchError(error);
      if (transient && attempt < AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS.length) {
        logger.warn?.(JSON.stringify({
          event: 'ama_closer.hammer_worker_cleanup',
          workerId,
          reason,
          status: 'retrying',
          attempt: attempt + 1,
          error,
        }));
        await sleep(AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      logger.warn?.(JSON.stringify({
        event: 'ama_closer.hammer_worker_cleanup',
        workerId,
        reason,
        status: 'failed',
        attempts: attempt + 1,
        transient,
        error,
      }));
      return { ok: false, workerId, reason, attempts: attempt + 1, error };
    }
  }
  return { ok: false, workerId, reason, error: 'unreachable-teardown-state' };
}

function isWorkerTearDownNotFoundError(err) {
  const detail = errDetailText(err);
  if (!detail) return false;
  return detail.includes('worker not found')
    || detail.includes('worker does not exist')
    || detail.includes('no worker with id')
    || detail.includes('no such worker')
    || detail.includes('service not found')
    || detail.includes('could not find service')
    || detail.includes('not loaded')
    || detail.includes('no such process');
}

function normalizeWorkerRunStatus(status) {
  return String(status || '').trim().toLowerCase();
}

function isTerminalBranchHolderWorkerRunStatus(status) {
  const normalized = normalizeWorkerRunStatus(status);
  return Boolean(normalized) && BRANCH_HOLDER_TERMINAL_WORKER_RUN_STATUSES.has(normalized);
}

export function isPhantomActiveWorkerRun(row, processKillImpl = process.kill) {
  const status = normalizeWorkerRunStatus(row?.status);
  if (!AMA_CLOSER_ACTIVE_STATUSES.has(status)) return false;
  const pid = row?.pid ?? row?.worker_process_pid;
  return isPidAlive(pid, processKillImpl) === false;
}

function isSamePrHammerCloserWorkerId(workerId, prNumber) {
  const base = hammerCloserWorkerId(prNumber);
  const normalized = String(workerId || '').trim();
  return Boolean(base) && (normalized === base || normalized.startsWith(`${base}-`));
}

function isRecognizedCodingBranchHolderWorkerId(workerId) {
  const normalized = String(workerId || '').trim();
  return BRANCH_HOLDER_WORKER_ID_PATTERN.test(normalized)
    && CODING_BRANCH_HOLDER_PREFIXES.some((prefix) => (
      normalized === prefix || normalized.startsWith(`${prefix}-`)
    ));
}

function assertHammerCleanupSucceeded(hammerCleanup) {
  if (!hammerCleanup || hammerCleanup.ok === true) return;
  throw new Error(
    `AMA hammer worker teardown failed for ${hammerCleanup.workerId || 'unknown-worker'}: ` +
    `${hammerCleanup.error || 'unknown error'}`,
  );
}

function logHammerCleanupFailure(hammerCleanup, { logger = console, repo, prNumber, phase }) {
  try {
    assertHammerCleanupSucceeded(hammerCleanup);
    return hammerCleanup;
  } catch (err) {
    const error = String(err?.message || err);
    logger?.error?.(JSON.stringify({
      event: 'ama_closer.hammer_worker_cleanup_nonfatal',
      repo,
      prNumber,
      phase,
      workerId: hammerCleanup?.workerId || null,
      reason: hammerCleanup?.reason || null,
      error,
    }));
    return {
      ...(hammerCleanup || {}),
      ok: false,
      nonFatal: true,
      assertionError: error,
    };
  }
}

async function runGhPrMergeWithTransientRetry({
  execFileImpl,
  args,
  repo,
  prNumber,
  head,
  reviewProof,
  logger = console,
}) {
  let lastFailure = null;
  for (let attempt = 1; attempt <= AMA_CLOSER_MERGE_RETRY_CAP; attempt += 1) {
    const proof = await reviewProof();
    if (!proof.ok) return { exitCode: 1, closureHold: proof, mergeNotInvoked: attempt === 1 };
    try {
      const { stdout, stderr } = await meteredExecFile(execFileImpl, 'gh', args, {
        maxBuffer: 5 * 1024 * 1024,
        timeout: loadAwareTimeoutMs(DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS),
      });
      return { exitCode: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
    } catch (err) {
      lastFailure = {
        exitCode: Number.isInteger(err?.code) ? err.code : 1,
        stdout: String(err?.stdout || ''),
        stderr: String(err?.stderr || err?.message || ''),
      };
      const cls = classifyDaemonMergeError(`${lastFailure.stderr}\n${lastFailure.stdout}`);
      if (cls !== 'retryable' || attempt >= AMA_CLOSER_MERGE_RETRY_CAP) {
        return lastFailure;
      }
      logger?.warn?.(JSON.stringify({
        event: 'ama_closer.gh_pr_merge_transient_retry',
        repo,
        prNumber,
        head,
        attempt,
        retryCap: AMA_CLOSER_MERGE_RETRY_CAP,
        error: lastFailure.stderr,
      }));
      await sleep(daemonMergeBackoffMs(attempt, { baseMs: AMA_CLOSER_MERGE_BACKOFF_BASE_MS }));
    }
  }
  return lastFailure || { exitCode: 1, stdout: '', stderr: 'gh pr merge did not run' };
}

async function fetchMergeCommitShaBestEffort({
  execFileImpl,
  repo,
  prNumber,
  logger = console,
}) {
  let lastError = null;
  for (let attempt = 1; attempt <= AMA_CLOSER_MERGE_RETRY_CAP; attempt += 1) {
    try {
      const { stdout } = await meteredExecFile(execFileImpl, 'gh', [
        'pr',
        'view',
        String(prNumber),
        '--repo',
        repo,
        '--json',
        'mergeCommit',
      ], {
        maxBuffer: 1024 * 1024,
        timeout: loadAwareTimeoutMs(15_000),
      });
      const parsed = JSON.parse(String(stdout || '{}'));
      const oid = parsed?.mergeCommit?.oid;
      if (oid) return String(oid);
      if (attempt >= AMA_CLOSER_MERGE_RETRY_CAP) return null;
      logger?.warn?.(JSON.stringify({
        event: 'ama_closer.merge_commit_lookup_transient_retry',
        repo,
        prNumber,
        attempt,
        retryCap: AMA_CLOSER_MERGE_RETRY_CAP,
        error: 'mergeCommit.oid missing',
      }));
      await sleep(daemonMergeBackoffMs(attempt, { baseMs: AMA_CLOSER_MERGE_BACKOFF_BASE_MS }));
    } catch (err) {
      lastError = err;
      const detail = `${String(err?.stderr || '')}\n${String(err?.stdout || '')}\n${String(err?.message || err)}`;
      const cls = classifyDaemonMergeError(detail);
      if (cls !== 'retryable' || attempt >= AMA_CLOSER_MERGE_RETRY_CAP) {
        logger?.warn?.(JSON.stringify({
          event: 'ama_closer.merge_commit_lookup_nonfatal',
          repo,
          prNumber,
          attempt,
          retryable: cls === 'retryable',
          error: String(err?.message || err),
        }));
        return null;
      }
      logger?.warn?.(JSON.stringify({
        event: 'ama_closer.merge_commit_lookup_transient_retry',
        repo,
        prNumber,
        attempt,
        retryCap: AMA_CLOSER_MERGE_RETRY_CAP,
        error: String(err?.stderr || err?.message || err),
      }));
      await sleep(daemonMergeBackoffMs(attempt, { baseMs: AMA_CLOSER_MERGE_BACKOFF_BASE_MS }));
    }
  }
  logger?.warn?.(JSON.stringify({
    event: 'ama_closer.merge_commit_lookup_nonfatal',
    repo,
    prNumber,
    error: String(lastError?.message || lastError || 'merge commit lookup did not run'),
  }));
  return null;
}

async function emitWorkerGitMergeSignalBestEffort({
  execFileImpl,
  hqPath,
  hqRoot,
  repo,
  prNumber,
  launchRequestId = null,
  ticketRef = null,
  mergeCommitSha,
  mergedBy,
  mode,
  logger = console,
  env = process.env,
}) {
  if (!hqRoot || !prNumber || !mergeCommitSha) return false;
  try {
    await loadAppSdkSync().recordMergeSignal({hq_root:hqRoot, pr_number:Number(prNumber),
      launch_request_id:launchRequestId, ticket_ref:ticketRef, merge_commit_sha:mergeCommitSha,
      merged_by:mergedBy || 'ama-closer', mode:mode || 'squash'},
    // Production callers pass the resolved daemon path. Retain the legacy
    // PATH default for direct callers that do not supply a dispatch context.
    {execFile:execFileImpl, hq_bin:hqPath || env.HQ_BIN || 'hq', env, timeout_ms:loadAwareTimeoutMs(15000)});
    return true;
  } catch (err) {
    logger?.warn?.(JSON.stringify({
      event: 'ama_closer.git_merge_signal_emit_nonfatal',
      repo,
      prNumber,
      launchRequestId,
      error: String(err?.message || err),
    }));
    return false;
  }
}


/**
 * Decide whether the HAM terminal-remediation prompt (`hammer-prompt.md`) is
 * warranted for this closure, given the eligibility verdict.
 *
 * Per AMA SPEC §1.1.1, HAM terminal remediation "may be used only after the
 * final adversarial review for a PR has blocking or non-blocking findings that
 * the HAM worker remediates directly on top of the reviewed head." The
 * terminal-remediation mandate (a non-empty HAM provenance commit plus a
 * `Remediated-Findings` audit comment) is therefore only meaningful when there
 * is actually something to remediate.
 *
 * Selecting `hammer-prompt.md` purely off `workerClass === 'hammer'` — which is
 * now the default — would hand the terminal-remediation mandate to *every*
 * unpinned AMA closure, including clean, finding-free PRs. For those there is
 * nothing to remediate, so the closer would either stall (HAM evidence cannot
 * exist) or be pushed to invent an unreviewed post-review source change just to
 * satisfy the non-empty-diff contract.
 *
 * Terminal remediation is warranted when the eligibility trace shows standing
 * findings (blocking or non-blocking) OR when a closure path explicitly waived
 * a findings gate (validated HAM terminal-remediation evidence, or
 * final-hammer review-cycle exhaustion with a relevant waived findings reason).
 * Otherwise the daemon clean route should have handled the PR before this
 * dispatch surface is reached.
 *
 * @param {{ trace?: object }} verdict — result of `isEligibleForAmaClosure`.
 * @returns {boolean}
 */
export function amaClosureNeedsTerminalRemediation(verdict) {
  const trace = verdict?.trace;
  if (!trace) {
    // Conservative fallback: with no trace we cannot prove the closure is
    // clean, so preserve the prior (workerClass-only) behavior and allow the
    // hammer mandate rather than silently downgrading a possibly-dirty close.
    return true;
  }

  const blocking = trace.verdict?.blockingFindings;
  const nonBlocking = trace.verdict?.nonBlockingFindings;
  const blockingPresent = blocking?.known === true && Number(blocking.count) > 0;
  const nonBlockingPresent = nonBlocking?.known === true && Number(nonBlocking.count) > 0;
  if (blockingPresent || nonBlockingPresent) {
    return true;
  }

  // HAM terminal-remediation evidence means a worker already remediated
  // findings, so the HAM mandate remains appropriate even if the live counts
  // now read clean.
  const hamActive = trace.hamTerminalRemediation?.active === true;
  if (hamActive) {
    return true;
  }

  // `finalHammer.active` only means the review cycle is exhausted. A clean
  // exhausted final round must not inherit the HAM remediation mandate unless
  // final-hammer actually waived a finding or unsettled-verdict gate.
  const finalHammerWaivedTerminalGate = trace.finalHammer?.active === true
    && Array.isArray(trace.finalHammer?.waived)
    && trace.finalHammer.waived.some((reason) => (
      FINAL_HAMMER_TERMINAL_REMEDIATION_WAIVER_REASONS.has(reason)
    ));
  if (finalHammerWaivedTerminalGate) {
    return true;
  }

  return false;
}

const AMA_CLOSER_DISPATCH_SCHEMA_VERSION = 1;
// `git worktree remove` refuses a registration whose directory is already gone.
// `--force` does not cover it: --force overrides dirty/locked, not missing. The
// branch stays pinned by the leftover metadata until something prunes it.
export function isStaleWorktreeRegistrationError(detail) {
  const text = String(detail || '').toLowerCase();
  if (!text) return false;
  return (
    text.includes('is not a working tree') ||
    text.includes('no such file or directory') ||
    text.includes('not a valid working tree')
  );
}

const AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS = [250, 1_000];
const branchHolderRefusalCounts = repositoryObservationCache(new Map());
const AMA_CLOSER_LEASELESS_LAUNCH_GRACE_MS = 30_000;

function amaCloserPendingLeaseReclaimAgeMs(record = null) {
  return amaCloserPendingLeaseExpiryMs(record?.dispatchTimeoutMs);
}

// Terminal outcomes a dispatched lease may be reclaimed from. `succeeded`
// stays sticky per SPEC 4.4 rule #5; these outcomes record attempts that did
// not spend closure authority, so the audit model permits further attempts.
export const AMA_CLOSER_RECLAIMABLE_TERMINAL_OUTCOME = 'failed-without-merge';
export { AMA_CLOSER_RECLAIMABLE_TERMINAL_OUTCOMES } from './closer-lease.mjs';
const AMA_CLOSER_STATUS_TRANSIENT_RETRY_DELAYS_MS = [250, 1_000, 5_000];
export const AMA_CLOSER_REDISPATCH_BOUND = 2;
const AMA_CLOSER_BRANCH_HOLDER_BLOCK_BOUND = 3;
const AMA_CLOSER_ACTIVE_STATUSES = new Set(['running', 'starting', 'blocked', 'stalled']);
const AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES = new Set([
  'terminal', // HQ confirmed terminal without a more specific worker status.
  'succeeded',
  'completed',
  'failed-without-merge',
  'failed',
  'cancelled',
  'canceled',
  'superseded',
  'not-found',
  'unverified-terminal-success',
  'operator_triage_required',
  'reaped_stuck_requested',
]);
const AMA_CLOSER_TERMINAL_HOLD_STATUSES = new Set(['succeeded']);
const AMA_CLOSER_TERMINAL_SETTLE_DELAY_MS = 60_000;

function terminalLaunchAgeMs(row, now) {
  const value = row?.terminal_at;
  const terminalAt = typeof value === 'number' ? value
    : value instanceof Date ? value.getTime()
      : typeof value === 'string' ? Date.parse(value) : NaN;
  return Date.parse(now) - terminalAt;
}

// The lease clock is fixed across observations; polling must not extend an
// armed GitHub merge indefinitely when CI needs another hammer's repair.
function isAmaCloserAutoMergeHoldActive(lease, now) {
  if (lease?.status !== AMA_CLOSER_LEASE_STATUS.DISPATCHED) return false;
  const leaseAt = parseTimeMs(lease.updatedAt || lease.acquiredAt);
  const nowMs = parseTimeMs(now);
  return leaseAt !== null && nowMs !== null
    && nowMs - leaseAt < loadAwareTimeoutMs(AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS, { maxMs: Infinity });
}

// Watcher closure reads yield while the GitHub child runs.
async function readAmaCloserPullRequestStateAsync({ repo, prNumber, env, signal, includeBase = false }) {
  try {
    if (includeBase) {
      const identity = await readLivePullRequestIdentity(repo, prNumber, { env, signal, includeBaseSha: true,
        timeoutMs: loadAwareTimeoutMs(AMA_LIVE_PR_PROBE_TIMEOUT_MS) });
      return identity && { state: identity.prState.toUpperCase(), headRefOid: identity.headSha,
        baseRefName: identity.baseBranch, baseRefOid: identity.baseSha };
    }
    const { stdout } = await meteredExecFile(execFileAsync, 'gh', [
      'pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,headRefOid,autoMergeRequest',
    ], { env, signal, encoding: 'utf8', timeout: loadAwareTimeoutMs(AMA_LIVE_PR_PROBE_TIMEOUT_MS), maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout);
  } catch { return null; }
}

// Follow-up claim consumers retain their synchronous CLI contract.
function readAmaCloserPullRequestState({ repo, prNumber, env }) {
  const result = meteredExecFileSync(spawnSync, 'gh', [
    'pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,headRefOid,autoMergeRequest',
  ], { env, encoding: 'utf8', timeout: loadAwareTimeoutMs(AMA_LIVE_PR_PROBE_TIMEOUT_MS), maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) return null;
  const raw = result.stdout?.trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
const AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_OPERATOR_HOLD_STATUSES = new Set([
  'operator_triage_required',
  'reaped_stuck_requested',
]);
const BRANCH_HOLDER_TERMINAL_WORKER_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);
const BRANCH_HOLDER_WORKER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CODING_BRANCH_HOLDER_PREFIXES = [
  'claude-code',
  'clio-agent',
  'codex',
  'gemini',
  'pi',
  'opencode',
  'hermes',
  'stub',
  'hammer',
  'remediator',
];
const AMA_CLOSER_RETRYABLE_STATUSES = new Set([
  'failed',
  'cancelled',
  'canceled',
  'superseded',
  'not-found',
  'unverified-terminal-success',
]);
const MERGE_CLASS_ORCHESTRATION_MODES = new Set(ENUM_ROLES_ADVERSARIAL_ORCHESTRATION_MODE);
const AMA_CLOSER_AUDIT_TERMINAL_OUTCOMES = new Set([
  'succeeded',
  'failed-without-merge',
  'deferred',
  'superseded',
]);

// Persist a status for confirmed terminal evidence without discarding wire
// booleans. Process success still requires independent PR/merge evidence.
function terminalCloserLaunchStatus(value) {
  const meaning = launchRequestMeaning(value);
  const status = normalizeWorkerRunStatus(typeof value === 'string' ? value : value?.status);
  if (status === 'succeeded' && !meaning.succeeded) return 'failed';
  if (meaning.terminal && !AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_STATUSES.has(status)) {
    return meaning.succeeded ? 'succeeded' : 'failed';
  }
  return status || (meaning.succeeded ? 'succeeded' : 'failed');
}

function amaCloserStatusFromTerminalLaunchRequestStatus(value) {
  const launchRequestStatus = terminalCloserLaunchStatus(value);
  if (launchRequestStatus === 'succeeded') return 'unverified-terminal-success';
  if (AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_OPERATOR_HOLD_STATUSES.has(launchRequestStatus)) {
    return launchRequestStatus;
  }
  return AMA_CLOSER_RETRYABLE_STATUSES.has(launchRequestStatus)
    ? launchRequestStatus
    : 'failed';
}

function dispatchStatusReason(status) {
  return `dispatch-status-${String(status || 'unknown').replace(/_/g, '-')}`;
}

async function readLaunchRequestStatusFromLedgerDefault(args) {
  const launch = withLiveLaunchRetry(await readLaunchRequestStatusFromLedgerAsync({ ...args, includeRetryChain: true }));
  if (launch?.ok && ['starting', 'running'].includes(launch.row?.status)) {
    const worker = await readLatestWorkerRunStatusFromLedgerAsync({ ...args,
      launchRequestId: launch.liveRetryLaunchRequestId || args.launchRequestId });
    if (worker?.ok) return { ...launch, row: { ...launch.row, pid: worker.row.pid,
      workerStatus: worker.row.status, process_status: worker.row.process_status } };
  }
  return launch;
}

// Ownership settlement is independent of admission and retry authority. A
// successful process exit alone is not evidence that the PR merged.
function terminalLaunchLeaseOutcome({ status, auditOutcome, merged = false, headAdvanced = false }) {
  if (merged || auditOutcome === 'succeeded') return 'succeeded';
  if (AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_OPERATOR_HOLD_STATUSES.has(status)) return 'deferred';
  if (auditOutcome) return auditOutcome;
  return headAdvanced ? 'superseded' : 'failed-without-merge';
}

function recordTerminalCloserLaunch(rootDir, identity, launchRequestId, status, now, cleanupScratchImpl = cleanupHammerScratchDir) {
  let updated = false;
  updateAmaCloserDispatchRecord(rootDir, identity, live => {
    if (!live || isPreReceiptIntent(live) || live.launchRequestId !== launchRequestId) return null;
    updated = true;
    const preserve = AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES.has(normalizeWorkerRunStatus(live.lastObservedStatus));
    return { ...live,
      lastObservedStatus: preserve ? live.lastObservedStatus : amaCloserStatusFromTerminalLaunchRequestStatus(status),
      state: 'launch-terminal', reconciledAt: now,
      lastObservedAt: now, terminalLaunchStatus: status };
  }, { cleanupScratchImpl });
  return updated;
}

/**
 * Settle the current PR owner's terminal launch without evaluating eligibility.
 * The synchronous ledger adapter bounds subprocess reads with its existing
 * timeout. Async callers may supply a previously awaited statusProbe together
 * with probedLaunchRequestId; unreadable evidence leaves ownership unchanged.
 * The direct synchronous probe reads only the launch request; it cannot await
 * the latest worker run when that request still reports starting/running.
 * Async dispatch callers resolve that lag before supplying statusProbe. Direct
 * follow-up callers retain ownership until the request catches up or the
 * existing reclaim timeout expires.
 */
function retireForeignCloserLaunch({ rootDir, repo, prNumber, identity, leaseIdentity = identity, record, launchRequestId, now, logger }) {
  if (record?.launchRequestId !== launchRequestId) return false;
  refundUnexecutedHammerDispatch(rootDir, { repo, prNumber }, {
    jobKey: record.reviewedSha || record.headSha || identity.headSha, headSha: record.headSha || identity.headSha,
    launchRequestId, now, foreignLaunch: true,
  });
  updateAmaCloserDispatchRecord(rootDir, identity, current => current?.launchRequestId === launchRequestId ? {
    ...current, state: 'no-dispatch', reason: 'non-hammer-launch-not-adopted', launchRequestId: null, dispatchId: null,
    unadoptedLaunchRequestId: launchRequestId, outcome: null, lastError: null,
    retryCount: Math.max(0, Number(current.retryCount || 0) - 1),
  } : null);
  finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity, terminalOutcome: 'superseded', launchRequestId, now, logger, repo, prNumber });
  return true;
}

// CIBLOCKRESUME-01: a legacy decision for an infrastructure-only stop is not
// live PR ownership after recovery. Retire local custody, never answer/cancel
// the HQ decision or grant merge authority. Unknown or running retries retain it.
export async function releaseRecoveredCiInfrastructureOwner({ rootDir, hqRoot, repo, prNumber,
  prMetadata, reviewedSha, requiredCheckContexts = [], excludeContexts = [], now = new Date().toISOString(),
  readLaunchImpl = readLaunchRequestStatusFromLedgerAsync,
  evaluation = null, execFileImpl = execFileAsync,
  evaluateStopImpl = evaluateHammerStopHold, logger = console, env = process.env, signal } = {}) {
  const headSha = prMetadata?.headSha;
  if (!rootDir || !hqRoot || !headSha) return false;
  if (!evaluation) {
    const stop = readHammerStopForHead({ hqRoot, repo, prNumber, headSha, reviewedSha, logger });
    if (!(isInfrastructureStop(stop) && infrastructureOnlyFailures(recordedCiFailures(stop)))
      && !canEnrichCiInfrastructureStop(stop, repo)) return false;
  }
  const recovered = evaluation || await evaluateStopImpl({ rootDir, hqRoot, repo, prNumber, headSha, reviewedSha,
    prMetadata, requiredCheckContexts, excludeContexts, now, logger, execFileImpl });
  if (recovered.action !== 'release' || !recovered.changed?.includes('ci-infrastructure-recovered')) return false;
  const stop = recovered.infrastructureStop;
  if (stop?.headSha !== headSha || !isInfrastructureStop(stop)
    || !infrastructureOnlyFailures(recordedCiFailures(stop))) return false;
  const stops = recovered.infrastructureStop?.refundStops || [];
  let released = false;
  for (const record of readAmaCloserDispatchRecordsForPR(rootDir, { repo, prNumber })) {
    const launchRequestId = record.launchRequestId;
    if (!launchRequestId || isPreReceiptIntent(record)
      || !stops.some(stop => stop.ciInfrastructureOnly && stop.headSha === headSha
        && stop.launchRequestId === launchRequestId)) continue;
    const probe = await Promise.resolve().then(() => readLaunchImpl({ rootDir, hqRoot, launchRequestId,
      includeRetryChain: true, env, signal })).catch(() => ({ ok: false }));
    if (!probe?.ok || probe.retryChainUnreadable || probe.liveRetryLaunchRequestId
      || probe.row?.launch_request_id !== launchRequestId
      || probe.row?.status !== 'blocked_needs_decision'
      || (probe.retryChain || []).some(row => !isTerminalLaunchRequestStatus(row))) continue;
    const unlock = tryAcquireCloserIntentLock(rootDir, record);
    if (!unlock) continue;
    try {
      const current = readAmaCloserDispatchRecord(rootDir, record);
      if (current?.launchRequestId !== launchRequestId || isPreReceiptIntent(current)) continue;
      const lease = readAmaCloserDispatchLease(rootDir, record);
      if (lease && (lease.lrqId !== launchRequestId || lease.headSha !== headSha)) continue;
      // A CAS deletion and the ordinary intent lock protect a replacement
      // holder. No terminal remote status is invented for the parked launch.
      if (lease && !deleteAmaCloserLeaseIfCurrent(rootDir, lease)) continue;
      updateAmaCloserDispatchRecord(rootDir, record, live => live?.launchRequestId === launchRequestId
        ? { ...live, state: 'no-dispatch', reason: 'ci-infrastructure-recovered',
            recoveredLaunchRequestId: launchRequestId, launchRequestId: null, dispatchId: null,
            lastObservedStatus: null, outcome: null, reconciledAt: now } : null,
      { intentLock: unlock });
      released = true;
    } finally { unlock(); }
  }
  return released;
}

export function reconcileAmaCloserLease(args) { return runCloserStepsSync(reconcileAmaCloserLeaseSteps(args)); }
export function reconcileAmaCloserLeaseAsync(args) {
  return runCloserStepsAsync(reconcileAmaCloserLeaseSteps({
    readLaunchRequestStatusImpl: readLaunchRequestStatusFromLedgerAsync,
    readBuildCompletionSignalForPrImpl: readBuildCompletionSignalForPrAsync,
    readBuildCompletionProducerEvidenceImpl: readBuildCompletionProducerEvidenceAsync,
    readPullRequestStateImpl: readAmaCloserPullRequestStateAsync,
    readMergedSignalImpl: readMergedBuildCompletionSignalAsync,
    ...args,
  }));
}

function* reconcileAmaCloserLeaseSteps({
  rootDir, repo, prNumber, now = new Date().toISOString(),
  hqRoot = null, ledgerTarget = null, ledgerDbPath = null, env = process.env,
  readLaunchRequestStatusImpl = readLaunchRequestStatusFromLedger,
  readBuildCompletionSignalForPrImpl = readBuildCompletionSignalForPr,
  readBuildCompletionProducerEvidenceImpl = readBuildCompletionProducerEvidence,
  readPullRequestStateImpl = readAmaCloserPullRequestState,
  readMergedSignalImpl = readMergedBuildCompletionSignal,
  statusProbe, probedLaunchRequestId = null, logger = console, signal = null,
  cleanupScratchImpl = cleanupHammerScratchDir,
} = {}) {
  try {
    throwIfAborted(signal);
    const held = findLiveAmaCloserLease(rootDir, { repo, prNumber });
    if (held?.lease.status !== AMA_CLOSER_LEASE_STATUS.DISPATCHED || !held.lease.lrqId) return false;
    const launchRequestId = held.lease.lrqId;
    if (probedLaunchRequestId && launchRequestId !== probedLaunchRequestId) return false;
    const probe = withLiveLaunchRetry(statusProbe ?? (yield readLaunchRequestStatusImpl({
      launchRequestId, rootDir, hqRoot, ledgerTarget, ledgerDbPath, env, signal, includeRetryChain: true,
    })));
    throwIfAborted(signal);
    if (!probe?.ok || probe.retryChainUnreadable) return false;
    if (launchRequestQuotaResumePending(probe)) return false;
    // Async evidence can outlive the owner we started probing. Revalidate
    // before even the foreign-launch retirement branch mutates ownership.
    const ownerAfterProbe = readAmaCloserLease(rootDir, { repo, prNumber, headSha: held.headSha });
    if (ownerAfterProbe?.status !== AMA_CLOSER_LEASE_STATUS.DISPATCHED || ownerAfterProbe.lrqId !== launchRequestId) return false;
    if (probe.row?.ticket_ref && !isAmaHammerLaunchTicket(probe.row.ticket_ref, prNumber)) {
      const identity = { repo, prNumber, headSha: held.lease.rekeyedFromHeadSha || held.headSha };
      return retireForeignCloserLaunch({ rootDir, repo, prNumber, identity, leaseIdentity: { repo, prNumber, headSha: held.headSha },
        record: readAmaCloserDispatchRecord(rootDir, identity), launchRequestId, now, logger });
    }
    // Authoritative merge wins over parked/failed controller status. Complete
    // local custody without dispatching work against the now-merged PR.
    if (launchRequestParked(probe)) {
      const livePr = normalizeAmaLivePrProbeResult(yield readPullRequestStateImpl({ repo, prNumber, env, signal }));
      throwIfAborted(signal);
      if (livePr?.state === 'MERGED') {
        const identity = { repo, prNumber, headSha: held.headSha };
        const dispatchIdentity = { ...identity, headSha: held.lease.rekeyedFromHeadSha || held.headSha };
        const liveOwner = readAmaCloserLease(rootDir, identity);
        const liveRecord = readAmaCloserDispatchRecord(rootDir, dispatchIdentity);
        if (liveOwner?.status !== AMA_CLOSER_LEASE_STATUS.DISPATCHED
          || liveOwner.lrqId !== launchRequestId || liveOwner.acquiredAt !== held.lease.acquiredAt
          || isPreReceiptIntent(liveRecord)
          || (liveRecord?.launchRequestId && liveRecord.launchRequestId !== launchRequestId)) return false;
        writeAmaAuditEntry({ hqRoot: hqRoot || rootDir, ...identity, now,
          attempt: { outcome: 'succeeded', reason: 'confirmed-merged-closeout', launchRequestId } });
        if (!releaseMergedPrMergeLeases({ rootDir, repo, prNumber, now })) return false;
        if (!finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity: identity,
          terminalOutcome: 'succeeded', launchRequestId, now, logger, repo, prNumber })) return false;
        updateAmaCloserDispatchRecord(rootDir, dispatchIdentity, current =>
          current?.launchRequestId === launchRequestId && !isPreReceiptIntent(current)
            ? { ...current, state: 'completed', outcome: 'succeeded', terminalOutcome: 'succeeded',
              lastObservedStatus: 'merged', reconciledAt: now } : null, { cleanupScratchImpl });
        return true;
      }
    }
    if (launchRequestParked(probe)) {
      const dispatchIdentity = { repo, prNumber, headSha: held.lease.rekeyedFromHeadSha || held.headSha };
      const record = readAmaCloserDispatchRecord(rootDir, dispatchIdentity);
      if (record && (isPreReceiptIntent(record)
        || (record.launchRequestId && record.launchRequestId !== launchRequestId))) return false;
      updateAmaCloserDispatchRecord(rootDir, dispatchIdentity, current =>
        current?.launchRequestId === launchRequestId && !isPreReceiptIntent(current)
          ? { ...current, lastObservedStatus: withLiveLaunchRetry(probe).row.status } : null);
      return finalizeAmaCloserLeaseBestEffort({ rootDir,
        leaseIdentity: { repo, prNumber, headSha: held.headSha }, terminalOutcome: 'deferred',
        launchRequestId, now, logger, repo, prNumber });
    }
    const status = terminalCloserLaunchStatus(probe.row);
    if (!isTerminalLaunchRequestStatus(probe.row)
      || !AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_STATUSES.has(status)) return false;
    const identity = { repo, prNumber, headSha: held.headSha };
    const dispatchIdentity = { ...identity, headSha: held.lease.rekeyedFromHeadSha || held.headSha };
    const record = readAmaCloserDispatchRecord(rootDir, dispatchIdentity);
    // Do not reconcile an old launch over a newer dispatch intent.
    if (record && (isPreReceiptIntent(record)
      || (record.launchRequestId && record.launchRequestId !== launchRequestId))) return false;
    // Record terminality now; scratch remains while closure leases are held.
    // The shared writer retries cleanup after their fenced settlement.
    if (record && !recordTerminalCloserLaunch(rootDir, dispatchIdentity, launchRequestId, status, now, cleanupScratchImpl)) return false;
    // CLOSERHEADPIN-01: this launch's own world refusal, at any head, is its
    // decision. A later closer deferral from the same launch cannot outrank it.
    const worldRefusal = readLaunchWorldRefusal(hqRoot || rootDir, identity, launchRequestId);
    const deferral = worldRefusal ? null : [identity, dispatchIdentity].map(key =>
      readAmaAuditEntry(hqRoot || rootDir, key.repo, key.prNumber, key.headSha)?.attempts?.at(-1))
      .find(attempt => attempt?.launchRequestId === launchRequestId && retryableAmaCloserDeferralOutcome(attempt)
        && (!HAMMER_RETRYABLE_READ_OUTCOMES.has(attempt.reason) || ['succeeded', 'failed'].includes(status)));
    const documentOutcome = readAmaAuditTerminalOutcome(hqRoot || rootDir, identity)
      || readAmaAuditTerminalOutcome(hqRoot || rootDir, dispatchIdentity);
    const auditOutcome = retryableAmaCloserDeferralOutcome(deferral)
      || (documentOutcome !== 'succeeded' ? worldRefusalLeaseOutcome(worldRefusal) : null) || documentOutcome;
    // A merged completion proves success only for this lease head.
    const mergedSignal = deferral ? null : yield readMergedSignalImpl({
      ...identity, hqRoot, rootDir, ledgerTarget, ledgerDbPath, env, signal, logger,
      readBuildCompletionSignalForPrImpl, readBuildCompletionProducerEvidenceImpl,
    });
    throwIfAborted(signal);
    // GitHub can finish an armed auto-merge after the hammer exits. Retain
    // ownership only inside the dispatched-lease bound; allow GitHub head lag briefly.
    let decidingPrState = null;
    if (AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status) && !auditOutcome && mergedSignal?.ok !== true) {
      const livePr = normalizeAmaLivePrProbeResult(yield readPullRequestStateImpl({ repo, prNumber, env, signal }));
      throwIfAborted(signal);
      if (!livePr) return false;
      decidingPrState = livePr.state;
      if (decidingPrState === 'OPEN' && livePr.autoMergeRequest != null) {
        if (isAmaCloserAutoMergeHoldActive(held.lease, now)) return false;
        logger?.info?.(JSON.stringify({ event: 'ama_closer.auto_merge_hold_released',
          repo, prNumber, launchRequestId, reason: 'dispatched-lease-bound' }));
      }
      if (decidingPrState === 'OPEN') {
        const ageMs = terminalLaunchAgeMs(probe.row, now);
        if (Number.isFinite(ageMs) ? ageMs < AMA_CLOSER_TERMINAL_SETTLE_DELAY_MS
          : livePr.headRefOid !== held.headSha) return false;
      }
    }
    const terminalOutcome = decidingPrState === 'CLOSED' ? 'pr-closed-externally'
      : terminalLaunchLeaseOutcome({ status, auditOutcome,
        merged: mergedSignal?.ok === true || decidingPrState === 'MERGED',
        headAdvanced: Boolean(held.lease.rekeyedFromHeadSha && held.lease.rekeyedFromHeadSha !== held.headSha) });
    // Re-read after external evidence: ownership may have changed while reading.
    const current = readAmaCloserLease(rootDir, identity);
    if (current?.status !== AMA_CLOSER_LEASE_STATUS.DISPATCHED || current.lrqId !== launchRequestId) return false;
    const liveRecord = readAmaCloserDispatchRecord(rootDir, dispatchIdentity);
    if (isPreReceiptIntent(liveRecord)
      || (record && liveRecord?.launchRequestId !== launchRequestId)) return false;
    if (terminalOutcome === 'succeeded') {
      const auditRoot = hqRoot || rootDir;
      if (readAmaAuditEntry(auditRoot, repo, prNumber, identity.headSha)?.status !== 'succeeded') {
        const completion = readAmaAuditEntry(auditRoot, repo, prNumber, dispatchIdentity.headSha)
          ?.attempts?.findLast(attempt => attempt.outcome === 'succeeded' && attempt.launchRequestId === launchRequestId);
        writeAmaAuditEntry({ hqRoot: auditRoot, ...identity, now,
          attempt: { outcome: 'succeeded', reason: completion?.reason || 'terminal-merge-reconciliation', launchRequestId } });
      }
      if (!releaseMergedPrMergeLeases({ rootDir, repo, prNumber, now })) return false;
    }
    if (!finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity: identity,
      terminalOutcome, launchRequestId, now, logger, repo, prNumber })) return false;
    updateAmaCloserDispatchRecord(rootDir, dispatchIdentity, live =>
      live?.launchRequestId === launchRequestId && !isPreReceiptIntent(live)
        ? { ...live, outcome: terminalOutcome, terminalOutcome } : null, { cleanupScratchImpl });
    logger?.info?.(JSON.stringify({ event: 'ama_closer.terminal_lease_reconciled',
      repo, prNumber, launchRequestId, terminalOutcome,
      ...(decidingPrState ? { prState: decidingPrState } : {}) }));
    return true;
  } catch {
    throwIfAborted(signal);
    // Unreadable or timed-out evidence preserves the existing ownership answer.
    return false;
  }
}

/**
 * Detect a dispatch record frozen mid-`hq dispatch` by an external SIGTERM.
 *
 * The canonical case is a main-catchup deploy bounce of the watcher landing in
 * the launch window of the closer's `hq dispatch` execFile (the watcher's launchd
 * `kickstart -k` SIGTERMs the whole process group). The record is written
 * `state: 'dispatching'` immediately BEFORE the launch and is only advanced to
 * `dispatched` (on success, with an lrq/dispatchId) or `dispatch-failed` (on a
 * thrown error, with `lastError`) AFTER the call returns or throws. A kill in
 * between leaves it at `dispatching` with no launchRequestId, no dispatchId, and
 * no lastError, plus a `pending` lease that is provably no longer live —
 * distinguishable from a genuine completed attempt and from a healthy watcher
 * still blocked inside the launch.
 *
 * An interruption is NOT a completed attempt: it must not consume the redispatch
 * bound. Otherwise a couple of routine deploy bounces during closer dispatch
 * wedge the PR forever — the closer never launches and the merge-agent fallback
 * is refused (observed 2026-06-14: 10 eligible PRs stuck at retryCount=2,
 * zero autonomous merges for hours).
 */
export function isInterruptedInFlightAmaCloserDispatch(record, lease = null, options = {}) {
  return hasInterruptedInFlightAmaCloserDispatchShape(record)
    && isReclaimablePendingAmaCloserLease(lease, options);
}

function hasInterruptedInFlightAmaCloserDispatchShape(record) {
  return Boolean(
    record
      && isPreReceiptIntent(record)
      && !record.launchRequestId
      && !record.dispatchId
      && !record.lastError,
  );
}

function parseTimeMs(value) {
  const ms = Date.parse(String(value || ''));
  return Number.isFinite(ms) ? ms : null;
}

function sameWorkerProvisionLaunchInFlight(err, workerId, processKillImpl = process.kill) {
  const stderr = String(err?.stderr || '').trim();
  // Accept only the provision-slot diagnostic, never a mixed refusal or receipt.
  if (String(err?.stdout || '').trim()) return false;
  const match = stderr.match(/^\[hq\] error: hq_acquire_lockdir: waited \d+s for '([^'\r\n]*\/worker-provision-slot-locks\/([^/'\r\n]+)\.lock\.d)' \(holder pid=(\d+) ppid=\d+ [^\r\n]* start='[^'\r\n]*' cmd='(?:(?!\r?\n\[hq\])[^])*'\)$/);
  if (!match || match[2] !== workerId || Number(match[3]) <= 0) return false;
  try {
    processKillImpl(Number(match[3]), 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function finalizeAmaCloserLeaseBestEffort({
  rootDir,
  leaseIdentity,
  terminalOutcome,
  now,
  logger,
  repo,
  prNumber,
  launchRequestId,
}) {
  try {
    // Supersession belongs to the original dispatch. Its carried lease must
    // not become a terminal tombstone on the head that superseded that run.
    if (terminalOutcome === 'superseded' && launchRequestId) {
      const carried = readAmaCloserDispatchLease(rootDir, { ...leaseIdentity, launchRequestId });
      if (carried?.lrqId === launchRequestId && carried.headSha !== leaseIdentity.headSha
        && ![AMA_CLOSER_LEASE_STATUS.TERMINAL, AMA_CLOSER_LEASE_STATUS.HANDED_TO_REVIEW].includes(carried.status)) {
        return deleteAmaCloserLeaseIfCurrent(rootDir, carried);
      }
      const exact = readAmaCloserLease(rootDir, leaseIdentity);
      // An absent lease is already retired; a replacement belongs to another
      // launch. Neither prevents finalizing the predecessor's dispatch record.
      if (exact?.lrqId !== launchRequestId) return true;
      if (exact.rekeyedFromHeadSha && exact.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED) {
        return deleteAmaCloserLeaseIfCurrent(rootDir, exact);
      }
    }
    const expectedLease = readAmaCloserLease(rootDir, leaseIdentity);
    if (launchRequestId && expectedLease?.lrqId !== launchRequestId) return false;
    updateAmaCloserLease({
      rootDir,
      ...leaseIdentity,
      expectedLease,
      status: AMA_CLOSER_LEASE_STATUS.TERMINAL,
      terminalOutcome,
      now,
    });
    return true;
  } catch (err) {
    logger?.warn?.(JSON.stringify({
      event: 'ama_closer.lease_terminal_finalize_failed',
      repo,
      prNumber,
      headSha: leaseIdentity?.headSha || null,
      terminalOutcome,
      error: err?.message || String(err),
    }));
    return false;
  }
}

/**
 * @typedef {Object} DispatchResult
 * @property {boolean}  dispatched
 * @property {string=}  reason       — populated when `dispatched=false`.
 * @property {string[]=} reasons     — populated when `reason=not-eligible`.
 * @property {string=}  workerClass  — populated when `dispatched=true`.
 * @property {string=}  dispatchId   — populated when `dispatched=true`.
 * @property {string=}  launchRequestId — populated when `dispatched=true`.
 * @property {string=}  promptPath   — populated when `dispatched=true`.
 * @property {boolean=} skipMergeAgent — populated when AMA owns the
 * merge path for this tick even though no fresh launch occurred.
 */

function readJsonFile(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}


// Every dispatch record for one PR, whatever head each is keyed on. The
// directory listing is shared with listActiveAmaCloserDispatches and re-read
// only when the directory changed (listSettledJsonNames).
function listAmaCloserDispatchRecordsForPr(rootDir, { repo, prNumber } = {}) {
  return readAmaCloserDispatchRecordsForPR(rootDir, { repo, prNumber });
}

// Epoch ms of the most recent moment this dispatch record was touched, or
// null when no field carries a parseable timestamp.
//
// Every candidate is parsed and the LATEST one wins. An `a || b || c` chain
// returns the first *truthy* field instead, which is wrong here: `dispatchedAt`
// and `lastAttemptedAt` are stamped once at launch and never refreshed, while
// `lastObservedAt` is re-stamped on every tick that observes a live worker (see
// the `existing-dispatch-${status}` refresh below). A launch timestamp would
// therefore permanently shadow the freshest evidence, and a genuinely running
// closer would be judged stale the moment its ORIGINAL launch aged past the
// reclaim window -- exactly the premature-reclaim the age escape must not cause.
function mostRecentAmaCloserTouchMs(record) {
  let latestMs = null;
  for (const value of [
    record?.lastObservedAt,
    record?.lastAttemptedAt,
    record?.dispatchedAt,
    record?.createdAt,
  ]) {
    const parsedMs = parseTimeMs(value);
    if (parsedMs === null) continue;
    if (latestMs === null || parsedMs > latestMs) latestMs = parsedMs;
  }
  return latestMs;
}

// Age of the record against `now`, or null when either side is unparseable.
function amaCloserRecordAgeMs(record, { now = null } = {}) {
  const lastTouchedAtMs = mostRecentAmaCloserTouchMs(record);
  const nowMs = parseTimeMs(now || new Date().toISOString());
  if (lastTouchedAtMs === null || nowMs === null) return null;
  return nowMs - lastTouchedAtMs;
}

function isStaleDispatchingAmaCloserRecord(record, { now = null } = {}) {
  // A `dispatching` record with no parseable timestamp at all is stale by
  // definition, so a corrupt launch record cannot hold its PR forever. The
  // `dispatched` branch below deliberately takes the opposite view of that
  // launch-only case, which is why the two do not share one predicate.
  if (mostRecentAmaCloserTouchMs(record) === null) return true;
  const ageMs = amaCloserRecordAgeMs(record, { now });
  return ageMs !== null && ageMs >= amaCloserPendingLeaseReclaimAgeMs(record);
}

function isReclaimableBranchHolderBlockedAmaCloserRecord(record, { now = null } = {}) {
  const state = String(record?.state || '').trim().toLowerCase();
  if (
    state !== 'dispatch-blocked-branch-holder' &&
    state !== 'dispatch-branch-holder-block-exhausted'
  ) {
    return false;
  }
  if (!isProvisionBranchHolderBlocked(record?.lastError || '')) return false;
  const ageMs = amaCloserRecordAgeMs(record, { now });
  // Branch-holder records are tombstones, not proof of a live process. If the
  // timestamp payload is malformed, prefer one cautious re-probe over pinning
  // an eligible PR until an operator edits state by hand.
  if (ageMs === null) return true;
  return ageMs >= amaCloserPendingLeaseReclaimAgeMs(record);
}

// NOOWNER-01: which pre-launch refusal, if any, has spent its fast retries.
// No launch request means no worker ever existed for this attempt.
function prelaunchRefusalKind(record) {
  if (!record || record.launchRequestId || record.dispatchId) return null;
  if (dispatchConfigurationRefusal(record.lastError)) return null;
  if (record.prelaunchRefusalSlowRetry?.kind === 'non-execution') return 'non-execution';
  if (!String(record.lastError || '').trim()) return null;
  const state = String(record.state || '').trim().toLowerCase();
  // A slow attempt may reset the holder counter. Its original window still
  // owns every subsequent pre-launch refusal, even below the fast-retry bound.
  const slow = record.prelaunchRefusalSlowRetry;
  if (parseTimeMs(slow?.startedAt) !== null
    && ['branch-holder', 'dispatch-refused'].includes(slow?.kind)) return slow.kind;
  if (isProvisionBranchHolderBlocked(record.lastError)) {
    return state === 'dispatch-branch-holder-block-exhausted'
      || Number(record.branchHolderBlockCount || 0) >= AMA_CLOSER_BRANCH_HOLDER_BLOCK_BOUND
      ? 'branch-holder'
      : null;
  }
  return ['dispatch-failed', 'dispatch-deferred-transient'].includes(state)
    && Number(record.retryCount || 0) >= AMA_CLOSER_REDISPATCH_BOUND
    ? 'dispatch-refused'
    : null;
}

function isAmaCloserMissingLrqTimedOut(record, options = {}) {
  if (record?.launchRequestId) return false;
  const attemptedAt = parseTimeMs(record?.lastAttemptedAt);
  const now = parseTimeMs(options.now || new Date().toISOString());
  return attemptedAt === null || (now !== null
    && now - attemptedAt >= amaCloserPendingLeaseReclaimAgeMs(record));
}

export function isAmaCloserLaunchInProgress(record, options = {}) {
  // Intent ownership is enforced for its own PR/head before admission. It is
  // never evidence of a fleet launch, even while its writer holds the fence.
  if (isPreReceiptIntent(record)) return false;
  // Terminal ledger evidence releases immediately; a non-terminal or failed
  // ledger read must still respect the existing record and lease age escapes.
  if (options.ledgerActive === false) return false;
  if (record?.state === 'dispatched' && launchRequestMeaning(record.lastObservedStatus).parked) return true;
  if (record?.state === 'dispatched' && options.lease?.lrqId === record.launchRequestId
    && options.lease?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL
    && options.lease.terminalOutcome === 'deferred'
    && launchRequestOwned({ ok: true, row: { status: record.lastObservedStatus } }) === true) return true;
  if ((record?.state !== 'dispatched' && record?.lastError)
    || String(record?.state || '').includes('blocked')
    || String(record?.state || '').includes('failed')
    || isAmaCloserMissingLrqTimedOut(record, options)) return false;
  if (record?.state === 'dispatched') {
    return isActiveAmaCloserDispatchRecord(record, options)
      && (!Object.hasOwn(options, 'lease')
        || options.lease === null
        || (options.lease?.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED
          && !isReclaimableDispatchedAmaCloserLease(options.lease, options)));
  }

  return false;
}

export function isActiveAmaCloserDispatchRecord(record, options = {}) {
  if (!record || typeof record !== 'object') return false;
  if (isPreReceiptIntent(record) && record.dispatchIdempotencyKey) return true;
  const state = String(record.state || '').trim().toLowerCase();
  if (options.lease?.status === 'handed-to-review'
    || AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES.has(normalizeWorkerRunStatus(record.lastObservedStatus))) return false;
  if (isPreReceiptIntent(record)) {
    if (isStaleDispatchingAmaCloserRecord(record, options)) return false;
    // Legacy keyless JSON retains the orphan escape. Keyed ownership above
    // cannot be canceled using age or caller death as absence evidence.
    if (options.lease === null) {
      const ageMs = amaCloserRecordAgeMs(record, options);
      return ageMs !== null && ageMs < loadAwareTimeoutMs(AMA_CLOSER_LEASELESS_LAUNCH_GRACE_MS);
    }
    return true;
  }
  if (state !== 'dispatched') return false;

  // A `dispatched` record whose worker died without ever writing a terminal
  // ledger status keeps a non-terminal `lastObservedStatus` forever. Without an
  // age escape it stays "active" indefinitely, and its repoPrKey wedges the
  // consume loop's blockedRepoPrKeys -- the follow-up daemon then reports
  // `deferredSamePR=N` with `activeAtStart=0` and full capacity, and those PRs
  // never get remediated again.
  //
  // Observed 2026-08-23: agent-os#5703 (status=starting, 7.0h),
  // agent-os#5715 (running, 5.7h) and adversarial-review#893 (unknown, 4.6h)
  // were wedged for hours while 8 slots sat idle, freezing the merge backlog.
  // agent-os#3114/#3116 had been wedged the same way for 1180 hours -- 49 days.
  // The `dispatching` branch above already has exactly this escape; `dispatched`
  // was simply missing it.
  //
  // Staleness is evaluated against the same reclaim age the dispatching branch
  // uses, and against the record's MOST RECENT timestamp, so a live closer is
  // never raced: a worker that is genuinely running has its `lastObservedAt`
  // refreshed on every observing tick, well inside that window, even though its
  // `dispatchedAt`/`lastAttemptedAt` launch stamps keep aging.
  //
  // `amaCloserRecordAgeMs` returns null when the record carries NO parseable
  // timestamp, and that case stays active on purpose: see ama-hammer-retry-cap,
  // where a launch-only record (lastObservedStatus 'unknown', no timestamps)
  // must stay held. The `dispatching` branch takes the opposite view of its own
  // launch-only case, so the two states are checked separately rather than
  // sharing one predicate.
  const ageMs = amaCloserRecordAgeMs(record, options);
  if (ageMs !== null && ageMs >= loadAwareTimeoutMs(AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS, { maxMs: Infinity })) {
    return false;
  }

  const status = normalizeWorkerRunStatus(record.lastObservedStatus);
  if (AMA_CLOSER_ACTIVE_STATUSES.has(status)) return true;
  return !AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES.has(status);
}

export function listActiveAmaCloserDispatches(rootDir, options = {}) {
  const dir = amaCloserDispatchDir(rootDir);
  const log = options?.log || options?.logger || null;
  const activeDispatches = [];
  const leaseNames = listAmaCloserLeaseNames(rootDir);
  for (const name of listSettledJsonNames(dir)) {
    const dispatchPath = join(dir, name);
    try {
      const record = readJsonFile(dispatchPath);
      if (!isActiveAmaCloserDispatchRecord(record, { ...options,
        lease: readAmaCloserDispatchLease(rootDir, record, leaseNames) })) continue;
      const prNumber = Number(record?.prNumber);
      if (!record?.repo || !Number.isInteger(prNumber) || prNumber <= 0) continue;
      activeDispatches.push({
        ...record,
        prNumber,
        dispatchPath,
      });
    } catch (err) {
      log?.warn?.(`[ama-closer] skipped dispatch record ${dispatchPath}: ${err?.message || err}`);
    }
  }
  return activeDispatches;
}

// A pass yields fairly without persisting an ownership verdict for unread records.
const closerScanCursors = new Map();
export { ownershipReadBudgets as closerScanBudgets } from '../ownership-read.mjs';

// Reconcile launch liveness only; terminal launch success is not proof of merge.
// Never release either closer or merge leases here.
export async function reconcileAmaCloserDispatches(rootDir, options = {}) {
  const now = options.now || new Date().toISOString();
  const readStatus = options.readLaunchRequestStatusImpl || readLaunchRequestStatusFromLedgerDefault;
  const counts = { scanned: 0, terminal: 0, missing: 0, unreadable: 0, changed: 0 };
  const active = [];
  let missingEvidenceIncomplete = false;
  let launchSnapshot = null;
  let snapshotAttempted = false;
  const clock = options.nowMs || Date.now;
  const scanStarted = clock();
  const budgets = closerScanBudgets(options);
  const remaining = () => budgets.pass - (clock() - scanStarted);
  const snapshotEvidence = { outcome: 'unused', elapsedMs: 0, count: 0 };
  let individualReads = 0;
  let deferred = 0;
  const missingCandidates = [];
  let probes = 0;
  let missingProbes = 0;
  const holdsPendingCapacity = record => {
    const age = amaCloserRecordAgeMs(record, { now });
    return age !== null && age < amaCloserPendingLeaseReclaimAgeMs(record);
  };
  const applyTerminal = (record, dispatchPath, terminalStatus, probe = {}) => {
    const release = tryAcquireCloserIntentLock(rootDir, record);
    if (!release) return false;
    try {
    const current = readJsonFile(dispatchPath);
    if (current?.launchRequestId !== record.launchRequestId || current?.state !== record.state
      || current?.lastObservedAt !== record.lastObservedAt) return false;
    counts.changed += 1;
    if (options.dryRun) return true;
    const preserve = AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES.has(normalizeWorkerRunStatus(current.lastObservedStatus));
    const terminal = {
      ...current, state: 'launch-terminal',
      lastObservedStatus: preserve ? current.lastObservedStatus : amaCloserStatusFromTerminalLaunchRequestStatus(terminalStatus),
      terminalLaunchStatus: terminalStatus, lastObservedAt: now, reconciledAt: now,
    };
    // The scanned path is authoritative even for legacy filename/identity drift.
    writeFileAtomic(dispatchPath, `${JSON.stringify(terminal, null, 2)}\n`);
    appendCloserOutcome(rootDir, terminal, 'launch-terminal');
    (options.cleanupScratchImpl || cleanupHammerScratchDir)(current, options.log || options.logger,
      { ...options, rootDir });
    logAmaCloserDispatchEvent(options.log || options.logger, 'ama_closer.launch_capacity_reconciled', {
      repo: record.repo, prNumber: record.prNumber, launchRequestId: record.launchRequestId,
      terminalStatus, backend: probe.target?.backend || options.ledgerTarget?.backend || null,
      source: probe.target?.source || options.ledgerTarget?.source || null,
    });
    return true;
    } finally { release(); }
  };
  let records = listSettledJsonNames(amaCloserDispatchDir(rootDir)).flatMap(name => {
    throwIfAborted(options.signal);
    const dispatchPath = join(amaCloserDispatchDir(rootDir), name);
    const record = readJsonFile(dispatchPath);
    const prNumber = Number(record?.prNumber);
    if (!record?.repo || !Number.isInteger(prNumber) || prNumber <= 0
      || !(record.state === 'dispatched' || isPreReceiptIntent(record))) return [];
    let lease = null;
    try { lease = readAmaCloserDispatchLease(rootDir, record); }
    catch { /* Preserve the existing lease-less liveness rules. */ }
    return [{ dispatchPath, record, prNumber, lease }];
  });
  if (!options.capacityOnly) {
    const cursor = closerScanCursors.get(rootDir);
    const offset = records.findIndex(item => item.dispatchPath === cursor);
    if (offset > 0) records = [...records.slice(offset), ...records.slice(0, offset)];
    closerScanCursors.delete(rootDir);
  }
  const launchRequestIds = records.filter(({ record, lease }) => record.state === 'dispatched'
    && (!options.capacityOnly || isAmaCloserLaunchInProgress(record, { ...options, now, lease })))
    .map(({ record }) => record.launchRequestId).filter(Boolean);
  for (const { dispatchPath, record, prNumber, lease } of records) {
    throwIfAborted(options.signal);
    const progressOptions = { ...options, now, lease };
    const inProgress = isAmaCloserLaunchInProgress(record, progressOptions);
    // Historical records do not belong on the synchronous dispatch hot path.
    // The operator CLI can still reconcile them outside that path.
    if (options.capacityOnly && !inProgress) continue;
    if (remaining() <= 0) {
      if (!options.capacityOnly && !deferred) closerScanCursors.set(rootDir, dispatchPath);
      deferred += 1;
      active.push({ ...record, prNumber, dispatchPath, scanDeferred: true,
        holdsCapacity: holdsPendingCapacity(record) });
      continue;
    }
    counts.scanned += 1;
    // Same-head retries may carry a predecessor LRQ. Use attempt-key evidence
    // or, for legacy intents, the ticket/time ledger query.
    if (isPreReceiptIntent(record)) {
      const recovery = await reconcilePreReceiptIntent(rootDir, record, { ...options, now,
        logger: options.logger || options.log,
        ...Object.fromEntries([
          ['readLaunchRequestStatusImpl', options.readLaunchRequestStatusImpl || readLaunchRequestStatusFromLedgerAsync],
          ['readMergedSignalImpl', options.readMergedSignalImpl || readMergedBuildCompletionSignalAsync],
          ['readCloserPullRequestStateImpl', options.readCloserPullRequestStateImpl || readAmaCloserPullRequestStateAsync],
        ].map(([key, read]) => [key, async args => {
          const timeoutMs = Math.min(budgets.launch, remaining());
          if (timeoutMs <= 0) return { ok: false, reason: 'scan-read-timeout' };
          const controller = new AbortController();
          const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
          try {
            return await boundedCloserScanRead(() => read({ ...args, signal, timeoutMs }), timeoutMs, signal);
          } finally { controller.abort(); }
        }])),
        readIntentReceiptImpl: args => boundedCloserScanRead(() =>
          (options.readIntentReceiptImpl || readLaunchRequestByIdempotencyKeyAsync)(
            { ...args, timeoutMs: Math.min(budgets.launch, Math.max(1, remaining())) }),
        Math.min(budgets.launch, Math.max(1, remaining())), options.signal),
        readLegacyIntentLaunchesImpl: args => boundedCloserScanRead(() =>
          (options.readLegacyIntentLaunchesImpl || readLaunchRequestsForTicketSinceAsync)(
            { ...args, timeoutMs: Math.min(budgets.launch, Math.max(1, remaining())) }),
        Math.min(budgets.launch, Math.max(1, remaining())), options.signal),
      });
      if (recovery.changed) counts.changed += 1;
      counts.preReceipt ||= { recovered: 0, noLaunch: 0, retired: 0, unknown: 0, held: 0 };
      counts.preReceipt[recovery.status === 'receipt-recovered' ? 'recovered'
        : recovery.status === 'pr-terminal' ? 'retired'
        : recovery.status === 'no-launch' ? 'noLaunch'
        : recovery.status === 'unknown' ? 'unknown' : 'held'] += 1;
      if (['unknown', 'held'].includes(recovery.status)) {
        active.push({ ...(recovery.record || record), prNumber, dispatchPath,
          holdsCapacity: false });
      } else if (recovery.status === 'receipt-recovered') {
        active.push({ ...recovery.record, prNumber, dispatchPath,
          holdsCapacity: !recovery.record.terminalOutcome });
      }
      continue;
    }
    const observedStatus = normalizeWorkerRunStatus(record.lastObservedStatus);
    // Normal outcome reconciliation already observed terminal authority through
    // HQ/ledger. Preserve that evidence rather than downgrade it to missing.
    const observedTerminal = AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES.has(observedStatus);
    let terminalStatus = observedTerminal ? observedStatus : null;
    if (observedTerminal) counts.terminal += 1;
    let probe;
    if (record.launchRequestId) {
      throwIfAborted(options.signal);
      // The production reader shares a PostgreSQL snapshot of just these
      // launches and retry descendants. SQLite is already in-process.
      if ((options.useLaunchSnapshot ?? !options.readLaunchRequestStatusImpl) && !snapshotAttempted) {
        snapshotAttempted = true;
        const started = clock();
        // Leave at least half the pass for fallback; failure is never reusable evidence.
        const timeoutMs = Math.min(budgets.snapshot, remaining() / 2);
        launchSnapshot = await boundedCloserScanRead(() =>
          (options.readLaunchRequestSnapshotImpl || readLaunchRequestSnapshotFromLedgerAsync)(
            { ...options, timeoutMs, rootDir, launchRequestIds: [...new Set(launchRequestIds)].slice(0, 100) }),
        timeoutMs, options.signal);
        snapshotEvidence.elapsedMs = clock() - started;
        snapshotEvidence.outcome = launchSnapshot?.ok && Array.isArray(launchSnapshot.rows) ? 'ok'
          : launchSnapshot?.reason === 'scan-read-timeout' || launchSnapshot?.timedOut ? 'timeout' : 'error';
        snapshotEvidence.count = launchSnapshot?.rows?.length || 0;
        throwIfAborted(options.signal);
      }
      const usableSnapshot = launchSnapshot?.ok && Array.isArray(launchSnapshot.rows)
        && launchSnapshot.roots?.includes(record.launchRequestId) ? launchSnapshot : null;
      const timeoutMs = Math.min(budgets.launch, Math.max(1, remaining()));
      if (!usableSnapshot) individualReads += 1;
      probe = withLiveLaunchRetry(await boundedCloserScanRead(() => readStatus({
        includeRetryChain: true, launchSnapshot: usableSnapshot, timeoutMs,
        launchRequestId: record.launchRequestId,
        rootDir, hqRoot: options.hqRoot, signal: options.signal,
        ledgerTarget: options.ledgerTarget, ledgerDbPath: options.ledgerDbPath,
        env: options.env || process.env,
      }), timeoutMs, options.signal));
      if (!probe?.ok && snapshotEvidence.outcome === 'timeout'
        && (probe?.reason === 'scan-read-timeout' || probe?.timedOut)) {
        probe = { ...probe, reason: 'scan-snapshot-timeout' };
      }
      if (!observedTerminal) probes += 1;
      throwIfAborted(options.signal);
      if (probe?.ok && probe.row?.ticket_ref && !isAmaHammerLaunchTicket(probe.row.ticket_ref, prNumber)) continue;
      const status = String(probe?.row?.status || '').trim().toLowerCase();
      if (launchRequestParked(probe) || (launchRequestMeaning(record.lastObservedStatus).parked
        && (!probe?.ok || launchRequestOwned(probe) === null || probe.retryChainUnreadable))) {
        active.push({ ...record, prNumber, dispatchPath, holdsCapacity: false });
        continue;
      }
      // A historical terminal observation can only be overridden by a live
      // descendant. Missing/unreadable probes cannot poison other reservations.
      if (probe?.retryChainUnreadable) {
        if (!observedTerminal) {
          counts.unreadable += 1;
          active.push({ ...record, prNumber, dispatchPath, holdsCapacity: holdsPendingCapacity(record) });
        }
        continue;
      }
      if (launchRequestQuotaResumePending(probe)) continue;
      if (observedTerminal) {
        if (!probe?.ok) continue;
      } else if (probe?.ok && status) {
        terminalStatus = isTerminalLaunchRequestStatus(probe.row) ? status : null;
        if (terminalStatus && !observedTerminal) counts.terminal += 1;
      } else if (probe?.reason === 'missing-launch-request-row') {
        counts.missing += 1;
        missingProbes += 1;
        const age = amaCloserRecordAgeMs(record, { now });
        if (age !== null && Number.isFinite(age) && age >= amaCloserPendingLeaseReclaimAgeMs(record)) {
          missingCandidates.push({ record, dispatchPath, prNumber, probe });
          continue;
        }
      } else {
        counts.unreadable += 1;
        missingEvidenceIncomplete = true;
      }
    } else if (!observedTerminal && record.state === 'dispatched' && isAmaCloserMissingLrqTimedOut(record, { now })) {
      terminalStatus = 'not-found';
      counts.missing += 1;
    }
    if (probe?.liveRetryLaunchRequestId) {
      active.push({ ...record, prNumber, dispatchPath, holdsCapacity: true });
      continue;
    }
    progressOptions.ledgerActive = terminalStatus ? false : undefined;
    const launchInProgress = isAmaCloserLaunchInProgress(record, progressOptions);
    if (terminalStatus) {
      applyTerminal(record, dispatchPath, terminalStatus, probe);
      continue;
    }
    if (launchInProgress) active.push({ ...record, prNumber, dispatchPath,
      holdsCapacity: probe?.ok && probe.row
        ? launchHoldsCloserCapacity(probe.row, options.processKillImpl)
        : holdsPendingCapacity(record) });
  }
  // Preserve the existing absence quorum: an incomplete census cannot prove
  // missing-row retirement. This never suppresses another launch's own read.
  const allMissing = probes > 0 && missingProbes === probes;
  for (const candidate of missingCandidates) {
    if (!allMissing && !missingEvidenceIncomplete && deferred === 0) applyTerminal(candidate.record, candidate.dispatchPath, 'not-found', candidate.probe);
    else if (isAmaCloserLaunchInProgress(candidate.record, { ...options, now })) active.push({ ...candidate.record, prNumber: candidate.prNumber, dispatchPath: candidate.dispatchPath, holdsCapacity: holdsPendingCapacity(candidate.record) });
  }
  logAmaCloserDispatchEvent(options.log || options.logger, 'ama_closer.launch_scan', {
    snapshot: snapshotEvidence.outcome, snapshotElapsedMs: snapshotEvidence.elapsedMs,
    snapshotCount: snapshotEvidence.count, individualReads, deferred, elapsedMs: clock() - scanStarted,
  });
  return { ...counts, allMissing, active, deferred, individualReads, snapshot: snapshotEvidence };
}

export async function findActiveAmaCloserLaunches(rootDir, options = {}) {
  return (await reconcileAmaCloserDispatches(rootDir, { ...options, capacityOnly: true })).active;
}

function writeAmaCloserDispatchRecord(rootDir, identity, doc) {
  mkdirSync(amaCloserDispatchDir(rootDir), { recursive: true });
  const filePath = amaCloserDispatchFilePath(rootDir, identity);
  // Preserve the predecessor too: a retry can replace this head's projection.
  const predecessor = readAmaCloserDispatchRecord(rootDir, identity);
  // The new-document append already preserves an unchanged terminal observation.
  if (doc.state !== 'launch-terminal'
    || predecessor?.launchRequestId !== doc.launchRequestId
    || predecessor?.reconciledAt !== doc.reconciledAt
    || predecessor?.terminalLaunchStatus !== doc.terminalLaunchStatus) {
    appendCloserOutcome(rootDir, predecessor, 'launch-terminal');
  }
  writeFileAtomic(filePath, `${JSON.stringify(doc, null, 2)}\n`);
  appendCloserOutcome(rootDir, doc, 'launch-terminal');
  return filePath;
}

function logAmaCloserDispatchEvent(logger, event, fields = {}, options = {}) {
  const level = options?.level === 'warn' ? 'warn' : 'info';
  const sink = logger && typeof logger[level] === 'function'
    ? logger[level].bind(logger)
    : logger && typeof logger.info === 'function'
      ? logger.info.bind(logger)
      : console.log.bind(console);
  sink(JSON.stringify({ event, ...fields }));
}

// Only diagnostic fields are logged. Never spread the probe or its target:
// those contain ledger rows and connection credentials. PostgreSQL diagnostic
// continuation lines can include SQL/row contents, so retain the headline only.
function logRetryChainUnreadable(logger, probe, identity) {
  const failure = probe?.retryChainFailure || probe || {};
  const connection = probe?.target?.dsn;
  const diagnostic = connection ? String(failure.detail || '').replaceAll(connection, '[redacted connection]')
    : String(failure.detail || '');
  const rawDetail = diagnostic.startsWith('unparseable psql stdout:')
    ? 'unparseable psql stdout' : diagnostic.split(/\r?\n/)[0];
  const detail = rawDetail
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted connection]')
    .replace(/\b(?:host|hostaddr|port|dbname|user|password|passfile|service)\s*=\s*(?:'[^']*'|[^\s]+)/gi, '[redacted connection]');
  logAmaCloserDispatchEvent(logger, 'ama_closer.retry_chain_unreadable', {
    ...identity, reason: failure.reason || 'unknown', detail,
    elapsedMs: failure.elapsedMs ?? null,
  }, { level: 'warn' });
}

// How the primary was grounded, in operator-readable words. A SOFT (AFH-02)
// verdict must never be rendered as the hard 429 classification — during a
// flapping outage the probe state is still `unknown`, and "quota-grounded
// (unknown)" would read as a bug. Name the signal that actually fired.
export function describeHarnessGrounding(harness) {
  const hardState = harness?.primaryState || 'unknown';
  if (harness?.groundedBy !== 'soft') return `is quota-grounded (${hardState})`;
  const verdict = harness?.softGrounding || {};
  const parts = [
    verdict.signals == null || verdict.threshold == null
      ? null
      : `${verdict.signals}/${verdict.threshold} signals`,
    verdict.reason || 'sustained exhaustion',
    `hard probe state ${hardState}`,
  ].filter(Boolean);
  return `is AFH soft-grounded (${parts.join('; ')})`;
}

function harnessFallbackAlertStateKey(harness) {
  // The alert is about one provider-degradation condition, not the individual
  // PR that happened to encounter it. Include every field that represents a
  // material escalation (soft -> hard, state change, fallback destination),
  // while deliberately excluding repo/PR so a busy merge queue cannot page once
  // per closer dispatch.
  const parts = [
    harness?.provider,
    harness?.from,
    harness?.to,
    harness?.groundedBy || 'hard',
    harness?.primaryState || 'unknown',
    harness?.softGrounding?.reason || 'none',
  ].map((value) => String(value || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_'));
  return parts.join('--');
}

function readHarnessFallbackAlertAt(statePath) {
  try {
    if (!existsSync(statePath)) return null;
    const alertedAt = Date.parse(String(JSON.parse(readFileSync(statePath, 'utf8'))?.alertedAt || ''));
    return Number.isFinite(alertedAt) ? alertedAt : null;
  } catch {
    // A damaged debounce record must not suppress an operator alert.
    return null;
  }
}

function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

function resolveHarnessFallbackAlertStateDir(rootDir) {
  return join(rootDir || SUBMODULE_ROOT, 'data', HARNESS_FALLBACK_ALERT_STATE_DIRNAME);
}

function resolveCanonicalHarnessFallbackAlertOwnerUid(rootDir) {
  const dir = resolveHarnessFallbackAlertStateDir(rootDir);
  try {
    return statSync(dir).uid;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  try {
    return statSync(join(rootDir || SUBMODULE_ROOT, 'data')).uid;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return statSync(rootDir || SUBMODULE_ROOT).uid;
}

function resolveUsernameForUid(uid, { spawnSyncImpl = spawnSync } = {}) {
  const result = spawnSyncImpl('id', ['-un', String(uid)], { encoding: 'utf8' });
  if (result?.status !== 0) {
    const detail = String(result?.stderr || result?.error?.message || '').trim();
    throw new Error(`failed to resolve canonical AMA harness fallback alert owner uid ${uid}${detail ? `: ${detail}` : ''}`);
  }
  const username = String(result.stdout || '').trim();
  if (!username) throw new Error(`failed to resolve canonical AMA harness fallback alert owner uid ${uid}: empty username`);
  return username;
}

function writeHarnessFallbackAlertStateAsOwner(statePath, record, ownerUid, { spawnSyncImpl = spawnSync } = {}) {
  const ownerUser = resolveUsernameForUid(ownerUid, { spawnSyncImpl });
  const result = spawnSyncImpl(
    'sudo',
    [
      '-A',
      '-H',
      '-u',
      ownerUser,
      resolveNodeBin(),
      '--input-type=module',
      '-e',
      HARNESS_FALLBACK_ALERT_OWNER_WRITE_SCRIPT,
      statePath,
      JSON.stringify(record),
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 },
  );
  if (result?.status !== 0) {
    const detail = String(result?.stderr || result?.error?.message || '').trim();
    throw new Error(`AMA harness fallback alert owner write failed for ${ownerUser}${detail ? `: ${detail}` : ''}`);
  }
  return { delegated: true, ownerUser, path: String(result.stdout || '').trim() || statePath };
}

function writeHarnessFallbackAlertState(rootDir, statePath, record, {
  currentUidImpl = currentUid,
  spawnSyncImpl = spawnSync,
} = {}) {
  // This is the local synchronous helper from src/atomic-write.mjs (node:fs
  // sync primitives), so an I/O failure throws directly to the caller's
  // fail-open try/catch rather than becoming an unhandled rejection.
  const ownerUid = resolveCanonicalHarnessFallbackAlertOwnerUid(rootDir);
  const uid = currentUidImpl();
  if (uid !== null && uid !== ownerUid) {
    return writeHarnessFallbackAlertStateAsOwner(statePath, record, ownerUid, { spawnSyncImpl });
  }
  mkdirSync(dirname(statePath), { recursive: true, mode: HARNESS_FALLBACK_ALERT_STATE_DIR_MODE });
  try {
    chmodSync(dirname(statePath), HARNESS_FALLBACK_ALERT_STATE_DIR_MODE);
  } catch {
    // Shared deployments may refuse chmod; write failure still fails open below.
  }
  writeFileAtomic(statePath, JSON.stringify(record, null, 2) + '\n', {
    mode: HARNESS_FALLBACK_ALERT_STATE_FILE_MODE,
  });
  try {
    chmodSync(statePath, HARNESS_FALLBACK_ALERT_STATE_FILE_MODE);
  } catch {
    // Best effort; the next write uses a directory-level atomic rename.
  }
  return { delegated: false, path: statePath };
}

// Best-effort operator alert that the closer/hammer fell back to another harness
// because its configured provider is quota-grounded. The structured
// `ama_closer.harness_fallback` audit log remains the per-dispatch durable
// record; this human-facing alert is debounced per fleet-wide fallback condition
// so a healthy fallback cannot turn a busy merge queue into a page storm. Fail
// OPEN: a down alert transport or debounce-state write never blocks the merge.
export async function emitHarnessFallbackAlert({
  deliverAlertImpl,
  rootDir,
  repo,
  prNumber,
  harness,
  logger = console,
  env = process.env,
  now = Date.now(),
  debounceMs = HARNESS_FALLBACK_ALERT_DEBOUNCE_MS,
  currentUidImpl = currentUid,
  spawnSyncImpl = spawnSync,
}) {
  const alertStatePath = join(
    resolveHarnessFallbackAlertStateDir(rootDir),
    `${harnessFallbackAlertStateKey(harness)}.json`,
  );
  const priorAlertAt = readHarnessFallbackAlertAt(alertStatePath);
  if (priorAlertAt && (now - priorAlertAt) < debounceMs) {
    logger?.info?.(JSON.stringify({
      event: 'ama_closer.harness_fallback_alert_suppressed',
      repo,
      prNumber: prNumber == null ? null : Number(prNumber),
      provider: harness?.provider || null,
      from: harness?.from || null,
      to: harness?.to || null,
      reason: 'debounced-same-fallback-condition',
      priorAlertAt: new Date(priorAlertAt).toISOString(),
      debounceMs,
    }));
    return { delivered: false, reason: 'alert-debounced' };
  }
  let deliver = deliverAlertImpl;
  if (deliver === null || deliver === undefined) {
    try {
      ({ deliverAlert: deliver } = await import('../alert-delivery.mjs'));
    } catch (err) {
      logger?.warn?.(JSON.stringify({
        event: 'ama_closer.harness_fallback_alert_skipped',
        repo,
        prNumber: prNumber == null ? null : Number(prNumber),
        reason: 'alert-transport-unavailable',
        error: String(err?.message || err),
      }));
      return { delivered: false, reason: 'alert-transport-unavailable' };
    }
  }
  const text =
    `⚠️ AMA closer harness fallback: ${repo}#${prNumber} — provider ${harness.provider} `
    + `${describeHarnessGrounding(harness)}; dispatching the closer on `
    + `${harness.to} instead of ${harness.from}. Auto-reverts when ${harness.provider} recovers.`;
  try {
    await deliver(text, {
      event: 'ama_closer.harness_fallback',
      payload: {
        repo,
        prNumber: prNumber == null ? null : Number(prNumber),
        provider: harness.provider,
        from: harness.from,
        to: harness.to,
        primaryState: harness.primaryState,
        groundedBy: harness.groundedBy || 'hard',
        softGrounding: harness.softGrounding || null,
        fallbackProvider: harness.fallbackProvider || null,
      },
      env,
    });
    try {
      writeHarnessFallbackAlertState(
        rootDir,
        alertStatePath,
        {
          schemaVersion: 1,
          alertedAt: new Date(now).toISOString(),
          provider: harness?.provider || null,
          from: harness?.from || null,
          to: harness?.to || null,
          groundedBy: harness?.groundedBy || 'hard',
          primaryState: harness?.primaryState || null,
          softGroundingReason: harness?.softGrounding?.reason || null,
        },
        { currentUidImpl, spawnSyncImpl },
      );
    } catch (err) {
      logger?.warn?.(JSON.stringify({
        event: 'ama_closer.harness_fallback_alert_debounce_write_failed',
        repo,
        prNumber: prNumber == null ? null : Number(prNumber),
        error: String(err?.message || err),
      }));
    }
    return { delivered: true };
  } catch (err) {
    logger?.warn?.(JSON.stringify({
      event: 'ama_closer.harness_fallback_alert_failed',
      repo,
      prNumber: prNumber == null ? null : Number(prNumber),
      reason: 'alert-delivery-failed',
      error: String(err?.message || err),
    }));
    return { delivered: false, reason: 'alert-delivery-failed', error: String(err?.message || err) };
  }
}

function resolveMergeClassDispatchRoute({
  orchestrationMode = null,
  logger = console,
  repo = null,
  prNumber = null,
  workerClass = null,
  completionShape = null,
} = {}) {
  const normalized = orchestrationMode == null
    ? 'native'
    : String(orchestrationMode).trim().toLowerCase();
  if (!MERGE_CLASS_ORCHESTRATION_MODES.has(normalized)) {
    throw new Error(
      `[ama-closer] unsupported orchestration_mode=${JSON.stringify(orchestrationMode)} `
      + '(expected native or agentos for merge-class dispatch invariance)',
    );
  }
  const route = 'hq-dispatch';
  logAmaCloserDispatchEvent(logger, 'ama_closer.orchestration_mode_noop', {
    orchestrationMode: normalized,
    route,
    repo,
    prNumber: prNumber == null ? null : Number(prNumber),
    workerClass,
    completionShape,
  });
  return route;
}

export function updateAmaCloserDispatchRecord(rootDir, identity, mutate, { cleanupScratchImpl = cleanupHammerScratchDir, intentLock = null } = {}) {
  return withCloserIntentWriteLock(rootDir, identity, intentLock, () => {
  const existing = readAmaCloserDispatchRecord(rootDir, identity);
  const next = mutate(existing ? { ...existing } : null);
  if (!next) return existing;
  writeAmaCloserDispatchRecord(rootDir, identity, next);
  // HQ cancellation also settles runs through this writer, without teardown.
  // Launch intents can carry a predecessor's status until dispatch returns,
  // but an explicit dispatch-failed state proves this launch did not start.
  // Otherwise retry cleanup on repeated observations too: an earlier removal
  // may have failed, or this may be a pre-cleanup terminal record after restart.
  if (!isPreReceiptIntent(next)
    && (!isPreReceiptIntent(existing) || ['dispatch-failed', 'dispatch-configuration-refused', 'operator-escalated'].includes(next.state))
    && isTerminalHammerScratchRecord(next)) {
    let held = true;
    try { held = hammerScratchLeaseHeld(rootDir, next); } catch { /* Unreadable custody retains scratch. */ }
    if (!held) cleanupScratchImpl(next, undefined, { rootDir });
  }
  return next;
  });
}

// Kept as a compatibility seam for background wake callers. A later refusal
// cannot establish whether an earlier interrupted submission reached HQ.
// reconcilePreReceiptIntent owns the fenced settlement now.
export function settleRefusedHammerWake() { return null; }

function buildBootstrapEligibilityReasons({ reviewState, prMetadata, verdict, dispatchContext }) {
  const reasons = [];
  if (verdict?.eligible) reasons.push('latest_review_settled_success');
  if (dispatchContext?.reviewedBy) reasons.push('reviewer_family_recorded');
  if (reviewState?.riskClass) reasons.push(`risk_class_${reviewState.riskClass}_permitted`);
  if (reviewState?.headSha && prMetadata?.headSha && reviewState.headSha === prMetadata.headSha) {
    reasons.push('head_sha_matches_review');
  }
  if (verdict?.trace?.ciGreen?.green) reasons.push('ci_all_green');
  if (Array.isArray(verdict?.trace?.blockLabels) && verdict.trace.blockLabels.length === 0) {
    reasons.push('no_blocking_labels');
  }
  const branchProtection = verdict?.trace?.branchProtection;
  if (branchProtection?.ok && branchProtection?.required === true) {
    reasons.push('configured_gate_context_required');
  } else if (branchProtection?.ok && branchProtection?.required === false) {
    reasons.push('branch_protection_requirement_waived');
  }
  return reasons;
}

function summarizeEligibilityReason(reasons) {
  const summary = Array.isArray(reasons)
    ? reasons.map(reason => String(reason || '').trim()).filter(Boolean).join(', ')
    : '';
  return summary || 'eligibility predicate satisfied';
}

function isExecTimeout(err) {
  return err?.code === 'ETIMEDOUT'
    || err?.killed === true
    || String(err?.message || '').toLowerCase().includes('timed out');
}

function errDetailText(errOrText) {
  if (typeof errOrText === 'string') return errOrText.toLowerCase();
  return [
    ['code', errOrText?.code],
    ['status', errOrText?.status],
    ['statusCode', errOrText?.statusCode],
    ['message', errOrText?.message],
    ['stderr', errOrText?.stderr],
    ['stdout', errOrText?.stdout],
  ]
    .filter(([, value]) => value != null && value !== '')
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join('\n')
    .toLowerCase();
}

function formatHqDispatchError(errOrText) {
  if (typeof errOrText === 'string') return errOrText;
  const parts = [
    ['code', errOrText?.code],
    ['signal', errOrText?.signal],
    ['killed', errOrText?.killed],
    ['message', errOrText?.message],
    ['stdout', errOrText?.stdout],
    ['stderr', errOrText?.stderr],
  ]
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${String(value)}`);
  return parts.join('\n') || String(errOrText || 'unknown hq dispatch error');
}

function resolveAmaDispatchTimeoutMs(cfg, options = {}) {
  const configured = Number(cfg?.dispatchTimeoutMs);
  return progressingOperationTimeoutMs(Number.isFinite(configured) && configured > 0 ? configured : 600_000, options);
}

const PROVISION_SELF_TIMEOUT_CUSHION_SECONDS = 90;
const PROVISION_SUBPROCESS_TIMEOUT_CUSHION_SECONDS = 45;

function capExistingTimeoutSeconds(env, key, capSeconds) {
  const current = Number(env?.[key]);
  return Number.isFinite(current) && current > 0
    ? Math.min(Math.floor(current), capSeconds)
    : capSeconds;
}

function withProvisionTimeoutCappedAtDispatch(env, dispatchTimeoutMs) {
  const baseEnv = env || process.env;
  const normalizedDispatchTimeoutMs = timerDelayMs(dispatchTimeoutMs);
  const dispatchTimeoutSeconds = Math.max(1, Math.floor(normalizedDispatchTimeoutMs / 1000));
  const provisionTimeoutCapSeconds = Math.max(
    1,
    dispatchTimeoutSeconds - PROVISION_SELF_TIMEOUT_CUSHION_SECONDS,
  );
  const provisionSubprocessTimeoutCapSeconds = Math.max(
    provisionTimeoutCapSeconds,
    dispatchTimeoutSeconds - PROVISION_SUBPROCESS_TIMEOUT_CUSHION_SECONDS,
  );
  return {
    ...baseEnv,
    // The shell provision watchdog must fire before the outer `hq dispatch`
    // timeout so it can emit forensics and clean partial worktree state.
    HQ_WORKER_PROVISION_TIMEOUT_SECONDS: String(capExistingTimeoutSeconds(
      baseEnv,
      'HQ_WORKER_PROVISION_TIMEOUT_SECONDS',
      provisionTimeoutCapSeconds,
    )),
    // The Python provision wrapper is the process-tree reap backstop. Keep it
    // below the outer Node execFile timeout too; otherwise the watcher kills only
    // the Python parent and leaves hq-worker-provision.sh orphaned under launchd.
    HQ_PROVISION_SUBPROCESS_TIMEOUT_SECONDS: String(capExistingTimeoutSeconds(
      baseEnv,
      'HQ_PROVISION_SUBPROCESS_TIMEOUT_SECONDS',
      provisionSubprocessTimeoutCapSeconds,
    )),
  };
}

// GitHub throttles require transport evidence; broker outage retries remain bounded.
export function isGithubRateLimitOrBrokerThrottle(errOrText) {
  if (isGitHubRateLimitError(errOrText)) return true;
  const detail = errDetailText(errOrText);
  if (!detail) return false;
  // OAuth-broker unavailability while it fetches/refreshes the bot token.
  return detail.includes('http 503')
    || detail.includes('broker fetch')
    || detail.includes('broker unavailable')
    || detail.includes('service unavailable');
}

// DRAINDEFER-01: exit 6 is shared with other refusals; only the anchored
// drain-in-effect diagnostic proves a deploy drain. Accept formatted records
// as well as exec errors so old transient records recover on the first pass.
export function parseHqDispatchDrainRefusal(err) {
  const detail = typeof err === 'string' ? err : [err?.message, err?.stderr, err?.stdout].filter(Boolean).join('\n');
  const code = typeof err === 'string' ? detail.match(/^code:\s*(\d+)\s*$/m)?.[1] : err?.code;
  if (Number(code) !== 6) return null;
  const line = detail.split(/\r?\n/).find(line =>
    /^\s*(?:(?:message|stderr|stdout):\s*)?(?:\[hq\]\s+)?dispatch refused:\s+drain\s+in\s+effect\b/i.test(line));
  if (!line) return null;
  const epoch = line.match(/\bepoch\s*=\s*([^\s,)]+)/i)?.[1];
  return { epoch: epoch === undefined ? null : epoch };
}

export function isDrainDeferredAmaCloserRecord(record) {
  return Boolean(record && !record.launchRequestId && !record.dispatchId
    && (record.state === 'deferred-by-drain'
      || (record.state === 'dispatch-deferred-transient' && parseHqDispatchDrainRefusal(record.lastError))));
}

export const AMA_DRAIN_HINT_TTL_MS = 300_000;

export function isFreshDrainDeferredAmaCloserRecord(record, now = new Date().toISOString()) {
  const age = Date.parse(now) - Date.parse(record?.updatedAt ?? record?.lastAttemptedAt ?? '');
  return isDrainDeferredAmaCloserRecord(record) && Number.isFinite(age)
    && age >= 0 && age < AMA_DRAIN_HINT_TTL_MS;
}

export function retireAmaCloserDrainHint(rootDir, identity, { logger = console } = {}) {
  try {
    if (!identity.headSha || !isDrainDeferredAmaCloserRecord(readAmaCloserDispatchRecord(rootDir, identity))) return;
    updateAmaCloserDispatchRecord(rootDir, identity, current =>
      isDrainDeferredAmaCloserRecord(current)
        ? { ...current, state: 'no-dispatch', reason: 'drain-wait-ended', lastError: null }
        : null);
  } catch (error) {
    logger?.warn?.(`[watcher] closer drain hint cleanup failed: ${error.message}`);
  }
}

const drainStatusWarnings = new Set();

async function readDispatchDrainStatus({ hqPath, hqRoot, ledgerDbPath, execFileImpl, signal, env }) {
  const args = ['dispatch', 'drain-status', '--no-reap', '--root', hqRoot];
  if (ledgerDbPath) args.push('--db-path', ledgerDbPath);
  const { stdout } = await execFileImpl(hqPath, args, { encoding: 'utf8', timeout: loadAwareTimeoutMs(10_000), signal, env, cwd: AGENT_OS_ROOT });
  return JSON.parse(stdout);
}

export function isTransientHqDispatchError(err) {
  if (parseHqDispatchDrainRefusal(err)) return true;
  if (dispatchConfigurationRefusal(err)) return false;
  if (isExecTimeout(err)) return true;
  // A throttle / broker outage is transient, never terminal — classify it
  // first so the retry loop and retry-budget guard both treat it as retryable.
  if (isGithubRateLimitOrBrokerThrottle(err)) return true;
  const detail = errDetailText(err);
  return /\b(etimedout|econnreset|econnrefused|ehostunreach|eagain|epipe|eio)\b/.test(detail)
    || detail.includes('tls handshake')
    || detail.includes('timeout')
    || detail.includes('database is locked')
    || detail.includes('sqlite_busy')
    || detail.includes('resource temporarily unavailable')
    || detail.includes('temporary failure')
    || detail.includes('temporarily unavailable')
    || detail.includes('unable to access');
}

function isProvisionBranchHolderBlocked(errOrText) {
  const detail = typeof errOrText === 'string'
    ? errOrText
    : [
      errOrText?.code,
      errOrText?.message,
      errOrText?.stderr,
      errOrText?.stdout,
    ].filter(Boolean).join('\n');
  const normalized = detail
    .split(/\r?\n/)
    .map(line => line.toLowerCase())
    .filter(line => {
      if (line.includes('targeted worktree fallback could not find admin entry')) return false;
      if (line.includes('force-reclaimed stale own merge worktree')) return false;
      return !(line.includes('provision cleanup')
        && (
          line.includes('releasing worktree mutation lock')
          || line.includes('was incomplete; continuing')
        ));
    })
    .join('\n');
  if (!normalized) return false;
  if (/\b(branch[-_]holder[-_](blocked|collision|worktree)|worktree[-_]branch[-_]holder[-_]blocked)\b/.test(normalized)) {
    return true;
  }
  // NOOWNER-01: the HAM-ADOPT-01 hammer-close refusal names the holder without
  // git's "already used by worktree" wording. It was classified as an ordinary
  // `dispatch-failed`, spent the redispatch budget, and parked agent-os PRs
  // 8005, 7997, 8017 and 8025 at `dispatch-retry-exhausted` on 2026-10-10.
  if (/\bhammer close (?:branch-holder resolution refused|could not provision a private branch)\b/.test(normalized)) {
    return true;
  }
  const hasWorktreeCollision = (
    normalized.includes('already used by worktree') ||
    normalized.includes('already checked out in worktree') ||
    (normalized.includes('worktree') && normalized.includes('already') && normalized.includes('branch'))
  );
  const hasBranchHolderContext = (
    normalized.includes('branch holder') ||
    normalized.includes('branch-holder') ||
    normalized.includes('holder worktree') ||
    normalized.includes('another worker worktree') ||
    normalized.includes('git worktree holder') ||
    normalized.includes('worker provision failed') ||
    normalized.includes('refusing grace-waived git worktree holder drop') ||
    normalized.includes('holder has unrecovered local state') ||
    normalized.includes('could not be safely inspected') ||
    normalized.includes('auto-tear-down')
  );
  return hasWorktreeCollision && hasBranchHolderContext;
}

// Worktrees to inspect when a hammer provision hits a branch-holder collision.
//
// The provision needs to check out the PR head branch, but git refuses because
// that branch is already checked out in another worktree. There are two holder
// classes:
//
//   1. A prior `hammer-ama-pr-<PR>` worktree from an earlier close attempt
//      (self-cleanup). Matched by name.
//   2. The ORIGINAL coding worker's worktree (e.g. `.../workers/codex-mcmo-01/
//      agent-os`, `.../workers/claude-code-tct-04/agent-os`) that opened the PR
//      and was never torn down. This is the COMMON case and is NOT named
//      `hammer-ama-pr-*`, so the historical name-only matcher missed it.
//      Git names this holder verbatim in the provision error; we parse only
//      canonical `<hqRoot>/workers/*/agent-os` paths so an unrelated path echoed
//      elsewhere in the error text is never torn down.
//
// Self-owned hammer holders are reclaimed immediately. Coding holders are only
// force-torn-down after the session ledger proves their worker run is terminal;
// live/non-terminal holders fall through to the existing bounded backoff.

function selfOwnedHammerCloserWorktreePath(prNumber, hqRoot, workerIdOverride = null) {
  const workerId = isSamePrHammerCloserWorkerId(workerIdOverride, prNumber)
    ? String(workerIdOverride).trim()
    : hammerCloserWorkerId(prNumber);
  const root = String(hqRoot || '').trim();
  if (!workerId || !root) return null;
  return join(root, 'workers', workerId, 'agent-os');
}

async function holderOwningRepo({ worktreePath, hqRoot, repo }) {
  const repoName = String(repo || basename(worktreePath)).split('/').at(-1);
  if (!repoName || basename(worktreePath) !== repoName) {
    throw new Error('holder repo does not match PR repo');
  }
  return join(hqRoot, 'worker-base', repoName);
}

function holderCommand({ worktreePath, execFileImpl, ownerUid = statSync(worktreePath).uid,
  callerUid = currentUid(), usernameForUid = resolveUsernameForUid }) {
  const ownerUser = callerUid === ownerUid ? null : usernameForUid(ownerUid);
  return {
    ownerUser,
    run: (cmd, args, options) => ownerUser
      ? execFileImpl('sudo', ['-A', '-H', '-u', ownerUser, cmd, ...args], options)
      : meteredExecFile(execFileImpl, cmd, args, options),
  };
}

function isCorruptHolderGitError(error) {
  const detail = String(error?.stderr || error?.message || error || '');
  return /not a git repository|not a valid gitfile|invalid gitfile format|unable to read git file/i.test(detail);
}

async function inspectHolderForTakeover({ worktreePath, execFileImpl, env, holderRun }) {
  const run = async (cmd, args) => execFileImpl(cmd, args, {
    env, maxBuffer: 4 * 1024 * 1024, timeout: loadAwareTimeoutMs(15_000),
  });
  // lsof exits 1 when there are no matching cwd descriptors. Any other
  // failure is ambiguous and must keep the holder intact.
  try {
    const lsof = await (holderRun || run)('lsof', ['-nP', '-t', '-d', 'cwd', '+D', worktreePath], {
      env, maxBuffer: 4 * 1024 * 1024, timeout: loadAwareTimeoutMs(15_000),
    });
    if (String(lsof.stdout || '').trim()) return { safe: false, reason: 'live-process-in-holder-cwd' };
  } catch (error) {
    if (error?.code !== 1 || /permission denied/i.test(String(error?.stderr || ''))) {
      return { safe: false, reason: 'cwd-process-check-failed' };
    }
  }
  const git = async (...args) => (holderRun || run)('git', ['-C', worktreePath, ...args], {
    env, maxBuffer: 4 * 1024 * 1024, timeout: loadAwareTimeoutMs(15_000),
  });
  let branch;
  let status;
  let cherry;
  try {
    branch = String((await git('symbolic-ref', '--quiet', '--short', 'HEAD')).stdout || '').trim();
    if (branch && /^[\w./-]+$/.test(branch) && !branch.startsWith('-')) {
      status = String((await git('status', '--porcelain', '--untracked-files=all')).stdout || '');
      cherry = String((await git('cherry', `origin/${branch}`, 'HEAD')).stdout || '');
    }
  } catch (error) {
    if (isCorruptHolderGitError(error)) return { safe: true, corrupt: true, clean: true,
      patchEquivalent: true, reason: 'corrupt-holder-git-metadata' };
    throw error;
  }
  if (!branch || !/^[\w./-]+$/.test(branch) || branch.startsWith('-')) {
    return { safe: false, reason: 'unresolved-holder-branch' };
  }
  const localOnly = cherry.split('\n').filter(Boolean);
  return {
    safe: true,
    branch,
    clean: !status.trim(),
    patchEquivalent: localOnly.every(line => line.startsWith('- ')),
    localOnly,
  };
}

async function salvageHolder({ worktreePath, hqRoot, workerId, execFileImpl, env, holderRun, ownerUser }) {
  const rescueDir = join(hqRoot, 'rescues', 'holder-adopt', `${workerId}-${Date.now()}`);
  mkdirSync(rescueDir, { recursive: true });
  const options = { env, maxBuffer: 4 * 1024 * 1024, timeout: loadAwareTimeoutMs(60_000) };
  // Bundle preserves committed history; archive preserves the complete working
  // tree, including untracked files and staged changes, before force removal.
  if (ownerUser) await execFileImpl('sudo', ['-A', 'chown', ownerUser, rescueDir], options);
  try {
    await (holderRun || execFileImpl)('git', ['-C', worktreePath, 'bundle', 'create',
      join(rescueDir, 'commits.bundle'), 'HEAD'], options);
    await (holderRun || execFileImpl)('tar', ['-czf', join(rescueDir, 'worktree.tar.gz'),
      '--exclude=.git', '-C', worktreePath, '.'], options);
  } finally {
    if (ownerUser) await execFileImpl('sudo', ['-A', 'chown', '-R', currentUserName(), rescueDir], options);
  }
  return rescueDir;
}

function auditHolderDecision({ hqRoot, logger, record }) {
  const entry = { event: 'ama_closer.branch_holder_takeover_decision',
    at: new Date().toISOString(), ...record };
  logger?.warn?.(JSON.stringify(entry));
  if (hqRoot) {
    const auditDir = join(hqRoot, 'rescues');
    mkdirSync(auditDir, { recursive: true });
    appendFileSync(join(auditDir, 'holder-adopt-audit.jsonl'), `${JSON.stringify(entry)}\n`);
  }
}

// Resolve the self-owned closer's launch before consulting legacy worker
// projections. Live launches and retries retain custody regardless of PID
// observations. Unavailable identity remains a hold; terminal evidence permits
// a host teardown request whose process/slot safety checks still apply.
async function resolveSelfOwnedHammerCloserRunLiveness({
  prNumber,
  hqRoot,
  launchRequestId: recordedLaunchRequestId = null,
  workerId: workerIdOverride = null,
  env = process.env,
  readLaunchRequestStatusImpl = readLaunchRequestStatusFromLedgerAsync,
  launchReadOptions = {},
  readLatestWorkerRunStatusImpl = readLatestWorkerRunStatusFromLedgerAsync,
  readWorkerDispatchFilesImpl = readWorkerDispatchFiles,
  readWorkerObservationImpl = readWorkerObservation,
  processKillImpl = process.kill,
} = {}) {
  const workerId = isSamePrHammerCloserWorkerId(workerIdOverride, prNumber)
    ? String(workerIdOverride).trim()
    : hammerCloserWorkerId(prNumber);
  const root = String(hqRoot || '').trim();
  if (!workerId || !root) return { live: false, reason: 'invalid-worker-id-or-root' };
  if (recordedLaunchRequestId && recordedLaunchRequestId !== 'unknown') {
    // Our durable receipt survives missing worker registration and stale slot
    // projections. Never downgrade an unreadable launch to worker/PID evidence.
    const launchRequestId = recordedLaunchRequestId;
    const rawProbe = await Promise.resolve().then(() => readLaunchRequestStatusImpl({
      ...launchReadOptions, launchRequestId, env, hqRoot: root, includeRetryChain: true,
    })).catch(() => ({ ok: false }));
    // Custody accepts the legacy cancellation spelling without widening the
    // separate per-PR retry-admission vocabulary. Keep explicit wire booleans.
    const canonicalRow = row => typeof row?.status === 'string'
      && row.status.trim().toLowerCase() === 'cancelled' ? { ...row, status: 'canceled' } : row;
    // Re-evaluate retry selection after canonicalizing every row.
    const probe = { ...rawProbe, row: canonicalRow(rawProbe?.row), liveRetryLaunchRequestId: null,
      ...(Array.isArray(rawProbe?.retryChain) ? { retryChain: rawProbe.retryChain.map(canonicalRow) } : {}) };
    const inFlight = launchRequestInFlight(probe);
    const workerStatus = probe?.ok ? withLiveLaunchRetry(probe).row?.status : null;
    const live = launchRequestParked(probe) || inFlight === true;
    return { live: live ? true : inFlight === false ? false : null,
      unknown: !live && inFlight === null, launchRequestId, workerStatus,
      reason: live ? 'recorded-launch-live' : inFlight === false
        ? 'recorded-launch-terminal' : 'recorded-launch-unavailable' };
  }
  let files;
  try { files = await readWorkerDispatchFilesImpl(workerId, {env, hqRoot: root}); }
  catch { files = null; }
  if (files?.workerRunCount > 1) return {live: null, unknown: true, reason: 'multiple-worker-runs'};
  let launchRequestId = files?.ok ? files.metadata?.launchRequestId : null;
  const slotFallback = !launchRequestId;
  if (slotFallback) {
    const reason = files?.ok ? 'missing-launch-request-id' : 'dispatch-files-unavailable';
    let slots;
    try {
      // This public inventory reads the slot manifest independently of worker
      // registration. Never read host sidecars directly or infer no launch.
      slots = await readWorkerObservationImpl({observation: 'workspaces', worker_id: workerId}, {env, hqRoot: root});
    } catch { /* Unreadable inventory cannot release custody. */ }
    if (!slots?.ok || !slots.rows?.length) return {live: null, unknown: true, reason};
    if (slots.rows.length !== 1) return {live: null, unknown: true, reason: 'ambiguous-slot-launch-identity'};
    const slot = slots.rows[0];
    launchRequestId = typeof slot.launch_request_id === 'string' ? slot.launch_request_id.trim() : null;
    if (!launchRequestId) return {live: null, unknown: true, reason};
    if (slot.worker_id !== workerId || slot.directory_name !== 'agent-os'
      || slot.manifest_state !== 'available' || slot.present !== true
      || typeof launchRequestId !== 'string' || !launchRequestId.trim()) {
      return {live: null, unknown: true, reason: 'slot-launch-identity-unavailable', launchRequestId};
    }
  }
  let result;
  try {
    result = await readLatestWorkerRunStatusImpl({ launchRequestId, env, hqRoot: root });
  } catch (err) {
    return { live: null, unknown: true, reason: 'worker-run-lookup-threw', launchRequestId, detail: err?.message || String(err) };
  }
  if (!result?.ok || !result.row) {
    return { live: null, unknown: true, reason: result?.reason || 'worker-run-lookup-failed', launchRequestId };
  }
  const workerStatus = normalizeWorkerRunStatus(result.row.status);
  if (slotFallback) {
    // A latest-row projection alone is not an inventory. Require exactly one
    // run for this launch; never turn an active run's dead PID into authority.
    if (!Array.isArray(result.rows) || result.rows.length !== 1) {
      return {live: null, unknown: true, reason: 'ambiguous-slot-worker-runs', launchRequestId, workerStatus};
    }
    const run = result.rows[0];
    if (!run.run_id || run.run_id !== result.row.run_id || run.launch_request_id !== launchRequestId
      || result.row.launch_request_id !== launchRequestId || normalizeWorkerRunStatus(run.status) !== workerStatus
      || (run.worker_id != null && run.worker_id !== workerId)) {
      return {live: null, unknown: true, reason: 'slot-worker-run-identity-mismatch', launchRequestId, workerStatus};
    }
    const terminal = isTerminalBranchHolderWorkerRunStatus(workerStatus);
    return {live: terminal ? false : null, unknown: !terminal, launchRequestId, workerStatus,
      reason: terminal ? 'slot-terminal-worker-run' : 'slot-worker-run-not-terminal'};
  }
  const active = AMA_CLOSER_ACTIVE_STATUSES.has(workerStatus);
  const pid = result.row.pid ?? result.row.worker_process_pid ?? null;
  const pidAlive = isPidAlive(pid, processKillImpl);
  if ((!active && !isTerminalBranchHolderWorkerRunStatus(workerStatus)) || (active && pidAlive === null)) {
    return {live: null, unknown: true, reason: 'worker-liveness-unavailable', workerStatus, launchRequestId, pid, pidAlive};
  }
  // A confirmed-dead PID can identify a phantom. Missing process evidence
  // remains unknown while producer publication is incomplete.
  const live = Boolean(active) && pidAlive === true;
  return { live, workerStatus, launchRequestId, pid, pidAlive };
}

// Only settled, exact-head absence evidence can bridge missing workspace launch
// metadata. An empty query on an unresolved intent is not a no-launch proof.
function provenNoLaunchCloserRecord(record, { repo, prNumber, headSha, workerId }) {
  const proof = record?.preReceiptReconciliation;
  const query = proof?.query;
  return record?.state === 'no-dispatch' && record.repo === repo
    && Number(record.prNumber) === Number(prNumber) && record.headSha === headSha
    && (!record.workerId || record.workerId === workerId)
    && !record.launchRequestId && !record.dispatchId
    && proof?.status === 'no-launch' && query?.ok === true && query.rowCount === 0
    && query.kind === 'launch-request-by-idempotency-key'
    && Boolean(record.dispatchIdempotencyKey)
    && query.idempotencyKey === record.dispatchIdempotencyKey;
}

async function reclaimSelfOwnedHammerCloserWorktreeBeforeProvision({
  repo,
  prNumber,
  headSha,
  noLaunchRecord = null,
  launchRequestId = null,
  readLaunchRequestStatusImpl = readLaunchRequestStatusFromLedgerAsync,
  launchReadOptions = {},
  recordOrphanRefusalImpl = () => {},
  workerClass,
  workerId: workerIdOverride = null,
  hqPath,
  hqRoot,
  execFileImpl,
  logger = console,
  existsSyncImpl = existsSync,
  statSyncImpl = statSync,
  nowMs = Date.now,
  sleepImpl = sleep,
  env = process.env,
  readLatestWorkerRunStatusImpl = readLatestWorkerRunStatusFromLedgerAsync,
  readWorkerDispatchFilesImpl = readWorkerDispatchFiles,
  readWorkerObservationImpl = readWorkerObservation,
  processKillImpl = process.kill,
  liveness: knownLiveness = null,
}) {
  if (!isHammerWorkerClass(workerClass)) {
    return { attempted: false, reason: 'not-hammer-worker-class' };
  }
  const workerId = isSamePrHammerCloserWorkerId(workerIdOverride, prNumber)
    ? String(workerIdOverride).trim()
    : hammerCloserWorkerId(prNumber);
  const root = String(hqRoot || '').trim();
  if (!workerId) {
    return { attempted: false, reason: 'invalid-worker-id' };
  }
  if (!root) {
    return { attempted: false, reason: 'invalid-hq-root', workerId };
  }
  const worktreePath = selfOwnedHammerCloserWorktreePath(prNumber, root, workerId);
  if (!existsSyncImpl(worktreePath)) {
    return { attempted: false, workerId, worktreePath, reason: 'worktree-absent' };
  }

  let worktreeAgeMs = null;
  try {
    const mtimeMs = Number(statSyncImpl(worktreePath)?.mtimeMs);
    const observedNowMs = Number(nowMs());
    if (Number.isFinite(mtimeMs) && Number.isFinite(observedNowMs)) {
      worktreeAgeMs = Math.max(0, Math.round(observedNowMs - mtimeMs));
    }
  } catch {
    worktreeAgeMs = null;
  }

  // Never force-reclaim a worktree whose closer is still genuinely running: that
  // SIGKILL mid-planning is the churn this whole fix targets. Defer to the live
  // closer and let the caller skip re-dispatch; the next poll reclaims it only
  // once it has actually terminated (or gone phantom).
  const liveness = knownLiveness || await resolveSelfOwnedHammerCloserRunLiveness({
    prNumber,
    hqRoot: root,
    workerId,
    launchRequestId,
    readLaunchRequestStatusImpl,
    launchReadOptions,
    env,
    readLatestWorkerRunStatusImpl,
    readWorkerDispatchFilesImpl,
    readWorkerObservationImpl,
    processKillImpl,
  });
  const orphan = liveness.unknown && !liveness.launchRequestId
    && ['missing-launch-request-id', 'dispatch-files-unavailable'].includes(liveness.reason)
    && provenNoLaunchCloserRecord(noLaunchRecord, { repo, prNumber, headSha, workerId });
  if (liveness.live || (liveness.unknown && !orphan)) {
    logAmaCloserDispatchEvent(logger, liveness.unknown ? 'closer_reclaim_deferred_unknown_run' : 'closer_reclaim_skipped_live_run', {
      repo,
      prNumber,
      workerId,
      worktreePath,
      worktreeAgeMs,
      workerStatus: liveness.workerStatus,
      launchRequestId: liveness.launchRequestId,
      reason: liveness.reason,
    });
    return {
      attempted: false,
      live: liveness.unknown ? null : true,
      unknown: Boolean(liveness.unknown),
      workerId,
      worktreePath,
      worktreeAgeMs,
      reason: liveness.unknown ? 'worker-liveness-unavailable' : 'live-run-in-flight',
      workerStatus: liveness.workerStatus,
    };
  }

  // Orphan absence permits a request, never a force-kill. The host retains its
  // owner/process/git proofs and may refuse teardown.
  // A terminal recorded launch (including its retry chain) permits bypassing
  // the host's open-PR guard. The host still fences suspended/native live or
  // unknown ownership under its slot lock, even with --force.
  const force = !orphan;
  const args = ['worker', 'tear-down', workerId, ...(force ? ['--force'] : []), '--root', root];
  const maxAttempts = orphan ? 1 : 3;
  const retryBackoffMs = [250, 1000];
  let lastErr = null;
  let attempts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    try {
      await execFileImpl(hqPath, args, {
        env,
        cwd: AGENT_OS_ROOT,
        maxBuffer: 1024 * 1024,
        timeout: loadAwareTimeoutMs(60_000),
        killSignal: 'SIGTERM',
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !isTransientHqDispatchError(err)) {
        break;
      }
      await sleepImpl(retryBackoffMs[attempt - 1] || retryBackoffMs.at(-1));
    }
  }
  if (lastErr) {
    const error = String(lastErr?.stderr || lastErr?.message || lastErr);
    if (orphan) {
      if (noLaunchRecord.preReceiptReconciliation.orphanReclaimRefusal?.reason !== error) {
        recordOrphanRefusalImpl({ reason: error });
        logAmaCloserDispatchEvent(logger, 'closer_orphan_reclaim_refused', {
          repo, prNumber, headSha, workerId, worktreePath,
          reason: error, action: 'hq-worker-tear-down', force: false, attempts,
        }, { level: 'warn' });
      }
      return { attempted: true, ok: false, orphan: true, unknown: true,
        reason: 'closer-orphan-reclaim-refused', workerId, worktreePath, error };
    }
    logAmaCloserDispatchEvent(logger, 'closer_provision_collision_reclaim_failed', {
      repo,
      prNumber,
      workerId,
      worktreePath,
      action: 'hq-worker-tear-down',
      force,
      status: 'failed',
      error,
      transient: isTransientHqDispatchError(lastErr),
      attempts,
    }, { level: 'warn' });
    return { attempted: true, ok: false, unknown: true,
      reason: 'closer-reclaim-refused', workerId, worktreePath, error };
  }

  logAmaCloserDispatchEvent(logger, 'closer_provision_collision_reclaimed', {
    repo,
    prNumber,
    workerId,
    worktreePath,
    action: 'hq-worker-tear-down',
    force,
    status: 'reclaimed',
    worktreeAgeMs,
    ...(liveness.reason === 'recorded-launch-terminal' ? {
      launchRequestId: liveness.launchRequestId,
      terminalStatus: liveness.workerStatus,
      reason: liveness.reason,
    } : {}),
  });
  return { attempted: true, ok: true, workerId, worktreePath, worktreeAgeMs,
    ...(orphan ? { orphan: true } : {}) };
}

async function teardownSamePrHammerHolder({
  err,
  prNumber,
  hqPath,
  hqRoot,
  execFileImpl,
  logger = console,
  repo = null,
  headSha = null,
  ledgerTarget = null,
  ledgerDbPath = null,
  env = process.env,
  readLatestWorkerRunStatusImpl = readLatestWorkerRunStatusFromLedgerAsync,
  inspectHolderImpl = inspectHolderForTakeover,
  holderAccessImpl = holderCommand,
  sleepImpl = sleep,
  existsSyncImpl = existsSync,
}) {
  if (!hqRoot) return { attempted: false, ok: false, reason: 'no-hq-root', worktreePaths: [] };
  const worktreePaths = samePrHammerHolderWorktreePaths(err, prNumber, hqRoot);
  if (!worktreePaths.length) {
    return { attempted: false, ok: false, worktreePaths: [] };
  }

  const attempts = [];
  for (const worktreePath of worktreePaths) {
    const workerId = basename(dirname(worktreePath));
    const holderMissing = !existsSyncImpl(worktreePath);
    const selfOwned = isSamePrHammerCloserWorkerId(workerId, prNumber);
    let owningRepo;
    try {
      owningRepo = await holderOwningRepo({ worktreePath, hqRoot, repo, execFileImpl, env });
    } catch (ownerErr) {
      attempts.push({ worktreePath, workerId, action: 'holder-owner-resolution', ok: false,
        error: String(ownerErr?.message || ownerErr) });
      continue;
    }
    let terminality = { terminal: true, reason: 'self-owned-missing-worktree' };
    // A missing worktree for this PR's own hammer is the recovery case. Its
    // ledger may still say running, but the worktree is already gone.
    if (!(holderMissing && selfOwned)) {
      terminality = await resolveTerminalCodingBranchHolder({
        workerId,
        hqRoot,
        allowHammer: selfOwned,
        ledgerTarget,
        ledgerDbPath,
        env,
        readLatestWorkerRunStatusImpl,
      });
      if (!terminality.terminal) {
        attempts.push({
          worktreePath,
          workerId,
          action: 'terminal-branch-holder-preflight',
          ok: false,
          skipped: true,
          reason: terminality.reason,
          workerStatus: terminality.workerStatus || null,
          launchRequestId: terminality.launchRequestId || null,
          detail: terminality.detail || null,
        });
        auditHolderDecision({ hqRoot, logger, record: { repo, prNumber, workerId,
          worktreePath, decision: 'refused', reason: terminality.reason,
          holderType: isSamePrHammerCloserWorkerId(workerId, prNumber) ? 'hammer' : 'worker' } });
        continue;
      }
      attempts.push({
        worktreePath,
        workerId,
        action: 'terminal-branch-holder-preflight',
        ok: true,
        workerStatus: terminality.workerStatus || null,
        launchRequestId: terminality.launchRequestId || null,
      });
    } else {
      attempts.push({ worktreePath, workerId, action: 'terminal-branch-holder-preflight',
        ok: true, reason: terminality.reason });
    }

    if (holderMissing) {
      try {
        await execFileImpl('git', ['-C', owningRepo, 'worktree', 'prune'], {
          env, maxBuffer: 1024 * 1024, timeout: loadAwareTimeoutMs(60_000), killSignal: 'SIGTERM',
        });
        attempts.push({ worktreePath, action: 'git-worktree-prune', ok: true,
          recoveredFrom: 'missing-directory' });
        auditHolderDecision({ hqRoot, logger, record: { repo, prNumber, workerId,
          worktreePath, decision: 'pruned-missing-registration' } });
      } catch (pruneErr) {
        attempts.push({ worktreePath, action: 'git-worktree-prune', ok: false,
          error: String(pruneErr?.stderr || pruneErr?.message || pruneErr) });
        continue;
      }
    } else {
      let inspection;
      let holderAccess;
      try {
        holderAccess = holderAccessImpl({ worktreePath, execFileImpl });
        inspection = await inspectHolderImpl({ worktreePath, execFileImpl, env,
          holderRun: holderAccess.run });
      } catch (inspectErr) {
        inspection = { safe: false, reason: String(inspectErr?.message || inspectErr) };
      }
      if (!inspection.safe) {
        attempts.push({ worktreePath, workerId, action: 'holder-takeover-preflight',
          ok: false, reason: inspection.reason });
        auditHolderDecision({ hqRoot, logger, record: { repo, prNumber, workerId,
          worktreePath, holderType: isSamePrHammerCloserWorkerId(workerId, prNumber) ? 'hammer' : 'worker',
          decision: 'refused', reason: inspection.reason } });
        continue;
      }
      let rescueDir = null;
      if (!inspection.corrupt && (!inspection.clean || !inspection.patchEquivalent)) {
        try {
          rescueDir = await salvageHolder({ worktreePath, hqRoot, workerId, execFileImpl, env,
            holderRun: holderAccess.run, ownerUser: holderAccess.ownerUser });
        } catch (salvageErr) {
          attempts.push({ worktreePath, workerId, action: 'holder-salvage', ok: false,
            error: String(salvageErr?.message || salvageErr) });
          auditHolderDecision({ hqRoot, logger, record: { repo, prNumber, workerId,
            worktreePath, decision: 'refused', reason: 'salvage-failed' } });
          continue;
        }
      }
      try {
      await execFileImpl(holderAccess.ownerUser ? 'sudo' : 'git', [
        ...(holderAccess.ownerUser ? ['-A', 'git', '-c', `safe.directory=${owningRepo}`] : []),
        '-C', owningRepo,
        'worktree',
        'remove',
        '--force',
        worktreePath,
      ], {
        env,
        maxBuffer: 1024 * 1024,
        timeout: loadAwareTimeoutMs(60_000),
        killSignal: 'SIGTERM',
      });
      attempts.push({
        worktreePath,
        action: 'git-worktree-remove',
        ok: true,
      });
      auditHolderDecision({ hqRoot, logger, record: { repo, prNumber, workerId,
        worktreePath, decision: inspection.corrupt ? 'corrupt-removed'
          : rescueDir ? 'salvaged-and-removed' : 'removed', rescueDir,
        branch: inspection.branch, workerStatus: terminality.workerStatus } });
      } catch (removeErr) {
      const removeDetail = String(removeErr?.stderr || removeErr?.message || removeErr);
      attempts.push({
        worktreePath,
        action: 'git-worktree-remove',
        ok: false,
        error: removeDetail,
      });
      auditHolderDecision({ hqRoot, logger, record: { repo, prNumber, workerId,
        worktreePath, decision: 'remove-failed', reason: removeDetail } });
      continue;
      }
    }

    const tearDownArgs = ['worker', 'tear-down', workerId, '--force', '--root', hqRoot];
    let releaseAction = null;
    for (
      let tearDownAttempt = 0;
      tearDownAttempt <= AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS.length;
      tearDownAttempt += 1
    ) {
      try {
        await execFileImpl(hqPath, tearDownArgs, {
          env,
          cwd: AGENT_OS_ROOT,
          maxBuffer: 1024 * 1024,
          timeout: loadAwareTimeoutMs(60_000),
          killSignal: 'SIGTERM',
        });
        attempts.push({
          worktreePath,
          workerId,
          action: 'hq-worker-tear-down',
          ok: true,
          attempts: tearDownAttempt + 1,
        });
        releaseAction = 'hq-worker-tear-down-force';
        break;
      } catch (tearDownErr) {
        const detail = String(tearDownErr?.stderr || tearDownErr?.message || tearDownErr);
        const absent = isWorkerTearDownNotFoundError(detail);
        if (absent) {
          attempts.push({
            worktreePath,
            workerId,
            action: 'hq-worker-tear-down',
            ok: true,
            alreadyAbsent: true,
            attempts: tearDownAttempt + 1,
            error: detail,
          });
          releaseAction = 'hq-worker-tear-down-force-already-absent';
          break;
        }
        const transient = isTransientHqDispatchError(tearDownErr);
        if (transient && tearDownAttempt < AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS.length) {
          await sleepImpl(AMA_CLOSER_TEARDOWN_TRANSIENT_RETRY_DELAYS_MS[tearDownAttempt]);
          continue;
        }
        attempts.push({
          worktreePath,
          workerId,
          action: 'hq-worker-tear-down',
          ok: false,
          transient,
          attempts: tearDownAttempt + 1,
          error: detail,
        });
        break;
      }
    }
    if (releaseAction && !isSamePrHammerCloserWorkerId(workerId, prNumber)) {
      logBranchHolderDeadlockReleased({
        logger,
        repo,
        prNumber,
        headSha,
        workerId,
        worktreePath,
        terminality,
        releaseAction,
      });
    }
  }

  const ok = attempts.every(attempt => attempt.ok);
  for (const worktreePath of worktreePaths) {
    if (!attempts.some(attempt => attempt.worktreePath === worktreePath &&
      attempt.action === 'hq-worker-tear-down' && attempt.ok)) {
      const holderType = isSamePrHammerCloserWorkerId(basename(dirname(worktreePath)), prNumber)
        ? 'hammer' : 'worker';
      const count = (branchHolderRefusalCounts.get(holderType) || 0) + 1;
      branchHolderRefusalCounts.set(holderType, count);
      logger?.warn?.(JSON.stringify({ event: 'ama_closer.branch_holder_refusal_count',
        repo, prNumber, holderType, count }));
    }
  }
  logger?.warn?.(JSON.stringify({
    event: 'ama_closer.same_pr_hammer_holder_teardown',
    prNumber,
    status: ok ? 'ok' : 'failed',
    worktreePaths,
    attempts,
  }));
  return { attempted: true, ok, worktreePaths, attempts };
}

function logBranchHolderDeadlockReleased({
  logger,
  repo,
  prNumber,
  headSha,
  workerId,
  worktreePath,
  terminality,
  releaseAction,
}) {
  logger?.warn?.(JSON.stringify({
    event: 'branch_holder_deadlock_released',
    repo,
    prNumber,
    headSha,
    workerId,
    worktreePath,
    workerStatus: terminality?.workerStatus || null,
    launchRequestId: terminality?.launchRequestId || null,
    releaseAction,
  }));
}

async function resolveTerminalCodingBranchHolder({
  workerId,
  allowHammer = false,
  hqRoot,
  ledgerTarget = null,
  ledgerDbPath = null,
  env = process.env,
  readLatestWorkerRunStatusImpl = readLatestWorkerRunStatusFromLedgerAsync,
} = {}) {
  const normalizedWorkerId = String(workerId || '').trim();
  if (!isRecognizedCodingBranchHolderWorkerId(normalizedWorkerId) && !allowHammer) {
    return { terminal: false, reason: 'unrecognized-worker-id-shape' };
  }
  const files = await readWorkerDispatchFiles(normalizedWorkerId, {env, hqRoot});
  const launchRequestId = files?.ok ? files.metadata?.launchRequestId : null;
  const runId = files?.ok ? files.metadata?.runId : null;
  if (!launchRequestId) {
    return {
      terminal: false,
      reason: 'missing-launch-request-id',
      runId,
    };
  }

  const result = await readLatestWorkerRunStatusImpl({
    launchRequestId,
    ledgerTarget,
    ledgerDbPath,
    env,
    hqRoot,
    rootDir: null,
  });
  if (!result?.ok) {
    return {
      terminal: false,
      reason: result?.reason || 'worker-run-lookup-failed',
      detail: result?.detail || null,
      launchRequestId,
      runId,
    };
  }

  const workerStatus = normalizeWorkerRunStatus(result.row?.status);
  return {
    terminal: isTerminalBranchHolderWorkerRunStatus(workerStatus),
    reason: isTerminalBranchHolderWorkerRunStatus(workerStatus)
      ? 'terminal-worker-run'
      : `worker-run-status-${workerStatus || 'unknown'}`,
    workerStatus,
    launchRequestId: result.row?.launch_request_id || launchRequestId,
    runId: result.row?.run_id || runId,
  };
}

export const __testables__ = Object.freeze({
  holderCommand,
  inspectHolderForTakeover,
  salvageHolder,
  cleanupHammerCloserWorker,
  logHammerCleanupFailure,
  reclaimSelfOwnedHammerCloserWorktreeBeforeProvision,
  resolveSelfOwnedHammerCloserRunLiveness,
  deferUnknownCloserCustody,
  resolveRollupRequiredChecks,
  selfOwnedHammerCloserWorktreePath,
  isProvisionBranchHolderBlocked,
  teardownSamePrHammerHolder,
  resolveTerminalCodingBranchHolder,
  isTerminalBranchHolderWorkerRunStatus,
  isPhantomActiveWorkerRun,
  resolveAmaDispatchTimeoutMs,
  withProvisionTimeoutCappedAtDispatch,
  defaultAmaLivePrProbe,
  normalizeAmaLivePrProbeResult,
  fetchMergeCommitShaBestEffort,
  emitWorkerGitMergeSignalBestEffort,
  resolveCloserHqPath,
  mergeCaptureDiagnosticUpdate,
  readMergedBuildCompletionSignal,
  readMergedBuildCompletionSignalAsync,
});

function resolveRollupRequiredChecks(rollup) {
  if (Array.isArray(rollup?.checks)) return rollup.checks;
  if (Array.isArray(rollup?.statusCheckRollup)) return rollup.statusCheckRollup;
  return null;
}

function sleep(ms, signal = null) {
  throwIfAborted(signal);
  if (!ms) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function currentUserName() {
  try {
    return String(userInfo().username || '').trim() || null;
  } catch {
    return null;
  }
}

export function assertAmaAuditOwner({ hqRoot, ownerUser, currentUser = currentUserName() } = {}) {
  const expected = String(ownerUser || '').trim();
  if (!expected) {
    throw new Error(
      `AMA audit bootstrap refused: HQ ownerUser is unavailable for ${hqRoot || 'unknown HQ root'}`,
    );
  }
  const actual = String(currentUser || '').trim();
  if (!actual) {
    throw new Error('AMA audit bootstrap refused: current runtime user is unavailable');
  }
  if (actual !== expected) {
    throw new Error(
      `AMA audit bootstrap refused: current user '${actual}' does not match ` +
      `HQ ownerUser '${expected}' for ${hqRoot}`,
    );
  }
  return expected;
}

function hasAuthoritativeOwnerVisibility(asOwner) {
  return Boolean(String(asOwner || '').trim());
}

function isNotFoundDispatchStatusError(err) {
  if (!err) return false;
  const code = err.code ?? err.status ?? null;
  return (code === 1 || code === '1') && /no dispatch with id/i.test(String(err.stderr || ''));
}

function parseAmaCloserDispatchStatusOutput(stdout) {
  const parsed = parseAmaCloserDispatchOutput(stdout);
  const status = typeof parsed?.status === 'string'
    ? parsed.status.trim().toLowerCase()
    : null;
  if (!status && typeof parsed?.terminal !== 'boolean' && typeof parsed?.succeeded !== 'boolean') return null;
  return { ...parsed, status };
}

async function probeAmaCloserDispatchStatus({
  hqPath,
  launchRequestId,
  asOwner = null,
  execFileImpl = execFileAsync,
  env = {},
  signal = null,
} = {}) {
  if (!hqPath || !launchRequestId) return null;
  const args = asOwner
    ? ['dispatch', 'status', launchRequestId, '--as-owner', asOwner, '--json']
    : ['dispatch', 'status', launchRequestId, '--json'];
  for (let attempt = 0; attempt <= AMA_CLOSER_STATUS_TRANSIENT_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      throwIfAborted(signal);
      const { stdout } = await execFileImpl(hqPath, args, {
        env: { ...env },
        cwd: AGENT_OS_ROOT,
        maxBuffer: 1024 * 1024,
        timeout: loadAwareTimeoutMs(5_000),
        ...(signal ? { signal } : {}),
      });
      throwIfAborted(signal);
      const parsed = parseAmaCloserDispatchStatusOutput(stdout);
      if (parsed) return parsed;
      if (attempt < AMA_CLOSER_STATUS_TRANSIENT_RETRY_DELAYS_MS.length) {
        await sleep(AMA_CLOSER_STATUS_TRANSIENT_RETRY_DELAYS_MS[attempt], signal);
        continue;
      }
      return { status: 'unknown', degraded: true, diagnostic: 'cwp_dispatch.dispatch: $.status missing/invalid' };
    } catch (err) {
      throwIfAborted(signal);
      if (hasAuthoritativeOwnerVisibility(asOwner) && isNotFoundDispatchStatusError(err)) {
        return { status: 'not-found' };
      }
      if (isTransientHqDispatchError(err) && attempt < AMA_CLOSER_STATUS_TRANSIENT_RETRY_DELAYS_MS.length) {
        await sleep(AMA_CLOSER_STATUS_TRANSIENT_RETRY_DELAYS_MS[attempt], signal);
        continue;
      }
      return { status: 'unknown', degraded: true, diagnostic: 'cwp_dispatch.dispatch: $stdout unavailable', error: err?.message || String(err) };
    }
  }
  return { status: 'unknown', degraded: true, diagnostic: 'cwp_dispatch.dispatch: $.status missing/invalid' };
}

function parseAmaCloserDispatchOutput(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) return null;

  try { return parseDispatchJsonOutput(text); } catch {}
  const lines = text.split('\n');
  let dispatchId = null;
  let launchRequestId = null;
  let ticketRef = null;
  for (const line of lines) {
    const trimmed = line.trim();
    const dispatchMatch = /^dispatchId=([A-Za-z0-9_-]+)/.exec(trimmed);
    if (dispatchMatch) dispatchId = dispatchMatch[1];
    const lrqMatch = /^(?:launchRequestId|lrq)=([A-Za-z0-9_-]+)/.exec(trimmed);
    if (lrqMatch) launchRequestId = lrqMatch[1];
    const ticketMatch = /^(?:ticketRef|ticket_ref|ticket)=([^\s]+)\s*$/.exec(trimmed);
    if (ticketMatch) ticketRef = ticketMatch[1];
  }
  return (dispatchId || launchRequestId) ? { dispatchId, launchRequestId, ticketRef } : null;
}

export function isAmaHammerLaunchTicket(ticket, prNumber) {
  return isHamWorkerTicket(ticket) && (String(ticket).trim().toUpperCase() === 'HAM'
    || String(ticket).trim().toUpperCase() === `AMA-PR-${prNumber}`);
}

function normalizeDispatchIdentifiers(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { dispatchId: null, launchRequestId: null, diagnostic: 'cwp_dispatch.dispatch: $stdout missing/invalid object' };
  const evidence = readDispatchReceipt(payload, { identityFields: ['launchRequestId', 'lrq', 'dispatchId'] });
  return {
    ticketRef: payload.ticketRef || payload.ticket_ref || payload.ticket || null,
    targetRepo: payload.target_repo || payload.repo || null,
    headSha: payload.head_sha || payload.headSha || payload.prHeadSha || null,
    dispatchId: String(payload.dispatchId || '').trim() || null,
    launchRequestId: String(evidence.rawIdentity || '').trim() || null,
    launchRequestIdIsDispatchFallback: Boolean(evidence.rawIdentity && !String(payload.launchRequestId || payload.lrq || '').trim()),
    ...(evidence.identityDiagnostic || evidence.status.diagnostic ? { diagnostic: [evidence.identityDiagnostic, evidence.status.diagnostic].filter(Boolean).join('; ') } : {}),
  };
}

function readAmaAuditTerminalOutcome(hqRoot, { repo, prNumber, headSha } = {}) {
  return amaAuditTerminalOutcome(readAmaAuditEntry(hqRoot, repo, prNumber, headSha));
}

function amaAuditTerminalOutcome(audit) {
  const status = String(audit?.status || '').trim().toLowerCase();
  return AMA_CLOSER_AUDIT_TERMINAL_OUTCOMES.has(status) ? status : null;
}

// HAMBG-02: the hammer's terminal no-merge audit for `headSha`, in either form
// (see src/ama/hammer-outcome-truth.mjs). Returns null when the PR's comments
// cannot be read: a hammer that reported its no-merge honestly must not be
// recorded as having exited without closing, nor spend the series' refund.
async function hasNoMergeAuditForCurrentHead({
  hqRoot,
  repo,
  prNumber,
  headSha,
  fetchPullRequestRollupImpl,
  execFileImpl,
}) {
  if (!headSha) return false;
  const audit = readAmaAuditEntry(hqRoot, repo, prNumber, headSha);
  const attempt = audit?.attempts?.at(-1);
  if (HAMMER_RETRYABLE_READ_OUTCOMES.has(attempt?.reason)
    && retryableAmaCloserDeferralOutcome(attempt)) return false;
  if (readAmaAuditTerminalOutcome(hqRoot, { repo, prNumber, headSha }) === 'failed-without-merge') {
    return true;
  }
  try {
    const rollup = await fetchPullRequestRollupImpl(repo, prNumber, { execFileImpl });
    return hasHamNoMergeAuditCommentForHead(rollup?.comments, {
      marker: HAM_TERMINAL_REMEDIATION_AUDIT_MARKER,
      headSha,
    });
  } catch {
    return null;
  }
}

function refundExitedHammerDispatchBestEffort({ rootDir, repo, prNumber, jobKey, record, now, logger }) {
  try {
    return refundHammerRetryDispatch(rootDir, { repo, prNumber }, {
      jobKey: record?.reviewedSha || jobKey,
      headSha: record?.targetRemediationSha || record?.headSha || null,
      launchRequestId: record?.launchRequestId || null,
      now,
    });
  } catch (err) {
    logger?.warn?.(
      `[ama-closer] hammer retry refund failed for ${repo}#${prNumber}; the attempt stays charged: `
        + `${err?.message || err}`,
    );
    return { refunded: false, reason: 'refund-failed' };
  }
}

function readMergedBuildCompletionSignal(args) { return runCloserStepsSync(readMergedBuildCompletionSignalSteps(args)); }
function readMergedBuildCompletionSignalAsync(args) {
  return runCloserStepsAsync(readMergedBuildCompletionSignalSteps({
    readBuildCompletionSignalForPrImpl: readBuildCompletionSignalForPrAsync,
    readBuildCompletionProducerEvidenceImpl: readBuildCompletionProducerEvidenceAsync,
    ...args,
  }));
}

function* readMergedBuildCompletionSignalSteps({
  repo,
  prNumber,
  headSha,
  hqRoot,
  rootDir,
  ledgerTarget = null,
  ledgerDbPath = null,
  env = process.env,
  signal = null,
  logger = console,
  readBuildCompletionProducerEvidenceImpl = readBuildCompletionProducerEvidence,
  readBuildCompletionSignalForPrImpl = readBuildCompletionSignalForPr,
} = {}) {
  const readArgs = {
    repo,
    prNumber,
    signalKind: 'merged',
    hqRoot,
    rootDir,
    ledgerTarget,
    ledgerDbPath,
    env, signal,
  };
  let result;
  try { result = yield readBuildCompletionSignalForPrImpl(readArgs); }
  catch { result = {ok:false,reason:'worker-observation-unavailable'}; }
  const missingCapture = (failure) => {
    // Local selector errors are not evidence of a producer/grant outage.
    if (['missing-repo', 'missing-pr-number', 'missing-signal-kind'].includes(failure?.reason)) return failure;
    const readReason = failure?.reason === 'worker-observation-scope-denied'
      ? 'merge-capture-read-scope-denied' : 'merge-capture-read-unavailable';
    logger?.warn?.(JSON.stringify({event:'ama_closer.merge_capture_read_degraded',repo,prNumber,reason:readReason}));
    // Missing capture is a reconciliation hint, never merge/absence authority.
    // Live PR state, review and merge gates remain independently required.
    return {ok:false,reason:'missing-build-completion-signal',readReason};
  };
  if (!result || !result.ok && !isCleanMissingMergedSignal(result)) return missingCapture(result);
  if (result.ok) {
    const producerHeadSha = String(result.row?.head_sha || '').trim().toLowerCase() || null;
    const expectedHeadSha = String(headSha || '').trim().toLowerCase() || null;
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(producerHeadSha || '')
      && producerHeadSha === expectedHeadSha) return {
      ...result,
      producerHeadSha,
      reviewedHeadSha: expectedHeadSha,
      headShaMatchesReviewed: true,
    };
    const key = `merged-signal-head-mismatch:${repo}#${prNumber}:${expectedHeadSha}`;
    if (dispatchCloserLogGate.note(key, 'ignored').changed) {
      logger?.info?.(JSON.stringify({
        event: 'ama_closer.merged_signal_head_mismatch', repo, prNumber,
        expectedHeadSha, producerHeadSha,
        completionId: result.row?.completion_id ?? null,
        ticketId: result.row?.ticket_id ?? null,
        launchRequestId: result.row?.launch_request_id ?? null,
        signalKind: result.row?.signal_kind ?? null,
        recordedAt: result.row?.recorded_at ?? null,
      }));
    }
    // Ignore the foreign claim and use the normal absent-signal path.
    result = { ok: false, reason: 'missing-build-completion-signal' };
  }
  if (isCleanMissingMergedSignal(result)) {
    let producerEvidence;
    try { producerEvidence = yield readBuildCompletionProducerEvidenceImpl({
      repo,
      signalKind: 'merged',
      hqRoot,
      rootDir,
      ledgerTarget,
      ledgerDbPath,
      env, signal,
    }); } catch { producerEvidence = {ok:false,reason:'worker-observation-unavailable'}; }
    if (producerEvidence?.ok) {
      return {
        ...result,
        producerEvidence: producerEvidence.row,
        producerEvidenceTarget: producerEvidence.target || null,
      };
    }
    return {
      ...(producerEvidence?.reason === 'missing-build-completion-producer-evidence' ? producerEvidence : missingCapture(producerEvidence)),
      producerEvidence: producerEvidence || null,
      prSignal: result,
    };
  }
  return result;
}

function isCleanMissingMergedSignal(result) {
  return result?.ok === false && result.reason === 'missing-build-completion-signal' && !result.readReason;
}

function mergeCaptureDiagnosticUpdate(current, signal, observedAt) {
  if (!current) return null;
  if (signal?.readReason) {
    if (current.mergeCaptureReadReason === signal.readReason) return null;
    return { ...current, mergeCaptureReadReason: signal.readReason, mergeCaptureReadAt: observedAt };
  }
  if (!signal?.ok && !isCleanMissingMergedSignal(signal)
    && signal?.reason !== 'missing-build-completion-producer-evidence') return null;
  if (!Object.hasOwn(current, 'mergeCaptureReadReason') && !Object.hasOwn(current, 'mergeCaptureReadAt')) return null;
  const next = { ...current };
  delete next.mergeCaptureReadReason;
  delete next.mergeCaptureReadAt;
  return next;
}

function isUnknownMergedSignal(result) {
  return result?.ok === false && !isCleanMissingMergedSignal(result)
    && !['merge-capture-read-scope-denied','merge-capture-read-unavailable'].includes(result.readReason);
}

function retainExistingAmaCloserDispatch(existingRecord, workerClass, status) {
  return noAmaDispatch({
    dispatched: false,
    skipMergeAgent: true,
    reason: `existing-dispatch-${status || 'unknown'}`,
    ...(status === 'running' || status === 'starting'
      ? { closerLaunchAlive: true, closerProgressAt: existingRecord.dispatchedAt || existingRecord.lastAttemptedAt || null } : {}),
    workerClass: existingRecord.workerClass || workerClass,
    dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
    launchRequestId: existingRecord.launchRequestId || null,
    promptPath: existingRecord.promptPath || null,
  });
}

function usageHasTokenFigure(usage) {
  if (!usage) return false;
  return usage.input !== null && usage.input !== undefined
    || usage.output !== null && usage.output !== undefined
    || usage.cacheRead !== null && usage.cacheRead !== undefined
    || usage.cacheWrite !== null && usage.cacheWrite !== undefined
    || usage.total !== null && usage.total !== undefined
    || usage.costUSD !== null && usage.costUSD !== undefined;
}

async function readCloserWorkerRunUsageAfterRollup({
  rootDir,
  hqRoot,
  workerRunId = null,
  launchRequestId = null,
  ledgerTarget = null,
  ledgerDbPath = null,
  env = process.env,
  pollDelaysMs = AMA_CLOSER_TOKEN_ROLLUP_POLL_DELAYS_MS,
} = {}) {
  const attempts = [0, ...pollDelaysMs];
  for (const delayMs of attempts) {
    if (delayMs > 0) await sleep(delayMs);
    const result = readWorkerRunTokenUsageResult({
      workerRunId,
      launchRequestId,
      ledgerTarget,
      ledgerDbPath,
      env,
      rootDir,
      hqRoot,
    });
    if (!result?.ok) {
      if (result?.reason === 'missing-worker-run-row') continue;
      return null;
    }
    const usage = result.usage;
    if (usageHasTokenFigure(usage)) return usage;
  }
  return null;
}

// CLOSERREUSE-01: a closer pass is accounting. Any error recording it is logged
// and swallowed, so it can never fail maybeDispatchAmaCloser. agent-os#7347's
// `refusing to reuse terminal reviewer_passes row` escaped every call site and
// stranded the PR behind a merge-agent fallback for 3.5 hours.
async function recordAmaCloserReviewerPassTokens(args = {}) {
  try {
    return await recordAmaCloserReviewerPassTokensOnce(args);
  } catch (err) {
    const { repo, prNumber, record, logger = console } = args;
    logger.warn?.(
      `[ama-closer] closer pass recording failed for ${repo}#${prNumber} `
        + `launchRequestId=${record?.launchRequestId || record?.dispatchId || 'unknown'}; `
        + `the closer decision continues without it: ${err?.message || err}`,
    );
    return null;
  }
}

async function recordAmaCloserReviewerPassTokensOnce({
  rootDir,
  hqRoot,
  repo,
  prNumber,
  record,
  status,
  observedAt,
  ledgerTarget = null,
  ledgerDbPath = null,
  env = process.env,
  pollDelaysMs = AMA_CLOSER_TOKEN_ROLLUP_POLL_DELAYS_MS,
  logger = console,
} = {}) {
  if (!record?.launchRequestId && !record?.dispatchId) return null;
  const launchRequestId = record.launchRequestId || record.dispatchId || null;
  // Each launch's pass is recorded once, decided before the token rollup poll,
  // so a launch re-reconciled on a later pass costs neither a throw nor the
  // poll. HAMBG-02 (#1181) caught the same refusal after the poll, and there a
  // different launch at an occupied attempt lost its usage; it is now
  // recorded at the next free attempt (see closer-pass-attempt.mjs).
  const closerAttempt = resolveCloserPassAttempt(rootDir, {
    repo,
    prNumber,
    attemptNumber: normalizeCloserAttemptNumber(record),
    launchRequestId,
    workerRunId: record.workerRunId || null,
  });
  const attemptNumber = closerAttempt.attemptNumber;
  if (closerAttempt.alreadyRecorded) {
    logger.warn?.(
      `[ama-closer] closer pass already recorded for ${repo}#${prNumber} attempt=${attemptNumber} `
        + `launchRequestId=${launchRequestId}; not recording it again`,
    );
    // QWV-04: recorded once, but its status stays a projection of the
    // closer-outcome journal, so a later `succeeded` lease outcome lands here.
    projectCloserPassAfterOutcome(rootDir, launchRequestId);
    return null;
  }
  if (closerAttempt.collidedWith) {
    const occupant = closerAttempt.collidedWith;
    logger.warn?.(
      `[ama-closer] closer pass attempt-number collision for ${repo}#${prNumber} attempt=${occupant.attemptNumber}: `
        + `the ${occupant.status} row belongs to launchRequestId=${occupant.launchRequestId || 'unknown'} `
        + `workerRunId=${occupant.workerRunId || 'unknown'}; recording launchRequestId=${launchRequestId} `
        + `at attempt=${attemptNumber}`,
    );
  }
  const rolledUpUsage = await readCloserWorkerRunUsageAfterRollup({
    rootDir,
    hqRoot,
    workerRunId: record.workerRunId || null,
    launchRequestId,
    ledgerTarget,
    ledgerDbPath,
    env,
    pollDelaysMs,
  });
  let usage = rolledUpUsage;
  try {
    const evidence = readBestReviewerEvidenceTokenUsage({
      workerRunId: record.workerRunId || null,
      launchRequestId,
      workspacePath: record.workspacePath || null,
      startedAt: record.dispatchedAt || record.lastAttemptedAt || null,
      endedAt: observedAt || record.lastObservedAt || null,
      reviewerModel: record.dispatchWorkerClass || record.workerClass || 'codex',
      workerLogPath: record.logPath || null,
      codexSessionRoots: record.codexSessionRoot ? [record.codexSessionRoot] : null,
      claudeSessionRoots: record.claudeSessionRoot ? [record.claudeSessionRoot] : null,
      rootDir,
      env,
      ledgerTarget,
      ledgerDbPath,
    });
    if (evidence) usage = rolledUpUsage
      ? { ...rolledUpUsage, model: evidence.model || rolledUpUsage.model,
          rateLimits: evidence.rateLimits || [], partial: evidence.partial || false }
      : evidence;
  } catch {
    // Usage evidence must never block merge-state reconciliation.
  }
  const missingUsage = !usage;
  if (!usage) {
    logger.warn?.(
      `[ama-closer] token rollup not ready for ${repo}#${prNumber} ` +
      `attempt=${attemptNumber} launchRequestId=${launchRequestId || 'unknown'}; ` +
      'recording closer pass without token usage so dispatch state can advance'
    );
  }
  const startedAt = record.dispatchedAt || record.lastAttemptedAt || observedAt || new Date().toISOString();
  const projected = projectCloserPassStatus(rootDir, { launchRequestId, since: startedAt });
  const endedAt = observedAt || record.lastObservedAt || new Date().toISOString();
  const workerRunId = usage?.workerRunId || record.workerRunId || null;
  const metadata = {
    amaCloser: true,
    workerClass: record.workerClass || null,
    headSha: record.headSha || null,
    dispatchId: record.dispatchId || null,
    launchRequestId,
    terminalStatus: status || null,
    closerOutcome: projected.closerOutcome,
    ...(missingUsage ? { tokenUsageUnavailable: true } : {}),
  };
  return recordCloserReviewerPass(rootDir, {
    repo, prNumber, attemptNumber, record, usage, workerRunId, startedAt, endedAt, metadata, status: projected.status,
  });
}

function recordCloserReviewerPass(rootDir, {
  repo, prNumber, attemptNumber, record, usage, workerRunId, startedAt, endedAt, metadata, status,
}) {
  beginReviewerPass(rootDir, {
    repo,
    prNumber,
    attemptNumber,
    reviewerClass: record.dispatchWorkerClass || record.workerClass || 'codex',
    reviewerModel: usage?.model || record.resolvedModel || record.model || record.dispatchWorkerClass || record.workerClass || 'codex',
    passKind: 'closer',
    workerRunId,
    workspacePath: record.workspacePath || null,
    startedAt,
    metadata,
  });
  return completeReviewerPass(rootDir, {
    repo,
    prNumber,
    attemptNumber,
    passKind: 'closer',
    status,
    endedAt,
    workerRunId,
    tokenUsage: usage || null,
    tokenSource: usage?.source || null,
    metadata,
  });
}

function normalizeCloserAttemptNumber(record) {
  const parsed = Number(record?.retryCount);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  return 1;
}

/**
 * Substitute `<<PLACEHOLDER>>` markers in the template body.
 *
 * Pure string substitution — no escaping logic (the template author
 * controls the markup). The substituted values come from validated
 * inputs (PR number is numeric, reviewedSha is a Git SHA, etc.) so
 * the surface area for injection is bounded.
 *
 * @param {string} body
 * @param {Object<string, string|number>} substitutions
 * @returns {string}
 */
export function substituteTemplate(body, substitutions) {
  let out = body;
  for (const [key, value] of Object.entries(substitutions)) {
    const placeholder = new RegExp(`<<${key}>>`, 'g');
    out = out.replace(placeholder, () => String(value));
  }
  return out;
}

/**
 * Build the shared substitutions for the hammer prompt and shipped scripts.
 *
 * @param {Object} args
 * @param {string} args.prUrl
 * @param {string} args.repo            — owner/name
 * @param {number} args.prNumber
 * @param {string} args.reviewedSha
 * @param {string=} args.targetRemediationSha
 * @param {string} args.riskClass
 * @param {string} args.mergeMethod     — 'squash' | 'merge'
 * @param {string} args.requiredGateContext
 * @param {string} args.auditPath       — absolute path inside HQ_ROOT, used only inside the closer
 * @param {string} args.hqRoot          — HQ root path (closer passes to `ama-audit append --hq-root`)
 * @param {string} args.rootDir         — adversarial-review checkout root for ama-check ledger probes
 * @param {string=} args.scratchDir     — private per-run scratch directory; omitted preserves <<RUN_DIR>> for dispatch-time substitution
 * @param {string} args.hqOwnerUser     — HQ owner user required for direct audit writes
 * @param {string} args.reviewedBy
 * @param {string} args.reviewer
 * @param {string} args.dispatchedAt    — ISO 8601 UTC
 * @param {string} args.amaTrailers     — provenance trailer block passed to `gh pr merge`
 */
export function closerTemplateValues({
  prUrl,
  repo,
  prNumber,
  reviewedSha,
  targetRemediationSha = reviewedSha,
  riskClass,
  mergeMethod,
  requiredGateContext,
  auditPath,
  hqRoot,
  rootDir = SUBMODULE_ROOT,
  scratchDir = '<<RUN_DIR>>',
  hqOwnerUser,
  reviewedBy,
  reviewer,
  dispatchedAt,
  amaTrailers,
  reviewCycleExhausted = false,
  strictNonBlockingRemediation = true,
  tenureId = null,
}) {
  return {
    TENURE_REVIEW_ARG: tenureId ? '--tenure-review ' : '',
    TENURE_INPUTS: tenureId ? 'export HAM_TENURE_REVIEW_REQUIRED=1\n' : '',
    OPERATOR_LABEL_GATES: OPERATOR_LABEL_GATES.map(g => `- ${g.checks.join(" / ")}: ${g.label}`).join("\n"),
    PR_URL: prUrl,
    REPO: repo,
    PR_NUMBER: prNumber,
    REVIEWED_SHA: reviewedSha,
    TARGET_REMEDIATION_SHA: targetRemediationSha || reviewedSha,
    STRICT_NON_BLOCKING_REMEDIATION: strictNonBlockingRemediation !== false ? 'true' : 'false',
    RISK_CLASS: riskClass,
    MERGE_METHOD: mergeMethod,
    REQUIRED_GATE_CONTEXT: requiredGateContext,
    AUDIT_PATH: auditPath,
    HQ_ROOT: hqRoot,
    ROOT_DIR: rootDir,
    RUN_DIR: scratchDir,
    HQ_OWNER: hqOwnerUser,
    REVIEWED_BY: reviewedBy,
    REVIEWER: reviewer,
    DISPATCHED_AT: dispatchedAt,
    AMA_TRAILERS: amaTrailers,
    AMA_TRAILERS_SHELL: `'${String(amaTrailers).replaceAll("'", "'\\''")}'`,
    // Dispatch-time final-hammer observation forwarded only as audit context;
    // ama-check recomputes the durable ledger state before applying waivers.
    REVIEW_CYCLE_EXHAUSTED: reviewCycleExhausted === true ? 'true' : 'false',
  };
}

export function composeCloserPrompt(inputs) {
  const tenureContext = inputs.tenureId
    ? 'This PR has worker tenure. If this stage changes the reviewed head, publish the remediation and exit for an independent exact-head review. For this PR, this rule overrides every no-re-review instruction in the procedure and appendices. HAM validation cannot waive that review. Keep your merge-authority class and principal; merge only after an independent review of the current head.\n\n'
    : '';
  return tenureContext + substituteTemplate(splitHammerPrompt(inputs.templateBody).prompt, closerTemplateValues(inputs));
}

export function composeCloserReference(inputs) {
  return substituteTemplate(splitHammerPrompt(inputs.templateBody).reference, closerTemplateValues(inputs));
}

/**
 * Watcher's settled-success hook calls this BEFORE its existing
 * merge-agent dispatch. Returns `{ dispatched: true }` when AMA owns
 * the close; the caller skips merge-agent on that tick. Returns
 * `{ dispatched: false }` with a structured reason otherwise; the
 * caller falls through to the existing merge-agent dispatch path.
 *
 * @param {Object} args
 * @param {Object} args.reviewState
 * @param {Object} args.prMetadata
 * @param {Object} args.cfg              — resolved AMA cfg subtree (camelCase)
 * @param {Object=} args.options         — passed to the eligibility predicate
 * @param {Object} args.dispatchContext  — operator-controlled values
 * @param {string} args.dispatchContext.repo           owner/name (e.g. `acme/myrepo`)
 * @param {string} args.dispatchContext.prUrl          PR URL (e.g. `https://github.com/acme/myrepo/pull/123`)
 * @param {string} args.dispatchContext.reviewedSha    head SHA the reviewer actually reviewed
 * @param {string=} args.dispatchContext.targetRemediationSha current PR head targeted by HAM remediation
 * @param {string=} args.dispatchContext.dispatchRecordHeadSha commit SHA used for the dispatch record key
 * @param {string=} args.dispatchContext.dispatchReason reason for non-standard dispatch routing
 * @param {string} args.dispatchContext.riskClass      resolved risk class
 * @param {string} args.dispatchContext.requiredGateContext
 * @param {string} args.dispatchContext.reviewedBy
 * @param {string} args.dispatchContext.parentSession
 * @param {string=} args.dispatchContext.hqProject
 * @param {string=} args.dispatchContext.hqPath
 * @param {string=} args.dispatchContext.hqRoot
 * @param {string=} args.dispatchContext.templatePath
 * @param {string=} args.dispatchContext.dispatchedAt  ISO 8601 UTC (caller-provided to keep the function deterministic for tests)
 * @param {Object=} args.execFileImpl    — DI for tests
 * @param {Object=} args.processKillImpl  — DI for tests
 * @param {Object=} args.readTemplateImpl — DI for tests
 * @param {Object=} args.writeFileImpl   — DI for tests
 * @returns {Promise<DispatchResult>}
 */
const dispatchCloserLogGate = createLogChangeGate();

function normalizeCommentAuthor(comment) {
  if (typeof comment?.author === 'string') return comment.author;
  return comment?.author?.login || comment?.user?.login || null;
}

function normalizeAuditComment(comment) {
  if (!comment || typeof comment !== 'object') return null;
  const body = String(comment.body || '');
  if (!body.includes(HAM_TERMINAL_REMEDIATION_AUDIT_MARKER)) return null;
  return {
    body,
    author: normalizeCommentAuthor(comment),
    createdAt: comment.createdAt || comment.created_at || null,
    id: comment.id == null ? null : String(comment.id),
  };
}

function selectLatestHamTerminalAuditComment(comments) {
  const candidates = (Array.isArray(comments) ? comments : [])
    .map(normalizeAuditComment)
    .filter(Boolean);
  candidates.sort((left, right) => {
    const leftTime = Date.parse(left.createdAt || '') || 0;
    const rightTime = Date.parse(right.createdAt || '') || 0;
    return rightTime - leftTime;
  });
  return candidates[0] || null;
}

function parseHamAuditFindingsFromBody(body, changedFiles) {
  const text = String(body || '');
  const files = Array.isArray(changedFiles)
    ? changedFiles.map(String).filter(Boolean).sort((left, right) => right.length - left.length)
    : [];
  const findings = [];
  // HSC-01: the audit body is prose the hammer AGENT fills in, so it drifts from
  // the exact template bullet (`- **Title** (blocking) — detail`). The live
  // agent-os#5908 audit used `- Title (blocking): detail`; the strict pattern
  // matched zero bullets, `parseHamAuditFindingsFromBody` returned null, and the
  // non-blocking identity-coverage gate then refused to waive
  // `non-blocking-findings-present` even though the hammer had addressed every
  // one. Tolerate the natural variants -- optional `**` emphasis, `-`/`*` bullet
  // markers, and `-`/`–`/`—`/`:` as the title/detail separator. This only widens
  // what can be READ; every parsed finding is still cross-checked against the
  // current review's identities and the `Remediated-Findings` trailer counts.
  const linePattern =
    /^[ \t]*[-*][ \t]+(?:\*\*)?(.+?)(?:\*\*)?[ \t]*\((blocking|non-blocking)\)[ \t]*[-\u2013\u2014:][ \t]*(.+)$/gim;
  let match;
  while ((match = linePattern.exec(text)) !== null) {
    const title = String(match[1] || '').trim();
    const kind = String(match[2] || '').trim().toLowerCase();
    const detail = String(match[3] || '');
    const matchedLine = String(match[0] || '');
    const file = files.find((candidate) => detail.includes(candidate))
      || files.find((candidate) => matchedLine.includes(candidate))
      || '';
    if (!title) continue;
    // LIVEPACKHANDOFF-01: a live build pack deferral ("resolved by policy;
    // ... requires an operator live edit") names an operator-owned finding the
    // hammer did not resolve. It earns no closure credit, so the count and
    // identity gates refuse the merge instead of counting closer prose.
    const rest = text.slice(match.index + matchedLine.length);
    const nextEntry = rest.search(/\n(?=[ \t]*[-*][ \t]+|[ \t]*#{1,6}[ \t]+)/);
    const entry = matchedLine + (nextEntry < 0 ? rest : rest.slice(0, nextEntry));
    if (isLivePackDeferralText(entry)) continue;
    findings.push({
      title,
      blocking: kind === 'blocking',
      file,
      addressed: true,
    });
  }
  if (findings.length > 0) return findings;
  if (/final review had no blocking or non-blocking findings/i.test(text)) return [];
  return null;
}

function parseHamAuditDocCurrencyFromBody(body, changedFiles) {
  const text = String(body || '');
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n');
  const docCurrencyLine = lines.find((line) => /^[ \t]*doc-currency\s*:/i.test(line))
    // Older validation lists used an unclassified Doc-currency bullet.
    || lines.find((line) => /^[ \t]*-[ \t]+doc-currency\s*:/i.test(line)
      && !/\((?:blocking|non-blocking)\)/i.test(line))
    // Retain legacy inline audit prose, but never consume a finding bullet.
    || lines.find((line) => !/^[ \t]*[-*][ \t]+/.test(line)
      && !/\((?:blocking|non-blocking)\)/i.test(line) && /\bdoc-currency\s*:/i.test(line)) || '';
  const lower = docCurrencyLine.toLowerCase();
  const files = Array.isArray(changedFiles) ? changedFiles.map(String).filter(Boolean) : [];
  if (!lower.includes('doc-currency')) return null;
  // A rendered updated claim may explain why another docs category is not applicable.
  const renderedUpdated = /\bdoc-currency\s*:\s*updated\b/.test(lower);
  if (!renderedUpdated && lower.includes('skipped superproject-doc obligation')) {
    const skippedSuperprojectDocs = files.filter((file) => lower.includes(file.toLowerCase()));
    return {
      status: 'skipped_superproject',
      changedFiles: files,
      skippedSuperprojectDocs,
    };
  }
  if (!renderedUpdated && lower.includes('not applicable')) {
    return { status: 'not_applicable', changedFiles: files };
  }
  if (lower.includes('updated')) {
    const docsUpdated = files.filter((file) => {
      const normalized = file.toLowerCase();
      return /\.(md|mdx|rst|txt)$/.test(normalized) && lower.includes(normalized);
    });
    return {
      status: 'updated',
      changedFiles: files,
      docsUpdated,
    };
  }
  return null;
}

export function buildHamTerminalRemediationEvidenceFromGroundTruth({
  reviewedHead,
  verifiedCommit,
  verifiedAuditComment,
} = {}) {
  if (!verifiedCommit || !verifiedAuditComment) return null;
  const changedFiles = Array.isArray(verifiedCommit.changedFiles) ? verifiedCommit.changedFiles : [];
  const findings = parseHamAuditFindingsFromBody(verifiedAuditComment.body, changedFiles);
  const docCurrency = parseHamAuditDocCurrencyFromBody(verifiedAuditComment.body, changedFiles);
  return {
    active: true,
    ticket: verifiedCommit?.trailers?.['worker-ticket'] || verifiedCommit?.trailers?.ticket || 'HAM',
    commit: {
      sha: verifiedCommit.sha || '',
      parentSha: verifiedCommit.parentSha || reviewedHead || '',
      trailers: verifiedCommit.trailers || {},
    },
    auditComment: {
      body: verifiedAuditComment.body || '',
      docCurrency,
      findings,
    },
  };
}

export async function resolveHamTerminalRemediationEvidence({
  reviewState,
  prMetadata,
  repoPath,
  prNumber,
  execFileImpl = execFileAsync,
  fetchPullRequestRollupImpl = fetchPullRequestRollup,
  fetchHeadCloserVerifiedCommitImpl = fetchHeadCloserVerifiedCommit,
  closerCommitSuppression = null,
  rootDir,
  logger = console,
  env = process.env,
  signal,
  readPrTenureImpl = readPrTenure,
} = {}) {
  throwIfAborted(signal);
  const reviewedHead = String(reviewState?.headSha || '');
  const currentHead = String(prMetadata?.headSha || '');
  if (!reviewedHead || !currentHead || reviewedHead === currentHead) return null;
  if (await readPrTenureImpl({ repo: repoPath, prNumber, rootDir, env, signal })) return null;
  void closerCommitSuppression;
  // HAMFINAL-02: a no-diff hammer validates a fleet head without adding a commit.

  const verifiedCommit = await fetchHeadCloserVerifiedCommitImpl({
    repoPath,
    prNumber,
    headSha: currentHead,
    includePrimaryChange: true,
    rootDir,
    env,
    signal,
    execFileImpl,
    logger,
  });
  const identity = isTerminalCloserCommitIdentity(verifiedCommit || {});
  const rollup = await fetchPullRequestRollupImpl(repoPath, prNumber, { execFileImpl });
  const verifiedAuditComment = selectLatestHamTerminalAuditComment(rollup?.comments);
  if (!verifiedAuditComment) return null;
  const exactValidation = exactHammerValidation(verifiedAuditComment, currentHead);
  if (!exactValidation && identity?.suppressed !== true) return null;
  const range = exactValidation ? await fetchHammerHeadRange({ repo: repoPath, prNumber, rootDir,
    reviewedHead, currentHead, baseRef: prMetadata.baseRefName || 'main', env, comments: rollup?.comments,
    get: async path => JSON.parse((await execGhWithRetry({ execFileImpl, args: ['api', path],
      timeoutMs: loadAwareTimeoutMs(15000), env, signal })).stdout) }) : null;
  const get = createHistoryReader({ execFileImpl, env, signal });
  const terminalReviewProof = await terminalReviewProofMatches({
    reviews: rollup?.reviews, headSha: currentHead, validatedAt: verifiedAuditComment.createdAt,
    compare: (from, to) => get(`repos/${repoPath}/compare/${from}...${to}`),
    currency: createReviewCurrencyReader({ repo: repoPath, prNumber, rootDir, get, comments: rollup?.comments }),
  });

  return {
    hamTerminalRemediation: buildHamTerminalRemediationEvidenceFromGroundTruth({
      reviewedHead,
      verifiedCommit,
      verifiedAuditComment,
    }),
    hamTerminalRemediationGroundTruth: {
      commit: verifiedCommit,
      auditComment: verifiedAuditComment,
      range,
      terminalReviewProof,
    },
  };
}

// Posted handlers can reach capacity admission concurrently. Serialize only
// the live census through the synchronous dispatch-intent write; the existing
// per-PR lease and every eligibility decision remain unchanged. Slow dispatch
// acknowledgements run outside this short process-local critical section.
const launchAdmissions = new Map();
async function acquireLaunchAdmission(rootDir) {
  const previous = launchAdmissions.get(rootDir) || Promise.resolve();
  let unlock;
  const current = new Promise(resolve => { unlock = resolve; });
  launchAdmissions.set(rootDir, current);
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (launchAdmissions.get(rootDir) === current) launchAdmissions.delete(rootDir);
    unlock();
  };
}

// Delay predecessor deletion until admission finishes: a dispatcher retry can
// acquire the live logical-job claim after our ledger snapshot. Its refusal
// must still leave every predecessor helper and prompt intact.
export async function maybeDispatchAmaCloser(args = {}) {
  return withRepositoryStateCycle(args.dispatchContext?.rootDir || args.rootDir || SUBMODULE_ROOT, () => maybeDispatchAmaCloserWithinRepositoryCycle(args));
}

async function maybeDispatchAmaCloserWithinRepositoryCycle(args) {
  const pendingCleanup = new Map();
  const targetRepo = args.dispatchContext?.repo || args.prMetadata?.repo || args.repo;
  const targetPrNumber = args.dispatchContext?.prNumber ?? args.prMetadata?.prNumber ?? args.prNumber;
  const dispatchContext = args.dispatchContext && { ...args.dispatchContext, repo: targetRepo };
  const decisionSink = { value: args.sharedNextAction };
  let admissionCompleted = false;
  let preservePredecessor = false;
  try {
    throwIfAborted(args.signal);
    const terminalPr = isTerminalCloserPullRequest(args.prMetadata);
    const targetHead = args.prMetadata?.headSha || args.reviewState?.headSha
      || dispatchContext?.headSha || dispatchContext?.reviewedSha || args.headSha;
    if (args.cfg?.enabled && (!Number.isInteger(Number(targetPrNumber)) || Number(targetPrNumber) <= 0)) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'invalid-pr-number' });
    }
    if (args.cfg?.enabled && dispatchContext?.rootDir && targetRepo && targetPrNumber) {
      let currentLease = null;
      try {
        currentLease = targetHead && readAmaCloserLease(dispatchContext.rootDir,
          { repo: targetRepo, prNumber: targetPrNumber, headSha: targetHead });
      } catch (error) {
        args.logger?.warn?.(`[watcher] closer lease unreadable for ${targetRepo}#${targetPrNumber}: ${error?.message || error}`);
        if (!terminalPr) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          inFlight: true, reason: 'existing-dispatch-unknown', recovery: 'lease-unreadable' });
      }
      for (const intent of readAmaCloserDispatchRecordsForPR(dispatchContext.rootDir,
        { repo: targetRepo, prNumber: targetPrNumber }).filter(record => isPreReceiptIntent(record)
          && (terminalPr || !targetHead || record.headSha === targetHead
            || record.headSha === currentLease?.rekeyedFromHeadSha))) {
        const recovery = await reconcilePreReceiptIntent(dispatchContext.rootDir, intent, {
          ...dispatchContext, readIntentReceiptImpl: args.readIntentReceiptImpl,
          processExecFileSyncImpl: args.processExecFileSyncImpl,
          readLegacyIntentLaunchesImpl: args.readLegacyIntentLaunchesImpl,
          processKillImpl: args.processKillImpl, env: args.env || process.env,
          signal: args.signal, now: dispatchContext.dispatchedAt, logger: args.logger,
          deliverAlertImpl: args.deliverAlertImpl, prMetadata: args.prMetadata,
          readPullRequestStateImpl: args.readPullRequestStateImpl, execFileImpl: args.execFileImpl,
          ...(intent.headSha === currentLease?.rekeyedFromHeadSha ? { leaseHeadSha: currentLease.headSha } : {}),
        });
        if (!terminalPr && recovery.status === 'pr-terminal') return noAmaDispatch({
          dispatched: false, reason: 'pr-not-mergeable',
        });
        if (!terminalPr && ['unknown', 'held'].includes(recovery.status)) return noAmaDispatch({
          dispatched: false, skipMergeAgent: true, inFlight: true,
          reason: 'existing-dispatch-unknown', recovery: recovery.reason
            || recovery.record?.preReceiptReconciliation?.reason,
          activeLaunch: { repo: intent.repo, prNumber: intent.prNumber,
            headSha: intent.headSha, lastAttemptedAt: intent.lastAttemptedAt || null },
        });
      }
    }
    if (args.cfg?.enabled && terminalPr) {
      return noAmaDispatch({ dispatched: false, reason: 'pr-not-mergeable' });
    }
    const draft = args.prMetadata?.isDraft === true;
    const rawMergeableState = args.prMetadata?.mergeableState;
    const mergeabilityUnknown = !rawMergeableState || String(rawMergeableState).toUpperCase() === 'UNKNOWN';
    if (args.cfg?.enabled && !draft && !mergeabilityUnknown) {
      const prepared = await prepareQueueCloserDispatch({
        rootDir: dispatchContext?.rootDir || SUBMODULE_ROOT, cfg: args.cfg,
        lane: { repository: targetRepo, base: dispatchContext?.baseBranch || args.prMetadata?.baseBranch
          || args.prMetadata?.baseRefName || args.prMetadata?.baseRef?.name },
        prNumber: Number(targetPrNumber), head: targetHead, composition: dispatchContext?.queueCloser,
      });
      if (prepared?.ok === false || prepared?.queued) return noAmaDispatch(prepared);
      if (dispatchContext) dispatchContext.queueCloserPrepared = prepared?.executor === 'queue-v2' ? prepared : null;
    }
    const drainIdentity = { repo: targetRepo, prNumber: targetPrNumber,
      headSha: args.prMetadata?.headSha || args.reviewState?.headSha || dispatchContext?.reviewedSha || args.headSha };
    const deferred = dispatchContext?.rootDir && targetRepo && drainIdentity.headSha
      ? readAmaCloserDispatchRecord(dispatchContext.rootDir, drainIdentity) : null;
    if (!args.cfg?.enabled && dispatchContext?.rootDir) {
      retireAmaCloserDrainHint(dispatchContext.rootDir, drainIdentity, { logger: args.logger });
    }
    if (args.cfg?.enabled && isDrainDeferredAmaCloserRecord(deferred)) {
      try {
        const status = await (args.readDispatchDrainStatusImpl || readDispatchDrainStatus)({
          hqPath: resolveCloserHqPath(dispatchContext, args.env || process.env),
          hqRoot: dispatchContext.hqRoot || DEFAULT_HQ_ROOT,
          ledgerDbPath: dispatchContext.ledgerDbPath,
          execFileImpl: args.execFileImpl || execFileAsync, signal: args.signal, env: args.env || process.env,
        });
        throwIfAborted(args.signal);
        if (typeof status?.isDraining !== 'boolean') throw new Error('drain-status requires boolean isDraining');
        if (status.isDraining) {
          updateAmaCloserDispatchRecord(dispatchContext.rootDir, drainIdentity, current =>
            isDrainDeferredAmaCloserRecord(current)
              ? { ...current, updatedAt: new Date().toISOString(), drainEpoch: String(status.epoch ?? current.drainEpoch ?? '') || null }
              : null);
          return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
            reason: 'deferred-by-drain', drainEpoch: String(status.epoch ?? deferred.drainEpoch ?? '') || null });
        }
      } catch (error) {
        throwIfAborted(args.signal);
        // Status is only a scheduling hint; unavailable evidence must not add
        // a new refusal gate. Dispatch itself remains authoritative.
        const warningKey = JSON.stringify([dispatchContext.hqRoot || DEFAULT_HQ_ROOT, deferred.drainEpoch ?? null]);
        if (!drainStatusWarnings.has(warningKey)) {
          if (drainStatusWarnings.size >= 100) drainStatusWarnings.delete(drainStatusWarnings.values().next().value);
          drainStatusWarnings.add(warningKey);
          args.logger?.warn?.(`[watcher] closer drain status unavailable: ${error.message}`);
        }
      }
      // Retire the scheduling hint before re-evaluating eligibility. An older
      // drain record must not hide a new, unrelated blocker from the lane.
      retireAmaCloserDrainHint(dispatchContext.rootDir, drainIdentity, { logger: args.logger });
    }
    if (args.cfg?.enabled && draft) {
      return noAmaDispatch({ dispatched: false, reason: 'pr-is-draft' });
    }
    const readStatus = args.readLaunchRequestStatusImpl || readLaunchRequestStatusFromLedgerDefault;
    const recovery = args.cfg?.enabled && args.cfg?.autonomousMergeExecutionEnabled !== false && dispatchContext?.rootDir
      ? await refreshClosureRecoveryCustody({ rootDir: dispatchContext.rootDir,
        cfg: args.cfg,
        repo: targetRepo, prNumber: targetPrNumber, headSha: targetHead, shared: args.sharedNextAction,
        now: Date.parse(dispatchContext.dispatchedAt) || Date.now(), readLaunchImpl: readStatus, logger: args.logger,
        readOptions: { hqRoot: dispatchContext.hqRoot, ledgerTarget: dispatchContext.ledgerTarget,
          ledgerDbPath: dispatchContext.ledgerDbPath, env: args.env || process.env, signal: args.signal } })
      : { shared: args.sharedNextAction };
    decisionSink.value = recovery.shared;
    const alertAudit = {};
    const result = await maybeDispatchAmaCloserAttempt({ ...args, dispatchContext, sharedNextAction: recovery.shared, alertAudit,
      observeSharedDecision: shared => { decisionSink.value = shared; },
      prMetadata: { ...args.prMetadata, prNumber: targetPrNumber,
        ...(mergeabilityUnknown ? { mergeableState: 'UNKNOWN' } : {}) },
      // Preserve the production snapshot contract through the retry wrapper.
      useLaunchSnapshot: args.useLaunchSnapshot ?? !args.readLaunchRequestStatusImpl,
      readLaunchRequestStatusImpl: async request => withLiveLaunchRetry(await readStatus({ ...request, includeRetryChain: true })),
      cleanupScratchImpl: (record, logger) => {
        if (record?.repo !== targetRepo || Number(record?.prNumber) !== Number(targetPrNumber)) {
          cleanupHammerScratchDir(record, logger, { rootDir: dispatchContext?.rootDir,
            processKillImpl: args.processKillImpl });
        } else if (record?.scratchDir) pendingCleanup.set(record.scratchDir, { record, logger });
      },
    });
    if (alertAudit.delivery) result.alertDelivery = alertAudit.delivery;
    if (recovery.closureRecovery) result.closureRecovery = recovery.closureRecovery;
    preservePredecessor = ['dispatch-retry-live', 'existing-dispatch-unknown'].includes(result.reason)
      || result.preservePredecessorArtifacts === true;
    admissionCompleted = true;
    if (!result.dispatched && dispatchContext?.rootDir && drainIdentity.headSha
      && (result.inFlight || ['lease-held', 'ama-closer-launch-in-progress', 'dispatch-retry-chain-unreadable',
        'dispatch-retry-live', 'closer-lease-held-by-other-process', 'hammer-closer-in-flight'].includes(result.reason)
        || result.reason?.startsWith('existing-dispatch-') || result.reason?.startsWith('dispatch-status-')
        || result.reason?.startsWith('in-flight:'))) {
      const lease = readAmaCloserLease(dispatchContext.rootDir, drainIdentity);
      if (lease?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL) {
        result.closureBlocker = lease.terminalOutcome === 'succeeded'
          ? `terminal lease from launch ${lease.lrqId || 'unknown'} records succeeded`
          : `terminal lease from launch ${lease.lrqId || 'unknown'} still live or unproven (${lease.terminalOutcome})`;
        result.existingLease = lease;
      }
    }
    return bindClosureNextAction(result, decisionSink.value);
  } finally {
    // Interrupted admission cannot prove that predecessor ownership ended.
    for (const { record, logger } of admissionCompleted ? pendingCleanup.values() : []) {
      const predecessor = record.repo === targetRepo
        && Number(record.prNumber) === Number(targetPrNumber);
      if (!preservePredecessor || !predecessor) cleanupHammerScratchDir(record, logger,
        { rootDir: dispatchContext?.rootDir, processKillImpl: args.processKillImpl });
    }
  }
}

async function maybeDispatchAmaCloserAttempt({
  alertAudit,
  sharedNextAction = null,
  observeSharedDecision = () => {},
  cleanupScratchImpl,
  reviewState,
  prMetadata,
  cfg,
  options,
  dispatchContext,
  execFileImpl = execFileAsync,
  processKillImpl = process.kill,
  processExecFileImpl,
  readWorkerDispatchFilesImpl = readWorkerDispatchFiles,
  readWorkerObservationImpl = readWorkerObservation,
  readLatestWorkerRunStatusImpl = readLatestWorkerRunStatusFromLedgerAsync,
  observeCloserBacklogImpl = observeCloserBacklog,
  readTemplateImpl = null,
  writeFileImpl = null,
  readBuildCompletionProducerEvidenceImpl = readBuildCompletionProducerEvidenceAsync,
  readBuildCompletionSignalForPrImpl = readBuildCompletionSignalForPrAsync,
  readExecutionVerdictsImpl = readExecutionVerdictsFromLedgerAsync,
  readLaunchRequestStatusImpl = readLaunchRequestStatusFromLedgerDefault,
  useLaunchSnapshot = true,
  readLaunchRequestSnapshotImpl = readLaunchRequestSnapshotFromLedgerAsync,
  resolveCloserDispatchHarnessImpl = resolveCloserDispatchHarness,
  resolveOsgRemediatorRouteImpl = resolveOsgRemediatorRoute,
  attemptDaemonCleanMergeImpl = attemptDaemonCleanMerge,
  acquireMergeLeaseImpl = acquireMergeLease,
  releaseMergeLeaseImpl = releaseMergeLease,
  readPullRequestStateImpl = readAmaCloserPullRequestStateAsync,
  fetchPullRequestRollupImpl = fetchPullRequestRollup,
  fetchPrimaryChangeImpl = fetchPrimaryChange,
  readCloserReviewProofImpl = readCloserReviewProof,
  resolveHamTerminalRemediationEvidenceImpl = null,
  deliverAlertImpl = deliverAlert,
  settleCloserSuccessorImpl = settleCloserSuccessor,
  evaluateHammerStopHoldImpl = evaluateHammerStopHold,
  guardStackedBaseImpl = guardStackedBase,
  emitProtectivePredecessorFindingImpl = null,
  logger = console,
  env = process.env,
  operatorLabelClassificationRetryDelaysMs = [],
  signal = null,
  now = null,
}) {
  const selectShared = shared => { observeSharedDecision(shared); return shared; };
  const observeCustodyWait = ({ repo, ...wait }) => deferUnknownCloserCustody({ ...wait, repo, env,
    pageImpl: (message, options) => deliverAlertImpl(message, { ...options, env,
      event: 'ama_closer.worker_evidence_wait_exhausted', payload: { repo, prNumber: wait.prNumber } }),
    onAlertFailure: (error, identity) => {
      alertAudit.delivery = { delivered: false, reason: error?.code === 'alert-routing-unconfigured'
        ? 'alert-routing-unconfigured' : 'alert-delivery-failed' };
      try {
        logger?.warn?.(JSON.stringify({ event: 'ama.closure_alert_undelivered', ...identity, ...alertAudit.delivery }));
      } catch { /* Alert diagnostics cannot change closure authority. */ }
      return alertAudit.delivery;
    },
  });
  let releaseIntentLock;
  let markDispatchInterrupted;
  const updateDispatchRecord = (root, identity, mutate) =>
    updateAmaCloserDispatchRecord(root, identity, mutate, { cleanupScratchImpl, intentLock: releaseIntentLock });
  throwIfAborted(signal);
  // The master gate. With no operator config, this is `false` per
  // AMA-01 schema defaults and the entire path is a no-op.
  if (!cfg?.enabled) {
    return noAmaDispatch({
      dispatched: false,
      reason: 'ama-disabled',
    });
  }

  const prNumber = Number(prMetadata?.prNumber);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'invalid-pr-number',
    });
  }

  // Wake targets can identify a missing-evidence alert, but cannot supply
  // live metadata or certify a reviewed head.
  const knownReviewedHead = dispatchContext?.reviewedSha || reviewState?.headSha || null;
  const currentHead = prMetadata?.headSha || dispatchContext?.targetRemediationSha
    || dispatchContext?.headSha || sharedNextAction?.snapshot?.head || null;

  let finalHammerRetryReason = null;
  let reconciledDispatchedLease = null;
  let earlyLaunchRequestProbe = null;
  const reconciliationRoot = dispatchContext?.rootDir;
  const reconciliationRepo = dispatchContext?.repo;
  if (cfg.autonomousMergeExecutionEnabled !== false) {
    await releaseRecoveredCiInfrastructureOwner({ rootDir: reconciliationRoot,
      hqRoot: dispatchContext?.hqRoot, repo: reconciliationRepo, prNumber, prMetadata,
      reviewedSha: reviewState?.headSha, excludeContexts: [dispatchContext?.requiredGateContext].filter(Boolean),
      requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg),
      readLaunchImpl: readLaunchRequestStatusImpl, execFileImpl, env, signal, logger });
  }
  if (reconciliationRoot && reconciliationRepo) {
    let held = null;
    try { held = findLiveAmaCloserLease(reconciliationRoot, { repo: reconciliationRepo, prNumber }); }
    catch { /* Preserve admission behavior on unreadable ownership. */ }
    if (!knownReviewedHead && held?.lease.status === AMA_CLOSER_LEASE_STATUS.PENDING
      && !isReclaimablePendingAmaCloserLease(held.lease, {
        now: dispatchContext.dispatchedAt, processKillImpl,
      })) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
        inFlight: true, reason: 'closer-lease-held-by-other-process', existingLease: held.lease });
    if (held?.lease.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED && held.lease.lrqId) {
      const statusProbe = await Promise.resolve().then(() => readLaunchRequestStatusImpl({
        launchRequestId: held.lease.lrqId, rootDir: reconciliationRoot,
        hqRoot: dispatchContext.hqRoot, ledgerTarget: dispatchContext.ledgerTarget,
        ledgerDbPath: dispatchContext.ledgerDbPath, env, signal, includeRetryChain: true,
      })).catch(() => ({ ok: false }));
      earlyLaunchRequestProbe = { launchRequestId: held.lease.lrqId, probe: statusProbe };
      if (held.lease.workerId && launchRequestInFlight(statusProbe) === null) {
        // Charge the outage before admission can return lease-held. Keep the
        // receipt untouched so every subsequent tick probes the same owner.
        await observeCustodyWait({ rootDir: reconciliationRoot,
          repo: reconciliationRepo, prNumber, headSha: held.headSha,
          now: Date.parse(dispatchContext.dispatchedAt) });
        // Preserve existing closing-decision, merge-proof and retry precedence.
        // Observing the debt must not replace those independent dispositions.
      }
      if (launchRequestParked(statusProbe)) {
        const current = readAmaCloserLease(reconciliationRoot,
          { repo: reconciliationRepo, prNumber, headSha: held.headSha });
        const record = readAmaCloserDispatchRecord(reconciliationRoot,
          { repo: reconciliationRepo, prNumber, headSha: held.lease.rekeyedFromHeadSha || held.headSha });
        if (current?.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED && current.lrqId === held.lease.lrqId
          && (!record || (!isPreReceiptIntent(record) && record.launchRequestId === held.lease.lrqId))) {
          updateAmaCloserDispatchRecord(reconciliationRoot,
            { repo: reconciliationRepo, prNumber, headSha: held.lease.rekeyedFromHeadSha || held.headSha },
            current => current?.launchRequestId === held.lease.lrqId && !isPreReceiptIntent(current)
              ? { ...current, lastObservedStatus: withLiveLaunchRetry(statusProbe).row.status } : null);
          finalizeAmaCloserLeaseBestEffort({ rootDir: reconciliationRoot,
            leaseIdentity: { repo: reconciliationRepo, prNumber, headSha: held.headSha },
            terminalOutcome: 'deferred', launchRequestId: held.lease.lrqId,
            now: dispatchContext.dispatchedAt, logger, repo: reconciliationRepo, prNumber });
        }
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          reason: dispatchStatusReason(withLiveLaunchRetry(statusProbe).row.status),
          preservePredecessorArtifacts: true, launchRequestId: held.lease.lrqId });
      }
      if (statusProbe?.retryChainUnreadable) {
        logRetryChainUnreadable(logger, statusProbe, { repo: reconciliationRepo, prNumber });
        return noAmaDispatch({ dispatched: false,
          skipMergeAgent: true, reason: 'dispatch-retry-chain-unreadable' });
      }
      if (statusProbe?.liveRetryLaunchRequestId) return noAmaDispatch({ dispatched: false,
        skipMergeAgent: true, inFlight: true, reason: 'dispatch-retry-live',
        launchRequestId: held.lease.lrqId, liveRetryLaunchRequestId: statusProbe.liveRetryLaunchRequestId });
      if (!knownReviewedHead && launchRequestOwned(statusProbe) !== false) {
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          reason: launchRequestOwned(statusProbe) === true
            ? dispatchStatusReason(withLiveLaunchRetry(statusProbe).row.status)
            : 'dispatch-retry-chain-unreadable',
          launchRequestId: held.lease.lrqId, preservePredecessorArtifacts: true });
      }
      const settled = await reconcileAmaCloserLeaseAsync({ ...dispatchContext, rootDir: reconciliationRoot,
        repo: reconciliationRepo, prNumber,
        cleanupScratchImpl, now: dispatchContext.dispatchedAt, statusProbe, probedLaunchRequestId: held.lease.lrqId, logger, env, signal,
        readLaunchRequestStatusImpl, readBuildCompletionSignalForPrImpl, readBuildCompletionProducerEvidenceImpl,
        readPullRequestStateImpl });
      if (settled) reconciledDispatchedLease = readAmaCloserLease(reconciliationRoot, {
        repo: reconciliationRepo, prNumber, headSha: held.headSha,
      });
    }
  }

  if (reconciliationRoot && reconciliationRepo) {
    for (const record of readAmaCloserDispatchRecordsForPR(reconciliationRoot, { repo: reconciliationRepo, prNumber })) {
      if (!record.launchRequestId || record.state !== 'dispatched') continue;
      const recordedParked = launchRequestMeaning(record.lastObservedStatus).parked;
      const recordedOwned = launchRequestOwned({ ok: true, row: { status: record.lastObservedStatus } }) === true;
      const recordedLease = recordedOwned && !recordedParked
        ? readAmaCloserDispatchLease(reconciliationRoot, record) : null;
      // Persisting a resumed status must not lose the parked receipt's fence
      // on the next poll, including after its lease was rekeyed to a new head.
      const deferredOwner = recordedLease?.lrqId === record.launchRequestId
        && recordedLease.status === AMA_CLOSER_LEASE_STATUS.TERMINAL
        && recordedLease.terminalOutcome === 'deferred';
      if (!recordedParked && !deferredOwner && dispatchContext?.orphanRecovery?.ownerProof !== true) continue;
      const probe = earlyLaunchRequestProbe?.launchRequestId === record.launchRequestId
        ? earlyLaunchRequestProbe.probe : await Promise.resolve().then(() => readLaunchRequestStatusImpl({
          launchRequestId: record.launchRequestId, rootDir: reconciliationRoot,
          hqRoot: dispatchContext.hqRoot, ledgerTarget: dispatchContext.ledgerTarget,
          ledgerDbPath: dispatchContext.ledgerDbPath, env, signal, includeRetryChain: true,
        })).catch(() => ({ ok: false }));
      const owned = launchRequestOwned(probe);
      const observedStatus = withLiveLaunchRetry(probe)?.row?.status;
      // The record stores status only: do not discard ownership supplied by
      // wire booleans that the status spelling alone cannot represent.
      if (probe?.ok && owned !== null
        && launchRequestOwned({ ok: true, row: { status: observedStatus } }) === owned) {
        updateAmaCloserDispatchRecord(reconciliationRoot, record, current =>
          current?.launchRequestId === record.launchRequestId && current.state === record.state
            ? { ...current, lastObservedStatus: observedStatus } : null);
      }
      if (owned === true || ((recordedParked || deferredOwner)
        && (!probe?.ok || owned === null || probe.retryChainUnreadable))) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
        reason: dispatchStatusReason(owned === true ? withLiveLaunchRetry(probe).row.status : record.lastObservedStatus),
        preservePredecessorArtifacts: true, launchRequestId: record.launchRequestId });
    }
  }

  // Ownerless recovery can observe an old terminal receipt while a new launch
  // is still provisioning. Its proof never supersedes a live pending lease.
  const pendingLaunchLease = reconciliationRoot && reconciliationRepo && prMetadata?.headSha
    ? readAmaCloserLease(reconciliationRoot, {
      repo: reconciliationRepo, prNumber, headSha: prMetadata.headSha,
    }) : null;
  if (pendingLaunchLease?.status === AMA_CLOSER_LEASE_STATUS.PENDING
    && !isReclaimablePendingAmaCloserLease(pendingLaunchLease, {
      now: dispatchContext.dispatchedAt, processKillImpl,
    })) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      inFlight: true, reason: 'closer-lease-held-by-other-process', existingLease: pendingLaunchLease });
  }

  let writerAuditParseError = null;
  if (reconciliationRepo && prMetadata?.isOpen === true && prMetadata.headSha) {
    const hqRoot = dispatchContext.hqRoot || DEFAULT_HQ_ROOT;
    let hold;
    try { hold = readHammerWriterHold(hqRoot, reconciliationRepo, prNumber, prMetadata.headSha); }
    catch (error) {
      // The existing park-audit gate diagnoses corrupt JSON with its
      // certification context before any new launch or merge admission.
      if (!(error instanceof SyntaxError)) {
        const reason = 'merge-writer-audit-unreadable';
        try {
          await observeClosureWait({ rootDir: reconciliationRoot || SUBMODULE_ROOT, repo: reconciliationRepo,
            prNumber, headSha: prMetadata.headSha, waitClass: reason, immediate: true,
            reason: 'reconcile the writer audit identity against the live PR head and base ref',
            now: Date.parse(dispatchContext.dispatchedAt) || Date.now(),
            pageImpl: (message, options) => deliverAlertImpl(message, { ...options, event: 'ama_closer.merge_writer_audit_unreadable' }) });
        } catch (pageError) {
          logger?.warn?.(`[ama-closer] writer audit page delivery failed: ${pageError?.message || pageError}`);
        }
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          reason, recoveryWait: true, preservePredecessorArtifacts: true });
      }
      writerAuditParseError = error;
    }
    if (hold) {
      const rootDir = reconciliationRoot || SUBMODULE_ROOT;
      const result = { dispatched: false, skipMergeAgent: true, reason: HAMMER_WRITER_HOLD,
        recoveryWait: true, preservePredecessorArtifacts: true };
      const moved = live => /^[a-f0-9]{40}$/i.test(live?.headRefOid || '') && live.headRefOid !== prMetadata.headSha;
      const retain = live => !moved(live) && !['MERGED', 'CLOSED'].includes(live?.state)
        && !hammerWriterInputsChanged(hold, { state: live?.state, headSha: live?.headRefOid,
          baseSha: live?.baseRefOid, baseRef: live?.baseRefName });
      const now = Date.parse(dispatchContext.dispatchedAt) || Date.now();
      const observation = await observeHammerWriterHold({ rootDir, hqRoot, repo: reconciliationRepo, prNumber,
        hold, now, signal, retain, scope: 'closer', reader: () =>
          readPullRequestStateImpl({ repo: reconciliationRepo, prNumber, env, signal, includeBase: true }) });
      const { live } = observation;
      if (moved(live)) {
        // This observation invalidates the candidate, not the old writer's
        // unknown execution. Keep its evidence and wait for a fresh snapshot.
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          reason: 'merge-writer-head-superseded', candidateSuperseded: true,
          observedHeadSha: live.headRefOid, preservePredecessorArtifacts: true });
      }
      // Let the ordinary final live probe settle a closed/merged target. A
      // stale OPEN metadata snapshot must not keep it in writer backoff.
      if (retain(live) && !(writerHoldDrainElapsed(hold, now) && writerHoldOpenUnchanged(hold, live))) {
        if (readMergeLeaseHolders({ rootDir, repo: reconciliationRepo, prNumber })
          .some(lease => lease.holderHead === prMetadata.headSha)) return noAmaDispatch({ ...result, inFlight: true });
        try {
          if (!observation.paged && (!live || !Number.isFinite(Date.parse(hold.startedAt)))) {
            await pageHammerWriterHold({ rootDir, repo: reconciliationRepo, prNumber, hold, now,
              pageImpl: (message, options) => deliverAlertImpl(message, { ...options, event: 'ama_closer.merge_writer_deferred' }) });
            observation.paged = true;
          }
        } catch (error) {
          logger?.warn?.(`[ama-closer] writer handoff delivery failed: ${error?.message || error}`);
        }
        return noAmaDispatch(result);
      }
    }
  }

  // Reconcile existing custody before refusing a new launch without review provenance.
  if (!knownReviewedHead) {
    const reason = currentHead ? 'ama-reviewed-head-unavailable' : 'ama-head-unavailable';
    let evidenceWait = null;
    let alertError = null;
    try {
      evidenceWait = await observeClosureWait({
        rootDir: dispatchContext?.rootDir || SUBMODULE_ROOT,
        repo: dispatchContext?.repo, prNumber, headSha: currentHead || 'unknown-head',
        reason, waitClass: reason, immediate: true, env,
        now: Date.parse(dispatchContext?.dispatchedAt) || Date.now(),
        pageImpl: (message, alertOptions) => deliverAlertImpl(message, {
          ...alertOptions, event: 'ama_closer.ownerless',
          payload: { repo: dispatchContext?.repo, prNumber, reason },
        }),
      });
    } catch (error) {
      alertError = error?.message || String(error);
      logger?.warn?.(`[ama-closer] ${reason} alert failed: ${alertError}`);
    }
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      needsOperator: true, reason, evidenceWait, ...(alertError ? { alertError } : {}) });
  }

  if (dispatchContext?.baseBranch) {
    const baseHold = await guardStackedBaseImpl({ rootDir: dispatchContext.rootDir || SUBMODULE_ROOT,
      repo: dispatchContext.repo, prNumber, baseBranch: dispatchContext.baseBranch,
      defaultBranch: dispatchContext.defaultBranch, execFileImpl, signal, logger });
    if (baseHold) return noAmaDispatch(baseHold);
  }

  const ownerProofRecovery = dispatchContext?.orphanRecovery?.ownerProof === true
    && dispatchContext.orphanRecovery.headSha === prMetadata?.headSha;

  const custodyIdentity = { repo: dispatchContext.repo, prNumber, headSha: prMetadata.headSha };
  const custodyRoot = dispatchContext.hqRoot || DEFAULT_HQ_ROOT;
  const custodyRetryPolicy = closerInconclusiveRetryPolicy(cfg);
  if (prMetadata.isOpen === true && !prMetadata.isDraft && !isOperatorHeld(prMetadata.labels)
    && !sharedNextAction && deferredSourceRedriveEnabled(cfg)) {
    await reclaimExpiredDeferredSourceOwner({ rootDir: dispatchContext.rootDir || SUBMODULE_ROOT,
      hqRoot: custodyRoot, ...custodyIdentity, now: Date.parse(dispatchContext.dispatchedAt) || Date.now(), signal, env,
      ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath });
  }
  let custodyPending = prMetadata.isOpen === true && deferredSourceRedriveEnabled(cfg)
    && readDeferredSourceRedrive(custodyRoot, custodyIdentity, { includePublished: true });
  // CAPROUTE-01: evidence holds must be probed even when ordinary eligibility
  // would return early. Keep this result for later reconciliation in this pass.
  let evidenceStopHold = null;
  let hammerStopRelease = null;
  if (prMetadata?.isOpen === true) {
    const stop = readHammerStopForHead({
      hqRoot: dispatchContext?.hqRoot || DEFAULT_HQ_ROOT,
      repo: dispatchContext?.repo, prNumber, headSha: prMetadata?.headSha,
      reviewedSha: dispatchContext?.reviewedSha, logger,
    });
    try {
      rearmOperatorApprovedCloser(dispatchContext?.rootDir || SUBMODULE_ROOT,
        { repo: dispatchContext?.repo, prNumber }, { jobKey: reviewState.headSha,
          headSha: prMetadata.headSha, stop, prMetadata, now: dispatchContext?.dispatchedAt,
          lifetimeDispatchCeiling: cfg?.hammerLifetimeDispatchCeiling });
    } catch (error) {
      logger?.warn?.(`[ama-closer] operator approval re-arm deferred for ${dispatchContext?.repo}#${prNumber}: ${error?.message || error}`);
    }
    // GUARDREVERT-01: an unchanged deterministic terminal decision fences
    // every hammer route, including ownerless recovery and clean eligible
    // closures. Legacy transient evidence stops keep their recovery probes.
    // With no audit stop, the evaluator still retires legacy on-disk packaging holds.
    {
      const mainWaitRelease = dispatchContext?.mainWaitRelease;
      const sameMainWait = stop?.baselineFailureBase && mainWaitRelease?.action === 'release'
        && mainWaitRelease.hammerStop?.stopKey === stop.stopKey
        && mainWaitRelease.hammerStop.baselineFailureBase === stop.baselineFailureBase
        && sameFullReviewHead(mainWaitRelease.hammerStop.headSha, prMetadata.headSha);
      evidenceStopHold = sameMainWait ? mainWaitRelease : await evaluateHammerStopHoldImpl({
        sharedNextAction,
        rootDir: dispatchContext?.rootDir || SUBMODULE_ROOT,
        hqRoot: dispatchContext?.hqRoot || DEFAULT_HQ_ROOT,
        repo: dispatchContext?.repo, prNumber, headSha: prMetadata.headSha,
        reviewedSha: dispatchContext?.reviewedSha, prMetadata, reviewState,
        strictNonBlockingRemediation: cfg?.strictNonBlockingRemediation !== false,
        fetchPrimaryChangeImpl, execFileImpl, deliverAlertImpl, logger,
        excludeContexts: [dispatchContext?.requiredGateContext].filter(Boolean),
        requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg),
        now: dispatchContext?.dispatchedAt || new Date().toISOString(),
      });
      sharedNextAction = selectShared(evidenceStopHold.nextActionShared || sharedNextAction);
      if (evidenceStopHold.action === 'hold') return noAmaDispatch({ dispatched: false,
        skipMergeAgent: true, recoveryWait: true, reason: evidenceStopHold.hammerStop.baselineFailureBase
          ? WAITING_ON_MAIN
          : evidenceStopHold.hammerStop.status
          || (evidenceStopHold.hammerStop.companionWait || evidenceStopHold.hammerStop.awaitedEvent
          ? 'hammer-stop-awaiting-companion' : evidenceStopHold.hammerStop.deterministic === false
          ? HAMMER_TRANSIENT_STOP_HOLD_REASON : HAMMER_STOP_HOLD_REASON),
        hammerStop: evidenceStopHold.hammerStop, nextActionShared: sharedNextAction });
      if (evidenceStopHold.action === 'release') {
        hammerStopRelease = evidenceStopHold;
        const controls = sharedNextAction?.snapshot.observations.controls?.value;
        if (controls?.stop && [stop?.stopKey, stop?.predicate].includes(controls.stop.fingerprint)) {
          sharedNextAction = reviseClosureNextAction(sharedNextAction, { controls: {
            ...controls, stop: null,
            ...(controls.safetyRefusal?.reason === stop?.predicate ? { safetyRefusal: null } : {}),
          } });
        }
      }
    }
  }

  // Existing custody and evidence holds take precedence over new admission.
  if (prMetadata.mergeableState === 'UNKNOWN' && !(reconciliationRoot && reconciliationRepo
    && readAmaCloserDispatchRecordsForPR(reconciliationRoot, { repo: reconciliationRepo, prNumber })
      .some(record => record.launchRequestId))) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
      reason: 'pr-mergeability-unknown' });
  }

  if (ownerProofRecovery) {
    if (!prMetadata.isOpen || prMetadata.isDraft || isOperatorHeld(prMetadata.labels)) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'ownerless-live-pr-held-or-terminal' });
    }
    const owner = await probeOrphanOwnership({ rootDir: dispatchContext.rootDir,
      repo: dispatchContext.repo, prNumber, headSha: prMetadata.headSha, signal, logger,
      readStatusImpl: readLaunchRequestStatusImpl });
    if (owner.owned) return noAmaDispatch({ dispatched: false, reason: 'live-run-in-flight' });
  }

  // HAMCLOSE-07: historical launch records cannot pin a new hammer to an old
  // target. Re-derive using the same review-state/current-head inputs as the
  // orchestration path, before eligibility, identities, or prompt composition.
  const suppliedTarget = dispatchContext?.targetRemediationSha || dispatchContext?.reviewedSha;
  const suppliedRecordHead = dispatchContext?.dispatchRecordHeadSha || suppliedTarget;
  const suppliedRecord = dispatchContext?.rootDir && dispatchContext?.repo && suppliedRecordHead
    ? readAmaCloserDispatchRecord(dispatchContext.rootDir, {
      repo: dispatchContext.repo, prNumber, headSha: suppliedRecordHead,
    }) : null;
  const recordedTarget = suppliedRecord?.targetRemediationSha || suppliedRecord?.headSha;
  const staleDispatchTarget = prMetadata?.headSha && (
    (suppliedTarget && suppliedTarget !== prMetadata.headSha)
    || (recordedTarget && recordedTarget !== prMetadata.headSha)
  );
  if (staleDispatchTarget) {
    const freshReviewedSha = String(reviewState?.headSha || '').trim();
    const freshTargetSha = String(prMetadata.headSha || '').trim();
    if (!freshReviewedSha || !freshTargetSha) return noAmaDispatch({
      dispatched: false, skipMergeAgent: true, reason: 'dispatch-head-context-unavailable',
      reasons: ['stale dispatch target has no current reviewed-head binding'],
    });
    dispatchContext = { ...dispatchContext, reviewedSha: freshReviewedSha,
      targetRemediationSha: freshTargetSha,
      dispatchRecordHeadSha: dispatchContext.closerOnlyHeadDelta === true
        ? freshTargetSha : freshReviewedSha };
  }

  const eligibilityOptions = { ...(options || {}) };
  // STALECLOSER-03: the closer judges a closer-authored stale head with the same
  // predicate rescue and the hammer wake used (computed by the orchestrator).
  if (dispatchContext?.closerAuthoredStale && !eligibilityOptions.closerAuthoredStale) {
    eligibilityOptions.closerAuthoredStale = dispatchContext.closerAuthoredStale;
  }
  if (
    dispatchContext?.allowStaleReviewHeadHammerResume === true &&
    !eligibilityOptions.hamTerminalRemediation &&
    !eligibilityOptions.hamTerminalRemediationGroundTruth &&
    typeof resolveHamTerminalRemediationEvidenceImpl === 'function'
  ) {
    try {
      throwIfAborted(signal);
      const resolvedHamEvidence = await resolveHamTerminalRemediationEvidenceImpl({
        reviewState,
        prMetadata,
        repoPath: dispatchContext?.repo,
        rootDir: dispatchContext?.rootDir,
        prNumber,
        execFileImpl,
        fetchPullRequestRollupImpl,
        logger,
        signal,
        env,
      });
      throwIfAborted(signal);
      if (resolvedHamEvidence?.hamTerminalRemediation && resolvedHamEvidence?.hamTerminalRemediationGroundTruth) {
        eligibilityOptions.hamTerminalRemediation = resolvedHamEvidence.hamTerminalRemediation;
        eligibilityOptions.hamTerminalRemediationGroundTruth =
          resolvedHamEvidence.hamTerminalRemediationGroundTruth;
      }
    } catch (err) {
      throwIfAborted(signal);
      if (isTransientGhError(err)) throw err;
      logger?.warn?.(
        `[ama-closer] HAM terminal-remediation evidence resolution failed for ` +
          `${dispatchContext?.repo || 'unknown-repo'}#${prNumber}; failing closed: ` +
          `${err?.message || err}`,
      );
    }
  }

  if (prMetadata?.isOpen === false && dispatchContext?.repo) sweepOperatorLabelHolds({
    rootDir: dispatchContext.rootDir || SUBMODULE_ROOT, repo: dispatchContext.repo,
    prNumber: prMetadata.prNumber, headSha: prMetadata.headSha, closed: true,
  });

  const approvalCap = evaluateHammerRetryCap(readHammerRetryCapLedger(dispatchContext.rootDir || SUBMODULE_ROOT,
    { repo: dispatchContext.repo, prNumber }), { jobKey: reviewState.headSha,
    headSha: prMetadata.headSha, lifetimeDispatchCeiling: cfg?.hammerLifetimeDispatchCeiling });
  if (approvalCap.operatorApprovalApplied && sharedNextAction) {
    sharedNextAction = reviseClosureNextAction(sharedNextAction, { policy: {
      ...sharedNextAction.snapshot.observations.policy?.value,
      hammerCap: { headSha: prMetadata.headSha, retryExhausted: false, lifetimeExhausted: false,
        operatorApprovalApplied: true },
    } });
  }
  // The eligibility predicate is the second gate.
  if (custodyPending && [custodyPending.hold.sourceHead, custodyPending.source.redrive?.candidate].includes(prMetadata.headSha)) {
    const live = await probeAmaLivePrForMergeDispatch({ dispatchContext, execFileImpl,
      repo: custodyIdentity.repo, prNumber, signal });
    if (['MERGED', 'CLOSED'].includes(live?.state)) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, prState: live.state,
        reason: live.state === 'MERGED' ? 'target-already-merged' : 'live-pr-closed' });
    }
    if (live?.state !== 'OPEN' || live.headRefOid !== prMetadata.headSha
      || !completeDeferredSourceRedrive(custodyPending, live.headRefOid)) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
        reason: 'custody-redrive-pending' });
    }
    custodyPending = null;
  }
  if (custodyPending && isOperatorHeld(prMetadata.labels)) return noAmaDispatch({ dispatched: false,
    skipMergeAgent: true, reason: 'hold-label' });
  const custodyObservation = deferredSourceRedriveObservation(custodyPending, custodyIdentity.headSha, custodyRetryPolicy);
  if (!custodyObservation) custodyPending = null;
  if (sharedNextAction && (custodyPending || sharedNextAction.snapshot.observations.progress?.value?.custodyRedrive)) sharedNextAction = reviseClosureNextAction(sharedNextAction, { progress: {
    ...sharedNextAction.snapshot.observations.progress?.value,
    custodyRedrive: custodyObservation,
  } });
  const selectedNextAction = sharedNextAction;
  // Missing raw evidence is not proof that a previously observed refusal is
  // inapplicable. Standalone/adopted dispatchers refresh that same predicate.
  if (!eligibilityOptions.primaryChange
    && sharedNextAction?.snapshot.observations.progress?.value?.primaryChange?.ok === false) {
    eligibilityOptions.primaryChange = await fetchPrimaryChangeImpl({
      repo: dispatchContext.repo, prNumber, headSha: prMetadata.headSha,
      rootDir: dispatchContext.rootDir || SUBMODULE_ROOT,
      get: createHistoryReader({ execFileImpl, env, signal }),
    });
  }
  const verdict = isEligibleForAmaClosure(reviewState, prMetadata, cfg, eligibilityOptions);
  const mergeabilityUnknown = prMetadata.mergeableState === 'UNKNOWN';
  const decisionIdentity = { repo: dispatchContext?.repo, prNumber, headSha: prMetadata.headSha };
  const reviewHandoffLease = prMetadata.headSha
    ? readAmaCloserLease(dispatchContext.rootDir || SUBMODULE_ROOT, decisionIdentity) : null;
  // Standalone entry points build the same evidence contract. Adopted callers
  // pass their pair; no dispatch reason or worker class selects a successor.
  if (!closureDecisionMatches(sharedNextAction, decisionIdentity)) {
    const cap = evaluateHammerRetryCap(readHammerRetryCapLedger(dispatchContext.rootDir || SUBMODULE_ROOT,
      { repo: dispatchContext.repo, prNumber }), { jobKey: reviewState.headSha,
      headSha: prMetadata.headSha, lifetimeDispatchCeiling: cfg?.hammerLifetimeDispatchCeiling });
    sharedNextAction = await resolveClosureNextAction({ input: {
      reviewState, currentHead: prMetadata.headSha, lease: reviewHandoffLease,
      checks: verdict.trace.ciGreen.conclusion, retryExhausted: cap.capExhausted,
      lifetimeExhausted: cap.lifetimeCapExhausted, hammerCapRecordedAt: cap.recordedAt,
      operatorApprovalApplied: cap.operatorApprovalApplied === true,
      roundsLeft: typeof reviewState?.remediationPending === 'boolean'
        ? !terminalHammerReviewCycleExhausted(reviewState) : null,
      reviewCeilingReached: dispatchContext?.reviewCycleCapReached === true,
      closerAuthoredStale: dispatchContext?.closerAuthoredStale,
      strictMode: cfg?.strictMode !== false,
      strictNonBlockingRemediation: cfg?.strictNonBlockingRemediation !== false,
      operatorLogins: cfg?.operatorLogins, operatorLabelActorEnforcement: cfg?.operatorLabelActorEnforcement,
    }, subjectKey: `${dispatchContext.repo}#${prNumber}`, cfg,
    observedAt: dispatchContext.dispatchedAt || new Date().toISOString(),
    autonomousMergeExecutionEnabled: cfg?.autonomousMergeExecutionEnabled !== false,
    checksRollup: prMetadata.statusCheckRollup, rootDir: dispatchContext.rootDir || SUBMODULE_ROOT,
    candidate: { headSha: prMetadata.headSha, prState: prMetadata.isOpen === true ? 'OPEN' : null,
      isDraft: prMetadata.isDraft, mergeable: prMetadata.mergeableState }, labels: prMetadata.labels,
    readLaunches: reviewHandoffLease?.lrqId ? async ({ signal: readSignal, timeoutMs } = {}) => {
      const probe = earlyLaunchRequestProbe?.launchRequestId === reviewHandoffLease.lrqId
        ? earlyLaunchRequestProbe.probe : await readLaunchRequestStatusImpl({
          rootDir: dispatchContext.rootDir || SUBMODULE_ROOT,
          launchRequestId: reviewHandoffLease.lrqId, includeRetryChain: true, signal: readSignal, timeoutMs });
      return { state: probe?.ok ? 'complete' : 'unknown', value: { closer: {
        headSha: prMetadata.headSha, launchRequestId: reviewHandoffLease.lrqId,
        probe, outcome: launchRequestOwned(probe) === false ? 'no-merge' : null, retryable: true,
      } }, provenance: { sourceRef: 'closer-ledger' } };
    } : undefined });
  }
  sharedNextAction = await reconcileRepairClosureDecision(sharedNextAction, {
    rootDir: dispatchContext.rootDir || SUBMODULE_ROOT, repo: dispatchContext.repo, prNumber,
    now: Date.parse(dispatchContext.dispatchedAt) || Date.now(), logger, signal, env,
    ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath });
  sharedNextAction = reviseClosureNextAction(sharedNextAction, {
    ...(verdict.repairAdmission.ok || mergeabilityUnknown ? {} : { controls: {
      ...sharedNextAction.snapshot.observations.controls?.value,
      safetyRefusal: { deterministic: true, reason: verdict.reasons[0] },
    } }),
    reviews: { ...sharedNextAction.snapshot.observations.reviews?.value, ...reviewState,
      ...(verdict.trace.verdict.hammerAdjudication?.settled === true ? {
        verdict: 'approved', blockingFindingState: 'known',
        blockingFindingCount: verdict.trace.verdict.blockingFindings.count,
      } : {}),
    },
    ...(reviewState.remediationPending === true ? { remediation: {
      ...sharedNextAction.snapshot.observations.remediation?.value,
      // A legacy pending flag cannot create custody without durable liveness.
      job: { status: 'in_progress', live: Boolean(findActiveRemediationJob(
        dispatchContext.rootDir || SUBMODULE_ROOT, { repo: dispatchContext.repo, prNumber })),
      headSha: prMetadata.headSha },
    } } : {}),
    progress: { ...sharedNextAction.snapshot.observations.progress?.value,
      primaryChange: verdict.trace.primaryChange.reversalReview ? null
        : { ...verdict.trace.primaryChange, headSha: prMetadata.headSha },
      ...(verdict.trace.hamTerminalRemediation?.ok === true ? { terminalReview: {
        validated: true, headSha: prMetadata.headSha, reviewedHeadSha: reviewState.headSha,
      } } : {}),
    },
  });
  if (custodyPending) sharedNextAction = reviseClosureNextAction(sharedNextAction, { progress: {
    ...sharedNextAction.snapshot.observations.progress?.value,
    custodyRedrive: custodyObservation,
  } });
  // R05 selects the hammer to repair this failed predicate. Preserve the
  // predicate as merge evidence, but admit the selected repair through the
  // existing structural safety, cap and lease checks below.
  const selectedPrimaryRepair = hasHammerDispatchIntent(selectedNextAction, decisionIdentity)
    && selectedNextAction.decision.reason === 'primary-change-repair'
    && hasHammerDispatchIntent(sharedNextAction, decisionIdentity)
    && sharedNextAction.decision.reason === 'primary-change-repair';
  const reviewedReversalRemediation = verdict.trace.primaryChange.reversalReview?.state === 'remediation'
    && hasHammerDispatchIntent(sharedNextAction, decisionIdentity);
  if (!verdict.trace.primaryChange.ok && !selectedPrimaryRepair && !reviewedReversalRemediation) {
    observeSharedDecision(sharedNextAction);
    const primaryChangeRepair = sharedNextAction.decision.actor === 'hammer';
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
      reason: primaryChangeRepair ? 'primary-change-repair-required' : 'gate-read-failed',
      primaryChangeRepair, needsOperator: primaryChangeRepair, reasons: verdict.reasons,
      missingEvidence: verdict.trace.primaryChange.missingEvidence,
      nextActionShared: sharedNextAction });
  }
  observeSharedDecision(sharedNextAction);
  // Report changed routing before enforcing hammer-only admission. The fresh
  // snapshot retains structural safety refusals for successor resolution.
  const mismatch = hammerDispatchMismatch(selectedNextAction, sharedNextAction, decisionIdentity, { logger });
  if (mismatch) return noAmaDispatch(mismatch);
  // UNKNOWN prevents new launches, but existing owners and certified deferral
  // queues still need observation and bounded accounting below.
  if (!verdict.repairAdmission.ok && !mergeabilityUnknown) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
    reason: 'not-eligible', reasons: verdict.reasons, eligibilityRejected: true, safetyRefusal: true, nextActionShared: sharedNextAction });
  const reviewHandoffFindings = reviewHandoffLease?.status === 'handed-to-review'
    && hasHammerDispatchIntent(sharedNextAction, decisionIdentity);
  const orphanAdmit = ownerProofRecovery;
  let queuedParkAudit = null;
  if (prMetadata?.headSha) {
    try {
      if (writerAuditParseError) throw writerAuditParseError;
      queuedParkAudit = readAmaAuditEntry(dispatchContext.hqRoot || DEFAULT_HQ_ROOT,
        dispatchContext.repo, prNumber, prMetadata.headSha);
      if (verdict.trace?.hamTerminalRemediation?.ok !== true
        && !['lane-busy', 'needs-rebase-repair'].includes(queuedParkAudit?.attempts?.at(-1)?.reason)
        && !HAMMER_RETRYABLE_READ_OUTCOMES.has(queuedParkAudit?.attempts?.at(-1)?.reason)) queuedParkAudit = null;
    } catch (error) {
      logger?.warn?.(`[ama-closer] park audit unreadable: ${error?.message || error}`);
      if (verdict.trace?.hamTerminalRemediation?.ok === true || error instanceof SyntaxError) {
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'park-audit-unreadable', needsOperator: true });
      }
    }
  }
  const queuedParkReason = queuedParkAudit?.status === 'deferred'
    ? queuedParkAudit.attempts?.at(-1)?.reason : null;
  const certifiedContentionPark = verdict.trace?.hamTerminalRemediation?.ok === true
    && !HAMMER_RETRYABLE_READ_OUTCOMES.has(queuedParkReason)
    && AMA_CLOSER_RETRYABLE_DEFERRAL_REASONS.has(queuedParkReason);
  // Certification and parking are execution evidence. The shared workflow
  // determines whether this attempt observes, resumes the daemon, or repairs.
  const repairCertifiedPark = certifiedContentionPark && hasHammerDispatchIntent(sharedNextAction, decisionIdentity);
  const daemonOwned = sharedNextAction.decision.action === 'daemon-merge'
    && sharedNextAction.decision.actor === 'daemon' && sharedNextAction.decision.queue?.intent === 'daemon';
  const resumeCertifiedPark = certifiedContentionPark && daemonOwned;
  const forceHammerTerminalRemediationPrompt = hasHammerDispatchIntent(sharedNextAction, decisionIdentity);

  // Compose the prompt body. Template loaded from disk via DI so
  // tests can pass a literal.
  const workerClass = String(cfg?.workerClass || 'hammer');
  // SPEC §1.1.1: the HAM terminal-remediation prompt is reserved for closures
  // that actually have findings to remediate. With `hammer` now the default
  // worker class, gating purely on `workerClass === 'hammer'` would route every
  // clean closure through the terminal-remediation mandate. Require both the
  // hammer worker class AND a closure that genuinely needs terminal remediation;
  // otherwise this route declines and lets the daemon clean path own the tick.
  // eligibility misses force the terminal prompt because that worker is being
  // launched to repair findings, mergeability, or CI before merge.
  // Whether this closure has STANDING FINDINGS the hammer must remediate in code
  // (blocking/non-blocking findings, HAM terminal-remediation evidence, or a
  // final-hammer findings-gate waiver). Forced eligibility misses also select
  // the HAM terminal-remediation prompt, so dispatch priority below keys off the
  // final prompt decision rather than this narrower finding-only predicate.
  const closureRemediatesFindings = amaClosureNeedsTerminalRemediation(verdict);
  const useHammerTerminalRemediationPrompt =
    isHammerWorkerClass(workerClass) && (
      forceHammerTerminalRemediationPrompt ||
      closureRemediatesFindings
    );
  const currentHeadFinalHammerTerminalRemediation =
    useHammerTerminalRemediationPrompt &&
    isHammerWorkerClass(workerClass) &&
    reviewState?.reviewCycleExhausted === true;
  const validatedHamTerminalRemediation =
    verdict?.trace?.hamTerminalRemediation?.ok === true && !repairCertifiedPark;
  // Recognition must survive R07: terminal reconciliation still owes the cap page.
  const strictExactHeadHammerFindings = cfg?.strictMode !== false
    && sameFullReviewHead(reviewState.headSha, prMetadata.headSha) && !isDaemonMergeReviewAllowed(reviewState, cfg);
  const templatePath = dispatchContext.templatePath || HAMMER_TEMPLATE_PATH;
  const templateBody = readTemplateImpl
    ? readTemplateImpl(templatePath)
    : readFileSync(templatePath, 'utf8');

  const repo = dispatchContext.repo;
  const reviewedHead = dispatchContext.reviewedSha || reviewState.headSha || null;
  const reviewedSha = reviewedHead;
  const targetRemediationSha = custodyPending ? prMetadata.headSha : dispatchContext.targetRemediationSha || reviewedSha;
  const headAdvancedDuringDispatch =
    Boolean(reviewedSha && targetRemediationSha && reviewedSha !== targetRemediationSha);
  const dispatchRecordHeadSha = dispatchContext.dispatchRecordHeadSha || targetRemediationSha;
  let dispatchReason = dispatchContext.dispatchReason || null;
  const mergeMethod = String(cfg.mergeMethod || 'squash').toLowerCase();
  const rootDir = dispatchContext.rootDir || SUBMODULE_ROOT;
  const baseBranch = String(
    dispatchContext.baseBranch ||
    prMetadata?.baseBranch ||
    prMetadata?.baseRefName ||
    prMetadata?.baseRef?.name ||
    '',
  ).trim();

  const existingLeaseIdentity = { repo, prNumber, headSha: reviewedSha };
  const leaseIdentity = {
    repo,
    prNumber,
    headSha: headAdvancedDuringDispatch ? targetRemediationSha : reviewedSha,
  };
  const hqRoot = dispatchContext.hqRoot || DEFAULT_HQ_ROOT;
  const authoritativeReviewerLogins = Array.isArray(dispatchContext.authoritativeReviewerLogins)
    ? dispatchContext.authoritativeReviewerLogins
    : [];
  const promptDir = dispatchContext.promptDir || amaCloserPromptDir(rootDir);
  const hostIdentity = dispatchContext.hqOwnerUser ? {ownerUser: dispatchContext.hqOwnerUser}
    : readHostIdentitySync({hqRoot, env, signal, deadlineMs: dispatchContext.deadlineMs});
  const ownerUser = hostIdentity.ownerUser;
  if (!ownerUser && ['timeout', 'spawn-failure', 'unavailable'].includes(hostIdentity.reason)) {
    const reason = `host-identity-${hostIdentity.reason}`;
    logger.log?.(`[ama-closer] deferred ${repo}#${prNumber}: ${reason}`);
    return noAmaDispatch({dispatched: false, skipMergeAgent: true, recoveryWait: true,
      retryable: true, preservePredecessorArtifacts: true, reason});
  }
  if (!ownerUser) {
    throw new Error(`AMA audit bootstrap refused: HQ ownerUser is unavailable for ${hqRoot} (host-identity-${hostIdentity.reason})`);
  }
  const auditPath = amaAuditFilePath(hqRoot, repo, prNumber, reviewedSha);
  const auditRef = amaAuditTraceRef(repo, prNumber, reviewedSha);
  const bootstrapEligibilityReasons = buildBootstrapEligibilityReasons({
    reviewState,
    prMetadata,
    verdict,
    dispatchContext,
  });
  const amaTrailers = composeAmaTrailers({
    workerClass,
    reviewerFamily: dispatchContext.reviewedBy,
    riskClass: dispatchContext.riskClass,
    eligibilityReason: summarizeEligibilityReason(bootstrapEligibilityReasons),
    auditRef,
    closedBy: undefined,
  });
  let prTenure;
  try {
    prTenure = await readPrTenure({ repo, prNumber, rootDir, env, signal });
  } catch {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
      retryable: true, preservePredecessorArtifacts: true, reason: 'tenure-evidence-unavailable' });
  }
  const promptInputs = {
    tenureId: prTenure?.tenureId,
    prUrl: dispatchContext.prUrl,
    repo,
    prNumber,
    reviewedSha,
    targetRemediationSha,
    riskClass: dispatchContext.riskClass,
    mergeMethod,
    requiredGateContext: dispatchContext.requiredGateContext,
    auditPath,
    hqRoot,
    rootDir,
    hqOwnerUser: ownerUser || 'unknown',
    reviewedBy: dispatchContext.reviewedBy,
    reviewer: dispatchContext.reviewer,
    dispatchedAt: dispatchContext.dispatchedAt,
    amaTrailers,
    templateBody,
    // Allocated only once the dispatch lease is acquired, below.
    scratchDir: '<<RUN_DIR>>',
    strictNonBlockingRemediation: cfg?.strictNonBlockingRemediation !== false,
    // Forward the dispatch-time final-hammer observation only as context; the
    // closer's ama-check invocation recomputes exhaustion from the current
    // follow-up ledger before it honors any waiver.
    reviewCycleExhausted: terminalHammerReviewCycleExhausted(reviewState),
  };
  const queueCloser = dispatchContext.queueCloserPrepared;
  // MRQ-21: a queue-v2 lane runs the same hammer. Its close controller ends
  // at the attested head and hands off; the executor owns CI and the merge.
  let prompt = composeCloserPrompt(promptInputs);
  if (reviewState?.operatorLabelFindings?.gated?.length) {
    prompt += operatorGatedRemediationInstructions('', reviewState.operatorLabelFindings);
  }

  const hammerOwnerRoute = hammerOwnerRouteOf(dispatchContext);
  if (hammerOwnerRoute === 'review-cycle-cap' && useHammerTerminalRemediationPrompt) {
    prompt += composeReviewCycleCapHammerPrompt({ reviewedSha, targetRemediationSha,
      cap: dispatchContext.reviewCycleCap, history: dispatchContext.reviewCycleHistory });
  }
  if (hammerOwnerRoute === 'ci-blocked' && useHammerTerminalRemediationPrompt) {
    prompt += composeCiBlockedHammerPrompt({ reviewedSha, targetRemediationSha,
      failedChecks: dispatchContext.ciFailedChecks });
  }
  if (orphanAdmit && useHammerTerminalRemediationPrompt) prompt += '\nREMORPHAN-01 owner-of-last-resort pass: rebase, remediate all current findings, validate CI, and merge only under your own lease with every ordinary merge predicate satisfied. Primary-line edits require per-finding Reversal-Authorized-By trailers in the HAMINTENT-03 format described above, verified required-guard reversal authority as described above, or restoration of the reverted lines. If the closer-authored head cannot be re-certified, use the exact-head re-review path; never waive primary-change or CI gates.\n';

  // CLOSERGATES-01: a previous hammer pushed and validated this exact head,
  // then exhausted a transient closure gate. This launch runs only the closure
  // gates and the merge. A moved head has no receipt (the audit is per head).
  const closureResume = !queueCloser && isHammerWorkerClass(workerClass)
    ? readClosureResume({ hqRoot, repo, prNumber, headSha: targetRemediationSha }) : null;
  if (closureResume) prompt += composeClosureResumePrompt(closureResume);

  const reviewedHeadDispatchIdentity = { repo, prNumber, headSha: dispatchRecordHeadSha };
  const targetDispatchIdentity = { repo, prNumber, headSha: targetRemediationSha };
  const auditIdentity = { repo, prNumber, headSha: reviewedSha };
  const targetAuditIdentity = { repo, prNumber, headSha: targetRemediationSha };
  const hqPath = resolveCloserHqPath(dispatchContext, env);
  const hqProject = dispatchContext.hqProject || DEFAULT_PROJECT;
  const reviewedHeadRecord = readAmaCloserDispatchRecord(rootDir, reviewedHeadDispatchIdentity);
  // HAMBG-02: reconcile this review series' newest hammer launch, not only the
  // record at the reviewed head. See selectNewerHammerLaunchRecord.
  const newerLaunchRecord = selectNewerHammerLaunchRecord(
    listAmaCloserDispatchRecordsForPr(rootDir, { repo, prNumber }),
    { reviewedSha, reviewedHeadSha: dispatchRecordHeadSha, reviewedHeadRecord },
  );
  let existingDispatchIdentity = newerLaunchRecord
    ? { repo, prNumber, headSha: newerLaunchRecord.headSha }
    : reviewedHeadDispatchIdentity;
  let existingRecord = ownerProofRecovery || reviewHandoffFindings ? null : newerLaunchRecord || reviewedHeadRecord;
  // Advanced-head refusals retain a pointer, never the ancestor's launch IDs.
  // Resolve ownership before liveness, cleanup and refusal probes use the record.
  const retryOwnerHeads = new Set([existingDispatchIdentity.headSha]);
  while (existingRecord && !existingRecord.launchRequestId && existingRecord.retryOwnerHeadSha
    && !retryOwnerHeads.has(existingRecord.retryOwnerHeadSha)) {
    const identity = { repo, prNumber, headSha: existingRecord.retryOwnerHeadSha };
    retryOwnerHeads.add(identity.headSha);
    const owner = readAmaCloserDispatchRecord(rootDir, identity);
    if (!owner) break;
    existingRecord = owner;
    existingDispatchIdentity = identity;
  }
  if (existingRecord && !existingRecord.launchRequestId && !existingRecord.dispatchId
    && existingRecord.headSha === targetRemediationSha && isZeroOutputRefusal(existingRecord.lastError)) {
    return noAmaDispatch(await escalateZeroOutputRefusal({
      record: existingRecord, repo, prNumber, headSha: targetRemediationSha,
      persistImpl: next => updateDispatchRecord(rootDir, existingDispatchIdentity, current => (
        current && !current.launchRequestId && !current.dispatchId && isZeroOutputRefusal(current.lastError)
          ? { ...current, ...next } : null
      )),
      deliverAlertImpl, logger, now: dispatchContext.dispatchedAt,
    }));
  }
  if (existingRecord && !existingRecord.launchRequestId && !existingRecord.dispatchId) {
    const refusal = dispatchConfigurationRefusal(existingRecord.lastError);
    if (refusal) {
      if (existingRecord.state !== 'dispatch-configuration-refused') {
        existingRecord = updateDispatchRecord(rootDir, existingDispatchIdentity, current => ({
          ...current, state: 'dispatch-configuration-refused',
          closureBlocker: `dispatch-configuration-refused:${refusal}`, lastFailureTransient: false,
          prelaunchRefusalSlowRetry: null,
        }));
      }
      await pageDispatchConfigurationRefusal({ rootDir, repo, refusal, deliverAlertImpl, logger,
        now: dispatchContext.dispatchedAt });
      const age = amaCloserRecordAgeMs(existingRecord, { now: dispatchContext.dispatchedAt });
      if (age !== null && age < amaCloserPendingLeaseReclaimAgeMs(existingRecord)) {
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true, needsOperator: true,
          reason: `dispatch-configuration-refused:${refusal}`,
          retryAfterMs: amaCloserPendingLeaseReclaimAgeMs(existingRecord) - age });
      }
    }
  }
  if (ownerProofRecovery) logger?.info?.(`OWNERPROOF-01 setting aside historical closer dispatch and retry state for ${repo} PR ${prNumber}@${prMetadata.headSha}`);
  let existingRecordLeaseIdentity = {
    repo,
    prNumber,
    headSha: existingRecord?.headSha || dispatchRecordHeadSha || reviewedSha,
  };
  let existingDispatchLeaseIdentity = existingRecord ? existingRecordLeaseIdentity : existingLeaseIdentity;
  const existingDispatchHeadAdvanced = Boolean(
    existingRecord?.headSha
    && targetRemediationSha
    && existingRecord.headSha !== targetRemediationSha
  );
  const targetRecord = existingDispatchHeadAdvanced
    ? readAmaCloserDispatchRecord(rootDir, targetDispatchIdentity)
    : existingRecord;
  let workerId = isHammerWorkerClass(workerClass)
    ? hammerCloserWorkerIdFromRecord(
      prNumber,
      targetRecord,
      targetRemediationSha || dispatchRecordHeadSha || reviewedSha,
    )
    : null;
  let existingLeaseBeforeDispatch = ownerProofRecovery ? null : readAmaCloserLease(rootDir, existingDispatchLeaseIdentity);
  let targetLeaseBeforeDispatch = leaseIdentity.headSha !== existingDispatchLeaseIdentity.headSha
    ? readAmaCloserLease(rootDir, leaseIdentity)
    : null;
  const reviewedHeadAuditTerminalOutcome = readAmaAuditTerminalOutcome(hqRoot, auditIdentity);
  const targetHeadAuditTerminalOutcome = headAdvancedDuringDispatch
    ? readAmaAuditTerminalOutcome(hqRoot, targetAuditIdentity)
    : null;
  const existingRecordAudit = existingRecord?.headSha
    ? readAmaAuditEntry(hqRoot, repo, prNumber, existingRecord.headSha)
    : null;
  const existingRecordAuditTerminalOutcome = amaAuditTerminalOutcome(existingRecordAudit);
  const auditTerminalOutcome = existingRecord
    ? existingRecordAuditTerminalOutcome
    : (headAdvancedDuringDispatch ? targetHeadAuditTerminalOutcome : reviewedHeadAuditTerminalOutcome);
  const queuedHead = prMetadata?.headSha;
  const sourceAttempt = existingRecordAudit?.attempts?.at(-1);
  const sourceRetryAudit = existingRecordAudit?.status === 'deferred'
    && ['canonical-validation-deferred', UNREGISTERED_STOP_CODE].includes(sourceAttempt?.reason)
    && sourceAttempt.launchRequestId === existingRecord?.launchRequestId ? existingRecordAudit : null;
  const parkAudit = queuedParkAudit || sourceRetryAudit;
  const parkAttempt = parkAudit?.attempts?.at(-1);
  const parkReason = parkAttempt?.reason;
  const rebaseRepairOwed = parkAudit?.status === 'deferred' && parkReason === 'needs-rebase-repair'
    && prMetadata.mergeableState === 'CONFLICTING' && parkAttempt.continuation?.headSha === queuedHead
    && parkAttempt.continuation?.kind === 'redrive' && parkAttempt.continuation?.owner === 'closure-sweep'
    && Boolean(existingRecord?.launchRequestId) && parkAttempt.launchRequestId === existingRecord.launchRequestId;
  const deferredPark = existingRecord?.dispatchReason !== 'custody-redrive' && parkAudit?.status === 'deferred'
    && AMA_CLOSER_RETRYABLE_DEFERRAL_REASONS.has(parkReason)
    && (!parkAttempt?.launchRequestId || parkAttempt.launchRequestId === existingRecord?.launchRequestId)
    && Date.parse(parkAttempt?.startedAt) >= Date.parse(existingRecord?.dispatchedAt);
  const infrastructureReadPark = deferredPark && HAMMER_RETRYABLE_READ_OUTCOMES.has(parkReason);
  const chargedWriterRefusal = deferredPark && ['legacy-writer-timeout', 'legacy-writer-preflight-refused'].includes(parkReason)
    && (parkAttempt.mergeWriter?.write === 'not-invoked' ||
      (parkAttempt.mergeWriter?.write === 'rejected' && parkAttempt.mergeWriter?.reason === 'stale-credential-rejected'));
  const certifiedPark = resumeCertifiedPark && deferredPark;
  const laneBusyPark = deferredPark && parkReason === 'lane-busy';
  if (!ownerProofRecovery && certifiedContentionPark && (!existingRecord || !existingRecord.launchRequestId)) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      reason: 'current-head-ham-terminal-remediation-needs-operator', needsOperator: true });
  }
  let parkLedger = null;
  // A later authoritative cancellation/ownership loss must not borrow an
  // earlier read-abort refund. Unknown or live launch state keeps custody.
  const infrastructureAbortProbe = infrastructureReadPark && existingRecord?.launchRequestId
    ? await Promise.resolve().then(() => readLaunchRequestStatusImpl({
      launchRequestId: existingRecord.launchRequestId, rootDir, hqRoot,
      ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath,
      env, signal, includeRetryChain: true,
    })).catch(() => ({ ok: false })) : null;
  const endedReadAbort = infrastructureAbortProbe?.ok
    && !infrastructureAbortProbe.retryChainUnreadable && !infrastructureAbortProbe.liveRetryLaunchRequestId
    && (!infrastructureAbortProbe.row?.ticket_ref
      || isAmaHammerLaunchTicket(infrastructureAbortProbe.row.ticket_ref, prNumber))
    && ['succeeded', 'failed'].includes(infrastructureAbortProbe.row?.status);
  const validationPark = parkReason === 'canonical-validation-deferred';
  const pacedReadPark = validationPark || parkReason === UNREGISTERED_STOP_CODE;
  let pacedRetryHead = existingRecord?.headSha;
  // A live-head audit can describe an unpushed repair. Move its retry only
  // when the ended run also recorded publication of that exact head.
  if (pacedReadPark && endedReadAbort && queuedHead !== pacedRetryHead
    && parkAudit === queuedParkAudit && parkAttempt.launchRequestId === existingRecord.launchRequestId) {
    const { pushedHeadSha } = hammerNoMergeDetails({ hqRoot, launchRequestId: existingRecord.launchRequestId,
      runId: infrastructureAbortProbe.row.run_id || existingRecord.workerRunId });
    if (pushedHeadSha === queuedHead) pacedRetryHead = queuedHead;
  }
  if (chargedWriterRefusal && !endedReadAbort) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'dispatch-status-unknown',
      recoveryWait: true, preservePredecessorArtifacts: true });
  } else if (deferredPark && existingRecord?.launchRequestId && (!infrastructureReadPark || endedReadAbort)) {
    if (HAMMER_CLOSER_FAULTS.has(parkReason)) {
      const refund = refundCloserSelfError(rootDir, { repo, prNumber }, {
        jobKey: reviewedSha, headSha: existingRecord.headSha,
        launchRequestId: existingRecord.launchRequestId, now: dispatchContext.dispatchedAt,
      });
      if (!refund.refunded && refund.reason !== 'already-refunded') {
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          reason: 'closer-self-error-refund-unavailable', recoveryWait: true });
      }
      existingRecord = updateDispatchRecord(rootDir, existingDispatchIdentity, current => {
        if (current?.launchRequestId !== existingRecord.launchRequestId
          || current.selfErrorRefundedLaunchRequestId === existingRecord.launchRequestId) return null;
        return { ...current, selfErrorRefundedLaunchRequestId: existingRecord.launchRequestId,
          unexecutedRefundCount: Number(current.unexecutedRefundCount || 0) + 1 };
      }) || existingRecord;
      const backoff = await ownInconclusiveCloserRetry({ rootDir, hqRoot, repo, prNumber, headSha: existingRecord.headSha,
        launchRequestId: existingRecord.launchRequestId, reason: parkReason, cfg,
        now: dispatchContext.dispatchedAt, deliverAlertImpl, logger });
      if (backoff) {
        finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: `retryable-${parkReason}`, launchRequestId: existingRecord.launchRequestId,
          now: dispatchContext.dispatchedAt, logger, repo, prNumber });
        return backoff;
      }
    }
    parkLedger = deferHammerRetryDispatch(rootDir, { repo, prNumber }, {
      jobKey: reviewedSha, headSha: existingRecord.headSha,
      retainCharge: chargedWriterRefusal,
      // Lane-lock contention issued no merge; reuse the lease-wait refund so
      // repeated busy passes cannot consume the failure or lifetime budget.
      laneBusy: parkReason === 'lane-busy', laneBusyHeadSha: prMetadata.headSha,
      leaseWaitExhausted: parkReason === 'lane-busy'
        || (infrastructureReadPark && !chargedWriterRefusal)
        || (parkReason === 'merge-lease-timeout' && parkAttempt?.leaseWaitExhausted === true),
      launchRequestId: existingRecord.launchRequestId, now: dispatchContext.dispatchedAt,
      ...(parkReason === 'overload-deferred' ? { overloadEvidence: parkAttempt.overloadEvidence } : {}),
    });
    if (infrastructureReadPark) logAmaCloserDispatchEvent(logger, 'ama_closer.hammer_ended_without_merge', {
      repo, prNumber, headSha: queuedHead, launchRequestId: existingRecord.launchRequestId,
      outcome: 'no-merge', retryable: true, phaseOutcome: classifyHammerExit(parkReason), lastPhase: parkReason,
    });
    // The read-abort fast path bypasses ordinary ended-launch accounting.
    // Record deferred validation and unknown stops with the retry owner here.
    if ((parkLedger && validationPark) || parkReason === UNREGISTERED_STOP_CODE) {
      const backoff = await ownInconclusiveCloserRetry({ rootDir, hqRoot, repo, prNumber,
        headSha: pacedRetryHead, currentHeadSha: queuedHead,
        sourcePublished: pacedRetryHead !== existingRecord.headSha, launchRequestId: existingRecord.launchRequestId,
        reason: parkReason, cfg, now: dispatchContext.dispatchedAt, deliverAlertImpl, logger });
      if (backoff) {
        finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: `retryable-${parkReason}`, launchRequestId: existingRecord.launchRequestId,
          now: dispatchContext.dispatchedAt, logger, repo, prNumber });
        return backoff;
      }
    }
  }
  if ((certifiedPark || chargedWriterRefusal) && !parkLedger) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      reason: 'hammer-deferral-ledger-unavailable', needsOperator: true });
  }
  // Keep contention refundable, but bound worker launch cadence and surface
  // repeated same-head contention through the existing durable page receipt.
  if (laneBusyPark && parkLedger?.laneBusyDeferral?.launches.length >= 3) {
    try {
      await observeClosureWait({ rootDir, repo, prNumber, headSha: parkLedger.laneBusyDeferral.headSha,
        reason: 'repeated legacy lane-busy launches (3 or more on this head)',
        waitClass: 'lane-busy', immediate: true, now: Date.parse(dispatchContext.dispatchedAt),
        pageImpl: message => deliverAlertImpl(message, { event: 'ama_closer.lane_busy_repeated',
          payload: { repo, prNumber, headSha: parkLedger.laneBusyDeferral.headSha } }) });
    } catch (error) {
      logger?.warn?.(`[ama-closer] lane-busy alert failed; retry next pass: ${error?.message || error}`);
    }
  }
  const parkAppliesToLiveHead = !pacedReadPark || pacedRetryHead === queuedHead;
  if (deferredPark && parkLedger
    && (parkLedger.overloadDeferral || (parkAppliesToLiveHead && (!certifiedPark || laneBusyPark)))) {
    const { expired, backoff } = evaluateHammerDeferralQueue(parkLedger, dispatchContext.dispatchedAt);
    if (expired || backoff) {
      const overloadExhausted = expired && parkLedger.overloadDeferral?.overloadAlert;
      if (overloadExhausted) {
        try { await observeClosureWait({ rootDir, repo, prNumber, headSha: queuedHead,
          reason: `host-overload: retry budget exhausted; releasing ownership; ${JSON.stringify(parkLedger.overloadDeferral.evidence)}`,
          waitClass: 'overload-exhausted', immediate: true, now: Date.parse(dispatchContext.dispatchedAt),
          pageImpl: message => deliverAlertImpl(message, { event: 'ama_closer.host_overload',
            payload: { alertKey: 'host-overload', repo, prNumber,
              evidence: parkLedger.overloadDeferral.evidence } }) });
          parkLedger = releaseHammerOverloadDeferral(rootDir, { repo, prNumber });
        }
        catch (error) {
          logger?.warn?.(`[ama-closer] overload release unavailable: ${error?.message || error}`);
          return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
            reason: 'overload-release-pending', recoveryWait: true });
        }
      }
      if (!overloadExhausted) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
        reason: parkLedger.overloadDeferral ? 'overload-deferred'
          : expired ? 'hammer-deferral-budget-exhausted' : 'hammer-deferral-backoff',
        recoveryWait: !expired, needsOperator: expired });
    }
  }
  // HAMBG-02: a lease rekeyed onto the head the recorded hammer pushed is that
  // hammer's own lease. Answering `closer-lease-held-by-other-process` for it
  // kept adversarial-review#1178 parked for 30 minutes after its hammer had
  // exited. Treat it as the record's lease so the launch's status decides.
  if (isLeaseOfRecordedLaunch(targetLeaseBeforeDispatch, existingRecord)) {
    existingRecordLeaseIdentity = { ...leaseIdentity };
    existingDispatchLeaseIdentity = existingRecordLeaseIdentity;
    existingLeaseBeforeDispatch = targetLeaseBeforeDispatch;
    targetLeaseBeforeDispatch = null;
  }
  let prefetchedLaunchRequestProbe = infrastructureAbortProbe
    || (earlyLaunchRequestProbe && earlyLaunchRequestProbe.launchRequestId === existingRecord?.launchRequestId
      ? earlyLaunchRequestProbe.probe : null);
  const probeRecordedLaunch = launchRequestId => Promise.resolve().then(() => readLaunchRequestStatusImpl({
    launchRequestId, rootDir, hqRoot, ledgerTarget: dispatchContext.ledgerTarget,
    ledgerDbPath: dispatchContext.ledgerDbPath, env, signal, includeRetryChain: true,
  })).catch(() => ({ ok: false }));
  if (existingRecord?.launchRequestId) {
    prefetchedLaunchRequestProbe ||= await probeRecordedLaunch(existingRecord.launchRequestId);
    const probe = prefetchedLaunchRequestProbe;
    if (launchRequestQuotaResumePending(probe)) return noAmaDispatch({
      dispatched: false, skipMergeAgent: true, inFlight: true,
      reason: 'dispatch-quota-resume-pending', preservePredecessorArtifacts: true,
      launchRequestId: existingRecord.launchRequestId,
    });
    if (launchRequestParked(probe)) {
      updateAmaCloserDispatchRecord(rootDir, existingDispatchIdentity, current =>
        current?.launchRequestId === existingRecord.launchRequestId && current.state === existingRecord.state
          ? { ...current, lastObservedStatus: withLiveLaunchRetry(probe).row.status } : null);
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
        reason: dispatchStatusReason(withLiveLaunchRetry(probe).row.status),
        preservePredecessorArtifacts: true, launchRequestId: existingRecord.launchRequestId });
    }
    if (probe?.retryChainUnreadable) {
      logRetryChainUnreadable(logger, probe, { repo, prNumber });
      return noAmaDispatch({ dispatched: false,
        skipMergeAgent: true, reason: 'dispatch-retry-chain-unreadable' });
    }
    if (probe?.liveRetryLaunchRequestId) return noAmaDispatch({ dispatched: false,
      skipMergeAgent: true, inFlight: true, reason: 'dispatch-retry-live',
      launchRequestId: existingRecord.launchRequestId, liveRetryLaunchRequestId: probe.liveRetryLaunchRequestId });
    if (probe?.ok && probe.row?.ticket_ref && !isAmaHammerLaunchTicket(probe.row.ticket_ref, prNumber)) {
      retireForeignCloserLaunch({ rootDir, repo, prNumber, identity: existingDispatchIdentity,
        record: existingRecord, launchRequestId: existingRecord.launchRequestId,
        now: dispatchContext.dispatchedAt, logger });
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'non-hammer-launch-not-adopted' });
    }
  }
  // Use the reservation's head even when generic retry handling follows a
  // different head's launch. A replacement key cannot charge the old slot.
  const redrive = custodyPending?.source?.redrive;
  const custodyRecord = redrive?.unsettled && (existingRecord?.headSha === custodyIdentity.headSha
    ? existingRecord : readAmaCloserDispatchRecord(rootDir, custodyIdentity));
  const orphanedReservation = custodyRecord && redrive.reservationId !== custodyRecord.dispatchIdempotencyKey;
  const custodyProbe = custodyRecord?.launchRequestId && (custodyRecord === existingRecord
    ? prefetchedLaunchRequestProbe : await probeRecordedLaunch(custodyRecord.launchRequestId));
  const receiptlessCustodySettled = custodyRecord?.state && !isPreReceiptIntent(custodyRecord)
    && (!orphanedReservation || (!custodyRecord.dispatchId && !custodyRecord.retryOwnerHeadSha
      && custodyRecord.state !== 'dispatched'));
  const custodyLaunchSettled = launchRequestOwned(custodyProbe) === false
    && (!orphanedReservation || custodyProbe?.row?.identity_ambiguous !== true);
  if (custodyRecord && (orphanedReservation || custodyRecord.dispatchReason === 'custody-redrive')
    && (custodyRecord.launchRequestId ? custodyLaunchSettled : receiptlessCustodySettled)) {
    let charge = false;
    if (!orphanedReservation) {
      const { launchRequestId } = custodyRecord;
      const row = custodyProbe?.row;
      const audit = custodyRecord === existingRecord ? existingRecordAudit
        : readAmaAuditEntry(hqRoot, repo, prNumber, custodyRecord.headSha);
      const audited = launchRequestId && audit?.attempts?.findLast(attempt => attempt.launchRequestId === launchRequestId);
      const { lastPhase } = hammerNoMergeDetails({ hqRoot, launchRequestId,
        runId: row?.run_id || custodyRecord.workerRunId, raw: audited?.reason });
      const stop = classifyCloserOutcome({ reason: audited?.reason || lastPhase });
      const launch = classifyCloserOutcome({ failureClass: row?.failure_class });
      // A repeat validation deferral consumes custody budget even though
      // ordinary closer routing treats it as an inconclusive infrastructure stop.
      const repeatDeferral = ['canonical-validation-deferred', DEFERRED_SOURCE_HOLD].includes(stop.reason);
      const infrastructureStop = (stop.origin === 'infrastructure' && stop.reason !== UNREGISTERED_STOP_CODE)
        || (stop.reason !== 'launch-ended' && classifyHammerExit(stop.reason) === 'lease-lost')
        || ['controller-setup-failed', 'dispatch-phase-scripts-missing'].includes(stop.reason);
      const infrastructureLaunch = ['launch', 'infrastructure'].includes(launch.origin)
        || launch.reason === 'worker-killed';
      const noConclusiveStop = stop.reason === 'controller-shell-ended' || (!audited && stop.origin === 'unknown');
      charge = repeatDeferral || !(infrastructureStop || (noConclusiveStop && infrastructureLaunch));
    }
    settleDeferredSourceRedrive(custodyPending, redrive.reservationId, { charge });
    custodyPending = readDeferredSourceRedrive(hqRoot, custodyIdentity);
    const observation = deferredSourceRedriveObservation(custodyPending, custodyIdentity.headSha, custodyRetryPolicy);
    if (!observation) {
      const held = await gateDeferredSourceCustody({ rootDir, hqRoot, repo, prNumber, headSha: custodyIdentity.headSha,
        now: dispatchContext.dispatchedAt, cfg, deliverAlertImpl, logger });
      return held || noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
        reason: 'custody-redrive-pending' });
    }
    if (Date.parse(observation.nextAttemptAt) > Date.parse(dispatchContext.dispatchedAt)) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
        reason: 'custody-redrive-backoff' });
    }
    sharedNextAction = reviseClosureNextAction(sharedNextAction, { progress: {
      ...sharedNextAction.snapshot.observations.progress?.value, custodyRedrive: observation,
    } });
  }
  if (existingRecord?.launchRequestId && isHammerWorkerClass(existingRecord.workerClass || workerClass)) {
    const reason = missingPhaseInputsOutcome(prefetchedLaunchRequestProbe, existingRecord,
      readAmaAuditEntry(hqRoot, repo, prNumber, existingRecord.headSha));
    if (reason) {
      const previousLaunch = existingRecord.launchRequestId;
      const refund = refundMissingPhaseInputsDispatch(rootDir, { repo, prNumber }, {
        launchRequestId: previousLaunch, now: dispatchContext.dispatchedAt,
      });
      if (!refund.refunded && refund.reason !== 'already-refunded') return noAmaDispatch({
        dispatched: false, skipMergeAgent: true, needsOperator: true, reason: refund.reason,
      });
      // The terminal chain proves no owner remains. Normal dispatch below
      // obtains a new lease, renders into mkdtemp, and re-proves every gate.
      finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity: existingRecordLeaseIdentity,
        terminalOutcome: 'failed-without-merge', launchRequestId: previousLaunch,
        now: dispatchContext.dispatchedAt, logger, repo, prNumber });
      existingRecord = updateDispatchRecord(rootDir, existingDispatchIdentity, current =>
        current?.launchRequestId === previousLaunch ? {
          ...current, launchRequestId: null, dispatchId: null, state: 'dispatch-failed',
          lastError: reason, previousPhaseInputsLaunchRequestId: previousLaunch,
          unexecutedRefundCount: Number(current.unexecutedRefundCount || 0) + 1,
        } : null);
      existingLeaseBeforeDispatch = readAmaCloserLease(rootDir, existingDispatchLeaseIdentity);
      prefetchedLaunchRequestProbe = null;
    }
  }
  // HAMREFUND-01: reconcile terminal launches before the stale-lease tombstone
  // path can strand them. A real closing decision and authoritative terminal PR
  // state always win, even when the harness reports a signal/host failure.
  if (existingRecord?.launchRequestId && !existingDispatchHeadAdvanced
    && isHammerWorkerClass(existingRecord.workerClass || workerClass)) {
    const probe = prefetchedLaunchRequestProbe || await Promise.resolve().then(() => readLaunchRequestStatusImpl({
      launchRequestId: existingRecord.launchRequestId,
      ledgerTarget: dispatchContext.ledgerTarget || null,
      ledgerDbPath: dispatchContext.ledgerDbPath || null,
      env: process.env, hqRoot, rootDir,
    })).catch(() => ({ ok: false, reason: 'launch-request-unreadable' }));
    prefetchedLaunchRequestProbe = probe;
    throwIfAborted(signal);
    // A terminal lease may already have been written by the worker. Persist
    // ledger terminality before retry/refund/PR evidence can return early.
    const terminalStatus = probe?.ok && isTerminalLaunchRequestStatus(probe.row)
      ? terminalCloserLaunchStatus(probe.row) : null;
    if (terminalStatus) {
      recordTerminalCloserLaunch(rootDir, existingDispatchIdentity, existingRecord.launchRequestId,
        terminalStatus, (typeof now === 'function' ? now() : now) || new Date().toISOString(), cleanupScratchImpl);
    }
    const terminal = ['failed', 'succeeded'].includes(terminalStatus);
    const verdictProbe = terminal ? await Promise.resolve().then(() => readExecutionVerdictsImpl({
      launchRequestId: existingRecord.launchRequestId,
      ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath,
      env, hqRoot, rootDir, signal,
    })).catch(() => ({ ok: false })) : null;
    const executionVerdict = verdictProbe?.ok && Array.isArray(verdictProbe.verdicts) ? verdictProbe.verdicts.find(value =>
      validNoWorkVerdict(value, existingRecord.launchRequestId)) : null;
    const reason = executionVerdict?.reason || null;
    if (reason && !auditTerminalOutcome) {
      const live = await probeAmaLivePrForMergeDispatch({ dispatchContext, execFileImpl, repo, prNumber, signal });
      const noMerge = live?.state === 'OPEN' && live.headRefOid === existingRecord.headSha
        ? await hasNoMergeAuditForCurrentHead({
          hqRoot, repo, prNumber, headSha: live.headRefOid, fetchPullRequestRollupImpl, execFileImpl,
        }) : null;
      const merged = await readMergedBuildCompletionSignalAsync({
        repo, prNumber, headSha: existingRecord.headSha, hqRoot, rootDir, env: process.env, logger,
        readBuildCompletionProducerEvidenceImpl, readBuildCompletionSignalForPrImpl,
      });
      throwIfAborted(signal);
      if (noMerge === false && isCleanMissingMergedSignal(merged)) {
        const reconciledLaunchRequestId = existingRecord.launchRequestId;
        const refund = refundUnexecutedHammerDispatch(rootDir, { repo, prNumber }, {
          jobKey: existingRecord.reviewedSha || reviewedSha,
          headSha: existingRecord.headSha, launchRequestId: existingRecord.launchRequestId,
          now: dispatchContext.dispatchedAt, executionVerdict,
          dispatchKey: existingRecord.dispatchIdempotencyKey,
        });
        if (refund.refunded || ['already-refunded', 'no-charged-attempt'].includes(refund.reason)
          || (refund.reason === 'no-ledger' && !readHammerRetryCapLedger(rootDir, { repo, prNumber }))) {
          const cleanup = await cleanupHammerCloserWorker({
        cleanupScratchImpl,
            prNumber, workerClass, existingRecord, hqPath, hqRoot, execFileImpl, logger,
            reason: 'unexecuted-hammer',
          });
          logHammerCleanupFailure(cleanup, { logger, repo, prNumber, phase: 'terminal' });
          await recordAmaCloserReviewerPassTokens({
            rootDir, hqRoot, repo, prNumber, record: existingRecord,
            status: 'failed', observedAt: dispatchContext.dispatchedAt,
            ledgerTarget: dispatchContext.ledgerTarget || null,
            ledgerDbPath: dispatchContext.ledgerDbPath || null,
            env: process.env, pollDelaysMs: dispatchContext.closerTokenRollupPollDelaysMs || undefined,
            logger,
          });
          finalizeAmaCloserLeaseBestEffort({
            rootDir, leaseIdentity: existingRecordLeaseIdentity, terminalOutcome: 'failed-without-merge',
            now: dispatchContext.dispatchedAt, logger, repo, prNumber,
          });
          // Preserve retryCount as the monotonic reviewer-pass identity. Only
          // admission subtracts these refunds; reusing a pass number is unsafe.
          let dispatchRecordReconciled = false;
          existingRecord = updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => {
            if (current?.launchRequestId !== reconciledLaunchRequestId) return null;
            dispatchRecordReconciled = true;
            return {
              ...current,
              previousUnexecutedLaunchRequestId: current.launchRequestId,
              launchRequestId: null, dispatchId: null,
              unexecutedRefundCount: Number(current.unexecutedRefundCount || 0)
                + (current.labelGateRefundedLaunchRequestId === reconciledLaunchRequestId ? 0 : 1),
              state: 'dispatch-failed', lastError: reason,
              prelaunchRefusalSlowRetry: {
                ...current.prelaunchRefusalSlowRetry, kind: 'non-execution',
              },
            };
          });
          if (!dispatchRecordReconciled) {
            logger?.warn?.(JSON.stringify({
              event: 'ama_closer.unexecuted_refund_dispatch_record_changed',
              repo, prNumber, launchRequestId: reconciledLaunchRequestId, refund,
            }));
            return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'dispatch-record-changed' });
          }
          existingLeaseBeforeDispatch = readAmaCloserLease(rootDir, existingDispatchLeaseIdentity);
        }
      }
    }
  }
  if (!ownerProofRecovery && targetLeaseBeforeDispatch) {
    if (await isReclaimableDispatchedAmaCloserLeaseAsync(targetLeaseBeforeDispatch, {
      rootDir, hqRoot, readLaunchRequestStatusImpl, signal,
      now: dispatchContext.dispatchedAt,
    })) {
      const terminalizedLease = {
        ...targetLeaseBeforeDispatch,
        status: AMA_CLOSER_LEASE_STATUS.TERMINAL,
        terminalOutcome: 'failed-without-merge',
        completedAt: dispatchContext.dispatchedAt || targetLeaseBeforeDispatch?.completedAt || null,
        updatedAt: dispatchContext.dispatchedAt || targetLeaseBeforeDispatch?.updatedAt || null,
      };
      finalizeAmaCloserLeaseBestEffort({
        rootDir,
        leaseIdentity,
        terminalOutcome: 'failed-without-merge',
        now: dispatchContext.dispatchedAt,
        logger,
        repo,
        prNumber,
      });
      return noAmaDispatch({
        dispatched: false,
        skipMergeAgent: true,
        reason: 'stale-dispatched-lease-terminalized',
        existingLease: terminalizedLease,
      });
    }
    if (isReclaimablePendingAmaCloserLease(targetLeaseBeforeDispatch, {
      now: dispatchContext.dispatchedAt,
      processKillImpl,
    })) {
      deleteAmaCloserLease(rootDir, leaseIdentity);
      targetLeaseBeforeDispatch = null;
    } else if (![AMA_CLOSER_LEASE_STATUS.TERMINAL, AMA_CLOSER_LEASE_STATUS.HANDED_TO_REVIEW].includes(targetLeaseBeforeDispatch.status)) {
      return noAmaDispatch({
        dispatched: false,
        skipMergeAgent: true,
        reason: 'closer-lease-held-by-other-process',
        existingLease: targetLeaseBeforeDispatch,
      });
    }
  }
  if (await isReclaimableDispatchedAmaCloserLeaseAsync(existingLeaseBeforeDispatch, {
    rootDir, hqRoot, readLaunchRequestStatusImpl, signal,
    now: dispatchContext.dispatchedAt,
  })) {
    const terminalizedLease = {
      ...existingLeaseBeforeDispatch,
      status: AMA_CLOSER_LEASE_STATUS.TERMINAL,
      terminalOutcome: 'failed-without-merge',
      completedAt: dispatchContext.dispatchedAt || existingLeaseBeforeDispatch?.completedAt || null,
      updatedAt: dispatchContext.dispatchedAt || existingLeaseBeforeDispatch?.updatedAt || null,
    };
    finalizeAmaCloserLeaseBestEffort({
      rootDir,
      leaseIdentity: existingDispatchLeaseIdentity,
      terminalOutcome: 'failed-without-merge',
      now: dispatchContext.dispatchedAt,
      logger,
      repo,
      prNumber,
    });
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'stale-dispatched-lease-terminalized',
      existingLease: terminalizedLease,
    });
  }
  // After advancement, the obsolete reviewed head cannot prove target completion.
  const mergedSignal = await readMergedBuildCompletionSignalAsync({
    repo,
    prNumber,
    headSha: headAdvancedDuringDispatch ? targetRemediationSha : reviewedSha,
    logger,
    hqRoot,
    rootDir,
    env: process.env,
    readBuildCompletionProducerEvidenceImpl,
    readBuildCompletionSignalForPrImpl,
  });
  if (existingRecord && mergeCaptureDiagnosticUpdate(existingRecord, mergedSignal, dispatchContext.dispatchedAt)) {
    try {
      existingRecord = updateDispatchRecord(rootDir, existingDispatchIdentity,
        current => mergeCaptureDiagnosticUpdate(current, mergedSignal, dispatchContext.dispatchedAt));
    } catch {
      logger?.warn?.(JSON.stringify({event:'ama_closer.merge_capture_diagnostic_unavailable',repo,prNumber,
        reason:mergedSignal.readReason}));
    }
  }
  if (mergedSignal?.ok) {
    if (existingRecord?.launchRequestId || existingRecord?.dispatchId) {
      finalizeAmaCloserLeaseBestEffort({
        rootDir,
        leaseIdentity: existingRecordLeaseIdentity,
        terminalOutcome: 'succeeded',
        now: dispatchContext.dispatchedAt,
        logger,
        repo,
        prNumber,
      });
      updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
        ...(current || existingRecord),
        lastObservedStatus: 'succeeded',
        lastObservedAt: dispatchContext.dispatchedAt,
        lastError: null,
      }));
      await recordAmaCloserReviewerPassTokens({
        rootDir,
        hqRoot,
        repo,
        prNumber,
        record: existingRecord,
        status: existingRecord.lastObservedStatus || 'succeeded',
        observedAt: dispatchContext.dispatchedAt,
        ledgerTarget: dispatchContext.ledgerTarget || null,
        ledgerDbPath: dispatchContext.ledgerDbPath || null,
        env: process.env,
        pollDelaysMs: dispatchContext.closerTokenRollupPollDelaysMs || undefined,
        logger,
      });
    }
    const rawHammerCleanup = await cleanupHammerCloserWorker({
        cleanupScratchImpl,
      prNumber,
      workerClass,
      existingRecord,
      hqPath,
      hqRoot,
      execFileImpl,
      logger,
      reason: 'merged-signal-present',
    });
    const hammerCleanup = logHammerCleanupFailure(rawHammerCleanup, {
      logger,
      repo,
      prNumber,
      phase: 'merged-signal-present',
    });
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'merged-signal-present',
      workerClass: existingRecord?.workerClass || workerClass,
      dispatchId: existingRecord?.dispatchId || existingRecord?.launchRequestId || null,
      launchRequestId: existingRecord?.launchRequestId || null,
      promptPath: existingRecord?.promptPath || null,
      mergedSignal: mergedSignal.row,
      mergedSignalHeadShaMatchesReviewed: mergedSignal.headShaMatchesReviewed,
      mergedSignalProducerHeadSha: mergedSignal.producerHeadSha,
      ...(hammerCleanup ? { hammerCleanup } : {}),
    });
  }
  const mergedSignalUnknown = isUnknownMergedSignal(mergedSignal);
  // A persistently unidentified fork needs operator inspection, not a claim
  // that its branch was deleted. A new head (or explicit record reset) re-arms it.
  if (targetRecord?.state === 'no-dispatch'
    && targetRecord.reason === 'live-head-fork-unresolved') {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      needsOperator: true, reason: 'live-head-fork-unresolved' });
  }
  const existingRecordIsStaleLaunchOnlyDispatch = hasInterruptedInFlightAmaCloserDispatchShape(existingRecord)
    && isStaleDispatchingAmaCloserRecord(existingRecord, { now: dispatchContext.dispatchedAt })
    && (
      !existingLeaseBeforeDispatch
      || isReclaimablePendingAmaCloserLease(existingLeaseBeforeDispatch, {
        now: dispatchContext.dispatchedAt,
        processKillImpl,
      })
    );
  const existingRecordIsReclaimableInterruption = isInterruptedInFlightAmaCloserDispatch(
    existingRecord,
    existingLeaseBeforeDispatch,
    { now: dispatchContext?.dispatchedAt, processKillImpl },
  ) || existingRecordIsStaleLaunchOnlyDispatch;
  const existingRecordHasLivePendingInterruption = hasInterruptedInFlightAmaCloserDispatchShape(existingRecord)
    && existingLeaseBeforeDispatch?.status === AMA_CLOSER_LEASE_STATUS.PENDING
    && !existingRecordIsReclaimableInterruption;
  const existingRecordIsBranchHolderBlocked = isProvisionBranchHolderBlocked(existingRecord?.lastError || '');
  // NOOWNER-01: a refusal before any worker launched keeps a slow, bounded
  // cadence once its fast retries are spent (src/ama/prelaunch-refusal-retry.mjs).
  const prelaunchSlowRetry = planPrelaunchRefusalSlowRetry({
    record: existingRecord,
    kind: existingDispatchHeadAdvanced && existingRecord?.prelaunchRefusalSlowRetry?.kind === 'non-execution'
      ? null : prelaunchRefusalKind(existingRecord),
    nowMs: parseTimeMs(dispatchContext?.dispatchedAt || new Date().toISOString()),
    lastTouchMs: mostRecentAmaCloserTouchMs(existingRecord),
    intervalMs: amaCloserPendingLeaseReclaimAgeMs(existingRecord),
  });
  // The aged branch-holder reclaim is the slow cadence for that kind; it stops
  // when the window closes.
  let slowRetryNote = null;
  const existingRecordIsReclaimableBranchHolderBlock = prelaunchSlowRetry?.phase !== 'exhausted'
    && isReclaimableBranchHolderBlockedAmaCloserRecord(existingRecord, {
      now: dispatchContext?.dispatchedAt,
    });
  const existingRecordIsRevalidatableBranchMissing =
    String(existingRecord?.state || '').trim().toLowerCase() === 'no-dispatch'
    && String(existingRecord?.reason || '').trim() === 'live-head-branch-missing';
  const existingBranchHolderBlockCount = existingRecordIsReclaimableBranchHolderBlock
    ? 0
    : Number(existingRecord?.branchHolderBlockCount || 0);
  if (existingRecordIsReclaimableBranchHolderBlock) {
    logger?.warn?.(JSON.stringify({
      event: 'ama_closer.branch_holder_block_reclaimable',
      repo,
      prNumber,
      headSha: existingRecord?.headSha || dispatchRecordHeadSha || reviewedSha,
      previousState: existingRecord?.state || null,
      previousBranchHolderBlockCount: Number(existingRecord?.branchHolderBlockCount || 0),
      lastAttemptedAt: existingRecord?.lastAttemptedAt || null,
      lastObservedAt: existingRecord?.lastObservedAt || null,
      reason: 'aged-branch-holder-block-retrying',
    }));
  }
  let existingDispatchStatus = null;
  if (existingRecord?.launchRequestId) {
    let releaseUnprovenTerminalHold = false;
    let releaseUnprovenTerminalHoldError = null;
    let releaseUnprovenTerminalHoldMerged = false;
    let advancedTerminalDispatchSuperseded = false;
    let hammerEndedWithoutMerge = false;
    let hammerEndedHead = null;
    let hammerShouldHandoff = false;
    // CLOSERRETRY-01: failure class of a hammer that ended with the PR still open.
    let hammerNoDeliveryClass = null;
    // INCONCLUSIVERETRY-01b: an ended launch that could not conclude.
    let inconclusiveOutcome = null;
    throwIfAborted(signal);
    const statusProbe = await probeAmaCloserDispatchStatus({
      hqPath,
      launchRequestId: existingRecord.launchRequestId,
      asOwner: ownerUser,
      execFileImpl,
      env: process.env,
      signal,
    });
    throwIfAborted(signal);
    let status = statusProbe?.status || null;
    // A wire false must survive the transport and every status-only policy below.
    if (statusProbe?.terminal === false) return noAmaDispatch({
      dispatched: false, skipMergeAgent: true,
      reason: dispatchStatusReason(status || 'unknown'),
      inFlight: !launchRequestMeaning(statusProbe).parked,
      preservePredecessorArtifacts: true, launchRequestId: existingRecord.launchRequestId,
    });
    if (isTerminalLaunchRequestStatus(statusProbe)) status = terminalCloserLaunchStatus(statusProbe);
    // FINALCLOSE-01: worker status can remain `starting` after a reboot while
    // the launch ledger is terminal. Process success alone is not merge proof;
    // keep raw `succeeded` in the terminal-hold classifier below so live PR,
    // auto-merge and no-merge audit evidence decide ownership before retry/refund.
    if (AMA_CLOSER_ACTIVE_STATUSES.has(status) && prefetchedLaunchRequestProbe?.ok
      && isTerminalLaunchRequestStatus(prefetchedLaunchRequestProbe.row)
      && AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_STATUSES.has(terminalCloserLaunchStatus(prefetchedLaunchRequestProbe.row))) {
      const row = prefetchedLaunchRequestProbe.row;
      const terminalStatus = terminalCloserLaunchStatus(row);
      status = AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_OPERATOR_HOLD_STATUSES.has(terminalStatus)
        ? 'unknown' : terminalStatus;
    }
    existingDispatchStatus = status;
    const finalRoundLaunchEnded = dispatchContext?.dispatchReason === 'exhausted-final-hammer'
      && prefetchedLaunchRequestProbe?.ok
      && isTerminalLaunchRequestStatus(prefetchedLaunchRequestProbe.row)
      && AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_STATUSES.has(terminalCloserLaunchStatus(prefetchedLaunchRequestProbe.row));
    if (isTerminalLaunchRequestStatus(statusProbe) || isTerminalLaunchRequestStatus(status)) {
      recordTerminalCloserLaunch(rootDir, existingDispatchIdentity, existingRecord.launchRequestId,
        status, (typeof now === 'function' ? now() : now) || new Date().toISOString(), cleanupScratchImpl);
    }
    // A custody-only worker cannot have issued a merge. Once its launch is
    // terminal, an unpublished bundle stays with the paced retry owner even
    // if the harness reported success or stopped before writing an audit.
    const endedCustodyRetry = existingRecord.dispatchReason === 'custody-redrive'
      && launchRequestOwned(prefetchedLaunchRequestProbe) === false;
    if (endedCustodyRetry) {
      status = existingDispatchStatus = 'failed';
      releaseUnprovenTerminalHold = true;
    }
    // A durable closing decision outranks the process exit (including failure
    // after posting it) and certified parks. Unknown evidence holds the launch;
    // only a readable absence of a decision permits normal retry admission.
    const handoffEndedCloser = async (headSha, { allowHammerFallback = false } = {}) => {
      const held = await gateDeferredSourceCustody({ rootDir, hqRoot, repo, prNumber, headSha,
        now: dispatchContext.dispatchedAt, cfg, deliverAlertImpl, logger });
      if (held) return { ...held, status: held.reason };
      requestCloserSuccessor({ rootDir, repo, prNumber, headSha,
        reviewBody: dispatchContext.settledReview?.reviewBody, refusingReasons: verdict.reasons,
        source: 'closer-ended-without-merge', now: dispatchContext.dispatchedAt });
      return settleCloserSuccessorImpl({ rootDir, hqRoot, repo, prNumber, headSha,
        enabled: cfg.autonomousMergeExecutionEnabled !== false, admitted: verdict.repairAdmission?.ok === true,
        custodyRedriveEnabled: deferredSourceRedriveEnabled(cfg),
        allowHammerFallback,
        riskClass: reviewState.riskClass, now: dispatchContext.dispatchedAt, retryPolicy: custodyRetryPolicy,
        observeWaitImpl: args => observeClosureWait({ ...args, pageImpl: deliverAlertImpl }) });
    };
    const reconcileCapFinalDecision = async (observedStatus) => {
      if (hammerOwnerRoute === null
        || !(AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(observedStatus)
          || AMA_CLOSER_RETRYABLE_STATUSES.has(observedStatus))) return null;
      const livePr = await probeAmaLivePrForMergeDispatch({
        dispatchContext, execFileImpl, repo, prNumber, signal,
      });
      throwIfAborted(signal);
      const noMergeDecision = livePr?.state === 'OPEN'
        ? await hasNoMergeAuditForCurrentHead({
          hqRoot, repo, prNumber,
          headSha: livePr.headRefOid || targetRemediationSha,
          fetchPullRequestRollupImpl, execFileImpl,
        })
        : false;
      throwIfAborted(signal);
      if (!livePr || !['OPEN', 'CLOSED', 'MERGED'].includes(livePr.state) || noMergeDecision === null) {
        return retainExistingAmaCloserDispatch(existingRecord, workerClass, observedStatus);
      }
      if (noMergeDecision && evidenceStopHold?.action === 'release'
        && (livePr.headRefOid || targetRemediationSha) === prMetadata.headSha) return null;
      if (!noMergeDecision) return null;
      finalizeAmaCloserLeaseBestEffort({
        rootDir, leaseIdentity: existingRecordLeaseIdentity,
        terminalOutcome: 'failed-without-merge', now: dispatchContext.dispatchedAt,
        logger, repo, prNumber,
      });
      updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
        ...(current || existingRecord),
        lastObservedStatus: 'failed',
        failure: 'failed-without-merge',
        failureReason: 'failed-without-merge',
        lastObservedAt: dispatchContext.dispatchedAt,
        lastError: 'failed-without-merge',
        outcome: 'failed-without-merge',
      }));
      const hammerCleanup = await cleanupHammerCloserWorker({
        cleanupScratchImpl,
        prNumber, workerClass, existingRecord, hqPath, hqRoot, execFileImpl, logger,
        reason: `terminal-status-${observedStatus}`,
      });
      logHammerCleanupFailure(hammerCleanup, { logger, repo, prNumber, phase: 'terminal' });
      await recordAmaCloserReviewerPassTokens({
        rootDir, hqRoot, repo, prNumber,
        record: { ...existingRecord, lastObservedStatus: observedStatus,
          lastObservedAt: dispatchContext.dispatchedAt },
        status: observedStatus, observedAt: dispatchContext.dispatchedAt,
        ledgerTarget: dispatchContext.ledgerTarget || null,
        ledgerDbPath: dispatchContext.ledgerDbPath || null,
        env: process.env,
        pollDelaysMs: dispatchContext.closerTokenRollupPollDelaysMs || undefined,
        logger,
      });
      logAmaCloserDispatchEvent(logger, `ama_closer.${hammerOwnerRoute.replace(/-/g, '_')}_hammer_final_no_merge`, {
        repo, prNumber, headSha: existingRecordLeaseIdentity.headSha,
        launchRequestId: existingRecord.launchRequestId, hammerOwnerRoute,
      }, { level: 'warn' });
      if (reviewState?.reviewCycleExhausted === true) {
        const successor = await handoffEndedCloser(livePr.headRefOid || targetRemediationSha);
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
          reason: HAMMER_OWNER_ROUTES[hammerOwnerRoute].noMergeReason, needsOperator: successor?.status !== 'successor-enrolled',
          launchRequestId: existingRecord.launchRequestId, successor });
      }
      return noAmaDispatch({
        dispatched: false, skipMergeAgent: true,
        reason: HAMMER_OWNER_ROUTES[hammerOwnerRoute].noMergeReason,
        needsOperator: true,
        workerClass: existingRecord.workerClass || workerClass,
        dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
        launchRequestId: existingRecord.launchRequestId || null,
        promptPath: existingRecord.promptPath || null,
      });
    };
    // Use settled ownership so the earlier dispatched lease cannot pin a
    // proven no-merge exit. Unsettled evidence retains its existing hold.
    const terminalSuccessHoldLease = reconciledDispatchedLease?.lrqId === existingRecord.launchRequestId
      ? reconciledDispatchedLease : existingLeaseBeforeDispatch;
    let phantomActiveWorkerRun = null;
    // The LRQ's ledger row, when the unknown-status path below read it.
    let launchRequestProbe = prefetchedLaunchRequestProbe;
    if (AMA_CLOSER_ACTIVE_STATUSES.has(status)) {
      const workerRunProbe = await readLatestWorkerRunStatusFromLedgerAsync({
        launchRequestId: existingRecord.launchRequestId,
        ledgerTarget: dispatchContext.ledgerTarget || null,
        ledgerDbPath: dispatchContext.ledgerDbPath || null,
        env: process.env,
        hqRoot,
        rootDir,
      });
      throwIfAborted(signal);
      if (
        workerRunProbe?.ok
        // Keep the caller-injected probe: maybeDispatchAmaCloser destructures
        // processKillImpl above so tests and constrained runtimes do not have
        // to signal the real process table while classifying phantom runs.
        && isPhantomActiveWorkerRun(workerRunProbe.row, processKillImpl)
      ) {
        const originalStatus = status;
        phantomActiveWorkerRun = workerRunProbe.row;
        status = 'failed';
        existingDispatchStatus = status;
        finalizeAmaCloserLeaseBestEffort({
          rootDir,
          leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: existingDispatchHeadAdvanced ? 'superseded' : 'failed-without-merge',
          launchRequestId: existingRecord.launchRequestId,
          now: dispatchContext.dispatchedAt,
          logger,
          repo,
          prNumber,
        });
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: originalStatus,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: `phantom-active-worker-run-pid-${phantomActiveWorkerRun.pid}`,
        }));
        logAmaCloserDispatchEvent(logger, 'ama_closer.phantom_active_worker_reaped', {
          repo,
          prNumber,
          headSha: existingRecordLeaseIdentity.headSha,
          launchRequestId: existingRecord.launchRequestId,
          dispatchId: existingRecord.dispatchId || null,
          workerRunId: phantomActiveWorkerRun.run_id || null,
          workerRunStatus: phantomActiveWorkerRun.status || null,
          pid: phantomActiveWorkerRun.pid || null,
        }, { level: 'warn' });
      }
    }
    const reportedNoWork = status === 'failed' && !rebaseRepairOwed
      && prefetchedLaunchRequestProbe?.row?.failure_class === 'no_work_done';
    const capFinalDecision = rebaseRepairOwed || endedCustodyRetry ? null : await reconcileCapFinalDecision(status);
    if (capFinalDecision) return capFinalDecision;
    // A timed-out legacy lock wait never issued a merge. Even without current
    // HAM certification, a settled launch must re-enter ordinary repair/admission
    // rather than being classified as a final no-merge or an exit without close.
    if ((laneBusyPark || infrastructureReadPark || rebaseRepairOwed) && !certifiedPark && ['succeeded', 'failed'].includes(status)) {
      status = 'failed';
      existingDispatchStatus = status;
    }
    if (certifiedContentionPark && !deferredPark &&
        (AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status) || status === 'failed')) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
        reason: 'current-head-ham-terminal-remediation-needs-operator', needsOperator: true });
    }
    if (AMA_CLOSER_ACTIVE_STATUSES.has(status) || AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status) || (certifiedPark && status === 'failed') || reportedNoWork) {
      if (
        (AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status) || reportedNoWork)
        && !laneBusyPark && !infrastructureReadPark
        && auditTerminalOutcome !== 'succeeded'
        // HAMBG-02: the same-head daemon can use validated terminal evidence.
        // Strict exact-head findings need terminal reconciliation so the
        // closed launch can hand off or reach the existing retry caps.
        && !certifiedPark
        && !(currentHeadFinalHammerTerminalRemediation && validatedHamTerminalRemediation && mergedSignalUnknown
          && !strictExactHeadHammerFindings)
        // Preserve the terminal-success hold below before HAMBG-02 can infer
        // an exit without close from an OPEN PR whose merge may be queued.
        && !(mergedSignalUnknown && !reportedNoWork && !existingDispatchHeadAdvanced && !finalRoundLaunchEnded
          && terminalSuccessHoldLease?.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED
          && !(await isReclaimableDispatchedAmaCloserLeaseAsync(terminalSuccessHoldLease, {
            rootDir, hqRoot, readLaunchRequestStatusImpl, signal,
            now: dispatchContext.dispatchedAt,
          })))
      ) {
        const terminalLivePr = await probeAmaLivePrForMergeDispatch({
          dispatchContext,
          execFileImpl,
          repo,
          prNumber,
          signal,
        });
        throwIfAborted(signal);
        const concurrentWriter = /force-with-lease|stale info|fetch first|concurrent.writer/i.test(
          String(statusProbe?.error || ''),
        );
        const noMergeAuditForCurrentHead = terminalLivePr?.state === 'OPEN' && !concurrentWriter
          ? await hasNoMergeAuditForCurrentHead({
            hqRoot,
            repo,
            prNumber,
            headSha: terminalLivePr.headRefOid || targetRemediationSha,
            fetchPullRequestRollupImpl,
            execFileImpl,
          })
          : false;
        const terminalAgeMs = terminalLaunchAgeMs(prefetchedLaunchRequestProbe?.row, dispatchContext.dispatchedAt);
        if (terminalLivePr?.state === 'OPEN' && !auditTerminalOutcome
          && noMergeAuditForCurrentHead !== true
          && Number.isFinite(terminalAgeMs) && terminalAgeMs < AMA_CLOSER_TERMINAL_SETTLE_DELAY_MS) {
          return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
        }
        if (terminalLivePr?.state === 'OPEN' && terminalLivePr.autoMergeRequest != null
          && noMergeAuditForCurrentHead !== true) {
          if (isAmaCloserAutoMergeHoldActive(terminalSuccessHoldLease, dispatchContext.dispatchedAt)) {
            return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
          }
          if (reconciledDispatchedLease?.lrqId !== existingRecord.launchRequestId) {
            logAmaCloserDispatchEvent(logger, 'ama_closer.auto_merge_hold_released', {
              repo, prNumber, launchRequestId: existingRecord.launchRequestId,
              reason: 'dispatched-lease-bound',
            });
          }
        }
        const hammerOutcome = classifySucceededHammerOutcome({
          livePrState: terminalLivePr?.state,
          concurrentWriter,
          noMergeAuditForCurrentHead,
        });
        if (hammerOutcome.outcome === HAMMER_OUTCOME_UNCONFIRMED) {
          // Neither a merge nor a no-merge audit can be confirmed this tick, so
          // nothing may infer that the hammer closed its PR, or that it did not.
          const unconfirmedReason = terminalLivePr?.error
            ? 'live-pr-probe-failed'
            : noMergeAuditForCurrentHead === null ? 'audit-comments-unreadable' : 'live-pr-state-unknown';
          updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
            ...(current || existingRecord),
            lastObservedStatus: amaCloserStatusFromTerminalLaunchRequestStatus(status),
            lastObservedAt: dispatchContext.dispatchedAt,
            lastError: `${HAMMER_OUTCOME_UNCONFIRMED}:${unconfirmedReason}`,
          }));
          return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
        }
        if (terminalLivePr?.state === 'OPEN') {
          // A successful worker process is not a successful closer. The live PR
          // is authoritative: if it is still open, count the hammer as failed
          // even when its remediation commit advanced the head. Treating that
          // head advance as supersession hid the failed closure attempt and
          // bypassed the bounded hammer retry/alert path (HAMSYNC-01).
          hammerEndedWithoutMerge = true;
          hammerEndedHead = terminalLivePr.headRefOid || targetRemediationSha;
          // Legacy infrastructure/exit audits without review input retain the
          // bounded retry/cap-alert executor. Production predicate refusals
          // carry the current refusing review into the final-fix-all work order.
          const releasedCompanion = hammerStopRelease?.hammerStop;
          const dependencyRearmed = releasedCompanion?.predicate === COMPANION_PR_MISSING
            && releasedCompanion.launchRequestId === existingRecord.launchRequestId;
          hammerShouldHandoff = !dependencyRearmed && (reportedNoWork || (noMergeAuditForCurrentHead === true
            && Boolean(String(dispatchContext.settledReview?.reviewBody || '').trim())));
          const noMergeOutcome = hammerOutcome.outcome;
          const exitedWithoutClose = noMergeOutcome === HAMMER_EXITED_WITHOUT_CLOSE;
          finalHammerRetryReason = noMergeOutcome;
          status = 'failed';
          existingDispatchStatus = status;
          // Releasing this lease is what releases the single-flight: the PR's
          // closer lease and the record's in-progress launch slot.
          finalizeAmaCloserLeaseBestEffort({
            rootDir,
            leaseIdentity: existingRecordLeaseIdentity,
            terminalOutcome: exitedWithoutClose ? 'failed-without-merge' : noMergeOutcome,
            now: dispatchContext.dispatchedAt,
            logger,
            repo,
            prNumber,
          });
          updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
            ...(current || existingRecord),
            lastObservedStatus: 'failed',
            failure: hammerOutcome.failure || 'failed-without-merge',
            failureReason: hammerOutcome.reason || noMergeOutcome,
            lastObservedAt: dispatchContext.dispatchedAt,
            lastError: noMergeOutcome,
            outcome: noMergeOutcome,
          }));
          const noMergeDetails = hammerNoMergeDetails({ hqRoot, launchRequestId: existingRecord.launchRequestId,
            runId: existingRecord.workerRunId, raw: hammerOutcome.reason || noMergeOutcome });
          // An external head advance does not turn an infrastructure retry
          // into a closer refusal on the new head.
          if (existingDispatchHeadAdvanced && classifyCloserOutcome({
            reason: noMergeDetails.lastPhase,
            failureClass: prefetchedLaunchRequestProbe?.row?.failure_class,
          }).kind === 'inconclusive') hammerShouldHandoff = false;
          // INCONCLUSIVERETRY-01b: the closer's own terminal-stop/last-phase
          // receipt or the launch failure decides. An unmoved head that could
          // not conclude is refunded in full; a real or unknown stop keeps the
          // bounded exit refund below and stays counted.
          const outcomeClass = exitedWithoutClose && !existingDispatchHeadAdvanced
            && (terminalLivePr.headRefOid || targetRemediationSha) === existingRecord.headSha
            ? classifyCloserOutcome({ reason: noMergeDetails.lastPhase,
              failureClass: prefetchedLaunchRequestProbe?.row?.failure_class }) : null;
          let inconclusiveRefund = null;
          if (outcomeClass?.kind === 'inconclusive' && isHammerWorkerClass(existingRecord.workerClass || workerClass)) {
            inconclusiveOutcome = outcomeClass;
            inconclusiveRefund = refundInconclusiveCloserLaunch({ rootDir, repo, prNumber, jobKey: reviewedSha,
              record: existingRecord, dispatchIdentity: existingDispatchIdentity, updateRecord: updateDispatchRecord,
              now: dispatchContext.dispatchedAt, logger });
          }
          // An exit without a close never ran its close, so its re-arm is
          // refunded (bounded) instead of spending the series' real retry.
          const retryRefund = exitedWithoutClose && !dependencyRearmed
            && !(inconclusiveRefund?.refunded || inconclusiveRefund?.reason === 'already-refunded')
            && existingRecord.dispatchReason !== 'exhausted-final-hammer'
            && dispatchContext.dispatchReason !== 'exhausted-final-hammer'
            && isHammerWorkerClass(existingRecord.workerClass || workerClass)
            ? refundExitedHammerDispatchBestEffort({
              rootDir,
              repo,
              prNumber,
              jobKey: reviewedSha,
              record: existingRecord,
              now: dispatchContext.dispatchedAt,
              logger,
            })
            : null;
          hammerNoDeliveryClass = noMergeDetails.phaseOutcome !== 'unclassified'
            ? noMergeDetails.phaseOutcome : noMergeOutcome;
          logAmaCloserDispatchEvent(logger, exitedWithoutClose
            ? 'ama_closer.hammer_exited_without_close'
            : 'ama_closer.hammer_ended_without_merge', {
            repo,
            prNumber,
            headSha: existingRecordLeaseIdentity.headSha,
            currentHeadSha: terminalLivePr.headRefOid || null,
            launchRequestId: existingRecord.launchRequestId,
            dispatchId: existingRecord.dispatchId || null,
            observedWorkerStatus: reportedNoWork ? 'failed' : 'succeeded',
            classification: exitedWithoutClose ? HAMMER_EXITED_WITHOUT_CLOSE : 'hammer-ended-without-merge',
            ...noMergeDetails,
            ...(retryRefund ? { retryRefund } : {}),
            ...(inconclusiveOutcome ? { inconclusive: inconclusiveOutcome } : {}),
          }, { level: 'warn' });
        }
      }
      if (
        !hammerEndedWithoutMerge &&
        !certifiedPark &&
        existingDispatchHeadAdvanced &&
        AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status)
      ) {
        existingDispatchStatus = 'superseded';
        advancedTerminalDispatchSuperseded = true;
        finalizeAmaCloserLeaseBestEffort({
          rootDir,
          leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: 'superseded',
          launchRequestId: existingRecord.launchRequestId,
          now: dispatchContext.dispatchedAt,
          logger,
          repo,
          prNumber,
        });
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: 'terminal-dispatch-superseded-by-head-advance',
          outcome: 'superseded',
        }));
      } else if (
        daemonOwned && (certifiedPark || (currentHeadFinalHammerTerminalRemediation &&
        validatedHamTerminalRemediation && mergedSignalUnknown)) &&
        (AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status) || (certifiedPark && status === 'failed'))
      ) {
        if (certifiedPark && parkLedger) {
          const { expired, backoff } = evaluateHammerDeferralQueue(parkLedger, dispatchContext.dispatchedAt);
          if (expired || backoff) {
            return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
              reason: expired ? 'hammer-deferral-budget-exhausted' : 'hammer-merge-ready-backoff',
              recoveryWait: !expired, needsOperator: expired });
          }
        }
        if (certifiedPark && verdict.trace?.ciGreen?.conclusion === 'PENDING') {
          return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
            reason: 'hammer-merge-ready-checks-pending', recoveryWait: true, nextActionShared: sharedNextAction });
        }
        if (certifiedPark && verdict.trace?.mergeability?.mergeableState === 'UNKNOWN') {
          return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
            reason: 'hammer-merge-ready-mergeability-unknown', recoveryWait: true, nextActionShared: sharedNextAction });
        }
        const mergeHead = certifiedPark ? queuedHead : reviewedSha;
        const reason = certifiedPark ? 'hammer-merge-ready-deferred' : 'current-head-hammer-already-ran-needs-operator';
        let sameHeadHamMerge = null;
        let sameHeadHamMergeReason = null;
        if (!baseBranch) {
          sameHeadHamMergeReason = 'base-branch-missing';
        } else {
          const readTerminalReviewProof = rollup => ['CLOSED', 'MERGED'].includes(String(rollup?.state).toUpperCase())
            ? null : closerReviewProof({ snapshot: rollup, repo, prNumber, rootDir,
            headSha: mergeHead, validatedAt: eligibilityOptions.hamTerminalRemediationGroundTruth?.auditComment?.createdAt,
            operatorLogins: cfg?.operatorLogins, get: createHistoryReader({ execFileImpl, env, signal }) });
          let initialRollup;
          try {
            initialRollup = await fetchPullRequestRollupImpl(repo, prNumber, { execFileImpl });
          } catch { /* The unavailable proof below defers before taking a lease. */ }
          const initialTerminalReviewProof = await readTerminalReviewProof(initialRollup);
          // Reuse only within this attempt. Later gates and the transport must
          // still read fresh evidence after admission or a merge retry.
          let firstLiveRollup = initialRollup;
          sameHeadHamMerge = await withDaemonMergeReservation({ rootDir, repo,
            base: baseBranch, pr: prNumber, head: mergeHead, signal, logger,
          }, onWaiterRegistered => routeFinalizationWriter({ rootDir, cfg,
            lane: { repository: repo, base: baseBranch }, kind: 'closer', subject: { prNumber, head: mergeHead },
            queue: queueAdmissionCallback({ rootDir, prNumber, head: mergeHead, admit: dispatchContext.queueAdmission }), legacy: () => attemptDaemonCleanMergeImpl({
            disabledRepositories: cfg?.disabledRepositories,
            rootDir,
            signal,
            receiptProducerClass: 'closer-hammer',
            getNextAction: () => sharedNextAction.decision,
            repo,
            prNumber,
            base: baseBranch,
            validatedHead: mergeHead,
            verdict: 'ham_terminal_remediation_validated',
            reviewState,
            branchProtectionRequired: cfg?.branchProtection?.required !== false,
            requiredGateContext: dispatchContext.requiredGateContext || '',
            branchProtectionRequiredContexts: Array.isArray(prMetadata?.branchProtection?.requiredContexts)
              ? prMetadata.branchProtection.requiredContexts
              : [],
            requiredCheckContexts: resolveRequiredCheckContextsFromCfg(cfg),
            liveGate: {
              terminalReviewProof: initialTerminalReviewProof,
              primaryChange: eligibilityOptions.hamTerminalRemediationGroundTruth?.commit?.primaryChange,
              requirePrimaryChange: true,
              strictNonBlockingRemediation: cfg?.strictNonBlockingRemediation !== false,
              candidateHead: initialRollup?.headSha || initialRollup?.headRefOid || '',
              requiredChecks: resolveRollupRequiredChecks(initialRollup) ?? [],
              mergeable: initialRollup?.mergeable || initialRollup?.mergeableState,
              mergeStateStatus: initialRollup?.mergeStateStatus,
              prState: String(initialRollup?.state || '').trim(),
              merged: String(initialRollup?.state || '').trim().toUpperCase() === 'MERGED',
              labels: Array.isArray(initialRollup?.labels) ? initialRollup.labels : [],
              branchProtectionRequiredContexts: Array.isArray(prMetadata?.branchProtection?.requiredContexts)
                ? prMetadata.branchProtection.requiredContexts
                : [],
            },
            mergeMethod,
            hqRoot,
            auditMetadata: {
              reviewer: dispatchContext.reviewer || '',
              reviewerFamily: dispatchContext.reviewedBy || '',
              riskClass: dispatchContext.riskClass || 'unknown',
              closureAuthority: 'ham-terminal-remediation',
              closedBy: workerClass === 'hammer' ? 'hammer' : `${workerClass}-closer`,
              closeTrailers: amaTrailers,
            },
            flags: {
              autonomousMergeExecutionEnabled: cfg?.autonomousMergeExecutionEnabled !== false,
              strictMode: cfg?.strictMode !== false,
              mergeCapabilityEnforcement: cfg?.mergeCapabilityEnforcement || 'observe',
            },
            mergeCapabilityEnforcement: cfg?.mergeCapabilityEnforcement || 'observe',
            prTitle: String(prMetadata?.title ?? ''),
            prBody: String(prMetadata?.body ?? dispatchContext?.prBody ?? ''),
            fetchProtectivePredecessorStateImpl: async ({ prNumber: protectorPrNumber }) => {
              const protector = await fetchPullRequestRollupImpl(repo, protectorPrNumber, { execFileImpl });
              if (!String(protector?.state || '').trim()) {
                throw new Error(`protector #${protectorPrNumber} state missing`);
              }
              return {
                state: protector?.state,
                prState: protector?.state,
                isOpen: String(protector?.state || '').trim().toUpperCase() === 'OPEN',
              };
            },
            emitFindingImpl: emitProtectivePredecessorFindingImpl,
            allowHamTerminalRemediation: true,
            dismissStaleRequestChangesImpl: dispatchContext.dismissStaleRequestChangesOnResolved !== false
              ? async () => dismissStandingChangesRequestedReviewsForHead(execFileImpl, repo, prNumber, mergeHead, {
                  authoritativeReviewerLogins,
                  requireSupersededCommitId: mergeHead,
                  message:
                    `AMA hammer final remediation resolved findings on ${mergeHead}; ` +
                    `dismissing stale Request changes before merge.`,
                  env: process.env,
                })
              : null,
            fetchLiveGateImpl: async () => {
              const cached = firstLiveRollup;
              const rollup = cached ?? await fetchPullRequestRollupImpl(repo, prNumber, { execFileImpl });
              firstLiveRollup = null;
              const state = String(rollup?.state || '');
              const terminalReviewProof = cached ? initialTerminalReviewProof : await readTerminalReviewProof(rollup);
              return {
                terminalReviewProof,
                primaryChange: await fetchPrimaryChangeImpl({ repo, prNumber, rootDir, headSha: rollup?.headSha || rollup?.headRefOid || '',
                  get: createHistoryReader({ execGhWithRetryImpl: execGhWithRetry, execFileImpl, env, signal }),
                }),
                requirePrimaryChange: true,
                strictNonBlockingRemediation: cfg?.strictNonBlockingRemediation !== false,
                candidateHead: rollup?.headSha || rollup?.headRefOid || '',
                requiredChecks: resolveRollupRequiredChecks(rollup) ?? [],
                mergeable: rollup?.mergeable,
                mergeStateStatus: rollup?.mergeStateStatus,
                prState: state,
                merged: state.toUpperCase() === 'MERGED',
                labels: Array.isArray(rollup?.labels) ? rollup.labels : [],
                branchProtectionRequiredContexts: Array.isArray(prMetadata?.branchProtection?.requiredContexts)
                  ? prMetadata.branchProtection.requiredContexts
                  : [],
              };
            },
            acquireLeaseImpl: () => {
              signal?.throwIfAborted();
              const res = acquireDaemonMergeLease({
                acquireMergeLeaseImpl,
                onWaiterRegistered,
                rootDir,
                repo,
                base: baseBranch,
                holderPr: prNumber,
                holderHead: mergeHead,
                prBody: String(prMetadata?.body ?? dispatchContext?.prBody ?? ''),
                holderPid: process.pid,
                holderHost: hostname(),
                now: new Date().toISOString(),
              });
              return { ...res, acquired: Boolean(res?.acquired) };
            },
            releaseLeaseImpl: (lease, outcome) => {
              const released = releaseMergeLeaseImpl({
                rootDir,
                repo: lease.repo,
                base: lease.base,
                leaseId: lease.leaseId,
                holderPr: lease.holderPr,
                holderHead: lease.holderHead,
                acquiredAt: lease.acquiredAt,
                ...outcome,
                requeueDaemonWaiter: signal?.aborted !== true,
              });
              if (released?.requeuedWaiter) onWaiterRegistered?.(released.requeuedWaiter);
            },
            runMergeImpl: async ({ repo: mergeRepo, prNumber: mergePr, head, mergeMethod: method, body, subject }) => {
              // Re-read the base at the click boundary, after any admission wait.
              const baseHold = await guardStackedBaseImpl({ rootDir, repo: mergeRepo, prNumber: mergePr,
                execFileImpl, signal, logger });
              if (baseHold) return { exitCode: 1, stderr: baseHold.reason, closureHold: baseHold };
              const methodFlag = method === 'merge' ? '--merge' : '--squash';
              const args = [
                'pr',
                'merge',
                String(mergePr),
                '--repo',
                mergeRepo,
                methodFlag,
                '--match-head-commit',
                head,
                '--subject',
                subject,
                '--body',
                filterGitHubBody(body, { repo: mergeRepo, reviewerHeadSha: head }),
              ];
              return runGhPrMergeWithTransientRetry({
                execFileImpl: (...execArgs) => {
                  signal?.throwIfAborted();
                  return execFileImpl(...execArgs);
                },
                args,
                repo: mergeRepo,
                prNumber: mergePr,
                head,
                reviewProof: () => readCloserReviewProofImpl({
                  repo: mergeRepo, prNumber: mergePr, rootDir, headSha: head, signal, env, operatorLogins: cfg?.operatorLogins,
                  validatedAt: eligibilityOptions.hamTerminalRemediationGroundTruth?.auditComment?.createdAt,
                }),
                logger,
              });
            },
            now: () => dispatchContext.dispatchedAt || new Date().toISOString(),
            logger,
          }) }));
          sameHeadHamMergeReason = sameHeadHamMerge?.reason || null;
        }
        if (sameHeadHamMerge?.disposition === DAEMON_MERGE_DISPOSITION.MERGED) {
          const mergeCommitSha = sameHeadHamMerge.mergeCommitSha || await fetchMergeCommitShaBestEffort({
            execFileImpl,
            repo,
            prNumber,
            logger,
          });
          finalizeAmaCloserLeaseBestEffort({
            rootDir,
            leaseIdentity: existingRecordLeaseIdentity,
            terminalOutcome: 'succeeded',
            now: dispatchContext.dispatchedAt,
            logger,
            repo,
            prNumber,
          });
          const mergeSignalEmitted = await emitWorkerGitMergeSignalBestEffort({
            execFileImpl,
            hqPath,
            env,
            hqRoot,
            repo,
            prNumber,
            launchRequestId: existingRecord?.launchRequestId || null,
            mergeCommitSha,
            mergedBy: existingRecord?.workerClass || workerClass || 'hammer',
            mode: mergeMethod,
            logger,
          });
          if (!mergeSignalEmitted) {
            // The terminal lease is the breadcrumb that lets the next closer
            // pass rediscover the merge and retry the missing signal.
            updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
              ...(current || existingRecord),
              lastObservedStatus: status,
              lastObservedAt: dispatchContext.dispatchedAt,
              lastError: 'git-merge-signal-emit-failed',
              closureAuthority: 'ham-terminal-remediation',
            }));
            return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
          }
          updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
            ...(current || existingRecord),
            lastObservedStatus: status,
            lastObservedAt: dispatchContext.dispatchedAt,
            lastError: null,
            closureAuthority: 'ham-terminal-remediation',
          }));
          await recordAmaCloserReviewerPassTokens({
            rootDir,
            hqRoot,
            repo,
            prNumber,
            record: {
              ...existingRecord,
              lastObservedStatus: status,
              lastObservedAt: dispatchContext.dispatchedAt,
            },
            status,
            observedAt: dispatchContext.dispatchedAt,
            ledgerTarget: dispatchContext.ledgerTarget || null,
            ledgerDbPath: dispatchContext.ledgerDbPath || null,
            env: process.env,
            pollDelaysMs: dispatchContext.closerTokenRollupPollDelaysMs || undefined,
            logger,
          });
          const rawHammerCleanup = await cleanupHammerCloserWorker({
        cleanupScratchImpl,
            prNumber,
            workerClass,
            existingRecord,
            hqPath,
            hqRoot,
            execFileImpl,
            logger,
            reason: 'same-head-terminal-ham-merged',
          });
          const hammerCleanup = logHammerCleanupFailure(rawHammerCleanup, {
            logger,
            repo,
            prNumber,
            phase: 'same-head-terminal-ham-merged',
          });
          return noAmaDispatch({
            dispatched: false,
            skipMergeAgent: true,
            reason: 'current-head-hammer-terminal-remediation-merged',
            workerClass: existingRecord?.workerClass || workerClass,
            dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
            launchRequestId: existingRecord.launchRequestId || null,
            promptPath: existingRecord.promptPath || null,
            daemonMerge: sameHeadHamMerge,
            ...(hammerCleanup ? { hammerCleanup } : {}),
          });
        }
        logger?.error?.(JSON.stringify({
          event: 'ama_closer.current_head_hammer_stuck',
          repo,
          prNumber,
          headSha: reviewedSha,
          reason,
          structuralMergeReason: sameHeadHamMergeReason,
          structuralMergeDisposition: sameHeadHamMerge?.disposition || null,
          structuralMergeReasons: sameHeadHamMerge?.reasons || [],
          launchRequestId: existingRecord.launchRequestId || null,
          dispatchId: existingRecord.dispatchId || null,
          status,
          message:
            'Final HAM terminal remediation already completed for the current head, but structural merge gates did not pass; refusing same-head re-dispatch',
        }));
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: reason,
        }));
        return noAmaDispatch({
          dispatched: false,
          skipMergeAgent: true,
          reason,
          workerClass: existingRecord?.workerClass || workerClass,
          dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
          launchRequestId: existingRecord.launchRequestId || null,
          promptPath: existingRecord.promptPath || null,
          needsOperator: sameHeadHamMerge?.needsOperator ?? !certifiedPark,
          ...(sameHeadHamMerge?.recoveryWait ? { recoveryWait: true, retryAfterMs: sameHeadHamMerge.retryAfterMs } : {}),
        });
      }
      if (
        !hammerEndedWithoutMerge
        &&
        !advancedTerminalDispatchSuperseded
        && !existingDispatchHeadAdvanced
        &&
        mergedSignalUnknown
        && auditTerminalOutcome === 'succeeded'
      ) {
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: `merged-signal-read-${mergedSignal.reason || 'unknown'}`,
        }));
        return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
      }
      if (
        !hammerEndedWithoutMerge
        &&
        !advancedTerminalDispatchSuperseded
        && !existingDispatchHeadAdvanced
        && mergedSignalUnknown
        && AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status)
        && terminalSuccessHoldLease?.status === AMA_CLOSER_LEASE_STATUS.DISPATCHED
        && !(await isReclaimableDispatchedAmaCloserLeaseAsync(terminalSuccessHoldLease, {
          rootDir, hqRoot, readLaunchRequestStatusImpl, signal,
          now: dispatchContext.dispatchedAt,
        }))
      ) {
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: 'terminal-success-awaiting-audit-or-merged-signal',
        }));
        return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
      }
      if (
        !hammerEndedWithoutMerge
        && !advancedTerminalDispatchSuperseded
        && auditTerminalOutcome === 'succeeded'
      ) {
        existingDispatchStatus = 'unverified-terminal-success';
        releaseUnprovenTerminalHold = true;
        releaseUnprovenTerminalHoldError = 'audit-succeeded-without-merged-signal';
        releaseUnprovenTerminalHoldMerged = true;
        finalizeAmaCloserLeaseBestEffort({
          rootDir,
          leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: 'succeeded',
          now: dispatchContext.dispatchedAt,
          logger,
          repo,
          prNumber,
        });
      } else if (
        !hammerEndedWithoutMerge
        &&
        !advancedTerminalDispatchSuperseded
        && !mergedSignalUnknown
        && AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status)
      ) {
        existingDispatchStatus = 'unverified-terminal-success';
        releaseUnprovenTerminalHold = true;
        releaseUnprovenTerminalHoldError = null;
        releaseUnprovenTerminalHoldMerged = true;
        finalizeAmaCloserLeaseBestEffort({
          rootDir,
          leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: 'succeeded',
          now: dispatchContext.dispatchedAt,
          logger,
          repo,
          prNumber,
        });
      } else if (
        !hammerEndedWithoutMerge
        &&
        !advancedTerminalDispatchSuperseded
        &&
        auditTerminalOutcome
        && auditTerminalOutcome !== 'succeeded'
        && !AMA_CLOSER_ACTIVE_STATUSES.has(status)
      ) {
        existingDispatchStatus = 'failed';
        releaseUnprovenTerminalHold = true;
        releaseUnprovenTerminalHoldError = statusProbe?.error || null;
        finalizeAmaCloserLeaseBestEffort({
          rootDir,
          leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: terminalLaunchLeaseOutcome({ status, auditOutcome: auditTerminalOutcome }),
        launchRequestId: existingRecord.launchRequestId,
          now: dispatchContext.dispatchedAt,
          logger,
          repo,
          prNumber,
        });
      } else if (
        !hammerEndedWithoutMerge
        && !advancedTerminalDispatchSuperseded
        && AMA_CLOSER_TERMINAL_HOLD_STATUSES.has(status)
      ) {
        existingDispatchStatus = 'failed';
        releaseUnprovenTerminalHold = true;
        releaseUnprovenTerminalHoldError = 'terminal-success-status-without-audit-or-merged-signal';
        // `failed-without-merge` is a canonical AMA closer lease terminal
        // outcome; use it when a completed worker produced no merge/audit proof.
        finalizeAmaCloserLeaseBestEffort({
          rootDir,
          leaseIdentity: existingRecordLeaseIdentity,
          terminalOutcome: 'failed-without-merge',
          now: dispatchContext.dispatchedAt,
          logger,
          repo,
          prNumber,
        });
      } else if (!advancedTerminalDispatchSuperseded && !hammerEndedWithoutMerge) {
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: statusProbe?.error || null,
        }));
        return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
      }
    }
    if (releaseUnprovenTerminalHold) {
      if (auditTerminalOutcome === 'succeeded') {
        const mergeCommitSha = await fetchMergeCommitShaBestEffort({
          execFileImpl,
          repo,
          prNumber,
          logger,
        });
        const mergeSignalEmitted = await emitWorkerGitMergeSignalBestEffort({
          execFileImpl,
          hqPath,
          env,
          hqRoot,
          repo,
          prNumber,
          launchRequestId: existingRecord?.launchRequestId || null,
          mergeCommitSha,
          mergedBy: existingRecord?.workerClass || workerClass || 'hammer',
          mode: mergeMethod,
          logger,
        });
        if (!mergeSignalEmitted) {
          updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
            ...(current || existingRecord),
            lastObservedStatus: status,
            lastObservedAt: dispatchContext.dispatchedAt,
            lastError: 'git-merge-signal-emit-failed',
            closureAuthority: 'ham-terminal-remediation',
          }));
          return retainExistingAmaCloserDispatch(existingRecord, workerClass, status);
        }
        releaseUnprovenTerminalHoldError = null;
      }
      const tokenRecord = {
        ...existingRecord,
        lastObservedStatus: existingDispatchStatus || status,
        lastObservedAt: dispatchContext.dispatchedAt,
      };
      await recordAmaCloserReviewerPassTokens({
        rootDir,
        hqRoot,
        repo,
        prNumber,
        record: tokenRecord,
        status: existingDispatchStatus || status,
        observedAt: dispatchContext.dispatchedAt,
        ledgerTarget: dispatchContext.ledgerTarget || null,
        ledgerDbPath: dispatchContext.ledgerDbPath || null,
        env: process.env,
        pollDelaysMs: dispatchContext.closerTokenRollupPollDelaysMs || undefined,
        logger,
      });
      updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
        ...(current || existingRecord),
        lastObservedStatus: status,
        lastObservedAt: dispatchContext.dispatchedAt,
        lastError: releaseUnprovenTerminalHoldError,
      }));
      if (releaseUnprovenTerminalHoldMerged) {
        const rawHammerCleanup = await cleanupHammerCloserWorker({
        cleanupScratchImpl,
          prNumber,
          workerClass,
          existingRecord,
          hqPath,
          hqRoot,
          execFileImpl,
          logger,
          reason: auditTerminalOutcome === 'succeeded'
            ? 'terminal-audit-merge-signal-recovered'
            : 'terminal-merged-producer-evidence-recovered',
        });
        const hammerCleanup = logHammerCleanupFailure(rawHammerCleanup, {
          logger,
          repo,
          prNumber,
          phase: auditTerminalOutcome === 'succeeded'
            ? 'terminal-audit-merge-signal-recovered'
            : 'terminal-merged-producer-evidence-recovered',
        });
        return noAmaDispatch({
          dispatched: false,
          skipMergeAgent: true,
          reason: 'current-head-hammer-terminal-remediation-merged',
          workerClass: existingRecord?.workerClass || workerClass,
          dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
          launchRequestId: existingRecord.launchRequestId || null,
          promptPath: existingRecord.promptPath || null,
          ...(hammerCleanup ? { hammerCleanup } : {}),
        });
      }
    }
    if (status === 'unknown') {
      launchRequestProbe = launchRequestProbe || await readLaunchRequestStatusImpl({
        launchRequestId: existingRecord.launchRequestId,
        ledgerTarget: dispatchContext.ledgerTarget || null,
        ledgerDbPath: dispatchContext.ledgerDbPath || null,
        env: process.env,
        hqRoot,
        rootDir,
      });
      const launchRequestStatus = terminalCloserLaunchStatus(launchRequestProbe?.row);
      if (launchRequestProbe?.ok && isTerminalLaunchRequestStatus(launchRequestProbe.row)
        && AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_STATUSES.has(launchRequestStatus)) {
        status = amaCloserStatusFromTerminalLaunchRequestStatus(launchRequestProbe.row);
        existingDispatchStatus = status;
        const capFinalDecision = await reconcileCapFinalDecision(status);
        if (capFinalDecision) return capFinalDecision;
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: `dispatch-status-unknown-terminal-lrq-${launchRequestStatus}`,
        }));
        if (AMA_CLOSER_TERMINAL_LAUNCH_REQUEST_OPERATOR_HOLD_STATUSES.has(status)) {
          finalizeAmaCloserLeaseBestEffort({
            rootDir,
            leaseIdentity: existingRecordLeaseIdentity,
            terminalOutcome: terminalLaunchLeaseOutcome({ status }),
            launchRequestId: existingRecord.launchRequestId,
            now: dispatchContext.dispatchedAt,
            logger,
            repo,
            prNumber,
          });
          return noAmaDispatch({
            dispatched: false,
            skipMergeAgent: true,
            reason: dispatchStatusReason(status),
            workerClass: existingRecord.workerClass || workerClass,
            dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
            launchRequestId: existingRecord.launchRequestId || null,
            promptPath: existingRecord.promptPath || null,
          });
        }
      } else {
        updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => ({
          ...(current || existingRecord),
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
          lastError: statusProbe?.error || launchRequestProbe?.reason || null,
        }));
        return noAmaDispatch({
          dispatched: false,
          skipMergeAgent: true,
          reason: 'dispatch-status-unknown',
          workerClass: existingRecord.workerClass || workerClass,
          dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
          launchRequestId: existingRecord.launchRequestId || null,
          promptPath: existingRecord.promptPath || null,
        });
      }
    }
    if (AMA_CLOSER_RETRYABLE_STATUSES.has(status)) {
      // Keep the terminal status read from HQ for the capacity scan below.
      // A missing lease plus an unreadable ledger otherwise resurrects the
      // old running record and delays this already-admitted retry until age-out.
      updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => (
        current?.launchRequestId === existingRecord.launchRequestId && !isPreReceiptIntent(current)
          && !AMA_CLOSER_DISPATCH_RECORD_TERMINAL_STATUSES.has(normalizeWorkerRunStatus(current.lastObservedStatus))
          ? { ...current, lastObservedStatus: status, lastObservedAt: dispatchContext.dispatchedAt || new Date().toISOString() }
          : null
      ));
      finalizeAmaCloserLeaseBestEffort({
        rootDir,
        leaseIdentity: existingRecordLeaseIdentity,
        terminalOutcome: infrastructureReadPark ? `retryable-${parkReason}`
          : laneBusyPark ? 'deferred' : terminalLaunchLeaseOutcome({ status,
          headAdvanced: existingDispatchHeadAdvanced && !hammerEndedWithoutMerge }),
        launchRequestId: existingRecord.launchRequestId,
        now: dispatchContext.dispatchedAt,
        logger,
        repo,
        prNumber,
      });
      const hammerCleanup = await cleanupHammerCloserWorker({
        cleanupScratchImpl,
        prNumber,
        workerClass,
        existingRecord,
        hqPath,
        hqRoot,
        execFileImpl,
        logger,
        reason: `terminal-status-${status}`,
      });
      logHammerCleanupFailure(hammerCleanup, { logger, repo, prNumber, phase: 'terminal' });
      await recordAmaCloserReviewerPassTokens({
        rootDir,
        hqRoot,
        repo,
        prNumber,
        record: {
          ...existingRecord,
          lastObservedStatus: status,
          lastObservedAt: dispatchContext.dispatchedAt,
        },
        status,
        observedAt: dispatchContext.dispatchedAt,
        ledgerTarget: dispatchContext.ledgerTarget || null,
        ledgerDbPath: dispatchContext.ledgerDbPath || null,
        env: process.env,
        pollDelaysMs: dispatchContext.closerTokenRollupPollDelaysMs || undefined,
        logger,
      });
      let hostRestartVoided = false;
      if (status === 'failed' && !hammerEndedWithoutMerge && existingRecord.launchRequestId
        && isHammerWorkerClass(existingRecord.workerClass || workerClass)) {
        const hostRestart = await voidHostRestartLostCloser({ rootDir, hqRoot, repo, prNumber,
          record: existingRecord, dispatchIdentity: existingDispatchIdentity, updateRecord: updateDispatchRecord,
          launchRequestProbe, readLaunchRequestStatusImpl, dispatchContext, logger });
        launchRequestProbe = hostRestart.probe;
        hostRestartVoided = hostRestart.outcome?.voided === true;
        if (isVoidTerminalClass(launchRequestProbe?.row?.failure_class) && !hostRestartVoided) {
          return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
            reason: 'host-restart-refund-unavailable', recoveryWait: true });
        }
      }
      // CLOSERREUSE-01: a hammer that died of an infrastructure cause and
      // pushed nothing gets its dispatch refunded, so the retry cap below
      // re-arms it within the series' budget (see dead-hammer-rearm.mjs).
      let deadHammerRearmOutcome = null;
      if (status === 'failed' && !endedCustodyRetry && !hammerEndedWithoutMerge && !existingDispatchHeadAdvanced && !hostRestartVoided) {
        const deadHammerRearm = await maybeRearmInfraDeadHammer({
          rootDir,
          hqRoot,
          repo,
          prNumber,
          jobKey: reviewedSha,
          record: existingRecord,
          workerClass,
          currentHeadSha: targetRemediationSha,
          launchRequestProbe,
          readLaunchRequestStatusImpl,
          ledgerTarget: dispatchContext.ledgerTarget || null,
          ledgerDbPath: dispatchContext.ledgerDbPath || null,
          env: process.env,
          now: dispatchContext.dispatchedAt,
          // A revoked grant or boot crash is refunded only when the re-dispatch
          // would land on another harness than the one that died.
          nextDispatchDiffersImpl: async () => {
            const next = await resolveCloserDispatchHarnessImpl({
              rootDir,
              workerClass,
              codexAccountPolicy: codexWorkerAccountPolicy('roles.adversarial.merge_authority.worker_class', workerClass, { env }),
              fallbackWorkerClasses: Array.isArray(cfg?.workerClassFallback) ? cfg.workerClassFallback : [],
              hqPath,
              execFileImpl,
              env,
              signal,
            });
            const died = existingRecord.dispatchWorkerClass || existingRecord.workerClass || workerClass;
            return Boolean(next?.workerClass) && next.workerClass !== died;
          },
        });
        deadHammerRearmOutcome = deadHammerRearm;
        // Log an infrastructure death once per launch, refunded or not. The
        // launch is re-observed on every tick until a re-dispatch replaces the
        // record, so the logged launch is stored on the record
        // (`infraRearmLoggedLaunchRequestId`). `already-refunded` and
        // `suppressed` are never logged; a non-infra failure keeps its charge
        // silently, as before.
        if (deadHammerRearm.cause
          && !['not-infrastructure', 'already-refunded', 'suppressed'].includes(deadHammerRearm.reason)
          && existingRecord.infraRearmLoggedLaunchRequestId !== existingRecord.launchRequestId) {
          logAmaCloserDispatchEvent(logger, 'ama_closer.infra_dead_hammer_rearm', {
            repo,
            prNumber,
            headSha: existingRecord.headSha || null,
            launchRequestId: existingRecord.launchRequestId,
            ...deadHammerRearm,
          }, { level: deadHammerRearm.rearmed ? 'info' : 'warn' });
          updateDispatchRecord(rootDir, existingDispatchIdentity, (current) => (
            current?.launchRequestId === existingRecord.launchRequestId
              ? { ...current, infraRearmLoggedLaunchRequestId: existingRecord.launchRequestId }
              : null
          ));
        }
      }
      // INCONCLUSIVERETRY-01b: a launch that failed before any closer helper
      // could conclude (never started, checkout/provision/bootstrap failure)
      // and pushed nothing is refunded in full and owned, not counted.
      if (status === 'failed' && !endedCustodyRetry && !chargedWriterRefusal && !hammerEndedWithoutMerge && !existingDispatchHeadAdvanced
        && deadHammerRearmOutcome?.rearmed !== true && !hostRestartVoided && existingRecord.launchRequestId
        && existingRecord.headSha === targetRemediationSha
        && isHammerWorkerClass(existingRecord.workerClass || workerClass)) {
        const launchClass = classifyCloserOutcome({
          reason: hammerNoMergeDetails({ hqRoot, launchRequestId: existingRecord.launchRequestId,
            runId: existingRecord.workerRunId, raw: null }).lastPhase,
          failureClass: launchRequestProbe?.row?.failure_class });
        if (launchClass.kind === 'inconclusive') {
          inconclusiveOutcome = launchClass;
          refundInconclusiveCloserLaunch({ rootDir, repo, prNumber, jobKey: reviewedSha,
            record: existingRecord, dispatchIdentity: existingDispatchIdentity, updateRecord: updateDispatchRecord,
              now: dispatchContext.dispatchedAt, logger });
        }
      }
      // CLOSERRETRY-01: a launch that ended with the PR open and the head
      // unmoved delivered neither a merge nor a push. Key it on (PR, head,
      // failure class) so the gate before the prompt load can refuse a repeat.
      // An infrastructure death that was just refunded never ran its close and
      // keeps its own one-per-series re-arm instead of spending the key.
      // A deferral for infrastructure reads or a busy lane is an observation, not
      // an attempt to close: it spends no key.
      if (status === 'failed' && !endedCustodyRetry && !existingDispatchHeadAdvanced && existingRecord.headSha
        && !laneBusyPark && !infrastructureReadPark && !inconclusiveOutcome
        && !hammerStopRelease?.hammerStop?.baselineFailureBase
        && deadHammerRearmOutcome?.rearmed !== true && !hostRestartVoided) {
        try {
          recordCloserNoDeliveryAttempt(rootDir, { repo, prNumber }, {
            headSha: existingRecord.headSha,
            failureClass: hammerNoDeliveryClass
              || (deadHammerRearmOutcome?.failureClass ? `launch:${deadHammerRearmOutcome.failureClass}` : 'launch-failed'),
            launchRequestId: existingRecord.launchRequestId,
            // A launch without an LRQ id is still one attempt across polls.
            attemptKey: closerNoDeliveryAttemptKey(existingRecord),
            workerClass: existingRecord.dispatchWorkerClass || existingRecord.workerClass || workerClass,
            now: dispatchContext.dispatchedAt,
          });
        } catch (error) {
          // A missed record only leaves the older per-head bounds in charge.
          logger?.warn?.(`[ama-closer] no-delivery attempt record failed for ${repo}#${prNumber}: ${error?.message || error}`);
        }
      }
      if (hammerEndedWithoutMerge && hammerShouldHandoff && !inconclusiveOutcome
        && !isRepairableNoMerge(hammerStopRelease?.hammerStop) && !hammerStopRelease?.hammerStop?.baselineFailureBase
        && reviewState?.reviewCycleExhausted === true) {
        const successor = await handoffEndedCloser(hammerEndedHead, {
          allowHammerFallback: strictExactHeadHammerFindings && sameFullReviewHead(hammerEndedHead, prMetadata.headSha),
        });
        if (successor?.action !== 'fallback') {
          return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
            reason: successor?.status || 'needs-closer', successor });
        }
      }
      if (inconclusiveOutcome && !custodyPending && !endedCustodyRetry) {
        const backoff = await ownInconclusiveCloserRetry({ rootDir, hqRoot, repo, prNumber,
          headSha: existingRecord.headSha, launchRequestId: existingRecord.launchRequestId,
          ...(inconclusiveOutcome.reason === 'canonical-validation-deferred' ? { currentHeadSha: queuedHead } : {}),
          reason: inconclusiveOutcome.reason, cfg, now: dispatchContext.dispatchedAt, deliverAlertImpl, logger });
        if (backoff) return backoff;
      }
    }
    if (
      !custodyPending
      && !releaseUnprovenTerminalHold
      && !advancedTerminalDispatchSuperseded
      && !AMA_CLOSER_RETRYABLE_STATUSES.has(status)
    ) {
      return noAmaDispatch({ dispatched: false, reason: dispatchStatusReason(status) });
    }
  } else if (existingRecordHasLivePendingInterruption) {
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'lease-held',
      existingLease: existingLeaseBeforeDispatch,
    });
  } else if (prelaunchSlowRetry && !existingRecordIsReclaimableInterruption) {
    slowRetryNote = await notePrelaunchRefusalSlowRetry({
      plan: prelaunchSlowRetry,
      record: existingRecord,
      repo,
      prNumber,
      headSha: existingRecord?.headSha || targetRemediationSha,
      persistImpl: (prelaunchRefusalSlowRetry) => updateDispatchRecord(
        rootDir,
        existingDispatchIdentity,
        (current) => (current ? { ...current, prelaunchRefusalSlowRetry } : null),
      ),
      deliverAlertImpl,
      logger,
      nowIso: dispatchContext?.dispatchedAt || new Date().toISOString(),
    });
    const prelaunchRefusal = {
      kind: prelaunchSlowRetry.kind,
      refusal: prelaunchSlowRetry.refusal,
      startedAt: prelaunchSlowRetry.startedAt,
      windowEndsAt: prelaunchSlowRetry.windowEndsAt,
      nextAttemptAt: prelaunchSlowRetry.nextAttemptAt,
      paged: slowRetryNote.paged,
    };
    if (prelaunchSlowRetry.phase === 'wait') {
      // The closer owns the PR on a bounded clock; automated recovery waits.
      return noAmaDispatch({
        dispatched: false,
        skipMergeAgent: true,
        recoveryWait: true,
        reason: prelaunchSlowRetry.kind === 'branch-holder'
          ? 'dispatch-branch-holder-block-exhausted'
          : PRELAUNCH_REFUSAL_SLOW_RETRY_WAIT_REASON,
        prelaunchRefusal,
      });
    }
    if (prelaunchSlowRetry.phase === 'exhausted') {
      // Retries stopped and the operator was paged with the refusal text.
      return noAmaDispatch(prelaunchSlowRetry.kind === 'branch-holder'
        ? {
          dispatched: false,
          skipMergeAgent: true,
          recoveryWait: true,
          reason: 'dispatch-branch-holder-block-exhausted',
          prelaunchRefusal,
        }
        : { dispatched: false, reason: 'dispatch-retry-exhausted', prelaunchRefusal });
    }
    // `due`: fall through to one slow-cadence dispatch attempt.
  } else if (
    existingRecord
    && !custodyPending
    && !approvalCap.operatorApprovalApplied
    && Number(existingRecord.retryCount || 0) - Number(existingRecord.unexecutedRefundCount || 0)
      - dependencyWaitRefundCount(rootDir, { repo, prNumber }, existingRecord.headSha) >= AMA_CLOSER_REDISPATCH_BOUND
    && !existingRecordIsReclaimableInterruption
    && !existingRecordIsBranchHolderBlocked
    && !existingRecordIsRevalidatableBranchMissing
    && existingRecord.state !== 'dispatch-configuration-refused'
  ) {
    // Genuine completed failures are bounded; an interrupted in-flight dispatch
    // (watcher SIGTERM'd mid-launch, e.g. a deploy bounce) is reclaimed below
    // after its stale `pending` lease proves the owner died/outlived the launch
    // loop, or after the lease reaper already removed that stale pending lease.
    return noAmaDispatch({ dispatched: false, reason: 'dispatch-retry-exhausted' });
  } else if (
    existingRecordIsBranchHolderBlocked
    && !existingRecordIsReclaimableBranchHolderBlock
    && existingBranchHolderBlockCount >= AMA_CLOSER_BRANCH_HOLDER_BLOCK_BOUND
  ) {
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'dispatch-branch-holder-block-exhausted',
      workerClass: existingRecord.workerClass || workerClass,
      dispatchId: existingRecord.dispatchId || existingRecord.launchRequestId || null,
      launchRequestId: existingRecord.launchRequestId || null,
      promptPath: existingRecord.promptPath || null,
    });
  }

  // Reconciliation above can supersede an earlier live-worker projection.
  // Keep retry descendants from the ledger probe; status alone proves no absence.
  if (existingRecord?.launchRequestId && prefetchedLaunchRequestProbe?.ok) {
    sharedNextAction = reviseClosureNextAction(sharedNextAction, { launches: { closer: {
      headSha: prMetadata.headSha, launchRequestId: existingRecord.launchRequestId,
      probe: prefetchedLaunchRequestProbe,
      outcome: launchRequestOwned(prefetchedLaunchRequestProbe) === false ? 'no-merge' : null,
      retryable: true, attempt: existingRecord.retryCount ?? null,
    } } });
  }
  observeSharedDecision(sharedNextAction);
  if (mergeabilityUnknown) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
    recoveryWait: true, reason: deferredPark && !hasHammerDispatchIntent(sharedNextAction, decisionIdentity)
      ? sharedNextAction.decision.reason : 'pr-mergeability-unknown' });
  const capReport = sharedNextAction.decision.row === 'R07-stop'
    && (sharedNextAction.snapshot.observations.policy?.value?.hammerCap?.retryExhausted
      || sharedNextAction.snapshot.observations.policy?.value?.hammerCap?.lifetimeExhausted);
  // The shared selector can park a label-only review before hammer admission.
  // Still reach its existing durable comment/page after ownership reconciliation.
  const operatorLabelHold = sharedNextAction.decision.action === 'operator-hold'
    && reviewState?.operatorLabelFindings?.allGated && reviewState.headSha === prMetadata?.headSha
    && sharedNextAction.decision.reason === reviewState.operatorLabelFindings.gated[0]?.reason;
  if (!hasHammerDispatchIntent(sharedNextAction, decisionIdentity) && !resumeCertifiedPark && !capReport && !operatorLabelHold) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      ...(hammerDispatchMismatch(selectedNextAction, sharedNextAction, decisionIdentity, { logger }) || { reason: sharedNextAction.decision.reason }), recoveryWait: true, eligibilityRejected: !verdict.eligible, nextActionShared: sharedNextAction });
  }

  // A same-PR remediation worker owns the branch. Check before the append-only
  // authority audit, prompt write, and quota probe: no closer attempt exists yet.
  const activeFollowUp = findActiveRemediationJob(rootDir, { repo, prNumber });
  if (activeFollowUp && !ownerProofRecovery) {
    logger.log?.(`[ama-closer] deferred ${repo}#${prNumber}: remediation job ${activeFollowUp.jobId} ${activeFollowUp.status}`);
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'active-remediation-job' });
  }

  // Resolve label holds only after route admission, stop releases, terminal
  // launch/lease reconciliation and same-PR remediation ownership checks.
  if (reviewState?.operatorLabelFindings?.allGated && reviewState.headSha === prMetadata?.headSha) {
    const gates = reviewState.operatorLabelFindings.gated.map(({ check, label, reason }) => ({ check, label, reason }));
    return noAmaDispatch(await holdForOperatorLabels({ rootDir, repo, prNumber,
      headSha: prMetadata.headSha, gates, deliverAlertImpl, logger, now: dispatchContext?.dispatchedAt,
      postCommentImpl: async ({ body }) => {
        await execGhWithRetry({ execFileImpl, args: ['api', `repos/${repo}/issues/${prNumber}/comments`,
          '--method', 'POST', '-f', `body=${filterGitHubBody(body, { repo, reviewerHeadSha: prMetadata.headSha })}`], env, signal });
        return { posted: true };
      } }));
  }
  if (prMetadata?.isOpen === true && prMetadata?.headSha) {
    const classification = await resolveOperatorLabelGateFailuresWithRetry({ rollup: prMetadata.statusCheckRollup,
      repo: dispatchContext?.repo, headSha: prMetadata.headSha, execFileImpl, env, signal,
      requiredContexts: prMetadata.branchProtection?.requiredContexts },
      { delaysMs: operatorLabelClassificationRetryDelaysMs });
    throwIfAborted(signal);
    if (classification.inconclusive) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      recoveryWait: true, reason: 'operator-label-classification-pending' });
    const labelGates = classification.gates;
    const rootDir = dispatchContext?.rootDir || SUBMODULE_ROOT;
    const repo = dispatchContext?.repo;
    // Require independent exact-head CI evidence as well as the typed audit.
    // Match the latest charged launch and audit timestamp; never refund a
    // different series or an unobserved hammer-reported refusal.
    let audit;
    try { audit = readAmaAuditEntry(dispatchContext?.hqRoot || DEFAULT_HQ_ROOT, repo, prNumber, prMetadata.headSha); }
    catch { /* An unreadable audit cannot authorize a refund; existing audit gates handle it. */ }
    const attempt = audit?.attempts?.at(-1);
    if (audit?.status === 'deferred' && labelGates.some(g => g.reason === attempt?.reason)) {
      const ledger = readHammerRetryCapLedger(rootDir, { repo, prNumber });
      const record = listAmaCloserDispatchRecordsForPr(rootDir, { repo, prNumber })
        .filter(r => r.launchRequestId && isHammerWorkerClass(r.workerClass) && r.headSha === ledger?.lastDispatchedHeadSha
          && r.headSha === prMetadata.headSha && r.reviewedSha === ledger?.jobKey)
        .sort((a, b) => Date.parse(b.dispatchedAt) - Date.parse(a.dispatchedAt))[0];
      if (record && Date.parse(attempt.startedAt) >= Date.parse(record.dispatchedAt)) {
        const refund = refundUnexecutedHammerDispatch(rootDir, { repo, prNumber }, {
          jobKey: ledger.jobKey, headSha: record.headSha,
          launchRequestId: record.launchRequestId, now: dispatchContext.dispatchedAt,
        });
        if (refund.refunded || (refund.reason === 'already-refunded'
          && ledger.unexecutedLaunchRequestIds?.includes(record.launchRequestId))) {
          updateDispatchRecord(rootDir, { repo, prNumber, headSha: record.headSha }, current => {
            if (current?.launchRequestId !== record.launchRequestId
              || current.labelGateRefundedLaunchRequestId === record.launchRequestId) return null;
            return { ...current, labelGateRefundedLaunchRequestId: record.launchRequestId,
              unexecutedRefundCount: Number(current.unexecutedRefundCount || 0) + 1 };
          });
        }
      }
    }
    if (labelGates.length) return noAmaDispatch(await holdForOperatorLabels({ rootDir, repo, prNumber,
      headSha: prMetadata.headSha, prMetadata, gates: labelGates, deliverAlertImpl, logger, now: dispatchContext?.dispatchedAt }));
  }

  assertAmaAuditOwner({
    hqRoot,
    ownerUser,
    currentUser: dispatchContext.currentUser,
  });

  const custodyRedrive = custodyPending && sharedNextAction.decision.reason === 'custody-redrive';
  if (custodyRedrive) {
    // Preserve the evidence for the next probe until ownership is settled.
    if (custodyPending.source?.redrive?.unsettled) return noAmaDispatch({
      dispatched: false, skipMergeAgent: true, recoveryWait: true, reason: 'custody-redrive-backoff',
    });
    dispatchReason = 'custody-redrive';
  } else {
    const held = await gateDeferredSourceCustody({ rootDir, hqRoot, repo, prNumber,
      headSha: prMetadata.headSha, now: dispatchContext.dispatchedAt, cfg, deliverAlertImpl, logger });
    if (held) return held;
  }

  // ── Hammer retry cap (per-PR, robust across head churn) ────────────────────
  // The per-head redispatch bound above resets whenever a hammer moves the head,
  // so it cannot stop the re-hammer loop that burned the weekly Codex quota on
  // 2026-07-05 (189 hammer dispatches; #3116 ×10, #3120 ×7). This per-PR ledger —
  // anchored to the STABLE reviewed-head job key, not the churning PR head —
  // bounds hammer dispatch to ONE retry (2 total) across every head a hammer
  // authors, then fails loud via a GBI operator alert and suppresses further
  // dispatch. Composes with MSM-01 (hammer-merges-under-lease): this is the
  // safety cap, not a replacement, and it only bounds the re-dispatch count.
  if (isHammerWorkerClass(workerClass) && !ownerProofRecovery && !custodyRedrive) {
    const hammerCapIdentity = { repo, prNumber };
    const hammerRetryLedger = readHammerRetryCapLedger(rootDir, hammerCapIdentity);
    const inconclusiveBackoff = await gateInconclusiveCloserRetry({ rootDir, repo, prNumber,
      headSha: prMetadata.headSha, now: dispatchContext.dispatchedAt, deliverAlertImpl, logger });
    if (inconclusiveBackoff) return inconclusiveBackoff;
    const hammerLifetimeDispatchCeiling = normalizeHammerLifetimeDispatchCeiling(
      cfg?.hammerLifetimeDispatchCeiling,
    );
    if (hammerLifetimeDispatchCeiling === 0) {
      return noAmaDispatch({
        dispatched: false,
        skipMergeAgent: false,
        reason: 'hammer-disabled',
      });
    }
    // The per-PR counter increments only on the CONFIRMED-launch path below (not
    // pre-exec like the per-head record), so an interrupted-in-flight dispatch
    // never bumped it — there is no phantom increment to reclaim here. A deploy
    // bounce mid-launch simply never counted, which is the correct fail-safe.
    const hammerRetryCapDecision = evaluateHammerRetryCap(hammerRetryLedger, {
      jobKey: reviewedSha,
      headSha: targetRemediationSha,
      lifetimeDispatchCeiling: hammerLifetimeDispatchCeiling,
    });
    sharedNextAction = reviseClosureNextAction(sharedNextAction, { policy: {
      ...sharedNextAction.snapshot.observations.policy?.value,
      hammerCap: { headSha: prMetadata.headSha, retryExhausted: hammerRetryCapDecision.capExhausted,
        lifetimeExhausted: hammerRetryCapDecision.lifetimeCapExhausted, recordedAt: hammerRetryCapDecision.recordedAt,
        ...(hammerRetryCapDecision.operatorApprovalApplied ? { operatorApprovalApplied: true } : {}) },
    } });
    observeSharedDecision(sharedNextAction);
    if (hammerRetryCapDecision.capExhausted) {
      const hammerSeriesCapExhausted = hammerRetryCapDecision.alreadySuppressed
        || hammerRetryCapDecision.nextAttemptCount > HAMMER_RETRY_CAP_TOTAL_DISPATCHES;
      const hammerTargetCapExhausted = !hammerRetryCapDecision.lifetimeCapExhausted
        && !hammerSeriesCapExhausted
        && hammerRetryCapDecision.targetRedriveCapExhausted;
      return await suppressHammerRetryCapExhaustion({
        rootDir,
        identity: hammerCapIdentity,
        repo,
        prNumber,
        jobKey: reviewedSha,
        headSha: targetRemediationSha,
        attemptCount: hammerRetryCapDecision.lifetimeCapExhausted
          ? hammerRetryCapDecision.priorLifetimeCount
          : hammerTargetCapExhausted
          ? hammerRetryCapDecision.priorTargetAttemptCount
          : hammerRetryCapDecision.priorAttemptCount,
        cap: hammerRetryCapDecision.lifetimeCapExhausted
          ? hammerLifetimeDispatchCeiling
          : hammerTargetCapExhausted
          ? HAMMER_RETRY_CAP_TOTAL_DISPATCHES
          : HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
        lifetime: hammerRetryCapDecision.lifetimeCapExhausted,
        target: hammerTargetCapExhausted,
        workerClass,
        existingRecord,
        alertAlreadyEmitted: hammerRetryCapDecision.lifetimeCapExhausted
          ? hammerRetryCapDecision.lifetimeAlertAlreadyEmitted
          : hammerTargetCapExhausted
          ? hammerRetryCapDecision.targetAlertAlreadyEmitted
          : hammerRetryCapDecision.seriesAlertAlreadyEmitted,
        finalRound: dispatchContext?.dispatchReason === 'exhausted-final-hammer',
        gateReasons: [...(dispatchContext?.daemonFailureReasons || []),
          ...(finalHammerRetryReason ? [finalHammerRetryReason] : []),
          ...(existingRecord?.lastError ? [existingRecord.lastError]
            : (existingRecord?.dispatchReason === 'exhausted-final-hammer'
              || dispatchContext?.dispatchReason === 'exhausted-final-hammer')
              ? [existingRecord?.outcome || 'terminal-launch-without-merge'] : [])],
        hammerStop: hammerStopRelease?.hammerStop || readHammerStopForHead({
          hqRoot, repo, prNumber, headSha: targetRemediationSha, reviewedSha, logger,
        }),
        deliverAlertImpl,
        logger,
        now: dispatchContext.dispatchedAt,
      });
    }
  }

  if (!hasHammerDispatchIntent(sharedNextAction, decisionIdentity) && !resumeCertifiedPark) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
      ...(hammerDispatchMismatch(selectedNextAction, sharedNextAction, decisionIdentity, { logger }) || { reason: sharedNextAction.decision.reason }), nextActionShared: sharedNextAction });
  }

  // CLOSERRETRY-01: a closer that already ended twice on this exact head without
  // a merge or a push, in the same failure class, is not dispatched a third time.
  // Each attempt reloads the whole repository context. A new head, a different
  // failure class, or an operator re-drive (the APPROVALREARM-01 allowance, or
  // `npm run reset-pr`, which removes the ledger) makes the PR eligible. Placed
  // before the prompt write,
  // harness resolution and quota probe, so a skipped repeat costs none of them.
  if (!custodyRedrive) {
    const noDeliveryIdentity = { repo, prNumber };
    const noDeliveryHead = prMetadata?.headSha || targetRemediationSha;
    const redrive = approvalCap.operatorApprovalApplied
      ? { key: `approval:${readHammerRetryCapLedger(rootDir, noDeliveryIdentity)?.operatorApprovalRearms?.[noDeliveryHead]?.grantedAt || 'applied'}` }
      : null;
    let redriveApplied = null;
    if (redrive && noDeliveryHead) {
      try {
        redriveApplied = applyCloserOperatorRedrive(rootDir, noDeliveryIdentity, {
          headSha: noDeliveryHead, redriveKey: redrive.key, now: dispatchContext.dispatchedAt });
      } catch (error) {
        logger?.warn?.(`[ama-closer] no-delivery re-drive reset failed for ${repo}#${prNumber}: ${error?.message || error}`);
      }
    }
    const noDeliveryGate = redrive && redriveApplied?.reset === true
      ? { skip: false, reason: 'operator-redrive' }
      : evaluateCloserNoDeliveryGate(readCloserNoDeliveryLedger(rootDir, noDeliveryIdentity),
        { headSha: noDeliveryHead });
    if (redriveApplied?.reset) {
      logAmaCloserDispatchEvent(logger, 'ama_closer.no_delivery_redrive', {
        repo, prNumber, headSha: noDeliveryHead, reason: redriveApplied.reason }, { level: 'info' });
    }
    if (noDeliveryGate.skip) {
      let skipped = { skippedCount: null, persisted: false };
      try {
        skipped = recordCloserRepeatSkipped(rootDir, noDeliveryIdentity, {
          headSha: noDeliveryHead, failureClass: noDeliveryGate.failureClass, now: dispatchContext.dispatchedAt });
      } catch (error) {
        logger?.warn?.(`[ama-closer] skipped-repeat record failed for ${repo}#${prNumber}: ${error?.message || error}`);
      }
      logAmaCloserDispatchEvent(logger, CLOSER_REPEAT_SKIPPED_EVENT, {
        repo, prNumber, headSha: noDeliveryHead, failureClass: noDeliveryGate.failureClass,
        gate: noDeliveryGate.reason, priorAttempts: noDeliveryGate.priorAttempts,
        lastLaunchRequestId: noDeliveryGate.lastLaunchRequestId, skippedCount: skipped.skippedCount,
        skipPersisted: skipped.persisted,
        message: 'closer not re-dispatched: repeated terminal no-delivery attempts exist for this head and failure class; '
          + 'a new head, a different failure class or an operator re-drive makes the PR eligible',
      }, { level: 'warn' });
      // The existing stuck signal: needsOperator without a new label.
      return noAmaDispatch({
        dispatched: false,
        skipMergeAgent: true,
        needsOperator: true,
        reason: CLOSER_REPEAT_SKIPPED_REASON,
        failureClass: noDeliveryGate.failureClass,
        priorAttempts: noDeliveryGate.priorAttempts,
        workerClass: existingRecord?.dispatchWorkerClass || existingRecord?.workerClass || workerClass,
        dispatchId: existingRecord?.dispatchId || existingRecord?.launchRequestId || null,
        launchRequestId: existingRecord?.launchRequestId || null,
        promptPath: existingRecord?.promptPath || null,
      });
    }
  }

  // Persist the prompt under watcher-owned repo state and pass that path
  // to `hq dispatch --prompt`. This avoids cross-user writes into HQ_ROOT.
  let promptPath;
  // An interrupted in-flight dispatch already bumped retryCount before it was
  // killed without completing an attempt. Roll that phantom increment back so
  // the redispatch bound reflects only genuine completed failures and does not
  // inflate across repeated deploy-bounce interruptions.
  const priorRetryCount = existingRecordIsReclaimableInterruption
    ? Math.max(0, Number(existingRecord?.retryCount || 1) - 1)
    : existingRecordIsRevalidatableBranchMissing
      ? 0
    : Number(existingRecord?.retryCount || 0);

  // HHR harness-fallback: resolve the PHYSICAL harness the closer runs on. The
  // LOGICAL `workerClass` above still drives the prompt (terminal remediation),
  // trailers, and merge-under-lease behavior; only `--worker-class` swaps to an
  // available harness when the configured harness's provider is quota-grounded
  // (`hq fleet quota status`). This is placed after every early-return gate so
  // the fleet-quota read + audit only run when we are committed to a launch. It
  // auto-reverts to the primary the moment the provider recovers to `ok`.
  let dispatchWorkerClass = workerClass;
  let harnessFallback = null;
  try {
    throwIfAborted(signal);
    harnessFallback = await resolveCloserDispatchHarnessImpl({
      rootDir,
      workerClass,
      codexAccountPolicy: codexWorkerAccountPolicy('roles.adversarial.merge_authority.worker_class', workerClass, { env }),
      fallbackWorkerClasses: Array.isArray(cfg?.workerClassFallback) ? cfg.workerClassFallback : [],
      hqPath,
      execFileImpl,
      env,
      signal,
    });
    throwIfAborted(signal);
  } catch (err) {
    throwIfAborted(signal);
    // CLOSERFALLBACKFAILOPEN-01: fail open only when the persisted quota state
    // does not ground the primary; a grounded primary takes the fallback, and an
    // unreadable state defers to the next pass. Never dispatch a held primary.
    harnessFallback = resolveHarnessAfterResolverError({ workerClass, rootDir, error: err,
      fallbackWorkerClasses: Array.isArray(cfg?.workerClassFallback) ? cfg.workerClassFallback : [] });
    logAmaCloserDispatchEvent(logger, 'ama_closer.harness_fallback_resolver_error', {
      repo, prNumber, workerClass, error: harnessFallback.error,
      decision: harnessFallback.resolverErrorDecision, to: harnessFallback.to || null,
    }, { level: 'warn' });
  }
  const harnessHoldReason = harnessFallback?.reason === 'all-fallbacks-grounded'
    ? 'all-fallbacks-grounded' : `harness-hold:${harnessFallback?.reason || 'unknown'}`;
  if (harnessFallback?.fellBack === true && harnessFallback.workerClass) {
    dispatchWorkerClass = harnessFallback.workerClass;
  }
  const osgRemediatorRoute = !harnessFallback?.hold && isHammerWorkerClass(workerClass)
    ? await resolveOsgRemediatorRouteImpl({ current: { workerClass: dispatchWorkerClass },
      kind: 'hammer', rootDir, repo, prNumber, env, log: logger })
    : { workerClass: dispatchWorkerClass };
  dispatchWorkerClass = osgRemediatorRoute.workerClass;
  const harnessResolution = {
    ...(harnessFallback?.pooled ? { accountProposal: {
      identity: harnessFallback.identity, tokenAccountId: harnessFallback.tokenAccountId || null,
      brokerProvider: harnessFallback.brokerProvider || null, reason: harnessFallback.reason,
      ...(harnessFallback.conflictKey ? { conflictKey: harnessFallback.conflictKey } : {}),
      evidenceGeneration: harnessFallback.evidenceGeneration || null,
    } } : {}),
    workerClass: dispatchWorkerClass,
    ...(osgRemediatorRoute.modelResolution ? { modelResolution: osgRemediatorRoute.modelResolution,
      accountProposal: osgRemediatorRoute.osg?.accountProposal } : {}),
    ...(osgRemediatorRoute.osg ? { osgRemediator: osgRemediatorRoute.osg } : {}),
    reason: harnessFallback?.reason || null,
    hold: Boolean(harnessFallback?.hold),
    ...(harnessFallback?.conflictKey ? { conflictKey: harnessFallback.conflictKey } : {}),
    ...(harnessFallback?.configLoadError ? { configLoadError: harnessFallback.configLoadError } : {}),
    ...(harnessFallback?.diagnostics?.length ? { diagnostics: harnessFallback.diagnostics } : {}),
    evidenceSource: harnessFallback?.evidenceSource || null,
    evidenceAgeMs: harnessFallback?.evidenceAgeMs ?? null,
    evidenceReadAt: harnessFallback?.evidenceReadAt ?? null,
    liveReadReason: harnessFallback?.liveReadReason || null,
  };
  writeAmaAuditEntry({
    hqRoot,
    repo,
    prNumber,
    headSha: reviewedSha,
    now: dispatchContext.dispatchedAt,
    attempt: {
      outcome: harnessFallback?.hold ? 'deferred' : 'in_progress',
      reason: harnessFallback?.hold ? harnessHoldReason : null,
      ...(alertAudit.delivery ? { alertDelivery: alertAudit.delivery } : {}),
      harnessResolution,
      reviewedBy: dispatchContext.reviewedBy || null,
      requiredGateContext: dispatchContext.requiredGateContext || null,
      eligibilityTrace: verdict.trace,
      operatorApprovedEvidence: reviewState.operatorApprovedEvidence || null,
      adversarialMergeRequestedEvidence: eligibilityOptions?.adversarialMergeRequested || null,
    },
    metadata: {
      harnessResolution,
      reviewedHead,
      reviewedBy: dispatchContext.reviewedBy || null,
      reviewSha: reviewedHead,
      riskClass: dispatchContext.riskClass || null,
      requiredGateContexts: dispatchContext.requiredGateContext
        ? [dispatchContext.requiredGateContext]
        : [],
      eligibilityReasons: bootstrapEligibilityReasons,
      mergeMethod,
      reconciliation: {
        needsRepair: false,
        lastVerifiedAt: dispatchContext.dispatchedAt || null,
      },
      operatorApprovedEvidence: reviewState.operatorApprovedEvidence || null,
      adversarialMergeRequestedEvidence: eligibilityOptions?.adversarialMergeRequested || null,
    },
  });
  logAmaCloserDispatchEvent(logger, 'ama_closer.harness_resolution', {
    repo, prNumber, ...harnessResolution,
  });
  if (harnessFallback?.hold) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      reason: harnessHoldReason, holdReason: harnessFallback.reason || 'unknown', harnessResolution });
  }
  if (harnessFallback?.fellBack === true && harnessFallback.workerClass) {
    logAmaCloserDispatchEvent(logger, 'ama_closer.harness_fallback', {
      repo,
      prNumber,
      provider: harnessFallback.provider,
      from: harnessFallback.from,
      to: harnessFallback.to,
      primaryState: harnessFallback.primaryState,
      groundedBy: harnessFallback.groundedBy || 'hard',
      softGrounding: harnessFallback.softGrounding || null,
      fallbackProvider: harnessFallback.fallbackProvider || null,
    });
    if (!harnessFallback.authPath) await emitHarnessFallbackAlert({
      deliverAlertImpl,
      rootDir,
      repo,
      prNumber,
      harness: harnessFallback,
      logger,
      env: process.env,
    });
  }

  // AOM-04: the orchestration switch is a deliberate no-op for merge-class
  // dispatch. Native and agentos both stay on `hq dispatch` because no bare
  // merge orchestration exists to fall back to.
  const mergeDispatchRoute = resolveMergeClassDispatchRoute({
    orchestrationMode: dispatchContext?.orchestrationMode ?? null,
    logger,
    repo,
    prNumber,
    workerClass,
    completionShape: 'decision-only',
  });
  if (mergeDispatchRoute !== 'hq-dispatch') {
    throw new Error(
      `[ama-closer] unsupported merge dispatch route=${JSON.stringify(mergeDispatchRoute)}`,
    );
  }
  const dispatchTimeoutMs = resolveAmaDispatchTimeoutMs(cfg, { deadlineMs: dispatchContext.deadlineMs ?? Infinity });
  const releaseLaunchAdmission = await acquireLaunchAdmission(rootDir);
  try {
  throwIfAborted(signal);
  const activeLaunches = await findActiveAmaCloserLaunches(rootDir, {
    cleanupScratchImpl,
    signal,
    readLaunchRequestStatusImpl,
    useLaunchSnapshot,
    readLaunchRequestSnapshotImpl,
    hqRoot,
    ledgerTarget: dispatchContext.ledgerTarget,
    ledgerDbPath: dispatchContext.ledgerDbPath,
    env,
    now: dispatchContext.dispatchedAt,
    log: logger,
    processKillImpl,
  });
  const samePrLaunch = !ownerProofRecovery && activeLaunches.find((record) => record.repo === repo
    && Number(record.prNumber) === Number(prNumber));
  const otherPrLaunches = activeLaunches.filter((record) => record.holdsCapacity === true
    && (record.repo !== repo || Number(record.prNumber) !== Number(prNumber)));
  let eligibleCloserBacklog = 0;
  try { eligibleCloserBacklog = await observeCloserBacklogImpl({ rootDir, repo, prNumber, pending: !samePrLaunch,
    activePrKeys: activeLaunches.map(record => `${record.repo}#${record.prNumber}`), logger }); }
  catch (error) { logger?.warn?.(`AMA backlog observation failed: ${error.message}`); }
  // A successful census can lower the cap below existing launches. Adding a
  // candidate to the live count here would defeat that backpressure.
  warnCloserFloor(cfg?.watcher?.ama_closer_max_concurrent_launches ?? cfg?.amaCloserMaxConcurrentLaunches ?? 3, cfg?.amaCloserConcurrentLaunchCeiling ?? 32, logger);
  const maxConcurrentLaunches = effectiveCloserCap(
    eligibleCloserBacklog,
    cfg?.watcher?.ama_closer_max_concurrent_launches ?? cfg?.amaCloserMaxConcurrentLaunches ?? 3,
    cfg?.amaCloserConcurrentLaunchCeiling ?? 32,
  );
  logAmaCloserDispatchEvent(logger, 'ama.closer_queue_depth', {
    eligibleBacklog: eligibleCloserBacklog,
    liveLaunches: otherPrLaunches.length, effectiveCap: maxConcurrentLaunches,
  });
  if (samePrLaunch || otherPrLaunches.length >= maxConcurrentLaunches) {
    const activeLaunch = samePrLaunch || otherPrLaunches[0];
    if (!samePrLaunch) {
      try { await observeCloserBacklogImpl({ rootDir, repo, prNumber, deferred: true, logger }); }
      catch (error) { logger?.warn?.(`AMA backlog deferral observation failed: ${error.message}`); }
    }
    logAmaCloserDispatchEvent(logger, 'ama_closer.dispatch_deferred_active_launch', {
      repo,
      prNumber,
      headSha: targetRemediationSha,
      activeRepo: activeLaunch.repo,
      activePrNumber: activeLaunch.prNumber,
      activeHeadSha: activeLaunch.headSha || null,
      activeLastAttemptedAt: activeLaunch.lastAttemptedAt || null,
      activeDispatchPath: activeLaunch.dispatchPath || null,
    });
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'ama-closer-launch-in-progress',
      ...(!samePrLaunch ? { capacity: { inFlight: otherPrLaunches.length, cap: maxConcurrentLaunches, workerClass } } : {}),
      activeLaunch: {
        repo: activeLaunch.repo,
        prNumber: activeLaunch.prNumber,
        headSha: activeLaunch.headSha || null,
        lastAttemptedAt: activeLaunch.lastAttemptedAt || null,
      },
    });
  }

  // Acquire the duplicate-dispatch lease before publishing launch intent.
  // A losing caller must preserve the admitted launch's record and lease.
  releaseIntentLock = tryAcquireCloserIntentLock(rootDir, { repo, prNumber });
  if (!releaseIntentLock) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
    inFlight: true, reason: 'ama-closer-launch-in-progress' });
  const repairOwner = pendingRepairEpoch(rootDir, { repo, prNumber });
  if (repairOwner && (repairOperatorHoldReason(repairOwner) || !repairEpochMatchesFinalPublication(repairOwner,
    sharedNextAction.snapshot.observations.remediation?.value?.finalPush, targetRemediationSha))) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      inFlight: true, reason: 'repair-in-place-owned', owner: 'repair-worker', repairEpoch: repairOwner.id });
  // Share the PR intent lock with final fix-all enqueue, including rescue.
  if (finalFixAllQueueOwner(rootDir, { repo, prNumber })) return noAmaDispatch({
    dispatched: false, skipMergeAgent: true, reason: 'final-fix-all-builder-owner',
  });
  const dispatchIdempotencyKey = `ama-closer-${randomUUID()}`;
  if (queueCloser) {
    // Re-read after asynchronous eligibility/status work and under the existing
    // per-PR dispatch single-flight. This suppresses a handoff committed before
    // this read; handoff commits do not share this PR lock, so a later ack can
    // still race the launch. Publication requires expected-old-head protection.
    const prepared = await prepareQueueCloserDispatch({ rootDir, cfg,
      lane: { repository: repo, base: baseBranch }, prNumber, head: targetRemediationSha,
      composition: dispatchContext.queueCloser });
    if (prepared?.ok === false || prepared?.queued) return noAmaDispatch(prepared);
    if (prepared?.executor !== 'queue-v2' || prepared.route.routeGeneration !== queueCloser.route.routeGeneration) {
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'lane-transfer-required' });
    }
  }
  // Capture predecessor ownership before terminal-lease reclamation and before
  // publishing a replacement intent can clear its launch receipt.
  const predecessorLease = readAmaCloserLease(rootDir, leaseIdentity);
  const custodyWorkerId = workerId;
  const custodyLaunchRequestId = (existingRecord?.workerId === workerId && !existingRecord.launchRequestIdIsDispatchFallback
    ? existingRecord.launchRequestId : null)
    || (predecessorLease?.workerId === workerId ? predecessorLease.lrqId : null);
  let leaseResult = acquireAmaCloserLease({
    rootDir,
    fromReviewHandoff: reviewHandoffFindings,
    ...leaseIdentity,
    dispatchTimeoutMs,
    watcherPid: typeof process !== 'undefined' ? process.pid : null,
    now: dispatchContext.dispatchedAt,
  });
  let terminalCustodyUnknown = false;
  let terminalLeaseReclaimed = false;
  if (!leaseResult.acquired) {
    const existingLease = leaseResult.existingLease || readAmaCloserLease(rootDir, leaseIdentity);
    if (existingLease?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL
      && existingLease.terminalOutcome === 'succeeded') {
      // Sticky success cannot be reclaimed, including by the recovery paths below.
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'lease-held', existingLease });
    }
    if (existingLease?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL
      && AMA_CLOSER_RECLAIMABLE_TERMINAL_OUTCOMES.has(existingLease.terminalOutcome)) {
      const probe = existingLease.lrqId
        ? await Promise.resolve().then(() => readLaunchRequestStatusImpl({
          launchRequestId: existingLease.lrqId, rootDir, hqRoot, signal, env,
          ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath,
          includeRetryChain: true,
        })).catch(() => ({ ok: false })) : null;
      terminalCustodyUnknown = Boolean(existingLease.workerId === workerId && existingLease.lrqId
        && launchRequestInFlight(probe) === null);
      throwIfAborted(signal);
      const record = listAmaCloserDispatchRecordsForPr(rootDir, { repo, prNumber })
        .find(record => record.launchRequestId === existingLease.lrqId
          && isReclaimableTerminalAmaCloserLease(existingLease, { launchStatusProbe: probe, dispatchRecord: record }));
      if (isReclaimableTerminalAmaCloserLease(existingLease, { launchStatusProbe: probe, dispatchRecord: record })
        && deleteAmaCloserLeaseIfCurrent(rootDir, existingLease)) {
        logAmaCloserDispatchEvent(logger, 'ama_closer.terminal_lease_reclaimed', {
          repo, prNumber, headSha: existingLease.headSha, launchRequestId: existingLease.lrqId,
          terminalOutcome: existingLease.terminalOutcome, reason: 'terminal-custody-confirmed',
        });
        leaseResult = acquireAmaCloserLease({ rootDir, ...leaseIdentity, dispatchTimeoutMs,
          watcherPid: process.pid, now: dispatchContext.dispatchedAt });
        terminalLeaseReclaimed = leaseResult.acquired;
      }
      if (!leaseResult.acquired) leaseResult = { ...leaseResult, existingLease: readAmaCloserLease(rootDir, leaseIdentity) };
    } else if (existingLease?.status === AMA_CLOSER_LEASE_STATUS.PENDING
      && !isReclaimablePendingAmaCloserLease(existingLease, { now: dispatchContext.dispatchedAt, processKillImpl })) {
      // A concurrent launch won the CAS after the initial observation.
    } else if ((ownerProofRecovery && (existingLease?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL
      || Date.parse(dispatchContext.dispatchedAt || new Date().toISOString()) - Date.parse(existingLease?.updatedAt) >= ownerlessBoundMs()))
      || (auditTerminalOutcome && auditTerminalOutcome !== 'succeeded')) {
      deleteAmaCloserLease(rootDir, leaseIdentity);
      leaseResult = acquireAmaCloserLease({
        rootDir,
        ...leaseIdentity,
        dispatchTimeoutMs,
        watcherPid: typeof process !== 'undefined' ? process.pid : null,
        now: dispatchContext.dispatchedAt,
      });
    } else if (
      AMA_CLOSER_RETRYABLE_STATUSES.has(existingDispatchStatus || '')
      || (existingRecord?.prelaunchRefusalSlowRetry?.kind === 'non-execution'
        && existingLease?.status === AMA_CLOSER_LEASE_STATUS.TERMINAL
        && existingLease.lrqId === existingRecord.previousUnexecutedLaunchRequestId)
      || (
        !existingRecord?.launchRequestId
        && isReclaimablePendingAmaCloserLease(existingLease, {
          now: dispatchContext.dispatchedAt,
          processKillImpl,
        })
      )
    ) {
      deleteAmaCloserLease(rootDir, leaseIdentity);
      leaseResult = acquireAmaCloserLease({
        rootDir,
        ...leaseIdentity,
        dispatchTimeoutMs,
        watcherPid: typeof process !== 'undefined' ? process.pid : null,
        now: dispatchContext.dispatchedAt,
      });
    }
  }
  if (!leaseResult.acquired) {
    if (terminalCustodyUnknown) await observeCustodyWait({ rootDir, repo, prNumber,
      headSha: targetRemediationSha, now: Date.parse(dispatchContext.dispatchedAt) });
    // The competing launch owns its record as well as its pending lease.
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'lease-held',
      existingLease: leaseResult.existingLease,
    });
  }

  // Retained custody must not erase a lease-held receipt: the next tick
  // re-probes the same launch rather than falling back to worker evidence.
  const predecessorWorkerId = predecessorLease?.workerId || custodyWorkerId || workerId;
  const restorePredecessorCloserLease = () => Boolean(predecessorLease?.workerId
    && predecessorLease.workerId === predecessorWorkerId
    && restoreAmaCloserLeaseIfCurrent(rootDir, predecessorLease, { expectedLease: leaseResult.lease }));

  // Allocate only for a lease-owning launch attempt.
  let scratchDir;
  let retainScratchDir = false;
  let custodyReservation;
  let closerReclaim;
  try {
  // Re-read under the PR lock before a new intent overwrites the settled proof.
  // A refusal leaves that proof available for the next ordinary admission.
  const noLaunchRecord = readAmaCloserDispatchRecord(rootDir, targetDispatchIdentity);
  if (workerId) {
    try {
      // Closure custody and directory retention have independent lifetimes.
      // A terminal launch (including its retry chain) needs no old-directory
      // teardown before a fresh attempt can acquire its own worker identity.
      const predecessorLaunch = custodyLaunchRequestId
        || (terminalLeaseReclaimed ? predecessorLease?.lrqId : null);
      const predecessor = (predecessorLaunch
        || existsSync(selfOwnedHammerCloserWorktreePath(prNumber, hqRoot, predecessorWorkerId)))
        ? await resolveSelfOwnedHammerCloserRunLiveness({
          prNumber, hqRoot, workerId: predecessorWorkerId, launchRequestId: predecessorLaunch,
          readLaunchRequestStatusImpl, env, readWorkerDispatchFilesImpl,
          readWorkerObservationImpl, readLatestWorkerRunStatusImpl, processKillImpl,
          launchReadOptions: { rootDir, signal,
            ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath },
        }) : null;
      closerReclaim = predecessor?.live === false && !predecessor.unknown
        ? { attempted: false, reason: 'terminal-predecessor-retention-independent' }
        : await reclaimSelfOwnedHammerCloserWorktreeBeforeProvision({
          liveness: predecessor,
          repo, prNumber, headSha: targetRemediationSha, noLaunchRecord,
          workerClass, workerId: predecessorWorkerId, hqPath, hqRoot, execFileImpl, logger, env,
          readWorkerDispatchFilesImpl, readWorkerObservationImpl, readLatestWorkerRunStatusImpl, processKillImpl,
          launchRequestId: custodyLaunchRequestId, readLaunchRequestStatusImpl,
          launchReadOptions: { rootDir, signal,
            ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath },
          recordOrphanRefusalImpl: refusal => updateDispatchRecord(rootDir, targetDispatchIdentity,
            current => ({ ...current, preReceiptReconciliation: {
              ...current.preReceiptReconciliation, orphanReclaimRefusal: refusal,
            } })),
        });
    } catch (error) {
      if (!restorePredecessorCloserLease()) updateAmaCloserLease({ rootDir, ...leaseIdentity, status: 'terminal',
        expectedLease: leaseResult.lease,
        terminalOutcome: 'deferred', now: dispatchContext.dispatchedAt });
      throw error;
    }
    if (closerReclaim.live || closerReclaim.unknown) {
      if (!restorePredecessorCloserLease()) updateAmaCloserLease({ rootDir, ...leaseIdentity, status: 'terminal',
        expectedLease: leaseResult.lease,
        terminalOutcome: 'deferred', now: dispatchContext.dispatchedAt });
      if (closerReclaim.unknown) {
        return observeCustodyWait({ rootDir, repo, prNumber,
          headSha: targetRemediationSha, now: Date.parse(dispatchContext.dispatchedAt) });
      }
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
        reason: 'hammer-closer-in-flight', workerStatus: closerReclaim.workerStatus || null });
    }
  }
  if (workerId) {
    // Allocate for EVERY new intent, including retries without a terminal lease.
    // Keep predecessor custody checks above; never reuse its retained directory.
    workerId = `${hammerCloserWorkerId(prNumber, targetRemediationSha)}-${dispatchIdempotencyKey.slice('ama-closer-'.length).replaceAll('-', '').slice(0, 12)}`;
  }
  try {
  scratchDir = createHammerScratchDir(promptDir);
  promptPath = join(promptDir, `${repo.replace('/', '-')}-pr-${prNumber}-${reviewedSha}-${basename(scratchDir)}.md`);
  const procedureValues = { ...closerTemplateValues({ ...promptInputs, scratchDir }),
    QUEUE_INPUTS: queueCloser ? hammerQueueInputs({ routeGeneration: queueCloser.route.routeGeneration,
      handoffCommand: queueCloser.handoffCommand, workerId, workerClass: dispatchWorkerClass }) : '' };
  writeFileSync(join(scratchDir, 'hammer-bootstrap.sh'), renderHammerBootstrap(procedureValues),
    { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  const reference = composeCloserReference({ ...promptInputs, scratchDir });
  if (reference) writeFileSync(join(scratchDir, 'hammer-reference.md'), reference,
    { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  for (const phase of HAMMER_PHASES) {
    writeFileSync(join(scratchDir, `${phase}.sh`), renderHammerProcedure(phase, procedureValues),
      { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  }
  if (closureResume) writeFileSync(join(scratchDir, CLOSURE_RESUME_FILE), `${JSON.stringify(closureResume, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  if (custodyRedrive) {
    const { hold } = custodyPending;
    writeFileSync(join(scratchDir, 'custody-redrive.json'), JSON.stringify({ targetHead: hold.targetHead,
      attempt: hold.attempt, count: (custodyPending.source.redrive?.count ?? 0) + 1,
      reservationId: dispatchIdempotencyKey }), { mode: 0o600, flag: 'wx' });
    prompt = `# Restore deferred source for ${repo}#${prNumber}

Run the shipped custody procedure once in the provisioned PR checkout. It restores, validates and publishes the retained commits for independent review. Report its result and stop.

\`\`\`bash
/bin/bash "<<RUN_DIR>>/hammer-bootstrap.sh" && /bin/bash '${join(rootDir, 'bin', 'hammer-close.sh').replaceAll("'", "'\\''")}' "<<RUN_DIR>>/custody-redrive.json"
\`\`\`
`;
  }
  prompt = substituteTemplate(prompt, { RUN_DIR: scratchDir });
  if (writeFileImpl) {
    writeFileImpl(promptDir, promptPath, prompt);
  } else {
    mkdirSync(promptDir, { recursive: true });
    writeFileSync(promptPath, prompt, { encoding: 'utf8' });
  }

    writeAmaCloserDispatchRecord(rootDir, targetDispatchIdentity, {
      schemaVersion: AMA_CLOSER_DISPATCH_SCHEMA_VERSION,
      repo,
      prNumber,
      headSha: targetRemediationSha,
      reviewedSha,
      targetRemediationSha,
      dispatchReason,
      workerClass,
      dispatchWorkerClass,
      ...(osgRemediatorRoute.osg ? { osgRemediator: osgRemediatorRoute.osg } : {}),
      ...(closureResume ? { closureResume: { validatedHead: closureResume.validatedHead,
        gate: closureResume.gate, launchRequestId: closureResume.launchRequestId } } : {}),
      workerId,
      promptPath,
      promptDir,
      scratchDir,
      hqRoot,
      dispatchTimeoutMs,
      hqProject,
      lastAttemptedAt: dispatchContext.dispatchedAt,
      dispatchedAt: null,
      dispatchId: null,
      launchRequestId: null,
      retryCount: priorRetryCount + 1,
      unresolvedForkHeadSince: targetRecord?.unresolvedForkHeadSince || null,
      unexecutedRefundCount: existingDispatchHeadAdvanced ? 0 : Number(existingRecord?.unexecutedRefundCount || 0),
      previousUnexecutedLaunchRequestId: existingRecord?.previousUnexecutedLaunchRequestId || null,
      branchHolderBlockCount: existingBranchHolderBlockCount,
      state: 'dispatching',
      dispatchIdempotencyKey,
      dispatchPhase: 'prepared',
      dispatchWatcher: await captureCloserProcess(process.pid, { processExecFileImpl, env }),
      lastObservedStatus: existingRecord?.lastObservedStatus || null,
      lastObservedAt: existingRecord?.lastObservedAt || null,
      lastError: null,
      // NOOWNER-01: a slow-cadence attempt keeps its window and page markers.
      ...((slowRetryNote?.slowRetry || existingRecord?.prelaunchRefusalSlowRetry)
        && !(existingDispatchHeadAdvanced && existingRecord?.prelaunchRefusalSlowRetry?.kind === 'non-execution')
        ? { prelaunchRefusalSlowRetry: slowRetryNote?.slowRetry || existingRecord.prelaunchRefusalSlowRetry }
        : {}),
    });
  } catch (error) {
    // No command launched; a failed intent write must not strand ownership.
    deleteAmaCloserLease(rootDir, leaseIdentity);
    throw error;
  }

  markDispatchInterrupted = () => updateDispatchRecord(rootDir, targetDispatchIdentity, current => {
    if (!isPreReceiptIntent(current) || current.dispatchIdempotencyKey !== dispatchIdempotencyKey) return current;
    return { ...current, state: 'dispatch-interrupted', interruptedAt: new Date().toISOString(),
      reason: 'dispatch-interrupted' };
  });
  signal?.addEventListener('abort', markDispatchInterrupted, { once: true });
  if (signal?.aborted) markDispatchInterrupted();
  releaseLaunchAdmission();

  if (ownerProofRecovery) {
    const owner = await probeOrphanOwnership({ rootDir, repo, prNumber, headSha: prMetadata.headSha,
      signal, logger, readStatusImpl: readLaunchRequestStatusImpl, excludeWatcherPid: process.pid });
    if (owner.owned) {
      deleteAmaCloserLease(rootDir, leaseIdentity);
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'live-run-in-flight' });
    }
  }

  // A follow-up can claim between the first queue check and lease acquisition.
  if (!ownerProofRecovery && findActiveRemediationJob(rootDir, { repo, prNumber })) {
    deleteAmaCloserLease(rootDir, leaseIdentity);
    updateDispatchRecord(rootDir, targetDispatchIdentity, (current) => {
      if (!current) return null;
      return {
        ...current, state: 'no-dispatch', reason: 'active-remediation-job', retryCount: priorRetryCount,
      };
    });
    logger.log?.(`[ama-closer] deferred ${repo}#${prNumber}: remediation job appeared during lease acquisition`);
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'active-remediation-job' });
  }

  throwIfAborted(signal);
  const livePrProbe = await probeAmaLivePrForMergeDispatch({
    dispatchContext,
    execFileImpl,
    repo,
    prNumber,
    signal,
    custody: Boolean(custodyRedrive),
  });
  throwIfAborted(signal);
  if (livePrProbe?.state === 'MERGED') {
    updateDispatchRecord(rootDir, targetDispatchIdentity, (current) => {
      if (!current) return null;
      return {
        ...current,
        state: 'completed',
        status: 'target-already-merged',
        reason: 'target-already-merged',
        prState: livePrProbe.state,
        headBranchExists: livePrProbe.headBranchExists,
        observedAt: dispatchContext.dispatchedAt,
        lastObservedStatus: 'succeeded',
        lastObservedAt: dispatchContext.dispatchedAt,
        lastError: null,
        terminalOutcome: 'succeeded',
        workerClass,
        dispatchWorkerClass,
        workerId,
      };
    });
    finalizeAmaCloserLeaseBestEffort({
      rootDir,
      leaseIdentity,
      terminalOutcome: 'succeeded',
      now: dispatchContext.dispatchedAt,
      logger,
      repo,
      prNumber,
    });
    logger.log?.(
      `[ama-closer] no dispatch: PR ${repo}#${prNumber} is MERGED; marking closer target complete`
    );
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'target-already-merged',
      prState: livePrProbe.state,
    });
  }
  if (livePrProbe?.state === 'CLOSED') {
    updateDispatchRecord(rootDir, targetDispatchIdentity, (current) => {
      if (!current) return null;
      return {
        ...current,
        state: 'no-dispatch',
        status: 'abandoned-pr-closed',
        reason: 'live-pr-closed',
        prState: livePrProbe.state,
        headBranchExists: livePrProbe.headBranchExists,
        observedAt: dispatchContext.dispatchedAt,
        workerClass,
        dispatchWorkerClass,
        workerId,
      };
    });
    deleteAmaCloserLease(rootDir, leaseIdentity);
    logger.log?.(
      `[ama-closer] no dispatch: PR ${repo}#${prNumber} is ${livePrProbe.state}; treating as already closed`
    );
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'live-pr-closed',
      prState: livePrProbe.state,
    });
  }
  if (custodyRedrive && (livePrProbe.state !== 'OPEN' || livePrProbe.headRefOid !== targetRemediationSha
    || livePrProbe.isDraft !== false || !Array.isArray(livePrProbe.labels) || isOperatorHeld(livePrProbe.labels))) {
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, recoveryWait: true,
      reason: isOperatorHeld(livePrProbe.labels) ? 'hold-label' : 'custody-redrive-live-pr-unconfirmed' });
  }
  if (livePrProbe?.state === 'OPEN' && livePrProbe?.headBranchExists === false) {
    updateDispatchRecord(rootDir, targetDispatchIdentity, (current) => {
      if (!current) return null;
      return {
        ...current,
        state: 'no-dispatch',
        status: 'abandoned-pr-closed',
        reason: 'live-head-branch-missing',
        prState: livePrProbe.state,
        headBranchExists: false,
        headRefName: livePrProbe.headRefName || null,
        observedAt: dispatchContext.dispatchedAt,
        workerClass,
        dispatchWorkerClass,
        workerId,
      };
    });
    deleteAmaCloserLease(rootDir, leaseIdentity);
    logger.log?.(
      `[ama-closer] no dispatch: PR ${repo}#${prNumber} head branch is missing; treating as already closed`
    );
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'live-head-branch-missing',
      prState: livePrProbe.state,
    });
  }

  // A head move during this dispatch attempt needs a fresh orchestration pass
  // to bind its authoritative review. Never launch the already-composed prompt.
  if (livePrProbe?.state === 'OPEN' && livePrProbe.headRefOid
    && livePrProbe.headRefOid !== targetRemediationSha) {
    deleteAmaCloserLease(rootDir, leaseIdentity);
    updateDispatchRecord(rootDir, targetDispatchIdentity, current => current ? {
      ...current, state: 'no-dispatch', reason: 'dispatch-head-context-changed',
      retryCount: priorRetryCount, observedHeadSha: livePrProbe.headRefOid,
    } : null);
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      reason: 'dispatch-head-context-changed',
      reasons: ['live head moved after review context derivation; awaiting a fresh review binding'],
    });
  }

  if (livePrProbe?.state === 'OPEN' && livePrProbe.headBranchExists === null) {
    const now = dispatchContext.dispatchedAt || new Date().toISOString();
    const unresolvedForkHeadSince = livePrProbe.unresolvedForkHead
      ? (targetRecord?.unresolvedForkHeadSince || now) : null;
    const forkWindowExpired = unresolvedForkHeadSince !== null
      && Date.parse(now) - Date.parse(unresolvedForkHeadSince) >= AMA_UNRESOLVED_FORK_HEAD_WINDOW_MS;
    const reason = forkWindowExpired ? 'live-head-fork-unresolved' : 'live-head-branch-unknown';
    updateDispatchRecord(rootDir, targetDispatchIdentity, current => current ? {
      ...current,
      state: forkWindowExpired ? 'no-dispatch' : 'dispatch-deferred-transient',
      reason,
      unresolvedForkHeadSince,
      prState: livePrProbe.state,
      headBranchExists: null,
      headRefName: livePrProbe.headRefName || null,
      retryCount: priorRetryCount,
      lastFailureTransient: !forkWindowExpired,
      lastError: livePrProbe.headBranchProbeError || 'head branch existence is unknown',
    } : null);
    deleteAmaCloserLease(rootDir, leaseIdentity);
    if (forkWindowExpired) {
      logger.warn?.(`[ama-closer] ${repo}#${prNumber}: fork head repository unresolved since ${unresolvedForkHeadSince}; retries stopped, operator inspection required`);
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, needsOperator: true, reason });
    }
    logger.log?.(`[ama-closer] deferred ${repo}#${prNumber}: head branch existence is unknown; retrying next poll`);
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      recoveryWait: true, retryAfterMs: 30_000, reason: 'live-head-branch-unknown' });
  }

  // Confirmed metadata breaks a consecutive unresolved-fork window, including
  // when a later launch refusal preserves this dispatch record for another poll.
  if (livePrProbe?.state === 'OPEN') {
    updateDispatchRecord(rootDir, targetDispatchIdentity, current => current?.unresolvedForkHeadSince
      ? { ...current, unresolvedForkHeadSince: null } : null);
  }

  // `hq dispatch` args mirror the existing merge-agent dispatch (see
  // src/follow-up-merge-agent.mjs around line 3866). Differences:
  //
  //   - `--worker-class` reads from cfg (default `hammer`); merge-agent
  //     uses the `merge-agent` resolver. HHR may swap the PHYSICAL harness
  //     (`dispatchWorkerClass`) to a fallback when the configured provider is
  //     quota-grounded; the logical `workerClass` still drives the prompt/audit.
  //   - `--task-kind merge` matches merge-agent.
  //   - Migrated closers use the existing branch-push/push completion contract;
  //     their mandatory durable ack/resource release is enforced by composition.
  //   - Legacy `--completion-shape decision-only` because the hammer worker
  //     writes the audit JSON artifact; it does NOT open a PR. This
  //     prevents the dispatcher from injecting the default `pr`
  //     close-out (CLAUDE.md §"_apply_prompt_closeouts").
  //   - `--project adversarial-merge-authority` to keep audit + token
  //     accounting separate from the merge-agent stream.
  //   - `--ticket AMA-PR-<n>` so the launch is traceable per-PR.
  const repoBasename = repo.split('/')[1] || repo;
  const args = [
    'dispatch',
    '--idempotency-key', dispatchIdempotencyKey,
    '--defer-provision',
    '--worker-class', dispatchWorkerClass,
    '--task-kind', 'merge',
    // MRQ-21: on queue-v2 lanes the terminal audit is the admitted handoff.
    '--completion-shape', 'decision-only',
    '--required-outcome', 'terminal-audit',
    '--project', hqProject,
    '--repo', repoBasename,
    '--pr', String(prNumber),
    '--ticket', `AMA-PR-${prNumber}`,
    '--parent-session', dispatchContext.parentSession,
    '--prompt', promptPath,
    '--root', hqRoot,
  ];
  if (osgRemediatorRoute.modelResolution?.resolvedModel) {
    args.push('--model', osgRemediatorRoute.modelResolution.resolvedModel);
  }
  const reasoningLevel = osgRemediatorRoute.modelResolution?.resolvedReasoningLevel;
  if (typeof reasoningLevel === 'string' && reasoningLevel.trim() && reasoningLevel !== 'default') {
    args.push('--reasoning-level', reasoningLevel);
  }
  if (workerId) {
    args.push('--worker-id', workerId);
  }
  // No `--additional-repo`. The closer dispatch is single-repo for EVERY repo,
  // and adding a companion checkout here is not merely unnecessary -- it makes
  // the dispatch impossible.
  //
  // `--pr <n>` causes `hq dispatch` to infer `--branch` from `pr.headRefName`,
  // because the closer must check out the PR head. Provisioning treats any
  // branch as a rescue/reattach and refuses a multi-repo workspace
  // (hq-worker-provision.sh: "--additional-repo is only supported for fresh
  // multi-repo workspaces; rescue/reattach via --branch stays single-repo").
  // That refusal is correct on its own terms: the multi-repo model creates one
  // FRESH branch across all declared repos, which cannot coexist with
  // reattaching to a branch that already exists on the PR's repo.
  //
  // So this flag guaranteed ProvisionError for every repo it was applied to.
  // It previously excluded agent-os, then adversarial-review was appended on
  // 2026-07-04 after its self-PRs hit exactly this failure. Excluding repos one
  // at a time made the closer silently unusable for every repo not yet on the
  // list -- laceyenterprises/finch#2 was reviewed clean, failed closer dispatch
  // twice, and had to be merged by hand.
  //
  // Nothing consumed the companion checkout: the closer prompt reaches
  // agent-os tooling (merge-lease.mjs, ama-check.mjs) by absolute deploy path,
  // never through the provisioned workspace. Removing the flag therefore cannot
  // regress any repo -- the only repos it applied to are exactly the ones where
  // dispatch always failed.

  closerReclaim ||= await reclaimSelfOwnedHammerCloserWorktreeBeforeProvision({
    repo,
    prNumber,
    workerClass,
    workerId,
    hqPath,
    hqRoot,
    execFileImpl,
    logger,
    env,
    readWorkerDispatchFilesImpl,
    readWorkerObservationImpl,
    readLatestWorkerRunStatusImpl,
    processKillImpl,
    launchRequestId: custodyLaunchRequestId,
    readLaunchRequestStatusImpl,
    launchReadOptions: { rootDir, signal,
      ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath },
  });
  if (closerReclaim?.live || closerReclaim?.unknown) {
    // Retain custody for a live closer or unavailable liveness evidence. Do NOT re-provision
    // (which collides on the worktree and force-kills the live worker) and do NOT
    // fall back to the merge-agent (which skips as remediation-active). Defer this
    // cycle; unknown evidence has a durable bounded page, never age-based teardown.
    restorePredecessorCloserLease();
    logger.info?.(
      `[ama-closer] deferring dispatch: PR ${repo}#${prNumber} hammer closer custody is retained `
      + `(status=${closerReclaim.workerStatus || 'unknown'}); waiting for it to complete`,
    );
    if (closerReclaim.unknown) {
      return observeCustodyWait({ rootDir, repo, prNumber,
        headSha: targetRemediationSha, now: Date.parse(dispatchContext.dispatchedAt) });
    }
    return noAmaDispatch({
      dispatched: false,
      skipMergeAgent: true,
      reason: 'hammer-closer-in-flight',
      workerStatus: closerReclaim.workerStatus || null,
    });
  }

  if (custodyRedrive) {
    const ledgerOptions = { rootDir, hqRoot, env, signal,
      ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath };
    const origin = await readLaunchRequestStatusImpl({ ...ledgerOptions, launchRequestId: custodyPending.hold.launchRequestId,
      includeRetryChain: true });
    const stopped = custodyPending.hold.ownerExpiry
      ? await closureOwnerStopped(origin, ledgerOptions) : launchRequestOwned(origin) === false;
    if (!stopped) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      recoveryWait: true, reason: 'custody-redrive-owner-unsettled' });
    custodyReservation = reserveDeferredSourceRedrive(custodyPending, { now: Date.parse(dispatchContext.dispatchedAt),
      policy: custodyRetryPolicy, headSha: targetRemediationSha, reservationId: dispatchIdempotencyKey });
    if (!custodyReservation) return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      recoveryWait: true, reason: 'custody-redrive-backoff' });
  }

  // Count a hammer launch against the per-PR firing ceiling. Called from BOTH the
  // confirmed-launch path (exec returned cleanly) AND the ambiguous-launch path
  // (exec threw but hq had already emitted an lrq/dispatchId — the worker DID
  // spawn and then died/was-killed early, e.g. `worker_killed` ~36s into
  // planning). A worker that spawns MUST count even if it later dies, otherwise a
  // repeatedly-dying hammer re-fires forever without ever tripping the ceiling
  // (the 2026-07-08 8× runaway on #3319). Keyed on the stable reviewed-head job
  // key inside the per-(repo,PR) ledger, so head churn from a hammer that moves
  // the head cannot reset the lifetime count. A genuinely never-spawned dispatch
  // (deploy bounce / branch-holder / transient / admit refusal) does NOT call
  // this — that fail-safe is preserved.
  const recordHammerLaunchAgainstCap = (spawnPath, launchRequestId) => {
    if (!isHammerWorkerClass(workerClass) || custodyRedrive) return;
    try {
      recordHammerRetryDispatch(rootDir, { repo, prNumber }, {
        dispatchKey: dispatchIdempotencyKey, launchRequestId,
        waitBudget: { dispatchTimeoutMs, nominalMs: Number(cfg?.dispatchTimeoutMs) || 600_000,
          ceilingMs: 2 ** 31 - 1, outerDeadlineMs: dispatchContext.deadlineMs ?? null },
        jobKey: reviewedSha,
        headSha: targetRemediationSha,
        lifetimeDispatchCeiling: normalizeHammerLifetimeDispatchCeiling(
          cfg?.hammerLifetimeDispatchCeiling,
        ),
        now: dispatchContext.dispatchedAt,
      });
    } catch (capErr) {
      // Best-effort: a ledger write failure must never undo a live dispatch.
      logger?.error?.(JSON.stringify({
        event: 'ama_closer.hammer_retry_cap_record_failed',
        repo,
        prNumber,
        spawnPath,
        error: capErr?.message || String(capErr),
      }));
    }
  };

  // Route the dispatch to the correct admission lane. A no-terminal-remediation
  // validate-gate-and-click / mechanical-gate close takes the reserved critical
  // lane so a clean, pipeline-critical merge is not stalled by the dynamic
  // CPU-load dispatch cap; any terminal-remediation hammer stays `normal` so it
  // cannot occupy the single reserved slot for the minutes it spends remediating
  // findings/checks/mergeability. This is admission routing only — the
  // eligibility gate is unchanged.
  const priorityDecision = resolveAmaCloserDispatchPriority({
    useHammerTerminalRemediationPrompt,
    repo,
    prNumber,
    mergedProtectiveDependents: dispatchContext?.mergedProtectiveDependents || [],
  });
  const dispatchPriority = priorityDecision.priority;
  if (priorityDecision.protectiveBoost) {
    logAmaCloserDispatchEvent(logger, 'ama_closer.protective_predecessor_priority_boost', {
      repo,
      prNumber,
      dependentPrNumber: priorityDecision.protectiveBoost.dependentPrNumber,
      reason: priorityDecision.reason,
    });
    if (typeof emitProtectivePredecessorFindingImpl === 'function') {
      try {
        await emitProtectivePredecessorFindingImpl(protectivePredecessorMergeWindowFinding({
          repo,
          dependentPrNumber: priorityDecision.protectiveBoost.dependentPrNumber,
          protectorPrNumber: prNumber,
        }));
      } catch (err) {
        logger?.warn?.(
          `[ama-closer] protective predecessor finding emit failed for ${repo}#${prNumber}: ` +
            `${err?.message || err}`,
        );
      }
    }
  }
  // Retire the predecessor only after the dispatcher accepts or refuses.
  cleanupScratchImpl(existingRecord, logger);
  const argsWithPriority = ['dispatch', '--priority', dispatchPriority, ...args.slice(1)];
  let activeArgs = argsWithPriority;
  let execResult;
  let launchRequestedAt;
  let transientRetryIndex = 0;
  let samePrHammerHolderRetryUsed = false;
  const dispatchEnv = hammerScratchEnvironment(scratchDir,
    withProvisionTimeoutCappedAtDispatch(process.env, dispatchTimeoutMs));
  const promoteLaunchedLease = parsed => {
    try {
      updateAmaCloserLease({ rootDir, ...leaseIdentity,
        status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
        lrqId: parsed.launchRequestId || parsed.dispatchId || 'unknown',
        workerId: parsed.launchRequestId && !parsed.launchRequestIdIsDispatchFallback ? workerId : null,
        dispatchedAt: dispatchContext.dispatchedAt || new Date().toISOString(),
        now: dispatchContext.dispatchedAt });
      return null;
    } catch (err) {
      // A failed lease write must never undo a worker that already launched.
      return String(err?.message || err);
    }
  };
  const refuseForeignLaunch = async payload => {
    if (!payload.launchRequestId) return null;
    const probe = await Promise.resolve().then(() => readLaunchRequestStatusImpl({
      launchRequestId: payload.launchRequestId, rootDir, hqRoot,
      ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath, env, signal, includeRetryChain: true,
    })).catch(() => ({ ok: false }));
    const row = probe?.ok ? probe.row : null;
    if (row?.identity_ambiguous === true) {
      retainScratchDir = true;
      logger?.warn?.(JSON.stringify({ event: 'ama_closer.launch_receipt_unverified', repo, prNumber,
        headSha: targetRemediationSha, launchRequestId: payload.launchRequestId, reason: 'receipt-identity-ambiguous' }));
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'dispatch-receipt-unverified' });
    }
    const ticket = row?.ticket_ref || payload.ticketRef;
    const targetRepo = row?.target_repo || payload.targetRepo;
    const launchHead = row?.head_sha || payload.headSha;
    // The CLI response is scoped to these dispatch arguments; any supplied
    // ledger/response identity must agree. Missing ticket evidence stays fenced
    // and unreceipted until exact-key reconciliation can prove ownership.
    const expected = { repo, prNumber, headSha: targetRemediationSha };
    const mismatch = (ticket && ticket !== `AMA-PR-${prNumber}`)
      || (targetRepo && (typeof targetRepo !== 'string' || ![repo, repo.split('/').at(-1)].map(value => value.toLowerCase()).includes(targetRepo.toLowerCase())))
      || (launchHead && launchHead !== targetRemediationSha);
    if (!mismatch && ticket && closerLaunchMatches(expected, {
      ticket_ref: ticket, target_repo: targetRepo || repo, head_sha: launchHead || targetRemediationSha,
      identity_ambiguous: row?.identity_ambiguous,
    })) {
      launchRequestedAt = row?.launch_request_id === payload.launchRequestId ? row.requested_at : undefined;
      return null;
    }
    logger?.warn?.(JSON.stringify({ event: mismatch ? 'ama_closer.launch_identity_mismatch' : 'ama_closer.launch_receipt_unverified', repo, prNumber,
      headSha: targetRemediationSha, launchRequestId: payload.launchRequestId,
      ticketRef: ticket || null, targetRepo: targetRepo || null, launchHead: launchHead || null }));
    if (!mismatch) {
      retainScratchDir = true;
      return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'dispatch-receipt-unverified' });
    }
    // Dispatch deduplication can return another owner's launch for this PR.
    // Never adopt its LRQ, charge its attempt, cancel it, or record its outcome.
    const reason = 'non-hammer-launch-not-adopted';
    retainScratchDir = false;
    finalizeAmaCloserLeaseBestEffort({ rootDir, leaseIdentity, terminalOutcome: 'superseded',
      now: dispatchContext.dispatchedAt, logger, repo, prNumber });
    updateDispatchRecord(rootDir, targetDispatchIdentity, current => ({
      ...(current || {}), state: 'no-dispatch', reason, retryCount: priorRetryCount,
      launchRequestId: null, dispatchId: null,
      lastError: null, unadoptedLaunchRequestId: payload.launchRequestId,
    }));
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason });
  };
  const observeConfirmedLaunch = parsed => observeCloserBacklogImpl({ rootDir, repo, prNumber, pending: false, logger,
    ...(parsed.launchRequestId && !parsed.launchRequestIdIsDispatchFallback
      ? { launchRequestId: parsed.launchRequestId, remediationCompletedAt: dispatchContext.remediationCompletedAt, launchRequestedAt } : {}) });
  const settleRetryProbeRefusal = (reason, err) => {
    // HQ rejected this submission on the live logical-job constraint. The
    // unreadable/foreign retry is predecessor evidence, not a new keyed intent.
    // Keep that evidence on its original head for the next ordinary probe.
    updateDispatchRecord(rootDir, targetDispatchIdentity, current => ({
      ...(existingDispatchIdentity.headSha === targetDispatchIdentity.headSha ? existingRecord : current),
      state: 'dispatch-failed', reason, retryCount: priorRetryCount + 1,
      lastError: formatHqDispatchError(err),
    }));
    deleteAmaCloserLease(rootDir, leaseIdentity);
    retainScratchDir = false;
    return noAmaDispatch({ dispatched: false, skipMergeAgent: true,
      preservePredecessorArtifacts: true, reason });
  };
  logCodexWorkerDispatch({ info: message => logAmaCloserDispatchEvent(logger,
    'ama_closer.codex_account', { repo, prNumber, message }) }, dispatchWorkerClass, osgRemediatorRoute.modelResolution ? osgRemediatorRoute : harnessFallback, 'ama-closer');
  for (;;) {
    try {
      throwIfAborted(signal);
      updateDispatchRecord(rootDir, targetDispatchIdentity, current => {
        if (current?.dispatchIdempotencyKey !== dispatchIdempotencyKey
          || !isPreReceiptIntent(current)) throw Object.assign(
          new Error('closer dispatch intent changed before submission'), { code: 'CLOSER_INTENT_CHANGED' });
        return { ...current, dispatchPhase: 'submitting' };
      });
      const submission = execFileImpl(hqPath, activeArgs, {
        env: dispatchEnv,
        cwd: AGENT_OS_ROOT,
        maxBuffer: 5 * 1024 * 1024,
        // CFG-knobbed (roles.adversarial.merge_authority.dispatch_timeout_ms,
        // default 600s). Shorter caps were below the HCP/VDB-era merge-worker
        // provision tail under contention, so the watcher SIGTERM'd dispatches
        // before they returned an lrq -> dispatch-failed -> no close.
        //
        // Keep HQ_WORKER_PROVISION_TIMEOUT_SECONDS at-or-below the same wall
        // clock. hq-worker-provision.sh defaults to 600s; if it outlives this
        // caller, the watcher fairness guard can abandon the handler while a
        // child provision keeps running and the closer record stays frozen in
        // `dispatching` with no lrq.
        timeout: dispatchTimeoutMs,
        killSignal: 'SIGTERM',
        ...(signal ? { signal } : {}),
      });
      // promisified execFile exposes the actual spawned ChildProcess. Persist
      // its identity while this background submission still holds the PR fence.
      // A crash before this write is covered by the exact-key process scan.
      // Observe rejection immediately while the asynchronous identity probe runs;
      // awaiting submission below still propagates the original failure.
      Promise.resolve(submission).catch(() => {});
      try {
        const dispatchSubmitter = await captureCloserProcess(submission?.child?.pid, { processExecFileImpl, env });
        if (dispatchSubmitter) updateDispatchRecord(rootDir, targetDispatchIdentity, current => {
          if (current?.dispatchIdempotencyKey !== dispatchIdempotencyKey
            || current?.state !== 'dispatching') return current;
          return { ...current, dispatchSubmitter };
        });
      } catch (error) {
        logger?.warn?.(JSON.stringify({ event: 'ama_closer.submitter_identity_write_failed',
          repo, prNumber, error: error.message }));
      }
      execResult = await submission;
      const refused = await refuseForeignLaunch(normalizeDispatchIdentifiers(parseAmaCloserDispatchOutput(execResult?.stdout || '')));
      if (refused) return refused;
      retainScratchDir = true;
      throwIfAborted(signal);
      break;
    } catch (err) {
      if (signal?.aborted) {
        markDispatchInterrupted?.();
        retainScratchDir = true;
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true, reason: 'dispatch-interrupted' });
      }
      if (err.code === 'CLOSER_INTENT_CHANGED') throw err;
      const parsedDrainRefusal = parseHqDispatchDrainRefusal(err);
      const liveClaimRefusal = !parsedDrainRefusal && /uq_worker_runs_live_logical_job/i.test(formatHqDispatchError(err));
      const retryProbe = liveClaimRefusal && existingRecord?.launchRequestId
        ? withLiveLaunchRetry(await Promise.resolve().then(() => readLaunchRequestStatusImpl({
          launchRequestId: existingRecord.launchRequestId, includeRetryChain: true, rootDir, hqRoot,
          ledgerTarget: dispatchContext.ledgerTarget, ledgerDbPath: dispatchContext.ledgerDbPath, env,
        })).catch(() => ({ ok: false }))) : null;
      const retryChainUnknown = liveClaimRefusal && existingRecord?.launchRequestId
        && (!retryProbe?.ok || retryProbe.retryChainUnreadable);
      if (retryChainUnknown) {
        logRetryChainUnreadable(logger, retryProbe, { repo, prNumber });
        return settleRetryProbeRefusal('dispatch-retry-chain-unreadable', err);
      }
      if (retryProbe?.ok && retryProbe.liveRetryLaunchRequestId
        && !closerLaunchMatches(existingRecord, retryProbe.row)) {
        logAmaCloserDispatchEvent(logger, 'ama_closer.launch_identity_mismatch', {
          repo, prNumber, headSha: existingRecord.headSha,
          launchRequestId: retryProbe.liveRetryLaunchRequestId,
          ticketRef: retryProbe.row?.ticket_ref || null,
        });
        return settleRetryProbeRefusal('dispatch-retry-identity-mismatch', err);
      }
      if (retryProbe?.ok && !retryProbe.retryChainUnreadable && retryProbe.liveRetryLaunchRequestId
        && closerLaunchMatches(existingRecord, retryProbe.row)) {
        // Only a proven descendant owns these artifacts. Keep its original head
        // identity even if this admission was targeting a newer remediation head.
        const previous = existingRecord;
        updateDispatchRecord(rootDir, existingDispatchIdentity, () => ({
          ...previous,
          state: 'dispatched', reason: 'dispatch-retry-live', lastObservedStatus: 'requested',
          lastObservedAt: dispatchContext.dispatchedAt, lastError: formatHqDispatchError(err),
          retryCount: priorRetryCount, outcome: null, terminalOutcome: null, terminalLaunchStatus: null,
          scratchDir: previous.scratchDir || null, promptPath: previous.promptPath || null,
          launchRequestId: previous.launchRequestId || null, dispatchId: previous.dispatchId || null,
          liveRetryLaunchRequestId: retryProbe.liveRetryLaunchRequestId,
        }));
        if (existingDispatchIdentity.headSha === targetDispatchIdentity.headSha) {
          promoteLaunchedLease({ launchRequestId: previous.launchRequestId });
        } else {
          updateDispatchRecord(rootDir, targetDispatchIdentity, current => ({
            ...current, state: 'no-dispatch', reason: 'dispatch-retry-live',
            retryOwnerHeadSha: existingDispatchIdentity.headSha,
            launchRequestId: null, dispatchId: null, scratchDir: null, promptPath: null,
            lastObservedStatus: null, lastObservedAt: null, retryCount: priorRetryCount,
          }));
          deleteAmaCloserLease(rootDir, leaseIdentity);
        }
        try { await observeCloserBacklogImpl({ rootDir, repo, prNumber, pending: false, logger }); }
        catch (error) { logger?.warn?.(`AMA backlog dispatch observation failed: ${error.message}`); }
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true, inFlight: true,
          reason: 'dispatch-retry-live', launchRequestId: previous.launchRequestId || null,
          liveRetryLaunchRequestId: retryProbe.liveRetryLaunchRequestId,
          promptPath: previous.promptPath || null });
      }
      const launchEvidence = normalizeDispatchIdentifiers(parseAmaCloserDispatchOutput(err?.stdout || ''));
      const refused = await refuseForeignLaunch(launchEvidence);
      if (refused) return refused;
      retainScratchDir ||= Boolean(launchEvidence.launchRequestId || launchEvidence.dispatchId);
      if (!launchEvidence.launchRequestId && !launchEvidence.dispatchId
        && (signal?.aborted || err.killed || err.signal || ['ETIMEDOUT', 'ABORT_ERR'].includes(err.code))) {
        retainScratchDir = true;
        return noAmaDispatch({ dispatched: false, skipMergeAgent: true, inFlight: true,
          reason: 'existing-dispatch-unknown', recovery: 'submission-interrupted' });
      }
      throwIfAborted(signal);
      // Older / forked `hq` that predates `--priority`: retry once without the
      // flag so the closer still dispatches (degraded to default-`normal`
      // admission) instead of failing outright. An arg-parse rejection happens
      // before any launch, so no lrq was emitted and this cannot double-spawn.
      // The deployed hq accepts `--priority` (the merge-agent dispatch already
      // passes it); this is a fork/rollback safety net that mirrors the
      // follow-up merge-agent path.
      if (activeArgs === argsWithPriority && isUnsupportedHqPriorityFlagError(err)) {
        activeArgs = args;
        transientRetryIndex = 0;
        continue;
      }
      if (!launchEvidence.launchRequestId && !launchEvidence.dispatchId
        && !parsedDrainRefusal
        && isTransientHqDispatchError(err) && transientRetryIndex < AMA_CLOSER_DISPATCH_TRANSIENT_RETRY_DELAYS_MS.length) {
        const delayMs = Number(AMA_CLOSER_DISPATCH_TRANSIENT_RETRY_DELAYS_MS[transientRetryIndex]) || 0;
        transientRetryIndex += 1;
        await sleep(delayMs, signal);
        continue;
      }
      const parsedFailure = normalizeDispatchIdentifiers(parseAmaCloserDispatchOutput(err?.stdout || ''));
      const ambiguousLaunch = Boolean(parsedFailure.launchRequestId || parsedFailure.dispatchId);
      retainScratchDir ||= ambiguousLaunch;
      const drainRefusal = !ambiguousLaunch ? parsedDrainRefusal : null;
      const configurationRefusal = !ambiguousLaunch && !drainRefusal && dispatchConfigurationRefusal(err);
      const branchHolderBlocked = !ambiguousLaunch && !drainRefusal && !configurationRefusal && isProvisionBranchHolderBlocked(err);
      const dispatchError = formatHqDispatchError(err);
      if (branchHolderBlocked && isHammerWorkerClass(workerClass) && !samePrHammerHolderRetryUsed) {
        samePrHammerHolderRetryUsed = true;
        const samePrTeardown = await teardownSamePrHammerHolder({
          err,
          prNumber,
          hqPath,
          hqRoot,
          execFileImpl,
          logger,
          repo,
          headSha: targetRemediationSha,
          ledgerTarget: dispatchContext.ledgerTarget || null,
          ledgerDbPath: dispatchContext.ledgerDbPath || null,
          env: process.env,
        });
        if (samePrTeardown.ok) {
          continue;
        }
      }
      // A throttle / OAuth-broker outage / host-offline window is TRANSIENT: the
      // dispatch did not fail on its merits, GitHub or the broker was merely
      // unavailable. Treat it like a branch-holder block for budget purposes —
      // do NOT decrement the persisted redispatch budget toward
      // `dispatch-retry-exhausted`. Otherwise a transient rate-limit storm
      // permanently grounds the closer for a PR even after the limit resets,
      // which is exactly the cascade observed in the macOS-upgrade incident.
      const transientFailure = !liveClaimRefusal && !ambiguousLaunch
        && !configurationRefusal
        && !branchHolderBlocked
        // A live provision-slot holder is competing work, not proof this
        // exited HQ call launched. Use the refusal path to release our lease
        // and dispatching intent while preserving the next poll's budget.
        && (isTransientHqDispatchError(err)
          || (isHammerWorkerClass(workerClass)
            && sameWorkerProvisionLaunchInFlight(err, workerId, processKillImpl)));
      const transientReason = drainRefusal ? 'deferred-by-drain' : 'dispatch-deferred-transient';
      const budgetPreservingFailure = configurationRefusal || branchHolderBlocked || transientFailure;
      const updatedDispatchRecord = updateDispatchRecord(rootDir, targetDispatchIdentity, (current) => {
        const currentBranchHolderBlockBase = existingRecordIsReclaimableBranchHolderBlock
          ? existingBranchHolderBlockCount
          : Number(current?.branchHolderBlockCount || existingBranchHolderBlockCount);
        const branchHolderBlockCount = branchHolderBlocked
          ? currentBranchHolderBlockBase + 1
          : currentBranchHolderBlockBase;
        return {
          ...(current || {}),
          schemaVersion: AMA_CLOSER_DISPATCH_SCHEMA_VERSION,
          repo,
          prNumber,
          headSha: targetRemediationSha,
          reviewedSha,
          targetRemediationSha,
          dispatchReason,
          workerClass,
          dispatchWorkerClass,
          workerId,
          promptPath,
          promptDir,
          hqRoot,
          lastAttemptedAt: dispatchContext.dispatchedAt,
          dispatchedAt: ambiguousLaunch ? dispatchContext.dispatchedAt : null,
          dispatchId: parsedFailure.dispatchId,
          launchRequestId: parsedFailure.launchRequestId,
          launchRequestIdIsDispatchFallback: parsedFailure.launchRequestIdIsDispatchFallback,
          retryCount: budgetPreservingFailure
            ? priorRetryCount
            : Number(current?.retryCount || priorRetryCount + 1),
          branchHolderBlockCount,
          closureBlocker: configurationRefusal ? `dispatch-configuration-refused:${configurationRefusal}` : null,
          state: ambiguousLaunch ? 'dispatched' : configurationRefusal ? 'dispatch-configuration-refused' : (
            branchHolderBlocked && branchHolderBlockCount >= AMA_CLOSER_BRANCH_HOLDER_BLOCK_BOUND
              ? 'dispatch-branch-holder-block-exhausted'
              : (branchHolderBlocked
                ? 'dispatch-blocked-branch-holder'
                : (transientFailure ? transientReason : 'dispatch-failed'))
          ),
          lastObservedStatus: ambiguousLaunch ? 'unknown' : (branchHolderBlocked ? 'blocked' : null),
          lastObservedAt: ambiguousLaunch || branchHolderBlocked ? dispatchContext.dispatchedAt : null,
          lastFailureTransient: transientFailure,
          ...(drainRefusal ? { updatedAt: new Date().toISOString() } : {}),
          drainEpoch: drainRefusal?.epoch ?? null,
          lastError: dispatchError,
        };
      });
      const branchHolderBlockExhausted = branchHolderBlocked
        && Number(updatedDispatchRecord?.branchHolderBlockCount || 0) >= AMA_CLOSER_BRANCH_HOLDER_BLOCK_BOUND;
      // A worker DID spawn (hq emitted an lrq/dispatchId) even though the launch
      // call surfaced as an error — the classic `worker_killed`-shortly-after-spawn
      // shape. Count it against the per-PR firing ceiling so a hammer that spawns
      // then dies early cannot re-fire forever. Branch-holder / transient / plain
      // dispatch-failed never spawned a worker and are intentionally NOT counted.
      if (ambiguousLaunch) {
        try { await observeConfirmedLaunch(parsedFailure); }
        catch (error) { logger?.warn?.(`AMA backlog dispatch observation failed: ${error.message}`); }
        promoteLaunchedLease(parsedFailure);
        recordHammerLaunchAgainstCap('ambiguous-launch-spawned', parsedFailure.launchRequestId);
      }
      let releasedPendingLease = false;
      let releasePendingLeaseError = null;
      if (!ambiguousLaunch) {
        try {
          deleteAmaCloserLease(rootDir, leaseIdentity);
          releasedPendingLease = true;
          logger?.warn?.(JSON.stringify({
            event: 'ama_closer.pending_lease_released_after_dispatch_refusal',
            repo,
            prNumber,
            headSha: reviewedSha,
            reason: configurationRefusal ? `dispatch-configuration-refused:${configurationRefusal}` : transientFailure ? transientReason : (
              branchHolderBlocked ? 'dispatch-branch-holder-blocked' : 'dispatch-failed'
            ),
            error: dispatchError,
          }));
        } catch (releaseErr) {
          releasePendingLeaseError = String(releaseErr?.message || releaseErr);
          logger?.error?.(JSON.stringify({
            event: 'ama_closer.pending_lease_release_failed_after_dispatch_refusal',
            repo,
            prNumber,
            headSha: reviewedSha,
            reason: configurationRefusal ? `dispatch-configuration-refused:${configurationRefusal}` : transientFailure ? transientReason : (
              branchHolderBlocked ? 'dispatch-branch-holder-blocked' : 'dispatch-failed'
            ),
            error: releasePendingLeaseError,
          }));
        }
      }
      if (!ambiguousLaunch && isZeroOutputRefusal(err)) {
        return noAmaDispatch(await escalateZeroOutputRefusal({
          record: updatedDispatchRecord, repo, prNumber, headSha: targetRemediationSha,
          persistImpl: next => updateDispatchRecord(rootDir, targetDispatchIdentity, current => (
            current && !current.launchRequestId && !current.dispatchId && isZeroOutputRefusal(current.lastError)
              ? { ...current, ...next } : null
          )),
          deliverAlertImpl, logger, now: dispatchContext.dispatchedAt,
        }));
      }
      if (configurationRefusal) {
        await pageDispatchConfigurationRefusal({ rootDir, repo, refusal: configurationRefusal,
          deliverAlertImpl, logger, now: dispatchContext.dispatchedAt });
      }
      return noAmaDispatch({
        dispatched: false,
        ...(configurationRefusal ? { needsOperator: true,
          retryAfterMs: amaCloserPendingLeaseReclaimAgeMs(updatedDispatchRecord) } : {}),
        // Transient failures keep the merge-agent fallback suppressed so the
        // closer (not merge-agent) re-dispatches once the throttle/broker
        // clears, since the budget was preserved above and re-dispatch is
        // guaranteed to be retry-eligible on the next tick.
        skipMergeAgent: Boolean(configurationRefusal) || branchHolderBlocked || ambiguousLaunch || transientFailure,
        reason: configurationRefusal ? `dispatch-configuration-refused:${configurationRefusal}` : ambiguousLaunch ? 'dispatch-response-ambiguous' : (
          branchHolderBlocked ? (
            branchHolderBlockExhausted
              ? 'dispatch-branch-holder-block-exhausted'
              : 'dispatch-branch-holder-blocked'
          ) : (
            transientFailure ? transientReason : 'dispatch-failed'
          )
        ),
        ...(drainRefusal ? { drainEpoch: drainRefusal.epoch } : {}),
        error: dispatchError,
        workerClass,
        ...(dispatchWorkerClass !== workerClass ? { dispatchWorkerClass } : {}),
        dispatchId: parsedFailure.dispatchId || null,
        launchRequestId: parsedFailure.launchRequestId || null,
        launchRequestIdIsDispatchFallback: parsedFailure.launchRequestIdIsDispatchFallback,
        promptPath,
        releasedPendingLease,
        ...(releasePendingLeaseError ? { releasePendingLeaseError } : {}),
      });
    }
  }

  const parsed = normalizeDispatchIdentifiers(parseAmaCloserDispatchOutput(execResult?.stdout || ''));
  try { await observeConfirmedLaunch(parsed); }
  catch (error) { logger?.warn?.(`AMA backlog dispatch observation failed: ${error.message}`); }
  recordHammerLaunchAgainstCap('confirmed-launch', parsed.launchRequestId);
  updateDispatchRecord(rootDir, targetDispatchIdentity, (current) => {
    const liveRecord = { ...(current || {}) };
    delete liveRecord.terminalLaunchStatus;
    delete liveRecord.reconciledAt;
    if (liveRecord.prelaunchRefusalSlowRetry?.kind !== 'non-execution') delete liveRecord.prelaunchRefusalSlowRetry;
    return {
      ...liveRecord,
      schemaVersion: AMA_CLOSER_DISPATCH_SCHEMA_VERSION,
      repo,
      prNumber,
      headSha: targetRemediationSha,
      reviewedSha,
      targetRemediationSha,
      dispatchReason,
      workerClass,
      dispatchWorkerClass,
      ...(osgRemediatorRoute.osg ? { osgRemediator: osgRemediatorRoute.osg } : {}),
      workerId,
      promptPath,
      promptDir,
      hqRoot,
      lastAttemptedAt: dispatchContext.dispatchedAt,
      dispatchedAt: dispatchContext.dispatchedAt,
      dispatchId: parsed.dispatchId,
      launchRequestId: parsed.launchRequestId,
      launchRequestIdIsDispatchFallback: parsed.launchRequestIdIsDispatchFallback,
      retryCount: Number(current?.retryCount || priorRetryCount + 1),
      branchHolderBlockCount: 0,
      state: 'dispatched',
      closureBlocker: null,
      lastFailureTransient: false,
      lastObservedStatus: 'starting',
      lastObservedAt: dispatchContext.dispatchedAt,
      lastError: null,
      ...(mergedSignal?.readReason ? {
        mergeCaptureReadReason: mergedSignal.readReason,
        mergeCaptureReadAt: dispatchContext.dispatchedAt,
      } : {}),
    };
  });

  // AMA-07 — promote the lease from `pending` to `dispatched` now
  // that hq accepted the launch request. Failure here is best-effort:
  // log via the result but do NOT undo the dispatch (the hammer worker
  // is already running). The next watcher tick will reconcile.
  const leaseUpdateError = promoteLaunchedLease(parsed);

  // Count this genuine hammer launch against the per-PR retry cap ledger. Keyed on
  // the stable reviewed-head job key so the count accumulates across the head
  // churn a hammer causes (the per-head dispatch record resets on every head move;
  // this does not). The ambiguous-launch path above ALSO counts (a worker that
  // spawned then died early); only genuinely never-spawned returns (lease-held /
  // dispatch-failed / branch-holder / transient / merged-signal) escape the count.
  recordHammerLaunchAgainstCap('confirmed-launch', parsed.launchRequestId);

  return {
    dispatched: true,
    workerClass,
    ...(dispatchWorkerClass !== workerClass ? { dispatchWorkerClass } : {}),
    ...(harnessFallback?.fellBack === true
      ? {
          harnessFallback: {
            provider: harnessFallback.provider,
            from: harnessFallback.from,
            to: harnessFallback.to,
            primaryState: harnessFallback.primaryState,
            groundedBy: harnessFallback.groundedBy || 'hard',
            softGrounding: harnessFallback.softGrounding || null,
            fallbackProvider: harnessFallback.fallbackProvider || null,
          },
        }
      : {}),
    dispatchId: parsed.dispatchId || parsed.launchRequestId || null,
    launchRequestId: parsed.launchRequestId || null,
    ...(parsed.diagnostic ? { diagnostic: parsed.diagnostic } : {}),
    promptPath,
    harnessResolution,
    eligibilityReasons: verdict.trace,
    ...(custodyRedrive ? { reason: 'custody-redrive' } : {}),
    leasePath: leaseResult.leasePath,
    ...(mergedSignal?.readReason ? {mergeCaptureReadReason:mergedSignal.readReason} : {}),
    ...(leaseUpdateError ? { leaseUpdateError } : {}),
  };
  } finally {
    // This caller still holds the PR fence and knows it never submitted. Early
    // preflight returns must not leave its own prepared intent orphaned.
    const unfinished = readAmaCloserDispatchRecord(rootDir, targetDispatchIdentity);
    const ownIntent = unfinished?.dispatchIdempotencyKey === dispatchIdempotencyKey && isPreReceiptIntent(unfinished);
    const neverSubmitted = ownIntent && unfinished.dispatchPhase === 'prepared';
    if (neverSubmitted) retainScratchDir = false;
    else if (ownIntent && unfinished.dispatchPhase === 'submitting') retainScratchDir = true;
    if (!retainScratchDir && custodyReservation) {
      // Refund the charge for the matching reservation, keeping its attempt and retry clock.
      try { refundDeferredSourceRedrive(custodyPending, custodyReservation); }
      catch (error) { logger?.warn?.(`[ama-closer] custody retry refund failed: ${error.message}`); }
    }
    if (neverSubmitted) {
      updateDispatchRecord(rootDir, targetDispatchIdentity, current => ({ ...current,
        state: 'no-dispatch', reason: 'interrupted-before-submission', retryCount: priorRetryCount,
        dispatchId: null, launchRequestId: null,
      }));
      const pending = readAmaCloserLease(rootDir, leaseIdentity);
      if (pending?.status === 'pending' && !pending.lrqId
        && pending.acquiredAt === leaseResult.lease.acquiredAt
        && pending.watcherPid === leaseResult.lease.watcherPid) {
        updateAmaCloserLease({ rootDir, ...leaseIdentity, status: 'terminal',
          terminalOutcome: 'deferred', now: dispatchContext.dispatchedAt });
      }
    }
    if (!retainScratchDir) {
      cleanupHammerScratchDir({ scratchDir, promptDir }, logger);
      // Only this attempt's unique prompt is unowned; launched prompts remain
      // durable evidence even after their scratch directory is reclaimed.
      if (promptPath) {
        try { rmSync(promptPath, { force: true }); }
        catch (err) { logger?.warn?.(`hammer unlaunched prompt cleanup failed: ${err.message}`); }
      }
    }
  }
  } finally {
    signal?.removeEventListener('abort', markDispatchInterrupted);
    releaseIntentLock?.(); releaseLaunchAdmission();
  }
}

function runCloserStepsSync(iterator) {
  let step = iterator.next();
  while (!step.done) {
    try { step = iterator.next(step.value); }
    catch (error) { step = iterator.throw(error); }
  }
  return step.value;
}
async function runCloserStepsAsync(iterator) {
  let step = iterator.next();
  while (!step.done) {
    try { step = iterator.next(await step.value); }
    catch (error) { step = iterator.throw(error); }
  }
  return step.value;
}
