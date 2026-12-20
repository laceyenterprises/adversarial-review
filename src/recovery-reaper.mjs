import { isPreReceiptIntent } from './ama/dispatch-record-read.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';
import { reconcileAmaCloserLeaseIntent, tryAcquireCloserIntentLock } from './ama/pre-receipt-intent.mjs';
import { abandonAmaCloserLease } from './ama/abandoned-closer-lease.mjs';
import { readMergeLeaseHolders, reclaimIfStale } from './ama/merge-lease.mjs';
/**
 * Startup + periodic stale-state reaper — offline-period & quota-outage
 * resilience for the adversarial-review pipeline.
 *
 * Two recovery gaps surface after a host outage (macOS upgrade + os-restart,
 * a GitHub rate-limit storm, or any window where the watcher is down long
 * enough that in-flight state is abandoned):
 *
 *   1. `reviewer_passes` rows left `status='running'` (ended_at NULL) when the
 *      watcher was killed mid-review. Nothing reaps them, so the PR's review
 *      cycle looks perpetually in-flight and never re-reviews (observed: 17h
 *      zombies after a watcher restart).
 *
 *   2. AMA closer leases left `status=pending|dispatched` with
 *      `terminalOutcome=null` when the closer dispatch died without
 *      reconciling. The per-head lease is duplicate-dispatch protection, so a
 *      never-reconciled lease blocks the closer from ever re-dispatching the
 *      merge for that head.
 *
 * Dispatched leases require launch liveness evidence before reclamation; unknown
 * launches retain ownership through the execution-limit fallback. Other state
 * uses config-driven age thresholds. The decision functions are pure so the gating
 * is unit-testable without a DB or filesystem.
 *
 * CLR-02 closed three compounding gaps that made this reclaimer a no-op in
 * practice (SEV `closer-lease-reaper-runs-only-at-watcher-startup`, 2026-08-26;
 * 11 of 11 non-terminal leases stale, every holder pid dead, 0 reclaimed):
 *
 *   a. The sweep only ever ran at watcher startup, so between restarts nothing
 *      reclaimed an orphaned lease. `createStaleStateReaperTicker` now drives
 *      the same sweep from the poll loop on a low-frequency tick.
 *
 *   b. The 6h floor was the only tier, so a lease whose holder was *provably*
 *      dead still waited six hours. `holderHost` + `isProcessAlive` now give a
 *      dead-holder-on-this-host tier at the same 30m the health surface pages
 *      at. LEASELIVE-01 keeps this tier for pending leases; dispatched leases
 *      require launch evidence and the shared unknown-liveness fallback.
 *
 *   c. Terminal leases were never retired, so a 250-entry/50-read bounded scan
 *      was spent on 50-day-old finished records instead of live ones.
 *      `selectPrunableCloserLeases` retires them behind a conservative age gate.
 *
 * @module recovery-reaper
 */

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  opendirSync,
  promises as fsPromises,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { resolveHqRoot } from './hq-root.mjs';
import { basename, dirname, join } from 'node:path';

import {
  AMA_CLOSER_REDISPATCH_BOUND,
  reconcileAmaCloserLeaseAsync,
  isTransientHqDispatchError,
  readAmaCloserDispatchRecord,
  updateAmaCloserDispatchRecord,
} from './ama/dispatch-closer.mjs';

import {
  isReclaimableDispatchedAmaCloserLease,
  isCurrentAmaCloserLease,
  abandonedAmaCloserLeaseOutcome,
  isAmaCloserPidAlive,
  readAmaCloserLease,
} from './ama/closer-lease.mjs';
import { readLaunchRequestStatusFromLedgerAsync } from './session-ledger-read-adapter.mjs';
import { amaCloserDispatchFilePath } from './ama/dispatch-record-read.mjs';

const HOUR_MS = 60 * 60 * 1000;
// Generic stale-state defaults; dispatched closer leases also require the
// shared launch-liveness predicate and its longer unknown-liveness fallback.
export const DEFAULT_STALE_RUNNING_REVIEWER_PASS_MS = 6 * HOUR_MS;
export const DEFAULT_STALE_CLOSER_LEASE_MS = 6 * HOUR_MS;
// Pending dead-holder tier. Deliberately equal to the health surface's
// `amaCloserLeaseMaxAgeMs` (30m) and to `AMA_CLOSER_DISPATCHED_LEASE_RECLAIM_AGE_MS`
// in ama/dispatch-closer.mjs, so detection and remediation stop disagreeing by
// 12x. Within the age-based fallback it applies only when `holderHost` names
// this host and the recorded pid is dead here. The driver first applies shared
// CLAIMPIDSTALE-01 abandonment to launch-less pending leases, including legacy
// hostless owners; the age tiers apply only to leases that rule leaves behind.
export const DEFAULT_DEAD_HOLDER_CLOSER_LEASE_MS = 30 * 60 * 1000;
// Terminal-lease retirement. 7d is the smallest age that restores full-coverage
// scanning on the observed host directory: 575 leases, 560 of them terminal with
// a resolved outcome, oldest 50.4d. Pruning at 7d retires 452 and leaves ~123 —
// back under DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT, so one pass sees the whole
// directory again. 14d would leave 279 and keep the scan a sampling problem.
export const DEFAULT_TERMINAL_CLOSER_LEASE_PRUNE_MS = 7 * 24 * HOUR_MS;
// Poll-loop cadence for the periodic sweep. Long relative to a poll interval:
// the sweep is recovery, not a hot path, and its own thresholds are 30m+.
export const DEFAULT_STALE_STATE_REAPER_INTERVAL_MS = 15 * 60 * 1000;
export const DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT = 250;
export const DEFAULT_CLOSER_LEASE_READ_LIMIT = 50;
// Avoid ledger reads for launches that have only just been dispatched.
export const DEFAULT_CLOSER_LEASE_PROBE_MIN_AGE_MS = 15_000;

const LEASE_DIR_SEGMENTS = ['data', 'ama-closer-leases'];
const REAPER_STATE_DIR_SEGMENTS = ['data', 'recovery-reaper'];
const CLOSER_LEASE_CURSOR_FILE = 'closer-lease-cursor.json';
const CLOSER_HOLDER_CURSOR_FILE = 'closer-holder-cursor.json';

function resolvePositiveMs(rawValue, fallbackMs) {
  if (rawValue == null || String(rawValue).trim() === '') return fallbackMs;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallbackMs;
  return Math.floor(parsed);
}

