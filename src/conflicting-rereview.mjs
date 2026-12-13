import { resolveMergeAgentCoexistenceForWatcher } from './ama-closure-orchestration.mjs';
import { AMA_CLOSER_LEASE_STATUS, isCurrentAmaCloserLease, isHeldAmaCloserLease, readAmaCloserLease } from './ama/closer-lease.mjs';
import { launchRequestOwned } from './ama/launch-request-status.mjs';
import { latestReviewedHeadSha } from './ci-blocked-hammer.mjs';
import { readClosureImmutable } from './closure-evaluation-cache.mjs';
import { isActiveFollowUpJobStatus, requeueFollowUpJobForNextRound } from './follow-up-jobs.mjs';
import { buildMergeAgentDispatchJob, fetchMergeAgentCandidate } from './follow-up-merge-agent.mjs';
import { isGithubMergeConflict } from './github-mergeability.mjs';
import { findLatestFollowUpJob } from './operator-retrigger-helpers.mjs';
import { normalizeLabelNames } from './review-cycle-cap-actions.mjs';
import { readLaunchRequestStatusFromLedgerAsync } from './session-ledger-read-adapter.mjs';

async function hasActiveCloser(rootDir, identity, readLaunchStatus) {
  const lease = readAmaCloserLease(rootDir, identity);
  if (lease?.status === AMA_CLOSER_LEASE_STATUS.PENDING) return isHeldAmaCloserLease(rootDir, identity, { launchStatusProbe: null });
  if (lease?.status !== AMA_CLOSER_LEASE_STATUS.DISPATCHED || !lease.lrqId) return false;
  const owns = await readClosureImmutable(readLaunchStatus, [rootDir, identity, lease.lrqId, lease.acquiredAt, lease.updatedAt],
    async () => launchRequestOwned(await readLaunchStatus({ rootDir, launchRequestId: lease.lrqId, includeRetryChain: true })));
  if (!isCurrentAmaCloserLease(rootDir, lease)) return Boolean(readAmaCloserLease(rootDir, identity));
  return owns !== false;
}

export function selectConflictingRereviewOwner({
  rootDir, repoPath, prNumber, headSha, completedRounds, maxRounds, findJob = findLatestFollowUpJob,
}) {
  const job = findJob(rootDir, { repo: repoPath, prNumber })?.job;
  if (job?.revisionRef === headSha && isActiveFollowUpJobStatus(job.status)) return 'remediator';
  if (completedRounds < maxRounds && job?.status === 'completed'
    && job.completion?.workerPushedHeadSha === headSha
    && job.finalRound !== 'comment-only'
    && (job.reReview?.requested === true || job.completion.pendingCiOnly === true || job.reReview?.nextAction)
    && Number(job.remediationPlan?.currentRound ?? 0) < Number(job.remediationPlan?.maxRounds ?? maxRounds)) {
    return 'remediator';
  }
  return 'hammer';
}

export async function wakeConflictingRereviewOwner({
  owner, rootDir, db, repoPath, prNumber, headSha, row, execFileImpl, preparedSnapshot, logger = console,
  findJob = findLatestFollowUpJob, requeue = requeueFollowUpJobForNextRound, maxRounds,
  heldLease = hasActiveCloser, readLaunchStatus = readLaunchRequestStatusFromLedgerAsync,
  fetchCandidate = fetchMergeAgentCandidate, buildJob = buildMergeAgentDispatchJob,
  resolveClosure = resolveMergeAgentCoexistenceForWatcher,
}) {
  try {
    if (owner === 'remediator') {
      // The completed round published this head. Requeue that ordinary job so
      // the follow-up daemon checks the same round budget and conflicted base.
      const latest = findJob(rootDir, { repo: repoPath, prNumber });
      const job = latest?.job;
      if (job?.status !== 'completed' || job.completion?.workerPushedHeadSha !== headSha
        || job.finalRound === 'comment-only'
        || Number(job.remediationPlan?.currentRound ?? 0) >= Number(job.remediationPlan?.maxRounds ?? maxRounds)) return;
      requeue({ rootDir, jobPath: latest.jobPath, revisionRef: headSha,
        requestedBy: 'watcher-conflict-rebase', reason: 'The current head needs a rebase before re-review.' });
      return;
    }
    if (await heldLease(rootDir, { repo: repoPath, prNumber, headSha }, readLaunchStatus)) return;
    const candidate = await fetchCandidate(repoPath, prNumber, { rootDir, execFileImpl, preparedSnapshot });
    if (candidate?.headSha !== headSha || candidate.mergeable === 'UNKNOWN' || !isGithubMergeConflict(candidate)) return;
    const reviewedHead = latestReviewedHeadSha({ db, repoPath, prNumber });
    if (!reviewedHead) return;
    // Use the ordinary R10 closure path and its wake. Keep the delivered
    // review bound to its original head even while repair targets the live one.
    await resolveClosure({ rootDir, repoPath, prNumber, candidate, currentRevisionRef: headSha,
      reviewStateDb: db, reviewStateRow: { ...row, reviewer_head_sha: reviewedHead },
      dispatchJob: buildJob(rootDir, candidate, { reviewStateDb: db }),
      labelNames: normalizeLabelNames(candidate.labels), logger });
  } catch (error) {
    logger.warn?.(`[watcher] Rebase handoff deferred for ${repoPath}#${prNumber}@${headSha}: ${error.message}`);
  }
}
