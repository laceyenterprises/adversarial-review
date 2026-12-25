import { parseHqDispatchStatusOutput } from './hq-dispatch-status-output.mjs';
import { parseHqJsonObject, parseHqDispatchStatus } from './producer-contracts/dispatch-receipt.mjs';
import { readDispatchStatus } from './producer-contracts/launch-status.mjs';
// Remediation HQ dispatch status/cancel helpers.
//
// Extracted from follow-up-remediation.mjs (ARC-19 wave4). This is a
// self-contained leaf holding the HQ-dispatch transport helpers the
// remediation orchestration depends on:
//   - JSON/status parsers for `hq dispatch status` output;
//   - worker-terminal-event normalization and dispatch-status projection
//     (from the health.worker.terminal.<lrq> app-contract topic);
//   - dispatch-failure classification (transient vs terminal);
//   - HQ worker-workspace resolution (persisted dir or live status probe);
//   - the retryable `hq dispatch cancel` wrapper.
//
// It imports node: builtins, shared producer-contract readers and
// ./remediation-reply-paths.mjs, and MUST
// NOT import ./follow-up-remediation.mjs (that would create a cycle — the
// monolith imports this module, not the other way around). `execFileAsync` is
// a behavior-preserving private copy of the trivial promisify primitive that
// also exists in the monolith, per the established remediation-git-pr-io.mjs /
// fast-merge-processing.mjs precedent.

import { readHostIdentitySync } from './dispatch-files-client.mjs';
import { createHash } from 'node:crypto';
import { userInfo } from 'node:os';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { resolveHqRoot, resolveRealPath } from './remediation-reply-paths.mjs';

const execFileAsync = promisify(execFile);

// A local remediation checkout (even one with a copied manifest) cannot stand
// in for the provisioned worker that owns this dispatch.
export function assertRemediationWorkspaceCustody(workspaceDir, worker, env = process.env) {
  if (!worker?.requiresProducedAttestation) return workspaceDir;
  try {
    const workspace = realpathSync(workspaceDir);
    const slot = dirname(workspace);
    const manifest = JSON.parse(readFileSync(join(slot, 'workspace.json'), 'utf8'));
    const root = realpathSync(worker.hqRoot || resolveHqRoot(env));
    if (!manifest.workerId || /[/\\]/.test(manifest.workerId)
      || realpathSync(join(root, 'workers', manifest.workerId)) !== slot
      || realpathSync(manifest.hqRoot) !== root
      || realpathSync(manifest.worktreePath) !== workspace
      || manifest.launchRequestId !== worker.launchRequestId
      || manifest.workerClass !== worker.workerClass
      || manifest.ownerUser !== worker.hqOwnerUser
      || manifest.ticketRef !== worker.ticketRef
      || manifest.repo !== worker.custodyRepo
      || manifest.branch !== worker.custodyBranch
      || manifest.expectedCompletionShape !== 'branch-push'
      || !existsSync(join(workspace, '.git'))) throw new Error('binding mismatch');
    return workspace;
  } catch (cause) {
    throw new Error('final-fix-all HQ workspace custody unavailable or mismatched', { cause });
  }
}

const HQ_CANCEL_RETRY_DELAYS_MS = [250, 500];
const TRANSIENT_HQ_DISPATCH_CODES = new Set([
  'daemon_bounced',
  'daemon-bounced',
  'daemon_restart',
  'daemon-restart',
  'launch_refused_memory_pressure',
  'launch-refused-memory-pressure',
  'lease_lost',
  'lease-lost',
  'memory_pressure',
  'memory-pressure',
  'supervisor_restart',
  'supervisor-restart',
]);

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function resolveHqBin(env = process.env) {
  const explicit = String(env.HQ_BIN || '').trim();
  if (explicit) {
    return explicit;
  }
  return 'hq';
}

function normalizeHqWorkspaceDir(value) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized ? resolve(normalized) : null;
}

