import { isGitHubRateLimitError } from '../rate-limit-throttle.mjs';
import { withRepositoryStateCycle } from '../repository-state-lock.mjs';
import { followUpJobFileFilter } from '../follow-up-job-names.mjs';
import { canonicalRepositoryArguments } from '../repository-names.mjs';
import { isPreReceiptIntent } from './dispatch-record-read.mjs';
import { isClosureRecoveryDecision } from '../pr-next-action.mjs';
import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import { isOperatorHeld } from '../operator-hold-labels.mjs';
// REMORPHAN-01: dispatch admission only. HAM retains all live merge predicates.
import Database from 'better-sqlite3';
import fsExt from 'fs-ext';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { createHash } from 'node:crypto';
import { readLaunchRequestStatusFromLedgerAsync } from '../session-ledger-read-adapter.mjs';
import { launchRequestOwned, launchRequestMeaning } from './launch-request-status.mjs';
import { readAmaCloserLease, amaCloserPendingLeaseExpiryMs, abandonedAmaCloserLeaseOutcome } from './closer-lease.mjs';
import { listSettledJsonNames } from './dispatch-dir-names.mjs';
import { requestBoundedOrphanReview } from './orphan-review-request.mjs';
import { remediationJobOwnership } from '../remediation-job-ownership.mjs';
import { DISPUTE_REVIEW_REASON } from '../remediation-dispute-handoff.mjs';
import { readQueueJobRecord } from './queue-job-record-cache.mjs';
import { sharedProcessIdentity } from './process-identity-memo.mjs';
import { readWorkerObservation } from '../dispatch-read-client.mjs';
import { reclaimExpiredRepairOwner, reconcileRepairOwner, repairEpochMayExpire, repairEpochObservation, repairReservationOwnsPr, REPAIR_OWNER_OBSERVE_MS } from '../repair-epochs.mjs';

// Only immutable terminal ledger results are cached; bound fleet memory usage.
const terminalLaunches = new Map();

export const OWNERLESS_BOUND_MS = 15 * 60 * 1000;
const WORKSPACE_DISCOVERY_MAX_MS = 2500;
const CLOSER_RECONCILIATION_INTERVAL_MS = 5 * 60 * 1000;
export function ownerlessBoundMs(env = process.env) {
  const value = Number(env.OWNERPROOF_IDLE_MINUTES);
  return loadAwareTimeoutMs(Number.isFinite(value) && value > 0 ? value * 60 * 1000 : OWNERLESS_BOUND_MS, { maxMs: Infinity });
}
const text = value => String(value || '').slice(0, 300);
const transitionPageKey = action => JSON.stringify([action.row, action.action, action.actor, action.reason]);

// This clock is shared with ordinary ownerless recovery. Route observations
// and fresh request timestamps cannot renew an overdue action's ownership.
export function overdueNextAction(nextAction, headSha, now = new Date().toISOString(), env = process.env) {
  const deadline = Date.parse(nextAction?.deadline?.at);
  return nextAction?.head === headSha && Number.isFinite(deadline)
    && Date.parse(now) - deadline >= (isClosureRecoveryDecision(nextAction) ? 0 : ownerlessBoundMs(env));
}

// A proven publication chain can still lack a settled live verdict. Preserve
// that rejection while executing the separately selected, head-bound owner.
export function hasExactHeadReviewDecision(result, headSha) {
  const selected = result?.nextAction;
  return Boolean(headSha && selected?.head === headSha && selected.action === 'review'
    && selected.actor === 'reviewer' && selected.queue?.intent === 'dispatch' && !selected.queue.deferredBy);
}

// Unknown evidence holds dispatch, but is distinct from a proven live owner.
export async function probeOrphanOwnership(args = {}) {
  return withRepositoryStateCycle(args.rootDir, () => probeOrphanOwnershipWithinRepositoryCycle(canonicalRepositoryArguments(args.rootDir, args)));
}

