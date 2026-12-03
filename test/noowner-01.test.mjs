import './helpers/rate-limit-state-isolation.mjs';
import { closerProcessFixture } from './helpers/closer-process-fixture.mjs';
// NOOWNER-01 (SEV1): a PR whose hammer cannot launch or has stopped never sits
// without an owner. Each case is built from the 2026-10-10 watcher log lines
// quoted in the ticket; every test here fails on the pre-NOOWNER-01 main.
import { assertHoldRecord } from '../src/ama/hold-record.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

import { primaryChangeFixture } from './helpers/primary-change.mjs';
import {
  __testables__,
  _resetHammerRetryCapAlertDebounceForTests,
  maybeDispatchAmaCloser,
  readAmaCloserDispatchRecord,
  updateAmaCloserDispatchRecord,
} from '../src/ama/dispatch-closer.mjs';
import { acquireAmaCloserLease, readAmaCloserLease, AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS } from '../src/ama/closer-lease.mjs';
import { amaAuditFilePath, readAmaAuditEntry, writeAmaAuditEntry } from '../src/ama/audit.mjs';
import {
  _resetPrelaunchRefusalPageDebounceForTests,
  PRELAUNCH_REFUSAL_SLOW_RETRY_WINDOW_MS,
} from '../src/ama/prelaunch-refusal-retry.mjs';
import {
  _resetHammerStopHoldPageDebounceForTests,
  changedHammerStopInputs,
  evaluateHammerStopHold,
  hammerStopInputs,
  hammerStopPrIsConflicting,
  isInfrastructureStop,
  isRepairableNoMerge,
  HAMMER_TRANSIENT_STOP_HOLD_REASON,
  HAMMER_TRANSIENT_STOP_BACKOFF_MS,
  readHammerStopForHead,
  readHammerStopHoldForHead,
} from '../src/ama/hammer-stop-hold.mjs';
import { evaluateHammerRetryCap, HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES, readHammerRetryCapLedger, recordHammerRetryDispatch } from '../src/ama/hammer-retry-cap.mjs';
import { recoverAmaAutomation } from '../src/ama/automated-recovery.mjs';
import {
  closerHeadRereviewDeclinedReason,
  declineSuppressedAmaRecoveryRereview,
} from '../src/closer-head-rereview-decline.mjs';
import { tryRetriggerRemediationFromLabel } from '../src/follow-up-retrigger-label.mjs';
import { handOffRetriggerWithoutJob } from '../src/retrigger-no-job-handoff.mjs';
import { findLatestFollowUpJob } from '../src/operator-retrigger-helpers.mjs';
import { ensureReviewStateSchema } from '../src/review-state.mjs';
import { REREVIEW_CI_BLOCKED_STATUS } from '../src/review-statuses.mjs';

const CURRENT_USER = userInfo().username || process.env.USER || 'unknown';
const SILENT = { log() {}, info() {}, warn() {}, error() {} };

function tmpRoot(t, prefix) {
  const rootDir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}

function closerArgs(rootDir, { repo, prNumber, reviewedSha, headSha, reviewState = {}, prMetadata = {}, dispatchContext = {} }) {
  return {
    reviewState: {
      verdict: 'comment-only',
      reviewCycleExhausted: true,
      headSha: reviewedSha,
      riskClass: 'low',
      remediationPending: false,
      blockingFindingState: 'known',
      blockingFindingCount: 0,
      nonBlockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      operatorApprovedEvidence: null,
      prAuthor: 'builder',
      ...reviewState,
    },
    prMetadata: {
      prNumber,
      title: 'fixture',
      headSha,
      isOpen: true,
      isDraft: false,
      mergeableState: 'MERGEABLE',
      labels: [],
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }],
      branchProtection: { requiredContexts: [] },
      author: 'builder',
      ...prMetadata,
    },
    cfg: {
      enabled: true,
      workerClass: 'hammer',
      mergeMethod: 'squash',
      eligibility: { riskClasses: ['low'], highRiskRequiresTwoKey: false },
      branchProtection: { required: false },
    },
    dispatchContext: {
      rootDir,
      repo,
      prUrl: `https://github.com/${repo}/pull/${prNumber}`,
      reviewedSha,
      targetRemediationSha: headSha,
      dispatchRecordHeadSha: headSha,
      riskClass: 'low',
      requiredGateContext: 'agent-os/adversarial-gate',
      reviewedBy: 'codex-reviewer-lacey',
      reviewer: 'codex',
      parentSession: 'session:test:watcher',
      hqPath: '/bin/hq-test',
      hqRoot: join(rootDir, 'hq-root'),
      hqOwnerUser: CURRENT_USER,
      currentUser: CURRENT_USER,
      closerTokenRollupPollDelaysMs: [],
      livePrProbeImpl: async () => ({ state: 'OPEN', headBranchExists: true, headRefName: 'feature/x' }),
      ...dispatchContext,
    },
  };
}

function closerDeps({ dispatch, alerts = [], status = null } = {}) {
  const execCalls = [];
  return {
    execCalls,
    alerts,
    fetchPrimaryChangeImpl: async ({ headSha }) => primaryChangeFixture(headSha),
    execFileImpl: async (cmd, args) => {
      execCalls.push({ cmd, args });
      if (args[0] === 'dispatch' && args[1] === 'status') {
        return { stdout: JSON.stringify(status || { status: 'running' }), stderr: '' };
      }
      if (dispatch) return dispatch(cmd, args);
      return { stdout: JSON.stringify({ ticketRef: args[args.indexOf('--ticket') + 1], dispatchId: 'dispatch_hammer', launchRequestId: 'lrq_hammer' }), stderr: '' };
    },
    readLaunchRequestStatusImpl: () => status ? ({ ok: true, row: status, retryChain: [] })
      : ({ ok: false, reason: 'missing-launch-request-row' }),
    readTemplateImpl: () => 'hammer prompt <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readPullRequestStateImpl: () => null,
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => status ? ({ ok: true, row: { signal_kind: 'merged' } })
      : ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    fetchPullRequestRollupImpl: async () => ({ state: 'OPEN', comments: [] }),
    deliverAlertImpl: async (text, options) => { alerts.push({ text, options }); },
    logger: SILENT,
  };
}

const hqLaunches = (deps) => deps.execCalls.filter((call) => call.args[0] === 'dispatch' && call.args[1] !== 'status');

test('COMPANIONFLOAT-01 generic recovery does not spend or separately escalate companion waits', async t => {
  const rootDir = tmpRoot(t, 'companion-recovery-');
  for (const now of [0, 30 * 60 * 60_000]) {
    const result = await recoverAmaAutomation({ rootDir, repo: 'example/project', prNumber: 3,
      headSha: 'a'.repeat(40), result: { dispatched: false, recoveryWait: true, reason: 'hammer-stop-awaiting-companion' },
      now: () => now, logger: SILENT,
      requestRereviewImpl: async () => assert.fail('companion wait must not request review'),
      dispatchHammer: async () => assert.fail('companion wait must not dispatch'),
      pageImpl: async () => assert.fail('companion hold owns the only escalation') });
    assert.equal(result.recovery.action, 'companion');
    assert.equal(result.recovery.attempts, 0);
  }
});

for (const genuineAttempts of [0, 2]) test(`COMPANIONFLOAT-01 float admits one launch after waits while retaining ${genuineAttempts} genuine failure charges`, async t => {
  const rootDir = tmpRoot(t, 'companion-closer-');
  const identity = { repo: 'example/project', prNumber: 3, headSha: 'a'.repeat(40) };
  const at = '2026-01-01T00:00:00Z';
  const merge = 'c'.repeat(40);
  const args = closerArgs(rootDir, { ...identity, reviewedSha: identity.headSha,
    prMetadata: { baseSha: 'b'.repeat(40) }, dispatchContext: { dispatchedAt: at } });
  for (let i = 0; i < genuineAttempts; i++) {
    const launchRequestId = `real-${i}`;
    recordHammerRetryDispatch(rootDir, identity, { jobKey: identity.headSha, headSha: identity.headSha,
      launchRequestId, now: at });
    writeAmaAuditEntry({ hqRoot: args.dispatchContext.hqRoot, ...identity, now: at,
      attempt: { outcome: 'failed-without-merge', reason: 'ci-not-green', path: 'hammer', head: identity.headSha, launchRequestId } });
  }
  for (const launchRequestId of ['wait-a', 'wait-b', 'wait-c']) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: identity.headSha, headSha: identity.headSha,
      launchRequestId, now: at });
    writeAmaAuditEntry({ hqRoot: args.dispatchContext.hqRoot, ...identity, now: at,
      attempt: { outcome: 'failed-without-merge', reason: 'companion-submodule-pr-unmerged',
        path: 'hammer', head: identity.headSha, launchRequestId,
        companionWait: { repo: 'example/component', prNumber: 7, submodulePath: 'tools/component' } } });
  }
  updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity, state: 'dispatch-failed', retryCount: 3 + genuineAttempts }));
  const deps = closerDeps();
  const ordinaryExec = deps.execFileImpl;
  let merged = false, floated = false;
  deps.execFileImpl = async (cmd, argv, options) => {
    if (cmd !== 'gh' || argv[0] !== 'api') return ordinaryExec(cmd, argv, options);
    if (argv[1] === 'repos/example/component/pulls/7') return { stdout: JSON.stringify({ state: merged ? 'closed' : 'open',
      merged_at: merged ? at : null, merge_commit_sha: merged ? merge : null }) };
    if (argv[1].includes('/contents/tools/component')) return { stdout: JSON.stringify({ sha: floated ? merge : 'b'.repeat(40),
      submodule_git_url: 'https://github.com/example/component.git' }) };
    if (argv[1].includes('/compare/')) return { stdout: JSON.stringify({ status: 'behind' }) };
    return ordinaryExec(cmd, argv, options);
  };
  assert.equal((await maybeDispatchAmaCloser({ ...args, ...deps })).reason, 'hammer-stop-awaiting-companion');
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, genuineAttempts);
  args.prMetadata.baseSha = 'd'.repeat(40);
  assert.equal((await maybeDispatchAmaCloser({ ...args, ...deps })).dispatched, false);
  merged = true;
  assert.equal((await maybeDispatchAmaCloser({ ...args, ...deps })).reason, 'hammer-stop-awaiting-companion');
  assert.equal(hqLaunches(deps).length, 0);
  floated = true;
  const result = await maybeDispatchAmaCloser({ ...args, ...deps });
  if (genuineAttempts) {
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'dispatch-retry-exhausted');
    assert.equal(hqLaunches(deps).length, 0);
    return;
  }
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(readAmaCloserLease(rootDir, identity).status, 'dispatched');
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, 1);
  await maybeDispatchAmaCloser({ ...args, ...deps });
  assert.equal(hqLaunches(deps).length, 1);
  assert.equal(deps.alerts.length, 0);
});

for (const reason of ['waiting-on-main', 'targeted-validation-failed']) {
  test(`${reason} hands one launch to ordinary closer admission without paging`, async t => {
    const rootDir = tmpRoot(t, 'hammer-successor-');
    const identity = { repo: 'example/project', prNumber: 3, headSha: 'a'.repeat(40) };
    const args = closerArgs(rootDir, { ...identity, reviewedSha: identity.headSha,
      dispatchContext: { dispatchedAt: '2026-01-01T00:00:00Z' } });
    const baselineFailureBase = 'b'.repeat(40);
    let baseSha = baselineFailureBase;
    const waiting = reason === 'waiting-on-main';
    for (const launchRequestId of waiting ? ['wait-one', 'wait-two'] : ['first-validation']) {
      recordHammerRetryDispatch(rootDir, identity, { jobKey: identity.headSha, headSha: identity.headSha,
        launchRequestId, now: args.dispatchContext.dispatchedAt });
      writeAmaAuditEntry({ hqRoot: args.dispatchContext.hqRoot, ...identity,
        attempt: { outcome: 'failed-without-merge', reason, path: 'hammer', head: identity.headSha,
          launchRequestId, ...(waiting && { baselineFailureBase }) } });
    }
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity, state: 'dispatch-failed',
      retryCount: waiting ? 2 : 1 }));
    const deps = closerDeps();
    let probes = 0;
    const evaluateHammerStopHoldImpl = options => evaluateHammerStopHold({ ...options,
      readLivePrImpl: async () => {
        probes++;
        return { prState: 'open', headSha: identity.headSha.toUpperCase(), baseSha };
      } });
    const tick = () => maybeDispatchAmaCloser({ ...args, ...deps, evaluateHammerStopHoldImpl });
    if (waiting) {
      const start = args.dispatchContext.dispatchedAt;
      assert.equal((await tick()).reason, 'waiting-on-main');
      baseSha = null;
      args.dispatchContext.dispatchedAt = minutesAfter(start, 1);
      assert.equal((await tick()).reason, 'waiting-on-main');
      assert.equal(probes, 1);
      args.dispatchContext.dispatchedAt = minutesAfter(start, 5);
      assert.equal((await tick()).reason, 'waiting-on-main');
      assert.equal(probes, 2);
      assert.equal(hqLaunches(deps).length, 0);
      baseSha = 'c'.repeat(40);
      args.dispatchContext.dispatchedAt = minutesAfter(start, 10);
      args.dispatchContext.mainWaitRelease = await evaluateHammerStopHoldImpl({ ...identity, rootDir,
        hqRoot: args.dispatchContext.hqRoot, now: args.dispatchContext.dispatchedAt, logger: SILENT });
    } else {
      const start = args.dispatchContext.dispatchedAt;
      for (const minute of [0, 1, 4]) {
        args.dispatchContext.dispatchedAt = minutesAfter(start, minute);
        const result = await tick();
        assert.equal(result.reason, 'hammer-stop-transient-backoff');
        assert.equal(Date.parse(result.hammerStop.retryAfter), Date.parse(minutesAfter(start, 5)));
        assert.equal(hqLaunches(deps).length, 0);
      }
      args.dispatchContext.dispatchedAt = minutesAfter(start, 5);
    }
    const result = await tick();
    assert.equal(result.dispatched, true, JSON.stringify(result));
    if (waiting) assert.equal(probes, 3, 'the release tick reuses the watcher probe');
    assert.equal(readAmaCloserLease(rootDir, identity).status, 'dispatched');
    await tick();
    assert.equal(hqLaunches(deps).length, 1);
    assert.equal(deps.alerts.length, 0);
    assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, waiting ? 1 : 2);
  });
}

