import { readDispatchStatus } from './producer-contracts/launch-status.mjs';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { markFollowUpJobFailed, markFollowUpJobStopped, readFollowUpJob, readRemediationReplyArtifact } from './follow-up-jobs.mjs';
import { withFollowUpJobLock } from './follow-up-job-write.mjs';
import { CREDENTIAL_REFRESH_UNAVAILABLE } from './remediation-credential-broker.mjs';
import { OWNER_AUTH_HOLD } from './remediation-owner-auth.mjs';
import { publicationBlocker, PUBLICATION_AUTH_REJECTED, PUBLICATION_STALE_LEASE } from './remediation-publication.mjs';
import { REMEDIATION_PROTECTED_PATHS, REMEDIATION_SCOPE_UNPROVEN } from './remediation-scope.mjs';
import { resolvePublicationWorkspace } from './remediation-publication-workspace.mjs';
import { preserveUnpushedCommit } from './github-auth-recovery.mjs';
import { normalizePublicationPushDiagnostic, publicationPushDiagnosticText } from './remediation-publication-diagnostics.mjs';
import { FACTORY_CUSTODY_HOLD } from './factory-custody.mjs';
import { requeueRemediationCustodyHold } from './remediation-worker-resume.mjs';

const SHA = /^[a-f0-9]{40}$/iu;
const normalizeSha = value => typeof value === 'string' ? value.toLowerCase() : value;
const normalizeFailure = failure => failure && ({ ...failure,
  localCommit: normalizeSha(failure.localCommit), previousHead: normalizeSha(failure.previousHead),
  expectedRemoteSha: normalizeSha(failure.expectedRemoteSha) });
const ownedByCurrentUid = path => typeof process.getuid !== 'function' || statSync(path).uid === process.getuid();

const HANDOFF_CODES = new Set([PUBLICATION_AUTH_REJECTED, OWNER_AUTH_HOLD,
  PUBLICATION_STALE_LEASE, CREDENTIAL_REFRESH_UNAVAILABLE]);

export function matchesPublicationFailureAttempt(failure, job, worker, now) {
  failure = normalizeFailure(failure);
  job = { ...job, revisionRef: normalizeSha(job.revisionRef) };
  return failure?.jobId === job.jobId
    && failure.repo === job.repo && failure.prNumber === job.prNumber
    && SHA.test(failure.previousHead || '') && failure.previousHead === job.revisionRef
    && SHA.test(failure.expectedRemoteSha || '')
    && (failure.localCommit === null || SHA.test(failure.localCommit || ''))
    && Date.parse(failure.refusedAt) >= Date.parse(worker.spawnedAt)
    && Date.parse(failure.refusedAt) <= Date.parse(now);
}

export function isPublicationHandoffCode(code) {
  return HANDOFF_CODES.has(code);
}

async function inspectRetainedSource({ job, workspaceDir, commitSha, execFileImpl, log }) {
  if (!commitSha) return null;
  try {
    const selected = await resolvePublicationWorkspace({ job, workspaceDir, execFileImpl, log, canInspect: ownedByCurrentUid });
    if (!selected || !ownedByCurrentUid(selected)) return null;
    const git = async args => (await execFileImpl('git', ['--no-replace-objects', '-C', selected, ...args],
      { encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 })).stdout.trim();
    if (realpathSync(await git(['rev-parse', '--show-toplevel'])) !== realpathSync(selected)) return null;
    return await git(['rev-parse', '--verify', 'HEAD^{commit}']) === commitSha ? selected : null;
  } catch { return null; }
}

