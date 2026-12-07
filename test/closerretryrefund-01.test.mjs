// CLOSERRETRYREFUND-01: a closer attempt lost to the closer's own fault does
// not spend the PR's closer retry budget, `retry-exhausted` always has an
// executor (re-arm or a typed terminal state), and an exhausted budget never
// shadows a zero-finding exact-head review from the daemon. Synthetic only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendAmaAuditAttempt, readAmaAuditEntry } from '../src/ama/audit.mjs';
import { escalateClosureBudget, refundInconclusiveExhaustion } from '../src/ama/closure-budget-escalation.mjs';
import { evaluateCloserInconclusiveRetryGate, readCloserInconclusiveRetries, recordCloserInconclusiveRetry }
  from '../src/ama/closer-inconclusive-retry.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { supersedeNotBootedCloser } from '../src/ama/closer-supersede.mjs';
import { evaluateHammerRetryCap, readHammerRetryCapLedger, recordHammerRetryDispatch }
  from '../src/ama/hammer-retry-cap.mjs';
import { hammerPhaseAttempt } from '../src/ama/hammer-phase-outcome.mjs';
import { HAMMER_RETRYABLE_READ_OUTCOMES } from '../src/ama/hammer-phase-outcome.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { nextAction } from '../src/pr-next-action.mjs';

const REPO = 'fixture/closer-refund';
const PR = 4242;
const HEAD = 'e'.repeat(40);
const PUSHED = 'f'.repeat(40);
const REVISION_A = `git:${'1'.repeat(40)}`;
const REVISION_B = `git:${'2'.repeat(40)}`;
const R07 = { row: 'R07-stop', reason: 'retry-exhausted', head: HEAD };
const identity = { repo: REPO, prNumber: PR };
const at = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const noPage = async () => assert.fail('a refundable budget must not page');

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'closerretryrefund-01-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { rootDir: join(root, 'service'), hqRoot: join(root, 'hq') };
}

function charge(rootDir, launches, headSha = HEAD) {
  launches.forEach((launchRequestId, index) => recordHammerRetryDispatch(rootDir, identity,
    { jobKey: HEAD, headSha, launchRequestId, now: at(index) }));
}

// The shape bin/hammer-merge.sh writes through bin/ama-audit.mjs.
function stop(hqRoot, launchRequestId, reason, { headSha = HEAD, minute = 10, outcome = 'failed-without-merge' } = {}) {
  appendAmaAuditAttempt({ hqRoot, repo: REPO, prNumber: PR, headSha, now: at(minute),
    metadata: { closureAuthority: 'ham-terminal-remediation' },
    attempt: hammerPhaseAttempt({ outcome, reason, launchRequestId, attemptPhase: 'hammer-gh-pr-merge' }) });
}

const capOf = rootDir => evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, identity), { jobKey: HEAD, headSha: HEAD });

test('predicate-verdict-unavailable is in the retryable closer-fault class', () => {
  assert.ok(HAMMER_RETRYABLE_READ_OUTCOMES.has('predicate-verdict-unavailable'));
});