for (const failsDelivery of [false, true]) test(`waiting-on-main pages once ${failsDelivery ? 'after retrying a delivery failure' : 'at its deadline'}`, async t => {
  const rootDir = tmpRoot(t, 'main-wait-deadline-');
  const headSha = 'a'.repeat(40), baselineFailureBase = 'b'.repeat(40);
  const identity = { rootDir, hqRoot: rootDir, repo: 'example/project', prNumber: 32, headSha };
  writeAmaAuditEntry({ ...identity, attempt: { path: 'hammer', outcome: 'failed-without-merge',
    reason: 'waiting-on-main', baselineFailureBase } });
  let pages = 0, attempts = 0, probes = 0;
  const warnings = [];
  const observe = minutes => evaluateHammerStopHold({ ...identity, now: minutesAfter('2026-01-01T00:00:00Z', minutes),
    logger: { ...SILENT, warn: warning => warnings.push(warning) }, deliverAlertImpl: async () => {
      attempts++;
      if (failsDelivery && attempts === 1) throw new Error('synthetic outbox failure');
      pages++;
    },
    readLivePrImpl: async () => { probes++; throw new Error('synthetic branch read failure'); } });
  for (const minutes of [0, 1, 1499]) assert.equal((await observe(minutes)).action, 'hold');
  assert.equal(pages, 0);
  for (const minutes of [1500, 1501, 1504]) assert.equal((await observe(minutes)).action, 'hold');
  assert.equal(attempts, 1, 'an outage does not retry on every tick');
  for (const minutes of [1505, 1506, 1510]) assert.equal((await observe(minutes)).action, 'hold');
  assert.equal(pages, 1);
  assert.equal(attempts, failsDelivery ? 2 : 1);
  assert.equal(warnings.length, probes + Number(failsDelivery));
  if (failsDelivery) assert.ok(warnings.some(message => message.includes('synthetic outbox failure')));
  const { stopKey } = readHammerStopForHead(identity);
  const hold = readHammerStopHoldForHead({ ...identity, stopKey });
  assert.equal(Date.parse(hold.lastAlertAttemptAt), Date.parse(hold.escalatedAt));
  assert.equal(Date.parse(hold.escalatedAt),
    Date.parse(minutesAfter('2026-01-01T00:00:00Z', failsDelivery ? 1505 : 1500)));
});

test('repeated target advances spend at most two refunds and preserve the head deadline', async t => {
  const rootDir = tmpRoot(t, 'main-wait-relaunch-');
  const headSha = 'a'.repeat(40);
  const identity = { rootDir, hqRoot: rootDir, repo: 'example/project', prNumber: 33, headSha };
  const chargeIdentity = { jobKey: headSha, headSha };
  const start = '2026-01-01T00:00:00Z';
  let baseSha = 'b'.repeat(40), probes = 0, pages = 0;
  const observe = minutes => evaluateHammerStopHold({ ...identity, now: minutesAfter(start, minutes),
    logger: SILENT, deliverAlertImpl: async () => { pages++; },
    readLivePrImpl: async () => {
      probes++;
      return { prState: 'open', headSha, baseSha };
    } });
  const ledger = () => readHammerRetryCapLedger(rootDir, identity);
  for (const [index, minute] of [0, 300, 900, 1499].entries()) {
    assert.equal(evaluateHammerRetryCap(ledger(), chargeIdentity).capExhausted, false);
    const launchRequestId = `main-wait-${index}`;
    const now = minutesAfter(start, minute);
    recordHammerRetryDispatch(rootDir, identity, { ...chargeIdentity, launchRequestId, now });
    writeAmaAuditEntry({ ...identity, now, attempt: { path: 'hammer', outcome: 'failed-without-merge',
      head: headSha, reason: 'waiting-on-main', launchRequestId, baselineFailureBase: baseSha } });
    assert.equal((await observe(minute)).action, 'hold');
    baseSha = (index + 1).toString().repeat(40);
    assert.equal((await observe(minute + 5)).action, 'release');
    assert.equal((await observe(minute + 6)).action, 'release');
    assert.equal(probes, 2 * (index + 1), 'a released stop does not probe again');
    assert.equal(pages, Number(index === 3), 'the wait expires 25 hours after the first stop');
  }
  assert.equal(evaluateHammerRetryCap(ledger(), chargeIdentity).capExhausted, true);
  assert.equal(ledger().lifetimeAttemptCount, 2);
  assert.equal(Object.values(ledger().dispatchCharges).filter(charge => charge.mainWaitRefund).length, 2);
});

for (const cap of ['series', 'lifetime']) {
  test(`repairable validation failure still pages at the ${cap} cap without a repair owner`, async t => {
    _resetHammerRetryCapAlertDebounceForTests();
    const f = reviewStopFixture(t, 'targeted-validation-failed');
    const count = cap === 'series' ? 2 : HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES;
    const identity = { repo: f.args.dispatchContext.repo, prNumber: 42 };
    for (let i = 0; i < count; i++) recordHammerRetryDispatch(f.rootDir, identity, {
      jobKey: cap === 'lifetime' ? `other-series-${i}` : REVIEW_STOP_HEAD,
      headSha: REVIEW_STOP_HEAD, now: REVIEW_STOP_T0 });
    const deps = closerDeps();
    const reason = cap === 'series' ? 'hammer-retry-cap-exhausted' : 'hammer-lifetime-ceiling-reached';
    assert.equal((await maybeDispatchAmaCloser({ ...f.args, ...deps })).reason, 'hammer-stop-transient-backoff');
    f.args.dispatchContext.dispatchedAt = minutesAfter(f.args.dispatchContext.dispatchedAt, 5);
    for (let i = 0; i < 2; i++) {
      const result = await maybeDispatchAmaCloser({ ...f.args, ...deps });
      assert.equal(result.reason, reason, JSON.stringify(result));
    }
    assert.equal(hqLaunches(deps).length, 0);
    assert.equal(deps.alerts.length, 1);
    assert.match(deps.alerts[0].text, /targeted-validation-failed/);
  });
}

const INFRA_REASONS = ['missing-dispatch-phase-scripts', 'unrendered-dispatch-phase-scripts',
  'unrendered-dispatch-phase-script-placeholders'];

test('STOPHOLDINFRA-01 mixed transient predicates are not pure packaging stops', () => {
  for (const reason of INFRA_REASONS) {
    for (const other of ['history-read-failed', 'environment-unavailable', 'unknown-stop']) {
      assert.equal(isInfrastructureStop({ predicate: other, reasons: [reason] }), false);
      assert.equal(isInfrastructureStop({ reason: other, reasons: [reason] }), false);
      assert.equal(isInfrastructureStop({ predicate: reason, reason: other }), false);
    }
    assert.equal(isInfrastructureStop({ predicate: reason }), true);
  }
});

function infrastructureFixture(t, reason) {
  const rootDir = tmpRoot(t, 'stopholdinfra-');
  const identity = { repo: 'example/project', prNumber: 41, headSha: 'a'.repeat(40) };
  const at = '2026-10-01T12:00:00Z';
  const recordStop = (now = at, structured = true) => writeAmaAuditEntry({
    hqRoot: join(rootDir, 'hq-root'), ...identity, now,
    attempt: { outcome: 'failed-without-merge', reason, ...(structured ? { reasons: [reason] } : {}),
      head: identity.headSha, attemptPhase: 'hammer-close',
      closingStatus: `HAM_NO_MERGE_NOTE: ${reason}` },
  });
  const args = closerArgs(rootDir, { ...identity, reviewedSha: identity.headSha,
    prMetadata: { baseSha: 'b'.repeat(40) }, dispatchContext: { dispatchedAt: at } });
  const statePath = join(rootDir, 'data', 'follow-up-jobs', 'hammer-stop-hold', 'example-project-pr-41.json');
  const evaluate = (deps = {}) => evaluateHammerStopHold({ rootDir,
    hqRoot: args.dispatchContext.hqRoot, ...identity, prMetadata: args.prMetadata,
    now: at, logger: SILENT, ...deps });
  recordStop();
  return { rootDir, identity, at, args, statePath, recordStop, evaluate };
}

for (const reason of INFRA_REASONS) {
  test(`STOPHOLDINFRA-01 ${reason}: no refusal, hold or page; ordinary dispatch stays single-flight`, async t => {
    const f = infrastructureFixture(t, reason);
    const deps = closerDeps();
    for (const structured of [true, false]) {
      f.recordStop(f.at, structured);
      const stop = readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot });
      assert.equal(stop.refusal, null, 'structured and legacy packaging reasons are non-deterministic');
      assert.deepEqual(await f.evaluate(deps), { action: 'none' });
      assert.throws(() => readFileSync(f.statePath), { code: 'ENOENT' }, 'no hold is persisted');
    }
    const result = await maybeDispatchAmaCloser({ ...f.args, ...deps });
    assert.equal(result.dispatched, true, JSON.stringify(result));
    assert.equal(hqLaunches(deps).length, 1);
    assert.equal(deps.alerts.length, 0);
    await maybeDispatchAmaCloser({ ...f.args, ...deps });
    assert.equal(hqLaunches(deps).length, 1, 'the live lease still prevents duplicate dispatch');
    assert.equal(deps.alerts.length, 0);
  });

  test(`STOPHOLDINFRA-01 ${reason}: a later deferral does not preserve an infrastructure refusal`, async t => {
    const f = infrastructureFixture(t, reason);
    writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot, ...f.identity,
      now: minutesAfter(f.at, 1), attempt: { outcome: 'deferred', reason: 'capacity-deferred',
        head: f.identity.headSha, attemptPhase: 'hammer-close' } });
    assert.equal(readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot }), null);
    assert.deepEqual(await f.evaluate({ deliverAlertImpl: async () => assert.fail('deferral must not page') }),
      { action: 'none' });
  });

  for (const auditPresent of [true, false]) {
    test(`STOPHOLDINFRA-01 ${reason}: existing hold releases once (audit present: ${auditPresent})`, async t => {
      const f = infrastructureFixture(t, reason);
      const stop = readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot });
      mkdirSync(dirname(f.statePath), { recursive: true });
      const prior = { stopKey: stop.stopKey, predicate: reason, firstObservedAt: f.at,
        inputs: hammerStopInputs(f.args.prMetadata), pagedAt: f.at,
        refusal: { key: 'legacy-infrastructure-refusal', reasons: [reason] } };
      writeFileSync(f.statePath, JSON.stringify({ currentHead: f.identity.headSha,
        heads: { [f.identity.headSha]: prior } }));
      const noPage = { deliverAlertImpl: async () => assert.fail('release must not page') };
      const result = await f.evaluate({ ...noPage, ...(auditPresent ? {} : { readAuditImpl: () => null }) });
      assert.equal(result.action, auditPresent ? 'release' : 'none');
      if (auditPresent) assert.deepEqual(result.changed, ['infrastructure-stop']);
      const entry = JSON.parse(readFileSync(f.statePath, 'utf8')).heads[f.identity.headSha];
      assert.equal(entry.releasedAt, f.at);
      assert.deepEqual(entry.releasedBy, ['infrastructure-stop']);
      // Pin an old mtime so even an identical rewrite is observable.
      utimesSync(f.statePath, new Date(f.at), new Date(f.at));
      const releasedState = readFileSync(f.statePath, 'utf8');
      const releasedStat = statSync(f.statePath);
      for (const readAuditImpl of [undefined, () => null]) {
        assert.deepEqual(await f.evaluate({ ...noPage, ...(readAuditImpl ? { readAuditImpl } : {}) }),
          { action: 'none' }, 'released holds settle with or without audit evidence');
        assert.equal(readFileSync(f.statePath, 'utf8'), releasedState);
        assert.equal(statSync(f.statePath).mtimeMs, releasedStat.mtimeMs, 'idle evaluation must not rewrite state');
      }
      const deps = closerDeps();
      assert.equal((await maybeDispatchAmaCloser({ ...f.args, ...deps })).dispatched, true);
      assert.equal(deps.alerts.length, 0);
    });
  }

  for (const predicate of ['verdict-not-eligible', 'primary-change-reverted', 'review-currency-unproven']) {
    test(`STOPHOLDINFRA-01 ${reason}: preserves an existing ${predicate} refusal`, async t => {
      const f = infrastructureFixture(t, predicate);
      const deps = { deliverAlertImpl: async () => {},
        fetchPrimaryChangeImpl: async () => { throw new Error('synthetic unavailable evidence'); } };
      assert.equal((await f.evaluate(deps)).action, 'hold');
      const heldState = readFileSync(f.statePath, 'utf8');
      writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot, ...f.identity,
        now: minutesAfter(f.at, 1), attempt: { outcome: 'failed-without-merge', reason,
          reasons: [reason], head: f.identity.headSha, attemptPhase: 'hammer-close' } });
      const held = await f.evaluate({ ...deps,
        deliverAlertImpl: async () => assert.fail('packaging must not page') });
      assert.equal(held.action, 'hold');
      assert.equal(held.hammerStop.predicate, predicate);
      assert.equal(held.hammerStop.paged, true);
      assert.equal(readFileSync(f.statePath, 'utf8'), heldState, 'packaging must not mutate a deterministic hold');
      assert.equal(JSON.parse(heldState).heads[f.identity.headSha].releasedAt, undefined);

      // Also retain the persisted refusal if its older audit is unavailable.
      const audit = readAmaAuditEntry(f.args.dispatchContext.hqRoot, f.identity.repo,
        f.identity.prNumber, f.identity.headSha);
      const onlyPackaging = { attempts: [audit.attempts.at(-1)] };
      const persisted = await f.evaluate({ ...deps, readAuditImpl: () => onlyPackaging });
      assert.equal(persisted.action, 'hold');
      assert.equal(persisted.hammerStop.deterministic, true);
      assert.deepEqual(persisted.hammerStop.refusal, held.hammerStop.refusal);
      assert.equal(readFileSync(f.statePath, 'utf8'), heldState);
    });
  }

  test(`STOPHOLDINFRA-01 ${reason}: production preflight cleans a legacy hold without audit history`, async t => {
    const f = infrastructureFixture(t, reason);
    rmSync(amaAuditFilePath(f.args.dispatchContext.hqRoot, f.identity.repo,
      f.identity.prNumber, f.identity.headSha));
    mkdirSync(dirname(f.statePath), { recursive: true });
    writeFileSync(f.statePath, JSON.stringify({ currentHead: f.identity.headSha,
      heads: { [f.identity.headSha]: { predicate: reason, firstObservedAt: f.at,
        refusal: { key: 'legacy-packaging', reasons: [reason] } } } }));
    const deps = closerDeps();
    assert.equal((await maybeDispatchAmaCloser({ ...f.args, ...deps })).dispatched, true);
    const entry = JSON.parse(readFileSync(f.statePath, 'utf8')).heads[f.identity.headSha];
    assert.equal(entry.releasedAt, f.at);
    assert.deepEqual(entry.releasedBy, ['infrastructure-stop']);
    assert.equal(deps.alerts.length, 0);
    assert.equal(hqLaunches(deps).length, 1);
  });

  for (const dimension of ['base', 'mergeability', 'checks', 'review']) {
    test(`STOPHOLDINFRA-01 ${reason}: packaging-only history releases persisted refusal on ${dimension} change`, async t => {
      const f = infrastructureFixture(t, 'verdict-not-eligible');
      const deps = { deliverAlertImpl: async () => assert.fail('must not page') };
      assert.equal((await f.evaluate()).action, 'hold');
      writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot, ...f.identity,
        now: minutesAfter(f.at, 1), attempt: { outcome: 'failed-without-merge', reason,
          reasons: [reason], head: f.identity.headSha, attemptPhase: 'hammer-close' } });
      const audit = readAmaAuditEntry(f.args.dispatchContext.hqRoot, f.identity.repo,
        f.identity.prNumber, f.identity.headSha);
      const onlyPackaging = { attempts: [audit.attempts.at(-1)] };
      const prMetadata = { ...f.args.prMetadata };
      let reviewState = null;
      if (dimension === 'base') prMetadata.baseSha = 'c'.repeat(40);
      if (dimension === 'mergeability') prMetadata.mergeableState = 'CONFLICTING';
      if (dimension === 'checks') prMetadata.statusCheckRollup = [
        { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];
      if (dimension === 'review') reviewState = { headSha: f.identity.headSha, verdict: 'approve' };
      const now = minutesAfter(f.at, 2);
      const result = await f.evaluate({ ...deps, now, prMetadata, reviewState,
        readAuditImpl: () => onlyPackaging });
      assert.equal(result.action, 'release');
      assert.equal(result.hammerStop.predicate, 'verdict-not-eligible');
      assert.equal(result.hammerStop.deterministic, true);
      assert.deepEqual(result.changed, [dimension]);
      const entry = JSON.parse(readFileSync(f.statePath, 'utf8')).heads[f.identity.headSha];
      assert.equal(entry.releasedAt, now);
      assert.deepEqual(entry.releasedBy, [dimension]);
      assert.deepEqual(entry.releasedInputs, hammerStopInputs(prMetadata, { reviewState }));
      assert.deepEqual(await f.evaluate({ ...deps, prMetadata, reviewState,
        readAuditImpl: () => onlyPackaging }), { action: 'none' });
    });
  }

  test(`STOPHOLDINFRA-01 ${reason}: repeated stops still exhaust the per-PR retry cap`, async t => {
    _resetHammerRetryCapAlertDebounceForTests();
    const f = infrastructureFixture(t, reason);
    recordHammerRetryDispatch(f.rootDir, f.identity, { jobKey: f.identity.headSha,
      headSha: f.identity.headSha, now: f.at });
    const deps = closerDeps();
    assert.equal((await maybeDispatchAmaCloser({ ...f.args, ...deps })).dispatched, true);
    assert.equal(hqLaunches(deps).length, 1);
    assert.equal(readHammerRetryCapLedger(f.rootDir, f.identity).attemptCount, 2);
    f.recordStop(minutesAfter(f.at, 5));
    const capped = closerDeps({ status: { status: 'succeeded' } });
    let result;
    for (const minutes of [AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS / 60_000, AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS / 60_000 + 1]) {
      result = await maybeDispatchAmaCloser({ ...f.args, dispatchContext: {
        ...f.args.dispatchContext, dispatchedAt: minutesAfter(f.at, minutes) }, ...capped });
      if (result.reason !== 'stale-dispatched-lease-terminalized') break;
    }
    assert.equal(result.reason, 'hammer-retry-cap-exhausted', JSON.stringify(result));
    assert.equal(hqLaunches(capped).length, 0);
    assert.equal(readHammerRetryCapLedger(f.rootDir, f.identity).attemptCount, 2, 'no infrastructure refund');
    assert.equal(deps.alerts.length, 0);
    assert.equal(capped.alerts.filter(alert => alert.options.event === 'ama_closer.hammer_stop_hold').length, 0);
    assert.equal(capped.alerts.filter(alert => alert.options.event === 'ama_closer.hammer_retry_cap_exhausted').length, 1);
  });
}