export async function settlePublicationCustodyHold({
  rootDir, job, jobPath, worker, hqRoot, failure, workspaceDir, requeuedAt, execFileImpl, log,
}) {
  const { localCommit, expectedRemoteSha } = failure;
  const unpublished = Boolean(localCommit && normalizeSha(localCommit) !== normalizeSha(expectedRemoteSha)
    && normalizeSha(localCommit) !== normalizeSha(job.revisionRef));
  const selected = unpublished
    ? await inspectRetainedSource({ job, workspaceDir, commitSha: localCommit, execFileImpl, log }) : null;
  let rescue;
  if (selected && worker.dispatchMode === 'hq') {
    try {
      rescue = await preserveUnpushedCommit({ hqRoot, workspaceDir: selected, repo: job.repo, prNumber: job.prNumber,
        jobId: job.jobId, commitSha: localCommit, observedAt: requeuedAt, expectedRemoteSha, checkoutTipOnly: true, execFileImpl });
    } catch { log.warn?.(`[follow-up-remediation] Could not bundle held publication for ${job.jobId}; keeping checkout evidence.`); }
  }
  const resumeWorkspace = Boolean(selected) && worker.dispatchMode !== 'hq';
  try {
    return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
      const current = readFollowUpJob(jobPath);
      if (current.status !== 'in_progress'
        || !matchesPublicationFailureAttempt(failure, current, current.remediationWorker || {}, requeuedAt)
        || current.remediationPlan?.currentRound !== job.remediationPlan?.currentRound
        || ['dispatchId', 'launchRequestId', 'processId', 'spawnedAt', 'replyPath', 'workspaceDir']
          .some(key => current.remediationWorker?.[key] !== worker[key])) {
        return { action: 'skipped', reason: 'publication-handoff-custody-changed', job: current, jobPath };
      }
      return requeueRemediationCustodyHold({ rootDir, jobPath, requeuedAt,
        evidence: { localCommit, expectedRemoteSha, workspaceDir: selected,
          resumeWorkspace, factoryCustody: failure.factoryCustody,
          ...(unpublished && !resumeWorkspace && !rescue?.preserved && { commitRetentionUnproven: true }),
          ...(rescue?.preserved && { rescue }) } });
    });
  } catch (error) {
    if (!['ENOENT', 'EWOULDBLOCK', 'EAGAIN'].includes(error.code)) throw error;
    return { action: 'skipped', reason: 'publication-handoff-custody-changed', job, jobPath };
  }
}

