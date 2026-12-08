// CLOSURERECOVERYEXEC-01: an R04 `closure-recovery` next action has an
// executor. Synthetic fixtures only: made-up repo, PR, heads and launch ids.
import test from 'node:test';
import './helpers/rate-limit-state-isolation.mjs';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import './helpers/load-aware-timeout-fixture.mjs';
import { maybeDispatchCapRehead } from '../src/ama/cap-rehead.mjs';
import { recordHammerRetryDispatch, markHammerRetryCapExhausted } from '../src/ama/hammer-retry-cap.mjs';
import { requestEligibleHammerWake } from '../src/hammer-wake.mjs';
import { proveCloserAuthoredStaleHead } from '../src/closer-authored-stale.mjs';
import { acquireAmaCloserLease, readAmaCloserLease, updateAmaCloserLease, deleteAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { maybeDispatchAmaCloser, readAmaCloserDispatchRecord } from '../src/ama/dispatch-closer.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { maybeDispatchAmaClosureFor, resolveMergeAgentCoexistenceForWatcher } from '../src/ama-closure-orchestration.mjs';
import { createAmaHammerBackgroundQueue } from '../src/ama-hammer-background-dispatch.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { CLOSURE_RECOVERY_ESCALATED_REASON, CLOSURE_RECOVERY_WAIT_CLASS, CLOSURE_RECOVERY_REPAGE_MS,
  enforceClosureRecoveryDeadline, refreshClosureRecoveryCustody } from '../src/ama/closure-recovery.mjs';
import { hasClosureRecoveryIntent, hasHammerDispatchIntent, reviseClosureNextAction } from '../src/ama/closure-next-action.mjs';
import { createNoProgressLaneGate } from '../src/posted-review-row.mjs';
import { recoverOverdueOwnership } from '../src/ownerproof-review-recovery.mjs';
import { recoverOrphan } from '../src/ama/orphan-watchdog.mjs';
import { dispatchReadTransport } from '../src/dispatch-read-client.mjs';
import { handlerDecisionFingerprint, noProgressLaneFilePath } from '../src/watcher-no-progress-lane.mjs';
import { observeCloserBacklog } from '../src/ama/closure-lag.mjs';
import { collectReviewPipelineHealth, readExpiredNextActions } from '../src/review-pipeline-health.mjs';
import { expiredNextActionDeadline } from '../src/next-action-deadline.mjs';

const REPO = 'example-org/subject-41';
const PR = 41;
const REVIEWED = 'a'.repeat(40);
const HEAD = 'c'.repeat(40);
const LRQ = 'lrq-synthetic-closer-41';
const POSTED_MS = Date.parse('2026-03-01T00:00:00.000Z');
const BODY = '## Summary\nLooks fine.\n\n## Verdict\nComment only\n\n## Blocking Issues\n\n- None.\n\n'
  + '## Non-blocking Issues\n\n- None.';
const quiet = { log() {}, info() {}, warn() {}, error() {} };

// A closer-authored stale head: the hammer pushed HEAD on top of the reviewed
// head, the settled review is clean, and the review refresh is suppressed for
// the closer-commit trailer.
function closerHeadArgs(t, overrides = {}) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'closure-recovery-exec-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = {
    rootDir,
    reviewStateRow: { repo: REPO, pr_number: PR, pr_state: 'open', review_status: 'posted',
      last_verdict: 'Comment only', risk_class: 'low', remediation_pending: 0, reviewer: 'claude',
      reviewer_login: 'claude-reviewer-lacey', reviewer_head_sha: REVIEWED, review_body: BODY,
      posted_at: new Date(POSTED_MS).toISOString() },
    dispatchJob: {},
    candidate: { headSha: HEAD, riskClass: 'low', prAuthor: 'codex-worker-bot', prState: 'open',
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [] }, isDraft: false },
    labelNames: [],
    operatorApprovalEvent: null,
    adversarialMergeRequestedEvent: null,
    repoPath: REPO,
    prNumber: PR,
    currentRevisionRef: HEAD,
    logger: quiet,
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true, branchProtection: { required: false } }) }),
    resolveReviewCycleExhaustionImpl: () => ({ riskClass: 'low', reviewCycleExhausted: false }),
    fetchLatestHeadReviewBodiesImpl: async (_repo, _pr, head) => (head === REVIEWED ? [BODY] : []),
    proveCloserAuthoredStaleHeadImpl: options => proveCloserAuthoredStaleHead({ ...options,
      comments: [{ author: 'the-hammer-lacey[bot]', body: `HAM-Base-Head: ${REVIEWED}\nHAM-Validated-Head: ${HEAD}` }] }),
    resolveHeadCloserCommitSuppressionImpl: async () => ({ suppressed: true, reason: 'closer-commit-trailer' }),
    fetchHeadCloserVerifiedCommitImpl: async () => ({ sha: HEAD, parentSha: REVIEWED, message: 'Closed-By: hammer' }),
    resolveHamTerminalRemediationEvidenceImpl: async () => null,
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'not-eligible', reasons: [] }),
    fetchMergedProtectiveDependentsImpl: async () => [],
    fetchProtectivePredecessorStateImpl: async () => null,
    requestEligibleHammerWakeImpl: () => ({ outcome: 'skipped' }),
    fetchCurrentPrStateImpl: async () => ({ state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: 'MERGEABLE' }),
    mergeabilitySampleDelayMs: 0,
    ...overrides,
  };
  // The previous closer's launch: its lease is terminal and still names the
  // launch, so ownership needs that launch's ledger status.
  const identity = { rootDir, repo: REPO, prNumber: PR, headSha: HEAD };
  acquireAmaCloserLease({ ...identity, watcherPid: process.pid, now: new Date(POSTED_MS).toISOString() });
  updateAmaCloserLease({ ...identity, status: 'dispatched', lrqId: LRQ, now: new Date(POSTED_MS).toISOString() });
  updateAmaCloserLease({ ...identity, status: 'terminal', terminalOutcome: 'failed-without-merge',
    now: new Date(POSTED_MS).toISOString() });
  return args;
}

function bindExactHeadReview(args, { exhausted = false } = {}) {
  const body = BODY.replace('## Non-blocking Issues\n\n- None.',
    '## Non-blocking Issues\n\n- **Example**\n  - **Problem:** Missing units.');
  args.reviewStateRow = { ...args.reviewStateRow, reviewer_head_sha: HEAD, review_body: body };
  args.fetchLatestHeadReviewBodiesImpl = async () => [body];
  if (exhausted) {
    args.resolveReviewCycleExhaustionImpl = () => ({ riskClass: 'low', reviewCycleExhausted: true });
    // These cases exercise closer admission for actionable advisory findings.
    const loadConfig = args.loadConfigImpl;
    args.loadConfigImpl = () => {
      const config = loadConfig();
      return { ...config, getMergeAuthorityConfig: () => ({
        ...config.getMergeAuthorityConfig(), strictNonBlockingRemediation: true,
      }) };
    };
  }
}

const MINUTE = 60_000;
const DEADLINE_MS = POSTED_MS + 5 * MINUTE;
const IDENTITY = { repo: REPO, prNumber: PR, headSha: HEAD };

function pageRecorder() {
  const pages = [];
  return { pages, observeClosureWaitImpl: options => observeClosureWait({ ...options,
    pageImpl: async (message, metadata) => { pages.push({ message, metadata }); } }) };
}

test('budget page failure retains R07, runs final-round observation and retries refunded delivery', async t => {
  const warnings = [], waits = [];
  let pageAttempts = 0;
  const args = closerHeadArgs(t, {
    now: () => DEADLINE_MS,
    logger: { ...quiet, warn: message => warnings.push(message) },
    dispatchJob: { remediationStopCode: 'max-rounds-reached' },
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true,
      branchProtection: { required: false }, eligibility: { riskClasses: ['low'] } }) }),
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, skipMergeAgent: true,
      reason: 'hammer-retry-cap-exhausted' }),
    observeClosureWaitImpl: options => {
      waits.push(options.waitClass);
      return observeClosureWait({ ...options, pageImpl: async () => {
        if (options.waitClass !== 'closure-retry-exhausted') return;
        pageAttempts++;
        if (pageAttempts === 1) throw new Error('synthetic pager outage');
      } });
    },
  });
  args.candidate = { ...args.candidate, headSha: REVIEWED };
  args.currentRevisionRef = REVIEWED;
  markHammerRetryCapExhausted(args.rootDir, { repo: REPO, prNumber: PR }, {
    jobKey: REVIEWED, headSha: REVIEWED, attemptCount: 3,
  });
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.nextAction.reason, 'retry-exhausted', JSON.stringify(result));
  assert.match(warnings.join('\n'), /closure-budget escalation observation failed: synthetic pager outage/);
  assert.ok(waits.includes('final-round'), 'pager failure cannot skip later final-round bookkeeping');
  const retried = await maybeDispatchAmaClosureFor(args);
  assert.equal(retried.operatorReason, 'closure-retry-exhausted');
  assert.equal(pageAttempts, 2, 'failed delivery refunded the durable page reservation');
  await maybeDispatchAmaClosureFor(args);
  assert.equal(pageAttempts, 2, 'successful delivery remains deduplicated');
});

