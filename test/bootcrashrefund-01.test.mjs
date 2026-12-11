import './helpers/rate-limit-state-isolation.mjs';
// BOOTCRASHREFUND-01: a no-work execution verdict refunds the per-PR closer
// charge whenever it arrives, including after the cap read exhausted and for a
// launch the dispatch record no longer names. Synthetic fixtures only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { maybeDispatchAmaCloser } from '../src/ama/dispatch-closer.mjs';
import { refundLateNoWorkVerdicts } from '../src/ama/dead-hammer-rearm.mjs';
import { readCloserNoDeliveryLedger, recordCloserNoDeliveryAttempt } from '../src/ama/closer-no-delivery.mjs';
import {
  evaluateHammerRetryCap,
  markHammerRetryCapExhausted,
  readHammerRetryCapLedger,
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

const lateArgs = (rootDir, impl) => ({ rootDir, hqRoot: join(rootDir, 'hq-root'), ...IDENTITY,
  ledger: readHammerRetryCapLedger(rootDir, IDENTITY), readExecutionVerdictsImpl: impl,
  now: '2026-12-01T00:30:00Z' });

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

test('a work_started or unknown verdict, or an unreadable source, leaves the charge in place', async t => {
  for (const verdicts of [
    [noWorkVerdict('x', { verdict: 'work_started', reason: 'productive_progress' })],
    [noWorkVerdict('x', { verdict: 'unknown' })],
    [noWorkVerdict('x', { attempt: 2 })],
    [],
  ]) {
    const rootDir = exhaustedLedger(t);
    const before = readHammerRetryCapLedger(rootDir, IDENTITY);
    const impl = async ({ launchRequestId }) => ({ ok: true,
      verdicts: verdicts.map(value => ({ ...value, launchRequestId })) });
    assert.deepEqual((await refundLateNoWorkVerdicts(lateArgs(rootDir, impl))).refunded, []);
    assert.deepEqual((await refundLateNoWorkVerdicts(lateArgs(rootDir, async () => ({ ok: false })))).refunded, []);
    assert.deepEqual((await refundLateNoWorkVerdicts(lateArgs(rootDir, async () => { throw new Error('synthetic'); }))).refunded, []);
    assert.deepEqual(readHammerRetryCapLedger(rootDir, IDENTITY), before);
    assert.equal(capOf(rootDir).capExhausted, true);
  }
});

test('a verdict for another launch, and a charge from another series, never credit this series', async t => {
  const rootDir = exhaustedLedger(t);
  // A newer series has its own charge; the old series' late verdict must not
  // lower its counters.
  recordHammerRetryDispatch(rootDir, IDENTITY, { jobKey: 'f'.repeat(40), headSha: 'f'.repeat(40),
    launchRequestId: 'lrq_synthetic_new', dispatchKey: 'intent-new', now: '2026-12-01T01:00:00Z' });
  const source = verdictSource({ [LAUNCHES[0]]: [noWorkVerdict(LAUNCHES[0])],
    [LAUNCHES[1]]: [noWorkVerdict('lrq_someone_else')] });
  const late = await refundLateNoWorkVerdicts(lateArgs(rootDir, source.impl));
  assert.deepEqual(late.refunded, [LAUNCHES[0]]);
  const ledger = readHammerRetryCapLedger(rootDir, IDENTITY);
  assert.equal(ledger.attemptCount, 1, 'the new series keeps its own charge');
  assert.equal(ledger.lifetimeAttemptCount, 2, 'only the old charge was returned to the lifetime count');
  assert.equal(ledger.dispatchCharges['intent-new'].refundedBudgets.lifetime, undefined);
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