test('STOPHOLDINFRA-01 deterministic primary-change-reverted still holds and pages once', async t => {
  _resetHammerStopHoldPageDebounceForTests();
  const f = infrastructureFixture(t, 'primary-change-reverted');
  const alerts = [];
  for (let tick = 0; tick < 2; tick++) {
    const result = await f.evaluate({
      fetchPrimaryChangeImpl: async () => { throw new Error('synthetic unavailable evidence'); },
      deliverAlertImpl: async (...args) => alerts.push(args),
    });
    assert.equal(result.action, 'hold');
    assert.equal(result.hammerStop.predicate, 'primary-change-reverted');
    assertHoldRecord(JSON.parse(readFileSync(f.statePath, 'utf8')).heads[f.identity.headSha]);
    assert.equal(result.hammerStop.paged, true);
  }
  assert.equal(alerts.length, 1);
});

test('STOPHOLDINFRA-01 refusal survives packaging and deferral; success clears the decision', async t => {
  const f = infrastructureFixture(t, 'verdict-not-eligible');
  const read = () => readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot });
  const refusal = read();
  for (const [index, attempt] of [
    { outcome: 'failed-without-merge', reason: INFRA_REASONS[0] },
    { outcome: 'deferred', reason: 'capacity-deferred' },
    { outcome: 'failed-without-merge', reason: INFRA_REASONS[1] },
  ].entries()) {
    writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot, ...f.identity,
      now: minutesAfter(f.at, index + 1),
      attempt: { ...attempt, head: f.identity.headSha, attemptPhase: 'hammer-close' } });
    assert.equal(read().stopKey, refusal.stopKey);
    assert.deepEqual(read().refusal, refusal.refusal);
  }
  writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot, ...f.identity,
    now: minutesAfter(f.at, 4), attempt: { outcome: 'succeeded',
      head: f.identity.headSha, attemptPhase: 'hammer-close' } });
  assert.equal(read(), null);
  const audit = readAmaAuditEntry(f.args.dispatchContext.hqRoot, f.identity.repo,
    f.identity.prNumber, f.identity.headSha);
  const afterSuccess = readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot,
    readAuditImpl: () => ({ ...audit, attempts: [...audit.attempts,
      { outcome: 'deferred', reason: 'capacity-deferred', timestamp: minutesAfter(f.at, 5),
        head: f.identity.headSha, attemptPhase: 'hammer-close' }] }) });
  assert.equal(afterSuccess, null, 'a deferral must not resurrect a refusal cleared by success');
});

test('STOPHOLDINFRA-01 mixed packaging reasons retain only the deterministic refusal', async t => {
  for (const reason of INFRA_REASONS) {
    const f = infrastructureFixture(t, reason);
    writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot, ...f.identity,
      now: minutesAfter(f.at, 1), attempt: { outcome: 'failed-without-merge', reason,
        reasons: ['primary-change-reverted', reason], head: f.identity.headSha, attemptPhase: 'hammer-close' } });
    const stop = readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot });
    assert.deepEqual(stop.refusal.reasons, ['primary-change-reverted']);
    const alerts = [];
    const deps = { fetchPrimaryChangeImpl: async () => { throw new Error('unavailable authority'); },
      deliverAlertImpl: async (...args) => alerts.push(args) };
    assert.equal((await f.evaluate(deps)).action, 'hold');
    // A legacy mixed-reason hold must not be retired as infrastructure either.
    const state = JSON.parse(readFileSync(f.statePath, 'utf8'));
    state.heads[f.identity.headSha].refusal.reasons.push(reason);
    writeFileSync(f.statePath, JSON.stringify(state));
    assert.equal((await f.evaluate(deps)).action, 'hold');
    assert.equal(JSON.parse(readFileSync(f.statePath, 'utf8')).heads[f.identity.headSha].releasedAt, undefined);
    assert.equal(alerts.length, 1);
  }
});

test('STOPHOLDINFRA-01 release write failures are logged without losing the decision', async t => {
  for (const reason of [INFRA_REASONS[0], 'history-read-failed']) {
    const f = infrastructureFixture(t, reason);
    mkdirSync(dirname(f.statePath), { recursive: true });
    writeFileSync(f.statePath, JSON.stringify({ currentHead: f.identity.headSha,
      heads: { [f.identity.headSha]: { predicate: reason, firstObservedAt: f.at } } }));
    const audit = readAmaAuditEntry(f.args.dispatchContext.hqRoot, f.identity.repo,
      f.identity.prNumber, f.identity.headSha);
    const errors = [];
    const result = await f.evaluate({
      readAuditImpl: () => {
        // State was read already; force an atomic rename failure at persistence.
        rmSync(f.statePath, { recursive: true, force: true });
        mkdirSync(f.statePath);
        return audit;
      },
      logger: { ...SILENT, error: message => errors.push(JSON.parse(message)) },
      deliverAlertImpl: async () => assert.fail('release must not page'),
    });
    assert.equal(result.action, 'release');
    assert.deepEqual(result.changed, [reason === 'history-read-failed' ? 'history-read-retry' : 'infrastructure-stop']);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].event, 'ama_closer.hammer_stop_hold_persist_failed');
  }
});

function minutesAfter(iso, minutes) {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ── Case 1 ──────────────────────────────────────────────────────────────────
// agent-os PR 7997: provisioning refusal at 18:27, then `dispatch-retry-exhausted`.
// HAMHOLDER-01 deployed by 20:34; at 20:39 the watcher still refused without trying:
//   [watcher] AMA hammer background dispatch settled for laceyenterprises/agent-os#7997@7de4ca99…:
//   dispatched=false reason=dispatch-retry-exhausted elapsed_ms=543
const AOS = 'laceyenterprises/agent-os';
const HEAD_7997 = '7de4ca99c03720ab7968a58f8761d34aa3287248';
const HAM_ADOPT_REFUSAL = "[hq] error: hammer close branch-holder resolution refused or did not free branch "
  + "'fixture/closer-branch' at /fixture/hq/workers/synthetic-closer/repository; inspect the HAM-ADOPT-01 audit record";

function seedRefusedRecord(rootDir, { repo, prNumber, headSha, lastError, retryCount = 2, at }) {
  updateAmaCloserDispatchRecord(rootDir, { repo, prNumber, headSha }, () => ({
    schemaVersion: 1,
    repo,
    prNumber,
    headSha,
    reviewedSha: headSha,
    targetRemediationSha: headSha,
    workerClass: 'hammer',
    dispatchWorkerClass: 'hammer',
    retryCount,
    branchHolderBlockCount: 0,
    state: 'dispatch-failed',
    lastAttemptedAt: at,
    lastObservedAt: null,
    dispatchedAt: null,
    dispatchId: null,
    launchRequestId: null,
    lastFailureTransient: false,
    lastError,
  }));
}

test('Case 1: the HAM-ADOPT-01 provisioning refusal is a branch-holder block, not a spent dispatch', () => {
  assert.equal(__testables__.isProvisionBranchHolderBlocked(`code: 1\nstderr: ${HAM_ADOPT_REFUSAL}`), true);
  assert.equal(__testables__.isProvisionBranchHolderBlocked(
    "stderr: [hq] error: hammer close could not provision a private branch for 'feature/x' while /w/agent-os holds it; inspect the HAM-ADOPT-01 audit record",
  ), true);
  assert.equal(__testables__.isProvisionBranchHolderBlocked('stderr: [hq] error: unrelated provision failure'), false);
});

test('Case 1: PR 7997 exhausted by the HAM-ADOPT-01 refusal re-dispatches once hq accepts, without an operator relabel', async (t) => {
  _resetPrelaunchRefusalPageDebounceForTests();
  const rootDir = tmpRoot(t, 'noowner-case1-');
  seedRefusedRecord(rootDir, {
    repo: AOS, prNumber: 7997, headSha: HEAD_7997, at: '2026-10-10T18:27:00Z',
    lastError: `code: 1\nmessage: Command failed: hq dispatch\nstderr: ${HAM_ADOPT_REFUSAL}`,
  });
  const deps = closerDeps();
  const result = await maybeDispatchAmaCloser({
    ...closerArgs(rootDir, {
      repo: AOS, prNumber: 7997, reviewedSha: HEAD_7997, headSha: HEAD_7997,
      dispatchContext: { dispatchedAt: '2026-10-10T20:39:00Z' },
    }),
    ...deps,
  });
  assert.notEqual(result.reason, 'dispatch-retry-exhausted');
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(hqLaunches(deps).length, 1);
});

test('Case 1: a pre-launch refusal keeps a slow bounded cadence, pages once with the refusal, and pages at the bound', async (t) => {
  _resetPrelaunchRefusalPageDebounceForTests();
  const rootDir = tmpRoot(t, 'noowner-case1-slow-');
  const refusal = '[hq] dispatch refused: admission: worker class hammer is not dispatchable (auth: oauth provider not servable)';
  const exhaustedAt = '2026-10-10T18:30:00Z';
  seedRefusedRecord(rootDir, {
    repo: AOS, prNumber: 8025, headSha: HEAD_7997, at: exhaustedAt,
    lastError: `code: 1\nmessage: Command failed: hq dispatch\nstderr: ${refusal}`,
  });
  const alerts = [];
  const refuse = async () => {
    const err = new Error('Command failed: hq dispatch');
    err.code = 1;
    err.stderr = refusal;
    throw err;
  };
  const tick = async (at) => {
    const deps = closerDeps({ dispatch: refuse, alerts });
    const result = await maybeDispatchAmaCloser({
      ...closerArgs(rootDir, {
        repo: AOS, prNumber: 8025, reviewedSha: HEAD_7997, headSha: HEAD_7997,
        dispatchContext: { dispatchedAt: at },
      }),
      ...deps,
    });
    return { result, launches: hqLaunches(deps).length };
  };

  // Fast retries spent: the closer owns the PR on a bounded clock and pages once.
  const first = await tick(minutesAfter(exhaustedAt, 1));
  assert.equal(first.launches, 0);
  assert.equal(first.result.reason, 'dispatch-refusal-slow-retry-wait');
  assert.equal(first.result.recoveryWait, true);
  assert.equal(first.result.skipMergeAgent, true);
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].text.includes(refusal), alerts[0].text);
  assert.equal(alerts[0].options.event, 'ama_closer.prelaunch_refusal_slow_retry');

  const second = await tick(minutesAfter(exhaustedAt, 5));
  assert.equal(second.launches, 0);
  assert.equal(alerts.length, 1, 'the slow-cadence page is sent once');

  // One attempt per reclaim window (about 31 minutes).
  const due = await tick(minutesAfter(exhaustedAt, 40));
  assert.equal(due.launches, 1, 'a slow-cadence attempt is made once the reclaim window passes');
  const record = readAmaCloserDispatchRecord(rootDir, { repo: AOS, prNumber: 8025, headSha: HEAD_7997 });
  assert.equal(Date.parse(record.prelaunchRefusalSlowRetry.startedAt), Date.parse(minutesAfter(exhaustedAt, 1)),
    'a failed slow attempt keeps the original window start');
  const after = await tick(minutesAfter(exhaustedAt, 45));
  assert.equal(after.launches, 0, 'no hot loop after a slow attempt');
  assert.equal(alerts.length, 1);

  // The bound: retries stop when the window closes, and the operator is paged once more.
  const closed = minutesAfter(exhaustedAt, 1 + PRELAUNCH_REFUSAL_SLOW_RETRY_WINDOW_MS / 60_000 + 1);
  const bound = await tick(closed);
  assert.equal(bound.launches, 0);
  assert.equal(bound.result.reason, 'dispatch-retry-exhausted');
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].options.event, 'ama_closer.prelaunch_refusal_exhausted');
  assert.ok(alerts[1].text.includes(refusal), alerts[1].text);
  const later = await tick(minutesAfter(closed, 90));
  assert.equal(later.launches, 0);
  assert.equal(alerts.length, 2, 'the exhaustion page is sent once');
});

