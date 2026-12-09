import { withRepositoryStateCycle } from '../repository-state-lock.mjs';
import { canonicalRepositoryArguments } from '../repository-names.mjs';
import { withRepositoryStateRead } from '../repository-state-lock.mjs';
import { hasDeployIncidentMarker } from '../deploy-incident.mjs';
import { loadAwareTimeoutMs, loadAwareTimeoutSeconds } from '../load-aware-timeout.mjs';
import { meteredExecFile } from '../metered-gh.mjs';
import { WATCHER_POLL_INTERVAL_MS } from '../watcher-poll-interval.mjs';
import { requestWatcherWake } from '../watcher-wake.mjs';
import { captureCloserProcessSync, leaseHolderLiveness } from './dispatch-submitter.mjs';
/**
 * AMG-01 — durable merge lease keyed by `(repo, base)`.
 *
 * The holder lease is a per-base file at
 * `<rootDir>/data/merge-leases/<repo-slug>__<base>.json`, with durable
 * waiters at the sibling `.waiters.json` path.
 *
 * Atomic holder acquire mirrors `closer-lease.mjs`: `writeFileAtomic(...,
 * { overwrite: false })` links the final path and returns EEXIST to every
 * losing contender.
 *
 * Base-revalidation decision output is governed by
 * `projects/adversarial-merge-authority/SPEC.md#amg-03-merge-lease-base-revalidation`.
 *
 * @module ama/merge-lease
 */

import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';

import { writeFileAtomic } from '../atomic-write.mjs';

const execFileAsync = promisify(execFile);
const LEASE_DIR_SEGMENTS = ['data', 'merge-leases'];
const LEASE_FILE_MODE = 0o640;
const LEASE_SCHEMA_VERSION = 1;
const DEFAULT_DEADLINE_SECONDS = 900;
const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const DEFAULT_GH_TIMEOUT_MS = DEFAULT_GIT_TIMEOUT_MS;
const DEFAULT_GH_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const DEFAULT_FETCH_ATTEMPTS = 2;
const DEFAULT_MAX_GATE_ATTEMPTS = 5;
const DEFAULT_ATTEMPT_TTL_SECONDS = 30 * 24 * 60 * 60;
const MUTATION_LOCK_RETRY_ATTEMPTS = 50;
const MUTATION_LOCK_RETRY_DELAY_MS = 5;
const MUTATION_LOCK_STALE_MS = 5000;
const FULL_SHA_RE = /^[0-9a-f]{40}$/iu;
const DAEMON_BASE_HOLD_REASONS = new Set(['stacked-base-merged', 'stacked-base-read-failed', 'pr-base-moved', 'live-base-unresolved']);
// A missed watcher tick must not abandon a reservation, but a disappeared or
// newly ineligible daemon must not block the lane indefinitely either.
export function daemonMergeReservationSeconds(pollIntervalMs = WATCHER_POLL_INTERVAL_MS, loadOptions = {}) {
  return loadAwareTimeoutSeconds(2 * pollIntervalMs / 1000, { ...loadOptions, maxSeconds: Infinity });
}

export function daemonMergeWaiterId(pr, head) {
  return `daemon_${normalizeHolderPr(pr, 'pr')}_${head}`;
}

export function acquireDaemonMergeLease({ acquireMergeLeaseImpl = acquireMergeLease, pollIntervalMs, ...options }) {
  return acquireMergeLeaseImpl({
    ...options,
    registerWaiter: true,
    waiterPriority: 'daemon',
    waiterDeadlineSeconds: daemonMergeReservationSeconds(pollIntervalMs),
    waiterId: daemonMergeWaiterId(options.holderPr, options.holderHead),
  });
}

// Drop obsolete heads before attempting any gates, and retain a reservation
// only while the eligible exact head is actually waiting for the merge lane.
async function withDaemonMergeReservationWithinRepositoryState({
  rootDir, repo, base, pr, head, signal, logger = console, isAttemptActive = () => false,
}, attempt) {
  if (!rootDir || !repo || !base || !pr || !head) return attempt();
  const withdraw = waiter => removeMergeLeaseWaiter({ rootDir, repo, base,
    waiterId: waiter.waiterId, expectedWaiter: waiter });
  const current = new Map();
  for (const waiter of readMergeLeaseWaiters(rootDir, { repo, base })) {
    if (waiter.priority !== 'daemon' || Number(waiter.pr) !== Number(pr)) continue;
    if (waiter.head === head) current.set(waiter.waiterId, waiter);
    else withdraw(waiter);
  }
  let registered;
  const onAbort = () => {
    // Preflight can abort before this pass refreshes an entry-time reservation.
    // Both paths compare owned snapshots so concurrent refreshes survive.
    for (const waiter of registered ? [registered] : current.values()) {
      try {
        withdraw(waiter);
        if (registered === waiter) registered = undefined;
      } catch (error) {
        // Settlement retries the same CAS if this immediate withdrawal fails.
        logger?.warn?.(`[merge-lease] Could not withdraw canceled daemon waiter ${repo}#${pr}: ${error.message}`);
      }
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let result;
  try {
    result = await attempt(waiter => {
      registered = waiter;
      current.set(waiter.waiterId, waiter);
    });
    return result;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // The posted-review boundary includes exits that never invoke closure.
    const closure = result?.amaClosureResult || result;
    const reason = closure?.daemonCleanMerge?.reason || closure?.reason;
    // A soft caller deadline can return while the concrete coexistence promise
    // is still running. Its reservation scope must own eventual cleanup even
    // when closure dispatch is never reached.
    const keep = reason === 'lease-contended' || reason === 'no-merge-backoff'
      || (closure?.backgroundMerge && closure.backgroundMerge.state !== 'stopped')
      || (closure?.leaseAcquired && closure?.merged === false && !closure?.permanent
        && closure?.disposition !== 'not-taken') || isAttemptActive();
    if (signal?.aborted) onAbort();
    else if (!keep) {
      for (const waiter of current.values()) withdraw(waiter);
    }
  }
}

function waiterReady(waiter, at) {
  return !waiter.notBefore || Date.parse(waiter.notBefore) <= Date.parse(at);
}

function waiterQueuePosition(waiters, waiter, at) {
  const queued = waiter && waiters.find(w => w.waiterId === waiter.waiterId);
  const order = queued && waiterReady(queued, at) ? waiters.filter(w => waiterReady(w, at)) : waiters;
  const index = waiter ? order.findIndex(w => w.waiterId === waiter.waiterId) : -1;
  return index >= 0 ? index + 1 : null;
}

function wakeDaemonWaiter({ rootDir, repo, base, now, requestWatcherWakeImpl }) {
  // Both release callers hold the same per-base mutation lock as waiter writes.
  // Wake delivery is best-effort. A failed write cannot undo a fenced release;
  // the reservation still lasts through the next ordinary watcher pass.
  try {
    const { waiters } = pruneMergeLeaseWaitersUnlocked({ rootDir, repo, base,
      now, pidAliveFn: pidIsLive });
    const first = waiters.find(w => waiterReady(w, now));
    if (first?.priority === 'daemon') requestWatcherWakeImpl({ rootDir, repo,
      prNumber: first.pr, headSha: first.head, reason: 'daemon-merge-lease-released' });
  } catch { /* Ordinary polling remains the recovery path. */ }
}

// Hammer helpers and the lease CLI use the same gate-failure decision. An
// unrecognized failure remains chargeable; only known transient reads/states
// may refund the acquisition's provisional attempt.
export function classifyMergeLeaseGateFailure({ stage, state, error, status } = {}) {
  const phase = String(stage || '').toLowerCase();
  const value = String(state || '').toLowerCase();
  const message = `${error?.code || ''} ${error?.message || error || ''}`.toLowerCase();
  const httpStatus = Number(status || error?.status || error?.statusCode
    || /(?:http\s*|status\s*[:=]?\s*)(\d{3})/i.exec(message)?.[1]);
  if (httpStatus === 401 || httpStatus === 403) {
    return { retryable: false, reason: 'non-retryable-gate-failure' };
  }
  if (phase === 'mergeability' && /\b(unknown|recomputing|pending)\b/.test(value)) {
    return { retryable: true, reason: 'mergeability-recomputing' };
  }
  const checkTokens = value.toUpperCase().split(/[^A-Z0-9_]+/).filter(Boolean);
  if (phase === 'required-checks' && checkTokens.some((token) => [
    'FAILURE', 'FAILED', 'FAILING', 'ERROR', 'CANCELLED', 'TIMED_OUT',
    'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE',
  ].includes(token))) {
    return { retryable: false, reason: 'non-retryable-gate-failure' };
  }
  if (phase === 'required-checks' && /\b(pending|in.progress|queued|running)\b/.test(value)) {
    return { retryable: true, reason: 'required-checks-pending' };
  }
  if (phase === 'required-checks' || phase === 'protection') {
    if (httpStatus >= 500 && httpStatus <= 599) {
      return { retryable: true, reason: `gate-read-http-${httpStatus}` };
    }
    if (/\b(econnreset|econnrefused|econnaborted|enotfound|enetunreach|enetdown|ehostunreach|etimedout|eai_again|und_err_connect_timeout|timeout|timed out|network error|fetch failed|socket hang up)\b/i.test(message)) {
      return { retryable: true, reason: 'gate-read-network-error' };
    }
  }
  return { retryable: false, reason: 'non-retryable-gate-failure' };
}

export function formatHamGateAttemptCapClosingStatus({ attempts, retryable, requiredChecksGreen, reason } = {}) {
  const cap = reason === 'repeated-no-merge-release' ? 'repeated-no-merge-release cap' : 'gate-attempt cap';
  return `HAM closing status — no merge: parked by the ${cap} after ${attempts} attempts (${retryable} retryable).${requiredChecksGreen ? ' Required checks were green in the latest pre-acquire snapshot for this head.' : ''} Next actor: hammer conflict recovery for a conflicting head; otherwise closure recovery pages through the existing durable ownerless path. No operator reset is required.`;
}

function sanitizeSegment(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
}

function isoNow() {
  return new Date().toISOString();
}

function leaseId() {
  return `ml_${randomUUID()}`;
}

function parseDeadlineSeconds(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DEADLINE_SECONDS;
}

function normalizeGitRef(value) {
  return String(value || '').trim();
}

function normalizeBaseBranch(value) {
  const base = normalizeGitRef(value);
  if (!base || base.startsWith('-') || base.includes('..') || base.includes('\\')) return '';
  return base;
}

function normalizeFullSha(value) {
  const sha = normalizeGitRef(value);
  return FULL_SHA_RE.test(sha) ? sha.toLowerCase() : '';
}

function splitNameOnly(stdout) {
  return String(stdout || '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function gitErrorDetail(err) {
  const stderr = String(err?.stderr || '').trim();
  const message = String(err?.message || '').trim();
  const detail = stderr || message;
  return detail ? detail.split(/\r?\n/u)[0].slice(0, 500) : null;
}

function failClosed(reason, { currentBase = null, mainAdvancedBy = null, overlappingFiles = [], detail = null } = {}) {
  const decision = {
    needsRevalidation: true,
    reason,
    currentBase,
    mainAdvancedBy,
    overlappingFiles: uniqueSorted(overlappingFiles),
  };
  if (detail) decision.detail = detail;
  return decision;
}

function noRevalidation(reason, { currentBase, mainAdvancedBy = 0, overlappingFiles = [] } = {}) {
  return {
    needsRevalidation: false,
    reason,
    currentBase,
    mainAdvancedBy,
    overlappingFiles: uniqueSorted(overlappingFiles),
  };
}

async function git(execFileImpl, repoPath, args, { timeoutMs = loadAwareTimeoutMs(DEFAULT_GIT_TIMEOUT_MS) } = {}) {
  return execFileImpl('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    timeout: timeoutMs,
  });
}

async function gitStdout(execFileImpl, repoPath, args, options = {}) {
  const { stdout } = await git(execFileImpl, repoPath, args, options);
  return String(stdout || '').trim();
}

function defaultDeadlineSeconds() {
  return parseDeadlineSeconds(process.env.AMG_LEASE_DEADLINE_SECONDS);
}

function ageSecondsFrom(acquiredAt, nowIso) {
  const start = Date.parse(acquiredAt);
  const end = Date.parse(nowIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.floor((end - start) / 1000));
}

function pidIsLive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM') return true;
    if (err?.code === 'ESRCH') return false;
    return true; // Unreadable liveness never proves death.
  }
}

