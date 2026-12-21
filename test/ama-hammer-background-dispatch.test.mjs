import { seedCloserIntent, intentStarted, intentExpired, intentEarly } from './helpers/closer-intent-fixture.mjs';
import { matrixPair } from './helpers/next-action-matrix.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { hammerDispatchMismatch, bindClosureNextAction, readClosureNextAction, reviseClosureNextAction, observeClosureResult } from '../src/ama/closure-next-action.mjs';
import { repairableHammerStop } from '../src/ama/automated-recovery.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import { proveCloserAuthoredStaleHead } from '../src/closer-authored-stale.mjs';
import test from 'node:test';
import { AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS, acquireAmaCloserLease, isHeldAmaCloserLease, readAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  AMA_HAMMER_BACKGROUND_REASON,
  amaHammerBackgroundProgress,
  isAmaCloserLaunching,
  DEFAULT_AMA_HAMMER_BACKGROUND_BOUND_MS,
  amaHammerBackgroundQueue,
  amaHammerBackgroundKey,
  createAmaHammerBackgroundQueue,
  resetAmaHammerBackgroundQueueForTests,
  resolveAmaHammerDispatchMode,
} from '../src/ama-hammer-background-dispatch.mjs';
import { maybeDispatchAmaClosureFor, resolveMergeAgentCoexistenceForWatcher } from '../src/ama-closure-orchestration.mjs';
import { maybeDispatchAmaCloser } from './helpers/closer-dispatch-fixture.mjs';
import { buildHamTerminalRemediationEvidenceFromGroundTruth } from '../src/ama/dispatch-closer.mjs';
import { recordHammerRetryDispatch } from '../src/ama/hammer-retry-cap.mjs';
import { recoverStrandedCloserHead } from '../src/ama/closer-head-recovery.mjs';
import { hammerWakeAuditPath, readHammerWakeAudit, requestEligibleHammerWake } from '../src/hammer-wake.mjs';
import { closerAuthoredStaleAuditPath } from '../src/closer-authored-stale.mjs';
import { writeReviewCarryForwardRecord } from '../src/review-carry-forward.mjs';
import { observeClosureRefreshLoop, CLOSURE_REFRESH_CYCLE_LIMIT } from '../src/ama/closure-refresh-loop.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';

function cfgReturning(value) {
  return { get: (key, fallback) => (value === undefined ? fallback : value) };
}

test('CLOSERREFRESHLOOP-01: unchanged background refresh settlements page with the stored decline', async t => {
  const queue = createAmaHammerBackgroundQueue();
  const pages = [];
  const events = [];
  let dispatches = 0;
  const args = closureArgs({
    logger: { log() {}, warn(message) { assert.fail(message); }, info(message) { events.push(JSON.parse(message)); } },
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    observeClosureWaitImpl: options => observeClosureWait({ ...options,
      pageImpl: async (message, metadata) => pages.push({ message, metadata }) }),
    maybeDispatchAmaCloserImpl: async payload => {
      dispatches++;
      const shared = reviseClosureNextAction(payload.sharedNextAction, { progress: {
        daemonExecution: { headSha: HEAD, reason: 'synthetic-terminal-decline' },
      } });
      return { dispatched: false, reason: 'snapshot-refresh', nextActionShared: shared };
    },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  for (let cycle = 1; cycle <= CLOSURE_REFRESH_CYCLE_LIMIT + 1; cycle++) {
    const queued = await maybeDispatchAmaClosureFor(args);
    assert.equal(queued.reason, AMA_HAMMER_BACKGROUND_REASON);
    await queue.drain();
    const applied = await resolveMergeAgentCoexistenceForWatcher({ ...args,
      maybeDispatchAmaClosureForImpl: input => maybeDispatchAmaClosureFor({ ...args, ...input }),
      recoverOrphanImpl: () => assert.fail('snapshot refresh retains its observer'),
    });
    const settled = applied.amaClosureResult;
    assert.equal(settled.nextAction.reason, 'snapshot-refresh');
    if (cycle < CLOSURE_REFRESH_CYCLE_LIMIT) assert.equal(settled.closureBlocker, undefined);
    else {
      assert.match(settled.closureBlocker, /snapshot-refresh-no-progress: daemon:synthetic-terminal-decline/);
      assert.equal(settled.needsOperator, true);
      assert.equal(settled.boundedWait.exhausted, true);
    }
  }
  assert.equal(dispatches, CLOSURE_REFRESH_CYCLE_LIMIT + 1);
  assert.equal(pages.length, 1);
  assert.match(pages[0].message, /synthetic-terminal-decline/);
  assert.equal(pages[0].metadata.source, 'hamclose-closure-wait');
  assert.ok(events.some(event => event.event === 'ama.closure_blocker'
    && event.reason.includes('snapshot-refresh-no-progress: daemon:synthetic-terminal-decline')));
});

test('CLOSERREFRESHLOOP-01: refresh count survives reopen, resets on facts/head/progress, retries failed paging', async t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'closure-refresh-loop-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let shared;
  let pageAttempts = 0;
  const identity = { rootDir, repo: 'fixture/repo', prNumber: 17 };
  const observe = result => observeClosureRefreshLoop({ ...identity, shared, result,
    observeWaitImpl: options => observeClosureWait({ ...options, pageImpl: async () => {
      pageAttempts++;
      if (pageAttempts === 1) throw new Error('synthetic delivery refusal');
    } }) });
  const reset = (head = HEAD, labels = []) => {
    const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#17', head, observations: {
      pr: { state: 'OPEN', headSha: head, mergeable: 'MERGEABLE', labels },
      checks: { conclusion: 'SUCCESS' },
      reviews: { headSha: head, verdict: 'approved', blockingFindingState: 'known', blockingFindingCount: 0,
        nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
      leases: { closer: null }, launches: { closer: null },
      policy: { autonomousMergeExecutionEnabled: true },
      progress: { daemonExecution: { headSha: head, reason: 'synthetic-terminal-decline' } },
    } });
    shared = { snapshot, decision: nextAction(snapshot) };
    assert.equal(shared.decision.reason, 'snapshot-refresh');
  };
  const refresh = { dispatched: false, reason: 'snapshot-refresh' };
  reset();
  await observe(refresh);
  reset(); // A fresh immutable pair and SQLite connection retain the counter.
  await observe(refresh);
  reset(HEAD, ['synthetic-progress']);
  assert.equal((await observe(refresh)).closureBlocker, undefined);
  await observe(refresh);
  reset('b'.repeat(40));
  assert.equal((await observe(refresh)).closureBlocker, undefined);
  await observe({ dispatched: true });
  for (let i = 1; i < CLOSURE_REFRESH_CYCLE_LIMIT; i++) {
    assert.equal((await observe(refresh)).closureBlocker, undefined);
    await observe({ backgroundDispatch: { state: 'started' } });
  }
  await assert.rejects(observe(refresh), /synthetic delivery refusal/);
  const paged = await observe(refresh);
  assert.equal(paged.needsOperator, true);
  await observe(refresh);
  assert.equal(pageAttempts, 2);
});

test('in-flight lookup exposes revalidated decisions without changing the submitted pair', async () => {
  const queue = createAmaHammerBackgroundQueue();
  const initial = Object.freeze({ decision: Object.freeze({ generation: 0 }) });
  const refreshed = Object.freeze({ decision: Object.freeze({ generation: 1 }) });
  let update, finish;
  queue.submit({ key: 'fixture/repo#1@head', sharedNextAction: initial,
    run: (_signal, updateShared) => { update = updateShared; return new Promise(resolve => { finish = resolve; }); } });
  assert.equal(queue.get('fixture/repo#1@head').nextAction, initial.decision);
  update(refreshed);
  assert.equal(queue.get('fixture/repo#1@head').nextAction, refreshed.decision);
  assert.equal(initial.decision.generation, 0);
  finish({ dispatched: true });
  await queue.drain();
});

test('classification retry accepts a null signal with the real timer', async () => {
  const { resolveOperatorLabelGateFailuresWithRetry } = await import('../src/ama/operator-label-gates.mjs');
  let reads = 0;
  const result = await resolveOperatorLabelGateFailuresWithRetry({ signal: null }, {
    delaysMs: [1], resolveImpl: async () => ({ inconclusive: ++reads === 1, gates: [] }),
  });
  assert.equal(reads, 2);
  assert.equal(result.inconclusive, false);
});

test('proof cache sanitizes invalid capacities and retains reusable reads', async () => {
  const { createAmaProofCache } = await import('../src/ama-closure-orchestration.mjs');
  for (const maxEntries of [0, -1, 0.5, NaN, Infinity]) {
    const cache = createAmaProofCache({ maxEntries });
    const identity = { rootDir: 'fixture', repo: 'example/repo', prNumber: 42,
      reviewedHead: 'reviewed', currentHead: 'current' };
    let reads = 0;
    assert.equal(await cache.scope(identity).read('proof', async () => ++reads), 1);
    assert.equal(await cache.scope(identity).read('proof', async () => ++reads), 1);
    assert.equal(reads, 1);
  }
});

test('hammer owner route preserves timeout and classification wait reasons', async () => {
  const { routeToHammerOwner } = await import('../src/hammer-owner-route.mjs');
  for (const error of [Object.assign(new Error('timeout'), { code: 'AMA_COEXISTENCE_OPERATION_TIMEOUT' }),
    Object.assign(new Error('classification wait'), { reason: 'operator-label-classification-pending' })]) {
    const result = await routeToHammerOwner({ route: 'ci-blocked',
      rootDir: 'fixture', repoPath: 'example/repo', prNumber: 42, logger: null,
      fetchMergeAgentCandidateImpl: async () => { throw error; },
    });
    assert.equal(result.handled, true);
    assert.equal(result.outcome, 'ama-pending');
    assert.equal(result.amaClosureResult.reason, error.code || error.reason);
  }
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('HAMCLOSEWAIT-02 in-flight launch hints require valid progress evidence', () => {
  for (const closerProgressAt of [undefined, '', 'invalid']) {
    assert.equal(isAmaCloserLaunching({ reason: 'in-flight:foreign-worker', closerProgressAt }), false);
  }
  assert.equal(isAmaCloserLaunching({ reason: 'in-flight:local-worker',
    closerProgressAt: '2026-01-01T00:00:00Z' }), true);
  assert.equal(isAmaCloserLaunching({ reason: 'ama-closer-dispatch-overrun: elapsed_ms=900001 bound_ms=900000' }), true);
});

test('HAMCLOSEWAIT-02 queue credits actual start, not submission or repeated observations', async () => {
  let clock = 1000;
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1, nowMs: () => clock });
  const first = deferred(), second = deferred();
  queue.submit({ key: 'example/repo#1@a', run: () => first.promise });
  const queued = queue.submit({ key: 'example/repo#2@b', timeoutMs: 240_000, run: () => second.promise });
  assert.deepEqual(amaHammerBackgroundProgress(queued, clock), {});
  assert.deepEqual(amaHammerBackgroundProgress(queue.get(queued.key), clock), {});
  assert.equal(isAmaCloserLaunching({ reason: AMA_HAMMER_BACKGROUND_REASON,
    ...amaHammerBackgroundProgress(queued, clock), backgroundDispatch: queued }), false);
  clock = 10_000;
  first.resolve({ dispatched: false });
  await new Promise(resolve => setImmediate(resolve));
  const progress = amaHammerBackgroundProgress(queue.get(queued.key), clock);
  assert.equal(progress.closerProgressAt, new Date(clock).toISOString());
  assert.equal(progress.closerLaunchBoundMs, 240_000);
  assert.equal(isAmaCloserLaunching({ reason: AMA_HAMMER_BACKGROUND_REASON, ...progress }), true);
  clock += 200_000;
  assert.deepEqual(amaHammerBackgroundProgress(queue.get(queued.key), clock), progress);
  second.resolve({ dispatched: true });
  await queue.drain();
  assert.equal(queue.get(queued.key).state, 'settled');
  const settled = queue.takeSettled(queued.key).result;
  assert.equal(settled.closerProgressAt, progress.closerProgressAt);
  assert.ok(!isAmaCloserLaunching(settled), 'successful settlement is no longer launching');
  assert.equal(queue.get(queued.key), null);
});

test('HAMCLOSEWAIT-02 canceled and future-dated background entries cannot grant launch credit', async () => {
  const queue = createAmaHammerBackgroundQueue({ nowMs: () => 1000 });
  const gate = deferred(), key = 'example/repo#1@a';
  const submitted = queue.submit({ key, run: () => gate.promise });
  assert.equal(submitted.boundMs, DEFAULT_AMA_HAMMER_BACKGROUND_BOUND_MS);
  assert.deepEqual(amaHammerBackgroundProgress(submitted, 999), {});
  queue.abort(key);
  assert.equal(queue.get(key), null);
  assert.deepEqual(amaHammerBackgroundProgress(queue.submit({ key, run: () => gate.promise }), 1000), {});
  gate.resolve({ dispatched: true });
  await queue.drain();
  assert.equal(queue.takeSettled(key), null);
});

