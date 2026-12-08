import './helpers/dispatch-read-fixture.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';
import { claimFindingBatches, createFindingBatchTicker } from '../src/findings-batch.mjs';

const head = 'a'.repeat(40);
const fixtureNow = Date.parse('2026-01-02T00:00:00Z');
const HOUR = 3600000;
const DAY = 24 * HOUR;

// A synthetic store holding merged PRs whose pending findings each carry an
// explicit repository, area and severity.
function store(t, repos) {
  const rootDir = mkdtempSync(join(tmpdir(), 'findingscatchup02-'));
  const db = openReviewStateDb(rootDir);
  db.transaction(() => ensureReviewStateSchema(db))();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const addFinding = db.prepare(`INSERT INTO review_findings
    (finding_id,pass_id,ordinal,content_sha256,blocking,finding_json,head_sha,reviewer_identity,hammer_identity)
    VALUES (?,?,?,?,0,?,?,'codex','synthetic-hammer')`);
  const addBacklog = db.prepare(`INSERT OR REPLACE INTO finding_backlog
    (finding_id,repo,pr_number,head_sha,content_sha256,reviewer_family,area,captured_at)
    VALUES (?,?,?,?,?,'codex',?,?)`);
  const passes = new Map();
  repos.forEach((repo, index) => {
    const prNumber = index + 1;
    db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,merged_at)
      VALUES (?,?,'2026-01-01T00:00:00Z','codex','merged',?,'2026-01-02T00:00:00Z')`).run(repo, prNumber, head);
    const key = { repo, prNumber, attemptNumber: 1, passKind: 'first-pass' };
    const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha: head });
    updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: '## Verdict\nComment only\n', verdict: 'comment-only' });
    db.prepare('UPDATE reviewer_passes SET gh_comment_id=?,body_captured_at=? WHERE pass_id=?')
      .run(String(prNumber), '2026-01-01T00:00:01Z', pass.pass_id);
    passes.set(repo, { passId: pass.pass_id, prNumber, ordinal: 0 });
  });
  let seq = 0;
  const add = (repo, area, severity, capturedAt = '2026-01-01T00:00:00Z') => {
    const pass = passes.get(repo);
    const id = `synthetic-${seq++}`;
    addFinding.run(id, pass.passId, ++pass.ordinal, id, JSON.stringify({ severity }), head);
    addBacklog.run(id, repo, pass.prNumber, head, id, area, capturedAt);
    return id;
  };
  const batchOf = id => db.prepare('SELECT batch_id FROM finding_backlog WHERE finding_id=?').get(id).batch_id;
  return { rootDir, db, add, batchOf };
}

// FINDINGSCATCHUP-02: the per-repository claim window is durable.
const MINUTE = 60000;
const batchCount = (db, repo) => db.prepare('SELECT count(*) n FROM finding_batches WHERE repo=?').get(repo).n;
const unbatched = (db, id) => db.prepare('SELECT batch_id FROM finding_backlog WHERE finding_id=?').get(id).batch_id === null;

function liveTicker(rootDir, db, env = {}) {
  const execFileImpl = async (_bin, args) => (args[1] === 'status'
    ? { stdout: JSON.stringify({ launchRequestId: args[2], status: 'running', terminal: false, succeeded: false }) }
    : { stdout: '{"launchRequestId":"fixture-launch"}' });
  return createFindingBatchTicker({ rootDir, db, env: { HQ_ROOT: rootDir, ...env }, execFileImpl,
    logger: { warn() {}, info() {} } });
}

test('FINDINGSCATCHUP-02 a restarted ticker does not re-claim a repository inside its window', async t => {
  const { rootDir, db, add, batchOf } = store(t, ['sample/alpha']);
  const start = Date.parse('2026-01-02T01:00:00Z');
  const initialAlpha = add('sample/alpha', 'src', 'high');
  await liveTicker(rootDir, db).tick(start);
  const initialBatch = batchOf(initialAlpha);
  assert.equal(batchCount(db, 'sample/alpha'), 1);
  const lateAlpha = add('sample/alpha', 'docs', 'high');
  const restarted = liveTicker(rootDir, db);
  await restarted.tick(start + 23 * HOUR);
  assert.equal(batchCount(db, 'sample/alpha'), 1);
  assert.ok(unbatched(db, lateAlpha));
  await restarted.tick(start + DAY);
  assert.equal(batchCount(db, 'sample/alpha'), 2);
  assert.ok(batchOf(lateAlpha));
  assert.equal(batchOf(initialAlpha), initialBatch, 'restarts retain existing assignments');
});

test('FINDINGSCATCHUP-02 a running ticker claims a newly active repository on its next pass', async t => {
  const { rootDir, db, add, batchOf } = store(t, ['sample/alpha', 'sample/beta']);
  const ticker = liveTicker(rootDir, db);
  add('sample/alpha', 'src', 'high');
  await ticker.tick(fixtureNow);
  const nextAlpha = add('sample/alpha', 'docs', 'high');
  const firstBeta = add('sample/beta', 'src', 'high');
  await ticker.tick(fixtureNow + HOUR);
  assert.ok(unbatched(db, nextAlpha));
  assert.ok(batchOf(firstBeta));
});

test('FINDINGSCATCHUP-02 a run stopped after claiming does not claim again on the next tick', async t => {
  const { rootDir, db, add } = store(t, ['sample/alpha']);
  const start = Date.parse('2026-01-02T01:00:00Z');
  add('sample/alpha', 'src', 'high');
  const haltDir = join(rootDir, 'control', 'halt');
  mkdirSync(haltDir, { recursive: true });
  writeFileSync(join(haltDir, 'active.json'), '{}');
  const ticker = liveTicker(rootDir, db);
  await ticker.tick(start);
  assert.equal(batchCount(db, 'sample/alpha'), 1, 'the stopped run had already committed its claim');
  assert.equal(db.prepare('SELECT launch_id FROM finding_batches').get().launch_id, null);
  const late = add('sample/alpha', 'docs', 'high');
  await ticker.tick(start + MINUTE);
  await liveTicker(rootDir, db).tick(start + 2 * MINUTE);
  assert.equal(batchCount(db, 'sample/alpha'), 1);
  assert.ok(unbatched(db, late));
  // After the stop clears, the same poll submits the already-claimed batch.
  rmSync(join(haltDir, 'active.json'));
  await ticker.tick(start + 3 * MINUTE);
  assert.equal(db.prepare('SELECT launch_id FROM finding_batches').get().launch_id, 'fixture-launch');
  assert.equal(batchCount(db, 'sample/alpha'), 1);
});

test('FINDINGSCATCHUP-02 a repository whose last claim is older than the interval claims again', t => {
  const { db, add, batchOf } = store(t, ['sample/alpha']);
  const first = add('sample/alpha', 'src', 'high');
  const [one] = claimFindingBatches(db, '2026-01-02', { now: fixtureNow });
  assert.equal(one.claimed_at, new Date(fixtureNow).toISOString());
  const second = add('sample/alpha', 'src', 'low');
  assert.deepEqual(claimFindingBatches(db, '2026-01-02', { now: fixtureNow + DAY - 1 }), []);
  assert.ok(unbatched(db, second));
  const [two] = claimFindingBatches(db, '2026-01-03', { now: fixtureNow + DAY });
  assert.equal(batchOf(second), two.batch_id);
  assert.notEqual(two.batch_id, one.batch_id);
  assert.equal(batchOf(first), one.batch_id);
});

test('FINDINGSCATCHUP-02 the window uses the configured interval and is tracked per repository', t => {
  const { db, add } = store(t, ['sample/alpha', 'sample/beta']);
  add('sample/alpha', 'src', 'high');
  claimFindingBatches(db, '2026-01-02', { now: fixtureNow, intervalMs: HOUR });
  add('sample/alpha', 'src', 'low');
  add('sample/beta', 'src', 'low');
  // Beta is new; alpha's one-hour window is still open.
  assert.deepEqual(claimFindingBatches(db, '2026-01-02', { now: fixtureNow + HOUR / 2, intervalMs: HOUR }).map(b => b.repo), ['sample/beta']);
  assert.deepEqual(claimFindingBatches(db, '2026-01-02', { now: fixtureNow + HOUR, intervalMs: HOUR }).map(b => b.repo), ['sample/alpha']);
  assert.throws(() => claimFindingBatches(db, '2026-01-02', { now: fixtureNow, intervalMs: 0 }), /invalid claim interval/);
});

function manifestFor(db, ids) {
  // Keys are listed alphabetically: the digest is over sorted, compact JSON.
  const findings = ids.map(id => db.prepare('SELECT finding_id,head_sha,pr_number,repo FROM finding_backlog WHERE finding_id=?').get(id))
    .sort((a, b) => a.finding_id.localeCompare(b.finding_id));
  const sha256 = createHash('sha256').update(JSON.stringify({ findings, version: 1 })).digest('hex');
  return { version: 1, findings, sha256, heads: [...new Set(findings.map(f => `${f.repo}#${f.pr_number}`))]
    .map(key => { const f = findings.find(x => `${x.repo}#${x.pr_number}` === key); return { head_sha: f.head_sha, pr_number: f.pr_number, repo: f.repo }; }) };
}

