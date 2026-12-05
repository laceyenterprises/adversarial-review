import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchCiCost, checkCiCost, evaluateCiCost, ciCostMode } from '../src/ama/ci-cost.mjs';
import { createHistoryReader } from '../src/ama/history-reader.mjs';
import { evaluateMergeEligibility } from '../src/ama/merge-eligibility.mjs';

// The tests below pin the CIGUARD-01 refusal, which stays available behind
// AMA_CI_COST_MODE=blocking. CIGUARDADV-01 made advisory the default; the
// advisory tests at the end of this file clear the override explicitly.
process.env.AMA_CI_COST_MODE = 'blocking';

const head = 'a'.repeat(40), base = 'b'.repeat(40);
const label = 'ci-cost-approved';
const workflow = 'on: [pull_request, push]\njobs:\n  test:\n    runs-on: macos-latest\n    steps:\n      - run: npm test\n';
function fixture({ login = null, type = 'User', failed = false, stale = false } = {}) {
  const pr = { head: { sha: stale ? base : head }, base: { sha: base }, changed_files: 1,
    labels: login ? [{ name: label }] : [] };
  return async (path) => {
    if (path.endsWith('/pulls/1')) return pr;
    if (path.includes('/compare/')) return { merge_base_commit: { sha: base }, commits: [], total_commits: 0 };
    if (path.includes('/files?')) return [{ filename: '.github/workflows/ci.yml', status: 'added' }];
    if (path.includes('/contents/')) return { encoding: 'base64', content: Buffer.from(workflow).toString('base64') };
    if (path.includes('/timeline?')) return [{ event: 'labeled', label: { name: label }, actor: { login, type } }];
    if (path.includes('/check-runs?')) return { check_runs: failed ? [{ name: 'CI-cost guard', status: 'completed', conclusion: 'failure' }] : [] };
    if (path.includes('/statuses?')) return [];
    throw new Error(`unexpected ${path}`);
  };
}
const read = (options = {}) => fetchCiCost({ repo: 'future/repo', prNumber: 1, headSha: head, operators: ['operator'], get: fixture(options) });

test('any repo: new macOS workflow refuses missing, worker, or bot authorization', async () => {
  for (const options of [{}, { login: 'worker' }, { login: 'operator', type: 'Bot' }]) {
    const result = await read(options);
    assert.equal(result.flagged, true);
    assert.equal(result.ok, false);
    assert.ok(result.added_minutes_per_pr_push > 0);
    assert.equal(checkCiCost(result, head).reason, 'ci-cost-unauthorized');
  }
});
test('operator authorization permits cost gate but failed CI remains unconditional', async () => {
  assert.equal(checkCiCost(await read({ login: 'operator' }), head).ok, true);
  assert.equal(checkCiCost(await read({ login: 'operator', failed: true }), head).reason, 'ci-cost-check-failed');
});
test('stale metadata, truncated files and read failures fail closed', async () => {
  assert.equal(checkCiCost(await read({ stale: true }), head).reason, 'ci-cost-read-failed');
  const evidence = await fetchCiCost({ repo: 'future/repo', prNumber: 1, headSha: head, operators: ['operator'], get: async () => { throw new Error('offline'); } });
  assert.equal(checkCiCost(evidence, head).reason, 'ci-cost-read-failed');
  assert.equal(checkCiCost(null, head).ok, false);
});
test('merge eligibility refuses flagged diff, preserves other gates with approval', async () => {
  const state = { verdict: 'settled-success', requiredChecks: true, mergeable: true,
    branchProtectionRequired: false, candidateHead: head, validatedHead: head, leaseHeld: true, labels: [],
    ciCost: await read() };
  assert.ok(evaluateMergeEligibility(state).reasons.includes('ci-cost-unauthorized'));
  state.ciCost = await read({ login: 'operator' });
  assert.equal(evaluateMergeEligibility(state).eligible, true);
  state.requiredChecks = false;
  assert.ok(evaluateMergeEligibility(state).reasons.includes('ci-not-green'));
});
test('REVIEWCHUNK-01: a stale stored base does not bill base-branch workflow changes to the PR', async () => {
  // The PR merged main after a main-side workflow change: the stored base is
  // stale, so the PR files list carries main's workflow, while the three-dot
  // compare against the current base tip shows only the PR's own file.
  for (const ownWorkflow of [false, true]) {
    const paths = [];
    const pr = { head: { sha: head }, base: { sha: base, ref: 'main' }, changed_files: 2, labels: [] };
    const ownFiles = [{ filename: 'src/feature.mjs', status: 'modified' }];
    if (ownWorkflow) ownFiles.push({ filename: '.github/workflows/ci.yml', status: 'added' });
    const result = await fetchCiCost({ repo: 'future/repo', prNumber: 1, headSha: head, operators: ['operator'],
      get: async (path) => {
        paths.push(path);
        if (path.endsWith('/pulls/1')) return pr;
        if (path.includes('/compare/')) return { merge_base_commit: { sha: base }, files: ownFiles };
        if (path.includes('/files?')) return [{ filename: 'src/feature.mjs', status: 'modified' }, { filename: '.github/workflows/ci.yml', status: 'added' }];
        if (path.includes('/contents/')) return { encoding: 'base64', content: Buffer.from(workflow).toString('base64') };
        if (path.includes('/check-runs?')) return { check_runs: [] };
        if (path.includes('/statuses?')) return [];
        throw new Error(`unexpected ${path}`);
      } });
    assert.ok(paths.includes(`repos/future/repo/compare/main...${head}`));
    assert.equal(result.flagged, ownWorkflow, `ownWorkflow=${ownWorkflow}`);
    assert.equal(result.ok, !ownWorkflow);
  }
});

