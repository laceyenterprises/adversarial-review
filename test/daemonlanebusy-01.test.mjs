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
import { classifyDaemonDecline, isPreMergeBaseDecline } from '../src/ama/daemon-decline.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { createAmaHammerBackgroundQueue } from '../src/ama-hammer-background-dispatch.mjs';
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
// The lane release wake watches the lock inode. Capture its listener so a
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

test('an expired lane wait keeps daemon ownership even with a legacy spent retry count', () => {
  const shared = observeDaemonResult(pair(), { ...BUSY, outcome: 'lane-busy', waitedMs: 30000 });
  assert.equal(shared.decision.action, 'daemon-merge');
  assert.equal(classifyDaemonDecline(BUSY), 'non-gate');
  assert.equal(classifyDaemonDecline({ ...BUSY, laneWaitExpired: true, nonGateRetries: 3 }), 'non-gate');
  assert.equal(classifyDaemonDecline({ ...BUSY, permanent: true }), null);
  assert.equal(classifyDaemonDecline(null), null);
});

for (const result of [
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

test('lane contention records no refresh debt whether or not the wait expired', async t => {
  const rootDir = rootFixture(t);
  const pages = [];
  const observe = (shared, repo) => observeClosureRefreshLoop({ rootDir, repo, prNumber: 17, shared,
    result: { dispatched: false, reason: shared.decision.reason },
    observeWaitImpl: async options => { pages.push(options.reason); return { exhausted: true }; } });
  for (let cycle = 1; cycle <= 4; cycle++) {
    const result = await observe(observeDaemonResult(pair(), BUSY), 'example/review');
    assert.equal(result.closureBlocker, undefined, `cycle ${cycle}`);
  }
  for (let cycle = 1; cycle <= 3; cycle++) {
    const result = await observe(observeDaemonResult(pair(), { ...BUSY, outcome: 'lane-busy' }), 'example/review');
    assert.equal(result.closureBlocker, undefined);
  }
  assert.deepEqual(pages, []);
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
  assert.equal(settled.decision.action, 'daemon-merge');
});

test('a same-head retarget while waiting for the lane cannot acquire the old lease', async t => {
  const rootDir = rootFixture(t);
  const wake = captureWakes(t);
  const free = holdLane(t, rootDir);
  let liveBase = lane.base;
  const waiting = runDaemonCleanMergeAttempt({
    rootDir, cfg: {}, repoPath: lane.repository, prNumber: 17, currentPrHeadSha: HEAD, laneWaitMs: 10_000,
    candidate: { baseBranch: lane.base, headSha: HEAD },
    reviewState: { headSha: HEAD, verdict: 'approved', blockingFindingCount: 0, blockingFindingState: 'known',
      nonBlockingFindingCount: 0, nonBlockingFindingState: 'known' },
    gateSnapshot: { reviewedHeadSha: HEAD, settledReview: { verdict: 'approved' } },
    fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: HEAD, baseRefName: liveBase }),
    attemptDaemonCleanMergeImpl: () => assert.fail('the old route cannot reach merge eligibility or lease acquisition'),
    execFileImpl: () => assert.fail('the old route cannot issue a GitHub write'),
  });
  liveBase = 'release';
  free();
  wake();
  const result = await waiting;
  assert.deepEqual([result.disposition, result.reason, result.lockedBase, result.liveBase],
    ['deferred', 'pr-base-moved', 'main', 'release']);
  assert.equal(result.leaseAcquired, false);
  assert.equal(result.mergeNotInvoked, true);
  assert.equal(observeDaemonResult(pair(), result).decision.action, 'daemon-merge');
});