test('branch-holder slow retries retain the original window across counter resets and watcher restarts', async (t) => {
  _resetPrelaunchRefusalPageDebounceForTests();
  const rootDir = tmpRoot(t, 'noowner-holder-slow-');
  const identity = { repo: AOS, prNumber: 8025, headSha: HEAD_7997 };
  const exhaustedAt = '2026-10-10T18:30:00Z';
  seedRefusedRecord(rootDir, { ...identity, lastError: HAM_ADOPT_REFUSAL, at: exhaustedAt });
  updateAmaCloserDispatchRecord(rootDir, identity, (record) => ({
    ...record, branchHolderBlockCount: 3, state: 'dispatch-branch-holder-block-exhausted',
  }));
  const alerts = [];
  const tick = async (minutes) => {
    const deps = closerDeps({ alerts, dispatch: async () => {
      const err = new Error('Command failed: hq dispatch');
      err.code = 1;
      err.stderr = HAM_ADOPT_REFUSAL;
      throw err;
    } });
    const result = await maybeDispatchAmaCloser({
      ...closerArgs(rootDir, {
        ...identity, reviewedSha: HEAD_7997,
        dispatchContext: { dispatchedAt: minutesAfter(exhaustedAt, minutes) },
      }), ...deps,
    });
    return { result, launches: hqLaunches(deps).length };
  };
  assert.equal((await tick(1)).launches, 0);
  const start = minutesAfter(exhaustedAt, 1);
  for (const minutes of [40, 80, 120, 160, 200, 240, 280, 320, 360]) {
    assert.equal((await tick(minutes)).launches, 1, `one attempt at minute ${minutes}`);
    const record = readAmaCloserDispatchRecord(rootDir, identity);
    assert.equal(record.branchHolderBlockCount, 1, 'aged retry resets the holder counter');
    assert.equal(Date.parse(record.prelaunchRefusalSlowRetry.startedAt), Date.parse(start));
    assert.ok(record.prelaunchRefusalSlowRetry.pagedAt);
    _resetPrelaunchRefusalPageDebounceForTests();
    const wait = await tick(minutes + 1);
    assert.equal(wait.launches, 0, 'no fast retry after another refusal');
    assert.equal(wait.result.recoveryWait, true);
  }
  for (const minutes of [362, 450]) {
    const stopped = await tick(minutes);
    assert.equal(stopped.launches, 0);
    assert.equal(stopped.result.reason, 'dispatch-branch-holder-block-exhausted');
  }
  assert.deepEqual(alerts.map((alert) => alert.options.event), [
    'ama_closer.prelaunch_refusal_slow_retry', 'ama_closer.prelaunch_refusal_exhausted',
  ]);
});

// ── Case 4 ──────────────────────────────────────────────────────────────────
// podium PR 15: both hammer runs stopped at ci-not-green ("GitHub reports zero
// check runs, zero commit statuses"), then
//   [watcher] AMA enabled but not eligible for laceyenterprises/podium#15
//   (hammer-retry-cap-exhausted; reasons: hammer-retry-cap-exhausted); safety hold requires operator action
const PODIUM = 'laceyenterprises/podium';
const PODIUM_REVIEWED = '1a6685f654904faf8a2078b00484ba0c21c6c471';
const PODIUM_HEAD = '9a1372c80a343f999cdb49b45873c5d50130e67e';

// The fixture reviews the stopped head itself, so the closer reaches its
// ordinary hammer route exactly as it did before run 2. (Case 3 below covers a
// stop on a closer head whose review is stale.)
function podiumArgs(rootDir, { at, rollup = [], baseSha = 'base-0' }) {
  return closerArgs(rootDir, {
    repo: PODIUM, prNumber: 15, reviewedSha: PODIUM_HEAD, headSha: PODIUM_HEAD,
    // Run 1 remediated the review's three non-blocking findings.
    prMetadata: { statusCheckRollup: rollup, baseSha },
    dispatchContext: { dispatchedAt: at },
  });
}

function recordPodiumStop(rootDir, at, { file = PODIUM_HEAD } = {}) {
  writeAmaAuditEntry({
    hqRoot: join(rootDir, 'hq-root'), repo: PODIUM, prNumber: 15, headSha: file, now: at,
    attempt: {
      outcome: 'failed-without-merge',
      reason: 'ci-not-green',
      head: PODIUM_HEAD,
      closingStatus: 'HAM closing status — no merge.',
      requiredChecks: { remoteCI: 'zero check runs and statuses; pending' },
    },
  });
}

test('hammer stop reader uses attempt provenance with an explicit legacy compatibility rule', () => {
  const stop = { outcome: 'failed-without-merge', reason: 'ci-not-green', validatedHead: PODIUM_HEAD };
  const read = (doc) => readHammerStopForHead({
    hqRoot: '/fixture', repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD,
    readAuditImpl: () => doc,
  });
  for (const path of ['daemon-merge', 'daemon-operator-approved-override', 'ham-terminal-remediation']) {
    assert.equal(read({ attempts: [{ ...stop, path, attemptPhase: 'daemon-failed' }] }), null);
  }
  assert.equal(read({ attempts: [stop] })?.predicate, 'ci-not-green', 'unattributed legacy hammer');
  assert.equal(read({ closureAuthority: 'ham-terminal-remediation', appendedRecords: [stop] })?.predicate, 'ci-not-green');
  assert.equal(read({ closureAuthority: 'daemon-merge', attempts: [stop] }), null, 'unmarked daemon-owned history');
  assert.equal(read({ attempts: [{ ...stop, attemptPhase: 'other-producer' }] }), null);
  const hammer = { ...stop, attemptPhase: 'hammer-gh-pr-merge', startedAt: '2026-10-10T18:00:00Z' };
  assert.equal(read({ closureAuthority: 'daemon-merge', attempts: [hammer] })?.predicate, 'ci-not-green',
    'explicit hammer provenance overrides document ownership');
  for (const outcome of ['failed-without-merge', 'deferred', 'succeeded']) {
    assert.equal(read({ attempts: [hammer, {
      ...stop, outcome, attemptPhase: 'daemon-failed', path: 'daemon-merge', startedAt: '2026-10-10T19:00:00Z',
    }] })?.predicate, 'ci-not-green', 'daemon attempts cannot set or clear a hammer stop');
  }
  assert.equal(read({ attempts: [hammer, {
    ...hammer, outcome: 'deferred', startedAt: '2026-10-10T19:00:00Z',
  }] }), null, 'a later hammer defer clears the stop');
});

test('hammer stop reader ignores unpopulated audit attempts', () => {
  const read = doc => readHammerStopForHead({
    hqRoot: '/fixture', repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD,
    readAuditImpl: () => doc,
  });
  assert.equal(read({ attempts: [null, undefined, {}], appendedRecords: [null, undefined] }), null);
  const stop = read({ attempts: [null, { outcome: 'failed-without-merge', reason: 'ci-not-green' }, undefined] });
  assert.equal(stop.predicate, 'ci-not-green');
  assert.deepEqual(stop.inputEvidence, { inputs: {} });
});

test('daemon failure followed by capacity deferral does not hold the first repair hammer on the next dirty tick', async (t) => {
  const rootDir = tmpRoot(t, 'noowner-daemon-fallback-');
  writeAmaAuditEntry({
    hqRoot: join(rootDir, 'hq-root'), repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD,
    now: '2026-10-10T18:00:00Z', metadata: { closureAuthority: 'daemon-merge' },
    attempt: { outcome: 'failed-without-merge', reason: 'gate-not-eligible',
      validatedHead: PODIUM_HEAD, attemptPhase: 'daemon-failed', path: 'daemon-merge' },
  });
  const other = { repo: PODIUM, prNumber: 99, headSha: PODIUM_REVIEWED };
  updateAmaCloserDispatchRecord(rootDir, other, () => ({
    ...other, state: 'dispatched', launchRequestId: 'lrq_other', dispatchId: 'dispatch_other',
    lastAttemptedAt: '2026-10-10T18:00:00Z', dispatchedAt: '2026-10-10T18:00:00Z',
  }));
  const tick = async (at, forceHammerAfterDaemonFailure) => {
    const args = podiumArgs(rootDir, { at, rollup: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
    ] });
    args.cfg.amaCloserMaxConcurrentLaunches = 1;
    args.dispatchContext.forceHammerAfterDaemonFailure = forceHammerAfterDaemonFailure;
    const deps = closerDeps();
    deps.readLaunchRequestStatusImpl = () => ({ ok: true, row: { status: 'running' } });
    const result = await maybeDispatchAmaCloser({ ...args, ...deps });
    assert.equal(deps.alerts.length, 0, 'no false hammer-stop page');
    return { result, launches: hqLaunches(deps).length };
  };
  const deferred = await tick('2026-10-10T18:01:00Z', true);
  assert.equal(deferred.result.reason, 'ama-closer-launch-in-progress');
  assert.equal(deferred.launches, 0);
  updateAmaCloserDispatchRecord(rootDir, other, (record) => ({ ...record, state: 'completed' }));
  const retry = await tick('2026-10-10T18:02:00Z', false);
  assert.equal(retry.result.dispatched, true, JSON.stringify(retry.result));
  assert.equal(retry.launches, 1);
});

test('own StatusContext is ignored while a same-name external CheckRun releases the hold', async (t) => {
  const rootDir = tmpRoot(t, 'noowner-external-check-');
  recordPodiumStop(rootDir, '2026-10-10T18:00:00Z');
  const context = 'agent-os/adversarial-gate';
  const rollup = (external, own) => [
    { __typename: 'CheckRun', name: context, status: 'COMPLETED', conclusion: external, completedAt: '2026-10-10T18:00:00Z' },
    { __typename: 'StatusContext', context, state: own, createdAt: '2026-10-10T18:01:00Z' },
    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
  ];
  const inputs = hammerStopInputs({ statusCheckRollup: rollup('FAILURE', 'SUCCESS') }, { excludeContexts: [context] });
  assert.match(inputs.checks, /agent-os\/adversarial-gate=FAILURE/);
  const tick = (at, external, own) => maybeDispatchAmaCloser({
    ...podiumArgs(rootDir, { at, rollup: rollup(external, own) }), ...closerDeps(),
  });
  assert.equal((await tick('2026-10-10T18:02:00Z', 'FAILURE', 'SUCCESS')).reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
  assert.equal((await tick('2026-10-10T18:03:00Z', 'FAILURE', 'FAILURE')).reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
  const released = await tick('2026-10-10T18:04:00Z', 'SUCCESS', 'FAILURE');
  assert.equal(released.dispatched, true, JSON.stringify(released));
});

test('hammer stop inputs recognize newly available readings but ignore missing current readings', () => {
  const known = { headSha: PODIUM_HEAD, baseSha: 'base-0', mergeability: 'MERGEABLE', checks: '' };
  for (const [field, label, different] of [
    ['headSha', 'head', PODIUM_REVIEWED],
    ['baseSha', 'base', 'base-1'],
    ['mergeability', 'mergeability', 'CONFLICTING'],
  ]) {
    for (const missing of [null, undefined]) {
      assert.deepEqual(changedHammerStopInputs({ ...known, [field]: missing }, known), [label],
        `${field}: recovery from a missing reading releases the hold`);
      assert.deepEqual(changedHammerStopInputs(known, { ...known, [field]: missing }), [],
        `${field}: a missing current reading is not evidence of change`);
      assert.deepEqual(changedHammerStopInputs({ ...known, [field]: missing }, { ...known, [field]: missing }), []);
    }
    assert.deepEqual(changedHammerStopInputs(known, { ...known, [field]: different }), [label]);
  }
  assert.deepEqual(changedHammerStopInputs(known, known), []);
});

test('Case 4: UNKNOWN mergeability keeps the stop hold until a known reading allows one re-dispatch', async (t) => {
  _resetHammerStopHoldPageDebounceForTests();
  const rootDir = tmpRoot(t, 'noowner-case4-unknown-');
  recordPodiumStop(rootDir, '2026-10-10T19:25:52Z');
  const alerts = [];
  const args = (at, mergeableState) => {
    const result = podiumArgs(rootDir, { at });
    result.prMetadata.mergeableState = mergeableState;
    return result;
  };
  for (const at of ['2026-10-10T19:36:00Z', '2026-10-10T19:40:00Z']) {
    const held = closerDeps({ alerts });
    const result = await maybeDispatchAmaCloser({ ...args(at, 'UNKNOWN'), ...held });
    assert.equal(result.reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
    assert.equal(hqLaunches(held).length, 0);
  }
  const statePath = join(rootDir, 'data', 'follow-up-jobs', 'hammer-stop-hold', 'laceyenterprises-podium-pr-15.json');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).heads[PODIUM_HEAD].inputs.mergeability, null);

  const released = closerDeps({ alerts });
  const pending = await maybeDispatchAmaCloser({ ...args('2026-10-10T20:00:00Z', 'MERGEABLE'), ...released });
  assert.equal(pending.dispatched, false);
  assert.equal(pending.nextActionShared.decision.action, 'wait-for-CI');
  const ready = args('2026-10-10T20:01:00Z', 'MERGEABLE');
  ready.prMetadata.statusCheckRollup = [{ name: 'synthetic-check', conclusion: 'FAILURE' }];
  const result = await maybeDispatchAmaCloser({ ...ready, ...released });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(hqLaunches(released).length, 1);
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).heads[PODIUM_HEAD].releasedBy, ['mergeability']);
  assert.equal(alerts.length, 1, 'recovery does not send another hold page');

  const again = closerDeps({ alerts });
  await maybeDispatchAmaCloser({ ...args('2026-10-10T20:01:00Z', 'MERGEABLE'), ...again });
  assert.equal(hqLaunches(again).length, 0, 'the ordinary dispatch guards prevent a duplicate launch');
});