function parseHqWorkerWorkspaceFromPayload(payload) {
  const direct = [
    payload?.workspaceDir,
    payload?.workspacePath,
    payload?.worktreePath,
    payload?.repoPath,
    payload?.cwd,
  ];
  for (const candidate of direct) {
    const resolvedPath = normalizeHqWorkspaceDir(candidate);
    if (!resolvedPath) continue;
    // Some owner statuses report a slot and the selected checkout separately.
    if (typeof payload?.repo === 'string' && isAbsolute(payload.repo)
      && resolveRealPath(dirname(resolve(payload.repo))) === resolveRealPath(resolvedPath)) {
      return resolve(payload.repo);
    }
    return resolvedPath;
  }
  const nested = payload?.worker;
  if (nested && typeof nested === 'object') {
    return parseHqWorkerWorkspaceFromPayload(nested);
  }
  return null;
}

function normalizeWorkerTerminalEvent(topic, event = {}) {
  const normalizedTopic = String(topic || '').trim();
  const match = normalizedTopic.match(/^health\.worker\.terminal\.([^.\s]+)$/);
  const lrq = String(event?.lrq || event?.launch_request_id || event?.launchRequestId || match?.[1] || '').trim();
  const evidence = readDispatchStatus(event);
  const status = evidence.status;
  if (!lrq || !evidence.terminal) {
    return null;
  }
  return {
    ...event,
    topic: normalizedTopic,
    lrq,
    status,
    terminal: evidence.terminal,
    succeeded: evidence.succeeded,
    health: String(event?.health || '').trim().toLowerCase() || (evidence.succeeded ? 'healthy' : 'failed'),
  };
}

function workerTerminalEventMatches(worker, terminalEvent) {
  if (!worker || !terminalEvent) return false;
  const workerLrq = String(worker.launchRequestId || worker.launch_request_id || '').trim();
  return Boolean(workerLrq && workerLrq === terminalEvent.lrq);
}

function workerTerminalEventToDispatchStatus(terminalEvent, worker = {}) {
  const evidence = readDispatchStatus(terminalEvent);
  return {
    status: terminalEvent.status,
    terminal: evidence.terminal,
    succeeded: evidence.succeeded,
    health: terminalEvent.health || (evidence.succeeded ? 'healthy' : 'failed'),
    lrq: terminalEvent.lrq,
    launch_request_id: terminalEvent.lrq,
    failureClass: terminalEvent.failureClass || terminalEvent.failure_class || null,
    failureDetail: terminalEvent.failureDetail || terminalEvent.failure_detail || null,
    recoveryAttempt: terminalEvent.recoveryAttempt ?? terminalEvent.recovery_attempt ?? null,
    workspacePath: terminalEvent.workspacePath || terminalEvent.workspaceDir || worker.workspaceDir || null,
    source: 'app-contract-topic',
    topic: terminalEvent.topic,
  };
}

function parseHqDispatchWorkspaceStatus(stdout) {
  const payload = parseHqDispatchStatus(stdout);
  const workspaceDir = parseHqWorkerWorkspaceFromPayload(payload);
  if (!workspaceDir) {
    throw new Error('cwp_dispatch.dispatch: $.workspaceDir/$.workspacePath/$.worktreePath missing; hq dispatch status payload missing workspaceDir/workspacePath/worktreePath');
  }
  return {
    ...payload,
    workspaceDir,
  };
}

function classifyHqDispatchFailure(dispatchStatus = {}) {
  const structuredValues = [
    dispatchStatus?.failureClass,
    dispatchStatus?.failureCode,
    dispatchStatus?.failure_class,
    dispatchStatus?.failure_code,
    dispatchStatus?.code,
    dispatchStatus?.reasonCode,
    dispatchStatus?.statusCode,
    dispatchStatus?.status,
    dispatchStatus?.health,
  ].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);

  if (structuredValues.some((value) => TRANSIENT_HQ_DISPATCH_CODES.has(value))) return 'transient';

  const detail = String(dispatchStatus?.failureDetail || '').trim().toLowerCase();
  if (!detail && structuredValues.length === 0) return 'terminal';
  if (
    /\bmemory pressure\b/.test(detail)
    || /\blaunch[_ -]refused[_ -]memory[_ -]pressure\b/.test(detail)
    || /\blease lost\b|\blost lease\b/.test(detail)
  ) {
    return 'transient';
  }
  return 'terminal';
}

