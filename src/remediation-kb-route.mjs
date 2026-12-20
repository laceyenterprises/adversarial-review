import { join } from 'node:path';
import { resolveKbDispatchRoute } from './kb-repository.mjs';
import { prepareRemediationBuilder } from './remediation-builder-authorship.mjs';
import { markFollowUpJobStopped, writeFollowUpJob } from './follow-up-jobs.mjs';
import { withFollowUpJobLock } from './follow-up-job-write.mjs';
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
    const requeuedAt = now();
    const requeued = withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
      const pending = requeueClaimedFollowUpJobBeforeSpawn({ rootDir, jobPath: claimed.jobPath, requeuedAt });
      pending.job.remediationPlan.retryAfter = new Date(Date.parse(requeuedAt) + 30_000).toISOString();
      writeFollowUpJob(pending.jobPath, pending.job);
      return pending;
    });
    delayedPendingPaths?.add?.(requeued.jobPath);
    return { result: { consumed: false, reason: 'kb-source-read-deferred', job: requeued.job,
      jobPath: requeued.jobPath } };
  }
  if (route.hold) {
    // Settle the unspawned claim without spending a round. An explicit retrigger rechecks policy.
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

export async function prepareClaimedRemediationAttribution({ rootDir, claimed, env, execFileImpl,
  now, log, delayedPendingPaths, readEvidenceImpl }) {
  const kb = await resolveClaimedKbRemediation({ rootDir, claimed, env, execFileImpl, now, log,
    delayedPendingPaths });
  if (kb.result) return kb;
  if (kb.kbSourceAgent) return { ...kb, job: claimed.job };
  const authorship = await prepareRemediationBuilder({ rootDir, job: claimed.job,
    jobPath: claimed.jobPath, execFileImpl, now, log, delayedPendingPaths, readEvidenceImpl });
  return authorship.ok ? { job: authorship.job, kbSourceAgent: null } : { result: authorship.result };
}
