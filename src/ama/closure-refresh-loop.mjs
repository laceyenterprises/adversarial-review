import { withRepositoryStateCycle } from '../repository-state-lock.mjs';
import { canonicalRepositoryArguments } from '../repository-names.mjs';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hasPendingSnapshotRefreshRearm, observeClosureWait, rearmClosureWaitOnCloserRevision } from './closure-wait.mjs';
import { bindClosureNextAction, reviseClosureNextAction } from './closure-next-action.mjs';
import { closureGateFactsKey } from './closure-gate-facts.mjs';
import { deriveNextActionSnapshot, nextAction } from '../pr-next-action.mjs';
import { requestWatcherWake } from '../watcher-wake.mjs';

export const CLOSURE_REFRESH_CYCLE_LIMIT = 3;

// Count consumed disagreements, including a second disagreement during the
// one allowed successor attempt. Submissions and changed decision keys cannot
// erase same-head debt. This is diagnostic evidence, never dispatch authority.
async function observeClosureDecisionMismatchWithinRepositoryState({ rootDir, repo, prNumber, result,
  now = Date.now(), env = process.env, observeWaitImpl = observeClosureWait }) {
  const shared = result?.nextActionShared;
  const headSha = shared?.decision?.head;
  if (result?.reason !== 'closure-decision-mismatch' || !headSha
    || shared.snapshot.head !== headSha || shared.snapshot.subjectKey !== `${repo}#${prNumber}`) return result;
  const dir = join(rootDir, 'data', 'ama-closure-waits');
  mkdirSync(dir, { recursive: true });
  const key = createHash('sha256').update(`${repo}#${prNumber}`).digest('hex');
  const db = new Database(join(dir, `${key}.db`));
  let cycles;
  try {
    db.exec('CREATE TABLE IF NOT EXISTS decision_mismatch_cycle (id INTEGER PRIMARY KEY CHECK(id=1), head TEXT NOT NULL, cycles INTEGER NOT NULL)');
    cycles = db.transaction(() => {
      const previous = db.prepare('SELECT * FROM decision_mismatch_cycle WHERE id=1').get();
      const count = previous?.head === headSha ? Math.min(2, previous.cycles + 1) : 1;
      db.prepare('INSERT OR REPLACE INTO decision_mismatch_cycle(id,head,cycles) VALUES (1,?,?)').run(headSha, count);
      return count;
    }).immediate();
  } finally { db.close(); }
  if (cycles < 2) return result;
  const closureBlocker = `closure-decision-mismatch-no-progress: head=${headSha} cycles=${cycles}`;
  const boundedWait = await observeWaitImpl({ rootDir, repo, prNumber, headSha, env, now,
    reason: closureBlocker, immediate: true, waitClass: 'closure-decision-mismatch' });
  return { ...result, reason: 'closure-decision-mismatch-escalated', closureBlocker, boundedWait,
    needsOperator: true, skipMergeAgent: true, recoveryWait: true };
}

export function snapshotRefreshDaemonDecision({ snapshot, decision }) {
  if (decision.reason !== 'snapshot-refresh') return null;
  const progress = snapshot.observations.progress?.value;
  if (progress?.daemonExecution?.headSha !== decision.head || progress.daemonExecution.handoffVerdict) return null;
  const released = reviseClosureNextAction({ snapshot, decision }, { progress: { ...progress, daemonExecution: null } });
  const selected = released.decision;
  return selected.action === 'daemon-merge' && selected.actor === 'daemon' && selected.head === decision.head
    ? released : null;
}