async function resolveHqWorkerWorkspace({
  worker,
  logger = console,
  execFileImpl = execFileAsync,
  env = process.env,
} = {}) {
  const persistedWorkspaceDir = normalizeHqWorkspaceDir(worker?.workspaceDir);
  if (persistedWorkspaceDir && existsSync(join(persistedWorkspaceDir, '.git'))) {
    return assertRemediationWorkspaceCustody(persistedWorkspaceDir, worker, env);
  }
  const status = await readHqWorkerStatus({ worker, execFileImpl, env, logger, parse: parseHqDispatchWorkspaceStatus });
  if (status) return assertRemediationWorkspaceCustody(status.workspaceDir, worker, env);
  if (worker?.requiresProducedAttestation) {
    throw new Error('final-fix-all HQ workspace custody unavailable: missing dispatch handle');
  }
  return null;
}

export async function readHqWorkerStatus({
  worker, execFileImpl = execFileAsync, env = process.env, logger = console, parse = parseHqDispatchStatus,
}) {
  const dispatchId = String(worker?.dispatchId || '').trim();
  const hqRoot = worker?.hqRoot || resolveHqRoot(env, { requireExists: false });
  if (!dispatchId || !hqRoot) return null;
  const hqBin = resolveHqBin(env);
  const args = [
    'dispatch',
    'status',
    dispatchId,
    '--json',
    '--root',
    hqRoot,
  ];
  const { stdout } = await execFileImpl(hqBin, args, {
    env: {
      ...env,
      HQ_ROOT: hqRoot,
    },
    maxBuffer: 5 * 1024 * 1024,
    timeout: 15_000,
  });
  return parseHqDispatchStatusOutput(stdout, args, parse, logger);
}

function isHqCancelRetryable(err) {
  const detail = [err?.code, err?.message, err?.stdout, err?.stderr].filter(Boolean).join('\n');
  return /(?:^|[\s:])(EIO|ETIMEDOUT)(?:$|[\s:])|timed out|timeout/i.test(detail);
}

async function cancelHqDispatch({
  worker,
  execFileImpl = execFileAsync,
  env = process.env,
  retryDelaysMs = HQ_CANCEL_RETRY_DELAYS_MS,
  sleepImpl = sleep,
} = {}) {
  const dispatchId = String(worker?.dispatchId || '').trim();
  const hqRoot = worker?.hqRoot || resolveHqRoot(env, { requireExists: false });
  if (!dispatchId || !hqRoot) {
    return {
      cancelled: false,
      skipped: true,
      reason: 'missing-hq-dispatch-handle',
      attempts: 0,
    };
  }

  const hqBin = resolveHqBin(env);
  const retryScheduleMs = [0, ...retryDelaysMs];
  let lastError = null;
  let attemptsMade = 0;
  for (let attempt = 0; attempt < retryScheduleMs.length; attempt += 1) {
    if (retryScheduleMs[attempt] > 0) {
      await sleepImpl(retryScheduleMs[attempt]);
    }
    try {
      attemptsMade += 1;
      const result = await execFileImpl(hqBin, ['dispatch', 'cancel', dispatchId, '--root', hqRoot], {
        env: {
          ...env,
          HQ_ROOT: hqRoot,
          // The accepted launch saved its submitting session. Reconciliation
          // may run in a different process from submission; do not lose that
          // caller at this boundary or invent an operator/owner identity.
          ...(!String(env.HQ_PARENT_SESSION || '').trim() && worker?.hqParentSession
            ? { HQ_PARENT_SESSION: worker.hqParentSession } : {}),
        },
        maxBuffer: 5 * 1024 * 1024,
      });
      let receipt;
      try { receipt = parseHqJsonObject(result?.stdout, 'hq dispatch cancel'); } catch { /* No termination proof. */ }
      const confirmed = receipt?.ok === true && receipt?.cancelApplied === true
        && receipt?.requestedAction !== 'cancel';
      return {
        cancelled: confirmed,
        ...(!confirmed ? { error: 'hq-cancellation-not-confirmed', retryable: false } : {}),
        attempts: attempt + 1,
        exitCode: 0,
        stdout: String(result?.stdout || '').trim() || null,
        stderr: String(result?.stderr || '').trim() || null,
      };
    } catch (err) {
      lastError = err;
      if (!isHqCancelRetryable(err) || attempt === retryScheduleMs.length - 1) {
        break;
      }
    }
  }

  return {
    cancelled: false,
    attempts: attemptsMade,
    exitCode: Number.isInteger(lastError?.code) ? lastError.code : null,
    stdout: String(lastError?.stdout || '').trim() || null,
    stderr: String(lastError?.stderr || '').trim() || null,
    error: lastError?.message || 'hq dispatch cancel failed',
    retryable: isHqCancelRetryable(lastError),
  };
}