function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return fallback;
    throw err;
  }
}

function writeJsonFile(filePath, value) {
  writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, {
    mode: LEASE_FILE_MODE,
    overwrite: true,
  });
}

function parseMaxGateAttempts(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_GATE_ATTEMPTS;
}

function sleepSync(ms) {
  // AMA currently calls this library from short-lived closer processes. Keep
  // lock waiting bounded and synchronous so release/renew stay fence-linear.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function mutationLockPath(leasePath) {
  return `${leasePath}.mutation.lock`;
}

function mutationLockIsStale(lock, { nowIso, host, pidAliveFn }) {
  if (!lock || typeof lock !== 'object') return true;
  const currentHost = host || hostname();
  const sameHost = lock.holderHost === currentHost;
  const pid = Number(lock.holderPid);
  if (sameHost && Number.isInteger(pid) && pid > 0 && !pidAliveFn(pid)) {
    return true;
  }
  const acquiredMs = Date.parse(lock.acquiredAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(acquiredMs) || !Number.isFinite(nowMs)) {
    return true;
  }
  return nowMs - acquiredMs >= loadAwareTimeoutMs(MUTATION_LOCK_STALE_MS);
}

function breakStaleMutationLock(lockPath, { nowIso = isoNow(), host, pidAliveFn = pidIsLive } = {}) {
  const existing = readJsonFile(lockPath, null);
  if (!mutationLockIsStale(existing, { nowIso, host, pidAliveFn })) {
    return { broken: false, lock: existing };
  }
  rmSync(lockPath, { force: true });
  return { broken: true, lock: existing };
}

function acquireMutationLock(lockPath, { nowIso = isoNow(), host, pidAliveFn = pidIsLive } = {}) {
  const lock = {
    schemaVersion: LEASE_SCHEMA_VERSION,
    lockId: `mll_${randomUUID()}`,
    holderPid: process.pid,
    holderHost: host || hostname(),
    acquiredAt: nowIso,
  };
  for (let attempt = 0; attempt < MUTATION_LOCK_RETRY_ATTEMPTS; attempt += 1) {
    try {
      writeFileAtomic(lockPath, `${JSON.stringify(lock, null, 2)}\n`, {
        mode: LEASE_FILE_MODE,
        overwrite: false,
      });
      return { acquired: true, lock };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const stale = breakStaleMutationLock(lockPath, { nowIso, host, pidAliveFn });
      if (stale.broken) continue;
      sleepSync(MUTATION_LOCK_RETRY_DELAY_MS);
    }
  }
  return { acquired: false, lock };
}

function withMutationLock(leasePath, fn, options = {}) {
  const lockPath = mutationLockPath(leasePath);
  const lock = acquireMutationLock(lockPath, options);
  if (!lock.acquired) return { acquired: false, lockPath };
  try {
    return { acquired: true, lockPath, value: fn() };
  } finally {
    rmSync(lockPath, { force: true });
  }
}

function withWaiterMutationLock({ rootDir, repo, base }, fn) {
  const leasePath = mergeLeaseFilePath(rootDir, { repo, base });
  const locked = withMutationLock(leasePath, fn);
  if (!locked.acquired) {
    throw new Error(`merge lease: mutation lock busy while updating waiters for ${repo}::${base}`);
  }
  return locked.value;
}

function withAttemptMutationLockOnly({ rootDir, repo, base }, fn) {
  const attemptsPath = mergeLeaseAttemptsFilePath(rootDir, { repo, base });
  const locked = withMutationLock(attemptsPath, fn);
  if (!locked.acquired) {
    throw new Error(`merge lease: mutation lock busy while updating attempts for ${repo}::${base}`);
  }
  return locked.value;
}

function withAttemptMutationLock({ rootDir, repo, base }, fn) {
  return withWaiterMutationLock(
    { rootDir, repo, base },
    () => withAttemptMutationLockOnly({ rootDir, repo, base }, fn),
  );
}

function isMutationLockBusyError(err) {
  return /\bmutation lock busy\b/.test(String(err?.message || ''));
}

function validateIdentity({ rootDir, repo, base } = {}) {
  if (!rootDir) throw new Error('merge lease: rootDir is required');
  if (!repo) throw new Error('merge lease: repo is required');
  if (!base) throw new Error('merge lease: base is required');
}

function normalizeHolderPr(value, fieldName = 'holderPr') {
  if (value == null || value === '' || typeof value === 'boolean') {
    throw new Error(`merge lease: ${fieldName} must be a positive integer`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`merge lease: ${fieldName} must be a positive integer`);
  }
  return n;
}

function normalizeHolderPid(value) {
  if (value == null || value === '' || typeof value === 'boolean') {
    throw new Error('merge lease: holderPid must be a positive integer');
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error('merge lease: holderPid must be a positive integer');
  }
  return n;
}

function sortWaiters(waiters) {
  return [...waiters].sort((a, b) => {
    const incident = Number(b.deployIncident === true) - Number(a.deployIncident === true);
    if (incident !== 0) return incident;
    const arrived = Date.parse(a.arrivedAt) - Date.parse(b.arrivedAt);
    // Stable sort retains insertion order for requests in the same clock tick.
    return arrived;
  });
}

function waiterFileDoc(waiters, now) {
  return {
    schemaVersion: LEASE_SCHEMA_VERSION,
    updatedAt: now,
    waiters: sortWaiters(waiters),
  };
}

function readWaiterDoc(filePath) {
  const doc = readJsonFile(filePath, null);
  if (!doc) return { schemaVersion: LEASE_SCHEMA_VERSION, updatedAt: null, waiters: [] };
  if (Array.isArray(doc)) {
    return { schemaVersion: LEASE_SCHEMA_VERSION, updatedAt: null, waiters: sortWaiters(doc) };
  }
  return {
    schemaVersion: Number(doc.schemaVersion) || LEASE_SCHEMA_VERSION,
    updatedAt: doc.updatedAt || null,
    waiters: sortWaiters(Array.isArray(doc.waiters) ? doc.waiters : []),
  };
}

function waiterExpired(waiter, nowIso) {
  const ageSeconds = ageSecondsFrom(waiter.priority === 'daemon' ? waiter.updatedAt : waiter.registeredAt || waiter.arrivedAt, nowIso);
  if (ageSeconds === null) return false;
  const deadlineSeconds = parseDeadlineSeconds(waiter.deadlineSeconds);
  return ageSeconds >= deadlineSeconds;
}

function waiterProcessDead(waiter, host, pidAliveFn) {
  if (!waiter.holderHost || waiter.holderHost !== host) return false;
  // Old CLIs could adopt another invocation's waiter ID, so the PID encoded
  // in a legacy ID is not reliable acquisition identity. Preserve that contract.
  const pid = Object.hasOwn(waiter, 'acquisitionPid') ? waiter.acquisitionPid : Number(waiter.holderPid);
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    // PID reuse is deliberately conservative: a present PID (even a different
    // process) retains the request until its bounded deadline. No process kills.
    return pidAliveFn(pid) === false;
  } catch { return false; }
}

function pruneMergeLeaseWaitersUnlocked({ rootDir, repo, base, now, host, pidAliveFn }) {
  const waitersPath = mergeLeaseWaitersFilePath(rootDir, { repo, base });
  const doc = readWaiterDoc(waitersPath);
  if (doc.waiters.length === 0) return { pruned: [], waiters: [] };
  const currentHost = host || hostname();
  const updatedAt = now || isoNow();
  const waiters = [];
  const pruned = [];
  for (const waiter of doc.waiters) {
    const expired = waiterExpired(waiter, updatedAt);
    const dead = waiterProcessDead(waiter, currentHost, pidAliveFn);
    if (expired || dead) {
      pruned.push({ ...waiter, staleReason: dead ? 'dead-waiter-pid' : 'expired-waiter' });
    } else {
      waiters.push(waiter);
    }
  }
  if (pruned.length > 0) {
    writeJsonFile(waitersPath, waiterFileDoc(waiters, updatedAt));
  }
  return { pruned, waiters: sortWaiters(waiters) };
}

