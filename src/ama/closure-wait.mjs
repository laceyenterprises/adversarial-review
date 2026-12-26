import { withRepositoryStateCycle, withRepositoryStateRead } from '../repository-state-lock.mjs';
import { canonicalRepositoryArguments } from '../repository-names.mjs';
import { loadAwareTimeoutMs } from '../load-aware-timeout.mjs';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { REVIEW_SERVICE_REVISION } from '../review-service-revision.mjs';
import { WATCHER_POLL_INTERVAL_MS } from '../watcher-poll-interval.mjs';

export const CLOSURE_WAIT_BOUND_MS = 30 * 60 * 1000;
export const CLOSURE_WAIT_RETRY_MS = 30_000;
export const RETRIGGER_REVIEW_FAILURE_ALERT = 'retrigger-review-processing-failed';
const CI_WAIT_FRESHNESS_MS = WATCHER_POLL_INTERVAL_MS + 120_000;
const CI_WAIT_REASON = /^action=wait-for-CI actor=ci reason=(\S+) head=(\S+)(?: |$)/;

async function page(text, options) {
  if (process.env.NODE_TEST_CONTEXT) throw new Error('offline tests must inject pageImpl');
  const { deliverAlert } = await import('../alert-delivery.mjs');
  return deliverAlert(text, options);
}

// Every wait observation runs this, so it probes only the wait table. The
// re-arm receipt table has its own migration, run by the re-arm writer alone.
function migrateWaitColumns(db) {
  db.transaction(() => {
    const columns = db.prepare('PRAGMA table_info(waits_by_class)').all().map(column => column.name);
    if (!columns.includes('last_paged')) db.exec('ALTER TABLE waits_by_class ADD COLUMN last_paged INTEGER');
    if (!columns.includes('closer_revision')) db.exec('ALTER TABLE waits_by_class ADD COLUMN closer_revision TEXT');
    if (!columns.includes('ci_observed_at')) db.exec('ALTER TABLE waits_by_class ADD COLUMN ci_observed_at INTEGER');
  }).immediate();
}

function migrateRearmReceipts(db) {
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS wait_rearms (head TEXT NOT NULL, class TEXT NOT NULL, revision TEXT NOT NULL, granted INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(head, class, revision))');
    const rearmColumns = db.prepare('PRAGMA table_info(wait_rearms)').all();
    if (!rearmColumns.some(column => column.name === 'settled')) {
      db.exec('ALTER TABLE wait_rearms ADD COLUMN settled INTEGER NOT NULL DEFAULT 1');
    }
  }).immediate();
}

