import './helpers/rate-limit-state-isolation.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES, hammerPhaseAttempt } from '../src/ama/hammer-phase-outcome.mjs';
import { UNREGISTERED_STOP_CODE } from '../src/ama/hammer-stop-origin.mjs';
import fsExt from 'fs-ext';
import { openSync, closeSync } from 'node:fs';
import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { fetchMergeAgentCandidate } from '../src/follow-up-merge-agent.mjs';
import { followUpJobFilePrefix } from '../src/follow-up-job-names.mjs';
import { primaryChangeFixture } from './helpers/primary-change.mjs';
import { attemptDaemonCleanMerge } from '../src/ama/daemon-merge.mjs';
import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

import {
  _resetHammerRetryCapAlertDebounceForTests,
  AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS,
  AMA_CLOSER_REDISPATCH_BOUND,
  HAM_TERMINAL_REMEDIATION_AUDIT_MARKER,
  amaCloserDispatchFilePath,
  isAmaCloserLaunchInProgress,
  findActiveAmaCloserLaunches,
  isActiveAmaCloserDispatchRecord,
  isReclaimableDispatchedAmaCloserLease,
  listActiveAmaCloserDispatches,
  maybeDispatchAmaCloser,
  readAmaCloserDispatchRecord,
  updateAmaCloserDispatchRecord,
} from '../src/ama/dispatch-closer.mjs';
import { readAmaAuditEntry, writeAmaAuditEntry } from '../src/ama/audit.mjs';
import { CLOSURE_RESUME_FILE, recordClosureResume } from '../src/ama/closure-resume.mjs';
import { readClosureNextAction } from '../src/ama/closure-next-action.mjs';
import { readHammerStopForHead } from '../src/ama/hammer-stop-hold.mjs';
import { closerAuthoredStaleEligible } from '../src/closer-authored-stale.mjs';
import {
  acquireAmaCloserLease,
  AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS,
  AMA_CLOSER_LEASE_STATUS,
  readAmaCloserLease,
  updateAmaCloserLease,
} from '../src/ama/closer-lease.mjs';
import {
  HAMMER_RETRY_CAP_SUPPRESSION_STATE,
  HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
  HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
  HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE,
  HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE,
  evaluateHammerRetryCap,
  hammerRetryCapFilePath,
  markHammerRetryCapExhausted,
  normalizeHammerLifetimeDispatchCeiling,
  readHammerRetryCapLedger,
  recordHammerRetryDispatch,
} from '../src/ama/hammer-retry-cap.mjs';

const REPO = 'acme/myrepo';
const PR_NUMBER = 3116;
const REVIEWED_HEAD = 'a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0';
const ADVANCED_HEAD = 'b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1';
const MERGE_COMMIT = 'c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2';
const REVIEWED_HAMMER_WORKER_ID = `hammer-ama-pr-${PR_NUMBER}-${REVIEWED_HEAD.slice(0, 12)}`;
const ADVANCED_HAMMER_WORKER_ID = `hammer-ama-pr-${PR_NUMBER}-${ADVANCED_HEAD.slice(0, 12)}`;
const CURRENT_USER = userInfo().username || process.env.USER || process.env.LOGNAME || 'unknown';

for (const failureClass of ['hammer-no-outcome-progress', 'hammer-wall-clock-exceeded',
  'hammer-token-ceiling-exceeded']) {
  test(`HAMPROGRESS-01: ${failureClass} automatically replaces the closer and retains charges`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'closer-outcome-stop-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    let stoppedLaunch = null;
    let launches = 0;
    const deps = hammerDispatchDeps({
      readLaunchRequestStatusImpl: ({ launchRequestId }) => ({ ok: true, row: {
        status: launchRequestId === stoppedLaunch ? 'failed' : 'running',
        failure_class: launchRequestId === stoppedLaunch ? failureClass : null,
      } }),
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv[1] === 'status') {
          return { stdout: JSON.stringify({ status: stoppedLaunch ? 'failed' : 'running', failure_class: failureClass }) };
        }
        if (argv[0] === 'dispatch' && argv[1] === '--priority') {
          return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`,
            launchRequestId: `lrq_fixture-${++launches}`, dispatchId: `fixture-${launches}` }) };
        }
        return { stdout: '{}' };
      },
    });
    const first = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
    assert.equal(first.dispatched, true, JSON.stringify(first));
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    stoppedLaunch = readAmaCloserDispatchRecord(rootDir, identity).launchRequestId;
    const replacement = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, { dispatchContext: { dispatchedAt: '2026-07-06T13:01:00Z' } }), ...deps,
    });
    assert.equal(replacement.dispatched, true, JSON.stringify(replacement));
    assert.equal(launches, 2);
    assert.notEqual(readAmaCloserDispatchRecord(rootDir, identity).launchRequestId, stoppedLaunch);
    assert.equal(readHammerRetryCapLedger(rootDir, identity).lifetimeAttemptCount, 2);
  });
}

test('STOPSTALE-02: cap freshness uses active durable alerts without changing accounting', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const later = '2026-01-01T00:01:00.000Z';
  for (const [fields, expected] of [
    [{ lifetimeSuppressed: true, alertedAt: at }, at],
    [{ suppressed: true, alertedAt: at }, at],
    [{ targetSuppressed: true, targetAlertedAt: at }, at],
    [{ lifetimeSuppressed: true, alertedAt: at, targetSuppressed: true, targetAlertedAt: later }, later],
    [{ lifetimeSuppressed: true, alertedAt: null, updatedAt: later }, null],
    [{ lifetimeSuppressed: true, alertedAt: 'invalid' }, null],
    [{ alertedAt: at, updatedAt: later }, null],
  ]) {
    const ledger = { jobKey: REVIEWED_HEAD, targetRemediationSha: ADVANCED_HEAD,
      attemptCount: 2, lifetimeAttemptCount: 6, ...fields };
    const before = JSON.stringify(ledger);
    const cap = evaluateHammerRetryCap(ledger, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD });
    assert.equal(cap.recordedAt, expected);
    assert.equal(cap.capExhausted, true);
    assert.equal(cap.lifetimeCapExhausted, true);
    assert.equal(JSON.stringify(ledger), before);
  }
  const stale = evaluateHammerRetryCap({ jobKey: REVIEWED_HEAD, suppressed: true, alertedAt: at },
    { jobKey: ADVANCED_HEAD, headSha: ADVANCED_HEAD });
  assert.equal(stale.recordedAt, null, 'a reset series cannot lend its old alert time');
});

test('STOPSTALE-03: repeated lifetime suppression keeps its original anchor across reviewed heads', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-anchor-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  const first = '2026-01-01T00:00:00Z';
  const later = '2026-01-01T00:02:00Z';
  markHammerRetryCapExhausted(rootDir, identity, { jobKey: REVIEWED_HEAD,
    headSha: REVIEWED_HEAD, lifetime: true, attemptCount: 6, alertEmitted: true, now: first });
  const before = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(evaluateHammerRetryCap(before, { jobKey: ADVANCED_HEAD, headSha: ADVANCED_HEAD }).jobKeyChanged, true);
  for (const alertEmitted of [false, true, true]) {
    const ledger = markHammerRetryCapExhausted(rootDir, identity, { jobKey: ADVANCED_HEAD,
      headSha: ADVANCED_HEAD, lifetime: true, attemptCount: 6, alertEmitted, now: later });
    const cap = evaluateHammerRetryCap(ledger, { jobKey: ADVANCED_HEAD, headSha: ADVANCED_HEAD });
    assert.equal(ledger.alertedAt, first);
    assert.equal(cap.recordedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(cap.lifetimeCapExhausted, true);
    assert.equal(ledger.lifetimeAttemptCount, before.lifetimeAttemptCount);
    assert.equal(ledger.attemptCount, before.attemptCount);
  }
});

test('STOPSTALE-03: series and target alerts preserve only their own continuous suppression episode', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-episodes-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  const mark = (fields, now) => markHammerRetryCapExhausted(rootDir, identity,
    { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, alertEmitted: true, ...fields, now });
  const first = '2026-01-01T00:00:00Z', second = '2026-01-01T00:01:00Z', third = '2026-01-01T00:02:00Z';
  mark({}, first);
  assert.equal(mark({}, second).alertedAt, first);
  assert.equal(mark({ jobKey: ADVANCED_HEAD }, second).alertedAt, second);
  assert.equal(mark({ jobKey: ADVANCED_HEAD, lifetime: true }, third).alertedAt, third,
    'a newly exhausted lifetime cap must not borrow the earlier series time');
  assert.equal(mark({ target: true }, first).targetAlertedAt, first);
  assert.equal(mark({ target: true }, second).targetAlertedAt, first);
  assert.equal(mark({ target: true, headSha: ADVANCED_HEAD }, third).targetAlertedAt, third);
});

test('STOPSTALE-03: complete lifetime receipts recover an overwritten alert anchor; uncertain accounting does not', () => {
  const first = '2026-01-01T00:00:00Z', later = '2026-01-01T00:02:00Z';
  const ledger = { jobKey: REVIEWED_HEAD, lifetimeSuppressed: true, lifetimeAttemptCount: 2,
    alertedAt: later, dispatchCharges: Object.fromEntries([1, 2].map(i => [`charge-${i}`, {
      launchRequestId: `launch-${i}`, jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD,
      chargedAt: first, consumerVersion: 1, attempt: 1, refundedBudgets: {},
    }])) };
  const evaluate = value => evaluateHammerRetryCap(value, { jobKey: ADVANCED_HEAD,
    headSha: ADVANCED_HEAD, lifetimeDispatchCeiling: 2 }).recordedAt;
  assert.equal(evaluate(ledger), '2026-01-01T00:00:00.000Z');
  for (const change of [
    value => { delete value.dispatchCharges['charge-2']; },
    value => { value.dispatchCharges['charge-2'].launchRequestId = 'launch-1'; },
    value => { value.dispatchCharges['charge-2'].launchRequestId = null; },
    value => { value.dispatchCharges['charge-2'].chargedAt = 'invalid'; },
    value => { value.dispatchCharges['charge-2'].chargedAt = 123; },
    value => { value.dispatchCharges['charge-2'].consumerVersion = 99; },
    value => { value.dispatchCharges['charge-2'].refundedBudgets.lifetime = true; },
    value => { value.dispatchCharges['charge-2'].refundedBudgets.lifetime = 'true'; },
    value => { value.lifetimeAttemptCount = 3; },
  ]) {
    const uncertain = structuredClone(ledger);
    change(uncertain);
    assert.equal(evaluate(uncertain), '2026-01-01T00:02:00.000Z');
  }
  const refunded = structuredClone(ledger);
  refunded.dispatchCharges['charge-3'] = { ...ledger.dispatchCharges['charge-1'],
    launchRequestId: 'launch-3', chargedAt: later, refundedBudgets: { lifetime: true } };
  assert.equal(evaluate(refunded), '2026-01-01T00:02:00.000Z', 'even refunded later work keeps a conservative boundary');
  assert.equal(evaluateHammerRetryCap(ledger, { lifetimeDispatchCeiling: 0 }).capExhausted, true);
});

test('HAMLANEWAIT-01: two lane-busy launches back off without exhausting retries or arming a stop', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'lane-busy-recovery-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD };
  for (let i = 1; i <= 2; i++) {
    const dispatchedAt = `2026-07-06T12:${i}0:00Z`;
    const auditAt = `2026-07-06T12:${i}0:10Z`;
    const launchRequestId = `synthetic-lane-busy-${i}`;
    recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD, now: dispatchedAt });
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity, reviewedSha: REVIEWED_HEAD,
      targetRemediationSha: ADVANCED_HEAD, state: 'dispatched', workerClass: 'hammer',
      launchRequestId, dispatchedAt, retryCount: i }));
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity,
      attempt: { outcome: 'deferred', reason: 'lane-busy', launchRequestId }, now: auditAt });
    for (let observation = 0; observation < 2; observation++) {
      const result = await maybeDispatchAmaCloser({
        ...hammerDispatchArgs(rootDir, {
          prMetadata: { headSha: ADVANCED_HEAD, mergeableState: 'UNKNOWN',
            statusCheckRollup: [{ name: 'synthetic-unit', conclusion: 'SUCCESS' }] },
          dispatchContext: { targetRemediationSha: ADVANCED_HEAD, baseBranch: 'main',
            dispatchedAt: `2026-07-06T12:${i * 10 + observation * 5}:30Z` },
        }),
        options: validHamTerminalRemediationOptions(),
        ...hammerDispatchDeps({
          execFileImpl: async () => ({ stdout: '{"status":"failed"}', stderr: '' }),
          readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' } }),
          attemptDaemonCleanMergeImpl: () => assert.fail('UNKNOWN still blocks merge'),
          deliverAlertImpl: () => assert.fail('lane contention must not page'),
        }),
      });
      assert.notEqual(result.needsOperator, true, JSON.stringify(result));
      assert.match(result.reason, observation === 0 ? /hammer-deferral-backoff/ : /mergeability-unknown/);
      assert.notEqual(result.nextAction?.row, 'R07-stop');
      const ledger = readHammerRetryCapLedger(rootDir, identity);
      assert.equal(ledger.attemptCount, 0);
      assert.equal(ledger.targetAttemptCount, 0);
      assert.equal(ledger.lifetimeAttemptCount, 0);
      assert.equal(ledger.leaseWaitLaunches.length, i, 'one refund per launch across repeated observations');
      assert.equal(readHammerStopForHead({ hqRoot: join(rootDir, 'hq-root'), ...identity }), null);
    }
  }
});

for (const outcome of ['failed', 'succeeded', 'no_work_done']) {
  test(`HAMLANEWAIT-01: ${outcome} lane-busy launch retries ordinary repair without HAM certification`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'lane-busy-repair-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    let launches = 0;
    let alerts = 0;
    const status = outcome === 'no_work_done' ? 'failed' : outcome;
    let observedLaunch = null;
    let reportedStatus = 'running';
    const deps = hammerDispatchDeps({
      readLaunchRequestStatusImpl: ({ launchRequestId }) => ({ ok: true, row: {
        status: launchRequestId === observedLaunch ? status : 'running',
        ...(launchRequestId === observedLaunch && outcome === 'no_work_done' ? { failure_class: outcome } : {}) } }),
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: JSON.stringify({ status: reportedStatus }) };
        if (argv[0] === 'dispatch' && argv[1] === '--priority') return { stdout: JSON.stringify({
          ticketRef: `AMA-PR-${PR_NUMBER}`, launchRequestId: `synthetic-repair-${++launches}`, dispatchId: `synthetic-dispatch-${launches}` }) };
        return { stdout: '{}' };
      },
      deliverAlertImpl: async () => { alerts++; },
    });
    let result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
    assert.equal(result.dispatched, true, JSON.stringify(result));
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    for (let i = 1; i <= 3; i++) {
      const record = readAmaCloserDispatchRecord(rootDir, identity);
      observedLaunch = record.launchRequestId;
      reportedStatus = status;
      writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity,
        attempt: { outcome: 'deferred', reason: 'lane-busy', launchRequestId: record.launchRequestId },
        now: `2026-07-06T12:${i}0:00Z` });
      const run = dispatchedAt => maybeDispatchAmaCloser({
        ...hammerDispatchArgs(rootDir, { dispatchContext: { dispatchedAt } }), ...deps,
      });
      result = await run(`2026-07-06T12:${i}0:30Z`);
      assert.equal(result.reason, 'hammer-deferral-backoff');
      const released = readAmaCloserLease(rootDir, identity);
      assert.equal(released.status, 'terminal', 'HAMLANEWAIT-02: backoff must not retain a dispatched owner');
      assert.equal(released.terminalOutcome, 'retryable-lane-busy');
      const next = readHammerRetryCapLedger(rootDir, identity).deferralNextAt;
      // Repeated observation neither re-refunds nor extends the backoff/page.
      result = await run(`2026-07-06T12:${i}1:00Z`);
      assert.equal(result.reason, 'hammer-deferral-backoff');
      assert.equal(readHammerRetryCapLedger(rootDir, identity).deferralNextAt, next);
      assert.equal(alerts, i === 3 ? 1 : 0);
      result = await run(next);
      assert.equal(result.dispatched, true, JSON.stringify(result));
      const launchCount = launches;
      reportedStatus = 'running';
      const retained = await run(next);
      assert.equal(retained.dispatched, false, 'HAMLANEWAIT-02: repeated recovery cannot dispatch twice');
      assert.equal(launches, launchCount);
      assert.notEqual(result.needsOperator, true);
      const ledger = readHammerRetryCapLedger(rootDir, identity);
      assert.equal(ledger.attemptCount, 1, 'only the new repair launch remains charged');
      assert.equal(ledger.lifetimeAttemptCount, 1);
      assert.equal(ledger.leaseWaitLaunches.length, i);
      assert.equal(ledger.laneBusyDeferral.launches.length, i);
      assert.equal(readHammerStopForHead({ hqRoot: join(rootDir, 'hq-root'), ...identity }), null);
    }
    assert.equal(launches, 4);
    assert.equal(alerts, 1);
  });
}


for (const status of ['superseded', 'not-found', 'cancelled', 'canceled', 'unverified-terminal-success']) {
  test(`HAMLANEWAIT-01: lane-busy preserves ${status} launch semantics`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'lane-busy-status-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const logs = [];
    let launches = 0;
    const deps = hammerDispatchDeps({
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: JSON.stringify({ status }) };
        if (argv[0] === 'dispatch' && argv[1] === '--priority') return { stdout: JSON.stringify({
          ticketRef: `AMA-PR-${PR_NUMBER}`, launchRequestId: `status-launch-${++launches}`, dispatchId: `status-dispatch-${launches}` }) };
        return { stdout: '{}' };
      },
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status } }),
      logger: { log() {}, warn() {}, error() {}, info: message => logs.push(message) },
    });
    assert.equal((await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps })).dispatched, true);
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    const record = readAmaCloserDispatchRecord(rootDir, identity);
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity,
      attempt: { outcome: 'deferred', reason: 'lane-busy', launchRequestId: record.launchRequestId },
      now: '2026-07-06T12:01:00Z' });
    const run = dispatchedAt => maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, { dispatchContext: { dispatchedAt } }), ...deps,
    });
    assert.equal((await run('2026-07-06T12:01:30Z')).reason, 'hammer-deferral-backoff');
    await run('2026-07-06T12:04:00Z');
    assert.ok(logs.some(message => message.includes(`"reason":"terminal-status-${status}"`)),
      'terminal cleanup must receive the original HQ status');
  });
}

test('HAMLANEWAIT-01: uncertified corrupt park audit emits a warning', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'lane-busy-audit-warning-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity,
    attempt: { outcome: 'deferred', reason: 'lane-busy' }, now: '2026-07-06T12:00:00Z' });
  const { amaAuditFilePath } = await import('../src/ama/audit.mjs');
  writeFileSync(amaAuditFilePath(join(rootDir, 'hq-root'), REPO, PR_NUMBER, REVIEWED_HEAD), '{broken');
  const warnings = [];
  let launches = 0;
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps({
    logger: { log() {}, info() {}, error() {}, warn: message => warnings.push(message) },
    execFileImpl: async () => { launches++; throw new Error('corrupt audit cannot launch a writer'); },
  }) });
  assert.equal(result.reason, 'park-audit-unreadable');
  assert.equal(result.needsOperator, true);
  assert.equal(result.dispatched, false);
  assert.equal(launches, 0);
  assert.equal(readAmaCloserLease(rootDir, identity), null);
  assert.equal(readHammerRetryCapLedger(rootDir, identity), null);
  assert.equal(fs.readFileSync(amaAuditFilePath(join(rootDir, 'hq-root'), REPO, PR_NUMBER, REVIEWED_HEAD), 'utf8'), '{broken');
  assert.ok(warnings.some(message => message.includes('park audit unreadable')));
});

test('HAMLANEWAIT-01: same-head lane backoff caps at 30 minutes and resets on head or series change', async t => {
  const { deferHammerRetryDispatch, evaluateHammerDeferralQueue } = await import('../src/ama/hammer-retry-cap.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'lane-busy-backoff-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  const now = '2026-07-06T12:00:00Z';
  for (let i = 1; i <= 14; i++) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, now });
    const ledger = deferHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD,
      headSha: REVIEWED_HEAD, launchRequestId: `busy-${i}`, now, laneBusy: true, leaseWaitExhausted: true });
    assert.equal(Date.parse(ledger.deferralNextAt) - Date.parse(now), Math.min(1800, 60 * 2 ** Math.min(i, 5)) * 1000);
    assert.deepEqual(evaluateHammerDeferralQueue(ledger, now), { expired: false, backoff: true });
    assert.deepEqual(evaluateHammerDeferralQueue(ledger, ledger.deferralNextAt), { expired: false, backoff: false });
    assert.equal(ledger.attemptCount, 0);
    assert.equal(ledger.lifetimeAttemptCount, 0);
  }
  recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD, now });
  const moved = deferHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD,
    launchRequestId: 'new-head', now, laneBusy: true, leaseWaitExhausted: true });
  assert.deepEqual(moved.laneBusyDeferral, { headSha: ADVANCED_HEAD, launches: ['new-head'] });
  assert.equal(Date.parse(moved.deferralNextAt) - Date.parse(now), 120_000);
  recordHammerRetryDispatch(rootDir, identity, { jobKey: ADVANCED_HEAD, headSha: ADVANCED_HEAD, now });
  assert.equal(readHammerRetryCapLedger(rootDir, identity).laneBusyDeferral, null);
});

function hammerDispatchArgs(rootDir, overrides = {}) {
  return {
    guardStackedBaseImpl: async () => null,
    reviewState: {
      verdict: 'comment-only',
      reviewCycleExhausted: true,
      headSha: REVIEWED_HEAD,
      riskClass: 'low',
      remediationPending: false,
      blockingFindingState: 'known',
      blockingFindingCount: 0,
      nonBlockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      operatorApprovedEvidence: null,
      prAuthor: 'builder',
      ...overrides.reviewState,
    },
    prMetadata: {
      prNumber: PR_NUMBER,
      title: 'Preserve author title',
      headSha: REVIEWED_HEAD,
      isOpen: true,
      isDraft: false,
      mergeableState: 'MERGEABLE',
      labels: [],
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
      ],
      branchProtection: { requiredContexts: [] },
      author: 'builder',
      ...overrides.prMetadata,
    },
    cfg: {
      enabled: true,
      workerClass: 'hammer',
      mergeMethod: 'squash',
      eligibility: {
        riskClasses: ['low'],
        highRiskRequiresTwoKey: false,
      },
      branchProtection: { required: false },
      ...overrides.cfg,
    },
    dispatchContext: {
      rootDir,
      repo: REPO,
      prUrl: `https://github.com/${REPO}/pull/${PR_NUMBER}`,
      reviewedSha: REVIEWED_HEAD,
      riskClass: 'low',
      requiredGateContext: 'agent-os/adversarial-gate',
      reviewedBy: 'codex-reviewer-lacey',
      reviewer: 'codex',
      parentSession: 'session:test:watcher',
      hqPath: '/bin/hq-test',
      hqRoot: join(rootDir, 'hq-root'),
      hqOwnerUser: CURRENT_USER,
      currentUser: CURRENT_USER,
      dispatchedAt: '2026-07-06T12:00:00Z',
      closerTokenRollupPollDelaysMs: [],
      livePrProbeImpl: async () => ({ state: 'OPEN', headBranchExists: true, headRefName: 'hammer/live' }),
      ...overrides.dispatchContext,
    },
  };
}

function hammerDispatchDeps(overrides = {}) {
  const execCalls = [];
  return {
    execCalls,
    deliverAlertImpl: async () => {},
    fetchPrimaryChangeImpl: async ({ headSha }) => primaryChangeFixture(headSha),
    execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      execCalls.push({ cmd, args });
      return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: `dispatch_hammer_${execCalls.length}`, launchRequestId: execCalls.length === 1 ? 'lrq_hammer' : `lrq_hammer_${execCalls.length}` }), stderr: '' };
    },
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }),
    readTemplateImpl: () => 'hammer prompt <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readCloserReviewProofImpl: async () => ({ ok: true }),
    readPullRequestStateImpl: () => null,
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    // A readable PR with no hammer audit comment. Without a stub the closer
    // would shell out to the real gh, and an unreadable comment list is an
    // unconfirmed hammer outcome.
    fetchPullRequestRollupImpl: async () => ({ state: 'OPEN', headSha: REVIEWED_HEAD, reviews: [], comments: [],
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] }),
    logger: { log() {}, info() {}, warn() {}, error() {} },
    ...overrides,
  };
}

