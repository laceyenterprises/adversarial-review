import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import { readAdmissionChecks } from '../src/watcher-admission-read-cache.mjs';
import { createReviewerDispatchDrain } from '../src/watcher-reviewer-dispatch.mjs';
import { createReviewerAdmissionQueue } from '../src/watcher-reviewer-admission.mjs';
import { createDetachedReviewerDispatchTracker } from '../src/watcher-reviewer-pool.mjs';
import { attachDurableReviewerRefill, createDurableReviewerCandidate } from '../src/watcher-reviewer-refill.mjs';
import { resolveGeminiCredentialConcurrencyForDispatchCandidates } from '../src/reviewer-runtime-support.mjs';

const quiet = { log() {}, warn() {}, error() {} };
function candidate(prNumber, run = async () => {}) {
  return { repoPath: 'example/review-fixture', prNumber, reviewerModel: 'gemini', run };
}
function options(candidates, extra = {}) {
  return {
    reviewerPoolConfig: { enabled: true, maxConcurrent: 3 },
    reviewerDispatchCandidates: candidates,
    readWatcherDrainState: () => ({ active: false }),
    detachedReviewerDispatchTracker: createDetachedReviewerDispatchTracker({ logger: quiet }),
    resolveGeminiCredentialConcurrencyForDispatchCandidates: async () => 1,
    prepareSpillover: async candidates => candidates,
    singleWaveSettleGraceMs: 0, logger: quiet,
    ...extra,
  };
}

test('two ready Gemini seats admit queued work while durable refill preflights are incomplete', async () => {
  let finishPreflight;
  const preflight = new Promise(resolve => { finishPreflight = resolve; });
  const preparing = [], starts = [], delays = [];
  const runtime = { describe: () => ({ capabilities: { agyReviewerIdentity: true } }) };
  const queue = [101, 102].map(prNumber => createDurableReviewerCandidate({
    repo: 'example/review-fixture', pr_number: prNumber, reviewer: 'gemini', revision_ref: 'fixture-head',
  }, {
    context: { domainReviewerRuntimeAdapter: runtime, hasPriorPostedReview: () => false },
    subjectAdapter: { async fetchState() { return { headSha: 'fixture-head', labels: [] }; } },
    async processSubject(_entry, context) {
      context.enqueueReviewerDispatchCandidate({
        reviewerModel: 'gemini', reviewerRuntimeAdapter: runtime,
        async prepareAdmission() { preparing.push(prNumber); await preflight; },
        async run() { await preflight; starts.push(prNumber); },
      });
    },
    enqueue(prepared) {
      queue.splice(queue.findIndex(entry => entry.prNumber === prNumber), 1, {
        ...prepared, repoPath: 'example/review-fixture', prNumber,
      });
    },
  }));
  const tracker = createDetachedReviewerDispatchTracker({ loadPersistedSpawnRecords: () => [], logger: quiet });
  const identities = {
    plan: () => ({ multi: true }),
    refreshReadiness: async () => 2,
    projection: () => ({ capacity: 2, active: 0, free: 2 }),
  };
  const drain = createReviewerDispatchDrain(options(queue, {
    detachedReviewerDispatchTracker: tracker,
    resolveGeminiCredentialConcurrencyForDispatchCandidates: candidates =>
      resolveGeminiCredentialConcurrencyForDispatchCandidates(candidates, {
        identityPool: identities, fetchCredentialConcurrency: async () => assert.fail('identity-backed route'), logger: quiet,
      }),
    capacityFreedRetryDelay: async ms => { delays.push(ms); },
  }));
  try {
    await drain('startup durable pending');
    assert.deepEqual(tracker.liveSpawnEntries(), []);
    queue.push(...[201, 202, 203, 204, 205].map(pr => ({
      ...candidate(pr, async () => { starts.push(pr); }), reviewerRuntimeAdapter: runtime,
    })));
    const result = await drain('capacity-freed');
    assert.ok(result.dispatched > 0, JSON.stringify({
      dispatched: result.dispatched, maxObservedConcurrency: result.maxObservedConcurrency,
      deferred: result.deferredReasonSummary, chargedGemini: tracker.activeCounts().get('gemini'),
    }));
    assert.deepEqual(preparing, [101, 102]);
    assert.deepEqual(starts.slice(0, 2), [201, 202]);
    assert.equal(tracker.activeCounts().get('gemini') || 0, 0);
    assert.deepEqual(delays, []);
  } finally {
    finishPreflight();
  }
  await new Promise(resolve => setImmediate(resolve));
});