async function probeOrphanOwnershipWithinRepositoryCycle({ rootDir, repo, prNumber, headSha, branch, reviewStateRow, labels = [],
  readStatusImpl = readLaunchRequestStatusFromLedgerAsync, timeoutMs = loadAwareTimeoutMs(5000), signal, reservationStartedAt = null,
  now = new Date().toISOString(), processKillImpl = process.kill, logger = console, reservationRecordHead = null,
  excludeWatcherPid = null, env = process.env, includeOwnerEvidence = false, nextAction = null,
  captureProcessImpl = sharedProcessIdentity, time = (step, run) => run(), readWorkspacesImpl = readWorkerObservation }) {
  const overdue = overdueNextAction(nextAction, headSha, now, env);
  const alive = (pid, group = false) => {
    if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
    try { processKillImpl(group ? -Number(pid) : Number(pid), 0); return true; } catch (error) { return error.code === 'EPERM'; }
  };
  // A terminal receipt can belong to the previous attempt while its replacement
  // is provisioning. The pending lease owns this head before an LRQ exists.
  // Recovery's post-acquisition probe must exclude its own reservation only.
  const pendingLease = readAmaCloserLease(rootDir, { repo, prNumber, headSha });
  const pendingAge = Date.parse(now) - Date.parse(pendingLease?.acquiredAt);
  const heartbeatAge = Date.parse(now) - Date.parse(pendingLease?.heartbeatAt);
  if (pendingLease?.status === 'dispatched' && Number.isFinite(heartbeatAge)
    && heartbeatAge >= 0 && heartbeatAge < ownerlessBoundMs(env)) {
    return { owned: true, proof: 'fresh-closer-heartbeat',
      ...(includeOwnerEvidence ? { actor: 'hammer', lease: pendingLease } : {}) };
  }
  if (pendingLease?.status === 'pending'
    && (!pendingLease.holderHost || pendingLease.holderHost === hostname())
    && alive(pendingLease.watcherPid)
    && !await time('lease-process-identity', () => abandonedAmaCloserLeaseOutcome(pendingLease,
      { now, isProcessAlive: alive, captureProcessImpl }))
    && Number(pendingLease.watcherPid) !== Number(excludeWatcherPid)
    && Number.isFinite(pendingAge) && pendingAge >= 0
    && pendingAge < amaCloserPendingLeaseExpiryMs(pendingLease.dispatchTimeoutMs)) {
    return { owned: true, proof: 'pending-closer-lease',
      ...(includeOwnerEvidence ? { actor: 'hammer', lease: pendingLease } : {}) };
  }
  const rowHead = reviewStateRow?.revision_ref || reviewStateRow?.head_sha || reviewStateRow?.reviewer_head_sha;
  if (reviewStateRow?.reviewer_head_sha === headSha && alive(reviewStateRow?.reviewer_pgid, true)) {
    return { owned: true, proof: 'live-reviewer', ...(includeOwnerEvidence ? { actor: 'reviewer' } : {}) };
  }
  const requested = Date.parse(reviewStateRow?.reviewer_started_at || reviewStateRow?.rereview_requested_at || reviewStateRow?.reviewed_at);
  const age = Date.parse(now) - requested;
  if (!overdue && rowHead === headSha && ['pending', 'pending-upstream', 'reviewing'].includes(reviewStateRow?.review_status)
    && Number.isFinite(age) && age >= 0 && age < ownerlessBoundMs(env)) {
    return { owned: true, proof: 'bounded-review-request', ...(includeOwnerEvidence ? { actor: 'reviewer' } : {}) };
  }
  const matchesName = followUpJobFileFilter({ rootDir, repo, prNumber, caseInsensitiveRepo: true });
  const deadline = Date.now() + (Number(timeoutMs) > 0 ? Number(timeoutMs) : loadAwareTimeoutMs(5000));
  const result = { owned: false, uncertain: false, reservationDispatched: false, reasons: [], launchIds: [] };
  const uncertain = (reason, detail) => {
    result.uncertain = true;
    if (!result.detail && detail) result.detail = text(detail);
    if (result.reasons.length < 5) result.reasons.push(text(reason));
  };
  const namesFor = dir => {
    let error;
    const names = listSettledJsonNames(dir, { fsImpl: {
      statSync: (...args) => { try { return statSync(...args); } catch (err) { error = err; throw err; } },
      readdirSync: (...args) => { try { return readdirSync(...args); } catch (err) { error = err; throw err; } },
    } });
    if (error && error.code !== 'ENOENT') uncertain('dispatch-directory-unreadable');
    return names;
  };
  const sameRepo = value => String(value || '').toLowerCase() === String(repo).toLowerCase();
  const readRecord = (path, relevant = true, shared = false) => {
    try { return shared ? readQueueJobRecord(path) : JSON.parse(readFileSync(path, 'utf8')); }
    catch (err) {
      if (err.code === 'ENOENT') return null;
      if (relevant) uncertain('dispatch-record-unreadable');
      else logger?.warn?.(`Skipping unreadable foreign dispatch record: ${path}`);
      return undefined;
    }
  };
  // A lease can outlive or lose its dispatch projection. Its LRQ remains the
  // ownership authority; status=dispatched alone proves no live owner.
  const launchProbes = new Map();
  if (pendingLease?.lrqId && pendingLease.status === 'dispatched') {
    let probe;
    try {
      probe = await time('ledger-read', () => readStatusImpl({ launchRequestId: pendingLease.lrqId, rootDir, env,
        signal, includeRetryChain: true, timeoutMs: Math.max(1, deadline - Date.now()) }));
    } catch { probe = null; }
    launchProbes.set(pendingLease.lrqId, probe);
    result.launchIds.push(text(pendingLease.lrqId));
    const owned = launchRequestOwned(probe);
    if (owned === null) uncertain('closer-lease-launch-unreadable', probe?.detail);
    else if (owned) {
      result.owned = true;
      if (includeOwnerEvidence) Object.assign(result, { actor: 'hammer',
        launchProbe: probe, launchRequestId: pendingLease.lrqId });
    }
  }
  let mergeRecordSeen = false;
  for (const bucket of ['pending', 'in-progress', 'ama-closer-dispatches', 'merge-agent-dispatches']) {
    const dir = join(rootDir, 'data', 'follow-up-jobs', bucket);
    const queue = ['pending', 'in-progress'].includes(bucket);
    const early = await time(`dispatch-records/${bucket}`, async () => {
      for (const name of namesFor(dir).filter(name => queue || matchesName(name))) {
        if (signal?.aborted || Date.now() >= deadline) { uncertain('ownership-probe-timeout'); return result; }
        const record = readRecord(join(dir, name), !queue || matchesName(name), queue);
        if (!record || !sameRepo(record.repo) || Number(record.prNumber) !== Number(prNumber)) continue;
        // A same-PR remediation worker owns the branch even after its input head
        // moved. Only closer/merge receipts are scoped to this recovery head.
        if (overdue && !queue && ![record.targetRemediationSha, record.headSha, record.reviewedSha].includes(headSha)) continue;
        if (bucket === 'merge-agent-dispatches') mergeRecordSeen = true;
        if (queue) {
          const owner = remediationJobOwnership(record, { now });
          if (owner.live) return { ...result, owned: true, proof: 'live-remediator',
            ...(includeOwnerEvidence ? { actor: 'remediator' } : {}) };
          logger.log?.(`[ama-closer] owning lane=closer for ${repo}#${prNumber}: stale-remediation-job-reclaimed reason=${owner.reason} job=${record.jobId || 'unknown'}`);
          continue;
        }
        const launchRequestId = record.remediationWorker?.launchRequestId || record.launchRequestId || record.dispatchId;
        if (isPreReceiptIntent(record) && !launchRequestId) {
          uncertain('dispatching-without-launch-id');
          continue;
        }
        if (!launchRequestId) {
          if (record.state === 'dispatched') uncertain('missing-launch-request-id');
          continue;
        }
        if (result.launchIds.length < 5 && !result.launchIds.includes(text(launchRequestId))) result.launchIds.push(text(launchRequestId));
        const cacheKey = JSON.stringify([rootDir, record.hqRoot || '', launchRequestId]);
        let probe = launchProbes.get(launchRequestId) || (includeOwnerEvidence ? null : terminalLaunches.get(cacheKey));
        try {
          probe ||= await time('ledger-read', () => readStatusImpl({ launchRequestId, rootDir, env, hqRoot: record.hqRoot, signal,
            includeRetryChain: true,
            // Retain the remaining SDK ownership-observation budget.
            timeoutMs: Math.max(1, deadline - Date.now()) }));
        } catch { uncertain('ledger-read-failed'); continue; }
        launchProbes.set(launchRequestId, probe);
        if (launchRequestMeaning(record.lastObservedStatus).parked
          && (!probe?.ok || launchRequestOwned(probe) === null || probe.retryChainUnreadable)) {
          if (overdue) uncertain('parked-launch-unreadable', probe?.detail);
          else result.owned = true;
          continue;
        }
        if (!probe?.ok) {
          uncertain(probe?.reason || 'ledger-read-failed', probe?.detail); continue;
        }
        const inFlight = launchRequestOwned(probe);
        if (inFlight === false && !includeOwnerEvidence) {
          if (terminalLaunches.size >= 1000) terminalLaunches.delete(terminalLaunches.keys().next().value);
          terminalLaunches.set(cacheKey, probe);
        }
        // Closer receipts truncate milliseconds and later no-dispatch writes can
        // retain their launch id/timestamps. Either receipt stamp proves launch.
        if (reservationStartedAt && (record.headSha === headSha || (reservationRecordHead && [record.headSha, record.targetRemediationSha, record.reviewedSha].includes(reservationRecordHead)))
          && [record.dispatchedAt, record.lastAttemptedAt].some(stamp =>
            Date.parse(stamp) >= Math.floor(Date.parse(reservationStartedAt) / 1000) * 1000)) {
          result.reservationDispatched = true;
        }
        if (inFlight === null) uncertain('missing-launch-status', probe?.detail);
        else if (inFlight) {
          result.owned = true;
          if (includeOwnerEvidence) Object.assign(result, {
            actor: queue ? 'remediator' : bucket === 'ama-closer-dispatches' ? 'hammer' : null,
            launchProbe: probe, launchRequestId,
          });
        }
      }
    });
    if (early) return early;
  }
  if (labels.includes('merge-agent-dispatched') && !mergeRecordSeen) uncertain('missing-merge-agent-dispatch-record');
  if (!branch || result.owned) return result;
  const readOptions = () => ({ rootDir, env, signal, timeoutMs: Math.max(1, deadline - Date.now()) });
  const remaining = deadline - Date.now();
  if (signal?.aborted || remaining <= 0) {
    uncertain('ownership-probe-timeout');
    return result;
  }
  // Reserve time to verify discovered launch IDs in the ledger.
  const workspaces = await readWorkspacesImpl({ observation: 'workspaces', repo, branch }, {
    ...readOptions(), timeoutMs: Math.min(WORKSPACE_DISCOVERY_MAX_MS, Math.max(1, Math.floor(remaining / 2))),
    includePartialWorkspaceRows: true,
  });
  if (signal?.aborted) {
    uncertain('ownership-probe-timeout');
    return result;
  }
  // Validated rows supply launch IDs even when the inventory was incomplete.
  if ((!workspaces?.ok && !workspaces?.truncated) || !Array.isArray(workspaces.rows)) return result;
  const repoName = repo.split('/').at(-1).toLowerCase();
  for (const { repo: slotRepo, branch: slotBranch, launch_request_id: launchRequestId } of workspaces.rows) {
    // A retained workspace supplies a launch ID, never custody by itself.
    if (!launchRequestId || launchProbes.has(launchRequestId) || slotBranch !== branch
      || (!sameRepo(slotRepo) && String(slotRepo).toLowerCase() !== repoName)) continue;
    if (signal?.aborted || Date.now() >= deadline) { uncertain('ownership-probe-timeout'); break; }
    const launch = await Promise.resolve().then(() => readStatusImpl({
      ...readOptions(), launchRequestId, includeRetryChain: true,
    })).catch(() => null);
    launchProbes.set(launchRequestId, launch);
    const owned = launchRequestOwned(launch);
    if (owned) return { ...result, owned: true };
    if (owned === null) uncertain(launch?.reason || 'ledger-read-failed', launch?.detail);
  }
  return result;
}