test('dispatch mode defaults to inline when the key is unset', () => {
  assert.equal(resolveAmaHammerDispatchMode({ cfg: cfgReturning(undefined) }), 'inline');
});

test('dispatch mode resolves background when configured', () => {
  assert.equal(resolveAmaHammerDispatchMode({ cfg: cfgReturning('background') }), 'background');
  assert.equal(resolveAmaHammerDispatchMode({ cfg: cfgReturning(' Background ') }), 'background');
});

test('dispatch mode fails safe to inline on an unknown value or a config error', () => {
  assert.equal(resolveAmaHammerDispatchMode({ cfg: cfgReturning('async') }), 'inline');
  const warnings = [];
  const mode = resolveAmaHammerDispatchMode({
    cfg: { get() { throw new Error('config.yaml unreadable'); } },
    logger: { warn: (line) => warnings.push(line) },
  });
  assert.equal(mode, 'inline');
  assert.match(warnings[0], /ama_hammer_dispatch_mode unreadable; using inline/);
});

test('background key is PR@head', () => {
  assert.equal(
    amaHammerBackgroundKey({ repo: 'o/r', prNumber: 7, headSha: 'abc' }),
    'o/r#7@abc',
  );
});

test('queue runs one dispatch per PR@head: a second submit while in flight does not run again', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 2 });
  const gate = deferred();
  let runs = 0;
  const first = queue.submit({ key: 'o/r#1@a', run: () => { runs += 1; return gate.promise; } });
  const second = queue.submit({ key: 'o/r#1@a', run: () => { runs += 1; return gate.promise; } });
  assert.equal(first.state, 'started');
  assert.equal(second.state, 'in-flight');
  assert.equal(runs, 1);
  gate.resolve({ dispatched: true });
  await queue.drain();
  assert.deepEqual(queue.snapshot().keys, []);
  // Once settled, the same PR@head may be submitted again (the closer decides).
  assert.equal(queue.submit({ key: 'o/r#1@a', run: async () => ({}) }).state, 'started');
  await queue.drain();
});

test('queue bounds concurrency and starts waiters FIFO as runs settle', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
  const gateA = deferred();
  const order = [];
  assert.equal(queue.submit({ key: 'A', run: () => { order.push('A'); return gateA.promise; } }).state, 'started');
  assert.equal(queue.submit({ key: 'B', run: async () => { order.push('B'); } }).state, 'queued');
  assert.equal(queue.submit({ key: 'C', run: async () => { order.push('C'); } }).state, 'queued');
  assert.deepEqual(order, ['A']);
  assert.equal(queue.snapshot().running, 1);
  assert.equal(queue.snapshot().waiting, 2);
  gateA.resolve();
  await queue.drain();
  assert.deepEqual(order, ['A', 'B', 'C']);
});

test('queue holds a newer head until the same PR run settles without blocking another PR', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 2 });
  const oldHead = deferred();
  const otherPr = deferred();
  const order = [];
  assert.equal(queue.submit({ key: 'o/r#1@old', run: () => {
    order.push('old');
    return oldHead.promise;
  } }).state, 'started');
  assert.equal(queue.submit({ key: 'o/r#1@new', run: async () => { order.push('new'); } }).state, 'queued');
  assert.equal(queue.submit({ key: 'o/r#2@head', run: () => {
    order.push('other');
    return otherPr.promise;
  } }).state, 'started');
  assert.deepEqual(order, ['old', 'other']);
  oldHead.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['old', 'other', 'new']);
  otherPr.resolve();
  await queue.drain();
});

test('background queue defaults to three launch slots', () => {
  assert.equal(createAmaHammerBackgroundQueue().snapshot().limit, 3);
});

test('process queue is independent of the first domain ceiling and retains each closer policy', async (t) => {
  resetAmaHammerBackgroundQueueForTests();
  t.after(resetAmaHammerBackgroundQueueForTests);
  const gate = deferred();
  const policies = [];
  let queue;
  try {
    for (const [index, ceiling] of [3, 32, 32, 32].entries()) {
      const result = await maybeDispatchAmaClosureFor(closureArgs({
        prNumber: 7 + index,
        resolveAmaHammerDispatchModeImpl: () => 'background',
        loadConfigImpl: () => ({
          getMergeAuthorityConfig: () => ({ enabled: true, amaCloserConcurrentLaunchCeiling: ceiling }),
        }),
        amaHammerBackgroundQueueImpl: (options) => {
          assert.deepEqual(options, { maxConcurrent: 3 });
          queue = amaHammerBackgroundQueue(options);
          return queue;
        },
        maybeDispatchAmaCloserImpl: async ({ cfg }) => {
          policies.push(cfg.amaCloserConcurrentLaunchCeiling);
          return gate.promise;
        },
      }));
      assert.equal(result.backgroundDispatch.state, 'started');
    }
    assert.deepEqual(policies, [3, 32, 32, 32]);
    assert.equal(queue.snapshot().running, 4);
  } finally {
    gate.resolve({ dispatched: false, reason: 'ama-closer-launch-in-progress' });
    await queue?.drain();
  }
});

test('a failing background dispatch is reported and does not wedge the queue', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
  const settled = [];
  queue.submit({
    key: 'bad',
    run: () => { throw new Error('hq dispatch exploded'); },
    onSettled: (outcome) => settled.push(outcome),
  });
  let ranAfter = false;
  queue.submit({ key: 'good', run: async () => { ranAfter = true; return { dispatched: true }; } });
  await queue.drain();
  assert.equal(settled[0].ok, false);
  assert.match(String(settled[0].error?.message), /exploded/);
  assert.equal(ranAfter, true);
});

test('a throwing settle callback cannot leave a rejected background promise', async () => {
  const queue = createAmaHammerBackgroundQueue();
  queue.submit({
    key: 'logger-failure',
    run: async () => ({ dispatched: true }),
    onSettled: () => { throw new Error('logger failed'); },
  });
  await queue.drain();
  assert.equal(queue.takeSettled('logger-failure')?.result?.dispatched, true);
  assert.deepEqual(queue.snapshot().keys, []);
});

// --- End to end through maybeDispatchAmaClosureFor --------------------------

const HEAD = 'abc123';
const SETTLED_BODY =
  '## Summary\nLooks fine.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.';

function closureArgs(overrides = {}) {
  return {
    rootDir: mkdtempSync(path.join(tmpdir(), 'ama-hammer-background-')),
    reviewStateRow: {
      repo: 'subject-07',
      pr_number: 7,
      pr_state: 'open',
      review_status: 'posted',
      last_verdict: 'Comment only',
      risk_class: 'low',
      remediation_pending: 0,
      reviewer: 'claude',
      reviewer_login: 'claude-reviewer-lacey',
      reviewer_head_sha: HEAD,
      review_body: SETTLED_BODY,
    },
    dispatchJob: {},
    candidate: {
      headSha: HEAD,
      riskClass: 'low',
      prAuthor: 'codex-worker-bot',
      prState: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate', 'ci/test'] },
      isDraft: false,
    },
    labelNames: [],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    repoPath: 'subject-07',
    prNumber: 7,
    currentRevisionRef: HEAD,
    logger: { log() {}, warn() {} },
    fetchLatestHeadReviewBodiesImpl: async () => [SETTLED_BODY],
    fetchCurrentPrStateImpl: async () => ({
      state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: 'MERGEABLE',
    }),
    loadConfigImpl: () => ({
      getMergeAuthorityConfig() {
        return { enabled: true };
      },
    }),
    // These fixtures exercise an already selected repair workflow.
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'failed-closed',
      reason: 'merge-retry-budget-exhausted', attempts: 2 }),
    mergeabilitySampleDelayMs: 0,
    ...overrides,
  };
}

test('production closure context rechecks a parent merged after candidate inspection', async t => {
  for (const field of ['baseBranch', 'baseRefName']) {
    let checked = 0;
    const args = closureArgs({
      repoPath: 'example/subject-07',
      resolveAmaHammerDispatchModeImpl: () => 'inline',
      runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'failed-closed', reason: 'merge-retry-budget-exhausted', attempts: 2 }),
      maybeDispatchAmaCloserImpl: payload => {
        assert.equal(payload.dispatchContext.baseBranch, 'feature/parent');
        return maybeDispatchAmaCloser({ ...payload,
          guardStackedBaseImpl: async options => {
            checked++;
            assert.equal(options.repo, args.repoPath);
            assert.equal(options.prNumber, args.prNumber);
            return { dispatched: false, skipMergeAgent: true, recoveryWait: true,
              needsOperator: true, reason: 'stacked-base-merged' };
          },
          execFileImpl: async () => assert.fail('a held base cannot launch a worker'),
        });
      },
    });
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    args.candidate[field] = 'feature/parent';
    const result = await maybeDispatchAmaClosureFor(args);
    assert.equal(checked, 1);
    assert.equal(result.reason, 'stacked-base-merged');
    assert.equal(result.dispatched, false);
  }
});

test('inline mode (default) still awaits the closer and returns its result', async () => {
  let calls = 0;
  let configLoads = 0;
  const cachedConfig = { getMergeAuthorityConfig: () => ({ enabled: true }) };
  const result = await maybeDispatchAmaClosureFor(closureArgs({
    loadConfigImpl: () => { configLoads += 1; return cachedConfig; },
    resolveAmaHammerDispatchModeImpl: ({ cfg }) => {
      assert.equal(cfg, cachedConfig);
      return 'inline';
    },
    maybeDispatchAmaCloserImpl: async () => {
      calls += 1;
      return { dispatched: true, reason: 'dispatched', launchRequestId: 'lrq_inline' };
    },
  }));
  assert.equal(calls, 1);
  assert.equal(configLoads, 1);
  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_inline');
});

test('max-rounds stop hands the next closure tick directly to the hammer', async () => {
  let payload;
  await maybeDispatchAmaClosureFor(closureArgs({
    dispatchJob: { remediationStopCode: 'max-rounds-reached' },
    resolveReviewCycleExhaustionImpl: () => ({ reviewCycleExhausted: false }),
    maybeDispatchAmaCloserImpl: async (args) => {
      payload = args;
      return { dispatched: true, launchRequestId: 'lrq_exhausted' };
    },
  }));
  assert.equal(payload.reviewState.reviewCycleExhausted, true);
  assert.equal(payload.dispatchContext.dispatchReason, 'exhausted-final-hammer');
});

test('not-eligible refusal carries a retry-after and its gate reasons', async () => {
  const result = await maybeDispatchAmaClosureFor(closureArgs({
    maybeDispatchAmaCloserImpl: async () => ({
      dispatched: false, skipMergeAgent: true, reason: 'not-eligible', reasons: ['ci-not-green'],
    }),
  }));
  assert.equal(result.reason, 'not-eligible');
  assert.deepEqual(result.reasons, ['ci-not-green']);
  assert.equal(result.retryAfterMs, 30_000);
});

test('structural not-eligible refusal is operator-visible and terminal', async () => {
  const result = await maybeDispatchAmaClosureFor(closureArgs({
    maybeDispatchAmaCloserImpl: async () => ({
      dispatched: false, skipMergeAgent: true, reason: 'not-eligible',
      reasons: ['risk-class-not-permitted'], eligibilityRejected: true, safetyRefusal: true,
      needsOperator: true, operatorReason: 'not-eligible:risk-class-not-permitted',
    }),
  }));
  assert.equal(result.needsOperator, true);
  assert.equal(result.operatorReason, 'not-eligible:risk-class-not-permitted');
  assert.equal(result.nextAction.actor, 'closure-recovery');
});

