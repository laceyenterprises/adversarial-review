import { resolveKbDispatchRoute } from './kb-repository.mjs';
import { markFollowUpJobStopped, writeFollowUpJob } from './follow-up-jobs.mjs';
import { requeueClaimedFollowUpJobBeforeSpawn } from './remediation-claimed-requeue.mjs';

// KBCLOSE-01: a KB repository accepts commits only from `iq` with a source agent.
// Returns `{ result }` when the claimed job holds or requeues, `{ kbSourceAgent,
// runtimeMode, routing }` for a KB round (hq dispatch, no code worker class), and
// `{}` for every other repository.
export async function resolveClaimedKbRemediation({ rootDir, claimed, env, execFileImpl, now, log,
  delayedPendingPaths }) {
  const route = await resolveKbDispatchRoute({ repo: claimed.job.repo, prNumber: claimed.job.prNumber,
    headSha: claimed.job.revisionRef || claimed.job.headSha, env, execFileImpl, logger: log });
  if (route.deferred) {
    const requeued = requeueClaimedFollowUpJobBeforeSpawn({ rootDir, jobPath: claimed.jobPath,
      requeuedAt: now() });
    requeued.job.remediationPlan.retryAfter = new Date(Date.parse(now()) + 30_000).toISOString();
    writeFollowUpJob(requeued.jobPath, requeued.job);
    delayedPendingPaths?.add?.(requeued.jobPath);
    return { result: { consumed: false, reason: 'kb-source-read-deferred', job: requeued.job,
      jobPath: requeued.jobPath } };
  }
  if (route.hold) {
    // The failure is an operator-needed stop; no round is spent and no worker starts.
    const stopped = markFollowUpJobStopped({ rootDir, jobPath: claimed.jobPath, stoppedAt: now(),
      stopCode: route.hold, stopReason: route.detail, sourceStatus: 'in_progress',
      commentDeliveryExemption: 'no-remediation-started',
      failure: { code: route.hold, needsOperator: true },
      remediationWorker: { state: 'never-spawned', reconciledAt: now() } });
    return { result: { consumed: false, reason: route.hold, job: stopped.job, jobPath: stopped.jobPath } };
  }
  return route.kbSourceAgent ? { kbSourceAgent: route.kbSourceAgent, runtimeMode: 'os',
    routing: { workerClass: route.workerClass, pooled: false } } : {};
}
