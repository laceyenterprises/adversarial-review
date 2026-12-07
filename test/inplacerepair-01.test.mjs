import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { reserveRepairEpoch, bindRepairHead, repairCause, REPAIR_READ_PREFLIGHT_REQUIRED,
  pendingRepairEpoch, observeRepairOwner, reconcileRepairOwner, repairEpochForHead,
  reclaimExpiredRepairOwner, repairReservationOwnsPr,
  REPAIR_OWNER_OBSERVE_MS, REPAIR_ABSENCE_ESCALATE_MS } from '../src/repair-epochs.mjs';
import { admitExhaustedHeadVerdict, isExhaustedHeadVerdictRequested,
  owesExhaustedHeadVerdict } from '../src/exhausted-head-verdict.mjs';
import { readHammerRetryCapLedger, recordHammerRetryDispatch, refundCloserSelfError,
  hammerRetryCapFilePath } from '../src/ama/hammer-retry-cap.mjs';
import { classifyClosureOwnership } from '../src/merge-agent-rescue-classifier.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';
import { isHarnessFault } from '../src/harness-fault.mjs';
import { refundReviewHarnessFault, REVIEW_HARNESS_REFUND_CAP } from '../src/review-harness-retry.mjs';
import { ensureReviewStateSchema, requestReviewRereview } from '../src/review-state.mjs';
import { readRepairFacts } from '../src/repair-facts.mjs';
import { appendCloserOutcome } from '../src/ama/closer-outcomes.mjs';
import { recordPrRound, PR_ROUND_KINDS } from '../src/pr-round-ledger.mjs';
import { readDispatchLaunches } from '../src/dispatch-read-client.mjs';
import { amaCloserDispatchFilePath } from '../src/ama/dispatch-record-read.mjs';
import { tryAcquireCloserIntentLock } from '../src/ama/pre-receipt-intent.mjs';
import { mockRepairDispatchScope } from './helpers/repair-dispatch-scope.mjs';
import { withFixtureProcesses } from './helpers/repeated-fixture-process.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { deliverAlert, drainPendingAlerts } from '../src/alert-delivery.mjs';

const repo = 'example/widgets', prNumber = 17;
const old = 'a'.repeat(40), head = 'b'.repeat(40), later = 'c'.repeat(40);
function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'repair-epoch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return { rootDir, repo, prNumber, headSha: old, ownerKey: 'repair-submit-one', cause: 'closure-retry-exhausted' };
}
function launchRead(epoch, status = 'canceled', retry = null) {
  const id = 'fixture-launch';
  return { ok: true, roots: [id],
    rows: [{ launch_request_id: id, idempotency_key: epoch.ownerKey, target_repo: repo,
      head_sha: epoch.baseHead, identity_ambiguous: false, status },
    ...(retry ? [{ launch_request_id: 'retry', status: retry }] : [])],
    retryEdges: retry ? [{ parent: id, child: 'retry' }] : [] };
}
function reviewDb(t) {
  const db = new Database(':memory:');
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,review_status,
    reviewer_head_sha,revision_ref,review_attempts,infra_auto_recover_attempts)
    VALUES (?,?,'2026-01-01T00:00:00Z','synthetic','posted',?,?,3,2)`).run(repo, prNumber, old, old);
  t.after(() => db.close());
  return db;
}

test('repair helper rejects malformed heads before opening the review database', async t => {
  const f = fixture(t);
  const { main } = await import('../bin/repair-in-place.mjs');
  // No database exists: reaching SQLite would produce a different error.
  for (const sha of [undefined, '', old.slice(1), `${old}a`, 'g'.repeat(40)]) {
    await assert.rejects(main([f.rootDir, repo, String(prNumber), sha, f.ownerKey]),
      { message: 'invalid repair request' });
  }
  for (const project of ['has space', 'x'.repeat(257)]) {
    await assert.rejects(main([f.rootDir, repo, String(prNumber), old, f.ownerKey,
      'false', '', '', project]), { message: 'invalid repair request' });
  }
});

test('repair CLI emits the final fix-all publication and deadline on normal and early responses', async t => {
  const f = fixture(t);
  const { openReviewStateDb } = await import('../src/review-state.mjs');
  const { main } = await import('../bin/repair-in-place.mjs');
  const db = openReviewStateDb(f.rootDir);
  t.after(() => db.close());
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,
    review_status,reviewer_head_sha) VALUES (?,?,'2026-01-01','synthetic','open','posted',?)`)
    .run(repo, prNumber, old);
  const argv = [f.rootDir, repo, String(prNumber), head, 'another-owner', 'false', '', '', 'fixture-project'];
  const available = await main(argv);
  assert.equal(available.reason, 'budget-available');
  assert.equal(available.finalFixAll, null);
  const deadlineAt = '2026-01-01T01:00:00Z';
  const dir = join(f.rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'example__widgets-pr-17-final.json'), JSON.stringify({
    kind: 'adversarial-review-follow-up', jobId: 'example__widgets-pr-17-final',
    repo, prNumber, status: 'completed', revisionRef: old, nonBlockingOnly: true,
    riskClass: 'medium', completedAt: '2026-01-01T00:30:00Z',
    reviewBody: '## Blocking issues\n- None.\n## Non-blocking issues\n- **Typo**\n## Verdict\nComment only',
    closureHandoff: { reason: 'final-fix-all', headSha: old },
    remediationWorker: { state: 'completed', dispatchId: 'dispatch-fixture', launchRequestId: 'lrq-fixture' },
    remediationPlan: { currentRound: 1, maxRounds: 2, rounds: [
      { round: 1, state: 'completed', startHeadSha: old, resultingHeadSha: head },
    ] },
    completion: { finalRemediationPush: true, workerPushedHeadSha: head,
      finalRoundOutcome: { completed: true, push: 'descendant' },
      workerPushProof: { method: 'git-cherry-replay', workerCommits: 1, producedAttestationId: 'produced-fixture' } },
    reReview: { requested: false, suppressed: 'shared-next-action', nextAction: {
      action: 'hammer', reason: 'suppressed-final-push', head, deadline: { at: deadlineAt },
    } },
  }));
  const publication = { headSha: head, launchRequestId: 'lrq-fixture', deadlineAt };
  const row = db.prepare('SELECT * FROM reviewed_prs').get();
  assert.deepEqual(readRepairFacts({ ...f, headSha: head, db, row }).finalFixAll, publication);
  assert.equal(readRepairFacts({ ...f, headSha: later, db, row }).finalFixAll, null);
  db.prepare("UPDATE reviewed_prs SET pr_state='closed'").run();
  const closed = await main(argv);
  assert.equal(closed.reason, 'no-open-review-row');
  assert.equal(closed.finalFixAll, null);
  db.prepare("UPDATE reviewed_prs SET pr_state='open',rereview_reason='closure-retry-exhausted'").run();
  reserveRepairEpoch(f);
  const owned = await main(argv, mockRepairDispatchScope(t));
  assert.equal(owned.reason, 'repair-owned');
  assert.deepEqual(owned.finalFixAll, publication);
  db.prepare('DELETE FROM reviewed_prs').run();
  const missing = await main(argv);
  assert.equal(missing.reason, 'no-open-review-row');
  assert.equal(missing.finalFixAll, null);
});

test('repair admission recognizes only a complete repair reason for the requested head', () => {
  const row = { revision_ref: head, rereview_requested_at: '2026-01-01T00:00:00Z' };
  const reason = `system-repair-epoch:repair-123a-bc:${head}`;
  for (const value of [reason, reason.toUpperCase(), `system-exhausted-head-verdict:${head}`]) {
    assert.equal(isExhaustedHeadVerdictRequested({ ...row, rereview_reason: value }, head), true);
  }
  for (const value of [null, '', `extra:${reason}`, `${reason}:extra`,
    `system-repair-epoch:repair-:${head}`, `system-repair-epoch:repair-xyz:${head}`,
    `system-repair-epoch:repair-123a-bc:${later}`]) {
    assert.equal(isExhaustedHeadVerdictRequested({ ...row, rereview_reason: value }, head), false);
  }
  assert.equal(isExhaustedHeadVerdictRequested({ ...row, rereview_reason: reason }, later), false);
  assert.equal(isExhaustedHeadVerdictRequested({ ...row, rereview_requested_at: null,
    rereview_reason: reason }, head), false);
});

test('verdict admission recognizes mixed-case revision references without admitting a different head', () => {
  for (const revision of [head, head.toUpperCase()]) {
    for (const requested of [head, head.toUpperCase()]) {
      const row = { revision_ref: revision, rereview_requested_at: '2026-01-01T00:00:00Z',
        rereview_reason: `system-repair-epoch:repair-123a-bc:${head}` };
      assert.equal(isExhaustedHeadVerdictRequested(row, requested), true);
      assert.equal(isExhaustedHeadVerdictRequested({ ...row, revision_ref: later }, requested), false);
    }
  }
});

test('exhausted verdict obligation compares commit identity regardless of SHA casing', () => {
  const input = { exhausted: true, headSha: head, reviewedHeadSha: old };
  for (const reviewedHeadSha of [head, head.toUpperCase(), 'bB'.repeat(20)]) {
    for (const headSha of [head, head.toUpperCase(), 'Bb'.repeat(20)]) {
      assert.equal(owesExhaustedHeadVerdict({ ...input, headSha, reviewedHeadSha }), false);
    }
  }
  assert.equal(owesExhaustedHeadVerdict(input), true);
  assert.equal(owesExhaustedHeadVerdict({ ...input, reviewedHeadSha: old.toUpperCase() }), true);
  for (const override of [{ exhausted: false }, { closerAuthored: true }, { deliveredReviews: 1 },
    { headSha: null }, { reviewedHeadSha: null }, { headSha: '' }, { reviewedHeadSha: '' }]) {
    assert.equal(owesExhaustedHeadVerdict({ ...input, ...override }), false);
  }
});

test('repair facts count only refund receipts with both identity fields in informational spend', t => {
  const f = fixture(t), db = reviewDb(t);
  const path = hammerRetryCapFilePath(f.rootDir, f);
  reserveRepairEpoch(f);
  const ledger = readHammerRetryCapLedger(f.rootDir, f);
  ledger.selfErrorRefunds = { [old]: ['launch-one', 'launch-two'], [head]: ['launch-three'],
    nullEntry: null, numberEntry: 3, stringEntry: 'not-launches', objectEntry: { length: 99 } };
  ledger.reviewHarnessRefunds = {
    complete: { id: 'receipt-one', headSha: old },
    idOnly: { id: 'receipt-two' }, headOnly: { headSha: head },
    nullEntry: null, numberEntry: 3, stringEntry: 'not-a-receipt', arrayEntry: [],
    objectEntry: {}, invalidFields: { id: 3, headSha: false }, emptyFields: { id: '', headSha: '' },
    emptyId: { id: '', headSha: old }, emptyHead: { id: 'receipt-three', headSha: '' },
    invalidId: { id: 3, headSha: old }, invalidHead: { id: 'receipt-four', headSha: false },
  };
  writeFileSync(path, JSON.stringify(ledger));
  const row = db.prepare('SELECT * FROM reviewed_prs').get();
  const facts = readRepairFacts({ ...f, db, row });
  assert.equal(facts.refundedSpend.closer, 3);
  assert.equal(facts.refundedSpend.review, 1);
});