test('three predicate-verdict-unavailable closers, then a revision change: the budget is refunded and one closer re-arms', async t => {
  const { rootDir, hqRoot } = scratch(t);
  const launches = ['lrq_fault_1', 'lrq_fault_2', 'lrq_fault_3'];
  charge(rootDir, launches);
  launches.forEach((launch, index) => stop(hqRoot, launch, 'predicate-verdict-unavailable', { minute: 18 + index }));
  assert.equal(capOf(rootDir).capExhausted, true, 'fixture: the budget reads exhausted before the executor runs');

  const result = await escalateClosureBudget({ result: { reason: 'closure-decision-mismatch', nextAction: R07 },
    rootDir, hqRoot, ...identity, now: Date.parse(at(20)), observeWaitImpl: noPage });
  assert.equal(result.needsOperator, false);
  assert.equal(result.reason, 'closure-budget-refunded');
  assert.equal(result.priorReason, 'closure-decision-mismatch');
  assert.equal(result.inconclusiveExhaustion.refunded, 3);
  assert.deepEqual(result.inconclusiveExhaustion.faultLaunches.map(fault => [fault.source, fault.reason]),
    launches.map(() => ['audit', 'predicate-verdict-unavailable']));
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) assert.equal(ledger[key], 0, key);
  assert.equal(capOf(rootDir).capExhausted, false, 'the closer budget is available again');

  // The faults are owned retries: from the third one on, the owner backs off on
  // the revision that produced them, and a new revision releases it once.
  const record = readCloserInconclusiveRetries(rootDir, identity);
  assert.equal(record.heads[HEAD].attempt, 3);
  const sameRevision = evaluateCloserInconclusiveRetryGate(record, { headSha: HEAD, now: at(20),
    reviewServiceRevision: record.heads[HEAD].reviewServiceRevision });
  assert.equal(sameRevision.wait, true, 'a persistent fault on one revision is paced, not spun');
  const stamped = { ...record, heads: { [HEAD]: { ...record.heads[HEAD], reviewServiceRevision: REVISION_A } } };
  const fixed = evaluateCloserInconclusiveRetryGate(stamped, { headSha: HEAD, now: at(20), reviewServiceRevision: REVISION_B });
  assert.equal(fixed.wait, false);
  assert.equal(fixed.revisionChanged, true);

  // With the budget refunded, the shared decision re-arms one ordinary closer.
  const decision = nextAction(snapshot({ hammerCap: { headSha: HEAD, retryExhausted: capOf(rootDir).capExhausted },
    reviews: { nonBlockingFindingCount: 1, verdict: 'comment-only' },
    launch: { status: 'failed', outcome: 'no-merge', retryable: true, attempt: 3 } }));
  assert.deepEqual([decision.action, decision.actor, decision.reason], ['hammer', 'hammer', 'retry-no-merge']);

  // Idempotent: a second pass refunds nothing twice.
  assert.equal(refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: Date.parse(at(21)) }).reason,
    'no-open-charge');
});

test('a closer that pushed a remediation head before its merge step failed is refunded from that head\'s audit', async t => {
  const { rootDir, hqRoot } = scratch(t);
  charge(rootDir, ['lrq_pushed_1', 'lrq_pushed_2', 'lrq_pushed_3']);
  for (const launch of ['lrq_pushed_1', 'lrq_pushed_2', 'lrq_pushed_3']) {
    stop(hqRoot, launch, 'predicate-verdict-unavailable', { headSha: PUSHED });
  }
  const result = await escalateClosureBudget({ result: { nextAction: { ...R07, head: PUSHED } },
    rootDir, hqRoot, ...identity, now: new Date(at(20)), observeWaitImpl: noPage });
  assert.equal(result.inconclusiveExhaustion.refunded, 3);
});

test('replaying out-of-order audit stops preserves the latest same-head retry time', t => {
  const { rootDir, hqRoot } = scratch(t);
  const launches = ['lrq_first', 'lrq_second', 'lrq_third'];
  charge(rootDir, launches);
  launches.forEach((launch, index) => stop(hqRoot, launch, 'needs-rebase-repair', { minute: [19, 10, 12][index] }));

  const result = refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: Date.parse(at(20)) });
  assert.equal(result.refunded, 3);
  const record = readCloserInconclusiveRetries(rootDir, identity);
  assert.equal(record.heads[HEAD].attempt, 3);
  assert.equal(record.heads[HEAD].lastAttemptAt, at(19));
  assert.equal(record.heads[HEAD].nextAttemptAt, at(24));
  assert.equal(evaluateCloserInconclusiveRetryGate(record, { headSha: HEAD, now: at(20) }).wait, true);
});

test('audit replay caps a future-dated same-head retry at the pass time', t => {
  const { rootDir, hqRoot } = scratch(t);
  for (const [launchRequestId, now] of [['lrq_prior', at(18)], ['lrq_skewed', at(30)]]) {
    recordCloserInconclusiveRetry(rootDir, identity, { headSha: HEAD, launchRequestId, reason: 'needs-rebase-repair', now });
  }
  charge(rootDir, ['lrq_audit']);
  stop(hqRoot, 'lrq_audit', 'needs-rebase-repair', { minute: 19 });

  const result = refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: Date.parse(at(20)) });
  assert.equal(result.refunded, 1);
  const retry = readCloserInconclusiveRetries(rootDir, identity).heads[HEAD];
  assert.equal(retry.attempt, 3);
  assert.equal(retry.lastAttemptAt, at(20));
  assert.equal(retry.nextAttemptAt, at(25));
});

