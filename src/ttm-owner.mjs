// HOLDOWNER-01: observation only. No admission, retries or routing live here.
import { pendingRepairEpoch, repairOwnerProofOverdue, repairOwnerOperatorAction } from './repair-epochs.mjs';
import { isOperatorHeld } from './operator-hold-labels.mjs';
import { readAmaCloserLease, readAmaCloserDispatchLease } from './ama/closer-lease.mjs';
import { readActiveClosureCiWait } from './ama/closure-wait.mjs';
import { readAmaCloserDispatchRecordsForPR } from './ama/dispatch-record-read.mjs';
import { readHammerStopForHead, readHammerStopHoldForHead } from './ama/hammer-stop-hold.mjs';
import { listFollowUpJobsInDir } from './follow-up-jobs.mjs';
import { launchRequestInFlight } from './ama/launch-request-status.mjs';
import { boundedOwnershipRead } from './ownership-read.mjs';
import { loadAwareTimeoutMs } from './load-aware-timeout.mjs';

export const OWNERLESS_GRACE_MINUTES = 7; // five-minute poll plus two-minute margin
const time = value => Date.parse(value || '');
const RELEASE_CONDITIONS = new Set(['hammer-inputs-change', 'quota-reset-time']);
export const createTtmStuckPageReadBudget = () => ({ remaining: 2 });
const STUCK_LOOKUP_TIMEOUT_MS = 10_000;
const MOVED_HEAD_RETRY_MS = 15 * 60_000;
const stuckLookupsByDb = new WeakMap();

function holdDeclineReason(hold) {
  if (hold.releasedAt) return 'released';
  if (!RELEASE_CONDITIONS.has(hold.releaseCondition)) return 'no machine-checkable release condition';
  if (!Number.isFinite(time(hold.deadline))) return 'no deadline';
  return 'deadline expired';
}

/** Exactly one selected owner, or a diagnostic naming every declined lane. */
export function resolveTtmOwner({ labels = [], review = {}, closers = [], holds = [], repairEpoch = null, closureCiWait = null } = {}, nowIso) {
  if (isOperatorHeld(labels)) return { owner: 'operator-hold', reason: 'operator hold label' };
  if (closers.some(closer => closer.live === true)) return { owner: 'live-closer', reason: 'non-terminal closer or remediator' };
  if (repairEpoch?.id && !repairEpoch.reviewHead && !repairEpoch.terminalAt) {
    if (repairEpoch.ownerState === 'decision-held') {
      return { owner: 'operator', reason: 'repair-decision-held', repairEpoch: repairEpoch.id,
        ownerLive: repairEpoch.ownerLive ?? null };
    }
    if (repairEpoch.ownerState === 'absent-unfenced') {
      return { owner: 'operator', reason: `repair epoch ${repairEpoch.id} lacks an enqueue fence`,
        repairEpoch: repairEpoch.id };
    }
    if (repairEpoch.publisherObservation?.operatorRequired) {
      return { owner: 'operator', reason: `repair epoch ${repairEpoch.id} has unproven publication identity`,
        repairEpoch: repairEpoch.id };
    }
    if (repairOwnerProofOverdue(repairEpoch)) {
      return { owner: 'operator', reason: `repair epoch ${repairEpoch.id} has unproven dispatch ownership`
        + ` (operator action: ${repairOwnerOperatorAction(repairEpoch).action})`,
        repairEpoch: repairEpoch.id };
    }
    return { owner: 'repair-worker', reason: `repair epoch ${repairEpoch.id}`, repairEpoch: repairEpoch.id };
  }
  const activeHold = holds.find(hold => RELEASE_CONDITIONS.has(hold.releaseCondition) && Number.isFinite(time(hold.deadline))
    && time(hold.deadline) > time(nowIso) && !hold.releasedAt);
  if (activeHold) return { owner: 'hold', reason: activeHold.reason, hold: activeHold };
  if (review.live || (!review.suppressed && ['pending', 'pending-upstream', 'ci-blocked', 'reviewing'].includes(review.status))) {
    return { owner: 'review-lane', reason: `review ${review.status}` };
  }
  if (closureCiWait) return { owner: 'closure-wait', reason: closureCiWait.reason };
  return { owner: null, reason: [
    review.suppressed ? `review suppressed: ${review.reason}` : `review declined: ${review.status || 'missing'}`,
    'no live closer',
    holds.length ? holds.map(hold => `hold ${hold.reason}: ${holdDeclineReason(hold)}`).join('; ') : 'no hold',
    'no operator hold',
  ].join('; ') };
}

