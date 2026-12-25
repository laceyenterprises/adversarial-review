import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { observeClosureWait, readActiveClosureCiWait } from '../src/ama/closure-wait.mjs';
import { resolveTtmOwner, observeTtmReviewLane, readTtmOwnerEvidence, pageTtmStuckFlags, createTtmStuckPageReadBudget } from '../src/ttm-owner.mjs';
import { ensureReviewStateSchema, persistPRStateToMirror } from '../src/review-state.mjs';
import { runTtmTrackerWatcherTick } from '../src/ttm-tracker.mjs';

const START = '2026-01-01T00:00:00.000Z';
const at = minutes => new Date(Date.parse(START) + minutes * 60_000).toISOString();
const suppressed = { status: 'pending', suppressed: true, reason: 'hammer-validated-head' };
const hold = { reason: 'companion-wait', releaseCondition: 'hammer-inputs-change', deadline: at(10) };

test('owner resolution selects exactly one owner and names all declined lanes', () => {
  assert.deepEqual(resolveTtmOwner({ review: suppressed }, at(0)), {
    owner: null, reason: 'review suppressed: hammer-validated-head; no live closer; no hold; no operator hold',
  });
  for (const status of ['pending', 'pending-upstream', 'ci-blocked', 'reviewing']) {
    assert.equal(resolveTtmOwner({ review: { status } }, START).owner, 'review-lane');
  }
  assert.equal(resolveTtmOwner({ review: { status: 'posted' } }, START).owner, null, 'completed review alone cannot own the next action');
  assert.equal(resolveTtmOwner({ review: suppressed, closers: [{ live: true }] }, START).owner, 'live-closer');
  assert.equal(resolveTtmOwner({ review: suppressed, holds: [hold] }, START).owner, 'hold');
  assert.match(resolveTtmOwner({ review: suppressed, holds: [hold] }, at(10)).reason, /deadline expired/);
  assert.equal(resolveTtmOwner({ review: suppressed, holds: [{ ...hold, deadline: null }] }, START).owner, null);
  assert.equal(resolveTtmOwner({ review: suppressed, holds: [{ ...hold, releaseCondition: 'somebody acts' }] }, START).owner, null);
  for (const label of ['no-merge-hold', 'do-not-merge', 'merge-agent-skip']) {
    assert.equal(resolveTtmOwner({ review: suppressed, labels: [{ name: label }], closers: [{ live: true }], holds: [hold] }, START).owner, 'operator-hold');
  }
});

function fixture() {
  const db = new Database(':memory:');
  ensureReviewStateSchema(db);
  db.prepare(`INSERT INTO reviewed_prs (repo, pr_number, reviewed_at, reviewer, review_status, revision_ref)
    VALUES ('example/project', 1, ?, 'fixture', 'pending', 'head-a')`).run(START);
  observeTtmReviewLane(db, { repo: 'example/project', prNumber: 1, headSha: 'head-a', ...suppressed, observedAt: START });
  return db;
}

const openPr = async () => ({ prState: 'open' });

test('the mirror queues merge closeout after a finalized close', () => {
  const db = fixture();
  try {
    const read = db.prepare('SELECT pr_state, merged_at, terminal_sync_pending FROM reviewed_prs');
    const markSettled = db.prepare('UPDATE reviewed_prs SET terminal_sync_pending = 0');
    db.prepare("UPDATE reviewed_prs SET pr_state = 'closed'").run();
    const merge = () => persistPRStateToMirror(null, {
      db, repo: 'example/project', prNumber: 1, prState: 'merged', mergedAt: at(7),
    });
    merge();
    merge();
    assert.deepEqual(read.get(), { pr_state: 'merged', merged_at: at(7), terminal_sync_pending: 1 });
    markSettled.run();
    merge();
    assert.equal(read.get().terminal_sync_pending, 0);
  } finally { db.close(); }
});

