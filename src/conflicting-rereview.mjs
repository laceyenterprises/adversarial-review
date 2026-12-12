import { resolveMergeAgentCoexistenceForWatcher } from './ama-closure-orchestration.mjs';
import { latestReviewedHeadSha } from './ci-blocked-hammer.mjs';
import { requeueFollowUpJobForNextRound } from './follow-up-jobs.mjs';
import { buildMergeAgentDispatchJob, fetchMergeAgentCandidate } from './follow-up-merge-agent.mjs';
import { isGithubMergeConflict } from './github-mergeability.mjs';
import { findLatestFollowUpJob } from './operator-retrigger-helpers.mjs';
import { normalizeLabelNames } from './review-cycle-cap-actions.mjs';

export async function wakeConflictingRereviewOwner({
  owner, rootDir, db, repoPath, prNumber, headSha, row, execFileImpl, logger = console,
  findJob = findLatestFollowUpJob, requeue = requeueFollowUpJobForNextRound,
  fetchCandidate = fetchMergeAgentCandidate, buildJob = buildMergeAgentDispatchJob,
  resolveClosure = resolveMergeAgentCoexistenceForWatcher,
}) {
  try {
    if (owner === 'remediator') {
      // The completed round published this head. Requeue that ordinary job so
      // the follow-up daemon checks the same round budget and conflicted base.
      const latest = findJob(rootDir, { repo: repoPath, prNumber });
      if (latest?.job?.status !== 'completed'
        || (latest.job.completion?.workerPushedHeadSha || latest.job.revisionRef) !== headSha) return;
      requeue({ rootDir, jobPath: latest.jobPath, revisionRef: headSha,
        requestedBy: 'watcher-conflict-rebase', reason: 'The current head needs a rebase before re-review.' });
      return;
    }
    const candidate = await fetchCandidate(repoPath, prNumber, { rootDir, execFileImpl });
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