test('background mode: a slow hammer dispatch no longer holds the caller, and PR@head is not re-dispatched while in flight', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 2 });
  const hqDispatch = deferred(); // stands in for a 150 s `hq dispatch`
  const seenPayloads = [];
  let calls = 0;
  const logs = [];
  const args = closureArgs({
    logger: { log: (line) => logs.push(line), warn() {} },
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async (payload) => {
      calls += 1;
      seenPayloads.push(payload);
      return hqDispatch.promise;
    },
  });

  // The caller returns while `hq dispatch` is still outstanding.
  const first = await maybeDispatchAmaClosureFor(args);
  assert.equal(first.dispatched, false);
  assert.equal(first.skipMergeAgent, true, 'coexistence must treat it as ama-pending, not fall to merge-agent');
  assert.equal(first.reason, AMA_HAMMER_BACKGROUND_REASON);
  assert.equal(first.backgroundDispatch.state, 'started');
  assert.equal(first.backgroundDispatch.key, `subject-07#7@${HEAD}`);
  assert.equal(calls, 1);
  assert.equal(
    seenPayloads[0].signal.aborted,
    false,
    'background run uses its own signal, detached from the step deadline',
  );

  // Next tick, same PR@head, dispatch still running: no second `hq dispatch`.
  const second = await maybeDispatchAmaClosureFor(args);
  assert.equal(second.backgroundDispatch.state, 'in-flight');
  assert.equal(calls, 1);

  hqDispatch.resolve({ dispatched: true, reason: 'dispatched', launchRequestId: 'lrq_bg' });
  await queue.drain();
  assert.ok(
    logs.some((line) => /AMA hammer background dispatch settled for .*#7@abc123: dispatched=true/.test(line)),
    'settle outcome is logged with the PR@head key',
  );

  // The tick after it settles applies the outcome instead of dispatching again.
  const third = await maybeDispatchAmaClosureFor(args);
  assert.equal(calls, 1, 'a settled outcome is applied, not re-dispatched');
  assert.equal(third.dispatched, true);
  assert.equal(third.launchRequestId, 'lrq_bg');
});

test('queued hammer dispatch rechecks live PR state and head before launching', async () => {
  for (const liveState of [
    { state: 'CLOSED', headSha: HEAD, isDraft: false, mergeable: 'MERGEABLE' },
    { state: 'OPEN', headSha: 'new-head', isDraft: false, mergeable: 'MERGEABLE' },
  ]) {
    const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
    const blocker = deferred();
    queue.submit({ key: 'earlier-pr', run: () => blocker.promise });
    let closerCalls = 0;
    const args = closureArgs({
      resolveAmaHammerDispatchModeImpl: () => 'background',
      amaHammerBackgroundQueueImpl: () => queue,
      fetchCurrentPrStateImpl: async () => liveState,
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });
    const queued = await maybeDispatchAmaClosureFor(args);
    assert.equal(queued.backgroundDispatch.state, 'queued');
    blocker.resolve();
    await queue.drain();
    assert.equal(closerCalls, 0);
    const settled = await maybeDispatchAmaClosureFor(args);
    assert.equal(settled.dispatched, false);
    assert.equal(settled.reason, 'background-pr-state-changed');
    assert.equal(settled.retryAfterMs, 30_000);
  }
});

test('queued hammer dispatch names a draft and an unmergeable PR instead of a state change (COMMENTCLOSE-01)', async () => {
  const cases = [
    {
      live: { state: 'OPEN', headSha: HEAD, isDraft: true, mergeable: 'MERGEABLE' },
      expect: { reason: 'background-pr-draft', needsOperator: true, operatorReason: 'pr-is-draft' },
    },
    {
      live: { state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: 'UNKNOWN' },
      expect: { reason: 'mergeability-unknown', retryAfterMs: 30_000 },
    },
    {
      live: { state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: '' },
      launches: true, expect: { dispatched: true },
    },
  ];
  for (const { live, expect, launches } of cases) {
    const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
    let closerCalls = 0;
    const args = closureArgs({
      resolveAmaHammerDispatchModeImpl: () => 'background',
      amaHammerBackgroundQueueImpl: () => queue,
      fetchCurrentPrStateImpl: async () => live,
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });
    await maybeDispatchAmaClosureFor(args);
    await queue.drain();
    assert.equal(closerCalls, launches ? 1 : 0);
    const settled = await maybeDispatchAmaClosureFor(args);
    assert.equal(settled.dispatched, Boolean(launches));
    if (!launches) assert.equal(settled.skipMergeAgent, true);
    for (const [key, value] of Object.entries(expect)) assert.equal(settled[key], value, `${expect.reason}.${key}`);
    if (expect.reason === 'background-pr-draft') assert.equal(settled.retryAfterMs, undefined);
  }
});

test('queued hammer dispatch launches the closer for a CONFLICTING PR and a CLEAN-normalized UNKNOWN (DIRTYOWN-01)', async () => {
  for (const live of [
    { state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: 'CONFLICTING' },
    { state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: 'UNKNOWN', mergeStateStatus: 'CLEAN' },
  ]) {
    const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
    let closerCalls = 0;
    const args = closureArgs({
      resolveAmaHammerDispatchModeImpl: () => 'background',
      amaHammerBackgroundQueueImpl: () => queue,
      fetchCurrentPrStateImpl: async () => live,
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true, launchRequestId: 'lrq_conflict' };
      },
    });
    await maybeDispatchAmaClosureFor(args);
    await queue.drain();
    assert.equal(closerCalls, 0, 'a changed hammer decision key must be acknowledged before dispatch');
    if (live.mergeable === 'UNKNOWN') {
      const waiting = await maybeDispatchAmaClosureFor(args);
      assert.equal(waiting.skipMergeAgent, true);
      assert.equal(waiting.retryAfterMs, 30_000);
      assert.equal(waiting.reason, 'mergeability-unknown');
      continue;
    }
    const revised = await maybeDispatchAmaClosureFor(args);
    assert.equal(revised.decisionReresolutions, 1);
    assert.equal(revised.decisionMismatch.resolvedReason, 'conflict-rebase');
    await queue.drain();
    assert.equal(closerCalls, 1);
    const settled = await maybeDispatchAmaClosureFor(args);
    assert.equal(settled.dispatched, true);
    assert.equal(settled.launchRequestId, 'lrq_conflict');
  }
});

test('queue reports a coalesced submit as queued while its entry still waits for a slot', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
  const gate = deferred();
  queue.submit({ key: 'A', run: () => gate.promise });
  assert.equal(queue.submit({ key: 'B', run: async () => ({}) }).state, 'queued');
  assert.equal(queue.submit({ key: 'B', run: async () => ({}) }).state, 'queued');
  assert.equal(queue.submit({ key: 'A', run: async () => ({}) }).state, 'in-flight');
  gate.resolve({});
  await queue.drain();
});

test('takeSettled hands each outcome over once and drops stale ones', async () => {
  let now = 1_000;
  const queue = createAmaHammerBackgroundQueue({ nowMs: () => now, settledTtlMs: 500 });
  queue.submit({ key: 'k', run: async () => ({ dispatched: false, reason: 'x' }) });
  await queue.drain();
  const outcome = queue.takeSettled('k');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result.reason, 'x');
  assert.equal(queue.takeSettled('k'), null, 'consumed once');

  queue.submit({ key: 'old', run: async () => ({}) });
  await queue.drain();
  now += 501;
  assert.equal(queue.takeSettled('old'), null, 'older than the TTL is dropped');
});

test('background mode: a terminal closer rejection reaches the caller on the next tick exactly as inline returns it', async () => {
  // e.g. the hammer retry cap: the closer declines without dispatching and the
  // watcher must be free to fall through to merge-agent / alerting.
  const rejection = { dispatched: false, reason: 'hammer-retry-cap-exhausted' };
  const now = () => Date.parse('2026-01-01T00:00:00Z');
  const inline = await maybeDispatchAmaClosureFor(closureArgs({
    resolveAmaHammerDispatchModeImpl: () => 'inline',
    now, maybeDispatchAmaCloserImpl: async () => ({ ...rejection }),
  }));

  const queue = createAmaHammerBackgroundQueue();
  let calls = 0;
  const args = closureArgs({
    now,
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async () => {
      calls += 1;
      return { ...rejection };
    },
  });
  const first = await maybeDispatchAmaClosureFor(args);
  assert.equal(first.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  const second = await maybeDispatchAmaClosureFor(args);
  assert.equal(calls, 1);
  const withoutGeneration = result => ({ ...result, nextAction: { ...result.nextAction, generation: null } });
  assert.deepEqual(withoutGeneration(second), withoutGeneration(inline), 'inline and background cap refusals preserve the selected actor');
  // BUDGETPARK-01: the refusal is not written back into this pass's decision.
  // The closer's suppression reaches the next pass through the retry-cap ledger
  // (test/budgetpark-01-replay.test.mjs), so the selected owner stays the hammer.
  assert.equal(second.closureOwner.actor, 'hammer');
  assert.notEqual(second.skipMergeAgent, true, 'the merge-agent fallback is reachable again');
});

test('background mode: a closer that throws is applied next tick as ama-dispatch-failed, like inline', async () => {
  const queue = createAmaHammerBackgroundQueue();
  const args = closureArgs({
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async () => {
      throw new Error('hq dispatch exploded');
    },
  });
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  const second = await maybeDispatchAmaClosureFor(args);
  assert.equal(second.dispatched, false);
  assert.equal(second.reason, 'ama-dispatch-failed');
});

function scopedEvent(headSha = HEAD) {
  return { id: 'event-07', actor: 'operator-07', headSha, createdAt: '2026-01-01T00:00:00Z' };
}

function sharedResult(args, result, observations = {}) {
  const seed = matrixPair().snapshot;
  const observedAt = new Date().toISOString();
  const snapshot = deriveNextActionSnapshot({ base: { ...seed, observedAt }, subjectKey: `${args.repoPath}#${args.prNumber}`,
    head: HEAD, anchors: { firstActionableAt: observedAt }, observations: {
      pr: { ...seed.observations.pr.value, headSha: HEAD, labels: args.labelNames || [] },
      reviews: { ...seed.observations.reviews.value, headSha: HEAD }, ...Object.fromEntries(Object.entries(observations).map(([name, value]) => [name,
        value === null ? { state: 'unknown', value: null } : value])),
    } });
  const shared = Object.freeze({ snapshot, decision: nextAction(snapshot) });
  return bindClosureNextAction({ ...result, nextAction: shared.decision }, shared);
}

for (const headSha of [HEAD, 'head-06', null]) {
  test(`unreadable dispatch evidence retains recovery with expired or absent lease at ${headSha}`, async t => {
    const args = closureArgs();
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    if (headSha) {
      const identity = { repo: args.repoPath, prNumber: args.prNumber, headSha };
      const now = new Date(Date.now() - AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS - 1).toISOString();
      acquireAmaCloserLease({ rootDir: args.rootDir, ...identity, watcherPid: process.pid, now });
      updateAmaCloserLease({ rootDir: args.rootDir, ...identity, status: 'dispatched', lrqId: 'attempt-07', now });
      assert.equal(isHeldAmaCloserLease(args.rootDir, identity), false);
    }
    const result = await resolveMergeAgentCoexistenceForWatcher({
      ...args, labelNames: ['merge-agent-requested'], mergeAgentRequestEvent: scopedEvent(),
      maybeDispatchAmaClosureForImpl: async () => sharedResult(args, {
        amaEnabled: true, skipMergeAgent: true, reason: 'evidence-07',
      }, { launches: { closer: { headSha: HEAD, launchRequestId: 'attempt-07', retryChainUnreadable: true } } }),
      recoveryOptions: { dispatchHammer: async () => assert.fail('unreadable ownership cannot launch'), pageImpl: async () => true },
    });
    assert.equal(result.outcome, 'ama-pending');
    assert.equal(result.amaClosureResult.nextAction.actor, 'closure-recovery');
    assert.equal(result.dispatchEnv, undefined);
  });
}

for (const intent of ['unknown', 'safety', 'explicit-hold']) {
  test(`scoped operator request projects ${intent} intent without a reason registry`, async t => {
    const args = closureArgs();
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    const observations = intent === 'unknown' ? { launches: null }
      : intent === 'safety' ? { controls: { safetyRefusal: { deterministic: true, reason: 'evidence-07' } } }
      : { pr: { state: 'OPEN', headSha: HEAD, isDraft: true } };
    const run = (labelNames, event = scopedEvent()) => resolveMergeAgentCoexistenceForWatcher({
      ...args, labelNames, mergeAgentRequestEvent: event,
      maybeDispatchAmaClosureForImpl: async () => sharedResult(args, {
        amaEnabled: true, skipMergeAgent: true, reason: 'opaque-evidence-07',
      }, observations),
      recoverOrphanImpl: async () => null,
      recoverAmaAutomationImpl: async ({ result }) => ({ outcome: 'ama-pending', amaClosureResult: result }),
    });
    const result = await run(['merge-agent-requested']);
    assert.equal(result.outcome, intent === 'explicit-hold' ? 'await-operator' : 'ama-pending');
    assert.equal(result.dispatchEnv, undefined);
  });
}

test('partial executor evidence cannot authorize a scoped fallback from reason text', async t => {
  const args = closureArgs();
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  for (const reason of ['primary-change-repair-required', 'daemon-failed-closed', 'evidence-07']) {
    const result = await resolveMergeAgentCoexistenceForWatcher({
      ...args, labelNames: ['merge-agent-requested'], mergeAgentRequestEvent: scopedEvent(),
      maybeDispatchAmaClosureForImpl: async () => ({ amaEnabled: true, skipMergeAgent: true, reason }),
      recoveryOptions: { pageImpl: async () => true },
    });
    assert.equal(result.outcome, 'ama-pending');
    assert.equal(result.amaClosureResult.nextAction.actor, 'closure-recovery');
    assert.equal(result.dispatchEnv, undefined);
  }
});

test('background mode re-evaluates a cleared safety hold on the same head', async () => {
  const queue = createAmaHammerBackgroundQueue();
  let held = true;
  let calls = 0;
  const args = closureArgs({
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async () => {
      calls += 1;
      return held
        ? { dispatched: false, skipMergeAgent: true, needsOperator: true, reason: 'risk-class-not-permitted' }
        : { dispatched: true, launchRequestId: 'lrq_recovered' };
    },
  });
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  assert.equal((await maybeDispatchAmaClosureFor(args)).reason, 'risk-class-not-permitted');
  held = false;
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(calls, 2);
  assert.equal(result.dispatched, true);
});

test('a scoped label still evaluates closer safety gates on every background cycle', async () => {
  const queue = createAmaHammerBackgroundQueue();
  let calls = 0;
  let pages = 0;
  const args = closureArgs({
    labelNames: ['merge-agent-requested'], mergeAgentRequestEvent: scopedEvent(),
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async () => {
      calls += 1;
      return { dispatched: false, skipMergeAgent: true, needsOperator: true,
        reason: 'hammer-retry-cap-suppressed' };
    },
  });
  const run = () => resolveMergeAgentCoexistenceForWatcher({
    ...args,
    maybeDispatchAmaClosureForImpl: (input) => maybeDispatchAmaClosureFor({ ...args, ...input }),
    recoveryOptions: { pageImpl: async () => { pages += 1; } },
  });
  for (let cycle = 0; cycle < 3; cycle += 1) {
    assert.equal((await run()).outcome, 'ama-pending');
    await queue.drain();
    assert.equal((await run()).outcome, 'recovery-exhausted');
  }
  assert.equal(calls, 3);
  assert.equal(pages, 1, 'a safety refusal without recorded repair pages once without bypassing closer gates');
});

test('safety refusals are consumed once and expire under the normal TTL', async () => {
  let now = 0;
  const queue = createAmaHammerBackgroundQueue({ nowMs: () => now, settledTtlMs: 500 });
  const submit = () => queue.submit({ key: 'o/r#1@head', run: async () => ({
    dispatched: false, needsOperator: true, reason: 'primary-change-repair-required',
  }) });
  submit();
  await queue.drain();
  assert.ok(queue.takeSettled('o/r#1@head'));
  assert.equal(queue.takeSettled('o/r#1@head'), null);
  submit();
  await queue.drain();
  now = 501;
  assert.equal(queue.takeSettled('o/r#1@head'), null);
});

test('a changed head discards the previous head settled refusal', async () => {
  const queue = createAmaHammerBackgroundQueue();
  queue.submit({ key: 'o/r#1@old', run: async () => ({
    dispatched: false, needsOperator: true, reason: 'primary-change-repair-required',
  }) });
  await queue.drain();
  assert.equal(queue.takeSettled('o/r#1@new'), null);
  assert.equal(queue.takeSettled('o/r#1@old'), null);
});


test('stale-head cancellation signals the running task and drops its outcome', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 2 });
  let oldSignal;
  const gate = deferred();
  queue.submit({ key: 'o/r#1@old', run: (signal) => {
    oldSignal = signal;
    return gate.promise;
  } });
  queue.submit({ key: 'o/r#1@new', run: async () => 'new' });
  assert.equal(oldSignal.aborted, true);
  assert.equal(queue.snapshot().running, 1);
  gate.resolve('old');
  await queue.drain();
  assert.equal(queue.takeSettled('o/r#1@new').result, 'new');
  assert.equal(queue.takeSettled('o/r#1@old'), null);
});