function waitFile(rootDir, repo, prNumber) {
  return join(rootDir, 'data', 'ama-closure-waits', `${createHash('sha256').update(`${repo}#${prNumber}`).digest('hex')}.db`);
}

function closureWaitBoundMs(env) {
  const requested = Number(env.AMA_CLOSURE_WAIT_BOUND_MS);
  const baseMs = Number.isFinite(requested) && requested > 0 ? requested : CLOSURE_WAIT_BOUND_MS;
  return loadAwareTimeoutMs(baseMs, { maxMs: Infinity });
}

export function readActiveClosureCiWait(args, now, env = process.env) {
  if (!args.headSha || !Number.isFinite(now)) return null;
  return withRepositoryStateRead(args.rootDir, () => {
    const { rootDir, repo, prNumber, headSha } = canonicalRepositoryArguments(args.rootDir, args);
    const file = waitFile(rootDir, repo, prNumber);
    if (!existsSync(file)) return null;
    let db;
    try {
      db = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
      const row = db.prepare("SELECT started, reason, paged, ci_observed_at FROM waits_by_class WHERE head=? AND class='bounded-wait'").get(headSha);
      const match = CI_WAIT_REASON.exec(row?.reason);
      if (!match || match[2] !== headSha || row.paged || !Number.isFinite(row.started)
        || !Number.isFinite(row.ci_observed_at) || row.ci_observed_at > now
        || now - row.ci_observed_at >= CI_WAIT_FRESHNESS_MS
        || row.started > now || now - row.started >= closureWaitBoundMs(env)) return null;
      return { reason: `wait-for-CI ${match[1]}` };
    } catch (error) {
      if (['SQLITE_BUSY', 'SQLITE_CANTOPEN', 'ENOENT'].includes(error.code)
        || /no such (table|column)/i.test(error.message)) return null;
      throw error;
    } finally { db?.close(); }
  });
}

export function daemonHandoffReceipt(args, update) {
  return withRepositoryStateRead(args.rootDir, () => {
    const { rootDir, repo, prNumber } = canonicalRepositoryArguments(args.rootDir, args);
    const file = waitFile(rootDir, repo, prNumber);
    if (update) mkdirSync(join(rootDir, 'data', 'ama-closure-waits'), { recursive: true });
    else if (!existsSync(file)) return null;
    const db = new Database(file, { readonly: !update });
    try {
      if (update) db.exec('CREATE TABLE IF NOT EXISTS daemon_handoff (id INTEGER PRIMARY KEY CHECK(id=1), execution TEXT NOT NULL)');
      else if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='daemon_handoff'").get()) return null;
      const read = () => JSON.parse(db.prepare('SELECT execution FROM daemon_handoff WHERE id=1').get()?.execution ?? 'null');
      if (!update) return read();
      return db.transaction(() => {
        const prior = read();
        const next = update(prior);
        if (next === null) db.prepare('DELETE FROM daemon_handoff WHERE id=1').run();
        else if (next !== prior) db.prepare('INSERT OR REPLACE INTO daemon_handoff VALUES (1, ?)').run(JSON.stringify(next));
        return next;
      }).immediate();
    } finally { db.close(); }
  });
}

// CLOSERREARM-01: a bounded wait spent by one revision of the closer's code gets
// one fresh wait when a different revision runs. The receipt is permanent and
// keyed by (head, class, revision), so one revision never re-arms a wait twice.
// A wait that recorded no revision proves no change and re-arms nothing.
export async function rearmClosureWaitOnCloserRevision(args = {}) {
  return withRepositoryStateCycle(args.rootDir, () => rearmWithinRepositoryCycle(canonicalRepositoryArguments(args.rootDir, args)));
}

function rearmWithinRepositoryCycle({ rootDir, repo, prNumber, headSha, waitClass = 'bounded-wait',
  now = Date.now(), closerRevision = REVIEW_SERVICE_REVISION }) {
  const refuse = reason => ({ granted: false, reason });
  if (typeof closerRevision !== 'string' || !closerRevision || !headSha) return refuse('revision-or-head-unknown');
  const dir = join(rootDir, 'data', 'ama-closure-waits');
  mkdirSync(dir, { recursive: true });
  const db = new Database(waitFile(rootDir, repo, prNumber));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS waits_by_class (head TEXT, class TEXT, started INTEGER NOT NULL, reason TEXT, paged INTEGER DEFAULT 0, PRIMARY KEY(head, class))');
    migrateWaitColumns(db);
    migrateRearmReceipts(db);
    return db.transaction(() => {
      const row = db.prepare('SELECT * FROM waits_by_class WHERE head=? AND class=?').get(headSha, waitClass);
      if (!row) return refuse('not-exhausted');
      if (!row.closer_revision) return refuse('revision-unrecorded');
      if (row.closer_revision === closerRevision) return refuse('same-revision');
      if (db.prepare('INSERT OR IGNORE INTO wait_rearms(head, class, revision, granted, settled) VALUES (?, ?, ?, ?, 0)')
        .run(headSha, waitClass, closerRevision, now).changes !== 1) return refuse('already-rearmed');
      return { granted: true, reason: 'closer-revision-changed', spentRevision: row.closer_revision };
    }).immediate();
  } finally { db.close(); }
}

// This read runs for every daemon candidate with a wait file, so it is one
// statement. A legacy table without `settled`, or no table at all, carries no
// pending handoff; the next re-arm writer migrates it.
export function hasPendingSnapshotRefreshRearm(args = {}) {
  return withRepositoryStateRead(args.rootDir, () => {
    const { rootDir, repo, prNumber, headSha, closerRevision = REVIEW_SERVICE_REVISION } =
      canonicalRepositoryArguments(args.rootDir, args);
    if (!headSha || !closerRevision) return false;
    const file = waitFile(rootDir, repo, prNumber);
    if (!existsSync(file)) return false;
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return Boolean(db.prepare("SELECT 1 FROM wait_rearms WHERE head=? AND class='snapshot-refresh' AND revision=? AND settled=0")
        .get(headSha, closerRevision));
    } catch (error) {
      if (/no such (table|column)/i.test(error?.message || '')) return false;
      throw error;
    } finally { db.close(); }
  });
}

