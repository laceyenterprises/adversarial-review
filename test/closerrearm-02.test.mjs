// CLOSERREARM-02: a closure lifetime spent under older closer revisions gets one
// bounded re-arm per (PR, revision). Synthetic store and fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { writeAmaAuditEntry } from '../src/ama/audit.mjs';
import { hasHammerDispatchIntent } from '../src/ama/closure-next-action.mjs';
import { escalateClosureBudget, CLOSURE_BUDGET_NEXT_ACTION, CLOSURE_LIFETIME_NEXT_ACTION } from '../src/ama/closure-budget-escalation.mjs';
import { REVIEW_SERVICE_REVISION } from '../src/review-service-revision.mjs';
import './helpers/rate-limit-state-isolation.mjs';
import * as retryCap from '../src/ama/hammer-retry-cap.mjs';

const { HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES, evaluateHammerRetryCap, readHammerRetryCapLedger,
  rearmClosureOnCloserRevision, recordHammerRetryDispatch, updateHammerRetryCapLedger } = retryCap;
const closerRevisionLifetimeRearmKey = revision => retryCap.closerRevisionLifetimeRearmKey(revision);
// Until the lifetime grant exists, the pass-level repro runs the existing per-head grant alone.
const rearmCloserRevisionBudgets = (...args) => (retryCap.rearmCloserRevisionBudgets || rearmClosureOnCloserRevision)(...args);

const HEAD = 'c'.repeat(40);
const OTHER_HEAD = 'd'.repeat(40);
const REVISION_A = `git:${'1'.repeat(40)}`;
const REVISION_B = `git:${'2'.repeat(40)}`;
const REVISION_C = `git:${'3'.repeat(40)}`;
const identity = { repo: 'fixture/lifetime-rearm', prNumber: 78 };
const at = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const LIFETIME = HAMMER_RETRY_CAP_LIFETIME_TOTAL_DISPATCHES;

function scratch(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'closerrearm-02-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}
const charge = (rootDir, launchRequestId, closerRevision, minute, extra = {}) => recordHammerRetryDispatch(rootDir,
  identity, { jobKey: HEAD, headSha: HEAD, launchRequestId, closerRevision, now: at(minute), ...extra });
function spendLifetime(rootDir, closerRevision, { count = LIFETIME } = {}) {
  for (let i = 0; i < count; i++) charge(rootDir, `lrq_life_${i}`, closerRevision, 1 + i);
}
const cap = (rootDir, closerRevision, extra = {}) => evaluateHammerRetryCap(
  readHammerRetryCapLedger(rootDir, identity), { jobKey: HEAD, headSha: HEAD, closerRevision, ...extra });
const grant = (rootDir, closerRevision, extra = {}) => rearmCloserRevisionBudgets(rootDir, identity,
  { jobKey: HEAD, headSha: HEAD, closerRevision, now: at(30), ...extra });
const receipts = rootDir => readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms || {};

test('lifetime spent under A: the running revision B gets one attempt, charged under B', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  assert.equal(cap(rootDir, REVISION_B).lifetimeCapExhausted, true, 'fixture: lifetime spent');
  // The per-head grant still refuses at the lifetime ceiling; only the lifetime grant lifts it.
  assert.deepEqual(rearmClosureOnCloserRevision(rootDir, identity,
    { jobKey: HEAD, headSha: HEAD, closerRevision: REVISION_B }), { granted: false, reason: 'lifetime-ceiling-reached' });

  assert.deepEqual(grant(rootDir, REVISION_B), { granted: true, reason: 'closer-revision-changed' });
  const key = closerRevisionLifetimeRearmKey(REVISION_B);
  assert.equal(receipts(rootDir)[key].state, 'pending');
  assert.equal(receipts(rootDir)[key].scope, 'lifetime');
  assert.deepEqual(receipts(rootDir)[key].spentRevisions, [REVISION_A]);
  const decision = cap(rootDir, REVISION_B);
  assert.equal(decision.lifetimeCapExhausted, false);
  assert.equal(decision.capExhausted, false);
  assert.equal(decision.closerRevisionLifetimeRearmApplied, true);
  assert.equal(decision.closerRevisionRearmApplied, true, 'consumers that ask about any revision grant see it');
  assert.equal(cap(rootDir, REVISION_A).lifetimeCapExhausted, true, 'the grant is for revision B only');
  assert.equal(cap(rootDir, REVISION_C).capExhausted, true);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });

  charge(rootDir, 'lrq_lifetime_rearmed', REVISION_B, 31);
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(ledger.closerRevisionRearms[key].state, 'consumed');
  assert.equal(ledger.closerRevisionRearms[key].launchRequestId, 'lrq_lifetime_rearmed');
  assert.equal(ledger.lifetimeAttemptCount, LIFETIME + 1, 'the attempt is charged like any other');
  assert.equal(ledger.dispatchCharges.lrq_lifetime_rearmed.closerRevision, REVISION_B);
  const after = cap(rootDir, REVISION_B);
  assert.equal(after.lifetimeCapExhausted, true, 'exactly one attempt');
  assert.equal(after.capExhausted, true);
});