export function ensureTtmOwnerSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ttm_owner_state (
    repo TEXT NOT NULL, pr_number INTEGER NOT NULL, head_sha TEXT NOT NULL,
    review_suppressed INTEGER NOT NULL DEFAULT 0, review_reason TEXT,
    observed_at TEXT NOT NULL, ownerless_since TEXT,
    PRIMARY KEY (repo, pr_number)
  );
  CREATE TABLE IF NOT EXISTS ttm_stuck_pages (
    repo TEXT NOT NULL, pr_number INTEGER NOT NULL, head_sha TEXT NOT NULL,
    paged_at TEXT NOT NULL, PRIMARY KEY (repo, pr_number, head_sha)
  );`);
}

// Called only with decisions already made by the reviewer gates. A diagnostic
// write failure cannot change the caller's routing decision.
export function observeTtmReviewLane(db, { repo, prNumber, headSha, suppressed, reason = null,
  observedAt = new Date().toISOString() }, logger = console) {
  if (!headSha) return;
  try {
    ensureTtmOwnerSchema(db);
    // An unchanged observation only moves `observed_at`, which no decision reads
    // and which the tracker's per-tick sync (`syncTtmOwnership`) refreshes for
    // every open row. Skipping it avoids one fsync'd commit per PR per poll.
    const prior = db.prepare('SELECT head_sha, review_suppressed, review_reason FROM ttm_owner_state WHERE repo = ? AND pr_number = ?')
      .get(repo, prNumber);
    if (prior && prior.head_sha === headSha && (suppressed === undefined
      || (prior.review_suppressed === Number(Boolean(suppressed)) && prior.review_reason === reason))) return;
    db.prepare(`INSERT INTO ttm_owner_state
      (repo, pr_number, head_sha, review_suppressed, review_reason, observed_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(repo, pr_number) DO UPDATE SET
      ownerless_since = CASE WHEN head_sha = excluded.head_sha THEN ownerless_since ELSE NULL END,
      review_suppressed = CASE WHEN ? AND head_sha = excluded.head_sha THEN review_suppressed ELSE excluded.review_suppressed END,
      review_reason = CASE WHEN ? AND head_sha = excluded.head_sha THEN review_reason ELSE excluded.review_reason END,
      head_sha = excluded.head_sha, observed_at = excluded.observed_at`)
      .run(repo, prNumber, headSha, Number(Boolean(suppressed)), reason, observedAt, Number(suppressed === undefined), Number(suppressed === undefined));
  } catch (error) { logger.warn?.(`[ttm-owner] observation failed: ${error.message}`); }
}

function readState(db, row) {
  try { return db.prepare('SELECT * FROM ttm_owner_state WHERE repo = ? AND pr_number = ?').get(row.repo, row.prNumber); }
  catch (error) { if (/no such table/.test(error.message)) return null; throw error; }
}

export function readTtmOwnerEvidence(rootDir, row, state, { hqRoot, env } = {}) {
  const headSha = row.headSha || state?.head_sha;
  const headState = state?.head_sha === headSha ? state : null;
  const identity = { repo: row.repo, prNumber: row.prNumber, headSha };
  const closers = [];
  const holds = [];
  if (rootDir && headSha) {
    const lease = readAmaCloserLease(rootDir, identity);
    const records = readAmaCloserDispatchRecordsForPR(rootDir, identity);
    // Dispatches remain keyed to the original head when the closer pushes.
    for (const record of records) {
      const linkedLease = readAmaCloserDispatchLease(rootDir, record);
      const live = launchRequestInFlight({ ok: true, row: { status: record.terminalLaunchStatus || record.lastObservedStatus } });
      closers.push({ live: live === true && linkedLease?.status !== 'terminal'
        || live !== false && ['pending', 'dispatched'].includes(linkedLease?.status) });
    }
    const currentRecord = records.find(record => record.headSha === headSha);
    if (!currentRecord || lease?.status === 'pending' && !lease.lrqId) {
      closers.push({ live: ['pending', 'dispatched'].includes(lease?.status) });
    }
    for (const { job } of listFollowUpJobsInDir(rootDir, 'inProgress', { ...identity, caseInsensitiveRepo: true })) {
      const worker = job.remediationWorker;
      if (worker) closers.push({ live: !job.completion && launchRequestInFlight({ ok: true,
        row: { status: worker.status || worker.lastObservedStatus || (worker.state === 'spawned' ? 'running' : worker.state) } }) === true });
    }
    const stop = readHammerStopForHead({ ...identity, hqRoot, reviewedSha: row.reviewedHeadSha });
    if (stop) {
      const hold = readHammerStopHoldForHead({ ...identity, rootDir, stopKey: stop.stopKey });
      if (hold && !hold.releasedAt) holds.push({ reason: stop.predicate,
        releaseCondition: hold.inputs ? 'hammer-inputs-change' : null,
        deadline: hold.deadlineSource ? hold.retryAfter || hold.deadline : null, releasedAt: hold.releasedAt });
    }
  }
  if (row.quotaResetAt) holds.push({ reason: 'review quota reset', releaseCondition: 'quota-reset-time', deadline: row.quotaResetAt });
  const evidence = { labels: row.labels, closers, holds,
    repairEpoch: rootDir ? pendingRepairEpoch(rootDir, identity) : null,
    closureCiWait: null,
    review: { status: row.reviewStatus,
      live: row.reviewStatus === 'reviewing' && time(row.reviewerLeaseExpiresAt) > time(row.observedAt),
      suppressed: Boolean(headState?.review_suppressed) || row.reviewerLeaseExpiredMinutes != null,
      reason: headState?.review_reason || (row.reviewerLeaseExpiredMinutes != null ? 'reviewer-lease-expired' : null) } };
  if (rootDir && !resolveTtmOwner(evidence, row.observedAt).owner) {
    evidence.closureCiWait = readActiveClosureCiWait({ rootDir, ...identity }, time(row.observedAt), env);
  }
  return evidence;
}

export function attachTtmOwnership(db, rows, { observedAt, rootDir, hqRoot, env, readEvidence = readTtmOwnerEvidence }) {
  return rows.map(row => {
    if (row.prState !== 'open' || row.mergedAt) return row;
    const state = readState(db, row);
    const headSha = row.headSha || state?.head_sha;
    const headState = state?.head_sha === headSha ? state : null;
    let ownership;
    try {
      ownership = resolveTtmOwner(readEvidence(rootDir, { ...row, headSha, observedAt }, headState, { hqRoot, env }), observedAt);
    } catch (error) {
      // One unreadable local record must not swallow every other PR's STUCK
      // flags. Unknown evidence cannot prove ownership; report the gap.
      ownership = isOperatorHeld(row.labels) ? { owner: 'operator-hold', reason: 'operator hold label' }
        : { owner: null, reason: `ownership evidence unreadable: ${error.code || error.name}` };
    }
    return { ...row, headSha, ownership,
      ownerlessSince: ownership.owner ? null : headState?.ownerless_since || observedAt,
      ownerlessMinutes: !ownership.owner && headState?.ownerless_since
        ? Math.max(0, (time(observedAt) - time(headState.ownerless_since)) / 60_000) : 0 };
  });
}

export function syncTtmOwnership(db, rows, observedAt) {
  ensureTtmOwnerSchema(db);
  db.transaction(() => {
    for (const row of rows) {
      if (!row.ownership) continue;
      db.prepare(`INSERT INTO ttm_owner_state (repo, pr_number, head_sha, observed_at, ownerless_since)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(repo, pr_number) DO UPDATE SET
        review_suppressed = CASE WHEN head_sha = excluded.head_sha THEN review_suppressed ELSE 0 END,
        review_reason = CASE WHEN head_sha = excluded.head_sha THEN review_reason ELSE NULL END,
        head_sha = excluded.head_sha, observed_at = excluded.observed_at,
        ownerless_since = excluded.ownerless_since`)
        .run(row.repo, row.prNumber, row.headSha || '', observedAt, row.ownerlessSince);
    }
    db.prepare(`UPDATE ttm_owner_state SET ownerless_since = NULL WHERE NOT EXISTS
      (SELECT 1 FROM reviewed_prs r WHERE r.repo = ttm_owner_state.repo AND r.pr_number = ttm_owner_state.pr_number
       AND r.pr_state = 'open' AND r.merged_at IS NULL)`).run();
  })();
}

export async function pageTtmStuckFlags(db, flags, { deliverAlertFn, observedAt, readLivePr, stuckPageReadBudget = createTtmStuckPageReadBudget(), logger = console }) {
  if (typeof deliverAlertFn !== 'function') return;
  const groups = new Map();
  for (const flag of flags) {
    if (flag.progressClass !== 'stuck') continue;
    const key = JSON.stringify([flag.repo, flag.prNumber]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(flag);
  }
  if (groups.size === 0) return;

  const now = time(observedAt);
  const priorLookups = stuckLookupsByDb.get(db) ?? new Map();
  stuckLookupsByDb.set(db, priorLookups);
  for (const [key, lookup] of priorLookups) {
    if (now - lookup.at >= MOVED_HEAD_RETRY_MS) priorLookups.delete(key);
  }
  const receipt = db.prepare('SELECT 1 FROM ttm_stuck_pages WHERE repo = ? AND pr_number = ? AND head_sha = ?');
  const candidates = [];
  for (const siblings of groups.values()) {
    const [flag] = siblings;
    const { repo, prNumber } = flag;
    const head = flag.details.headSha || '';
    const key = JSON.stringify([repo, prNumber, head]);
    const prior = priorLookups.get(key);
    if (prior?.moved || receipt.get(repo, prNumber, head)) continue;
    candidates.push({ repo, prNumber, head, key, siblings, lastLookupAt: prior?.at ?? -Infinity });
  }
  if (candidates.length === 0) return;

  // Give deferred flags a turn before retrying failed reads or deliveries.
  candidates.sort((a, b) => a.lastLookupAt - b.lastLookupAt);
  const { fetchLivePRLifecycle, persistPRStateToMirror } = await import('./review-state.mjs');
  for (const { repo, prNumber, head, key, siblings } of candidates) {
    if (stuckPageReadBudget.remaining <= 0) break;
    stuckPageReadBudget.remaining--;
    const lookup = { at: now, moved: false };
    priorLookups.set(key, lookup);
    const controller = new AbortController();
    let live;
    try {
      live = await boundedOwnershipRead(
        () => (readLivePr ?? fetchLivePRLifecycle)({ repo, prNumber, signal: controller.signal }),
        loadAwareTimeoutMs(STUCK_LOOKUP_TIMEOUT_MS),
      );
    } finally { controller.abort(); }
    if (live?.prState === 'merged' || live?.prState === 'closed') {
      try {
        persistPRStateToMirror(null, { db, repo, prNumber, prState: live.prState,
          mergedAt: live.mergedAt, closedAt: live.closedAt });
      } catch (error) { logger.warn?.(`[ttm-owner] terminal PR mirror update failed: ${error.message}`); }
      continue;
    }
    if (live?.prState === 'open' && head && live.headSha && live.headSha !== head) {
      lookup.moved = true;
      continue;
    }
    try {
      await deliverAlertFn(`Adversarial-watcher: ${repo}#${prNumber} head=${head || 'unknown'} STUCK: `
        + siblings.map(other => `${other.flagKind}: ${other.details?.stallReason || other.flagKind}`).join('; '), {
        event: 'adversarial_review.pr_progress_stalled', payload: { repo, prNumber, headSha: head, flags: siblings },
      });
      db.prepare('INSERT OR IGNORE INTO ttm_stuck_pages (repo, pr_number, head_sha, paged_at) VALUES (?, ?, ?, ?)')
        .run(repo, prNumber, head, observedAt);
    } catch (error) { logger.error?.(`[ttm-owner] STUCK page failed: ${error.message}`); }
  }
}