for (const owner of ['registered', 'detached', 'persisted-unknown']) {
  test(`Gemini admission preserves capacity reserved by a ${owner} owner`, async () => {
    const record = { reviewerModel: 'gemini', spawnToken: 'fixture-owner', repo: 'example/review-fixture',
      pr: 101, spawnedAt: new Date().toISOString() };
    let gone = false, admitted = false;
    const activeReviewerSpawns = owner === 'registered' ? new Map([[record.spawnToken, record]]) : new Map();
    const tracker = createDetachedReviewerDispatchTracker({
      activeReviewerSpawns,
      loadPersistedSpawnRecords: () => owner === 'persisted-unknown' ? [record] : [],
      isPersistedSpawnLive: () => {
        if (gone) return false;
        throw new Error('process identity unavailable');
      },
      logger: quiet,
    });
    const queue = [];
    const drain = createReviewerDispatchDrain(options(queue, {
      detachedReviewerDispatchTracker: tracker,
    }));
    let settle;
    try {
      if (owner === 'detached') {
        // Start through the drain and leave the reviewer pending before registration.
        const pending = new Promise(resolve => { settle = resolve; });
        queue.push(candidate(101, () => pending));
        await drain('poll');
        assert.deepEqual(queue, [], 'the first drain starts the pre-registration owner');
      }
      queue.push(candidate(201, () => { admitted = true; }));
      const result = await drain('poll');
      assert.equal(admitted, false);
      const [{ reason, geminiCapacity }] = result.deferredReasons;
      assert.equal(reason, 'gemini-credential-concurrency-saturated');
      assert.deepEqual(geminiCapacity, { requiredSeats: 1, limit: 1, occupiedSeats: 1, waveSeats: 0,
        registeredSeats: Number(owner === 'registered'), detachedSeats: Number(owner === 'detached'),
        persistedSeats: Number(owner === 'persisted-unknown') });
      gone = true;
      activeReviewerSpawns.clear();
      settle?.();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((await drain('capacity-freed')).dispatched, 1);
      assert.equal(admitted, true);
    } finally {
      settle?.();
    }
  });
}

test('a live standalone Gemini spawn reserves a seat only without a confirmed adopted lease', () => {
  const record = {
    reviewerModel: 'gemini', spawnToken: 'fixture-owner', repo: 'example/review-fixture',
    pr: 101, spawnedAt: new Date().toISOString(),
  };
  for (const holdsLease of [true, false]) {
    const leaseProbes = [];
    const tracker = createDetachedReviewerDispatchTracker({
      loadPersistedSpawnRecords: () => [record],
      isPersistedSpawnLive: () => true,
      persistedSpawnHoldsAgyIdentityLease: spawn => {
        leaseProbes.push(spawn);
        return holdsLease;
      },
      logger: quiet,
    });
    let persistedSeats;
    const counts = tracker.activeCounts({ onGeminiCounts: capacity => { persistedSeats = capacity.persistedSeats; } });
    assert.deepEqual(leaseProbes, [record]);
    assert.equal(persistedSeats, holdsLease ? 0 : 1);
    assert.equal(counts.get('gemini') || 0, persistedSeats);
  }
});

test('a panel larger than the Gemini pool defers without retrying or blocking a fitting candidate', async () => {
  const delays = [];
  const panel = { ...candidate(101, () => assert.fail('oversized panel')), pipelineGeminiSeats: 3 };
  const queue = [panel];
  const drain = createReviewerDispatchDrain(options(queue, {
    resolveGeminiCredentialConcurrencyForDispatchCandidates: async () => 2,
    capacityFreedRetryDelay: async ms => { delays.push(ms); },
  }));
  const refused = await drain('capacity-freed');
  assert.equal(refused.deferredReasons[0].reason, 'gemini-panel-demand-exceeds-capacity');
  assert.equal(refused.deferredReasons[0].geminiCapacity.requiredSeats, 3);
  assert.deepEqual(delays, []);
  queue.push(candidate(102));
  assert.equal((await drain('capacity-freed')).dispatched, 1);
  assert.deepEqual(queue, [panel]);
});

test('subunit Gemini credential limits report zero capacity for panels', async () => {
  for (const limit of [-1, 0, 0.5]) {
    const panel = { ...candidate(101, () => assert.fail('zero-capacity panel started')),
      geminiCredentialConcurrency: limit, pipelineGeminiSeats: 2 };
    const drain = createReviewerDispatchDrain(options([panel]));
    const [{ reason, geminiCapacity }] = (await drain('poll')).deferredReasons;
    assert.equal(reason, 'gemini-credential-concurrency-zero', `configured limit ${limit}`);
    assert.equal(geminiCapacity.limit, 0);
  }
});

test('an oversized panel leaves a fitting candidate eligible for capacity-freed retries', async () => {
  const delays = [];
  let occupiedSeats = 2;
  const panel = { ...candidate(101, () => assert.fail('oversized panel')), pipelineGeminiSeats: 3 };
  const queue = [panel, candidate(102)];
  const drain = createReviewerDispatchDrain(options(queue, {
    detachedReviewerDispatchTracker: {
      activeCounts: () => new Map([['gemini', occupiedSeats]]), liveSpawnEntries: () => [], track() {},
    },
    resolveGeminiCredentialConcurrencyForDispatchCandidates: async () => 2,
    capacityFreedRetryDelay: async ms => {
      delays.push(ms);
      occupiedSeats = 1;
    },
  }));
  assert.equal((await drain('capacity-freed')).dispatched, 1);
  assert.deepEqual(delays, [2000]);
  assert.deepEqual(queue, [panel]);
});

