import { proveStoppedPublication } from './remediation-publication-recovery.mjs';
import { createFollowUpJob, requeueFollowUpJobForNextRound, resolveRoundBudgetForJob, summarizePRRemediationLedger } from './follow-up-jobs.mjs';
import { addCiRegressionFinding } from './ci-regression-finding.mjs';
import { observeClosureWait } from './ama/closure-wait.mjs';
import { findLatestFollowUpJob } from './operator-retrigger-helpers.mjs';
import { inspectRemediationCiRegression } from './remediation-ci-regression.mjs';
import { formatCiCheckList } from './ci-check-format.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from './review-statuses.mjs';
import { isCompletedFinalRemediationJob, scanArchivedStoppedFollowUpJobs } from './comment-only-final-round.mjs';
import { RECOVERY_SOURCE_PATH } from './comment-only-recovery-record.mjs';
import { readZeroCiEvidence, recoverCancelledChecks, recoverInfrastructureChecks } from './ci-recovery.mjs';
import { isGithubMergeConflict } from './github-mergeability.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { addToDeliveryRetryIndex } from './adapters/comms/github-pr-comments/comment-delivery.mjs';
import { isKbRepository, kbNoRequiredChecks, repoNoCiConfigured } from './kb-repository.mjs';
import { observePullRequestCiDelivery, pullRequestCiContexts } from './pr-ci-delivery.mjs';

const DEFAULT_CI_BLOCKED_REREVIEW_RECHECK_MS = 5 * 60 * 1000;
const CI_BLOCKED_REREVIEW_RECHECK_ENV = 'ADVERSARIAL_REREVIEW_CI_BLOCKED_RECHECK_MS';
const settlementDiagnostics = new Map();

function logCiSettlement({ repo, prNumber, headSha, reviewLabel, reason, delivery, missingPrChecks, ciGate, log,
  proceed = false }) {
  const key = JSON.stringify([repo, prNumber, headSha, reviewLabel]);
  const pending = formatCiCheckList(ciGate?.pendingChecks);
  const message = `[watcher] ${proceed ? 'Admitting' : 'Deferring'} ${reviewLabel} for `
    + `${repo}#${prNumber}@${headSha || 'unknown'}: ${reason}; pending=${pending}`
    + (delivery?.runId ? `; PR run=${delivery.runId}` : '')
    + (delivery?.successfulManualRunId ? `; successful manual run=${delivery.successfulManualRunId}` : '')
    + (missingPrChecks && !delivery ? '; PR workflow evidence unavailable' : '')
    + (ciGate?.error ? `; rollup read=${ciGate.readFailure || 'unavailable'}` : '');
  if (settlementDiagnostics.get(key) === message) return;
  settlementDiagnostics.delete(key);
  if (settlementDiagnostics.size >= 512) settlementDiagnostics.delete(settlementDiagnostics.keys().next().value);
  settlementDiagnostics.set(key, message);
  log.log?.(message);
}

function buildRereviewCiRegressionReason({ repo, prNumber, ciGate, reviewKind }) {
  if (reviewKind === 'first-pass') {
    return `The current PR head for ${repo}#${prNumber} has failed CI before the first review: ${formatCiCheckList(ciGate?.failedChecks)}. Requeueing so the next remediation worker fixes CI before review.`;
  }
  return `Remediation for ${repo}#${prNumber} introduced or left failed CI on the current PR head before re-review: ${formatCiCheckList(ciGate?.failedChecks)}. Requeueing so the next remediation worker fixes CI before re-review.`;
}

// CIBLOCKHAM-01: a red head with no remediation job left has exactly one owner,
// the hammer. The reviewer stays parked (reviewer admission requires green
// external CI); the watcher routes the PR to the hammer for final adjudication.
const CI_BLOCKED_PARK_CAUSES = Object.freeze({
  'ci-regression-no-job': 'no follow-up job exists to requeue',
  'ci-regression-hammer-owned': 'the completed final remediation round handed ownership to the hammer',
  // The requeue re-stops a job at its round cap (or a no-progress round).
  'ci-regression-stopped': 'no remediation round is left to requeue',
});