function holderMatches(lease, fence = {}) {
  return Boolean(
    lease &&
    lease.leaseId === fence.leaseId &&
    Number(lease.holderPr) === Number(fence.holderPr) &&
    lease.holderHead === fence.holderHead &&
    lease.acquiredAt === fence.acquiredAt,
  );
}

/**
 * Derive the canonical key and filesystem slug for `(repo, base)`.
 */
export function deriveLeaseKey({ repo, base } = {}) {
  if (!repo) throw new Error('deriveLeaseKey: repo is required');
  if (!base) throw new Error('deriveLeaseKey: base is required');
  const repoSlug = sanitizeSegment(String(repo).replace(/\//g, '__'));
  const baseSlug = sanitizeSegment(base);
  return {
    repo,
    base,
    key: `${repo}::${base}`,
    repoSlug,
    baseSlug,
    fileSlug: `${repoSlug}__${baseSlug}`,
  };
}

export function mergeLeaseFilePath(...args) {
  const root = args[0]; args[1] = canonicalRepositoryArguments(root, args[1]);
  return mergeLeaseFilePathWithinRepositoryState(...args);
}

function mergeLeaseFilePathWithinRepositoryState(rootDir, identity = {}) {
  validateIdentity({ rootDir, ...identity });
  const { fileSlug } = deriveLeaseKey(identity);
  return join(rootDir, ...LEASE_DIR_SEGMENTS, `${fileSlug}.json`);
}

export function mergeLeaseWaitersFilePath(...args) {
  const root = args[0]; args[1] = canonicalRepositoryArguments(root, args[1]);
  return mergeLeaseWaitersFilePathWithinRepositoryState(...args);
}

function mergeLeaseWaitersFilePathWithinRepositoryState(rootDir, identity = {}) {
  validateIdentity({ rootDir, ...identity });
  const { fileSlug } = deriveLeaseKey(identity);
  return join(rootDir, ...LEASE_DIR_SEGMENTS, `${fileSlug}.waiters.json`);
}

// History is serialized by the same per-base mutation lock as the holder.
// Atomic replacement appends logically while retaining only a bounded tail;
// readers never see a partial JSONL line after a process crash.
export const MERGE_LEASE_HISTORY_LIMIT = 4096;
export function mergeLeaseHistoryFilePath(...args) {
  const root = args[0]; args[1] = canonicalRepositoryArguments(root, args[1]);
  return mergeLeaseHistoryFilePathWithinRepositoryState(...args);
}

function mergeLeaseHistoryFilePathWithinRepositoryState(rootDir, identity = {}) {
  return mergeLeaseFilePath(rootDir, identity).replace(/\.json$/, '.history.jsonl');
}

export function readMergeLeaseHistory(...args) {
  const root = args[0];
  return withRepositoryStateRead(root, () => {
    args[1] = canonicalRepositoryArguments(root, args[1]);
    return readMergeLeaseHistoryWithinRepositoryState(...args);
  });
}

function readMergeLeaseHistoryWithinRepositoryState(rootDir, identity = {}) {
  try {
    return readFileSync(mergeLeaseHistoryFilePath(rootDir, identity), 'utf8')
      .split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

function appendLeaseHistory(rootDir, lease, event, at, reason) {
  const identity = { repo: lease.repo, base: lease.base };
  const records = readMergeLeaseHistory(rootDir, identity);
  records.push({ schemaVersion: 1, eventId: randomUUID(), event, at, reason,
    repo: lease.repo, base: lease.base, leaseId: lease.leaseId,
    holderPr: lease.holderPr, holderHead: lease.holderHead,
    holderPid: lease.holderPid, holderHost: lease.holderHost,
    holderRole: lease.holderRole || 'closer',
    acquiredAt: lease.grantedAt || lease.acquiredAt,
    releasedAt: event === 'grant' || event === 'renew' ? null : at });
  writeFileAtomic(mergeLeaseHistoryFilePath(rootDir, identity),
    records.slice(-MERGE_LEASE_HISTORY_LIMIT).map(record => JSON.stringify(record)).join('\n') + '\n',
    { mode: LEASE_FILE_MODE });
}

async function assessMergeLeaseNeedsRevalidationWithinRepositoryState({
  repoPath,
  base,
  validationBase,
  currentBase,
  changedFilesFrom = 'HEAD',
  execFileImpl = execFileAsync,
  fetchAttempts = DEFAULT_FETCH_ATTEMPTS,
  timeoutMs = loadAwareTimeoutMs(DEFAULT_GIT_TIMEOUT_MS),
} = {}) {
  const baseBranch = normalizeBaseBranch(base);
  const validationSha = normalizeFullSha(validationBase);
  const currentSha = normalizeFullSha(currentBase);
  const prRef = normalizeGitRef(changedFilesFrom) || 'HEAD';
  if (!repoPath) {
    return failClosed('repo-path-required', { currentBase: currentSha || null });
  }
  if (!baseBranch) {
    return failClosed('malformed-base', { currentBase: currentSha || null });
  }
  if (!validationSha) {
    return failClosed('malformed-validation-base', { currentBase: currentSha || null });
  }
  if (!currentSha) {
    return failClosed('malformed-current-base', { currentBase: null });
  }
  if (prRef.startsWith('-') || prRef.includes('\\')) {
    return failClosed('malformed-changed-files-from', { currentBase: currentSha });
  }

  try {
    await git(execFileImpl, repoPath, ['cat-file', '-e', `${validationSha}^{commit}`], { timeoutMs });
  } catch (err) {
    return failClosed('unresolvable-validation-base', { currentBase: currentSha, detail: gitErrorDetail(err) });
  }

  const remoteRef = `refs/remotes/origin/${baseBranch}`;
  let resolvedRemote = null;
  let lastFetchError = null;
  let lastRevParseError = null;
  for (let attempt = 0; attempt <= Math.max(0, Number(fetchAttempts) || 0); attempt += 1) {
    try {
      resolvedRemote = normalizeFullSha(
        await gitStdout(execFileImpl, repoPath, ['rev-parse', '--verify', `${remoteRef}^{commit}`], { timeoutMs }),
      );
      lastRevParseError = null;
    } catch (err) {
      resolvedRemote = null;
      lastRevParseError = err;
    }
    if (resolvedRemote === currentSha) break;
    if (attempt >= Math.max(0, Number(fetchAttempts) || 0)) break;
    try {
      await git(execFileImpl, repoPath, ['fetch', '--no-tags', 'origin', baseBranch], { timeoutMs });
      lastFetchError = null;
    } catch (err) {
      lastFetchError = err;
      // Keep retrying until attempts are exhausted; unresolved freshness fails closed below.
    }
  }
  if (resolvedRemote !== currentSha) {
    return failClosed('unverified-current-base', {
      currentBase: currentSha,
      detail: gitErrorDetail(lastFetchError || lastRevParseError),
    });
  }

  if (validationSha === currentSha) {
    return noRevalidation('base-not-advanced', {
      currentBase: currentSha,
      mainAdvancedBy: 0,
      overlappingFiles: [],
    });
  }

  let mainAdvancedBy = null;
  try {
    const countText = await gitStdout(
      execFileImpl,
      repoPath,
      ['rev-list', '--count', `${validationSha}..${currentSha}`],
      { timeoutMs },
    );
    mainAdvancedBy = Number.parseInt(countText, 10);
    if (!Number.isFinite(mainAdvancedBy)) mainAdvancedBy = null;
  } catch (err) {
    return failClosed('unresolvable-base-drift', { currentBase: currentSha, detail: gitErrorDetail(err) });
  }

  let baseChangedFiles = [];
  let prChangedFiles = [];
  try {
    baseChangedFiles = splitNameOnly(
      await gitStdout(execFileImpl, repoPath, ['diff', '--name-only', `${validationSha}..${currentSha}`], { timeoutMs }),
    );
    const mergeBase = await gitStdout(execFileImpl, repoPath, ['merge-base', currentSha, prRef], { timeoutMs });
    prChangedFiles = splitNameOnly(
      await gitStdout(execFileImpl, repoPath, ['diff', '--name-only', `${mergeBase}..${prRef}`], { timeoutMs }),
    );
  } catch (err) {
    return failClosed('changed-files-unavailable', {
      currentBase: currentSha,
      mainAdvancedBy,
      detail: gitErrorDetail(err),
    });
  }

  if (prChangedFiles.length === 0) {
    return failClosed('pr-diff-empty', { currentBase: currentSha, mainAdvancedBy });
  }

  const prFileSet = new Set(prChangedFiles);
  const overlappingFiles = uniqueSorted(baseChangedFiles.filter((file) => prFileSet.has(file)));
  if (overlappingFiles.length > 0) {
    return {
      needsRevalidation: true,
      reason: 'overlapping-files',
      currentBase: currentSha,
      mainAdvancedBy,
      overlappingFiles,
    };
  }
  return noRevalidation('no-overlapping-files', {
    currentBase: currentSha,
    mainAdvancedBy,
    overlappingFiles: [],
  });
}

export function mergeLeaseAttemptsFilePath(...args) {
  const root = args[0]; args[1] = canonicalRepositoryArguments(root, args[1]);
  return mergeLeaseAttemptsFilePathWithinRepositoryState(...args);
}

function mergeLeaseAttemptsFilePathWithinRepositoryState(rootDir, identity = {}) {
  validateIdentity({ rootDir, ...identity });
  const { fileSlug } = deriveLeaseKey(identity);
  return join(rootDir, ...LEASE_DIR_SEGMENTS, `${fileSlug}.attempts.json`);
}

export function readMergeLeaseWaiters(...args) {
  const root = args[0];
  return withRepositoryStateRead(root, () => {
    args[1] = canonicalRepositoryArguments(root, args[1]);
    return readMergeLeaseWaitersWithinRepositoryState(...args);
  });
}

function readMergeLeaseWaitersWithinRepositoryState(rootDir, identity = {}) {
  const waitersPath = mergeLeaseWaitersFilePath(rootDir, identity);
  return readWaiterDoc(waitersPath).waiters;
}

function readAttemptDoc(filePath) {
  const doc = readJsonFile(filePath, null);
  if (!doc) return { schemaVersion: LEASE_SCHEMA_VERSION, updatedAt: null, attempts: [] };
  return {
    schemaVersion: Number(doc.schemaVersion) || LEASE_SCHEMA_VERSION,
    updatedAt: doc.updatedAt || null,
    attempts: Array.isArray(doc.attempts) ? doc.attempts : [],
  };
}

function normalizeAttemptRecord(record, nowIso) {
  return {
    ...record,
    pr: normalizeHolderPr(record.pr, 'pr'),
    head: String(record.head || ''),
    attempts: Math.max(0, Math.floor(Number(record.attempts) || 0)),
    retryable: Math.max(0, Math.floor(Number(record.retryable) || 0)),
    firstAttemptAt: record.firstAttemptAt || nowIso,
    lastAttemptAt: record.lastAttemptAt || nowIso,
  };
}

function refundAttemptUnlocked(attemptsPath, { pr, head, now }) {
  const updatedAt = now || isoNow();
  const doc = readAttemptDoc(attemptsPath);
  const normalizedPr = normalizeHolderPr(pr, 'pr');
  const normalizedHead = String(head || '');
  let refunded = false;
  const attempts = doc.attempts.map((raw) => {
    const record = normalizeAttemptRecord(raw, updatedAt);
    if (record.pr !== normalizedPr || record.head !== normalizedHead) return record;
    refunded = true;
    return { ...record, attempts: Math.max(0, record.attempts - 1), retryable: record.retryable + 1, lastAttemptAt: updatedAt };
  });
  if (refunded) writeJsonFile(attemptsPath, { schemaVersion: LEASE_SCHEMA_VERSION, updatedAt, attempts: sortedAttempts(attempts) });
  return { removed: refunded, attempts: sortedAttempts(attempts) };
}

export function refundMergeLeaseGateAttempt(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return refundMergeLeaseGateAttemptWithinRepositoryState(...args);
  });
}

function refundMergeLeaseGateAttemptWithinRepositoryState({ rootDir, repo, base, pr, head, now } = {}) {
  validateIdentity({ rootDir, repo, base });
  return withAttemptMutationLock({ rootDir, repo, base }, () => refundAttemptUnlocked(
    mergeLeaseAttemptsFilePath(rootDir, { repo, base }), { pr, head, now },
  ));
}

function sortedAttempts(attempts) {
  return [...attempts].sort((a, b) => {
    const pr = Number(a.pr) - Number(b.pr);
    if (pr !== 0) return pr;
    return String(a.head || '').localeCompare(String(b.head || ''));
  });
}

function attemptExpired(attempt, nowIso) {
  const ageSeconds = ageSecondsFrom(attempt.lastAttemptAt, nowIso);
  if (ageSeconds === null) return false;
  return ageSeconds >= DEFAULT_ATTEMPT_TTL_SECONDS;
}

// Arrival belongs to the PR, while gate charges and failure caps remain head-scoped.
// Persist the deadline so unrelated daemon releases cannot extend closer memory.
function closerArrivalExpiry(record) {
  return record.queueArrivalExpiresAt
    || new Date(Date.parse(record.nextEligibleAt) + WATCHER_POLL_INTERVAL_MS).toISOString();
}

function closerArrival(attempts, pr, now) {
  return attempts.find(r => Number(r.pr) === Number(pr) && r.queueArrivedAt
    && Number.isFinite(Date.parse(r.queueArrivalExpiresAt || r.nextEligibleAt))
    && Date.parse(closerArrivalExpiry(r)) > Date.parse(now) && !attemptExpired(r, now));
}

function withoutCloserArrival(record) {
  const next = { ...record };
  delete next.queueArrivedAt;
  delete next.queueArrivalExpiresAt;
  return next;
}

function clearCloserArrivals(attempts, pr) {
  return attempts.map(r => Number(r.pr) === Number(pr) ? withoutCloserArrival(r) : r);
}

export function readMergeLeaseAttempts(...args) {
  const root = args[0];
  return withRepositoryStateRead(root, () => {
    args[1] = canonicalRepositoryArguments(root, args[1]);
    return readMergeLeaseAttemptsWithinRepositoryState(...args);
  });
}

function readMergeLeaseAttemptsWithinRepositoryState(rootDir, identity = {}) {
  const attemptsPath = mergeLeaseAttemptsFilePath(rootDir, identity);
  return sortedAttempts(readAttemptDoc(attemptsPath).attempts);
}

export function resetMergeLeaseGateAttempts(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return resetMergeLeaseGateAttemptsWithinRepositoryState(...args);
  });
}