for (const reason of ['pr-base-moved', 'live-base-unresolved']) {
  test(`${reason} after preflight fences the merge transport and allows a retry`, async t => {
    const rootDir = rootFixture(t);
    const result = await runDaemonCleanMergeAttempt({
      rootDir, cfg: {}, repoPath: lane.repository, prNumber: 17, currentPrHeadSha: HEAD, laneWaitMs: 10_000,
      candidate: { baseBranch: lane.base, headSha: HEAD },
      docsFastPath: { baseBranch: lane.base, headSha: HEAD },
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: HEAD, baseRefName: lane.base }),
      guardStackedBaseImpl: async () => null,
      readLivePullRequestIdentityImpl: async () => {
        if (reason === 'live-base-unresolved') throw new Error('synthetic identity read failure');
        return { headSha: HEAD, baseBranch: 'release' };
      },
      execGhWithRetryImpl: ({ execFileImpl, args }) => execFileImpl('gh', args, {}),
      execFileImpl: () => assert.fail('retargeted PR must not reach the merge subprocess'),
      attemptDaemonCleanMergeImpl: async ({ base, runMergeImpl }) => {
        assert.equal(base, lane.base);
        const merge = await runMergeImpl({ repo: lane.repository, prNumber: 17, head: HEAD, body: 'Merge review' });
        assert.equal(merge.mergeNotInvoked, true);
        assert.equal(merge.exitCode, 1);
        return { reason: merge.closureHold.reason, attempts: 1, mergeNotInvoked: merge.mergeNotInvoked };
      },
    });
    assert.deepEqual([result.disposition, result.reason, result.lockedBase, result.liveBase],
      ['deferred', reason, 'main', reason === 'pr-base-moved' ? 'release' : null]);
    assert.equal(observeDaemonResult(pair(), result).decision.action, 'daemon-merge');
    for (const refusal of [
      { ...result, mergeNotInvoked: false },
      { ...result, nonGateRetries: 3 },
      { ...result, permanent: true },
    ]) {
      assert.equal(observeDaemonResult(pair(), refusal).decision.reason, 'snapshot-refresh');
    }
  });
}

test('one held lane uses one background slot and cancellation closes its watcher before the next waiter starts', async t => {
  const rootDir = rootFixture(t);
  const free = holdLane(t, rootDir);
  const watches = [];
  const mocked = t.mock.method(fs, 'watch', (_path, listener) => {
    const watcher = { listener, closed: false, on() {}, close() { this.closed = true; } };
    watches.push(watcher);
    return watcher;
  });
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 2 });
  t.after(async () => { queue.shutdown(); await queue.drain(); });
  const wait = signal => routeFinalizationWriter({ rootDir, cfg: {}, lane, kind: 'daemon', signal,
    legacyDeadline: new Date(Date.now() + 60_000).toISOString(),
    legacy: () => assert.fail('the held lane cannot enter the legacy writer') });
  const firstKey = 'example/review#1@head';
  assert.equal(queue.submit({ key: firstKey, kind: 'daemon-merge', lane, run: wait }).state, 'started');
  assert.equal(queue.submit({ key: 'example/review#2@head', kind: 'daemon-merge',
    lane: { ...lane, repository: 'Example/Review' }, run: wait }).state, 'queued');
  assert.equal(watches.length, 1);
  const unrelated = Promise.withResolvers();
  assert.equal(queue.submit({ key: 'example/review#3@head', kind: 'daemon-merge',
    lane: { ...lane, base: 'release' }, run: () => unrelated.resolve() }).state, 'started');
  await unrelated.promise;
  queue.abort(firstKey);
  assert.equal(watches[0].closed, true, 'abort synchronously detaches the first release watcher');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(watches.length, 2, 'the next same-lane waiter starts after cancellation settles');
  queue.shutdown();
  await queue.drain();
  assert.equal(watches[1].closed, true);
  free();
});

// A decline that names no gate fact (lane contention, an unreadable or absent
// build identity) is retried by the daemon; a gate-predicate decline is not.
const IDENTITY = { disposition: 'failed-closed', reason: 'worker-identity-unresolved', ok: false };
const NON_GATE = [
  { disposition: 'deferred', reason: 'lease-contended' },
  { ...IDENTITY, reasons: ['worker-observation-inconclusive'] },
  { ...IDENTITY, reasons: ['identity-read-transient'] },
  { ...IDENTITY, reasons: ['identity-read-transient', 'worker-observation-inconclusive'] },
];

for (const result of NON_GATE) {
  test(`a non-gate decline does not hold R15 until it is retried ${result.reason}/${result.reasons?.[0] || ''}`, () => {
    const shared = observeDaemonResult(pair(), result);
    assert.equal(shared.decision.row, 'R15-daemon');
    assert.deepEqual([shared.decision.action, shared.decision.actor], ['daemon-merge', 'daemon']);
    assert.ok(['retry', 'non-gate'].includes(classifyDaemonDecline(shared.snapshot.observations.progress.value.daemonExecution)));
  });
  test(`after three re-attempts the decline takes the ordinary path again ${result.reason}/${result.reasons?.[0] || ''}`, () => {
    const exhausted = observeDaemonResult(pair(), { ...result, nonGateRetries: 3 });
    assert.equal(exhausted.snapshot.observations.progress.value.daemonExecution.nonGateRetries, 3);
    assert.ok(!['retry', 'non-gate'].includes(classifyDaemonDecline(exhausted.snapshot.observations.progress.value.daemonExecution)));
    assert.notEqual(exhausted.decision.row, 'R15-daemon');
    assert.notEqual(exhausted.decision.action, 'daemon-merge');
    // One retry short of the bound is still a daemon retry.
    assert.equal(observeDaemonResult(pair(), { ...result, nonGateRetries: 2 }).decision.action, 'daemon-merge');
  });
}

