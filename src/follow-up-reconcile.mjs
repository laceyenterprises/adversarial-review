import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFollowUpJobsInDir } from './follow-up-jobs.mjs';
import {
  reconcileFollowUpJob as reconcileFollowUpJobImpl,
  reconcileInProgressFollowUpJobs as reconcileInProgressFollowUpJobsImpl,
} from './follow-up-remediation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function buildCompletionPreview(text, limit = 240) {
  const normalized = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return null;
  return normalized.length > limit ? `${normalized.slice(0, limit)}...` : normalized;
}

function mapReconcileResult(result) {
  if (
    result.action === 'completed'
    || result.action === 'failed'
    || result.action === 'stopped'
  ) {
    return {
      reconciled: true,
      outcome: result.action,
      reason: result.reason,
      job: result.job,
      jobPath: result.jobPath,
    };
  }

  const reasonMap = {
    active: result.reason || 'worker-still-running',
    requeued: result.reason || 'requeued',
    skipped: 'worker-not-spawned',
  };

  return {
    reconciled: false,
    reason: reasonMap[result.action] || result.reason,
    job: result.job,
    jobPath: result.jobPath,
  };
}

async function reconcileFollowUpJob({
  rootDir = ROOT,
  jobPath,
  now = () => new Date().toISOString(),
  isProcessAliveImpl,
  postCommentImpl,
  requestReviewRereviewImpl,
  requestWatcherWakeImpl,
  requestRereviewWakeImpl,
  resolvePRLifecycleImpl,
  auditWorkspaceForContaminationImpl,
  inspectRemediationCiRegressionImpl,
  deliverAlertImpl,
  execFileImpl,
}) {
  const entry = listFollowUpJobsInDir(rootDir, 'inProgress').find((item) => item.jobPath === jobPath);
  if (!entry?.job) {
    throw new Error(`In-progress follow-up job not found: ${jobPath}`);
  }

  const result = await reconcileFollowUpJobImpl({
    rootDir,
    job: entry.job,
    jobPath,
    now,
    isWorkerRunning: isProcessAliveImpl,
    postCommentImpl,
    requestReviewRereviewImpl,
    requestWatcherWakeImpl,
    requestRereviewWakeImpl,
    resolvePRLifecycleImpl,
    auditWorkspaceForContaminationImpl,
    inspectRemediationCiRegressionImpl,
    deliverAlertImpl,
    execFileImpl,
  });

  return mapReconcileResult(result);
}

async function reconcileInProgressFollowUpJobs({
  rootDir = ROOT,
  now = () => new Date().toISOString(),
  isProcessAliveImpl,
  postCommentImpl,
  requestReviewRereviewImpl,
  requestWatcherWakeImpl,
  requestRereviewWakeImpl,
  resolvePRLifecycleImpl,
  inspectRemediationCiRegressionImpl,
  deliverAlertImpl,
  execFileImpl,
} = {}) {
  const result = await reconcileInProgressFollowUpJobsImpl({
    rootDir,
    now,
    isWorkerRunning: isProcessAliveImpl,
    postCommentImpl,
    requestReviewRereviewImpl,
    requestWatcherWakeImpl,
    requestRereviewWakeImpl,
    resolvePRLifecycleImpl,
    inspectRemediationCiRegressionImpl,
    deliverAlertImpl,
    execFileImpl,
  });

  return result.results.map(mapReconcileResult);
}

async function main() {
  try {
    if (process.argv.includes('--recover-comment-only')) {
      const value = (flag) => process.argv[process.argv.indexOf(flag) + 1];
      const jobId = value('--recover-comment-only');
      const workspaceDir = process.argv.includes('--workspace') ? value('--workspace') : null;
      if (!jobId || jobId.startsWith('--') || !workspaceDir || workspaceDir.startsWith('--')) {
        throw new Error('Recovery requires --recover-comment-only <job-id> --workspace <historical-worker-workspace> [--apply]');
      }
      const { recoverTerminalCommentOnlyRound } = await import('./comment-only-final-round-recovery.mjs');
      console.log(JSON.stringify(await recoverTerminalCommentOnlyRound({ rootDir: ROOT, jobId, workspaceDir,
        apply: process.argv.includes('--apply') }), null, 2));
      return;
    }
    const results = await reconcileInProgressFollowUpJobs();
    if (results.length === 0) {
      console.log('[follow-up-reconcile] No in-progress follow-up jobs found.');
      return;
    }

    for (const result of results) {
      if (!result.reconciled) {
        console.log(`[follow-up-reconcile] ${result.job.jobId}: ${result.reason}`);
        continue;
      }

      const reason = result.reason ? ` (${result.reason})` : '';
      console.log(`[follow-up-reconcile] ${result.job.jobId}: ${result.outcome}${reason} -> ${result.jobPath}`);
    }
  } catch (err) {
    console.error('[follow-up-reconcile] Failed to reconcile follow-up jobs:', err.message);
    process.exit(1);
  }
}

export {
  buildCompletionPreview,
  reconcileFollowUpJob,
  reconcileInProgressFollowUpJobs,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