test('abort removes a queued task without launching it', async () => {
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
  const gate = deferred();
  queue.submit({ key: 'other', run: () => gate.promise });
  let launched = false;
  queue.submit({ key: 'queued', run: async () => { launched = true; } });
  assert.equal(queue.abort('queued'), true);
  assert.equal(queue.abort('missing'), false);
  assert.equal(queue.snapshot().waiting, 0);
  gate.resolve();
  await queue.drain();
  assert.equal(launched, false);
});

function closerResumeFixture(scenario, { reviewedHead = HEAD, liveHead = 'H1', repo = 'subject-07' } = {}) {
  const body = SETTLED_BODY.replace('- None.', scenario === 'blocking' ? '- Blocking defect.' : '- None.')
    .replace('## Non-blocking Issues\n\n- None.', '## Non-blocking Issues\n\n- Measurement evidence needs clarification.');
  const wakes = [];
  const payloads = [];
  const liveHeads = [];
  const args = closureArgs({
    repoPath: repo,
    resolveAmaHammerDispatchModeImpl: () => 'inline',
    resolveReviewCycleExhaustionImpl: () => ({ riskClass: 'low', reviewCycleExhausted: false }),
    fetchLatestHeadReviewBodiesImpl: async (_repo, _pr, head) => {
      liveHeads.push(head);
      return head === reviewedHead ? [body]
        : scenario === 'live-blocking' ? ['## Verdict\nRequest changes\n## Blocking Issues\n- Live defect.']
          : scenario === 'live-clean' ? [body] : [];
    },
    proveCloserAuthoredStaleHeadImpl: args => proveCloserAuthoredStaleHead({ ...args,
      comments: scenario === 'worker' ? [] : [{ author: 'the-hammer-lacey[bot]',
        body: `HAM-Base-Head: ${reviewedHead}\nHAM-Validated-Head: ${liveHead}` }],
    }),
    resolveHeadCloserCommitSuppressionImpl: async () => ({ suppressed: scenario !== 'worker', reason: 'closer-commit-trailer' }),
    fetchHeadCloserVerifiedCommitImpl: async () => ({ sha: liveHead, parentSha: reviewedHead, message: 'Closed-By: hammer' }),
    resolveHamTerminalRemediationEvidenceImpl: async () => null,
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'not-eligible', reasons: [] }),
    fetchMergedProtectiveDependentsImpl: async () => [],
    fetchProtectivePredecessorStateImpl: async () => null,
    requestEligibleHammerWakeImpl: options => { wakes.push(options); },
    maybeDispatchAmaCloserImpl: async payload => { payloads.push(payload); return { dispatched: true }; },
  });
  args.reviewStateRow.repo = repo;
  args.reviewStateRow.reviewer_head_sha = reviewedHead;
  args.reviewStateRow.review_body = body;
  args.candidate.headSha = liveHead;
  args.currentRevisionRef = liveHead;
  args.candidate.statusCheckRollup = scenario === 'unknown' ? [] : [{ __typename: 'CheckRun', name: 'test',
    status: scenario.startsWith('pending') ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion: ['red', 'red-and-pending'].includes(scenario) ? 'FAILURE' : scenario.startsWith('pending') ? null : 'SUCCESS' }];
  if (scenario === 'red-and-pending') args.candidate.statusCheckRollup.push({
    __typename: 'CheckRun', name: 'other', status: 'IN_PROGRESS', conclusion: null,
  });
  args.candidate.branchProtection.requiredContexts = [];
  if (scenario === 'pending-conflict') {
    args.candidate.mergeable = 'CONFLICTING';
    args.candidate.mergeStateStatus = 'DIRTY';
  }
  args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({
    enabled: true, strictNonBlockingRemediation: true, branchProtection: { required: false },
  }) });
  return { args, wakes, payloads, liveHeads };
}

function lifetimeCappedStaleHeadFixture(t) {
  const reviewedHead = 'a'.repeat(40);
  const liveHead = 'b'.repeat(40);
  const { args, payloads } = closerResumeFixture('blocking', { reviewedHead, liveHead });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const body = '## Blocking Issues\n- **Fixture defect** in src/fixture.mjs.\n\n## Non-blocking Issues\n- None.\n\n## Verdict\nRequest changes';
  args.reviewStateRow = { ...args.reviewStateRow, review_body: body, last_verdict: 'Request changes' };
  args.fetchLatestHeadReviewBodiesImpl = async (_repo, _pr, head) => head === reviewedHead ? [body] : [];
  args.dispatchJob = { blockingFindingCount: 1, blockingFindingState: 'known' };
  const priorConfig = args.loadConfigImpl().getMergeAuthorityConfig();
  args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ ...priorConfig,
    hammerLifetimeDispatchCeiling: 1 }) });
  recordHammerRetryDispatch(args.rootDir, { repo: args.repoPath, prNumber: args.prNumber }, {
    jobKey: reviewedHead, headSha: reviewedHead, launchRequestId: 'fixture-terminal-ham',
  });
  args.resolveHeadCloserCommitSuppressionImpl = async () => ({ suppressed: true, reason: 'hammer-validated-head' });
  const commit = { sha: liveHead, parentSha: reviewedHead, author: 'hammer-worker', changedFiles: ['src/fixture.mjs'],
    trailers: { 'Worker-Class': 'hammer', 'Worker-Ticket': 'HAM', 'Reviewed-Head': reviewedHead,
      'Closed-By': 'hammer (adversarial-pipe-mode)', 'Remediated-Findings': '1 addressed (1 blocking, 0 non-blocking)' } };
  const auditComment = { author: 'hammer-worker', createdAt: '2026-06-13T12:30:00Z', id: 'fixture-audit', body: [
    'Findings addressed:', '- **Fixture defect** (blocking): corrected src/fixture.mjs.',
    '', 'Doc-currency: not applicable for changed files src/fixture.mjs.',
    `HAM-Base-Head: ${reviewedHead}`, `HAM-Validated-Head: ${liveHead}`,
  ].join('\n') };
  args.resolveHamTerminalRemediationEvidenceImpl = async () => ({
    hamTerminalRemediation: buildHamTerminalRemediationEvidenceFromGroundTruth({ reviewedHead,
      verifiedCommit: commit, verifiedAuditComment: auditComment }),
    hamTerminalRemediationGroundTruth: { commit, auditComment,
      range: { verified: true, reviewedHead, currentHead: liveHead, baseSha: reviewedHead, commits: [liveHead] } },
  });
  const pages = [];
  args.observeClosureWaitImpl = async options => {
    if (options.waitClass === 'closure-lifetime-exhausted') pages.push(options);
    return { paged: true };
  };
  args.runDaemonCleanMergeAttemptImpl = async () => assert.fail('a certificate does not replace independent review');
  return { args, liveHead, pages, payloads };
}

test('a lifetime-capped stale head validates terminal remediation and reuses successful dismissal', async t => {
  const { args, liveHead, pages, payloads } = lifetimeCappedStaleHeadFixture(t);
  let evidenceReads = 0;
  const resolveEvidence = args.resolveHamTerminalRemediationEvidenceImpl;
  args.resolveHamTerminalRemediationEvidenceImpl = async options => {
    evidenceReads++;
    return resolveEvidence(options);
  };
  const dismissals = [];
  args.dismissSupersededBlockingVerdictAtRemediatedHeadImpl = async options => {
    dismissals.push(options);
    return { ok: true };
  };

  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.reason, 'closure-lifetime-exhausted');
  assert.equal(dismissals.length, 1);
  assert.equal(dismissals[0].currentHeadSha, liveHead);
  assert.equal(dismissals[0].hamTerminalRemediationValidated, true);
  assert.equal(pages[0].headSha, liveHead);
  assert.equal((await maybeDispatchAmaClosureFor(args)).reason, 'closure-lifetime-exhausted');
  assert.equal(evidenceReads, 1);
  assert.equal(dismissals.length, 1);
  args.candidate.prUpdatedAt = '2026-06-13T12:40:00Z';
  await maybeDispatchAmaClosureFor(args);
  assert.equal(dismissals.length, 2, 'updated PR evidence triggers a fresh dismissal check');
  assert.equal(payloads.length, 0);
});

test('a parked stale head without terminal proof skips verdict dismissal', async t => {
  const { args } = lifetimeCappedStaleHeadFixture(t);
  args.resolveHamTerminalRemediationEvidenceImpl = async () => null;
  let dismissals = 0;
  args.dismissSupersededBlockingVerdictAtRemediatedHeadImpl = async () => { dismissals++; };
  assert.equal((await maybeDispatchAmaClosureFor(args)).reason, 'closure-lifetime-exhausted');
  assert.equal(dismissals, 0);
});

