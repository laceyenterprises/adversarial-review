// CLOSERREARM-01: a closer budget spent by one revision of the closer's code
// gets one bounded re-arm when a different revision runs. Synthetic only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { writeAmaAuditEntry } from '../src/ama/audit.mjs';
import { hasHammerDispatchIntent } from '../src/ama/closure-next-action.mjs';
import { REVIEW_SERVICE_REVISION } from '../src/review-service-revision.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { hasPendingSnapshotRefreshRearm, observeClosureWait, rearmClosureWaitOnCloserRevision, settleSnapshotRefreshRearm } from '../src/ama/closure-wait.mjs';
import { observeClosureRefreshLoop } from '../src/ama/closure-refresh-loop.mjs';
import './helpers/rate-limit-state-isolation.mjs';
import { closerRevisionRearmKey, evaluateHammerRetryCap, readHammerRetryCapLedger,
  hammerRetryCapFilePath, markHammerRetryCapExhausted, recordHammerRetryDispatch, rearmClosureOnCloserRevision,
  updateHammerRetryCapLedger, withLockedHammerRetryCapLedger } from '../src/ama/hammer-retry-cap.mjs';

const HEAD = 'c'.repeat(40);
const OTHER_HEAD = 'd'.repeat(40);
const REVISION_A = `git:${'1'.repeat(40)}`;
const REVISION_B = `git:${'2'.repeat(40)}`;
const REVISION_C = `git:${'3'.repeat(40)}`;
const identity = { repo: 'fixture/closer-rearm', prNumber: 77 };
const at = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

function scratch(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'closerrearm-01-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}
const charge = (rootDir, launchRequestId, closerRevision, minute, extra = {}) => recordHammerRetryDispatch(rootDir,
  identity, { jobKey: HEAD, headSha: HEAD, launchRequestId, closerRevision, now: at(minute), ...extra });
function spend(rootDir, closerRevision) {
  charge(rootDir, 'lrq_spent_1', closerRevision, 1);
  charge(rootDir, 'lrq_spent_2', closerRevision, 2);
}
const cap = (rootDir, closerRevision, extra = {}) => evaluateHammerRetryCap(
  readHammerRetryCapLedger(rootDir, identity), { jobKey: HEAD, headSha: HEAD, closerRevision, ...extra });
const grant = (rootDir, closerRevision, extra = {}) => rearmClosureOnCloserRevision(rootDir, identity,
  { jobKey: HEAD, headSha: HEAD, closerRevision, now: at(10), ...extra });

test('every charge records the closer revision that made it', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  const charges = Object.values(readHammerRetryCapLedger(rootDir, identity).dispatchCharges);
  assert.deepEqual(charges.map(value => value.closerRevision), [REVISION_A, REVISION_A]);
});

test('exhausted at revision A, running B: one attempt is granted, recorded and consumed once', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.equal(cap(rootDir, REVISION_B).capExhausted, true, 'fixture: exhausted before the grant');

  assert.deepEqual(grant(rootDir, REVISION_B), { granted: true, reason: 'closer-revision-changed' });
  const key = closerRevisionRearmKey(HEAD, REVISION_B);
  const receipt = readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms[key];
  assert.equal(receipt.state, 'pending');
  assert.deepEqual(receipt.spentRevisions, [REVISION_A]);
  const decision = cap(rootDir, REVISION_B);
  assert.equal(decision.capExhausted, false);
  assert.equal(decision.closerRevisionRearmApplied, true);
  assert.equal(cap(rootDir, REVISION_A).capExhausted, true, 'the grant is for revision B only');

  // A second evaluation grants nothing more, and the pending grant is not doubled.
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });

  // The attempt consumes the grant; the charge keeps the counters honest.
  charge(rootDir, 'lrq_rearmed', REVISION_B, 11);
  const ledger = readHammerRetryCapLedger(rootDir, identity);
  assert.equal(ledger.closerRevisionRearms[key].state, 'consumed');
  assert.equal(ledger.closerRevisionRearms[key].launchRequestId, 'lrq_rearmed');
  assert.equal(ledger.attemptCount, 3);
  assert.equal(ledger.lifetimeAttemptCount, 3);
  const after = cap(rootDir, REVISION_B);
  assert.equal(after.capExhausted, true, 'exactly one attempt');
  assert.equal(after.closerRevisionRearmApplied, undefined);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });
});