for (const rereviews of [0, 1, 2]) test(
  `repair facts recheck an automatic budget handoff with ${rereviews} completed re-reviews`, t => {
  const f = fixture(t), db = reviewDb(t);
  const row = { ...db.prepare('SELECT * FROM reviewed_prs').get(), rereview_reason: 'system-budget-exhausted-closure' };
  const now = '2026-01-02T00:00:00.000Z';
  const addPass = db.prepare(`INSERT INTO reviewer_passes
    (repo, pr_number, head_sha, attempt_number, reviewer_class, started_at, pass_kind, status)
    VALUES (?, ?, ?, ?, 'synthetic', ?, 'rereview', 'completed')`);
  for (let i = 0; i < rereviews; i++) addPass.run(repo, prNumber, old, i + 1, now);
  for (let i = 0; i < (rereviews === 0 ? 2 : 1); i++) {
    const launchRequestId = `lrq_fixture-deferred-${i}`;
    recordPrRound(f.rootDir, { ...f, roundId: `hammer:lrq:${launchRequestId}`, launchRequestId,
      kind: PR_ROUND_KINDS.HAMMER, source: 'ama-closer', recordedAt: now });
    assert.equal(appendCloserOutcome(f.rootDir, { ...f, lrqId: launchRequestId, status: 'terminal',
      terminalOutcome: 'retryable-canonical-validation-deferred', updatedAt: now }, 'lease-terminal'), true);
  }
  assert.equal(readRepairFacts({ ...f, db, row }).cause, rereviews === 2 ? row.rereview_reason : null);
  const escalated = { ...row, next_action_json: { reason: 'closure-retry-exhausted' } };
  assert.equal(readRepairFacts({ ...f, db, row: escalated }).cause, 'closure-retry-exhausted');
});

test('already-reviewed heads skip admission callbacks regardless of SHA casing', async () => {
  const mixed = 'bB'.repeat(20);
  const fail = () => assert.fail('an already-reviewed head must not probe or mutate admission');
  for (const reviewed of [head, head.toUpperCase(), mixed]) {
    for (const requested of [head, head.toUpperCase(), mixed]) {
      for (const repairEpoch of [null, { id: 'repair-123a-bc', baseHead: old }]) {
        const row = { reviewer_head_sha: reviewed, revision_ref: old, review_status: 'posted' };
        assert.equal(await admitExhaustedHeadVerdict({ exhausted: true, headSha: requested, row,
          repairEpoch, countDelivered: fail, classifyCloser: fail, bindRepair: fail,
          request: fail, readRow: fail }), row);
      }
    }
  }
});

for (const faultAtEnd of [false, true]) test(`refunded review messages stay bounded and keep their idempotency receipt (fault at end: ${faultAtEnd})`, t => {
  const f = fixture(t), db = reviewDb(t);
  const now = Date.parse('2026-01-01T00:01:00Z');
  // The first two faults retry immediately; the third receives backoff.
  for (let i = 0; i < 2; i++) {
    db.prepare(`UPDATE reviewed_prs SET review_status='failed', failure_message='[hcp-unavailable]', failed_at=?`)
      .run(`earlier-fault-${i}`);
    refundReviewHarnessFault({ ...f, db, row: db.prepare('SELECT * FROM reviewed_prs').get(), now });
  }
  db.prepare(`UPDATE reviewed_prs SET review_status='failed', failure_message=?, failed_at=?`)
    .run(faultAtEnd ? `${'x'.repeat(20_000)} [hcp-unavailable]` : `[hcp-unavailable] ${'x'.repeat(20_000)}`,
      '2026-01-01T00:00:00Z');
  const row = db.prepare('SELECT * FROM reviewed_prs').get();
  const refunded = refundReviewHarnessFault({ ...f, db, row, now });
  assert.ok(refunded.row.failure_message.length <= 4096);
  assert.ok(refunded.row.failure_message.startsWith(faultAtEnd ? 'xxx' : '[hcp-unavailable]'));
  assert.ok(refunded.row.failure_message.endsWith(`[harness-budget-refunded:${refunded.receipt.id}]`));
  for (let i = 0; i < 5; i++) {
    const repeated = refundReviewHarnessFault({ ...f, db, row: refunded.row, now });
    assert.equal(repeated.row.failure_message, refunded.row.failure_message);
    assert.equal(repeated.row.review_attempts, refunded.row.review_attempts);
    assert.equal(repeated.receipt.id, refunded.receipt.id);
    assert.equal(repeated.wait, true);
  }
  assert.equal(Object.keys(readHammerRetryCapLedger(f.rootDir, f).reviewHarnessRefunds).length, 3);
});

test('harness refund backoff aggregates case variants of the same head', t => {
  const f = fixture(t), db = reviewDb(t);
  const now = Date.parse('2026-01-01T00:01:00Z');
  const variants = [old, old.toUpperCase(), 'Aa'.repeat(20)];
  for (const [index, sha] of variants.entries()) {
    db.prepare(`UPDATE reviewed_prs SET review_status='failed', failure_message='[hcp-unavailable]',
      failed_at=?, reviewer_head_sha=?`).run(`failure-${index}`, sha);
    const result = refundReviewHarnessFault({ ...f, db, row: db.prepare('SELECT * FROM reviewed_prs').get(), now });
    assert.equal(result.receipt.headSha, sha, 'stored spelling is preserved');
    assert.equal(result.wait, index === 2, 'the third fault gets backoff across SHA case variants');
    assert.equal(result.row.review_attempts, 2 - index, 'each distinct fault is credited once');
  }
  assert.equal(Object.keys(readHammerRetryCapLedger(f.rootDir, f).reviewHarnessRefunds).length, 3);
});

test('missing applied harness receipt warns without rewriting or granting another refund', t => {
  const f = fixture(t), db = reviewDb(t);
  const warn = t.mock.method(console, 'warn', () => {});
  db.prepare(`UPDATE reviewed_prs SET review_status='failed', failure_message='[hcp-unavailable]',
    failed_at='2026-01-01T00:00:00Z'`).run();
  const refunded = refundReviewHarnessFault({ ...f, db, row: db.prepare('SELECT * FROM reviewed_prs').get() });
  const path = hammerRetryCapFilePath(f.rootDir, f);
  const ledger = readHammerRetryCapLedger(f.rootDir, f);
  delete ledger.reviewHarnessRefunds[refunded.receipt.id];
  writeFileSync(path, JSON.stringify(ledger));
  const before = readFileSync(path, 'utf8');
  const result = refundReviewHarnessFault({ ...f, db, row: refunded.row });
  assert.deepEqual(result, { row: refunded.row, wait: false, receipt: null });
  assert.deepEqual(db.prepare('SELECT * FROM reviewed_prs').get(), refunded.row);
  assert.equal(readFileSync(path, 'utf8'), before, 'the applied-marker path stays read-only');
  assert.equal(warn.mock.callCount(), 1);
  const message = warn.mock.calls[0].arguments[0];
  assert.match(message, /review harness refund receipt missing/);
  assert.ok(message.includes(`${repo}#${prNumber}`));
  assert.ok(message.includes(refunded.receipt.id));
});

for (const cause of ['closure-retry-exhausted', 'closure-lifetime-exhausted',
  'closer-self-error-budget-exhausted', 'budget-exhausted-closure', 'retry-exhausted', 'lifetime-exhausted']) {
  test(`${cause} selects in-place repair without a live owner`, () => {
    const decision = { action: 'hammer', actor: 'closure-recovery', reason: cause,
      head: old, queue: { intent: 'reconcile' } };
    assert.equal(classifyClosureOwnership(decision, old).decision, 'repair-in-place');
    assert.equal(classifyClosureOwnership(decision, old.toUpperCase()).decision, 'repair-in-place');
    assert.notEqual(classifyClosureOwnership(decision, head).decision, 'repair-in-place');
    assert.equal(repairCause({ row: { next_action_json: JSON.stringify(decision) } }), cause);
    assert.notEqual(classifyClosureOwnership({ ...decision, reason: 'live-owner',
      actor: 'hammer', queue: { intent: 'owned' } }, old).decision, 'repair-in-place');
  });
}
test('conflict and cycle-exhausted PR updates reserve a single epoch and retain uncertain custody', t => {
  const f = fixture(t);
  assert.equal(repairCause({ conflicting: true }), 'conflict-without-owner');
  assert.equal(repairCause({ cycleExhausted: true }), 'review-cycle-exhausted');
  const first = reserveRepairEpoch(f);
  assert.equal(reserveRepairEpoch(f).epoch.id, first.epoch.id);
  assert.equal(reserveRepairEpoch({ ...f, ownerKey: 'another-writer' }).reason, 'repair-owned');
  assert.equal(pendingRepairEpoch(f.rootDir, f).id, first.epoch.id);
});

test('malformed next-action JSON retains fallback repair causes', () => {
  const row = { next_action_json: '{"reason":' };
  assert.equal(repairCause({ row: { ...row, rereview_reason: 'closure-retry-exhausted' } }),
    'closure-retry-exhausted');
  assert.equal(repairCause({ row, cycleExhausted: true }), 'review-cycle-exhausted');
  assert.equal(repairCause({ row, conflicting: true }), 'conflict-without-owner');
  assert.equal(repairCause({ row }), null);
  assert.equal(repairCause({ row: { next_action_json: '{"reason":"review-cycle-cap-paused"}',
    rereview_reason: 'closure-retry-exhausted' } }), 'review-cycle-cap-paused');
  assert.throws(() => repairCause({ ledger: { __corrupt: true }, row }),
    /repair ledger unreadable/);
});

test('repair push admits exactly one head review through the real request CAS and refreshes closure budget', async t => {
  const f = fixture(t), db = reviewDb(t);
  for (let n = 0; n < 5; n++) recordHammerRetryDispatch(f.rootDir, f, {
    jobKey: old, headSha: old, launchRequestId: `old-launch-${n}`, now: '2026-01-01T00:00:00Z' });
  const epoch = reserveRepairEpoch(f).epoch;
  const readRow = () => db.prepare('SELECT * FROM reviewed_prs WHERE repo=? AND pr_number=?').get(repo, prNumber);
  let requests = 0, delivered = 0;
  const admit = (sha = head) => admitExhaustedHeadVerdict({
    exhausted: true, lifetimeExhausted: true, headSha: sha, row: readRow(), repairEpoch: epoch,
    countDelivered: () => delivered, classifyCloser: async () => ({ suppressed: false }),
    bindRepair: () => bindRepairHead({ ...f, headSha: sha, epochId: epoch.id }),
    request: args => { requests++; return requestReviewRereview({ rootDir: f.rootDir, db, repo, prNumber, ...args }); },
    readRow,
  });
  await admit();
  assert.equal(requests, 1);
  assert.equal(isExhaustedHeadVerdictRequested(readRow(), head), true);
  assert.match(readRow().rereview_reason, new RegExp(epoch.id));
  assert.equal(readRow().review_attempts, 0);
  assert.equal(readRow().infra_auto_recover_attempts, 0);
  await admit();
  assert.equal(requests, 1);
  delivered = 1;
  await admit();
  assert.equal(requests, 1);
  delivered = 0;
  await admit(later);
  assert.equal(requests, 1, 'an epoch cannot arm a second head');
  const ledger = readHammerRetryCapLedger(f.rootDir, f);
  assert.equal(ledger.lifetimeAttemptCount, 0);
  assert.equal(Object.keys(ledger.dispatchCharges).length, 5, 'real prior spend stays auditable');
  assert.equal(ledger.repairEpochs[0].priorSpend.lifetime, 5);
  recordHammerRetryDispatch(f.rootDir, f, { jobKey: head, headSha: head, launchRequestId: 'new-launch' });
  assert.equal(readHammerRetryCapLedger(f.rootDir, f).repairEpochs[0].id, epoch.id);
  assert.equal(readHammerRetryCapLedger(f.rootDir, f).lifetimeAttemptCount, 1);
});