test('FINDINGSCATCHUP-02 manifest claims ignore the window and never open one', t => {
  const { db, add, batchOf } = store(t, ['sample/alpha', 'sample/beta']);
  const readConsensus = () => ({ label: 'real' });
  add('sample/alpha', 'src', 'high');
  claimFindingBatches(db, '2026-01-02', { now: fixtureNow });
  // Alpha was claimed a minute ago; an operator manifest still claims at once.
  const selectedAlpha = add('sample/alpha', 'docs', 'high');
  const [manual] = claimFindingBatches(db, '2026-01-02', { now: fixtureNow + MINUTE, readConsensus,
    manifest: manifestFor(db, [selectedAlpha]) });
  assert.equal(batchOf(selectedAlpha), manual.batch_id);
  assert.ok(manual.manifest_sha256);
  // A manifest claim in beta does not start beta's scheduled window.
  const selectedBeta = add('sample/beta', 'src', 'high');
  claimFindingBatches(db, '2026-01-02', { now: fixtureNow + 2 * MINUTE, readConsensus, manifest: manifestFor(db, [selectedBeta]) });
  const scheduledBeta = add('sample/beta', 'docs', 'low');
  const [scheduled] = claimFindingBatches(db, '2026-01-02', { now: fixtureNow + 3 * MINUTE });
  assert.equal(scheduled.repo, 'sample/beta');
  assert.equal(batchOf(scheduledBeta), scheduled.batch_id);
});