test('Case 4: a second hammer run on podium#15 is not launched until an input changes, and the cap page names the predicate', async (t) => {
  _resetHammerStopHoldPageDebounceForTests();
  const rootDir = tmpRoot(t, 'noowner-case4-');
  // Run 1 (19:22-19:26) launched and stopped at ci-not-green on its own head.
  recordHammerRetryDispatch(rootDir, { repo: PODIUM, prNumber: 15 }, {
    jobKey: PODIUM_HEAD, headSha: PODIUM_HEAD, now: '2026-10-10T19:22:00Z',
  });
  recordPodiumStop(rootDir, '2026-10-10T19:25:52Z');
  const alerts = [];

  // 19:36: same head, same zero-check rollup, same base. No second run.
  const held = closerDeps({ alerts });
  const first = await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-10T19:36:37Z' }), ...held });
  assert.equal(hqLaunches(held).length, 0, 'the second run could not end differently; it must not launch');
  assert.equal(first.reason, HAMMER_TRANSIENT_STOP_HOLD_REASON, JSON.stringify(first));
  assert.equal(first.recoveryWait, true);
  assert.equal(first.reasons, undefined, 'no reasons: orphan recovery and automated recovery read a wait');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /ci-not-green/);
  const again = closerDeps({ alerts });
  await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-10T19:40:00Z' }), ...again });
  assert.equal(hqLaunches(again).length, 0);
  assert.equal(alerts.length, 1, 'the hold page is sent once per head');

  // CI appears on the head (PODIUMCI-01): an input changed, so run 2 launches.
  const ci = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }];
  const released = closerDeps({ alerts });
  const second = await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-10T20:00:00Z', rollup: ci }), ...released });
  assert.equal(second.dispatched, true, JSON.stringify(second));

  // Run 2 also stops; when inputs change again the cap is reached and its page names the predicate.
  recordPodiumStop(rootDir, '2026-10-10T20:05:00Z');
  const capped = closerDeps({ alerts, status: { status: 'succeeded' } });
  let third;
  // The first released tick terminalizes run 2's lease; the next one meets the cap.
  for (const elapsedMs of [AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS, AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS + 60_000]) {
    const at = new Date(Date.parse('2026-10-10T20:00:00Z') + elapsedMs).toISOString();
    third = await maybeDispatchAmaCloser({
      ...podiumArgs(rootDir, { at, rollup: ci, baseSha: 'base-1' }),
      ...capped,
    });
    if (third.reason !== 'stale-dispatched-lease-terminalized') break;
  }
  assert.equal(hqLaunches(capped).length, 0);
  assert.equal(third.reason, 'hammer-retry-cap-exhausted', JSON.stringify(third));
  assert.equal(third.hammerStopPredicate, 'ci-not-green');
  const capPage = alerts.find((alert) => alert.options.event === 'ama_closer.hammer_retry_cap_exhausted');
  assert.ok(capPage, JSON.stringify(alerts.map((alert) => alert.options.event)));
  assert.match(capPage.text, /Last hammer stop on head 9a1372c80a34: ci-not-green/);
});

test('Case 4: the stop is read from the reviewed head audit that names the stopped head, and a later defer clears it', (t) => {
  const rootDir = tmpRoot(t, 'noowner-case4-reader-');
  const hqRoot = join(rootDir, 'hq-root');
  // Run 1 on podium#15 recorded its stop on 1a6685f6's audit with `head: 9a1372c8`.
  recordPodiumStop(rootDir, '2026-10-10T19:25:52Z', { file: PODIUM_REVIEWED });
  const stop = readHammerStopForHead({ hqRoot, repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD, reviewedSha: PODIUM_REVIEWED });
  assert.equal(stop?.predicate, 'ci-not-green');
  assert.equal(readHammerStopForHead({ hqRoot, repo: PODIUM, prNumber: 15, headSha: PODIUM_REVIEWED, reviewedSha: PODIUM_REVIEWED }), null,
    'the reviewed head itself did not stop');
  writeAmaAuditEntry({
    hqRoot, repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD, now: '2026-10-10T19:30:00Z',
    attempt: { outcome: 'deferred', reason: 'required-checks-pending' },
  });
  assert.equal(readHammerStopForHead({ hqRoot, repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD, reviewedSha: PODIUM_REVIEWED }), null,
    'a later certified park is not a stop');
});

// ── Case 3 ──────────────────────────────────────────────────────────────────
// agent-os PR 8022: the hammer rebased, pushed closer head c9006987 and ended
// "HAM closing status — no merge" (a fix lives in another repository), then
//   AMA hammer background dispatch settled ...: dispatched=false reason=not-eligible
//   reasons=[stale-review-head,verdict-not-settled-success,blocking-findings-unknown,ci-not-green]
// and automated recovery asked for a re-review the watcher never spawns.
const REVIEWED_8022 = '84da9e4ebbb57b7712fb4c0452f146658ffce3f2';
const CLOSER_8022 = 'c9006987f6de962b8e42283edffb4c8682bfd1d2';

test('Case 3: after a hammer no-merge on its own closer head the closer holds and pages once, then re-dispatches when the base moves', async (t) => {
  _resetHammerStopHoldPageDebounceForTests();
  const rootDir = tmpRoot(t, 'noowner-case3-');
  writeAmaAuditEntry({
    hqRoot: join(rootDir, 'hq-root'), repo: AOS, prNumber: 8022, headSha: CLOSER_8022, now: '2026-10-10T18:28:31Z',
    attempt: {
      outcome: 'failed-without-merge',
      reason: 'unmerged-subrepo-parity-fix',
      reviewedHead: REVIEWED_8022,
      currentHead: CLOSER_8022,
      closingStatus: 'HAM closing status — no merge. The fix lives in laceyenterprises/podium PR 15.',
    },
  });
  const args = (at, baseSha) => closerArgs(rootDir, {
    repo: AOS, prNumber: 8022, reviewedSha: REVIEWED_8022, headSha: CLOSER_8022,
    reviewState: { verdict: 'comment-only' },
    prMetadata: {
      // 8022 was CONFLICTING on 2026-10-10; REMCONFLICT-01 never holds a
      // conflicting PR (the REMCONFLICT-01 cases below). This case pins the hold
      // for the non-conflict stop it still owns.
      mergeableState: 'MERGEABLE',
      baseSha,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    },
    dispatchContext: { dispatchedAt: at, liveHeadCloserAuthored: true, dispatchRecordHeadSha: REVIEWED_8022 },
  });
  const alerts = [];
  const held = closerDeps({ alerts });
  const first = await maybeDispatchAmaCloser({ ...args('2026-10-10T18:36:00Z', '12badc0823fa'), ...held });
  assert.equal(first.reason, HAMMER_TRANSIENT_STOP_HOLD_REASON, JSON.stringify(first));
  assert.equal(first.recoveryWait, true);
  assert.equal(first.reasons, undefined);
  assert.equal(hqLaunches(held).length, 0);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /unmerged-subrepo-parity-fix/);
  await maybeDispatchAmaCloser({ ...args('2026-10-10T20:39:00Z', '12badc0823fa'), ...closerDeps({ alerts }) });
  assert.equal(alerts.length, 1, 'one page, not one per tick');

  // The dependency merged and main moved: the hammer gets one more run on this head.
  const released = closerDeps({ alerts });
  const result = await maybeDispatchAmaCloser({ ...args('2026-10-10T21:00:00Z', 'ffee00112233'), ...released });
  assert.equal(result.dispatched, false);
  assert.equal(result.nextActionShared.decision.action, 'review');
  assert.equal(hqLaunches(released).length, 0, 'closer identity alone cannot carry the reviewed verdict');
});

// REMCONFLICT-01 (SEV1): on 2026-10-10 PR 8022 was CONFLICTING and sat in this
// hold. The only input change that helps a conflicting PR is a rebase, and the
// hold was stopping the hammer, which owns merge-conflict resolution.
test('REMCONFLICT-01: a CONFLICTING PR is never held; the closer re-dispatches the hammer without a hold page', async (t) => {
  _resetHammerStopHoldPageDebounceForTests();
  const rootDir = tmpRoot(t, 'remconflict-hold-');
  writeAmaAuditEntry({
    hqRoot: join(rootDir, 'hq-root'), repo: AOS, prNumber: 8022, headSha: CLOSER_8022, now: '2026-10-10T18:28:31Z',
    attempt: {
      outcome: 'failed-without-merge',
      reason: 'unmerged-subrepo-parity-fix',
      reviewedHead: REVIEWED_8022,
      currentHead: CLOSER_8022,
      closingStatus: 'HAM closing status — no merge. The fix lives in laceyenterprises/podium PR 15.',
    },
  });
  const alerts = [];
  const deps = closerDeps({ alerts });
  const result = await maybeDispatchAmaCloser({
    ...closerArgs(rootDir, {
      repo: AOS, prNumber: 8022, reviewedSha: REVIEWED_8022, headSha: CLOSER_8022,
      reviewState: { verdict: 'comment-only' },
      prMetadata: {
        mergeableState: 'CONFLICTING',
        baseSha: '12badc0823fa',
        statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      },
      dispatchContext: { dispatchedAt: '2026-10-10T20:39:00Z', liveHeadCloserAuthored: true, dispatchRecordHeadSha: REVIEWED_8022 },
    }),
    ...deps,
  });
  assert.notEqual(result.reason, HAMMER_TRANSIENT_STOP_HOLD_REASON, JSON.stringify(result));
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(hqLaunches(deps).length, 1, 'the conflict owner runs');
  assert.equal(alerts.filter((alert) => alert.options.event === 'ama_closer.hammer_stop_hold').length, 0,
    'no "no further hammer run" page for a stop the hammer can fix');
  const state = JSON.parse(readFileSync(
    join(rootDir, 'data', 'follow-up-jobs', 'hammer-stop-hold', 'laceyenterprises-agent-os-pr-8022.json'), 'utf8'));
  assert.deepEqual(state.heads[CLOSER_8022].releasedBy, ['conflicting']);
});

test('REMCONFLICT-01: the hold releases a conflicting stop (CONFLICTING or DIRTY) and holds non-conflict stops until backoff', async (t) => {
  const stopDoc = { attempts: [{ outcome: 'failed-without-merge', reason: 'ci-not-green', head: PODIUM_HEAD, startedAt: '2026-10-10T19:25:52Z' }] };
  const evaluate = (rootDir, prMetadata, now) => evaluateHammerStopHold({
    rootDir, hqRoot: '/fixture', repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD,
    prMetadata: { headSha: PODIUM_HEAD, baseSha: 'base-0', statusCheckRollup: [], ...prMetadata },
    readAuditImpl: () => stopDoc, logger: SILENT, now,
  });
  for (const mergeableState of ['MERGEABLE', 'UNKNOWN', 'BLOCKED', '']) {
    _resetHammerStopHoldPageDebounceForTests();
    const rootDir = tmpRoot(t, 'remconflict-hold-nonconflict-');
    assert.equal((await evaluate(rootDir, { mergeableState }, '2026-10-10T19:30:00Z')).action, 'hold', mergeableState);
    assert.equal((await evaluate(rootDir, { mergeableState }, '2026-10-10T19:40:00Z')).action, 'release', `${mergeableState}: backoff elapsed`);
  }
  for (const prMetadata of [{ mergeableState: 'CONFLICTING' }, { mergeableState: 'DIRTY' }, { mergeable: 'CONFLICTING' }]) {
    const rootDir = tmpRoot(t, 'remconflict-hold-conflict-');
    const decision = await evaluate(rootDir, prMetadata, '2026-10-10T19:30:00Z');
    assert.equal(decision.action, 'release', JSON.stringify(prMetadata));
    assert.deepEqual(decision.changed, ['conflicting']);
  }
  // A hold armed while mergeable releases once the PR becomes conflicting.
  _resetHammerStopHoldPageDebounceForTests();
  const rootDir = tmpRoot(t, 'remconflict-hold-turns-');
  assert.equal((await evaluate(rootDir, { mergeableState: 'MERGEABLE' }, '2026-10-10T19:30:00Z')).action, 'hold');
  assert.equal((await evaluate(rootDir, { mergeableState: 'DIRTY' }, '2026-10-10T19:45:00Z')).action, 'release');
  assert.equal(hammerStopPrIsConflicting({ mergeableState: 'MERGEABLE', mergeStateStatus: 'BEHIND' }), false);
});

