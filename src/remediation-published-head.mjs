import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { remediationCloseout, closeoutRereview, refusedCloseout } from './remediation-closeout.mjs';
import { remediationReviewRequest } from './explicit-review-intent.mjs';
// REMLINK-01: recovery requires worker/service evidence, never just a moved head.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { basename, resolve, join } from 'node:path';
import { ensureFollowUpJobDirs, getFollowUpJobDir, markFollowUpJobCompleted, readFollowUpJob, writeFollowUpJob, readRemediationReplyArtifact } from './follow-up-jobs.mjs';
import { withFollowUpJobLock } from './follow-up-job-write.mjs';
import { requestReviewRereview } from './review-state.mjs';
import { requestWatcherWake } from './watcher-wake.mjs';
import { requestRereviewWake, REREVIEW_WAKE_REASONS } from './rereview-wake.mjs';
import { resolveRemediationReplyTarget, resolveReplyStorageKey } from './remediation-reply-paths.mjs';
import { hasWorkerJobTrailer, FINAL_ROUND_REPLAY_PROOF } from './comment-only-final-round.mjs';
import { recoveryDigest } from './comment-only-recovery-record.mjs';
import { hqPublicationWorker } from './remediation-publication-workspace.mjs';
import { addToDeliveryRetryIndex, buildReconcileCommentDelivery, releaseDeliveryClaim, tryAcquireDeliveryClaim } from './adapters/comms/github-pr-comments/comment-delivery.mjs';

function isCurrentAttemptReply(replyPath, round, worker) {
  const spawnedMs = Date.parse(worker.spawnedAt || round?.spawnedAt || '');
  try {
    const stat = statSync(replyPath);
    return Number.isFinite(spawnedMs) && stat.isFile() && stat.mtimeMs >= spawnedMs;
  } catch { return false; }
}

function workerWorkspacePath(rootDir, job, worker, round) {
  const stored = job?.workspaceDir || worker.workspaceDir || round?.worker?.workspaceDir;
  if (stored) return resolve(rootDir, stored);
  if (!job?.jobId) return null;
  const workspaceRoot = job.workspaceRoot || worker.workspaceRoot
    || process.env.ADVERSARIAL_REMEDIATION_WORKSPACE_ROOT
    || (process.env.HQ_ROOT ? join(process.env.HQ_ROOT, 'adversarial-review', 'follow-up-workspaces')
      : join(rootDir, 'data', 'follow-up-jobs', 'workspaces'));
  return join(resolve(rootDir, workspaceRoot), job.jobId);
}

export function findWorkerPublishedHead({ rootDir, job, headSha, execFileSyncImpl = execFileSync }) {
  return findPublishedHeadInWorkspace({ rootDir, job, headSha, execFileSyncImpl });
}

function findPublishedHeadInWorkspace({ rootDir, job, headSha, execFileSyncImpl, verifiedHqWorkspace = null }) {
  // The ordinary trailer lookup does not prove a native fix-all's signed
  // publication or that its validated reply covers the source advisories.
  if (job?.closureHandoff?.reason === 'final-fix-all') return null;
  headSha = String(headSha || '').trim().toLowerCase();
  const plan = job?.remediationPlan;
  // Pending retries decrement currentRound; their retained attempt is nextRound.
  const roundNumber = job?.status === 'pending' ? Number(plan?.currentRound || 0) + 1 : plan?.currentRound;
  const round = plan?.rounds?.find(entry => Number(entry.round) === Number(roundNumber));
  const worker = job?.remediationWorker || round?.worker || {};
  const startHead = round?.startHeadSha || job?.revisionRef;
  if (!round || !/^[a-f0-9]{40}$/i.test(headSha || '') || !startHead
    || [startHead, job?.revisionRef].some(sha => String(sha || '').trim().toLowerCase() === headSha)
    || (!round.spawnedAt && !worker.spawnedAt)) return null;

  // Movement, a fetched branch tip, and model-written reply text cannot attest
  // authorship. Read the exact tip and the hook's job trailer in one git call.
  const workspaceDir = hqPublicationWorker(job) ? verifiedHqWorkspace : workerWorkspacePath(rootDir, job, worker, round);
  if (!workspaceDir || !existsSync(join(workspaceDir, '.git'))) return null;
  try {
    const output = String(execFileSyncImpl('git', ['-C', workspaceDir, 'show', '--no-patch', '--format=%H%n%B', 'HEAD'],
      { encoding: 'utf8', timeout: loadAwareTimeoutMs(5000), stdio: ['ignore', 'pipe', 'pipe'] }));
    const [tip, ...message] = output.split(/\r?\n/u);
    if (tip !== headSha || !hasWorkerJobTrailer(message.join('\n'), job?.jobId)) return null;
  } catch { return null; }

  let reply = null;
  let replyPath = null;
  try {
    const target = resolveRemediationReplyTarget(process.env, { requireExists: false });
    replyPath = worker.replyPath || job?.remediationReply?.path
      || target.resolvePath({ launchRequestId: resolveReplyStorageKey(job) }).replyPath;
    replyPath = resolve(rootDir, replyPath);
    if (isCurrentAttemptReply(replyPath, round, worker)) reply = readRemediationReplyArtifact(replyPath, { expectedJob: job });
  } catch {
    // A missing/invalid reply cannot supply publish evidence.
  }
  return { round, worker, headSha, startHead, workspaceDir, source: 'workspace-worker-job-trailer', reply, replyPath };
}