test('exhausted at A, running A: unchanged', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.deepEqual(grant(rootDir, REVISION_A), { granted: false, reason: 'same-revision' });
  assert.equal(cap(rootDir, REVISION_A).capExhausted, true);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms, undefined);
});

test('a revision that already made a charge in the series has had its attempt', t => {
  const rootDir = scratch(t);
  charge(rootDir, 'lrq_old', REVISION_A, 1);
  charge(rootDir, 'lrq_new', REVISION_B, 2);
  assert.equal(cap(rootDir, REVISION_B).capExhausted, true);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'same-revision' });
  // The next revision is a different code version and gets its own attempt.
  assert.equal(grant(rootDir, REVISION_C).granted, true);
});

test('the lifetime cap still applies: no re-arm once it is spent', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  const lifetimeDispatchCeiling = 2;
  assert.equal(cap(rootDir, REVISION_B, { lifetimeDispatchCeiling }).lifetimeCapExhausted, true);
  assert.deepEqual(grant(rootDir, REVISION_B, { lifetimeDispatchCeiling }),
    { granted: false, reason: 'lifetime-ceiling-reached' });
  assert.deepEqual(grant(rootDir, REVISION_B, { lifetimeDispatchCeiling: 0 }),
    { granted: false, reason: 'lifetime-ceiling-reached' });
  assert.equal(cap(rootDir, REVISION_B, { lifetimeDispatchCeiling }).capExhausted, true);
  // A grant made while lifetime budget remained cannot outlive the ceiling.
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  const spentLifetime = cap(rootDir, REVISION_B, { lifetimeDispatchCeiling });
  assert.equal(spentLifetime.capExhausted, true);
  assert.equal(spentLifetime.closerRevisionRearmApplied, undefined);
});

test('an unspent budget, an unknown revision and a different series grant nothing', t => {
  const rootDir = scratch(t);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'no-series' });
  charge(rootDir, 'lrq_one', REVISION_A, 1);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'cap-not-exhausted' });
  charge(rootDir, 'lrq_two', REVISION_A, 2);
  assert.equal(grant(rootDir, null).granted, false);
  assert.equal(grant(rootDir, '').granted, false);
  assert.deepEqual(rearmClosureOnCloserRevision(rootDir, identity,
    { jobKey: OTHER_HEAD, headSha: HEAD, closerRevision: REVISION_B }), { granted: false, reason: 'no-series' });
});

test('a head change keeps its reset semantics: the grant names its head only', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  // The same series on a different head is not covered by the first head's grant.
  const other = evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, identity),
    { jobKey: HEAD, headSha: OTHER_HEAD, closerRevision: REVISION_B });
  assert.equal(other.closerRevisionRearmApplied, undefined);
  // A fresh review (new job key) resets the series as before; the grant is not spent on it.
  const fresh = evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir, identity),
    { jobKey: OTHER_HEAD, headSha: HEAD, closerRevision: REVISION_B });
  assert.equal(fresh.jobKeyChanged, true);
  assert.equal(fresh.closerRevisionRearmApplied, undefined);
});

test('a budget spent by charges with no recorded revision proves no change and re-arms nothing', t => {
  const rootDir = scratch(t);
  spend(rootDir, null);
  const charges = Object.values(readHammerRetryCapLedger(rootDir, identity).dispatchCharges);
  assert.deepEqual(charges.map(value => value.closerRevision), [null, null]);
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
  // One unrecorded charge among recorded ones is equally unprovable.
  const mixed = scratch(t);
  charge(mixed, 'lrq_legacy', null, 1);
  charge(mixed, 'lrq_recorded', REVISION_A, 2);
  assert.deepEqual(grant(mixed, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
  // A ledger exhausted by its suppression stamp alone has no charge to compare.
  const stamped = scratch(t);
  markHammerRetryCapExhausted(stamped, identity, { jobKey: HEAD, headSha: HEAD, attemptCount: 2, now: at(3) });
  assert.deepEqual(grant(stamped, REVISION_B), { granted: false, reason: 'revision-unrecorded' });
});

test('a retired target epoch for a returning SHA cannot veto a new grant', t => {
  const rootDir = scratch(t);
  charge(rootDir, 'lrq_retired', null, 1, { jobKey: OTHER_HEAD });
  charge(rootDir, 'lrq_moved', REVISION_A, 2, { headSha: OTHER_HEAD, jobKey: OTHER_HEAD });
  spend(rootDir, REVISION_A);
  assert.deepEqual(grant(rootDir, REVISION_B, { lifetimeDispatchCeiling: 6 }),
    { granted: true, reason: 'closer-revision-changed' });
});

for (const [refunded, activeCounter] of [['pr', 'targetAttemptCount'], ['head', 'attemptCount']]) {
  test(`a charge refunded only from ${refunded} still counts in ${activeCounter}`, t => {
    const rootDir = scratch(t);
    charge(rootDir, 'lrq_credit', REVISION_B, 1);
    charge(rootDir, 'lrq_other', REVISION_A, 2);
    updateHammerRetryCapLedger(rootDir, identity, ledger => {
      ledger.dispatchCharges.lrq_credit.refundedBudgets[refunded] = true;
      ledger[refunded === 'pr' ? 'attemptCount' : 'targetAttemptCount']--;
      return ledger;
    });
    assert.equal(readHammerRetryCapLedger(rootDir, identity)[activeCounter], 2);
    assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'same-revision' });
    assert.equal(grant(rootDir, REVISION_C).granted, true);
  });
}