// The snapshot's ledger read is down for the whole test: the route selects R04.
function ledgerOutage(t) {
  t.mock.method(dispatchReadTransport, 'lookup', async () => { throw new Error('synthetic ledger outage'); });
}

// Mirrors the real closer's admission: it reconciles the recorded launch with
// its own custody reader, then refuses through its shared-intent gate unless
// the reconciled decision is a hammer dispatch.
function custodyCloser({ readable }) {
  const decisions = [];
  const impl = async payload => {
    decisions.push(payload.sharedNextAction.decision);
    let shared = payload.sharedNextAction;
    if (readable()) {
      shared = reviseClosureNextAction(shared, { launches: { closer: { headSha: HEAD, launchRequestId: LRQ,
        probe: { ok: true, row: { launch_request_id: LRQ, status: 'failed' }, retryChain: [] },
        outcome: 'no-merge', retryable: true } } });
    }
    if (!hasHammerDispatchIntent(shared, IDENTITY)) {
      return { dispatched: false, skipMergeAgent: true, recoveryWait: true, reason: shared.decision.reason,
        nextActionShared: shared };
    }
    return { dispatched: true, launchRequestId: `${LRQ}-r2`, workerClass: 'hammer', nextActionShared: shared };
  };
  return { decisions, impl };
}

for (const mode of ['inline', 'background']) {
  test(`CLOSURERECOVERYEXEC-01: resolvable launch evidence dispatches the closer before the deadline (${mode})`, async t => {
    ledgerOutage(t);
    const { pages, observeClosureWaitImpl } = pageRecorder();
    const closer = custodyCloser({ readable: () => true });
    const queue = createAmaHammerBackgroundQueue();
    const args = closerHeadArgs(t, { resolveAmaHammerDispatchModeImpl: () => mode,
      amaHammerBackgroundQueueImpl: () => queue, now: () => POSTED_MS + 2 * MINUTE, observeClosureWaitImpl,
      maybeDispatchAmaCloserImpl: closer.impl });
    bindExactHeadReview(args);
    let result = await maybeDispatchAmaClosureFor(args);
    if (mode === 'background') {
      assert.equal(result.closureRecovery.outcome, 'executing');
      await queue.drain();
      result = await maybeDispatchAmaClosureFor(args);
    }
    assert.equal(result.dispatched, true, JSON.stringify(result.reason));
    assert.equal(result.launchRequestId, `${LRQ}-r2`);
    assert.equal(closer.decisions.length, 1);
    assert.equal(closer.decisions[0].reason, 'ownership-unreadable',
      'the closer receives the R04 decision and reconciles its custody');
    assert.equal(pages.length, 0);
  });
}

test('CLOSURERECOVERYEXEC-01: unreadable ownership escalates exactly once; 10 ticks never loop on closure-decision-mismatch', async t => {
  ledgerOutage(t);
  const { pages, observeClosureWaitImpl } = pageRecorder();
  const queue = createAmaHammerBackgroundQueue();
  const closer = custodyCloser({ readable: () => false });
  const settled = [];
  let tickNow = POSTED_MS;
  const args = closerHeadArgs(t, { resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => queue, now: () => tickNow, observeClosureWaitImpl,
    logger: { ...quiet, log: message => { if (/background dispatch settled/.test(message)) settled.push(message); } },
    maybeDispatchAmaCloserImpl: closer.impl });
  const results = [];
  for (let tick = 1; tick <= 10; tick++) {
    tickNow = POSTED_MS + tick * MINUTE;
    const applied = await resolveMergeAgentCoexistenceForWatcher({ ...args,
      maybeDispatchAmaClosureForImpl: input => maybeDispatchAmaClosureFor({ ...args, ...input }),
      recoverOrphanImpl: () => assert.fail('the executor owns this recovery and its one escalation'),
      recoverAmaAutomationImpl: () => assert.fail('the executor owns this recovery'),
      orphanOptions: { now: new Date(tickNow).toISOString() } });
    await queue.drain();
    results.push({ tickMs: tickNow, applied });
  }
  const outcomes = results.map(({ applied }) => applied.amaClosureResult.closureRecovery?.outcome);
  assert.deepEqual(outcomes, ['executing', 'pending', 'executing', 'pending', 'executing',
    'escalated', 'executing', 'escalated', 'executing', 'escalated']);
  for (const { tickMs, applied } of results) {
    const result = applied.amaClosureResult;
    assert.equal(applied.outcome, 'ama-pending');
    assert.notEqual(result.reason, 'closure-decision-mismatch');
    assert.equal(result.mismatchReason, undefined);
    assert.equal(result.nextAction.actor, 'closure-recovery');
    assert.equal(result.nextAction.reason, 'ownership-unreadable');
    assert.equal(result.closureRecovery.ageMs, tickMs - DEADLINE_MS);
    if (result.closureRecovery.outcome === 'executing') continue;
    assert.equal(result.closerReason, 'ownership-unreadable');
    assert.equal(result.closureRecovery.launchRequestId, LRQ);
    assert.ok(result.closureRecovery.unresolved.includes('launch:retry-chain-unreadable'));
    if (tickMs < DEADLINE_MS) assert.equal(result.reason, 'ownership-unreadable');
    else {
      assert.equal(result.reason, CLOSURE_RECOVERY_ESCALATED_REASON);
      assert.equal(result.needsOperator, true);
      assert.equal(result.boundedWait.exhausted, true);
    }
  }
  // Both sides consumed the same shared decision: every background run reached
  // the closer with the route's R04 decision, and none settled as a mismatch.
  assert.equal(settled.length, 5);
  for (const line of settled) assert.match(line, /dispatched=false reason=ownership-unreadable /);
  assert.equal(new Set(closer.decisions.map(decision => decision.decisionKey)).size, 1);
  assert.ok(closer.decisions.every(decision => hasClosureRecoveryIntent({ snapshot: { subjectKey: `${REPO}#${PR}`,
    head: HEAD }, decision }, IDENTITY)));
  assert.equal(pages.length, 1, 'exactly one escalation across every expired tick');
  assert.match(pages[0].message, /closure-recovery-ownership-unresolved: action=hammer actor=closure-recovery reason=ownership-unreadable/);
  assert.match(pages[0].message, /closer=ownership-unreadable unresolved=lease:terminal:lrq-synthetic-closer-41,launch:retry-chain-unreadable/);
  assert.equal(pages[0].metadata.severity, 'SEV1');
  assert.equal(pages[0].metadata.dedupKey, `hamclose:${REPO}:${PR}:${HEAD}:${CLOSURE_RECOVERY_WAIT_CLASS}:${DEADLINE_MS + MINUTE}`);
});

test('CLOSURERECOVERYEXEC-01: a refused escalation page is retried, then delivered once', async t => {
  ledgerOutage(t);
  const delivered = [];
  let refuse = true;
  const warnings = [];
  const args = closerHeadArgs(t, { resolveAmaHammerDispatchModeImpl: () => 'inline',
    now: () => DEADLINE_MS + MINUTE, logger: { ...quiet, warn: message => warnings.push(message) },
    observeClosureWaitImpl: options => observeClosureWait({ ...options, pageImpl: async message => {
      if (refuse) throw new Error('synthetic delivery refusal');
      delivered.push(message);
    } }),
    maybeDispatchAmaCloserImpl: custodyCloser({ readable: () => false }).impl });
  const first = await maybeDispatchAmaClosureFor(args);
  assert.equal(first.reason, CLOSURE_RECOVERY_ESCALATED_REASON);
  assert.equal(first.closureRecovery.paged, false);
  assert.match(first.closureRecovery.pageError, /synthetic delivery refusal/);
  assert.ok(warnings.some(message => /closure-recovery escalation delivery failed/.test(message)));
  refuse = false;
  assert.equal((await maybeDispatchAmaClosureFor(args)).closureRecovery.paged, true);
  assert.equal((await maybeDispatchAmaClosureFor(args)).closureRecovery.paged, false);
  assert.equal(delivered.length, 1);
});

test('CLOSURERECOVERYEXEC-01: other closer refusals keep their own reason and owner', async t => {
  ledgerOutage(t);
  const args = closerHeadArgs(t, { resolveAmaHammerDispatchModeImpl: () => 'inline',
    now: () => DEADLINE_MS + MINUTE, observeClosureWaitImpl: () => assert.fail('not a custody refusal'),
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, skipMergeAgent: true,
      reason: 'active-remediation-job' }) });
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.reason, 'active-remediation-job');
  assert.equal(result.closureRecovery, undefined);
});