// The same terminal writer as ordinary completion owns the round and job move.
// Serialize the evidence re-read and follow-on with the move, including competing sweeps.
export function completeWorkerPublishedHead({
  rootDir, jobPath, headSha, completedAt = new Date().toISOString(),
  requestReviewRereviewImpl = requestReviewRereview,
  requestRereviewWakeImpl = requestRereviewWake,
  requestWatcherWakeImpl = requestWatcherWake,
  execFileSyncImpl = execFileSync,
  ciGate = null, lifecycle = null, snapshot = null,
  publicationRecovery = null,
}) {
  try {
    return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
      const job = readFollowUpJob(jobPath);
      const recovered = job.status === 'stopped' && job.remediationPlan?.stop?.code === 'committed-unpublished'
        && publicationRecovery?.sourceDigest === recoveryDigest(job)
        && publicationRecovery.headSha === headSha
        && publicationRecovery.proof?.method === FINAL_ROUND_REPLAY_PROOF
        && (job.finalRound !== 'comment-only' || publicationRecovery.completedFinalRound === true);
      if (!['pending', 'in_progress'].includes(job.status) && !recovered) return null;
      const evidence = findPublishedHeadInWorkspace({ rootDir, job, headSha, execFileSyncImpl,
        verifiedHqWorkspace: recovered ? publicationRecovery.workspaceDir : null });
      if (!evidence) return null;
      ensureFollowUpJobDirs(rootDir);
      const terminalPath = join(getFollowUpJobDir(rootDir, 'completed'), basename(jobPath));
      // Hold the sweep's existing delivery claim until the re-review result is
      // written into the body. Otherwise a sweep could post the provisional
      // body and have its posted stamp overwritten by our final job write.
      const deliveryClaim = tryAcquireDeliveryClaim(terminalPath, `published-head-recovery:${process.pid}`);
      // The queue lock does not own another sweep's delivery claim. Leave all
      // recovery evidence intact and retry after that claim releases or expires.
      if (!deliveryClaim.acquired) return { action: 'active', deferred: true, reason: 'delivery-claim-held', job, jobPath };
      try {
        headSha = evidence.headSha;
        const { round, worker, reply, replyPath } = evidence;
        // Recovery holds a synchronous queue lock. Omit scope disclosure here
        // rather than copying worker claims or doing network I/O under the lock.
        const scopeDisclosure = [];
        // Reconcile the durable reply when it exists; absence never erases a proven publish.
        const remediationReply = reply ? { path: replyPath, state: 'worker-wrote-reply', payload: reply, reconciledAt: completedAt } : job.remediationReply;
        const plan = job.remediationPlan;
        const publishedRound = { ...round, startHeadSha: evidence.startHead, publishedHeadSha: headSha };
        const publishedJob = { ...job, remediationPlan: { ...plan, currentRound: round.round,
          rounds: plan.rounds.map(entry => entry === round ? publishedRound : entry) } };
        let shared = remediationCloseout({ rootDir, job: publishedJob, headSha, workerPushedHeadSha: headSha,
          completedAt, ciGate, lifecycle, snapshot });
        let reReview = closeoutRereview(shared, reply?.reReview?.reason);
        // Retain the existing final-round reader's compatibility marker.
        if (job.finalRound === 'comment-only' && !reReview.requested) reReview.suppressed = 'comment-only-final-round';
        const { commentDelivery } = buildReconcileCommentDelivery({
          job, worker, action: 'completed', reply, reReview, scopeDisclosure, now: () => completedAt,
        });
        const completed = markFollowUpJobCompleted({ rootDir, jobPath, completedAt,
          resultingHeadSha: headSha,
          publishedRound,
          remediationWorker: { ...worker, state: 'completed', reconciledAt: completedAt },
          remediationReply, reReview, commentDelivery,
          completion: { ...job.completion,
            ...(recovered ? { ...publicationRecovery.completionFields, withheldPushHeadSha: null,
              workerPushProof: publicationRecovery.proof } : {}),
            source: 'worker-published-head-recovery', publishEvidence: evidence.source,
            workerPushedHeadSha: headSha, finalRemediationPush: shared.snapshot.observations.remediation.value.finalPush != null },
          ...(recovered ? { jobUpdates: { unpublishedWork: null, stoppedAt: null,
            publicationRecovery: { recoveredAt: completedAt, headSha, proof: publicationRecovery.proof,
              previousStop: job.remediationPlan.stop } } } : {}),
        });
        if (completed.alreadyTerminal && completed.job.reReview?.nextAction) return completed;
        if (!reReview.requested) {
          requestWatcherWakeImpl({ rootDir, reason: job.finalRound === 'comment-only'
            ? 'comment-only-final-round-completed' : REREVIEW_WAKE_REASONS.REMEDIATION_CLOSEOUT,
            repo: job.repo, prNumber: job.prNumber, requestedAt: completedAt });
        } else {
          const outcome = requestReviewRereviewImpl({ rootDir, repo: job.repo, prNumber: job.prNumber,
            explicitReviewRequest: remediationReviewRequest(job.jobId, round.round),
            requestedAt: completedAt, reason: reReview.reason, targetRevisionRef: headSha,
            ...(shared.tenureReviewRange ? { preserveBudgets: true } : {}) });
          if (!outcome?.triggered && outcome?.status !== 'already-pending') shared = refusedCloseout(shared, outcome);
          reReview = { ...buildRereviewResult({ requested: true, reason: reReview.reason,
            outcome: { ...outcome, requestedAt: completedAt } }), nextAction: shared.decision };
          if (outcome?.triggered || outcome?.status === 'already-pending') {
            const wake = requestRereviewWakeImpl({ rootDir, repo: job.repo, prNumber: job.prNumber,
              headSha, reason: REREVIEW_WAKE_REASONS.REMEDIATION_CLOSEOUT,
              source: 'follow-up-remediation', sourceRef: job.jobId,
              domainId: job.domainId || null, subjectExternalId: job.subjectExternalId || null,
              requestedAt: completedAt, requestWatcherWakeImpl });
            reReview.wake = { requested: wake?.requested === true, reason: wake?.wakeReason,
              requestedAt: completedAt, outcome: wake?.outcome, watcherWoken: wake?.watcherWake?.requested === true };
          }
        }
        completed.job.reReview = reReview;
        completed.job.commentDelivery = buildReconcileCommentDelivery({
          job: completed.job, worker, action: 'completed', reply, reReview, scopeDisclosure, now: () => completedAt,
        }).commentDelivery;
        const targetRound = completed.job.remediationPlan?.rounds?.find(entry => Number(entry.round) === Number(round.round));
        if (targetRound) targetRound.reReview = reReview;
        writeFollowUpJob(completed.jobPath, completed.job);
        // Expose retry debt only after the final re-review body is durable.
        addToDeliveryRetryIndex(rootDir, completed.jobPath);
        return completed;
      } finally {
        if (deliveryClaim.acquired) releaseDeliveryClaim(terminalPath);
      }
    });
  } catch (error) {
    if (['ENOENT', 'EWOULDBLOCK', 'EAGAIN'].includes(error.code)) return null;
    throw error;
  }
}