for (const reason of HAMMER_RETRYABLE_READ_OUTCOMES) {
  test(`VERIFYHEADTRANSIENT-01: repeated ${reason} refunds the unchanged head and retries without custody evidence`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'verifyheadtransient-retry-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    const chargedAttempts = reason === 'merge-lease-base-read-failed' ? 2 : 1;
    if (chargedAttempts === 2) recordHammerRetryDispatch(rootDir, identity, {
      jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, launchRequestId: 'synthetic-prior-adjudication',
      now: '2025-12-31T23:59:00Z',
    });
    let launches = 0, endedLaunch = null, pages = 0;
    const events = [];
    const warnings = [];
    const deps = hammerDispatchDeps({
      logger: { log() {}, warn: message => warnings.push(message), error() {}, info: message => events.push(message) },
      readLaunchRequestStatusImpl: ({ launchRequestId }) => ({ ok: true, row: {
        status: launchRequestId === endedLaunch ? 'succeeded' : 'running' } }),
      fetchPullRequestRollupImpl: async () => assert.fail('a retryable audit outranks no-merge comment prose'),
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: JSON.stringify({ status: 'succeeded' }) };
        if (argv[0] === 'dispatch' && argv[1] === '--priority') return { stdout: JSON.stringify({
          ticketRef: `AMA-PR-${PR_NUMBER}`, launchRequestId: `synthetic-infra-${++launches}`,
          dispatchId: `synthetic-infra-dispatch-${launches}` }) };
        return { stdout: '{}' };
      },
      deliverAlertImpl: async () => {
        pages++;
        return { ok: true };
      },
    });
    const run = dispatchedAt => maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, { dispatchContext: { dispatchedAt } }), ...deps,
    });
    const at = minutes => new Date(Date.parse('2026-01-01T00:00:00Z') + minutes * 60_000).toISOString();
    assert.equal((await run(at(0))).dispatched, true);
    for (let i = 1; i <= 2; i++) {
      const record = readAmaCloserDispatchRecord(rootDir, identity);
      endedLaunch = record.launchRequestId;
      const observedAt = i * 15;
      writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity,
        attempt: hammerPhaseAttempt({ outcome: 'failed-without-merge', reason, launchRequestId: endedLaunch }),
        now: at(observedAt - 1) });
      let result = await run(at(observedAt));
      if (reason === UNREGISTERED_STOP_CODE) {
        const delayMinutes = i === 1 ? 5 : 10;
        assert.equal(result.reason, 'closer-inconclusive-retry-backoff', JSON.stringify(result));
        assert.equal(result.retryAfterMs, delayMinutes * 60_000);
        const refunded = readHammerRetryCapLedger(rootDir, identity);
        assert.equal(refunded.attemptCount, 0);
        assert.equal(refunded.targetAttemptCount, 0);
        assert.equal(refunded.lifetimeAttemptCount, 0);
        result = await run(at(observedAt + delayMinutes));
      }
      assert.equal(result.dispatched, true, JSON.stringify(result));
      assert.notEqual(result.reason, 'hammer-final-no-merge');
      const owner = readAmaCloserLease(rootDir, identity);
      assert.equal(owner.status, 'dispatched');
      assert.equal(owner.lrqId, result.launchRequestId);
      const ledger = readHammerRetryCapLedger(rootDir, identity);
      assert.equal(ledger.attemptCount, chargedAttempts, 'replacement retains only genuine prior charges');
      assert.equal(ledger.targetAttemptCount, chargedAttempts);
      assert.equal(ledger.lifetimeAttemptCount, chargedAttempts);
      assert.equal(ledger.leaseWaitLaunches.length, i);
      assert.equal(readHammerStopForHead({ hqRoot: join(rootDir, 'hq-root'), ...identity }), null);
    }
    assert.equal(launches, 3);
    assert.equal(pages, 0);
    assert.equal(warnings.some(message => message.includes('ama_closer.lease_terminal_finalize_failed')),
      false, 'retryable infrastructure leases must not be finalized with a conflicting terminal outcome');
    assert.ok(events.some(message => {
      const event = JSON.parse(message);
      return event.event === 'ama_closer.hammer_ended_without_merge'
        && event.retryable === true && event.lastPhase === reason;
    }));
  });
}

test('OVERLOADDEFER-01b: real closer dispatch backs off, retries and releases ownership at the overload cap', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'synthetic-closer-overload-cap-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  let launches = 0, endedLaunch = null, pages = 0;
  const deps = hammerDispatchDeps({
    readLaunchRequestStatusImpl: ({ launchRequestId }) => ({ ok: true,
      row: { status: launchRequestId === endedLaunch ? 'succeeded' : 'running' } }),
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: '{"status":"succeeded"}' };
      if (argv[0] === 'dispatch' && argv[1] === '--priority') return { stdout: JSON.stringify({
        ticketRef: `AMA-PR-${PR_NUMBER}`, launchRequestId: `synthetic-overload-${++launches}`,
        dispatchId: `synthetic-overload-dispatch-${launches}` }) };
      return { stdout: '{}' };
    },
    deliverAlertImpl: async () => { pages++; return { ok: true }; },
  });
  const at = seconds => new Date(Date.parse('2026-01-01T00:00:00Z') + seconds * 1000).toISOString();
  const run = seconds => maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, { dispatchContext: { dispatchedAt: at(seconds) } }), ...deps,
  });
  assert.equal((await run(0)).dispatched, true);
  for (let count = 1; count <= 5; count++) {
    const now = count * 600;
    endedLaunch = readAmaCloserDispatchRecord(rootDir, identity).launchRequestId;
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity, now: at(now),
      attempt: hammerPhaseAttempt({ outcome: 'failed-without-merge', reason: 'overload-deferred',
        launchRequestId: endedLaunch, overloadEvidence: { phase: 'synthetic-read',
          deadline_seconds: 30, scaled_budget_seconds: 180, load_multiplier: 6, load_per_core: 4 } }) });
    const deferred = await run(now);
    if (count === 5) {
      assert.equal(deferred.dispatched, true, JSON.stringify(deferred));
      const released = readHammerRetryCapLedger(rootDir, identity);
      assert.ok(!released.overloadDeferral);
      assert.equal(released.lastOverloadDeferral.deferralCount, 5);
      assert.equal(pages, 1);
      assert.equal((await run(now + 10000)).dispatched, false, 'live normal closer retains custody');
      assert.equal(pages, 1);
      break;
    }
    assert.equal(deferred.dispatched, false, JSON.stringify(deferred));
    assert.equal(deferred.reason, 'overload-deferred');
    const receipt = readHammerRetryCapLedger(rootDir, identity).overloadDeferral;
    assert.equal(receipt.deferralCount, count);
    assert.equal(readHammerStopForHead({ hqRoot: join(rootDir, 'hq-root'), ...identity }), null);
    if (count < 5) {
      const retryAt = receipt.nextRetryAt - Date.parse(at(0)) / 1000;
      assert.equal(retryAt - now, 30 * 2 ** (count - 1));
      const parkedLedger = readHammerRetryCapLedger(rootDir, identity);
      const parkedOwner = readAmaCloserLease(rootDir, identity);
      const pagesBefore = pages;
      // Replay the same audit through the public dispatcher, including enough
      // polls to exhaust the cap if each observation incorrectly added debt.
      for (const seconds of [1, 5, 10, 15, 20, retryAt - now - 1]) {
        const polled = await run(now + seconds);
        assert.equal(polled.dispatched, false, JSON.stringify(polled));
        assert.equal(polled.reason, 'overload-deferred');
        assert.equal(polled.recoveryWait, true);
        assert.equal(polled.needsOperator, false);
        assert.deepEqual(readHammerRetryCapLedger(rootDir, identity), parkedLedger,
          'repeat observations must preserve debt, retry deadline and refunds');
        assert.deepEqual(readAmaCloserLease(rootDir, identity), parkedOwner);
        assert.equal(launches, count, 'no replacement before the retry deadline');
        assert.equal(pages, pagesBefore, 'repeat observations must not page');
      }
      assert.equal((await run(retryAt)).dispatched, true);
    }
  }
  assert.equal(launches, 6, 'five overload attempts then one normal-lane closer');
  assert.equal(pages, 1);
});

function seedExhaustedHammerCap(rootDir, identity = { repo: REPO, prNumber: PR_NUMBER }) {
  for (let i = 1; i <= HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES; i += 1) {
    recordHammerRetryDispatch(rootDir, identity, {
      jobKey: `${REVIEWED_HEAD}-${i}`,
      headSha: `head-${i}`,
      now: `2026-07-06T12:${String(i).padStart(2, '0')}:00Z`,
    });
  }
}

function validHamTerminalRemediationOptions({
  reviewedHead = REVIEWED_HEAD,
  currentHead = ADVANCED_HEAD,
} = {}) {
  const auditBody = `HAM audit: addressed Auth path not threaded in src/auth.js. Doc-currency: not applicable for changed files src/auth.js.\nHAM-Base-Head: ${reviewedHead}\nHAM-Validated-Head: ${currentHead}`;
  const finding = { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true };
  return {
    env: {},
    hamTerminalRemediation: {
      active: true,
      commit: {
        sha: currentHead,
        parentSha: reviewedHead,
      },
      auditComment: {
        body: auditBody,
        docCurrency: {
          status: 'not_applicable',
          changedFiles: ['src/auth.js'],
        },
        findings: [finding],
      },
    },
    hamTerminalRemediationGroundTruth: {
      range: { verified: true, reviewedHead, currentHead, baseSha: reviewedHead, commits: [currentHead] },
      commit: {
        sha: currentHead,
        primaryChange: primaryChangeFixture(currentHead),
        parentSha: reviewedHead,
        author: 'hammer-worker',
        changedFiles: ['src/auth.js'],
        trailers: {
          'Worker-Class': 'hammer',
          'Worker-Ticket': 'HAM',
          'Reviewed-Head': reviewedHead,
          'Closed-By': 'hammer (adversarial-pipe-mode)',
          'Remediated-Findings': '1 addressed (1 blocking, 0 non-blocking)',
        },
      },
      auditComment: {
        body: auditBody,
        author: 'hammer-worker',
        createdAt: '2026-07-06T12:01:00Z',
        id: 'IC_ham_audit',
      },
    },
  };
}

test('evaluateHammerRetryCap accumulates by logical review job key', () => {
  const first = evaluateHammerRetryCap(null, { jobKey: REVIEWED_HEAD, headSha: 'h1' });
  assert.equal(first.priorAttemptCount, 0);
  assert.equal(first.nextAttemptCount, 1);
  assert.equal(first.capExhausted, false);

  const second = evaluateHammerRetryCap(
    { jobKey: REVIEWED_HEAD, attemptCount: 1 },
    { jobKey: REVIEWED_HEAD, headSha: 'h2' },
  );
  assert.equal(second.nextAttemptCount, 2);
  assert.equal(second.capExhausted, false);

  const third = evaluateHammerRetryCap(
    { jobKey: REVIEWED_HEAD, attemptCount: 2 },
    { jobKey: REVIEWED_HEAD, headSha: 'h3' },
  );
  assert.equal(third.nextAttemptCount, 3);
  // A 3rd dispatch on the SAME reviewed-head series exceeds the per-series cap
  // of HAMMER_RETRY_CAP_TOTAL_DISPATCHES (2) and MUST be exhausted — this is the
  // bound that stops a non-converging PR from being re-hammered up to the
  // lifetime ceiling (4 since the 2026-09-27 two-round budget). Regressed in #532 (3514e00); do not flip back.
  assert.equal(third.capExhausted, true);
  assert.equal(HAMMER_RETRY_CAP_TOTAL_DISPATCHES, 2);
});

test('hammer lifetime ceiling is injectable, defaults to 4, and 0 disables hammer', () => {
  assert.equal(HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES, 4);
  assert.equal(normalizeHammerLifetimeDispatchCeiling(1), 1);
  assert.equal(normalizeHammerLifetimeDispatchCeiling(3), 3);
  assert.equal(normalizeHammerLifetimeDispatchCeiling(0), 0);
  assert.equal(normalizeHammerLifetimeDispatchCeiling('nope'), HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES);

  assert.equal(
    evaluateHammerRetryCap(
      { jobKey: 'job', lifetimeAttemptCount: 1 },
      { jobKey: 'fresh', headSha: 'h', lifetimeDispatchCeiling: 1 },
    ).capExhausted,
    true,
  );
  assert.equal(
    evaluateHammerRetryCap(
      { jobKey: 'job', lifetimeAttemptCount: 2 },
      { jobKey: 'fresh', headSha: 'h', lifetimeDispatchCeiling: 3 },
    ).capExhausted,
    false,
  );
  assert.equal(
    evaluateHammerRetryCap(
      null,
      { jobKey: 'job', headSha: 'h', lifetimeDispatchCeiling: 0 },
    ).capExhausted,
    true,
  );
});

test('evaluateHammerRetryCap resets for a genuinely fresh review head', () => {
  const decision = evaluateHammerRetryCap(
    { jobKey: REVIEWED_HEAD, attemptCount: 2, suppressed: true },
    {
      jobKey: 'b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1',
      headSha: 'newhead',
      lifetimeDispatchCeiling: 3,
    },
  );
  assert.equal(decision.jobKeyChanged, true);
  assert.equal(decision.priorAttemptCount, 0);
  assert.equal(decision.alreadySuppressed, false);
  assert.equal(decision.capExhausted, false);
});

test('lifetime ceiling trips across fresh-review resets (the runaway loop-breaker)', (t) => {
  // Reproduces the 2026-07-06 runaway: each hammer dispatch earns a FRESH
  // adversarial review on the moved head, so the jobKey advances every cycle and
  // the per-series cap keeps resetting — but the lifetime ceiling must not.
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-lifetime-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: 4242 };

  for (let i = 1; i <= HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES; i += 1) {
    const decision = evaluateHammerRetryCap(
      readHammerRetryCapLedger(rootDir, identity),
      { jobKey: `job-${i}`, headSha: `head-${i}` },
    );
    assert.equal(decision.jobKeyChanged, i > 1, `dispatch ${i} jobKeyChanged`);
    assert.equal(decision.priorAttemptCount, 0, `dispatch ${i} per-series keeps resetting`);
    assert.equal(decision.capExhausted, false, `dispatch ${i} should be allowed`);
    const doc = recordHammerRetryDispatch(rootDir, identity, {
      jobKey: `job-${i}`,
      headSha: `head-${i}`,
    });
    assert.equal(doc.lifetimeAttemptCount, i, `dispatch ${i} accumulates lifetime`);
    assert.equal(doc.attemptCount, 1, `dispatch ${i} per-series stays at 1 under churn`);
  }

  // The next dispatch is still a fresh review head (would reset the series) but is
  // now blocked by the lifetime ceiling.
  const blocked = evaluateHammerRetryCap(
    readHammerRetryCapLedger(rootDir, identity),
    { jobKey: 'job-final', headSha: 'head-final' },
  );
  assert.equal(blocked.jobKeyChanged, true);
  assert.equal(blocked.lifetimeCapExhausted, true);
  assert.equal(blocked.capExhausted, true);
});

test('target remediation SHA re-drive cap trips across fresh-review resets', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-target-sha-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: 3830 };
  const targetSha = '25d536cc25d536cc25d536cc25d536cc25d536cc';

  for (let i = 1; i <= HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i += 1) {
    const decision = evaluateHammerRetryCap(
      readHammerRetryCapLedger(rootDir, identity),
      { jobKey: `fresh-review-${i}`, headSha: targetSha },
    );
    assert.equal(decision.jobKeyChanged, i > 1, `dispatch ${i} job key can reset`);
    assert.equal(decision.priorTargetAttemptCount, i - 1, `dispatch ${i} target attempts accumulate`);
    assert.equal(decision.targetRedriveCapExhausted, false);
    recordHammerRetryDispatch(rootDir, identity, {
      jobKey: `fresh-review-${i}`,
      headSha: targetSha,
      now: `2026-07-17T12:0${i}:00Z`,
    });
  }

  const blocked = evaluateHammerRetryCap(
    readHammerRetryCapLedger(rootDir, identity),
    { jobKey: 'fresh-review-final', headSha: targetSha },
  );
  assert.equal(blocked.jobKeyChanged, true);
  assert.equal(blocked.targetRedriveCapExhausted, true);
  assert.equal(blocked.capExhausted, true);
  assert.equal(blocked.priorTargetAttemptCount, HAMMER_RETRY_CAP_TOTAL_DISPATCHES);
});

test('lifetime suppression is immune to the fresh-review reset', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-lifetime-supp-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: 4243 };

  const suppressed = markHammerRetryCapExhausted(rootDir, identity, {
    jobKey: 'jobX',
    headSha: 'headX',
    attemptCount: 2,
    lifetime: true,
    now: '2026-07-06T00:00:00Z',
  });
  assert.equal(suppressed.lifetimeSuppressed, true);
  assert.equal(suppressed.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);

  // A genuinely fresh review head clears the PER-SERIES suppression but the
  // lifetime suppression HOLDS — the loop cannot be re-armed by a new review.
  const afterFreshReview = evaluateHammerRetryCap(
    readHammerRetryCapLedger(rootDir, identity),
    { jobKey: 'totally-new-review-head', headSha: 'newhead' },
  );
  assert.equal(afterFreshReview.jobKeyChanged, true);
  assert.equal(afterFreshReview.alreadySuppressed, false);
  assert.equal(afterFreshReview.lifetimeAlreadySuppressed, true);
  assert.equal(afterFreshReview.capExhausted, true);
});

test('suppressed lifetime ledger does not inherit target attempts across pushed heads', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-lifetime-head-reset-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: 4244 };

  markHammerRetryCapExhausted(rootDir, identity, {
    jobKey: 'old-review-head',
    headSha: 'old-target-head',
    attemptCount: HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
    lifetime: true,
    now: '2026-07-06T00:00:00Z',
  });
  const bumpedWhileSuppressed = markHammerRetryCapExhausted(rootDir, identity, {
    jobKey: 'old-review-head',
    headSha: 'new-target-head',
    attemptCount: HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
    lifetime: true,
    now: '2026-07-06T00:01:00Z',
  });

  assert.equal(bumpedWhileSuppressed.targetRemediationSha, 'new-target-head');
  assert.equal(bumpedWhileSuppressed.targetAttemptCount, 0);
  assert.equal(bumpedWhileSuppressed.targetSuppressed, false);
  assert.equal(bumpedWhileSuppressed.lifetimeSuppressed, true);
  assert.equal(bumpedWhileSuppressed.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);

  const afterOperatorClearsLifetime = {
    ...readHammerRetryCapLedger(rootDir, identity),
    lifetimeSuppressed: false,
    suppressed: false,
    suppressionState: null,
  };
  const freshTargetDecision = evaluateHammerRetryCap(afterOperatorClearsLifetime, {
    jobKey: 'old-review-head',
    headSha: 'new-target-head',
  });
  assert.equal(freshTargetDecision.priorTargetAttemptCount, 0);
  assert.equal(freshTargetDecision.targetRedriveCapExhausted, false);
});

test('a non-finite lifetimeAttemptCount fails CLOSED (no silent NaN bypass)', () => {
  // An operator hand-editing the ledger to a non-numeric truthy value must not
  // re-arm the loop by making `NaN > ceiling` evaluate false.
  for (const corrupt of ['foo', 'NaN', {}, Infinity]) {
    const decision = evaluateHammerRetryCap(
      { jobKey: 'jobY', lifetimeAttemptCount: corrupt },
      { jobKey: 'jobY', headSha: 'headY' },
    );
    assert.equal(
      decision.capExhausted,
      true,
      `corrupt lifetimeAttemptCount ${JSON.stringify(corrupt)} must fail closed`,
    );
    assert.equal(decision.lifetimeCapExhausted, true);
  }
  // A valid numeric value is unaffected.
  const ok = evaluateHammerRetryCap(
    { jobKey: 'jobY', lifetimeAttemptCount: 1 },
    { jobKey: 'jobY', headSha: 'headY' },
  );
  assert.equal(ok.capExhausted, false);
});

test('hammer retry cap ledger round-trips and corrupt ledgers fail closed', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-unit-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER };

  const afterFirst = recordHammerRetryDispatch(rootDir, identity, {
    jobKey: REVIEWED_HEAD,
    headSha: 'h1',
    now: '2026-07-05T00:00:00Z',
  });
  assert.equal(afterFirst.attemptCount, 1);

  const afterSecond = recordHammerRetryDispatch(rootDir, identity, {
    jobKey: REVIEWED_HEAD,
    headSha: 'h2',
    now: '2026-07-05T00:05:00Z',
  });
  assert.equal(afterSecond.attemptCount, 2);
  assert.deepEqual(afterSecond.dispatchHeads, ['h1', 'h2']);

  const suppressed = markHammerRetryCapExhausted(rootDir, identity, {
    jobKey: REVIEWED_HEAD,
    headSha: 'h3',
    attemptCount: 2,
    alertEmitted: true,
    now: '2026-07-05T00:10:00Z',
  });
  assert.equal(suppressed.suppressed, true);
  assert.equal(suppressed.suppressionState, HAMMER_RETRY_CAP_SUPPRESSION_STATE);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).alertedAt, '2026-07-05T00:10:00Z');

  const corruptRoot = mkdtempSync(join(tmpdir(), 'hammer-cap-corrupt-'));
  t.after(() => rmSync(corruptRoot, { recursive: true, force: true }));
  const corruptPath = hammerRetryCapFilePath(corruptRoot, identity);
  mkdirSync(dirname(corruptPath), { recursive: true });
  writeFileSync(corruptPath, '{ "attemptCount": 2, "jobKey":', 'utf8');
  const corrupt = readHammerRetryCapLedger(corruptRoot, identity, { logger: { warn() {} } });
  assert.equal(corrupt?.__corrupt, true);
  assert.equal(
    evaluateHammerRetryCap(corrupt, { jobKey: REVIEWED_HEAD, headSha: 'h1' }).capExhausted,
    true,
  );
});

test('maybeDispatchAmaCloser records confirmed hammer launches in the retry-cap ledger', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-integration-record-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const deps = hammerDispatchDeps();

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...deps,
  });

  assert.equal(result.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
  const workerId = deps.execCalls[0].args[deps.execCalls[0].args.indexOf('--worker-id') + 1];
  assert.match(workerId, new RegExp(`^${REVIEWED_HAMMER_WORKER_ID}-[a-f0-9]{12}$`));
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.jobKey, REVIEWED_HEAD);
  assert.equal(ledger.attemptCount, 1);
  assert.deepEqual(ledger.dispatchHeads, [REVIEWED_HEAD]);
  const record = readAmaCloserDispatchRecord(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
  });
  assert.equal(record.workerId, workerId);
});

test('maybeDispatchAmaCloser dispatches comment-only terminal unknown non-blocking findings after grace', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-comment-only-unknown-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const deps = hammerDispatchDeps();

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: {
        nonBlockingFindingState: 'unknown',
        nonBlockingFindingCount: null,
      },
      prMetadata: {
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        settledCommentOnlyTerminalMs: 60_000,
        commentOnlyTerminalGraceMs: 1_000,
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.jobKey, REVIEWED_HEAD);
  assert.equal(ledger.attemptCount, 1);
});

test('maybeDispatchAmaCloser takes a green descendant after comment-only final remediation', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-comment-only-final-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { nonBlockingFindingCount: 1, commentOnlyFinalRoundPush: true },
      prMetadata: {
        headSha: 'a'.repeat(40),
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: { commentOnlyFinalRoundResume: true },
    }),
    ...deps,
  });
  assert.equal(result.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
});

test('maybeDispatchAmaCloser dispatches clean comment-only terminal verdict-only misses after grace', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-comment-only-clean-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const deps = hammerDispatchDeps();

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: {
        verdict: 'commented',
      },
      prMetadata: {
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        settledCommentOnlyTerminalMs: 60_000,
        commentOnlyTerminalGraceMs: 1_000,
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.jobKey, REVIEWED_HEAD);
  assert.equal(ledger.attemptCount, 1);
});

test('per-head redispatch budget resets on new head before lifetime ceiling', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-per-head-reset-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const oldHead = 'old-head-exhausted';
  const oldRecordPath = amaCloserDispatchFilePath(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: oldHead,
  });
  mkdirSync(dirname(oldRecordPath), { recursive: true });
  writeFileSync(oldRecordPath, `${JSON.stringify({
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: oldHead,
    workerClass: 'hammer',
    state: 'dispatch-failed',
    retryCount: AMA_CLOSER_REDISPATCH_BOUND,
  })}\n`);

  const blockedOldHead = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      prMetadata: { headSha: oldHead },
      reviewState: { headSha: oldHead },
      dispatchContext: { reviewedSha: oldHead, targetRemediationSha: oldHead, dispatchRecordHeadSha: oldHead },
    }),
    ...hammerDispatchDeps(),
  });
  assert.equal(blockedOldHead.dispatched, false);
  assert.equal(blockedOldHead.reason, 'dispatch-retry-exhausted');

  const deps = hammerDispatchDeps();
  const newHead = 'new-head-before-lifetime';
  const dispatchedNewHead = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      prMetadata: { headSha: newHead },
      reviewState: { headSha: newHead },
      dispatchContext: { reviewedSha: newHead, targetRemediationSha: newHead, dispatchRecordHeadSha: newHead },
    }),
    ...deps,
  });
  assert.equal(dispatchedNewHead.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
  assert.equal(
    readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER }).lifetimeAttemptCount,
    1,
  );
});