// The merge-agent rescue bridge calls maybeDispatchAmaClosureFor with this
// exact shape and reads `dispatched`, `reason` and the launch id.
const RESCUE = { orphanRecovery: { closerHead: true, primaryRepair: false },
  runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'rescue-dispatch-only' }) };

test('CLOSURERECOVERYEXEC-01: rescue dispatch-closer apply records the dispatch id', async t => {
  ledgerOutage(t);
  const args = closerHeadArgs(t, { ...RESCUE, now: () => DEADLINE_MS + 30 * MINUTE,
    resolveAmaHammerDispatchModeImpl: () => 'background',
    maybeDispatchAmaCloserImpl: custodyCloser({ readable: () => true }).impl });
  bindExactHeadReview(args);
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.dispatched, true);
  assert.equal(result.launchRequestId, `${LRQ}-r2`);
});

test('CLOSURERECOVERYEXEC-01: rescue dispatch-closer apply names why it did not dispatch', async t => {
  ledgerOutage(t);
  const { pages, observeClosureWaitImpl } = pageRecorder();
  for (const [offsetMs, reason] of [[-MINUTE, 'ownership-unreadable'],
    [6 * 60 * MINUTE, CLOSURE_RECOVERY_ESCALATED_REASON]]) {
    const args = closerHeadArgs(t, { ...RESCUE, now: () => DEADLINE_MS + offsetMs, observeClosureWaitImpl,
      maybeDispatchAmaCloserImpl: custodyCloser({ readable: () => false }).impl });
    const result = await maybeDispatchAmaClosureFor(args);
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, reason);
    assert.equal(result.namedReason, reason);
    assert.equal(result.closerReason, 'ownership-unreadable');
    assert.equal(result.closureRecovery.launchRequestId, LRQ);
    assert.match(result.closureRecovery.detail,
      /reason=ownership-unreadable .* closer=ownership-unreadable unresolved=lease:terminal:lrq-synthetic-closer-41,launch:retry-chain-unreadable/);
  }
  assert.equal(pages.length, 1);
});

test('CLOSURERECOVERYEXEC-01: an expired deadline shows in the watcher log and pipeline health with its age', async t => {
  ledgerOutage(t);
  const args = closerHeadArgs(t, { resolveAmaHammerDispatchModeImpl: () => 'inline',
    now: () => DEADLINE_MS + 2 * MINUTE, ...pageRecorder(),
    maybeDispatchAmaCloserImpl: custodyCloser({ readable: () => false }).impl });
  const amaClosureResult = await maybeDispatchAmaClosureFor(args);
  assert.equal(amaClosureResult.nextAction.reason, 'ownership-unreadable');
  const warnings = [];
  const observedAt = new Date(DEADLINE_MS + 3 * MINUTE).toISOString();
  const gate = createNoProgressLaneGate({ rootDir: args.rootDir, hqRoot: args.rootDir, now: () => observedAt,
    logger: { ...quiet, warn: message => warnings.push(message) },
    readReviewRow: () => ({ review_status: 'posted', reviewer_head_sha: REVIEWED, posted_at: new Date(POSTED_MS).toISOString() }),
    deliverAlertFn: async () => {} });
  await gate.record({ repoPath: REPO, prNumber: PR, headSha: HEAD },
    { value: { outcome: 'ama-pending', amaClosureResult } });
  const line = warnings.find(message => message.includes('next-action deadline expired'));
  assert.ok(line, warnings.join('\n'));
  assert.match(line, new RegExp(`${REPO}#${PR}: action=hammer actor=closure-recovery reason=ownership-unreadable`));
  assert.match(line, /deadline=2026-03-01T00:05:00.000Z class=recovery age_ms=180000 route=closure-recovery-ownership-unresolved/);

  const health = collectReviewPipelineHealth({ rootDir: args.rootDir, now: () => new Date(DEADLINE_MS + 10 * MINUTE) });
  assert.equal(health.expiredNextActions.expiredCount, 1);
  assert.equal(health.expiredNextActions.closureRecoveryExpired, 1);
  assert.equal(health.expiredNextActions.oldestAgeMs, 10 * MINUTE);
  const [item] = health.expiredNextActions.expired;
  assert.deepEqual({ ...item, lane: undefined, observedAt: undefined }, {
    repo: REPO, prNumber: PR, action: 'hammer', actor: 'closure-recovery', reason: 'ownership-unreadable',
    row: 'R04-ownership', head: HEAD, deadlineAt: '2026-03-01T00:05:00.000Z', deadlineClass: 'recovery',
    ageMs: 10 * MINUTE, closureRecovery: true, lane: undefined, observedAt: undefined,
  });
  assert.equal(item.observedAt, observedAt);
  // Before its deadline the same decision is not expired.
  const early = collectReviewPipelineHealth({ rootDir: args.rootDir, now: () => new Date(DEADLINE_MS - 1) });
  assert.equal(early.expiredNextActions.expiredCount, 0);
  assert.equal(early.expiredNextActions.total, 1);
});

test('CLOSURERECOVERYEXEC-01: refresh cadence and other heads are not reported as expired', () => {
  const decision = { action: 'wait-for-CI', actor: 'watcher', reason: 'snapshot-refresh', head: HEAD,
    deadline: { at: new Date(POSTED_MS).toISOString(), class: 'refresh' } };
  assert.equal(expiredNextActionDeadline(decision, { nowMs: POSTED_MS + 60 * MINUTE }), null);
  const admission = { ...decision, action: 'hammer', actor: 'hammer', deadline: { ...decision.deadline, class: 'admission' } };
  assert.equal(expiredNextActionDeadline(admission, { nowMs: POSTED_MS + MINUTE }).ageMs, MINUTE);
  assert.equal(expiredNextActionDeadline(admission, { nowMs: POSTED_MS + MINUTE }).closureRecovery, false);
  assert.equal(expiredNextActionDeadline(admission, { headSha: 'd'.repeat(40), nowMs: POSTED_MS + MINUTE }), null);
});


function expiredLaneFixture(t, number = PR) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'closure-final-review-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const dir = path.join(rootDir, 'data', 'watcher-no-progress-lane');
  mkdirSync(dir, { recursive: true });
  const nextAction = { action: 'hammer', actor: 'closure-recovery', row: 'R04-ownership',
    reason: 'ownership-unreadable', head: HEAD, queue: { intent: 'reconcile' },
    deadline: { at: new Date(DEADLINE_MS).toISOString(), class: 'recovery' } };
  writeFileSync(path.join(dir, 'active.json'), JSON.stringify({ repo: REPO, prNumber: number,
    headSha: HEAD, nextAction }));
  return { rootDir, dir, nextAction };
}

test('final review: standalone expired-action reads default the clock and options', t => {
  const { rootDir } = expiredLaneFixture(t);
  t.mock.method(Date, 'now', () => DEADLINE_MS + MINUTE);
  for (const options of [undefined, {}]) {
    const health = readExpiredNextActions(rootDir, options);
    assert.equal(health.total, 1);
    assert.equal(health.expiredCount, 1);
    assert.equal(health.oldestAgeMs, MINUTE);
  }
});

test('final review: historical closed ledgers do not inflate the active total', t => {
  const { rootDir, dir, nextAction } = expiredLaneFixture(t);
  for (const number of [42, 43]) writeFileSync(path.join(dir, `${number}.json`),
    JSON.stringify({ repo: REPO, prNumber: number, headSha: HEAD, nextAction }));
  const reviewRows = new Map([[`${REPO}#42`, { pr_state: 'closed' }],
    [`${REPO}#43`, { pr_state: 'merged' }]]);
  const health = readExpiredNextActions(rootDir, { nowMs: DEADLINE_MS + MINUTE, reviewRows });
  assert.equal(health.total, 1);
  assert.equal(health.expiredCount, 1);
  assert.equal(health.expired[0].prNumber, PR);
});

test('final review: missing snapshot observations still enforce the custody deadline', async t => {
  const { rootDir, nextAction } = expiredLaneFixture(t);
  let observed = 0;
  const result = await enforceClosureRecoveryDeadline({ rootDir, ...IDENTITY,
    shared: { snapshot: { subjectKey: `${REPO}#${PR}`, head: HEAD }, decision: nextAction },
    result: { dispatched: false, reason: 'ownership-unreadable' }, now: DEADLINE_MS + MINUTE,
    observeWaitImpl: async () => { observed += 1; return { notify: true }; }, logger: quiet });
  assert.equal(observed, 1);
  assert.equal(result.reason, CLOSURE_RECOVERY_ESCALATED_REASON);
  assert.equal(result.closureRecovery.launchRequestId, null);
  assert.equal(result.closureRecovery.outcome, 'escalated');
});

