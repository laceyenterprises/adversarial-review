import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkSourceProjections, digest, stateProjection } from '../src/state-machine-projections.mjs';
import { checkMap, diagrams } from './helpers/smv-contracts.mjs';
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const map = JSON.parse(read('state-machines.json'));
const verification = JSON.parse(read('post-merge-verify.json'));
const GRAPH_HASH = '05d52c3be199156afcc18d3f93ced2e64f29c5f0d260a5114172f0957424ca0e'; // Independent reviewed snapshot; not generated at test time.
test('SMV independent graph, producer state and transition drift', () => {
  checkMap(map, read, GRAPH_HASH);
  assert.equal(read(map.documentationPath).split('<!-- smv:diagrams:start -->\n')[1]?.split('\n<!-- smv:diagrams:end -->')[0], diagrams(map));
});
for (const [name, before, after] of [
  ['state', "SET review_status = 'reviewing'", "SET review_status = 'invented'"],
  ['edge', "review_status IN ('pending', 'pending-upstream')", "review_status IN ('posted', 'pending-upstream')"],
]) test(`SMV mutation proves ${name} drift detection on production source`, () => {
  assert.ok(read('src/review-state-statements.mjs').includes(before));
  assert.throws(() => checkMap(map, file => file === 'src/review-state-statements.mjs' ? read(file).replace(before, after) : read(file), GRAPH_HASH), /source drift/);
  const mutated = structuredClone(map);
  if (name === 'state') mutated.objects[0].states[0].terminal = true;
  else mutated.objects[0].transitions[0].to = 'posted';
  assert.throws(() => checkMap(mutated, read, GRAPH_HASH), /graph changed/);
});
test('SMV detects imported state constant drift', () => {
  assert.throws(() => checkMap(map, file => file === 'src/review-statuses.mjs' ? read(file).replace('ci-blocked', 'invented') : read(file), GRAPH_HASH), /source drift/);
});
test('SMV producer check requires a reviewed projection after a transition changes', () => {
  const file = 'src/follow-up-remediation.mjs';
  const before = "if (ready) { job.status = 'dispatched'; }";
  const after = "if (ready) {} else { job.status = 'dispatched'; }";
  const fixture = { sourceProjectionSha256: { [file]: digest(stateProjection(before)) } };
  assert.throws(() => checkSourceProjections(fixture, () => after),
    /source drift: src\/follow-up-remediation\.mjs.*reviewed state and transition evidence/);
  const reviewed = { sourceProjectionSha256: { [file]: digest(stateProjection(after)) } };
  checkSourceProjections(reviewed, () => after);
});
test('SMV producer check reads only declared sources and ignores non-state edits', () => {
  const file = 'src/tracked.mjs';
  const source = "job.status = 'dispatched';";
  const fixture = { sourceProjectionSha256: { [file]: digest(stateProjection(source)) } };
  const files = {
    [file]: `${source}\nconst unrelated = 42;`,
    'src/out-of-scope.mjs': "job.status = 'invented';",
  };
  const reads = [];
  checkSourceProjections(fixture, path => {
    reads.push(path);
    return files[path];
  });
  assert.deepEqual(reads, [file]);
});
test('SMV producer check reports all drifted sources', () => {
  const before = "job.status = 'queued';";
  const after = "job.status = 'finished';";
  const expected = digest(stateProjection(before));
  const tracked = { 'src/first.mjs': expected, 'src/second.mjs': expected, 'src/unchanged.mjs': expected };
  assert.throws(() => checkSourceProjections(
    { sourceProjectionSha256: tracked },
    file => file === 'src/unchanged.mjs' ? before : after,
  ), /source drift: src\/first\.mjs, src\/second\.mjs\./);
});
test('SMV projection CLI resolves the repository independently of cwd', () => {
  const cli = new URL('../bin/check-state-machine-projections.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(cli)], {
    cwd: tmpdir(), encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
});
test('SMV producer check refuses an empty or unreadable inventory', () => {
  for (const invalid of [null, 42, {}]) {
    assert.throws(() => checkSourceProjections(invalid, read), /requires reviewed source projections/);
  }
  assert.throws(() => checkSourceProjections({ sourceProjectionSha256: {} }, read), /requires reviewed source projections/);
  assert.throws(() => checkSourceProjections({ sourceProjectionSha256: { 'src/absent.mjs': 'abc' } }, read), /ENOENT/);
});
test('SMV rejects transition sources omitted from the object inventory', () => {
  for (const file of ['src/review-state-statements.mjs', 'src/posted-review-head-repair.mjs', 'src/orphan-post-reconcile.mjs', 'src/posted-review-row.mjs']) {
    const mutated = structuredClone(map);
    const row = mutated.objects.find(o => o.id === 'review-row');
    row.codeSources = row.codeSources.filter(source => source !== file);
    assert.throws(() => checkMap(mutated, read, digest(JSON.stringify(mutated.objects))), /missing code source/);
  }
});
test('SMV reports Git metadata failures as JSON from an archive checkout', () => {
  const archive = mkdtempSync(join(tmpdir(), 'smv-archive-'));
  try {
    mkdirSync(join(archive, 'bin'));
    copyFileSync(new URL('../bin/smv-smoke.mjs', import.meta.url), join(archive, 'bin/smv-smoke.mjs'));
    copyFileSync(new URL('../post-merge-verify.json', import.meta.url), join(archive, 'post-merge-verify.json'));
    for (const path of [process.env.PATH, '']) {
      const result = spawnSync(process.execPath, [join(archive, 'bin/smv-smoke.mjs')], {
        env: { ...process.env, PATH: path, SMV_COMMIT: '', SMV_MODE: 'sandbox', GIT_CEILING_DIRECTORIES: archive, GIT_DIR: join(archive, 'absent.git') },
        encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.equal(result.status, 1, result.stderr);
      const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
      const report = lines.at(-1);
      assert.equal(lines.length, 5);
      assert.equal(report.commit, 'unknown');
      assert.equal(report.verdict, 'fail');
      assert.equal(report.steps.length, 4);
      assert.ok(report.steps.every(s => s.verdict === 'fail' && /git/.test(s.evidence.error)));
    }
  } finally { rmSync(archive, { recursive: true, force: true }); }
});
test('SMV transition projection distinguishes opposite guard branches', () => {
  assert.notEqual(stateProjection("if (ready) { row.status = 'dispatched'; }"), stateProjection("if (ready) {} else { row.status = 'dispatched'; }"));
});
test('SMV ignores unrelated source comments', () => {
  checkMap(map, file => read(file) + '\n// unrelated documentation edit\n', GRAPH_HASH);
});
test('SMV refuses host mode inside a worker even with approval', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/smv-smoke.mjs', import.meta.url))], {
    env: { ...process.env, SMV_COMMIT: 'synthetic-test', SMV_MODE: 'host', SMV_HOST_CANARY_APPROVED: '1', HQ_WORKER_ID: 'synthetic-worker' },
    encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.equal(report.verdict, 'fail');
  assert.ok(report.steps.every(s => /SRE approval/.test(s.evidence.error)));
});
test('SMV declarations share an owner doc with the smoke promises and exact graph edges', () => {
  const doc = verification;
  assert.equal(doc.documentationPath, map.documentationPath);
  assert.match(doc.documentationPath, /^docs\/.+\.md$/);
  const stateDoc = read(doc.documentationPath);
  for (const deadEnd of map.knownDeadEnds) {
    assert.equal(deadEnd.enforcement, 'missing');
    assert.ok(deadEnd.proposedExitOwner && deadEnd.proposedMaxDurationSeconds > 0 && deadEnd.overdueRecipient);
  }
  assert.equal(doc.version, 1); assert.equal(doc.onFailure, 'page');
  assert.ok(doc.totalBudgetSeconds <= 180);
  assert.ok(doc.steps.reduce((sum, step) => sum + step.budgetSeconds, 0) <= doc.totalBudgetSeconds);
  const edges = new Set(map.objects.flatMap(o => o.transitions.map(e => e.id)));
  for (const step of doc.steps) {
    assert.ok(stateDoc.includes(`id="${step.promise}"`));
    assert.ok(step.edges.length && step.edges.every(e => edges.has(e)));
    assert.deepEqual(step.acceptance, { verdict: 'pass', evidenceRequired: true });
  }
});
test('SMV canonical sandbox smoke merges only disposable Git from paths with spaces and percent signs', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'smv space%-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/smv-smoke.mjs', import.meta.url))], {
    env: { ...process.env, TMPDIR: scratch, SMV_COMMIT: 'synthetic-test', SMV_MODE: 'sandbox' },
    encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  const report = lines.at(-1);
  assert.equal(lines.length, 5); assert.equal(report.verdict, 'pass'); assert.equal(report.mode, 'sandbox');
  assert.ok(report.durationSeconds > 0 && report.durationSeconds <= 180);
  assert.ok(report.steps.every(s => s.evidence.ok && s.verdict === 'pass'));
  const refusals = report.steps.find(s => s.id === 'refusals').evidence;
  assert.equal(refusals.subjectFallbackReclaimed, true);
  assert.equal(refusals.terminalSubjectRefusal, true);
  assert.equal(report.steps.find(s => s.id === 'handoff').evidence.expiredWakeRearmed, true);
  assert.equal(report.steps.find(s => s.id === 'handoff').evidence.missingHeadAlertDeduplicated, true);
  assert.equal(report.steps.find(s => s.id === 'handoff').evidence.endedRoundRecovered, true);
  for (const property of ['trailerlessPublicationDeferred', 'mergedPublicationRetired', 'hammerExactHeadReviewRequested']) {
    assert.equal(report.steps.find(s => s.id === 'handoff').evidence[property], true);
  }
  assert.equal(report.steps.find(s => s.id === 'handoff').evidence.spentRoundHammerOwned, true);
  assert.deepEqual(report.steps.find(s => s.id === 'clean').evidence.validatedQueue,
    { merged: [1, 2], sourceMutations: 0, ciRestarts: 0, leaseAndWaitersClean: true });
});