// Durable park messages accepted by closer rescue after the dispatch flag is lost.
export const CI_BLOCKED_HAMMER_RESCUE_PREFIXES = Object.freeze(
  ['ci-regression-stopped', 'ci-regression-hammer-owned'].map(reason => `[${reason}]`),
);

function buildRereviewCiBlockedFailureMessage({ repo, prNumber, ciGate, reason = 'ci-regression-no-job', reviewKind }) {
  const cause = CI_BLOCKED_PARK_CAUSES[reason] || CI_BLOCKED_PARK_CAUSES['ci-regression-no-job'];
  const review = reviewKind === 'first-pass' ? 'First review' : 'Re-review';
  return `[${reason}] ${review} for ${repo}#${prNumber} is parked because the current PR head has failed external CI and ${cause}: ${formatCiCheckList(ciGate?.failedChecks)}. Routed to the hammer for final adjudication; reviewer admission still requires green external CI, and the watcher will re-arm once the head changes or CI turns green.`;
}

function ciBlockedHammerOwnerResult({ repo, prNumber, ciGate, reason, reviewKind, ...rest }) {
  return {
    proceed: false,
    reason,
    ciGate,
    ...rest,
    parkReview: true,
    parkReviewStatus: REREVIEW_CI_BLOCKED_STATUS,
    hammerOwner: true,
    failureMessage: buildRereviewCiBlockedFailureMessage({ repo, prNumber, ciGate, reason, reviewKind }),
  };
}

function normalizeCiAdmissionState(state) {
  const normalized = String(state || '').trim().toLowerCase();
  return normalized || 'unknown';
}