function recoveryDispatchFixture(t, { status = 'failed', pending = false,
  observedAt = new Date(DEADLINE_MS + MINUTE).toISOString() } = {}) {
  const { rootDir } = expiredLaneFixture(t);
  acquireAmaCloserLease({ rootDir, ...IDENTITY, watcherPid: 424242, dispatchTimeoutMs: MINUTE,
    now: new Date(POSTED_MS - (pending ? 60 * MINUTE : 0)).toISOString() });
  if (!pending) {
    updateAmaCloserLease({ rootDir, ...IDENTITY, status: 'dispatched', lrqId: LRQ,
      now: new Date(POSTED_MS).toISOString() });
    updateAmaCloserLease({ rootDir, ...IDENTITY, status: 'terminal', terminalOutcome: 'failed-without-merge',
      now: new Date(POSTED_MS).toISOString() });
  }
  const snapshot = deriveNextActionSnapshot({ subjectKey: `${REPO}#${PR}`, head: HEAD,
    observedAt,
    anchors: { firstActionableAt: new Date(POSTED_MS).toISOString() }, observations: {
      pr: { state: 'OPEN', headSha: HEAD, mergeable: 'MERGEABLE', labels: [] },
      reviews: { verdict: 'comment-only', headSha: HEAD, blockingFindingState: 'known', blockingFindingCount: 0,
        nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
      checks: { conclusion: 'SUCCESS' }, remediation: { roundsLeft: false },
      policy: { autonomousMergeExecutionEnabled: true, strictMode: true },
      leases: { state: 'unknown', value: null },
      launches: { state: 'unknown', value: null },
    } });
  const shared = { snapshot, decision: nextAction(snapshot) };
  assert.equal(shared.decision.reason, 'ownership-unreadable');
  let launches = 0;
  const events = [];
  const args = { sharedNextAction: shared,
    reviewState: { verdict: 'comment-only', headSha: HEAD, riskClass: 'low', remediationPending: false,
      reviewCycleExhausted: true, blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0, prAuthor: 'synthetic-builder' },
    prMetadata: { prNumber: PR, headSha: HEAD, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE',
      labels: [], branchProtection: { requiredContexts: [] },
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
    cfg: { enabled: true, workerClass: 'hammer', mergeMethod: 'squash',
      eligibility: { riskClasses: ['low'], highRiskRequiresTwoKey: false }, branchProtection: { required: false } },
    dispatchContext: { rootDir, repo: REPO, prUrl: `https://github.com/${REPO}/pull/${PR}`,
      reviewedSha: HEAD, riskClass: 'low', reviewedBy: 'synthetic-reviewer', reviewer: 'codex',
      hqPath: '/bin/synthetic-hq', hqRoot: path.join(rootDir, 'hq'), hqOwnerUser: userInfo().username,
      currentUser: userInfo().username, parentSession: 'synthetic-watcher',
      dispatchedAt: new Date(DEADLINE_MS + MINUTE).toISOString(), closerTokenRollupPollDelaysMs: [],
      livePrProbeImpl: async () => ({ state: 'OPEN', headBranchExists: true, headRefName: 'synthetic/branch' }) },
    guardStackedBaseImpl: async () => null,
    deliverAlertImpl: async () => {},

    readLaunchRequestStatusImpl: async ({ launchRequestId }) => ({ ok: true,
      row: { status: launchRequestId === LRQ ? status : 'running', launch_request_id: launchRequestId }, retryChain: [] }),
    readTemplateImpl: () => 'Synthetic closer <<PR_URL>> <<REVIEWED_SHA>> <<TARGET_REMEDIATION_SHA>> <<AMA_TRAILERS>>',
    writeFileImpl: () => {},
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readPullRequestStateImpl: async () => null,
    readBuildCompletionSignalForPrImpl: async () => ({ ok: false }),
    readBuildCompletionProducerEvidenceImpl: async () => ({ ok: false }),
    fetchPullRequestRollupImpl: async () => ({ state: 'OPEN', comments: [] }),
    processKillImpl: () => { throw Object.assign(new Error('synthetic dead process'), { code: 'ESRCH' }); },
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] === '--priority') {
        const lease = readAmaCloserLease(rootDir, IDENTITY);
        assert.equal(lease.status, 'pending', 'release and exclusive reacquisition precede submission');
        assert.equal(lease.lrqId, null);
        launches++;
        return { stdout: JSON.stringify({ ticketRef: `AMA-PR-${PR}`,
          launchRequestId: `${LRQ}-fresh`, dispatchId: 'synthetic-dispatch' }) };
      }
      return { stdout: '{}' };
    },
    logger: { ...quiet, info: message => events.push(message) },
  };
  return { rootDir, shared, args, launches: () => launches, events };
}

test('a builder observed after the closer writes its launch intent leaves no live intent', async t => {
  const f = recoveryDispatchFixture(t);
  const branch = 'synthetic/branch';
  let scans = 0;
  t.mock.method(dispatchReadTransport, 'lookup', async selector => {
    assert.equal(selector.branch, branch);
    return { schema_version: 1, observation: 'workspaces', status: 'found', complete: true, next_offset: null,
      scope_complete: false, mutation_authority: false, items: ++scans === 1 ? [] : [
        { workspace_id: 'live-builder', branch, repo: REPO, present: true, launch_request_id: 'builder-launch' },
      ] };
  });
  const result = await maybeDispatchAmaCloser({ ...f.args,
    prMetadata: { ...f.args.prMetadata, branch }, dispatchContext: { ...f.args.dispatchContext,
      orphanRecovery: { ownerProof: true, headSha: HEAD } } });
  assert.equal(result.reason, 'live-run-in-flight');
  assert.equal(scans, 2);
  assert.equal(f.launches(), 0);
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY), null);
  assert.equal(readAmaCloserDispatchRecord(f.rootDir, IDENTITY).state, 'no-dispatch');
});

test('RECOVERYSTALL-01: a pre-deadline snapshot advances its observation clock before terminal recovery', async t => {
  const observedAt = new Date(POSTED_MS).toISOString();
  const f = recoveryDispatchFixture(t, { observedAt });
  const recovery = await refreshClosureRecoveryCustody({ rootDir: f.rootDir, ...IDENTITY,
    shared: f.shared, now: DEADLINE_MS + MINUTE, readLaunchImpl: f.args.readLaunchRequestStatusImpl });
  assert.equal(recovery.shared.snapshot.observedAt, new Date(DEADLINE_MS + MINUTE).toISOString());
  assert.deepEqual(recovery.shared.snapshot.anchors, f.shared.snapshot.anchors);
  assert.equal(f.shared.snapshot.observedAt, observedAt, 'the original snapshot remains immutable');
  assert.equal(hasHammerDispatchIntent(recovery.shared, IDENTITY), true);
  assert.equal((await maybeDispatchAmaCloser(f.args)).dispatched, true);
  assert.equal(f.launches(), 1);
});

for (const failure of ['directory', 'open', 'schema', 'write']) {
  test(`RECOVERYSTALL-01: diagnostic ${failure} failure preserves fresh custody and closer admission`, async t => {
    const f = recoveryDispatchFixture(t);
    const dir = path.join(f.rootDir, 'data', 'ama-closure-waits');
    const key = createHash('sha256').update(`${REPO}#${PR}`).digest('hex');
    if (failure === 'directory') writeFileSync(dir, 'synthetic path collision');
    else {
      mkdirSync(dir, { recursive: true });
      if (failure === 'open') mkdirSync(path.join(dir, `${key}.db`));
      if (failure === 'schema') writeFileSync(path.join(dir, `${key}.db`), 'synthetic corrupt database');
      if (failure === 'write') {
        const prepare = Database.prototype.prepare;
        t.mock.method(Database.prototype, 'prepare', function (sql, ...args) {
          if (sql.includes('INSERT INTO recovery_custody')) throw new Error('synthetic disk exhaustion');
          return prepare.call(this, sql, ...args);
        });
      }
    }
    const warnings = [];
    const logger = { ...quiet, warn: message => warnings.push(message) };
    const recovery = await refreshClosureRecoveryCustody({ rootDir: f.rootDir, ...IDENTITY,
      shared: f.shared, now: DEADLINE_MS + MINUTE, readLaunchImpl: f.args.readLaunchRequestStatusImpl, logger });
    assert.equal(hasHammerDispatchIntent(recovery.shared, IDENTITY), true);
    assert.equal(recovery.closureRecovery, undefined, 'failed persistence must not invent durable attempts');
    assert.match(warnings[0], /closure-recovery diagnostic persistence failed/);
    assert.equal((await maybeDispatchAmaCloser({ ...f.args, logger })).dispatched, true);
    assert.equal(f.launches(), 1);
    assert.equal(warnings.filter(message => message.includes('closure-recovery diagnostic persistence failed')).length,
      2, 'both direct refresh and production admission warn');
  });
}