test('an ISO replay time records the audit stop and refunds the charge', t => {
  const { rootDir, hqRoot } = scratch(t);
  charge(rootDir, ['lrq_iso']);
  stop(hqRoot, 'lrq_iso', 'needs-rebase-repair', { minute: 19 });

  const result = refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: at(20) });
  assert.equal(result.refunded, 1);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).updatedAt, at(20));
  const retry = readCloserInconclusiveRetries(rootDir, identity).heads[HEAD];
  assert.equal(retry?.lastAttemptAt, at(19));
  assert.equal(retry.attempt, 1);
});

test('ISO and Date replay clocks reach the real wait store as epoch milliseconds', async t => {
  const { rootDir, hqRoot } = scratch(t);
  const launches = ['lrq_real-a', 'lrq_real-b', 'lrq_real-c'];
  charge(rootDir, launches);
  for (const launch of launches) stop(hqRoot, launch, 'merge-refused');
  const pages = [];
  const observeWaitImpl = args => observeClosureWait({ ...args, pageImpl: async message => { pages.push(message); } });
  for (const now of [at(20), new Date(at(21))]) {
    const result = await escalateClosureBudget({ result: { nextAction: R07 },
      rootDir, hqRoot, ...identity, now, observeWaitImpl });
    assert.equal(result.inconclusiveExhaustion.realAttempts, 3);
    assert.equal(result.boundedWait.startedAt, Date.parse(at(20)));
  }
  assert.equal(pages.length, 1);
  assert.match(pages[0], /real closer attempts spent the budget/);
});

test('the page distinguishes an unreadable charge ledger and a thrown refund check', async t => {
  const { rootDir, hqRoot } = scratch(t);
  for (const [refundInconclusiveImpl, reason] of [
    [undefined, 'ledger-unavailable'],
    [() => { throw new Error('fixture refund failure'); }, 'refund-check-failed:fixture refund failure'],
  ]) {
    const pages = [];
    const result = await escalateClosureBudget({ result: { nextAction: R07 },
      rootDir, hqRoot, ...identity, now: at(20), refundInconclusiveImpl,
      observeWaitImpl: async options => { pages.push(options.reason); return {}; } });
    assert.equal(result.inconclusiveExhaustion.reason, reason);
    assert.ok(pages[0]?.includes(`refund check could not confirm the spent budget (${reason})`), pages[0]);
  }
});

for (const [label, now] of [
  ['an unparseable string', 'invalid-clock'],
  ['null', null],
  ['false', false],
  ['true', true],
  ['an array', [at(20)]],
  ['an object', { valueOf: () => Date.parse(at(20)) }],
]) {
  test(`${label} as a replay clock leaves the ledger and retries intact and pages for the spent budget`, async t => {
    const { rootDir, hqRoot } = scratch(t);
    const launches = ['lrq_a', 'lrq_b', 'lrq_c'];
    charge(rootDir, launches);
    for (const launch of launches) stop(hqRoot, launch, 'needs-rebase-repair');
    recordCloserInconclusiveRetry(rootDir, identity,
      { headSha: HEAD, launchRequestId: 'lrq_prior', reason: 'needs-rebase-repair', now: at(19) });
    assert.equal(capOf(rootDir).capExhausted, true);
    const ledger = readHammerRetryCapLedger(rootDir, identity);
    const retries = readCloserInconclusiveRetries(rootDir, identity);
    const options = { rootDir, hqRoot, ...identity, now };
    const pages = [];
    const observeWaitImpl = args => observeClosureWait({ ...args, pageImpl: async message => { pages.push(message); } });

    const result = await escalateClosureBudget({ ...options, result: { nextAction: R07 }, observeWaitImpl });
    assert.equal(result.reason, 'closure-retry-exhausted');
    assert.equal(result.needsOperator, true);
    assert.equal(result.closureTerminal.owner, 'operator');
    assert.deepEqual(result.inconclusiveExhaustion, { recovered: false, reason: 'invalid-now' });
    assert.equal(pages.length, 1);
    assert.match(pages[0], /invalid replay timestamp/);
    assert.ok(Number.isFinite(result.boundedWait.startedAt));
    assert.deepEqual(refundInconclusiveExhaustion(options), result.inconclusiveExhaustion);
    assert.deepEqual(readHammerRetryCapLedger(rootDir, identity), ledger);
    assert.deepEqual(readCloserInconclusiveRetries(rootDir, identity), retries);
  });
}

