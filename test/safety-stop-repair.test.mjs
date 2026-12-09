import './helpers/load-aware-timeout-fixture.mjs';
import { mockCloserLoad } from './helpers/closer-load-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverAmaAutomation } from '../src/ama/automated-recovery.mjs';
import { dispatchSafetyStopRepair } from '../src/ama/safety-stop-repair.mjs';
import { recordHammerRetryDispatch, readHammerRetryCapLedger, reserveHammerRepairDispatch } from '../src/ama/hammer-retry-cap.mjs';
import { createHash } from 'node:crypto';
import { bindClosureNextAction, observeClosureResult, reviseClosureNextAction } from '../src/ama/closure-next-action.mjs';
import { closureOwnerShadowEvidence } from '../src/pr-next-action-consumer.mjs';
import { matrixPair, HEAD, OLD, quiet } from './helpers/next-action-matrix.mjs';
import { resolveMergeAgentCoexistenceForWatcher } from '../src/ama-closure-orchestration.mjs';

function setup(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'safety-stop-repair-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const refusal = { key: 'f'.repeat(64), reasons: ['protective-predecessor-malformed-trailer'], repairable: true,
    next: 'Correct the protective predecessor declaration.',
    missingEvidence: { summary: 'Protective predecessor declaration has an invalid PR reference',
      path: 'docs/CATALOG.md', regions: [{ start: 10, end: 12 }] } };
  const stop = { headSha: HEAD, predicate: 'protective-predecessor-malformed-trailer', deterministic: true, refusal };
  const shared = observeClosureResult(matrixPair(), { hammerStop: stop });
  const result = bindClosureNextAction({ nextAction: shared.decision, hammerStop: stop }, shared);
  let now = Date.parse('2026-01-01T00:00:00Z');
  const commands = [], pages = [];
  const options = { rootDir, repo: 'subject-07', prNumber: 7, headSha: HEAD, result, logger: quiet,
    now: () => now, pageImpl: async (...args) => pages.push(args),
    readRepairStatusImpl: async () => ({ ok: true, row: { status: 'running' } }),
    repairOptions: { cfg: { enabled: true, autonomousMergeExecutionEnabled: true, hammerLifetimeDispatchCeiling: 6 },
      env: { HQ_ROOT: rootDir }, fleetStopImpl: () => null, workerClassImpl: () => 'codex',
      probeOwnershipImpl: async () => ({ owned: false, uncertain: false }),
      execFileImpl: async (command, args, options) => {
        commands.push({ command, args, options });
        if (command === 'gh') return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: HEAD,
          headRefName: 'fixture/repair', isDraft: false, labels: [] }) };
        return { stdout: JSON.stringify({ launchRequestId: 'repair-07', status: 'queued' }) };
      } },
  };
  return { options, refusal, commands, pages, advance: () => { now += 31 * 60_000; } };
}

for (const multiplier of [1, 6]) {
  test(`repair read and dispatch budgets scale ${multiplier}x with synthetic load`, async t => {
    const f = setup(t);
    mockCloserLoad(t, multiplier);
    // Keep elapsed-time clipping deterministic for the total read budget.
    t.mock.method(performance, 'now', () => 0);
    const result = await dispatchSafetyStopRepair({
      ...f.options, ...f.options.repairOptions, refusal: f.refusal,
      dispatchKey: 'synthetic-repair', jobKey: HEAD,
    });
    assert.equal(result.dispatched, true);
    assert.deepEqual(f.commands.map(call => call.options.timeout), [15000 * multiplier, 60000 * multiplier]);
  });
}