test('Case 3: a stale review on a worker-pushed head retains the hammer stop hold', async (t) => {
  const rootDir = tmpRoot(t, 'noowner-case3-worker-head-');
  writeAmaAuditEntry({
    hqRoot: join(rootDir, 'hq-root'), repo: AOS, prNumber: 8022, headSha: CLOSER_8022, now: '2026-10-10T18:28:31Z',
    attempt: { outcome: 'failed-without-merge', reason: 'ci-not-green', currentHead: CLOSER_8022 },
  });
  const result = await maybeDispatchAmaCloser({
    ...closerArgs(rootDir, {
      repo: AOS, prNumber: 8022, reviewedSha: REVIEWED_8022, headSha: CLOSER_8022,
      dispatchContext: { dispatchedAt: '2026-10-10T18:36:00Z', liveHeadCloserAuthored: false },
    }),
    ...closerDeps(),
  });
  assert.equal(result.reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
  assert.equal(result.dispatched, false);
});

function reviewDbWithPostedPass(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewer_passes
    (repo, pr_number, attempt_number, reviewer_class, pass_kind, started_at, ended_at, status,
     head_sha, gh_comment_id, body_md, body_captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(AOS, 8022, 1, 'gemini', 'first-pass', '2026-10-10T18:00:00Z', '2026-10-10T18:10:00Z',
      'completed', REVIEWED_8022, 'IC_8022_review', '## Verdict\nComment only', '2026-10-10T18:10:00Z');
  return db;
}

test('Case 3: a suppressed AMA-recovery re-review is declined back to posted, and recovery does not ask again', async (t) => {
  const db = reviewDbWithPostedPass(t);
  // The row as the 18:36 re-arm left it: pending, posted_at and reviewer_head_sha cleared.
  db.prepare(`INSERT INTO reviewed_prs
      (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, review_attempts,
       revision_ref, rereview_requested_at, rereview_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(AOS, 8022, '2026-10-10T18:10:00Z', 'gemini', 'open', 'pending', 0, CLOSER_8022,
      '2026-10-10T18:36:00Z', 'AMA automated recovery: stale-review-head');
  const row = db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(AOS, 8022);
  const declined = declineSuppressedAmaRecoveryRereview({
    db, repoPath: AOS, prNumber: 8022, reviewRow: row, headSha: CLOSER_8022,
    reviewedHeadSha: REVIEWED_8022, suppressionReason: 'closer-commit-trailer', logger: SILENT,
  });
  assert.equal(declined.declined, true);
  const restored = db.prepare('SELECT * FROM reviewed_prs WHERE repo = ? AND pr_number = ?').get(AOS, 8022);
  assert.equal(restored.review_status, 'posted');
  assert.equal(restored.reviewer_head_sha, REVIEWED_8022);
  assert.ok(restored.posted_at);
  assert.equal(restored.rereview_requested_at, null);
  assert.equal(restored.rereview_reason, closerHeadRereviewDeclinedReason(CLOSER_8022));

  const rootDir = tmpRoot(t, 'noowner-case3-recovery-');
  const rereviews = [];
  const outcome = await recoverAmaAutomation({
    rootDir, repo: AOS, prNumber: 8022, headSha: CLOSER_8022,
    result: { reason: 'not-eligible', reasons: ['stale-review-head', 'verdict-not-settled-success', 'blocking-findings-unknown', 'ci-not-green'] },
    reviewStateRow: restored,
    requestRereviewImpl: async (options) => { rereviews.push(options); return { triggered: true }; },
    dispatchHammer: async () => ({ dispatched: false }),
    pageImpl: async () => {},
    logger: SILENT,
  });
  assert.equal(rereviews.length, 0, 'a declined closer-head re-review is not requested again');
  assert.equal(outcome.outcome, 'ama-pending');
  assert.equal(outcome.recovery.action, 'observe');
});

// ── Case 2 ──────────────────────────────────────────────────────────────────
//   [watcher] retrigger-remediation label on laceyenterprises/agent-os#8007:
//   no-job (no follow-up job exists for this PR yet)
const HEAD_8007 = 'c6ceb79b0000000000000000000000000000c6ce';

function labelArgs(rootDir, overrides = {}) {
  const ghCalls = [];
  const auditRows = [];
  return {
    ghCalls,
    auditRows,
    args: {
      rootDir,
      repo: AOS,
      prNumber: 8007,
      labelEvent: { id: 'LE_8007', actor: 'operator', createdAt: '2026-10-10T20:37:32Z', headSha: HEAD_8007 },
      revisionRef: HEAD_8007,
      execFileImpl: async (cmd, args) => { ghCalls.push({ cmd, args }); return { stdout: '', stderr: '' }; },
      appendAuditRow: (_root, row) => auditRows.push(row),
      findAuditRow: () => null,
      now: () => '2026-10-10T20:37:40Z',
      ...overrides,
    },
  };
}

test('Case 2: retrigger-remediation on PR 8007 with no follow-up job hands the ci-blocked PR to the hammer, removes the label and acknowledges', async (t) => {
  const rootDir = tmpRoot(t, 'noowner-case2-');
  const routed = [];
  const { args, ghCalls, auditRows } = labelArgs(rootDir, {
    noJobHandoffImpl: () => handOffRetriggerWithoutJob({
      rootDir, db: null, repoPath: AOS, prNumber: 8007,
      existing: { repo: AOS, pr_number: 8007, review_status: REREVIEW_CI_BLOCKED_STATUS },
      currentRevisionRef: HEAD_8007,
      routeCiBlockedImpl: async (options) => { routed.push(options); return { handled: true, outcome: 'ama-dispatched' }; },
    }),
  });
  const result = await tryRetriggerRemediationFromLabel(args);
  assert.equal(result.outcome, 'no-job-hammer', JSON.stringify(result));
  assert.equal(routed.length, 1);
  assert.equal(routed[0].ciAdmission.hammerOwner, true);
  assert.deepEqual(ghCalls[0].args, ['pr', 'edit', '8007', '--repo', AOS, '--remove-label', 'retrigger-remediation']);
  const comment = ghCalls.find((call) => call.args[0] === 'pr' && call.args[1] === 'comment');
  assert.ok(comment, JSON.stringify(ghCalls.map((call) => call.args.slice(0, 2))));
  const body = comment.args[comment.args.indexOf('--body') + 1];
  assert.match(body, /handed the PR to the hammer/);
  assert.match(body, /ama-dispatched/);
  assert.equal(auditRows.at(-1).outcome, 'no-job-hammer');

  // The same label event is consumed once: a later tick only retries removal.
  const repeat = await tryRetriggerRemediationFromLabel(args);
  assert.equal(repeat.outcome, 'label-already-consumed');
  assert.equal(routed.length, 1);
});

test('Case 2: with no job and a posted review, the label creates the follow-up job on the live head', async (t) => {
  const rootDir = tmpRoot(t, 'noowner-case2-job-');
  const pass = {
    repo: AOS, pr_number: 8007, pass_kind: 'first-pass', head_sha: '20543470ec00000000000000000000000020543',
    reviewer_model: 'codex', gh_comment_id: 'IC_8007', ended_at: '2026-10-10T15:52:00Z',
    body_md: '## Summary\nfixture\n\n## Blocking issues\n- None.\n\n## Non-blocking issues\n- **Tighten a check**\n  - **File:** a.mjs\n  - **Lines:** 1\n  - **Problem:** loose\n\n## Verdict\nComment only',
    metadata_json: JSON.stringify({ verdictMode: 'enforce' }),
  };
  const { args, ghCalls } = labelArgs(rootDir, {
    noJobHandoffImpl: () => handOffRetriggerWithoutJob({
      rootDir, db: null, repoPath: AOS, prNumber: 8007,
      existing: { repo: AOS, pr_number: 8007, review_status: 'posted' },
      currentRevisionRef: HEAD_8007,
      findPostedPassImpl: () => pass,
    }),
  });
  const result = await tryRetriggerRemediationFromLabel(args);
  assert.equal(result.outcome, 'no-job-job', JSON.stringify(result));
  const latest = findLatestFollowUpJob(rootDir, { repo: AOS, prNumber: 8007 });
  assert.ok(latest, 'a follow-up job now exists');
  assert.equal(latest.job.status, 'pending');
  assert.equal(latest.job.revisionRef, HEAD_8007);
  assert.ok(ghCalls.some((call) => call.args.includes('--remove-label')));
});

// ── JSON error ──────────────────────────────────────────────────────────────
//   [watcher] AMA hammer background dispatch settled for laceyenterprises/agent-os#7991@167974d1…:
//   error=Unexpected non-whitespace character after JSON at position 6804 (line 231 column 1)
const HEAD_7991 = '167974d19bc71b7fdae9da24f64610e283ecd926';

test('JSON error: a hammer line appended after the pretty audit document no longer breaks every closer tick', async (t) => {
  const rootDir = tmpRoot(t, 'noowner-json-');
  const hqRoot = join(rootDir, 'hq-root');
  writeAmaAuditEntry({
    hqRoot, repo: AOS, prNumber: 7991, headSha: HEAD_7991, now: '2026-10-10T18:26:07Z',
    attempt: { outcome: 'in_progress' },
  });
  const path = amaAuditFilePath(hqRoot, AOS, 7991, HEAD_7991);
  const appended = { timestamp: '2026-10-10T18:31:23.484424+00:00', repo: AOS, prNumber: 7991, headSha: HEAD_7991,
    outcome: 'no-merge', reason: 'primary-change-unknown', leaseHeld: false, closingStatus: 'HAM closing status — no merge.' };
  writeFileSync(path, `${readFileSync(path, 'utf8')}${JSON.stringify(appended)}\n`);
  assert.throws(() => JSON.parse(readFileSync(path, 'utf8')), /after JSON at position/);

  const doc = readAmaAuditEntry(hqRoot, AOS, 7991, HEAD_7991);
  assert.equal(doc.status, 'in_progress');
  assert.equal(doc.appendedRecords.length, 1);
  assert.equal(doc.appendedRecords[0].reason, 'primary-change-unknown');
  // Writers append again, and the hammer's evidence survives the rewrite.
  writeAmaAuditEntry({
    hqRoot, repo: AOS, prNumber: 7991, headSha: HEAD_7991, now: '2026-10-10T18:40:00Z',
    attempt: { outcome: 'in_progress' },
  });
  const rewritten = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(rewritten.attempts.length, 2);
  assert.equal(rewritten.appendedRecords[0].reason, 'primary-change-unknown');
  // And the hammer stop reader sees the hand-written no-merge.
  assert.equal(readHammerStopForHead({ hqRoot, repo: AOS, prNumber: 7991, headSha: HEAD_7991 })?.predicate, 'primary-change-unknown');
  // A genuinely corrupt file still fails closed.
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"status": ');
  assert.throws(() => readAmaAuditEntry(hqRoot, AOS, 7991, HEAD_7991), SyntaxError);
});

for (const predicate of ['primary-change-unknown', 'primary-change-read-failed']) {
  test(`CAPROUTE-01: ${predicate} probes once per pass and releases when evidence is computable`, async (t) => {
    const rootDir = tmpRoot(t, 'caproute-evidence-');
    const hqRoot = join(rootDir, 'hq-root');
    writeAmaAuditEntry({ hqRoot, repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD,
      attempt: { outcome: 'failed-without-merge', reason: predicate } });
    let probes = 0;
    let evidence = { headSha: PODIUM_HEAD, hasHammerCommits: null };
    const tick = () => evaluateHammerStopHold({ rootDir, hqRoot, repo: PODIUM, prNumber: 15,
      headSha: PODIUM_HEAD, prMetadata: { headSha: PODIUM_HEAD }, logger: SILENT,
      fetchPrimaryChangeImpl: async () => { probes++; return evidence; } });
    assert.equal((await tick()).action, 'hold');
    assert.equal((await tick()).action, 'hold');
    assert.equal(probes, 2);
    evidence = { headSha: PODIUM_HEAD, hasHammerCommits: false };
    const released = await tick();
    assert.equal(released.action, 'release');
    assert.deepEqual(released.changed, ['primary-change-evidence']);
    assert.equal(probes, 3);
    assert.equal((await tick()).action, 'release');
    assert.equal(probes, 3, 'released stop does not keep probing');
  });
}

test('HOLDRELEASE-01: removal on an unchanged stopped head dispatches one hammer through the closer', async t => {
  const { observeHoldRelease } = await import('../src/operator-hold-release.mjs');
  const rootDir = tmpRoot(t, 'hold-release-closer-');
  mkdirSync(join(rootDir, 'data'), { recursive: true });
  const db = new Database(join(rootDir, 'data', 'reviews.db'));
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, pr_state, review_status, labels_json)
      VALUES (?, 15, ?, 'codex', 'open', 'posted', '["no-merge-hold"]')`).run(PODIUM, '2026-10-11T15:00:00Z');
    recordHammerRetryDispatch(rootDir, { repo: PODIUM, prNumber: 15 }, {
      jobKey: PODIUM_HEAD, headSha: PODIUM_HEAD, now: '2026-10-11T16:00:00Z',
    });
    recordPodiumStop(rootDir, '2026-10-11T16:01:00Z');
    const held = closerDeps();
    await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-11T16:02:00Z' }), ...held });
    assert.equal(hqLaunches(held).length, 0);
    observeHoldRelease({ db, repo: PODIUM, prNumber: 15, headSha: PODIUM_HEAD,
      liveLabels: [], now: '2026-10-11T17:00:00Z' });
    const released = closerDeps();
    const pending = await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-11T17:01:00Z' }), ...released });
    assert.equal(pending.dispatched, false);
    const result = await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-11T17:02:00Z',
      rollup: [{ name: 'synthetic-check', conclusion: 'FAILURE' }] }), ...released });
    assert.equal(result.dispatched, true, JSON.stringify(result));
    assert.equal(hqLaunches(released).length, 1);
    const state = JSON.parse(readFileSync(join(rootDir, 'data', 'follow-up-jobs', 'hammer-stop-hold', 'laceyenterprises-podium-pr-15.json'), 'utf8'));
    assert.deepEqual(state.heads[PODIUM_HEAD].releasedBy, ['hold-released']);
    const next = closerDeps();
    await maybeDispatchAmaCloser({ ...podiumArgs(rootDir, { at: '2026-10-11T17:02:00Z' }), ...next });
    assert.equal(hqLaunches(next).length, 0);
  } finally { db.close(); }
});

for (const kind of ['same-live', 'same-live-quoted', 'same-live-multiline', 'other-live', 'same-dead', 'same-unknown', 'mixed-error', 'multiline-mixed-error', 'launch-receipt']) {
  test(`REVIEWALERT-01 provision-slot contention: ${kind}`, async t => {
    const rootDir = tmpRoot(t, 'reviewalert-slot-');
    const identity = { repo: 'example/project', prNumber: 1, headSha: 'a'.repeat(40) };
    const at = '2026-10-01T12:00:00Z';
    let pendingLease;
    const deps = closerDeps({ dispatch: async (_cmd, args) => {
      pendingLease = readAmaCloserLease(rootDir, identity);
      const workerId = args[args.indexOf('--worker-id') + 1];
      const error = new Error('synthetic provision lock wait');
      error.stderr = `[hq] error: hq_acquire_lockdir: waited 30s for '<root>/.hq/worker-provision-slot-locks/${kind === 'other-live' ? 'other-worker' : workerId}.lock.d' (holder pid=123 ppid=12 state=running start='synthetic-time' cmd='bash <script>')`;
      if (kind === 'same-live-quoted') error.stderr = error.stderr.replace('bash <script>', "bash -c 'echo synthetic'");
      if (kind === 'same-live-multiline' || kind === 'multiline-mixed-error') error.stderr = error.stderr.replace('bash <script>', 'bash -c echo\nsynthetic');
      if (kind === 'mixed-error') error.stderr += '\n[hq] error: another refusal';
      if (kind === 'multiline-mixed-error') error.stderr += '\n[hq] error: another refusal';
      if (kind === 'launch-receipt') error.stdout = JSON.stringify({ ticketRef: args[args.indexOf('--ticket') + 1], dispatchId: 'dispatch_hammer', launchRequestId: 'lrq_hammer' });
      throw error;
    } });
    const args = closerArgs(rootDir, { ...identity, reviewedSha: identity.headSha,
      dispatchContext: { dispatchedAt: at } });
    const result = await maybeDispatchAmaCloser({ ...args, ...deps,
      processKillImpl: () => { if (['same-dead', 'same-unknown'].includes(kind)) { const error = new Error('unavailable holder'); error.code = kind === 'same-dead' ? 'ESRCH' : 'EINVAL'; throw error; } } });
    const record = readAmaCloserDispatchRecord(rootDir, identity);
    if (['same-live', 'same-live-quoted', 'same-live-multiline'].includes(kind)) {
      assert.equal(result.reason, 'dispatch-deferred-transient');
      assert.equal(result.skipMergeAgent, true);
      assert.equal(result.releasedPendingLease, true);
      assert.equal(record.state, 'dispatch-deferred-transient');
      assert.equal(record.lastFailureTransient, true);
      assert.match(record.lastError, /hq_acquire_lockdir/);
      assert.equal(record.retryCount, 0);
      assert.equal(record.prelaunchRefusalSlowRetry, undefined);
      assert.equal(readAmaCloserLease(rootDir, identity), null);
      assert.equal(pendingLease.status, 'pending');
      assert.equal(deps.alerts.length, 0);
      const recovered = closerDeps();
      const nextArgs = { ...args, dispatchContext: { ...args.dispatchContext, dispatchedAt: minutesAfter(at, 1) } };
      const next = await maybeDispatchAmaCloser({ ...nextArgs, ...recovered, processKillImpl: () => {} });
      assert.equal(next.dispatched, true, JSON.stringify(next));
      assert.equal(hqLaunches(recovered).length, 1);
      assert.equal(readAmaCloserLease(rootDir, identity).status, 'dispatched');
      assert.equal(readAmaCloserDispatchRecord(rootDir, identity).retryCount, 1);
      await maybeDispatchAmaCloser({ ...nextArgs, ...recovered, processKillImpl: () => {} });
      assert.equal(hqLaunches(recovered).length, 1, 'successful retry retains duplicate-launch protection');
    } else if (kind === 'launch-receipt') {
      assert.equal(result.reason, 'dispatch-response-ambiguous');
      assert.equal(result.releasedPendingLease, false);
      assert.equal(record.state, 'dispatched');
      assert.equal(record.launchRequestId, 'lrq_hammer');
      const launchedLease = readAmaCloserLease(rootDir, identity);
      assert.equal(pendingLease.status, 'pending', 'launch began under the pending lease');
      assert.equal(launchedLease.status, 'dispatched', 'a receipt retains ownership after the dispatch error');
      assert.equal(launchedLease.lrqId, 'lrq_hammer');
      assert.equal(launchedLease.acquiredAt, pendingLease.acquiredAt);
      const duplicate = closerDeps();
      await maybeDispatchAmaCloser({ ...args, ...duplicate });
      assert.equal(hqLaunches(duplicate).length, 0, 'ambiguous launch cannot spawn a duplicate');
    } else {
      assert.equal(result.reason, 'dispatch-failed');
      assert.match(record.lastError, /hq_acquire_lockdir/);
      assert.equal(readAmaCloserLease(rootDir, identity), null);
    }
  });
}