/**
 * Threshold (ms) past which a `status='running'` reviewer pass is treated as
 * an abandoned zombie. Env alias: `ADVERSARIAL_STALE_RUNNING_REVIEWER_PASS_MS`.
 */
export function resolveStaleRunningReviewerPassMs(env = process.env) {
  return loadAwareTimeoutMs(resolvePositiveMs(
    env.ADVERSARIAL_STALE_RUNNING_REVIEWER_PASS_MS,
    DEFAULT_STALE_RUNNING_REVIEWER_PASS_MS,
  ), { maxMs: Infinity });
}

/**
 * Threshold (ms) past which a non-terminal AMA closer lease is treated as a
 * dead/abandoned lease and released. Env alias:
 * `ADVERSARIAL_STALE_CLOSER_LEASE_MS`.
 */
export function resolveStaleCloserLeaseMs(env = process.env) {
  return loadAwareTimeoutMs(resolvePositiveMs(
    env.ADVERSARIAL_STALE_CLOSER_LEASE_MS,
    DEFAULT_STALE_CLOSER_LEASE_MS,
  ), { maxMs: Infinity });
}

/**
 * Threshold (ms) past which a non-terminal AMA closer lease whose holder is
 * *provably dead on this host* is released, without waiting for the full
 * `resolveStaleCloserLeaseMs` floor. Env alias:
 * `ADVERSARIAL_DEAD_HOLDER_CLOSER_LEASE_MS`.
 */
export function resolveDeadHolderCloserLeaseMs(env = process.env) {
  return loadAwareTimeoutMs(resolvePositiveMs(
    env.ADVERSARIAL_DEAD_HOLDER_CLOSER_LEASE_MS,
    DEFAULT_DEAD_HOLDER_CLOSER_LEASE_MS,
  ), { maxMs: Infinity });
}

/**
 * Age (ms) past which a finished (`status='terminal'` with a resolved
 * `terminalOutcome`) closer lease is deleted so the bounded scan is spent on
 * live records. `0` / `off` disables pruning entirely — this is deletion of
 * live-host state, so operators get an explicit kill switch. Env alias:
 * `ADVERSARIAL_TERMINAL_CLOSER_LEASE_PRUNE_MS`.
 */
export function resolveTerminalCloserLeasePruneMs(env = process.env) {
  const raw = env.ADVERSARIAL_TERMINAL_CLOSER_LEASE_PRUNE_MS;
  const normalized = raw == null ? '' : String(raw).trim().toLowerCase();
  if (normalized === '0' || normalized === 'off' || normalized === 'false') return 0;
  return resolvePositiveMs(raw, DEFAULT_TERMINAL_CLOSER_LEASE_PRUNE_MS);
}

/**
 * Minimum spacing (ms) between periodic stale-state sweeps driven from the
 * watcher poll loop. Env alias: `ADVERSARIAL_STALE_STATE_REAPER_INTERVAL_MS`.
 */
export function resolveStaleStateReaperIntervalMs(env = process.env) {
  return resolvePositiveMs(
    env.ADVERSARIAL_STALE_STATE_REAPER_INTERVAL_MS,
    DEFAULT_STALE_STATE_REAPER_INTERVAL_MS,
  );
}

export function resolveCloserLeaseEntryScanLimit(env = process.env) {
  return resolvePositiveMs(
    env.ADVERSARIAL_STALE_CLOSER_LEASE_ENTRY_SCAN_LIMIT,
    DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT,
  );
}

export function resolveCloserLeaseReadLimit(env = process.env) {
  return resolvePositiveMs(
    env.ADVERSARIAL_STALE_CLOSER_LEASE_READ_LIMIT,
    DEFAULT_CLOSER_LEASE_READ_LIMIT,
  );
}

function parseTimestampMs(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Pure — given reviewer_passes rows, return the subset that are stale zombies:
 * `status='running'`, no `ended_at`, and `started_at` older than `thresholdMs`.
 * Rows with an unparseable `started_at` are NOT reaped (fail safe: never reap
 * something we can't age).
 *
 * @param {Array<object>} rows
 * @param {{ now: (string|number|Date), thresholdMs: number }} opts
 * @returns {Array<object>}
 */
export function selectStaleRunningReviewerPasses(rows, { now, thresholdMs } = {}) {
  const nowMs = parseTimestampMs(now) ?? (now instanceof Date ? now.getTime() : Number(now));
  if (!Number.isFinite(nowMs) || !Number.isFinite(Number(thresholdMs))) return [];
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (String(row?.status || '') !== 'running') return false;
    if (row?.ended_at) return false;
    const startedMs = parseTimestampMs(row?.started_at);
    if (startedMs == null) return false;
    return nowMs - startedMs >= Number(thresholdMs);
  });
}

/**
 * Pure — is this lease's holder provably dead *on this host*?
 *
 * Three things must all hold, and any one of them being unknown answers `false`
 * (keep the lease in this age-based tier). The driver first applies shared
 * CLAIMPIDSTALE-01 abandonment to launch-less pending leases, including legacy
 * hostless owners. These age tiers apply only to what that rule leaves behind:
 *
 *   1. The lease names a host and it is this host. A pid read here says nothing
 *      about a process on another host, and pid namespaces collide. Hostless
 *      leases cannot use this short age tier; shared abandonment handles their
 *      dead owners before this fallback.
 *   2. `watcherPid` is a usable pid.
 *   3. `isProcessAlive(pid)` returns exactly `false`. A throw, or any non-false
 *      answer, is read as "still alive".
 */
function holderIsProvablyDeadHere(lease, { isProcessAlive, host }) {
  if (typeof isProcessAlive !== 'function') return false;
  const leaseHost = lease?.holderHost;
  if (!leaseHost || String(leaseHost) !== String(host)) return false;
  const pid = Number(lease?.watcherPid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return isProcessAlive(pid) === false;
  } catch {
    return false;
  }
}