export function settleSnapshotRefreshRearm(args = {}) {
  return withRepositoryStateRead(args.rootDir, () => {
    const { rootDir, repo, prNumber, headSha, closerRevision = REVIEW_SERVICE_REVISION } =
      canonicalRepositoryArguments(args.rootDir, args);
    const db = new Database(waitFile(rootDir, repo, prNumber), { fileMustExist: true });
    try {
      return db.transaction(() => {
        const settled = db.prepare("UPDATE wait_rearms SET settled=1 WHERE head=? AND class='snapshot-refresh' AND revision=? AND settled=0")
          .run(headSha, closerRevision).changes === 1;
        if (settled) {
          db.prepare("DELETE FROM waits_by_class WHERE head=? AND class='snapshot-refresh' AND closer_revision<>?")
            .run(headSha, closerRevision);
          db.prepare('DELETE FROM refresh_cycle WHERE head=?').run(headSha);
        }
        return settled;
      }).immediate();
    } finally { db.close(); }
  });
}

// SQLite serializes observations across ticks/processes. Reserve the page before
// handing it off, keep durable queue receipts, and refund if the handoff throws.
export async function observeClosureWait(args = {}) {
  return withRepositoryStateCycle(args.rootDir, () => observeClosureWaitWithinRepositoryCycle(canonicalRepositoryArguments(args.rootDir, args)));
}