// Count settled refresh outcomes, never queue submissions or re-observations of
// in-flight work. This diagnostic evidence grants no merge/dispatch authority.
async function observeClosureRefreshLoopWithinRepositoryState({ rootDir, repo, prNumber, shared, result,
  now = Date.now(), env = process.env, observeWaitImpl = observeClosureWait,
  rearmWaitImpl = rearmClosureWaitOnCloserRevision, closerRevision, wakeImpl = requestWatcherWake, logger = console }) {
  if (!shared || !result || result.backgroundDispatch) return result;
  const { snapshot, decision } = shared;
  const headSha = decision.head;
  if (!headSha || snapshot.head !== headSha) return result;
  const refresh = !result.dispatched && decision.reason === 'snapshot-refresh';
  const observations = snapshot.observations;
  const storedExecution = observations.progress?.value?.daemonExecution;
  const execution = storedExecution?.headSha === headSha ? storedExecution : null;
  const declineReason = execution?.reason || null;
  const facts = Object.fromEntries(['pr', 'checks', 'reviews'].map(name => [name, {
    state: observations[name]?.state, value: observations[name]?.value,
  }]));
  const fingerprint = createHash('sha256').update(closureGateFactsKey({
    facts, declineReason, reasons: execution?.reasons || [],
  })).digest('hex');
  const dir = join(rootDir, 'data', 'ama-closure-waits');
  mkdirSync(dir, { recursive: true });
  const key = createHash('sha256').update(`${repo}#${prNumber}`).digest('hex');
  const db = new Database(join(dir, `${key}.db`));
  let cycles;
  let exhaustedRetry;
  try {
    const deadline = decision.deadline;
    // A pass can reconstruct the original decision after a restart. Persist
    // retry ownership separately from the settled-outcome counter.
    if (refresh && !execution && deadline?.anchorSource === 'durable'
      && (result.recoveryWait || result.reason === 'snapshot-refresh')) {
      if (!snapshot.anchors?.snapshotRefreshRetryAt && now < Date.parse(deadline.at)) return result;
      const retry = db.transaction(() => {
        db.exec('CREATE TABLE IF NOT EXISTS snapshot_refresh_retry (head TEXT PRIMARY KEY, started INTEGER NOT NULL, wake_requested INTEGER NOT NULL DEFAULT 0)');
        if (!db.prepare("SELECT 1 FROM pragma_table_info('snapshot_refresh_retry') WHERE name='wake_requested'").get()) {
          db.exec('ALTER TABLE snapshot_refresh_retry ADD COLUMN wake_requested INTEGER NOT NULL DEFAULT 0');
        }
        db.prepare('INSERT OR IGNORE INTO snapshot_refresh_retry(head, started) VALUES (?, ?)').run(headSha, now);
        return db.prepare('SELECT started FROM snapshot_refresh_retry WHERE head=?').get(headSha);
      }).immediate();
      const refreshed = deriveNextActionSnapshot({ base: { ...snapshot, generation: (snapshot.generation || 0) + 1 },
        anchors: { snapshotRefreshRetryAt: new Date(retry.started).toISOString() } });
      const next = nextAction(refreshed);
      const pending = { ...result, nextAction: next, recoveryWait: true, skipMergeAgent: true };
      const pair = { snapshot: refreshed, decision: next };
      if (now < Date.parse(next.deadline.at)) {
        db.transaction(() => {
          const row = db.prepare('SELECT wake_requested FROM snapshot_refresh_retry WHERE head=? AND started=?')
            .get(headSha, retry.started);
          if (!row || row.wake_requested) return;
          try {
            wakeImpl({ rootDir, repo, prNumber, headSha, requestedAt: new Date(now).toISOString(),
              reason: 'snapshot-refresh-retry' });
          } catch (error) {
            logger?.warn?.(`[watcher] snapshot refresh wake failed for ${repo}#${prNumber}: ${error.message}`);
            return;
          }
          db.prepare('UPDATE snapshot_refresh_retry SET wake_requested=1 WHERE head=?').run(headSha);
        }).immediate();
        return bindClosureNextAction(pending, pair);
      }
      exhaustedRetry = { pending, pair };
    } else {
      db.exec('CREATE TABLE IF NOT EXISTS refresh_cycle (id INTEGER PRIMARY KEY CHECK(id=1), head TEXT NOT NULL, fingerprint TEXT NOT NULL, cycles INTEGER NOT NULL)');
      cycles = db.transaction(() => {
        if (!refresh) {
          db.prepare('DELETE FROM refresh_cycle').run();
          if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='snapshot_refresh_retry'").get()) {
            db.prepare('DELETE FROM snapshot_refresh_retry WHERE head=?').run(headSha);
          }
          return 0;
        }
        const previous = db.prepare('SELECT * FROM refresh_cycle WHERE id=1').get();
        const count = previous?.head === headSha && previous.fingerprint === fingerprint
          ? Math.min(CLOSURE_REFRESH_CYCLE_LIMIT, previous.cycles + 1) : 1;
        db.prepare('INSERT OR REPLACE INTO refresh_cycle(id,head,fingerprint,cycles) VALUES (1,?,?,?)')
          .run(headSha, fingerprint, count);
        return count;
      }).immediate();
    }
  } finally { db.close(); }
  if (exhaustedRetry) {
    const { pending, pair } = exhaustedRetry;
    const reason = 'snapshot-refresh-deadline-exhausted';
    const boundedWait = await observeWaitImpl({ rootDir, repo, prNumber, headSha, env, now,
      reason, immediate: true, waitClass: reason });
    return bindClosureNextAction({ ...pending, reason, closureBlocker: reason, boundedWait, needsOperator: true }, pair);
  }
  if (cycles < CLOSURE_REFRESH_CYCLE_LIMIT) return result;
  // CLOSERREARM-01: the wait was spent by other closer code, and without the
  // stored decline this head is a clean, green, mergeable daemon candidate. Give
  // the daemon path one fresh bounded attempt for this (head, revision).
  if (snapshotRefreshDaemonDecision(shared)) {
    const identity = { rootDir, repo, prNumber, headSha, closerRevision };
    const rearm = await rearmWaitImpl({ ...identity, now, waitClass: 'snapshot-refresh' });
    if (rearm?.granted || hasPendingSnapshotRefreshRearm(identity)) return { ...result, recoveryWait: true,
      retryAfterMs: 30_000, snapshotRefreshRearm: { headSha, pending: true } };
  }
  const closureBlocker = `snapshot-refresh-no-progress: daemon:${declineReason || 'unknown'} cycles=${cycles}`;
  const boundedWait = await observeWaitImpl({ rootDir, repo, prNumber, headSha, env, now,
    reason: closureBlocker, immediate: true, waitClass: 'snapshot-refresh' });
  return { ...result, closureBlocker, boundedWait, needsOperator: true, skipMergeAgent: true,
    recoveryWait: true };
}

export async function observeClosureDecisionMismatch(args = {}, ...rest) {
  return withRepositoryStateCycle(args.rootDir, () =>
    observeClosureDecisionMismatchWithinRepositoryState(canonicalRepositoryArguments(args.rootDir, args), ...rest));
}

export async function observeClosureRefreshLoop(args = {}, ...rest) {
  return withRepositoryStateCycle(args.rootDir, () =>
    observeClosureRefreshLoopWithinRepositoryState(canonicalRepositoryArguments(args.rootDir, args), ...rest));
}
