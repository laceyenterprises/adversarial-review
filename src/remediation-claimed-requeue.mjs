import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getFollowUpJobDir, markFollowUpJobStopped, removeClaimWithTerminalReceipt, requeueInProgressFollowUpJobForRetry, writeFollowUpJob } from './follow-up-jobs.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { withFollowUpJobLock } from './follow-up-job-write.mjs';
import { DEFAULT_REMEDIATOR_ENV } from './remediation-dispatch-mode.mjs';
import { MAX_QUOTA_HOLD_WINDOW_MS } from './remediation-quota-evidence.mjs';
import { remediationSubjectRefusal } from './remediation-worker-class-fallback.mjs';

// Refuse invalid subjects before spawn and revalidate after actor assignment,
// retaining the caller's optional config path and loader.
export function stopClaimedJobForRefusedSubject({
  rootDir, claimed, routing, env, topPath, loaderImpl, now = () => new Date().toISOString(), log = console,
}) {
  if (!routing?.workerClass || !claimed?.job) return null;
  const reason = remediationSubjectRefusal(claimed.job, routing.workerClass, { env, topPath, loaderImpl });
  if (!reason) return null;
  const stoppedAt = now();
  const stopReason = `Job ${claimed.job.jobId} (${claimed.job.repo}#${claimed.job.prNumber}): `
    + `${routing.workerClass} subject refused (${reason}). Owner: adversarial-review operator. `
    + 'Next action: correct the lane flags or select a different remediator family, then explicitly retrigger remediation.';
  const stopped = markFollowUpJobStopped({
    rootDir, jobPath: claimed.jobPath, stoppedAt, sourceStatus: 'in_progress',
    stopCode: 'subject-refused', stopReason,
    commentDeliveryExemption: 'no-remediation-started',
    remediationWorker: { state: 'never-spawned', reconciledAt: stoppedAt },
  });
  log.error?.(`[follow-up-remediation] ${stopReason}`);
  return { consumed: false, reason: 'subject-refused', job: stopped.job, jobPath: stopped.jobPath };
}

// REMCONFLICT-01: transient capability probes retry before worker spawn on the
// shared bounded budget, preserving an explicit operator retrigger's authority.
export function requeueClaimedJobForConflictedBaseProbe({
  rootDir, job, jobPath, error, maxRetries, now, log = console,
}) {
  if (!error.isConflictedBaseProbeTransientError
    || Number(job?.remediationPlan?.transientRetries || 0) >= maxRetries) return null;
  const requeued = requeueInProgressFollowUpJobForRetry({
    rootDir,
    jobPath,
    requeuedAt: now(),
    retryReason: error.message,
    retryMetadata: { code: 'hq-conflicted-base-probe-transient', recoverable: true },
    allowDirectWorkerRetry: true,
  });
  const override = job?.remediationPlan?.nextAction;
  if (override?.operatorOverride === true) {
    requeued.job.remediationPlan.nextAction = { ...override, ...requeued.job.remediationPlan.nextAction, operatorOverride: true };
    writeFollowUpJob(requeued.jobPath, requeued.job);
  }
  log.warn?.(`[follow-up-remediation] transient conflicted-base probe for ${job.repo}#${job.prNumber}; requeued: ${error.message}`);
  return { consumed: false, reason: 'hq-conflicted-base-probe-transient', ...requeued };
}

// A claimed job that never reached the worker runtime must be budget neutral.
// This covers both config errors and a shutdown during workspace preparation.
export function requeueClaimedFollowUpJobBeforeSpawn({
  rootDir, jobPath, requeuedAt = new Date().toISOString(), error = null, ownerAuthHold = null,
}) {
  const pendingPath = join(getFollowUpJobDir(rootDir, 'pending'), basename(jobPath));
  return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
    const currentJob = JSON.parse(readFileSync(jobPath, 'utf8'));
    const pendingJob = buildPreSpawnRequeue({ currentJob, requeuedAt, error, ownerAuthHold });
    writeFollowUpJob(jobPath, pendingJob);
    renameSync(jobPath, pendingPath);
    return { job: pendingJob, jobPath: pendingPath };
  });
}

const RETRYABLE_RENAME_CODES = new Set(['EAGAIN', 'EBUSY', 'EINTR', 'EIO', 'ETIMEDOUT']);
const RENAME_RETRY_DELAYS_MS = [10, 25];
const renameRetryWait = new Int32Array(new SharedArrayBuffer(4));