async function observeClosureWaitWithinRepositoryCycle({ rootDir, repo, prNumber, headSha, reason,
  now = Date.now(), env = process.env, pageImpl = page, immediate = false, waitClass = null, startedAt = null, progress = false,
  launchWait = null, launchAlive = false, anchorOnly = false, repeatAfterMs = null,
  onAlertFailure = null, closerRevision = REVIEW_SERVICE_REVISION }) {
  const reasonClass = waitClass || 'bounded-wait';
  const boundMs = closureWaitBoundMs(env);
  const dir = join(rootDir, 'data', 'ama-closure-waits');
  mkdirSync(dir, { recursive: true });
  // Overload is one host incident. Keep every PR's retry debt in its owner
  // record, but share the durable page latch across all PRs and heads.
  const hostOverload = reasonClass === 'host-overload';
  if (hostOverload) headSha = 'host-overload';
  const key = createHash('sha256').update(hostOverload ? 'host-overload' : `${repo}#${prNumber}`).digest('hex');
  const db = new Database(join(dir, `${key}.db`));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS waits_by_class (head TEXT, class TEXT, started INTEGER NOT NULL, reason TEXT, paged INTEGER DEFAULT 0, PRIMARY KEY(head, class))');
    migrateWaitColumns(db);
    const result = db.transaction(() => {
      if (['final-round', 'closure-lifetime-exhausted'].includes(reasonClass)) {
        // One receipt per PR: a new head is progress, not a new page budget.
        const previous = db.prepare('SELECT head FROM waits_by_class WHERE class=? ORDER BY started DESC LIMIT 1').get(reasonClass);
        if (previous && previous.head !== headSha) {
          const paged = db.prepare('SELECT MAX(paged) AS paged FROM waits_by_class WHERE class=?').get(reasonClass).paged;
          db.prepare('DELETE FROM waits_by_class WHERE class=?').run(reasonClass);
          db.prepare('INSERT INTO waits_by_class(head,class,started,reason,paged) VALUES (?,?,?,?,?)')
            .run(headSha, reasonClass, now, reason, paged);
        }
      }
      // The revision is part of the wait: the code that first spent it owns the
      // record, and later observations by other code never rewrite it.
      const firstObserved = db.prepare('INSERT OR IGNORE INTO waits_by_class(head, class, started, reason, closer_revision) VALUES (?, ?, ?, ?, ?)')
        .run(headSha, reasonClass, Number.isFinite(startedAt) ? Math.min(now, startedAt) : now, reason,
          typeof closerRevision === 'string' && closerRevision ? closerRevision : null).changes === 1;
      db.prepare(`
        UPDATE waits_by_class
        SET reason=?
        WHERE head=? AND class=?
      `).run(reason, headSha, reasonClass);
      // CI ownership is an observation, separate from the durable page budget.
      // Another wait on this head supersedes it without resetting that budget.
      if (!hostOverload && reasonClass !== RETRIGGER_REVIEW_FAILURE_ALERT) {
        const ciObservedAt = reasonClass === 'bounded-wait' && !anchorOnly
          && CI_WAIT_REASON.exec(reason)?.[2] === headSha ? now : null;
        db.prepare("UPDATE waits_by_class SET ci_observed_at=? WHERE head=? AND class='bounded-wait'")
          .run(ciObservedAt, headSha);
      }
      // Retained launches carry durable progress timestamps. Apply them to an
      // existing final-round wait too. Ignore future timestamps here so clock
      // skew cannot turn each poll into fresh progress.
      if (['final-round', 'closure-lifetime-exhausted'].includes(reasonClass) && Number.isFinite(startedAt) && startedAt <= now) {
        db.prepare('UPDATE waits_by_class SET started=MAX(started, ?) WHERE head=? AND class=?')
          .run(startedAt, headSha, reasonClass);
      }
      const row = db.prepare('SELECT * FROM waits_by_class WHERE head=? AND class=?').get(headSha, reasonClass);
      if (progress) db.prepare('UPDATE waits_by_class SET started=? WHERE head=? AND class=?').run(now, headSha, reasonClass);
      // A running background launch borrows its own execution window without
      // erasing the original wait debt. Refusal or restart removes this credit.
      const launching = ['final-round', 'closure-lifetime-exhausted'].includes(reasonClass) && Number.isFinite(launchWait?.startedAt)
        && launchWait.startedAt <= now && Number.isFinite(launchWait.boundMs) && launchWait.boundMs > 0;
      const exhausted = immediate || (launching
        ? now - launchWait.startedAt >= launchWait.boundMs
        : !progress && now - row.started >= boundMs);
      const repeating = Number.isFinite(repeatAfterMs) && repeatAfterMs > 0;
      const pageDue = !row.paged || (repeating && (row.last_paged === null || now - row.last_paged >= repeatAfterMs));
      const notify = !anchorOnly && exhausted && pageDue;
      if (notify) db.prepare('UPDATE waits_by_class SET paged=1, last_paged=? WHERE head=? AND class=?')
        .run(now, headSha, reasonClass);
      return { exhausted, notify, firstObserved, startedAt: launching ? launchWait.startedAt : progress ? now : row.started,
        previousPaged: row.paged, previousLastPaged: row.last_paged,
        lastPagedAt: notify ? now : row.last_paged,
        boundedMs: launching ? launchWait.boundMs : boundMs };
    }).immediate();
    let alertDelivery;
    if (result.notify) {
      try {
        const notice = launchAlive && !immediate
          ? `closure still running after ${Math.floor((now - result.startedAt) / 60_000)} minutes`
          : 'closure wait exhausted';
        const delivery = await pageImpl(`HAMCLOSE-01 ${notice}: ${repo} PR ${prNumber}@${headSha}: ${reason}`, {
          ...(reasonClass === 'repair-epoch-cap' && { env, event: 'ama.repair_epoch_cap', payload: { repo, prNumber } }),
          source: 'hamclose-closure-wait', severity: 'SEV1', dedupKey: `hamclose:${repo}:${prNumber}:${headSha}:${reasonClass}`
            + (Number.isFinite(repeatAfterMs) && repeatAfterMs > 0 ? `:${now}` : ''),
        });
        if (delivery?.status === 'queued' && delivery.reason === 'alert-routing-unconfigured') {
          alertDelivery = { status: delivery.status, reason: delivery.reason };
          try {
            console.warn(JSON.stringify({ event: 'ama.closure_alert_pending_routing',
              repo, prNumber, headSha, waitClass: reasonClass, ...alertDelivery }));
          } catch { /* Alert diagnostics cannot change closure authority. */ }
        }
      } catch (error) {
        if (['final-round', 'closure-lifetime-exhausted'].includes(reasonClass)) db.prepare('UPDATE waits_by_class SET paged=0 WHERE class=?').run(reasonClass);
        else db.prepare('UPDATE waits_by_class SET paged=?, last_paged=? WHERE head=? AND class=? AND last_paged=?')
          .run(result.previousPaged, result.previousLastPaged, headSha, reasonClass, now);
        if (!onAlertFailure) throw error;
        alertDelivery = onAlertFailure(error, { repo, prNumber, headSha, waitClass: reasonClass });
        result.notify = false;
        result.lastPagedAt = result.previousLastPaged;
      }
    }
    const publicResult = { ...result };
    delete publicResult.previousPaged;
    delete publicResult.previousLastPaged;
    return { ...publicResult, retryAfterMs: CLOSURE_WAIT_RETRY_MS, reason,
      ...(alertDelivery ? { alertDelivery } : {}) };
  } finally { db.close(); }
}