test('genuine PR-attributed closer failures still exhaust the budget and publish a typed terminal state', async t => {
  const { rootDir, hqRoot } = scratch(t);
  charge(rootDir, ['lrq_real_1', 'lrq_real_2', 'lrq_mixed']);
  stop(hqRoot, 'lrq_real_1', 'merge-refused');
  stop(hqRoot, 'lrq_real_2', 'predicate-not-eligible');
  // A world refusal anywhere in a launch makes the whole launch an adjudication.
  const env = { HAM_HQ_ROOT: hqRoot, HAM_REPO: REPO, HAM_PR_NUMBER: String(PR),
    HAM_TARGET_REMEDIATION_SHA: HEAD, HQ_LAUNCH_REQUEST_ID: 'lrq_mixed' };
  recordHammerEarlyFailure('needs-rebase-repair', { env });
  // The closer determines that safe resolution requires a prohibited edit.
  recordHammerEarlyFailure('conflict-semantic-unsafe', { env, final: true });
  const audit = readAmaAuditEntry(hqRoot, REPO, PR, HEAD);
  assert.equal(audit.status, 'failed-without-merge');
  assert.equal(audit.attempts.at(-1).reason, 'conflict-semantic-unsafe');
  assert.equal(audit.attempts.at(-1).stopOrigin, 'world');
  const pages = [];
  for (let tick = 0; tick < 3; tick++) {
    const result = await escalateClosureBudget({ result: { reason: 'closure-decision-mismatch', nextAction: R07 },
      rootDir, hqRoot, ...identity, now: Date.parse(at(20 + tick)),
      observeWaitImpl: async options => { pages.push(options); return { paged: pages.length === 1 }; } });
    assert.equal(result.needsOperator, true);
    assert.equal(result.reason, 'closure-retry-exhausted', 'a named terminal state, never a repeating mismatch');
    assert.deepEqual([result.closureTerminal.state, result.closureTerminal.owner, result.closureTerminal.realAttempts],
      ['closure-retry-exhausted', 'operator', 3]);
    assert.match(result.closureTerminal.recommendedAction, /operator re-drive/);
  }
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, 3, 'real charges stay spent');
  assert.equal(capOf(rootDir).capExhausted, true);
  assert.ok(pages.every(page => page.waitClass === 'closure-retry-exhausted' && page.immediate === true));
});

test('one fault among real charges is refunded on its own, leaving the real budget accounting intact', t => {
  const { rootDir, hqRoot } = scratch(t);
  charge(rootDir, ['lrq_real', 'lrq_fault']);
  stop(hqRoot, 'lrq_real', 'merge-refused');
  stop(hqRoot, 'lrq_fault', 'predicate-verdict-unavailable');
  const result = refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: Date.parse(at(20)) });
  assert.deepEqual([result.reason, result.refunded, result.realAttempts], ['fault-charges-refunded', 1, 1]);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, 1);
  assert.equal(capOf(rootDir).capExhausted, false, 'one real attempt leaves one closer');
});

test('a charge with no audit, or an unreadable audit, is real', t => {
  const { rootDir, hqRoot } = scratch(t);
  charge(rootDir, ['lrq_silent']);
  assert.equal(refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: Date.parse(at(20)) }).reason,
    'real-attempts-spent-budget');
  assert.equal(refundInconclusiveExhaustion({ rootDir, hqRoot, ...identity, now: Date.parse(at(20)),
    readAuditImpl: () => { throw new Error('unreadable'); } }).reason, 'real-attempts-spent-budget');
});