test('a parked stale head can use its durable exact-head validation marker for dismissal', async t => {
  const { args, liveHead } = lifetimeCappedStaleHeadFixture(t);
  args.headHasValidatedHamTerminalRemediationImpl = ({ headSha }) => headSha === liveHead;
  args.resolveHamTerminalRemediationEvidenceImpl = async () => null;
  const dismissals = [];
  args.dismissSupersededBlockingVerdictAtRemediatedHeadImpl = async input => {
    dismissals.push([input.currentHeadSha, input.hamTerminalRemediationValidated]);
    return { ok: true };
  };
  assert.equal((await maybeDispatchAmaClosureFor(args)).reason, 'closure-lifetime-exhausted');
  assert.deepEqual(dismissals, [[liveHead, true]]);
});

for (const [name, implementation, timeout] of [
  ['transient suppression proof', 'resolveHeadCloserCommitSuppressionImpl', false],
  ['terminal evidence timeout', 'resolveHamTerminalRemediationEvidenceImpl', true],
  ['verdict dismissal timeout', 'dismissSupersededBlockingVerdictAtRemediatedHeadImpl', true],
]) {
  test(`a lifetime-capped stale head still pages after ${name}`, async t => {
    const { args, liveHead, pages, payloads } = lifetimeCappedStaleHeadFixture(t);
    let attempts = 0;
    args.operationTimeoutMs = 40;
    args.dismissSupersededBlockingVerdictAtRemediatedHeadImpl = async () => ({ ok: true });
    args[implementation] = async () => {
      attempts++;
      if (timeout) return new Promise(() => {});
      throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    };
    const result = await maybeDispatchAmaClosureFor(args);
    assert.ok(attempts > 0, 'the failing operation was reached');
    assert.equal(result.reason, 'closure-lifetime-exhausted');
    assert.equal(result.closureTerminal.owner, 'operator');
    assert.deepEqual(pages.map(page => page.headSha), [liveHead]);
    assert.equal(payloads.length, 0);
    if (implementation === 'dismissSupersededBlockingVerdictAtRemediatedHeadImpl') {
      args[implementation] = async () => { attempts++; return { ok: true }; };
      await maybeDispatchAmaClosureFor(args);
      await maybeDispatchAmaClosureFor(args);
      assert.equal(attempts, 2, 'a timed-out dismissal retries and a successful check is reused');
    }
  });
}

test('LEASEDEFER-01 HAM rebase still needs independent review of the validated head', async () => {
  const { args, payloads } = closerResumeFixture('green');
  args.fetchHeadCloserVerifiedCommitImpl = async () => ({ sha: 'H1', parentSha: 'rebased-worker', message: 'Closed-By: hammer' });
  args.resolveHeadCloserCommitSuppressionImpl = async ({ headSha }) => ({
    suppressed: headSha === 'H1', reason: headSha === 'H1' ? 'closer-commit-trailer' : 'worker' });
  let evidenceReads = 0;
  args.resolveHamTerminalRemediationEvidenceImpl = async () => { evidenceReads++; return null; };
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(evidenceReads, 1);
  assert.equal(payloads.length, 0);
  assert.equal(result.nextAction.action, 'review');
});

test('HAMNOREREVIEW-01 stale closer refusal heads to independent review on its first tick', async t => {
  const { args } = closerResumeFixture('green');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  args.maybeDispatchAmaCloserImpl = async () => ({ dispatched: false, reason: 'not-eligible',
    reasons: ['stale-review-head', 'verdict-not-settled-success', 'blocking-findings-unknown'] });
  args.recoverStrandedCloserHeadImpl = options => recoverStrandedCloserHead({ ...options,
    requestBoundedReviewImpl: () => assert.fail('the legacy recovery route should not run') });
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.reason, 'handed-to-review');
  assert.equal(result.nextAction.actor, 'reviewer');
  assert.equal(result.ownerProofFacts.headSha, 'H1');
  assert.equal(result.ownerProofFacts.liveHeadCloserAuthored, true);
});

test('LEASEDEFER-01 stale eligibility miss cannot transfer a live hammer lease to review', async t => {
  const { args } = closerResumeFixture('green');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  acquireAmaCloserLease({ rootDir: args.rootDir, repo: args.repoPath,
    prNumber: args.prNumber, headSha: 'H1', watcherPid: process.pid });
  args.maybeDispatchAmaCloserImpl = async () => ({ dispatched: false, reason: 'not-eligible',
    reasons: ['stale-review-head', 'verdict-not-settled-success', 'blocking-findings-unknown'] });
  args.recoverStrandedCloserHeadImpl = options => recoverStrandedCloserHead({ ...options,
    requestRereviewImpl: () => assert.fail('hammer still owns H1') });
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.reason, `in-flight:${process.pid}`);
  assert.equal(result.retryAfterMs, 30_000);
  assert.equal(isHeldAmaCloserLease(args.rootDir, { repo: args.repoPath,
    prNumber: args.prNumber, headSha: 'H1' }), true);
});

for (const closer of [false, true]) {
  test(`duplicate-family census hold retains automatic retry on ${closer ? 'closer' : 'worker'} head`, async t => {
    const { args } = closerResumeFixture(closer ? 'green' : 'worker');
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    args.maybeDispatchAmaCloserImpl = async () => ({ dispatched: false, reason: 'not-eligible',
      reasons: [...(closer ? ['stale-review-head'] : []), 'duplicate-family-unresolved'] });
    args.recoverStrandedCloserHeadImpl = options => recoverStrandedCloserHead({ ...options,
      requestRereviewImpl: () => assert.fail('census hold must not request review') });
    const result = await maybeDispatchAmaClosureFor(args);
    assert.equal(result.needsOperator, undefined);
    assert.equal(result.retryAfterMs, 30_000);
    assert.equal(result.nextAction.action, 'review');
  });
}

test('unvalidated closer with a stale review routes to independent review', async t => {
  const { args } = closerResumeFixture('green');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  args.maybeDispatchAmaCloserImpl = () => assert.fail('stale review must not dispatch a closer');
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.dispatched, false);
  assert.equal(result.nextAction.actor, 'reviewer');
});

test('HAMVALIDORPHAN-01 trailer without an App attestation requires independent review', async t => {
  const { args, payloads } = closerResumeFixture('green');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  args.reviewStateRow.reviewer = 'unknown-model';
  args.proveCloserAuthoredStaleHeadImpl = input => proveCloserAuthoredStaleHead({ ...input, comments: [] });
  args.fetchHeadCloserVerifiedCommitImpl = async () => ({ sha: 'H1', parentSha: 'rebased-worker', message: 'Closed-By: hammer' });
  args.resolveHeadCloserCommitSuppressionImpl = async ({ headSha }) => ({
    suppressed: headSha === 'H1', reason: headSha === 'H1' ? 'closer-commit-trailer' : 'worker' });
  args.fetchLatestHeadReviewBodiesImpl = () => assert.fail('no authoritative reviewer to fetch');
  args.resolveHamTerminalRemediationEvidenceImpl = () => assert.fail('no authority to certify this head');
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(payloads.length, 0);
  assert.equal(result.nextAction.action, 'review');
});

for (const scenario of ['green', 'red', 'pending', 'pending-conflict', 'red-and-pending', 'unknown', 'worker', 'blocking', 'live-blocking', 'live-clean']) {
  test(`HAMCIWAKE-01 watcher reviewed H0 -> closer H1: ${scenario}`, async t => {
    const { args, wakes, payloads, liveHeads } = closerResumeFixture(scenario);
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    const result = await maybeDispatchAmaClosureFor(args);
    assert.equal(wakes.length, 1);
    assert.equal(wakes[0].headSha, 'H1');
    assert.equal(['hammer', 'daemon-merge'].includes(wakes[0].shared.decision.action)
      && wakes[0].shared.decision.actor !== 'closure-recovery',
    ['red', 'red-and-pending', 'pending-conflict'].includes(scenario));
    const expectedDispatch = ['red', 'red-and-pending', 'pending-conflict'].includes(scenario);
    assert.equal(payloads.length, expectedDispatch ? 1 : 0);
    if (!expectedDispatch && scenario !== 'pending') {
      assert.ok(['review', 'remediate', 'wait-for-CI'].includes(result.nextAction.action));
      return;
    }
    if (scenario === 'pending') {
      assert.equal(result.nextAction.action, 'wait-for-CI');
      assert.equal(result.recoveryWait, true);
      return;
    }
    if (scenario.startsWith('live-')) assert.deepEqual(liveHeads, ['H1', 'H1'], 'live closer-head review supersedes H0');
    assert.equal(payloads[0].reviewState.headSha, HEAD);
    assert.equal(payloads[0].prMetadata.headSha, 'H1');
    assert.equal(payloads[0].dispatchContext.allowStaleReviewHeadHammerResume, !['worker', 'live-blocking', 'live-clean'].includes(scenario));
    if (scenario === 'red') {
      assert.equal(payloads[0].prMetadata.statusCheckRollup[0].conclusion, 'FAILURE');
      assert.equal(payloads[0].dispatchContext.dispatchRecordHeadSha, 'H1');
    }
  });
}

test('HAMROUTE-01: ownerless stale closer with pending CI retains hammer-route wait', async t => {
  const { args, payloads } = closerResumeFixture('pending');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const pages = [], reviews = [];
  for (const minutes of [0, 15, 31, 61]) {
    const result = await resolveMergeAgentCoexistenceForWatcher({ ...args,
      maybeDispatchAmaClosureForImpl: options => maybeDispatchAmaClosureFor({ ...args, ...options }),
      orphanOptions: {
        now: new Date(Date.UTC(2026, 9, 11, 16, minutes)).toISOString(),
        hasOwnerImpl: async () => ({ owned: false }),
        pageImpl: async page => pages.push(page),
        requestRereviewImpl: async request => { reviews.push(request); return { triggered: true }; },
      },
    });
    assert.equal(result.outcome, 'ama-pending');
  }
  assert.deepEqual(payloads, []);
  assert.equal(pages.length, 0);
  assert.equal(reviews.length, 0);
});

// STALECLOSER-03: the real wake against a stubbed watcher, so the dedupe and
// eligibility gates in hammer-wake.mjs are exercised end to end.
function closerAuthoredStaleWakes(args) {
  const watcherWakes = [];
  args.requestEligibleHammerWakeImpl = options => requestEligibleHammerWake({
    ...options,
    requestWatcherWakeImpl: wake => { watcherWakes.push(wake); return { requested: true, payload: { request_id: `w${watcherWakes.length}` } }; },
    log: { log() {}, warn() {} },
  });
  return watcherWakes;
}

test('HAMROUNDEDGE-01 closure passes its round root to the shared proof before independent review', async t => {
  const [reviewedHead, remediatedHead, liveHead] = ['a', 'b', 'c'].map(hex => hex.repeat(40));
  const { args, payloads } = closerResumeFixture('green', { reviewedHead, liveHead, repo: 'fixture/subject-07' });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const dir = path.join(args.rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(dir, { recursive: true });
  const jobId = 'fixture__subject-07-pr-7-round';
  writeFileSync(path.join(dir, `${jobId}.json`), JSON.stringify({
    repo: args.repoPath, prNumber: args.prNumber, status: 'completed', jobId,
    kind: 'adversarial-review-follow-up', revisionRef: reviewedHead, finalRound: 'comment-only', nonBlockingOnly: true,
    reviewBody: '## Verdict\nComment only',
    reReview: { requested: false, suppressed: 'comment-only-final-round', nextAction: { head: remediatedHead } },
    remediationWorker: { state: 'completed', launchRequestId: jobId },
    completion: { finalRemediationPush: true, workerPushedHeadSha: remediatedHead,
      finalRoundOutcome: { completed: true, push: 'descendant' },
      workerPushProof: { method: 'git-cherry-replay', workerCommits: 1 } },
    remediationPlan: { currentRound: 1, rounds: [
      { round: 1, state: 'completed', startHeadSha: reviewedHead, resultingHeadSha: remediatedHead },
    ] },
  }));
  args.proveCloserAuthoredStaleHeadImpl = input => {
    assert.equal(input.rootDir, args.rootDir);
    return proveCloserAuthoredStaleHead({ ...input, comments: [{ author: 'hammer-worker',
      body: `HAM-Base-Head: ${remediatedHead}\nHAM-Pushed-Head: ${liveHead}` }] });
  };
  const wakes = closerAuthoredStaleWakes(args);
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.closerAuthoredStale.decision, 'rereview-exact-head');
  assert.deepEqual(result.closerAuthoredStale.closerCommits, [liveHead, remediatedHead]);
  assert.equal(wakes.length, 0);
  assert.equal(payloads.length, 0);
});