test('repair admission retains closer heads, live review claims and malformed heads', async t => {
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  let bound = 0, requested = 0;
  for (const [sha, suppressed] of [['malformed', false], [head, true]]) {
    await admitExhaustedHeadVerdict({ exhausted: true, lifetimeExhausted: true, headSha: sha,
      repairEpoch: epoch, row: { reviewer_head_sha: old }, countDelivered: () => 0,
      classifyCloser: async () => ({ suppressed }), bindRepair: () => { bound++; },
      request: () => { requested++; } });
  }
  assert.equal(bound, 0);
  assert.equal(requested, 0);
  const db = reviewDb(t);
  db.prepare("UPDATE reviewed_prs SET review_status='reviewing'").run();
  requestReviewRereview({ rootDir: f.rootDir, db, repo, prNumber, targetRevisionRef: head,
    reason: `system-repair-epoch:${epoch.id}:${head}`, ownerlessRecovery: true });
  assert.equal(db.prepare('SELECT review_status FROM reviewed_prs').get().review_status, 'reviewing');
});

for (const storedSha of [old, old.toUpperCase(), 'aA'.repeat(20)]) {
  test(`repair head identity ignores SHA case stored as ${storedSha.slice(0, 2)}`, async t => {
    const f = fixture(t);
    const epoch = reserveRepairEpoch({ ...f, headSha: storedSha }).epoch;
    for (const headSha of [old, old.toUpperCase(), 'Aa'.repeat(20)]) {
      assert.equal(bindRepairHead({ ...f, epochId: epoch.id, headSha }), null,
        'case changes cannot consume the reservation as a new builder head');
    }
    const bound = bindRepairHead({ ...f, epochId: epoch.id, headSha: 'bB'.repeat(20) });
    for (const headSha of [head, head.toUpperCase(), 'Bb'.repeat(20)]) {
      assert.equal(bindRepairHead({ ...f, epochId: epoch.id, headSha }).boundAt, bound.boundAt);
      assert.equal(repairEpochForHead(f.rootDir, f, headSha).id, epoch.id);
      assert.equal((await reconcileRepairOwner({ ...f, headSha, includeReviewedHead: true })).id, epoch.id);
    }
    assert.equal(bindRepairHead({ ...f, epochId: epoch.id, headSha: later }), null);
    assert.equal(repairEpochForHead(f.rootDir, f, later), null);

    const second = reserveRepairEpoch({ ...f, headSha: head.toUpperCase(), ownerKey: 'second' }).epoch;
    const retired = await reconcileRepairOwner({ ...f, headSha: head, includeReviewedHead: true,
      readImpl: async () => launchRead(second) });
    assert.equal(retired.id, epoch.id, 'retirement falls back to the same head regardless of case');
    assert.ok(readHammerRetryCapLedger(f.rootDir, f).repairEpochs.find(e => e.id === second.id).terminalAt);
  });
}

for (const mode of ['delivered', 'transport-failure', 'pending-routing']) test(`epoch cap pages after terminal failure (${mode})`, async t => {
  const f = fixture(t);
  const one = reserveRepairEpoch(f).epoch;
  bindRepairHead({ ...f, headSha: head, epochId: one.id });
  const two = reserveRepairEpoch({ ...f, headSha: head, ownerKey: 'second' }).epoch;
  bindRepairHead({ ...f, headSha: later, epochId: two.id });
  const attempt = { ...f, headSha: later, ownerKey: 'third' };
  assert.equal(reserveRepairEpoch({ ...attempt, requireReadPreflight: true }).reason, REPAIR_READ_PREFLIGHT_REQUIRED);
  const { epoch } = reserveRepairEpoch(attempt);
  assert.equal(epoch.capSuccessor, true);
  assert.equal(reserveRepairEpoch(attempt).epoch.id, epoch.id);
  assert.equal(reserveRepairEpoch({ ...attempt, ownerKey: 'duplicate' }).reason, 'repair-owned');
  const start = Date.now();
  const env = { ADVERSARIAL_ALERT_DELIVERY_ROOT: f.rootDir,
    ADVERSARIAL_ALERT_DELIVERY_RETRY_DELAY_MS: '5000', AGENT_OS_ALERT_DELIVERY_SCRIPT: '',
    AGENT_OS_GBI_ALERT_BUS_URL: 'http://127.0.0.1:18799/hooks/wake' };
  const warnings = [];
  if (mode === 'pending-routing') t.mock.method(console, 'warn', () => {});
  let observations = 0, deliveries = 0, enqueue;
  const stored = () => readHammerRetryCapLedger(f.rootDir, f).repairEpochs.find(entry => entry.id === epoch.id);
  const observeWait = args => {
    observations++;
    return observeClosureWait({ ...args, env, pageImpl: async (text, options) => {
      assert.match(text, /test_failure/);
      assert.match(text, new RegExp(later));
      assert.ok(stored().terminalAt, 'owner retirement is committed before transport');
      if (mode === 'transport-failure' && observations === 1) {
        throw Object.assign(new Error('synthetic EACCES'), { code: 'EACCES' });
      }
      deliveries++;
      if (mode === 'pending-routing') {
        enqueue = await deliverAlert(text, { ...options, now: new Date(args.now),
          requestText: async () => assert.fail('routing is not configured') });
        return enqueue;
      }
    } });
  };
  const reconcile = (state, delta) => reconcileRepairOwner({ ...attempt, now: start + delta,
    includeReviewedHead: true, observeWait, logger: { warn: message => warnings.push(message) }, readImpl: async () => {
      const read = launchRead(epoch, state);
      if (state === 'failed') read.rows[0].failure_class = 'test_failure';
      return read;
    } });
  await reconcile('running', 0);
  assert.equal(observations, 0);
  assert.equal((await reconcile('failed', 31_000)).id, two.id, 'review admission survives an alert failure');
  assert.equal(observations, 1, 'the retirement pass observes the page');
  if (mode === 'transport-failure') {
    assert.equal(stored().ownerFailurePagedAt, undefined);
    assert.deepEqual(warnings, [`[repair] cap successor alert failed for ${repo}#${prNumber}: synthetic EACCES`]);
  }
  await reconcile('failed', 62_000);
  await reconcile('failed', 93_000);
  assert.equal(deliveries, 1);
  assert.equal(observations, mode === 'transport-failure' ? 2 : 1, 'the durable marker skips later observations');
  assert.ok(stored().ownerFailurePagedAt);
  if (mode === 'pending-routing') {
    assert.equal(enqueue.reason, 'alert-routing-unconfigured');
    const queuedAt = start + 31_000;
    let posts = 0;
    const drain = (route, elapsed = 0) => drainPendingAlerts({
      env: { ...env, ...route }, now: new Date(queuedAt + elapsed),
      requestText: async () => { if (++posts === 1) throw new Error('synthetic transport failure'); },
      fsImpl: { existsSync: () => true, readFileSync: () => 'synthetic-token' },
    });
    const unrouted = await drain({});
    assert.equal(unrouted.results[0].attemptCount, 0);
    const route = { ALERT_TO: 'synthetic-daemon-recipient' };
    const first = await drain(route);
    assert.equal(first.results[0].id, enqueue.id);
    assert.equal(first.results[0].attemptCount, 1);
    assert.equal((await drain(route, 4_999)).results[0].reason, 'backoff-not-elapsed');
    assert.equal((await drain(route, 5_000)).drained, 1);
    assert.equal((await drain(route, 6_000)).drained, 0);
    assert.equal(posts, 2);
  }
  assert.equal(reserveRepairEpoch({ ...attempt, ownerKey: 'duplicate' }).reason, 'repair-epoch-cap');
  assert.equal(reserveRepairEpoch({ ...attempt, headSha: 'd'.repeat(40), ownerKey: 'new-head' }).epoch.capSuccessor, true);
});

test('published cap successors spend a shared PR budget across heads', t => {
  const f = fixture(t);
  let current = f.headSha;
  for (const [index, next] of [head, later, 'd'.repeat(40), 'e'.repeat(40)].entries()) {
    const reservation = reserveRepairEpoch({ ...f, headSha: current, ownerKey: `publisher-${index}` });
    assert.equal(reservation.ok, true);
    assert.equal(Boolean(reservation.epoch.capSuccessor), index >= 2);
    assert.equal(bindRepairHead({ ...f, headSha: next, epochId: reservation.epoch.id }).reviewHead, next);
    current = next;
  }
  const refused = { ...f, headSha: current, ownerKey: 'publisher-over-cap' };
  assert.equal(reserveRepairEpoch({ ...refused, requireReadPreflight: true }).reason, 'repair-epoch-cap');
  assert.equal(reserveRepairEpoch(refused).reason, 'repair-epoch-cap');
  assert.equal(readHammerRetryCapLedger(f.rootDir, f).repairEpochs.length, 4);
});

test('only terminal launch and complete retry evidence permit a successor epoch', async t => {
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  for (const state of ['requested', 'running', 'blocked_needs_decision', 'succeeded']) {
    const observed = await observeRepairOwner({ ...f, epoch, readImpl: async () => launchRead(epoch, state),
      readWorker: async () => ({ ok: false }) });
    assert.equal(observed.ownerState === 'terminal', state === 'succeeded');
    if (state === 'succeeded') {
      const next = reserveRepairEpoch({ ...f, ownerKey: 'successor', terminalOwner: observed, ownerSnapshot: epoch });
      assert.equal(next.ok, true);
      assert.notEqual(next.epoch.id, epoch.id);
    }
  }
});

test('an exited decision-held repair keeps its reservation, attested publication and spend', async t => {
  const pages = [];
  const observeWait = args => observeClosureWait({ ...args, pageImpl: async () => pages.push(args) });
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z', observeWait };
  const epoch = reserveRepairEpoch(f).epoch;
  const now = Date.parse(f.now) + 60 * 60_000;
  const readImpl = async () => launchRead(epoch, 'blocked_needs_decision');
  const readWorker = async ({ launchRequestId }) => {
    assert.equal(launchRequestId, 'fixture-launch');
    // The canonical process exit is tied to this worker, even if Linux or
    // macOS has since reused its numeric PID.
    return { ok: true, complete: true, rows: [{ launch_request_id: launchRequestId,
      process_status: 'exited', process_match: 'session', pid: process.pid }] };
  };
  const held = await reconcileRepairOwner({ ...f, headSha: head, now, readImpl, readWorker,
    readPublisher: async () => ({ ok: true, rowHeadSha: head, launchRequestId: 'fixture-launch' }) });
  assert.equal(held.ownerState, 'decision-held');
  assert.equal(held.ownerLive, false);
  assert.deepEqual(pendingRepairEpoch(f.rootDir, f), held);
  assert.equal(held.publicationHead, head);
  assert.equal(held.publicationLaunch, 'fixture-launch');
  assert.deepEqual(held.priorSpend, epoch.priorSpend);
  assert.equal(repairReservationOwnsPr(held, head), true);
  assert.equal(bindRepairHead({ ...f, headSha: head, epochId: epoch.id }), null);
  assert.equal(reserveRepairEpoch({ ...f, ownerKey: 'successor' }).reason, 'repair-owned');
  assert.equal(await reclaimExpiredRepairOwner({ ...f, headSha: head, now, readImpl, readWorker }), null);
  const { resolveTtmOwner } = await import('../src/ttm-owner.mjs');
  assert.deepEqual(resolveTtmOwner({ repairEpoch: held }), { owner: 'operator',
    reason: 'repair-decision-held', repairEpoch: epoch.id, ownerLive: false });

  const unreadable = await reconcileRepairOwner({ ...f, headSha: head, now: now + REPAIR_OWNER_OBSERVE_MS,
    readImpl: async () => ({ ok: false }) });
  assert.equal(unreadable.ownerState, 'decision-held');
  assert.equal(unreadable.ownerLive, null);

  const absent = await reconcileRepairOwner({ ...f, headSha: head, now: now + 2 * REPAIR_OWNER_OBSERVE_MS,
    readImpl: async () => ({ ok: true, roots: [],
      absenceProof: { version: 1, kind: 'canonical-exact-selector-absence' } }),
    readWorker: () => assert.fail('dispatch absence cannot identify a worker') });
  assert.equal(absent.ownerState, 'decision-held');
  assert.equal(absent.ownerLive, null);
  assert.equal(absent.publicationLaunch, held.publicationLaunch);
  assert.equal(repairReservationOwnsPr(absent, head), true);
  assert.deepEqual(pages.map(page => page.waitClass), ['repair-decision-held']);

  const resumed = await reconcileRepairOwner({ ...f, headSha: head, now: now + 3 * REPAIR_OWNER_OBSERVE_MS,
    readImpl: async () => launchRead(epoch, 'blocked_needs_decision', 'running'),
    readWorker: () => assert.fail('the active continuation owns the reservation') });
  assert.equal(resumed.id, epoch.id);
  assert.equal(resumed.ownerState, 'live');
  assert.equal(Object.hasOwn(resumed, 'ownerLive'), false);
  assert.equal(resumed.publicationHead, head);
});