test('a closer the pipeline superseded before it booted is refunded and named in the owner record', async t => {
  const { rootDir } = scratch(t);
  charge(rootDir, ['lrq_superseded']);
  const statuses = ['admitted', 'admitted', 'canceled'];
  const result = await supersedeNotBootedCloser({ rootDir, repo: REPO, prNumber: PR, headSha: HEAD,
    reviewedHeadSha: HEAD, launchRequestId: 'lrq_superseded', hqPath: 'hq', retryDelaysMs: [],
    logger: { log() {}, warn() {} }, now: () => at(30),
    readLaunchImpl: async () => {
      const status = statuses.shift() || 'canceled';
      return { state: 'complete', value: { terminal: status === 'canceled', effectiveLaunch: { status } } };
    },
    cancelImpl: async () => ({ ok: true }),
    updateDispatchRecordImpl: (root, id, mutate) => mutate({ launchRequestId: 'lrq_superseded' }),
    readLeaseImpl: () => null });
  assert.equal(result.superseded, true);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).attemptCount, 0);
  const record = readCloserInconclusiveRetries(rootDir, identity);
  assert.equal(record.heads[HEAD].launches[0].launchRequestId, 'lrq_superseded');
  assert.equal(record.heads[HEAD].reason, 'superseded-by-clean-exact-head-review');
});

// ── The zero-finding path is not shadowed by an exhausted closer ────────────
const OBSERVED = at(40);
const complete = value => ({ state: 'complete', value, provenance: { sourceRef: 'synthetic' } });
function snapshot({ hammerCap, reviews = {}, launch = null, execution = null } = {}) {
  const values = {
    pr: { headSha: HEAD, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: [] },
    checks: { conclusion: 'SUCCESS' },
    // The review posted before every closer attempt.
    reviews: { verdict: 'approved', headSha: HEAD, blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0, attestation: 'valid', postedAt: at(0), ...reviews },
    remediation: { roundsLeft: false, completedRounds: 1 },
    launches: { closer: launch ? { headSha: HEAD, launchRequestId: 'lrq_prior', ...launch,
      probe: { ok: true, row: { launch_request_id: 'lrq_prior', status: launch.status }, retryChain: [] } } : null },
    leases: { closer: null },
    controls: {},
    policy: { strictMode: true, autonomousMergeExecutionEnabled: true, hammerCap },
    progress: execution ? { daemonExecution: execution } : {},
  };
  return { subjectKey: `${REPO}#${PR}`, head: HEAD, passId: 'pass-1', generation: 1, observedAt: OBSERVED,
    anchors: { firstActionableAt: OBSERVED },
    observations: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, complete(value)])) };
}
const pick = decision => [decision.row, decision.action, decision.actor, decision.reason];

test('a zero-finding exact-head CLEAN PR with an exhausted closer budget goes to the daemon, whenever the review posted', () => {
  for (const hammerCap of [
    { headSha: HEAD, retryExhausted: true, recordedAt: at(30) },
    { headSha: HEAD, lifetimeExhausted: true, recordedAt: at(30) },
    { headSha: HEAD, retryExhausted: true, recordedAt: null },
  ]) {
    const decision = nextAction(snapshot({ hammerCap }));
    assert.deepEqual(pick(decision), ['R15-daemon', 'daemon-merge', 'daemon', 'clean-exact-head']);
    assert.ok(decision.evidenceRefs.includes('budget-superseded-by-zero-finding-review'));
  }
});

test('an exhausted budget still holds a review with any finding, an unknown count, a stale head or red CI', () => {
  const hammerCap = { headSha: HEAD, retryExhausted: true, recordedAt: at(30) };
  for (const reviews of [{ nonBlockingFindingCount: 1, verdict: 'comment-only' }, { blockingFindingCount: 1 },
    { nonBlockingFindingState: 'unknown' }, { headSha: PUSHED }]) {
    assert.equal(nextAction(snapshot({ hammerCap, reviews })).reason, 'retry-exhausted', JSON.stringify(reviews));
  }
});

