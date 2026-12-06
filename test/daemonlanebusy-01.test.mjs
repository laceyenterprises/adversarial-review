import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { observeDaemonResult } from '../src/ama/closure-next-action.mjs';
import { observeClosureRefreshLoop } from '../src/ama/closure-refresh-loop.mjs';
import { isLaneBusyDecline } from '../src/ama/daemon-decline.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { routeFinalizationWriter } from '../src/finalization/queue-routing-boundary.mjs';
import { openFinalizationQueueStore } from '../src/finalization/queue-store.mjs';
import { resolveQueueOwnerAdapter } from '../src/finalization/queue-owner.mjs';

// DAEMONLANEBUSY-01. Synthetic repository, lane, heads and checks only.
const HEAD = 'a'.repeat(40);
const lane = { repository: 'example/review', base: 'main' };
const BUSY = { ok: false, reason: 'owner-operation-in-flight', taken: false, dispatched: false, skipMergeAgent: true };
const green = [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }];

function pair(progress) {
  const snapshot = deriveNextActionSnapshot({ subjectKey: 'example/review#17', head: HEAD, observations: {
    pr: { state: 'OPEN', headSha: HEAD, mergeable: 'MERGEABLE', labels: [] }, checks: { rollup: green },
    reviews: { headSha: HEAD, verdict: 'approved', blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
    leases: { closer: null }, launches: { closer: null }, remediation: { roundsLeft: false },
    policy: { autonomousMergeExecutionEnabled: true }, ...(progress ? { progress } : {}) } });
  return { snapshot, decision: nextAction(snapshot) };
}
const rootFixture = t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'daemon-lane-busy-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
};
// The lane release wake is a directory-entry watch. Capture its listener so a
// release is delivered deterministically, as the lane-wait suites do.
function captureWakes(t) {
  const listeners = [];
  const mocked = t.mock.method(fs, 'watch', (_path, listener) => {
    listeners.push(listener);
    return { on() {}, close() {} };
  });
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  return () => listeners.splice(0).forEach(listener => listener());
}
function holdLane(t, rootDir) {
  const store = openFinalizationQueueStore({ rootDir });
  const release = resolveQueueOwnerAdapter(store).tryLock(lane);
  assert.equal(typeof release, 'function');
  let held = true;
  const free = () => { if (held) { held = false; release(); } };
  t.after(() => { free(); store.close(); });
  return free;
}

test('a lane-busy decline that never waited does not hold R15 at snapshot-refresh', () => {
  assert.equal(pair().decision.action, 'daemon-merge');
  const shared = observeDaemonResult(pair(), BUSY);
  assert.equal(shared.snapshot.observations.progress.value.daemonExecution.reason, 'owner-operation-in-flight');
  assert.equal(shared.decision.row, 'R15-daemon');
  assert.equal(shared.decision.action, 'daemon-merge');
  assert.equal(shared.decision.actor, 'daemon');
});

test('a decline whose bounded lane wait expired keeps today\'s refresh path', () => {
  const shared = observeDaemonResult(pair(), { ...BUSY, outcome: 'lane-busy', waitedMs: 30000 });
  assert.equal(shared.decision.reason, 'snapshot-refresh');
  assert.equal(isLaneBusyDecline(BUSY), true);
  assert.equal(isLaneBusyDecline({ ...BUSY, outcome: 'lane-busy' }), false);
  assert.equal(isLaneBusyDecline({ ...BUSY, permanent: true }), false);
  assert.equal(isLaneBusyDecline(null), false);
});

for (const result of [
  { disposition: 'deferred', reason: 'lease-contended' },
  { disposition: 'deferred', reason: 'gate-read-failed' },
  { disposition: 'not-taken', reason: 'not-eligible', reasons: ['ci-not-green'] },
  { disposition: 'not-taken', reason: 'unrecognized-synthetic-reason' },
  { disposition: 'failed-closed', reason: 'merge-retry-budget-exhausted', attempts: 2 },
  { ok: false, reason: 'lane-transfer-required' },
  { ok: false, reason: 'lane-reconciliation-required' },
]) {
  test(`another decline reason keeps its next action: ${result.reason}`, () => {
    const shared = observeDaemonResult(pair(), result);
    assert.notEqual(shared.decision.row, 'R15-daemon');
    assert.notEqual(shared.decision.action, 'daemon-merge');
    if (result.reason !== 'merge-retry-budget-exhausted') assert.equal(shared.decision.reason, 'snapshot-refresh');
  });
}