test('repeated exact scoped absence moves an unpublished decision hold to operator recovery', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z', dispatchProjectRef: 'fixture-project' };
  const epoch = reserveRepairEpoch(f).epoch;
  const now = Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS;
  const pages = [];
  const args = { ...f, observeWait: async wait => { pages.push(wait.waitClass); }, readWorker: async () => ({ ok: false }) };
  const observed = await reconcileRepairOwner({ ...args, now, readImpl: async () => launchRead(epoch, 'blocked_needs_decision') });
  assert.equal(observed.ownerState, 'decision-held');
  const absent = async () => ({ ok: true, roots: [], absenceProof: { version: 1, kind: 'canonical-exact-selector-absence' } });
  const first = await reconcileRepairOwner({ ...args, now: now + REPAIR_OWNER_OBSERVE_MS, readImpl: absent });
  assert.equal(first.ownerState, 'decision-held');
  assert.equal(first.ownerLaunch, 'fixture-launch');
  const second = await reconcileRepairOwner({ ...args, now: now + 2 * REPAIR_OWNER_OBSERVE_MS, readImpl: absent });
  assert.equal(second.ownerState, 'absent-unfenced');
  assert.equal(second.ownerLaunch, null);
  assert.equal(second.absentObservations, 2);
  assert.equal(reserveRepairEpoch({ ...f, ownerKey: 'successor' }).reason, 'repair-owned');
  assert.ok(pages.includes('repair-absent-unfenced'));
});

test('decision custody and worker liveness use independent evidence across the retry family', async t => {
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  for (const [processStatus, complete, identity, match, pid, error, live] of [
    ['running', true, 'retry', 'session', 12345, null, true],
    ['running', true, 'retry', 'session', 12345, 'ESRCH', null],
    ['running', true, 'retry', 'session', 12345, 'EIO', null],
    ['running', true, 'retry', 'session', 12345, 'EPERM', null],
    ['running', false, 'retry', 'session', 12345, null, null],
    ['running', true, 'retry', 'session', null, null, null],
    ['running', true, 'retry', 'launch', 12345, null, null],
    ['running', true, 'retry', null, 12345, null, null],
    ['running', true, 'foreign', 'session', 12345, null, null],
    ['dead', true, 'retry', 'session', null, null, false],
    ['exited', false, 'retry', 'session', null, null, null],
    ['exited', true, 'foreign', 'session', null, null, null],
  ]) {
    const probes = [];
    const observed = await observeRepairOwner({ ...f, epoch, expiry: true,
      processKillImpl: (pid, signal) => {
        probes.push([pid, signal]);
        if (error) throw Object.assign(new Error('process probe fixture'), { code: error });
      },
      readImpl: async () => launchRead(epoch, 'failed', 'blocked_needs_decision'),
      readWorker: async ({ launchRequestId }) => {
        assert.equal(launchRequestId, 'retry');
        return { ok: true, complete, rows: [{ launch_request_id: identity, process_status: processStatus,
          process_match: match, pid }] };
      } });
    assert.equal(observed.ownerState, 'decision-held');
    assert.equal(observed.ownerLive, live);
    assert.equal(observed.ownerStopped, false);
    assert.deepEqual(probes, live || error ? [[12345, 0]] : []);
  }

  const active = await observeRepairOwner({ ...f, epoch, expiry: true,
    readImpl: async () => launchRead(epoch, 'running', 'blocked_needs_decision'),
    readWorker: () => assert.fail('a parked descendant prevents expiry of the family') });
  assert.equal(active.ownerState, 'live');
  assert.equal(active.ownerStopped, false);
});

test('an aged decision-held repair pages once when a running PID stops answering', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
  const epoch = reserveRepairEpoch(f).epoch;
  const pages = [];
  const aged = Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS;
  let running = true;
  const options = { ...f, readImpl: async () => launchRead(epoch, 'blocked_needs_decision'),
    readWorker: async ({ launchRequestId }) => ({ ok: true, complete: true, rows: [{
      launch_request_id: launchRequestId, process_status: 'running', process_match: 'session', pid: 12345,
    }] }),
    processKillImpl: () => {
      if (!running) throw Object.assign(new Error('process absent'), { code: 'ESRCH' });
    },
    observeWait: args => observeClosureWait({ ...args, pageImpl: async () => pages.push(args.waitClass) }),
  };
  assert.equal((await reconcileRepairOwner({ ...options, now: aged })).ownerLive, true);
  assert.deepEqual(pages, []);
  running = false;
  for (const now of [aged + REPAIR_OWNER_OBSERVE_MS, aged + 2 * REPAIR_OWNER_OBSERVE_MS]) {
    const observed = await reconcileRepairOwner({ ...options, now });
    assert.equal(observed.ownerLive, null);
    assert.equal(observed.ownerState, 'decision-held');
    assert.equal(repairReservationOwnsPr(observed, old), true);
  }
  assert.deepEqual(pages, ['repair-decision-held']);
});

test('cancelled owners that never started release the epoch and allow same-key redispatch', async t => {
  const f = { ...fixture(t), dispatchProjectRef: 'example-project' };
  const first = reserveRepairEpoch(f).epoch;
  const firstRead = launchRead(first);
  const [oldLaunch] = firstRead.rows;
  oldLaunch.execution_started = false;
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(await reconcileRepairOwner({ ...f, now, readImpl: async () => firstRead }), null);
  const stored = () => readHammerRetryCapLedger(f.rootDir, f).repairEpochs;
  assert.equal(stored()[0].voidReason, 'owner-never-started');
  assert.deepEqual(stored()[0].voidEvidence, {
    launchId: oldLaunch.launch_request_id, terminalState: 'canceled', observedAt: new Date(now).toISOString(),
  });
  assert.equal(reserveRepairEpoch({ ...f, headSha: later }).reason, 'repair-head-mismatch');
  assert.equal(reserveRepairEpoch({ ...f, dispatchProjectRef: 'other-project' }).reason, 'repair-project-mismatch');
  assert.equal(reserveRepairEpoch({ ...f, requireReadPreflight: true }).reason, REPAIR_READ_PREFLIGHT_REQUIRED);

  const second = reserveRepairEpoch(f).epoch;
  assert.notEqual(second.id, first.id);
  assert.equal(reserveRepairEpoch(f).epoch.id, second.id);
  assert.equal(reserveRepairEpoch({ ...f, ownerKey: 'other-key' }).reason, 'repair-owned');
  assert.equal((await observeRepairOwner({ ...f, epoch: second, readImpl: async () => firstRead })).ownerState, 'unknown');

  const nextLaunch = { ...oldLaunch, launch_request_id: 'fixture-next-launch' };
  const readImpl = async selector => ({
    ok: true, retryEdges: [],
    ...(selector.idempotency_key
      ? { roots: [oldLaunch.launch_request_id, nextLaunch.launch_request_id], rows: [oldLaunch, nextLaunch] }
      : { roots: [nextLaunch.launch_request_id], rows: [nextLaunch] }),
  });
  assert.equal(await reconcileRepairOwner({ ...f, now: now + 1, readImpl }), null);
  assert.equal(stored()[1].voidEvidence.launchId, nextLaunch.launch_request_id);
  const third = reserveRepairEpoch(f);
  assert.equal(third.ok, true);
  assert.equal(stored().length, 3);
});

for (const scenario of ['started', 'missing start evidence', 'ambiguous start evidence',
  'conflicting owner reads', 'ambiguous retry evidence', 'publication head', 'publication launch']) {
  test(`terminal repair with ${scenario} keeps its cap slot and refuses replay`, async t => {
    const f = fixture(t);
    const { epoch } = reserveRepairEpoch(f);
    if (scenario.startsWith('publication')) {
      const field = scenario === 'publication head' ? 'publicationHead' : 'publicationLaunch';
      const path = hammerRetryCapFilePath(f.rootDir, f);
      const ledger = readHammerRetryCapLedger(f.rootDir, f);
      ledger.repairEpochs[0][field] = field === 'publicationHead' ? later : 'fixture-publisher';
      writeFileSync(path, JSON.stringify(ledger));
    }
    const readImpl = async selector => {
      const read = launchRead(epoch, 'failed', scenario === 'ambiguous retry evidence' ? 'failed' : null);
      const [owner] = read.rows;
      if (scenario !== 'missing start evidence') owner.execution_started = false;
      if (scenario === 'ambiguous start evidence') owner.execution_started = 'false';
      if (scenario === 'started' || scenario === 'conflicting owner reads' && selector.include_retry_chain) {
        owner.execution_started = true;
      }
      return read;
    };
    assert.equal(await reconcileRepairOwner({ ...f, readImpl }), null);
    const replay = reserveRepairEpoch(f);
    assert.equal(replay.reason, 'repair-worker-terminal');
    assert.ok(replay.epoch.terminalAt);
    assert.equal(replay.epoch.voidReason, undefined);
    const second = reserveRepairEpoch({ ...f, ownerKey: 'second-owner' }).epoch;
    await reconcileRepairOwner({ ...f, readImpl: async () => launchRead(second, 'failed') });
    assert.equal(reserveRepairEpoch({ ...f, ownerKey: 'third-owner' }).epoch.capSuccessor, true);
  });
}

test('legacy dispatch row identity permits terminal retirement and repair publication', async t => {
  for (const targetRepo of [null, 'widgets', repo]) {
    const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
    const readImpl = async () => {
      const read = launchRead(epoch, 'succeeded');
      read.rows[0].target_repo = targetRepo;
      delete read.rows[0].head_sha;
      delete read.rows[0].identity_ambiguous;
      return read;
    };
    const observed = await reconcileRepairOwner({ ...f, headSha: head, readImpl,
      readPublisher: async () => ({ ok: true, rowHeadSha: head, launchRequestId: 'fixture-launch' }) });
    assert.equal(observed.publicationHead, head);
    assert.equal(observed.ownerState, 'terminal');
  }
});

test('explicit dispatch identity contradictions retain repair custody', async t => {
  for (const mismatch of [{ identity_ambiguous: true }, { target_repo: 'other/widgets' },
    { head_sha: head }, { idempotency_key: 'foreign-key' }]) {
    const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
    const observed = await observeRepairOwner({ ...f, epoch, readImpl: async () => {
      const read = launchRead(epoch);
      Object.assign(read.rows[0], mismatch);
      return read;
    } });
    assert.equal(observed.ownerState, 'unknown');
  }
});