test('a daemon that refused this head for accountability is not reselected once its bounded retries are spent: the budget executor owns it', () => {
  const execution = { headSha: HEAD, reason: 'worker-identity-unresolved', reasons: ['worker-observation-inconclusive'] };
  const capped = { hammerCap: { headSha: HEAD, retryExhausted: true, recordedAt: at(30) } };
  // DAEMONLANEBUSY-01: the first identity decline is a daemon retry...
  const retried = nextAction(snapshot({ ...capped, execution }));
  assert.deepEqual([retried.row, retried.actor, retried.reason], ['R15-daemon', 'daemon', 'clean-exact-head']);
  // ...and a repeated one still fails closed to the budget stop.
  const decision = nextAction(snapshot({ ...capped, execution: { ...execution, nonGateRetries: 3 } }));
  assert.deepEqual([decision.row, decision.actor, decision.reason], ['R07-stop', 'closure-recovery', 'retry-exhausted']);
});


// ── End to end through the closure orchestration ────────────────────────────
import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { hasHammerDispatchIntent } from '../src/ama/closure-next-action.mjs';
import { dispatchReadTransport } from '../src/dispatch-read-client.mjs';
import { resolveGateStatusContext } from '../src/adversarial-gate-context.mjs';

const CLEAN_BODY = ['## Summary', 'Fixture change.', '', '## Blocking issues', '- None.', '',
  '## Non-blocking issues', '- None.', '', '## Verdict', 'Comment only'].join('\n');
const FINDING_BODY = ['## Summary', 'Fixture change.', '', '## Blocking issues', '- None.', '',
  '## Non-blocking issues', '- **Ambiguous timestamp**', '  - **Problem:** unclear zone.', '',
  '## Verdict', 'Comment only'].join('\n');

function closure(t, rootDir, { body, calls }) {
  t.mock.method(dispatchReadTransport, 'lookup', async selector => ({ schema_version: 1,
    observation: selector.observation, status: 'not_found', items: [], complete: true, next_offset: null,
    scope_complete: false, mutation_authority: false, roots: [], retry_edges: [] }));
  return {
    rootDir,
    reviewStateRow: { repo: REPO, pr_number: PR, pr_state: 'open', review_status: 'posted',
      last_verdict: 'Comment only', risk_class: 'low', remediation_pending: 0, reviewer: 'codex',
      reviewer_head_sha: HEAD, review_body: body, posted_at: at(0) },
    dispatchJob: {},
    candidate: { headSha: HEAD, riskClass: 'low', prAuthor: 'fixture-worker', prState: 'open',
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', isDraft: false,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'repo-guards', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [resolveGateStatusContext(process.env)] } },
    labelNames: [], operatorApprovalEvent: null, adversarialMergeRequestedEvent: null,
    repoPath: REPO, prNumber: PR, currentRevisionRef: HEAD, logger: { log() {}, info() {}, warn() {}, error() {} },
    now: () => Date.parse(OBSERVED),
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true }) }),
    resolveAmaHammerDispatchModeImpl: () => 'inline',
    fetchLatestHeadReviewBodiesImpl: async () => [body],
    resolveHeadCloserCommitSuppressionImpl: async () => ({ suppressed: false, reason: 'not-closer-commit' }),
    fetchMergedProtectiveDependentsImpl: async () => [],
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    probeClosureOwnershipImpl: async () => ({ owned: false, uncertain: false, launchIds: [] }),
    observeClosureWaitImpl: async () => ({ paged: false }),
    maybeDispatchAmaCloserImpl: async () => { calls.hammer.push('dispatch'); return { dispatched: false, reason: 'fixture' }; },
    runDaemonCleanMergeAttemptImpl: async args => {
      calls.daemon.push(args.sharedNextAction?.decision);
      return { disposition: 'merged', reason: 'merged', remoteMergedConfirmed: true, mergedAt: OBSERVED };
    },
  };
}