test('a warmed durable candidate is admitted using its rediscovered panel demand', async () => {
  const wake = [];
  const admission = createReviewerAdmissionQueue({ schedule: callback => wake.push(callback), logger: quiet });
  const panel = { ...candidate(101, () => assert.fail('oversized panel')), reviewerModel: 'claude', pipelineGeminiSeats: 3 };
  const durable = createDurableReviewerCandidate({
    repo: panel.repoPath, pr_number: panel.prNumber, reviewer: 'gemini', revision_ref: 'fixture-head',
  }, {
    context: { hasPriorPostedReview: () => false },
    subjectAdapter: { async fetchState() { return { headSha: 'fixture-head', labels: [] }; } },
    async processSubject(_entry, context) { context.enqueueReviewerDispatchCandidate(panel); },
    enqueue: admission.enqueue,
  });
  admission.enqueue(durable);
  admission.setDrain(createReviewerDispatchDrain(options(admission.candidates, {
    resolveGeminiCredentialConcurrencyForDispatchCandidates: async () => 2,
  })));
  await admission.drain('startup durable pending');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(admission.candidates, [panel]);
  assert.equal(wake.length, 1, 'preflight completion signals one fresh admission wave');
  const result = await admission.drain('capacity-freed');
  const [{ reason, geminiCapacity }] = result.deferredReasons;
  assert.equal(reason, 'gemini-panel-demand-exceeds-capacity');
  assert.deepEqual([geminiCapacity.requiredSeats, geminiCapacity.limit], [3, 2]);
});