export async function hasOrphanOwner(options) {
  const ownership = await probeOrphanOwnership(options);
  return ownership.owned || ownership.uncertain;
}

async function defaultPage(text, options) {
  if (process.env.NODE_TEST_CONTEXT) throw new Error('offline tests must inject pageImpl');
  const { deliverAlert } = await import('../alert-delivery.mjs');
  return deliverAlert(text, options);
}
async function defaultRereview(options) {
  const { requestReviewRereview } = await import('../review-state.mjs');
  return requestReviewRereview(options);
}
export function isOrphanRecoveryWait(result) {
  const reason = String(result?.reason || result?.code || result?.message || '');
  const holdReason = result?.holdReason || (reason.startsWith('harness-hold:') ? reason.slice('harness-hold:'.length) : null);
  const transientHarnessHold = ['fleet-quota-status-unavailable', 'fleet-quota-status-unreadable'].includes(holdReason);
  return result?.recoveryWait === true || [
    'ama-coexistence-operation-timeout', 'ama-closer-dispatch-backgrounded',
    'operator-label-classification-pending', 'AMA_COEXISTENCE_OPERATION_TIMEOUT',
    'stacked-base-read-failed', 'rate-limited-read',
  ].includes(reason) || transientHarnessHold || result?.code === 'AMA_COEXISTENCE_OPERATION_TIMEOUT' || result?.status === 429 || result?.statusCode === 429
    || isGitHubRateLimitError(result);
}

