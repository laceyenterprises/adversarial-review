import './helpers/dispatch-read-fixture.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';
import { captureReadyFindings } from '../src/findings-backlog.mjs';
import { claimFindingBatches, createFindingBatchTicker, findingBatchOptions, runFindingBatches,
  settleFindingBatch } from '../src/findings-batch.mjs';
import { isDaemonMergeReviewAllowed } from '../src/ama/daemon-merge.mjs';
import { main, editPlanExitCode } from '../bin/hammer-edit-plan.mjs';
import { checkHammerEditPlan } from '../src/ama/hammer-edit-plan.mjs';
import { amaAllAuthoritativeReviewerLogins } from '../src/ama/reviewer-authority.mjs';

const head = 'a'.repeat(40);
const fixtureNow = Date.parse('2026-01-02T00:00:00Z');
const HOUR = 3600000;
const DAY = 24 * HOUR;

// A synthetic store holding merged PRs whose pending findings each carry an
// explicit repository, area and severity.
function store(t, repos) {
  const rootDir = mkdtempSync(join(tmpdir(), 'findingscatchup-'));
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
    addFinding.run(id, pass.passId, ++pass.ordinal, id, JSON.stringify({ severity, file: `${area}/fixture` }), head);
    addBacklog.run(id, repo, pass.prNumber, head, id, area, capturedAt);
    return id;
  };
  const batchOf = id => db.prepare('SELECT batch_id FROM finding_backlog WHERE finding_id=?').get(id).batch_id;
  return { rootDir, db, add, batchOf };
}

test('FINDINGSCATCHUP-01 one batch prepares and settles findings across a repository’s areas', async t => {
  const { rootDir, db, add, batchOf } = store(t, ['sample/alpha']);
  const ids = [add('sample/alpha', 'src', 'low'), add('sample/alpha', 'docs', 'high'),
    add('sample/alpha', 'test', 'medium'), add('sample/alpha', 'src', 'high')];
  const batches = claimFindingBatches(db, '2026-01-02', { now: fixtureNow });
  assert.equal(batches.length, 1);
  const [batch] = batches;
  assert.equal(batch.repo, 'sample/alpha');
  assert.deepEqual(new Set(ids.map(batchOf)), new Set([batch.batch_id]));

  const prompts = [];
  await runFindingBatches({ rootDir, db, now: fixtureNow, day: '2026-01-02',
    env: { HQ_ROOT: rootDir }, logger: { warn() {} },
    execFileImpl: async (_bin, args) => {
      assert.equal(args[0], 'dispatch');
      prompts.push(readFileSync(args[args.indexOf('--prompt') + 1], 'utf8'));
      return { stdout: '{"launchRequestId":"fixture-multi-area"}' };
    },
  });
  assert.equal(prompts.length, 1);
  const manifest = JSON.parse(prompts[0].split('\nManifest:\n')[1]);
  assert.deepEqual(new Map(manifest.map(row => [row.findingId, row.finding.file])), new Map([
    [ids[0], 'src/fixture'], [ids[1], 'docs/fixture'], [ids[2], 'test/fixture'], [ids[3], 'src/fixture'],
  ]));
  assert.equal(settleFindingBatch(db, batch, {
    batchId: batch.batch_id, prNumber: 2, headSha: head,
    findings: manifest.map(({ findingId }) => ({ findingId, outcome: 'applied', reason: 'Fixed cited file' })),
  }, { state: 'MERGED', body: `Finding-Batch: ${batch.batch_id}` }), true);
  const rows = db.prepare("SELECT finding_id FROM finding_backlog WHERE outcome='applied' AND result_pr=2").all();
  assert.deepEqual(new Set(rows.map(row => row.finding_id)), new Set(ids));
});

test('FINDINGSCATCHUP-01 two repositories claim two batches, one each', t => {
  const { db, add, batchOf } = store(t, ['sample/alpha', 'sample/beta']);
  const a = [add('sample/alpha', 'src', 'high'), add('sample/alpha', 'docs', 'low')];
  const b = [add('sample/beta', 'src', 'high'), add('sample/beta', 'ci', 'low')];
  const batches = claimFindingBatches(db, '2026-01-02', { now: fixtureNow });
  assert.deepEqual(batches.map(batch => batch.repo).sort(), ['sample/alpha', 'sample/beta']);
  assert.equal(new Set(a.map(batchOf)).size, 1);
  assert.equal(new Set(b.map(batchOf)).size, 1);
  assert.notEqual(batchOf(a[0]), batchOf(b[0]));
});

