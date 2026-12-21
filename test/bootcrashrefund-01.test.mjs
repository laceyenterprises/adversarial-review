import './helpers/rate-limit-state-isolation.mjs';
// BOOTCRASHREFUND-01: a no-work execution verdict refunds the per-PR closer
// charge whenever it arrives, including after the cap read exhausted and for a
// launch the dispatch record no longer names. Synthetic fixtures only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { maybeDispatchAmaCloser } from './helpers/closer-dispatch-fixture.mjs';
import { refundLateNoWorkVerdicts } from '../src/ama/dead-hammer-rearm.mjs';
import { applyCloserOperatorRedrive, readCloserNoDeliveryLedger, recordCloserNoDeliveryAttempt } from '../src/ama/closer-no-delivery.mjs';
import { recordHammerPhase } from '../src/ama/hammer-outcome.mjs';
import {
  evaluateHammerRetryCap,
  markHammerRetryCapExhausted,
  readHammerRetryCapLedger,
  rearmOperatorApprovedCloser,
  recordHammerRetryDispatch,
  refundHammerRetryDispatch,
} from '../src/ama/hammer-retry-cap.mjs';
import { noWorkVerdict } from './fixtures/execution-verdict.mjs';

const REPO = 'synthetic-org/synthetic-repo';
const PR_NUMBER = 4242;
const REVIEWED_HEAD = 'a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0';
const CURRENT_USER = userInfo().username || process.env.USER || process.env.LOGNAME || 'unknown';
const IDENTITY = { repo: REPO, prNumber: PR_NUMBER };
const LAUNCHES = ['lrq_synthetic_boot_1', 'lrq_synthetic_boot_2'];
const BOOT_CLASS = 'launch:adapter_boot_crash';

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

function exhaustedLedger(t, { suppress = true } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'bootcrashrefund-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  LAUNCHES.forEach((launchRequestId, index) => {
    recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD,
      launchRequestId, dispatchKey: `intent-${launchRequestId}`, now: `2026-12-01T00:0${index}:00Z` });
    // The closer recorded each dead launch as a delivery attempt when it saw
    // it fail, before any verdict was exported.
    recordCloserNoDeliveryAttempt(rootDir, IDENTITY, { headSha: REVIEWED_HEAD, failureClass: BOOT_CLASS,
      launchRequestId, now: `2026-12-01T00:0${index}:30Z` });
  });
  if (suppress) markHammerRetryCapExhausted(rootDir, IDENTITY, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD,
    attemptCount: 2, alertEmitted: true, now: '2026-12-01T00:05:00Z' });
  return rootDir;
}

const capOf = rootDir => evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, IDENTITY),
  { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD });

// A verdict source that answers per launch and counts its reads.
function verdictSource(byLaunch) {
  const reads = [];
  return { reads, impl: async ({ launchRequestId }) => {
    reads.push(launchRequestId);
    return { ok: true, verdicts: byLaunch[launchRequestId] || [] };
  } };
}

const lateArgs = (rootDir, impl, overrides = {}) => ({ rootDir, hqRoot: join(rootDir, 'hq-root'), ...IDENTITY,
  ledger: readHammerRetryCapLedger(rootDir, IDENTITY), readExecutionVerdictsImpl: impl,
  jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, series: true,
  now: '2026-12-01T00:30:00Z', ...overrides });

test('a no-work verdict that arrives after the cap read exhausted refunds both charges and re-opens the cap', async t => {
  const rootDir = exhaustedLedger(t);
  assert.equal(capOf(rootDir).capExhausted, true);
  const source = verdictSource(Object.fromEntries(LAUNCHES.map(id =>
    [id, [noWorkVerdict(id, { reason: 'boot_killed_before_work' })]])));
  const late = await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl));
  assert.deepEqual(late.refunded, LAUNCHES);
  const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
  assert.equal(ledger.attemptCount, 0);
  assert.equal(ledger.lifetimeAttemptCount, 0);
  assert.equal(ledger.suppressed, false);
  assert.equal(Object.keys(ledger.noWorkRefunds).length, 2);
  for (const charge of Object.values(ledger.dispatchCharges)) {
    assert.deepEqual(charge.refundedBudgets, { head: true, pr: true, lifetime: true });
  }
  assert.equal(capOf(rootDir).capExhausted, false);
});

