import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handoffExactHead, handoffHammerReview } from '../bin/hammer-review-handoff.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { acquireAmaCloserLease, readAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { ensureReviewStateSchema, getReviewRow, openReviewStateDb, requestReviewRereview } from '../src/review-state.mjs';
import { pendingPrimaryReversalReviewIntent, primaryReversalReviewContext } from '../src/explicit-review-intent.mjs';

const oldHead = 'a'.repeat(40), headSha = 'b'.repeat(40);

test('an exact-head review handoff writes one terminal publication audit for the hammer launch', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-publication-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { rootDir, repo: 'fixture/repo', prNumber: 42 };
  const launchRequestId = 'lrq_fixture';
  const source = { ...identity, headSha: oldHead };
  const db = openReviewStateDb(rootDir);
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo, pr_number, reviewer, reviewed_at, pr_state,
    review_status, reviewer_head_sha, revision_ref) VALUES (?,?,?,'2026-01-01','open','posted',?,?)`)
    .run(identity.repo, identity.prNumber, 'fixture-reviewer', oldHead, oldHead);
  acquireAmaCloserLease(source);
  updateAmaCloserLease({ ...source, status: 'dispatched', lrqId: launchRequestId });
  const hqRoot = join(rootDir, 'hq');
  const args = { ...identity, cwd: rootDir, reviewedHead: oldHead,
    env: { AGENT_OS_HQ_ROOT: hqRoot, HQ_LAUNCH_REQUEST_ID: launchRequestId } };
  await assert.rejects(handoffExactHead({ ...args, headSha: oldHead,
    fetchPr: async () => ({ headSha: oldHead, state: 'OPEN', isDraft: false }) }), /lost its PR or launch binding/);
  assert.equal(readAmaAuditEntry(hqRoot, identity.repo, identity.prNumber, oldHead), null);

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await handoffExactHead({ ...args, headSha,
      fetchPr: async () => ({ headSha, state: 'OPEN', isDraft: false, baseRefName: 'main' }) }),
    { outcome: 'exact-head-review-required', headSha });
  }
  const row = getReviewRow(db, identity);
  assert.equal(row.revision_ref, headSha);
  assert.equal(row.review_status, 'pending');
  assert.equal(readAmaCloserLease(rootDir, { ...identity, headSha }).status, 'handed-to-review');
  recordHammerEarlyFailure('procedure-step-failed', { headSha, env: { ...args.env,
    HAM_REPO: identity.repo, HAM_PR_NUMBER: String(identity.prNumber) } });
  const audit = readAmaAuditEntry(hqRoot, identity.repo, identity.prNumber, headSha);
  assert.equal(audit.headSha, headSha);
  assert.equal(audit.status, 'superseded');
  assert.equal(audit.attempts.length, 1);
  assert.equal(audit.attempts[0].outcome, 'published-awaiting-exact-head-review');
  assert.equal(audit.attempts[0].launchRequestId, launchRequestId);
});

test('an early failure with only AGENT_OS_HQ_ROOT writes its launch audit there', t => {
  const hqRoot = mkdtempSync(join(tmpdir(), 'hammer-early-failure-'));
  t.after(() => rmSync(hqRoot, { recursive: true, force: true }));
  const launchRequestId = 'lrq_early_fixture';
  const env = { AGENT_OS_HQ_ROOT: hqRoot, HQ_LAUNCH_REQUEST_ID: launchRequestId,
    HAM_REPO: 'fixture/repo', HAM_PR_NUMBER: '42' };
  recordHammerEarlyFailure('head-changed', { headSha, env });
  const audit = readAmaAuditEntry(hqRoot, env.HAM_REPO, Number(env.HAM_PR_NUMBER), headSha);
  assert.equal(audit.status, 'failed-without-merge');
  assert.equal(audit.attempts[0].reason, 'head-changed');
  assert.equal(audit.attempts[0].launchRequestId, launchRequestId);
});

for (const dispatchHead of [headSha, oldHead]) {
  test(`HAMNOREREVIEW-01 old prompt releases ${dispatchHead === headSha ? 'current' : 'rekeyed'} lease for another hammer`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-retry-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { rootDir, repo: 'fixture/repo', prNumber: 42, headSha };
    acquireAmaCloserLease({ ...identity, headSha: dispatchHead });
    updateAmaCloserLease({ ...identity, headSha: dispatchHead, status: 'dispatched', lrqId: 'hammer-run' });
    assert.deepEqual(await handoffHammerReview({ ...identity,
      requestBoundedReviewImpl: () => assert.fail('old prompts cannot request review') }),
    { outcome: 'hammer-retry-required', headSha });
    const lease = readAmaCloserLease(rootDir, identity);
    assert.equal(lease.status, 'terminal');
    assert.equal(lease.terminalOutcome, 'failed-without-merge');
    assert.equal(lease.lrqId, 'hammer-run');
  });
}

test('new hammer publications spend one PR budget until an operator re-arms it', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-cycle-cap-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { rootDir, repo: 'fixture/repo', prNumber: 218 };
  const { queuePrimaryReversalReview, requestReviewRereview } = await import('../src/review-state.mjs');
  const { HAMMER_REVIEW_CYCLE_PARKED, readHammerReviewPark } = await import('../src/hammer-review-cycle-cap.mjs');
  const { maybeDispatchAmaCloser } = await import('../src/ama/dispatch-closer.mjs');
  const { primaryReversalReviewContext, pendingPrimaryReversalReviewIntent } = await import('../src/explicit-review-intent.mjs');
  const db = openReviewStateDb(rootDir);
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo, pr_number, reviewer, reviewed_at, pr_state,
    review_status, reviewer_head_sha, revision_ref) VALUES (?,?,?,'2026-01-01','open','posted',?,?)`)
    .run(identity.repo, identity.prNumber, 'codex', oldHead, oldHead);

  const publish = sha => queuePrimaryReversalReview({ ...identity, db, headSha: sha,
    context: { headSha: sha, unavailable: true } });
  const recordVerdict = (sha, attempt) => {
    db.prepare("UPDATE reviewed_prs SET review_status = 'posted', reviewer_head_sha = ?").run(sha);
    db.prepare(`INSERT INTO reviewer_passes(repo, pr_number, attempt_number, reviewer_class,
      pass_kind, started_at, status, verdict, head_sha, token_total)
      VALUES (?, ?, ?, 'codex', 'rereview', '2026-01-01', 'completed', 'request-changes', ?, 1800000)`)
      .run(identity.repo, identity.prNumber, attempt, sha);
  };
  const completedDir = join(rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(completedDir, { recursive: true });
  const scanTransactions = [];
  let ticketChanges = 0;
  const changeTicket = db.prepare('UPDATE reviewed_prs SET linear_ticket = ? WHERE repo = ? AND pr_number = ?');
  const readdir = fs.readdirSync;
  const scan = t.mock.method(fs, 'readdirSync', (path, ...options) => {
    if (path === completedDir) {
      scanTransactions.push(db.inTransaction);
      changeTicket.run(`FIXTURE-${++ticketChanges}`, identity.repo, identity.prNumber);
    }
    return readdir(path, ...options);
  });
  syncBuiltinESMExports();
  try {
    const blocked = publish(headSha);
    assert.equal(blocked.reason, 'hammer-budget-ticket-changed');
    assert.equal(blocked.retryable, true);
    assert.equal(blocked.triggered, false);
    assert.equal(blocked.reviewRow.revision_ref, oldHead);
  } finally {
    scan.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(scanTransactions.length, 3, 'ticket churn limits the handoff to three scans');
  assert.ok(scanTransactions.every(inTransaction => !inTransaction), 'the ledger scan runs outside the SQLite write transaction');
  assert.equal(publish(headSha).triggered, true);
  assert.equal(publish(headSha).reason, 'explicit-review-request-pending');
  recordVerdict(headSha, 1);
  const second = 'c'.repeat(40);
  assert.equal(publish(second).triggered, true);
  recordVerdict(second, 2);
  const third = 'd'.repeat(40);
  const fourth = 'e'.repeat(40);
  assert.equal(publish(headSha).triggered, false);
  assert.equal(readHammerReviewPark(identity), undefined);
  assert.equal(publish(third).reason, HAMMER_REVIEW_CYCLE_PARKED);
  assert.equal(publish(fourth).reason, HAMMER_REVIEW_CYCLE_PARKED);
  const source = { ...identity, headSha: second };
  const launchRequestId = 'lrq_parked_fixture';
  acquireAmaCloserLease(source);
  updateAmaCloserLease({ ...source, status: 'dispatched', lrqId: launchRequestId });
  assert.deepEqual(await handoffExactHead({ ...identity, headSha: third, reviewedHead: second,
    cwd: rootDir, env: { AGENT_OS_HQ_ROOT: join(rootDir, 'hq'), HQ_LAUNCH_REQUEST_ID: launchRequestId },
    fetchPr: async () => ({ headSha: third, state: 'OPEN', isDraft: false, baseRefName: 'main' }) }),
  { outcome: HAMMER_REVIEW_CYCLE_PARKED, headSha: third });
  const park = readHammerReviewPark(identity);
  assert.equal(park.head_sha, third);
  assert.match(park.reason, /2 hammer-to-review cycles.*3600000 recorded reviewer tokens/);
  assert.equal((await maybeDispatchAmaCloser({ dispatchContext: identity, cfg: { enabled: true },
    execFileImpl: () => assert.fail('a parked PR must stop before GitHub reads') })).reason, HAMMER_REVIEW_CYCLE_PARKED);

  const retrigger = operatorLabelAppliedAt => requestReviewRereview({ ...identity, targetRevisionRef: fourth,
    explicitReviewRequest: { requestId: 'operator-label-fixture', actor: 'fixture-operator', operatorLabelAppliedAt } });
  const parkSecond = Math.floor(Date.parse(park.requested_at) / 1000) * 1000;
  db.prepare('UPDATE explicit_review_intents SET requested_at = ? WHERE request_id = ?')
    .run(new Date(parkSecond + 500).toISOString(), park.request_id);
  assert.equal(retrigger(null).reason, HAMMER_REVIEW_CYCLE_PARKED);
  assert.equal(retrigger(new Date(parkSecond - 1000).toISOString()).reason, HAMMER_REVIEW_CYCLE_PARKED);
  assert.equal(retrigger(new Date(parkSecond).toISOString()).triggered, true);
  assert.equal(readHammerReviewPark(identity), undefined);
  assert.equal(primaryReversalReviewContext(
    pendingPrimaryReversalReviewIntent(db, { ...identity, headSha: fourth }), fourth).reviewedHead, second);
  recordVerdict(fourth, 3);
  assert.equal(publish('f'.repeat(40)).triggered, true);
});