test('a mismatched replay still records retirement of an observed terminal owner', t => {
  const f = fixture(t);
  const replay = reserveRepairEpoch(f).epoch;
  bindRepairHead({ ...f, epochId: replay.id, headSha: head });
  const pending = reserveRepairEpoch({ ...f, headSha: head, ownerKey: 'second' }).epoch;
  const now = '2026-11-20T01:00:00.000Z';
  assert.deepEqual(reserveRepairEpoch({ ...f, headSha: head, now,
    ownerSnapshot: pending, terminalOwner: { ...pending, ownerState: 'terminal', ownerLaunch: 'ended-launch' } }),
  { ok: false, reason: 'repair-head-mismatch' });
  const retired = readHammerRetryCapLedger(f.rootDir, f).repairEpochs.find(epoch => epoch.id === pending.id);
  assert.equal(retired.terminalAt, now);
  assert.equal(retired.terminalLaunch, 'ended-launch');
  assert.equal(pendingRepairEpoch(f.rootDir, f), null);
});

test('a concurrent owner observation invalidates the terminal reservation snapshot', async t => {
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  const terminalOwner = await observeRepairOwner({ ...f, epoch, readImpl: async () => launchRead(epoch) });
  assert.equal(terminalOwner.ownerState, 'terminal');
  await reconcileRepairOwner({ ...f, readImpl: async () => launchRead(epoch, 'running') });
  const successor = reserveRepairEpoch({ ...f, ownerKey: 'fresh-key', terminalOwner, ownerSnapshot: epoch });
  assert.equal(successor.reason, 'repair-owned');
  const { repairEpochs } = readHammerRetryCapLedger(f.rootDir, f);
  assert.equal(repairEpochs.length, 1);
  assert.equal(repairEpochs[0].ownerState, 'live');
  assert.equal(repairEpochs[0].terminalAt, undefined);
});

test('repair replay cannot supply scope for a legacy epoch or replace stored scope', t => {
  const legacy = fixture(t), scoped = fixture(t);
  const oldEpoch = reserveRepairEpoch(legacy).epoch;
  const newEpoch = reserveRepairEpoch({ ...scoped, dispatchProjectRef: 'fixture-project' }).epoch;
  const replay = reserveRepairEpoch({ ...legacy, dispatchProjectRef: 'fixture-project' });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.epoch, oldEpoch);
  assert.deepEqual(reserveRepairEpoch({ ...scoped, dispatchProjectRef: 'other-project' }),
    { ok: false, reason: 'repair-project-mismatch' });
  assert.deepEqual(pendingRepairEpoch(scoped.rootDir, scoped), newEpoch);
});

test('watcher observation returns a new pending reservation installed during its read', async t => {
  const f = fixture(t), initial = reserveRepairEpoch(f).epoch;
  let current, reads = 0;
  const observed = await reconcileRepairOwner({ ...f, headSha: head, readImpl: async () => {
    if (++reads === 1) {
      bindRepairHead({ ...f, epochId: initial.id, headSha: head });
      current = reserveRepairEpoch({ ...f, headSha: head, ownerKey: 'fresh-key' }).epoch;
    }
    return launchRead(initial);
  }, readPublisher: async () => ({ ok: true, launchRequestId: 'fixture-launch', rowHeadSha: head }) });
  assert.equal(reads, 2);
  assert.equal(observed.id, current.id);
  assert.equal(observed.publicationHead, undefined);
  assert.equal(pendingRepairEpoch(f.rootDir, f).id, current.id);
});

for (const fault of ['provision-failed', 'workspace-wait timeout',
  'hammer-wall-clock-exceeded while waiting for a workspace',
  'controller-setup-failed', 'quota-exhausted', 'credential-outage']) {
  test(`${fault} refunds review and closer spend and leaves evidence`, t => {
    const f = fixture(t), db = reviewDb(t);
    assert.equal(isHarnessFault(fault), true);
    assert.equal(classifyCloserOutcome({ reason: fault }).kind, 'inconclusive');
    db.prepare(`UPDATE reviewed_prs SET review_status='failed', failure_message=?, failed_at=?,
      reviewer_session_uuid='synthetic-session'`).run(fault, '2026-01-01T00:00:00Z');
    let row = db.prepare('SELECT * FROM reviewed_prs').get();
    const refund = refundReviewHarnessFault({ ...f, db, row, now: Date.parse('2026-01-01T00:01:00Z') });
    assert.equal(refund.row.review_attempts, 2);
    assert.equal(refund.row.infra_auto_recover_attempts, 1);
    assert.match(refund.row.failure_message, /harness-budget-refunded/);
    const path = hammerRetryCapFilePath(f.rootDir, f);
    const before = statSync(path);
    const contents = readFileSync(path, 'utf8');
    row = refundReviewHarnessFault({ ...f, db, row: refund.row }).row;
    assert.equal(statSync(path).ino, before.ino, 'applied path never rewrites the ledger');
    assert.equal(readFileSync(path, 'utf8'), contents);
    assert.equal(row.review_attempts, 2);
    recordHammerRetryDispatch(f.rootDir, f, { jobKey: old, headSha: old, launchRequestId: 'fault-launch' });
    assert.equal(refundCloserSelfError(f.rootDir, f, {
      jobKey: old, headSha: old, launchRequestId: 'fault-launch' }).refunded, true);
    assert.equal(readHammerRetryCapLedger(f.rootDir, f).lifetimeAttemptCount, 0);
  });
}
test('structured workspace wait evidence refunds an outer wall-clock stop', () => {
  assert.equal(classifyCloserOutcome({
    reason: 'hammer-wall-clock-exceeded',
    failureClass: 'workspace_wait',
    failureDetail: 'Supervisor expired while waiting for a workspace',
  }).kind, 'inconclusive');
  assert.equal(classifyCloserOutcome({
    reason: 'conflict-primary-unproven',
    failureDetail: 'workspace-wait timeout',
  }).kind, 'real');
});

test('real findings and unqualified wall-clock expiry remain charged', () => {
  for (const reason of ['predicate-failed', 'conflict-primary-unproven', 'hammer-wall-clock-exceeded']) {
    assert.equal(isHarnessFault(reason), false);
  }
});

test('free-text detail and bare signal exits do not refund unregistered stops', () => {
  for (const detail of ['Command failed with code 143', 'helper exit 142',
    'waiting for a workspace wall clock', 'workspace-wait timeout']) {
    assert.equal(classifyCloserOutcome({ reason: 'unregistered-real-stop',
      failureClass: 'runtime_timeout', failureDetail: detail }).kind, 'real');
  }
  for (const failure of ['Command failed with code 143', 'helper exit 142']) {
    assert.equal(isHarnessFault(failure), false);
  }
  assert.equal(isHarnessFault('Command failed with code 143: provision-failed'), true);
});

test('harness refunds have a PR-wide cap and bounded failure evidence', t => {
  const f = fixture(t), db = reviewDb(t);
  for (let i = 0; i < REVIEW_HARNESS_REFUND_CAP + 3; i++) {
    db.prepare(`UPDATE reviewed_prs SET review_status='failed', failed_at=?,
      failure_message=?, reviewer_head_sha=?`).run(`failure-${i}`,
      `[hcp-unavailable] ${'x'.repeat(2000)}`, i % 2 ? head : old);
    const row = db.prepare('SELECT * FROM reviewed_prs').get();
    const result = refundReviewHarnessFault({ ...f, db, row });
    assert.equal(result.row.review_attempts, row.review_attempts - (i < REVIEW_HARNESS_REFUND_CAP ? 1 : 0));
  }
  const refunds = Object.values(readHammerRetryCapLedger(f.rootDir, f).reviewHarnessRefunds);
  assert.equal(refunds.length, REVIEW_HARNESS_REFUND_CAP);
  assert.ok(refunds.every(refund => refund.failure.length <= 512));
});

test('harness refund clamps nullable legacy attempt counters to zero once', t => {
  const f = fixture(t), db = new Database(':memory:');
  t.after(() => db.close());
  // Synthetic legacy schema: the production schema already declares NOT NULL.
  db.exec(`CREATE TABLE reviewed_prs (repo TEXT, pr_number INTEGER, review_status TEXT,
    failed_at TEXT, failure_message TEXT, reviewer_session_uuid TEXT, reviewer_head_sha TEXT,
    review_attempts INTEGER, infra_auto_recover_attempts INTEGER)`);
  db.prepare(`INSERT INTO reviewed_prs VALUES (?,?,'failed','2026-01-01T00:00:00Z',
    '[hcp-unavailable]','legacy-session',?,NULL,NULL)`).run(repo, prNumber, old);
  const row = db.prepare('SELECT * FROM reviewed_prs').get();
  const refunded = refundReviewHarnessFault({ ...f, db, row });
  assert.equal(refunded.row.review_status, 'pending-upstream');
  assert.equal(refunded.row.review_attempts, 0);
  assert.equal(refunded.row.infra_auto_recover_attempts, 0);
  const replay = refundReviewHarnessFault({ ...f, db, row: refunded.row });
  assert.equal(replay.row.review_attempts, 0);
  assert.equal(replay.receipt.id, refunded.receipt.id);
});

test('watcher reconciliation resolves reviewed heads while pending custody takes precedence', async t => {
  const f = fixture(t);
  const options = { ...f, headSha: head, includeReviewedHead: true, now: Date.now(),
    readImpl: async () => ({ ok: false }) };
  assert.equal(await reconcileRepairOwner(options), null);
  const first = reserveRepairEpoch(f).epoch;
  bindRepairHead({ ...f, epochId: first.id, headSha: head });
  assert.equal(await reconcileRepairOwner({ ...options, includeReviewedHead: false }), null);
  assert.equal((await reconcileRepairOwner(options)).id, first.id);
  assert.equal(await reconcileRepairOwner({ ...options, headSha: later }), null);
  const second = reserveRepairEpoch({ ...f, headSha: head, ownerKey: 'second-owner' }).epoch;
  assert.equal((await reconcileRepairOwner(options)).id, second.id);
  const retired = await reconcileRepairOwner({ ...options,
    now: options.now + REPAIR_OWNER_OBSERVE_MS,
    readImpl: async () => launchRead(second) });
  assert.equal(retired.id, first.id, 'retirement still falls back to the reviewed-head epoch');
  assert.equal(pendingRepairEpoch(f.rootDir, f), null);
});

test('watcher reconciliation retires a positively identified terminal repair and projects ownerless', async t => {
  const { resolveTtmOwner } = await import('../src/ttm-owner.mjs');
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  assert.equal(await reconcileRepairOwner({ ...f, readImpl: async () => launchRead(epoch, 'failed') }), null);
  assert.equal(pendingRepairEpoch(f.rootDir, f), null);
  assert.ok(readHammerRetryCapLedger(f.rootDir, f).repairEpochs[0].terminalAt);
  assert.equal(resolveTtmOwner({ repairEpoch: pendingRepairEpoch(f.rootDir, f),
    review: { status: 'posted', suppressed: true } }, new Date().toISOString()).owner, null);
});

test('repair observation bounds cadence and retains live, early absent and unreadable owners', async t => {
  for (const state of ['live', 'early-absent', 'unreadable', 'unproven-absent', 'retry']) {
    const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
    const epoch = reserveRepairEpoch(f).epoch;
    const now = Date.parse(f.now) + (state === 'early-absent' ? 1000 : 60 * 60_000);
    let reads = 0;
    const readImpl = async () => {
      reads++;
      if (state === 'unreadable') return { ok: false };
      if (state.includes('absent')) return { ok: true, roots: [],
        ...(state === 'unproven-absent' ? {} : { absenceProof: {
          version: 1, kind: 'canonical-exact-selector-absence' } }) };
      return state === 'retry' ? launchRead(epoch, 'failed', 'running') : launchRead(epoch, 'running');
    };
    const waits = [];
    const observeWait = async wait => waits.push(wait.waitClass);
    assert.ok(await reconcileRepairOwner({ ...f, now, readImpl, observeWait }));
    const count = reads;
    assert.ok(await reconcileRepairOwner({ ...f, now: now + 1000, readImpl, observeWait }));
    assert.equal(reads, count, 'no repeated SDK read inside the cadence');
    assert.deepEqual(waits, ['unreadable', 'unproven-absent'].includes(state) ? ['repair-owner-unproven'] : []);
    assert.equal(pendingRepairEpoch(f.rootDir, f).terminalAt, undefined);
  }
});