// The sidecar documents a refusal. Recovery stays with the original owner and
// guarded publisher. This path does not acquire credentials or change a branch.
export async function settlePublicationHandoff({
  rootDir, job, jobPath, worker, hqRoot, failure, lifecycle, lifecycleStop, workspaceDir, replyPath,
  reply, stoppedAt, execFileImpl, log,
}) {
  failure = normalizeFailure(failure);
  lifecycle = lifecycle && { ...lifecycle, headSha: normalizeSha(lifecycle.headSha) };
  reply = reply && { ...reply, operationalBlockers: reply.operationalBlockers?.map(entry => ({
    ...entry, commitSha: normalizeSha(entry.commitSha), expectedRemoteSha: normalizeSha(entry.expectedRemoteSha),
  })) };
  const { code, localCommit, previousHead, expectedRemoteSha, refusedAt } = failure;
  const unpublishedCommit = localCommit !== expectedRemoteSha && localCommit !== previousHead ? localCommit : null;
  const selected = await inspectRetainedSource({ job, workspaceDir, commitSha: unpublishedCommit, execFileImpl, log });
  let rescue = null;
  if (selected) {
    try {
      if (ownedByCurrentUid(selected)) {
        rescue = await preserveUnpushedCommit({ hqRoot, workspaceDir: selected, repo: job.repo, prNumber: job.prNumber,
          jobId: job.jobId, commitSha: localCommit, observedAt: stoppedAt, checkoutTipOnly: true,
          expectedRemoteSha, execFileImpl });
      }
    } catch { log.warn?.(`[follow-up-remediation] Could not bundle retained publication for ${job.jobId}; keeping checkout evidence.`); }
  }
  const liveHeadSha = lifecycle?.source === 'live' && SHA.test(lifecycle.headSha || '') ? lifecycle.headSha : null;
  const reason = code === PUBLICATION_STALE_LEASE || (liveHeadSha && liveHeadSha !== expectedRemoteSha)
    ? 'stale-head' : !selected ? 'local-source-unverified'
      : code === CREDENTIAL_REFRESH_UNAVAILABLE ? 'credential-broker-deferred' : 'owner-recovery-required';
  const driftStop = lifecycleStop?.stopCode === 'stale-drift' ? lifecycleStop : null;
  const stopCode = driftStop?.stopCode ?? (reason === 'stale-head' ? PUBLICATION_STALE_LEASE : OWNER_AUTH_HOLD);
  const blocker = publicationBlocker(failure);
  const diagnostic = normalizePublicationPushDiagnostic(failure);
  const stopReason = [driftStop?.stopReason ?? `${blocker.finding} Publication recovery is held (${reason}).`,
    publicationPushDiagnosticText(diagnostic)].filter(Boolean).join(' ');
  const validRefusalReply = reply?.reReview?.requested === false && ['blocked', 'partial'].includes(reply.outcome)
    && reply.operationalBlockers?.some(entry => entry.code === code && entry.commitSha === blocker.commitSha
      && entry.expectedRemoteSha === expectedRemoteSha);
  const publicationFailure = { code, localCommit, previousHead, expectedRemoteSha, refusedAt, reason, liveHeadSha, ...diagnostic,
    ...(code === OWNER_AUTH_HOLD && { owner: failure.owner, capability: failure.capability, routeReason: failure.reason }) };
  try {
    return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
      const current = readFollowUpJob(jobPath);
      if (current.status !== 'in_progress' || current.jobId !== job.jobId || current.revisionRef !== previousHead
        || current.workspaceDir !== job.workspaceDir
        || current.remediationPlan?.currentRound !== job.remediationPlan?.currentRound
        || ['state', 'dispatchMode', 'dispatchId', 'launchRequestId', 'processId', 'spawnedAt', 'replyPath', 'workspaceDir']
          .some(key => current.remediationWorker?.[key] !== worker[key])) {
        return { action: 'skipped', reason: 'publication-handoff-custody-changed', job: current, jobPath };
      }
      const stopped = markFollowUpJobStopped({
        rootDir, jobPath, stoppedAt, sourceStatus: 'in_progress', stopCode, stopReason,
        commentDeliveryExemption: 'interrupted-without-reconciled-reply',
        remediationWorker: { ...current.remediationWorker, state: driftStop?.workerState ?? 'completed', reconciledAt: stoppedAt },
        remediationReply: { path: replyPath, reconciledAt: stoppedAt,
          ...(validRefusalReply ? { state: 'worker-wrote-reply', payload: reply }
            : { state: 'publication-refusal-reply-unverified' }) },
        jobUpdates: {
          publicationFailure,
          ...(code === OWNER_AUTH_HOLD && { ownerAuthHold: { code, owner: failure.owner,
            capability: failure.capability, reason: failure.reason, recordedAt: stoppedAt } }),
          ...(validRefusalReply && { parsedReply: reply }),
          ...(unpublishedCommit && { unpublishedWork: { jobId: job.jobId,
            commitSha: unpublishedCommit, expectedRemoteSha, workspaceDir: selected, reported: true,
            liveHeadSha, publicationReason: reason, ...(rescue?.preserved && { rescue }) } }),
        },
      });
      return { action: 'stopped', reason: stopCode, job: stopped.job, jobPath: stopped.jobPath };
    });
  } catch (error) {
    if (!['ENOENT', 'EWOULDBLOCK', 'EAGAIN'].includes(error.code)) throw error;
    return { action: 'skipped', reason: 'publication-handoff-custody-changed', job, jobPath };
  }
}