test('FINDINGSCATCHUP-01 priority orders the findings in a repository batch', t => {
  const { db, add, batchOf } = store(t, ['sample/alpha']);
  // Oldest first would put the low findings ahead; priority must win.
  const low = [add('sample/alpha', 'src', 'low', '2026-01-01T00:00:00Z'), add('sample/alpha', 'docs', 'low', '2026-01-01T00:00:01Z')];
  const high = [add('sample/alpha', 'src', 'high', '2026-01-01T00:01:00Z'), add('sample/alpha', 'docs', 'critical', '2026-01-01T00:01:01Z')];
  const batches = claimFindingBatches(db, '2026-01-02', { now: fixtureNow, batchSize: 2 });
  assert.equal(batches.length, 2);
  assert.deepEqual(batches.map(batch => batch.batch_id), [batchOf(high[0]), batchOf(low[0])]);
  assert.equal(batchOf(high[0]), batchOf(high[1]));
  assert.equal(batchOf(low[0]), batchOf(low[1]));
});

test('FINDINGSCATCHUP-01 a repository larger than the batch size is chunked, never across repositories', t => {
  const { db, add } = store(t, ['sample/alpha', 'sample/beta']);
  for (let i = 0; i < 5; i++) add('sample/alpha', `area-${i % 3}`, i % 2 ? 'high' : 'low');
  for (let i = 0; i < 3; i++) add('sample/beta', `area-${i}`, 'medium');
  const batches = claimFindingBatches(db, '2026-01-02', { now: fixtureNow, batchSize: 2 });
  const sizes = repo => batches.filter(batch => batch.repo === repo)
    .map(batch => db.prepare('SELECT count(*) n FROM finding_backlog WHERE batch_id=?').get(batch.batch_id).n).sort();
  assert.deepEqual(sizes('sample/alpha'), [1, 2, 2]);
  assert.deepEqual(sizes('sample/beta'), [1, 2]);
  for (const batch of batches) {
    const repos = db.prepare('SELECT DISTINCT repo FROM finding_backlog WHERE batch_id=?').all(batch.batch_id);
    assert.deepEqual(repos.map(row => row.repo), [batch.repo]);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog WHERE batch_id IS NULL').get().n, 0);
});

test('FINDINGSCATCHUP-01 a retried finding keeps a fresh identity under repository grouping', t => {
  const { db, add, batchOf } = store(t, ['sample/alpha']);
  const id = add('sample/alpha', 'src', 'high');
  const [first] = claimFindingBatches(db, '2026-01-02', { now: fixtureNow });
  // Release as the batch-release path does: the finding returns to the pool with an attempt.
  db.prepare('UPDATE finding_backlog SET batch_id=NULL,batch_attempts=1 WHERE finding_id=?').run(id);
  // A released finding waits for the repository's next claim window.
  const [second] = claimFindingBatches(db, '2026-01-03', { now: fixtureNow + DAY });
  assert.notEqual(second.batch_id, first.batch_id);
  assert.equal(batchOf(id), second.batch_id);
});

test('FINDINGSCATCHUP-01 the claim cadence defaults to 24 hours and the env override still works', () => {
  assert.equal(findingBatchOptions({}).intervalMs, DAY);
  assert.equal(findingBatchOptions({ ADVERSARIAL_FINDINGS_BATCH_INTERVAL_MS: String(HOUR) }).intervalMs, HOUR);
  assert.throws(() => findingBatchOptions({ ADVERSARIAL_FINDINGS_BATCH_INTERVAL_MS: '0' }), /invalid ADVERSARIAL_FINDINGS_BATCH_INTERVAL_MS/);
});

async function ticksAt(t, env, offsets) {
  assert.equal(offsets[0], 0, 'expected the initial tick at offset 0');
  const { rootDir, db, add, batchOf } = store(t, ['sample/alpha']);
  const statusPolls = [];
  const execFileImpl = async (_bin, args) => {
    if (args[0] === 'dispatch' && args[1] === 'status') {
      statusPolls.push(args[2]);
      return { stdout: JSON.stringify({ launchRequestId: args[2], repo: 'sample/alpha', status: 'running', terminal: false, succeeded: false }) };
    }
    return { stdout: '{"launchRequestId":"fixture-launch"}' };
  };
  const ticker = createFindingBatchTicker({ rootDir, db, env: { HQ_ROOT: rootDir, ...env }, execFileImpl,
    logger: { warn() {}, info() {} } });
  const start = Date.parse('2026-01-02T01:00:00Z');
  const ticks = [];
  for (const offset of offsets) {
    // Each poll finds one new finding; only a claim poll batches it.
    const findingId = add('sample/alpha', 'src', 'high');
    statusPolls.length = 0;
    await ticker.tick(start + offset);
    ticks.push({
      batchCount: db.prepare('SELECT count(*) n FROM finding_batches').get().n,
      statusPolls: [...statusPolls],
    });
    if (offset === 0) {
      // The collector checks preparation status once provisional outcomes exist.
      const batchId = batchOf(findingId);
      assert.ok(batchId, 'expected batch claim at offset 0');
      const outputPath = join(rootDir, 'data', 'finding-batches', batchId, 'outcomes.json');
      writeFileSync(outputPath, JSON.stringify({
        batchId,
        prNumber: null,
        headSha: head,
        findings: [{ findingId, outcome: 'applied', reason: 'Fixture preparation pushed a fix' }],
      }));
    }
  }
  return ticks;
}

test('FINDINGSCATCHUP-01 the ticker claims at most daily by default while resolution stays hourly', async t => {
  // Claim at 0. Poll status at +1h, +23h and alongside the next claim at +24h.
  const ticks = await ticksAt(t, {}, [0, HOUR, 23 * HOUR, DAY]);
  assert.deepEqual(ticks.map(tick => tick.batchCount), [1, 1, 1, 2]);
  assert.deepEqual(ticks.map(tick => tick.statusPolls), [
    [], ['fixture-launch'], ['fixture-launch'], ['fixture-launch'],
  ]);
});

test('FINDINGSCATCHUP-01 the interval override moves the claim cadence', async t => {
  const ticks = await ticksAt(t, { ADVERSARIAL_FINDINGS_BATCH_INTERVAL_MS: String(HOUR) }, [0, HOUR / 2, HOUR]);
  assert.deepEqual(ticks.map(tick => tick.batchCount), [1, 1, 2]);
  assert.deepEqual(ticks.map(tick => tick.statusPolls), [[], [], ['fixture-launch']]);
});

// --- Closer: fix on the ticket ------------------------------------------------

const logins = amaAllAuthoritativeReviewerLogins();
const finalReview = { id: 1, node_id: 'PRR_synthetic', state: 'CHANGES_REQUESTED', commit_id: head,
  user: { login: logins[0] }, body: `## Blocking Issues
- **Required correction**
  - **File:** \`src/router.mjs\`
  - **Lines:** 2
  - **Problem:** The route drops a valid request.
## Non-blocking Issues
- **Keep routing simple**
  - **File:** \`src/router.mjs\`
  - **Lines:** 5
  - **Problem:** The routing table can be simplified.
- **Describe the option**
  - **File:** \`docs/options.md\`
  - **Lines:** 1
  - **Problem:** The option lacks a description.
## Verdict
Request changes
` };
const planFor = fields => ({ reviewedHead: head, ...fields });
const finalPlans = [
  planFor({ kind: 'blocking', findingNumber: 1, editKind: 'author-lines', path: 'src/router.mjs', startLine: 2, endLine: 2 }),
  planFor({ kind: 'non-blocking', findingNumber: 1, editKind: 'author-lines', path: 'src/router.mjs', startLine: 5, endLine: 5 }),
  planFor({ kind: 'non-blocking', findingNumber: 2, editKind: 'author-lines', path: 'docs/options.md', startLine: 1, endLine: 1 }),
];
const advisoryReview = { ...finalReview, state: 'COMMENTED',
  body: finalReview.body.replace(/## Blocking Issues[\s\S]*?(?=## Non-blocking Issues)/, '## Blocking Issues\n- None.\n')
    .replace('Request changes', 'Comment only') };

test('FINDINGSCATCHUP-01 a closer commit takes the blocking and every advisory finding, deferring none', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'findingscatchup-plan-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const planFile = join(rootDir, 'plan.json');
  for (const strictNonBlockingRemediation of [false, true]) {
    for (const plan of finalPlans) {
      writeFileSync(planFile, JSON.stringify(plan));
      const result = await main(['sample/service', '7', '1', planFile], {
        rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => finalReview,
        loadPolicy: () => ({ strictNonBlockingRemediation }),
        captureImpl: () => assert.fail('no finding of the final review may be deferred to the backlog'),
      });
      assert.equal(result.action, 'allow', JSON.stringify(plan));
    }
  }
});

test('a non-strict advisory-only review captures each finding for the batch without authorizing edits', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'advisory-only-plan-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const planFile = join(rootDir, 'plan.json');
  const captures = [];
  for (const plan of [finalPlans[1], planFor({ kind: 'non-blocking', findingNumber: 2, editKind: 'additive' })]) {
    writeFileSync(planFile, JSON.stringify(plan));
    const result = await main(['sample/service', '7', '1', planFile], {
      rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => advisoryReview,
      loadPolicy: () => ({ strictNonBlockingRemediation: false }),
      assertOwner: () => {}, captureImpl: capture => captures.push(capture),
    });
    assert.equal(editPlanExitCode(result), 20);
    assert.equal(result.backlogRecorded, true);
    assert.match(result.reason, /^Deferred to findings backlog:/);
  }
  assert.deepEqual(captures.map(c => [c.headSha, c.count, c.deferredFinding.findingNumber]),
    [[head, 2, 1], [head, 2, 2]]);
});

