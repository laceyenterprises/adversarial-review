import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { observeClosureDecisionMismatch, observeClosureRefreshLoop } from '../src/ama/closure-refresh-loop.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { closureGateFactsKey } from '../src/ama/closure-gate-facts.mjs';

const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40);
function pair({ execution, labels = [], checks = { conclusion: 'SUCCESS' }, mergeable = 'MERGEABLE', anchors }) {
  const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#17', head: HEAD, anchors, observations: {
    pr: { state: 'OPEN', headSha: HEAD, mergeable, labels }, checks,
    reviews: { headSha: HEAD, verdict: 'approved', blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
    leases: { closer: null }, launches: { closer: null },
    policy: { autonomousMergeExecutionEnabled: true }, progress: { daemonExecution: execution },
  } });
  const shared = { snapshot, decision: nextAction(snapshot) };
  assert.equal(shared.decision.reason, 'snapshot-refresh');
  return shared;
}
function observer(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'closure-refresh-facts-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const pages = [];
  return { pages, observe: shared => observeClosureRefreshLoop({ rootDir, repo: 'fixture/repo', prNumber: 17,
    shared, result: { dispatched: false, reason: 'snapshot-refresh' },
    observeWaitImpl: async options => { pages.push(options.reason); return { exhausted: true }; },
  }) };
}

test('unchanged transient declines exhaust even when GitHub collections and detail reasons reorder', async t => {
  const { observe, pages } = observer(t);
  const labels = [{ name: 'one' }, { name: 'two' }];
  const rollup = [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }, { context: 'legacy', state: 'SUCCESS' }];
  const reasons = ['history-read-failed', 'primary-change-read-failed'];
  for (let cycle = 1; cycle <= 3; cycle++) {
    const reorder = values => cycle % 2 ? values : [...values].reverse();
    const result = await observe(pair({ labels: reorder(labels),
      checks: { rollup: reorder(rollup), statusCheckRollup: reorder(rollup), requiredContexts: reorder(['unit', 'legacy']) },
      execution: { headSha: HEAD, reason: 'gate-read-failed', reasons: reorder(reasons) },
    }));
    if (cycle < 3) assert.equal(result.closureBlocker, undefined);
    else assert.match(result.closureBlocker, /snapshot-refresh-no-progress: daemon:gate-read-failed cycles=3/);
  }
  assert.equal(pages.length, 1);
  // A real change to a check, label or current-head detail must still reset debt.
  assert.equal((await observe(pair({ labels, checks: { rollup },
    execution: { headSha: HEAD, reason: 'gate-read-failed', reasons: ['history-read-failed'] },
  }))).closureBlocker, undefined);
});

test('older-head decline details do not reset the current-head cycle when changed or removed', async t => {
  const { observe, pages } = observer(t);
  const executions = [
    { headSha: OLD, reason: 'gate-read-failed', reasons: ['history-read-failed'] },
    { headSha: OLD, reason: 'worker-identity-unresolved', reasons: ['missing-produced-head-attestation'] },
    null,
  ];
  for (let i = 0; i < executions.length; i++) {
    const result = await observe(pair({ execution: executions[i], mergeable: null }));
    if (i < 2) assert.equal(result.closureBlocker, undefined);
    else assert.match(result.closureBlocker, /snapshot-refresh-no-progress: daemon:unknown cycles=3/);
  }
  assert.equal(pages.length, 1);
});

test('an expired durable deadline preserves daemon decline accounting and revision re-arm', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closure-refresh-rearm-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const shared = pair({
    anchors: { postedAt: '2026-01-01T00:00:00.000Z' },
    execution: { headSha: HEAD, reason: 'gate-read-failed', reasons: ['history-read-failed'] },
  });
  assert.equal(shared.decision.deadline.anchorSource, 'durable');
  const now = Date.parse(shared.decision.deadline.at) + 1;
  const result = { dispatched: false, reason: 'snapshot-refresh', recoveryWait: true };
  const wakes = [], pages = [];
  const observe = closerRevision => observeClosureRefreshLoop({
    rootDir, repo: 'fixture/repo', prNumber: 17, shared, result, now, closerRevision,
    wakeImpl: wake => wakes.push(wake),
    observeWaitImpl: wait => observeClosureWait({ ...wait, closerRevision, pageImpl: page => pages.push(page) }),
  });
  assert.equal(await observe('old-revision'), result);
  assert.equal(await observe('old-revision'), result);
  const exhausted = await observe('old-revision');
  assert.match(exhausted.closureBlocker, /snapshot-refresh-no-progress: daemon:gate-read-failed cycles=3/);
  assert.equal(exhausted.needsOperator, true);
  assert.deepEqual((await observe('new-revision')).snapshotRefreshRearm, { headSha: HEAD, pending: true });
  assert.equal(wakes.length, 0);
  assert.equal(pages.length, 1);
});