test('exhausted final-hammer path counts lifetime dispatches across heads and trips default ceiling at 6', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-exhaustion-path-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const alertCalls = [];
  const deps = hammerDispatchDeps({
    deliverAlertImpl: async (text, opts) => {
      alertCalls.push({ text, opts });
    },
  });

  for (let i = 1; i <= HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES; i += 1) {
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { reviewCycleExhausted: true, headSha: `job-${i}` },
        prMetadata: { headSha: `head-${i}`, mergeableState: 'DIRTY' },
        dispatchContext: {
          reviewedSha: `job-${i}`,
          targetRemediationSha: `head-${i}`,
          dispatchRecordHeadSha: `job-${i}`,
          allowStaleReviewHeadHammerResume: true,
          dispatchedAt: `2026-07-06T12:${String(i).padStart(2, '0')}:00Z`,
        },
      }),
      ...deps,
    });
    assert.equal(result.dispatched, true, `dispatch ${i} should be allowed`);
    updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER,
      headSha: `head-${i}` }, (record) => ({ ...record,
      state: 'failed-without-merge', lastObservedStatus: 'failed' }));
  }
  const blocked = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true, headSha: 'job-7' },
      prMetadata: { headSha: 'head-7', mergeableState: 'DIRTY' },
      dispatchContext: {
        reviewedSha: 'job-7',
        targetRemediationSha: 'head-7',
        dispatchRecordHeadSha: 'job-7',
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:07:00Z',
      },
    }),
    ...deps,
  });

  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(blocked.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);
  assert.equal(deps.execCalls.length, HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES);
  assert.equal(alertCalls.length, 1);
  assert.equal(alertCalls[0].opts.event, 'hammer_lifetime_ceiling_reached');
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(
    ledger.lifetimeAttemptCount,
    HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES,
    'ledger equals the actual terminal-remediation launches',
  );
  assert.equal(ledger.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);
});

test('target remediation SHA cap pages exactly once per PR and target SHA', async (t) => {
  _resetHammerRetryCapAlertDebounceForTests();
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-target-page-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const targetSha = '25d536cc25d536cc25d536cc25d536cc25d536cc';
  for (let i = 1; i <= HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i += 1) {
    recordHammerRetryDispatch(rootDir, { repo: REPO, prNumber: PR_NUMBER }, {
      jobKey: `fresh-review-${i}`,
      headSha: targetSha,
      now: `2026-07-17T12:0${i}:00Z`,
    });
  }
  const alertCalls = [];
  const deps = hammerDispatchDeps({
    deliverAlertImpl: async (text, opts) => {
      alertCalls.push({ text, opts });
    },
  });

  for (let i = 0; i < 2; i += 1) {
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { reviewCycleExhausted: true, headSha: `fresh-review-blocked-${i}` },
        prMetadata: { headSha: targetSha, mergeableState: 'DIRTY' },
        dispatchContext: {
          reviewedSha: `fresh-review-blocked-${i}`,
          targetRemediationSha: targetSha,
          dispatchRecordHeadSha: `fresh-review-blocked-${i}`,
          allowStaleReviewHeadHammerResume: true,
          dispatchedAt: `2026-07-17T12:1${i}:00Z`,
        },
      }),
      ...deps,
    });
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'hammer-target-redrive-cap-exhausted');
    assert.equal(result.suppressionState, HAMMER_TARGET_REDRIVE_CAP_SUPPRESSION_STATE);
  }

  assert.equal(deps.execCalls.length, 0);
  assert.equal(alertCalls.length, 1);
  assert.equal(alertCalls[0].opts.event, 'ama_closer.hammer_target_redrive_cap_exhausted');
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.targetSuppressed, true);
  assert.equal(ledger.alertedAt, null);
  assert.equal(ledger.targetAlertedAt, '2026-07-17T12:10:00Z');

  markHammerRetryCapExhausted(rootDir, { repo: REPO, prNumber: PR_NUMBER }, {
    jobKey: 'fresh-review-blocked-2',
    headSha: targetSha,
    attemptCount: HAMMER_RETRY_CAP_TOTAL_DISPATCHES,
    target: true,
    alertEmitted: true,
    now: '2026-07-17T12:20:00Z',
  });
  assert.equal(
    readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER }).targetAlertedAt,
    '2026-07-17T12:10:00Z',
  );
  assert.equal(
    readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER }).alertedAt,
    null,
  );
});

test('per-series exhaustion reason wins when target cap exhausts concurrently', async (t) => {
  _resetHammerRetryCapAlertDebounceForTests();
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-series-over-target-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const targetSha = '25d536cc25d536cc25d536cc25d536cc25d536cc';
  for (let i = 1; i <= HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i += 1) {
    recordHammerRetryDispatch(rootDir, { repo: REPO, prNumber: PR_NUMBER }, {
      jobKey: REVIEWED_HEAD,
      headSha: targetSha,
      now: `2026-07-17T12:0${i}:00Z`,
    });
  }
  const alertCalls = [];
  const infoLogs = [];
  const deps = hammerDispatchDeps({
    deliverAlertImpl: async (text, opts) => {
      alertCalls.push({ text, opts });
    },
    logger: {
      log() {},
      info(line) { infoLogs.push(JSON.parse(line)); },
      warn() {},
      error() {},
    },
  });

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true, headSha: REVIEWED_HEAD },
      prMetadata: { headSha: targetSha, mergeableState: 'DIRTY' },
      dispatchContext: {
        reviewedSha: REVIEWED_HEAD,
        targetRemediationSha: targetSha,
        dispatchRecordHeadSha: REVIEWED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-17T12:10:00Z',
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'hammer-retry-cap-exhausted');
  assert.equal(result.suppressionState, HAMMER_RETRY_CAP_SUPPRESSION_STATE);
  assert.equal(alertCalls.length, 1);
  assert.equal(alertCalls[0].opts.event, 'ama_closer.hammer_retry_cap_exhausted');
  assert.match(alertCalls[0].text, /hammer-retry-cap-exhausted/);
  assert.equal(
    infoLogs.find((entry) => entry.event === 'ama_closer.hammer_retry_cap_exhausted')?.suppressionState,
    HAMMER_RETRY_CAP_SUPPRESSION_STATE,
  );
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.suppressionState, HAMMER_RETRY_CAP_SUPPRESSION_STATE);
  assert.equal(ledger.alertedAt, '2026-07-17T12:10:00Z');
  assert.equal(ledger.targetAlertedAt, null);
});

test('merged live target terminalizes closer record and lease without re-dispatch', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-merged-target-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const targetSha = '25d536cc25d536cc25d536cc25d536cc25d536cc';
  const deps = hammerDispatchDeps();

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true, headSha: targetSha },
      prMetadata: { headSha: targetSha, mergeableState: 'DIRTY' },
      dispatchContext: {
        reviewedSha: targetSha,
        targetRemediationSha: targetSha,
        dispatchRecordHeadSha: targetSha,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-17T12:00:00Z',
        livePrProbeImpl: async () => ({
          state: 'MERGED',
          headBranchExists: false,
          headRefName: 'stale/merged',
        }),
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'target-already-merged');
  assert.equal(deps.execCalls.length, 0);
  const record = readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: targetSha });
  assert.equal(record.state, 'completed');
  assert.equal(record.status, 'target-already-merged');
  assert.equal(record.lastObservedStatus, 'succeeded');
  assert.equal(record.terminalOutcome, 'succeeded');
  const lease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: targetSha });
  assert.equal(lease.status, AMA_CLOSER_LEASE_STATUS.TERMINAL);
  assert.equal(lease.terminalOutcome, 'succeeded');
});

test('merged live target leaves lease retryable when terminal record update fails', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-merged-target-write-fail-'));
  const dispatchDir = dirname(amaCloserDispatchFilePath(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
  }));
  t.after(() => {
    try {
      chmodSync(dispatchDir, 0o700);
    } catch {}
    rmSync(rootDir, { recursive: true, force: true });
  });
  const deps = hammerDispatchDeps();

  await assert.rejects(
    maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { reviewCycleExhausted: true, headSha: ADVANCED_HEAD },
        prMetadata: { headSha: ADVANCED_HEAD, mergeableState: 'DIRTY' },
        dispatchContext: {
          reviewedSha: ADVANCED_HEAD,
          targetRemediationSha: ADVANCED_HEAD,
          dispatchRecordHeadSha: ADVANCED_HEAD,
          allowStaleReviewHeadHammerResume: true,
          dispatchedAt: '2026-07-17T12:00:00Z',
          livePrProbeImpl: async () => {
            chmodSync(dispatchDir, 0o500);
            return {
              state: 'MERGED',
              headBranchExists: false,
              headRefName: 'stale/merged',
            };
          },
        },
      }),
      ...deps,
    }),
    /EACCES|EPERM/,
  );

  assert.equal(deps.execCalls.length, 0);
  const lease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(lease.status, AMA_CLOSER_LEASE_STATUS.PENDING);
  assert.equal(lease.terminalOutcome, null);
});

test('configured hammer lifetime ceiling disables hammer at 0 and controls dispatch at 1 and 3', async (t) => {
  const rootZero = mkdtempSync(join(tmpdir(), 'hammer-cap-cfg-zero-'));
  const rootOne = mkdtempSync(join(tmpdir(), 'hammer-cap-cfg-one-'));
  const rootThree = mkdtempSync(join(tmpdir(), 'hammer-cap-cfg-three-'));
  t.after(() => {
    rmSync(rootZero, { recursive: true, force: true });
    rmSync(rootOne, { recursive: true, force: true });
    rmSync(rootThree, { recursive: true, force: true });
  });

  const depsZero = hammerDispatchDeps();
  const disabledZero = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootZero, { cfg: { hammerLifetimeDispatchCeiling: 0 } }),
    ...depsZero,
  });
  assert.equal(disabledZero.dispatched, false);
  assert.equal(disabledZero.skipMergeAgent, false);
  assert.equal(disabledZero.reason, 'hammer-disabled');
  assert.equal(depsZero.execCalls.length, 0);
  assert.equal(readHammerRetryCapLedger(rootZero, { repo: REPO, prNumber: PR_NUMBER }), null);

  const depsOne = hammerDispatchDeps();
  const firstOne = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootOne, { cfg: { hammerLifetimeDispatchCeiling: 1 } }),
    ...depsOne,
  });
  const blockedOne = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootOne, {
      cfg: { hammerLifetimeDispatchCeiling: 1 },
      prMetadata: { headSha: 'fresh-job' },
      reviewState: { headSha: 'fresh-job' },
      dispatchContext: { reviewedSha: 'fresh-job', targetRemediationSha: 'fresh-job' },
    }),
    ...depsOne,
  });
  assert.equal(firstOne.dispatched, true);
  assert.equal(blockedOne.dispatched, false);
  assert.equal(blockedOne.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(depsOne.execCalls.length, 1);

  const depsThree = hammerDispatchDeps();
  for (let i = 1; i <= 3; i += 1) {
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootThree, {
        cfg: { hammerLifetimeDispatchCeiling: 3 },
        prMetadata: { headSha: `cfg-job-${i}` },
        reviewState: { headSha: `cfg-job-${i}` },
        dispatchContext: { reviewedSha: `cfg-job-${i}`, targetRemediationSha: `cfg-job-${i}` },
      }),
      ...depsThree,
    });
    assert.equal(result.dispatched, true, `dispatch ${i} should be allowed`);
    updateAmaCloserDispatchRecord(rootThree, { repo: REPO, prNumber: PR_NUMBER,
      headSha: `cfg-job-${i}` }, (record) => ({ ...record,
      state: 'failed-without-merge', lastObservedStatus: 'failed' }));
  }
  const blockedThree = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootThree, {
      cfg: { hammerLifetimeDispatchCeiling: 3 },
      prMetadata: { headSha: 'cfg-job-4' },
      reviewState: { headSha: 'cfg-job-4' },
      dispatchContext: { reviewedSha: 'cfg-job-4', targetRemediationSha: 'cfg-job-4' },
    }),
    ...depsThree,
  });
  assert.equal(blockedThree.dispatched, false);
  assert.equal(blockedThree.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(depsThree.execCalls.length, 3);
});

test('same validated HAM target head can recover until hammer cap is exhausted', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-same-head-dedup-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  recordHammerRetryDispatch(rootDir, { repo: REPO, prNumber: PR_NUMBER }, {
    jobKey: 'reviewed-before-ham',
    headSha: '52d98936',
  });
  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true, headSha: 'reviewed-after-ham' },
      prMetadata: { headSha: '52d98936', mergeableState: 'DIRTY' },
      dispatchContext: {
        reviewedSha: 'reviewed-after-ham',
        targetRemediationSha: '52d98936',
        dispatchRecordHeadSha: 'reviewed-after-ham',
        allowStaleReviewHeadHammerResume: true,
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.lifetimeAttemptCount, 2);
});

test('same-head terminal HAM remediation auto-merges when structural gates pass', async (t) => {
  const successRoot = mkdtempSync(join(tmpdir(), 'hammer-lease-success-'));
  t.after(() => rmSync(successRoot, { recursive: true, force: true }));

  const successDeps = hammerDispatchDeps();
  const first = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(successRoot),
    ...successDeps,
  });
  assert.equal(first.dispatched, true);
  const mergeCalls = [];
  const candidate = await fetchMergeAgentCandidate(REPO, PR_NUMBER, {
    guardStackedBaseImpl: async () => null,
    execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      const livePr = { title: 'Fix #7732 regression', body: 'Fix: #7732', headRefOid: REVIEWED_HEAD,
        state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: [],
        statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] };
      // Model gh --json: unrequested fields never reach the production candidate.
      const fields = args[args.indexOf('--json') + 1].split(',');
      return { stdout: JSON.stringify(Object.fromEntries(fields.map(field => [field, livePr[field]]))) };
    },
  });
  const successProbe = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(successRoot, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: {
        ...candidate,
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        baseBranch: 'main',
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions({
      reviewedHead: REVIEWED_HEAD,
      currentHead: REVIEWED_HEAD,
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
          mergeCalls.push(args);
          const bodyIndex = args.indexOf('--body');
          assert.notEqual(bodyIndex, -1);
          assert.match(args[bodyIndex + 1], /Closed-By: hammer \(adversarial-pipe-mode\)/);
          assert.match(args[bodyIndex + 1], /Fix: PR #7732/);
          assert.equal(args[args.indexOf('--subject') + 1], `Fix PR #7732 regression (#${PR_NUMBER})`);
          assert.deepEqual(args.slice(0, 8), [
            'pr', 'merge', String(PR_NUMBER), '--repo', REPO, '--squash', '--match-head-commit', REVIEWED_HEAD,
          ]);
          assert.equal(
            readAmaCloserLease(successRoot, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }).terminalOutcome,
            null,
            'lease must not be succeeded before gh merge returns success',
          );
          if (mergeCalls.length === 1) {
            const err = new Error('TLS handshake timeout');
            err.stderr = 'TLS handshake timeout';
            err.code = 1;
            throw err;
          }
          return { stdout: '', stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return { stdout: JSON.stringify({ mergeCommit: { oid: 'c'.repeat(40) } }), stderr: '' };
        }
        if (cmd === 'python3') {
          return { stdout: '', stderr: '' };
        }
        if (args[0] === 'worker' && args[1] === 'tear-down') {
          return { stdout: '', stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      fetchPullRequestRollupImpl: async () => ({
        state: 'OPEN',
        headSha: REVIEWED_HEAD,
        reviews: [{
          user: { login: 'lacey-claude-reviewer' },
          commit_id: REVIEWED_HEAD,
          submitted_at: '2026-07-06T12:00:00Z',
          state: 'CHANGES_REQUESTED',
          body: 'Auth path not threaded in src/auth.js.',
        }],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      }),
    }),
  });
  assert.equal(successProbe.reason, 'current-head-hammer-terminal-remediation-merged');
  assert.equal(successProbe.needsOperator, undefined);
  assert.equal(mergeCalls.length, 2);
  assert.equal(
    readAmaCloserLease(successRoot, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }).terminalOutcome,
    'succeeded',
  );
  const audit = readAmaAuditEntry(join(successRoot, 'hq-root'), REPO, PR_NUMBER, REVIEWED_HEAD);
  assert.equal(audit.status, 'succeeded');
  assert.equal(audit.closureAuthority, 'ham-terminal-remediation');
  assert.equal(audit.closedBy, 'hammer');
  assert.match(audit.closeTrailers, /Closed-By: hammer \(adversarial-pipe-mode\)/);
  const dispatchRecord = readAmaCloserDispatchRecord(successRoot, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
  });
  assert.equal(dispatchRecord.closureAuthority, 'ham-terminal-remediation');
});

test('strict findings on a validated terminal hammer head enroll one successor without merging or relaunching', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-strict-terminal-findings-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const initial = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps() });
  assert.equal(initial.dispatched, true);

  const reviewBody = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Synthetic finding\n\n## Verdict\nComment only';
  const args = hammerDispatchArgs(rootDir, {
    reviewState: { nonBlockingFindingCount: 1 },
    prMetadata: { statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
    dispatchContext: { baseBranch: 'main', dispatchedAt: '2026-07-06T12:02:00Z',
      dispatchReason: 'exhausted-final-hammer', settledReview: { reviewBody } },
  });
  let enrollments = 0;
  const deps = hammerDispatchDeps({
    fetchPullRequestRollupImpl: async () => ({
      state: 'OPEN', headSha: REVIEWED_HEAD, mergeable: 'MERGEABLE',
      comments: [{ author: 'hammer-worker',
        body: `${HAM_TERMINAL_REMEDIATION_AUDIT_MARKER}\nHAM-Terminal-Remediation-Head: ${REVIEWED_HEAD}\nMerge: not performed` }],
    }),
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: '{"status":"succeeded"}' };
      assert.ok(argv[0] !== 'dispatch' && argv[1] !== 'merge', `unexpected mutation: ${argv.join(' ')}`);
      return { stdout: '{}' };
    },
    attemptDaemonCleanMergeImpl: async () => assert.fail('the daemon must not own strict final findings'),
    settleCloserSuccessorImpl: async input => {
      const { settleCloserSuccessor } = await import('../src/ama/closer-successor.mjs');
      return settleCloserSuccessor({ ...input, handoffImpl: async () => {
        enrollments++;
        return { remediation: { jobId: 'fixture-successor' } };
      } });
    },
  });
  for (let pass = 0; pass < 2; pass++) {
    const result = await maybeDispatchAmaCloser({ ...args, ...deps,
      options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: REVIEWED_HEAD }) });
    assert.equal(result.dispatched, false, JSON.stringify(result));
    assert.equal(result.successor?.successorJobId, 'fixture-successor',
      `pass ${pass + 1}: ${result.reason}, ${readClosureNextAction(result)?.decision.row}`);
    assert.equal(readClosureNextAction(result)?.decision.action, 'hammer');
  }
  assert.equal(enrollments, 1);
});