test('polling missing or unspent ledgers does not need the writer lock', t => {
  const rootDir = scratch(t);
  assert.equal(grant(rootDir, REVISION_B).reason, 'no-series');
  assert.equal(existsSync(dirname(hammerRetryCapFilePath(rootDir, identity))), false);
  charge(rootDir, 'lrq_unspent', REVISION_A, 1);
  withLockedHammerRetryCapLedger(rootDir, identity, () => {
    assert.equal(grant(rootDir, REVISION_B).reason, 'cap-not-exhausted');
  });
  charge(rootDir, 'lrq_exhausted', REVISION_A, 2);
  withLockedHammerRetryCapLedger(rootDir, identity, () => {
    assert.throws(() => grant(rootDir, REVISION_B), { code: 'EBUSY' });
  });
});

test('the receipt is permanent: suppression and later charges keep it', t => {
  const rootDir = scratch(t);
  spend(rootDir, REVISION_A);
  assert.equal(grant(rootDir, REVISION_B).granted, true);
  const key = closerRevisionRearmKey(HEAD, REVISION_B);
  markHammerRetryCapExhausted(rootDir, identity, { jobKey: HEAD, headSha: HEAD, attemptCount: 2, alertEmitted: true, now: at(12) });
  assert.equal(readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms[key].state, 'pending');
  charge(rootDir, 'lrq_rearmed', REVISION_B, 13);
  charge(rootDir, 'lrq_later', REVISION_B, 14);
  assert.equal(readHammerRetryCapLedger(rootDir, identity).closerRevisionRearms[key].state, 'consumed');
  assert.deepEqual(grant(rootDir, REVISION_B), { granted: false, reason: 'already-rearmed' });
});

// ── Through the closure orchestration (a watcher pass and a rescue apply) ───
const PR_HEAD = 'a'.repeat(40);
const prIdentity = { repo: 'subject-rearm', prNumber: 5, headSha: PR_HEAD };
const quiet = { log() {}, warn() {}, error() {} };
const FINDING = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Synthetic finding\n\n## Verdict\nComment only';

function closureFixture(t, { spentRevision }) {
  const rootDir = scratch(t);
  const effects = [], waits = [];
  writeAmaAuditEntry({ hqRoot: rootDir, repo: prIdentity.repo, prNumber: 5, headSha: PR_HEAD, now: at(0),
    attempt: { path: 'hammer', outcome: 'failed-without-merge', reason: 'targeted-validation-failed' } });
  for (let i = 0; i < 2; i++) recordHammerRetryDispatch(rootDir, { repo: prIdentity.repo, prNumber: 5 }, {
    jobKey: PR_HEAD, headSha: PR_HEAD, launchRequestId: `spent-validation-${i}`, closerRevision: spentRevision, now: at(1 + i) });
  const args = { rootDir, repoPath: prIdentity.repo, prNumber: 5, currentRevisionRef: PR_HEAD, env: { HQ_ROOT: rootDir },
    reviewStateRow: { repo: prIdentity.repo, pr_number: 5, pr_state: 'open', review_status: 'posted',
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
      return { dispatched: true, reason: 'dispatched', launchRequestId: 'launch-rearm' };
    } };
  return { rootDir, args, effects, waits };
}
const runtimeCap = rootDir => evaluateHammerRetryCap(readHammerRetryCapLedger(rootDir,
  { repo: prIdentity.repo, prNumber: 5 }), { jobKey: PR_HEAD, headSha: PR_HEAD });