export {
  HQ_CANCEL_RETRY_DELAYS_MS,
  TRANSIENT_HQ_DISPATCH_CODES,
  resolveHqBin,
  parseHqJsonObject,
  normalizeHqWorkspaceDir,
  parseHqWorkerWorkspaceFromPayload,
  parseHqDispatchStatus,
  normalizeWorkerTerminalEvent,
  workerTerminalEventMatches,
  workerTerminalEventToDispatchStatus,
  parseHqDispatchWorkspaceStatus,
  classifyHqDispatchFailure,
  resolveHqWorkerWorkspace,
  isHqCancelRetryable,
  cancelHqDispatch,
};

function currentUsername(env = process.env) {
  return env.USER || env.LOGNAME || userInfo().username;
}

export function requireHqDispatchEnvValue(env, key, message) {
  const value = String(env?.[key] || '').trim();
  if (!value) {
    throw new Error(message);
  }
  return value;
}

export function readHqRemediationDispatchContext(env) {
  return {
    parentSession: requireHqDispatchEnvValue(env, 'HQ_PARENT_SESSION',
      'HQ_PARENT_SESSION must be set when HQ remediation dispatch is enabled'),
    project: requireHqDispatchEnvValue(env, 'HQ_PROJECT',
      'HQ_PROJECT must be set when HQ remediation dispatch is enabled'),
  };
}

function readHqConfigOwnerUser(hqRoot, env = process.env) {
  const ownerUser = readHostIdentitySync({hqRoot, env}).ownerUser;
  if (!ownerUser) throw new Error('host identity unavailable');
  return ownerUser;
}

export function assertHqDispatchOwnerMatches(env = process.env) {
  const hqRoot = resolveHqRoot(env, { requireExists: true });
  const ownerUser = readHqConfigOwnerUser(hqRoot, env);
  const actualUser = currentUsername(env);
  if (ownerUser !== actualUser) {
    throw new Error(
      `HQ owner mismatch: follow-up remediation is running as '${actualUser}' but HQ ownerUser is '${ownerUser}'.`
    );
  }
  return ownerUser;
}

// Keep dispatch identity and CLI option construction beside the HQ transport.
export function appendHqRemediationDispatchOptions(args, {
  requiresProducedAttestation, requestId, priorLaunchRequestId, modelResolution,
}) {
  // The explicit key survives prompt regeneration and a daemon crash after
  // enqueue but before markFollowUpJobSpawned persists the returned LRQ.
  if (requiresProducedAttestation) {
    // Only a durably settled worker retry advances the attempt. Pre-spawn
    // reclaims and prompt rewrites keep the original key after a launcher crash.
    const attempt = priorLaunchRequestId ? `${requestId}\0${priorLaunchRequestId}` : requestId;
    args.push('--idempotency-key', `ffa-${createHash('sha256').update(attempt).digest('hex')}`);
  }
  if (modelResolution?.resolvedModel) args.push('--model', modelResolution.resolvedModel);
  const reasoningLevel = modelResolution?.resolvedReasoningLevel;
  if (typeof reasoningLevel === 'string' && reasoningLevel.trim() && reasoningLevel !== 'default') {
    args.push('--reasoning-level', reasoningLevel);
  }
}