test('strict exact-head spent successor fallback relaunches once and pages once at the retry cap', async t => {
  _resetHammerRetryCapAlertDebounceForTests();
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-strict-fallback-cap-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let launches = 0, fallbacks = 0;
  const alerts = [];
  const deps = hammerDispatchDeps({
    fetchPullRequestRollupImpl: async () => ({
      state: 'OPEN', headSha: REVIEWED_HEAD, mergeable: 'MERGEABLE',
      comments: [{ author: 'hammer-worker',
        body: `${HAM_TERMINAL_REMEDIATION_AUDIT_MARKER}\nHAM-Terminal-Remediation-Head: ${REVIEWED_HEAD}\nMerge: not performed` }],
    }),
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: '{"status":"succeeded"}' };
      if (argv[0] === 'dispatch' && argv[1] === '--priority') {
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`,
          launchRequestId: `lrq_fallback_${++launches}`, dispatchId: `dispatch_fallback_${launches}` }) };
      }
      assert.ok(!argv.includes('merge'), 'strict exact-head findings cannot merge');
      return { stdout: '{}' };
    },
    deliverAlertImpl: async (...args) => { alerts.push(args); },
    attemptDaemonCleanMergeImpl: () => assert.fail('strict findings cannot use the daemon'),
    settleCloserSuccessorImpl: async input => {
      const { settleCloserSuccessor } = await import('../src/ama/closer-successor.mjs');
      return settleCloserSuccessor({ ...input, handoffImpl: async () => {
        fallbacks++;
        return { action: 'fallback', reason: 'final-fix-all-spent' };
      } });
    },
  });
  const reviewBody = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Synthetic finding\n\n## Verdict\nComment only';
  const results = [];
  for (let pass = 0; pass < 5; pass++) {
    const before = launches;
    results.push(await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { nonBlockingFindingCount: 1 },
        prMetadata: { statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
        dispatchContext: { baseBranch: 'main', dispatchedAt: `2026-07-06T12:0${pass}:00Z`,
          dispatchReason: 'exhausted-final-hammer', settledReview: { reviewBody } },
      }),
      options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: REVIEWED_HEAD }),
      ...deps,
    }));
    assert.ok(launches - before <= 1, 'at most one launch in each closure pass');
  }
  assert.equal(fallbacks, 1, 'same-head retries reuse the spent final-fix-all result');
  assert.equal(launches, HAMMER_RETRY_CAP_TOTAL_DISPATCHES);
  assert.deepEqual(results.map(result => result.dispatched), [true, true, false, false, false]);
  assert.equal(results.at(-1).needsOperator, true);
  assert.equal(results.at(-1).reason, 'hammer-retry-cap-exhausted');
  assert.equal(alerts.length, 1, JSON.stringify(alerts));
  assert.equal(readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER }).attemptCount,
    HAMMER_RETRY_CAP_TOTAL_DISPATCHES);
});

test('same-head terminal HAM remediation leaves terminal breadcrumb when merge signal emission fails', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-merge-signal-failed-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

  const first = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps(),
  });
  assert.equal(first.dispatched, true);

  const calls = [];
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: {
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        baseBranch: 'main',
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions({
      reviewedHead: REVIEWED_HEAD,
      currentHead: REVIEWED_HEAD,
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        calls.push({ cmd, args });
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
          return { stdout: '', stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return { stdout: JSON.stringify({ mergeCommit: { oid: 'd'.repeat(40) } }), stderr: '' };
        }
        if (args[0] === 'build-completions' && args[1] === 'record-merge') {
          throw new Error('database is locked');
        }
        if (args[0] === 'worker' && args[1] === 'tear-down') {
          throw new Error('worker teardown should not run before merge signal succeeds');
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      fetchPullRequestRollupImpl: async () => ({
        state: 'OPEN',
        headSha: REVIEWED_HEAD,
        reviews: [{
          user: { login: 'lacey-claude-reviewer' },
          commit_id: REVIEWED_HEAD,
          submitted_at: '2026-07-06T12:00:00Z',
          state: 'CHANGES_REQUESTED',
          body: 'Auth path not threaded in src/auth.js.',
        }],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      }),
    }),
  });

  assert.equal(result.reason, 'existing-dispatch-succeeded');
  assert.equal(
    readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }).terminalOutcome,
    'succeeded',
  );
  assert.equal(calls.some((call) => call.args[0] === 'build-completions' && call.args[1] === 'record-merge'), true);
  const dispatchRecord = readAmaCloserDispatchRecord(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
  });
  assert.equal(dispatchRecord.lastError, 'git-merge-signal-emit-failed');
  assert.equal(dispatchRecord.closureAuthority, 'ham-terminal-remediation');
});

test('same-head terminal HAM remediation passes canonical live gate shape to daemon merge', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-live-gate-contract-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

  const first = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps(),
  });
  assert.equal(first.dispatched, true);

  let observedLiveGate = null;
  let observedRequiredCheckContexts = null;
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      cfg: {
        enabled: true,
        workerClass: 'hammer',
        mergeMethod: 'squash',
        eligibility: {
          riskClasses: ['low'],
          highRiskRequiresTwoKey: false,
        },
        branchProtection: { required: false },
        getMergeAuthorityConfig() {
          return { requiredCheckContexts: ['ci/lint', 'ci/test'] };
        },
      },
      reviewState: { reviewCycleExhausted: true },
      prMetadata: {
        state: 'OPEN',
        mergeable: 'UNKNOWN',
        mergeableState: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        baseBranch: 'main',
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions({
      reviewedHead: REVIEWED_HEAD,
      currentHead: REVIEWED_HEAD,
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        if (cmd === 'python3') {
          return { stdout: '', stderr: '' };
        }
        if (args[0] === 'worker' && args[1] === 'tear-down') {
          return { stdout: '', stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      attemptDaemonCleanMergeImpl: async ({ liveGate, requiredCheckContexts }) => {
        observedLiveGate = liveGate;
        observedRequiredCheckContexts = requiredCheckContexts;
        return { disposition: 'merged', reason: 'merged', merged: true, mergeCommitSha: 'e'.repeat(40) };
      },
    }),
  });

  assert.equal(result.reason, 'current-head-hammer-terminal-remediation-merged');
  assert.deepEqual(observedLiveGate, {
    terminalReviewProof: { ok: true },
    primaryChange: primaryChangeFixture(REVIEWED_HEAD),
    requirePrimaryChange: true,
    strictNonBlockingRemediation: true,
    candidateHead: REVIEWED_HEAD,
    requiredChecks: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    prState: 'OPEN',
    merged: false,
    labels: [],
    branchProtectionRequiredContexts: [],
  });
  assert.deepEqual(observedRequiredCheckContexts, ['ci/lint', 'ci/test']);
});

test('same-head terminal HAM operator veto reaches initial and live gates without acquiring a merge lease', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-operator-live-gate-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  assert.equal((await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps(),
  })).dispatched, true);
  let checked = false;
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      cfg: { operatorLogins: ['fixture-operator'] },
      prMetadata: { state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
        statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
      dispatchContext: { baseBranch: 'main', dispatchedAt: '2026-07-06T12:02:00Z' },
    }),
    options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: REVIEWED_HEAD }),
    ...hammerDispatchDeps({
      execFileImpl: async (_cmd, args) => args[0] === 'dispatch' && args[1] === 'status'
        ? { stdout: '{"status":"succeeded"}', stderr: '' } : { stdout: '{}', stderr: '' },
      fetchPullRequestRollupImpl: async () => ({ state: 'OPEN', headSha: REVIEWED_HEAD, reviews: [{
        user: { login: 'fixture-operator' }, id: 14, state: 'CHANGES_REQUESTED',
        commit_id: ADVANCED_HEAD, submitted_at: '2026-07-06T12:00:00Z',
      }] }),
      acquireMergeLeaseImpl: () => assert.fail('veto must precede lease acquisition'),
      attemptDaemonCleanMergeImpl: async options => {
        assert.equal(options.liveGate.terminalReviewProof.reason, 'operator-review-changes-requested');
        assert.deepEqual((await options.fetchLiveGateImpl()).terminalReviewProof, options.liveGate.terminalReviewProof);
        checked = true;
        return attemptDaemonCleanMerge(options);
      },
    }),
  });
  assert.equal(checked, true, JSON.stringify(result));
  assert.equal(result.recoveryWait, true);
  assert.equal(result.retryAfterMs, 300_000);
  assert.equal(result.skipMergeAgent, true);
});

test('same-head terminal HAM preflight read failures defer and non-open snapshots retain normal state handling', async t => {
  for (const state of ['unavailable', 'CLOSED', 'MERGED', 'OPEN']) {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-preflight-read-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    assert.equal((await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps(),
    })).dispatched, true);
    let reads = 0;
    let checked = false;
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        cfg: { branchProtection: { required: false } },
        prMetadata: { statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ] },
        dispatchContext: { baseBranch: 'main', dispatchedAt: '2026-07-06T12:02:00Z' },
      }),
      options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: REVIEWED_HEAD }),
      ...hammerDispatchDeps({
        execFileImpl: async (_cmd, args) => args[0] === 'dispatch' && args[1] === 'status'
          ? { stdout: '{"status":"succeeded"}', stderr: '' } : { stdout: '{}', stderr: '' },
        fetchPullRequestRollupImpl: async () => {
          reads++;
          if (state === 'unavailable') throw new Error('GraphQL transport failed');
          return { state, headSha: REVIEWED_HEAD, reviews: [], comments: [] };
        },
        acquireMergeLeaseImpl: () => assert.fail('refusal must precede merge lease'),
        attemptDaemonCleanMergeImpl: async options => {
          checked = true;
          if (state === 'unavailable') {
            assert.equal(options.liveGate.terminalReviewProof.reason, 'terminal-review-evidence-unavailable');
            return attemptDaemonCleanMerge(options);
          }
          assert.equal(options.liveGate.prState, state);
          assert.equal(options.liveGate.merged, state === 'MERGED');
          assert.deepEqual(options.liveGate.terminalReviewProof, state === 'OPEN' ? { ok: true } : null);
          const before = reads;
          assert.equal((await options.fetchLiveGateImpl()).prState, state);
          assert.equal(reads, before, 'first live gate reuses the preflight snapshot');
          await options.fetchLiveGateImpl();
          assert.equal(reads, before + 1, 'later gates fetch fresh evidence');
          return { disposition: 'not-taken', reason: 'fixture-observed' };
        },
      }),
    });
    assert.equal(checked, true, JSON.stringify(result));
    if (state === 'unavailable') {
      assert.equal(result.recoveryWait, true);
      assert.equal(result.retryAfterMs, 300_000);
      assert.equal(result.needsOperator, false);
    }
  }
});

test('same-head terminal HAM remediation records merged audit before nonfatal cleanup failure', async (t) => {
  const cleanupRoot = mkdtempSync(join(tmpdir(), 'hammer-cleanup-nonfatal-'));
  t.after(() => rmSync(cleanupRoot, { recursive: true, force: true }));

  const first = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(cleanupRoot),
    ...hammerDispatchDeps(),
  });
  assert.equal(first.dispatched, true);

  const cleanupProbe = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(cleanupRoot, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: {
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        baseBranch: 'main',
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions({
      reviewedHead: REVIEWED_HEAD,
      currentHead: REVIEWED_HEAD,
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
          return { stdout: '', stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return { stdout: JSON.stringify({ mergeCommit: { oid: 'f'.repeat(40) } }), stderr: '' };
        }
        if (cmd === 'python3') {
          return { stdout: '', stderr: '' };
        }
        if (args[0] === 'worker' && args[1] === 'tear-down') {
          const err = new Error('launchctl teardown failed');
          err.stderr = 'launchctl teardown failed';
          throw err;
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      fetchPullRequestRollupImpl: async () => ({
        state: 'OPEN',
        headSha: REVIEWED_HEAD,
        reviews: [{
          user: { login: 'lacey-claude-reviewer' },
          commit_id: REVIEWED_HEAD,
          submitted_at: '2026-07-06T12:00:00Z',
          state: 'CHANGES_REQUESTED',
          body: 'Auth path not threaded in src/auth.js.',
        }],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      }),
    }),
  });

  assert.equal(cleanupProbe.reason, 'current-head-hammer-terminal-remediation-merged');
  assert.equal(cleanupProbe.needsOperator, undefined);
  assert.equal(cleanupProbe.hammerCleanup.ok, false);
  assert.equal(cleanupProbe.hammerCleanup.nonFatal, true);
  assert.match(cleanupProbe.hammerCleanup.assertionError, /teardown failed/);
  const audit = readAmaAuditEntry(join(cleanupRoot, 'hq-root'), REPO, PR_NUMBER, REVIEWED_HEAD);
  assert.equal(audit.status, 'succeeded');
  assert.equal(audit.closureAuthority, 'ham-terminal-remediation');
});

test('same-head terminal HAM evidence cannot merge red CI or invent an operator hold', async (t) => {
  const failureRoot = mkdtempSync(join(tmpdir(), 'hammer-lease-failure-'));
  t.after(() => rmSync(failureRoot, { recursive: true, force: true }));
  const failureDeps = hammerDispatchDeps();
  const failedFirst = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(failureRoot),
    ...failureDeps,
  });
  assert.equal(failedFirst.dispatched, true);
  const mergeCalls = [];
  const failureProbe = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(failureRoot, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: {
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
        ],
      },
      dispatchContext: {
        baseBranch: 'main',
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions({
      reviewedHead: REVIEWED_HEAD,
      currentHead: REVIEWED_HEAD,
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
          mergeCalls.push(args);
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      fetchPullRequestRollupImpl: async () => ({
        state: 'OPEN',
        headSha: REVIEWED_HEAD,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
        ],
      }),
    }),
  });
  assert.equal(failureProbe.reason, 'existing-dispatch-succeeded');
  assert.notEqual(failureProbe.needsOperator, true);
  assert.equal(readClosureNextAction(failureProbe).decision.reason, 'ci-red-final');
  assert.equal(mergeCalls.length, 0);
  assert.equal(
    readAmaCloserLease(failureRoot, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }).terminalOutcome,
    null,
  );
});

test('same-head terminal HAM remediation parks for operator on head mismatch without merging', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-head-mismatch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const first = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps(),
  });
  assert.equal(first.dispatched, true);
  const mergeCalls = [];
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: {
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      dispatchContext: {
        baseBranch: 'main',
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions({
      reviewedHead: REVIEWED_HEAD,
      currentHead: REVIEWED_HEAD,
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
          mergeCalls.push(args);
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      fetchPullRequestRollupImpl: async () => ({
        state: 'OPEN',
        headSha: ADVANCED_HEAD,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      }),
    }),
  });
  assert.equal(result.reason, 'current-head-hammer-already-ran-needs-operator');
  assert.equal(result.needsOperator, true);
  assert.equal(mergeCalls.length, 0);
  assert.equal(
    readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }).terminalOutcome,
    null,
  );
});

test('succeeded old-head hammer dispatch ignores stale concurrent-writer error', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-head-advanced-'));
  let launchedArgs = null;
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_old_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/old-prompt.md',
    promptDir: '/tmp',
    hqRoot: join(rootDir, 'hq-root'),
    launchRequestId: 'lrq_old_head',
    dispatchId: 'dispatch_old_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'starting',
    lastError: 'force-with-lease refused: stale info',
  }));

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        targetRemediationSha: ADVANCED_HEAD,
        dispatchRecordHeadSha: REVIEWED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        launchedArgs = args;
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_new_head', launchRequestId: 'lrq_new_head' }), stderr: '' };
      },
    }),
  });

  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_new_head');
  const workerId = launchedArgs[launchedArgs.indexOf('--worker-id') + 1];
  assert.match(workerId, new RegExp(`^${ADVANCED_HAMMER_WORKER_ID}-[a-f0-9]{12}$`));
  const oldLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
  assert.equal(oldLease.status, AMA_CLOSER_LEASE_STATUS.TERMINAL);
  assert.equal(oldLease.terminalOutcome, 'failed-without-merge');
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.DISPATCHED);
  assert.equal(currentLease.lrqId, 'lrq_new_head');
  const oldRecord = readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
  assert.equal(oldRecord.headSha, REVIEWED_HEAD);
  assert.equal(oldRecord.launchRequestId, 'lrq_old_head');
  assert.equal(oldRecord.lastObservedStatus, 'failed');
  assert.equal(oldRecord.failure, 'no_work_done');
  // HAMBG-02: open PR, no no-merge audit for the current head.
  assert.equal(oldRecord.lastError, 'hammer-exited-without-close');
  assert.equal(oldRecord.outcome, 'hammer-exited-without-close');
  const currentRecord = readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentRecord.headSha, ADVANCED_HEAD);
  assert.equal(currentRecord.reviewedSha, REVIEWED_HEAD);
  assert.equal(currentRecord.launchRequestId, 'lrq_new_head');
  assert.equal(currentRecord.workerId, workerId);
  assert.equal(currentRecord.state, 'dispatched');
});

test('active target-head lease on head advance defers without overwriting old-head dispatch', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-target-active-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    watcherPid: process.pid,
    now: '2026-07-06T12:00:00Z',
  });

  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        targetRemediationSha: ADVANCED_HEAD,
        dispatchRecordHeadSha: REVIEWED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:00:30Z',
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'closer-lease-held-by-other-process');
  assert.equal(result.existingLease.headSha, ADVANCED_HEAD);
  assert.equal(deps.execCalls.length, 0);
  assert.equal(
    readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }),
    null,
  );
});

test('dead target-head pending lease is reconciled without dispatching over the captured owner', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-target-stale-pending-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    watcherPid: 999999,
    captureProcessImpl: () => null,
    now: '2026-07-06T12:00:00Z',
  });

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        targetRemediationSha: ADVANCED_HEAD,
        dispatchRecordHeadSha: REVIEWED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:01:00Z',
      },
    }),
    processKillImpl: () => {
      const err = new Error('missing process');
      err.code = 'ESRCH';
      throw err;
    },
    ...hammerDispatchDeps({
      execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'not-found' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_new_head', launchRequestId: 'lrq_new_head' }), stderr: '' };
      },
    }),
  });

  assert.equal(result.dispatched, false);
  assert.equal(readClosureNextAction(result).decision.reason, 'live-owner');
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease, null, 'the dead PID lease is reclaimed; this observation does not authorize a new dispatch');
});

test('terminal current-head hammer dispatch is not superseded after remediation advances the PR head', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-current-head-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_current_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/current-prompt.md',
    promptDir: '/tmp',
    hqRoot: join(rootDir, 'hq-root'),
    launchRequestId: 'lrq_current_head',
    dispatchId: 'dispatch_current_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'starting',
  }));

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    options: validHamTerminalRemediationOptions(),
    ...hammerDispatchDeps({
      execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
    }),
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'existing-dispatch-succeeded');
  assert.notEqual(result.needsOperator, true);
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.DISPATCHED);
  assert.equal(currentLease.terminalOutcome, null);
  const currentRecord = updateAmaCloserDispatchRecord(
    rootDir,
    { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD },
    (record) => record,
  );
  assert.equal(currentRecord.lastError, 'terminal-success-awaiting-audit-or-merged-signal');
});

test('fresh succeeded current-head hammer without HAM evidence is retried as a failure', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-success-audit-grace-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_current_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/current-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    launchRequestId: 'lrq_current_head',
    dispatchId: 'dispatch_current_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'starting',
  }));
  const execCalls = [];
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        hqRoot,
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    attemptDaemonCleanMergeImpl: async () => {
      throw new Error('unexpected daemon merge without verified HAM evidence');
    },
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        execCalls.push({ cmd, args });
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_retry', launchRequestId: 'lrq_retry' }), stderr: '' };
      },
    }),
    // A clean missing signal permits the ordinary bounded exit refund.
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: true, row: { repo: REPO, signal_kind: 'merged' } }),
  });

  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_retry');
  const statusCall = execCalls.find((call) => call.args[0] === 'dispatch' && call.args[1] === 'status');
  assert.ok(statusCall, 'existing dispatch status must be probed');
  assert.ok(statusCall.args.includes('--json'), 'status probe must request machine-readable output');
  assert.equal(execCalls.filter((call) => call.args[0] === 'dispatch').length, 2);
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.DISPATCHED);
  assert.equal(currentLease.lrqId, 'lrq_retry');
  const currentRecord = readAmaCloserDispatchRecord(
    rootDir,
    { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD },
  );
  assert.equal(currentRecord.launchRequestId, 'lrq_retry');
  assert.equal(currentRecord.retryCount, 2);
  assert.equal(currentRecord.lastObservedStatus, 'starting');
  assert.equal(currentRecord.lastError, null);
});

test('fresh succeeded current-head hammer trusts live open state over stale merged producer evidence', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-success-known-signal-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_current_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/current-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    launchRequestId: 'lrq_current_head',
    dispatchId: 'dispatch_current_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'starting',
  }));
  const execCalls = [];
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        hqRoot,
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    attemptDaemonCleanMergeImpl: async () => {
      throw new Error('unexpected daemon merge while releasing unproven terminal hold');
    },
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        execCalls.push({ cmd, args });
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_retry', launchRequestId: 'lrq_retry' }), stderr: '' };
      },
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
      readBuildCompletionProducerEvidenceImpl: () => ({
        ok: true,
        row: { signal_kind: 'merged', head_sha: ADVANCED_HEAD },
        target: 'ledger',
      }),
    }),
  });

  assert.equal(result.dispatched, true);
  assert.equal(result.dispatchId, 'dispatch_retry');
  assert.equal(result.launchRequestId, 'lrq_retry');
  const statusCall = execCalls.find((call) => call.args[0] === 'dispatch' && call.args[1] === 'status');
  assert.ok(statusCall, 'existing dispatch status must be probed');
  assert.ok(statusCall.args.includes('--json'), 'status probe must request machine-readable output');
  assert.equal(execCalls.filter((call) => call.args[0] === 'dispatch').length, 2);
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.DISPATCHED);
  assert.equal(currentLease.terminalOutcome, null);
  assert.equal(currentLease.lrqId, 'lrq_retry');
  const currentRecord = readAmaCloserDispatchRecord(
    rootDir,
    { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD },
  );
  assert.equal(currentRecord.launchRequestId, 'lrq_retry');
  assert.equal(currentRecord.retryCount, 2);
  assert.equal(currentRecord.lastObservedStatus, 'starting');
  assert.equal(currentRecord.lastError, null);
});

test('fresh succeeded hammer accepts a merged signal for its target head', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-success-direct-signal-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_current_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/current-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    launchRequestId: 'lrq_current_head',
    dispatchId: 'dispatch_current_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'starting',
  }));
  const execCalls = [];
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        hqRoot,
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    attemptDaemonCleanMergeImpl: async () => {
      throw new Error('unexpected daemon merge while releasing direct merged-signal hold');
    },
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        execCalls.push({ cmd, args });
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_retry', launchRequestId: 'lrq_retry' }), stderr: '' };
      },
      readBuildCompletionSignalForPrImpl: (args) => {
        assert.equal(args.repo, REPO);
        assert.equal(args.prNumber, PR_NUMBER);
        assert.equal(args.signalKind, 'merged');
        assert.equal(args.headSha, undefined, 'read PR-scoped rows so mismatches can be logged');
        return {
          ok: true,
          row: { repo: REPO, pr_number: PR_NUMBER, signal_kind: 'merged', head_sha: ADVANCED_HEAD },
          target: { repo: REPO, prNumber: PR_NUMBER },
        };
      },
      readBuildCompletionProducerEvidenceImpl: () => ({
        ok: false,
        reason: 'missing-build-completion-producer-evidence',
      }),
    }),
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'merged-signal-present');
  assert.equal(result.mergedSignalHeadShaMatchesReviewed, true);
  assert.equal(result.mergedSignalProducerHeadSha, ADVANCED_HEAD);
  assert.equal(result.dispatchId, 'dispatch_current_head');
  assert.equal(result.launchRequestId, 'lrq_current_head');
  assert.equal(execCalls.filter((call) => call.args[0] === 'dispatch').length, 0);
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.TERMINAL);
  assert.equal(currentLease.terminalOutcome, 'succeeded');
  assert.equal(currentLease.lrqId, 'lrq_current_head');
  const currentRecord = readAmaCloserDispatchRecord(
    rootDir,
    { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD },
  );
  assert.equal(currentRecord.launchRequestId, 'lrq_current_head');
  assert.equal(currentRecord.retryCount, 1);
  assert.equal(currentRecord.lastObservedStatus, 'succeeded');
  assert.equal(currentRecord.lastError, null);
});

test('terminal failed current-head hammer without HAM evidence is redispatched', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-terminal-failed-no-evidence-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_current_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.TERMINAL,
    terminalOutcome: 'failed-without-merge',
    now: '2026-07-06T12:31:00Z',
  });
  assert.equal(
    readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }).terminalOutcome,
    'failed-without-merge',
  );
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/current-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    launchRequestId: 'lrq_current_head',
    dispatchId: 'dispatch_current_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'unknown',
  }));
  const execCalls = [];
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        hqRoot,
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T13:05:00Z',
      },
    }),
    attemptDaemonCleanMergeImpl: async () => {
      throw new Error('unexpected daemon merge without verified HAM evidence');
    },
    ...hammerDispatchDeps({
      execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        execCalls.push({ cmd, args });
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_retry', launchRequestId: 'lrq_retry' }), stderr: '' };
      },
    }),
  });

  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_retry');
  const statusCall = execCalls.find((call) => call.args[0] === 'dispatch' && call.args[1] === 'status');
  assert.ok(statusCall, 'existing dispatch status must be probed');
  assert.ok(statusCall.args.includes('--json'), 'status probe must request machine-readable output');
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.DISPATCHED);
  assert.equal(currentLease.lrqId, 'lrq_retry');
  const currentRecord = readAmaCloserDispatchRecord(
    rootDir,
    { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD },
  );
  assert.equal(currentRecord.launchRequestId, 'lrq_retry');
  assert.equal(currentRecord.retryCount, 2);
  assert.equal(currentRecord.lastObservedStatus, 'starting');
});

test('current-head hammer dispatch ignores old-head audit terminal outcome while audit is pending', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-audit-current-head-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');
  writeAmaAuditEntry({
    hqRoot,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    now: '2026-07-06T12:00:00Z',
    attempt: { outcome: 'succeeded' },
  });
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_current_head',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: ADVANCED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/current-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    launchRequestId: 'lrq_current_head',
    dispatchId: 'dispatch_current_head',
    retryCount: 1,
    state: 'dispatched',
    lastObservedStatus: 'starting',
  }));

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { headSha: ADVANCED_HEAD },
      dispatchContext: {
        hqRoot,
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:02:00Z',
      },
    }),
    ...hammerDispatchDeps({
      execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] === 'status') {
          return { stdout: JSON.stringify({ status: 'running' }), stderr: '' };
        }
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'unexpected', launchRequestId: 'unexpected' }), stderr: '' };
      },
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
      readBuildCompletionProducerEvidenceImpl: () => ({
        ok: true,
        row: { signal_kind: 'merged', head_sha: ADVANCED_HEAD },
        target: { repo: REPO, prNumber: PR_NUMBER },
      }),
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running' } }),
    }),
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'existing-dispatch-running');
  const currentLease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD });
  assert.equal(currentLease.status, AMA_CLOSER_LEASE_STATUS.DISPATCHED);
  assert.equal(currentLease.terminalOutcome, null);
});

test('valid current-head HAM terminal remediation leaves red CI repair to the shared HAM decision', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-valid-ham-no-rehammer-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const deps = hammerDispatchDeps();

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: {
        reviewCycleExhausted: true,
      },
      prMetadata: {
        headSha: ADVANCED_HEAD,
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' },
        ],
      },
      dispatchContext: {
        targetRemediationSha: ADVANCED_HEAD,
        allowStaleReviewHeadHammerResume: true,
      },
    }),
    options: validHamTerminalRemediationOptions(),
    ...deps,
  });

  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(deps.execCalls.length, 1);
});

test('stale dispatched/null closer lease is terminalized instead of held forever', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-stale-dispatched-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  acquireAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_stale',
    now: '2026-07-06T12:00:00Z',
  });
  assert.equal(
    isReclaimableDispatchedAmaCloserLease(
      readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }),
      { now: new Date(Date.parse('2026-07-06T12:00:00Z') + AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS * 6 + 1).toISOString() },
    ),
    true,
  );

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      dispatchContext: {
        dispatchedAt: new Date(Date.parse('2026-07-06T12:00:00Z') + AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS * 6 + 1).toISOString(),
      },
    }),
    ...hammerDispatchDeps(),
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'stale-dispatched-lease-terminalized');
  assert.equal(result.existingLease.status, AMA_CLOSER_LEASE_STATUS.TERMINAL);
  assert.equal(result.existingLease.terminalOutcome, 'failed-without-merge');
  const lease = readAmaCloserLease(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
  assert.equal(lease.status, AMA_CLOSER_LEASE_STATUS.TERMINAL);
  assert.equal(lease.terminalOutcome, 'failed-without-merge');
});

test('AMAGAP-01: unknown dispatch status releases when ledger says LRQ is terminal failed', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-terminal-lrq-release-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const launchRequestStatusCalls = [];
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    state: 'dispatched',
    terminalLaunchStatus: 'failed',
    reconciledAt: 'old-launch',
    launchRequestId: 'lrq_terminal_failed',
    dispatchId: 'dispatch-terminal-failed',
    workerClass: 'hammer',
    lastObservedStatus: 'unknown',
    lastObservedAt: '2026-07-06T12:00:00Z',
    dispatchedAt: '2026-07-06T12:00:00Z',
  }));

  const deps = hammerDispatchDeps({
    execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      deps.execCalls.push({ cmd, args });
      if (args[0] === 'dispatch' && args[1] === 'status') {
        return { stdout: JSON.stringify({ status: 'unknown' }), stderr: '' };
      }
      if (args[0] === 'dispatch') {
        const intent = readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
        assert.equal(Object.hasOwn(intent, 'terminalLaunchStatus'), false);
        assert.equal(Object.hasOwn(intent, 'reconciledAt'), false);
        assert.throws(() => updateAmaCloserDispatchRecord(rootDir, intent, current => ({ ...current, terminalLaunchStatus: 'failed', reconciledAt: 'old-cli-write' })), /owned by another writer/);
      }
      return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'dispatch_retry', launchRequestId: 'lrq_retry' }), stderr: '' };
    },
    readLaunchRequestStatusImpl: async (args) => {
      launchRequestStatusCalls.push(args);
      return {
        ok: true,
        row: { launch_request_id: 'lrq_terminal_failed', status: 'failed' },
      };
    },
  });

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...deps,
  });

  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_retry');
  assert.equal(launchRequestStatusCalls.length, 2);
  assert.equal(launchRequestStatusCalls[0].launchRequestId, 'lrq_terminal_failed');
  const record = readAmaCloserDispatchRecord(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
  });
  assert.equal(record.launchRequestId, 'lrq_retry');
  assert.equal(record.lastObservedStatus, 'starting');
  assert.equal(Object.hasOwn(record, 'terminalLaunchStatus'), false);
  assert.equal(Object.hasOwn(record, 'reconciledAt'), false);
});

test('AMAGAP-01: unknown dispatch status parks when ledger requires operator triage', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-terminal-lrq-operator-triage-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  const launchRequestStatusCalls = [];
  acquireAmaCloserLease({
    rootDir,
    ...identity,
    watcherPid: 1234,
    captureProcessImpl: () => null,
    now: '2026-07-06T11:59:00Z',
  });
  updateAmaCloserLease({
    rootDir,
    ...identity,
    status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
    lrqId: 'lrq_operator_triage',
    now: '2026-07-06T12:00:00Z',
  });
  updateAmaCloserDispatchRecord(rootDir, identity, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    state: 'dispatched',
    launchRequestId: 'lrq_operator_triage',
    dispatchId: 'dispatch-operator-triage',
    workerClass: 'hammer',
    lastObservedStatus: 'unknown',
    lastObservedAt: '2026-07-06T12:00:00Z',
    dispatchedAt: '2026-07-06T12:00:00Z',
  }));

  const deps = hammerDispatchDeps({
    execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      deps.execCalls.push({ cmd, args });
      if (args[0] === 'dispatch' && args[1] === 'status') {
        return { stdout: JSON.stringify({ status: 'unknown' }), stderr: '' };
      }
      throw new Error(`unexpected redispatch: ${cmd} ${args.join(' ')}`);
    },
    readLaunchRequestStatusImpl: async (args) => {
      launchRequestStatusCalls.push(args);
      return {
        ok: true,
        row: { launch_request_id: 'lrq_operator_triage', status: 'operator_triage_required' },
      };
    },
  });

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'dispatch-status-operator-triage-required');
  assert.equal(result.skipMergeAgent, true);
  assert.equal(result.launchRequestId, 'lrq_operator_triage');
  assert.equal(launchRequestStatusCalls.length, 1);
  const record = readAmaCloserDispatchRecord(rootDir, identity);
  assert.equal(record.launchRequestId, 'lrq_operator_triage');
  assert.equal(record.lastObservedStatus, 'operator_triage_required');
  assert.equal(record.lastError, 'dispatch-status-unknown-terminal-lrq-operator_triage_required');
  assert.equal(isActiveAmaCloserDispatchRecord(record, { now: '2026-07-06T12:01:00Z' }), false);
  const lease = readAmaCloserLease(rootDir, identity);
  assert.equal(lease.status, AMA_CLOSER_LEASE_STATUS.TERMINAL);
  assert.equal(lease.terminalOutcome, 'deferred');
});

test('active AMA closer dispatches reserve their repo PR until terminal status', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-active-dispatches-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    state: 'dispatched',
    launchRequestId: 'lrq_active',
    dispatchId: 'dispatch-active',
    lastObservedStatus: 'starting',
    lastObservedAt: '2026-07-06T12:00:00Z',
    dispatchedAt: '2026-07-06T12:00:00Z',
  }));
  writeFileSync(
    join(dirname(amaCloserDispatchFilePath(rootDir, {
      repo: REPO,
      prNumber: PR_NUMBER,
      headSha: REVIEWED_HEAD,
    })), 'malformed-dispatch.json'),
    '{',
  );
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER + 1, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER + 1,
    headSha: ADVANCED_HEAD,
    state: 'dispatched',
    launchRequestId: 'lrq_failed',
    dispatchId: 'dispatch-failed',
    lastObservedStatus: 'failed',
    lastObservedAt: '2026-07-06T12:01:00Z',
    dispatchedAt: '2026-07-06T12:00:00Z',
  }));
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER + 2, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER + 2,
    headSha: ADVANCED_HEAD,
    state: 'dispatched',
    launchRequestId: 'lrq_succeeded',
    dispatchId: 'dispatch-succeeded',
    lastObservedStatus: 'succeeded',
    lastObservedAt: '2026-07-06T12:01:00Z',
    dispatchedAt: '2026-07-06T12:00:00Z',
  }));
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER + 3, headSha: ADVANCED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER + 3,
    headSha: ADVANCED_HEAD,
    state: 'no-dispatch',
    reason: 'not-eligible',
  }));

  const active = listActiveAmaCloserDispatches(rootDir, { now: '2026-07-06T12:02:00Z' });

  assert.deepEqual(
    active.map((record) => ({
      repo: record.repo,
      prNumber: record.prNumber,
      headSha: record.headSha,
      launchRequestId: record.launchRequestId,
    })),
    [{
      repo: REPO,
      prNumber: PR_NUMBER,
      headSha: REVIEWED_HEAD,
      launchRequestId: 'lrq_active',
    }],
  );
});

test('legacy keyless launch-only records retain the stale-record escape', () => {
  assert.equal(
    isActiveAmaCloserDispatchRecord(
      {
        repo: REPO,
        prNumber: PR_NUMBER,
        state: 'dispatching',
        lastAttemptedAt: '2026-07-06T12:00:00Z',
      },
      { now: '2026-07-06T12:01:00Z' },
    ),
    true,
  );
  assert.equal(
    isActiveAmaCloserDispatchRecord(
      {
        repo: REPO,
        prNumber: PR_NUMBER,
        state: 'dispatching',
        lastAttemptedAt: '2026-07-06T12:00:00Z',
      },
      { now: '2026-07-06T18:00:00Z' },
    ),
    false,
  );
  assert.equal(
    isActiveAmaCloserDispatchRecord(
      {
        repo: REPO,
        prNumber: PR_NUMBER,
        state: 'dispatching',
        lastAttemptedAt: 'not-a-date',
      },
      { now: '2026-07-06T12:01:00Z' },
    ),
    false,
  );
  assert.equal(
    isActiveAmaCloserDispatchRecord({
      repo: REPO,
      prNumber: PR_NUMBER,
      state: 'dispatched',
      lastObservedStatus: 'unknown',
    }),
    true,
  );
});

test('launch-only record stays active across a 600s retry window', () => {
  assert.ok(
    AMA_CLOSER_PENDING_LEASE_RECLAIM_AGE_MS > 30 * 60 * 1000,
    'the reclaim window must cover three 600s dispatch attempts plus retry overhead',
  );
  const record = {
    repo: REPO,
    prNumber: PR_NUMBER,
    state: 'dispatching',
    lastAttemptedAt: '2026-07-06T12:00:00Z',
    dispatchedAt: null,
    dispatchId: null,
    launchRequestId: null,
    lastError: null,
    dispatchTimeoutMs: 600_000,
  };
  assert.equal(
    isActiveAmaCloserDispatchRecord(record, { now: '2026-07-06T12:20:00Z' }),
    true,
    'a default AMA launch can still be inside its retry budget after twenty minutes',
  );
  assert.equal(
    isAmaCloserLaunchInProgress(record, { now: '2026-07-06T12:20:00Z' }),
    false,
  );
  assert.equal(
    isActiveAmaCloserDispatchRecord(record, { now: '2026-07-06T12:40:00Z' }),
    false,
  );
});

test('listing a launch and a running worker does not delete their leases', (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-list-read-only-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const now = '2026-07-06T12:20:00Z';
  for (const [prNumber, state, status, lastError] of [
    [PR_NUMBER, 'dispatching', null, null],
    [PR_NUMBER + 1, 'dispatched', 'running', 'transient status probe error'],
  ]) {
    const identity = { repo: REPO, prNumber, headSha: REVIEWED_HEAD };
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({
      ...identity, state, lastAttemptedAt: '2026-07-06T12:00:00Z',
      launchRequestId: state === 'dispatched' ? 'lrq_live' : null,
      lastObservedStatus: status, lastObservedAt: status ? now : null,
      lastError, dispatchTimeoutMs: 600_000,
    }));
    acquireAmaCloserLease({ rootDir, ...identity, watcherPid: process.pid,
      now: '2026-07-06T12:00:00Z' });
    if (state === 'dispatched') updateAmaCloserLease({ rootDir, ...identity,
      status: 'dispatched', lrqId: 'lrq_live', now });
  }
  assert.equal(listActiveAmaCloserDispatches(rootDir, { now }).length, 2);
  for (const prNumber of [PR_NUMBER, PR_NUMBER + 1]) {
    assert.ok(readAmaCloserLease(rootDir, { repo: REPO, prNumber, headSha: REVIEWED_HEAD }));
  }
});

test('stale dispatching record with reaped lease preserves unknown ownership and retry budget', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-stale-dispatching-no-lease-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: REVIEWED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/stale-prompt.md',
    promptDir: '/tmp',
    hqRoot: join(rootDir, 'hq-root'),
    retryCount: AMA_CLOSER_REDISPATCH_BOUND,
    state: 'dispatching',
    lastAttemptedAt: '2026-07-06T12:00:00Z',
    dispatchedAt: null,
    dispatchId: null,
    launchRequestId: null,
    lastObservedStatus: null,
    lastError: null,
  }));

  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      dispatchContext: {
        dispatchedAt: '2026-07-06T18:00:00Z',
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'existing-dispatch-unknown');
  assert.equal(deps.execCalls.length, 0, 'age and a missing lease cannot authorize another launch');
  const record = readAmaCloserDispatchRecord(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
  });
  assert.equal(record.state, 'dispatching');
  assert.equal(record.launchRequestId, null);
  assert.equal(record.retryCount, AMA_CLOSER_REDISPATCH_BOUND);
});

test('proven pre-submission interruption settles natively then retries through normal eligibility and caps', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-proven-no-launch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  const at = '2026-07-06T12:00:00Z';
  updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity,
    reviewedSha: REVIEWED_HEAD, targetRemediationSha: REVIEWED_HEAD, workerClass: 'hammer',
    state: 'dispatching', dispatchPhase: 'prepared', dispatchIdempotencyKey: 'ama-closer-old',
    lastAttemptedAt: at, retryCount: AMA_CLOSER_REDISPATCH_BOUND,
  }));
  acquireAmaCloserLease({ rootDir, ...identity, now: at, watcherPid: 12345,
    captureProcessImpl: () => null });
  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps,
    readIntentReceiptImpl: async () => ({ ok: true, rows: [] }),
    processKillImpl: () => { throw Object.assign(new Error('dead fixture owner'), { code: 'ESRCH' }); },
    // Pair synthetic death with synthetic scan evidence, including a ps row.
    processExecFileSyncImpl: () => '99 Thu Oct 22 10:18:18 2026 ps -axww -o pid= -o lstart= -o args=\n',
  });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  const record = readAmaCloserDispatchRecord(rootDir, identity);
  assert.equal(record.retryCount, AMA_CLOSER_REDISPATCH_BOUND);
  const launch = deps.execCalls.find(call => call.args[0] === 'dispatch' && call.args.includes('--worker-id'));
  assert.equal(launch.args[launch.args.indexOf('--idempotency-key') + 1], record.dispatchIdempotencyKey);
  assert.match(record.dispatchIdempotencyKey, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
});

test('aged branch-holder exhaustion record retries instead of pinning the closer forever', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-aged-branch-holder-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');

  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: REVIEWED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/branch-holder-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    retryCount: 0,
    branchHolderBlockCount: 3,
    state: 'dispatch-branch-holder-block-exhausted',
    lastAttemptedAt: '2026-07-06T12:00:00Z',
    lastObservedAt: '2026-07-06T12:00:00Z',
    dispatchedAt: null,
    dispatchId: null,
    launchRequestId: null,
    lastObservedStatus: 'blocked',
    lastFailureTransient: false,
    lastError:
      "[hq] dispatch failed: branch_already_used_by_worktree\n" +
      `cause: Branch 'feature/x' is still checked out by worker 'builder-1' at ${hqRoot}/workers/builder-1/agent-os.\n` +
      '[hq] hammer close branch-holder resolution refused for branch feature/x: holder has dirty local state',
  }));

  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      dispatchContext: {
        hqRoot,
        dispatchedAt: '2026-07-06T18:00:00Z',
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_hammer');
  assert.ok(
    deps.execCalls.some((call) => call.args[0] === 'dispatch' && call.args.includes('--worker-id')),
    'an aged branch-holder tombstone must re-probe hq dispatch',
  );
  const record = readAmaCloserDispatchRecord(rootDir, {
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
  });
  assert.equal(record.state, 'dispatched');
  assert.equal(record.branchHolderBlockCount, 0);
  assert.equal(record.lastError, null);
});

test('fresh branch-holder exhaustion record still holds instead of hot-looping dispatch', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-fresh-branch-holder-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const hqRoot = join(rootDir, 'hq-root');

  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD }, () => ({
    schemaVersion: 1,
    repo: REPO,
    prNumber: PR_NUMBER,
    headSha: REVIEWED_HEAD,
    reviewedSha: REVIEWED_HEAD,
    targetRemediationSha: REVIEWED_HEAD,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    promptPath: '/tmp/branch-holder-prompt.md',
    promptDir: '/tmp',
    hqRoot,
    retryCount: 0,
    branchHolderBlockCount: 3,
    state: 'dispatch-branch-holder-block-exhausted',
    lastAttemptedAt: '2026-07-06T11:59:45Z',
    lastObservedAt: '2026-07-06T11:59:45Z',
    dispatchedAt: null,
    dispatchId: null,
    launchRequestId: null,
    lastObservedStatus: 'blocked',
    lastFailureTransient: false,
    lastError:
      "[hq] dispatch failed: branch_already_used_by_worktree\n" +
      `cause: Branch 'feature/x' is still checked out by worker 'builder-1' at ${hqRoot}/workers/builder-1/agent-os.\n` +
      '[hq] hammer close branch-holder resolution refused for branch feature/x: holder has dirty local state',
  }));

  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      dispatchContext: {
        hqRoot,
        dispatchedAt: '2026-07-06T12:00:00Z',
      },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.skipMergeAgent, true);
  assert.equal(result.reason, 'dispatch-branch-holder-block-exhausted');
  assert.equal(deps.execCalls.length, 0, 'fresh branch-holder exhaustion must not hot-loop hq dispatch');
});

function closerAuthoredStaleCapArgs(rootDir, closerAuthoredStale) {
  return hammerDispatchArgs(rootDir, {
    prMetadata: {
      headSha: ADVANCED_HEAD,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    },
    dispatchContext: {
      targetRemediationSha: ADVANCED_HEAD,
      dispatchRecordHeadSha: ADVANCED_HEAD,
      allowStaleReviewHeadHammerResume: true,
      // The orchestrator's daemon attempt declined first (a clean eligible
      // head is the daemon's to merge); the hammer takes over under its cap.
      forceHammerAfterDaemonFailure: true,
      daemonFailureReasons: ['stale-review-head'],
      closerAuthoredStale,
    },
  });
}

test('a legacy closer-authored eligibility diagnostic cannot reopen an exhausted shared series cap', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-closer-authored-stale-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  _resetHammerRetryCapAlertDebounceForTests();
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  for (let i = 0; i < HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i += 1) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD });
  }
  const eligible = { eligible: true, decision: 'eligible', currentHead: ADVANCED_HEAD, reviewedHead: REVIEWED_HEAD };

  // Both diagnostic values must leave the shared retry ceiling intact.
  const refused = await maybeDispatchAmaCloser({
    ...closerAuthoredStaleCapArgs(rootDir, { ...eligible, eligible: false, decision: 'retry' }),
    ...hammerDispatchDeps({ deliverAlertImpl: async () => {} }),
  });
  assert.equal(refused.dispatched, false);
  assert.equal(refused.reason, 'hammer-retry-cap-exhausted');

  const deps = hammerDispatchDeps({ deliverAlertImpl: async () => {} });
  const result = await maybeDispatchAmaCloser({ ...closerAuthoredStaleCapArgs(rootDir, eligible), ...deps });
  assert.equal(result.dispatched, false, JSON.stringify(result));
  assert.equal(result.reason, 'hammer-retry-cap-exhausted');
  assert.equal(deps.execCalls.length, 0);
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(ledger.transientRetryHeads, undefined);
  assert.equal(ledger.lifetimeAttemptCount, HAMMER_RETRY_CAP_TOTAL_DISPATCHES);
});

test('STALECLOSER-03: a conflicting closer head cannot reopen an exhausted series cap', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-closer-conflicting-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  for (let i = 0; i < HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i += 1) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD });
  }
  const before = readHammerRetryCapLedger(rootDir, identity);
  const eligibility = closerAuthoredStaleEligible({
    headProof: { proven: true, reviewedHead: REVIEWED_HEAD, currentHead: ADVANCED_HEAD,
      anchorHead: REVIEWED_HEAD, closerCommits: [ADVANCED_HEAD] },
    verdict: 'settled-success', blockingFindingState: 'known', blockingFindingCount: 0,
    checksConclusion: 'SUCCESS', mergeability: 'CONFLICTING',
  });
  assert.equal(eligibility.eligible, false);
  assert.deepEqual(eligibility.reasons, ['conflict-rebase']);
  const args = closerAuthoredStaleCapArgs(rootDir, eligibility);
  const deps = hammerDispatchDeps({ deliverAlertImpl: async () => {} });
  const result = await maybeDispatchAmaCloser({
    ...args, prMetadata: { ...args.prMetadata, mergeableState: 'CONFLICTING' }, ...deps,
  });
  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'hammer-retry-cap-exhausted', JSON.stringify(result));
  assert.equal(deps.execCalls.length, 0);
  const after = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(after.attemptCount, before.attemptCount);
  assert.equal(after.lifetimeAttemptCount, before.lifetimeAttemptCount);
  assert.equal(after.transientRetryHeads, undefined, 'conflicting head must not receive a retry grant');
  const cap = evaluateHammerRetryCap(after, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD });
  assert.equal(cap.capExhausted, true);
  assert.equal(cap.lifetimeCapExhausted, false);
});

test('STALECLOSER-03: the per-head transient grant is spent after one retry on the same head', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-closer-authored-stale-spent-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  _resetHammerRetryCapAlertDebounceForTests();
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  for (let i = 0; i < HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i += 1) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: ADVANCED_HEAD });
  }
  writeFileSync(hammerRetryCapFilePath(rootDir, identity), JSON.stringify({
    ...readHammerRetryCapLedger(rootDir, identity), transientRetryHeads: { [ADVANCED_HEAD]: 1 },
  }));
  const deps = hammerDispatchDeps({ deliverAlertImpl: async () => {} });
  const result = await maybeDispatchAmaCloser({
    ...closerAuthoredStaleCapArgs(rootDir, {
      eligible: true, decision: 'eligible', currentHead: ADVANCED_HEAD, reviewedHead: REVIEWED_HEAD,
    }),
    ...deps,
  });
  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'hammer-retry-cap-exhausted');
  assert.equal(deps.execCalls.length, 0);
});

test('maybeDispatchAmaCloser suppresses after lifetime ceiling and emits operator alert once', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-integration-suppress-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  _resetHammerRetryCapAlertDebounceForTests();
  seedExhaustedHammerCap(rootDir);
  const alertCalls = [];
  const infoLogs = [];
  const deps = hammerDispatchDeps({
    deliverAlertImpl: async (text, opts) => {
      alertCalls.push({ text, opts });
    },
    logger: {
      log() {},
      info(line) { infoLogs.push(JSON.parse(line)); },
      warn() {},
      error() {},
    },
  });

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      cfg: { hammerLifetimeDispatchCeiling: 3 },
      dispatchContext: { daemonFailureReasons: ['verdict-not-eligible', 'stale-head'] },
    }),
    ...deps,
  });

  assert.equal(result.dispatched, false);
  assert.equal(result.skipMergeAgent, true);
  assert.equal(result.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(result.needsOperator, true);
  assert.equal(result.attemptCount, HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES);
  assert.equal(deps.execCalls.length, 0, 'suppression must happen before hq dispatch');
  assert.equal(alertCalls.length, 1);
  assert.equal(alertCalls[0].opts.event, 'hammer_lifetime_ceiling_reached');
  assert.match(alertCalls[0].text, /4\/3 hammer terminal-remediation dispatches/);
  assert.match(alertCalls[0].text, /Daemon failing gates: verdict-not-eligible, stale-head/);
  assert.equal(alertCalls[0].opts.payload.cap, 3);
  assert.equal(
    infoLogs.filter((entry) => entry.event === 'hammer_lifetime_ceiling_reached').length,
    1,
  );
  assert.equal(
    infoLogs.find((entry) => entry.event === 'hammer_lifetime_ceiling_reached')?.cap,
    3,
  );
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.suppressed, true);
  assert.equal(ledger.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);
  assert.equal(ledger.alertedAt, '2026-07-06T12:00:00Z');

  const repeated = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      prMetadata: { headSha: 'after-ceiling-head', mergeableState: 'DIRTY' },
      reviewState: { headSha: 'after-ceiling-job', reviewCycleExhausted: true },
      dispatchContext: {
        reviewedSha: 'after-ceiling-job',
        targetRemediationSha: 'after-ceiling-head',
        dispatchRecordHeadSha: 'after-ceiling-job',
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-06T12:01:00Z',
      },
    }),
    ...deps,
  });
  assert.equal(repeated.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(alertCalls.length, 1);
  assert.equal(
    infoLogs.filter((entry) => entry.event === 'hammer_lifetime_ceiling_reached').length,
    1,
  );
});

test('maybeDispatchAmaCloser asserts audit owner before retry-cap suppression mutation', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-owner-before-suppress-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  seedExhaustedHammerCap(rootDir);
  let alertCalls = 0;

  await assert.rejects(
    () => maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        dispatchContext: { currentUser: 'not-the-hq-owner' },
      }),
      ...hammerDispatchDeps({
        deliverAlertImpl: async () => {
          alertCalls += 1;
        },
      }),
    }),
    /does not match HQ ownerUser/,
  );

  assert.equal(alertCalls, 0);
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.suppressed, false);
  assert.equal(ledger.alertedAt, null);
});

test('retry-cap alert transport failure fails open but records suppression', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-alert-fail-open-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  seedExhaustedHammerCap(rootDir);

  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps({
      deliverAlertImpl: async () => {
        throw new Error('ALERT_TO must be configured');
      },
    }),
  });

  assert.equal(result.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(result.alertEmitted, false);
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.suppressed, true);
  assert.equal(ledger.alertedAt, null);
});

test('retry-cap alert is debounced in-process when suppression ledger write fails', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-alert-debounce-'));
  t.after(() => {
    try {
      chmodSync(dirname(hammerRetryCapFilePath(rootDir, { repo: REPO, prNumber: PR_NUMBER })), 0o755);
    } catch {}
    rmSync(rootDir, { recursive: true, force: true });
  });
  _resetHammerRetryCapAlertDebounceForTests();
  seedExhaustedHammerCap(rootDir);
  const capDir = dirname(hammerRetryCapFilePath(rootDir, { repo: REPO, prNumber: PR_NUMBER }));
  chmodSync(capDir, 0o555);
  const alertCalls = [];
  const args = {
    ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps({
      deliverAlertImpl: async (text, opts) => {
        alertCalls.push({ text, opts });
      },
    }),
  };

  const first = await maybeDispatchAmaCloser(args);
  const second = await maybeDispatchAmaCloser({
    ...args,
    dispatchContext: {
      ...args.dispatchContext,
      dispatchedAt: '2026-07-06T12:01:00Z',
    },
  });

  assert.equal(first.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(second.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(alertCalls.length, 1, 'in-process debounce prevents re-page storms when ledger writes fail');
});

// A hq dispatch that SPAWNED a worker (hq emitted an lrq/dispatchId) but then
// surfaced as an error — the `worker_killed`-shortly-after-spawn shape that
// re-fired 8× on agent-os#3319 on 2026-07-08.
function spawnThenDieDeps(overrides = {}) {
  const execCalls = [];
  return {
    execCalls,
    fetchPrimaryChangeImpl: async ({ headSha }) => primaryChangeFixture(headSha),
    execFileImpl: async (cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      execCalls.push({ cmd, args });
      const err = new Error('worker_killed ~36s into planning');
      // hq already emitted the launch identifiers before the worker died — this is
      // what makes the closer treat it as an ambiguous (spawned) launch.
      err.stdout = JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: `dispatch_hammer_${execCalls.length}`, launchRequestId: execCalls.length === 1 ? 'lrq_hammer' : `lrq_hammer_${execCalls.length}` });
      err.stderr = 'worker_killed';
      throw err;
    },
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' } }),
    readTemplateImpl: () => 'hammer prompt <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    // A readable PR with no hammer audit comment. Without a stub the closer
    // would shell out to the real gh, and an unreadable comment list is an
    // unconfirmed hammer outcome.
    fetchPullRequestRollupImpl: async () => ({ state: 'OPEN', comments: [] }),
    logger: { log() {}, info() {}, warn() {}, error() {} },
    ...overrides,
  };
}

test('auto-hammer spawn-then-die counts toward the per-PR firing ceiling and stops the 8x runaway', async (t) => {
  // Reproduces the 2026-07-08 #3319 runaway END TO END on the auto-hammer
  // eligibility-miss path: a hammer worker SPAWNS then dies ~36s into planning
  // (hq surfaces an lrq + error), and each failed attempt earns a fresh review on
  // a new head (reviewedSha churn). Before the fix the spawned-then-died dispatch
  // returned before the retry-cap record, so the count stayed 0 and auto-hammer
  // re-fired unbounded (8×). Now every spawned worker counts and, because the
  // lifetime ledger is keyed per-(repo,PR) and immune to reviewedSha churn, the
  // PR suppresses at the ceiling.
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-spawn-then-die-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  _resetHammerRetryCapAlertDebounceForTests();
  const alertCalls = [];
  const deps = spawnThenDieDeps({
    deliverAlertImpl: async (text, opts) => {
      alertCalls.push({ text, opts });
    },
  });

  // Each dispatch spawns-then-dies on a DISTINCT reviewedSha (head churn) — proving
  // the per-PR count does NOT reset per new review head.
  for (let i = 1; i <= HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES; i += 1) {
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { reviewCycleExhausted: true, headSha: `job-${i}` },
        prMetadata: { headSha: `head-${i}`, mergeableState: 'DIRTY' },
        dispatchContext: {
          reviewedSha: `job-${i}`,
          targetRemediationSha: `head-${i}`,
          dispatchRecordHeadSha: `job-${i}`,
          allowStaleReviewHeadHammerResume: true,
          dispatchedAt: `2026-07-08T09:${String(i).padStart(2, '0')}:00Z`,
        },
      }),
      ...deps,
    });
    assert.equal(result.dispatched, false, `dispatch ${i} spawns then dies`);
    assert.equal(result.reason, 'dispatch-response-ambiguous', `dispatch ${i} is an ambiguous (spawned) launch`);
    const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
    assert.equal(ledger.lifetimeAttemptCount, i, `spawned-then-died dispatch ${i} MUST count`);
  }

  // The (ceiling+1)th attempt — what would have been the 7th/8th fire — is now
  // suppressed instead of re-firing.
  const blocked = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true, headSha: 'job-final' },
      prMetadata: { headSha: 'head-final', mergeableState: 'DIRTY' },
      dispatchContext: {
        reviewedSha: 'job-final',
        targetRemediationSha: 'head-final',
        dispatchRecordHeadSha: 'job-final',
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: '2026-07-08T09:07:00Z',
      },
    }),
    ...deps,
  });

  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(blocked.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);
  // hq was invoked exactly ceiling times — the suppressed tick never reached exec.
  assert.equal(deps.execCalls.length, HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES);
  assert.equal(alertCalls.length, 1, 'operator paged once on ceiling exhaustion');
  assert.equal(alertCalls[0].opts.event, 'hammer_lifetime_ceiling_reached');
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger.lifetimeAttemptCount, HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES);
  assert.equal(ledger.suppressionState, HAMMER_RETRY_CAP_LIFETIME_SUPPRESSION_STATE);
});

test('a configured small ceiling stops spawn-then-die auto-hammer after N fires', async (t) => {
  // The firing ceiling is configurable; with ceiling=2 a repeatedly-dying hammer
  // must suppress after exactly 2 spawns, not loop.
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-spawn-then-die-ceiling2-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  _resetHammerRetryCapAlertDebounceForTests();
  const alertCalls = [];
  const deps = spawnThenDieDeps({
    deliverAlertImpl: async (text, opts) => { alertCalls.push({ text, opts }); },
  });
  const tick = (i) => ({
    ...hammerDispatchArgs(rootDir, {
      cfg: { hammerLifetimeDispatchCeiling: 2 },
      reviewState: { reviewCycleExhausted: true, headSha: `job-${i}` },
      prMetadata: { headSha: `head-${i}`, mergeableState: 'DIRTY' },
      dispatchContext: {
        reviewedSha: `job-${i}`,
        targetRemediationSha: `head-${i}`,
        dispatchRecordHeadSha: `job-${i}`,
        allowStaleReviewHeadHammerResume: true,
        dispatchedAt: `2026-07-08T10:0${i}:00Z`,
      },
    }),
    ...deps,
  });

  const first = await maybeDispatchAmaCloser(tick(1));
  const second = await maybeDispatchAmaCloser(tick(2));
  const third = await maybeDispatchAmaCloser(tick(3));

  assert.equal(first.reason, 'dispatch-response-ambiguous');
  assert.equal(second.reason, 'dispatch-response-ambiguous');
  assert.equal(third.reason, 'hammer-lifetime-ceiling-reached');
  assert.equal(deps.execCalls.length, 2, 'exactly 2 hammer spawns before suppression');
  assert.equal(alertCalls.length, 1);
});

test('a never-spawned dispatch (admit refusal, no lrq) does NOT count toward the firing ceiling', async (t) => {
  // The fail-safe: a dispatch that never actually spawned a worker (deploy bounce
  // mid-launch / admit refusal — no lrq emitted) must NOT count, so a PR that never
  // got a hammer is never falsely suppressed. Distinct from spawn-then-die above.
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cap-never-spawned-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  _resetHammerRetryCapAlertDebounceForTests();
  const alertCalls = [];
  const neverSpawnedDeps = () => ({
    execFileImpl: async () => {
      const err = new Error('admit refusal: worker not admitted');
      // No stdout identifiers → hq never spawned a worker.
      err.stderr = 'admit refusal: worker not admitted';
      throw err;
    },
    readLaunchRequestStatusImpl: () => ({ ok: false, reason: 'missing-launch-request-row' }),
    readTemplateImpl: () => 'hammer prompt <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    deliverAlertImpl: async (text, opts) => { alertCalls.push({ text, opts }); },
    logger: { log() {}, info() {}, warn() {}, error() {} },
  });

  // Well beyond the ceiling: each on a fresh head so the per-head bound never trips.
  for (let i = 1; i <= HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES + 4; i += 1) {
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { reviewCycleExhausted: true, headSha: `job-${i}` },
        prMetadata: { headSha: `head-${i}`, mergeableState: 'DIRTY' },
        dispatchContext: {
          reviewedSha: `job-${i}`,
          targetRemediationSha: `head-${i}`,
          dispatchRecordHeadSha: `job-${i}`,
          allowStaleReviewHeadHammerResume: true,
          dispatchedAt: `2026-07-08T11:${String(i).padStart(2, '0')}:00Z`,
        },
      }),
      ...neverSpawnedDeps(),
    });
    assert.equal(result.dispatched, false, `dispatch ${i} failed to spawn`);
    assert.equal(result.reason, 'dispatch-failed', `dispatch ${i} never spawned a worker`);
  }

  // Never spawned → the firing ledger was never even created, so no false suppression.
  const ledger = readHammerRetryCapLedger(rootDir, { repo: REPO, prNumber: PR_NUMBER });
  assert.equal(ledger, null, 'never-spawned dispatches leave the firing ledger untouched');
  assert.equal(alertCalls.length, 0, 'no operator page for a PR that never got a hammer');
});


test('lease-held refusal leaves no orphaned dispatch reservation or HQ admission', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-held-reservation-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  acquireAmaCloserLease({ rootDir, ...identity, now: '2026-07-06T11:59:00Z' });
  updateAmaCloserLease({ rootDir, ...identity, status: 'dispatched', lrqId: 'lrq_held', now: '2026-07-06T11:59:15Z' });
  updateAmaCloserLease({ rootDir, ...identity, status: 'terminal', terminalOutcome: 'deferred', now: '2026-07-06T11:59:30Z' });
  const priorLease = readAmaCloserLease(rootDir, identity);
  const deps = hammerDispatchDeps({
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running' } }),
  });
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
  assert.equal(result.dispatched, false);
  assert.equal(result.reason, 'live-owner');
  assert.equal(deps.execCalls.length, 0, 'the lease refusal happens before HQ admission');
  assert.deepEqual(readAmaCloserLease(rootDir, identity), priorLease, 'keep the real lease evidence unchanged');
  const record = readAmaCloserDispatchRecord(rootDir, identity);
  assert.equal(record, null, 'lease refusal publishes no intent and consumes no retry');
  assert.deepEqual(listActiveAmaCloserDispatches(rootDir, { now: '2026-07-06T12:00:30Z' }), []);
});


test('lease-held observation does not recreate a concurrently deleted dispatch record', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-lease-held-deleted-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  acquireAmaCloserLease({ rootDir, ...identity, watcherPid: process.pid, now: '2026-07-06T11:59:59Z' });
  const priorLease = readAmaCloserLease(rootDir, identity);
  updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity,
    state: 'dispatching', lastAttemptedAt: '2026-07-06T11:59:59Z' }));
  const deps = hammerDispatchDeps();
  let deleted = false;
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir), ...deps,
    processKillImpl: () => {
      const record = readAmaCloserDispatchRecord(rootDir, identity);
      if (record?.state === 'dispatching') {
        rmSync(amaCloserDispatchFilePath(rootDir, identity));
        deleted = true;
      }
    },
  });
  assert.equal(deleted, true, 'delete the competing intent during lease observation');
  assert.equal(result.reason, 'existing-dispatch-unknown');
  assert.equal(deps.execCalls.length, 0);
  assert.equal(readAmaCloserDispatchRecord(rootDir, identity), null);
  assert.deepEqual(readAmaCloserLease(rootDir, identity), priorLease);
});


test('active remediation rollback does not recreate a deleted dispatch record', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-remediation-missing-record-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  const recordPath = amaCloserDispatchFilePath(rootDir, identity);
  const pendingDir = join(rootDir, 'data', 'follow-up-jobs', 'pending');
  mkdirSync(pendingDir, { recursive: true });
  const originalList = fs.readdirSync;
  const originalRead = fs.readFileSync;
  let appeared = false;
  let removed = false;
  const pendingAt = new Date(Date.now() - 1000).toISOString();
  // Inject the actual race boundaries deterministically: a job arrives after
  // the intent write, then its record disappears immediately before rollback.
  t.mock.method(fs, 'readdirSync', (path, ...args) => {
    if (String(path) === pendingDir && fs.existsSync(recordPath) && !appeared) {
      appeared = true;
      writeFileSync(join(pendingDir, `${followUpJobFilePrefix(REPO, PR_NUMBER)}active.json`), JSON.stringify({
        repo: REPO, prNumber: PR_NUMBER, status: 'pending', pendingAt,
      }));
    }
    return originalList(path, ...args);
  });
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (String(path) === recordPath && appeared && !removed) {
      removed = true;
      rmSync(recordPath);
    }
    return originalRead(path, ...args);
  });
  syncBuiltinESMExports();
  const deps = hammerDispatchDeps();
  let result;
  try {
    result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(appeared, true);
  assert.equal(removed, true);
  assert.equal(result.reason, 'active-remediation-job');
  assert.equal(deps.execCalls.length, 0, 'no HQ admission');
  assert.equal(readAmaCloserDispatchRecord(rootDir, identity), null);
  assert.equal(fs.existsSync(recordPath), false, 'do not recreate a partial record');
  assert.equal(readAmaCloserLease(rootDir, identity), null);
});


for (const [state, headBranchExists, reason] of [
  ['MERGED', true, 'target-already-merged'],
  ['CLOSED', true, 'live-pr-closed'],
  ['OPEN', false, 'live-head-branch-missing'],
]) {
  test(`pre-admission ${reason} does not recreate a deleted dispatch record`, async (t) => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-pr-probe-missing-record-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    const recordPath = amaCloserDispatchFilePath(rootDir, identity);
    const deps = hammerDispatchDeps();
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, { dispatchContext: {
        livePrProbeImpl: async () => {
          assert.equal(fs.existsSync(recordPath), true, 'intent was staged before the probe');
          rmSync(recordPath);
          return { state, headBranchExists, headRefName: 'removed/branch' };
        },
      } }),
      ...deps,
    });
    assert.equal(result.reason, reason);
    assert.equal(deps.execCalls.length, 0, 'no HQ admission');
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity), null);
    assert.equal(fs.existsSync(recordPath), false);
  });
}

// AMACAP-01: authoritative launch completion frees fleet capacity.
test('three terminal ledger launches free capacity for a fourth PR', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'amacap-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  for (let prNumber = 1; prNumber <= 3; prNumber += 1) {
    updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber, headSha: REVIEWED_HEAD }, () => ({
      repo: REPO, prNumber, headSha: REVIEWED_HEAD, state: 'dispatched',
      launchRequestId: `lrq-${prNumber}`, lastAttemptedAt: '2026-07-06T11:59:00Z',
    }));
  }
  const deps = hammerDispatchDeps({
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }),
  });
  assert.equal((await findActiveAmaCloserLaunches(rootDir, { ...deps, now: '2026-07-06T12:00:00Z' })).length, 0);
  for (let prNumber = 1; prNumber <= 3; prNumber += 1) {
    assert.equal(readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber, headSha: REVIEWED_HEAD }).state, 'launch-terminal');
  }
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
  assert.equal(result.dispatched, true);
});

test('recently observed non-terminal ledger launch still blocks same PR', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'amacap-live-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  updateAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD }, () => ({
    repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD, state: 'dispatched',
    launchRequestId: 'live', lastAttemptedAt: '2020-01-01T00:00:00Z', lastObservedAt: '2026-07-06T12:00:00Z',
  }));
  const deps = hammerDispatchDeps({ readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running' } }) });
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
  assert.equal(result.reason, 'ama-closer-launch-in-progress');
});

for (const status of ['reaped', 'cancelled']) {
  test(`capacity terminal ${status} does not widen per-PR unknown-status retry authority`, async (t) => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-reaped-unknown-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({
      ...identity, state: 'dispatched', launchRequestId: 'lrq_reaped', dispatchId: 'dispatch_reaped',
      workerClass: 'hammer', lastObservedStatus: 'unknown',
      lastObservedAt: '2026-07-06T12:00:00Z', dispatchedAt: '2026-07-06T12:00:00Z',
    }));
    const deps = hammerDispatchDeps({
      execFileImpl: async () => ({ stdout: JSON.stringify({ status: 'unknown' }), stderr: '' }),
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status } }),
    });
    const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps });
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'dispatch-status-unknown');
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity).lastObservedStatus, 'unknown');
    assert.equal(readHammerRetryCapLedger(rootDir, identity), null);
  });
}

for (const parkKind of ['merge-lease-timeout', 'required-checks-pending', 'pr-mergeability-unknown', 'green-lease-wait', 'lane-busy']) {
  const leaseWaitExhausted = ['green-lease-wait', 'lane-busy'].includes(parkKind);
  const parkReason = parkKind === 'green-lease-wait' ? 'merge-lease-timeout' : parkKind;
  for (const pendingCi of [false, true]) {
    test(`certified lease park waits for UNKNOWN then resumes daemon merge: ${parkKind}, pending CI=${pendingCi}`, async (t) => {
      const rootDir = mkdtempSync(join(tmpdir(), 'leasepark-closer-'));
      t.after(() => rmSync(rootDir, { recursive: true, force: true }));
      const first = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps() });
      assert.equal(first.dispatched, true);
      writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD,
        attempt: { outcome: 'deferred', reason: parkReason, leaseWaitExhausted }, now: '2026-07-06T12:01:00Z' });
      let merges = 0;
      const run = (dispatchedAt, currentHead = ADVANCED_HEAD, mergeableState = 'MERGEABLE') => maybeDispatchAmaCloser({
        ...hammerDispatchArgs(rootDir, { reviewState: { reviewCycleExhausted: true,
          verdict: 'request changes', blockingFindingCount: 1, completedRemediationRounds: 1 },
          dispatchContext: { baseBranch: 'main', dispatchedAt, targetRemediationSha: currentHead },
          prMetadata: { headSha: currentHead, mergeableState,
            statusCheckRollup: [{ __typename: 'CheckRun', name: 'test',
              status: pendingCi && mergeableState === 'UNKNOWN' ? 'IN_PROGRESS' : 'COMPLETED',
              conclusion: pendingCi && mergeableState === 'UNKNOWN' ? null : 'SUCCESS' }] } }),
        options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: ADVANCED_HEAD }),
        ...hammerDispatchDeps({
          execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
            if (args[0] === 'dispatch' && args[1] === 'status') return { stdout: JSON.stringify({ status: 'failed' }), stderr: '' };
            return { stdout: '{}', stderr: '' };
          },
          attemptDaemonCleanMergeImpl: async ({ validatedHead, liveGate }) => {
            assert.equal(validatedHead, ADVANCED_HEAD);
            assert.equal(liveGate.requirePrimaryChange, true);
            merges++;
            return { disposition: 'merged', reason: 'merged', mergeCommitSha: MERGE_COMMIT };
          },
        }),
      });
      const backoff = await run('2026-07-06T12:02:00Z', ADVANCED_HEAD, 'UNKNOWN');
      assert.equal(backoff.reason, (leaseWaitExhausted && parkKind !== 'lane-busy') || parkKind === 'pr-mergeability-unknown'
        ? (pendingCi ? 'checks-pending' : 'mergeability-unknown')
        : 'hammer-deferral-backoff');
      assert.equal(backoff.recoveryWait, true);
      assert.notEqual(backoff.needsOperator, true);
      const waiting = await run('2026-07-06T12:05:00Z', ADVANCED_HEAD, 'UNKNOWN');
      assert.equal(waiting.reason, pendingCi ? 'checks-pending' : 'mergeability-unknown');
      assert.notEqual(waiting.needsOperator, true);
      assert.equal(waiting.recoveryWait, true);
      assert.equal(merges, 0);
      const moved = await run('2026-07-06T12:06:00Z', 'f'.repeat(40));
      assert.notEqual(moved.reason, 'current-head-hammer-terminal-remediation-merged');
      assert.equal(merges, 0);
      const resumed = await run('2026-07-06T12:07:00Z');
      if (parkKind === 'pr-mergeability-unknown') {
        // Registered infrastructure reads return to the shared daemon route;
        // contention parks retain this dispatcher's inline resume path.
        assert.equal(resumed.reason, 'carried-clean-head');
        assert.equal(resumed.nextActionShared.decision.action, 'daemon-merge');
        assert.equal(resumed.nextActionShared.decision.actor, 'daemon');
        assert.equal(merges, 0);
      } else {
        assert.equal(resumed.reason, 'current-head-hammer-terminal-remediation-merged');
        assert.equal(merges, 1);
      }
    });
  }
}

for (const budget of ['available', 'series exhausted', 'lifetime exhausted']) {
  test(`HAMUNKNOWN-02: recovered GitHub gate hold respects ${budget} dispatch budget`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hamunknown-dispatch-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { repo: REPO, prNumber: PR_NUMBER };
    if (budget === 'lifetime exhausted') seedExhaustedHammerCap(rootDir);
    if (budget === 'series exhausted') {
      for (let i = 0; i < HAMMER_RETRY_CAP_TOTAL_DISPATCHES; i++) recordHammerRetryDispatch(rootDir, identity, {
        jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, now: '2026-07-06T11:00:00Z',
      });
    }
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity, headSha: REVIEWED_HEAD,
      attempt: { outcome: 'failed-without-merge', reason: 'github-gate-not-green', path: 'hammer',
        githubGate: { reasons: ['pr-mergeability-unknown'] } }, now: '2026-07-06T11:59:00Z' });
    const deps = hammerDispatchDeps();
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { nonBlockingFindingCount: 1, reviewCycleExhausted: true, completedRemediationRounds: 1 },
        prMetadata: { statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }] },
      }), ...deps, deliverAlertImpl: async () => {},
    });
    assert.equal(result.dispatched, budget === 'available', JSON.stringify(result));
    if (budget !== 'available') assert.match(result.reason, /hammer-(?:retry-cap-exhausted|lifetime-ceiling-reached)/);
    assert.equal(deps.execCalls.some(call => call.args[0] === 'dispatch' && call.args[1] !== 'status'), budget === 'available');
  });
}

for (const scenario of ['risk class changes', 'pending CI turns red', 'pending CI turns red with UNKNOWN', 'pending CI turns label-only', 'pending CI becomes conflicting', 'stale park timestamp', 'stale park pending CI', 'stale park active repair', 'pending CI remains pending', 'corrupt audit', 'missing head']) {
  test(`certified park preserves eligibility gates: ${scenario}`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'leasepark-policy-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const first = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps() });
    assert.equal(first.dispatched, true);
    const park = writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), repo: REPO, prNumber: PR_NUMBER,
      headSha: ADVANCED_HEAD, attempt: { outcome: 'deferred', reason: 'required-checks-pending' },
      now: scenario.startsWith('stale park') ? '2026-07-06T11:59:00Z' : '2026-07-06T12:01:00Z' });
    if (scenario === 'corrupt audit') {
      // Corrupt the existing file without changing its identity.
      const { amaAuditFilePath } = await import('../src/ama/audit.mjs');
      writeFileSync(amaAuditFilePath(join(rootDir, 'hq-root'), REPO, PR_NUMBER, ADVANCED_HEAD), '{broken');
    }
    let merges = 0;
    const calls = [];
    const run = (dispatchedAt, mergeableOverride) => maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, {
        reviewState: { reviewCycleExhausted: scenario !== 'risk class changes', ...(scenario === 'risk class changes' ? { riskClass: 'critical' } : {}) },
        dispatchContext: { baseBranch: 'main', dispatchedAt, targetRemediationSha: ADVANCED_HEAD },
        prMetadata: { headSha: scenario === 'missing head' ? null : ADVANCED_HEAD,
          mergeableState: mergeableOverride ?? (scenario === 'pending CI becomes conflicting' ? 'CONFLICTING' : scenario === 'pending CI turns red with UNKNOWN' ? 'UNKNOWN' : 'MERGEABLE'),
          statusCheckRollup: [{ __typename: 'CheckRun', name: scenario === 'pending CI turns label-only' ? 'submodule-pointer-gate' : 'test', status: ['stale park pending CI', 'pending CI remains pending'].includes(scenario) ? 'IN_PROGRESS' : 'COMPLETED',
            conclusion: ['stale park pending CI', 'pending CI remains pending'].includes(scenario) ? null : ['pending CI turns red', 'pending CI turns red with UNKNOWN', 'pending CI turns label-only'].includes(scenario) ? 'FAILURE' : 'SUCCESS' }] },
      }),
      options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: ADVANCED_HEAD }),
      ...hammerDispatchDeps({
        readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: scenario === 'stale park active repair' ? 'running' : 'failed' } }),
        execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
          calls.push(args);
          if (args[0] === 'dispatch' && args[1] === 'status') return { stdout: JSON.stringify({ status: scenario === 'stale park active repair' ? 'running' : 'failed' }), stderr: '' };
          return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, dispatchId: 'repair_dispatch', launchRequestId: 'repair_launch' }), stderr: '' };
        },
        attemptDaemonCleanMergeImpl: async () => { merges++; throw new Error('unsafe daemon merge'); },
      }),
    });
    let result = await run('2026-07-06T12:05:00Z');
    if (['pending CI turns red', 'pending CI turns red with UNKNOWN', 'pending CI turns label-only', 'pending CI becomes conflicting'].includes(scenario)) {
      assert.equal(result.reason, 'hammer-deferral-backoff');
      result = await run('2026-07-06T12:08:00Z');
    }
    assert.equal(merges, 0);
    if (scenario === 'risk class changes') {
      assert.equal(result.dispatched, false);
      assert.ok(result.reasons.includes('risk-class-not-permitted'));
    } else if (scenario === 'pending CI turns label-only') {
      assert.equal(result.reason, 'operator-label-required:allow-submodule-pointer-bump');
      assert.equal(result.dispatched, false);
      assert.equal(calls.some(args => args[0] === 'dispatch' && args[1] !== 'status'), false);
    } else if (scenario === 'pending CI turns red with UNKNOWN') {
      assert.equal(result.dispatched, false);
      assert.equal(result.reason, 'pr-mergeability-unknown');
      assert.equal(result.recoveryWait, true);
      assert.equal(calls.some(args => args[0] === 'dispatch' && args[1] !== 'status'), false);
      result = await run('2026-07-06T12:09:00Z', 'MERGEABLE');
      assert.equal(result.dispatched, true, JSON.stringify(result));
    } else if (['pending CI turns red', 'pending CI becomes conflicting'].includes(scenario)) {
      assert.equal(result.dispatched, true, JSON.stringify(result));
      assert.ok(calls.some(args => args[0] === 'dispatch' && args[1] !== 'status'));
    } else if (scenario === 'stale park active repair') {
      assert.equal(result.dispatched, false);
      assert.notEqual(result.needsOperator, true, JSON.stringify(result));
      assert.notEqual(result.reason, 'current-head-ham-terminal-remediation-needs-operator');
    } else if (scenario === 'pending CI remains pending') {
      assert.equal(result.reason, 'hammer-deferral-backoff');
      result = await run('2026-07-06T12:08:00Z');
      assert.equal(result.reason, 'checks-pending');
      assert.equal(merges, 0);
    } else if (scenario === 'corrupt audit') {
      assert.equal(result.reason, 'park-audit-unreadable');
      assert.equal(result.needsOperator, true);
    } else if (scenario.startsWith('stale park')) {
      assert.equal(result.dispatched, false);
      assert.equal(result.needsOperator, true);
      assert.equal(result.reason, 'current-head-ham-terminal-remediation-needs-operator');
      assert.equal(calls.some(args => args[0] === 'dispatch' && args[1] !== 'status'), false);
    }
    assert.ok(park);
  });
}

for (const mergeableState of ['MERGEABLE', 'UNKNOWN']) {
  test(`certified queue expires at the twelfth deferral without another merge or launch: ${mergeableState}`, async t => {
    const { deferHammerRetryDispatch } = await import('../src/ama/hammer-retry-cap.mjs');
    const rootDir = mkdtempSync(join(tmpdir(), 'leasepark-limit-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps() });
    const identity = { repo: REPO, prNumber: PR_NUMBER };
    const args = { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, now: '2026-07-06T12:01:00Z' };
    deferHammerRetryDispatch(rootDir, identity, { ...args, launchRequestId: 'lrq_hammer' });
    for (let i = 1; i < 12; i++) {
      recordHammerRetryDispatch(rootDir, identity, args);
      deferHammerRetryDispatch(rootDir, identity, { ...args, launchRequestId: `park-${i}` });
    }
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity, headSha: ADVANCED_HEAD,
      attempt: { outcome: 'deferred', reason: 'required-checks-pending' }, now: args.now });
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir, { reviewState: { reviewCycleExhausted: true },
        dispatchContext: { baseBranch: 'main', dispatchedAt: '2026-07-06T12:05:00Z', targetRemediationSha: ADVANCED_HEAD },
        prMetadata: { headSha: ADVANCED_HEAD, mergeableState, statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] } }),
      options: validHamTerminalRemediationOptions(),
      ...hammerDispatchDeps({
        execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
          if (args[0] === 'dispatch' && args[1] === 'status') return { stdout: JSON.stringify({ status: 'failed' }) };
          throw new Error('unexpected dispatch');
        },
        attemptDaemonCleanMergeImpl: async () => { throw new Error('unexpected merge'); },
      }),
    });
    assert.equal(result.reason, 'hammer-deferral-budget-exhausted');
    assert.equal(result.needsOperator, true);
    assert.equal(result.recoveryWait, false);
  });
}

for (const scenario of ['missing ledger', 'corrupt ledger', 'wrong job key', 'missing launch id', 'missing dispatch record']) {
  test(`certified park preserves shared CI waits and refuses unbounded merging: ${scenario}`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'leasepark-missing-bound-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps() });
    const identity = { repo: REPO, prNumber: PR_NUMBER };
    const ledgerPath = hammerRetryCapFilePath(rootDir, identity);
    if (scenario === 'missing ledger') rmSync(ledgerPath);
    if (scenario === 'corrupt ledger') writeFileSync(ledgerPath, '{broken');
    if (scenario === 'wrong job key') {
      writeFileSync(ledgerPath, JSON.stringify({ ...readHammerRetryCapLedger(rootDir, identity), jobKey: 'other-series' }));
    }
    const dispatchIdentity = { ...identity, headSha: REVIEWED_HEAD };
    if (scenario === 'missing launch id') {
      updateAmaCloserDispatchRecord(rootDir, dispatchIdentity, record => ({ ...record, launchRequestId: null }));
    }
    if (scenario === 'missing dispatch record') rmSync(amaCloserDispatchFilePath(rootDir, dispatchIdentity));
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity, headSha: ADVANCED_HEAD,
      attempt: { outcome: 'deferred', reason: 'required-checks-pending' }, now: '2026-07-06T12:01:00Z' });
    for (const conclusion of ['PENDING', 'SUCCESS']) {
      const result = await maybeDispatchAmaCloser({
        ...hammerDispatchArgs(rootDir, { reviewState: { reviewCycleExhausted: true },
          dispatchContext: { baseBranch: 'main', dispatchedAt: '2026-07-06T12:05:00Z', targetRemediationSha: ADVANCED_HEAD },
          prMetadata: { headSha: ADVANCED_HEAD,
            statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: conclusion === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED', conclusion }] } }),
        options: validHamTerminalRemediationOptions(),
        ...hammerDispatchDeps({
          execFileImpl: async () => { throw new Error('operator hold must not dispatch'); },
          attemptDaemonCleanMergeImpl: async () => { throw new Error('unbounded park must not merge'); },
        }),
      });
      assert.equal(result.dispatched, false);
      if (scenario === 'corrupt ledger' && conclusion === 'PENDING') {
        assert.equal(result.needsOperator, true, JSON.stringify(result));
        assert.equal(result.reason, 'hammer-lifetime-ceiling-reached');
      } else if (scenario === 'corrupt ledger') {
        assert.equal(result.reason, 'hammer-deferral-backoff');
        assert.notEqual(result.needsOperator, true);
      } else if (conclusion === 'PENDING' && !['missing dispatch record', 'missing launch id'].includes(scenario)) {
        assert.notEqual(result.needsOperator, true, JSON.stringify(result));
        assert.equal(result.reason, 'checks-pending');
        assert.equal(result.recoveryWait, true);
      } else {
        assert.equal(result.needsOperator, true, JSON.stringify(result));
        assert.equal(result.reason, ['missing dispatch record', 'missing launch id'].includes(scenario)
          ? 'current-head-ham-terminal-remediation-needs-operator' : 'hammer-deferral-ledger-unavailable');
      }
    }
  });
}

test('deferral queue fails closed on missing or invalid timestamps and shares exact bounds', async () => {
  const { evaluateHammerDeferralQueue } = await import('../src/ama/hammer-retry-cap.mjs');
  const now = '2026-07-06T12:00:00Z';
  const ledger = { deferralLaunches: ['launch'], deferralStartedAt: now, deferralNextAt: now };
  assert.deepEqual(evaluateHammerDeferralQueue(ledger, now), { expired: false, backoff: false });
  for (const start of [null, undefined, 'invalid', '2026-07-06T06:00:00Z']) {
    assert.equal(evaluateHammerDeferralQueue({ ...ledger, deferralStartedAt: start }, now).expired, true);
  }
  assert.equal(evaluateHammerDeferralQueue({ ...ledger, deferralLaunches: Array(12).fill('launch') }, now).expired, true);
  assert.equal(evaluateHammerDeferralQueue({ ...ledger, deferralNextAt: '2026-07-06T12:02:00Z' }, now).backoff, true);
});

test('HAMCIWAKE-01 green own-head resume dispatches under the H1 budget', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hamciwake-dispatch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  // H0 reviewed comment-only with one finding; H1 is the hammer's own push.
  writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), repo: REPO, prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD, attempt: { outcome: 'deferred', reason: 'required-checks-pending',
      resumeOwed: true, resumeHead: ADVANCED_HEAD }, now: '2026-07-06T11:59:00Z' });
  const args = hammerDispatchArgs(rootDir, {
    reviewState: { nonBlockingFindingCount: 1, commentOnlyFinalRoundPush: true },
    prMetadata: { headSha: ADVANCED_HEAD, statusCheckRollup: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ] },
    dispatchContext: { targetRemediationSha: ADVANCED_HEAD, dispatchRecordHeadSha: ADVANCED_HEAD,
      allowStaleReviewHeadHammerResume: true },
  });
  const deps = hammerDispatchDeps();
  const result = await maybeDispatchAmaCloser({ ...args, ...deps });
  assert.equal(result.dispatched, true);
  assert.equal(deps.execCalls.length, 1);
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: ADVANCED_HEAD };
  const record = readAmaCloserDispatchRecord(rootDir, identity);
  assert.ok(record);
  updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...record,
    state: 'dispatch-failed', launchRequestId: null, dispatchId: null, workerId: null,
    retryCount: AMA_CLOSER_REDISPATCH_BOUND }));
  const capped = await maybeDispatchAmaCloser({ ...args, ...deps });
  assert.equal(capped.dispatched, false);
  assert.equal(capped.reason, 'dispatch-retry-exhausted');
  assert.equal(deps.execCalls.length, 1);
});


test('LABELGATE-01: typed hammer stop refunds a recorded launch once through PR 1261 path', async t => {
  const { writeAmaAuditEntry } = await import('../src/ama/audit.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'labelgate-refund-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = hammerDispatchArgs(rootDir, { prMetadata: { statusCheckRollup: [
    { name: 'submodule-pointer-gate', conclusion: 'FAILURE' },
  ] } });
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, now: '2026-07-06T11:00:00Z' });
  updateAmaCloserDispatchRecord(rootDir, { ...identity, headSha: REVIEWED_HEAD }, () => ({
    ...identity, headSha: REVIEWED_HEAD, reviewedSha: REVIEWED_HEAD, workerClass: 'hammer',
    launchRequestId: 'labelgate-launch', dispatchedAt: '2026-07-06T11:00:00Z',
  }));
  writeAmaAuditEntry({ hqRoot: args.dispatchContext.hqRoot, ...identity, headSha: REVIEWED_HEAD,
    attempt: { outcome: 'deferred', reason: 'operator-label-required:allow-submodule-pointer-bump' },
    now: '2026-07-06T11:30:00Z' });
  let cleanups = 0;
  for (let i = 0; i < 2; i++) {
    const result = await maybeDispatchAmaCloser({ ...args, ...hammerDispatchDeps({
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' } }),
    }),
      deliverAlertImpl: async () => {}, logger: { warn() {} },
      execFileImpl: async (command, argv) => {
        if (argv[0] === 'worker' && argv[1] === 'tear-down') { cleanups++; return { stdout: '{}' }; }
        if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: '{"status":"failed"}' };
        throw new Error('must not dispatch');
      } });
    assert.equal(result.reason, 'operator-label-required:allow-submodule-pointer-bump');
    assert.equal(cleanups, i + 1, 'terminal worker cleanup precedes the label hold');
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    assert.equal(ledger.attemptCount, 0);
    assert.equal(ledger.targetAttemptCount, 0);
    assert.equal(ledger.lifetimeAttemptCount, 1, 'PR 1261 preserves the lifetime ceiling');
    assert.deepEqual(ledger.unexecutedLaunchRequestIds, ['labelgate-launch']);
    assert.equal(readAmaCloserDispatchRecord(rootDir, { ...identity, headSha: REVIEWED_HEAD }).unexecutedRefundCount, 1);
  }
});


test('LABELGATE-01: a refusal without a matching live gate keeps its charge when ownerless closure retries', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'labelgate-unproven-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = hammerDispatchArgs(rootDir, { reviewState: { remediationPending: true },
    prMetadata: { statusCheckRollup: [{ name: 'unit', conclusion: 'FAILURE' }] },
  });
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  recordHammerRetryDispatch(rootDir, identity, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, now: '2026-07-06T11:00:00Z' });
  updateAmaCloserDispatchRecord(rootDir, { ...identity, headSha: REVIEWED_HEAD }, () => ({
    ...identity, headSha: REVIEWED_HEAD, reviewedSha: REVIEWED_HEAD, workerClass: 'hammer',
    launchRequestId: 'unproven-label-launch', dispatchedAt: '2026-07-06T11:00:00Z',
  }));
  writeAmaAuditEntry({ hqRoot: args.dispatchContext.hqRoot, ...identity, headSha: REVIEWED_HEAD,
    attempt: { outcome: 'deferred', reason: 'operator-label-required:allow-submodule-pointer-bump' },
    now: '2026-07-06T11:30:00Z' });
  const deps = hammerDispatchDeps();
  const statusReads = [];
  const result = await maybeDispatchAmaCloser({ ...args, ...deps,
    execFileImpl: async (command, argv, options) => {
      if (argv[0] === 'dispatch' && argv[1] === 'status') {
        statusReads.push(argv[2]);
        return { stdout: '{"status":"unknown"}', stderr: '' };
      }
      return deps.execFileImpl(command, argv, options);
    },
  });
  assert.deepEqual(statusReads, ['unproven-label-launch']);
  assert.equal(result.dispatched, true, 'a remediation flag without a live worker cannot retain ownership');
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, 2, 'both the prior refusal and the new dispatch stay charged');
  assert.equal(readAmaCloserDispatchRecord(rootDir, { ...identity, headSha: REVIEWED_HEAD }).unexecutedRefundCount ?? 0, 0);
});

for (const status of ['running', 'succeeded']) {
  test(`REBASEPROV-01 conflict-rebase ${status} launch is neither adopted nor charged`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'conflict-owner-launch-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const args = hammerDispatchArgs(root);
    const deps = hammerDispatchDeps({
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status, ticket_ref: 'CONFLICT-PR-42-REBASE' } }),
    });
    const result = await maybeDispatchAmaCloser({ ...args, ...deps });
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'non-hammer-launch-not-adopted');
    assert.equal(readHammerRetryCapLedger(root, { repo: REPO, prNumber: PR_NUMBER }), null);
    const record = readAmaCloserDispatchRecord(root, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
    assert.equal(record?.launchRequestId ?? null, null);
    assert.notEqual(record?.outcome, 'failed-without-merge');
  });
}

for (const reviewedSha of [REVIEWED_HEAD, null, undefined]) {
for (const status of ['running', 'succeeded']) {
  test(`REBASEPROV-01 previously adopted ${status} conflict owner with reviewedSha=${reviewedSha} is retired and refunded once`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'foreign-closer-refund-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    recordHammerRetryDispatch(root, identity, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD });
    updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, workerClass: 'hammer',
      reviewedSha, state: 'dispatched', launchRequestId: 'foreign-launch', retryCount: 1,
      lastObservedStatus: 'running', dispatchedAt: '2026-07-06T12:00:00Z' }));
    acquireAmaCloserLease({ rootDir: root, ...identity, now: '2026-07-06T12:00:00Z' });
    updateAmaCloserLease({ rootDir: root, ...identity, status: AMA_CLOSER_LEASE_STATUS.DISPATCHED,
      lrqId: 'foreign-launch', now: '2026-07-06T12:00:00Z' });
    const deps = hammerDispatchDeps({
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status, ticket_ref: 'CONFLICT-PR-42-REBASE' } }),
    });
    await maybeDispatchAmaCloser({ ...hammerDispatchArgs(root), ...deps });
    let ledger = readHammerRetryCapLedger(root, identity);
    assert.equal(ledger.attemptCount, 0);
    assert.equal(ledger.lifetimeAttemptCount, 0);
    const record = readAmaCloserDispatchRecord(root, identity);
    assert.equal(record.launchRequestId, null);
    assert.notEqual(record.outcome, 'failed-without-merge');
    await maybeDispatchAmaCloser({ ...hammerDispatchArgs(root), ...deps });
    ledger = readHammerRetryCapLedger(root, identity);
    assert.equal(ledger.attemptCount, 0);
    assert.equal(ledger.lifetimeAttemptCount, 0);
  });
}
}

test('REBASEPROV-01 ambiguous dispatch cannot charge a conflict owner', async t => {
  const root = mkdtempSync(join(tmpdir(), 'foreign-ambiguous-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deps = hammerDispatchDeps({
    execFileImpl: async () => { throw Object.assign(new Error('Interrupted after dedup'), {
      stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`, launchRequestId: 'foreign-launch' }),
    }); },
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running', ticket_ref: 'CONFLICT-PR-42-REBASE' } }),
  });
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(root), ...deps });
  assert.equal(result.reason, 'non-hammer-launch-not-adopted');
  assert.equal(readHammerRetryCapLedger(root, { repo: REPO, prNumber: PR_NUMBER }), null);
});
for (const ambiguous of [false, true]) {
  test(`REBASEPROV-01 unreadable ${ambiguous ? 'ambiguous' : 'confirmed'} launch retains ownership`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'unverified-launch-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    let spawns = 0;
    let ticket = null;
    const deps = hammerDispatchDeps({
      execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
        if (args[0] === 'dispatch' && args[1] !== 'status') {
          spawns++;
          const receipt = { stdout: JSON.stringify({ launchRequestId: 'unverified-launch' }) };
          if (ambiguous) throw Object.assign(new Error('connection reset after launch'), receipt, { stderr: 'connection reset' });
          return receipt;
        }
        return { stdout: JSON.stringify({ status: 'running' }) };
      },
      readLaunchRequestStatusImpl: () => ticket
        ? { ok: true, row: { status: 'running', ticket_ref: ticket } }
        : { ok: false, reason: 'missing-launch-request-row' },
    });
    const args = hammerDispatchArgs(root);
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
    await maybeDispatchAmaCloser({ ...args, ...deps });
    const record = readAmaCloserDispatchRecord(root, identity);
    assert.equal(record.launchRequestId, null);
    assert.equal(record.state, 'dispatching');
    assert.equal(readAmaCloserLease(root, identity).status, AMA_CLOSER_LEASE_STATUS.PENDING);
    await maybeDispatchAmaCloser({ ...args, ...deps });
    assert.equal(spawns, 1, 'unknown ticket must not permit another spawn');
    assert.equal(readHammerRetryCapLedger(root, identity), null, 'unverified receipts cannot charge a foreign launch');
    ticket = 'CONFLICT-PR-42-REBASE';
    await maybeDispatchAmaCloser({ ...args, ...deps });
    assert.equal(readAmaCloserDispatchRecord(root, identity).launchRequestId, null);
    assert.equal(readHammerRetryCapLedger(root, identity), null);
  });
}