function resetMergeLeaseGateAttemptsWithinRepositoryState({ rootDir, repo, base, pr, head, now } = {}) {
  validateIdentity({ rootDir, repo, base });
  return withAttemptMutationLock({ rootDir, repo, base }, () => {
    const holder = readJsonFile(mergeLeaseFilePath(rootDir, { repo, base }), null);
    if (holder && Number(holder.holderPr) === Number(pr) && holder.holderHead === head) {
      throw new Error('cannot reset gate attempts while this head holds the merge lease');
    }
    const result = removeAttemptRecordsUnlocked(
      mergeLeaseAttemptsFilePath(rootDir, { repo, base }), { pr, head, now },
    );
    if (result.removed) {
      const path = mergeLeaseWaitersFilePath(rootDir, { repo, base });
      const doc = readWaiterDoc(path);
      const waiters = doc.waiters.map(w => {
        if (Number(w.pr) !== Number(pr) || w.head !== head) return w;
        const ready = { ...w };
        delete ready.notBefore;
        return ready;
      });
      if (waiters.length) writeJsonFile(path, waiterFileDoc(waiters, now || isoNow()));
    }
    return result;
  });
}

function removeAttemptRecordsUnlocked(attemptsPath, { pr, head, now }) {
  const updatedAt = now || isoNow();
  const normalizedPr = normalizeHolderPr(pr, 'pr');
  const normalizedHead = String(head || '');
  const doc = readAttemptDoc(attemptsPath);
  const attempts = doc.attempts
    .map((record) => normalizeAttemptRecord(record, updatedAt))
    .filter((record) => !(record.pr === normalizedPr && record.head === normalizedHead));
  const removed = attempts.length !== doc.attempts.length;
  if (removed || doc.attempts.length > 0) {
    writeJsonFile(attemptsPath, {
      schemaVersion: LEASE_SCHEMA_VERSION,
      updatedAt,
      attempts: sortedAttempts(attempts),
    });
  }
  return { removed, attempts: sortedAttempts(attempts) };
}

export function recordMergeLeaseGateAttempt(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return recordMergeLeaseGateAttemptWithinRepositoryState(...args);
  });
}

function recordMergeLeaseGateAttemptWithinRepositoryState({
  rootDir,
  repo,
  base,
  pr,
  head,
  now,
  maxAttempts = parseMaxGateAttempts(process.env.AMG_MAX_GATE_ATTEMPTS),
  baseSha,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  const attemptsPath = mergeLeaseAttemptsFilePath(rootDir, { repo, base });
  const updatedAt = now || isoNow();
  return withAttemptMutationLock({ rootDir, repo, base }, () => {
    const doc = readAttemptDoc(attemptsPath);
    const normalizedPr = normalizeHolderPr(pr, 'pr');
    const normalizedHead = String(head || '');
    const activeAttempts = doc.attempts
      .map((record) => normalizeAttemptRecord(record, updatedAt))
      .filter((record) => !attemptExpired(record, updatedAt));
    const attempts = activeAttempts
      .filter((record) => !(record.pr === normalizedPr && record.head === normalizedHead));
    let existing = activeAttempts.find((record) => (
      record.pr === normalizedPr && record.head === normalizedHead
    ));
    // A refusal budget describes one head at one observed base. Retain queue
    // identity and retry evidence, but never carry a stable-base park forward.
    if (baseSha && existing && existing.baseSha !== baseSha) {
      existing = { ...existing, attempts: 0, consecutiveNoMergeReleases: 0,
        parkedReason: null, noMergeReason: null, nextEligibleAt: null };
    }
    if (existing?.parkedReason) {
      return { attemptsPath, attempt: existing, attempts: sortedAttempts(activeAttempts),
        maxAttempts: parseMaxGateAttempts(maxAttempts), parked: true };
    }
    if ((existing?.attempts || 0) >= parseMaxGateAttempts(maxAttempts)) {
      const capped = withoutCloserArrival({ ...existing, parkedReason: 'max-gate-attempts' });
      const sorted = sortedAttempts(clearCloserArrivals([...attempts, capped], normalizedPr));
      writeJsonFile(attemptsPath, { schemaVersion: LEASE_SCHEMA_VERSION, updatedAt, attempts: sorted });
      return { attemptsPath, attempt: capped, attempts: sorted,
        maxAttempts: parseMaxGateAttempts(maxAttempts), parked: true };
    }
    const next = normalizeAttemptRecord({
      ...existing,
      pr: normalizedPr,
      head: normalizedHead,
      ...(baseSha ? { baseSha } : {}),
      attempts: (Number(existing?.attempts) || 0) + 1,
      retryable: Number(existing?.retryable) || 0,
      firstAttemptAt: existing?.firstAttemptAt || updatedAt,
      lastAttemptAt: updatedAt,
    }, updatedAt);
    attempts.push(next);
    const sorted = sortedAttempts(attempts);
    writeJsonFile(attemptsPath, {
      schemaVersion: LEASE_SCHEMA_VERSION,
      updatedAt,
      attempts: sorted,
    });
    return {
      attemptsPath,
      attempt: next,
      attempts: sorted,
      maxAttempts: parseMaxGateAttempts(maxAttempts),
      parked: false,
    };
  });
}

export function upsertMergeLeaseWaiter(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return upsertMergeLeaseWaiterWithinRepositoryState(...args);
  });
}