test('FINDINGSCATCHUP-02 an out-of-range clock falls back for manifests and rejects scheduled claims', t => {
  const { db, add } = store(t, ['sample/alpha']);
  const id = add('sample/alpha', 'src', 'high');
  const now = 8.64e15 + 1;
  assert.throws(() => claimFindingBatches(db, '2026-01-02', { now }), { message: 'invalid backlog window' });
  const manifest = manifestFor(db, [id]);
  const before = new Date().toISOString();
  const [batch] = claimFindingBatches(db, '2026-01-02', { now, manifest, readConsensus: () => ({ label: 'real' }) });
  const after = new Date().toISOString();
  assert.ok(batch.claimed_at >= before && batch.claimed_at <= after, batch.claimed_at);
});

test('FINDINGSCATCHUP-02 a repository with no history claims immediately', t => {
  const { db, add, batchOf } = store(t, ['sample/alpha']);
  const id = add('sample/alpha', 'src', 'high');
  assert.equal(batchCount(db, 'sample/alpha'), 0);
  const [batch] = claimFindingBatches(db, '2026-01-02', { now: fixtureNow });
  assert.equal(batchOf(id), batch.batch_id);
});

test('FINDINGSCATCHUP-02 the migration backfills claim time without opening a window early', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'findingscatchup02-migrate-'));
  const db = openReviewStateDb(rootDir);
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.transaction(() => ensureReviewStateSchema(db))();
  const futureDay = new Date(Date.now() + DAY).toISOString().slice(0, 10);
  const insert = db.prepare("INSERT INTO finding_batches(batch_id,repo,area,day) VALUES (?,?,'src',?)");
  insert.run('legacy', 'sample/alpha', '2026-01-02');
  insert.run('future', 'sample/beta', futureDay);
  db.prepare("DELETE FROM schema_migrations WHERE id='20261206_findings_batch_claimed_at.sql'").run();
  const before = new Date().toISOString();
  db.transaction(() => ensureReviewStateSchema(db))();
  const after = new Date().toISOString();
  // A legacy row is dated to the end of its day, so it can only delay a claim.
  const claimTime = db.prepare('SELECT claimed_at FROM finding_batches WHERE batch_id=?').pluck();
  assert.equal(claimTime.get('legacy'), '2026-01-02T23:59:59.999Z');
  const capped = claimTime.get('future');
  assert.equal(new Date(capped).toISOString(), capped);
  assert.ok(capped >= before && capped <= after, capped);
  assert.ok(capped < `${futureDay}T23:59:59.999Z`, capped);
});