test('RECOVERYSTALL-01: health reads custody only for the 50 oldest reported deadlines', t => {
  const { rootDir, dir, nextAction } = expiredLaneFixture(t);
  const custodyDir = path.join(rootDir, 'data', 'ama-closure-waits');
  mkdirSync(custodyDir, { recursive: true });
  // The original fixture adds one more expired entry with a younger deadline.
  for (let number = 1; number <= 60; number++) {
    const deadlineAt = new Date(DEADLINE_MS - number * MINUTE).toISOString();
    writeFileSync(path.join(dir, `${number}.json`), JSON.stringify({ repo: REPO, prNumber: number,
      headSha: HEAD, nextAction: { ...nextAction, deadline: { ...nextAction.deadline, at: deadlineAt } } }));
    const key = createHash('sha256').update(`${REPO}#${number}`).digest('hex');
    const db = new Database(path.join(custodyDir, `${key}.db`));
    try {
      db.exec('CREATE TABLE recovery_custody (head TEXT PRIMARY KEY, attempts INTEGER, deadline TEXT, observed INTEGER, evidence TEXT)');
      db.prepare('INSERT INTO recovery_custody VALUES (?, ?, ?, ?, ?)').run(HEAD, number, deadlineAt, POSTED_MS, '{}');
    } finally { db.close(); }
  }
  const prepare = Database.prototype.prepare;
  let custodyReads = 0;
  t.mock.method(Database.prototype, 'prepare', function (sql, ...args) {
    if (sql.includes('SELECT * FROM recovery_custody')) custodyReads++;
    return prepare.call(this, sql, ...args);
  });
  const health = readExpiredNextActions(rootDir, { nowMs: DEADLINE_MS + MINUTE });
  assert.equal(health.total, 61);
  assert.equal(health.expiredCount, 61);
  assert.equal(health.closureRecoveryExpired, 61, 'aggregate counts cover the full population');
  assert.equal(health.oldestAgeMs, 61 * MINUTE);
  assert.equal(health.expired.length, 50);
  assert.deepEqual(health.expired.map(item => item.prNumber), Array.from({ length: 50 }, (_, i) => 60 - i));
  assert.equal(custodyReads, 50);
  for (const item of health.expired) assert.equal(item.recoveryCustody.attempts, item.prNumber);
});

for (const pending of [false, true]) test(`RECOVERYSTALL-01: overdue ${pending ? 'dead pending' : 'terminal recorded launch without receipt'} custody releases before exactly one dispatch`, async t => {
  const f = recoveryDispatchFixture(t, { pending });
  const results = await Promise.all([maybeDispatchAmaCloser(f.args), maybeDispatchAmaCloser(f.args)]);
  assert.equal(results.filter(result => result.dispatched).length, 1, JSON.stringify(results));
  assert.equal(f.launches(), 1);
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY).lrqId, `${LRQ}-fresh`);
  assert.equal((await maybeDispatchAmaCloser(f.args)).dispatched, false);
  assert.equal(f.launches(), 1);
  const recovered = results.find(result => result.dispatched).closureRecovery;
  assert.equal(recovered.deadlineAt, new Date(DEADLINE_MS).toISOString());
  assert.ok(recovered.attempts >= 1);
  assert.equal(recovered.lastEvidence.readable, true);
  if (!pending) assert.ok(f.events.some(event => event.includes('terminal-custody-confirmed')));
});

for (const status of ['running', 'suspended', 'waiting_input']) test(`RECOVERYSTALL-01: overdue custody with ${status} worker cannot dispatch`, async t => {
  const f = recoveryDispatchFixture(t, { status });
  const result = await maybeDispatchAmaCloser(f.args);
  assert.equal(result.dispatched, false);
  assert.equal(f.launches(), 0);
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY).lrqId, LRQ);
  assert.equal(result.closureRecovery.lastEvidence.owned, true);
});

for (const [name, probe] of [
  ['live retry', { ok: true, row: { status: 'failed' },
    retryChain: [{ launch_request_id: 'synthetic-live-retry', status: 'running' }] }],
  ['missing retry chain', { ok: true, row: { status: 'failed' } }],
  ['unreadable retries', { ok: true, row: { status: 'failed' }, retryChain: [], retryChainUnreadable: true }],
]) test(`RECOVERYSTALL-01: ${name} retains custody past the deadline`, async t => {
  const f = recoveryDispatchFixture(t);
  const result = await maybeDispatchAmaCloser({ ...f.args, readLaunchRequestStatusImpl: async () => probe });
  assert.equal(result.dispatched, false);
  assert.equal(f.launches(), 0);
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY).lrqId, LRQ);
});

test('RECOVERYSTALL-01: ledger outage re-pages after six hours, retains attempts across restart, then recovers', async t => {
  const f = recoveryDispatchFixture(t);
  const held = await maybeDispatchAmaCloser({ ...f.args,
    readLaunchRequestStatusImpl: async () => { throw new Error('synthetic outage'); } });
  assert.equal(held.dispatched, false);
  assert.equal(f.launches(), 0);
  const pages = [];
  let now = DEADLINE_MS + MINUTE;
  const refresh = () => refreshClosureRecoveryCustody({ rootDir: f.rootDir, ...IDENTITY,
    shared: f.shared, now, readLaunchImpl: async () => { throw new Error('synthetic outage'); } });
  const observe = async () => {
    const recovery = await refresh();
    const result = await enforceClosureRecoveryDeadline({ rootDir: f.rootDir, ...IDENTITY,
      shared: recovery.shared, result: { dispatched: false, reason: 'ownership-unreadable',
        closureRecovery: recovery.closureRecovery }, now,
      observeWaitImpl: options => observeClosureWait({ ...options,
        pageImpl: async (_message, metadata) => pages.push(metadata.dedupKey) }) });
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, CLOSURE_RECOVERY_ESCALATED_REASON);
    assert.equal(result.closureRecovery.lastEvidence.readable, false);
    return result;
  };
  assert.equal((await observe()).closureRecovery.attempts, 2);
  now += CLOSURE_RECOVERY_REPAGE_MS - 1;
  await observe();
  assert.equal(pages.length, 1);
  now++;
  assert.equal((await observe()).closureRecovery.attempts, 4);
  assert.equal(pages.length, 2);
  assert.notEqual(pages[0], pages[1], 'delivery dedup must allow the later reminder');
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY).lrqId, LRQ);
  const status = readExpiredNextActions(f.rootDir, { nowMs: now }).expired[0].recoveryCustody;
  assert.equal(status.attempts, 4, 'existing next-action health output exposes persisted attempts');
  assert.equal(status.deadlineAt, new Date(DEADLINE_MS).toISOString());
  assert.equal(status.lastEvidence.readable, false);
  assert.equal((await maybeDispatchAmaCloser(f.args)).dispatched, true);
});

test('RECOVERYSTALL-01: replacement custody during the read never retires the new owner', async t => {
  const f = recoveryDispatchFixture(t);
  const result = await refreshClosureRecoveryCustody({ rootDir: f.rootDir, ...IDENTITY, shared: f.shared,
    now: DEADLINE_MS + MINUTE, readLaunchImpl: async () => {
      deleteAmaCloserLease(f.rootDir, IDENTITY);
      acquireAmaCloserLease({ rootDir: f.rootDir, ...IDENTITY, watcherPid: process.pid });
      return { ok: true, row: { status: 'failed' }, retryChain: [] };
    } });
  assert.equal(result.shared.decision.reason, 'ownership-unreadable');
  assert.equal(result.closureRecovery.lastEvidence.reason, 'lease-changed-during-recovery');
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY).status, 'pending');
});

test('RECOVERYSTALL-01: custody refresh preserves a recorded non-retryable terminal decision', async t => {
  const f = recoveryDispatchFixture(t);
  const shared = reviseClosureNextAction(f.shared, { launches: { state: 'unknown', value: {
    closer: { headSha: HEAD, launchRequestId: LRQ, retryable: false, attempt: 3 },
  } } });
  const result = await maybeDispatchAmaCloser({ ...f.args, sharedNextAction: shared });
  assert.equal(result.dispatched, false);
  assert.equal(f.launches(), 0);
  assert.equal(readAmaCloserLease(f.rootDir, IDENTITY).lrqId, LRQ);
});


test('CLOSERSCANREAD-01: a timeout is named and a fresh terminal read resolves custody', async t => {
  const f = recoveryDispatchFixture(t);
  const failed = await refreshClosureRecoveryCustody({ rootDir: f.rootDir, ...IDENTITY,
    shared: f.shared, now: DEADLINE_MS + MINUTE,
    readLaunchImpl: async () => ({ ok: false, timedOut: true }) });
  assert.equal(failed.closureRecovery.lastEvidence.reason, 'scan-snapshot-timeout');
  assert.equal(failed.shared.decision.reason, 'ownership-unreadable');
  const recovered = await refreshClosureRecoveryCustody({ rootDir: f.rootDir, ...IDENTITY,
    shared: failed.shared, now: DEADLINE_MS + 2 * MINUTE,
    readLaunchImpl: f.args.readLaunchRequestStatusImpl });
  assert.equal(recovered.closureRecovery.lastEvidence.reason, 'custody-resolved');
  assert.equal((await maybeDispatchAmaCloser(f.args)).dispatched, true);

});