test('R05 recorded repair dispatches one scoped PR update, then pages exhaustion once', async t => {
  const f = setup(t);
  const first = await recoverAmaAutomation(f.options);
  assert.equal(first.recovery.action, 'scoped-repair');
  const launch = f.commands.find(call => call.command === 'hq');
  assert.ok(launch);
  const arg = flag => launch.args[launch.args.indexOf(flag) + 1];
  assert.equal(arg('--task-kind'), 'coding');
  assert.equal(arg('--completion-shape'), 'branch-push');
  assert.equal(arg('--required-outcome'), 'push');
  assert.equal(arg('--pr'), '7');
  assert.equal(arg('--fleet-retry-policy'), 'origin-owned');
  const brief = readFileSync(arg('--prompt'), 'utf8');
  assert.ok(brief.includes(f.refusal.missingEvidence.summary));
  assert.ok(brief.includes(JSON.stringify(f.refusal.missingEvidence, null, 2)));
  assert.ok(brief.includes(f.refusal.next));
  assert.match(brief, /Do not merge/);
  assert.match(brief, /Hold reasons: protective-predecessor-malformed-trailer/);
  assert.match(brief, /Do not add closer trailers/);
  assert.match(brief, /Fast-forward only/);
  const ledger = readHammerRetryCapLedger(f.options.rootDir, f.options);
  assert.equal(ledger.attemptCount, 1);
  assert.equal(ledger.lifetimeAttemptCount, 1);
  // Re-observation and restart both read the durable receipt.
  await recoverAmaAutomation({ ...f.options });
  assert.equal(f.pages.length, 0);
  f.advance();
  assert.equal((await recoverAmaAutomation(f.options)).outcome, 'recovery-exhausted');
  await recoverAmaAutomation(f.options);
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
  assert.equal(f.pages.length, 1);
  assert.ok(f.pages[0][0].includes(f.refusal.key));
});

// Node's child_process rejects `signal: null` (only undefined or an AbortSignal pass).
function strictSignalExecFile(inner) {
  return async (command, args, options = {}) => {
    if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) {
      throw new TypeError(`The "options.signal" property must be an instance of AbortSignal. Received ${options.signal}`);
    }
    return inner(command, args, options);
  };
}

test('R05 repair dispatch with no caller signal never hands a non-AbortSignal to a child process', async t => {
  const f = setup(t);
  f.options.repairOptions.execFileImpl = strictSignalExecFile(f.options.repairOptions.execFileImpl);
  const result = await recoverAmaAutomation(f.options);
  assert.equal(result.recovery.action, 'scoped-repair');
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
  for (const call of f.commands) assert.equal(call.options.signal, undefined);
});