/**
 * Dispatched leases first require the shared launch-liveness predicate; watcher
 * death cannot establish that a dispatched hammer is dead. Unknown launches use
 * the execution-limit fallback even when a shorter reaper threshold is supplied.
 *
 * Pure — given closer-lease records, return the subset to release: not yet
 * `terminal` and `terminalOutcome` still null. Pending leases use the existing
 * `thresholdMs` / dead-holder tiers; dispatched leases use launch evidence. A
 * lease still owned by this host's live watcher process (`watcherPid ===
 * livePid` and missing/same `holderHost`) is never released. Corrupt lease
 * files are also age-gated by file mtime so a concurrent non-atomic writer is
 * given time to finish before recovery unlinks the lease.
 *
 * Pending two-tier ageing (CLR-02). `thresholdMs` is the floor for a lease whose holder
 * we cannot prove dead — unknown host, unknown pid, or a pid that answers alive.
 * The driver first reconciles unresolved intents and terminalizes abandoned
 * launch-less pending leases, including hostless dead/reused owners without a
 * dispatch timeout. This selector only handles the remaining unfenced leases.
 * When `deadHolderThresholdMs` is supplied AND the lease is provably dead here
 * (see `holderIsProvablyDeadHere`), the shorter threshold applies instead. The
 * floor is never bypassed on a guess; it is bypassed only on positive evidence
 * that nothing is holding the lease.
 *
 * @param {Array<object>} leases  each `{ ...lease, _path }`
 * @param {{ now:any, thresholdMs:number, livePid?:number,
 *          deadHolderThresholdMs?:number, isProcessAlive?:function,
 *          captureProcessImpl?:function, host?:string }} opts
 * @returns {Array<object>}
 */
export function selectReleasableCloserLeases(leases, {
  now,
  thresholdMs,
  livePid = null,
  deadHolderThresholdMs = null,
  isProcessAlive = null,
  captureProcessImpl,
  host = null,
  isInterruptedInFlightDispatch = null,
  launchStatusProbes = new Map(),
} = {}) {
  const nowMs = parseTimestampMs(now) ?? (now instanceof Date ? now.getTime() : Number(now));
  if (!Number.isFinite(nowMs) || !Number.isFinite(Number(thresholdMs))) return [];
  const localHost = host ?? hostname();
  const deadHolderMs = Number(deadHolderThresholdMs);
  const deadHolderTierEnabled = Number.isFinite(deadHolderMs) && deadHolderMs > 0;
  return (Array.isArray(leases) ? leases : []).filter((lease) => {
    if (!lease) return false;
    if (lease._isCorrupt === true) {
      // A file we could not parse carries no holder identity, so the dead-holder
      // tier can never apply to it; the mtime floor stays its only gate.
      const mtimeMs = Number(lease.mtimeMs);
      return Number.isFinite(mtimeMs) && nowMs - mtimeMs >= Number(thresholdMs);
    }
    if (['terminal', 'handed-to-review'].includes(lease.status)) return false;
    if (lease.terminalOutcome != null) return false;
    if (
      livePid != null
      && Number(lease.watcherPid) === Number(livePid)
      && (!lease.holderHost || String(lease.holderHost) === String(localHost))
    ) return false;
    if (lease.status === 'dispatched') return isReclaimableDispatchedAmaCloserLease(lease, {
      now: nowMs, launchStatusProbe: launchStatusProbes.get(lease.lrqId) ?? null, fallbackAgeMs: thresholdMs,
    });
    if (lease.status === 'pending' && (!lease.holderHost || lease.holderHost === localHost)) {
      try {
        if ((isProcessAlive || isAmaCloserPidAlive)(lease.watcherPid) === true
          && abandonedAmaCloserLeaseOutcome(lease, {
            now: nowMs, host: localHost, livePid,
            isProcessAlive: () => true, captureProcessImpl,
          }) !== 'abandoned-holder-dead') return false;
      } catch { /* Unknown liveness keeps the existing age fallback. */ }
    }
    // Modern launch-less leases are handled by the shared abandonment rule in
    // the driver, including terminal evidence and mutation fencing.
    if (lease.status === 'pending' && !lease.lrqId && Number(lease.dispatchTimeoutMs) > 0
      && Number.isFinite(Date.parse(lease.acquiredAt))) return false;
    const stampMs = parseTimestampMs(lease.updatedAt) ?? parseTimestampMs(lease.acquiredAt);
    if (stampMs == null) return false;
    const ageMs = nowMs - stampMs;
    if (ageMs >= Number(thresholdMs)) return true;
    if (
      typeof isInterruptedInFlightDispatch === 'function'
      && isInterruptedInFlightDispatch(lease) === true
    ) return true;
    if (!deadHolderTierEnabled) return false;
    if (!holderIsProvablyDeadHere(lease, { isProcessAlive, host: localHost })) return false;
    return ageMs >= deadHolderMs;
  });
}

/**
 * Pure — given closer-lease records, return the subset to retire.
 *
 * A lease is duplicate-dispatch protection for one `(repo, pr, head)`. Once it
 * is `terminal` with a resolved `terminalOutcome` that job is over and the file
 * is pure cleanup debt — but the bounded scan still pays to read it, which is
 * how a 574-file directory that is 98% finished records starved reclamation of
 * the live ones.
 *
 * This deletes live-host state, so every gate fails closed:
 *   - never a lease that is not `terminal` (the reaper must not race a closer);
 *   - never a lease whose `terminalOutcome` is still null — `terminal` without
 *     an outcome is an unfinished reconciliation, not finished work;
 *   - never a corrupt record (we cannot know what it was);
 *   - never a record we cannot age;
 *   - and only past `pruneAfterMs`, which is days, not the reclaim thresholds.
 *
 * @param {Array<object>} leases  each `{ ...lease, _path }`
 * @param {{ now:any, pruneAfterMs:number }} opts
 * @returns {Array<object>}
 */
export function selectPrunableCloserLeases(leases, { now, pruneAfterMs } = {}) {
  const nowMs = parseTimestampMs(now) ?? (now instanceof Date ? now.getTime() : Number(now));
  const pruneMs = Number(pruneAfterMs);
  if (!Number.isFinite(nowMs) || !Number.isFinite(pruneMs) || pruneMs <= 0) return [];
  return (Array.isArray(leases) ? leases : []).filter((lease) => {
    if (!lease) return false;
    if (lease._isCorrupt === true) return false;
    if (String(lease.status || '') !== 'terminal') return false;
    if (lease.terminalOutcome == null) return false;
    const stampMs = parseTimestampMs(lease.completedAt)
      ?? parseTimestampMs(lease.updatedAt)
      ?? parseTimestampMs(lease.acquiredAt);
    if (stampMs == null) return false;
    return nowMs - stampMs >= pruneMs;
  });
}

/**
 * DB driver — reap stale `running` reviewer passes to `abandoned` so the PR's
 * review cycle is no longer wedged as in-flight. Operates on an open
 * better-sqlite3 handle (the watcher already holds one).
 *
 * @returns {{ reaped: number, passes: Array<object> }}
 */