test('closer admission defers when the hammer review park cannot be read', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hammer-park-unreadable-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'data'));
  writeFileSync(join(rootDir, 'data', 'reviews.db'), 'not a SQLite database');
  const { maybeDispatchAmaCloser } = await import('../src/ama/dispatch-closer.mjs');
  const result = await maybeDispatchAmaCloser({
    dispatchContext: { rootDir, repo: 'fixture/repo', prNumber: 218 }, cfg: { enabled: true },
    execFileImpl: () => assert.fail('unreadable park evidence must stop before GitHub reads'),
    logger: { warn() {} },
  });
  assert.equal(result.reason, 'hammer-review-park-unreadable');
  assert.equal(result.recoveryWait, true);
  assert.equal(result.retryable, true);
});

for (const contextJson of [null, '{', JSON.stringify({ headSha, reviewedHead: null, unavailable: true })]) {
  test(`operator release retains exact-head context with stored value ${contextJson}`, t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'hammer-park-context-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const identity = { rootDir, repo: 'fixture/repo', prNumber: 218 };
    const db = openReviewStateDb(rootDir);
    t.after(() => db.close());
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs(repo, pr_number, reviewer, reviewed_at, pr_state,
      review_status, reviewer_head_sha, revision_ref) VALUES (?,?,?,'2026-01-01','open','posted',?,?)`)
      .run(identity.repo, identity.prNumber, 'codex', oldHead, oldHead);
    db.prepare(`INSERT INTO explicit_review_intents
      (repo, pr_number, request_id, head_sha, actor, requested_at, expires_at, state, context_json)
      VALUES (?,?,'fixture-park',?,'hammer-review-cycle-cap','2026-01-01','2026-01-01','parked',?)`)
      .run(identity.repo, identity.prNumber, headSha, contextJson);
    assert.equal(requestReviewRereview({ ...identity, db, targetRevisionRef: headSha,
      explicitReviewRequest: { requestId: 'operator-release', actor: 'fixture-operator',
        operatorLabelAppliedAt: '2026-01-02T00:00:00Z' } }).triggered, true);
    const intent = pendingPrimaryReversalReviewIntent(db, { ...identity, headSha });
    assert.deepEqual(primaryReversalReviewContext(intent, headSha),
      { headSha, unavailable: true, reviewedHead: oldHead, hammerParkRelease: true });
  });
}