test('a second re-arm for the same revision never happens, on any head', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  charge(rootDir, 'lrq_lifetime_rearmed', REVISION_B, 31);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });
  assert.deepEqual(grant(rootDir, REVISION_B, { headSha: OTHER_HEAD, jobKey: OTHER_HEAD }),
    { granted: false, reason: 'already-rearmed' });
  assert.equal(Object.keys(receipts(rootDir)).length, 1);
});

test('same revision as a counted charge, an unspent lifetime and an absent ledger grant nothing', t => {
  const same = scratch(t);
  spendLifetime(same, REVISION_A);
  assert.deepEqual(grant(same, REVISION_A), { granted: false, reason: 'same-revision' });
  const mixedRevisions = scratch(t);
  charge(mixedRevisions, 'lrq_old', REVISION_A, 1);
  spendLifetime(mixedRevisions, REVISION_B, { count: LIFETIME - 1 });
  assert.deepEqual(grant(mixedRevisions, REVISION_B), { granted: false, reason: 'same-revision' });
  const unspent = scratch(t);
  spendLifetime(unspent, REVISION_A, { count: LIFETIME - 1 });
  assert.equal(receipts(unspent)[closerRevisionLifetimeRearmKey(REVISION_B)], undefined);
  assert.deepEqual(grant(scratch(t), REVISION_B), { granted: false, reason: 'no-series' });
});