// ORPHANDAEMONMERGE-01: an undispatched pass whose settled decision is a clean
// daemon merge is a recovery that did nothing, not a wait. Only a recognized
// wait reason (timeout, 429, quota read) may still refund it.
function isSettledMergeNoLaunch(result) {
  const resolved = result?.decisionMismatch?.resolvedAction || result?.nextActionShared?.decision?.action;
  return result?.dispatched !== true && resolved === 'daemon-merge'
    && !isOrphanRecoveryWait({ ...result, recoveryWait: false });
}

// REPAIROBSERVE-01: a pending repair epoch owns the PR. Its refusal defers to
// the epoch's lifecycle: it spends no attempt and pages nothing. Scoped to this
// watchdog so closure routing keeps its own handling of the reason.
const isRepairOwnedRefusal = result => result?.reason === 'repair-in-place-owned';

function attemptSummary(retry) {
  const reason = text(retry?.reason);
  const holdReason = retry?.holdReason || (reason.startsWith('harness-hold:') ? reason.slice('harness-hold:'.length) : null);
  return { dispatched: retry?.dispatched === true, reason,
    ...(holdReason ? { holdReason: text(holdReason) } : {}),
    launchRequestId: text(retry?.launchRequestId || retry?.dispatchId) };
}

function readEvidence(value) {
  if (value == null) return null;
  try {
    const evidence = JSON.parse(value);
    if (evidence && typeof evidence === 'object' && !Array.isArray(evidence)) return evidence;
  } catch { /* Invalid evidence must hold the budget, never imply no launch. */ }
  throw new Error('orphan watchdog evidence is malformed');
}

export async function recoverOrphan(args = {}) {
  // An operator hold requires no repository-state access or filesystem effects.
  if (isOperatorHeld(args.labels || args.candidate?.labels || [])
    && !isClosureRecoveryDecision(args.result?.nextAction)) return null;
  return withRepositoryStateCycle(args.rootDir, () => recoverOrphanWithinRepositoryCycle(canonicalRepositoryArguments(args.rootDir, args)));
}

async function recoverOrphanWithinRepositoryCycle(options) {
  try { return await recoverOrphanWithStore(options); }
  catch (error) {
    if (options.signal?.aborted) throw error;
    const detail = text(error.message || error);
    const logger = options.logger || console;
    logger?.warn?.(`Orphan recovery failed for ${options.repo}#${options.prNumber}: ${detail}`);
    try {
      await (options.pageImpl || defaultPage)(`SEV1 orphan recovery store error: ${options.repo}#${options.prNumber}`, {
        event: 'ama.orphan_recovery.store-error',
        payload: { severity: 'SEV1', repo: options.repo, prNumber: options.prNumber, headSha: options.headSha, error: detail },
      });
    } catch (pageError) {
      logger?.warn?.(`Orphan recovery error page enqueue failed: ${text(pageError.message || pageError)}`);
    }
    return { outcome: 'ama-pending', amaClosureResult: { ...options.result, skipMergeAgent: true } };
  }
}

