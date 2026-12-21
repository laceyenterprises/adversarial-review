// BUDGETPARK-01 replay (2026-12-08, agent-os#12262 head 214efb9c): a clean,
// zero-finding review on a CONFLICTING head whose hammer budget is spent.
//
// The selector reads R07-stop (`closure-recovery`, intent `reconcile`). The
// background hammer launch gate accepts only a hammer dispatch or the R04
// reconciliation, so every 30 s pass logged `closure-decision-mismatch` with no
// payload. These tests drive the REAL orchestration and the REAL closer (only
// external I/O is stubbed) through that incident round.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';

import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { createAmaHammerBackgroundQueue } from '../src/ama-hammer-background-dispatch.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { maybeDispatchAmaCloser } from './helpers/closer-dispatch-fixture.mjs';
import { evaluateHammerRetryCap, markHammerRetryCapExhausted, readHammerRetryCapLedger, recordHammerRetryDispatch } from '../src/ama/hammer-retry-cap.mjs';

const REPO = 'laceyenterprises/agent-os';
const PR = 12262;
const HEAD = '214efb9c'.padEnd(40, '0');
const CLEAN_BODY = '## Summary\nLooks fine.\n\n## Verdict\nApproved\n\n## Blocking Issues\n\n- None.\n\n## Non-blocking Issues\n\n- None.';
const identity = { repo: REPO, prNumber: PR };

function incident(t, spent = 3) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'budgetpark-01-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  for (let i = 0; i < spent; i++) {
    recordHammerRetryDispatch(rootDir, identity, { jobKey: HEAD, headSha: HEAD,
      launchRequestId: `lrq_spent_${i}`, now: new Date(Date.UTC(2026, 11, 8, 0, i)).toISOString() });
  }
  const queue = createAmaHammerBackgroundQueue({ maxConcurrent: 1 });
  const logs = [];
  const execCalls = [];
  const closerResults = [];
  const args = {
    rootDir, repoPath: REPO, prNumber: PR, currentRevisionRef: HEAD,
    reviewStateRow: { repo: REPO, pr_number: PR, pr_state: 'open', review_status: 'posted',
      last_verdict: 'Approved', risk_class: 'medium', remediation_pending: 0, reviewer: 'claude',
      reviewer_login: 'claude-reviewer-lacey', reviewer_head_sha: HEAD, revision_ref: HEAD,
      posted_at: '2026-12-07T23:50:00.000Z', review_body: CLEAN_BODY },
    dispatchJob: {},
    candidate: { headSha: HEAD, riskClass: 'medium', prAuthor: 'claude-code-worker', prState: 'open',
      mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', isDraft: false,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: [] } },
    labelNames: [], operatorApprovalEvent: null, adversarialMergeRequestedEvent: null,
    logger: { log: line => logs.push(line), info: line => logs.push(line), warn: line => logs.push(line) },
    fetchLatestHeadReviewBodiesImpl: async () => [CLEAN_BODY],
    fetchCurrentPrStateImpl: async () => ({ state: 'OPEN', headSha: HEAD, isDraft: false, mergeable: 'CONFLICTING' }),
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true, workerClass: 'hammer', mergeMethod: 'squash',
      eligibility: { riskClasses: ['low', 'medium'], highRiskRequiresTwoKey: false }, branchProtection: { required: false } }),
      get: (_key, fallback) => fallback }),
    resolveAmaHammerDispatchModeImpl: () => 'background', amaHammerBackgroundQueueImpl: () => queue,
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'not-eligible' }),
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    mergeabilitySampleDelayMs: 0,
    maybeDispatchAmaCloserImpl: async payload => {
      const result = await maybeDispatchAmaCloser({ ...payload,
        dispatchContext: { ...payload.dispatchContext, rootDir, hqRoot: path.join(rootDir, 'hq-root'),
          hqOwnerUser: userInfo().username, currentUser: userInfo().username },
        execFileImpl: async (cmd, argv) => { execCalls.push({ cmd, argv }); return { stdout: '{}', stderr: '' }; },
        readTemplateImpl: () => 'hammer prompt', writeFileImpl: () => {}, logger: { log() {}, warn() {}, info() {} } });
      closerResults.push(result);
      return result;
    },
  };
  return { rootDir, queue, logs, execCalls, closerResults, args };
}