function tick(db, minutes, options = {}) {
  return runTtmTrackerWatcherTick({ db, now: () => new Date(at(minutes)), env: {}, readLivePr: openPr,
    config: { baseBudgetMinutes: 1000, perRoundBudgetMinutes: 1000 }, logger: { log() {}, error() {} }, ...options });
}

for (const scenario of ['CI stops reporting', 'previous-head CI', 'snapshot refresh', 'tenure evidence unavailable']) {
  test(`posted review stall paging with ${scenario}`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'ttm-closure-wait-'));
    const db = fixture();
    t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
    const repo = 'example/project', prNumber = 1;
    db.prepare("UPDATE reviewed_prs SET review_status = 'posted'").run();
    observeTtmReviewLane(db, { repo, prNumber, headSha: 'head-a', suppressed: false, observedAt: START });
    const headSha = scenario === 'previous-head CI' ? 'head-old' : 'head-a';
    const env = { AMA_CLOSURE_WAIT_BOUND_MS: String(30 * 60_000) };
    const wait = { rootDir, repo, prNumber, headSha, now: Date.parse(START), env,
      pageImpl: () => assert.fail('unexpected closure-wait alert') };
    const ciWait = { ...wait, reason: `action=wait-for-CI actor=ci reason=checks-pending head=${headSha}` };
    await observeClosureWait(ciWait);
    const pages = [];
    const options = { rootDir, hqRoot: rootDir, env,
      deliverAlertFn: async (_, alert) => pages.push(alert.payload.flags.map(flag => flag.flagKind)) };
    const ownerlessSince = db.prepare('SELECT ownerless_since FROM ttm_owner_state').pluck();
    await tick(db, 0, options);
    assert.equal(ownerlessSince.get(), headSha === 'head-a' ? null : START);
    const expiryEnv = { AMA_CLOSURE_WAIT_BOUND_MS: '1' };
    assert.equal(readActiveClosureCiWait(wait, Date.parse(at(1)), expiryEnv), null, 'closure budget expiry takes precedence over freshness');

    let unownedAt = 0;
    if (scenario === 'snapshot refresh') {
      unownedAt = 2;
      await observeClosureWait({ ...wait, now: Date.parse(at(unownedAt)), waitClass: 'snapshot-refresh',
        reason: 'snapshot-refresh-no-progress: daemon:tenure-evidence-unavailable cycles=3' });
    } else if (scenario === 'tenure evidence unavailable') {
      unownedAt = 2;
      await observeClosureWait({ ...wait, now: Date.parse(at(unownedAt)), waitClass: 'tenure-evidence-unavailable',
        reason: `action=wait-for-CI actor=watcher reason=tenure-evidence-unavailable:tenure-build-identity-scope-denied head=${headSha}` });
    } else if (scenario === 'CI stops reporting') {
      const refreshed = await observeClosureWait({ ...ciWait, now: Date.parse(at(5)) });
      assert.equal(refreshed.startedAt, Date.parse(START), 'renewing ownership preserves the paging budget anchor');
      await tick(db, 8, options);
      assert.equal(ownerlessSince.get(), null, 'fresh evidence retains ownership beyond the first observation window');
      unownedAt = 13;
    }
    await tick(db, unownedAt, options);
    assert.equal(ownerlessSince.get(), at(unownedAt));
    await tick(db, unownedAt + 7, options);
    assert.deepEqual(pages, []);
    await tick(db, unownedAt + 8, options);
    assert.deepEqual(pages, [['ownerless']]);
  });
}