test('R05 repair dispatch still aborts on an aborted caller signal', async t => {
  const f = setup(t);
  f.options.repairOptions.execFileImpl = strictSignalExecFile(async (_c, _a, options) => {
    options.signal.throwIfAborted();
    return { stdout: '{}' };
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(recoverAmaAutomation({ ...f.options, signal: controller.signal }),
    error => error?.name === 'AbortError');
});

test('watcher routes repairable holds before the ownerless watchdog, including scoped recovery requests', async t => {
  for (const scoped of [false, true]) {
    const f = setup(t);
    const resolved = await resolveMergeAgentCoexistenceForWatcher({
      rootDir: f.options.rootDir, repoPath: f.options.repo, prNumber: 7, currentRevisionRef: HEAD,
      candidate: { headSha: HEAD, prState: 'open', isDraft: false },
      labelNames: scoped ? ['merge-agent-requested'] : [], reviewStateRow: {}, dispatchJob: {},
      logger: quiet,
      maybeDispatchAmaClosureForImpl: async () => Object.assign(f.options.result, { amaEnabled: true }),
      recoverAmaAutomationImpl: options => recoverAmaAutomation({ ...f.options, ...options }),
      recoverOrphanImpl: () => assert.fail('repair owner must run before generic orphan recovery'),
    });
    assert.equal(resolved.recovery.action, 'scoped-repair');
    assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
  }
});

test('safety result projection retains the gate repair evidence', t => {
  const f = setup(t);
  const shared = observeClosureResult(matrixPair(), { safetyRefusal: true, hammerStop: f.options.result.hammerStop });
  assert.deepEqual(shared.snapshot.observations.controls.value.safetyRefusal.refusal, f.refusal);
});

for (const repairable of [false, undefined]) {
  test(`non-repairable safety refusal never dispatches: ${repairable}`, async t => {
    const f = setup(t);
    f.refusal.repairable = repairable;
    assert.equal((await recoverAmaAutomation(f.options)).outcome, 'recovery-exhausted');
    assert.equal(f.commands.length, 0);
    assert.equal(f.pages.length, 1);
  });
}

test('a repaired descendant which still fails the gate is surfaced without another launch', async t => {
  const f = setup(t);
  await recoverAmaAutomation(f.options);
  const repairedHead = 'd'.repeat(40);
  // Ordinary head/review churn must retain the repair lineage reservation.
  recordHammerRetryDispatch(f.options.rootDir, f.options, {
    headSha: repairedHead, jobKey: 'synthetic-new-review',
  });
  assert.equal(Object.keys(readHammerRetryCapLedger(f.options.rootDir, f.options).stopRepairReservations).length, 1);
  const transport = f.options.repairOptions.execFileImpl;
  f.options.repairOptions.execFileImpl = async (command, args) => {
    if (command === 'gh' && args[0] === 'api') return { stdout: JSON.stringify({ status: 'ahead' }) };
    if (command === 'gh') return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: repairedHead,
      headRefName: 'fixture/repair', isDraft: false, labels: [] }) };
    return transport(command, args);
  };
  const stop = { ...f.options.result.hammerStop, headSha: repairedHead,
    refusal: { ...f.refusal, key: 'e'.repeat(64) } };
  const shared = observeClosureResult(matrixPair({ pr: { state: 'OPEN', headSha: repairedHead } }), { hammerStop: stop });
  // The snapshot subject must move with the candidate, not only its observation.
  const result = { hammerStop: stop, nextAction: { ...shared.decision, head: repairedHead } };
  const failed = await recoverAmaAutomation({ ...f.options, headSha: repairedHead, result });
  assert.equal(failed.outcome, 'recovery-exhausted');
  assert.equal(failed.recovery.repairs[stop.refusal.key].reason, 'repair-descendant-still-refused');
  assert.deepEqual(failed.recovery.repairs[stop.refusal.key].previousRepair.refusal, f.refusal);
  assert.deepEqual(failed.recovery.event.refusal, stop.refusal);
  assert.deepEqual(failed.recovery.event.repair.previousRepair.refusal, f.refusal);
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
});

test('both snapshot projections carry exact refusal evidence to the R05 executor', async t => {
  const f = setup(t);
  const projected = closureOwnerShadowEvidence({ hammerStop: f.options.result.hammerStop,
    reviewState: {}, currentHead: HEAD }, { subjectKey: 'subject-07#7', candidate: { headSha: HEAD } });
  assert.deepEqual(projected.observations.controls.safetyRefusal.refusal, f.refusal);
  delete f.options.result.hammerStop;
  assert.equal((await recoverAmaAutomation(f.options)).recovery.action, 'scoped-repair');
});

test('a bare safety flag preserves only current-head repair evidence', t => {
  const f = setup(t);
  const observed = observeClosureResult(matrixPair(), { hammerStop: f.options.result.hammerStop });
  const bare = { safetyRefusal: true, reason: 'new-safety-refusal' };
  assert.equal(observeClosureResult(observed, bare), observed);

  const moved = reviseClosureNextAction(observed, { pr: { ...observed.snapshot.observations.pr.value, headSha: OLD } });
  assert.equal(moved.snapshot.observations.controls.value.safetyRefusal.headSha, HEAD);
  const refreshed = observeClosureResult(moved, bare);
  assert.deepEqual(refreshed.snapshot.observations.controls.value.safetyRefusal,
    { deterministic: true, reason: bare.reason, headSha: OLD });
});

for (const cause of ['dispatch-refused', 'missing-next', 'budget', 'lifetime']) {
  test(`unavailable repair pages its refusal key without a second submission: ${cause}`, async t => {
    const f = setup(t);
    if (cause === 'missing-next') delete f.refusal.next;
    if (cause === 'dispatch-refused') f.options.dispatchRepairImpl = async () => ({ dispatched: false, reason: 'unavailable' });
    if (cause === 'budget' || cause === 'lifetime') {
      for (let i = 0; i < (cause === 'budget' ? 2 : 6); i++) recordHammerRetryDispatch(f.options.rootDir,
        f.options, { headSha: HEAD, jobKey: cause === 'lifetime' ? `review-${i}` : HEAD });
    }
    assert.equal((await recoverAmaAutomation(f.options)).outcome, 'recovery-exhausted');
    await recoverAmaAutomation(f.options);
    assert.equal(f.pages.length, 1);
    assert.ok(f.pages[0][0].includes(f.refusal.key));
    assert.equal(f.commands.filter(call => call.command === 'hq').length, 0);
  });
}