test('end to end: an exhausted closer budget on a zero-finding exact-head CLEAN PR, and the daemon merges', async t => {
  const { rootDir } = scratch(t);
  // Two real closer charges after the review posted spend this head's budget.
  ['lrq_spent_1', 'lrq_spent_2'].forEach((launchRequestId, index) => recordHammerRetryDispatch(rootDir, identity,
    { jobKey: HEAD, headSha: HEAD, launchRequestId, now: at(10 + index) }));
  assert.equal(capOf(rootDir).capExhausted, true);
  const calls = { daemon: [], hammer: [] };
  const result = await maybeDispatchAmaClosureFor(closure(t, rootDir, { body: CLEAN_BODY, calls }));
  assert.equal(calls.daemon.length, 1, 'the daemon clean merge ran');
  assert.equal(calls.daemon[0].action, 'daemon-merge');
  assert.ok(calls.daemon[0].evidenceRefs.includes('budget-superseded-by-zero-finding-review'));
  assert.equal(result.reason, 'daemon-merged');
  assert.deepEqual(calls.hammer, []);
});

test('end to end: the same exhausted budget with one non-blocking finding stays with the budget executor', async t => {
  const { rootDir } = scratch(t);
  ['lrq_spent_1', 'lrq_spent_2'].forEach((launchRequestId, index) => recordHammerRetryDispatch(rootDir, identity,
    { jobKey: HEAD, headSha: HEAD, launchRequestId, now: at(10 + index) }));
  const calls = { daemon: [], hammer: [] };
  const result = await maybeDispatchAmaClosureFor(closure(t, rootDir, { body: FINDING_BODY, calls }));
  assert.deepEqual(calls.daemon, []);
  assert.equal(result.nextAction?.reason, 'retry-exhausted');
  assert.equal(result.reason, 'closure-retry-exhausted');
  assert.equal(result.closureTerminal?.owner, 'operator');
});

test('a stranded conflicting head refunds the #12095 audit shape and dispatches one ordinary closer on the next pass', async t => {
  const { rootDir, hqRoot } = scratch(t);
  const launches = ['lrq_0cc5ede2', 'lrq_a8c65fa0', 'lrq_7d625c84'];
  const reasons = ['needs-rebase-repair', 'canonical-validation-deferred', 'needs-rebase-repair'];
  charge(rootDir, launches);
  for (const [index, reason] of reasons.entries()) {
    const rebase = reason === 'needs-rebase-repair';
    const now = at(10 + index);
    appendAmaAuditAttempt({ hqRoot, ...identity, headSha: HEAD, now,
      metadata: { closureAuthority: 'ham-terminal-remediation' },
      attempt: { reason, launchRequestId: launches[index], outcome: 'deferred', attemptPhase: 'hammer-early-exit',
        stopOrigin: rebase ? 'world' : 'infrastructure',
        continuation: { kind: 'redrive', owner: rebase ? 'closure-sweep' : 'watcher',
          headSha: HEAD, notBefore: now, lease: 'fresh' } } });
  }
  assert.equal(capOf(rootDir).capExhausted, true);
  const calls = { daemon: [], hammer: [] };
  const options = closure(t, rootDir, { body: FINDING_BODY, calls });
  Object.assign(options.candidate, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
  options.env = { HQ_ROOT: hqRoot };
  options.observeClosureWaitImpl = noPage;
  options.now = () => Date.parse(at(600));
  options.maybeDispatchAmaCloserImpl = async ({ sharedNextAction }) => {
    if (!hasHammerDispatchIntent(sharedNextAction, { ...identity, headSha: HEAD })) {
      return { dispatched: false, reason: 'closure-decision-mismatch' };
    }
    calls.hammer.push('dispatch');
    return { dispatched: true, launchRequestId: 'lrq_rearmed' };
  };

  const first = await maybeDispatchAmaClosureFor(options);
  assert.equal(first.reason, 'closure-budget-refunded');
  assert.equal(first.needsOperator, false);
  assert.equal(first.inconclusiveExhaustion.refunded, 3);
  assert.deepEqual(calls.hammer, []);
  const retries = readCloserInconclusiveRetries(rootDir, identity);
  assert.equal(retries.heads[HEAD].attempt, 3);
  assert.equal(evaluateCloserInconclusiveRetryGate(retries, { headSha: HEAD, now: at(601) }).wait, false);

  options.now = () => Date.parse(at(601));
  const second = await maybeDispatchAmaClosureFor(options);
  assert.equal(second.nextAction?.action, 'hammer');
  assert.equal(second.dispatched, true);
  assert.deepEqual(calls.hammer, ['dispatch']);
  assert.deepEqual(calls.daemon, []);
});