export function hasWorkerPublishArtifacts({ rootDir, job, includeWorkspace = true }) {
  const plan = job?.remediationPlan;
  const roundNumber = job?.status === 'pending' ? Number(plan?.currentRound || 0) + 1 : plan?.currentRound;
  const round = plan?.rounds?.find(entry => Number(entry.round) === Number(roundNumber));
  const worker = job?.remediationWorker || round?.worker || {};
  if (!round?.spawnedAt && !round?.publishedHeadSha && !worker.spawnedAt) return false;
  if (round?.publishedHeadSha) return true;
  const workspace = hqPublicationWorker(job) ? null : workerWorkspacePath(rootDir, job, worker, round);
  if (includeWorkspace && workspace && existsSync(join(workspace, '.git'))) return true;
  try {
    const replyPath = worker.replyPath || job?.remediationReply?.path
      || resolveRemediationReplyTarget(process.env, { requireExists: false })
        .resolvePath({ launchRequestId: resolveReplyStorageKey(job) }).replyPath;
    return isCurrentAttemptReply(resolve(rootDir, replyPath), round, worker);
  } catch { return false; }
}

export function buildRereviewResult({ requested, reason, outcome = null }) {
  return {
    requested,
    requestedAt: outcome?.requestedAt || null,
    reason: reason || null,
    triggered: Boolean(outcome?.triggered),
    status: outcome?.status || (requested ? 'blocked' : 'not-requested'),
    outcomeReason: outcome?.reason || null,
    reviewRow: outcome?.reviewRow
      ? {
          repo: outcome.reviewRow.repo,
          prNumber: outcome.reviewRow.pr_number,
          reviewer: outcome.reviewRow.reviewer,
          prState: outcome.reviewRow.pr_state,
          reviewStatus: outcome.reviewRow.review_status,
          reviewAttempts: outcome.reviewRow.review_attempts,
          lastAttemptedAt: outcome.reviewRow.last_attempted_at,
          postedAt: outcome.reviewRow.posted_at,
          failedAt: outcome.reviewRow.failed_at,
          revisionRef: outcome.reviewRow.revision_ref || null,
          reviewerHeadSha: outcome.reviewRow.reviewer_head_sha || null,
        }
      : null,
  };
}

export function completeLiveWorkerPublishedHead({ lifecycle, ...options }) {
  return lifecycle?.source === 'live' && lifecycle.prState === 'open'
    ? completeWorkerPublishedHead({ ...options, lifecycle, headSha: lifecycle.headSha }) : null;
}

export function completeKnownWorkerPublish({ proof, ...options }) {
  const completed = proof && completeWorkerPublishedHead({ ...options, headSha: proof.headSha });
  return completed ? { action: 'completed', ...completed } : null;
}