test('terminal repair, unknown receipt and page delivery failure retain the reservation', async t => {
  const f = setup(t);
  await recoverAmaAutomation(f.options);
  let pages = 0;
  f.options.pageImpl = async () => { if (++pages === 1) throw new Error('synthetic page outage'); };
  f.options.readRepairStatusImpl = async () => ({ ok: true, row: { status: 'failed' } });
  await recoverAmaAutomation(f.options);
  f.options.readRepairStatusImpl = async () => ({ ok: false });
  await recoverAmaAutomation(f.options);
  await recoverAmaAutomation(f.options);
  assert.equal(pages, 2);
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
});

for (const cause of ['hold', 'disabled', 'fleet', 'owned', 'uncertain', 'unknown-owner']) {
  test(`preflight deferral preserves budgets and resumes after release: ${cause}`, async t => {
    const f = setup(t);
    const original = { ...f.options.repairOptions };
    if (cause === 'disabled') f.options.repairOptions.cfg = { enabled: true, autonomousMergeExecutionEnabled: false };
    if (cause === 'fleet') f.options.repairOptions.fleetStopImpl = () => 'fleet-stop-active';
    if (cause === 'hold') f.options.repairOptions.execFileImpl = async () => ({ stdout: JSON.stringify({
      state: 'OPEN', headRefOid: HEAD, headRefName: 'fixture/repair', isDraft: false,
      labels: [{ name: 'no-merge-hold' }],
    }) });
    if (cause === 'owned' || cause === 'uncertain' || cause === 'unknown-owner') {
      f.options.repairOptions.probeOwnershipImpl = async () => cause === 'unknown-owner' ? null : { [cause]: true };
    }
    for (let tick = 0; tick < 3; tick++) {
      const deferred = await recoverAmaAutomation({ ...f.options });
      assert.equal(deferred.recovery.action, 'repair-deferred');
      assert.equal(deferred.recovery.attempts, 0);
      assert.equal(deferred.recovery.repairs[f.refusal.key], undefined);
      assert.equal(readHammerRetryCapLedger(f.options.rootDir, f.options), null);
      f.advance();
    }
    assert.equal(f.pages.length, 0);
    f.options.repairOptions = original;
    const resumed = await recoverAmaAutomation({ ...f.options });
    assert.equal(resumed.recovery.action, 'scoped-repair');
    assert.equal(resumed.recovery.attempts, 1);
    assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
    assert.equal(readHammerRetryCapLedger(f.options.rootDir, f.options).lifetimeAttemptCount, 1);
  });
}

for (const error of [
  Object.assign(new Error('synthetic timeout'), { code: 'ETIMEDOUT' }),
  Object.assign(new Error('synthetic subprocess exit'), { stderr: 'net/http: TLS handshake timeout' }),
  Object.assign(new Error('synthetic timeout'), { killed: true, signal: 'SIGTERM' }),
  Object.assign(new Error('synthetic HTTP failure'), { stderr: 'HTTP 503 Service Unavailable' }),
]) {
  test(`transient GitHub preflight failure retries on the next poll without charging: ${error.stderr || error.code || error.signal}`, async t => {
    const f = setup(t);
    const transport = f.options.repairOptions.execFileImpl;
    let reads = 0;
    f.options.repairOptions.execFileImpl = async (...args) => {
      if (args[0] === 'gh' && ++reads === 1) throw error;
      return transport(...args);
    };
    const deferred = await recoverAmaAutomation(f.options);
    assert.equal(deferred.recovery.action, 'repair-deferred');
    assert.equal(deferred.recovery.attempts, 0);
    assert.equal(deferred.recovery.repairs[f.refusal.key], undefined);
    assert.equal(readHammerRetryCapLedger(f.options.rootDir, f.options), null);
    assert.equal(f.pages.length, 0);
    assert.equal((await recoverAmaAutomation({ ...f.options })).recovery.action, 'scoped-repair');
    assert.equal(reads, 2);
    assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
  });
}