function upsertMergeLeaseWaiterWithinRepositoryState({
  rootDir,
  repo,
  base,
  pr,
  head,
  holderPid,
  holderHost,
  acquisitionPid,
  deadlineSeconds,
  waiterId = `mw_${randomUUID()}`,
  arrivedAt,
  updatedAt,
  attempt = 1,
  priority,
  prBody,
  effectiveDeadlineSeconds,
  pidAliveFn = pidIsLive,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  return withWaiterMutationLock({ rootDir, repo, base }, () => {
    const waitersPath = mergeLeaseWaitersFilePath(rootDir, { repo, base });
    const now = updatedAt || arrivedAt || isoNow();
    const doc = readWaiterDoc(waitersPath);
    const existing = doc.waiters.find((w) => w.waiterId === waiterId && !waiterExpired(w, now)
      && !waiterProcessDead(w, holderHost || hostname(), pidAliveFn));
    const attempts = readMergeLeaseAttempts(rootDir, { repo, base });
    const arrival = priority === 'daemon' ? null : closerArrival(attempts, pr, now);
    const retry = attempts
      .find(r => Number(r.pr) === Number(pr) && r.head === head && !attemptExpired(r, now));
    if (priority === 'daemon' && DAEMON_BASE_HOLD_REASONS.has(retry?.noMergeReason)
      && Date.parse(retry.nextEligibleAt) > Date.parse(now)) {
      return { waitersPath, waiter: null, waiters: doc.waiters, retry };
    }
    const notBefore = priority === 'daemon' ? retry?.nextEligibleAt || existing?.notBefore
      : [retry?.nextEligibleAt, arrival?.nextEligibleAt, existing?.notBefore]
        .filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
    const nextWaiter = {
      repo,
      base,
      pr: normalizeHolderPr(pr, 'pr'),
      head: String(head || ''),
      waiterId,
      // A same-millisecond refresh must invalidate an earlier snapshot too.
      ...(priority === 'daemon' ? { priority, registrationId: randomUUID() } : {}),
      deployIncident: prBody === undefined ? existing?.deployIncident === true : hasDeployIncidentMarker(prBody),
      ...(notBefore ? { notBefore } : {}),
      arrivedAt: arrival?.queueArrivedAt || existing?.arrivedAt || arrivedAt || now,
      // A restored FIFO timestamp must not consume the new invocation's wait budget.
      ...((existing?.registeredAt || arrival) ? { registeredAt: existing?.registeredAt || now } : {}),
      updatedAt: now,
      attempt: Number.isFinite(Number(attempt)) ? Number(attempt) : 1,
      holderPid: normalizeHolderPid(holderPid),
      holderHost: holderHost || hostname(),
      ...(acquisitionPid != null ? { acquisitionPid: normalizeHolderPid(acquisitionPid) } : {}),
      deadlineSeconds: effectiveDeadlineSeconds ?? (priority === 'daemon' && deadlineSeconds == null
        ? daemonMergeReservationSeconds()
        : loadAwareTimeoutSeconds(parseDeadlineSeconds(deadlineSeconds ?? process.env.AMG_LEASE_DEADLINE_SECONDS), { maxSeconds: Infinity })),
    };
    const waiters = retry?.parkedReason ? doc.waiters.filter(w => w.waiterId !== waiterId) : existing
      ? doc.waiters.map((w) => w.waiterId === waiterId ? nextWaiter : w)
      : [...doc.waiters.filter((w) => w.waiterId !== waiterId), nextWaiter];
    writeJsonFile(waitersPath, waiterFileDoc(waiters, now));
    return { waitersPath, waiter: nextWaiter, waiters: sortWaiters(waiters) };
  });
}

export function removeMergeLeaseWaiter(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return removeMergeLeaseWaiterWithinRepositoryState(...args);
  });
}

function removeMergeLeaseWaiterWithinRepositoryState({
  rootDir,
  repo,
  base,
  waiterId,
  updatedAt,
  expectedAcquisition,
  expectedWaiter,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  if (!waiterId) return { removed: false, waiters: readMergeLeaseWaiters(rootDir, { repo, base }) };
  return withWaiterMutationLock({ rootDir, repo, base }, () => {
    const waitersPath = mergeLeaseWaitersFilePath(rootDir, { repo, base });
    const doc = readWaiterDoc(waitersPath);
    const waiters = doc.waiters.filter((w) => w.waiterId !== waiterId
      || (expectedWaiter && !isDeepStrictEqual(w, expectedWaiter))
      || (expectedAcquisition && (w.acquisitionPid !== expectedAcquisition.pid
        || w.holderHost !== expectedAcquisition.host)));
    const removed = waiters.length !== doc.waiters.length;
    if (removed || (!expectedWaiter && doc.waiters.length > 0)) {
      writeJsonFile(waitersPath, waiterFileDoc(waiters, updatedAt || isoNow()));
    }
    return { removed, waitersPath, waiters: sortWaiters(waiters) };
  });
}

// Snapshot independently of reviewed_prs: a terminal mirror row no longer
// enters candidate evaluation, and a concurrent refresh must survive until
// another live-state verification on a later poll.
export function readDaemonMergeLeaseWaiters({ rootDir } = {}) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) {
    throw new Error('merge lease: rootDir must be a non-empty string');
  }
  return withRepositoryStateRead(rootDir, () => {
    const dir = join(rootDir, ...LEASE_DIR_SEGMENTS);
    let names;
    try { names = readdirSync(dir); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return names.filter(name => name.endsWith('.waiters.json')).flatMap(name =>
      readWaiterDoc(join(dir, name)).waiters.filter(w =>
        w.priority === 'daemon' && /^[^/]+\/[^/]+$/.test(w.repo || '')
        && typeof w.base === 'string' && w.base.length > 0
        && Number.isSafeInteger(w.pr) && w.pr > 0 && FULL_SHA_RE.test(w.head || '')
        && w.waiterId === daemonMergeWaiterId(w.pr, w.head)
        && mergeLeaseWaitersFilePath(rootDir, { repo: w.repo, base: w.base }) === join(dir, name)));
  });
}

export function inspectMergeLease(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return inspectMergeLeaseWithinRepositoryState(...args);
  });
}

function mergeLeaseHolderObservation(lease, { inspectedAt, currentHost, pidAliveFn, captureProcessImpl }) {
  const ageSeconds = lease ? ageSecondsFrom(lease.acquiredAt, inspectedAt) : null;
  const deadlineSeconds = lease?.deadlineSeconds ?? defaultDeadlineSeconds();
  const pastDeadline = ageSeconds !== null && ageSeconds >= deadlineSeconds;
  const holderLiveness = leaseHolderLiveness({ pid: lease?.holderPid, host: lease?.holderHost,
    startedAt: lease?.holderStartedAt, acquiredAt: lease?.acquiredAt },
  { host: currentHost, isProcessAlive: pidAliveFn, captureProcessImpl });
  return { ageSeconds, deadlineSeconds, pastDeadline, holderLiveness };
}

function mergeLeaseReclaimReason(lease, observation, currentHost) {
  if (lease.holderHost === currentHost) {
    return observation.holderLiveness === 'dead' ? 'dead-holder-pid' : null;
  }
  return observation.pastDeadline ? 'past-deadline' : null;
}

function readReviewClaimLease(path) {
  try { return readJsonFile(path); }
  catch (cause) {
    throw Object.assign(new Error('Merge lease state is unreadable', { cause }),
      { code: 'MERGE_LEASE_STATE_UNAVAILABLE' });
  }
}

function sameReviewSubject(lease, { repo, base, prNumber, headSha }) {
  return lease?.repo === repo && lease.base === base
    && Number(lease.holderPr) === Number(prNumber)
    && String(lease.holderHead || '').toLowerCase() === headSha.toLowerCase();
}

function withReviewClaimLeaseObservation({
  rootDir, repo, base, prNumber, headSha, now,
  pidAliveFn = pidIsLive, captureProcessImpl = captureCloserProcessSync,
}, run) {
  if (!base) return { reason: 'merge-lease-base-unavailable' };
  try {
    return withRepositoryStateRead(rootDir, () => {
      ({ repo } = canonicalRepositoryArguments(rootDir, { repo }));
      const identity = { repo, base, prNumber, headSha };
      const leasePath = mergeLeaseFilePathWithinRepositoryState(rootDir, identity);
      const lease = readReviewClaimLease(leasePath);
      const currentHost = hostname();
      // Process probes must run before taking the short per-base mutation lock.
      const retained = sameReviewSubject(lease, identity)
        && !mergeLeaseReclaimReason(lease, mergeLeaseHolderObservation(lease, {
          inspectedAt: now || isoNow(), currentHost, pidAliveFn, captureProcessImpl,
        }), currentHost);
      return run({ leasePath, lease, identity, retained });
    });
  } catch (error) {
    if (!['REPOSITORY_STATE_BUSY', 'MERGE_LEASE_STATE_UNAVAILABLE'].includes(error.code)) throw error;
    console.warn(`[merge-lease] Deferring review claim for ${repo}#${prNumber}: merge-lease-state-unavailable (${error.code})`);
    return { reason: 'merge-lease-state-unavailable' };
  }
}

// A cheap scheduling hint: no waiter/attempt reads and no mutation lock.
// Admission must still use withMergeLeaseReviewClaim for the authoritative CAS.
export function inspectMergeLeaseReviewCustody(options) {
  return withReviewClaimLeaseObservation(options,
    ({ retained }) => ({ reason: retained ? 'native-merge-custody' : null }));
}