test('required CI code repair, conflict code repair, and strict policy each allow advisory edits with zero blockers', () => {
  const ciPlan = planFor({ path: 'src/router.mjs', startLine: 2, endLine: 2,
    editKind: 'in-place', requiredCiRepair: true });
  assert.equal(checkHammerEditPlan(advisoryReview, ciPlan).action, 'allow');
  for (const plan of finalPlans.slice(1)) {
    for (const codeRepair of ['required-ci', 'conflict']) {
      assert.equal(checkHammerEditPlan(advisoryReview, { ...plan, codeRepair }).action, 'allow');
    }
    assert.equal(checkHammerEditPlan(advisoryReview, { ...plan, codeRepair: 'rerun' }).action, 'defer');
    const invalid = checkHammerEditPlan(advisoryReview, { ...plan, codeRepair: true });
    assert.equal(editPlanExitCode(invalid), 21);
    assert.match(invalid.message, /codeRepair=required-ci\|conflict/);
    assert.equal(checkHammerEditPlan(advisoryReview, plan, { strictNonBlockingRemediation: true }).action, 'allow');
  }
});

test('FINDINGSCATCHUP-01 only an explicitly reasoned unsafe advisory finding is deferred, as before', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'findingscatchup-defer-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const planFile = join(rootDir, 'plan.json');
  writeFileSync(planFile, JSON.stringify(planFor({ kind: 'non-blocking', findingNumber: 2, editKind: 'defer',
    reason: 'The option text is owned by another repository.' })));
  const captures = [];
  const result = await main(['sample/service', '7', '1', planFile], {
    rootDir, env: { HAM_REVIEWED_SHA: head }, readReviewImpl: async () => finalReview,
    loadPolicy: () => ({ strictNonBlockingRemediation: false }),
    assertOwner: () => {}, captureImpl: capture => captures.push(capture),
  });
  assert.equal(result.action, 'defer');
  assert.equal(result.backlogRecorded, true);
  assert.equal(result.reason, 'Deferred to findings backlog: The option text is owned by another repository.');
  assert.equal(captures.length, 1);
  assert.equal(captures[0].deferredFinding.findingNumber, 2);
  assert.equal(captures[0].deferredFinding.reason, result.reason);
  assert.equal(captures[0].count, 2);
});