test('a cap re-head KB attribution hold reaches the operator closure result', async t => {
  const reason = 'batch-kb-source-agent-unattributable';
  const args = closerHeadArgs(t, {
    requestEligibleHammerWakeImpl: () => ({ outcome: 'skipped', reason: 'retry-exhausted' }),
    maybeDispatchCapReheadImpl: async () => ({ dispatched: false, reason,
      needsOperator: true, detail: 'fixture source trailer missing' }),
    maybeDispatchAmaCloserImpl: () => assert.fail('the attribution hold owns this pass'),
  });
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.needsOperator, true);
  assert.equal(result.skipMergeAgent, true);
  assert.equal(result.reason, reason);
  assert.equal(result.operatorReason, reason);
  assert.equal(result.detail, 'fixture source trailer missing');
});

test('CAPREHEAD capped wake returns bounded recovery and bypasses closer dispatch', async t => {
  let recoveries = 0;
  const args = closerHeadArgs(t, {
    requestEligibleHammerWakeImpl: () => ({ outcome: 'skipped', reason: 'retry-exhausted' }),
    maybeDispatchCapReheadImpl: async input => {
      recoveries++;
      assert.equal(input.headSha, HEAD);
      assert.equal(input.reviewState.reviewCycleExhausted, false);
      assert.equal(input.mergeable, 'MERGEABLE');
      assert.equal(input.cfg.defaultBuilder, 'codex');
      return { dispatched: true, reason: 'retry-exhausted', launchRequestId: 'synthetic-rehead' };
    },
    maybeDispatchAmaCloserImpl: () => { throw new Error('unexpected closer launch'); },
  });
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(recoveries, 1);
  assert.equal(result.capRehead.dispatched, true);
  assert.equal(result.skipMergeAgent, true);
  assert.equal(result.reason, 'cap-rehead-dispatched');
});

for (const reason of ['cycle-unknown', 'disabled', 'lifetime-cap', 'ledger-unreadable', 'checks-red']) {
  test(`CAPREHEAD terminal skip ${reason} preserves overdue recovery escalation`, async t => {
    let recoveries = 0;
    const args = closerHeadArgs(t);
    const result = await resolveMergeAgentCoexistenceForWatcher({ ...args,
      orphanOptions: { now: new Date(DEADLINE_MS + MINUTE).toISOString() },
      maybeDispatchAmaClosureForImpl: async () => ({ amaEnabled: true, dispatched: false,
        capRehead: { dispatched: false, reason }, skipMergeAgent: true,
        nextAction: { row: 'R07-stop', action: 'hammer', actor: 'closure-recovery', reason: 'retry-exhausted',
          head: HEAD, queue: { intent: 'reconcile' },
          deadline: { at: new Date(DEADLINE_MS).toISOString(), class: 'recovery' } } }),
      recoverOrphanImpl: async () => { recoveries++; return { outcome: 'operator-page' }; },
    });
    assert.equal(recoveries, 1); assert.equal(result.outcome, 'operator-page');
  });
}

for (const exhausted of [false, true]) test(`CAPREHEAD real retry-cap decision across repeated watcher ticks (cycle exhausted=${exhausted})`, async t => {
  let launches = 0;
  const { pages, observeClosureWaitImpl } = pageRecorder();
  const args = closerHeadArgs(t, { requestEligibleHammerWakeImpl: requestEligibleHammerWake,
    now: () => DEADLINE_MS + MINUTE, observeClosureWaitImpl,
    resolveReviewCycleExhaustionImpl: () => ({ riskClass: 'low', reviewCycleExhausted: exhausted }) });
  deleteAmaCloserLease(args.rootDir, { repo: REPO, prNumber: PR, headSha: HEAD });
  args.candidate.branch = 'feature/synthetic';
  args.candidate.title = '[codex] Synthetic update';
  const identity = { repo: REPO, prNumber: PR };
  for (let index = 0; index < 2; index++) recordHammerRetryDispatch(args.rootDir, identity,
    { jobKey: REVIEWED, headSha: HEAD, launchRequestId: `synthetic-prior-${index}` });
  markHammerRetryCapExhausted(args.rootDir, identity, { jobKey: REVIEWED, headSha: HEAD, attemptCount: 2 });
  args.maybeDispatchCapReheadImpl = input => maybeDispatchCapRehead({ ...input,
    readCurrentPrImpl: async () => ({ state: 'OPEN', headSha: HEAD, isDraft: false,
      statusCheckRollup: args.candidate.statusCheckRollup, mergeable: 'MERGEABLE', labels: [] }),
    probeOwnershipImpl: async () => ({ owned: false, uncertain: false }),
    classifyUpdateModeImpl: async () => 'merge-main',
    readLaunchImpl: async () => ({ ok: true, row: { status: 'running' } }),
    execFileImpl: async () => { launches++; return { stdout: JSON.stringify({ launchRequestId: 'synthetic-rehead', status: 'running' }) }; },
  });
  const first = await maybeDispatchAmaClosureFor(args);
  assert.equal(first.capRehead?.dispatched, true, JSON.stringify(first));
  assert.notEqual(first.needsOperator, true);
  const second = await maybeDispatchAmaClosureFor(args);
  assert.equal(second.capRehead?.reason, 'live-owner');
  assert.equal(second.capRehead?.custody, true);
  assert.notEqual(second.needsOperator, true);
  assert.equal(pages.length, 0, 'neither dispatch nor live custody pages the spent budget');
  assert.equal(launches, 1);
});


function parkedDiscovery(args, overrides = {}) {
  return { rootDir: args.rootDir, ...IDENTITY, enabled: true,
    subject: { headSha: HEAD }, reviewStateRow: args.reviewStateRow, now: new Date(args.now()).toISOString(),
    env: {}, logger: args.logger, readLaneImpl: () => ({ headSha: HEAD, nextAction: {
      head: HEAD, action: 'hammer', actor: 'closure-recovery', reason: 'ownership-unreadable',
      row: 'R04-ownership', queue: { intent: 'reconcile' }, deadline: { at: new Date(DEADLINE_MS).toISOString() },
    } }),
    fetchCandidateImpl: async () => args.candidate,
    recoverImpl: input => recoverOrphan({ ...input,
      pageImpl: () => assert.fail('closure owns the result and escalation') }),
    dispatchImpl: input => maybeDispatchAmaClosureFor({ ...args, ...input }), ...overrides };
}

test('posted review retries lane contention and pages once after the daemon deadline', async t => {
  const wakes = [];
  const pages = [];
  const queue = createAmaHammerBackgroundQueue();
  const settled = [];
  let ownershipProbes = 0;
  let now = DEADLINE_MS + 20 * MINUTE;
  const args = closerHeadArgs(t, {
    now: () => now,
    backgroundDaemonMerge: true,
    amaHammerBackgroundQueueImpl: () => queue,
    requestEligibleHammerWakeImpl: input => {
      const wake = requestEligibleHammerWake({ ...input,
        requestWatcherWakeImpl: () => ({ requested: true }) });
      wakes.push(wake);
      return wake;
    },
    runDaemonCleanMergeAttemptImpl: async () => {
      const result = settled.length < 4
        ? { reason: 'owner-operation-in-flight', outcome: 'lane-busy' }
        : { disposition: 'merged', merged: true, remoteMergedConfirmed: true };
      settled.push(result);
      return result;
    },
    maybeDispatchAmaCloserImpl: () => assert.fail('the daemon owns the clean head'),
    observeClosureWaitImpl: () => assert.fail('green checks and lane contention owe no gate wait'),
  });
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  args.reviewStateRow.reviewer_head_sha = HEAD;
  args.fetchLatestHeadReviewBodiesImpl = async () => [BODY];
  args.candidate.baseBranch = 'main';
  assert.equal((await maybeDispatchAmaClosureFor(args)).backgroundMerge?.state, 'started');
  await queue.drain();
  assert.equal(settled.length, 1);
  assert.equal(wakes[0].wakeAttemptKey, 'initial');
  assert.equal(wakes[0].outcome, 'requested');
  assert.ok(Date.parse(wakes[0].nextAction.deadline.at) < args.now());
  assert.equal(await recoverOverdueOwnership(parkedDiscovery(args, {
    readLaneImpl: () => ({ headSha: HEAD, nextAction: wakes[0].nextAction }),
    now: wakes[0].nextAction.deadline.at,
    recoverImpl: () => assert.fail('the daemon still has time to retry'),
  })), null);

  let reconciled;
  assert.equal(await recoverOverdueOwnership(parkedDiscovery(args, {
    dispatchImpl: async input => {
      reconciled = await maybeDispatchAmaClosureFor({ ...args, backgroundDaemonMerge: false, ...input });
      return reconciled;
    },
  })), null, 'discovery lets the ordinary handler run');
  assert.equal(reconciled?.nextAction?.action, 'daemon-merge');
  assert.equal(settled.length, 1);
  const pass = () => resolveMergeAgentCoexistenceForWatcher({ ...args,
    maybeDispatchAmaClosureForImpl: input => maybeDispatchAmaClosureFor({ ...args, ...input }),
    orphanOptions: { now: new Date(now).toISOString(),
      hasOwnerImpl: () => { ownershipProbes++; return { owned: false }; },
      pageImpl: async (message, event) => {
        pages.push({ message, ...event });
        return { queued: pages.length > 1 };
      } },
  });
  now = Date.parse(wakes[0].nextAction.deadline.at);
  for (const count of [2, 3, 4, 5]) {
    const result = await pass();
    assert.equal(result.amaClosureResult?.backgroundMerge?.state, 'started');
    await queue.drain();
    assert.equal(settled.length, count);
    assert.equal(ownershipProbes, Math.min(count - 2, 2));
    assert.equal(pages.length, ownershipProbes, JSON.stringify({
      now: new Date(now).toISOString(), result: result.amaClosureResult,
    }));
    now += 60 * MINUTE;
  }
  assert.equal(pages[0].event, 'ama.orphan_recovery.missing-transition');
  assert.equal(pages[0].payload.headSha, HEAD);
  assert.equal(pages[1].payload.missingTransition, 'finalization-lane-contended');
  assert.match(pages[1].message, /missing transition finalization-lane-contended/);
  assert.equal(wakes.at(-1).outcome, 'duplicate');
  assert.equal((await maybeDispatchAmaClosureFor(args)).nextAction?.action, 'done');
});