export function reapStaleRunningReviewerPasses({
  db,
  now = new Date().toISOString(),
  thresholdMs = loadAwareTimeoutMs(DEFAULT_STALE_RUNNING_REVIEWER_PASS_MS, { maxMs: Infinity }),
  logger = console,
} = {}) {
  if (!db) return { reaped: 0, passes: [] };
  const candidates = db.prepare(
    `SELECT pass_id, repo, pr_number, attempt_number, pass_kind, started_at, status, ended_at
       FROM reviewer_passes
      WHERE status = 'running' AND ended_at IS NULL`,
  ).all();
  const stale = selectStaleRunningReviewerPasses(candidates, { now, thresholdMs });
  if (stale.length === 0) return { reaped: 0, passes: [] };
  const nowIso = parseTimestampMs(now) != null ? new Date(parseTimestampMs(now)).toISOString() : String(now);
  // Leave posted artifacts and claims without a proven session mismatch for poll-time settlement.
  const update = db.prepare(
    `UPDATE reviewer_passes AS pass
        SET status = 'abandoned', ended_at = ?
      WHERE pass_id = ? AND status = 'running' AND ended_at IS NULL
        AND COALESCE(TRIM(gh_comment_id), '') = ''
        AND NOT EXISTS (
          SELECT 1 FROM reviewed_prs AS pr
           WHERE pr.repo = pass.repo AND pr.pr_number = pass.pr_number
             AND pr.pr_state = 'open' AND pr.review_status = 'reviewing'
             AND NOT EXISTS (
               SELECT 1 FROM json_each(CASE WHEN json_valid(pass.metadata_json) THEN pass.metadata_json ELSE '{}' END)
                WHERE key = 'reviewerSessionUuid' AND type = 'text'
                  AND NULLIF(TRIM(value), '') <> NULLIF(TRIM(pr.reviewer_session_uuid), '')
             )
        )`,
  );
  const reapedPasses = [];
  for (const pass of stale) {
    const res = update.run(nowIso, pass.pass_id);
    if (res.changes > 0) {
      reapedPasses.push(pass);
      logger?.warn?.(
        `[reaper] abandoned stale running reviewer pass repo=${pass.repo} pr=${pass.pr_number} `
        + `pass_id=${pass.pass_id} started_at=${pass.started_at} (re-review unblocked)`,
      );
    }
  }
  return { reaped: reapedPasses.length, passes: reapedPasses };
}

function leaseDirPath(rootDir) {
  return join(rootDir, ...LEASE_DIR_SEGMENTS);
}

function closerLeaseCursorPath(rootDir, cursorFile = CLOSER_LEASE_CURSOR_FILE) {
  return join(rootDir, ...REAPER_STATE_DIR_SEGMENTS, cursorFile);
}

function readCloserLeaseCursor(rootDir, logger = console, cursorFile = CLOSER_LEASE_CURSOR_FILE) {
  try {
    const parsed = JSON.parse(readFileSync(closerLeaseCursorPath(rootDir, cursorFile), 'utf8'));
    if (
      parsed
      && typeof parsed === 'object'
      && (typeof parsed.lastEntryName === 'string' || parsed.lastEntryName === null)
    ) {
      const entriesSeen = Number(parsed.entriesSeen);
      return {
        lastEntryName: parsed.lastEntryName,
        entriesSeen: Number.isFinite(entriesSeen) && entriesSeen >= 0 ? Math.floor(entriesSeen) : 0,
      };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT' && !(err instanceof SyntaxError)) {
      logger?.error?.(`[reaper] failed to read closer lease cursor: ${err?.message || err}`);
    }
  }
  return { lastEntryName: null, entriesSeen: 0 };
}