// BUDGETPARK-03: the ledger is NOT suppressed (only the closer writes that, and
// it never runs for an R07-stop). The selector's own R07-stop decision parks.
test('replay #12262 214efb9c: an unsuppressed spent budget parks on the first pass, pages once, never reaches the queue', async t => {
  const f = incident(t);
  const ledger = evaluateHammerRetryCap(readHammerRetryCapLedger(f.rootDir, identity), { jobKey: HEAD, headSha: HEAD });
  assert.deepEqual([ledger.capExhausted, ledger.alreadySuppressed, ledger.lifetimeAlreadySuppressed], [true, false, false]);
  const pages = [];
  f.args.observeClosureWaitImpl = options => observeClosureWait({ ...options,
    pageImpl: async (message, metadata) => { pages.push({ message, metadata }); } });

  const result = await maybeDispatchAmaClosureFor(f.args);
  const later = await maybeDispatchAmaClosureFor(f.args);
  await f.queue.drain();
  assert.equal(later.reason, result.reason);

  assert.equal(result.nextAction.row, 'R07-stop');
  assert.ok(result.nextAction.evidenceRefs.includes('supersession-not-fired:reselected:R10-conflict:conflict-rebase'),
    'the incident round: a clean review on a conflicting head re-selects the spent hammer row');
  assert.equal(result.reason, 'closure-retry-exhausted');
  assert.equal(result.needsOperator, true);
  assert.equal(result.dispatched, false);
  assert.equal(f.logs.some(line => /closure-decision-mismatch|background dispatch settled/.test(line)), false);
  assert.equal(f.queue.snapshot().running, 0);
  assert.equal(f.closerResults.length, 0);
  assert.equal(f.execCalls.length, 0, 'no hammer launches');
  assert.equal(pages.length, 1, 'escalateClosureBudget pages once for the exhausted head');
  assert.equal(pages[0].metadata.dedupKey, `hamclose:${REPO}:${PR}:${HEAD}:closure-retry-exhausted`);
});

// A non-R07 decision still goes to the background hammer queue.
test('a conflicting head with budget left still reaches the background hammer queue', async t => {
  const f = incident(t, 0);
  const result = await maybeDispatchAmaClosureFor(f.args);
  await f.queue.drain();
  assert.notEqual(result.nextAction?.row, 'R07-stop');
  assert.ok(f.logs.some(line => /background dispatch settled/.test(line)), 'the queue was asked');
});

// The closer's one-shot suppression has already run: the spent budget is a
// named terminal state, not a decision the launch gate is asked to launch.
for (const lifetime of [false, true]) {
  test(`replay #12262: an already-suppressed ${lifetime ? 'lifetime' : 'retry'} budget parks once and never reaches the launch gate`, async t => {
    const f = incident(t);
    markHammerRetryCapExhausted(f.rootDir, identity, { jobKey: HEAD, headSha: HEAD, attemptCount: 3, alertEmitted: true,
      lifetime, now: '2026-12-08T00:10:00.000Z' });
    const ledger = evaluateHammerRetryCap(readHammerRetryCapLedger(f.rootDir, identity), { jobKey: HEAD, headSha: HEAD });
    assert.equal(lifetime ? ledger.lifetimeAlreadySuppressed : ledger.alreadySuppressed, true);
    const pages = [];
    f.args.observeClosureWaitImpl = async options => { pages.push(options); return { paged: pages.length === 1 }; };

    const results = [];
    for (let pass = 0; pass < 3; pass++) results.push(await maybeDispatchAmaClosureFor(f.args));
    await f.queue.drain();

    for (const result of results) {
      assert.equal(result.reason, lifetime ? 'closure-lifetime-exhausted' : 'closure-retry-exhausted');
      assert.equal(result.needsOperator, true);
      assert.equal(result.nextAction.row, 'R07-stop');
      assert.equal(result.dispatched, false);
    }
    assert.equal(f.logs.some(line => /closure-decision-mismatch|background dispatch settled/.test(line)), false,
      'the background hammer queue is never asked to launch the R07 decision');
    assert.equal(f.queue.snapshot().running, 0);
    assert.equal(f.closerResults.length, 0);
    assert.equal(f.execCalls.length, 0);
    assert.ok(pages.length >= 1 && pages.every(page => page.waitClass === results[0].reason && page.immediate === true && page.headSha === HEAD),
      'escalateClosureBudget still reports the spent budget on the exhausted head');
  });
}