test('overdue contended daemon lane pages when ownership proof is unavailable', async t => {
  const { rootDir, candidate } = closerHeadArgs(t);
  const pages = [];
  const result = await recoverOrphan({
    rootDir, ...IDENTITY, candidate, logger: quiet, env: {},
    now: new Date(DEADLINE_MS + 60 * MINUTE).toISOString(),
    result: {
      amaEnabled: true,
      daemonCleanMerge: { reason: 'owner-operation-in-flight' },
      nextAction: { head: HEAD, action: 'daemon-merge', actor: 'daemon', reason: 'clean-exact-head',
        row: 'R15-daemon', queue: { intent: 'daemon' },
        deadline: { at: new Date(DEADLINE_MS).toISOString(), class: 'admission' } },
    },
    hasOwnerImpl: async () => { throw new Error('synthetic ownership read failure'); },
    reconcileCloser: () => assert.fail('unavailable ownership proof prevents reconciliation'),
    pageImpl: async (_message, event) => {
      pages.push(event);
      return { queued: true };
    },
  });
  assert.equal(result.outcome, 'recovery-exhausted');
  assert.deepEqual(pages.map(page => page.payload.missingTransition), ['ownership-proof-unavailable']);
});

test('discovery pages an overdue daemon decision with a non-posted review row', async t => {
  const pages = [];
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 60 * MINUTE });
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  const nextAction = { head: HEAD, action: 'daemon-merge', actor: 'daemon', reason: 'clean-exact-head',
    row: 'R15-daemon', queue: { intent: 'daemon' },
    deadline: { at: new Date(DEADLINE_MS).toISOString(), class: 'admission' } };
  const options = parkedDiscovery(args, {
    reviewStateRow: { ...args.reviewStateRow, review_status: 'pending' },
    readLaneImpl: () => ({ headSha: HEAD, nextAction }),
    fetchCandidateImpl: () => assert.fail('discovery does not try to merge'),
    recoverImpl: input => recoverOrphan({ ...input, pageImpl: async (_message, event) => {
      pages.push(event);
      return { queued: true };
    } }),
  });
  assert.equal(await recoverOverdueOwnership(options), null);
  assert.equal(await recoverOverdueOwnership(options), null);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].event, 'ama.orphan_recovery.missing-transition');
  assert.equal(pages[0].payload.missingTransition, 'selected-owner-executor-unavailable');
});

test('CLOSERPARKOWNER-02: lapsed exact reviewed head gets one closer', async t => {
  let launched = 0;
  const closer = custodyCloser({ readable: () => true });
  const { pages, observeClosureWaitImpl } = pageRecorder();
  t.mock.method(dispatchReadTransport, 'lookup', async selector => {
    if (!launched) throw new Error('synthetic ledger outage');
    const id = selector.launch_request_ids?.[0];
    return { schema_version: 1, status: 'found', complete: true, roots: [id],
      items: [{ launch_request_id: id, repo: REPO, status: 'running' }], retry_edges: [] };
  });
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE, observeClosureWaitImpl,
    resolveAmaHammerDispatchModeImpl: () => 'inline', maybeDispatchAmaCloserImpl: async input => {
      const result = await closer.impl(input);
      if (result.dispatched) {
        launched++;
        const identity = { rootDir: input.dispatchContext.rootDir, ...IDENTITY };
        deleteAmaCloserLease(identity.rootDir, identity);
        const now = new Date(args.now()).toISOString();
        assert.equal(acquireAmaCloserLease({ ...identity, watcherPid: process.pid, now }).acquired, true);
        updateAmaCloserLease({ ...identity, status: 'dispatched', lrqId: result.launchRequestId, now });
      }
      return result;
    } });
  bindExactHeadReview(args);
  const result = await recoverOverdueOwnership(parkedDiscovery(args));
  assert.equal(result?.outcome, 'ama-dispatched', result?.amaClosureResult?.reason);
  assert.equal(await recoverOverdueOwnership(parkedDiscovery(args)), null);
  assert.equal(launched, 1);
  assert.deepEqual(pages, []);
});

test('CLOSERPARKOWNER-02: a live follow-up or a live hold fences the rescue entry', async t => {
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE });
  const dispatchImpl = () => assert.fail('a live owner or hold must prevent dispatch');
  const held = { ...args.candidate, labels: [{ name: 'no-merge-hold' }] };
  assert.equal((await recoverOverdueOwnership(parkedDiscovery(args, {
    fetchCandidateImpl: async () => held, dispatchImpl,
  })))?.outcome, 'ama-pending');
  const dir = path.join(args.rootDir, 'data', 'follow-up-jobs', 'in-progress');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ ...IDENTITY, status: 'in_progress',
    revisionRef: REVIEWED, claimedAt: new Date(args.now()).toISOString() }));
  assert.equal(await recoverOverdueOwnership(parkedDiscovery(args, {
    fetchCandidateImpl: () => assert.fail('live follow-up owns the branch'), dispatchImpl,
  })), null);
});

test('CLOSERPARKOWNER-02: exhausted closer routes one typed budget escalation', async t => {
  const { pages, observeClosureWaitImpl } = pageRecorder();
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE, observeClosureWaitImpl,
    logger: quiet, resolveAmaHammerDispatchModeImpl: () => 'inline',
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, skipMergeAgent: true, reason: 'hammer-retry-cap-exhausted' }) });
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  bindExactHeadReview(args);
  markHammerRetryCapExhausted(args.rootDir, IDENTITY, { jobKey: HEAD, headSha: HEAD, attemptCount: 3 });
  for (let pass = 0; pass < 2; pass++) {
    const result = await recoverOverdueOwnership(parkedDiscovery(args));
    assert.equal(result?.outcome ?? null, pass === 0 ? 'recovery-exhausted' : null);
    if (pass === 0) {
      assert.equal(result.amaClosureResult.dispatched, false);
      assert.equal(result.amaClosureResult.operatorReason, 'closure-retry-exhausted');
    }
  }
  assert.equal(pages.length, 1);
});

test('CLOSERPARKOWNER-02: a hard-stop refusal is paged once with a typed reason', async t => {
  const { pages, observeClosureWaitImpl } = pageRecorder();
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE, observeClosureWaitImpl,
    proveCloserAuthoredStaleHeadImpl: async () => ({ proven: false, reviewedHead: REVIEWED, currentHead: HEAD,
      reason: 'hammer-app-attestation-missing' }),
    resolveAmaHammerDispatchModeImpl: () => 'inline', maybeDispatchAmaCloserImpl: async () => ({
      dispatched: false, skipMergeAgent: true, reason: 'not-eligible',
      reasons: ['duplicate-family-unresolved'],
    }) });
  bindExactHeadReview(args, { exhausted: true });
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  for (let pass = 0; pass < 2; pass++) {
    const result = await recoverOverdueOwnership(parkedDiscovery(args));
    assert.equal(result?.outcome ?? null, pass === 0 ? 'recovery-exhausted' : null,
      JSON.stringify(result?.amaClosureResult?.nextAction));
    if (pass === 0) assert.equal(result.amaClosureResult.operatorReason, 'duplicate-family-unresolved');
  }
  assert.equal(pages.length, 1);
});