test('gate canonicalization preserves ordered arrays and every collection entry field', () => {
  assert.equal(closureGateFactsKey({ labels: [{ name: 'one', id: 1 }, { name: 'two', id: 2 }] }),
    closureGateFactsKey({ labels: [{ id: 2, name: 'two' }, { id: 1, name: 'one' }] }));
  assert.notEqual(closureGateFactsKey({ labels: [{ name: 'one', id: 1 }] }),
    closureGateFactsKey({ labels: [{ name: 'one', id: 2 }] }));
  assert.notEqual(closureGateFactsKey({ chain: ['one', 'two'] }), closureGateFactsKey({ chain: ['two', 'one'] }));
});

test('durable refreshes outside the deadline retry filter still count settled cycles', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closure-refresh-result-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const shared = pair({ mergeable: null, anchors: { postedAt: '2026-01-01T00:00:00.000Z' } });
  const result = { dispatched: false, reason: 'other-settled-result' };
  const wakes = [];
  const observe = () => observeClosureRefreshLoop({
    rootDir, repo: 'fixture/repo', prNumber: 17, shared, result, now: Date.parse(shared.decision.deadline.at),
    wakeImpl: wake => wakes.push(wake),
    observeWaitImpl: async () => ({ exhausted: true }),
  });
  assert.equal(await observe(), result);
  assert.equal(await observe(), result);
  assert.match((await observe()).closureBlocker, /snapshot-refresh-no-progress: daemon:unknown cycles=3/);
  assert.equal(wakes.length, 0);
});

test('same-head mismatch debt survives reopen and failed delivery; a new head gets one re-resolution', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closure-mismatch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let attempts = 0;
  const observe = (headSha = HEAD) => {
    const base = pair({ mergeable: null }).snapshot;
    const snapshot = deriveNextActionSnapshot({ base, head: headSha, observations: {
      pr: { ...base.observations.pr.value, headSha },
      reviews: { ...base.observations.reviews.value, headSha },
    } });
    return observeClosureDecisionMismatch({ rootDir, repo: 'fixture/repo', prNumber: 17,
      result: { dispatched: false, reason: 'closure-decision-mismatch',
        nextActionShared: { snapshot, decision: nextAction(snapshot) } },
      observeWaitImpl: options => observeClosureWait({ ...options, pageImpl: async () => {
        attempts++;
        if (attempts === 1) throw new Error('synthetic page delivery failure');
      } }),
    });
  };
  assert.equal((await observe()).reason, 'closure-decision-mismatch');
  assert.equal(attempts, 0);
  await assert.rejects(observe(), /synthetic page delivery failure/);
  assert.equal((await observe()).reason, 'closure-decision-mismatch-escalated');
  assert.equal(attempts, 2, 'a fresh connection retains saturated debt and retries delivery');
  await observe();
  assert.equal(attempts, 2, 'successful page receipt dedupes across reopen');
  assert.equal((await observe(OLD)).reason, 'closure-decision-mismatch');
  assert.equal(attempts, 2, 'new head gets one re-resolution');
  assert.equal((await observe(OLD)).reason, 'closure-decision-mismatch-escalated');
  assert.equal(attempts, 3);
});