for (const key of ['ticketRef', 'ticket_ref', 'ticket']) {
  for (const ambiguous of [false, true]) {
    test(`REBASEPROV-01 key/value ${key} survives ${ambiguous ? 'interrupted' : 'successful'} dispatch`, async t => {
      const root = mkdtempSync(join(tmpdir(), 'ticket-receipt-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const deps = hammerDispatchDeps({ execFileImpl: async () => {
        const receipt = { stdout: `Starting worker\ndispatchId=dispatch_hammer\nlrq=lrq_hammer\n${key}=CONFLICT-PR-42-REBASE\n` };
        if (ambiguous) throw Object.assign(new Error('Interrupted'), receipt);
        return receipt;
      } });
      const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(root), ...deps });
      assert.equal(result.reason, 'non-hammer-launch-not-adopted');
      assert.equal(readHammerRetryCapLedger(root, { repo: REPO, prNumber: PR_NUMBER }), null);
    });
  }
}

test('REBASEPROV-01 key/value HAM receipt preserves the launched lease during ledger lag', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ham-ticket-receipt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(root), ...hammerDispatchDeps({
    execFileImpl: async () => ({ stdout: 'dispatchId=dispatch_hammer\nlaunchRequestId=lrq_hammer\nticketRef=AMA-PR-3116\n' }),
  }) });
  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, 'lrq_hammer');
});