for (const unreadable of [true, false]) test(`CLOSERPARKOWNER-02: ${unreadable ? 'failed candidate read' : 'moved candidate'} pages once across reconciliation retries`, async t => {
  let now = DEADLINE_MS + 20 * MINUTE;
  let reads = 0;
  const pages = [];
  const args = closerHeadArgs(t, { now: () => now });
  for (let pass = 0; pass < 3; pass++) {
    const options = parkedDiscovery({ ...args, now: () => now }, {
      fetchCandidateImpl: async () => {
        reads++;
        if (unreadable) throw new Error('synthetic persistent candidate-read failure');
        return { ...args.candidate, headSha: 'd'.repeat(40) };
      },
      dispatchImpl: () => assert.fail('no actionable candidate'),
      recoverImpl: input => recoverOrphan({ ...input, pageImpl: async (message, event) => {
        pages.push(event); return { queued: true };
      } }),
    });
    assert.equal(await recoverOverdueOwnership(options), null, 'ordinary discovery continues after the page');
    // Exercise both the suppressed receipt and a later live retry.
    if (pass === 1) now += 5 * MINUTE;
  }
  assert.equal(reads, 2);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].event, 'ama.orphan_recovery.missing-transition');
  assert.equal(pages[0].payload.missingTransition, 'selected-owner-executor-unavailable');
});

test('CLOSERPARKOWNER-02: discovery queues background admission without awaiting a slot', async t => {
  const submissions = [];
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE,
    proveCloserAuthoredStaleHeadImpl: async () => ({ proven: false, reviewedHead: REVIEWED, currentHead: HEAD,
      reason: 'hammer-app-attestation-missing' }),
    resolveAmaHammerDispatchModeImpl: () => 'background',
    amaHammerBackgroundQueueImpl: () => ({ submit: input => {
      submissions.push(input); return { state: 'queued' };
    } }),
    fetchCurrentPrStateImpl: () => assert.fail('live sampling awaits a background slot'),
    maybeDispatchAmaCloserImpl: () => assert.fail('closer admission awaits a background slot'),
  });
  bindExactHeadReview(args, { exhausted: true });
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  const result = await recoverOverdueOwnership(parkedDiscovery(args));
  assert.equal(result?.amaClosureResult?.backgroundDispatch?.state, 'queued', JSON.stringify(result));
  assert.equal(submissions.length, 1);
  assert.equal(typeof submissions[0].run, 'function');
  assert.equal(await recoverOverdueOwnership(parkedDiscovery(args)), null);
  assert.equal(submissions.length, 1, 'the per-head receipt suppresses another submission');
});

test('CLOSERPARKOWNER-02: deliberate block labels neither reconcile nor page', async t => {
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE });
  for (const label of ['adversarial-merge-blocked', { name: 'adversarial-merge-blocked' }]) {
    assert.equal(await recoverOverdueOwnership(parkedDiscovery(args, {
      subject: { headSha: HEAD, labels: [label] },
      readLaneImpl: () => assert.fail('a deliberate block needs no deadline recovery'),
    })), null);
  }
  assert.equal((await recoverOverdueOwnership(parkedDiscovery(args, {
    fetchCandidateImpl: async () => ({ ...args.candidate, labels: ['adversarial-merge-blocked'] }),
    dispatchImpl: () => assert.fail('a newly observed block fences dispatch'),
  })))?.outcome, 'ama-pending');
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  const { pages, observeClosureWaitImpl } = pageRecorder();
  await maybeDispatchAmaClosureFor({ ...args, observeClosureWaitImpl,
    orphanRecovery: { closerHead: true, fromDiscovery: true },
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, reason: 'not-eligible',
      reasons: ['label-adversarial-merge-blocked'] }) });
  assert.equal(pages.length, 0, 'the dispatch wrapper does not page an intentional AMA block');
});

test('CLOSERPARKOWNER-02: a refused discovery reconciliation is bounded across polls', async t => {
  let now = DEADLINE_MS + 20 * MINUTE;
  let reads = 0;
  let dispatches = 0;
  const args = closerHeadArgs(t, { now: () => now });
  const options = parkedDiscovery(args, {
    fetchCandidateImpl: async () => { reads++; return args.candidate; },
    dispatchImpl: async () => {
      dispatches++;
      return { dispatched: false, needsOperator: true, reason: 'hammer-retry-cap-exhausted' };
    },
  });
  for (let pass = 0; pass < 3; pass++) {
    const result = await recoverOverdueOwnership(options);
    assert.equal(result?.outcome ?? null, pass === 0 ? 'recovery-exhausted' : null);
  }
  assert.equal(reads, 1);
  assert.equal(dispatches, 1);
  now += 5 * MINUTE;
  assert.equal((await recoverOverdueOwnership(parkedDiscovery({ ...args, now: () => now }, {
    fetchCandidateImpl: options.fetchCandidateImpl, dispatchImpl: options.dispatchImpl,
  })))?.outcome, 'recovery-exhausted');
  assert.equal(reads, 2);
  assert.equal(dispatches, 2);
});

test('CLOSERPARKOWNER-02: a suppressed trailer enters the posted queue through slow-lane backoff', async t => {
  const queue = { submit: () => ({ state: 'queued' }) };
  const args = closerHeadArgs(t, { now: () => DEADLINE_MS + 20 * MINUTE, ...pageRecorder(),
    proveCloserAuthoredStaleHeadImpl: async () => ({ proven: false, reviewedHead: REVIEWED, currentHead: HEAD,
      reason: 'hammer-app-attestation-missing' }),
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    maybeDispatchAmaCloserImpl: () => assert.fail('a queued entry awaits a slot') });
  bindExactHeadReview(args, { exhausted: true });
  deleteAmaCloserLease(args.rootDir, IDENTITY);
  const pathToLane = noProgressLaneFilePath(args.rootDir, IDENTITY);
  mkdirSync(path.dirname(pathToLane), { recursive: true });
  writeFileSync(pathToLane, JSON.stringify({ ...IDENTITY, headSha: HEAD, lane: 'slow', skippedTicks: 0,
    noProgressTicks: 9, progressClass: 'self-resolving' }));
  const gate = createNoProgressLaneGate({ rootDir: args.rootDir, logger: quiet,
    readReviewRow: () => args.reviewStateRow });
  const handler = { repoPath: REPO, prNumber: PR, headSha: HEAD };
  assert.equal(gate.evaluate(handler, { recordSkip: false }).run, false);
  assert.equal(gate.evaluate({ ...handler, closerTrailerHead: true }, { recordSkip: false }).run, true);
  writeFileSync(pathToLane, JSON.stringify({ ...IDENTITY, headSha: HEAD, lane: 'slow',
    skippedTicks: 0, noProgressTicks: 9, progressClass: 'self-resolving',
    lastRunAt: new Date().toISOString() }));
  assert.equal(gate.evaluate({ ...handler, closerTrailerHead: true }, { recordSkip: false }).run, false);
  const result = await maybeDispatchAmaClosureFor(args);
  assert.equal(result.backgroundDispatch?.state, 'queued', JSON.stringify(result.nextAction));
  assert.equal(await observeCloserBacklog({ rootDir: args.rootDir, repo: REPO, prNumber: PR + 1, pending: false }), 1);
});

test('CLOSERPARKOWNER-02: trailer refusals return to backoff and CI admission retains precedence', async t => {
  const args = closerHeadArgs(t);
  const lanePath = noProgressLaneFilePath(args.rootDir, IDENTITY);
  mkdirSync(path.dirname(lanePath), { recursive: true });
  const lane = { ...IDENTITY, headSha: HEAD, lane: 'slow', skippedTicks: 0,
    noProgressTicks: 9, progressClass: 'self-resolving' };
  const handler = { repoPath: REPO, prNumber: PR, headSha: HEAD, closerTrailerHead: true };
  const gate = createNoProgressLaneGate({ rootDir: args.rootDir, logger: quiet,
    readReviewRow: () => args.reviewStateRow });
  const nextAction = { head: HEAD, action: 'hammer', row: 'R14-final-hammer', reason: 'not-eligible' };
  writeFileSync(lanePath, JSON.stringify({ ...lane, decisionFingerprint: handlerDecisionFingerprint({
    amaClosureResult: { reason: 'not-eligible', nextAction },
  }) }));
  const refusal = gate.evaluate(handler, { recordSkip: false });
  assert.equal(refusal.run, false);
  assert.equal(refusal.reason, 'slow-lane-backoff', 'recorded refusal ends accelerated trailer walks');
  const ciAction = { head: HEAD, action: 'wait-for-CI', actor: 'ci' };
  writeFileSync(lanePath, JSON.stringify({ ...lane, nextAction: ciAction }));
  assert.equal(gate.evaluate(handler, { recordSkip: false }).reason, 'slow-lane-backoff');
  const settled = gate.evaluate({ ...handler, ciWaitSignal: 'green-current-head' });
  assert.equal(settled.reason, 'ci-wait-settled');
  assert.equal(settled.run, true);
  assert.equal(gate.evaluate({ ...handler, ciWaitSignal: 'green-current-head' },
    { recordSkip: false }).run, false, 'unchanged CI signal buys only one walk');
});