test('a durable snapshot refresh waits, wakes once on expiry, then pages once across passes', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closure-refresh-expiry-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const started = Date.parse('2026-01-01T00:00:00Z');
  const shared = pair({ mergeable: null, anchors: { postedAt: new Date(started).toISOString() } });
  const { budgetMs } = shared.decision.deadline;
  const wakes = [], pages = [];
  const close = Database.prototype.close;
  let lastClosed;
  t.mock.method(Database.prototype, 'close', function () {
    lastClosed = this;
    return close.call(this);
  });
  const observe = (elapsed, current = shared) => observeClosureRefreshLoop({ rootDir, repo: 'fixture/repo', prNumber: 17,
    shared: current, result: { reason: current.decision.reason, nextAction: current.decision }, now: started + elapsed,
    wakeImpl: wake => wakes.push(wake),
    observeWaitImpl: wait => {
      assert.match(lastClosed?.name || '', /ama-closure-waits/);
      assert.equal(lastClosed.open, false);
      return observeClosureWait({ ...wait, pageImpl: page => pages.push(page) });
    },
  });
  for (const elapsed of [1, 2, budgetMs - 1]) {
    assert.deepEqual((await observe(elapsed)).nextAction, shared.decision);
  }
  assert.equal(pages.length, 0);
  assert.equal(wakes.length, 0);
  const retry = await observe(budgetMs);
  assert.equal(Date.parse(retry.nextAction.deadline.anchoredAt), started + budgetMs);
  assert.equal(Date.parse(retry.nextAction.deadline.at), started + 2 * budgetMs);
  assert.equal(retry.nextAction.deadline.anchorSource, 'durable');
  assert.deepEqual((await observe(2 * budgetMs - 1)).nextAction, retry.nextAction);
  assert.equal(pages.length, 0);
  lastClosed = null;
  assert.equal((await observe(2 * budgetMs)).needsOperator, true);
  assert.equal((await observe(2 * budgetMs + 1)).reason, 'snapshot-refresh-deadline-exhausted');
  assert.deepEqual(wakes.map(wake => wake.headSha), [HEAD]);
  assert.equal(pages.length, 1);

  const recovered = deriveNextActionSnapshot({ base: shared.snapshot, observations: {
    pr: { ...shared.snapshot.observations.pr.value, mergeable: 'MERGEABLE' },
  } });
  const recoveredDecision = nextAction(recovered);
  assert.equal(recoveredDecision.action, 'daemon-merge');
  await observe(2 * budgetMs + 2, { snapshot: recovered, decision: recoveredDecision });

  const later = await observe(3 * budgetMs);
  assert.equal(Date.parse(later.nextAction.deadline.anchoredAt), started + 3 * budgetMs);
  assert.equal(later.needsOperator, undefined);
  assert.deepEqual(wakes.map(wake => wake.headSha), [HEAD, HEAD]);
  assert.equal((await observe(4 * budgetMs)).needsOperator, true);
  assert.equal(pages.length, 1);
});

test('an unconfirmed legacy retry wake is retried without moving the durable deadline', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closure-refresh-wake-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const shared = pair({ mergeable: null, anchors: { postedAt: '2026-01-01T00:00:00.000Z' } });
  const expiredAt = Date.parse(shared.decision.deadline.at);
  const dir = join(rootDir, 'data', 'ama-closure-waits');
  mkdirSync(dir, { recursive: true });
  const key = createHash('sha256').update('fixture/repo#17').digest('hex');
  const db = new Database(join(dir, `${key}.db`));
  db.exec('CREATE TABLE snapshot_refresh_retry (head TEXT PRIMARY KEY, started INTEGER NOT NULL)');
  db.prepare('INSERT INTO snapshot_refresh_retry VALUES (?, ?)').run(HEAD, expiredAt);
  db.close();

  const warnings = [];
  let attempts = 0;
  const observe = offset => observeClosureRefreshLoop({
    rootDir, repo: 'fixture/repo', prNumber: 17, shared, result: { reason: 'snapshot-refresh' },
    now: expiredAt + offset,
    wakeImpl: () => { if (++attempts === 1) throw new Error('wake write failed'); },
    logger: { warn: warning => warnings.push(warning) },
  });
  const first = await observe(1);
  assert.match(warnings[0], /wake write failed/);
  assert.equal(Date.parse(first.nextAction.deadline.at), expiredAt + shared.decision.deadline.budgetMs);
  assert.deepEqual((await observe(2)).nextAction, first.nextAction);
  assert.deepEqual((await observe(3)).nextAction, first.nextAction);
  assert.equal(attempts, 2);
});