test('a pass over a PR whose budget was spent by another revision dispatches one closer, once', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  const f = closureFixture(t, { spentRevision: REVISION_A });
  assert.equal(runtimeCap(f.rootDir).capExhausted, true, 'fixture: exhausted at revision A');
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.notEqual(result.reason, 'closure-retry-exhausted');
  assert.equal(f.effects.length, 1);
  assert.equal(hasHammerDispatchIntent(f.effects[0], prIdentity), true, 'the selected decision is the hammer dispatch');
  assert.equal(f.waits.some(wait => wait.waitClass === 'closure-retry-exhausted'), false);
  const key = closerRevisionRearmKey(PR_HEAD, REVIEW_SERVICE_REVISION);
  assert.equal(readHammerRetryCapLedger(f.rootDir, { repo: prIdentity.repo, prNumber: 5 }).closerRevisionRearms[key].state, 'pending');

  // The attempt is charged at the running revision; the budget is then spent
  // for good at this revision and the pass reports the terminal state again.
  recordHammerRetryDispatch(f.rootDir, { repo: prIdentity.repo, prNumber: 5 },
    { jobKey: PR_HEAD, headSha: PR_HEAD, launchRequestId: 'launch-rearm', now: at(20) });
  const again = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(again.reason, 'closure-retry-exhausted', JSON.stringify(again));
  assert.equal(again.needsOperator, true);
  assert.equal(f.effects.length, 1, 'no second attempt for the same head and revision');
});

test('a pass over a budget spent by the running revision stays exhausted', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  const f = closureFixture(t, { spentRevision: REVIEW_SERVICE_REVISION });
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, 'closure-retry-exhausted', JSON.stringify(result));
  assert.equal(result.needsOperator, true);
  assert.equal(f.effects.length, 0);
});

test('rescue apply on a re-armable PR dispatches instead of refusing with a recovery wait', { skip: !REVIEW_SERVICE_REVISION }, async t => {
  const f = closureFixture(t, { spentRevision: REVISION_A });
  const result = await maybeDispatchAmaClosureFor({ ...f.args,
    orphanRecovery: { closerHead: true, primaryRepair: false },
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'rescue-dispatch-only' }) });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(result.launchRequestId, 'launch-rearm');
  assert.equal(f.effects.length, 1);
});