test('legacy CI rows grant ownership only after a fresh observation', async t => {
  const identity = { rootDir: mkdtempSync(join(tmpdir(), 'ttm-legacy-ci-')), repo: 'example/project', prNumber: 1, headSha: 'head-a' };
  t.after(() => rmSync(identity.rootDir, { recursive: true, force: true }));
  const dir = join(identity.rootDir, 'data', 'ama-closure-waits');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${createHash('sha256').update('example/project#1').digest('hex')}.db`);
  const reason = 'action=wait-for-CI actor=ci reason=checks-pending head=head-a';
  const db = new Database(file);
  db.exec('CREATE TABLE waits_by_class (head TEXT, class TEXT, started INTEGER NOT NULL, reason TEXT, paged INTEGER DEFAULT 0, PRIMARY KEY(head, class))');
  db.prepare("INSERT INTO waits_by_class VALUES ('head-a', 'bounded-wait', ?, ?, 0)").run(Date.parse(START), reason);
  db.close();

  const now = Date.parse(at(1));
  assert.equal(readActiveClosureCiWait(identity, now, {}), null);
  const wait = await observeClosureWait({ ...identity, now, reason, env: {} });
  assert.equal(wait.startedAt, Date.parse(START));
  assert.deepEqual(readActiveClosureCiWait(identity, now, {}), { reason: 'wait-for-CI checks-pending' });

  writeFileSync(file, 'invalid SQLite contents');
  assert.throws(() => readActiveClosureCiWait(identity, now, {}), { code: 'SQLITE_NOTADB' });
  const evidence = readTtmOwnerEvidence(identity.rootDir, { ...identity, reviewStatus: 'pending', observedAt: at(1) },
    null, { hqRoot: identity.rootDir, env: {} });
  assert.equal(resolveTtmOwner(evidence, at(1)).owner, 'review-lane');
});

test('a live merge suppresses a page computed from a stale open review row', async () => {
  const db = fixture();
  try {
    const pages = [];
    await tick(db, 0);
    const result = await tick(db, 8, {
      deliverAlertFn: async text => pages.push(text),
      readLivePr: async () => ({ prState: 'merged', mergedAt: at(7), headSha: 'head-a' }),
    });
    assert.equal(result.flags[0].progressClass, 'stuck');
    assert.deepEqual(pages, []);
    assert.deepEqual(db.prepare('SELECT pr_state, merged_at, terminal_sync_pending FROM reviewed_prs').get(),
      { pr_state: 'merged', merged_at: at(7), terminal_sync_pending: 1 });
    assert.equal(db.prepare('SELECT COUNT(*) FROM ttm_stuck_pages').pluck().get(), 0);
  } finally { db.close(); }
});

for (const { name, live, shouldPage } of [
  { name: 'closed', live: { prState: 'closed', closedAt: at(7), headSha: 'head-b' }, shouldPage: false },
  { name: 'still open', live: { prState: 'open', headSha: 'head-a' }, shouldPage: true },
  { name: 'head moved', live: { prState: 'open', headSha: 'head-b' }, shouldPage: false },
  { name: 'reader returned no evidence', live: null, shouldPage: true },
  { name: 'reader threw', live: new Error('fixture lookup failure'), shouldPage: true },
]) {
  test(`stuck page revalidates a PR when ${name}`, async () => {
    const db = fixture();
    try {
      const pages = [];
      const reads = [];
      const options = {
        deliverAlertFn: async (_, alert) => pages.push(alert.payload),
        readLivePr: async ({ repo, prNumber }) => {
          reads.push({ repo, prNumber });
          if (live instanceof Error) throw live;
          return live;
        },
      };
      await tick(db, 0, options);
      assert.deepEqual(reads, [], 'no read before the page is due');
      await tick(db, 8, options);
      assert.deepEqual(reads, [{ repo: 'example/project', prNumber: 1 }]);
      assert.deepEqual(pages.map(page => page.headSha), shouldPage ? ['head-a'] : []);
      assert.deepEqual(db.prepare('SELECT pr_state, closed_at, revision_ref FROM reviewed_prs').get(), {
        pr_state: live?.prState === 'closed' ? 'closed' : 'open',
        closed_at: live?.closedAt ?? null,
        revision_ref: 'head-a',
      });
      assert.equal(db.prepare('SELECT COUNT(*) FROM ttm_stuck_pages').pluck().get(), Number(shouldPage));
      if (shouldPage || live?.prState === 'closed') {
        await tick(db, 9, options);
        assert.equal(reads.length, 1, 'no read for a receipted head or terminal row');
      }
    } finally { db.close(); }
  });
}

test('stuck pager defers excess reads and throttles moved heads until discovery or retry', async () => {
  const db = fixture();
  try {
    const reads = [];
    const pages = [];
    const flags = [1, 2, 3].map(prNumber => ({ repo: 'example/project', prNumber,
      flagKind: 'ownerless', progressClass: 'stuck', details: { headSha: 'head-a' } }));
    const scan = (minutes, currentFlags = flags, stuckPageReadBudget) => pageTtmStuckFlags(db, currentFlags, {
      observedAt: at(minutes), stuckPageReadBudget,
      readLivePr: async ({ prNumber }) => {
        reads.push(prNumber);
        return { prState: 'open', headSha: prNumber === 1 ? 'head-b' : 'head-a' };
      },
      deliverAlertFn: async (_, { payload }) => pages.push(payload.prNumber),
    });
    const oneTick = createTtmStuckPageReadBudget();
    await scan(0, flags, oneTick);
    await scan(0, flags, oneTick);
    assert.deepEqual(reads, [1, 2]);
    assert.deepEqual(pages, [2]);
    await scan(5);
    assert.deepEqual(reads, [1, 2, 3]);
    assert.deepEqual(pages, [2, 3]);
    await scan(10, [{ ...flags[0], details: { headSha: 'head-b' } }]);
    assert.deepEqual(pages, [2, 3, 1], 'a newly discovered head is immediately eligible');
    await scan(15);
    assert.deepEqual(reads, [1, 2, 3, 1, 1], 'the old tuple can be probed again after cooldown');
    assert.deepEqual(pages, [2, 3, 1], 'the old head still does not page');
  } finally { db.close(); }
});

test('suppressed review is ownerless after cadence plus margin and pages once per head, across restarts and resolution', async () => {
  const db = fixture();
  const pages = [];
  const deliverAlertFn = async (text, metadata) => pages.push({ text, metadata });
  try {
    assert.equal((await tick(db, 0, { deliverAlertFn })).flags.length, 0);
    assert.equal((await tick(db, 7, { deliverAlertFn })).flags.length, 0);
    const result = await tick(db, 8, { deliverAlertFn });
    assert.equal(result.flags[0].flagKind, 'ownerless');
    assert.match(pages[0].text, /example\/project#1.*ownerless.*review suppressed: hammer-validated-head/);
    await tick(db, 9, { deliverAlertFn });
    assert.equal(pages.length, 1);
    db.prepare("UPDATE reviewed_prs SET labels_json = '[\"no-merge-hold\"]'").run();
    assert.equal((await tick(db, 10, { deliverAlertFn })).flags.length, 0);
    db.prepare('UPDATE reviewed_prs SET labels_json = NULL').run();
    await tick(db, 11, { deliverAlertFn });
    await tick(db, 19, { deliverAlertFn });
    assert.equal(pages.length, 1, 'same head does not repage after a transient owner');
    db.prepare("UPDATE reviewed_prs SET revision_ref = 'head-b'").run();
    observeTtmReviewLane(db, { repo: 'example/project', prNumber: 1, headSha: 'head-b', ...suppressed, observedAt: at(20) });
    assert.equal((await tick(db, 20, { deliverAlertFn })).flags.length, 0, 'new head gets a fresh grace');
    await tick(db, 28, { deliverAlertFn });
    assert.equal(pages.length, 2);
    assert.equal(pages[1].metadata.payload.headSha, 'head-b');
  } finally { db.close(); }
});

test('tracker alone follows revision changes, resets suppression and grace, and pages each head once', async () => {
  const db = fixture();
  const pages = [];
  const options = { deliverAlertFn: async (text, metadata) => pages.push({ text, metadata }) };
  try {
    await tick(db, 0, options);
    await tick(db, 8, options);
    assert.equal(pages.length, 1);
    // No observeTtmReviewLane call: the tracker must reconcile a new revision itself.
    db.prepare("UPDATE reviewed_prs SET revision_ref = 'head-b'").run();
    const moved = await tick(db, 9, options);
    assert.equal(moved.timelines[0].headSha, 'head-b');
    assert.equal(moved.timelines[0].ownership.owner, 'review-lane');
    assert.equal(moved.timelines[0].ownerlessSince, null);
    assert.equal(moved.flags.length, 0);
    assert.deepEqual(db.prepare('SELECT * FROM ttm_owner_state').get(), {
      repo: 'example/project', pr_number: 1, head_sha: 'head-b',
      review_suppressed: 0, review_reason: null, observed_at: at(9), ownerless_since: null,
    });
    db.prepare("UPDATE reviewed_prs SET review_status = 'posted'").run();
    await tick(db, 10, options);
    assert.equal((await tick(db, 17, options)).flags.length, 0);
    const stalled = await tick(db, 18, options);
    assert.equal(stalled.flags[0].details.headSha, 'head-b');
    assert.equal(stalled.timelines[0].ownerlessSince, at(10));
    await tick(db, 19, options);
    assert.equal(pages.length, 2);
    assert.deepEqual(pages.map(page => page.metadata.payload.headSha), ['head-a', 'head-b']);
    assert.deepEqual(db.prepare('SELECT head_sha FROM ttm_stuck_pages ORDER BY paged_at').all(),
      [{ head_sha: 'head-a' }, { head_sha: 'head-b' }]);
    // A second move while unowned must immediately start a fresh grace clock.
    db.prepare("UPDATE reviewed_prs SET revision_ref = 'head-c'").run();
    const unownedMove = await tick(db, 20, options);
    assert.equal(unownedMove.flags.length, 0);
    assert.equal(unownedMove.timelines[0].ownerlessSince, at(20));
    assert.equal(unownedMove.timelines[0].ownerlessMinutes, 0);
    await tick(db, 28, options);
    assert.equal(pages.length, 3);
    assert.equal(pages[2].metadata.payload.headSha, 'head-c');
  } finally { db.close(); }
});

test('expired hold becomes ownerless; live closer and valid hold clear the timer', async () => {
  const db = fixture();
  let evidence = { review: suppressed, holds: [hold] };
  const options = { readOwnerEvidence: () => evidence };
  try {
    assert.equal((await tick(db, 0, options)).timelines[0].ownership.owner, 'hold');
    assert.equal((await tick(db, 9, options)).flags.length, 0);
    await tick(db, 10, options);
    const expired = await tick(db, 18, options);
    assert.equal(expired.flags[0].flagKind, 'ownerless');
    assert.match(expired.flags[0].details.stallReason, /deadline expired/);
    evidence = { review: suppressed, closers: [{ live: true }] };
    assert.equal((await tick(db, 19, options)).flags.length, 0);
    evidence = { review: suppressed };
    assert.equal((await tick(db, 20, options)).flags.length, 0);
  } finally { db.close(); }
});

test('all existing STUCK kinds page through the same path, and failed delivery retries', async () => {
  const db = fixture();
  const pages = [];
  try {
    db.prepare(`UPDATE reviewed_prs SET review_status = 'reviewing', reviewer_lease_expires_at = ?,
      rereview_requested_at = ?`).run(at(-60), at(-60));
    let attempts = 0;
    await tick(db, 0, { deliverAlertFn: async () => { attempts++; throw new Error('fixture transport failure'); } });
    await tick(db, 1, { deliverAlertFn: async text => { attempts++; pages.push(text); } });
    assert.match(pages[0], /rereview_unanswered/);
    assert.match(pages[0], /reviewer_lease_expired/);
    assert.doesNotMatch(pages[0], /undefined/);
    assert.equal(attempts, 2, 'one attempt per head per poll; a failed delivery retries on the next poll');
    await tick(db, 2, { deliverAlertFn: async text => pages.push(text) });
    assert.equal(pages.length, 1);
    // Terminal-but-unmerged uses the same generic STUCK selection too.
    await pageTtmStuckFlags(db, [{ repo: 'example/project', prNumber: 2, flagKind: 'terminal_but_unmerged',
      progressClass: 'stuck', details: { headSha: 'head-c' } }],
    { observedAt: START, readLivePr: openPr, deliverAlertFn: async text => pages.push(text) });
    assert.match(pages[1], /terminal_but_unmerged/);
    assert.doesNotMatch(pages[1], /undefined/);
  } finally { db.close(); }
});

test('observations retain suppression across deferred polls, clear it on admission, and never leak across heads', () => {
  const db = fixture();
  try {
    const observe = decision => observeTtmReviewLane(db, { repo: 'example/project', prNumber: 1, headSha: 'head-a', ...decision });
    observe({});
    assert.equal(db.prepare('SELECT review_suppressed FROM ttm_owner_state').get().review_suppressed, 1);
    observe({ suppressed: false });
    assert.equal(db.prepare('SELECT review_suppressed FROM ttm_owner_state').get().review_suppressed, 0);
    observe(suppressed);
    observe({ headSha: 'head-b' });
    assert.equal(db.prepare('SELECT review_suppressed FROM ttm_owner_state').get().review_suppressed, 0);
    assert.equal(readTtmOwnerEvidence(null, { reviewStatus: 'pending', reviewerLeaseExpiredMinutes: null }, null).review.suppressed, false);
    const staleState = { head_sha: 'head-a', review_suppressed: 1, review_reason: 'old-head' };
    const evidence = readTtmOwnerEvidence(null, { headSha: 'head-b', reviewStatus: 'pending' }, staleState);
    assert.equal(evidence.review.suppressed, false);
    assert.equal(evidence.review.reason, null);
  } finally { db.close(); }
});

test('unreadable evidence remains visible and terminal PRs clear ownership observations', async () => {
  const db = fixture();
  const options = { readOwnerEvidence: () => { throw Object.assign(new Error('synthetic corrupt record'), { code: 'FIXTURE_CORRUPT' }); } };
  try {
    await tick(db, 0, options);
    const result = await tick(db, 8, options);
    assert.match(result.flags[0].details.stallReason, /ownership evidence unreadable: FIXTURE_CORRUPT/);
    db.prepare("UPDATE reviewed_prs SET pr_state = 'merged', merged_at = ?").run(at(9));
    assert.equal((await tick(db, 10, options)).flags.length, 0);
    assert.equal(db.prepare('SELECT ownerless_since FROM ttm_owner_state').get().ownerless_since, null);
  } finally { db.close(); }
});

test('local readers distinguish a live closer, terminal launch, pushed head, and live remediator without a ledger', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, dirname } = await import('node:path');
  const { amaCloserLeaseFilePath } = await import('../src/ama/closer-lease.mjs');
  const { amaCloserDispatchFilePath } = await import('../src/ama/dispatch-record-read.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'ttm-owner-fixture-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: 'example/project', prNumber: 1, headSha: 'head-a' };
  const write = (file, doc) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(doc)); };
  const row = { ...identity, labels: [], reviewStatus: 'posted', reviewerLeaseExpiredMinutes: null };
  const read = (fixtureRow = row) => resolveTtmOwner(readTtmOwnerEvidence(rootDir, fixtureRow, null), START);
  write(amaCloserLeaseFilePath(rootDir, identity), { ...identity, status: 'dispatched', lrqId: 'fixture-launch' });
  const record = { ...identity, state: 'dispatched', launchRequestId: 'fixture-launch', lastObservedStatus: 'running' };
  write(amaCloserDispatchFilePath(rootDir, identity), record);
  assert.equal(read().owner, 'live-closer');
  assert.equal(read({ ...row, headSha: 'head-b' }).owner, 'live-closer', 'live launch owns the PR after its own push');
  write(amaCloserDispatchFilePath(rootDir, identity), { ...record, terminalLaunchStatus: 'failed' });
  assert.equal(read().owner, null, 'terminal launch overrides the leftover dispatched lease');
  write(amaCloserLeaseFilePath(rootDir, identity), { ...identity, status: 'pending', lrqId: null });
  assert.equal(read().owner, 'live-closer', 'new pending lease owns a retry before a receipt replaces the old record');
  rmSync(amaCloserLeaseFilePath(rootDir, identity));
  const nextIdentity = { ...identity, headSha: 'head-b' };
  write(amaCloserLeaseFilePath(rootDir, nextIdentity), { ...nextIdentity, status: 'pending' });
  assert.equal(resolveTtmOwner(readTtmOwnerEvidence(rootDir, { ...row, ...nextIdentity },
    { head_sha: 'head-a' }), START).owner, 'live-closer', 'current-head lease wins over cached head');
  rmSync(amaCloserLeaseFilePath(rootDir, nextIdentity));
  const jobFile = join(rootDir, 'data', 'follow-up-jobs', 'in-progress', 'example__project-pr-1-fixture.json');
  write(jobFile, { repo: identity.repo, prNumber: 1, remediationWorker: { state: 'spawned', launchRequestId: 'fixture-remediator' } });
  assert.equal(read().owner, 'live-closer');
  write(jobFile, { repo: identity.repo, prNumber: 1, remediationWorker: { state: 'failed' } });
  assert.equal(read().owner, null);
});

test('hammer holds use existing exports and require both a computable release and a future deadline', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, dirname } = await import('node:path');
  const { amaAuditFilePath } = await import('../src/ama/audit.mjs');
  const { readHammerStopForHead, readHammerStopHoldForHead } = await import('../src/ama/hammer-stop-hold.mjs');
  const rootDir = mkdtempSync(join(tmpdir(), 'ttm-hold-fixture-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const identity = { repo: 'example/project', prNumber: 1, headSha: 'a'.repeat(40) };
  const auditPath = amaAuditFilePath(rootDir, identity.repo, identity.prNumber, identity.headSha);
  mkdirSync(dirname(auditPath), { recursive: true });
  writeFileSync(auditPath, JSON.stringify({ attempts: [{ outcome: 'no-merge', reason: 'companion-wait',
    startedAt: START, attemptNumber: 1, headSha: identity.headSha }] }));
  const stop = readHammerStopForHead({ ...identity, hqRoot: rootDir });
  assert.ok(stop);
  const holdPath = join(rootDir, 'data', 'follow-up-jobs', 'hammer-stop-hold', 'example-project-pr-1.json');
  mkdirSync(dirname(holdPath), { recursive: true });
  const save = entry => writeFileSync(holdPath, JSON.stringify({ heads: { [identity.headSha]: { stopKey: stop.stopKey, ...entry } } }));
  const row = { ...identity, reviewStatus: 'posted', reviewerLeaseExpiredMinutes: null };
  const read = nowIso => resolveTtmOwner(readTtmOwnerEvidence(rootDir, row, null, { hqRoot: rootDir }), nowIso);
  save({ inputs: { headSha: identity.headSha }, retryAfter: at(10) });
  assert.equal(read(START).owner, 'hold');
  assert.equal(readHammerStopHoldForHead({ rootDir, ...identity, stopKey: stop.stopKey }).deadlineSource, 'retryAfter');
  assert.equal(resolveTtmOwner(readTtmOwnerEvidence(rootDir, { ...row, headSha: 'b'.repeat(40) },
    { head_sha: identity.headSha }, { hqRoot: rootDir }), START).owner, null,
  'a current head cannot borrow the cached head hammer hold');
  assert.match(read(at(10)).reason, /deadline expired/);
  save({ inputs: { headSha: identity.headSha } });
  assert.match(read(START).reason, /no deadline/);
  assert.equal(read(at(20)).owner, null, 'normalization cannot renew an unanchored legacy hold');
  assert.equal(readHammerStopHoldForHead({ rootDir, ...identity, stopKey: stop.stopKey }).deadlineSource, null);
  save({ retryAfter: at(10) });
  assert.match(read(START).reason, /no machine-checkable release condition/);
  save({ inputs: { headSha: identity.headSha }, retryAfter: at(10), releasedAt: START });
  assert.equal(read(START).owner, null);
});