function writeJsonAtomic(filePath, value) {
  const parentDir = dirname(filePath);
  mkdirSync(parentDir, { recursive: true });
  const tmpPath = join(
    parentDir,
    `.${basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  let fd = null;
  try {
    fd = openSync(tmpPath, 'wx', 0o640);
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd != null) {
      try {
        closeSync(fd);
      } catch {}
    }
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

function persistCloserLeaseCursor(rootDir, { lastEntryName, entriesSeen }, logger = console,
  cursorFile = CLOSER_LEASE_CURSOR_FILE) {
  if (!lastEntryName && !entriesSeen) return false;
  try {
    writeJsonAtomic(closerLeaseCursorPath(rootDir, cursorFile), {
      schemaVersion: 2,
      lastEntryName: lastEntryName || null,
      entriesSeen: Math.max(0, Math.floor(Number(entriesSeen) || 0)),
      updatedAt: new Date().toISOString(),
    });
    return true;
  } catch (err) {
    logger?.error?.(`[reaper] failed to persist closer lease cursor: ${err?.message || err}`);
    return false;
  }
}

function retainLexicallySmallest(names, name, limit) {
  if (limit <= 0) return;
  if (names.length < limit) {
    names.push(name);
    let index = names.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (names[parent] >= names[index]) break;
      [names[parent], names[index]] = [names[index], names[parent]];
      index = parent;
    }
    return;
  }
  if (name >= names[0]) return;
  names[0] = name;
  let index = 0;
  while (true) {
    const left = (index * 2) + 1;
    const right = left + 1;
    let largest = index;
    if (left < names.length && names[left] > names[largest]) largest = left;
    if (right < names.length && names[right] > names[largest]) largest = right;
    if (largest === index) break;
    [names[index], names[largest]] = [names[largest], names[index]];
    index = largest;
  }
}

function readDirectoryEntryNames(dir, {
  entryScanLimit = DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT,
  lastEntryName = null,
  opendirSyncImpl = opendirSync,
} = {}) {
  const limit = Math.max(0, Number(entryScanLimit) || 0);
  const namesAfterCursor = [];
  const namesAtStart = [];
  let skippedEntries = 0;
  let directoryReads = 0;
  let iterator = null;
  try {
    iterator = opendirSyncImpl(dir);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        names: [],
        scannedEntries: 0,
        skippedEntries: 0,
        directoryReads: 0,
        startOffset: 0,
        wrapped: false,
      };
    }
    throw err;
  }
  try {
    while (true) {
      directoryReads += 1;
      const entry = iterator.readSync();
      if (!entry) break;
      if (!lastEntryName || entry.name > lastEntryName) {
        retainLexicallySmallest(namesAfterCursor, entry.name, limit);
      } else {
        skippedEntries += 1;
      }
      if (lastEntryName) {
        retainLexicallySmallest(namesAtStart, entry.name, limit);
      }
    }
  } finally {
    iterator.closeSync?.();
  }
  const wrapped = Boolean(lastEntryName) && namesAfterCursor.length === 0;
  const names = (wrapped ? namesAtStart : namesAfterCursor).sort();
  const startOffset = wrapped ? 0 : skippedEntries;
  return {
    names,
    scannedEntries: names.length,
    skippedEntries: wrapped ? 0 : skippedEntries,
    directoryReads,
    startOffset,
    wrapped,
  };
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  const workerCount = Math.min(items.length, Math.max(1, Number(concurrency) || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function readLeaseRecords(rootDir, {
  logger = console,
  entryScanLimit = DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT,
  readLimit = DEFAULT_CLOSER_LEASE_READ_LIMIT,
  readConcurrency = 8,
  ignoreCursor = false,
  cursorFile = CLOSER_LEASE_CURSOR_FILE,
  opendirSyncImpl = opendirSync,
  readFileImpl = fsPromises.readFile,
  statImpl = fsPromises.stat,
} = {}) {
  const dir = leaseDirPath(rootDir);
  const cursor = ignoreCursor ? { lastEntryName: null } : readCloserLeaseCursor(rootDir, logger, cursorFile);
  const discovery = readDirectoryEntryNames(dir, {
    entryScanLimit,
    lastEntryName: cursor.lastEntryName,
    opendirSyncImpl,
  });
  const names = discovery.names;
  const records = [];
  const candidates = [];
  let lastEntryName = null;
  let lastSafeIndex = -1;
  let readLimitReached = false;
  const maxReads = Math.max(0, Number(readLimit) || 0);
  for (const [index, name] of names.entries()) {
    if (!name.endsWith('.json')) {
      lastEntryName = name;
      lastSafeIndex = index;
      continue;
    }
    if (candidates.length >= maxReads) {
      readLimitReached = true;
      break;
    }
    candidates.push({ index, name, path: join(dir, name) });
  }
  const outcomes = await mapWithConcurrency(candidates, readConcurrency, async ({ index, name, path }) => {
    try {
      const lease = JSON.parse(await readFileImpl(path, 'utf8'));
      return {
        index,
        name,
        record: lease && typeof lease === 'object' ? { ...lease, _path: path } : null,
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { index, name, record: null };
      } else if (err instanceof SyntaxError) {
        let mtimeMs = null;
        try {
          mtimeMs = (await statImpl(path)).mtimeMs;
        } catch {
          mtimeMs = null;
        }
        return {
          index,
          name,
          record: {
            _path: path,
            _isCorrupt: true,
            mtimeMs,
            status: 'corrupt',
            terminalOutcome: null,
            updatedAt: 0,
          },
        };
      }
      return { index, name, path, error: err, record: null };
    }
  });
  for (const outcome of outcomes) {
    if (outcome.record) records.push(outcome.record);
    if (outcome.error) {
      logger?.error?.(`[reaper] failed to read lease ${outcome.path}: ${outcome.error?.message || outcome.error}`);
    }
    // All selected reads settled, so cursor advancement remains ordered even
    // though I/O was concurrent. Persistent failures retry after one rotation.
    // A trailing lock sidecar may already have advanced the safe cursor. Do
    // not rewind it when the earlier JSON read completes.
    if (outcome.index > lastSafeIndex) {
      lastEntryName = outcome.name;
      lastSafeIndex = outcome.index;
    }
  }
  if (discovery.wrapped && names.length === 0) {
    lastEntryName = null;
    lastSafeIndex = -1;
  }
  const entriesSeen = lastSafeIndex >= 0 ? lastSafeIndex + 1 : 0;
  return {
    records,
    scannedEntries: discovery.scannedEntries,
    skippedEntries: discovery.skippedEntries,
    directoryReads: discovery.directoryReads,
    cursorEntriesSeen: entriesSeen,
    readRecords: candidates.length,
    cursorCanAdvance: readLimitReached || names.length > 0 || discovery.wrapped,
    lastEntryName,
  };
}

/**
 * Reset a closer's persisted redispatch budget when its lease is being
 * released because the prior failure was transient (rate limit / broker /
 * offline). Without this, a budget already exhausted *by* the outage stays
 * exhausted forever — `dispatch-retry-exhausted` — even after recovery.
 */
function resetTransientExhaustedCloserBudget(rootDir, lease, logger, intentLock) {
  const identity = { repo: lease.repo, prNumber: lease.prNumber, headSha: lease.headSha };
  let record;
  try {
    record = readAmaCloserDispatchRecord(rootDir, identity);
  } catch {
    return 'failed';
  }
  if (!record) return 'not-needed';
  if (isPreReceiptIntent(record)) return 'failed'; // Native intent reconciliation owns proof of no launch.
  const exhausted = Number(record.retryCount || 0) >= AMA_CLOSER_REDISPATCH_BOUND;
  if (!exhausted) return 'not-needed';
  const transient = record.lastFailureTransient === true
    || isTransientHqDispatchError({ message: String(record.lastError || '') });
  if (!transient) return 'not-needed';
  try {
    updateAmaCloserDispatchRecord(rootDir, identity, (current) => ({
      ...(current || {}),
      retryCount: 0,
      state: 'dispatch-budget-reset-transient',
      lastFailureTransient: false,
    }), { intentLock });
  } catch (err) {
    logger?.error?.(
      `[reaper] failed to reset transient-exhausted closer budget repo=${lease.repo} `
      + `pr=${lease.prNumber} head=${String(lease.headSha || '').slice(0, 12)}: ${err?.message || err}`,
    );
    return 'failed';
  }
  logger?.warn?.(
    `[reaper] reset transient-exhausted closer budget repo=${lease.repo} pr=${lease.prNumber} `
    + `head=${String(lease.headSha || '').slice(0, 12)} (prior failure was rate-limit/offline-class)`,
  );
  return 'reset';
}

/**
 * FS driver — release stale/dead AMA closer leases so the closer can
 * re-dispatch the merge for that head, reset any redispatch budget that a
 * transient outage exhausted, and retire finished leases so the bounded scan
 * keeps covering live ones.
 *
 * Release and prune share one read budget by construction: both decide from the
 * same already-read page, so bounding the directory costs no extra I/O.
 *
 * @returns {{ released: number, pruned: number, budgetsReset: number, leases: Array<object>, prunedLeases: Array<object>, scannedEntries: number, readRecords: number }}
 */
export async function reapStaleCloserLeases({
  rootDir,
  now = new Date().toISOString(),
  thresholdMs = loadAwareTimeoutMs(DEFAULT_STALE_CLOSER_LEASE_MS, { maxMs: Infinity }),
  deadHolderThresholdMs = loadAwareTimeoutMs(DEFAULT_DEAD_HOLDER_CLOSER_LEASE_MS, { maxMs: Infinity }),
  pruneAfterMs = DEFAULT_TERMINAL_CLOSER_LEASE_PRUNE_MS,
  livePid = (typeof process !== 'undefined' ? process.pid : null),
  isProcessAlive = null,
  host = null,
  entryScanLimit = DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT,
  readLimit = DEFAULT_CLOSER_LEASE_READ_LIMIT,
  readConcurrency = 8,
  opendirSyncImpl = opendirSync,
  readFileImpl = fsPromises.readFile,
  statImpl = fsPromises.stat,
  logger = console,
  readLaunchRequestStatusImpl = readLaunchRequestStatusFromLedgerAsync,
  closerLeaseReconciliationOptions = {},
  captureProcessImpl,
  preReceiptIntentOptions = {},
  phase = 'periodic',
  env = process.env,
} = {}) {
  if (!rootDir) {
    return {
      released: 0, pruned: 0, budgetsReset: 0, interruptedDispatchesReclaimed: 0,
      leases: [], prunedLeases: [],
      scannedEntries: 0, readRecords: 0,
    };
  }
  const discovery = await readLeaseRecords(rootDir, {
    logger,
    entryScanLimit,
    readLimit,
    readConcurrency,
    opendirSyncImpl,
    readFileImpl,
    statImpl,
  });
  const launchStatusProbes = new Map();
  const nowMs = parseTimestampMs(now) ?? (now instanceof Date ? now.getTime() : Number(now));
  for (const lease of discovery.records) {
    if (lease?.status !== 'dispatched' || !lease.lrqId || launchStatusProbes.has(lease.lrqId)) continue;
    const stampMs = parseTimestampMs(lease.updatedAt) ?? parseTimestampMs(lease.acquiredAt);
    if (stampMs != null && nowMs - stampMs < DEFAULT_CLOSER_LEASE_PROBE_MIN_AGE_MS) continue;
    try { launchStatusProbes.set(lease.lrqId, await readLaunchRequestStatusImpl({
      launchRequestId: lease.lrqId, rootDir, env, includeRetryChain: true,
    })); } catch { launchStatusProbes.set(lease.lrqId, null); }
  }
  const unresolvedIntentLeasePaths = new Set();
  if (phase === 'startup') {
    for (const lease of discovery.records) {
      if (!['pending', 'dispatched'].includes(lease.status)
        || Number(lease.watcherPid) === Number(livePid)) continue;
      // Observation is not liveness proof: retain the owner unless the normal
      // fenced recovery below establishes that its claim can be released.
      logger?.log?.(JSON.stringify({ event: 'ama_closer.startup_claim_observed',
        repo: lease.repo, prNumber: lease.prNumber, headSha: lease.headSha,
        watcherPid: lease.watcherPid, watcherStartedAt: lease.watcherStartedAt || null,
        status: lease.status }));
    }
  }
  const reconciledLeases = [];
  const reconciledIntents = new Set();
  for (const lease of discovery.records) {
    if (!lease?._path || lease._isCorrupt === true) continue;
    const identity = { repo: lease.repo, prNumber: lease.prNumber,
      headSha: lease.rekeyedFromHeadSha || lease.headSha };
    let record = null;
    try {
      record = readAmaCloserDispatchRecord(rootDir, identity);
    } catch {
      record = null;
    }
    if (!isPreReceiptIntent(record)) continue;
    // Keep this observation out of the age-only tiers even if proof recovers a
    // receipt or yields to a replacement owner. The next pass sees fresh state.
    unresolvedIntentLeasePaths.add(lease._path);
    const intentKey = amaCloserDispatchFilePath(rootDir, identity);
    if (reconciledIntents.has(intentKey)) continue;
    reconciledIntents.add(intentKey);
    try {
      const recovery = await reconcileAmaCloserLeaseIntent(rootDir, lease, {
        ...preReceiptIntentOptions, now, env, logger, host: host ?? hostname(), livePid,
        ...(isProcessAlive ? { isProcessAlive } : {}),
        ...(captureProcessImpl ? { captureProcessImpl } : {}),
      });
      if (recovery.status === 'no-launch') {
        const current = readAmaCloserLease(rootDir, lease);
        if (current?.status === 'terminal' && current.terminalOutcome === 'deferred') {
          reconciledLeases.push({ ...current, _path: lease._path });
        }
      }
    } catch (error) {
      // Keep this path fenced out of the age-only tiers, but let unrelated
      // leases finish their recovery during this sweep.
      logger?.warn?.(`[reaper] failed to reconcile closer intent repo=${lease.repo} pr=${lease.prNumber} `
        + `head=${identity.headSha}: ${error?.message || error}`);
    }
  }
  const abandonmentOptions = { now, host: host ?? hostname(), livePid,
    ...(isProcessAlive ? { isProcessAlive } : {}),
    ...(captureProcessImpl ? { captureProcessImpl } : {}), logger };
  const abandonedPaths = new Set();
  const abandonedLeases = [];
  for (const lease of discovery.records) {
    if (unresolvedIntentLeasePaths.has(lease._path)
      || !abandonedAmaCloserLeaseOutcome(lease, abandonmentOptions)) continue;
    // Never let the legacy age tiers delete a raced or unfenced observation.
    abandonedPaths.add(lease._path);
    const abandoned = await abandonAmaCloserLease(rootDir, lease, abandonmentOptions);
    if (abandoned) abandonedLeases.push(abandoned);
  }
  // Repair terminal launch ownership on the next bounded sweep, without
  // waiting for stale-file age. The normal settlement proof and caps apply.
  const terminalLaunchPaths = new Set();
  for (const lease of discovery.records) {
    if (lease.status !== 'dispatched' || !lease.lrqId || unresolvedIntentLeasePaths.has(lease._path)) continue;
    const statusProbe = launchStatusProbes.get(lease.lrqId);
    if (!statusProbe?.ok) continue;
    const reconciled = await reconcileAmaCloserLeaseAsync({
      hqRoot: resolveHqRoot(env), ...closerLeaseReconciliationOptions, rootDir, repo: lease.repo, prNumber: lease.prNumber,
      now: new Date(nowMs).toISOString(), env, logger, statusProbe,
      probedLaunchRequestId: lease.lrqId,
    });
    if (reconciled) {
      terminalLaunchPaths.add(lease._path);
      reconciledLeases.push({ ...readAmaCloserLease(rootDir, lease), _path: lease._path });
    }
  }
  const releasable = selectReleasableCloserLeases(discovery.records.filter(lease =>
    !unresolvedIntentLeasePaths.has(lease._path) && !abandonedPaths.has(lease._path)
      && !terminalLaunchPaths.has(lease._path)), {
    now,
    thresholdMs,
    livePid,
    deadHolderThresholdMs,
    isProcessAlive,
    captureProcessImpl,
    host,
    launchStatusProbes,
  });
  let released = abandonedLeases.length + reconciledLeases.length;
  let budgetsReset = 0;
  let interruptedDispatchesReclaimed = 0;
  for (const lease of releasable) {
    let releaseIntent;
    try { releaseIntent = lease._isCorrupt ? null : tryAcquireCloserIntentLock(rootDir, lease); }
    catch (error) {
      logger?.error?.(`[reaper] failed to fence closer lease ${lease._path}: ${error.message}`);
      continue;
    }
    if (!lease._isCorrupt && !releaseIntent) continue;
    try {
    if (lease._isCorrupt !== true) {
      if (!isCurrentAmaCloserLease(rootDir, lease)) continue;
      const resetStatus = resetTransientExhaustedCloserBudget(rootDir, lease, logger, releaseIntent);
      if (resetStatus === 'failed') {
        continue;
      }
      if (resetStatus === 'reset') {
        budgetsReset += 1;
      }
      if (resetStatus === 'reclaimed-interrupted') {
        interruptedDispatchesReclaimed += 1;
      }
    }
    try {
      rmSync(lease._path, { force: true });
      released += 1;
      if (lease._isCorrupt === true) {
        logger?.warn?.(
          `[reaper] released corrupt closer lease path=${lease._path} (closer re-dispatch unblocked)`,
        );
      } else {
        logger?.warn?.(
          `[reaper] released stale closer lease repo=${lease.repo} pr=${lease.prNumber} `
          + `head=${String(lease.headSha || '').slice(0, 12)} status=${lease.status} `
          + `updatedAt=${lease.updatedAt || lease.acquiredAt} (closer re-dispatch unblocked)`,
        );
      }
    } catch (err) {
      logger?.error?.(`[reaper] failed to release lease ${lease._path}: ${err?.message || err}`);
    }
    } finally { releaseIntent?.(); }
  }
  const prunable = selectPrunableCloserLeases(discovery.records, { now, pruneAfterMs });
  let pruned = 0;
  const prunedLeases = [];
  for (const lease of prunable) {
    try {
      rmSync(lease._path, { force: true });
      pruned += 1;
      prunedLeases.push(lease);
    } catch (err) {
      logger?.error?.(`[reaper] failed to prune terminal lease ${lease._path}: ${err?.message || err}`);
    }
  }
  if (pruned > 0) {
    // One aggregate line, not one per file: a first sweep of a long-unpruned
    // directory retires tens of leases per pass and per-file logging would bury
    // the release warnings that an operator actually needs to see.
    const sample = prunedLeases[prunedLeases.length - 1];
    logger?.log?.(
      `[reaper] pruned ${pruned} finished closer lease(s) older than `
      + `${Math.floor(Number(pruneAfterMs) / HOUR_MS)}h `
      + `(e.g. repo=${sample?.repo} pr=${sample?.prNumber} outcome=${sample?.terminalOutcome})`,
    );
  }
  const cursorPersisted = discovery.cursorCanAdvance
    ? persistCloserLeaseCursor(rootDir, {
      lastEntryName: discovery.lastEntryName,
      entriesSeen: discovery.cursorEntriesSeen,
    }, logger)
    : false;
  return {
    released,
    pruned,
    budgetsReset,
    leases: [...reconciledLeases, ...abandonedLeases, ...releasable],
    prunedLeases,
    scannedEntries: discovery.scannedEntries,
    skippedEntries: discovery.skippedEntries,
    directoryReads: discovery.directoryReads,
    cursorEntriesSeen: discovery.cursorEntriesSeen,
    readRecords: discovery.readRecords,
    cursorPersisted,
    interruptedDispatchesReclaimed,
  };
}

/**
 * Orchestrator — run both reapers once. Never throws: a reaper failure must not
 * prevent the watcher from starting to poll, nor stall a poll once it has.
 *
 * `phase` labels observations and summary; startup and periodic sweeps are the
 * same work against the same thresholds. Sharing one implementation is the
 * point — a periodic tick that drifted from the startup path would recreate the
 * exact class of bug CLR-02 fixes.
 *
 * @param {{ phase?: 'startup'|'periodic' }} args
 * @returns {{ reviewerPasses: object, closerLeases: object }}
 */
export async function runStaleStateReaper({
  rootDir,
  db,
  env = process.env,
  now = new Date().toISOString(),
  logger = console,
  isProcessAlive = null,
  captureProcessImpl,
  preReceiptIntentOptions = {},
  phase = 'periodic',
} = {}) {
  const out = {
    reviewerPasses: { reaped: 0, passes: [] },
    closerLeases: {
      released: 0, pruned: 0, budgetsReset: 0, interruptedDispatchesReclaimed: 0,
      leases: [], prunedLeases: [],
      scannedEntries: 0, readRecords: 0,
    },
  };
  try {
    out.reviewerPasses = reapStaleRunningReviewerPasses({
      db,
      now,
      thresholdMs: resolveStaleRunningReviewerPassMs(env),
      logger,
    });
  } catch (err) {
    logger?.error?.(`[reaper] reviewer-pass sweep failed: ${err?.message || err}`);
  }
  try {
    out.closerLeases = await reapStaleCloserLeases({
      rootDir,
      now,
      thresholdMs: resolveStaleCloserLeaseMs(env),
      deadHolderThresholdMs: resolveDeadHolderCloserLeaseMs(env),
      pruneAfterMs: resolveTerminalCloserLeasePruneMs(env),
      isProcessAlive,
      captureProcessImpl,
      preReceiptIntentOptions,
      phase,
      env,
      entryScanLimit: resolveCloserLeaseEntryScanLimit(env),
      readLimit: resolveCloserLeaseReadLimit(env),
      logger,
    });
  } catch (err) {
    logger?.error?.(`[reaper] closer-lease sweep failed: ${err?.message || err}`);
  }
  if (
    out.reviewerPasses.reaped > 0
    || out.closerLeases.released > 0
    || out.closerLeases.pruned > 0
  ) {
    logger?.log?.(
      `[reaper] ${phase} stale-state sweep: reaped ${out.reviewerPasses.reaped} running reviewer pass(es), `
      + `released ${out.closerLeases.released} closer lease(s), `
      + `pruned ${out.closerLeases.pruned} finished closer lease(s), `
      + `reclaimed ${out.closerLeases.interruptedDispatchesReclaimed || 0} interrupted closer dispatch(es), `
      + `reset ${out.closerLeases.budgetsReset} transient-exhausted budget(s)`,
    );
  }
  return out;
}

/**
 * Orchestrator — the startup sweep. Kept as its own export so the watcher's
 * startup reconciliation block and the `[reaper] startup stale-state sweep:`
 * log line operators already grep for both stay exactly as they were.
 */
export async function runStartupStaleStateReaper(args = {}) {
  return runStaleStateReaper({ ...args, phase: 'startup' });
}

/**
 * Drive the stale-state sweep from the watcher poll loop.
 *
 * The bug this exists for: `runStartupStaleStateReaper` had exactly one call
 * site, above the poll loop, so a reclaimer that demonstrably works
 * (`released 18 closer lease(s)` in the live log) ran once per process lifetime
 * and never again. A watcher that stays up for a day reclaims nothing for a day.
 *
 * Contract:
 *   - `tick()` observes dead holders every pass; age/pruning waits `intervalMs`, so
 *     it is safe to call unconditionally from every poll;
 *   - the clock starts at construction, because the caller has just run the
 *     startup sweep — the first periodic sweep is one interval later, not
 *     immediately;
 *   - a sweep already in flight is never re-entered (a poll can outrun one);
 *   - it never throws and never rejects. `runStaleStateReaper` already swallows
 *     per-sweep failures; this catch covers the scaffolding itself, because the
 *     one thing recovery must never do is stop the watcher from polling.
 *
 * @returns {{ intervalMs: number, tick: (opts?: {nowMs?: number}) => Promise<{ran: boolean, reason?: string, result?: object, error?: Error}> }}
 */
export function createStaleStateReaperTicker({
  rootDir,
  db,
  env = process.env,
  logger = console,
  isProcessAlive = null,
  intervalMs = null,
  nowMsImpl = Date.now,
  lastRunAtMs = null,
} = {}) {
  const tickIntervalMs = Number.isFinite(Number(intervalMs)) && Number(intervalMs) > 0
    ? Math.floor(Number(intervalMs))
    : resolveStaleStateReaperIntervalMs(env);
  let lastRunMs = lastRunAtMs != null && Number.isFinite(Number(lastRunAtMs))
    ? Number(lastRunAtMs) : nowMsImpl();
  let inFlight = false;
  let observingLeases = false;
  return {
    intervalMs: tickIntervalMs,
    async tick({ nowMs = nowMsImpl() } = {}) {
      if (inFlight || observingLeases) return { ran: false, reason: 'in-flight' };
      // Death is not age. Observe holders each watcher pass through the same
      // fenced reclaimers; the expensive age/prune sweep keeps its cadence.
      observingLeases = true;
      try {
        await observeDeadLeaseHolders({ rootDir, now: new Date(nowMs).toISOString(),
          env, logger, isProcessAlive });
      } catch (error) {
        logger?.warn?.(`[reaper] lease observation deferred: ${error.message}`);
      } finally { observingLeases = false; }
      if (nowMs - lastRunMs < tickIntervalMs) return { ran: false, reason: 'interval-not-elapsed' };
      inFlight = true;
      try {
        const result = await runStaleStateReaper({
          rootDir,
          db,
          env,
          now: new Date(nowMs).toISOString(),
          logger,
          isProcessAlive,
          phase: 'periodic',
        });
        return { ran: true, result };
      } catch (err) {
        logger?.error?.(`[reaper] periodic stale-state sweep failed: ${err?.message || err}`);
        return { ran: false, reason: 'error', error: err };
      } finally {
        // Advance on failure too: a sweep that throws every time must not turn
        // into a per-poll retry storm against the same broken filesystem.
        lastRunMs = nowMs;
        inFlight = false;
      }
    },
  };
}

export async function observeDeadLeaseHolders({ rootDir, now = new Date().toISOString(),
  env = process.env, logger = console, isProcessAlive, captureProcessImpl,
  entryScanLimit = DEFAULT_CLOSER_LEASE_ENTRY_SCAN_LIMIT,
  readLimit = DEFAULT_CLOSER_LEASE_READ_LIMIT,
  readFileImpl = fsPromises.readFile,
  preReceiptIntentOptions = {} } = {}) {
  if (!rootDir) return;
  const options = { now, env, logger,
    ...(isProcessAlive ? { isProcessAlive } : {}),
    ...(captureProcessImpl ? { captureProcessImpl } : {}) };
  for (const lease of readMergeLeaseHolders({ rootDir })) {
    reclaimIfStale({ rootDir, ...lease, now,
      ...(isProcessAlive ? { pidAliveFn: isProcessAlive } : {}),
      ...(captureProcessImpl ? { captureProcessImpl } : {}) });
  }
  // Bound parsing and process probes per poll. A separate durable cursor keeps
  // observation and the slower age/pruning sweep from skipping each other's work.
  const discovery = await readLeaseRecords(rootDir, { logger,
    entryScanLimit, readLimit, readFileImpl, cursorFile: CLOSER_HOLDER_CURSOR_FILE });
  for (const lease of discovery.records) {
    if (abandonedAmaCloserLeaseOutcome(lease, options) !== 'abandoned-holder-dead') continue;
    await abandonAmaCloserLease(rootDir, lease, { ...preReceiptIntentOptions, ...options });
  }
  if (discovery.cursorCanAdvance) persistCloserLeaseCursor(rootDir, {
    lastEntryName: discovery.lastEntryName, entriesSeen: discovery.cursorEntriesSeen,
  }, logger, CLOSER_HOLDER_CURSOR_FILE);
  return discovery;
}