// The SQLite claim must commit before this lock is released. Native lease
// acquisition takes the same lock before publishing its holder, so a lease
// granted second observes the committed claim in its under-lease owner check.
export function withMergeLeaseReviewClaim(options, claim) {
  return withReviewClaimLeaseObservation(options, ({ leasePath, lease: observed, identity, retained }) => {
    const locked = withMutationLock(leasePath, () => {
      const lease = readReviewClaimLease(leasePath);
      if (sameReviewSubject(lease, identity)
        && (retained || !isDeepStrictEqual(lease, observed))) {
        // A changed holder cannot borrow an earlier holder's death proof.
        return claim('native-merge-custody');
      }
      return claim(null);
    });
    return locked.acquired ? locked.value : { reason: 'merge-lease-mutation-busy' };
  });
}

function inspectMergeLeaseWithinRepositoryState({
  rootDir,
  repo,
  base,
  now,
  host,
  pidAliveFn = pidIsLive,
  captureProcessImpl = captureCloserProcessSync,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  const leasePath = mergeLeaseFilePath(rootDir, { repo, base });
  const waitersPath = mergeLeaseWaitersFilePath(rootDir, { repo, base });
  const inspectedAt = now || isoNow();
  const currentHost = host || hostname();
  const lease = readJsonFile(leasePath, null);
  const waiters = readWaiterDoc(waitersPath).waiters;
  const attempts = readMergeLeaseAttempts(rootDir, { repo, base });
  const observation = mergeLeaseHolderObservation(lease, {
    inspectedAt, currentHost, pidAliveFn, captureProcessImpl,
  });
  const sameHost = lease ? lease.holderHost === currentHost : false;
  const holderPidLive = lease && sameHost ? observation.holderLiveness === 'dead' ? false
    : Boolean(pidAliveFn(lease.holderPid)) : null;
  return {
    key: deriveLeaseKey({ repo, base }).key,
    leasePath,
    waitersPath,
    holder: lease,
    lease,
    exists: Boolean(lease),
    ...observation,
    holderPidLive,
    waiters,
    attempts,
    inspectedAt,
  };
}

export function acquireMergeLease(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return acquireMergeLeaseWithinRepositoryState(...args);
  });
}

function acquireMergeLeaseWithinRepositoryState({
  rootDir,
  repo,
  base,
  holderPr,
  holderHead,
  holderPid,
  holderHost,
  holderProcessGroup,
  deadlineSeconds,
  leaseId: suppliedLeaseId,
  now,
  waiterId,
  registerWaiter = false,
  waiterPriority,
  prBody,
  waiterDeadlineSeconds,
  acquisitionPid,
  attempt = 1,
  pidAliveFn = pidIsLive,
  captureProcessImpl = captureCloserProcessSync,
  onWaiterRegistered,
  _afterHolderWrite,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  const leasePath = mergeLeaseFilePath(rootDir, { repo, base });
  const acquiredAt = now || isoNow();
  let waiter = null;
  let reclaim = null;
  // Refuse a known parked generation before creating a waiter or waiting on a
  // foreign holder. The locked admission below still rechecks after contention.
  const prior = readMergeLeaseAttempts(rootDir, { repo, base })
    .find(r => Number(r.pr) === Number(holderPr) && r.head === holderHead && !attemptExpired(r, acquiredAt));
  if (prior?.parkedReason) {
    return { acquired: false, leasePath, waiter, parked: true, reason: prior.parkedReason, retry: prior };
  }

  if (registerWaiter) {
    const registered = upsertMergeLeaseWaiter({
      rootDir,
      repo,
      base,
      pr: holderPr,
      head: holderHead,
      waiterId,
      arrivedAt: acquiredAt,
      updatedAt: acquiredAt,
      attempt,
      holderPid,
      holderHost,
      deadlineSeconds,
      priority: waiterPriority,
      prBody,
      effectiveDeadlineSeconds: waiterDeadlineSeconds,
      acquisitionPid,
      pidAliveFn,
    });
    if (registered.retry) {
      return { acquired: false, leasePath, waiter, reason: 'no-merge-backoff', retry: registered.retry };
    }
    waiter = registered.waiter;
    // Hand off the durable snapshot before holder reads or writes can fail.
    onWaiterRegistered?.(waiter);
  }

  const existingLease = readJsonFile(leasePath, null);
  if (existingLease) {
    reclaim = reclaimIfStale({
      rootDir,
      repo,
      base,
      now: acquiredAt,
      host: holderHost,
      pidAliveFn,
      captureProcessImpl,
    });
    if (!reclaim.reclaimed) {
      const { waiters } = withWaiterMutationLock({ rootDir, repo, base }, () =>
        pruneMergeLeaseWaitersUnlocked({ rootDir, repo, base, now: acquiredAt, host: holderHost, pidAliveFn }));
      return { acquired: false, leasePath, lease: existingLease, existingLease, waiter, reclaim,
        queuePosition: waiterQueuePosition(waiters, waiter, acquiredAt) };
    }
  }

  // Serialize queue selection, holder creation and served-waiter removal.
  // A second lock acquisition could strand the served priority reservation.
  const result = withWaiterMutationLock({ rootDir, repo, base }, () => {
    const waiterState = pruneMergeLeaseWaitersUnlocked({
      rootDir,
      repo,
      base,
      now: acquiredAt,
      host: holderHost,
      pidAliveFn,
    });
    const attempts = readMergeLeaseAttempts(rootDir, { repo, base });
    const arrival = waiterPriority === 'daemon' ? null : closerArrival(attempts, holderPr, acquiredAt);
    const retry = attempts
      .find(r => Number(r.pr) === Number(holderPr) && r.head === holderHead && !attemptExpired(r, acquiredAt));
    if (retry?.parkedReason || Date.parse(retry?.nextEligibleAt) > Date.parse(acquiredAt)
      || Date.parse(arrival?.nextEligibleAt) > Date.parse(acquiredAt)) {
      return { acquired: false, leasePath, waiter, parked: Boolean(retry?.parkedReason),
        reason: retry?.parkedReason || 'no-merge-backoff', retry: retry || arrival };
    }
    const waiters = waiterState.waiters;
    const readyWaiters = waiters.filter(w => waiterReady(w, acquiredAt));
    if (readyWaiters.length > 0) {
      if (!waiter?.waiterId) {
        return { acquired: false, leasePath, lease: null, existingLease: null, waiters, prunedWaiters: waiterState.pruned };
      }
      if (readyWaiters[0]?.waiterId !== waiter.waiterId) {
        return { acquired: false, leasePath, lease: null, existingLease: null, waiter, waiters,
          queuePosition: waiterQueuePosition(waiters, waiter, acquiredAt), prunedWaiters: waiterState.pruned };
      }
    }

    const lease = {
      schemaVersion: LEASE_SCHEMA_VERSION,
      repo,
      base,
      leaseId: suppliedLeaseId || leaseId(),
      holderPr: normalizeHolderPr(holderPr),
      holderHead: String(holderHead || ''),
      holderRole: waiterPriority === 'daemon' ? 'daemon' : 'closer',
      ...(waiter ? { waiter } : {}),
      holderPid: normalizeHolderPid(holderPid),
      holderStartedAt: (!holderHost || holderHost === hostname())
        ? captureProcessImpl(normalizeHolderPid(holderPid))?.startedAt || null : null,
      holderHost: holderHost || hostname(),
      ...(holderProcessGroup != null ? { holderProcessGroup: Number(holderProcessGroup) } : {}),
      acquiredAt,
      deadlineSeconds: loadAwareTimeoutSeconds(parseDeadlineSeconds(deadlineSeconds ?? process.env.AMG_LEASE_DEADLINE_SECONDS), { maxSeconds: Infinity }),
      updatedAt: acquiredAt,
    };

    try {
      writeFileAtomic(leasePath, `${JSON.stringify(lease, null, 2)}\n`, {
        mode: LEASE_FILE_MODE,
        overwrite: false,
      });
    } catch (err) {
      if (err?.code === 'EEXIST') {
        const beat = readJsonFile(leasePath, null);
        return { acquired: false, leasePath, lease: beat, existingLease: beat, waiter,
          queuePosition: waiterQueuePosition(waiters, waiter, acquiredAt) };
      }
      throw err;
    }

    try {
      appendLeaseHistory(rootDir, lease, 'grant', acquiredAt, reclaim?.reclaimed ? `reclaimed:${reclaim.reason}` : 'queue-grant');
    } catch (err) {
      rmSync(leasePath, { force: true });
      throw err;
    }
    if (waiter?.waiterId) {
      try {
        writeJsonFile(mergeLeaseWaitersFilePath(rootDir, { repo, base }),
          waiterFileDoc(waiters.filter((w) => w.waiterId !== waiter.waiterId), acquiredAt));
      } catch (err) {
        // Do not leave an unreported holder if persisting waiter removal fails.
        // The mutation lock still fences this newly created holder.
        appendLeaseHistory(rootDir, lease, 'release', acquiredAt, 'waiter-removal-failed');
        rmSync(leasePath, { force: true });
        throw err;
      }
    }
    return { acquired: true, leasePath, lease, waiter, prunedWaiters: waiterState.pruned, reclaim };
  });
  if (result.acquired && typeof _afterHolderWrite === 'function') _afterHolderWrite(result);
  return result;
}

// Called only under the per-base holder/waiter lock, then the attempt lock.
// Retry state survives waiter withdrawal, process restarts and new CLI IDs.
function recordNoMergeRelease(rootDir, lease, at, reason, { chargeable = true, refund = false, requeueDaemonWaiter = true } = {}) {
  const { repo, base } = lease;
  let attemptPrune = { removed: false };
  const retry = withAttemptMutationLockOnly({ rootDir, repo, base }, () => {
    const path = mergeLeaseAttemptsFilePath(rootDir, { repo, base });
    const doc = readAttemptDoc(path);
    const previous = doc.attempts.find(r => Number(r.pr) === lease.holderPr
      && r.head === lease.holderHead && !attemptExpired(r, at));
    if (previous?.noMergeLeaseId === lease.leaseId) return previous;
    const noMergeReleases = (previous?.noMergeReleases || 0) + 1;
    const consecutiveNoMergeReleases = chargeable ? (previous?.consecutiveNoMergeReleases || 0) + 1 : 0;
    const parkedReason = previous?.parkedReason || (consecutiveNoMergeReleases >= parseMaxGateAttempts(process.env.AMG_MAX_GATE_ATTEMPTS)
      ? 'repeated-no-merge-release' : null);
    const backoffMs = loadAwareTimeoutMs(Math.min(WATCHER_POLL_INTERVAL_MS,
      1000 * 2 ** Math.min(noMergeReleases - 1, 20)));
    const isCloser = lease.holderRole !== 'daemon' && lease.waiter?.priority !== 'daemon';
    const arrival = closerArrival(doc.attempts, lease.holderPr, at);
    const next = normalizeAttemptRecord({ ...previous, pr: lease.holderPr, head: lease.holderHead,
      ...(refund && previous ? { attempts: Math.max(0, (Number(previous.attempts) || 0) - 1),
        retryable: (Number(previous.retryable) || 0) + 1 } : {}),
      noMergeLeaseId: lease.leaseId, noMergeReleases, consecutiveNoMergeReleases, noMergeReason: reason, parkedReason,
      reenteredAt: at, nextEligibleAt: new Date(Date.parse(at) + backoffMs).toISOString(),
      lastAttemptAt: at }, at);
    if (isCloser && !parkedReason) {
      next.queueArrivedAt = lease.waiter?.arrivedAt || arrival?.queueArrivedAt || lease.acquiredAt;
      next.queueArrivalExpiresAt = new Date(Date.parse(next.nextEligibleAt) + WATCHER_POLL_INTERVAL_MS).toISOString();
    } else if (!parkedReason && arrival && arrival === previous) {
      // A daemon keeps same-head closer memory without renewing its deadline.
      next.queueArrivalExpiresAt = closerArrivalExpiry(previous);
    } else {
      delete next.queueArrivedAt;
      delete next.queueArrivalExpiresAt;
    }
    const attempts = sortedAttempts([
      ...(isCloser || parkedReason ? clearCloserArrivals(doc.attempts, lease.holderPr) : doc.attempts)
        .filter(r => Number(r.pr) !== lease.holderPr || r.head !== lease.holderHead), next,
    ]);
    // Refund and release identity commit together. A failed history/waiter write
    // can retry this lease without refunding a second time.
    writeJsonFile(path, { ...doc, updatedAt: at, attempts });
    attemptPrune = { removed: refund && Boolean(previous), attempts };
    return next;
  });
  const daemonHolder = lease.waiter?.priority === 'daemon';
  // Grant already removed the served reservation. Cancellation does not
  // register it again.
  if (daemonHolder && !requeueDaemonWaiter) return { retry, attemptPrune };
  const path = mergeLeaseWaitersFilePath(rootDir, { repo, base });
  const currentWaiters = readWaiterDoc(path).waiters;
  if (daemonHolder && DAEMON_BASE_HOLD_REASONS.has(reason)) {
    // A registration made since grant keeps its FIFO arrival and deadline,
    // but must yield to ready contenders during this head's backoff.
    let changed = false;
    const delayedWaiters = currentWaiters.map(waiter => {
      if (waiter.priority !== 'daemon' || Number(waiter.pr) !== lease.holderPr
        || waiter.head !== lease.holderHead
        || Date.parse(waiter.notBefore) >= Date.parse(retry.nextEligibleAt)) return waiter;
      changed = true;
      return { ...waiter, notBefore: retry.nextEligibleAt };
    });
    if (changed) writeJsonFile(path, waiterFileDoc(delayedWaiters, at));
    return { retry, attemptPrune };
  }
  const waiters = currentWaiters.filter(w => Number(w.pr) !== lease.holderPr || w.head !== lease.holderHead);
  let requeuedWaiter;
  if (!retry.parkedReason && lease.waiter?.priority === 'daemon') {
    requeuedWaiter = { ...lease.waiter, arrivedAt: at, updatedAt: at, attempt: 1,
      notBefore: retry.nextEligibleAt };
    waiters.push(requeuedWaiter);
  }
  writeJsonFile(path, waiterFileDoc(waiters, at));
  appendLeaseHistory(rootDir, lease, retry.parkedReason ? 'park' : 'requeue', at, `re-queued after no-merge release: ${reason}`);
  return { retry, attemptPrune, requeuedWaiter };
}

// These outcomes can occur after a successful predicate. Recognize them at
// the store boundary too, so a caller cannot accidentally charge base churn
// by using an ordinary release instead of --retryable-abort.
const RETRYABLE_MERGE_OUTCOMES = new Set([
  'base-advanced', 'base-advanced-during-server-rebase', 'server-rebase-conflict',
  'rebase-conflict', 'retry-base-not-contained', 'lane-busy',
  'lease-contention', 'merge-lease-timeout',
]);

export function releaseMergeLease(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return releaseMergeLeaseWithinRepositoryState(...args);
  });
}