// --- A clean, daemon-mergeable PR is not given a commit for advisories ---------

test('FINDINGSCATCHUP-01 a clean PR with only advisory findings still defers them with no new commit', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'findingscatchup-clean-'));
  const db = openReviewStateDb(rootDir);
  db.transaction(() => ensureReviewStateSchema(db))();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  const body = `## Blocking Issues
- None.
## Non-blocking Issues
- **Keep routing simple**
  - **File:** \`src/router.mjs\`
  - **Lines:** 5
  - **Problem:** The routing table can be simplified.
- **Describe the option**
  - **File:** \`docs/options.md\`
  - **Lines:** 1
  - **Problem:** The option lacks a description.
## Verdict
Comment only
`;
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref)
    VALUES ('sample/service',7,'2026-01-01','codex','open',?)`).run(head);
  const key = { repo: 'sample/service', prNumber: 7, attemptNumber: 1, passKind: 'first-pass' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha: head });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: 'comment-only' });
  db.prepare("UPDATE reviewer_passes SET gh_comment_id='1',body_captured_at='2026-01-01' WHERE pass_id=?").run(pass.pass_id);
  const review = { headSha: head, blockingFindingCount: 0, blockingFindingState: 'known',
    nonBlockingFindingCount: 2, nonBlockingFindingState: 'known' };
  // The daemon's own predicate already clears this PR for merge under non-strict policy,
  // so no closer commit is spent on the advisories...
  assert.equal(isDaemonMergeReviewAllowed(review, { strictNonBlockingRemediation: false }), true);
  // ...and the merge-boundary capture the daemon runs sends every advisory finding to the backlog.
  captureReadyFindings({ rootDir, repo: 'sample/service', prNumber: 7, headSha: head, count: 2,
    version: createHash('sha256').update(body).digest('hex') });
  assert.equal(db.prepare('SELECT count(*) n FROM finding_backlog WHERE outcome IS NULL').get().n, 2);
});