function claimFileIdentity(jobPath) {
  const stat = statSync(jobPath, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}_${stat.ino}_${stat.ctimeNs}` : null;
}

function deferredFallbackHoldDir(rootDir) {
  return join(rootDir, 'data', 'follow-up-jobs', 'fallback-holds');
}

function tryFallbackHold({ rootDir, jobPath, expectedClaim, pendingJob }) {
  const pendingPath = join(getFollowUpJobDir(rootDir, 'pending'), basename(jobPath));
  for (const delayMs of [10, 25, null]) {
    let acquired = false;
    try {
      return withFollowUpJobLock(join(rootDir, 'data', 'follow-up-jobs'), () => {
        acquired = true;
        if (claimFileIdentity(jobPath) !== expectedClaim
          || removeClaimWithTerminalReceipt(rootDir, jobPath, pendingJob)) return null;
        const prepareError = retryFallbackFileOperation(() => writeFollowUpJob(jobPath, pendingJob));
        if (prepareError) return { prepareError };
        const moveError = movePreparedFallbackHold(jobPath, pendingPath);
        return { job: pendingJob, jobPath: moveError ? jobPath : pendingPath, moveError };
      });
    } catch (error) {
      if (acquired || !['EAGAIN', 'EWOULDBLOCK'].includes(error.code)) throw error;
      if (delayMs !== null) Atomics.wait(renameRetryWait, 0, 0, delayMs);
    }
  }
  return undefined;
}

export function retryDeferredFallbackHolds(rootDir, log) {
  const waiting = new Set();
  let restored = 0;
  const dir = deferredFallbackHoldDir(rootDir);
  let entries;
  try {
    entries = readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return { waiting, restored };
    throw error;
  }
  for (const entry of entries) {
    const match = /^(\d+_\d+_\d+)-(.+\.json)$/u.exec(entry);
    if (!match) continue;
    const [, expectedClaim, filename] = match;
    const jobPath = join(getFollowUpJobDir(rootDir, 'inProgress'), filename);
    const intentPath = join(dir, entry);
    try {
      if (claimFileIdentity(jobPath) === expectedClaim) {
        const pendingJob = JSON.parse(readFileSync(intentPath, 'utf8'));
        const result = tryFallbackHold({ rootDir, jobPath, expectedClaim, pendingJob });
        if (result === undefined || result?.prepareError) {
          waiting.add(jobPath);
          continue;
        }
        if (result && !result.moveError) restored += 1;
      }
      rmSync(intentPath, { force: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      log.warn?.(`[follow-up-remediation] Deferred fallback hold at ${jobPath}: ${error.message}`);
      waiting.add(jobPath);
    }
  }
  return { waiting, restored };
}

function retryFallbackFileOperation(operation) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      operation();
      return null;
    } catch (error) {
      const delayMs = RENAME_RETRY_DELAYS_MS[attempt];
      if (delayMs === undefined || !RETRYABLE_RENAME_CODES.has(error.code)) return error;
      Atomics.wait(renameRetryWait, 0, 0, delayMs);
    }
  }
}

function movePreparedFallbackHold(jobPath, pendingPath) {
  return retryFallbackFileOperation(() => {
    if (existsSync(pendingPath)) throw new Error('pending destination already exists');
    renameSync(jobPath, pendingPath);
  });
}

function buildPreSpawnRequeue({ currentJob, requeuedAt, error, ownerAuthHold }) {
  const currentPlan = currentJob.remediationPlan || {};
  const currentRound = Number(currentPlan.currentRound || 0);
  const rounds = Array.isArray(currentPlan.rounds) ? [...currentPlan.rounds] : [];
  const lastRound = rounds.at(-1);
  let nextCurrentRound = currentRound;
  if (lastRound && Number(lastRound.round) === currentRound && lastRound.state === 'claimed') {
    if (!lastRound.spawnedAt && !lastRound.publishedHeadSha) rounds.pop();
    nextCurrentRound = Math.max(0, currentRound - 1);
  }
  return {
    ...currentJob,
    status: 'pending',
    pendingAt: requeuedAt,
    claimedAt: null,
    claimedBy: null,
    remediationWorker: null,
    failure: null,
    ...(error ? { lastConfigValidationFailure: {
      code: 'config-validation-failure',
      key: error.configKey || DEFAULT_REMEDIATOR_ENV,
      message: error.message,
      recoverable: true,
      recordedAt: requeuedAt,
    } } : {}),
    ...(ownerAuthHold && { ownerAuthHold }),
    remediationPlan: { ...currentPlan, currentRound: nextCurrentRound, rounds, nextAction: null,
      ...(ownerAuthHold && { retryAfter: new Date(Date.parse(requeuedAt) + 5 * 60_000).toISOString() }) },
  };
}

// REMFALLBACK-01 item 3: the claim resolved the routed remediator as capped and
// no declared fallback class can take the job (or its reset is due inside one
// hold window). Respawning it is a guaranteed failure, so the claim goes back to
// pending budget-neutral, like any pre-spawn requeue, and holds until the cap
// can have cleared. Direct quota holds can release early on a good probe newer
// than the hold. Timed fallback retries wait until the next routing decision.
export function holdClaimedJobForCappedRemediator({
  rootDir, jobPath, heldAt, routing, delayedPendingPaths = null, log = console,
}) {
  const passedOver = (routing.skipped || [])
    .map(({ workerClass, reason }) => `${workerClass} ${reason}`)
    .join(', ') || 'none declared';
  const resets = routing.resetAt ? `, resets ${routing.resetAt}` : '';
  const holdReason = routing.capSource || routing.reason || routing.status || routing.primaryState || 'unavailable';
  const holdState = routing.pooled ? 'pool unavailable' : routing.capSource ? 'capped' : 'held';
  const cause = routing.reason === 'primary-resets-within-hold-window'
    ? `${routing.workerClass} resets inside the hold window${resets}`
    : `${routing.workerClass} ${holdState} (${holdReason}${resets}); fallback: ${passedOver}`;
  const retryReason = `Remediator ${cause}. Holding without respawning until ${routing.holdUntil}; the next claim re-resolves the class.`;
  // Persist the complete hold before making it visible to pending claimers or
  // cancellers. A later write could recreate a pending job that was removed.
  const expectedClaim = claimFileIdentity(jobPath);
  if (!expectedClaim) return { consumed: false, reason: 'fallback-claim-settled' };
  let claimedJob;
  try {
    claimedJob = JSON.parse(readFileSync(jobPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { consumed: false, reason: 'fallback-claim-settled' };
  }
  const pendingJob = buildPreSpawnRequeue({ currentJob: claimedJob, requeuedAt: heldAt });
  pendingJob.preparedFallbackRequeue = true;
  const plan = pendingJob.remediationPlan;
  const heldRound = Number(plan.currentRound || 0) + 1;
  pendingJob.remediationPlan = {
    ...plan,
    retryAfter: routing.holdUntil,
    nextAction: {
      type: 'consume-pending-round',
      round: heldRound,
      operatorVisibility: 'explicit',
      requestedAt: heldAt,
      requestedBy: 'system',
      reason: retryReason,
      ...(claimedJob.remediationPlan?.nextAction?.operatorOverride === true && { operatorOverride: true }),
    },
    retryHistory: [
      ...(plan.retryHistory || []),
      {
        round: heldRound,
        transientRetry: Number(plan.transientRetries || 0),
        requeuedAt: heldAt,
        retryAfter: routing.holdUntil,
        retryReason,
        retryMetadata: {
          code: routing.timedRetry ? 'remediator-fallback-deferred' : 'quota-exhausted',
          harness: routing.workerClass,
          workerClass: routing.workerClass,
          model: routing.model || null,
          resetAt: routing.resetAt || null,
          ...(!routing.timedRetry && { providerResetAt: routing.resetAt || null }),
          source: 'remediator-fallback-resolution',
          capSource: holdReason,
          fallbackReason: routing.reason || routing.status || holdReason,
          skipped: routing.skipped || [],
          ...(routing.modeRefusals?.length ? { modeRefusals: routing.modeRefusals } : {}),
          noRespawn: true,
          maxUnvalidatedHoldMs: MAX_QUOTA_HOLD_WINDOW_MS,
        },
        worker: null,
      },
    ],
  };
  const result = tryFallbackHold({ rootDir, jobPath, expectedClaim, pendingJob });
  if (result === undefined || result?.prepareError) {
    // Keep a separate intent fenced to this file instance for the next sweep.
    const intentPath = join(deferredFallbackHoldDir(rootDir), `${expectedClaim}-${basename(jobPath)}`);
    writeFileAtomic(intentPath, `${JSON.stringify(pendingJob, null, 2)}\n`);
    const reason = result?.prepareError ? 'fallback-hold-prepare-deferred' : 'fallback-hold-queue-busy';
    log.warn?.(`[follow-up-remediation] ${reason} at ${jobPath}; sweep will retry`);
    return { consumed: false, reason, jobPath };
  }
  if (result === null) return { consumed: false, reason: 'fallback-claim-settled' };
  const { moveError, ...requeued } = result;
  // Not claimable again in this drain, whatever the revalidator's cache says.
  delayedPendingPaths?.add?.(join(getFollowUpJobDir(rootDir, 'pending'), basename(jobPath)));
  if (moveError) {
    log.warn?.(`[follow-up-remediation] Prepared fallback hold remains at ${jobPath}; sweep will retry: ${moveError.message}`);
  }
  // Deliberately not the `quota-exhausted (<harness>) ... [provider-reported]`
  // shape: no provider was contacted, so the fleet hold counter must not count it.
  log?.log?.(
    `[follow-up-remediation] Held ${requeued.job.repo}#${requeued.job.prNumber} -> remediator-capped-hold ` +
      `(${cause}) until ${routing.holdUntil}; not respawning the held remediator`
  );
  return { consumed: false, reason: 'remediator-capped-hold', ...requeued };
}