function timestampMs(value) {
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveCiBlockedRereviewRecheckMs(env = process.env) {
  const raw = env?.[CI_BLOCKED_REREVIEW_RECHECK_ENV];
  const parsed = Number.parseInt(String(raw || ''), 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return DEFAULT_CI_BLOCKED_REREVIEW_RECHECK_MS;
}

function shouldRecheckCiBlockedRereview(reviewRow, {
  nowMs = Date.now(),
  env = process.env,
} = {}) {
  const recheckMs = resolveCiBlockedRereviewRecheckMs(env);
  const lastCheckedMs = timestampMs(reviewRow?.last_attempted_at || reviewRow?.failed_at);
  if (lastCheckedMs === null) {
    return {
      shouldRecheck: true,
      reason: 'ci-blocked-recheck-never-observed',
      recheckMs,
      elapsedMs: null,
      nextCheckAt: null,
    };
  }
  const elapsedMs = Math.max(0, Number(nowMs) - lastCheckedMs);
  if (elapsedMs >= recheckMs) {
    return {
      shouldRecheck: true,
      reason: 'ci-blocked-recheck-backoff-expired',
      recheckMs,
      elapsedMs,
      nextCheckAt: null,
    };
  }
  return {
    shouldRecheck: false,
    reason: 'ci-blocked-recheck-backoff-active',
    recheckMs,
    elapsedMs,
    nextCheckAt: new Date(lastCheckedMs + recheckMs).toISOString(),
  };
}

function ciGateHeadMoved({ ciGate, reviewerHeadSha }) {
  const gateHead = String(ciGate?.headSha || '').trim();
  const claimedHead = String(reviewerHeadSha || '').trim();
  return Boolean(gateHead && claimedHead && gateHead !== claimedHead);
}

async function guardRereviewCiBeforeReviewer({
  rootDir,
  repo,
  prNumber,
  passKind,
  reviewKind = passKind,
  baseBranch,
  reviewerHeadSha = null,
  execFileImpl,
  env = process.env,
  deliverAlertImpl,
  log = console,
  cfg = null,
  inspectCiImpl = inspectRemediationCiRegression,
  latestJobFinder = findLatestFollowUpJob,
  requeueImpl = requeueFollowUpJobForNextRound,
  createJobImpl = createFollowUpJob,
  summarizeLedgerImpl = summarizePRRemediationLedger,
  readOperatorLabelImpl,
  readPRHeadImpl,
  kbNoRequiredChecksImpl = kbNoRequiredChecks,
  now = () => new Date().toISOString(),
} = {}) {
  if (passKind !== 'rereview') {
    return { proceed: true, reason: 'not-rereview' };
  }

  const prCiContexts = pullRequestCiContexts(repo, baseBranch);
  const ciGate = await inspectCiImpl({
    repo,
    prNumber,
    execFileImpl,
    env,
    log,
    cfg,
    additionalRequiredContexts: prCiContexts,
    includeMergeability: true,
  });
  const state = normalizeCiAdmissionState(ciGate?.state);
  const verifiedHead = !prCiContexts.length || Boolean(reviewerHeadSha && ciGate?.headSha === reviewerHeadSha);
  const reviewLabel = reviewKind === 'first-pass' ? 'first review' : 're-review';

  if (ciGateHeadMoved({ ciGate, reviewerHeadSha })) {
    log.warn?.(
      `[watcher] Refusing ${reviewLabel} for ${repo}#${prNumber}: CI head ` +
        `${String(ciGate.headSha).slice(0, 12)} no longer matches claimed reviewer head ` +
        `${String(reviewerHeadSha).slice(0, 12)}.`
    );
    return { proceed: false, reason: 'ci-head-moved', ciGate };
  }

  if (state === 'infrastructure') {
    try {
      await recoverInfrastructureChecks({ rootDir, repo, prNumber, headSha: ciGate.headSha,
        failedChecks: ciGate.failedChecks, pendingChecks: ciGate.pendingChecks, execFileImpl, env, deliverAlertImpl });
    } catch (error) { log.warn?.(`[watcher] Infrastructure CI recovery unavailable: ${error.message}`); }
    return { proceed: false, reason: 'ci-infrastructure', ciGate };
  }

  if (state === 'green' && verifiedHead) {
    return { proceed: true, reason: 'ci-green', ciGate };
  }

  if (state === 'failed') {
    try {
      if (await recoverCancelledChecks({ rootDir, repo, prNumber, headSha: ciGate.headSha,
        failedChecks: ciGate.failedChecks, pendingChecks: ciGate.pendingChecks, execFileImpl, env, deliverAlertImpl })) {
        return { proceed: false, reason: 'ci-settlement-pending',
          ciGate: { ...ciGate, state: 'pending', conclusion: 'PENDING' } };
      }
    } catch (error) {
      log.warn?.(`[watcher] CI recovery unavailable for ${repo}#${prNumber}: ${error.message}`);
    }
    const reason = buildRereviewCiRegressionReason({ repo, prNumber, ciGate, reviewKind });
    const parkBlocked = details => ciBlockedHammerOwnerResult({ repo, prNumber, ciGate, reviewKind, ...details });
    const blockOwnerless = async (result, detail) => {
      const stop = result.job?.remediationPlan?.stop?.code || result.job?.status || 'no-job';
      const plan = result.job?.remediationPlan;
      const budget = Number(plan?.maxRounds) > 0 && Number(plan?.currentRound) >= Number(plan.maxRounds)
        ? `; round-budget-exhausted (${plan.currentRound}/${plan.maxRounds})` : '';
      const blocker = `ci-regression-ownerless: ${stop}${budget}: ${detail}`;
      log.warn?.(JSON.stringify({ event: 'ama.closure_blocker', repo, pr: prNumber,
        headSha: ciGate.headSha, reason: blocker }));
      let page;
      try {
        page = await observeClosureWait({ rootDir, repo, prNumber, headSha: ciGate.headSha || reviewerHeadSha,
          reason: `${blocker}. Failed external CI: ${formatCiCheckList(ciGate.failedChecks)}. Remediation cannot own this unreviewed head; operator action is required.`,
          immediate: true, waitClass: 'ci-regression-ownerless',
          ...(deliverAlertImpl ? { pageImpl: deliverAlertImpl } : {}) });
      } catch (error) {
        log.warn?.(`[watcher] CI-regression closure blocker page failed: ${error.message}`);
        page = { error: error.message };
      }
      return { ...result, closureBlocker: blocker, needsOperator: true, page,
        // Keep admission retryable when transport failed, including cap stops.
        ...(page?.error ? { parkReview: false, hammerOwner: false } : {}) };
    };
    const createCurrentHeadJob = async () => {
      try {
        const ledger = summarizeLedgerImpl(rootDir, { repo, prNumber });
        if (!Number.isSafeInteger(ledger.completedRoundsForPR) || ledger.completedRoundsForPR < 0) {
          throw new Error('PR-wide remediation round accounting is unavailable');
        }
        const { roundBudget, riskClass } = resolveRoundBudgetForJob({ riskClass: ledger.latestRiskClass,
          remediationPlan: { maxRounds: ledger.latestMaxRounds } }, { rootDir });
        if (ledger.completedRoundsForPR >= roundBudget) {
          return blockOwnerless(parkBlocked({ reason: 'ci-regression-no-job' }),
            `round-budget-exhausted (${ledger.completedRoundsForPR}/${roundBudget})`);
        }
        if (!ciGate.headSha) throw new Error('current CI head is unavailable');
        const created = createJobImpl({ rootDir, repo, prNumber, revisionRef: ciGate.headSha,
          reviewPostedAt: now(), reviewerModel: 'codex', readPRHeadImpl,
          reviewBody: addCiRegressionFinding('## Verdict\nRequest changes\n', reason),
          priorCompletedRounds: ledger.completedRoundsForPR, maxRemediationRounds: roundBudget, riskClass });
        if (created?.job?.status === 'pending') return { proceed: false, reason: 'ci-regression-created', ciGate, ...created };
        // A concurrent admission may already have queued the exact same work.
        if (created?.duplicateOf && ['pending', 'in_progress'].includes(created.duplicateOf.status)) {
          return { proceed: false, reason: 'ci-regression-remediation-active', ciGate, ...created };
        }
        throw new Error('fresh current-head remediation was not queued');
      } catch (error) {
        return blockOwnerless({ proceed: false, reason: 'ci-regression-requeue-failed', ciGate }, error.message);
      }
    };
    let latest;
    try {
      latest = latestJobFinder(rootDir, { repo, prNumber });
      if (!latest) {
        // Archival retains a stop's authority; it cannot mint a fresh job that
        // forgets the required label, prior findings or spent rounds.
        const archived = scanArchivedStoppedFollowUpJobs(rootDir, repo, prNumber, log)
          .sort((a, b) => String(a.stoppedAt || a.createdAt || '').localeCompare(String(b.stoppedAt || b.createdAt || ''))).at(-1);
        if (archived) latest = { job: archived, jobPath: archived[RECOVERY_SOURCE_PATH] };
      }
    } catch (error) {
      return blockOwnerless({ proceed: false, reason: 'ci-regression-requeue-failed', ciGate },
        `follow-up state is unreadable: ${error.message}`);
    }
    if (!latest?.jobPath) {
      log.warn?.(
        `[watcher] Refusing ${reviewLabel} for ${repo}#${prNumber}: failed external CI ` +
          `(${formatCiCheckList(ciGate.failedChecks)}) but no follow-up job exists to requeue.`
      );
      return createCurrentHeadJob();
    }

    // Preserve the completed round's start/result edge for the hammer's proof.
    if (isCompletedFinalRemediationJob(latest.job)) {
      if (latest.job.completion?.publicationRecovery && latest.job.commentDelivery?.posted === false) {
        addToDeliveryRetryIndex(rootDir, latest.jobPath);
      }
      return parkBlocked({
        reason: 'ci-regression-hammer-owned',
        jobPath: latest.jobPath, job: latest.job,
      });
    }

    // Automatic CI admission must not reopen a no-progress hand-off. Explicit
    // operator retriggers retain their separate stopped-job allowlist.
    if (latest.job?.status === 'stopped' && latest.job?.remediationPlan?.stop?.code === 'no-progress') {
      return blockOwnerless(parkBlocked({
        reason: 'ci-regression-stopped',
        jobPath: latest.jobPath, job: latest.job,
      }), 'automatic requeue cannot reopen a no-progress handoff');
    }

    // Routine polling must not attempt a terminal-to-pending transition for
    // remediation that already owns the head.
    if (['in_progress', 'inProgress', 'pending'].includes(latest.job?.status)) {
      return { proceed: false, reason: 'ci-regression-remediation-active', ciGate, jobPath: latest.jobPath, job: latest.job };
    }

    try {
      const publicationRecovery = await proveStoppedPublication({ job: latest.job, jobPath: latest.jobPath,
        headSha: reviewerHeadSha || ciGate.headSha, ciGate, execFileImpl, log });
      const requeued = requeueImpl({
        rootDir,
        jobPath: latest.jobPath,
        requestedAt: now(),
        requestedBy: 'watcher-ci-admission',
        reason,
        revisionRef: reviewerHeadSha || ciGate.headSha || null,
        stopMetadata: { ciRegression: true },
        ciRegressionFinding: reason,
        publicationRecovery,
        readOperatorLabelImpl,
      });
      if (isCompletedFinalRemediationJob(requeued?.job)) {
        addToDeliveryRetryIndex(rootDir, requeued.jobPath);
        return parkBlocked({ reason: 'ci-regression-hammer-owned',
          jobPath: requeued.jobPath, job: requeued.job });
      }
      const nextStatus = requeued?.job?.status || null;
      if (nextStatus === 'pending') {
        log.warn?.(
          `[watcher] Requeued remediation; ${reviewLabel} deferred for ${repo}#${prNumber}: ` +
            formatCiCheckList(ciGate.failedChecks)
        );
        return {
          proceed: false,
          reason: 'ci-regression-requeued',
          ciGate,
          jobPath: requeued.jobPath,
          job: requeued.job,
        };
      }
      log.warn?.(
        `[watcher] Refusing ${reviewLabel} for ${repo}#${prNumber}: failed external CI ` +
          `(${formatCiCheckList(ciGate.failedChecks)}) requeue produced status=${nextStatus || 'unknown'}.`
      );
      const jobFields = {
        jobPath: requeued?.jobPath || latest.jobPath,
        job: requeued?.job || latest.job || null,
      };
      if (nextStatus === 'stopped') {
        return blockOwnerless(parkBlocked({ reason: 'ci-regression-stopped', ...jobFields }), 'requeue stopped without a remediation owner');
      }
      return blockOwnerless({ proceed: false, reason: 'ci-regression-not-requeued', ciGate, ...jobFields }, 'requeue produced no active remediation job');
    } catch (err) {
      if (err?.code === 'ENOENT' || /from stopped:max-rounds-reached\b/u.test(err?.message || '')) {
        // Another admission may have consumed the same stopped snapshot while
        // this caller inspected immutable Git objects. Observe that successor;
        // disappearance alone must not erase a proven recovery's owner.
        if (latest.job?.remediationPlan?.stop?.code === 'committed-unpublished') {
          const successor = latestJobFinder(rootDir, { repo, prNumber });
          if (successor?.job?.jobId === latest.job.jobId) {
            const head = reviewerHeadSha || ciGate.headSha;
            if (isCompletedFinalRemediationJob(successor.job)
              && successor.job.completion?.workerPushedHeadSha === head) {
              return parkBlocked({ reason: 'ci-regression-hammer-owned', ...successor });
            }
            if (['pending', 'in_progress', 'inProgress'].includes(successor.job.status)
              && successor.job.revisionRef === head && successor.job.publicationRecovery?.headSha === head) {
              return { proceed: false, reason: 'ci-regression-remediation-active', ciGate, ...successor };
            }
            if (successor.job.status === 'stopped'
              && successor.job.remediationPlan?.stop?.code === 'max-rounds-reached'
              && successor.job.publicationRecovery?.headSha === head) {
              return blockOwnerless(parkBlocked({ reason: 'ci-regression-stopped', ...successor }), 'concurrent admission exhausted the remediation round budget');
            }
          }
        }
      }
      if (err?.code === 'ENOENT') {
        log.warn?.(
          `[watcher] Refusing ${reviewLabel} for ${repo}#${prNumber}: failed external CI ` +
            `(${formatCiCheckList(ciGate.failedChecks)}) but the stopped follow-up job no longer exists. ` +
            'Nothing remains to requeue.'
        );
        // Preserve the observed stop/budget contract when a record disappears
        // after discovery; absence is not permission to start a fresh budget.
        return blockOwnerless({ proceed: false, reason: 'ci-regression-requeue-failed', ciGate,
          jobPath: latest.jobPath, job: latest.job }, 'follow-up record disappeared during requeue');
      }
      log.warn?.(
        `[watcher] Refusing ${reviewLabel} for ${repo}#${prNumber}: failed external CI ` +
          `(${formatCiCheckList(ciGate.failedChecks)}) and requeue failed: ${err?.message || err}`
      );
      return blockOwnerless({
        proceed: false,
        reason: 'ci-regression-requeue-failed',
        ciGate,
        jobPath: latest.jobPath,
        job: latest.job,
        error: err?.message || String(err),
      }, err?.message || String(err));
    }
  }

  const emptyReviewerRollup = state === 'unknown' && Array.isArray(ciGate?.rollup) && ciGate.rollup.length === 0
    && ciGate.conclusion == null && !ciGate.missingRequiredContexts?.length
    && reviewerHeadSha && ciGate.headSha === reviewerHeadSha;
  const kb = emptyReviewerRollup && isKbRepository(repo, env);
  const proofArgs = { repo, base: baseBranch, head: reviewerHeadSha, env, execFileImpl, logger: log, fresh: true };
  if (kb && await kbNoRequiredChecksImpl(proofArgs)) {
    return { proceed: true, reason: 'kb-no-required-checks', ciGate };
  }

  const missingPrChecks = ciGate?.rollupKnown && verifiedHead
    && prCiContexts.length > 0
    && prCiContexts.every(context => ciGate.missingRequiredContexts?.includes(context));
  if (reviewKind === 'rereview' && ciGate?.rollupKnown && ciGate.totalExternalChecks === 0
    && /^[a-f0-9]{40}$/i.test(reviewerHeadSha || '') && ciGate.headSha === reviewerHeadSha
    && (state === 'unknown' || (state === 'pending' && missingPrChecks))
    && ciGate.mergeability?.mergeable !== 'UNKNOWN' && isGithubMergeConflict(ciGate.mergeability)
    && await readZeroCiEvidence({ repo, headSha: reviewerHeadSha, execFileImpl, env,
      signal: AbortSignal.timeout(loadAwareTimeoutMs(5_000)) }).catch(() => false)) {
    return { proceed: false, reason: 'head-conflicting', ciGate };
  }
  if (reviewKind === 'rereview' && emptyReviewerRollup && !kb
    && await repoNoCiConfigured({ ...proofArgs, scanConfigFiles: true })) {
    const reason = 'no-ci-configured';
    logCiSettlement({ repo, prNumber, headSha: reviewerHeadSha, reviewLabel, reason, ciGate, log, proceed: true });
    return { proceed: true, reason, ciGate };
  }
  const delivery = missingPrChecks
    ? await observePullRequestCiDelivery({ repo, prNumber, headSha: reviewerHeadSha, execFileImpl, env }) : null;
  const reason = delivery?.reason
    || (state === 'pending' && verifiedHead && !missingPrChecks ? 'ci-settlement-pending' : 'ci-settlement-unknown');
  logCiSettlement({ repo, prNumber, reviewLabel, headSha: reviewerHeadSha || ciGate?.headSha,
    reason, delivery, missingPrChecks, ciGate, log });
  return { proceed: false, reason, ciGate, ...(delivery ? { delivery } : {}) };
}

export {
  buildRereviewCiBlockedFailureMessage,
  buildRereviewCiRegressionReason,
  DEFAULT_CI_BLOCKED_REREVIEW_RECHECK_MS,
  guardRereviewCiBeforeReviewer,
  shouldRecheckCiBlockedRereview,
};