test('OWNERPROOF-01 recovery dispatch ignores its freshly acquired pending lease', async t => {
  const rootDir = tmpRoot(t, 'ownerproof-self-lease-');
  const identity = { repo: 'example/project', prNumber: 1, headSha: 'a'.repeat(40) };
  const deps = closerDeps({ dispatch: async (_cmd, args) => {
    const lease = readAmaCloserLease(rootDir, identity);
    assert.equal(lease.status, 'pending');
    assert.equal(lease.watcherPid, process.pid);
    return { stdout: JSON.stringify({ ticketRef: args[args.indexOf('--ticket') + 1], dispatchId: 'dispatch_hammer', launchRequestId: 'lrq_hammer' }), stderr: '' };
  } });
  const result = await maybeDispatchAmaCloser({ ...closerArgs(rootDir, { ...identity,
    reviewedSha: identity.headSha, dispatchContext: { dispatchedAt: new Date().toISOString(),
      orphanRecovery: { ownerProof: true, headSha: identity.headSha } } }), ...deps });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(hqLaunches(deps).length, 1);
  assert.equal(readAmaCloserLease(rootDir, identity).status, 'dispatched');
});

test('REVIEWALERT-01 ownerless recovery honours a live pending lease and earlier terminal receipt', async t => {
  const processReads = closerProcessFixture(t);
  const rootDir = tmpRoot(t, 'reviewalert-pending-');
  const identity = { repo: 'example/project', prNumber: 1, headSha: 'a'.repeat(40) };
  const at = '2026-10-01T12:00:00Z';
  const lease = acquireAmaCloserLease({ rootDir, ...identity, now: at, watcherPid: 123 }).lease;
  const receipt = { ...identity, state: 'dispatched', workerClass: 'hammer', retryCount: 1,
    launchRequestId: 'synthetic-old-launch', lastObservedStatus: 'failed', outcome: 'failed-without-merge' };
  updateAmaCloserDispatchRecord(rootDir, identity, () => receipt);
  const deps = closerDeps();
  const result = await maybeDispatchAmaCloser({ ...closerArgs(rootDir, { ...identity,
    reviewedSha: identity.headSha, dispatchContext: { dispatchedAt: minutesAfter(at, 1),
      orphanRecovery: { ownerProof: true, headSha: identity.headSha } } }), ...deps, processKillImpl: () => {} });
  assert.equal(result.inFlight, true);
  assert.equal(processReads.length, 2, 'acquisition and owner probe each capture start identity');
  assert.equal(hqLaunches(deps).length, 0);
  assert.deepEqual(readAmaCloserLease(rootDir, identity), lease);
  assert.deepEqual(readAmaCloserDispatchRecord(rootDir, identity), receipt);
  assert.equal(deps.alerts.length, 0);
});

test('REVIEWALERT-01 a competing launch wins the late lease CAS without losing its receipt', async t => {
  const processReads = closerProcessFixture(t);
  const rootDir = tmpRoot(t, 'reviewalert-cas-');
  const identity = { repo: 'example/project', prNumber: 1, headSha: 'a'.repeat(40) };
  const at = '2026-10-01T12:00:00Z';
  const receipt = { ...identity, state: 'dispatching', workerClass: 'hammer',
    retryCount: 1, lastAttemptedAt: at };
  let lease;
  const deps = closerDeps();
  const result = await maybeDispatchAmaCloser({ ...closerArgs(rootDir, { ...identity,
    reviewedSha: identity.headSha, dispatchContext: { dispatchedAt: at } }), ...deps,
    processKillImpl: () => {}, observeCloserBacklogImpl: async () => {
      lease = acquireAmaCloserLease({ rootDir, ...identity, now: at, watcherPid: 123 }).lease;
      updateAmaCloserDispatchRecord(rootDir, identity, () => receipt);
      return 0;
    } });
  assert.equal(result.reason, 'lease-held');
  assert.equal(processReads.length, 2, 'acquisition and owner probe each capture start identity');
  assert.equal(hqLaunches(deps).length, 0);
  assert.deepEqual(readAmaCloserLease(rootDir, identity), lease);
  assert.deepEqual(readAmaCloserDispatchRecord(rootDir, identity), receipt);
});


// STOPHOLDREVIEW-01: synthetic times/heads, including the production ordering.
const REVIEW_STOP_HEAD = 'd'.repeat(40);
const REVIEW_STOP_T0 = '2026-01-01T00:00:00Z';
const REVIEW_STOP_T1 = '2026-01-01T00:10:00Z';
const REVIEW_STOP_T2 = '2026-01-01T00:20:00Z';
function reviewStopFixture(t, predicate = 'exact-head-review-required', attempt = {}) {
  const rootDir = tmpRoot(t, 'stopholdreview-');
  const args = closerArgs(rootDir, {
    repo: 'fixture/review-stop', prNumber: 42,
    reviewedSha: REVIEW_STOP_HEAD, headSha: REVIEW_STOP_HEAD,
    reviewState: { postedAt: REVIEW_STOP_T1, nonBlockingFindingCount: 16 },
    prMetadata: { baseSha: 'e'.repeat(40), statusCheckRollup: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ] },
    dispatchContext: { dispatchedAt: REVIEW_STOP_T2 },
  });
  writeAmaAuditEntry({ hqRoot: args.dispatchContext.hqRoot,
    repo: args.dispatchContext.repo, prNumber: 42, headSha: REVIEW_STOP_HEAD,
    now: REVIEW_STOP_T0, attempt: { outcome: 'failed-without-merge',
      head: REVIEW_STOP_HEAD, path: 'hammer', reason: predicate, ...attempt } });
  const alerts = [];
  const evaluate = (reviewState = args.reviewState, now = REVIEW_STOP_T2) => evaluateHammerStopHold({
    rootDir, hqRoot: args.dispatchContext.hqRoot, repo: args.dispatchContext.repo,
    prNumber: 42, headSha: REVIEW_STOP_HEAD, reviewedSha: REVIEW_STOP_HEAD,
    prMetadata: args.prMetadata, reviewState, now, logger: SILENT,
    execFileImpl: async () => assert.fail('review release needs no new GitHub read'),
    fetchPrimaryChangeImpl: async () => { throw new Error('synthetic primary evidence unavailable'); },
    deliverAlertImpl: async text => alerts.push(text),
  });
  return { rootDir, args, alerts, evaluate };
}

for (const predicate of ['exact-head-review-required', 'stale-review-head']) {
  for (const postedAt of [null, 'invalid', '2025-12-31T23:59:00Z', REVIEW_STOP_T1]) {
    test(`HAMNOREREVIEW-01 legacy ${predicate} releases without a new review (${postedAt})`, async t => {
      const f = reviewStopFixture(t, predicate);
      const result = await f.evaluate({ ...f.args.reviewState, postedAt });
      assert.equal(result.action, 'release');
      assert.deepEqual(result.changed, ['hammer-responsibility']);
      assert.equal(f.alerts.length, 0);
      assert.deepEqual((await f.evaluate()).changed, ['hammer-responsibility']);
    });
  }
  test(`HAMNOREREVIEW-01 ${predicate} preserves a real primary-change refusal`, async t => {
    const f = reviewStopFixture(t, predicate, { reasons: ['primary-change-reverted'] });
    const result = await f.evaluate();
    assert.equal(result.action, 'hold');
    assert.equal(f.alerts.length, 1);
  });
}

test('STOPHOLDREVIEW-01 a post-stop review at first observation does not satisfy ci-not-green', async t => {
  const f = reviewStopFixture(t, 'ci-not-green');
  assert.equal((await f.evaluate()).action, 'hold');
  assert.equal((await f.evaluate()).action, 'hold');
  assert.equal(f.alerts.length, 1);
});

for (const [dimension, attempt] of [
  ['base', { rebasedOntoBase: 'c'.repeat(40) }],
  ['mergeability', { githubGate: { mergeable: 'CONFLICTING' } }],
]) {
  test(`STOPHOLDREVIEW-01 terminal audit ${dimension} reading wins over first observation`, async t => {
    const f = reviewStopFixture(t, 'ci-not-green', attempt);
    const result = await f.evaluate();
    assert.equal(result.action, 'release');
    assert.deepEqual(result.changed, [dimension]);
    assert.equal(f.alerts.length, 0);
  });
}

for (const predicate of ['ci-not-green']) {
  test(`STOPHOLDREVIEW-01 ${predicate}: unchanged review with eligibility trace remains held and pages once`, async t => {
    const f = reviewStopFixture(t, predicate, { eligibilityTrace: { trace: {
      headMatch: { current: REVIEW_STOP_HEAD, reviewed: REVIEW_STOP_HEAD },
      verdict: { normalized: 'request-changes', remediationPending: false,
        originalBlockingFindings: { state: 'absent', count: 0 },
        nonBlockingFindings: { state: 'present', count: 16 } },
    } } });
    const review = { ...f.args.reviewState, verdict: 'Request changes',
      blockingFindingCount: 0, postedAt: '2025-12-31T23:59:00Z' };
    for (let i = 0; i < 2; i++) assert.equal((await f.evaluate(review)).action, 'hold');
    assert.equal(f.alerts.length, 1);
    const held = JSON.parse(readFileSync(join(f.rootDir, 'data', 'follow-up-jobs', 'hammer-stop-hold',
      'fixture-review-stop-pr-42.json'), 'utf8')).heads[REVIEW_STOP_HEAD];
    assert.equal(held.inputs.review, hammerStopInputs(f.args.prMetadata, { reviewState: review }).review);
    const result = await f.evaluate({ ...review, nonBlockingFindingCount: 15 });
    assert.equal(result.action, 'release', 'a real change in canonical review evidence still releases');
    assert.deepEqual(result.changed, ['review']);
    assert.equal(f.alerts.length, 1);
  });
}

for (const source of ['githubGate', 'eligibilityTrace']) {
  for (const [value, canonical] of [[' mergeable ', 'MERGEABLE'], [' cOnFlIcTiNg ', 'CONFLICTING']]) {
    test(`STOPHOLDREVIEW-01 terminal audit normalizes ${source} mergeability: ${value}`, async t => {
      const attempt = source === 'githubGate'
        ? { githubGate: { mergeable: value } }
        : { eligibilityTrace: { trace: { mergeability: { mergeableState: value } } } };
      const f = reviewStopFixture(t, 'ci-not-green', attempt);
      const stop = readHammerStopForHead({ hqRoot: f.args.dispatchContext.hqRoot,
        repo: f.args.dispatchContext.repo, prNumber: 42, headSha: REVIEW_STOP_HEAD });
      assert.equal(stop.inputEvidence.inputs.mergeability, canonical);
      const result = await f.evaluate();
      assert.equal(result.action, canonical === 'MERGEABLE' ? 'hold' : 'release');
      if (canonical === 'CONFLICTING') assert.deepEqual(result.changed, ['mergeability']);
      assert.equal(f.alerts.length, canonical === 'MERGEABLE' ? 1 : 0);
    });
  }
}

test('STOPHOLDREVIEW-01 release dispatches one remediating hammer for sixteen non-blocking findings', async t => {
  const f = reviewStopFixture(t);
  f.args.cfg.strictNonBlockingRemediation = true;
  const deps = closerDeps({ alerts: f.alerts });
  const result = await maybeDispatchAmaCloser({ ...f.args, ...deps });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(hqLaunches(deps).length, 1);
  assert.equal(result.eligibilityReasons.verdict.nonBlockingFindings.count, 16);
  const launchArgs = hqLaunches(deps)[0].args;
  assert.equal(launchArgs[launchArgs.indexOf('--priority') + 1], 'normal', 'findings retain the remediation lane');
  assert.equal(f.alerts.length, 0);
  assert.equal((await maybeDispatchAmaCloser({ ...f.args, ...deps })).dispatched, false, 'lease keeps one worker');
  assert.equal(hqLaunches(deps).length, 1);
});

for (const timestamp of [null, 'invalid']) {
  test(`HAMNOREREVIEW-01 legacy handoff releases even without a terminal timestamp: ${timestamp}`, async t => {
    const f = reviewStopFixture(t);
    const result = await evaluateHammerStopHold({ rootDir: f.rootDir, hqRoot: f.args.dispatchContext.hqRoot,
      repo: f.args.dispatchContext.repo, prNumber: 42, headSha: REVIEW_STOP_HEAD,
      prMetadata: f.args.prMetadata, reviewState: f.args.reviewState, logger: SILENT,
      readAuditImpl: () => ({ attempts: [{ head: REVIEW_STOP_HEAD, path: 'hammer',
        outcome: 'failed-without-merge', reason: 'exact-head-review-required', timestamp }] }),
      deliverAlertImpl: async text => f.alerts.push(text) });
    assert.equal(result.action, 'release');
    assert.equal(f.alerts.length, 0);
  });
}

test('STOPHOLDREVIEW-01 a newer legacy review-handoff stop also releases for the hammer', async t => {
  const f = reviewStopFixture(t);
  assert.equal((await f.evaluate()).action, 'release');
  writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot,
    repo: f.args.dispatchContext.repo, prNumber: 42, headSha: REVIEW_STOP_HEAD,
    now: '2026-01-01T00:15:00Z', attempt: { outcome: 'failed-without-merge',
      head: REVIEW_STOP_HEAD, path: 'hammer', reason: 'exact-head-review-required' } });
  assert.equal((await f.evaluate()).action, 'release');
  assert.equal(f.alerts.length, 0);
});