test('any counted charge without a recorded revision re-arms nothing', t => {
  const allNull = scratch(t);
  spendLifetime(allNull, null);
  assert.deepEqual(grant(allNull, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
  const oneNull = scratch(t);
  charge(oneNull, 'lrq_legacy', null, 1);
  spendLifetime(oneNull, REVISION_A, { count: LIFETIME - 1 });
  assert.deepEqual(grant(oneNull, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
  // A charge counted by the lifetime that no longer exists as a record is equally unprovable.
  const missing = scratch(t);
  spendLifetime(missing, REVISION_A);
  updateHammerRetryCapLedger(missing, identity, ledger => { delete ledger.dispatchCharges.lrq_life_0; return ledger; });
  assert.deepEqual(grant(missing, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
  assert.equal(Object.keys(receipts(oneNull)).length, 0);
});

test('no re-arm under C when the B attempt ended on the same head', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  charge(rootDir, 'lrq_lifetime_rearmed', REVISION_B, 31);
  assert.equal(cap(rootDir, REVISION_C).lifetimeCapExhausted, true);
  assert.deepEqual(grant(rootDir, REVISION_C), { granted: false, reason: 'same-head' });
  assert.deepEqual(grant(rootDir, REVISION_C, { jobKey: OTHER_HEAD }), { granted: false, reason: 'same-head' });
  assert.equal(receipts(rootDir)[closerRevisionLifetimeRearmKey(REVISION_C)], undefined);
});

test('a newer revision replaces an unspent lifetime grant on the same head', t => {
  const rootDir = scratch(t);
  charge(rootDir, 'lrq_refunded', REVISION_B, 0);
  assert.equal(retryCap.refundCloserSelfError(rootDir, identity, {
    jobKey: HEAD, headSha: HEAD, launchRequestId: 'lrq_refunded', now: at(1),
  }).refunded, true);
  spendLifetime(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  assert.equal(grant(rootDir, REVISION_C).granted, true);
  const prior = receipts(rootDir)[closerRevisionLifetimeRearmKey(REVISION_B)];
  assert.deepEqual([prior.state, prior.supersededBy, prior.supersededAt], ['superseded', REVISION_C, at(30)]);
  assert.equal(cap(rootDir, REVISION_B).capExhausted, true);
  assert.equal(cap(rootDir, REVISION_C).capExhausted, false);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });
});

test('a recovered late charge binds the original and actual dispatch heads after supersession', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  grant(rootDir, REVISION_B);
  grant(rootDir, REVISION_C);
  assert.equal(cap(rootDir, REVISION_C).closerRevisionLifetimeRearmApplied, true);
  const key = closerRevisionLifetimeRearmKey(REVISION_B);
  const dispatch = { headSha: OTHER_HEAD, dispatchKey: 'fixture-late-charge' };
  charge(rootDir, 'lrq_late', REVISION_B, 31, dispatch);
  charge(rootDir, 'lrq_late', REVISION_B, 32, dispatch);
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(ledger.lifetimeAttemptCount, LIFETIME + 1);
  assert.deepEqual([ledger.closerRevisionRearms[key].state, ledger.closerRevisionRearms[key].consumedHeadSha,
    ledger.closerRevisionRearms[key].consumedAt], ['consumed', OTHER_HEAD, at(31)]);
  const nextRevision = `git:${'4'.repeat(40)}`;
  for (const headSha of [HEAD, OTHER_HEAD]) {
    assert.equal(cap(rootDir, REVISION_C, { headSha }).lifetimeCapExhausted, true);
    assert.deepEqual(grant(rootDir, nextRevision, { headSha }), { granted: false, reason: 'same-head' });
  }
  assert.equal(cap(rootDir, REVISION_C, { headSha: 'e'.repeat(40) }).closerRevisionLifetimeRearmApplied, true);

  // Simulate a ledger written by the old recovery path.
  updateHammerRetryCapLedger(rootDir, identity, current => {
    const { consumedHeadSha, consumedAt, launchRequestId, dispatchKey, ...receipt } = current.closerRevisionRearms[key];
    current.closerRevisionRearms[key] = { ...receipt, state: 'superseded' };
    return current;
  });
  assert.equal(cap(rootDir, REVISION_C, { headSha: OTHER_HEAD }).lifetimeCapExhausted, true);
  assert.deepEqual(grant(rootDir, nextRevision, { headSha: OTHER_HEAD }), { granted: false, reason: 'same-head' });
});

test('a confirmed charge consumes its lifetime grant even when the cap no longer binds', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  const key = closerRevisionLifetimeRearmKey(REVISION_B);
  charge(rootDir, 'lrq_ordinary', REVISION_B, 31, { lifetimeDispatchCeiling: LIFETIME + 2 });
  assert.equal(receipts(rootDir)[key].state, 'consumed');
  // Pre-fix ledgers could persist a pending grant beside a charge by the same revision.
  updateHammerRetryCapLedger(rootDir, identity, ledger => {
    ledger.closerRevisionRearms[key].state = 'pending';
    return ledger;
  });
  assert.equal(cap(rootDir, REVISION_B).lifetimeCapExhausted, true);
});

test('a null charge entry cannot prove lifetime spend provenance', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  updateHammerRetryCapLedger(rootDir, identity, ledger => {
    ledger.dispatchCharges.lrq_life_0 = null;
    return ledger;
  });
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
});

test('a head change lets a later revision re-arm once more', t => {
  // The attempt moved the PR head; the reviewed head (series key) stays or advances.
  for (const jobKey of [HEAD, OTHER_HEAD]) {
    const rearmed = scratch(t);
    spendLifetime(rearmed, REVISION_A);
    grant(rearmed, REVISION_B);
    charge(rearmed, 'lrq_lifetime_rearmed', REVISION_B, 31);
    assert.deepEqual(grant(rearmed, REVISION_C, { headSha: OTHER_HEAD, jobKey }),
      { granted: true, reason: 'closer-revision-changed' }, jobKey);
    const receipt = receipts(rearmed)[closerRevisionLifetimeRearmKey(REVISION_C)];
    assert.deepEqual([receipt.state, receipt.headSha, receipt.spentRevisions],
      ['pending', OTHER_HEAD, [REVISION_A, REVISION_B]]);
    const decision = evaluateHammerRetryCap(readHammerRetryCapLedger(rearmed, identity),
      { jobKey, headSha: OTHER_HEAD, closerRevision: REVISION_C });
    assert.equal(decision.capExhausted, false);
    assert.equal(decision.lifetimeCapExhausted, false);
    assert.equal(receipts(rearmed)[closerRevisionLifetimeRearmKey(REVISION_B)].state, 'consumed');
  }
});

test('the lifetime grant never lifts a ceiling of zero or the per-head grant path', t => {
  const rootDir = scratch(t);
  spendLifetime(rootDir, REVISION_A);
  assert.deepEqual(grant(rootDir, REVISION_B, { lifetimeDispatchCeiling: 0 }),
    { granted: false, reason: 'lifetime-ceiling-reached' });
  assert.equal(receipts(rootDir)[closerRevisionLifetimeRearmKey(REVISION_B)], undefined);
});

// ── Through the closure orchestration (a pass, the next action, a rescue apply) ──
const PR_HEAD = 'a'.repeat(40);
const prIdentity = { repo: 'subject-lifetime-rearm', prNumber: 6, headSha: PR_HEAD };
const quiet = { log() {}, warn() {}, error() {} };
const FINDING = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Synthetic finding\n\n## Verdict\nComment only';

function closureFixture(t, { spentRevision, charges = LIFETIME }) {
  const rootDir = scratch(t);
  const effects = [], waits = [];
  writeAmaAuditEntry({ hqRoot: rootDir, repo: prIdentity.repo, prNumber: 6, headSha: PR_HEAD, now: at(0),
    attempt: { path: 'hammer', outcome: 'failed-without-merge', reason: 'targeted-validation-failed' } });
  for (let i = 0; i < charges; i++) recordHammerRetryDispatch(rootDir, { repo: prIdentity.repo, prNumber: 6 }, {
    jobKey: PR_HEAD, headSha: PR_HEAD, launchRequestId: `spent-lifetime-${i}`,
    closerRevision: Array.isArray(spentRevision) ? spentRevision[i] : spentRevision, now: at(1 + i) });
  const args = { rootDir, repoPath: prIdentity.repo, prNumber: 6, currentRevisionRef: PR_HEAD, env: { HQ_ROOT: rootDir },
    reviewStateRow: { repo: prIdentity.repo, pr_number: 6, pr_state: 'open', review_status: 'posted',
      reviewer: 'codex', reviewer_head_sha: PR_HEAD, review_body: FINDING, posted_at: at(0) },
    dispatchJob: { remediationStopCode: 'max-rounds-reached' }, labelNames: [],
    candidate: { headSha: PR_HEAD, prState: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
    now: () => Date.parse('2026-01-01T02:00:00.000Z'), logger: quiet,
    readHammerStopForHeadImpl: () => ({ headSha: PR_HEAD, predicate: 'targeted-validation-failed' }),
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true, strictNonBlockingRemediation: true }) }),
    fetchLatestHeadReviewBodiesImpl: async () => [FINDING],
    fetchMergedProtectiveDependentsImpl: async () => [],
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    observeClosureWaitImpl: async wait => { waits.push(wait); return { exhausted: true, retryAfterMs: 30_000 }; },
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken' }),
    maybeDispatchAmaCloserImpl: async ({ sharedNextAction }) => {
      effects.push(sharedNextAction);
      return { dispatched: true, reason: 'dispatched', launchRequestId: 'launch-lifetime-rearm' };
    } };
  return { rootDir, args, effects, waits };
}
const prLedger = rootDir => readHammerRetryCapLedger(rootDir, { repo: prIdentity.repo, prNumber: 6 });
const runtimeCap = rootDir => evaluateHammerRetryCap(prLedger(rootDir), { jobKey: PR_HEAD, headSha: PR_HEAD });