test('STALECLOSER-03 closer head: mergeability UNKNOWN then CLEAN leaves exact-head review due', async t => {
  const { args, payloads } = closerResumeFixture('green');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const watcherWakes = closerAuthoredStaleWakes(args);
  args.candidate.mergeable = 'UNKNOWN';
  args.candidate.mergeStateStatus = 'UNKNOWN';
  let samples = 0;
  const waiting = await maybeDispatchAmaClosureFor({ ...args, mergeabilitySampleDelayMs: 0,
    fetchPullRequestMergeabilityImpl: async () => { samples += 1; return { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }; } });
  assert.ok(samples > 0, 'UNKNOWN is re-sampled before it is classified');
  assert.equal(waiting.recoveryWait, true, 'transient UNKNOWN is a retry, not a stop');
  assert.equal(waiting.nextAction.action, 'wait-for-CI');
  assert.equal(waiting.closerAuthoredStale.decision, 'retry');
  assert.equal(waiting.closerAuthoredStale.carryForward, false);
  assert.equal(payloads.length, 0);
  args.candidate.mergeable = 'MERGEABLE';
  args.candidate.mergeStateStatus = 'CLEAN';
  const resolved = await maybeDispatchAmaClosureFor(args);
  assert.equal(resolved.nextAction.action, 'review');
  assert.equal(payloads.length, 0);
  assert.equal(watcherWakes.length, 0);
});

test('STALECLOSER-03 closer head: pending CI then green leaves exact-head review due', async t => {
  const { args, payloads } = closerResumeFixture('pending');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const watcherWakes = closerAuthoredStaleWakes(args);
  const waiting = await maybeDispatchAmaClosureFor(args);
  assert.equal(waiting.recoveryWait, true);
  assert.equal(waiting.nextAction.action, 'wait-for-CI');
  assert.equal(waiting.closerAuthoredStale.decision, 'retry');
  assert.equal(waiting.closerAuthoredStale.carryForward, false);
  assert.equal(payloads.length, 0);
  args.candidate.statusCheckRollup = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  const resolved = await maybeDispatchAmaClosureFor(args);
  assert.equal(resolved.nextAction.action, 'review');
  assert.equal(payloads.length, 0);
  assert.equal(watcherWakes.length, 0);
});

for (const [scenario, decision] of [['green', 'rereview-exact-head'], ['worker', 'rereview-exact-head'], ['red', 'not-eligible'],
  ['pending', 'retry'], ['blocking', 'not-eligible']]) {
  test(`STALECLOSER-03 probe answers ${decision} for ${scenario} without side effects`, async t => {
    const { args, payloads, wakes } = closerResumeFixture(scenario);
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    const result = await maybeDispatchAmaClosureFor({ ...args, probeCloserAuthoredStale: true });
    assert.equal(result.probe, true);
    assert.equal(result.dispatched, false);
    assert.equal(result.closerAuthoredStale.decision, decision);
    assert.equal(result.closerAuthoredStale.eligible, decision === 'eligible');
    assert.deepEqual(payloads, []);
    assert.deepEqual(wakes, []);
  });
}

// REVIEWCARRY-01: a recorded generated-only carry-forward is context for review of the live SHA.
for (const [scenario, recorded, decision] of [['worker', false, 'rereview-exact-head'],
  ['worker', true, 'rereview-exact-head'], ['blocking', true, 'not-eligible'], ['red', true, 'not-eligible']]) {
  test(`REVIEWCARRY-01 probe answers ${decision} for ${scenario} with${recorded ? '' : 'out'} a carry-forward record`, async t => {
    const reviewed = 'a'.repeat(40), current = 'b'.repeat(40);
    const { args, payloads, wakes } = closerResumeFixture(scenario);
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    const body = args.reviewStateRow.review_body;
    args.reviewStateRow.reviewer_head_sha = reviewed;
    args.candidate.headSha = current;
    args.currentRevisionRef = current;
    args.proveCloserAuthoredStaleHeadImpl = options => proveCloserAuthoredStaleHead({ ...options, comments: [] });
    args.resolveHeadCloserCommitSuppressionImpl = async () => ({ suppressed: false, reason: 'not-closer' });
    args.fetchLatestHeadReviewBodiesImpl = async (_repo, _pr, head) => head === reviewed ? [body] : [];
    args.fetchCurrentPrStateImpl = async () => ({ state: 'OPEN', headSha: current, isDraft: false, mergeable: 'MERGEABLE' });
    if (recorded) {
      assert.equal(writeReviewCarryForwardRecord(args.rootDir, { repo: args.repoPath, prNumber: args.prNumber,
        settledReview: { verdict: 'comment-only', blockingFindingCount: 0 },
        proof: { proven: true, reviewedHead: reviewed, currentHead: current, excludedPatterns: ['gen/**'],
          excludedPathsChanged: ['gen/catalog.json'] } }).written, true);
    }
    const result = await maybeDispatchAmaClosureFor({ ...args, probeCloserAuthoredStale: true });
    assert.equal(result.probe, true);
    assert.equal(result.closerAuthoredStale.decision, decision);
    assert.equal(result.closerAuthoredStale.reviewedHead, recorded ? reviewed : result.closerAuthoredStale.reviewedHead);
    assert.deepEqual(payloads, []);
    assert.deepEqual(wakes, []);
  });
}

for (const scenario of ['MERGEABLE', 'CONFLICTING', 'UNKNOWN', 'null', 'head-moved', 'closed', 'draft']) {
  test(`HAMUNKNOWN-01 background re-read: ${scenario}`, async t => {
    const queue = createAmaHammerBackgroundQueue();
    let reads = 0;
    let dispatches = 0;
    const logs = [];
    const args = closureArgs({
      logger: { log: line => logs.push(line), warn() {} },
      resolveAmaHammerDispatchModeImpl: () => 'background',
      amaHammerBackgroundQueueImpl: () => queue,
      fetchCurrentPrStateImpl: async () => {
        reads += 1;
        if (reads > 1 && scenario === 'null') return null;
        return { state: reads > 1 && scenario === 'closed' ? 'CLOSED' : 'OPEN',
          headSha: reads > 1 && scenario === 'head-moved' ? 'new-head' : HEAD,
          isDraft: reads > 1 && scenario === 'draft',
          mergeable: reads === 1 || ['head-moved', 'closed', 'draft'].includes(scenario) ? 'UNKNOWN' : scenario };
      },
      maybeDispatchAmaCloserImpl: async () => { dispatches += 1; return { dispatched: true }; },
    });
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    await maybeDispatchAmaClosureFor(args);
    await queue.drain();
    let result = await maybeDispatchAmaClosureFor(args);
    if (scenario === 'CONFLICTING') {
      assert.equal(result.decisionReresolutions, 1);
      assert.equal(result.decisionMismatch.resolvedReason, 'conflict-rebase');
      await queue.drain();
      result = await maybeDispatchAmaClosureFor(args);
    }
    assert.equal(reads, ['UNKNOWN', 'null', 'CONFLICTING'].includes(scenario) ? 3 : 2);
    assert.ok(logs.some(line => line.includes(`mergeability_samples=${scenario === 'CONFLICTING' ? 2 : reads}`) && /mergeability_elapsed_ms=\d+/.test(line)));
    assert.equal(dispatches, ['MERGEABLE', 'CONFLICTING'].includes(scenario) ? 1 : 0);
    if (['UNKNOWN', 'null'].includes(scenario)) {
      assert.equal(result.reason, 'mergeability-unknown');
      assert.equal(result.retryAfterMs, 30_000);
    } else if (['head-moved', 'closed'].includes(scenario)) {
      assert.equal(result.reason, 'background-pr-state-changed');
    } else if (scenario === 'draft') assert.equal(result.reason, 'background-pr-draft');
    else assert.equal(result.dispatched, true);
  });
}


test('pending exact-head orphan request skips repeated stale-tip review and certificate reads', async t => {
  const { args } = closerResumeFixture('green');
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  args.reviewStateRow = { ...args.reviewStateRow, review_status: 'pending',
    rereview_requested_at: '2026-10-11T00:00:00Z',
    rereview_reason: 'system-orphan-head-review:H1', revision_ref: 'H1' };
  args.fetchHeadCloserVerifiedCommitImpl = async () => assert.fail('pending review owns this tip');
  args.resolveHamTerminalRemediationEvidenceImpl = async () => assert.fail('pending review owns this tip');
  await maybeDispatchAmaClosureFor(args);
});

test('HAMROUTE-01: head-bound proofs and commit reads survive passes and discard changed heads', async () => {
  const { createAmaProofCache } = await import('../src/ama-closure-orchestration.mjs');
  const cache = createAmaProofCache({ maxEntries: 2 });
  const identity = { rootDir: 'fixture', repo: 'example/repo', prNumber: 42,
    reviewedHead: 'reviewed', currentHead: 'current' };
  let reads = 0;
  const prove = async () => ++reads;
  assert.equal(await cache.scope(identity).read('proof', prove), 1);
  assert.equal(await cache.scope(identity).read('proof', prove), 1);
  assert.equal(await cache.scope({ ...identity, currentHead: 'changed' }).read('proof', prove), 2);
  assert.equal(await cache.scope(identity).read('proof', prove), 3);
  await cache.scope({ ...identity, prNumber: 43 }).read('proof', prove);
  await cache.scope({ ...identity, prNumber: 44 }).read('proof', prove);
  assert.equal(await cache.scope(identity).read('proof', prove), 6);
  await cache.scope({ ...identity, prNumber: 43 }).read('proof', prove);
  assert.equal(await cache.scope(identity).read('proof', prove), 6);
  await cache.scope({ ...identity, prNumber: 44 }).read('proof', prove);
  assert.equal(await cache.scope(identity).read('proof', prove), 6, 'hot evidence survives cache pressure');
  assert.equal(reads, 8);
});