// RECOVERYREARM-01: no launch request was ever recorded, so the one-shot is not
// spent. The `attempts` cap, not the reservation, bounds these retries.
test('failures before any launch request release the reservation and stay bounded by attempts', async t => {
  for (const command of ['gh', 'hq']) {
    const f = setup(t);
    const transport = f.options.repairOptions.execFileImpl;
    let failures = 0;
    f.options.maxAttempts = 2;
    f.options.repairOptions.execFileImpl = async (...args) => {
      if (args[0] === command) {
        failures++;
        throw Object.assign(new Error(command === 'gh' ? 'HTTP 403 Forbidden' : 'TLS handshake timeout'),
          { code: command === 'gh' ? 1 : 'ETIMEDOUT' });
      }
      return transport(...args);
    };
    const first = await recoverAmaAutomation(f.options);
    assert.equal(first.outcome, 'ama-pending');
    assert.equal(first.recovery.action, 'repair-retry');
    assert.equal(first.recovery.event, undefined);
    assert.equal(f.pages.length, 0);
    assert.equal(first.recovery.repairs[f.refusal.key], undefined, 'a throw leaves no reservation');
    const second = await recoverAmaAutomation({ ...f.options });
    assert.equal(second.outcome, 'recovery-exhausted');
    assert.equal(second.recovery.attempts, 2);
    assert.equal(second.recovery.event.detail, 'repair-dispatch-failed');
    assert.equal(second.recovery.event.attempts, 2);
    assert.equal(failures, 2);
    const capped = await recoverAmaAutomation({ ...f.options });
    assert.equal(capped.outcome, 'recovery-exhausted');
    assert.equal(capped.recovery.attempts, 2);
    assert.deepEqual(capped.recovery.event, second.recovery.event);
    assert.equal(failures, 2, 'two throws stop at maxAttempts');
    assert.equal(f.pages.length, 1);
    assert.deepEqual(f.pages[0][1].payload, second.recovery.event);
  }
});

test('a throw before launch re-arms exactly one scoped repair on the next pass', async t => {
  const f = setup(t);
  const transport = f.options.repairOptions.execFileImpl;
  const logged = [];
  f.options.logger = { ...quiet, error: value => logged.push(JSON.parse(value)) };
  f.options.maxAttempts = 2;
  let hqCalls = 0;
  f.options.repairOptions.execFileImpl = async (...args) => {
    if (args[0] === 'hq' && ++hqCalls === 1) throw new TypeError('The "options.signal" property must be an instance of AbortSignal. Received null');
    return transport(...args);
  };
  const first = await recoverAmaAutomation(f.options);
  assert.equal(first.recovery.action, 'repair-retry');
  assert.equal(first.recovery.event, undefined);
  assert.equal(f.pages.length, 0);
  assert.equal(logged.length, 0);
  const ordinary = { ...f.options.result, nextAction: { ...f.options.result.nextAction, reason: 'ordinary-wait' } };
  const stalled = await recoverAmaAutomation({ ...f.options, result: ordinary });
  assert.equal(stalled.outcome, 'ama-pending');
  assert.equal(stalled.recovery.action, 'observe');
  const retried = await recoverAmaAutomation({ ...f.options });
  assert.equal(retried.recovery.action, 'scoped-repair');
  assert.equal(retried.recovery.repairs[f.refusal.key].launchRequestId, 'repair-07');
  assert.equal(retried.recovery.event, undefined);
  assert.equal(f.pages.length, 0);
  assert.equal(readHammerRetryCapLedger(f.options.rootDir, f.options).lifetimeAttemptCount, 1, 'the one charge is reused');
  // The reservation that launched keeps the one-shot.
  f.options.readRepairStatusImpl = async () => ({ ok: true, row: { status: 'failed' } });
  const exhausted = await recoverAmaAutomation({ ...f.options });
  assert.equal(exhausted.recovery.event.detail, 'repair-attempt-exhausted');
  assert.equal(exhausted.recovery.event.repair.launchRequestId, 'repair-07');
  await recoverAmaAutomation({ ...f.options });
  assert.equal(hqCalls, 2);
  assert.deepEqual(logged, [exhausted.recovery.event]);
  assert.equal(f.pages.length, 1);
  assert.deepEqual(f.pages[0][1].payload, exhausted.recovery.event);
});