test('a decline that fails a gate predicate is not a non-gate decline', () => {
  for (const result of [
    { disposition: 'not-taken', reason: 'not-eligible', reasons: ['ci-not-green'] },
    { disposition: 'deferred', reason: 'pending-required-checks' },
    { ...IDENTITY, reasons: ['missing-produced-head-attestation'] },
    { ...IDENTITY, reasons: ['head-attestation-chain-read-failed'] },
    { ...IDENTITY, reasons: ['worker-observation-inconclusive', 'unconfirmed-pr-opener-provenance'] },
    { ...IDENTITY },
    { ...IDENTITY, reasons: [] },
    { ...IDENTITY, reasons: ['identity-read-transient'], permanent: true },
  ]) assert.ok(!['retry', 'non-gate'].includes(classifyDaemonDecline(result)), JSON.stringify(result));
  // Identity absence at this head keeps the hammer handoff on a clean green head.
  const absent = observeDaemonResult(pair(), { ...IDENTITY, reasons: ['missing-produced-head-attestation'] });
  assert.deepEqual([absent.decision.action, absent.decision.reason], ['hammer', 'daemon-failed-closed']);
});

test('a repeated identity decline records refresh debt and escalates once the retries are spent', async t => {
  const rootDir = rootFixture(t);
  const pages = [];
  const observe = shared => observeClosureRefreshLoop({ rootDir, repo: 'example/review', prNumber: 17, shared,
    result: { dispatched: false, reason: shared.decision.reason },
    observeWaitImpl: async options => { pages.push(options.reason); return { exhausted: true }; } });
  const identity = { ...IDENTITY, reasons: ['identity-read-transient'] };
  // While a retry is owed there is no refresh debt.
  for (let cycle = 1; cycle <= 4; cycle++) {
    assert.equal((await observe(observeDaemonResult(pair(), { ...identity, nonGateRetries: 2 }))).closureBlocker, undefined);
  }
  assert.deepEqual(pages, []);
  // Spent retries are ordinary refresh debt: the operator escalation still fires.
  for (let cycle = 1; cycle <= 3; cycle++) {
    const result = await observe(observeDaemonResult(pair(), { ...identity, nonGateRetries: 3 }));
    if (cycle < 3) assert.equal(result.closureBlocker, undefined);
    else assert.match(result.closureBlocker, /snapshot-refresh-no-progress: daemon:worker-identity-unresolved cycles=3/);
  }
  assert.equal(pages.length, 1);
});

test('a base move on the second transport call does not restore first-attempt retry proof', async t => {
  const rootDir = rootFixture(t);
  let reads = 0, calls = 0;
  const result = await runDaemonCleanMergeAttempt({
    rootDir, cfg: {}, repoPath: lane.repository, prNumber: 17, currentPrHeadSha: HEAD, laneWaitMs: 10_000,
    candidate: { baseBranch: lane.base, headSha: HEAD }, docsFastPath: { baseBranch: lane.base, headSha: HEAD },
    fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: HEAD, baseRefName: lane.base }),
    guardStackedBaseImpl: async () => null,
    readLivePullRequestIdentityImpl: async () => ({ headSha: HEAD, baseBranch: ++reads === 1 ? lane.base : 'release' }),
    execGhWithRetryImpl: async ({ execFileImpl, args }) => {
      await assert.rejects(execFileImpl('gh', args, {}), /synthetic transient failure/);
      return execFileImpl('gh', args, {});
    },
    execFileImpl: async () => { calls++; throw new Error('synthetic transient failure'); },
    attemptDaemonCleanMergeImpl: async ({ runMergeImpl }) => {
      const merge = await runMergeImpl({ repo: lane.repository, prNumber: 17, head: HEAD, body: 'Merge review' });
      assert.equal(merge.closureHold.reason, 'pr-base-moved');
      assert.equal(Object.hasOwn(merge, 'mergeNotInvoked'), false);
      return { reason: merge.closureHold.reason, attempts: 1 };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.reason, 'pr-base-moved');
  assert.equal(Object.hasOwn(result, 'mergeNotInvoked'), false);
  assert.equal(isPreMergeBaseDecline(result), false);
});