test('overdue unknown repair wait uses the candidate head when a legacy reservation lacks baseHead', async t => {
  const { observeClosureWait } = await import('../src/ama/closure-wait.mjs');
  for (const baseHead of [undefined, null, '', old]) {
    const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
    const epoch = reserveRepairEpoch(f).epoch;
    const ledger = readHammerRetryCapLedger(f.rootDir, f);
    if (baseHead === undefined) delete ledger.repairEpochs[0].baseHead;
    else ledger.repairEpochs[0].baseHead = baseHead;
    writeFileSync(hammerRetryCapFilePath(f.rootDir, f), JSON.stringify(ledger));
    const waits = [], pages = [];
    const observeWait = args => {
      waits.push(args);
      return observeClosureWait({ ...args, pageImpl: async () => pages.push(args) });
    };
    const now = Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS;
    const args = { ...f, headSha: head, now, observeWait,
      readImpl: async () => ({ ok: false, reason: 'dispatch-read-unavailable' }) };
    const observed = await reconcileRepairOwner(args);
    await reconcileRepairOwner({ ...args, now: now + REPAIR_OWNER_OBSERVE_MS });
    assert.equal(observed.ownerState, 'unknown');
    assert.equal(observed.terminalAt, undefined);
    assert.equal(observed.reviewHead, null);
    assert.equal(waits.length, 2);
    for (const wait of waits) {
      assert.equal(wait.headSha, `${baseHead || head}:${epoch.id}`);
      assert.equal(wait.waitClass, 'repair-owner-unproven');
      assert.equal(wait.immediate, true);
    }
    assert.equal(pages.length, 1, 'the durable wait receipt deduplicates repeated observations');
  }
});

for (const scoped of [false, true]) test(`repeated overdue ${scoped ? 'scoped' : 'legacy unscoped'} dispatch absence pages once and projects operator custody`, async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z',
    ...(scoped ? { dispatchProjectRef: 'fixture-project' } : {}) };
  const epoch = reserveRepairEpoch(f).epoch;
  assert.equal(Object.hasOwn(epoch, 'dispatchProjectRef'), scoped);
  let reads = 0;
  const readImpl = async selector => {
    reads++;
    assert.deepEqual(selector, { idempotency_key: f.ownerKey,
      ...(scoped ? { project_ref: f.dispatchProjectRef, repo } : {}) });
    return { ok: true, roots: [], absenceProof: {
      version: 1, kind: 'canonical-exact-selector-absence' } };
  };
  const pages = [];
  const { observeClosureWait } = await import('../src/ama/closure-wait.mjs');
  const observeWait = args => observeClosureWait({ ...args, pageImpl: async (message, options) => {
    pages.push({ args, message, options });
  } });
  const first = await reconcileRepairOwner({ ...f, now: Date.parse(f.now) + 1000, readImpl, observeWait });
  assert.equal(first.ownerState, 'absent');
  assert.equal(first.absentObservations, 1);
  assert.equal(pages.length, 0);
  const overdue = await reconcileRepairOwner({ ...f, now: Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS + 1000,
    readImpl, observeWait });
  assert.equal(overdue.ownerState, 'absent-unfenced');
  assert.equal(overdue.absentObservations, 2);
  assert.equal(overdue.terminalAt, undefined);
  assert.equal(reads, 2);
  assert.deepEqual(pendingRepairEpoch(f.rootDir, f), overdue);
  assert.deepEqual(readHammerRetryCapLedger(f.rootDir, f).repairEpochs, [overdue]);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].args.immediate, true);
  assert.equal(pages[0].args.waitClass, 'repair-absent-unfenced');
  assert.equal(pages[0].options.severity, 'SEV1');
  await reconcileRepairOwner({ ...f, now: Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS + 32_000,
    readImpl, observeWait });
  assert.equal(reads, 3);
  assert.equal(pendingRepairEpoch(f.rootDir, f).terminalAt, undefined);
  assert.equal(pages.length, 1);
  const { nextAction, deriveNextActionSnapshot } = await import('../src/pr-next-action.mjs');
  const action = nextAction(deriveNextActionSnapshot({ subjectKey: `${repo}#${prNumber}`, head: old,
    observedAt: new Date(Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS + 1000).toISOString(),
    observations: { pr: { state: 'OPEN', headSha: old, labels: [] },
      policy: { autonomousMergeExecutionEnabled: true }, progress: { repairEpoch: overdue } } }));
  assert.equal(action.reason, 'repair-absent-unfenced');
  assert.equal(action.actor, 'operator');
  const { resolveTtmOwner } = await import('../src/ttm-owner.mjs');
  assert.equal(resolveTtmOwner({ repairEpoch: overdue }).owner, 'operator');
});

test('failed retry-chain lookup retains repair custody as unknown', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
  const epoch = reserveRepairEpoch(f).epoch;
  const now = Date.parse(f.now) + 60 * 60_000;
  let reads = 0;
  const readImpl = async selector => {
    reads++;
    if (selector.idempotency_key) return launchRead(epoch);
    assert.deepEqual(selector, { launch_request_ids: ['fixture-launch'], include_retry_chain: true });
    return { ok: false, reason: 'timeout' };
  };
  const observed = await reconcileRepairOwner({ ...f, now, readImpl, observeWait: async wait => {
    assert.equal(wait.waitClass, 'repair-owner-unproven');
  } });
  assert.equal(reads, 2);
  assert.equal(observed.id, epoch.id);
  assert.equal(observed.ownerState, 'unknown');
  assert.equal(observed.ownerLaunch, 'fixture-launch');
  assert.equal(pendingRepairEpoch(f.rootDir, f).terminalAt, undefined);
});

test('legacy CWP absence requires a scoped canonical read, elapsed grace and no submission custody', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z',
    cause: 'conflict-without-owner', ownerKey: `cwp-${'a'.repeat(24)}` };
  const epoch = reserveRepairEpoch(f).epoch;
  const selector = { idempotency_key: f.ownerKey, repo };
  const overdue = Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS;
  const proof = { version: 1, kind: 'canonical-exact-selector-absence',
    grant_id: 'cwp-repository-dispatch-read', observed_at: new Date(overdue).toISOString(), selector };
  let response = { schema_version: 1, complete: true, status: 'not_found', items: [], roots: [],
    retry_edges: [], scope_complete: true, absence_proof: proof };
  const readImpl = (request, options) => readDispatchLaunches(request, { ...options, dispatchSession: {
    async dispatchLookup(payload) {
      assert.deepEqual(payload, selector);
      if (response instanceof Error) throw response;
      return response;
    },
  } });
  const pages = [];
  const options = { ...f, headSha: head, epoch, readImpl, observeWait: async wait => pages.push(wait) };
  assert.equal((await observeRepairOwner({ ...options, now: overdue - 1 })).ownerState, 'unknown');

  const unlock = tryAcquireCloserIntentLock(f.rootDir, f);
  assert.ok(unlock);
  try {
    assert.equal(await observeRepairOwner({ ...options, now: overdue }), epoch);
  } finally { unlock(); }
  const intent = amaCloserDispatchFilePath(f.rootDir, { ...f, headSha: later });
  writeFileSync(intent, JSON.stringify({ repo, prNumber, state: 'dispatch-interrupted' }));
  assert.equal((await observeRepairOwner({ ...options, now: overdue })).ownerState, 'unknown');
  rmSync(intent);

  const first = await reconcileRepairOwner({ ...options, now: overdue });
  assert.equal(first.ownerState, 'absent');
  assert.equal(first.absentObservations, 1);
  const second = await reconcileRepairOwner({ ...options, now: overdue + REPAIR_OWNER_OBSERVE_MS });
  assert.equal(second.ownerState, 'absent-unfenced');
  assert.deepEqual(pages.map(page => page.waitClass), ['repair-absent-unfenced']);
  assert.match(pages[0].reason, /operator PR update cannot supersede this unscoped reservation/);
  const { deriveNextActionSnapshot, nextAction } = await import('../src/pr-next-action.mjs');
  const action = nextAction(deriveNextActionSnapshot({ subjectKey: `${repo}#${prNumber}`, head,
    observations: { pr: { state: 'OPEN', headSha: head, labels: [] },
      policy: { autonomousMergeExecutionEnabled: true }, progress: { repairEpoch: second } } }));
  assert.equal(action.reason, 'repair-absent-unfenced');
  assert.equal(action.actor, 'operator');

  response = Object.assign(new Error('synthetic transport timeout'), { code: 'ETIMEDOUT' });
  const failed = await reconcileRepairOwner({ ...options, now: overdue + 2 * REPAIR_OWNER_OBSERVE_MS });
  assert.equal(failed.ownerState, 'unknown');
  assert.equal(failed.absentObservations, undefined);
  assert.equal(pages.at(-1).waitClass, 'repair-owner-unproven');
  assert.equal(pendingRepairEpoch(f.rootDir, f).id, epoch.id);
});

test('legacy CWP repository-read refusal falls back only to positive keyed ownership', async t => {
  const f = { ...fixture(t), cause: 'conflict-without-owner', ownerKey: `cwp-${'a'.repeat(24)}` };
  const epoch = reserveRepairEpoch(f).epoch;
  for (const [fallback, expected] of [[launchRead(epoch, 'running'), 'live'],
    [launchRead(epoch, 'failed', 'running'), 'live'],
    [{ ok: false, reason: 'lookup-unavailable' }, 'unknown'],
    [{ ok: true, roots: [], absenceProof: { version: 1, kind: 'canonical-exact-selector-absence' } }, 'unknown'],
    [{ ...launchRead(epoch), roots: ['fixture-launch', 'ambiguous-launch'] }, 'unknown'],
    [{ ...launchRead(epoch), rows: [{ ...launchRead(epoch).rows[0], target_repo: 'foreign/repo' }] }, 'unknown']]) {
    const calls = [];
    const observed = await observeRepairOwner({ ...f, epoch, readImpl: async selector => {
      calls.push(selector);
      if (selector.repo) return { ok: false, reason: 'dispatch-read-unavailable', selectorRefused: true };
      return fallback;
    } });
    assert.deepEqual(calls.slice(0, 2), [
      { idempotency_key: epoch.ownerKey, repo }, { idempotency_key: epoch.ownerKey },
    ]);
    assert.equal(observed.ownerState, expected);
    assert.equal(observed.absentObservations, undefined);
  }
});

test('legacy CWP transport failures do not start a second lookup or release custody', async t => {
  const f = { ...fixture(t), cause: 'conflict-without-owner', ownerKey: `cwp-${'a'.repeat(24)}` };
  const epoch = reserveRepairEpoch(f).epoch;
  for (const failure of [
    { ok: false, reason: 'dispatch-read-unavailable', transient: true, timedOut: true },
    { ok: false, reason: 'dispatch-read-unavailable', transient: true, timedOut: false },
    { ok: false, reason: 'dispatch-read-unavailable', transient: false, timedOut: false },
    { ok: false, reason: 'timeout' },
  ]) {
    const calls = [];
    const observed = await observeRepairOwner({ ...f, epoch, readImpl: async selector => {
      calls.push(selector);
      return failure;
    } });
    assert.deepEqual(calls, [{ idempotency_key: epoch.ownerKey, repo }]);
    assert.equal(observed.ownerState, 'unknown');
    assert.equal(observed.terminalAt, undefined);
    assert.equal(observed.absentObservations, undefined);
  }
});