for (const scenario of ['disabled pool', 'empty queue']) {
  test(`preflight completion skips the drain-state read when there is a ${scenario}`, async () => {
    const preflight = Promise.withResolvers();
    const pool = { enabled: true, maxConcurrent: 1 };
    const queue = [{ ...candidate(101), prepareForDispatch: () => preflight.promise }];
    let reads = 0;
    const drain = createReviewerDispatchDrain(options(queue, {
      reviewerPoolConfig: pool,
      readWatcherDrainState: () => { reads++; return { active: false }; },
    }));
    await drain('poll');
    assert.equal(reads, 1);
    if (scenario === 'disabled pool') pool.enabled = false;
    preflight.resolve(scenario === 'empty queue' ? { refusal: 'durable-refill-ineligible' } : {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
  });
}

test('a refused durable preflight releases its slot before a synchronous admission wake', async () => {
  const reads = [];
  const queue = [101, 102].map(prNumber => createDurableReviewerCandidate({
    repo: candidate(prNumber).repoPath, pr_number: prNumber, reviewer: 'gemini', revision_ref: 'fixture-head',
  }, {
    context: { hasPriorPostedReview: () => false },
    subjectAdapter: { async fetchState() {
      reads.push(prNumber);
      return { terminal: true };
    } },
    async processSubject() { assert.fail('terminal subject'); },
    enqueue() { assert.fail('refused candidate'); },
  }));
  const drain = createReviewerDispatchDrain(options(queue, {
    reviewerPoolConfig: { enabled: true, maxConcurrent: 1 },
  }));
  let nextDrain;
  queue[0].onAdmissionReady = () => { nextDrain = drain('capacity-freed'); };
  await drain('poll');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(nextDrain, 'refusal wakes admission');
  await nextDrain;
  assert.deepEqual(reads, [101, 102]);
  assert.deepEqual(queue, []);
});

for (const [wake, onAdmissionReady] of [
  ['missing', undefined],
  ['throwing', () => { throw new Error('wake failed'); }],
  ['rejecting', async () => { throw new Error('wake failed'); }],
]) test(`a ${wake} admission wake frees a slot and preserves the promoted spill reservation`, async () => {
  const refunds = [], warnings = [], errors = [], queue = [];
  const inner = { ...candidate(101), refundDepthSpill: reason => refunds.push(reason) };
  const durable = createDurableReviewerCandidate({
    repo: inner.repoPath, pr_number: 101, reviewer: 'gemini', revision_ref: 'fixture-head',
  }, {
    context: { hasPriorPostedReview: () => false },
    subjectAdapter: { async fetchState() { return { headSha: 'fixture-head', labels: [] }; } },
    async processSubject(_entry, context) { context.enqueueReviewerDispatchCandidate(inner); },
    enqueue(prepared) { queue.splice(0, 1, prepared); },
  });
  durable.onAdmissionReady = onAdmissionReady;
  const prepared = [];
  queue.push(durable, {
    ...candidate(102),
    async prepareForDispatch() {
      prepared.push(102);
      return { refusal: 'durable-refill-ineligible' };
    },
  });
  const drain = createReviewerDispatchDrain(options(queue, {
    reviewerPoolConfig: { enabled: true, maxConcurrent: 1 },
    logger: { ...quiet, warn: line => warnings.push(line), error: line => errors.push(line) },
  }));
  await drain('poll');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(prepared, [102], 'the next placeholder warms without another drain');
  assert.deepEqual(queue, [inner]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(errors, onAdmissionReady ? ['[watcher] reviewer refill preflight handoff failed: wake failed'] : []);
  assert.deepEqual(refunds, []);
  durable.discardPreparation();
  assert.deepEqual(refunds, [], 'the placeholder no longer owns the reservation');
  assert.equal((await drain('capacity-freed')).dispatched, 1);
});

test('each chained preflight has fresh check reads while the originating drain is open', async () => {
  let reads = 0;
  const fetchChecks = async () => ++reads;
  const args = ['pr', 'view', '101', '--json', 'headRefOid,statusCheckRollup'];
  const readChecks = () => readAdmissionChecks(fetchChecks, 'gh', args, {}, fetchChecks);
  const checkResults = [];
  const queue = [101, 102].map(prNumber => ({
    ...candidate(prNumber),
    async prepareForDispatch() {
      checkResults.push([await readChecks(), await readChecks()]);
      throw new Error('retry on a later drain');
    },
  }));
  let finishProbe;
  const probe = new Promise(resolve => { finishProbe = resolve; });
  const drain = createReviewerDispatchDrain(options(queue, {
    reviewerPoolConfig: { enabled: true, maxConcurrent: 1 },
    async resolveGeminiCredentialConcurrencyForDispatchCandidates() {
      await readChecks();
      return probe;
    },
  }));

  const pendingDrain = drain('poll');
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(checkResults, [[2, 2], [3, 3]]);
  } finally {
    finishProbe(1);
    await pendingDrain;
  }
});

test('a rejected durable preflight retries outside the launch wave and preserves ready admissions', async () => {
  const wake = [], warnings = [], reads = [], refunds = [], starts = [];
  const logger = { ...quiet, warn: line => warnings.push(line) };
  const admission = createReviewerAdmissionQueue({ schedule: callback => wake.push(callback), logger });
  let revision = 'original-head';
  const durable = createDurableReviewerCandidate({
    repo: candidate(101).repoPath, pr_number: 101, reviewer: 'gemini', revision_ref: revision,
  }, {
    context: { hasPriorPostedReview: () => false },
    subjectAdapter: { async fetchState({ revisionRef }) {
      reads.push(revisionRef);
      return { headSha: 'rebased-head', labels: [] };
    } },
    rebindHead(row, head) {
      assert.equal(row.revision_ref, revision);
      revision = head;
      return true;
    },
    async processSubject(_entry, context) {
      context.enqueueReviewerDispatchCandidate({
        ...candidate(101, async () => { starts.push(101); }),
        async prepareAdmission() {
          if (reads.length === 1) throw new Error('transient preflight error');
        },
        refundDepthSpill: reason => refunds.push(reason),
      });
    },
    enqueue: admission.enqueue,
  });
  admission.enqueue(durable);
  admission.setDrain(createReviewerDispatchDrain(options(admission.candidates, { logger })));

  await admission.drain('poll');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(admission.candidates, [durable]);
  assert.equal(durable.current.revision_ref, 'rebased-head');
  assert.equal(durable.subject.headSha, durable.current.revision_ref);
  assert.deepEqual(warnings, ['[watcher] reviewer refill preflight failed for example/review-fixture#101: transient preflight error']);
  assert.deepEqual(refunds, ['candidate-refreshed']);
  assert.equal(wake.length, 0, 'a failure does not schedule its own retry');

  admission.enqueue(candidate(201, async () => { starts.push(201); }));
  assert.equal((await admission.drain('poll')).dispatched, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [201]);
  assert.deepEqual(reads, ['original-head', 'rebased-head']);
  assert.equal(wake.length, 1, 'successful retry schedules the next wave');
  assert.equal((await admission.drain('capacity-freed')).dispatched, 1);
  assert.deepEqual(starts, [201, 101]);
});

for (const outcome of ['rejected', 'superseded']) {
  test(`a ${outcome} preflight frees its slot for queued preparations without another drain`, async () => {
    const attempts = [], wakes = [], discards = [];
    let finishFirst;
    const first = new Promise(resolve => { finishFirst = resolve; });
    const head = {
      ...candidate(101),
      async prepareForDispatch() {
        attempts.push(101);
        await first;
        if (outcome === 'rejected') throw new Error('transient preflight error');
        return {};
      },
      discardPreparation() { discards.push(101); },
    };
    const queue = [head, {
      ...candidate(102),
      async prepareForDispatch() {
        attempts.push(102);
        throw new Error('transient preflight error');
      },
      discardPreparation() { discards.push(102); },
    }, {
      ...candidate(103),
      async prepareForDispatch() { attempts.push(103); return { refusal: 'durable-refill-ineligible' }; },
      settlePreflightRefusal() {},
      onAdmissionReady() { wakes.push(103); },
    }];
    const drain = createReviewerDispatchDrain(options(queue, {
      reviewerPoolConfig: { enabled: true, maxConcurrent: 1 },
    }));

    await drain('poll');
    assert.deepEqual(attempts, [101]);
    if (outcome === 'superseded') queue[0] = candidate(101);
    finishFirst();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(attempts, [101, 102, 103]);
    assert.deepEqual(discards, [101, 102]);
    assert.deepEqual(wakes, [103]);
    assert.deepEqual(queue.map(entry => entry.prNumber), [101, 102]);
  });
}

for (const outcome of ['refused', 'promoted']) {
  test(`a placeholder ${outcome} mid-drain does not log a pending decision or retain a wake`, async () => {
    const logs = [], retainedWakes = [];
    let finishProbe;
    const probe = new Promise(resolve => { finishProbe = resolve; });
    const inner = candidate(101);
    const queue = [];
    const durable = createDurableReviewerCandidate({
      repo: inner.repoPath, pr_number: inner.prNumber, reviewer: 'gemini', revision_ref: 'fixture-head',
      reviewed_at: '2020-01-01T00:00:00Z',
    }, {
      context: { hasPriorPostedReview: () => false },
      subjectAdapter: { async fetchState() {
        return { headSha: 'fixture-head', labels: [], terminal: outcome === 'refused' };
      } },
      async processSubject(_entry, context) { context.enqueueReviewerDispatchCandidate(inner); },
      enqueue(prepared) { queue.splice(0, 1, prepared); },
    });
    durable.depthPassKind = 'rereview';
    durable.retainWakeForCapacity = () => retainedWakes.push(101);
    queue.push(durable);
    const drain = createReviewerDispatchDrain(options(queue, {
      logger: { ...quiet, log: line => logs.push(line) },
      resolveGeminiCredentialConcurrencyForDispatchCandidates: () => probe,
    }));

    const pendingDrain = drain('poll');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(queue, outcome === 'refused' ? [] : [inner]);
    finishProbe(1);
    await pendingDrain;

    const decisions = logs.filter(line => line.includes('review-wait-decision') && line.includes('pr=101'));
    if (outcome === 'refused') {
      assert.equal(decisions.length, 1);
      assert.match(decisions[0], /^.*admission="poll" pass_kind=rereview wait_seconds=\d+(?:\.\d+)? decision=durable-refill-subject-changed reviewer=gemini reason=durable-refill-subject-changed claude_account=none$/);
    } else {
      assert.deepEqual(decisions, []);
    }
    assert.deepEqual(retainedWakes, []);
  });
}

test('a non-Gemini durable candidate can retry after its subject fetch rejects', async () => {
  const inner = { ...candidate(101, async () => ({ dispatched: true })), reviewerModel: 'codex' };
  let reads = 0;
  const durable = createDurableReviewerCandidate({
    repo: inner.repoPath, pr_number: inner.prNumber, reviewer: inner.reviewerModel, revision_ref: 'fixture-head',
  }, {
    context: { hasPriorPostedReview: () => false },
    subjectAdapter: { async fetchState() {
      if (++reads === 1) throw new Error('transient subject fetch error');
      return { headSha: 'fixture-head', labels: [] };
    } },
    async processSubject(_entry, context) { context.enqueueReviewerDispatchCandidate(inner); },
    enqueue() { assert.fail('candidate route is unchanged'); },
  });

  await assert.rejects(durable.run(), /transient subject fetch error/);
  assert.deepEqual(await durable.run(), { dispatched: true });
  assert.equal(reads, 2);
});

for (const [scenario, headSha, terminal] of [
  ['terminal', 'fixture-head', true],
  ['ineligible', 'fixture-head', false],
  ['ineligible after rebind', 'rebased-head', false],
]) {
  test(`a durable preflight refusal retires during Gemini saturation (${scenario})`, async t => {
    const db = new Database(':memory:');
    ensureReviewStateSchema(db);
    t.after(() => db.close());
    const repo = candidate(101).repoPath;
    db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewer, revision_ref, pr_state, review_status, reviewed_at)
      VALUES (?, 101, 'gemini', 'fixture-head', 'open', 'pending', ?)`).run(repo, new Date().toISOString());
    const logs = [], wake = [], reads = [];
    const logger = { ...quiet, log: line => logs.push(line) };
    const admission = createReviewerAdmissionQueue({ schedule: callback => wake.push(callback), logger });
    const tracker = createDetachedReviewerDispatchTracker({ logger });
    let release;
    tracker.track({ candidate: candidate(100), promise: new Promise(resolve => { release = resolve; }) });
    t.after(release);
    attachDurableReviewerRefill({
      db, admission,
      contexts: new Map([[`code-pr:${repo}`, {
        context: { hasPriorPostedReview: () => false },
        subjectAdapter: { async fetchState({ revisionRef }) {
          reads.push(revisionRef);
          return { headSha, labels: [], terminal };
        } },
      }]]),
      readScope: () => ({ primaryDomainId: 'code-pr', repos: [repo], domains: ['code-pr'] }),
      async processSubject() {},
    });
    const probes = [];
    admission.setDrain(createReviewerDispatchDrain(options(admission.candidates, {
      reviewerPoolConfig: { enabled: true, maxConcurrent: 1 },
      detachedReviewerDispatchTracker: tracker, logger,
      async resolveGeminiCredentialConcurrencyForDispatchCandidates(ready) {
        probes.push(ready.map(entry => entry.prNumber));
        return 1;
      },
    })));

    assert.equal((await admission.drain('startup durable pending')).refillFound, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(admission.candidates, []);
    const refusal = terminal ? 'durable-refill-subject-changed' : 'durable-refill-ineligible';
    assert.ok(logs.some(line => line.includes(`pr=101`) && line.includes(`decision=${refusal}`)));
    assert.equal(wake.length, 1);
    assert.equal(db.prepare('SELECT revision_ref FROM reviewed_prs WHERE repo = ? AND pr_number = 101').get(repo).revision_ref, headSha);
    assert.equal((await admission.drain('capacity-freed')).refillFound, 0, 'the unchanged refused row stays settled');
    assert.deepEqual(reads, ['fixture-head']);
    assert.deepEqual(probes, [[]], 'the refused placeholder never reaches capacity admission');
  });
}

for (const [label, result] of [
  ['undefined', undefined],
  ['null', null],
  ['empty object', {}],
  ['missing deferred candidates', { dispatched: 0, deferred: 1 }],
]) {
  test(`REVIEWSPILLSTALL-01: ${label} drain result preserves not-started accounting`, async () => {
    const refunded = [], retained = [], prepared = [];
    const waiting = candidate(201);
    waiting.refundDepthSpill = reason => refunded.push(reason);
    waiting.retainDepthSpill = reason => { retained.push(reason); return false; };
    waiting.prepareAdmission = () => prepared.push(waiting.prNumber);
    const queue = [waiting];
    const drain = createReviewerDispatchDrain(options(queue, { runQueue: async () => result }));

    assert.deepEqual(await drain('capacity-freed'), { ...result, admissions: [] });
    assert.deepEqual(queue, [waiting]);
    assert.deepEqual(prepared, [201]);
    assert.deepEqual(retained, ['not-started']);
    assert.deepEqual(refunded, ['not-started']);
  });
}

for (const age of [600, 901]) {
  test(`re-review telemetry derives its pass kind and bound without depthPassKind (${age}s)`, async () => {
    const logs = [];
    const c = { ...candidate(201), hasPriorPostedReview: true,
      current: { rereview_requested_at: new Date(Date.now() - age * 1000).toISOString() } };
    const drain = createReviewerDispatchDrain(options([c], {
      prepareSpillover: async candidates => candidates,
      runQueue: async candidates => ({ dispatched: 0, deferred: 1, deferredCandidates: candidates }),
      logger: { log: line => logs.push(line), warn() {} },
    }));
    await drain('poll');
    const waitLogs = logs.filter(line => line.includes('review-wait-decision'));
    if (age === 600) assert.deepEqual(waitLogs, []);
    else {
      assert.equal(waitLogs.length, 1);
      assert.match(waitLogs[0], /pass_kind=rereview/);
    }
  });
}

test('SEATIDLE-01: the shared drain obeys a live drain marker and the credential cap', async () => {
  let held = true, releaseFirst;
  const starts = [];
  const firstDone = new Promise(resolve => { releaseFirst = resolve; });
  const queue = [candidate(201, async () => { starts.push(201); await firstDone; }),
    candidate(202, async () => { starts.push(202); })];
  const drain = createReviewerDispatchDrain(options(queue, {
    readWatcherDrainState: () => ({ active: held }),
  }));
  await drain('capacity-freed');
  assert.deepEqual(starts, []);
  assert.equal(queue.length, 2);
  held = false;
  await drain('poll');
  assert.deepEqual(starts, [201]);
  assert.deepEqual(queue.map(candidate => candidate.prNumber), [202]);
  await drain('overlapping capacity notification');
  assert.deepEqual(starts, [201]);
  releaseFirst();
  await new Promise(resolve => setImmediate(resolve));
  await drain('capacity-freed');
  assert.deepEqual(starts, [201, 202]);
  assert.equal(queue.length, 0);
});

test('SEATIDLE-01: a failed drain restores only unstarted candidates and refunds their spill reservations', async () => {
  const started = candidate(201), deferred = candidate(202);
  const refunded = [], retained = [], tracked = [];
  for (const c of [started, deferred]) {
    c.refundDepthSpill = () => refunded.push(c.prNumber);
    c.retainWakeForCapacity = () => retained.push(c.prNumber);
  }
  const queue = [started, deferred];
  const drain = createReviewerDispatchDrain(options(queue, {
    detachedReviewerDispatchTracker: { activeCounts: () => new Map(), track: value => tracked.push(value.candidate.prNumber) },
    runQueue: async (candidates, { onCandidateStarted }) => {
      onCandidateStarted({ candidate: candidates[0], promise: Promise.resolve() });
      throw new Error('synthetic admission failure');
    },
  }));
  await assert.rejects(drain('poll'), /synthetic admission failure/);
  assert.deepEqual(queue, [deferred]);
  assert.deepEqual(tracked, [201]);
  assert.deepEqual(refunded, [202]);
  assert.deepEqual(retained, [202]);
});

for (const fails of [false, true]) {
  test(`SEATIDLE-01: discovery refresh during an active drain preserves unique FIFO candidates (${fails ? 'failure' : 'deferral'})`, async () => {
    const admission = createReviewerAdmissionQueue();
    const started = candidate(201), waiting = candidate(202), last = candidate(203);
    for (const c of [started, waiting, last]) admission.enqueue(c);
    let enterDrain, releaseDrain;
    const entered = new Promise(resolve => { enterDrain = resolve; });
    const gate = new Promise(resolve => { releaseDrain = resolve; });
    admission.setDrain(createReviewerDispatchDrain(options(admission.candidates, {
      runQueue: async (candidates, { onCandidateStarted }) => {
        onCandidateStarted({ candidate: candidates[0], promise: Promise.resolve() });
        enterDrain();
        await gate;
        if (fails) throw new Error('synthetic admission failure');
        return { dispatched: 1, deferred: 2, deferredCandidates: candidates.slice(1) };
      },
    })));
    const draining = admission.drain('poll');
    await entered;
    const refreshed = { ...candidate(202), subject: { headSha: 'newer-head' } };
    const discovered = candidate(204);
    admission.enqueue(refreshed);
    admission.enqueue(discovered);
    releaseDrain();
    if (fails) await assert.rejects(draining, /synthetic admission failure/);
    else await draining;
    assert.deepEqual(admission.candidates, [refreshed, last, discovered]);
    assert.equal(new Set(admission.candidates.map(c => `${c.repoPath}#${c.prNumber}`)).size, 3);
  });
}

test('SEATIDLE-01: the real launch wave retains a refreshed waiting head exactly once', async () => {
  const admission = createReviewerAdmissionQueue();
  const starts = [];
  let enterFirst, releaseFirst;
  const entered = new Promise(resolve => { enterFirst = resolve; });
  const completion = new Promise(resolve => { releaseFirst = resolve; });
  admission.enqueue(candidate(201, async () => { enterFirst(); await completion; }));
  admission.enqueue(candidate(202, async () => { starts.push('old-head'); }));
  admission.setDrain(createReviewerDispatchDrain(options(admission.candidates)));
  const draining = admission.drain('poll');
  await entered;
  const refreshed = candidate(202, async () => { starts.push('new-head'); });
  admission.enqueue(refreshed);
  await draining;
  assert.deepEqual(admission.candidates, [refreshed]);
  releaseFirst();
  await new Promise(resolve => setImmediate(resolve));
  await admission.drain('capacity-freed');
  assert.deepEqual(starts, ['new-head']);
  assert.deepEqual(admission.candidates, []);
});

for (const liveDuringRetry of [false, true]) {
  test(`SEATIDLE-02: stale credential accounting retries without a poll${liveDuringRetry ? ' and rechecks a newly live reviewer' : ''}`, async () => {
    const starts = [], logs = [], delays = [];
    let staleCount = 1, live = false;
    const queue = [candidate(301, async () => { starts.push(301); }),
      candidate(302, async () => { starts.push(302); })];
    const tracker = createDetachedReviewerDispatchTracker({ logger: quiet });
    const activeCounts = tracker.activeCounts;
    tracker.activeCounts = () => {
      const counts = activeCounts();
      if (staleCount) counts.set('gemini', staleCount);
      return counts;
    };
    tracker.liveSpawnEntries = () => live ? [{ reviewerModel: 'gemini' }] : [];
    const drain = createReviewerDispatchDrain(options(queue, {
      detachedReviewerDispatchTracker: tracker,
      logger: { ...quiet, log: line => logs.push(line) },
      capacityFreedRetryDelay: async ms => {
        delays.push(ms);
        staleCount = 0;
        if (liveDuringRetry) { live = true; staleCount = 1; }
      },
    }));
    const result = await drain('capacity-freed');
    assert.deepEqual(delays, [2000], 'one bounded retry follows the stale saturation');
    assert.equal(logs.filter(line => /capacity-freed drain retried: attempt=1/.test(line)).length, 1);
    if (liveDuringRetry) {
      assert.equal(result.dispatched, 0);
      assert.deepEqual(starts, [], 'a genuine live reviewer retains the only credential seat');
      assert.equal(queue.length, 2);
    } else {
      assert.equal(result.dispatched, 1);
      assert.deepEqual(starts, [301]);
      assert.deepEqual(queue.map(c => c.prNumber), [302]);
    }
  });
}

test('SEATIDLE-02: persistent stale saturation has three retries then returns to the poll', async () => {
  const delays = [], logs = [];
  const queue = [candidate(301)];
  const drain = createReviewerDispatchDrain(options(queue, {
    detachedReviewerDispatchTracker: {
      activeCounts: () => new Map([['gemini', 1]]), liveSpawnEntries: () => [], track() {},
    },
    logger: { ...quiet, log: line => logs.push(line) },
    capacityFreedRetryDelay: async ms => { delays.push(ms); },
  }));
  const result = await drain('capacity-freed');
  assert.equal(result.dispatched, 0);
  assert.deepEqual(delays, [2000, 2000, 2000]);
  assert.equal(queue.length, 1);
  assert.deepEqual(logs.filter(line => /capacity-freed drain retried/.test(line)),
    [1, 2, 3].map(attempt => `[watcher] capacity-freed drain retried: attempt=${attempt}`));
});

for (const scenario of ['live', 'pipeline', 'unknown', 'poll', 'zero', 'other-reason', 'draining']) {
  test(`SEATIDLE-02: no credential retry for ${scenario}`, async () => {
    const delays = [], starts = [];
    const queue = [candidate(301, async () => { starts.push(301); })];
    const drain = createReviewerDispatchDrain(options(queue, {
      readWatcherDrainState: () => ({ active: scenario === 'draining' }),
      detachedReviewerDispatchTracker: {
        activeCounts: () => new Map([['gemini', 1], ['__total__', scenario === 'other-reason' ? 3 : 0]]),
        liveSpawnEntries: scenario === 'unknown' ? undefined : () => scenario === 'live'
          ? [{ reviewerModel: 'gemini' }]
          : scenario === 'pipeline' ? [{ reviewerModel: 'claude', pipelineGeminiSeats: 1 }] : [],
        track() {},
      },
      resolveGeminiCredentialConcurrencyForDispatchCandidates: async () => scenario === 'zero' ? 0 : 1,
      capacityFreedRetryDelay: async ms => { delays.push(ms); },
    }));
    await drain(scenario === 'poll' ? 'poll' : 'capacity-freed');
    assert.deepEqual(delays, []);
    assert.deepEqual(starts, []);
    assert.equal(queue.length, 1);
  });
}

test('SEATIDLE-03: next preflight completes while busy and admission consumes it without repeating the work', async () => {
  let releaseFirst, prepared = false, probes = 0, active = 0, maxActive = 0;
  const firstDone = new Promise(resolve => { releaseFirst = resolve; });
  const starts = [];
  const first = candidate(201, async () => { active++; maxActive = Math.max(maxActive, active);
    starts.push(201); await firstDone; active--; });
  const next = candidate(202, async () => {
    assert.equal(prepared, true, 'admission must consume a completed preflight');
    active++; maxActive = Math.max(maxActive, active); starts.push(202); active--;
    assert.equal(probes, 1, 'spawn must not repeat the preflight probes');
  });
  let preparation;
  next.prepareAdmission = () => preparation ??= Promise.resolve().then(() => { probes++; prepared = true; });
  const queue = [first, next];
  const drain = createReviewerDispatchDrain(options(queue, {
    reviewerPoolConfig: { enabled: true, maxConcurrent: 1 },
  }));
  await drain('poll');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prepared, true, 'next preflight runs before the busy seat frees');
  assert.deepEqual(starts, [201]);
  releaseFirst(); await new Promise(resolve => setImmediate(resolve));
  await drain('capacity-freed');
  assert.deepEqual(starts, [201, 202]);
  assert.equal(probes, 1);
  assert.equal(maxActive, 1);
});