test('CI-cost history scans retain live checks and skip patch reconstruction', async t => {
  const before = 'c'.repeat(40), after = 'd'.repeat(40);
  const tree = sha => ({ tree: [{ path: 'feature.mjs', mode: '100644', type: 'blob', sha }] });
  const counts = [];
  for (const withPatches of [true, false]) {
    const calls = { pr: 0, blobs: 0, diffs: 0, checks: 0, statuses: 0 };
    const get = createHistoryReader({
      execGhWithRetryImpl: async ({ args: [, path] }) => {
        let value;
        if (path.endsWith('/pulls/1')) {
          calls.pr++;
          value = { head: { sha: head }, base: { sha: base, ref: 'main' }, changed_files: 1, labels: [] };
        } else if (path.includes('/compare/')) {
          value = { merge_base_commit: { sha: base }, commits: [], total_commits: 0 };
        } else if (path.endsWith(`/trees/${base}`)) value = tree(before);
        else if (path.endsWith(`/trees/${head}`)) value = tree(after);
        else if (path.includes('/blobs/')) {
          calls.blobs++;
          await delay(25);
          value = { encoding: 'base64', content: 'eA==', size: 1 };
        } else if (path.includes('/files?')) value = [{ filename: 'feature.mjs', status: 'modified' }];
        else if (path.includes('/check-runs?')) {
          calls.checks++;
          value = { check_runs: [{ name: 'CI-cost guard', status: 'in_progress' }] };
        } else if (path.includes('/statuses?')) {
          calls.statuses++;
          value = [];
        } else assert.fail(`unexpected fixture path ${path}`);
        return { stdout: JSON.stringify(value) };
      },
      diffImpl: async () => {
        calls.diffs++;
        await delay(45);
        throw Object.assign(new Error('synthetic diff'), { code: 1, stdout: '@@ synthetic patch' });
      },
    });
    const started = performance.now();
    const result = await fetchCiCost({ repo: 'fixture/repo', prNumber: 1, headSha: head,
      get: withPatches ? path => get(path) : get });
    t.diagnostic(`CI-cost scan ${withPatches ? 'with patches' : 'inventory only'}: ${Math.round(performance.now() - started)} ms`);
    assert.deepEqual(checkCiCost(result, head), { ok: false, reason: 'ci-cost-check-failed' });
    counts.push(calls);
  }
  assert.deepEqual(counts, [
    { pr: 2, blobs: 2, diffs: 1, checks: 1, statuses: 1 },
    { pr: 2, blobs: 0, diffs: 0, checks: 1, statuses: 1 },
  ]);
});
test('Linux path-filtered concurrency-preserving change remains clear', () => {
  const old = { on: { pull_request: { paths: ['src/**'] } }, concurrency: { group: 'ci', 'cancel-in-progress': true }, jobs: { lint: { 'runs-on': 'ubuntu-latest', steps: [{ run: 'python lint.py' }] } } };
  const after = structuredClone(old);
  after.jobs.lint.steps.push({ run: 'python check.py' });
  assert.equal(evaluateCiCost({ changes: [{ path: 'ci.yml', before: old, after }], operators: [] }).ok, true);
});

test('missing cost evidence cannot certify an otherwise eligible history snapshot', () => {
  assert.equal(checkCiCost(undefined, head).reason, 'ci-cost-read-failed');
});


function withMode(mode, fn) {
  const previous = process.env.AMA_CI_COST_MODE;
  if (mode === undefined) delete process.env.AMA_CI_COST_MODE; else process.env.AMA_CI_COST_MODE = mode;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.AMA_CI_COST_MODE; else process.env.AMA_CI_COST_MODE = previous;
  }
}

test('CIGUARDADV-01: advisory is the default mode; only an explicit override blocks', () => {
  assert.equal(ciCostMode({}), 'advisory');
  assert.equal(ciCostMode({ AMA_CI_COST_MODE: 'ADVISORY' }), 'advisory');
  assert.equal(ciCostMode({ AMA_CI_COST_MODE: 'blocking' }), 'blocking');
  assert.equal(ciCostMode({ AMA_CI_COST_MODE: 'nonsense' }), 'advisory');
});

test('CIGUARDADV-01: advisory mode reports but never refuses flagged, failed or unreadable cost evidence', async () => {
  const unauthorized = await read();
  const failed = await read({ login: 'operator', failed: true });
  const stale = await read({ stale: true });
  withMode(undefined, () => {
    assert.deepEqual(checkCiCost(unauthorized, head), { ok: true, advisory: 'ci-cost-unauthorized' });
    assert.deepEqual(checkCiCost(failed, head), { ok: true, advisory: 'ci-cost-check-failed' });
    assert.deepEqual(checkCiCost(stale, head), { ok: true, advisory: 'ci-cost-read-failed' });
    assert.deepEqual(checkCiCost(null, head), { ok: true, advisory: 'ci-cost-read-failed' });
    assert.deepEqual(checkCiCost(unauthorized, head, { mode: 'blocking' }), { ok: false, reason: 'ci-cost-unauthorized' });
  });
});