test('legacy CWP fallback accepts real selector refusals and grant-filtered emptiness', async t => {
  const f = { ...fixture(t), cause: 'conflict-without-owner', ownerKey: `cwp-${'a'.repeat(24)}` };
  const epoch = reserveRepairEpoch(f).epoch;
  for (const refusal of [
    Object.assign(new Error('selector unsupported'), { status: 400 }),
    new Error('app-contract dispatch_scope_denied: grant required'),
    { schema_version: 1, status: 'not_found', complete: true, items: [], roots: [], retry_edges: [] },
  ]) {
    const calls = [];
    const owner = launchRead(epoch, 'running');
    const readImpl = (selector, options) => readDispatchLaunches(selector, { ...options,
      dispatchSession: { dispatchLookup: async request => {
        calls.push(request);
        if (request.repo) {
          if (refusal instanceof Error) throw refusal;
          return refusal;
        }
        return { schema_version: 1, status: 'found', complete: true,
          items: owner.rows, roots: owner.roots, retry_edges: owner.retryEdges };
      } },
    });
    const observed = await observeRepairOwner({ ...f, epoch, readImpl });
    assert.deepEqual(calls, [
      { idempotency_key: epoch.ownerKey, repo },
      { idempotency_key: epoch.ownerKey },
      { launch_request_ids: ['fixture-launch'], include_retry_chain: true },
    ]);
    assert.equal(observed.ownerState, 'live');
    assert.equal(observed.absentObservations, undefined);
  }
});

test('CWP absence record errors retain custody and log at the persisted observation cadence', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z',
    cause: 'conflict-without-owner', ownerKey: `cwp-${'a'.repeat(24)}` };
  const epoch = reserveRepairEpoch(f).epoch;
  const overdue = Date.parse(f.now) + REPAIR_ABSENCE_ESCALATE_MS;
  const unlock = tryAcquireCloserIntentLock(f.rootDir, f);
  unlock();
  const path = amaCloserDispatchFilePath(f.rootDir, { ...f, headSha: later });
  const logs = [];
  const options = { ...f, observeWait: async () => {}, logger: { warn: message => logs.push(JSON.parse(message)) },
    readImpl: async () => ({ ok: true, roots: [], absenceProof: {
      version: 1, kind: 'canonical-exact-selector-absence' } }) };
  for (const [index, bytes, errorClass, message] of [
    [0, JSON.stringify({ repo: 'foreign/repo', prNumber }), 'Error', /identity mismatch/],
    [1, '{', 'SyntaxError', /JSON|property name/i],
  ]) {
    writeFileSync(path, bytes);
    const now = overdue + index * REPAIR_OWNER_OBSERVE_MS;
    assert.equal((await reconcileRepairOwner({ ...options, now })).ownerState, 'unknown');
    assert.equal((await reconcileRepairOwner({ ...options, now: now + 1000 })).ownerState, 'unknown');
    assert.equal(logs.length, index + 1);
    assert.equal(logs[index].event, 'repair.cwp_absence_check_failed');
    assert.equal(logs[index].reservationId, epoch.id);
    assert.equal(logs[index].errorClass, errorClass);
    assert.match(logs[index].message, message);
  }
  rmSync(path);
  assert.equal((await reconcileRepairOwner({ ...options,
    now: overdue + 2 * REPAIR_OWNER_OBSERVE_MS })).ownerState, 'absent');
});

test('a moved head needs exact publication evidence from the reservation launch or its retry', async t => {
  for (const [publisher, publishedHead, matched] of [
    ['fixture-launch', head, true], ['retry', head, true],
    ['operator-launch', head, false], ['fixture-launch', later, false],
  ]) {
    const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
    let reads = 0, attestations = 0;
    const observed = await reconcileRepairOwner({ ...f, headSha: head,
      readImpl: async selector => { reads++; return launchRead(epoch, 'failed', selector.include_retry_chain && 'succeeded'); },
      readPublisher: async args => {
        attestations++;
        assert.equal(args.rootDir, f.rootDir);
        assert.equal(args.currentHeadSha, head);
        return { ok: true, launchRequestId: publisher, rowHeadSha: publishedHead };
      } });
    assert.equal(observed?.id, matched ? epoch.id : undefined);
    assert.equal(observed?.publicationHead, matched ? head : undefined);
    assert.equal(reads, 2);
    assert.equal(attestations, 1);
    const stored = readHammerRetryCapLedger(f.rootDir, f).repairEpochs[0];
    assert.equal(stored.reviewHead, null);
    assert.equal(Boolean(stored.terminalAt), !matched);
    assert.equal(stored.publicationHead, matched ? head : undefined);
    if (matched) {
      assert.equal(stored.publicationLaunch, publisher);
      const cached = await reconcileRepairOwner({ ...f, headSha: head.toUpperCase(),
        now: Date.now() + REPAIR_OWNER_OBSERVE_MS * 2,
        readImpl: () => assert.fail('verified publication must survive missed admission ticks') });
      assert.equal(cached.publicationHead, head);
    }
  }
});

test('terminal owner at a foreign head releases custody without resetting spend or rereading', async t => {
  const { resolveTtmOwner } = await import('../src/ttm-owner.mjs');
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  const before = readHammerRetryCapLedger(f.rootDir, f);
  const options = { ...f, headSha: head, readImpl: async () => launchRead(epoch),
    readPublisher: async () => ({ ok: false, reason: 'missing-produced-head-attestation' }) };
  assert.equal(await reconcileRepairOwner(options), null);
  const after = readHammerRetryCapLedger(f.rootDir, f);
  assert.equal(after.repairEpochs[0].terminalReason, 'foreign-head-after-terminal');
  assert.equal(after.repairEpochs[0].reviewHead, null);
  for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount', 'targetRemediationSha']) {
    assert.equal(after[key], before[key]);
  }
  assert.equal(resolveTtmOwner({ repairEpoch: pendingRepairEpoch(f.rootDir, f),
    review: { status: 'posted', suppressed: true } }).owner, null);
  assert.equal(await reconcileRepairOwner({ ...options, now: Date.now() + 60_000,
    readImpl: () => assert.fail('retired epochs must not be re-observed') }), null);
});

test('attestation failures and live retries at moved heads keep custody', async t => {
  for (const [status, retry, reason] of [
    ['failed', null, 'head-attestation-chain-read-failed'],
    ['failed', null, 'invalid-produced-head-attestation'],
    ['running', null, 'missing-produced-head-attestation'],
    ['failed', 'running', 'missing-produced-head-attestation'],
  ]) {
    const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
    const observed = await reconcileRepairOwner({ ...f, headSha: head,
      readImpl: async () => launchRead(epoch, status, retry),
      readPublisher: async () => ({ ok: false, reason }) });
    assert.equal(observed.id, epoch.id);
    assert.equal(pendingRepairEpoch(f.rootDir, f).terminalAt, undefined);
  }
});

test('default repair publisher forwards HQ root and bounded exec options', async t => {
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  let calls = 0;
  const observed = await reconcileRepairOwner({ ...f, headSha: head, hqRoot: '/fixture/hq',
    readImpl: async () => launchRead(epoch),
    execFileImpl: async (command, args, options) => {
      calls++;
      assert.equal(command, 'hq');
      assert.deepEqual(args, ['attest', 'chain', '--root', '/fixture/hq', '--repo', repo,
        '--pr', String(prNumber), '--json']);
      assert.equal(options.timeout, 8000);
      return { stdout: JSON.stringify([{ kind: 'produced', valid: true, head_sha: head,
        payload: { launch_request_id: 'fixture-launch', worker_class: 'codex' } }]) };
    } });
  assert.equal(calls, 1);
  assert.equal(observed.publicationHead, head);
  assert.equal(pendingRepairEpoch(f.rootDir, f).publicationLaunch, 'fixture-launch');
});

// Exercise the existing cross-process flock rather than a mocked in-process
// read/modify/write. A competing observer may retry EBUSY, never steal custody.
test('22 concurrent reservation runs each retain exactly one repair owner', async t => {
  const f = fixture(t);
  const script = new URL('./helpers/repair-reservation-writer.mjs', import.meta.url);
  const writers = Array.from({ length: 4 }, (_, writer) => ({ ownerKey: `writer-${writer}` }));
  await withFixtureProcesses(script, writers, async contenders => {
    for (let round = 0; round < 22; round++) {
      const roundRoot = join(f.rootDir, String(round));
      const replies = await Promise.all(contenders.map(send => send({ ...f, rootDir: roundRoot })));
      for (const reply of replies) assert.ok(reply.result, reply.error);
      const outcomes = replies.map(reply => reply.result);
      assert.equal(outcomes.filter(outcome => outcome.ok).length, 1);
      assert.deepEqual(outcomes.filter(outcome => !outcome.ok).map(outcome => outcome.reason),
        ['repair-owned', 'repair-owned', 'repair-owned']);
      assert.equal(readHammerRetryCapLedger(roundRoot, f).repairEpochs.length, 1);
    }
  }, { timeoutMs: 15_000 });
});

test('a reused reservation contender refuses invalid input and keeps the next trial independent', async t => {
  const f = fixture(t);
  const script = new URL('./helpers/repair-reservation-writer.mjs', import.meta.url);
  await withFixtureProcesses(script, [{ ownerKey: f.ownerKey }], async ([send]) => {
    assert.deepEqual(await send({ ...f, headSha: 'invalid' }), { error: 'invalid repair identity' });
    assert.equal(pendingRepairEpoch(f.rootDir, f), null);
    const { result } = await send(f);
    assert.equal(result.ok, true);
    assert.equal(pendingRepairEpoch(f.rootDir, f).id, result.epoch.id);
  }, { timeoutMs: 15_000 });
});

test('a fixture contender that exits mid-command fails the round', async t => {
  const f = fixture(t);
  const script = pathToFileURL(join(f.rootDir, 'exit.mjs'));
  writeFileSync(script, "process.once('message', () => process.exit(23)); process.send('ready');\n");
  await assert.rejects(withFixtureProcesses(script, [{}], ([send]) => send('run'), { timeoutMs: 15_000 }),
    error => error.name === 'AbortError' && /Fixture process (disconnected|exited)/.test(error.cause?.message));
});