test('SEATIDLE-03: an inline hammer defers its PR without blocking another PR seat', async () => {
  const starts = [];
  const blocked = candidate(201, async () => starts.push(201));
  blocked.admissionBlocked = () => true;
  blocked.prepareAdmission = () => { throw new Error('blocked PR must not stall the admission mutex'); };
  const next = candidate(202, async () => starts.push(202));
  const queue = [blocked, next];
  await createReviewerDispatchDrain(options(queue))('capacity-freed');
  assert.deepEqual(starts, [202]);
  assert.deepEqual(queue, [blocked]);
});

for (const throws of [false, true]) {
  test(`started admission ${throws ? 'error' : 'refusal'} refunds before the next candidate`, async () => {
    let reserved = true, refunded = 0;
    const first = candidate(401, async () => {
      if (throws) throw new Error('pre-spawn failure');
      return { dispatched: false, reason: 'credential-hold' };
    });
    first.refundDepthSpill = () => { if (reserved) { reserved = false; refunded++; } };
    const next = candidate(402, async () => {
      assert.equal(reserved, false, 'the next admission must be able to reuse the slot');
      return { dispatched: true };
    });
    const queue = [first, next];
    const drain = createReviewerDispatchDrain(options(queue, {
      runQueue: async (candidates, { onCandidateStarted }) => {
        for (const c of candidates) {
          const promise = c.run();
          onCandidateStarted({ candidate: c, promise });
          await promise.catch(() => {});
        }
        return { dispatched: 1, deferred: 0 };
      },
    }));
    await drain('poll');
    assert.equal(refunded, 1);
    assert.deepEqual(queue, []);
  });
}
