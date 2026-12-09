import './helpers/dispatch-read-fixture.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openReviewStateDb, ensureReviewStateSchema } from '../src/review-state.mjs';
import { beginReviewerPass } from '../src/reviewer-pass-tokens.mjs';
import { updateReviewerPassBodyCapture } from '../src/review-body-capture.mjs';
import { claimFindingBatches, runFindingBatches } from '../src/findings-batch.mjs';
import { operatorReleaseFindingBatch } from '../src/findings-batch-release.mjs';
import { findingBacklogAlert, summarizeFindingBacklog } from '../src/findings-backlog.mjs';

// Durable dispatch refusals (a provision-time prerequisite refusal and an
// unregistered repository) cannot clear by retrying. Synthetic data only.
const fixtureNow = Date.parse('2026-01-02T00:00:00Z');
const DAY = 24 * 3600000;
const repo = 'sample/service', head = 'a'.repeat(40);
const body = `## Blocking Issues
- None.
## Non-blocking Issues
- **Explain the result**
  - **File:** \`src/result.mjs\`
  - **Lines:** 2
  - **Problem:** The returned value lacks a description.
## Verdict
Comment only
`;

const WARNING = [
  '/opt/sample/lib/python3/site-packages/sample_config/aliases.py:42: FutureWarning: '
    + "config key 'sample.legacy' is deprecated; use 'sample.current'",
  '  warnings.warn(message, FutureWarning, stacklevel=2)',
];
const PROVISION_REFUSAL = [
  ...WARNING,
  '[hq] dispatch failed: ProvisionError',
  'provision: preparing worktree /tmp/sample-trees/worker-1',
  'HQ_CLEARABLE_REFUSAL: {"cause": "provision-prerequisite-missing", "code": "ci_mirror_checks_undeclared", '
    + '"artifact": "/tmp/sample-trees/worker-1/.ci/mirror-checks.json", "workspace": "/tmp/sample-trees/worker-1", '
    + '"origin": "https://github.com/sample/service.git"}',
].join('\n');

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'findings-batch-refusal-'));
  const db = openReviewStateDb(rootDir);
  db.transaction(() => ensureReviewStateSchema(db))();
  db.prepare("UPDATE schema_migrations SET applied_at='2026-01-01 00:00:00' WHERE id='20261024_simplicity_batch.sql'").run();
  t.after(() => { db.close(); rmSync(rootDir, { recursive: true, force: true }); });
  db.prepare("INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref) VALUES (?,7,?,'codex','open',?)")
    .run(repo, '2026-01-01T00:00:00Z', head);
  const key = { repo, prNumber: 7, attemptNumber: 1, passKind: 'first-pass' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha: head });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: 'comment-only' });
  db.prepare('UPDATE reviewer_passes SET gh_comment_id=?, body_captured_at=? WHERE pass_id=?')
    .run('1', '2026-01-01T00:00:01Z', pass.pass_id);
  db.prepare("UPDATE reviewed_prs SET pr_state='merged',merged_at='2026-01-02T00:00:00Z'").run();
  return { rootDir, db };
}

// Every pass proves keyed absence, so only the dispatch diagnostic decides.
function runner(t, failure) {
  const { rootDir, db } = fixture(t);
  const state = { dispatches: 0, logs: [], dbHandle: db, rootDir };
  state.run = (now = fixtureNow) => runFindingBatches({ rootDir, db, now, day: '2026-01-02',
    env: { HQ_ROOT: rootDir, AGENT_OS_ROOT: rootDir },
    logger: { warn: line => state.logs.push(line), info() {} },
    readLaunches: async ({ idempotencyKey }) => ({ ok: true, rows: [], idempotencyKey }),
    execFileImpl: async () => {
      state.dispatches++;
      throw Object.assign(Error('dispatch exited'), { code: 1, ...failure });
    } });
  state.batch = () => db.prepare('SELECT * FROM finding_batches').get();
  state.held = () => summarizeFindingBacklog(db, fixtureNow).heldBatches;
  return state;
}