test('an unwaited lane-busy decline records no refresh no-progress cycle; an expired one still does', async t => {
  const rootDir = rootFixture(t);
  const pages = [];
  const observe = (shared, repo) => observeClosureRefreshLoop({ rootDir, repo, prNumber: 17, shared,
    result: { dispatched: false, reason: shared.decision.reason },
    observeWaitImpl: async options => { pages.push(options.reason); return { exhausted: true }; } });
  for (let cycle = 1; cycle <= 4; cycle++) {
    const result = await observe(observeDaemonResult(pair(), BUSY), 'example/review');
    assert.equal(result.closureBlocker, undefined, `cycle ${cycle}`);
  }
  assert.deepEqual(pages, []);
  for (let cycle = 1; cycle <= 3; cycle++) {
    const result = await observe(observeDaemonResult(pair(), { ...BUSY, outcome: 'lane-busy' }), 'example/other');
    if (cycle < 3) assert.equal(result.closureBlocker, undefined);
    else assert.match(result.closureBlocker, /snapshot-refresh-no-progress: daemon:owner-operation-in-flight cycles=3/);
  }
  assert.equal(pages.length, 1);
  const db = new Database(join(rootDir, 'data', 'ama-closure-waits',
    (await import('node:crypto')).createHash('sha256').update('example/review#17').digest('hex') + '.db'), { readonly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM refresh_cycle').get().n, 0); } finally { db.close(); }
});

test('two clean PRs on one lane: the second waits for the release and then merges', async t => {
  const rootDir = rootFixture(t);
  const wake = captureWakes(t);
  const events = [];
  const gate = Promise.withResolvers();
  const merge = pr => async () => { events.push(`start:${pr}`); if (pr === 1) await gate.promise; events.push(`merged:${pr}`); return { disposition: 'merged', merged: true }; };
  const attempt = (pr, deadlineMs) => routeFinalizationWriter({ rootDir, cfg: {}, lane, kind: 'daemon',
    legacyDeadline: deadlineMs ? new Date(Date.now() + deadlineMs).toISOString() : undefined, legacy: merge(pr) });
  const first = attempt(1, 5000);
  await new Promise(resolve => setImmediate(resolve));
  const second = attempt(2, 5000);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(events, ['start:1'], 'the second merge cannot start without the lane lock');
  gate.resolve();
  assert.equal((await first).merged, true);
  wake();
  assert.equal((await second).merged, true);
  assert.deepEqual(events, ['start:1', 'merged:1', 'start:2', 'merged:2']);
});

test('a background attempt waits for the lane, then re-proves every predicate at the live head', async t => {
  const rootDir = rootFixture(t);
  const wake = captureWakes(t);
  const free = holdLane(t, rootDir);
  const args = { rootDir, cfg: {}, repoPath: lane.repository, prNumber: 17, currentPrHeadSha: HEAD,
    candidate: { baseBranch: 'main', headSha: HEAD, stackedBaseHold: { reason: 'synthetic-legacy-body-reached' } },
    reviewState: { headSha: HEAD }, gateSnapshot: { reviewedHeadSha: HEAD }, logger: { log() {}, warn() {} } };
  // Without the wait the decline is immediate: this is today's behaviour.
  const immediate = await runDaemonCleanMergeAttempt(args);
  assert.equal(immediate.reason, 'owner-operation-in-flight');
  assert.equal(immediate.outcome, undefined);
  const waiting = runDaemonCleanMergeAttempt({ ...args, laneWaitMs: 10_000 });
  setImmediate(() => { free(); wake(); });
  const result = await waiting;
  assert.equal(result.reason, 'synthetic-legacy-body-reached');
  assert.equal(result.merged, undefined);
});

test('a lane that stays busy past the bound declines lane-busy and never runs the merge', async t => {
  const rootDir = rootFixture(t);
  holdLane(t, rootDir);
  const started = Date.now();
  const result = await runDaemonCleanMergeAttempt({ rootDir, cfg: {}, repoPath: lane.repository, prNumber: 17,
    currentPrHeadSha: HEAD, laneWaitMs: 60, candidate: { baseBranch: 'main', headSha: HEAD,
      get stackedBaseHold() { assert.fail('the merge path must not run without the lane lock'); } },
    reviewState: { headSha: HEAD }, logger: { log() {}, warn() {} } });
  assert.equal(result.reason, 'owner-operation-in-flight');
  assert.equal(result.outcome, 'lane-busy');
  assert.ok(Date.now() - started >= 50);
  const settled = observeDaemonResult(pair(), result);
  assert.equal(settled.decision.reason, 'snapshot-refresh');
});