// Settle deterministic publisher refusals before ordinary reply handling.
export async function observePublicationRefusal({
  rootDir, job, jobPath, worker, liveness, isHqWorker, now, log,
  resolvePaths, buildCommentDelivery, postOutcomeComment, postCommentImpl,
}) {
  let publicationFailure = null;
  let publicationReply = null;
  let publicationWorkspace = null;
  let publicationReplyPath = null;
  const handoffAt = now();
  let currentPublicationFailure = false;
  if (liveness.state !== 'active') {
    let checkedPaths;
    try {
      checkedPaths = resolvePaths();
      publicationWorkspace = checkedPaths.workspaceDir;
      publicationReplyPath = checkedPaths.replyPath;
    } catch { /* Invalid paths cannot supply either artifact. */ }
    if (checkedPaths) {
      try {
        publicationFailure = normalizeFailure(JSON.parse(readFileSync(`${checkedPaths.replyPath}.publication-failure.json`, 'utf8')));
      } catch { /* A missing or malformed sidecar does not hide a valid reply. */ }
      try {
        publicationReply = readRemediationReplyArtifact(checkedPaths.replyPath, { expectedJob: job });
      } catch { /* A missing or invalid reply does not hide a valid sidecar. */ }
    }
    currentPublicationFailure = matchesPublicationFailureAttempt(publicationFailure, job, worker, handoffAt);
    const preservesDiff = publicationFailure?.code === 'remediation-empties-pr-diff';
    // New publishers write a protected-path failure only after an empty
    // reduction. Older sidecars have no reduction marker.
    const protectsPaths = publicationFailure?.code === REMEDIATION_PROTECTED_PATHS
      && (publicationFailure.reducedCandidateEmpty ?? true);
    const legacyScopeRetry = publicationFailure?.code === REMEDIATION_SCOPE_UNPROVEN;
    if (currentPublicationFailure && (legacyScopeRetry || publicationFailure.code === 'remediation-scope-exceeded')) {
      log?.warn?.(JSON.stringify({ event: 'retired-publication-refusal', jobId: job.jobId,
        code: publicationFailure.code, head: job.revisionRef }));
    }
    const protectsCustody = currentPublicationFailure && (isPublicationHandoffCode(publicationFailure.code)
      || publicationFailure.code === FACTORY_CUSTODY_HOLD || preservesDiff || protectsPaths || legacyScopeRetry);
    if (protectsCustody && liveness.state === 'exited' && isHqWorker
      && liveness.reason !== 'hq-dispatch-not-found'
      && !readDispatchStatus(liveness.dispatchStatus).terminal) {
      return { result: { action: 'active', reason: 'publication-handoff-worker-exit-unproven', job, jobPath } };
    }
    const legacyPreservation = preservesDiff && !publicationFailure.jobId && publicationFailure.previousHead === job.revisionRef;
    if (legacyPreservation || (currentPublicationFailure && (preservesDiff || protectsPaths))) {
      const protectedPaths = Array.isArray(publicationFailure.protectedPaths)
        ? publicationFailure.protectedPaths.filter(path => typeof path === 'string') : [];
      const failure = protectsPaths ? { code: REMEDIATION_PROTECTED_PATHS, protectedPaths, followUps: protectedPaths,
        message: 'Remediation publication refused: a protected path was outside the original PR diff. The previous remote head is retained.' }
        : { code: 'remediation-empties-pr-diff',
        message: 'Remediation publication refused: the result empties the PR diff or restores every originally changed file to base. The previous remote head is retained.' };
      const { commentDelivery } = buildCommentDelivery({ job, worker, action: 'failed', failure, now });
      const failed = markFollowUpJobFailed({ rootDir, jobPath, failedAt: now(), failureCode: failure.code,
        error: new Error(failure.message), failure, remediationWorker: { ...worker, state: 'failed', reconciledAt: now() }, commentDelivery });
      await postOutcomeComment({ rootDir, jobPath: failed.jobPath, job: failed.job, worker,
        action: 'failed', failure, postCommentImpl, alreadyTerminal: failed.alreadyTerminal, now, log });
      return { result: { action: 'failed', reason: failure.code, job: failed.job, jobPath: failed.jobPath } };
    }
  }
  return { publicationFailure, publicationReply, publicationWorkspace, publicationReplyPath, handoffAt, currentPublicationFailure };
}