for (const saved of ['unlaunched', 'released', 'launched']) {
  test(`legacy premature exhaustion is cleared for the ${saved} repair case`, async t => {
    const f = setup(t);
    f.options.maxAttempts = 2;
    const key = createHash('sha256').update(`subject-07#7@${HEAD}`).digest('hex');
    const dispatchKey = `safety-repair-${key}-${f.refusal.key}`;
    reserveHammerRepairDispatch(f.options.rootDir, f.options, { jobKey: HEAD, headSha: HEAD, dispatchKey, refusal: f.refusal });
    const dir = join(f.options.rootDir, 'data', 'follow-up-jobs', 'ama-automated-recovery');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${key}.json`);
    const reason = `safety-refusal:${f.refusal.key}`;
    const repair = saved === 'unlaunched' ? { reason: 'synthetic submission error' }
      : { dispatched: true, launchRequestId: 'repair-07' };
    writeFileSync(path, JSON.stringify({ repo: 'subject-07', pr: 7, head: HEAD, attempts: saved === 'launched' ? 2 : 1,
      rereviewRequested: false, paged: true, pagedReasons: ['other-exhaustion', reason],
      event: { reason, detail: 'repair-dispatch-failed', attempts: 1 },
      repairs: saved === 'released' ? {} : { [f.refusal.key]: { reservedAt: f.options.now(), dispatchKey, ...repair } } }));
    const rearmed = await recoverAmaAutomation(f.options);
    assert.equal(rearmed.recovery.action, 'scoped-repair');
    assert.equal(f.commands.filter(call => call.command === 'hq').length, saved === 'launched' ? 0 : 1);
    const state = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(state.event, undefined);
    assert.deepEqual(state.pagedReasons, ['other-exhaustion']);
    assert.equal(f.pages.length, 0);
    f.options.readRepairStatusImpl = async () => ({ ok: true, row: { status: 'failed' } });
    const exhausted = await recoverAmaAutomation(f.options);
    assert.equal(exhausted.recovery.event.detail, 'repair-attempt-exhausted');
    assert.equal(f.pages.length, 1);
  });
}

for (const saved of ['unlaunched', 'released']) {
  test(`at-cap ${saved} repair preserves the failure evidence and page receipt`, async t => {
    const f = setup(t);
    f.options.maxAttempts = 2;
    const key = createHash('sha256').update(`subject-07#7@${HEAD}`).digest('hex');
    const dir = join(f.options.rootDir, 'data', 'follow-up-jobs', 'ama-automated-recovery');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${key}.json`);
    const reason = `safety-refusal:${f.refusal.key}`;
    const repair = { reservedAt: f.options.now(), dispatchKey: `safety-repair-${key}-${f.refusal.key}`,
      reason: 'synthetic submission error' };
    const repairs = saved === 'unlaunched' ? { [f.refusal.key]: repair } : {};
    const event = { reason, detail: 'repair-dispatch-failed', attempts: saved === 'unlaunched' ? 2 : 1 };
    const pagedReasons = ['other-exhaustion', reason];
    writeFileSync(path, JSON.stringify({ repo: 'subject-07', pr: 7, head: HEAD, attempts: 2,
      rereviewRequested: false, paged: true, pagedReasons, event, repairs }));

    const exhausted = await recoverAmaAutomation(f.options);
    assert.equal(exhausted.outcome, 'recovery-exhausted');
    assert.deepEqual(exhausted.recovery.event, event);
    assert.equal(f.pages.length, 0);
    assert.equal(f.commands.length, 0);
    const persisted = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(persisted.attempts, f.options.maxAttempts);
    assert.deepEqual(persisted.event, event);
    assert.deepEqual(persisted.repairs, repairs);
    assert.deepEqual(persisted.pagedReasons, pagedReasons);
  });
}

test('a reserved repair without a launch retains existing failure and paging evidence', async t => {
  const f = setup(t);
  f.options.maxAttempts = 2;
  const key = createHash('sha256').update(`subject-07#7@${HEAD}`).digest('hex');
  const dir = join(f.options.rootDir, 'data', 'follow-up-jobs', 'ama-automated-recovery');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${key}.json`);
  const reason = `safety-refusal:${f.refusal.key}`;
  const event = { reason, detail: 'repair-dispatch-failed', attempts: 1 };
  const repair = { reservedAt: f.options.now(), dispatchKey: `safety-repair-${key}-${f.refusal.key}` };
  writeFileSync(file, JSON.stringify({ repo: 'subject-07', pr: 7, head: HEAD, attempts: 1,
    event, paged: true, pagedReasons: [reason], repairs: { [f.refusal.key]: repair } }));

  const result = await recoverAmaAutomation(f.options);
  assert.equal(result.outcome, 'recovery-exhausted');
  assert.deepEqual(result.recovery.event, event);
  assert.deepEqual(result.recovery.pagedReasons, [reason]);
  assert.equal(f.pages.length, 0);
  assert.equal(f.commands.length, 0);
});

test('partial closure snapshots fall back to exact-head hammer refusal without crashing', async t => {
  for (const shared of [null, {}, { snapshot: {} }, { snapshot: { observations: {} } }]) {
    const f = setup(t);
    f.options.result = { ...f.options.result };
    if (shared) bindClosureNextAction(f.options.result, shared);
    assert.equal((await recoverAmaAutomation(f.options)).recovery.action, 'scoped-repair');
    assert.equal(f.pages.length, 0);
  }
});

test('missing closure observations without a recorded refusal exhaust safely', async t => {
  const f = setup(t);
  f.options.result = { nextAction: f.options.result.nextAction };
  bindClosureNextAction(f.options.result, {});
  assert.equal((await recoverAmaAutomation(f.options)).outcome, 'recovery-exhausted');
  assert.equal(f.commands.length, 0);
  assert.equal(f.pages.length, 1);
});

test('ordinary recovery tolerates a bound closure observation without a snapshot', async t => {
  const f = setup(t);
  f.options.result = { nextAction: { ...f.options.result.nextAction, reason: 'ordinary-retry' } };
  bindClosureNextAction(f.options.result, {});
  assert.equal((await recoverAmaAutomation(f.options)).outcome, 'ama-pending');
  assert.equal(f.pages.length, 0);
});

test('parallel wakes serialize; a new refusal uses remaining shared hammer budget', async t => {
  const f = setup(t);
  const results = await Promise.all([recoverAmaAutomation(f.options), recoverAmaAutomation(f.options)]);
  assert.ok(results.some(result => result.recovery.action === 'recovery-in-progress'));
  f.refusal.key = 'e'.repeat(64);
  await recoverAmaAutomation(f.options);
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 2);
  f.refusal.key = 'd'.repeat(64);
  assert.equal((await recoverAmaAutomation(f.options)).outcome, 'recovery-exhausted');
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 2);
});

test('recorded sibling refusal repairs retain exact multiline evidence and the same bound', async t => {
  const f = setup(t);
  f.options.result.hammerStop.predicate = 'base-changed-file-overlap';
  f.refusal.reasons = ['base-changed-file-overlap'];
  f.refusal.missingEvidence.summary += `\n${'synthetic protected-region evidence '.repeat(20)}`;
  f.refusal.next = 'Repair only the recorded region.\nPreserve the catalog contract.';
  const first = await recoverAmaAutomation(f.options);
  const path = first.recovery.repairs[f.refusal.key].promptPath;
  assert.ok(readFileSync(path, 'utf8').includes(f.refusal.missingEvidence.summary));
  assert.ok(readFileSync(path, 'utf8').includes(f.refusal.next));
  await recoverAmaAutomation(f.options);
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
});

test('cancellation before a launch request exists releases the reservation for one re-armed repair', async t => {
  const f = setup(t);
  const error = Object.assign(new Error('synthetic cancellation'), { name: 'AbortError' });
  await assert.rejects(recoverAmaAutomation({ ...f.options, dispatchRepairImpl: async () => { throw error; } }),
    candidate => candidate === error);
  assert.equal((await recoverAmaAutomation(f.options)).recovery.action, 'scoped-repair');
  assert.equal(f.commands.filter(call => call.command === 'hq').length, 1);
  assert.equal(f.pages.length, 0);
});

test('live head changes, holds, disabled execution and fleet stops refuse PR update submission', async t => {
  for (const change of ['head', 'hold', 'disabled', 'fleet']) {
    const f = setup(t);
    const options = { ...f.options.repairOptions, ...f.options, refusal: f.refusal,
      dispatchKey: `fixture-${change}` };
    if (change === 'disabled') options.cfg = { enabled: false };
    if (change === 'fleet') options.fleetStopImpl = () => 'fleet-stop-active';
    if (change === 'head' || change === 'hold') options.execFileImpl = async () => ({ stdout: JSON.stringify({
      state: 'OPEN', headRefOid: change === 'head' ? 'b'.repeat(40) : HEAD,
      headRefName: 'fixture/repair', isDraft: false, labels: change === 'hold' ? [{ name: 'no-merge-hold' }] : [],
    }) });
    assert.equal((await dispatchSafetyStopRepair(options)).dispatched, false);
    assert.equal(readHammerRetryCapLedger(options.rootDir, options), null);
  }
});

// KBCLOSE-01: a KB repository repair takes only `iq` with the declared source agent.
for (const [name, messages, agents, expected] of [
  ['declared agent', ['Update notes\n\nKB-Source-Agent: sample-writer'],
    { 'sample-writer': { permittedRepos: ['sample-kb'] } }, 'dispatched'],
  ['unattributed commit', ['Update notes'], { 'sample-writer': { permittedRepos: ['sample-kb'] } }, 'held'],
]) {
  test(`KBCLOSE-01 safety-stop repair routes a KB repository: ${name}`, async t => {
    const f = setup(t);
    const policyRoot = mkdtempSync(join(tmpdir(), 'safety-stop-kb-'));
    t.after(() => rmSync(policyRoot, { recursive: true, force: true }));
    mkdirSync(join(policyRoot, 'modules', 'worker-pool'), { recursive: true });
    writeFileSync(join(policyRoot, 'modules', 'worker-pool', 'kb-repos.json'),
      JSON.stringify({ repos: { 'sample-kb': {} }, sourceAgents: agents }));
    const { githubOwnerTokens } = await import('../src/github-owner-token.mjs');
    t.mock.method(githubOwnerTokens, 'routedOwner', () => null);
    const { resetKbRepositoryMemoForTesting } = await import('../src/kb-repository.mjs');
    resetKbRepositoryMemoForTesting();
    const inner = f.options.repairOptions.execFileImpl;
    const result = await dispatchSafetyStopRepair({
      ...f.options, ...f.options.repairOptions, repo: 'sample/sample-kb', refusal: f.refusal,
      dispatchKey: 'kb-repair', jobKey: HEAD,
      env: { HQ_ROOT: f.options.rootDir, HQ_REPO_ROOT: policyRoot },
      execFileImpl: async (command, args, options) => command === 'gh' && args[0] === 'api' && String(args[1]).includes('/commits')
        ? { stdout: messages.map(message => JSON.stringify({ sha: HEAD, parents: [], commit: { message } })).join('\n') }
        : inner(command, args, options),
    });
    const launch = f.commands.find(call => call.command === 'hq');
    if (expected === 'held') {
      assert.equal(result.dispatched, false);
      assert.equal(result.reason, 'batch-kb-source-agent-unattributable');
      assert.equal(launch, undefined, 'no code worker is dispatched');
      return;
    }
    assert.equal(result.dispatched, true, JSON.stringify(result));
    const arg = flag => launch.args[launch.args.indexOf(flag) + 1];
    assert.equal(arg('--worker-class'), 'iq');
    assert.equal(arg('--kb-source-agent'), 'sample-writer');
  });
}