test('a pass over a lifetime spent under another revision dispatches one closer, once', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  const f = closureFixture(t, { spentRevision: REVISION_A });
  assert.equal(runtimeCap(f.rootDir).lifetimeCapExhausted, true, 'fixture: lifetime spent at revision A');
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.notEqual(result.reason, 'closure-lifetime-exhausted');
  assert.equal(f.effects.length, 1);
  assert.equal(hasHammerDispatchIntent(f.effects[0], prIdentity), true, 'the selected decision is the hammer dispatch');
  assert.notEqual(f.effects[0].decision.reason, 'lifetime-exhausted');
  assert.equal(f.waits.some(wait => wait.waitClass === 'closure-lifetime-exhausted'), false);
  assert.equal(prLedger(f.rootDir).closerRevisionRearms[closerRevisionLifetimeRearmKey(REVIEW_SERVICE_REVISION)].state, 'pending');

  recordHammerRetryDispatch(f.rootDir, { repo: prIdentity.repo, prNumber: 6 },
    { jobKey: PR_HEAD, headSha: PR_HEAD, launchRequestId: 'launch-lifetime-rearm', now: at(40) });
  const again = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(again.reason, 'closure-lifetime-exhausted', JSON.stringify(again));
  assert.equal(again.needsOperator, true);
  assert.equal(f.effects.length, 1, 'no second attempt for the same revision');
});