test('a provision prerequisite refusal is held once with its code and artifact, never re-dispatched', async t => {
  const state = runner(t, { stderr: PROVISION_REFUSAL });
  await state.run();
  let batch = state.batch();
  assert.equal(batch.error, 'batch-dispatch-prerequisite-missing: provision-prerequisite-missing: '
    + 'ci_mirror_checks_undeclared: <path-redacted>/mirror-checks.json');
  assert.doesNotMatch(batch.error, /FutureWarning|sample-trees|github\.com/);
  assert.equal(batch.batch_attempts, 0);
  assert.equal(JSON.parse(batch.hold_json).reason, 'batch-dispatch-prerequisite-missing');
  assert.deepEqual(state.held().map(({ reason }) => reason), ['batch-dispatch-prerequisite-missing']);
  assert.ok(state.logs.some(line => line.includes(`needs-operator ${batch.batch_id}: batch-dispatch-prerequisite-missing`)));
  // The short stderr fits in one redacted log record.
  const record = state.logs.find(line => line.includes('batch-dispatch-prerequisite-missing\nstderr:'));
  assert.match(record, /FutureWarning[\s\S]*ProvisionError[\s\S]*HQ_CLEARABLE_REFUSAL/);
  assert.doesNotMatch(record, /sample-trees/);

  const heldAt = JSON.parse(batch.hold_json).heldAt;
  for (const now of [fixtureNow + 60_000, fixtureNow + 3 * DAY]) {
    await state.run(now);
    batch = state.batch();
    assert.equal(state.dispatches, 1, 'a held batch must not be re-dispatched');
    assert.equal(batch.released_at, null);
    assert.equal(batch.batch_attempts, 0);
    assert.match(batch.error, /^batch-dispatch-prerequisite-missing: /);
    assert.equal(JSON.parse(batch.hold_json).heldAt, heldAt);
  }
  const alert = findingBacklogAlert(summarizeFindingBacklog(state.dbHandle, fixtureNow + 3 * DAY));
  assert.match(alert.recommendedAction, /Declare the repository's CI mirror checks.*bin\/findings-batch-release\.mjs/);
});

test('durable refusal logs bound both streams after redacting credentials that cross the cut', async t => {
  const secret = `ghp_${'FixtureSecret'.repeat(450)}`;
  const output = `old diagnostic\n${'a'.repeat(4500)}\n${secret}\n${'b'.repeat(2200)}\n${PROVISION_REFUSAL}`;
  const state = runner(t, { stdout: output, stderr: output });
  await state.run();
  const record = state.logs.find(line => line.includes('batch-dispatch-prerequisite-missing\nstderr:'));
  const [, diagnostics] = record.split('\nstderr:\n');
  const streams = diagnostics.split('\nstdout:\n');
  assert.equal(streams.length, 2);
  for (const stream of streams) {
    assert.equal(stream.length, 4096);
    assert.match(stream, /^…/);
    assert.match(stream, /\[REDACTED_GITHUB_TOKEN\]/);
    assert.match(stream, /HQ_CLEARABLE_REFUSAL/);
    assert.doesNotMatch(stream, /old diagnostic|FixtureSecret|sample-trees/);
  }
});

for (const [name, stderr] of [
  ['JSON', 'hq dispatch: error: {"error":{"code":"repo_unregistered","message":"sample/service is not registered"}}'],
  ['text', '[hq] error: repo_unregistered: sample/service is not registered'],
]) {
  test(`a ${name} repo_unregistered refusal is held, not retried`, async t => {
    const state = runner(t, { stderr: `${WARNING.join('\n')}\n${stderr}` });
    await state.run();
    await state.run(fixtureNow + 3 * DAY);
    const batch = state.batch();
    assert.equal(state.dispatches, 1);
    assert.match(batch.error, /^batch-dispatch-repo-unregistered: .*repo_unregistered: sample\/service is not registered$/);
    assert.equal(batch.batch_attempts, 0);
    assert.equal(batch.released_at, null);
    assert.deepEqual(state.held().map(({ reason }) => reason), ['batch-dispatch-repo-unregistered']);
    assert.match(findingBacklogAlert(summarizeFindingBacklog(state.dbHandle, fixtureNow)).recommendedAction,
      /Register the repository.*bin\/findings-batch-release\.mjs/);
  });
}

for (const [reason, stdout] of [
  ['batch-dispatch-prerequisite-missing', PROVISION_REFUSAL],
  ['batch-dispatch-repo-unregistered', '[hq] error: repo_unregistered: sample/service is not registered'],
]) {
  test(`stdout-only ${reason} is logged and an operator retry requeues its finding`, async t => {
    const state = runner(t, { stdout: `${WARNING.join('\n')}\n${stdout}` });
    await state.run();
    const batch = state.batch();
    assert.equal(JSON.parse(batch.hold_json).reason, reason);
    const record = state.logs.find(line => line.includes(`${reason}\nstdout:`));
    assert.match(record, /FutureWarning[\s\S]*(?:HQ_CLEARABLE_REFUSAL|repo_unregistered)/);
    assert.doesNotMatch(record, /sample-trees/);

    const db = state.dbHandle;
    const finding = db.prepare('SELECT finding_id FROM finding_backlog WHERE batch_id=?').get(batch.batch_id);
    const release = await operatorReleaseFindingBatch({ db, rootDir: state.rootDir, batchId: batch.batch_id,
      mode: 'retry', reason: 'Prerequisite repaired', apply: true, env: { HQ_ROOT: state.rootDir },
      readLaunches: async ({ idempotencyKey }) => ({ ok: true, rows: [], idempotencyKey }) });
    assert.equal(release.applied, true);
    assert.ok(state.batch().released_at);
    const pending = db.prepare('SELECT batch_id, outcome, batch_attempts FROM finding_backlog WHERE finding_id=?').get(finding.finding_id);
    assert.deepEqual(pending, { batch_id: null, outcome: null, batch_attempts: 1 });
    const [claimed] = claimFindingBatches(db, '2026-01-03', { now: fixtureNow + DAY });
    assert.ok(claimed.batch_id && claimed.batch_id !== batch.batch_id);
    assert.equal(db.prepare('SELECT batch_id FROM finding_backlog WHERE finding_id=?').get(finding.finding_id).batch_id,
      claimed.batch_id);
  });
}

test('a transient failure stays retryable and is dispatched again', async t => {
  const state = runner(t, { stderr: '[hq] dispatch failed: SampleTransportError: upstream closed the connection' });
  await state.run();
  assert.equal(state.batch().error,
    'batch-dispatch-retryable: [hq] dispatch failed: SampleTransportError: upstream closed the connection');
  assert.equal(state.batch().hold_json, null);
  await state.run(fixtureNow + 60_000);
  assert.equal(state.dispatches, 2);
  assert.equal(state.batch().batch_attempts, 0);
});

test('a clearable refusal with another cause names it but stays retryable', async t => {
  const state = runner(t, { stderr: PROVISION_REFUSAL.replace('provision-prerequisite-missing', 'provision-lock-busy') });
  await state.run();
  assert.equal(state.batch().error, 'batch-dispatch-retryable: provision-lock-busy: ci_mirror_checks_undeclared: '
    + '<path-redacted>/mirror-checks.json');
  await state.run(fixtureNow + 60_000);
  assert.equal(state.dispatches, 2);
});

test('a KB attribution refusal keeps its existing hold', async t => {
  const state = runner(t, { stderr: 'hq dispatch: error: {"error":{"code":"kb_write_source_agent_unattributable"}}' });
  await state.run();
  assert.equal(state.batch().error, 'batch-kb-source-agent-unattributable: kb_write_source_agent_unattributable');
  assert.deepEqual(state.held().map(({ reason }) => reason), ['batch-kb-source-agent-unattributable']);
  await state.run(fixtureNow + 60_000);
  assert.equal(state.dispatches, 1);
});

test('an unrecognised failure records its last meaningful stderr line, not a Python warning', async t => {
  const stderr = [...WARNING, '[hq] dispatch failed: SampleError: worker pool unavailable', ...WARNING, ''].join('\n');
  const state = runner(t, { stderr });
  await state.run();
  assert.equal(state.batch().error, 'batch-dispatch-retryable: [hq] dispatch failed: SampleError: worker pool unavailable');
  // The diagnostic log record still carries the full (redacted) stderr.
  const record = state.logs.find(line => line.includes('batch-dispatch-retryable'));
  assert.match(record, /FutureWarning/);
  assert.match(record, /warnings\.warn/);
});