// ── The snapshot-refresh bounded wait ───────────────────────────────────────
const WAIT_REPO = 'fixture/closer-rearm-wait';
function refreshPair({ mergeable = 'MERGEABLE' } = {}) {
  const snapshot = deriveNextActionSnapshot({ subjectKey: `${WAIT_REPO}#17`, head: HEAD, observations: {
    pr: { state: 'OPEN', headSha: HEAD, mergeable, labels: [] }, checks: { conclusion: 'SUCCESS' },
    reviews: { headSha: HEAD, verdict: 'approved', blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
    leases: { closer: null }, launches: { closer: null },
    policy: { autonomousMergeExecutionEnabled: true },
    progress: { daemonExecution: { headSha: HEAD, reason: 'gate-read-failed', reasons: ['history-read-failed'] } },
  } });
  const shared = { snapshot, decision: nextAction(snapshot) };
  assert.equal(shared.decision.reason, 'snapshot-refresh');
  return shared;
}
function refreshObserver(t, { spentRevision }) {
  const rootDir = scratch(t);
  const pages = [];
  const pageImpl = async text => { pages.push(text); return { status: 'delivered' }; };
  // The wait is recorded by whichever revision spends it; the loop runs as `closerRevision`.
  const observe = (shared, closerRevision, wait = spentRevision) => observeClosureRefreshLoop({ rootDir,
    repo: WAIT_REPO, prNumber: 17, shared, result: { dispatched: false, reason: 'snapshot-refresh' }, closerRevision,
    observeWaitImpl: options => observeClosureWait({ ...options, pageImpl, closerRevision: wait }) });
  const spend = async (shared, closerRevision) => {
    let result;
    for (let cycle = 1; cycle <= 3; cycle++) result = await observe(shared, closerRevision);
    return result;
  };
  return { rootDir, pages, observe, spend };
}

test('a wait-only database can settle a snapshot refresh re-arm', async t => {
  const { rootDir } = refreshObserver(t, { spentRevision: REVISION_A });
  const identity = { rootDir, repo: WAIT_REPO, prNumber: 17, headSha: HEAD, waitClass: 'snapshot-refresh' };
  await observeClosureWait({ ...identity, closerRevision: REVISION_A, immediate: true, pageImpl: async () => {} });
  const current = { ...identity, closerRevision: REVISION_B };
  rearmClosureWaitOnCloserRevision(current);
  assert.equal(hasPendingSnapshotRefreshRearm(current), true);
  assert.equal(settleSnapshotRefreshRearm(current), true);
  assert.equal(hasPendingSnapshotRefreshRearm(current), false);
});

test('a snapshot-refresh wait spent under revision A is released once under B for a clean, green PR', async t => {
  const { observe, spend, pages, rootDir } = refreshObserver(t, { spentRevision: REVISION_A });
  const shared = refreshPair();
  const spent = await spend(shared, REVISION_A);
  assert.equal(spent.boundedWait.exhausted, true, 'fixture: exhausted under revision A');
  assert.equal(spent.needsOperator, true);
  assert.equal(pages.length, 1);

  const released = await observe(shared, REVISION_B);
  assert.equal(released.boundedWait, undefined);
  assert.equal(released.needsOperator, undefined);
  assert.equal(released.closureBlocker, undefined);
  assert.deepEqual(released.snapshotRefreshRearm, { headSha: HEAD, pending: true });
  assert.equal(released.recoveryWait, true);
  const pending = { rootDir, repo: WAIT_REPO, prNumber: 17, headSha: HEAD, closerRevision: REVISION_B };
  assert.equal(hasPendingSnapshotRefreshRearm(pending), true);
  assert.equal(settleSnapshotRefreshRearm(pending), true);
  assert.equal(settleSnapshotRefreshRearm(pending), false);

  // The fresh attempt is bounded: spent again under B it escalates and pages again,
  // and B never re-arms this head a second time.
  const wait = REVISION_B;
  let again;
  for (let cycle = 1; cycle <= 3; cycle++) again = await observe(shared, REVISION_B, wait);
  assert.equal(again.needsOperator, true);
  assert.equal(again.snapshotRefreshRearm, undefined);
  assert.equal(pages.length, 2);
  const stillSpent = await observe(shared, REVISION_B, wait);
  assert.equal(stillSpent.needsOperator, true);
  assert.equal(stillSpent.snapshotRefreshRearm, undefined);
  assert.deepEqual(await rearmClosureWaitOnCloserRevision({ rootDir, repo: WAIT_REPO, prNumber: 17, headSha: HEAD,
    waitClass: 'snapshot-refresh', closerRevision: REVISION_B }), { granted: false, reason: 'same-revision' });
});

test('a snapshot-refresh wait spent under the running revision stays spent', async t => {
  const { observe, spend } = refreshObserver(t, { spentRevision: REVISION_A });
  const shared = refreshPair();
  await spend(shared, REVISION_A);
  const result = await observe(shared, REVISION_A);
  assert.equal(result.needsOperator, true);
  assert.equal(result.boundedWait.exhausted, true);
  assert.equal(result.snapshotRefreshRearm, undefined);
});

test('a snapshot-refresh wait is not released unless the PR is a clean, green daemon candidate', async t => {
  const { observe, spend } = refreshObserver(t, { spentRevision: REVISION_A });
  const shared = refreshPair({ mergeable: null });
  await spend(shared, REVISION_A);
  const result = await observe(shared, REVISION_B);
  assert.equal(result.needsOperator, true);
  assert.equal(result.snapshotRefreshRearm, undefined);
});

test('a wait that recorded no revision proves no change and is not released', async t => {
  const { observe, spend } = refreshObserver(t, { spentRevision: null });
  const shared = refreshPair();
  await spend(shared, REVISION_A);
  const result = await observe(shared, REVISION_B);
  assert.equal(result.needsOperator, true);
  assert.equal(result.snapshotRefreshRearm, undefined);
});


test('wait observation leaves the receipt table to the re-arm writer and its absence reads as not pending', async t => {
  const rootDir = scratch(t);
  const pending = { rootDir, repo: WAIT_REPO, prNumber: 18, headSha: HEAD, closerRevision: REVISION_B };
  await observeClosureWait({ rootDir, repo: WAIT_REPO, prNumber: 18, headSha: HEAD, reason: 'synthetic',
    waitClass: 'snapshot-refresh', closerRevision: REVISION_A, pageImpl: async () => ({ status: 'delivered' }) });
  const file = join(rootDir, 'data', 'ama-closure-waits', readdirSync(join(rootDir, 'data', 'ama-closure-waits'))[0]);
  const tables = () => { const db = new Database(file, { readonly: true });
    try { return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name); }
    finally { db.close(); } };
  assert.ok(!tables().includes('wait_rearms'), 'ordinary observation does not create the receipt table');
  assert.equal(hasPendingSnapshotRefreshRearm(pending), false);
  // A receipt table written before `settled` existed carries no pending handoff.
  const legacy = new Database(file);
  legacy.exec('CREATE TABLE wait_rearms (head TEXT NOT NULL, class TEXT NOT NULL, revision TEXT NOT NULL, granted INTEGER NOT NULL, PRIMARY KEY(head, class, revision))');
  legacy.close();
  assert.equal(hasPendingSnapshotRefreshRearm(pending), false);
  assert.deepEqual(await rearmClosureWaitOnCloserRevision({ rootDir, repo: WAIT_REPO, prNumber: 18, headSha: HEAD,
    waitClass: 'snapshot-refresh', closerRevision: REVISION_B }), { granted: true, reason: 'closer-revision-changed',
    spentRevision: REVISION_A });
  assert.equal(hasPendingSnapshotRefreshRearm(pending), true, 'the writer migrates the legacy table');
});