test('HAMROUTE-01: a 12-second proof survives the five-second pass deadline with one copy', async t => {
  const { createAmaProofCache, runAmaProofOperation } = await import('../src/ama-closure-orchestration.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cache = createAmaProofCache();
  const identity = { rootDir: 'fixture', repo: 'example/repo', prNumber: 42,
    reviewedHead: 'reviewed', currentHead: 'current' };
  let copies = 0;
  let proofSignal;
  const prove = async ({ signal }) => {
    copies++;
    proofSignal = signal;
    await new Promise(resolve => setTimeout(resolve, 12_000));
    return { proven: true };
  };
  const run = () => runAmaProofOperation(cache.scope(identity), 'closer-only-review-delta', prove, { timeoutMs: 5000 });
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const first = assert.rejects(run(), { code: 'AMA_COEXISTENCE_OPERATION_TIMEOUT' });
  await flush();
  t.mock.timers.tick(5000);
  await first;
  assert.equal(proofSignal.aborted, false);
  const overlapping = assert.rejects(run(), { code: 'AMA_COEXISTENCE_OPERATION_TIMEOUT' });
  await flush();
  t.mock.timers.tick(5000);
  await overlapping;
  assert.equal(copies, 1);
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual(await run(), { proven: true });
  assert.equal(copies, 1);
  cache.scope({ ...identity, currentHead: 'changed' });
  assert.equal(proofSignal.aborted, true);
  const changed = runAmaProofOperation(cache.scope({ ...identity, currentHead: 'changed' }),
    'closer-only-review-delta', async () => { copies++; return { proven: false }; }, { timeoutMs: 5000 });
  assert.deepEqual(await changed, { proven: false });
  assert.equal(copies, 2);
});

test('HAMROUTE-01: background classification retries two failed reads and launches in one run', async () => {
  const { resolveOperatorLabelGateFailuresWithRetry } = await import('../src/ama/operator-label-gates.mjs');
  let reads = 0;
  let elapsed = 0;
  let launches = 0;
  const queue = createAmaHammerBackgroundQueue();
  const key = 'example/repo#42@current';
  queue.submit({ key, run: async () => {
    const classification = await resolveOperatorLabelGateFailuresWithRetry({
      repo: 'example/repo', headSha: 'current',
      rollup: [{ name: 'repo-guards', conclusion: 'FAILURE',
        detailsUrl: 'https://github.com/example/repo/actions/runs/1/job/2' }],
      execFileImpl: async () => {
        if (++reads <= 2) throw new Error('synthetic failed job read');
        return { stdout: JSON.stringify({ head_sha: 'current', conclusion: 'failure',
          steps: [{ name: 'Unit tests', conclusion: 'failure' }] }) };
      },
    }, { delaysMs: [20_000, 40_000], sleepImpl: async ms => { elapsed += ms; } });
    assert.equal(classification.inconclusive, false);
    assert.deepEqual(classification.gates, []);
    launches++;
    return { dispatched: true, launchRequestId: 'synthetic-launch' };
  } });
  await queue.drain();
  assert.equal(reads, 3);
  assert.equal(elapsed, 60_000);
  assert.equal(launches, 1);
  assert.equal(queue.takeSettled(key).result.dispatched, true);
});

test('HAMROUTE-01: settled classification wait submits again in the consuming pass', async t => {
  const queue = createAmaHammerBackgroundQueue();
  let runs = 0;
  const args = closureArgs({
    repoPath: 'example/repo', prNumber: 42,
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async payload => {
      assert.deepEqual(payload.operatorLabelClassificationRetryDelaysMs, [20_000, 40_000]);
      return ++runs === 1
        ? { dispatched: false, reason: 'operator-label-classification-pending' }
        : { dispatched: true, launchRequestId: 'synthetic-launch' };
    },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  const consuming = await maybeDispatchAmaClosureFor(args);
  assert.equal(consuming.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  assert.equal(runs, 2);
  assert.equal(queue.takeSettled('example/repo#42@' + HEAD).result.dispatched, true);
});

for (const largeEvidenceOnly of [false, true]) {
  test(`HAMROUTE-01: ${largeEvidenceOnly ? 'large PR evidence' : 'traced slow proofs, failed job read and rate limit'} launches within two passes`, async t => {
    const { resolveOperatorLabelGateFailuresWithRetry } = await import('../src/ama/operator-label-gates.mjs');
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1) });
    const startedAt = Date.now();
    const { args } = closerResumeFixture('red');
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    const queue = createAmaHammerBackgroundQueue();
    const counters = { delta: 0, suppression: 0, evidence: 0, commits: 0, reads: 0, jobs: 0, launches: 0 };
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    Object.assign(args, {
      repoPath: 'example/repo', prNumber: 42, currentRevisionRef: 'current',
      dispatchJob: { ciBlockedHammerOwner: true },
      liveReviewRetryDelaysMs: [],
      resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
      proveCloserAuthoredStaleHeadImpl: async () => {
        counters.delta++;
        if (!largeEvidenceOnly) await sleep(12_000);
        return { proven: true, anchorHead: 'reviewed', reviewedHead: 'reviewed', currentHead: 'current',
          closerCommits: ['current'], reason: 'hammer-app-attestation-chain' };
      },
      resolveHeadCloserCommitSuppressionImpl: async () => {
        counters.suppression++;
        if (!largeEvidenceOnly) await sleep(12_000);
        return { suppressed: true, reason: 'closer-commit-trailer' };
      },
      fetchHeadCloserVerifiedCommitImpl: async () => {
        counters.commits++;
        return { sha: 'current', parentSha: 'reviewed', message: 'Closed-By: hammer' };
      },
      resolveHamTerminalRemediationEvidenceImpl: async () => {
        counters.evidence++;
        if (largeEvidenceOnly) await sleep(12_000);
        return null;
      },
      fetchLatestHeadReviewBodiesImpl: async (_repo, _pr, head) => head === 'reviewed' ? [args.reviewStateRow.review_body] : [],
      fetchCurrentPrStateImpl: async () => {
        if (++counters.reads === 1 && !largeEvidenceOnly) throw Object.assign(new Error('synthetic secondary cooldown'), { status: 429, response: { headers: { 'retry-after': '1' } } });
        return { state: 'OPEN', headSha: 'current', isDraft: false, mergeable: 'MERGEABLE' };
      },
      maybeDispatchAmaCloserImpl: async payload => {
        assert.equal(payload.prMetadata.headSha, 'current');
        const classification = await resolveOperatorLabelGateFailuresWithRetry({
          repo: 'example/repo', headSha: 'current', signal: payload.signal,
          rollup: [{ name: 'repo-guards', conclusion: 'FAILURE',
            detailsUrl: 'https://github.com/example/repo/actions/runs/1/job/2' }],
          execFileImpl: async () => {
            if (++counters.jobs === 1 && !largeEvidenceOnly) throw new Error('synthetic failed job read');
            return { stdout: JSON.stringify({ head_sha: 'current', conclusion: 'failure',
              steps: [{ name: 'External tests', conclusion: 'failure' }] }) };
          },
        }, { delaysMs: payload.operatorLabelClassificationRetryDelaysMs, sleepImpl: sleep });
        assert.equal(classification.inconclusive, false);
        counters.launches++;
        return { dispatched: true, launchRequestId: 'synthetic-launch' };
      },
    });
    args.reviewStateRow = { ...args.reviewStateRow, repo: 'example/repo', pr_number: 42, reviewer_head_sha: 'reviewed' };
    args.candidate = { ...args.candidate, headSha: 'current', prAuthor: 'synthetic-builder' };
    const run = () => resolveMergeAgentCoexistenceForWatcher({ ...args,
      maybeDispatchAmaClosureForImpl: options => maybeDispatchAmaClosureFor({ ...args, ...options }),
      orphanOptions: { now: new Date().toISOString(), hasOwnerImpl: async () => ({ owned: false }),
        pageImpl: async () => assert.fail('waiting cannot exhaust recovery') },
    });
    // Metered GitHub reads also await filesystem I/O. Drain real event-loop
    // turns before advancing the mocked clock so retries schedule at that time.
    const flush = async () => { for (let i = 0; i < 100; i++) await new Promise(resolve => setImmediate(resolve)); };
    const waitFor = async predicate => {
      const deadline = performance.now() + 10_000;
      while (!predicate()) {
        assert.ok(performance.now() < deadline, 'background classification did not reach the expected stage');
        await new Promise(resolve => setImmediate(resolve));
      }
      await flush();
    };
    const first = run();
    await flush();
    t.mock.timers.tick(5000);
    await flush();
    const waiting = await first;
    assert.equal(waiting.outcome, 'ama-pending');
    assert.equal(waiting.amaClosureResult.reason, 'ama-coexistence-operation-timeout');
    assert.equal(waiting.amaClosureResult.nextAction.actor, 'closure-recovery');
    assert.equal(counters.launches, 0, 'unreadable proof is owned recovery');
    // Immutable proof work survives the observer timeout. The second eligible
    // pass consumes it once, without an alternate timeout admission policy.
    t.mock.timers.tick(7000);
    await flush();
    const second = run();
    await flush();
    assert.equal((await second).amaClosureResult.reason, AMA_HAMMER_BACKGROUND_REASON);
    if (!largeEvidenceOnly) {
      await waitFor(() => counters.reads === 1);
      t.mock.timers.tick(1000);
      await waitFor(() => counters.jobs === 1);
      t.mock.timers.tick(20_000);
    }
    await waitFor(() => counters.launches === 1);
    await queue.drain();
    assert.equal(counters.launches, 1);
    assert.ok(Date.now() - startedAt <= 33_000, 'dispatch no longer waits for the slow proof to finish');
    assert.equal(counters.delta, 1);
    assert.equal(counters.suppression, 1);
    assert.equal(counters.evidence, 1);
    assert.equal(queue.takeSettled('example/repo#42@current').result.dispatched, true);
  });
}

test('HAMROUTE-01: a proof has a three-minute background bound and failures can retry', async t => {
  const { createAmaProofCache } = await import('../src/ama-closure-orchestration.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scope = createAmaProofCache().scope({ rootDir: 'fixture', repo: 'example/repo',
    prNumber: 42, reviewedHead: 'reviewed', currentHead: 'current' });
  let signal;
  const pending = assert.rejects(scope.read('proof', proofSignal => {
    signal = proofSignal;
    return new Promise(() => {});
  }), { code: 'AMA_COEXISTENCE_OPERATION_TIMEOUT', timeoutMs: 180_000 });
  await Promise.resolve();
  t.mock.timers.tick(180_000);
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(await scope.read('proof', async () => 'retry-success'), 'retry-success');
});