for (const phase of ['exchange', 'exit']) test(`a wedged fixture contender has a bounded ${phase} wait and is reaped`, async t => {
  const f = fixture(t);
  const script = pathToFileURL(join(f.rootDir, 'wedged.mjs'));
  writeFileSync(script, `
process.on('message', command => { if (command === 'identify') process.send(process.pid); });
process.on('disconnect', () => {});
setInterval(() => {}, 1000);
process.send('ready');
`);
  let pid;
  await assert.rejects(withFixtureProcesses(script, [{}], async ([send]) => {
    pid = await send('identify');
    if (phase === 'exchange') await send('wedge');
  }, { timeoutMs: 2_000 }), error => {
    const diagnostic = phase === 'exchange' ? error.cause?.message : error.message;
    assert.match(diagnostic, new RegExp(`wedged\\.mjs worker 0 \\(pid ${pid}\\): ${phase}`));
    assert.match(diagnostic, /timed out after 2000ms/);
    return true;
  });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('PR-update helper reserves an exhausted review epoch before launch and rejects queued custody', async t => {
  const f = fixture(t);
  const { openReviewStateDb } = await import('../src/review-state.mjs');
  const { getFollowUpJobDir } = await import('../src/follow-up-jobs.mjs');
  const { main } = await import('../bin/repair-in-place.mjs');
  const db = openReviewStateDb(f.rootDir);
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,
    review_status,reviewer_head_sha,rereview_reason)
    VALUES (?,?,'2026-01-01T00:00:00Z','synthetic','open','posted',?,?)`)
    .run(repo, prNumber, old, 'closure-retry-exhausted');
  db.close();
  const dir = getFollowUpJobDir(f.rootDir, 'pending');
  mkdirSync(dir, { recursive: true });
  const { followUpJobFilePrefix } = await import('../src/follow-up-job-names.mjs');
  const queued = join(dir, `${followUpJobFilePrefix(repo, prNumber)}synthetic-queue.json`);
  writeFileSync(queued, JSON.stringify({ jobId: 'synthetic-queue', repo, prNumber,
    status: 'pending', revisionRef: old }));
  const argv = [f.rootDir, repo, String(prNumber), old, f.ownerKey, 'false', '', '', 'fixture-project'];
  const held = await main(argv);
  assert.equal(held.reason, 'remediation-owned');
  assert.equal(pendingRepairEpoch(f.rootDir, f), null);
  rmSync(queued);
  const result = await main(argv, mockRepairDispatchScope(t));
  assert.equal(result.ok, true);
  assert.match(result.epoch.id, /^repair-/);
  assert.equal(result.epoch.ownerKey, f.ownerKey);
});

test('canonical next action and health retain the reserved repair owner across spent budgets', async t => {
  const f = fixture(t), epoch = reserveRepairEpoch(f).epoch;
  const { nextAction, deriveNextActionSnapshot } = await import('../src/pr-next-action.mjs');
  const { resolveTtmOwner } = await import('../src/ttm-owner.mjs');
  const base = { subjectKey: `${repo}#${prNumber}`, head: old, observedAt: '2026-01-01T00:00:00Z',
    observations: { pr: { state: 'OPEN', headSha: old, labels: [] },
      policy: { autonomousMergeExecutionEnabled: true, hammerCap: { lifetimeExhausted: true } },
      progress: { repairEpoch: epoch } } };
  const action = nextAction(deriveNextActionSnapshot(base));
  assert.equal(action.reason, 'repair-in-place-owned');
  assert.equal(action.actor, 'remediator');
  assert.equal(action.queue.intent, 'owned');
  assert.ok(action.evidenceRefs.includes(`repair-epoch:${epoch.id}`));
  assert.equal(resolveTtmOwner({ repairEpoch: epoch, review: { status: 'posted', suppressed: true } }).owner,
    'repair-worker');
  const closed = nextAction(deriveNextActionSnapshot({ ...base,
    observations: { ...base.observations, pr: { state: 'CLOSED', headSha: old } } }));
  assert.equal(closed.action, 'done');
  const held = nextAction(deriveNextActionSnapshot({ ...base,
    observations: { ...base.observations, pr: { state: 'OPEN', headSha: old, isDraft: true } } }));
  assert.equal(held.action, 'operator-hold');
});

test('final rescue: terminal invalid publication escalates without retiring or granting review', async t => {
  const { resolveTtmOwner } = await import('../src/ttm-owner.mjs');
  for (const reason of ['missing-launch-request-id', 'missing-worker-class',
    'invalid-produced-head-attestation', 'head-attestation-chain-read-failed']) {
    const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
    const epoch = reserveRepairEpoch(f).epoch;
    const pages = [];
    const { observeClosureWait } = await import('../src/ama/closure-wait.mjs');
    const observeWait = args => observeClosureWait({ ...args, pageImpl: async () => pages.push(args) });
    const options = { ...f, headSha: head, readImpl: async () => launchRead(epoch, 'failed'),
      readPublisher: async () => ({ ok: false, reason }), observeWait };
    const at = Date.parse(f.now) + 1000;
    await reconcileRepairOwner({ ...options, now: at });
    const held = await reconcileRepairOwner({ ...options, now: at + REPAIR_ABSENCE_ESCALATE_MS + 1 });
    assert.equal(held.terminalAt, undefined);
    assert.equal(held.reviewHead, null);
    assert.equal(held.publicationHead, undefined);
    assert.equal(resolveTtmOwner({ repairEpoch: held }).owner, 'operator', reason);
    const { nextAction, deriveNextActionSnapshot } = await import('../src/pr-next-action.mjs');
    const action = nextAction(deriveNextActionSnapshot({ subjectKey: `${repo}#${prNumber}`, head,
      observedAt: new Date(at + REPAIR_ABSENCE_ESCALATE_MS + 1).toISOString(),
      observations: { pr: { state: 'OPEN', headSha: head, labels: [] },
        policy: { autonomousMergeExecutionEnabled: true }, progress: { repairEpoch: held } } }));
    assert.equal(action.actor, 'operator');
    assert.equal(action.reason, 'repair-publication-unproven');
    assert.equal(pages.length, 1);
    assert.equal(pages[0].waitClass, 'repair-publication-unproven');
    await reconcileRepairOwner({ ...options, now: at + REPAIR_ABSENCE_ESCALATE_MS + 32_000 });
    assert.equal(pages.length, 1, 'operator page must be durable and deduplicated');
  }
});

test('final rescue: live negative publisher cache expires and invalidates on owner or head changes', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
  const epoch = reserveRepairEpoch(f).epoch;
  let ownerState = 'running', reads = 0, publisherReads = 0;
  const options = { ...f, headSha: head,
    readImpl: async () => { reads++; return launchRead(epoch, ownerState); },
    readPublisher: async () => { publisherReads++; return { ok: false, reason: 'missing-produced-head-attestation' }; } };
  const at = Date.parse(f.now) + 1000;
  await reconcileRepairOwner({ ...options, now: at });
  await reconcileRepairOwner({ ...options, now: at + 31_000 });
  assert.equal(reads, 4, 'dispatch ownership must remain freshly observed');
  assert.equal(publisherReads, 1, 'same live missing publisher should be cached');
  await reconcileRepairOwner({ ...options, now: at + 121_000 });
  assert.equal(publisherReads, 2, 'a negative result cannot hide later publication forever');
  await reconcileRepairOwner({ ...options, headSha: later, now: at + 152_000 });
  assert.equal(publisherReads, 3, 'new head invalidates the cache');
  ownerState = 'failed';
  assert.equal(await reconcileRepairOwner({ ...options, headSha: later, now: at + 183_000 }), null);
  assert.equal(publisherReads, 4, 'terminal owner must force a fresh publisher read');
});

test('decision-held negative publisher cache expires and follows the observed head and retry family', async t => {
  const f = { ...fixture(t), now: '2026-01-01T00:00:00Z' };
  const epoch = reserveRepairEpoch(f).epoch;
  const at = Date.parse(f.now) + 1000;
  let retry = null, ownerReads = 0, publisherReads = 0;
  const options = { ...f, headSha: head,
    readImpl: async () => { ownerReads++; return launchRead(epoch, 'blocked_needs_decision', retry); },
    readWorker: async () => ({ ok: false }),
    readPublisher: async () => { publisherReads++; return { ok: false, reason: 'missing-produced-head-attestation' }; },
    observeWait: () => assert.fail('the reservation is younger than the escalation interval'),
  };
  await reconcileRepairOwner({ ...options, now: at });
  await reconcileRepairOwner({ ...options, now: at + 30_000 });
  assert.equal(ownerReads, 4);
  assert.equal(publisherReads, 1);
  const transient = await reconcileRepairOwner({ ...options, now: at + 40_000,
    readImpl: async () => ({ ok: false }) });
  assert.equal(transient.publisherObservation.observations, 1);
  await reconcileRepairOwner({ ...options, now: at + 50_000 });
  assert.equal(publisherReads, 1);
  retry = 'failed';
  await reconcileRepairOwner({ ...options, now: at + 60_000 });
  assert.equal(publisherReads, 2);
  await reconcileRepairOwner({ ...options, headSha: later, now: at + 90_000 });
  assert.equal(publisherReads, 3);
  await reconcileRepairOwner({ ...options, headSha: later, now: at + 210_000 });
  assert.equal(publisherReads, 4);
});

test('final rescue: timestamp-only successor interleavings preserve identity fences', async t => {
  let admitted = 0;
  for (let trial = 0; trial < 20; trial++) {
    const f = fixture(t);
    reserveRepairEpoch(f);
    const file = hammerRetryCapFilePath(f.rootDir, f);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(data.repairEpochs[0], { ownerLaunch: 'fixture-launch', ownerState: 'terminal',
      ownerObservedAt: '2026-01-01T00:00:00Z' });
    writeFileSync(file, JSON.stringify(data));
    const snapshot = pendingRepairEpoch(f.rootDir, f);
    data.repairEpochs[0].ownerObservedAt = '2026-01-01T00:01:00Z';
    writeFileSync(file, JSON.stringify(data));
    const successor = reserveRepairEpoch({ ...f, ownerKey: 'next', ownerSnapshot: snapshot,
      terminalOwner: { ...snapshot, ownerState: 'terminal', ownerLaunch: 'fixture-launch' } });
    admitted += successor.ok === true;
  }
  assert.equal(admitted, 20, 'all 20 timestamp-only interleavings must admit the proven successor');
  for (const change of [{ ownerLaunch: 'another-launch' }, { publicationHead: head },
    { ownerState: 'live' }]) {
    const f = fixture(t), snapshot = reserveRepairEpoch(f).epoch;
    const file = hammerRetryCapFilePath(f.rootDir, f);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(data.repairEpochs[0], change);
    writeFileSync(file, JSON.stringify(data));
    const successor = reserveRepairEpoch({ ...f, ownerKey: 'next', ownerSnapshot: snapshot,
      terminalOwner: { ...snapshot, ownerState: 'terminal', ownerLaunch: 'fixture-launch' } });
    assert.equal(successor.ok, false, JSON.stringify(change));
  }
});

test('operator supersession ignores only monotonic absence growth and observation time', t => {
  for (const change of [
    { absentObservations: 4, ownerObservedAt: '2026-01-01T00:12:00Z' },
    { absentObservations: 2 },
    { absentObservations: null },
    { ownerState: 'live', absentObservations: 4 },
    { ownerLaunch: 'new-launch', absentObservations: 4 },
    { publicationHead: head, absentObservations: 4 },
    { priorSpend: { series: 99 }, absentObservations: 4 },
    { dispatchProjectRef: 'another-project', absentObservations: 4 },
  ]) {
    const f = fixture(t);
    reserveRepairEpoch({ ...f, now: '2026-01-01T00:00:00Z', dispatchProjectRef: 'fixture-project' });
    const file = hammerRetryCapFilePath(f.rootDir, f);
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(ledger.repairEpochs[0], { ownerState: 'absent-unfenced', absentObservations: 3,
      ownerObservedAt: '2026-01-01T00:11:00Z' });
    writeFileSync(file, JSON.stringify(ledger));
    const snapshot = pendingRepairEpoch(f.rootDir, f);
    Object.assign(ledger.repairEpochs[0], change);
    writeFileSync(file, JSON.stringify(ledger));
    const result = reserveRepairEpoch({ ...f, ownerKey: 'operator-successor', ownerSnapshot: snapshot,
      operatorAbsence: { ...snapshot, ownerState: 'absent' } });
    const allowed = change.ownerObservedAt !== undefined;
    assert.equal(result.ok, allowed, JSON.stringify(change));
    if (!allowed) {
      assert.equal(result.reason, 'repair-owned');
      assert.deepEqual(readHammerRetryCapLedger(f.rootDir, f), ledger, 'refusal preserves custody and spend');
    }
  }
});