test('orchestration resumes a pending snapshot re-arm after an interrupted daemon handoff', async t => {
  const { observe, spend, rootDir } = refreshObserver(t, { spentRevision: REVISION_A });
  const shared = refreshPair();
  assert.equal((await spend(shared, REVISION_A)).needsOperator, true);
  const identity = { rootDir, repo: WAIT_REPO, prNumber: 17, headSha: HEAD };
  assert.equal((await observe(shared, REVIEW_SERVICE_REVISION)).snapshotRefreshRearm.pending, true);
  assert.equal(hasPendingSnapshotRefreshRearm(identity), true);
  const { args: fixture } = closureFixture(t, { spentRevision: REVISION_A });
  const reviewBody = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nComment only';
  const args = { ...fixture, rootDir, repoPath: WAIT_REPO, prNumber: 17, currentRevisionRef: HEAD,
    env: { HQ_ROOT: rootDir }, candidate: { ...fixture.candidate, headSha: HEAD },
    resolvedNextAction: shared, dispatchJob: null,
    reviewStateRow: { ...fixture.reviewStateRow, repo: WAIT_REPO, pr_number: 17, reviewer_head_sha: HEAD, review_body: reviewBody },
    fetchLatestHeadReviewBodiesImpl: async () => [reviewBody], readHammerStopForHeadImpl: () => null,
    maybeDispatchAmaCloserImpl: async () => assert.fail('unexpected hammer dispatch') };
  let calls = 0;
  const run = () => maybeDispatchAmaClosureFor({ ...args,
    runDaemonCleanMergeAttemptImpl: async ({ sharedNextAction }) => {
      if (sharedNextAction.decision.action !== 'daemon-merge') {
        assert.equal(sharedNextAction.decision.reason, 'snapshot-refresh');
        return { disposition: 'not-taken', reason: 'snapshot-refresh' };
      }
      calls++;
      assert.equal(sharedNextAction.decision.head, HEAD);
      assert.equal(hasPendingSnapshotRefreshRearm(identity), true);
      if (calls === 1) throw new Error('synthetic handoff interruption');
      if (calls === 2) return { disposition: 'not-taken', reason: 'rescue-dispatch-only' };
      return { disposition: 'deferred', reason: 'gate-read-failed' };
    } });
  await assert.rejects(run(), /synthetic handoff interruption/);
  assert.equal(hasPendingSnapshotRefreshRearm(identity), true);
  await run();
  assert.equal(calls, 2);
  assert.equal(hasPendingSnapshotRefreshRearm(identity), true, 'a non-executing return leaves the grant pending');
  await run();
  assert.equal(calls, 3);
  assert.equal(hasPendingSnapshotRefreshRearm(identity), false);
  await run();
  assert.equal(calls, 3, 'settled grant does not re-select the executor');
});