test('a second observation refunds nothing and does not read the verdict again', async t => {
  const rootDir = exhaustedLedger(t);
  const source = verdictSource(Object.fromEntries(LAUNCHES.map(id => [id, [noWorkVerdict(id)]])));
  await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl));
  const once = readHammerRetryCapLedger(rootDir, IDENTITY);
  source.reads.length = 0;
  const again = await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl));
  assert.deepEqual(again.refunded, []);
  assert.deepEqual(source.reads, []);
  assert.deepEqual(readHammerRetryCapLedger(rootDir, IDENTITY), once);
  // A per-launch path seeing the same verdict later refuses it too.
  assert.equal(refundHammerRetryDispatch(rootDir, IDENTITY, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD,
    launchRequestId: LAUNCHES[0], dispatchKey: `intent-${LAUNCHES[0]}`,
    executionVerdict: noWorkVerdict(LAUNCHES[0]) }).reason, 'already-refunded');
  assert.deepEqual(readHammerRetryCapLedger(rootDir, IDENTITY), once);
});

test('a proven work_started is durable and unresolved verdicts can be retried after five minutes', async t => {
  const rootDir = exhaustedLedger(t);
  const first = verdictSource({ [LAUNCHES[0]]: [noWorkVerdict(LAUNCHES[0],
    { verdict: 'work_started', reason: 'productive_progress' })] });
  assert.deepEqual((await refundLateNoWorkVerdicts(lateArgs(rootDir, first.impl))).refunded, []);
  const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
  assert.equal(ledger.attemptCount, 2);
  assert.equal(ledger.dispatchCharges[`intent-${LAUNCHES[0]}`].workStartedVerdictId, `synthetic-${LAUNCHES[0]}`);
  assert.equal(capOf(rootDir).capExhausted, true);

  const later = verdictSource({ [LAUNCHES[1]]: [noWorkVerdict(LAUNCHES[1])] });
  await refundLateNoWorkVerdicts(lateArgs(rootDir, later.impl, { now: '2026-12-01T00:34:59Z' }));
  assert.deepEqual(later.reads, []);
  const result = await refundLateNoWorkVerdicts(lateArgs(rootDir, later.impl, { now: '2026-12-01T00:35:00Z' }));
  assert.deepEqual(result.refunded, [LAUNCHES[1]]);
  assert.deepEqual(later.reads, [LAUNCHES[1]]);
});

test('wrong-attempt verdicts and failed reads leave late charges unrefunded and paced', async t => {
  for (const [label, read] of [
    ['wrong attempt', id => ({ ok: true, verdicts: [noWorkVerdict(id, { attempt: 2 })] })],
    ['unsuccessful read', id => ({ ok: false, verdicts: [noWorkVerdict(id)] })],
    ['read error', () => { throw new Error('session ledger unavailable'); }],
  ]) {
    await t.test(label, async t => {
      const rootDir = exhaustedLedger(t);
      const reads = [];
      const impl = async ({ launchRequestId }) => {
        reads.push(launchRequestId);
        return read(launchRequestId);
      };
      assert.deepEqual((await refundLateNoWorkVerdicts(lateArgs(rootDir, impl))).refunded, []);
      const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
      assert.equal(ledger.noWorkRefunds, undefined);
      assert.equal(capOf(rootDir).capExhausted, true);
      for (const charge of Object.values(ledger.dispatchCharges)) {
        assert.equal(charge.lateVerdictProbedAt, '2026-12-01T00:30:00Z');
      }
      await refundLateNoWorkVerdicts(lateArgs(rootDir, impl, { now: '2026-12-01T00:34:59Z' }));
      assert.deepEqual(reads, LAUNCHES);
      await refundLateNoWorkVerdicts(lateArgs(rootDir, impl, { now: '2026-12-01T00:35:00Z' }));
      assert.deepEqual(reads, [...LAUNCHES, ...LAUNCHES]);
    });
  }
});