test('same-head terminal HAM pre-click guard reads the base after default-base admission', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-live-base-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  assert.equal((await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir), ...hammerDispatchDeps(),
  })).dispatched, true);
  let guardCalls = 0;
  const result = await maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, {
      reviewState: { reviewCycleExhausted: true },
      prMetadata: { statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ] },
      dispatchContext: { baseBranch: 'main', defaultBranch: 'main', dispatchedAt: '2026-07-06T12:02:00Z' },
    }),
    ...hammerDispatchDeps(),
    options: validHamTerminalRemediationOptions({ reviewedHead: REVIEWED_HEAD, currentHead: REVIEWED_HEAD }),
    guardStackedBaseImpl: async options => {
      guardCalls++;
      if (guardCalls === 1) {
        assert.equal(options.baseBranch, 'main');
        assert.equal(options.defaultBranch, 'main');
        return null;
      }
      assert.equal(options.baseBranch, undefined, 'click must not reuse admission base');
      assert.equal(options.defaultBranch, undefined);
      return { reason: 'stacked-base-merged', skipMergeAgent: true };
    },
    attemptDaemonCleanMergeImpl: async options => {
      const click = await options.runMergeImpl({ repo: REPO, prNumber: PR_NUMBER, head: REVIEWED_HEAD });
      assert.equal(click.closureHold.reason, 'stacked-base-merged');
      return { disposition: 'deferred', reason: click.closureHold.reason, closureHold: click.closureHold };
    },
    execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      assert.notEqual(args[1], 'merge', 'held click cannot merge');
      return { stdout: JSON.stringify({ status: 'succeeded' }), stderr: '' };
    },
  });
  assert.equal(guardCalls, 2);
  assert.equal(result.reason, 'current-head-hammer-already-ran-needs-operator');
});