test('the next-action decision agrees: R07 lifetime-exhausted before the grant, a hammer dispatch with it', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  const spent = closureFixture(t, { spentRevision: REVIEW_SERVICE_REVISION });
  const parked = await maybeDispatchAmaClosureFor(spent.args);
  assert.equal(parked.reason, 'closure-lifetime-exhausted', JSON.stringify(parked));
  assert.equal(parked.nextAction.row, 'R07-stop');
  assert.equal(parked.nextAction.reason, 'lifetime-exhausted');
  assert.equal(spent.effects.length, 0);

  const f = closureFixture(t, { spentRevision: REVISION_A });
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(f.effects[0].decision.action, 'hammer');
  assert.equal(f.effects[0].decision.row === 'R07-stop', false);
});

test('rescue apply on a lifetime-spent, re-armable PR dispatches instead of refusing', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  const f = closureFixture(t, { spentRevision: REVISION_A });
  const result = await maybeDispatchAmaClosureFor({ ...f.args,
    orphanRecovery: { closerHead: true, primaryRepair: false },
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'rescue-dispatch-only' }) });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(result.launchRequestId, 'launch-lifetime-rearm');
  assert.equal(f.effects.length, 1);
});

test('a lifetime spent under the running revision, or with an unrecorded charge, stays exhausted', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  for (const spentRevision of [REVIEW_SERVICE_REVISION, [REVISION_A, REVISION_A, null, REVISION_A]]) {
    const f = closureFixture(t, { spentRevision });
    const result = await maybeDispatchAmaClosureFor(f.args);
    assert.equal(result.reason, 'closure-lifetime-exhausted', JSON.stringify(result));
    assert.equal(result.needsOperator, true);
    assert.equal(f.effects.length, 0);
    assert.equal(prLedger(f.rootDir).closerRevisionRearms, undefined);
  }
});

test('the lifetime escalation names only recoveries a tool executes today', async t => {
  const rootDir = scratch(t);
  const page = reason => escalateClosureBudget({ rootDir, repo: identity.repo, prNumber: identity.prNumber,
    hqRoot: rootDir, now: Date.parse(at(50)), result: { reason: 'closure-decision-mismatch',
      nextAction: { row: 'R07-stop', reason, head: HEAD, deadline: null } },
    refundInconclusiveImpl: () => ({ recovered: false, reason: 'no-open-charge', realAttempts: 4 }),
    observeWaitImpl: async () => ({ paged: true }) });
  const lifetime = await page('lifetime-exhausted');
  assert.equal(lifetime.reason, 'closure-lifetime-exhausted');
  const text = lifetime.closureTerminal.recommendedAction;
  assert.doesNotMatch(text, /operator re-drive/);
  assert.match(text, /next closer revision/);
  assert.match(text, /new reviewed head/);
  assert.equal(text, CLOSURE_LIFETIME_NEXT_ACTION);
  assert.equal(lifetime.ownedRetry.recommendedAction, text);
  const retry = await page('retry-exhausted');
  assert.equal(retry.closureTerminal.recommendedAction, CLOSURE_BUDGET_NEXT_ACTION);
  assert.match(retry.closureTerminal.recommendedAction, /operator re-drive/);
});