test('DRAINDEFER-01: background drain settlement re-dispatches on the first clear pass', async t => {
  const queue = createAmaHammerBackgroundQueue();
  let calls = 0;
  const args = closureArgs({
    repoPath: 'example/repo', prNumber: 42,
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async () => ++calls === 1
      ? { dispatched: false, skipMergeAgent: true, reason: 'deferred-by-drain', drainEpoch: '7' }
      : { dispatched: true, reason: 'dispatched' },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  assert.equal(calls, 1);
  const clearPass = await maybeDispatchAmaClosureFor(args);
  assert.equal(clearPass.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  assert.equal(calls, 2, 'a settled drain refusal costs no additional pass');
  assert.equal(queue.takeSettled('example/repo#42@' + HEAD).result.dispatched, true);
});


test('TERMLEASE-01: settled background refusal reports its terminal launch blocker', async t => {
  const queue = createAmaHammerBackgroundQueue();
  const events = [];
  const closureBlocker = 'terminal lease from launch synthetic-live still live or unproven (superseded)';
  const args = closureArgs({
    repoPath: 'synthetic/repository', prNumber: 42,
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue,
    logger: { log() {}, warn() {}, info: line => events.push(JSON.parse(line)) },
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, skipMergeAgent: true,
      reason: 'lease-held', closureBlocker }),
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const submitted = await maybeDispatchAmaClosureFor(args);
  assert.equal(submitted.reason, AMA_HAMMER_BACKGROUND_REASON);
  await queue.drain();
  assert.ok(events.some(event => event.event === 'ama.closure_blocker' && event.reason === closureBlocker));
  const result = await resolveMergeAgentCoexistenceForWatcher({ ...args,
    maybeDispatchAmaClosureForImpl: input => maybeDispatchAmaClosureFor({ ...args, ...input }),
  });
  assert.equal(result.amaClosureResult.closureBlocker, closureBlocker);
  assert.equal(events.at(-1).reason, closureBlocker);
});


for (let repeat = 0; repeat < 10; repeat++) {
test(`background settlement carries the executor generation through result copies: ${repeat}`, async t => {
  const queue = createAmaHammerBackgroundQueue();
  let executorShared;
  const args = closureArgs({
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async payload => {
      executorShared = reviseClosureNextAction(payload.sharedNextAction, {
        controls: { stop: { deterministic: true, fingerprint: 'stop-07' } },
      });
      const result = bindClosureNextAction({ dispatched: false, skipMergeAgent: true, reason: 'opaque-07' }, executorShared);
      const oldProjection = { ...result };
      assert.equal(readClosureNextAction(oldProjection), undefined);
      assert.notEqual(payload.sharedNextAction.decision.decisionKey, executorShared.decision.decisionKey,
        'the old result-copy path loses the stop generation on every repetition');
      return result;
    },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  const settled = await maybeDispatchAmaClosureFor(args);
  assert.equal(settled.nextAction.decisionKey, executorShared.decision.decisionKey);
  assert.equal(settled.nextAction.actor, 'closure-recovery');
  assert.equal(executorShared.snapshot.observations.controls.value.stop.fingerprint, 'stop-07');
});
}

for (const rekeyed of [false, true]) test(`PRERECEIPTADOPT-01 watcher resumes after terminal empty-ticket recovery, rekeyed=${rekeyed}`, async t => {
  let dispatches = 0;
  const args = closureArgs({
    now: () => Date.parse(intentExpired),
    resolveAmaHammerDispatchModeImpl: () => 'inline',
    probeClosureOwnershipImpl: async () => ({ owned: true, uncertain: true }),
    observeClosureWaitImpl: async () => ({ retryAfterMs: 1000, exhausted: false }),
    fetchMergedProtectiveDependentsImpl: async () => [],
    fetchProtectivePredecessorStateImpl: async () => null,
    maybeDispatchAmaCloserImpl: async () => { dispatches++; return { dispatched: true }; },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const f = seedCloserIntent(args.rootDir, { repo: args.repoPath, prNumber: args.prNumber,
    headSha: rekeyed ? 'b'.repeat(40) : HEAD }, { rekeyedHead: rekeyed ? HEAD : null });
  const row = { ...f.receipt, ticket_ref: null, status: 'succeeded' };
  args.preReceiptIntentOptions = { ...f.options,
    readIntentReceiptImpl: async () => ({ ok: true, rows: [row] }),
    readLaunchRequestStatusImpl: async () => ({ ok: true, row, retryChain: [] }),
    readMergedSignalImpl: async () => ({ ok: false }),
    readCloserPullRequestStateImpl: async () => ({ state: 'OPEN', headRefOid: HEAD }),
    cleanupScratchImpl: () => {},
  };
  args.closerLeaseLivenessOptions = { isProcessAlive: () => false };
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(f.record().terminalOutcome, rekeyed ? 'superseded' : 'failed-without-merge');
  if (f.lease()) {
    assert.equal(f.lease().status, 'terminal');
    assert.equal(f.lease().lrqId, row.launch_request_id);
  } else assert.equal(rekeyed, true, 'ordinary routing may reclaim the superseded lease');
  assert.equal(dispatches, 1, 'ordinary watcher admission resumes in the same pass');
  assert.equal(result.dispatched, true);
  assert.doesNotMatch(result.reason || '', /^in-flight:/);
});

for (const rekeyed of [false, true]) {
  for (const scenario of ['absent', 'receipt', 'unreadable', 'ambiguous', 'live', 'unknown-process', 'early-absent', 'live-child']) {
    test(`CLOSERINTENTRECON-01 orchestration ${scenario}, rekeyed=${rekeyed}`, async t => {
      let dispatches = 0;
      const args = closureArgs({
        now: () => Date.parse(['live', 'unknown-process', 'early-absent', 'live-child'].includes(scenario) ? intentEarly : intentExpired),
        resolveAmaHammerDispatchModeImpl: () => 'inline',
        probeClosureOwnershipImpl: async () => ({ owned: true, uncertain: true }),
        observeClosureWaitImpl: async () => ({ retryAfterMs: 1000, exhausted: false }),
        fetchMergedProtectiveDependentsImpl: async () => [],
        fetchProtectivePredecessorStateImpl: async () => null,
        maybeDispatchAmaCloserImpl: async () => { dispatches++; return { dispatched: true }; },
      });
      t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
      const identity = { repo: args.repoPath, prNumber: args.prNumber,
        headSha: rekeyed ? 'b'.repeat(40) : HEAD };
      const f = seedCloserIntent(args.rootDir, identity, { scenario, rekeyedHead: rekeyed ? HEAD : null });
      args.preReceiptIntentOptions = f.options;
      args.closerLeaseLivenessOptions = { isProcessAlive: () => scenario === 'live' ? true : false };
      const result = await maybeDispatchAmaClosureFor(args);
      if (['absent', 'early-absent'].includes(scenario)) {
        assert.equal(f.record().state, 'no-dispatch');
        assert.equal(f.record().retryCount, 1);
        assert.equal(f.lease().status, 'terminal');
        assert.equal(f.lease().terminalOutcome, 'deferred');
        assert.equal(dispatches, 1, 'ordinary admission resumes in the same pass');
      } else {
        assert.equal(result.recoveryWait, true);
        assert.equal(dispatches, 0);
        assert.equal(f.lease().status, scenario === 'receipt' ? 'dispatched' : 'pending');
        assert.equal(f.record().state, scenario === 'receipt' ? 'dispatched' : 'dispatching');
        assert.equal(f.record().retryCount, 2);
        if (scenario === 'receipt') assert.equal(f.lease().lrqId, f.receipt.launch_request_id);
      }
      assert.equal(f.reads(), scenario === 'live' ? 0 : 1, 'one receipt lookup per invocation');
      assert.equal(f.record().lastAttemptedAt, intentStarted);
    });
  }
}

test('CLOSERINTENTRECON-01 orchestration carries an older live pending lease to the current head before reconciliation', async t => {
  const args = closureArgs({
    now: () => Date.parse(intentEarly),
    resolveAmaHammerDispatchModeImpl: () => 'inline',
    probeClosureOwnershipImpl: async () => ({ owned: true, uncertain: true }),
    observeClosureWaitImpl: async () => ({ retryAfterMs: 1000, exhausted: false }),
    maybeDispatchAmaCloserImpl: async () => assert.fail('a live submitter must retain ownership'),
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const oldHead = 'b'.repeat(40);
  const f = seedCloserIntent(args.rootDir, { repo: args.repoPath, prNumber: args.prNumber, headSha: oldHead },
    { scenario: 'live' });
  args.preReceiptIntentOptions = f.options;
  args.closerLeaseLivenessOptions = { isProcessAlive: () => true, captureProcessImpl: f.options.captureProcessImpl };
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.recoveryWait, true);
  assert.equal(result.dispatched, false);
  assert.equal(f.lease(), null, 'the old head is rekeyed before handoffLease is read');
  const current = readAmaCloserLease(args.rootDir, { repo: args.repoPath, prNumber: args.prNumber, headSha: HEAD });
  assert.equal(current.status, 'pending');
  assert.equal(current.rekeyedFromHeadSha, oldHead);
  assert.equal(f.record().state, 'dispatching');
  assert.equal(f.reads(), 0, 'no receipt query for a live submitter within its deadline');
});

for (const reason of ['hammer-validated-head', 'closer-commit-trailer']) {
  test(`HAMVALIDORPHAN-01 ownerless ${reason} routes to independent review`, async t => {
    const { args, payloads } = closerResumeFixture('worker');
    t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
    args.resolveHeadCloserCommitSuppressionImpl = async () => ({ suppressed: true, reason, headSha: 'H1' });
    args.headHasValidatedHamTerminalRemediationImpl = () => false;
    const result = await maybeDispatchAmaClosureFor(args);
    assert.equal(result.nextAction.action, 'review');
    assert.equal(payloads.length, 0);
    const probe = await maybeDispatchAmaClosureFor({ ...args, probeCloserAuthoredStale: true });
    // The read-only probe reports hammer provenance. The shared decision
    // above selects review for the ownerless head.
    assert.equal(probe.closerAuthoredStale.decision, 'hammer-resume');
    assert.equal(probe.closerAuthoredStale.carryForward, false);
  });
}


test('CLOSURESPLIT-01: background disagreement returns keys and reselects daemon exactly once', async t => {
  const queue = createAmaHammerBackgroundQueue();
  let dispatches = 0;
  let daemonAttempts = 0;
  let mismatch;
  const messages = [];
  const args = closureArgs({
    logger: { log: message => messages.push(message), info: message => messages.push(message), warn() {} },
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    runDaemonCleanMergeAttemptImpl: async () => {
      daemonAttempts++;
      if (daemonAttempts === 3) {
        return { merged: true, disposition: 'merged', reason: 'daemon-merged' };
      }
      return { disposition: 'failed-closed', reason: 'merge-retry-budget-exhausted', attempts: 2 };
    },
    maybeDispatchAmaCloserImpl: async payload => {
      dispatches++;
      const fresh = reviseClosureNextAction(payload.sharedNextAction, { progress: {
        ...payload.sharedNextAction.snapshot.observations.progress.value,
        daemonExecution: null,
      } });
      assert.equal(fresh.decision.action, 'daemon-merge');
      mismatch = hammerDispatchMismatch(payload.sharedNextAction, fresh,
        { repo: args.repoPath, prNumber: args.prNumber, headSha: HEAD });
      assert.equal(mismatch.reason, 'closure-decision-mismatch');
      assert.equal(mismatch.decisionMismatch.selectedKey, payload.sharedNextAction.decision.decisionKey);
      assert.equal(mismatch.decisionMismatch.resolvedKey, fresh.decision.decisionKey);
      assert.ok(mismatch.decisionMismatch.resolvedGeneration > mismatch.decisionMismatch.selectedGeneration);
      return mismatch;
    },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  const result = await maybeDispatchAmaClosureFor(args);
  const logged = messages.find(message => message.includes('background dispatch settled') && message.includes('decisionMismatch='));
  assert.ok(logged, 'the background settlement logs the decision mismatch');
  const detail = JSON.parse(logged.match(/decisionMismatch=(.*) elapsed_ms=/)[1]);
  assert.deepEqual([detail.resolvedRow, detail.resolvedActor, detail.resolvedAction, detail.resolvedReason],
    ['R15-daemon', 'daemon', 'daemon-merge', 'clean-exact-head']);
  assert.equal(result.decisionReresolutions, 1);
  assert.deepEqual(result.decisionMismatch, mismatch.decisionMismatch);
  assert.equal(result.nextAction.action, 'daemon-merge');
  assert.equal(dispatches, 1);
  assert.equal(daemonAttempts, 3);
  assert.equal(queue.snapshot().running, 0);
});

test('CLOSURESPLIT-01: background mismatch to pending CI retains the refreshed decision', async t => {
  const queue = createAmaHammerBackgroundQueue();
  let dispatches = 0;
  let fresh;
  const args = closureArgs({
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: async payload => {
      dispatches++;
      fresh = reviseClosureNextAction(payload.sharedNextAction, { checks: { conclusion: 'PENDING' } });
      assert.equal(fresh.decision.action, 'wait-for-CI');
      return hammerDispatchMismatch(payload.sharedNextAction, fresh,
        { repo: args.repoPath, prNumber: args.prNumber, headSha: HEAD });
    },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.decisionReresolutions, 1);
  assert.equal(result.reason, fresh.decision.reason);
  assert.deepEqual(result.nextAction, fresh.decision);
  assert.deepEqual(readClosureNextAction(result), fresh);
  assert.equal(result.retryAfterMs, 30_000);
  assert.equal(dispatches, 1);
});

test('RECOVERYREARM-01: a recorded safety refusal is the same decision at selection and refresh and never queues a launch', async t => {
  const queue = createAmaHammerBackgroundQueue();
  const logs = [];
  let dispatches = 0;
  let selectedHammer;
  const args = closureArgs({
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    logger: { log: line => logs.push(String(line)), warn: line => logs.push(String(line)) },
    maybeDispatchAmaCloserImpl: async payload => {
      dispatches++;
      selectedHammer = payload.sharedNextAction;
      return { dispatched: false, reason: 'not-eligible', safetyRefusal: true, nextActionShared: payload.sharedNextAction };
    },
  });
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  await maybeDispatchAmaClosureFor(args);
  await queue.drain();
  assert.equal(dispatches, 1, 'the first pass selects a hammer dispatch');
  await maybeDispatchAmaClosureFor(args); // consumes the settled refusal
  const refusal = { key: 'f'.repeat(64), repairable: true, next: 'Repair the recorded region.', reasons: ['x'] };
  const stop = { headSha: HEAD, predicate: 'x', deterministic: true, refusal };
  const selected = observeClosureResult(selectedHammer, { hammerStop: stop });
  const refreshed = reviseClosureNextAction(selected, { pr: { ...selected.snapshot.observations.pr.value, mergeStateStatus: 'CLEAN' } });
  assert.ok(refreshed.snapshot.generation > selected.snapshot.generation);
  for (const field of ['row', 'actor', 'action', 'reason', 'decisionKey']) {
    assert.equal(refreshed.decision[field], selected.decision[field], field);
  }
  assert.equal(selected.decision.row, 'R05-structural');
  assert.notEqual(selected.decision.decisionKey, selectedHammer.decision.decisionKey,
    'a different actor never shares a decision key');
  const result = await maybeDispatchAmaClosureFor({ ...args, resolvedNextAction: selected });
  await queue.drain();
  assert.equal(dispatches, 1, 'no background launch is queued for a decision it can only refuse');
  assert.equal(logs.filter(line => line.includes('closure-decision-mismatch')).length, 0);
  assert.equal(result.reason, 'safety-refusal');
  assert.equal(result.nextAction.row, 'R05-structural');
  assert.equal(readClosureNextAction(result).decision.decisionKey, selected.decision.decisionKey);
  assert.deepEqual(repairableHammerStop(result, HEAD), refusal, 'automated recovery still owns the repair');
});

test('CLOSERDISPATCHDEAD-01: shutdown aborts running work synchronously and prevents queued starts', async t => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'hammer-shutdown-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
  let interrupted = false;
  queue.submit({ key: 'example/repo#8@head', pendingDispatch: { rootDir, repo: 'example/repo', prNumber: 8, headSha: 'head' },
    run: signal => new Promise(resolve => signal.addEventListener('abort', () => {
      interrupted = true;
      resolve({ dispatched: false });
    }, { once: true })) });
  queue.submit({ key: 'example/repo#9@head', run: () => assert.fail('queued work must not start on shutdown') });
  queue.shutdown();
  assert.equal(interrupted, true, 'abort persistence completes before shutdown returns');
  assert.equal(queue.submit({ key: 'example/repo#10@head', run: () => assert.fail('shutdown is closed') }).state, 'stopped');
  await queue.drain();
});

for (const action of ['wait-for-CI', 'remediate', 'hammer']) test(`OWNERDEADLINE-01: overdue ${action} reaches watchdog before retained-route returns`, async t => {
  const args = closureArgs();
  t.after(() => rmSync(args.rootDir, { recursive: true, force: true }));
  const selected = { head: HEAD, row: 'R05-structural', action, actor: 'closure-recovery', reason: 'safety-refusal',
    queue: { intent: 'reconcile' }, deadline: { at: '2026-10-11T15:00:00Z' } };
  let recoveries = 0;
  const result = await resolveMergeAgentCoexistenceForWatcher({ ...args,
    maybeDispatchAmaClosureForImpl: async () => ({ amaEnabled: true, skipMergeAgent: true,
      reason: 'safety-refusal', nextAction: selected, boundedWait: { exhausted: true } }),
    orphanOptions: { now: '2026-10-11T16:00:00Z' },
    recoverOrphanImpl: async options => {
      assert.equal(options.result.nextAction, selected);
      recoveries++;
      return { outcome: 'recovery-exhausted', amaClosureResult: options.result };
    },
  });
  assert.equal(result.outcome, 'recovery-exhausted');
  assert.equal(recoveries, 1);
});