// A confirmed terminal PR needs local closeout, never a PR-bound dispatch.
// Preserve every generation fence; a different PR in the lane is untouched.
export function readMergeLeaseHolders({ rootDir, repo, prNumber } = {}) {
  if (repo) ({ repo } = canonicalRepositoryArguments(rootDir, { repo }));
  let names;
  try { names = readdirSync(join(rootDir, ...LEASE_DIR_SEGMENTS)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const leases = [];
  for (const name of names) {
    if (!name.endsWith('.json') || /\.(waiters|attempts)\.json$/.test(name)) continue;
    const lease = readJsonFile(join(rootDir, ...LEASE_DIR_SEGMENTS, name), null);
    if (!lease?.repo || !lease.leaseId || (repo && lease.repo !== repo)
      || (prNumber != null && Number(lease.holderPr) !== Number(prNumber))) continue;
    leases.push(lease);
  }
  return leases;
}

export function releaseMergedPrMergeLeases({ rootDir, repo, prNumber, now } = {}) {
  let complete = true;
  for (const lease of readMergeLeaseHolders({ rootDir, repo, prNumber })) {
    const result = releaseMergeLease({ rootDir, repo: lease.repo || repo, base: lease.base,
      leaseId: lease.leaseId, holderPr: lease.holderPr, holderHead: lease.holderHead,
      acquiredAt: lease.acquiredAt, now, merged: true, reason: 'holder-pr-merged' });
    if (!result.released) complete = false;
  }
  return complete;
}

function releaseMergeLeaseWithinRepositoryState({
  rootDir,
  repo,
  base,
  leaseId: id,
  holderPr,
  holderHead,
  acquiredAt,
  now,
  historyEvent = 'release',
  reason = 'holder-release',
  merged = false,
  terminal = false,
  yielded = false,
  requeueDaemonWaiter = true,
  requestWatcherWakeImpl = requestWatcherWake,
  _afterFenceRead,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  const leasePath = mergeLeaseFilePath(rootDir, { repo, base });
  const lease = readJsonFile(leasePath, null);
  const matched = holderMatches(lease, { leaseId: id, holderPr, holderHead, acquiredAt });
  if (!matched) {
    return { released: false, leasePath, existingLease: lease };
  }
  // Test-only race injection hook used to prove the second fence read below.
  if (typeof _afterFenceRead === 'function') _afterFenceRead({ leasePath, lease });
  const locked = withMutationLock(leasePath, () => {
    const currentLease = readJsonFile(leasePath, null);
    const currentMatched = holderMatches(currentLease, {
      leaseId: id,
      holderPr,
      holderHead,
      acquiredAt,
    });
    if (!currentMatched) {
      return { released: false, leasePath, existingLease: currentLease };
    }
    const releasedAt = now || isoNow();
    let retry = null;
    let requeuedWaiter;
    const terminalRelease = merged || terminal || /^holder-pr-(merged|closed)$/.test(reason);
    if (terminalRelease) {
      const path = mergeLeaseAttemptsFilePath(rootDir, { repo, base });
      if (readAttemptDoc(path).attempts.some(r => Number(r.pr) === currentLease.holderPr && r.queueArrivedAt)) {
        try {
          withAttemptMutationLockOnly({ rootDir, repo, base }, () => {
            const doc = readAttemptDoc(path);
            writeJsonFile(path, { ...doc, updatedAt: releasedAt,
              attempts: clearCloserArrivals(doc.attempts, currentLease.holderPr) });
          });
        } catch (err) {
          if (!isMutationLockBusyError(err)) throw err;
          return { released: false, leasePath, existingLease: currentLease, reason: 'mutation-lock-busy' };
        }
      }
    }
    if (historyEvent === 'release' && !terminalRelease) {
      try { ({ retry, requeuedWaiter } = recordNoMergeRelease(rootDir, currentLease, releasedAt, reason, { chargeable: !yielded && !RETRYABLE_MERGE_OUTCOMES.has(reason),
        refund: yielded || RETRYABLE_MERGE_OUTCOMES.has(reason), requeueDaemonWaiter })); }
      catch (err) {
        if (!isMutationLockBusyError(err)) throw err;
        return { released: false, leasePath, existingLease: currentLease, reason: 'mutation-lock-busy' };
      }
    }
    appendLeaseHistory(rootDir, currentLease, historyEvent, releasedAt, reason);
    rmSync(leasePath, { force: true });
    wakeDaemonWaiter({ rootDir, repo, base, now: now || isoNow(), requestWatcherWakeImpl });
    return { released: true, leasePath, lease: currentLease, retry,
      ...(requeuedWaiter ? { requeuedWaiter } : {}) };
  });
  if (!locked.acquired) {
    return { released: false, leasePath, existingLease: readJsonFile(leasePath, null), reason: 'mutation-lock-busy' };
  }
  return locked.value;
}

export function releaseMergeLeaseForRetryableAbort(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return releaseMergeLeaseForRetryableAbortWithinRepositoryState(...args);
  });
}

function releaseMergeLeaseForRetryableAbortWithinRepositoryState({
  rootDir,
  repo,
  base,
  leaseId: id,
  holderPr,
  holderHead,
  acquiredAt,
  retryableAbortReason = 'retryable-abort',
  requestWatcherWakeImpl = requestWatcherWake,
  now,
  _afterFenceRead,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  const leasePath = mergeLeaseFilePath(rootDir, { repo, base });
  const lease = readJsonFile(leasePath, null);
  const matched = holderMatches(lease, { leaseId: id, holderPr, holderHead, acquiredAt });
  if (!matched) {
    return { released: false, leasePath, existingLease: lease };
  }
  // Test-only race injection hook used to prove the second fence read below.
  if (typeof _afterFenceRead === 'function') _afterFenceRead({ leasePath, lease });
  const locked = withMutationLock(leasePath, () => {
    const currentLease = readJsonFile(leasePath, null);
    const currentMatched = holderMatches(currentLease, {
      leaseId: id,
      holderPr,
      holderHead,
      acquiredAt,
    });
    if (!currentMatched) {
      return { released: false, leasePath, existingLease: currentLease };
    }
    let attemptPrune, retry;
    try {
      ({ retry, attemptPrune } = recordNoMergeRelease(rootDir, currentLease, now || isoNow(),
        retryableAbortReason, { chargeable: false, refund: true }));
    } catch (err) {
      if (!isMutationLockBusyError(err)) throw err;
      return { released: false, leasePath, existingLease: currentLease, reason: 'mutation-lock-busy' };
    }
    appendLeaseHistory(rootDir, currentLease, 'release', now || isoNow(), retryableAbortReason);
    rmSync(leasePath, { force: true });
    wakeDaemonWaiter({ rootDir, repo, base, now: now || isoNow(), requestWatcherWakeImpl });
    return {
      released: true,
      leasePath,
      lease: currentLease,
      retry,
      retryableAbort: true,
      retryableAbortReason,
      attemptPrune,
    };
  });
  if (!locked.acquired) {
    return { released: false, leasePath, existingLease: readJsonFile(leasePath, null), reason: 'mutation-lock-busy' };
  }
  return locked.value;
}

export function renewMergeLease(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return renewMergeLeaseWithinRepositoryState(...args);
  });
}