async function recoverOrphanWithStore({ rootDir, repo, prNumber, headSha, candidate,
  labels = candidate?.labels || [], result, reviewStateRow, dispatchHammer,
  dispatchRemediation = null, reconcileCloser = null,
  hasOwnerImpl = probeOrphanOwnership, pageImpl = defaultPage, requestRereviewImpl = defaultRereview,
  ownershipOperation = fn => fn({}), ownershipTimeoutMs = loadAwareTimeoutMs(5000),
  onOwnershipObserved = null, ownershipTime = undefined,
  readRepairHead = () => candidate?.headSha, reconcileRepairOwnerImpl = reconcileRepairOwner,
  reclaimExpiredRepairOwnerImpl = reclaimExpiredRepairOwner,
  logger = console, signal, now = new Date().toISOString(), env = process.env,
  fsImpl = { existsSync, mkdirSync, openSync, closeSync }, DatabaseImpl = Database, flockSyncImpl = fsExt.flockSync }) {
  const held = isOperatorHeld(labels);
  if (!headSha || candidate?.merged === true || String(candidate?.prState || '').toLowerCase() !== 'open'
    || candidate?.isDraft || (held && !isClosureRecoveryDecision(result?.nextAction)) || !result?.amaEnabled) return null;
  const dir = join(rootDir, 'data', 'follow-up-jobs', 'orphan-watchdog');
  const key = createHash('sha256').update(`${repo}#${prNumber}`).digest('hex');
  fsImpl.mkdirSync(dir, { recursive: true });
  const fd = fsImpl.openSync(join(dir, `${key}.lock`), 'a', 0o600);
  let db;
  try {
    try { flockSyncImpl(fd, 'exnb'); }
    catch (err) { if (['EAGAIN', 'EWOULDBLOCK'].includes(err.code)) return { outcome: 'ama-pending', amaClosureResult: { ...result, skipMergeAgent: true } }; throw err; }
    db = new DatabaseImpl(join(dir, `${key}.db`));
    db.exec('CREATE TABLE IF NOT EXISTS transition_pages (head TEXT, transition TEXT, PRIMARY KEY(head,transition))');
    const hasTransitionPage = db.prepare('SELECT 1 FROM transition_pages WHERE head=? AND transition=?');
    let selected = result?.nextAction;
    if (!held && selected?.action === 'hammer' && (selected.actor === 'hammer' || reconcileCloser)) {
      const { repairEpoch: epoch, repairEpochUnreadable } = repairEpochObservation(rootDir, { repo, prNumber });
      const pending = { outcome: 'ama-pending', repairOwned: true, amaClosureResult: { ...result, skipMergeAgent: true } };
      if (repairEpochUnreadable) {
        logger?.warn?.(`Repair ownership observation deferred for ${repo}#${prNumber}: repair ledger unreadable`);
        return pending;
      }
      if (repairReservationOwnsPr(epoch, headSha)) {
        db.exec('CREATE TABLE IF NOT EXISTS repair_observation (id INTEGER PRIMARY KEY CHECK (id=1), epoch TEXT, head TEXT, attempted_at TEXT)');
        const attempt = db.prepare('SELECT attempted_at FROM repair_observation WHERE id=1 AND epoch=? AND head=?').get(epoch.id, headSha);
        const nowMs = Date.parse(now);
        const observedAge = nowMs - Date.parse(epoch.ownerObservedAt);
        const attemptAge = nowMs - Date.parse(attempt?.attempted_at);
        const recentlyObserved = observedAge >= 0 && observedAge < REPAIR_OWNER_OBSERVE_MS;
        const recentlyAttempted = attemptAge >= 0 && attemptAge < REPAIR_OWNER_OBSERVE_MS;
        let reclaimed;
        if (!recentlyObserved && !recentlyAttempted) {
          db.prepare('INSERT OR REPLACE INTO repair_observation VALUES (1,?,?,?)').run(epoch.id, headSha, now);
          try {
            signal?.throwIfAborted();
            const currentHead = await readRepairHead();
            signal?.throwIfAborted();
            const deadlineMs = Date.parse(selected.deadline?.at);
            if (currentHead?.toLowerCase() === headSha.toLowerCase() && repairEpochMayExpire(epoch, currentHead, nowMs, deadlineMs)) {
              reclaimed = await reclaimExpiredRepairOwnerImpl({ rootDir, repo, prNumber, headSha: currentHead,
                epochId: epoch.id, now: nowMs, deadlineMs, logger });
            }
            if (currentHead && !reclaimed) await reconcileRepairOwnerImpl({ rootDir, repo, prNumber,
              headSha: currentHead, now: nowMs, logger });
          } catch {
            signal?.throwIfAborted();
            logger?.warn?.(`Repair ownership observation deferred for ${repo}#${prNumber}`);
          }
        }
        if (!reclaimed) return pending;
      }
    }
    let overdue = overdueNextAction(selected, headSha, now, env);
    const overdueDaemonLane = overdue && selected.action === 'daemon-merge' && selected.actor === 'daemon'
      && result.daemonCleanMerge?.reason === 'owner-operation-in-flight';
    // This call observes a settled lane attempt for escalation only. Once its
    // page is receipted, the ordinary daemon retry owns progress on this head.
    if (overdueDaemonLane && hasTransitionPage.get(headSha, transitionPageKey(selected))) return null;
    db.exec('CREATE TABLE IF NOT EXISTS heads (head TEXT PRIMARY KEY, ticks INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0, paged INTEGER DEFAULT 0, rereview INTEGER DEFAULT 0, evidence TEXT)');
    const columns = new Set(db.prepare('PRAGMA table_info(heads)').all().map(column => column.name));
    for (const [name, type] of Object.entries({ idleSince: 'TEXT', outcomes: "TEXT DEFAULT '[]'", reserved: 'INTEGER DEFAULT 0' })) {
      if (!columns.has(name)) db.exec(`ALTER TABLE heads ADD COLUMN ${name} ${type}`);
    }
    db.exec('CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK (id=1), idleSince TEXT)');
    db.exec('CREATE TABLE IF NOT EXISTS closer_reconciliation (head TEXT PRIMARY KEY, decision TEXT NOT NULL, reconciledAt TEXT NOT NULL)');
    db.prepare('INSERT OR IGNORE INTO ownership(id,idleSince) SELECT 1,MIN(idleSince) FROM heads').run();
    db.prepare('INSERT OR IGNORE INTO heads(head) VALUES (?)').run(headSha);
    const state = db.prepare('SELECT * FROM heads WHERE head=?').get(headSha);
    const storedIdleSince = db.prepare('SELECT idleSince FROM ownership WHERE id=1').get().idleSince;
    let recoveryExpired = overdue && isClosureRecoveryDecision(selected);
    const initiallyExpiredAction = overdue ? selected : null;
    let idleSince = overdue && (!storedIdleSince || Date.parse(selected.deadline.at) < Date.parse(storedIdleSince))
      ? selected.deadline.at : storedIdleSince;
    let ownership;
    const exactHeadReview = hasExactHeadReviewDecision(result, headSha, reviewStateRow);
    if (isOrphanRecoveryWait(result) && !exactHeadReview && !overdue) {
      // A proof timeout must return at its serial deadline. Observing this
      // wait only needs the clock; no ownership probe or recovery can run.
      ownership = { owned: false };
    } else {
      try {
        const probe = await ownershipOperation(({ signal: childSignal }) => hasOwnerImpl({ rootDir, repo, prNumber,
          headSha, reviewStateRow, labels, now, env, nextAction: selected, includeOwnerEvidence: Boolean(onOwnershipObserved), signal: childSignal || signal, timeoutMs: ownershipTimeoutMs, logger,
          ...(ownershipTime ? { time: ownershipTime } : {}) }));
        ownership = typeof probe === 'boolean' ? { owned: probe } : probe;
      } catch { ownership = { uncertain: true }; }
    }
    try { onOwnershipObserved?.(ownership); }
    catch (error) { logger?.warn?.(`Closure ownership observation failed: ${text(error.message)}`); }
    // Observation may replace the shared generation. Never dispatch its predecessor.
    selected = result?.nextAction;
    overdue = overdueNextAction(selected, headSha, now, env);
    recoveryExpired = overdue && isClosureRecoveryDecision(selected);
    // A still-expired successor pages the transition whose deadline lapsed.
    // A fresh successor has no expired transition to page on this pass.
    const expiredAction = overdue ? initiallyExpiredAction || selected : null;
    idleSince = overdue && (!storedIdleSince || Date.parse(selected.deadline.at) < Date.parse(storedIdleSince))
      ? selected.deadline.at : storedIdleSince;
    if (ownership?.owned) {
      db.prepare('UPDATE ownership SET idleSince=NULL WHERE id=1').run();
      db.prepare('UPDATE heads SET idleSince=NULL WHERE head=?').run(headSha);
      return null;
    }
    const pending = { outcome: 'ama-pending', amaClosureResult: { ...result, skipMergeAgent: true } };
    if (idleSince !== storedIdleSince || !idleSince) {
      db.prepare('UPDATE ownership SET idleSince=? WHERE id=1').run(idleSince || now);
    }
    if (!state.idleSince) db.prepare('UPDATE heads SET idleSince=? WHERE head=?').run(idleSince || now, headSha);
    const idleMs = Date.parse(now) - Date.parse(idleSince || now);
    if (!Number.isFinite(idleMs)) throw new Error('orphan watchdog ownership clock is malformed');
    pending.amaClosureResult = { ...pending.amaClosureResult, ownerlessIdleMs: idleMs,
      ownerlessSince: idleSince || now };
    // HAMATTEST-02: execute the shared decision on this pass, before historical
    // hammer ownership or the idle timer can leave an unprovable head actorless.
    // Unknown ownership is a read wait, never permission to race a live closer.
    if (hasExactHeadReviewDecision(result, headSha)) {
      if (ownership?.uncertain && !overdue) return pending;
      const dispute = selected.reason === DISPUTE_REVIEW_REASON;
      if (!ownership?.uncertain && (idleMs < ownerlessBoundMs(env) || (dispute && !state.rereview))) {
        const reviewRequest = await requestBoundedOrphanReview({ rootDir, repo, prNumber, headSha,
          reviewStateRow, requestRereviewImpl, logger, db,
          decisionReasons: [result?.nextAction?.reason].filter(Boolean) });
        if (!dispute || !overdue || reviewRequest?.triggered) {
          return { ...pending, amaClosureResult: { ...pending.amaClosureResult, reviewRequest } };
        }
      }
    }
    // The route already owns a proof/read/dispatch wait. Keep the ownerless
    // clock, but neither spend recovery nor page an exhausted launch budget.
    if ((!overdue && isOrphanRecoveryWait(result)) || (!recoveryExpired && idleMs < ownerlessBoundMs(env))) return pending;
    const pageTransition = async missingTransition => {
      const transition = transitionPageKey(expiredAction);
      if (!hasTransitionPage.get(headSha, transition)) {
        try {
          const adjudication = expiredAction.reason === DISPUTE_REVIEW_REASON
            ? '. Inspect the completed remediation reply and arrange independent review or adjudicate the findings at this head.' : '';
          const receipt = await pageImpl(`SEV1 ownerless PR: ${repo} PR ${prNumber} head ${headSha}; missing transition ${missingTransition}; ${text(expiredAction.row)} ${text(expiredAction.action)} owner=${text(expiredAction.actor)} reason=${text(expiredAction.reason)} deadline=${text(expiredAction.deadline?.at)}; evidence=${(expiredAction.evidenceRefs || []).map(text).join(', ')}${adjudication}`, {
            event: 'ama.orphan_recovery.missing-transition', payload: { severity: 'SEV1', repo, prNumber, headSha,
              missingTransition, nextAction: expiredAction, routeReason: text(result.reason), attempts: state.attempts } });
          if (receipt?.status === 'dead-letter') logger?.warn?.('Orphan transition page is dead-lettered; operator action required');
          if (receipt?.queued !== false || ['delivered', 'dead-letter'].includes(receipt?.status)) {
            db.prepare('INSERT OR IGNORE INTO transition_pages(head,transition) VALUES (?,?)').run(headSha, transition);
          }
        } catch (error) { logger?.warn?.(`Orphan transition page enqueue failed: ${text(error.message || error)}`); }
      }
      return { ...pending, outcome: 'recovery-exhausted' };
    };
    const executor = selected?.action === 'review' && selected.actor === 'reviewer' ? requestRereviewImpl
      : selected?.action === 'hammer' && selected.actor === 'hammer' ? dispatchHammer
      : selected?.action === 'remediate' && selected.actor === 'remediator' ? dispatchRemediation : null;
    const canDispatch = !held && selected?.head === headSha && selected.queue?.intent === 'dispatch'
      && !selected.queue?.deferredBy && typeof executor === 'function';
    // Reconcile a lapsed closer decision under the same PR lock and absence
    // proof before reporting that the selected transition has no executor.
    if (overdue && !canDispatch && !held && ownership?.owned === false && !ownership.uncertain
      && !isOrphanRecoveryWait(result) && reconcileCloser) {
      const decision = JSON.stringify([selected.row, selected.action, selected.actor,
        selected.reason, selected.queue, selected.deadline]);
      const receipt = db.prepare('SELECT decision, reconciledAt FROM closer_reconciliation WHERE head=?').get(headSha);
      const elapsed = Date.parse(now) - Date.parse(receipt?.reconciledAt);
      if (receipt?.decision === decision && Number.isFinite(elapsed) && elapsed >= 0
        && elapsed < CLOSER_RECONCILIATION_INTERVAL_MS) return { ...pending, closerReconciled: true, continueWalk: true };
      const closure = await reconcileCloser();
      if (closure) {
        if (closure.missingTransition) await pageTransition('selected-owner-executor-unavailable');
        db.prepare('INSERT INTO closer_reconciliation(head,decision,reconciledAt) VALUES (?,?,?) ON CONFLICT(head) DO UPDATE SET decision=excluded.decision,reconciledAt=excluded.reconciledAt')
          .run(headSha, decision, now);
        return { ...closure, closerReconciled: true };
      }
    }
    if (overdue && (ownership?.uncertain || !canDispatch || isOrphanRecoveryWait(result))) {
      return await pageTransition(ownership?.uncertain ? 'ownership-proof-unavailable'
        : overdueDaemonLane ? 'finalization-lane-contended'
        : isOrphanRecoveryWait(result) ? 'recovery-wait-expired'
        : held ? 'hold-label' : selected?.queue?.deferredBy || 'selected-owner-executor-unavailable');
    }
    const previous = readEvidence(state.evidence);
    const outcomes = JSON.parse(state.outcomes || '[]');
    if (!Array.isArray(outcomes)) throw new Error('orphan watchdog outcomes are malformed');
    while (outcomes.length < Math.min(state.attempts, 2)) {
      outcomes.push(outcomes.length === state.attempts - 1 && previous
        ? previous : { reason: 'legacy-outcome-unknown' });
    }
    if (state.attempts >= 2) {
      if (overdue) return await pageTransition('recovery-attempts-exhausted');
      if (!state.paged) {
        try {
          const reasons = outcomes.slice(0, 2).map((outcome, index) =>
            `attempt ${index + 1}: ${text(outcome?.reason) || 'outcome-unknown'}${outcome?.holdReason ? ` (${text(outcome.holdReason)})` : ''}`).join('; ');
          const pageResult = await pageImpl(`Ownerless PR recovery exhausted: ${repo} PR ${prNumber} head ${headSha}; ${reasons}`, {
            event: 'ama.orphan_recovery.exhausted', payload: { repo, prNumber, headSha, attempts: state.attempts, outcomes,
              lastAttempt: previous } });
          if (pageResult?.status === 'dead-letter') {
            // Transport retries are exhausted; sink health remains degraded
            // for operator action, but duplicate enqueue cannot revive it.
            logger?.warn?.('Orphan recovery page is dead-lettered; operator action required');
            db.prepare('UPDATE heads SET paged=1 WHERE head=?').run(headSha);
          } else if (pageResult?.queued === false && pageResult?.status !== 'delivered') {
            logger?.warn?.('Orphan recovery page was not queued; retrying next pass');
          } else {
            db.prepare('UPDATE heads SET paged=1 WHERE head=?').run(headSha);
          }
        } catch (error) {
          logger?.warn?.(`Orphan recovery page enqueue failed: ${text(error.message || error)}`);
        }
      }
      return { ...pending, outcome: 'recovery-exhausted' };
    }
    // Reserve and record an unknown outcome before any external call. A crash or
    // unknown outcome spends the attempt. A proven wait below refunds the
    // reservation; a missing receipt never implies that no launch happened.
    // Ownership probes and durable retry reservations remain physical fences.
    // The successor itself is always the generation selected by nextAction.
    if (ownership?.uncertain || !canDispatch) return pending;
    const action = selected.action;
    const attempt = { action, reason: 'outcome-unknown', at: now };
    outcomes.push(attempt);
    db.prepare('UPDATE heads SET attempts=attempts+1, outcomes=?, evidence=? WHERE head=?')
      .run(JSON.stringify(outcomes), JSON.stringify(attempt), headSha);
    logger?.log?.(`[watcher] ownerless-recovery repo=${repo} pr=${prNumber} head=${headSha} idle_minutes=${Math.floor(idleMs / 60000)} last_reason=${text(result?.reason || 'unknown').replace(/\s+/g, '_')} action=${action}`);
    logger?.info?.(`OWNERPROOF-01 executing shared decision ${selected.decisionKey} for ${repo} PR ${prNumber}@${headSha}`);
    let retry;
    try {
      if (signal?.aborted) throw signal.reason || new Error('orphan recovery aborted');
      retry = action === 'review'
        ? await requestBoundedOrphanReview({ rootDir, repo, prNumber, headSha,
          reviewStateRow, requestRereviewImpl, logger, db,
          decisionReasons: [selected.reason].filter(Boolean) })
        : await executor({ ownerProof: true, headSha, nextAction: selected });
      Object.assign(attempt, attemptSummary(retry), { triggered: retry?.triggered === true });
    } catch (error) {
      attempt.reason = text(error.message || error);
      retry = { ...attempt, code: error.code, status: error.status || error.statusCode };
      if (signal?.aborted) throw error;
    } finally {
      if (isRepairOwnedRefusal(retry || attempt)
        || (isOrphanRecoveryWait(retry || attempt) && !isSettledMergeNoLaunch(retry || attempt))) {
        outcomes.pop();
        db.prepare('UPDATE heads SET attempts=attempts-1, outcomes=?, evidence=? WHERE head=?')
          .run(JSON.stringify(outcomes), JSON.stringify(attempt), headSha);
      } else {
        db.prepare('UPDATE heads SET outcomes=?, evidence=? WHERE head=?')
          .run(JSON.stringify(outcomes), JSON.stringify(attempt), headSha);
      }
    }
    if (action === 'review') {
      return { ...pending, amaClosureResult: { ...pending.amaClosureResult, reviewRequest: retry } };
    }
    if (retry?.dispatched) return { outcome: 'ama-dispatched', amaClosureResult: retry };
    // A recovery daemon merge is a completed close, never a refused dispatch.
    if (retry?.reason === 'daemon-merged') return retry.daemonCleanMerge?.remoteMergedConfirmed === true
      ? { outcome: 'pr-terminal', terminalReason: 'merged', amaClosureResult: retry } : pending;
    if (recoveryExpired && !isRepairOwnedRefusal(retry)) return await pageTransition(`dispatch-refused:${text(retry?.reason || 'no-receipt')}`);
    return pending;
  } finally { try { db?.close(); } finally { fsImpl.closeSync(fd); } }
}