test('STOPHOLDREVIEW-01 a satisfied review predicate cannot bypass the per-PR retry cap', async t => {
  const f = reviewStopFixture(t);
  for (let i = 0; i < 2; i++) recordHammerRetryDispatch(f.rootDir,
    { repo: f.args.dispatchContext.repo, prNumber: 42 },
    { jobKey: REVIEW_STOP_HEAD, headSha: REVIEW_STOP_HEAD, now: REVIEW_STOP_T0 });
  const deps = closerDeps({ alerts: f.alerts });
  const result = await maybeDispatchAmaCloser({ ...f.args, ...deps });
  assert.equal(result.reason, 'hammer-retry-cap-exhausted', JSON.stringify(result));
  assert.equal(hqLaunches(deps).length, 0);
  assert.ok(f.alerts.every(alert => alert.options.event !== 'ama_closer.hammer_stop_hold'));
});

for (const cap of ['available', 'series', 'lifetime']) {
  test(`HOLDGATEVERSION-01 deploy re-arms one hammer with ${cap} retry budget`, async t => {
    const f = reviewStopFixture(t, 'verdict-not-eligible', { reviewServiceRevision: 'synthetic-deployment-A' });
    f.args.cfg.strictNonBlockingRemediation = true;
    const identity = { repo: f.args.dispatchContext.repo, prNumber: 42 };
    const count = cap === 'series' ? 2 : cap === 'lifetime' ? HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES : 0;
    for (let i = 0; i < count; i++) recordHammerRetryDispatch(f.rootDir, identity, {
      jobKey: cap === 'lifetime' ? `synthetic-series-${i}` : REVIEW_STOP_HEAD,
      headSha: cap === 'lifetime' ? String(i).repeat(40) : REVIEW_STOP_HEAD, now: REVIEW_STOP_T0 });
    const deps = closerDeps({ alerts: f.alerts });
    // The real admission path observes the currently loaded service revision,
    // different from the synthetic revision recorded by this historical stop.
    const result = await maybeDispatchAmaCloser({ ...f.args, ...deps });
    if (cap === 'available') {
      assert.equal(result.dispatched, true, JSON.stringify(result));
      await maybeDispatchAmaCloser({ ...f.args, ...deps });
      assert.equal(hqLaunches(deps).length, 1, 'the normal lease fences repeated released ticks');
    } else {
      assert.equal(result.reason, cap === 'series' ? 'hammer-retry-cap-exhausted' : 'hammer-lifetime-ceiling-reached', JSON.stringify(result));
      assert.equal(hqLaunches(deps).length, 0);
      assert.equal(readHammerRetryCapLedger(f.rootDir, identity).lifetimeAttemptCount, count, 'deploy releases never refund attempts');
    }
  });
}

for (const legacy of ['exact-head-review-required', 'stale-review-head']) {
  test(`HAMNOREREVIEW-01 later ${legacy} cannot erase an earlier primary-change refusal`, async t => {
    const f = reviewStopFixture(t, 'primary-change-reverted');
    writeAmaAuditEntry({ hqRoot: f.args.dispatchContext.hqRoot,
      repo: f.args.dispatchContext.repo, prNumber: 42, headSha: REVIEW_STOP_HEAD,
      now: REVIEW_STOP_T1, attempt: { head: REVIEW_STOP_HEAD, path: 'hammer',
        outcome: 'failed-without-merge', reason: legacy } });
    const result = await f.evaluate();
    assert.equal(result.action, 'hold');
    assert.equal(result.hammerStop.predicate, 'primary-change-reverted');
  });
}

test('CIBLOCKINFRA-01 infrastructure stop classification rejects mixed and unproven CI failures', () => {
  const badChecks = [{ name: 'unit', conclusion: 'FAILURE', steps: [] }];
  assert.equal(isRepairableNoMerge({ predicate: 'ci-not-green', failedChecks: badChecks }), false);
  assert.equal(isRepairableNoMerge({ predicate: 'ci-not-green',
    failedChecks: [{ ...badChecks[0], steps: [{ name: 'test', conclusion: 'failure' }] }] }), true);
  const stop = { reason: 'github-gate-not-green', githubGate: { reasons: ['ci-not-green'], badChecks } };
  assert.equal(isInfrastructureStop(stop), true);
  assert.equal(isInfrastructureStop({ ...stop, reasons: ['primary-change-reverted'] }), false);
  assert.equal(isInfrastructureStop({ ...stop, githubGate: { reasons: ['ci-not-green'],
    badChecks: [...badChecks, { name: 'lint', conclusion: 'FAILURE', steps: [{ conclusion: 'failure' }] }] } }), false);
  assert.equal(isInfrastructureStop({ reason: 'ci-not-green' }), false);
});

for (const reason of ['unclassified-merge-failure', 'merge-lane-busy', 'actions-budget-blocked',
  'environment-failure', 'ci-not-green', 'permanent-merge-rejection',
  'builder-token-merge-refused', 'protective-predecessor-open']) {
  test(`CLOSERSTOPTRANSIENT-01 ${reason} retries after durable backoff`, async t => {
    const f = infrastructureFixture(t, reason);
    const events = [];
    const deps = { logger: { ...SILENT, log: line => events.push(JSON.parse(line)) } };
    const first = await f.evaluate(deps);
    assert.equal(first.action, 'hold');
    assert.equal(first.hammerStop.deterministic, false);
    assert.equal(first.hammerStop.refusal, undefined);
    const retryAt = new Date(Date.parse(f.at) + HAMMER_TRANSIENT_STOP_BACKOFF_MS).toISOString();
    assert.equal(first.hammerStop.retryAfter, retryAt);
    _resetHammerStopHoldPageDebounceForTests();
    assert.equal((await f.evaluate({ ...deps, now: new Date(Date.parse(retryAt) - 1).toISOString() })).action, 'hold');
    const released = await f.evaluate({ ...deps, now: retryAt });
    assert.equal(released.action, 'release');
    assert.deepEqual(released.changed, ['transient-stop-backoff']);
    assert.equal((await f.evaluate({ ...deps, now: retryAt })).action, 'release');
    const releases = events.filter(event => event.event === 'ama_closer.hammer_stop_hold_released');
    assert.equal(releases.length, 1, 'one audit record for this retry admission');
    assert.deepEqual(releases[0].reasons, [reason]);
    f.recordStop(retryAt);
    assert.equal((await f.evaluate({ ...deps, now: retryAt })).action, 'hold', 'a new stop starts a new backoff');
  });
}

test('CLOSERSTOPTRANSIENT-01 a new same-predicate stop re-arms an unreleased transient hold', async t => {
  const f = infrastructureFixture(t, 'unclassified-merge-failure');
  const first = await f.evaluate();
  assert.equal(first.action, 'hold');
  const latestStopAt = minutesAfter(f.at, 3);
  f.recordStop(latestStopAt);
  const latest = await f.evaluate({ now: latestStopAt });
  assert.equal(latest.action, 'hold');
  assert.equal(latest.hammerStop.predicate, first.hammerStop.predicate);
  assert.notEqual(latest.hammerStop.stopKey, first.hammerStop.stopKey);
  const retryAt = new Date(Date.parse(latestStopAt) + HAMMER_TRANSIENT_STOP_BACKOFF_MS).toISOString();
  assert.equal(latest.hammerStop.retryAfter, retryAt);
  _resetHammerStopHoldPageDebounceForTests();
  const repeated = await f.evaluate({ now: first.hammerStop.retryAfter });
  assert.equal(repeated.action, 'hold', 'the original deadline cannot release the new stop');
  assert.equal(repeated.hammerStop.retryAfter, retryAt, 'repeat observations retain the new deadline');
  assert.equal((await f.evaluate({ now: new Date(Date.parse(retryAt) - 1).toISOString() })).action, 'hold');
  const released = await f.evaluate({ now: retryAt });
  assert.equal(released.action, 'release');
  assert.deepEqual(released.changed, ['transient-stop-backoff']);
});

test('CLOSERSTOPTRANSIENT-01 deterministic classification is an explicit allowlist', async t => {
  for (const reason of ['verdict-not-eligible', 'blocking-findings-present', 'blocking-findings-unknown',
    'non-blocking-findings-present', 'non-blocking-findings-unknown', 'review-currency-unproven']) {
    const f = infrastructureFixture(t, reason);
    const first = await f.evaluate();
    assert.equal(first.hammerStop.deterministic, true, reason);
    assert.equal((await f.evaluate({ now: minutesAfter(f.at, 60) })).action, 'hold', reason);
    assert.deepEqual((await f.evaluate({ prMetadata: { ...f.args.prMetadata, baseSha: 'c'.repeat(40) } })).changed, ['base']);
  }
  const f = infrastructureFixture(t, 'predicate-not-eligible');
  f.recordStop();
  const mixed = await f.evaluate({ readAuditImpl: () => ({ attempts: [{
    outcome: 'failed-without-merge', reason: 'predicate-not-eligible', head: f.identity.headSha,
    reasons: ['verdict-not-eligible', 'unclassified-merge-failure'],
  }] }) });
  assert.equal(mixed.hammerStop.deterministic, false, 'an unlisted co-reason cannot become a deterministic refusal');
  for (const outerReason of ['predicate-not-eligible', 'unclassified-merge-failure']) {
    const result = await f.evaluate({ readAuditImpl: () => ({ attempts: [{
      outcome: 'no-merge', reason: outerReason, head: f.identity.headSha,
      eligibilityTrace: { reasons: ['verdict-not-eligible'] },
    }] }) });
    assert.equal(result.hammerStop.deterministic, outerReason === 'predicate-not-eligible',
      'only known wrappers can defer to structured reasons; actionable outer failures count');
  }

});

for (const auditPresent of [true, false]) {
  test(`CLOSERSTOPTRANSIENT-01 releases a legacy transient-only hold once (audit: ${auditPresent})`, async t => {
    const f = infrastructureFixture(t, 'unclassified-merge-failure');
    const stop = readHammerStopForHead({ ...f.identity, hqRoot: f.args.dispatchContext.hqRoot });
    mkdirSync(dirname(f.statePath), { recursive: true });
    writeFileSync(f.statePath, JSON.stringify({ currentHead: f.identity.headSha, heads: {
      [f.identity.headSha]: { stopKey: stop.stopKey, predicate: stop.predicate, firstObservedAt: f.at,
        refusal: { key: 'legacy-refusal', reasons: [stop.predicate] }, inputs: hammerStopInputs(f.args.prMetadata) },
    } }));
    const events = [];
    const deps = { logger: { ...SILENT, log: line => events.push(JSON.parse(line)) },
      ...(auditPresent ? {} : { readAuditImpl: () => null }) };
    const released = await f.evaluate(deps);
    assert.equal(released.action, auditPresent ? 'release' : 'none');
    const state = readFileSync(f.statePath, 'utf8');
    assert.deepEqual(JSON.parse(state).heads[f.identity.headSha].releasedBy, ['transient-stop-upgrade']);
    _resetHammerStopHoldPageDebounceForTests();
    await f.evaluate(deps);
    assert.equal(readFileSync(f.statePath, 'utf8'), state);
    assert.equal(events.length, 1, 'upgrade release audit is durable and emitted once');
  });
}

test('CLOSERSTOPTRANSIENT-01 transient retries dispatch once and stop at the existing cap', async t => {
  const f = infrastructureFixture(t, 'unclassified-merge-failure');
  recordHammerRetryDispatch(f.rootDir, f.identity, { jobKey: f.identity.headSha,
    headSha: f.identity.headSha, now: f.at });
  const deps = closerDeps();
  const first = await maybeDispatchAmaCloser({ ...f.args, ...deps });
  assert.equal(first.reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
  assert.equal(hqLaunches(deps).length, 0);
  const retryAt = minutesAfter(f.at, HAMMER_TRANSIENT_STOP_BACKOFF_MS / 60_000);
  const retryArgs = { ...f.args, dispatchContext: { ...f.args.dispatchContext, dispatchedAt: retryAt } };
  assert.equal((await maybeDispatchAmaCloser({ ...retryArgs, ...deps })).dispatched, true);
  await maybeDispatchAmaCloser({ ...retryArgs, ...deps });
  assert.equal(hqLaunches(deps).length, 1, 'lease prevents duplicate retry dispatch');
  assert.equal(readHammerRetryCapLedger(f.rootDir, f.identity).attemptCount, 2);
  f.recordStop(minutesAfter(retryAt, 1));
  // Observe the new stop before advancing its backoff.
  const capped = closerDeps({ status: { status: 'succeeded' } });
  assert.equal((await maybeDispatchAmaCloser({ ...f.args, dispatchContext: { ...f.args.dispatchContext, dispatchedAt: minutesAfter(retryAt, 1) }, ...capped })).reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
  let result;
  for (const minutes of [AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS / 60_000, AMA_CLOSER_UNKNOWN_LAUNCH_RECLAIM_AGE_MS / 60_000 + 1]) {
    result = await maybeDispatchAmaCloser({ ...f.args, dispatchContext: {
      ...f.args.dispatchContext, dispatchedAt: minutesAfter(retryAt, minutes) }, ...capped });
    if (result.reason !== 'stale-dispatched-lease-terminalized') break;
  }
  assert.equal(result.reason, 'hammer-retry-cap-exhausted', JSON.stringify(result));
  assert.equal(hqLaunches(capped).length, 0);
  assert.equal(readHammerRetryCapLedger(f.rootDir, f.identity).attemptCount, 2, 'transient release never refunds attempts');
  assert.equal(readHammerRetryCapLedger(f.rootDir, f.identity).lifetimeAttemptCount, 2);
});


test('CLOSERSTOPTRANSIENT-01 transient release cannot reset the lifetime ceiling', async t => {
  const f = infrastructureFixture(t, 'unclassified-merge-failure');
  for (let i = 0; i < HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES; i++) {
    const candidate = i === HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES - 1 ? f.identity.headSha : String(i).repeat(40);
    recordHammerRetryDispatch(f.rootDir, f.identity, { jobKey: candidate, headSha: candidate, now: f.at });
  }
  const deps = closerDeps();
  assert.equal((await maybeDispatchAmaCloser({ ...f.args, ...deps })).reason, HAMMER_TRANSIENT_STOP_HOLD_REASON);
  const capped = await maybeDispatchAmaCloser({ ...f.args, dispatchContext: {
    ...f.args.dispatchContext, dispatchedAt: minutesAfter(f.at, 5) }, ...deps });
  assert.equal(capped.reason, 'hammer-lifetime-ceiling-reached', JSON.stringify(capped));
  assert.equal(hqLaunches(deps).length, 0);
  assert.equal(readHammerRetryCapLedger(f.rootDir, f.identity).lifetimeAttemptCount, HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES);
});