for (const advanced of [false, true]) {
  test(`LEASELIVE-01: a 45-minute running launch keeps its ${advanced ? 'target' : 'reviewed'} head lease without another dispatch`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-live-lease-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const headSha = advanced ? ADVANCED_HEAD : REVIEWED_HEAD;
    const identity = { repo: REPO, prNumber: PR_NUMBER, headSha };
    const acquiredAt = '2026-10-01T12:00:00Z';
    acquireAmaCloserLease({ rootDir, ...identity, now: acquiredAt });
    updateAmaCloserLease({ rootDir, ...identity, now: acquiredAt, status: 'dispatched', lrqId: 'synthetic-live-launch' });
    const probes = JSON.parse(fs.readFileSync(new URL('./fixtures/closer-launch-liveness.json', import.meta.url)));
    const deps = hammerDispatchDeps({ readLaunchRequestStatusImpl: async ({ launchRequestId }) => {
      assert.equal(launchRequestId, 'synthetic-live-launch');
      return probes.running;
    } });
    const input = { ...hammerDispatchArgs(rootDir, {
      prMetadata: { headSha },
      dispatchContext: { dispatchedAt: '2026-10-01T12:45:00Z', ...(advanced ? {
        targetRemediationSha: headSha, allowStaleReviewHeadHammerResume: true,
      } : {}) },
    }), ...deps };
    for (let tick = 0; tick < 2; tick++) {
      const result = await maybeDispatchAmaCloser(input);
      assert.equal(result.dispatched, false, JSON.stringify(result));
      assert.notEqual(result.reason, 'stale-dispatched-lease-terminalized');
      assert.equal(readAmaCloserLease(rootDir, identity).status, 'dispatched');
      assert.equal(readAmaCloserLease(rootDir, identity).lrqId, 'synthetic-live-launch');
    }
    assert.equal(deps.execCalls.length, 0, 'no second closer is launched');
  });
}

// RCV-08 consumes the shared producer export; these fixtures never classify
// stderr or copy real worker state.
import { noWorkVerdict } from './fixtures/execution-verdict.mjs';
import { refundUnexecutedHammerDispatch, refundHammerRetryDispatch, grantTransientHammerRetry } from '../src/ama/hammer-retry-cap.mjs';
import { recoveryStatus } from '../src/recovery-status.mjs';

function recoveryFixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'rcv-08-refund-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: 'synthetic/recovery', prNumber: 8 };
  const charge = (launchRequestId, overrides = {}) => recordHammerRetryDispatch(rootDir, identity,
    { jobKey: 'review', headSha: 'head', launchRequestId, dispatchKey: launchRequestId,
      now: '2026-10-24T12:00:00Z', waitBudget: { nominalMs: 600_000, dispatchTimeoutMs: 600_000 }, ...overrides });
  const refund = (launchRequestId, overrides = {}) => refundUnexecutedHammerDispatch(rootDir, identity,
    { jobKey: 'review', headSha: 'head', launchRequestId, executionVerdict: noWorkVerdict(launchRequestId), ...overrides });
  return { rootDir, identity, charge, refund, read: () => readHammerRetryCapLedger(rootDir, identity) };
}

for (const reason of ['credential_before_work', 'boot_killed_before_work', 'hard_quota_before_work']) {
  test(`RCV-08 ${reason} restores charged counters once through either refund API`, t => {
    const f = recoveryFixture(t);
    f.charge('launch');
    assert.equal(f.refund('launch', { executionVerdict: noWorkVerdict('launch', { reason }) }).refunded, true);
    assert.equal(f.read().attemptCount, 0);
    assert.equal(f.read().targetAttemptCount, 0);
    assert.equal(f.read().lifetimeAttemptCount, 0);
    assert.equal(refundHammerRetryDispatch(f.rootDir, f.identity, { jobKey: 'review', headSha: 'head',
      launchRequestId: 'launch', executionVerdict: noWorkVerdict('launch') }).reason, 'already-refunded');
    assert.equal(f.read().retryable || 0, 0, 'no-work does not consume bounded exit refund');
  });
}

test('RCV-08 unknown, progress, remediation failure, incompatible and wrong-attempt verdicts stay charged', t => {
  const f = recoveryFixture(t);
  f.charge('launch');
  for (const overrides of [{ verdict: 'unknown' }, { verdict: 'work_started' }, { verdict: 'work_started', reason: 'productive_progress' },
    { schemaVersion: 2 }, { producer: 'untrusted' }, { attempt: 2 }, { evidenceRefs: [] }, { observedAt: 'bad' }]) {
    assert.equal(f.refund('launch', { executionVerdict: noWorkVerdict('launch', overrides) }).refunded, false);
  }
  for (const overrides of [{ headSha: 'other' }, { jobKey: 'other' }, { launchRequestId: 'other' }]) {
    assert.equal(f.refund('launch', overrides).refunded, false);
  }
  assert.equal(f.refund('uncharged').refunded, false);
  assert.equal(f.read().lifetimeAttemptCount, 1);
});

test('RCV-08 permanent receipts survive more than ten launches, new series and restart/replay', t => {
  const f = recoveryFixture(t);
  for (let i = 0; i < 25; i++) { f.charge(`launch-${i}`); assert.equal(f.refund(`launch-${i}`).refunded, true); }
  f.charge('real', { jobKey: 'new-review', headSha: 'new-head' });
  const before = f.read();
  assert.equal(f.refund('launch-0').reason, 'already-refunded');
  assert.deepEqual(f.read(), before);
  // A crash after counters+receipt commit but before dispatch-record update
  // replays exactly this same call after restart; the same receipt wins.
  assert.equal(Object.keys(before.noWorkRefunds).length, 25);
  assert.equal(before.lifetimeAttemptCount, 1);
});

test('RCV-08 a delayed old-head verdict restores its lifetime charge without debiting the new head/series', t => {
  const f = recoveryFixture(t);
  f.charge('old');
  f.charge('new', { jobKey: 'new-review', headSha: 'new-head' });
  assert.equal(f.refund('old').refunded, true);
  assert.equal(f.read().attemptCount, 1);
  assert.equal(f.read().targetAttemptCount, 1);
  assert.equal(f.read().lifetimeAttemptCount, 1);
});