function renewMergeLeaseWithinRepositoryState({
  rootDir,
  repo,
  base,
  leaseId: id,
  holderPr,
  holderHead,
  acquiredAt,
  now,
  _afterFenceRead,
} = {}) {
  validateIdentity({ rootDir, repo, base });
  const leasePath = mergeLeaseFilePath(rootDir, { repo, base });
  const lease = readJsonFile(leasePath, null);
  const matched = holderMatches(lease, { leaseId: id, holderPr, holderHead, acquiredAt });
  if (!matched) {
    return { renewed: false, leasePath, existingLease: lease };
  }
  // Test-only race injection hook used to prove the second fence read below.
  if (typeof _afterFenceRead === 'function') _afterFenceRead({ leasePath, lease });
  const locked = withMutationLock(leasePath, () => {
    const currentLease = readJsonFile(leasePath, null);
    const currentMatched = holderMatches(currentLease, {
      leaseId: id,
      holderPr,
      holderHead,
      acquiredAt,
    });
    if (!currentMatched) {
      return { renewed: false, leasePath, existingLease: currentLease };
    }
    const renewedAt = now || isoNow();
    const renewed = {
      ...currentLease,
      acquiredAt: renewedAt,
      updatedAt: renewedAt,
      previousAcquiredAt: currentLease.acquiredAt,
      grantedAt: currentLease.grantedAt || currentLease.acquiredAt,
    };
    appendLeaseHistory(rootDir, renewed, 'renew', renewedAt, 'holder-renewal');
    writeJsonFile(leasePath, renewed);
    return { renewed: true, leasePath, lease: renewed, previousLease: currentLease };
  });
  if (!locked.acquired) {
    return { renewed: false, leasePath, existingLease: readJsonFile(leasePath, null), reason: 'mutation-lock-busy' };
  }
  return locked.value;
}

export function reclaimIfStale(...args) {
  const root = args[0]?.rootDir;
  return withRepositoryStateRead(root, () => {
    args[0] = canonicalRepositoryArguments(root, args[0]);
    return reclaimIfStaleWithinRepositoryState(...args);
  });
}

function reclaimIfStaleWithinRepositoryState({
  rootDir,
  repo,
  base,
  now,
  host,
  pidAliveFn = pidIsLive,
  captureProcessImpl = captureCloserProcessSync,
} = {}) {
  const inspection = inspectMergeLeaseWithinRepositoryState({ rootDir, repo, base, now, host, pidAliveFn, captureProcessImpl });
  const lease = inspection.lease;
  if (!lease) {
    return { reclaimed: false, reason: 'absent', inspection };
  }

  const reason = mergeLeaseReclaimReason(lease, inspection, host || hostname());
  if (!reason) {
    return { reclaimed: false, reason: 'live-within-deadline', inspection };
  }

  const released = releaseMergeLease({
    rootDir,
    repo,
    base,
    leaseId: lease.leaseId,
    holderPr: lease.holderPr,
    holderHead: lease.holderHead,
    acquiredAt: lease.acquiredAt,
    now,
    historyEvent: reason === 'dead-holder-pid' ? 'steal' : 'expiry',
    reason,
  });
  if (!released.released) {
    return { reclaimed: false, reason: released.reason || 'identity-changed', inspection, release: released };
  }
  return {
    reclaimed: true,
    reason,
    inspection,
    release: released,
  };
}

function execFileToPromise(execFileImpl, file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const callback = (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    };
    const maybePromise = execFileImpl(file, args, options, callback);
    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.then(resolve, reject);
    }
  });
}

async function ghPrState({ repo, holderPr, execFileImpl, timeoutMs = loadAwareTimeoutMs(DEFAULT_GH_TIMEOUT_MS) }) {
  const runner = execFileImpl || execFileAsync;
  const options = {
    encoding: 'utf8',
    maxBuffer: DEFAULT_GH_MAX_BUFFER_BYTES,
    timeout: timeoutMs,
  };
  const result = runner === execFileAsync
    ? await meteredExecFile(runner, 'gh', ['pr', 'view', String(holderPr), '--repo', repo, '--json', 'state'], options)
    : await execFileToPromise(
      runner,
      'gh',
      ['pr', 'view', String(holderPr), '--repo', repo, '--json', 'state'],
      options,
    );
  const parsed = JSON.parse(String(result.stdout || '{}'));
  return String(parsed.state || '').toUpperCase();
}

async function reconcileMergeLeasesWithinRepositoryState({
  rootDir,
  repo,
  base,
  now,
  host,
  pidAliveFn = pidIsLive,
  execFileImpl,
} = {}) {
  const inspection = inspectMergeLeaseWithinRepositoryState({ rootDir, repo, base, now, host, pidAliveFn });
  const lease = inspection.lease;
  if (!lease) {
    return { reconciled: true, released: false, reason: 'absent', inspection };
  }

  const stale = reclaimIfStale({ rootDir, repo, base, now, host, pidAliveFn });
  if (stale.reclaimed) {
    return {
      reconciled: true,
      released: true,
      reason: stale.reason,
      inspection,
      reclaim: stale,
    };
  }
  if (stale.reason === 'identity-changed' || stale.reason === 'mutation-lock-busy') {
    return {
      reconciled: false,
      released: false,
      reason: stale.reason,
      inspection,
      reclaim: stale,
    };
  }

  const state = await ghPrState({ repo, holderPr: lease.holderPr, execFileImpl });
  if (state !== 'MERGED' && state !== 'CLOSED') {
    return {
      reconciled: true,
      released: false,
      reason: 'holder-pr-open',
      holderPrState: state,
      inspection,
    };
  }

  const released = releaseMergeLease({
    rootDir,
    repo,
    base,
    leaseId: lease.leaseId,
    holderPr: lease.holderPr,
    holderHead: lease.holderHead,
    acquiredAt: lease.acquiredAt,
    now,
    reason: `holder-pr-${state.toLowerCase()}`,
  });
  let attemptPrune = null;
  if (released.released) {
    try {
      attemptPrune = withAttemptMutationLock({ rootDir, repo, base }, () => removeAttemptRecordsUnlocked(
        mergeLeaseAttemptsFilePath(rootDir, { repo, base }),
        {
          pr: lease.holderPr,
          head: lease.holderHead,
          now: now || isoNow(),
        },
      ));
    } catch (err) {
      if (!isMutationLockBusyError(err)) throw err;
      attemptPrune = {
        removed: false,
        skipped: true,
        reason: 'attempt-mutation-lock-busy',
        error: String(err?.message || err),
      };
    }
  }
  return {
    reconciled: released.released,
    released: released.released,
    reason: released.released ? `holder-pr-${state.toLowerCase()}` : (released.reason || 'identity-changed'),
    holderPrState: state,
    inspection,
    release: released,
    attemptPrune,
  };
}

export const MERGE_LEASE_SCHEMA_VERSION = LEASE_SCHEMA_VERSION;
export const MERGE_LEASE_DEFAULT_DEADLINE_SECONDS = DEFAULT_DEADLINE_SECONDS;
export const MERGE_LEASE_DEFAULT_MAX_GATE_ATTEMPTS = DEFAULT_MAX_GATE_ATTEMPTS;
export const mergeLeaseMaxGateAttempts = () => parseMaxGateAttempts(process.env.AMG_MAX_GATE_ATTEMPTS);

export async function withDaemonMergeReservation(args = {}, ...rest) {
  return withRepositoryStateCycle(args.rootDir, () =>
    withDaemonMergeReservationWithinRepositoryState(canonicalRepositoryArguments(args.rootDir, args), ...rest));
}

export async function reconcileMergeLeases(args = {}, ...rest) {
  return withRepositoryStateCycle(args.rootDir, () =>
    reconcileMergeLeasesWithinRepositoryState(canonicalRepositoryArguments(args.rootDir, args), ...rest));
}

export async function assessMergeLeaseNeedsRevalidation(args = {}, ...rest) {
  return withRepositoryStateCycle(args.rootDir, () =>
    assessMergeLeaseNeedsRevalidationWithinRepositoryState(canonicalRepositoryArguments(args.rootDir, args), ...rest));
}