test('a lifetime stop on the current series reopens after refunding a prior series', async t => {
  for (const legacyStamp of [false, true]) {
    const rootDir = exhaustedLedger(t);
    const newHead = 'f'.repeat(40);
    recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: newHead, headSha: newHead,
      launchRequestId: 'lrq_synthetic_new', dispatchKey: 'intent-new', now: '2026-12-01T00:10:00Z' });
    const cap = () => evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, IDENTITY),
      { jobKey: newHead, headSha: newHead, lifetimeDispatchCeiling: 3 });
    const args = hammerDispatchArgs(rootDir, { cfg: { hammerLifetimeDispatchCeiling: 3 },
      reviewState: { headSha: newHead }, prMetadata: { headSha: newHead },
      dispatchContext: { reviewedSha: newHead, dispatchedAt: '2026-12-01T00:20:00Z' } });
    if (legacyStamp) {
      markHammerRetryCapExhausted(rootDir, IDENTITY, { jobKey: newHead, headSha: newHead,
        attemptCount: 3, lifetime: true, alertEmitted: true, now: '2026-12-01T00:21:00Z' });
    } else {
      const result = await maybeDispatchAmaCloser({ ...args, ...hammerDispatchDeps(),
        readExecutionVerdictsImpl: verdictSource({}).impl });
      assert.equal(result.reason, 'hammer-lifetime-ceiling-reached');
      assert.equal(cap().priorAttemptCount, 1);
    }
    assert.equal(cap().lifetimeAlreadySuppressed, true);
    const source = verdictSource({ [LAUNCHES[0]]: [noWorkVerdict(LAUNCHES[0])],
      [LAUNCHES[1]]: [noWorkVerdict('lrq_someone_else')] });
    const late = await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl,
      { jobKey: newHead, headSha: newHead, lifetime: true, series: false }));
    assert.deepEqual(late.refunded, [LAUNCHES[0]]);
    const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
    assert.equal(ledger.attemptCount, 1);
    assert.equal(ledger.lifetimeAttemptCount, 2);
    assert.equal(ledger.suppressed, false);
    assert.equal(cap().capExhausted, false);
  }
});

test('an earlier-series refund retains a genuinely exhausted current series', async t => {
  const rootDir = exhaustedLedger(t);
  const newHead = 'f'.repeat(40);
  for (const launchRequestId of ['current-1', 'current-2']) {
    recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: newHead, headSha: newHead, launchRequestId,
      now: '2026-12-01T00:10:00Z' });
  }
  markHammerRetryCapExhausted(rootDir, IDENTITY, { jobKey: newHead, headSha: newHead,
    lifetime: true, attemptCount: 4, seriesAttemptCount: 2 });
  const source = verdictSource({ [LAUNCHES[0]]: [noWorkVerdict(LAUNCHES[0])] });
  await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl,
    { jobKey: newHead, headSha: newHead, lifetime: true, series: false }));
  const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
  assert.equal(ledger.attemptCount, 2);
  assert.equal(ledger.lifetimeAttemptCount, 3);
  const cap = evaluateHammerRetryCap(ledger, { jobKey: newHead, headSha: newHead, lifetimeDispatchCeiling: 4 });
  assert.equal(cap.lifetimeCapExhausted, false);
  assert.equal(cap.capExhausted, true);
});

test('the series and target scopes skip old charges, and the lifetime scope rotates bounded batches', async t => {
  const rootDir = exhaustedLedger(t);
  const historical = ['older-1', 'older-2', 'older-3', 'older-4', 'older-5'];
  for (const launchRequestId of historical) {
    recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: launchRequestId, headSha: launchRequestId,
      launchRequestId, dispatchKey: `intent-${launchRequestId}`, now: '2026-12-01T00:10:00Z' });
  }
  const current = 'current';
  recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD,
    launchRequestId: current, dispatchKey: `intent-${current}`, now: '2026-12-01T00:20:00Z' });
  const source = verdictSource({});
  await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl, { series: false, target: true }));
  assert.deepEqual(source.reads.splice(0), [current], 'previous target epochs do not spend the active target budget');
  await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl));
  assert.deepEqual(source.reads.splice(0), LAUNCHES, 'series scope excludes other job keys');
  await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl, { lifetime: true, series: false }));
  assert.deepEqual(source.reads.splice(0), historical.slice(0, 4));
  await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl, { lifetime: true, series: false }));
  assert.deepEqual(source.reads, historical.slice(4));
});

test('aborting the last in-flight verdict read rejects the sweep', async t => {
  const rootDir = exhaustedLedger(t);
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const impl = async ({ launchRequestId }) => {
    if (launchRequestId === LAUNCHES[1]) controller.abort(reason);
    return { ok: true, verdicts: [] };
  };
  await assert.rejects(refundLateNoWorkVerdicts(lateArgs(rootDir, impl, { signal: controller.signal })), reason);
});