test('RCV-08 transient allowance is restored only for the launch that consumed it', t => {
  const f = recoveryFixture(t);
  f.charge('real-1'); f.charge('real-2');
  assert.equal(grantTransientHammerRetry(f.rootDir, f.identity, { jobKey: 'review', headSha: 'head' }).granted, true);
  f.charge('no-work');
  assert.equal(f.read().transientRetryHeads.head, 1);
  assert.equal(f.refund('no-work').refunded, true);
  assert.equal(f.read().transientRetryHeads.head, 0);
  assert.equal(f.read().attemptCount, 1);
  assert.equal(f.read().lifetimeAttemptCount, 2);
  assert.equal(f.refund('no-work').refunded, false);
  assert.equal(f.read().transientRetryHeads.head, 0);
});

test('RCV-08 activation reports observed adapter adoption, live config, ages and missing evidence honestly', async t => {
  const f = recoveryFixture(t);
  const args = { rootDir: f.rootDir, nowMs: Date.parse('2026-10-24T12:01:00Z'),
    readVerdictsImpl: async () => ({ ok: true, source: 'synthetic-export', verdicts: [] }),
    configImpl: () => ({ get: () => 600_000 }) };
  assert.equal((await recoveryStatus(args)).consumer.active, false);
  f.charge('launch');
  const status = await recoveryStatus(args);
  assert.equal(status.consumer.active, true);
  assert.equal(status.consumer.ageSeconds, 60);
  assert.equal(status.consumer.sourceHealthy, true);
  assert.deepEqual(status.waitInventory.missing, []);
  for (const budget of Object.values(status.budgets)) assert.equal(budget.refundable, true);
  assert.equal((await recoveryStatus({ ...args, nowMs: args.nowMs + 86400_000 })).consumer.active, false);
  assert.equal((await recoveryStatus({ ...args, readVerdictsImpl: async () => { throw new Error('synthetic secret'); } })).consumer.sourceHealthy, false);
  assert.equal(JSON.stringify(await recoveryStatus(args)).includes('synthetic secret'), false);
});


test('RCV-08 charge timestamps default to the current time and remain stable on replay', t => {
  const f = recoveryFixture(t);
  const before = Date.now();
  f.charge('omitted', { now: undefined });
  f.charge('null', { now: null });
  const after = Date.now();
  const charges = f.read().dispatchCharges;
  for (const key of ['omitted', 'null']) {
    const timestamp = Date.parse(charges[key].chargedAt);
    assert.ok(timestamp >= before && timestamp <= after);
    assert.equal(new Date(timestamp).toISOString(), charges[key].chargedAt);
  }
  f.charge('omitted', { now: '2026-10-25T00:00:00Z' });
  assert.equal(f.read().dispatchCharges.omitted.chargedAt, charges.omitted.chargedAt);
  f.charge('explicit');
  assert.equal(f.read().dispatchCharges.explicit.chargedAt, '2026-10-24T12:00:00Z');
});

test('RCV-08 recovered charges retain only fresh timestamped dispatch wait evidence', async t => {
  const f = recoveryFixture(t);
  const args = { rootDir: f.rootDir, nowMs: Date.parse('2026-10-24T12:01:00Z'),
    readVerdictsImpl: async () => ({ ok: true, verdicts: [] }),
    configImpl: () => ({ get: () => 600_000 }) };
  const missing = ['runtime-dispatch-wait-observation'];
  f.charge('recovered-only', { waitBudget: null, now: '2026-10-24T12:00:30Z' });
  assert.deepEqual((await recoveryStatus(args)).waitInventory.missing, missing);
  // Written later, but observed earlier: timestamp order, not insertion order, wins.
  f.charge('actual-dispatch');
  const status = await recoveryStatus(args);
  assert.equal(status.consumer.observedAt, '2026-10-24T12:00:30Z');
  assert.equal(status.consumer.ageSeconds, 30);
  assert.deepEqual(status.waitInventory.observedDispatch,
    { nominalMs: 600_000, dispatchTimeoutMs: 600_000 });
  assert.deepEqual(status.waitInventory.missing, []);
  // The consumer remains fresh at this boundary, but the earlier wait has expired.
  const staleWait = await recoveryStatus({ ...args, nowMs: Date.parse('2026-10-25T12:00:01Z') });
  assert.equal(staleWait.consumer.active, true);
  assert.deepEqual(staleWait.waitInventory.missing, missing);
  f.charge('invalid-timestamp', { now: 'invalid' });
  assert.deepEqual((await recoveryStatus(args)).waitInventory.missing, []);
  f.charge('invalid-budget', { now: '2026-10-24T12:00:45Z', waitBudget: { dispatchTimeoutMs: 2 ** 31 } });
  assert.deepEqual((await recoveryStatus(args)).waitInventory.missing, missing);
});

import { spawnSync as recoverySpawnSync } from 'node:child_process';

test('RCV-08 crash after atomic rename recovers the committed refund and releases its lock', t => {
  const f = recoveryFixture(t);
  f.charge('crash-launch');
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { refundUnexecutedHammerDispatch } from './src/ama/hammer-retry-cap.mjs';
    import { noWorkVerdict } from './test/fixtures/execution-verdict.mjs';
    const rename = fs.renameSync;
    fs.renameSync = (...args) => { rename(...args); process.exit(0); };
    syncBuiltinESMExports();
    refundUnexecutedHammerDispatch(process.argv[1], {repo:'synthetic/recovery',prNumber:8},
      {jobKey:'review',headSha:'head',launchRequestId:'crash-launch',executionVerdict:noWorkVerdict('crash-launch')});
  `;
  const result = recoverySpawnSync(process.execPath, ['--input-type=module', '-e', script, f.rootDir],
    { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.refund('crash-launch').reason, 'already-refunded');
  assert.equal(f.read().lifetimeAttemptCount, 0);
  f.charge('after-restart');
  assert.equal(f.read().lifetimeAttemptCount, 1);
});

test('RCV-08 duplicate native receipts cannot charge one launch twice under a new dispatch key', t => {
  const f = recoveryFixture(t);
  f.charge('launch');
  f.charge('launch', { dispatchKey: 'different-key' });
  assert.equal(f.read().lifetimeAttemptCount, 1);
  assert.equal(f.refund('launch', { dispatchKey: 'different-key' }).refunded, true);
  assert.equal(f.read().lifetimeAttemptCount, 0);
});

test('RCV-08 returning to an old target SHA does not refund the new target epoch', t => {
  const f = recoveryFixture(t);
  f.charge('old');
  f.charge('middle', { headSha: 'middle-head' });
  f.charge('returned');
  assert.equal(f.refund('old').refunded, true);
  assert.equal(f.read().targetAttemptCount, 1);
  assert.equal(f.read().lifetimeAttemptCount, 2);
});

test('RCV-08 canonical verdict after an exit refund returns only the remaining lifetime allowance', t => {
  const f = recoveryFixture(t);
  f.charge('launch');
  assert.equal(refundHammerRetryDispatch(f.rootDir, f.identity,
    { jobKey: 'review', headSha: 'head', launchRequestId: 'launch' }).refunded, true);
  assert.equal(f.read().attemptCount, 0);
  assert.equal(f.read().lifetimeAttemptCount, 1);
  assert.equal(f.refund('launch').refunded, true);
  assert.equal(f.read().lifetimeAttemptCount, 0);
  assert.equal(f.read().attemptCount, 0);
  assert.deepEqual(f.read().noWorkRefunds.launch.budgets,
    { head: false, pr: false, lifetime: true, transient: false });
});


test('HAMVALIDORPHAN-01 worker_crashed after validation resumes under the existing attempt cap and pages', async t => {
  _resetHammerRetryCapAlertDebounceForTests();
  const { resolveClosureNextAction } = await import('../src/ama/closure-next-action.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-validated-orphan-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const pages = [];
  let launches = 0;
  const deps = hammerDispatchDeps({
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed', failure_class: 'worker_crashed' } }),
    execFileImpl: async (_cmd, args) => {
        if (args[0] === "build-completions" && args[1] === "record-merge") return {stdout: JSON.stringify({status:"recorded",event_id:"synthetic-event"}),stderr:""};
      if (args[0] === 'dispatch' && args[1] === 'status') return { stdout: '{"status":"failed"}', stderr: '' };
      if (args[0] !== 'dispatch' || !args.includes('--pr')) return { stdout: '{}', stderr: '' };
      launches++;
      return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR_NUMBER}`,
        dispatchId: `fixture-${launches}`, launchRequestId: `fixture-launch-${launches}` }), stderr: '' };
    },
    deliverAlertImpl: async (...args) => { pages.push(args); },
  });
  const run = async minute => {
    const args = hammerDispatchArgs(rootDir, {
      prMetadata: { headSha: ADVANCED_HEAD, statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
      dispatchContext: { targetRemediationSha: ADVANCED_HEAD, dispatchRecordHeadSha: REVIEWED_HEAD,
        allowStaleReviewHeadHammerResume: true, liveHeadCloserAuthored: true,
        dispatchedAt: `2026-07-06T12:${String(minute).padStart(2, '0')}:00Z` },
    });
    const sharedNextAction = await resolveClosureNextAction({ input: { reviewState: args.reviewState,
      currentHead: ADVANCED_HEAD, hammerHead: { headSha: ADVANCED_HEAD, reason: 'hammer-validated-head' },
      lease: null, roundsLeft: false, checks: 'SUCCESS' },
      subjectKey: `${REPO}#${PR_NUMBER}`, candidate: { headSha: ADVANCED_HEAD, prState: 'OPEN', mergeable: 'MERGEABLE' },
      autonomousMergeExecutionEnabled: true, observedAt: args.dispatchContext.dispatchedAt });
    return maybeDispatchAmaCloser({ ...args, ...deps, sharedNextAction,
      resolveHamTerminalRemediationEvidenceImpl: async () => null });
  };
  const first = await run(0);
  assert.equal(first.dispatched, true, JSON.stringify(first));
  writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), repo: REPO, prNumber: PR_NUMBER,
    headSha: ADVANCED_HEAD,
    attempt: { outcome: 'deferred', reason: 'validation-complete',
      headMatchEvidence: 'ham_terminal_remediation_validated', validatedHead: ADVANCED_HEAD,
      eligibilityTrace: { trace: { hamTerminalRemediation: { ok: true } } } } });
  const resumed = await run(10);
  assert.equal(resumed.dispatched, true, JSON.stringify(resumed));
  assert.notEqual(resumed.launchRequestId, first.launchRequestId);
  let result = resumed;
  for (const minute of [20, 30, 40]) result = await run(minute);
  assert.equal(result.dispatched, false);
  assert.match(result.reason, /(?:hammer-retry-cap-exhausted|dispatch-retry-exhausted)/);
  assert.ok(launches <= HAMMER_RETRY_CAP_TOTAL_DISPATCHES);
  assert.ok(pages.length > 0, 'attempt exhaustion must use the existing escalation');
});


for (const reason of ['worker-observation-scope-denied','worker-observation-unavailable']) {
  test(`capture ${reason} permits hammer startup through missing-capture reconciliation`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'capture-degraded-'));
    t.after(() => rmSync(rootDir, {recursive:true,force:true}));
    const warnings = [];
    const result = await maybeDispatchAmaCloser({
      ...hammerDispatchArgs(rootDir),
      ...hammerDispatchDeps({
        readBuildCompletionSignalForPrImpl:() => ({ok:false,reason}),
        logger:{log(){},info(){},error(){},warn:message => warnings.push(message)},
      }),
    });
    assert.equal(result.dispatched, true, JSON.stringify(result));
    const record = readAmaCloserDispatchRecord(rootDir, {repo:REPO,prNumber:PR_NUMBER,headSha:REVIEWED_HEAD});
    assert.equal(record.mergeCaptureReadReason, result.mergeCaptureReadReason);
    assert.equal(record.mergeCaptureReadAt, '2026-07-06T12:00:00Z');
    assert.match(warnings.join('\n'), reason.endsWith('scope-denied')
      ? /merge-capture-read-scope-denied/ : /merge-capture-read-unavailable/);
  });
}

test('APPROVALREARM-01: watcher approval consumes a truncated-clock launch once and pages a capped second refusal', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'approval-rearm-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  // All ticket-specific identities are fabricated.
  const identity = { repo: 'fixture-owner/fixture-repo', prNumber: 900001 };
  const headSha = 'd'.repeat(40);
  const hqRoot = join(rootDir, 'hq-fixture');
  const refusal = { outcome: 'failed-without-merge', attemptPhase: 'hammer-gh-pr-merge',
    reason: 'operator-label-required:operator-approved', validatedHead: headSha };
  for (let i = 1; i <= 2; i++) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: headSha, headSha,
      launchRequestId: `fixture-prior-${i}`, now: `2026-01-01T00:0${i}:00Z` });
    writeAmaAuditEntry({ hqRoot, ...identity, headSha, attempt: { ...refusal, launchRequestId: `fixture-prior-${i}` },
      now: `2026-01-01T00:0${i}:10Z` });
  }
  updateAmaCloserDispatchRecord(rootDir, { ...identity, headSha }, () => ({ ...identity, headSha,
    reviewedSha: headSha, targetRemediationSha: headSha, state: 'failed-without-merge',
    workerClass: 'hammer', retryCount: 2, launchRequestId: 'fixture-prior-2', dispatchedAt: '2026-01-01T00:02:00Z' }));
  let launches = 0;
  const alerts = [];
  const statusReads = new Set();
  const deps = hammerDispatchDeps({ deliverAlertImpl: async (text, options) => alerts.push({ text, options }), execFileImpl: async (_cmd, args) => {
    if (args[0] === 'dispatch' && args[1] === 'status') {
      statusReads.add(args[2]);
      // Keep the CLI status inconclusive so the test exercises the audit
      // and ledger fallback without retrying a malformed CLI response.
      return { stdout: '{"status":"unknown"}', stderr: '' };
    }
    if (args[0] !== 'dispatch' || !args.includes('--pr')) return { stdout: '{}', stderr: '' };
    launches++;
    return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${identity.prNumber}`, dispatchId: 'fixture-dispatch',
      launchRequestId: 'fixture-rearmed-launch' }), stderr: '' };
  } });
  const invoke = labels => maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, { reviewState: { headSha, prAuthor: 'fixture-builder' },
      prMetadata: { ...identity, headSha, labels, author: 'fixture-builder' },
      dispatchContext: { ...identity, hqRoot, reviewedSha: headSha,
        reviewedBy: 'fixture-reviewer', prUrl: `https://github.com/${identity.repo}/pull/${identity.prNumber}`,
        dispatchedAt: '2026-01-01T04:00:00Z' } }), ...deps,
  });
  assert.equal((await invoke([])).dispatched, false);
  assert.equal((await invoke(['fixture-unrelated'])).dispatched, false);
  assert.equal(launches, 0);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, 2);
  const invokeWatcher = () => maybeDispatchAmaClosureFor({
    rootDir, repoPath: identity.repo, prNumber: identity.prNumber, currentRevisionRef: headSha,
    env: { HQ_ROOT: hqRoot }, labelNames: ['operator-approved'], logger: deps.logger,
    now: () => Date.parse('2026-01-01T04:00:00.500Z'),
    reviewStateRow: { review_status: 'posted', reviewer: 'codex', reviewer_head_sha: headSha,
      posted_at: '2026-01-01T00:00:00Z', review_body: '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Fixture finding\n\n## Verdict\nComment only' },
    dispatchJob: { remediationStopCode: 'max-rounds-reached' },
    candidate: { headSha, riskClass: 'low', prState: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] },
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => hammerDispatchArgs(rootDir).cfg }),
    fetchLatestHeadReviewBodiesImpl: async () => ['## Blocking issues\n- None.\n\n## Non-blocking issues\n- Fixture finding\n\n## Verdict\nComment only'],
    fetchMergedProtectiveDependentsImpl: async () => [],
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    observeClosureWaitImpl: async () => ({ exhausted: true, retryAfterMs: 30000 }),
    deliverAlertImpl: deps.deliverAlertImpl,
    maybeDispatchAmaCloserImpl: args => maybeDispatchAmaCloser({ ...args, ...deps,
      // Retain both classification retries without real 20/40-second waits.
      operatorLabelClassificationRetryDelaysMs: [0, 0],
      guardStackedBaseImpl: async () => null,
      dispatchContext: { ...hammerDispatchArgs(rootDir).dispatchContext, ...args.dispatchContext,
        hqRoot, dispatchedAt: '2026-01-01T04:00:00Z' } }),
  });
  // A real busy ledger must defer both production call sites without aborting.
  const lock = openSync(hammerRetryCapFilePath(rootDir, identity) + '.lock', 'a');
  try {
    fsExt.flockSync(lock, 'exnb');
    assert.equal((await invoke(['operator-approved'])).dispatched, false);
    assert.equal((await invokeWatcher()).dispatched, false);
  } finally { closeSync(lock); }
  const approved = await invokeWatcher();
  assert.equal(approved.dispatched, true, JSON.stringify(approved));
  assert.equal(launches, 1);
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(ledger.operatorApprovalRearms[headSha].grantedAt, '2026-01-01T04:00:00.500Z');
  assert.equal(ledger.attemptCount, 3, 'approval does not erase executed attempts');
  assert.equal(ledger.operatorApprovalRearms[headSha].reason, 'operator-approval-applied');
  assert.equal(ledger.operatorApprovalRearms[headSha].state, 'consumed');
  const alertsBeforeSecondRefusal = alerts.length;
  writeAmaAuditEntry({ hqRoot, ...identity, headSha, attempt: { ...refusal,
    launchRequestId: 'fixture-rearmed-launch' }, now: '2026-01-01T04:00:10Z' });
  for (const labels of [['operator-approved'], [], ['operator-approved', 'fixture-unrelated']]) {
    assert.equal((await invoke(labels)).dispatched, false);
  }
  assert.equal(alerts.length, alertsBeforeSecondRefusal + 1, 'the re-armed refusal pages once even after the prior cap page');
  assert.equal(launches, 1, 'a second refusal and label toggles cannot replenish the grant');
  assert.deepEqual(statusReads, new Set(['fixture-prior-2', 'fixture-rearmed-launch']));
});

// CLOSERGATES-01: a hammer that pushed and validated this head, then exhausted
// a transient closure gate, left a receipt. The next launch is closure-only.
function recordClosureResumeFixture(rootDir, headSha) {
  return recordClosureResume({ gate: 'protection', env: {
    HAM_HQ_ROOT: join(rootDir, 'hq-root'), HAM_REPO: REPO, HAM_PR_NUMBER: String(PR_NUMBER),
    HAM_REVIEWED_SHA: MERGE_COMMIT, POST_REMEDIATION_SHA: headSha, HAM_PUBLISHED_AUDIT_HEAD: headSha,
    HAM_AUDIT_COMMENT_BODY: `HAM-Validated-Head: ${headSha}`, HQ_LAUNCH_REQUEST_ID: 'lrq_prior_closer' } });
}

test('CLOSERGATES-01: a closure-resume receipt on the live head dispatches a closure-only hammer', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closergates-dispatch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  assert.ok(recordClosureResumeFixture(rootDir, REVIEWED_HEAD));
  const prompts = [];
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps({ writeFileImpl: (_dir, _path, prompt) => prompts.push(prompt) }) });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.match(prompts.at(-1), /## Closure resume \(CLOSERGATES-01\)/);
  assert.match(prompts.at(-1), /runs ONLY the closure gates and the merge/);
  const record = readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
  assert.deepEqual(record.closureResume, { validatedHead: REVIEWED_HEAD, gate: 'protection',
    launchRequestId: 'lrq_prior_closer' });
  const handed = JSON.parse(fs.readFileSync(join(record.scratchDir, CLOSURE_RESUME_FILE), 'utf8'));
  assert.equal(handed.validatedHead, REVIEWED_HEAD);
  assert.equal(handed.gate, 'protection');
});

test('CLOSERGATES-01: a receipt for a head that moved is void; the launch runs the normal procedure', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'closergates-dispatch-moved-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  assert.ok(recordClosureResumeFixture(rootDir, ADVANCED_HEAD));
  const prompts = [];
  const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir),
    ...hammerDispatchDeps({ writeFileImpl: (_dir, _path, prompt) => prompts.push(prompt) }) });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.doesNotMatch(prompts.at(-1), /Closure resume/);
  const record = readAmaCloserDispatchRecord(rootDir, { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD });
  assert.equal(record.closureResume, undefined);
  assert.equal(fs.existsSync(join(record.scratchDir, CLOSURE_RESUME_FILE)), false);
});


for (const scenario of [
  { name: 'same incident', jobKey: REVIEWED_HEAD, minutes: 10, count: 5, charged: 1 },
  { name: 'expired incident', jobKey: REVIEWED_HEAD, minutes: 30, count: 1, charged: 0 },
  { name: 'new job', jobKey: ADVANCED_HEAD, minutes: 10, count: 1, charged: 0 },
]) test(`overload exhaustion inheritance is bounded: ${scenario.name}`, async t => {
  const { deferHammerRetryDispatch } = await import('../src/ama/hammer-retry-cap.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'overload-window-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER };
  const start = '2026-07-06T12:00:00Z';
  const evidence = { phase: 'read', deadline_seconds: 30, scaled_budget_seconds: 180, load_multiplier: 6 };
  recordHammerRetryDispatch(rootDir, identity, { jobKey: scenario.jobKey, headSha: REVIEWED_HEAD, now: start });
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  writeFileSync(hammerRetryCapFilePath(rootDir, identity), JSON.stringify({ ...ledger, lastOverloadDeferral: {
    owner: `${REPO}#${PR_NUMBER}`, deferralCount: 5, overloadAlert: true,
    jobKey: REVIEWED_HEAD, exhaustedAt: start,
  } }));
  const result = deferHammerRetryDispatch(rootDir, identity, { jobKey: scenario.jobKey,
    headSha: REVIEWED_HEAD, launchRequestId: 'new-overload', overloadEvidence: evidence,
    now: new Date(Date.parse(start) + scenario.minutes * 60_000).toISOString() });
  assert.equal(result.overloadDeferral.deferralCount, scenario.count);
  assert.equal(result.attemptCount, scenario.charged);
});

test('HAMSELFERRORS-01 / INCONCLUSIVERETRY-01b: real dispatch refunds harness stops, preserves all budgets, surfaces once and keeps an owned retry with backoff', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'synthetic-self-error-dispatch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: REPO, prNumber: PR_NUMBER, headSha: REVIEWED_HEAD };
  let launches = 0, endedLaunch = null, pages = 0;
  const deps = hammerDispatchDeps({
    readLaunchRequestStatusImpl: ({ launchRequestId }) => ({ ok: true,
      row: { status: launchRequestId === endedLaunch ? 'succeeded' : 'running' } }),
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] === 'status') return { stdout: '{"status":"succeeded"}' };
      if (argv[0] === 'dispatch' && argv[1] === '--priority') return { stdout: JSON.stringify({
        ticketRef: `AMA-PR-${PR_NUMBER}`, launchRequestId: `synthetic-self-error-${++launches}`,
        dispatchId: `synthetic-self-error-dispatch-${launches}` }) };
      return { stdout: '{}' };
    },
    deliverAlertImpl: async (_text, options) => {
      if (options?.event === 'ama_closer.inconclusive_retry_surfaced') pages++;
      return { ok: true };
    },
  });
  const at = seconds => new Date(Date.parse('2026-01-01T00:00:00Z') + seconds * 1000).toISOString();
  const run = seconds => maybeDispatchAmaCloser({
    ...hammerDispatchArgs(rootDir, { dispatchContext: { dispatchedAt: at(seconds) } }), ...deps,
  });
  assert.equal((await run(0)).dispatched, true);
  for (let count = 1; count <= 3; count++) {
    const now = count * 600;
    endedLaunch = readAmaCloserDispatchRecord(rootDir, identity).launchRequestId;
    writeAmaAuditEntry({ hqRoot: join(rootDir, 'hq-root'), ...identity, now: at(now),
      attempt: { outcome: 'failed-without-merge', reason: 'controller-setup-failed',
        attemptPhase: 'hammer-early-exit', launchRequestId: endedLaunch } });
    const result = await run(now);
    assert.equal(result.dispatched, count < 3, JSON.stringify(result));
    assert.notEqual(result.reason, 'dispatch-retry-exhausted');
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) {
      assert.equal(ledger[key], count < 3 ? 1 : 0, 'only the active replacement is charged: ' + key);
    }
    assert.equal(ledger.selfErrorRefunds[REVIEWED_HEAD].length, count);
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity).unexecutedRefundCount, count);
    if (count === 3) {
      assert.equal(result.reason, 'closer-inconclusive-retry-backoff');
      assert.notEqual(result.needsOperator, true, 'an owned retry is never a park');
      assert.equal(result.ownedRetry.attempt, 3);
      assert.equal(Date.parse(result.ownedRetry.nextAttemptAt) - Date.parse(at(now)), 5 * 60_000);
      for (const poll of [now + 1, now + 200]) {
        const repeated = await run(poll);
        assert.equal(repeated.dispatched, false);
        assert.equal(repeated.reason, 'closer-inconclusive-retry-backoff');
      }
      const retried = await run(now + 300);
      assert.equal(retried.dispatched, true, JSON.stringify(retried));
    }
  }
  assert.equal(launches, 4);
  assert.equal(pages, 1);
});