test('a pending approval with its reset already applied can still refund repeat no-delivery attempts', async t => {
  const rootDir = exhaustedLedger(t);
  const excluded = 'lrq_synthetic-deferred';
  recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD,
    launchRequestId: excluded, now: '2026-12-01T00:03:00Z' });
  const grantedAt = '2026-12-01T00:20:00Z';
  const args = hammerDispatchArgs(rootDir, { prMetadata: { labels: ['operator-approved'] },
    dispatchContext: { dispatchedAt: '2026-12-01T00:30:00Z' } });
  assert.equal(rearmOperatorApprovedCloser(rootDir, IDENTITY, {
    jobKey: REVIEWED_HEAD, headSha: REVIEWED_HEAD, prMetadata: args.prMetadata, now: grantedAt,
    stop: { headSha: REVIEWED_HEAD, stopKey: 'fixture-stop',
      awaitedInputs: [{ kind: 'operator-label', label: 'operator-approved' }] },
  }).granted, true);
  assert.equal(applyCloserOperatorRedrive(rootDir, IDENTITY, { headSha: REVIEWED_HEAD,
    redriveKey: `approval:${grantedAt}`, now: grantedAt }).reset, true);
  assert.ok(recordHammerPhase('canonical-validation-deferred', { env: {
    HAM_HQ_ROOT: args.dispatchContext.hqRoot,
    HQ_LAUNCH_REQUEST_ID: excluded, HQ_WORKER_RUN_ID: 'wrun_synthetic-deferred',
  } }));
  for (const launchRequestId of [excluded, ...LAUNCHES]) {
    recordCloserNoDeliveryAttempt(rootDir, IDENTITY, { headSha: REVIEWED_HEAD, failureClass: BOOT_CLASS,
      launchRequestId, now: '2026-12-01T00:25:00Z' });
  }
  assert.equal(capOf(rootDir).operatorApprovalApplied, true);
  const source = verdictSource({ [LAUNCHES[0]]: [noWorkVerdict(LAUNCHES[0])] });
  const result = await maybeDispatchAmaCloser({ ...args, ...hammerDispatchDeps(), readExecutionVerdictsImpl: source.impl });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.deepEqual(source.reads, LAUNCHES);
  assert.equal(readHammerRetryCapLedger(rootDir, IDENTITY).noWorkRefunds[`intent-${LAUNCHES[0]}`].launchRequestId, LAUNCHES[0]);
});

for (const [label, verdictFor, expectDispatch] of [
  ['a valid no-work verdict', id => [noWorkVerdict(id, { reason: 'boot_killed_before_work' })], true],
  ['a work_started verdict', id => [noWorkVerdict(id, { verdict: 'work_started', reason: 'productive_progress' })], false],
  ['an unknown verdict', id => [noWorkVerdict(id, { verdict: 'unknown' })], false],
]) {
  test(`the next closer pass on an exhausted PR with ${label} ${expectDispatch ? 'launches a closer' : 'stays suppressed'}`, async t => {
    const rootDir = exhaustedLedger(t);
    const source = verdictSource(Object.fromEntries(LAUNCHES.map(id => [id, verdictFor(id)])));
    const deps = hammerDispatchDeps();
    const result = await maybeDispatchAmaCloser({ ...hammerDispatchArgs(rootDir), ...deps,
      readExecutionVerdictsImpl: source.impl });
    const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
    if (expectDispatch) {
      assert.equal(result.dispatched, true, JSON.stringify(result));
      assert.equal(deps.execCalls.length, 1);
      assert.equal(Object.keys(ledger.noWorkRefunds).length, 2);
      // Two charges returned, one new charge taken.
      assert.equal(ledger.attemptCount, 1);
      // The refunded launches no longer count as delivery attempts, or the
      // repeat-no-delivery gate would still refuse the head.
      assert.deepEqual(readCloserNoDeliveryLedger(rootDir, IDENTITY).heads[REVIEWED_HEAD].classes[BOOT_CLASS].attempts, []);
    } else {
      assert.equal(result.dispatched, false, JSON.stringify(result));
      assert.equal(result.reason, 'hammer-retry-cap-exhausted');
      assert.equal(deps.execCalls.length, 0);
      assert.equal(ledger.noWorkRefunds, undefined);
      assert.equal(ledger.attemptCount, 2);
    }
  });
}
