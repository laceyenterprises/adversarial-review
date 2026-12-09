import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOCS_WITHDRAWAL_REASON } from '../src/docs-only.mjs';
import { maybeRunDocsFastPath } from '../src/docs-fast-path.mjs';
import { runDaemonCleanMergeAttempt } from '../src/daemon-clean-merge.mjs';
import { acquireMergeLease, mergeLeaseMaxGateAttempts } from '../src/ama/merge-lease.mjs';

const head = 'd'.repeat(40), base = 'e'.repeat(40);
const evidence = { headSha: head, baseSha: base, baseBranch: 'main' };
const repoPath = 'example/docs-service';
const prNumber = 2;

// The real stacked-base guard, identity reader and merge transport run against
// one stubbed gh transport, as in production; only the rollup is synthetic.
function harness(t, { baseReads = () => ({ stdout: JSON.stringify({ base: { ref: 'main', repo: { default_branch: 'main' } } }) }),
  ciStatus = { status: 'COMPLETED', conclusion: 'SUCCESS' }, readAttemptsImpl, rollupBase = 'main' } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'docs-base-read-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const state = { merged: 0, baseReads: 0, daemonRuns: 0, statuses: [], logs: [], clockOffset: 0 };
  const receipts = new Map();
  const execFileImpl = async (_command, args) => {
    if (args[0] === 'api' && args[1] === `repos/${repoPath}/pulls/${prNumber}`) {
      if (args.includes('--jq')) {
        return { stdout: JSON.stringify({ number: prNumber, state: 'open', merged_at: null, headSha: head,
          baseBranch: 'main', repository: repoPath }) };
      }
      state.baseReads++;
      return baseReads(state.baseReads);
    }
    if (args[0] === 'pr' && args[1] === 'merge') { state.merged++; return { stdout: '', stderr: '' }; }
    return { stdout: '{}', stderr: '' };
  };
  const logger = { log: message => state.logs.push(message), warn: message => state.logs.push(message) };
  const run = (overrides = {}) => maybeRunDocsFastPath({ rootDir, repoPath, prNumber, logger, execFileImpl,
    cfg: { enabled: true, strictMode: true, autonomousMergeExecutionEnabled: true, branchProtection: { required: true } },
    subject: { headSha: head, labels: [], state: 'open' },
    readDocsFastPathImpl: async () => evidence,
    readGateRecordImpl: (_root, { headSha }) => receipts.get(headSha),
    publishStatusImpl: async (_root, { headSha, decision }) => {
      state.statuses.push(decision);
      receipts.set(headSha, decision);
    },
    fetchProtectionImpl: async () => ({ requiredContexts: ['ci', 'agent-os/adversarial-gate'] }),
    ...(readAttemptsImpl ? { readAttemptsImpl } : {}),
    runDaemonImpl: args => {
      state.daemonRuns++;
      return runDaemonCleanMergeAttempt({ ...args, env: { HQ_ROOT: rootDir, GITHUB_TOKEN: 'fixture' }, logger,
        acquireMergeLeaseImpl: options => acquireMergeLease({ ...options,
          now: new Date(Date.parse(options.now) + state.clockOffset).toISOString() }),
        fetchRollupImpl: async () => ({ headSha: head, baseRefName: rollupBase, title: 'Document the service', body: '',
          state: state.merged ? 'MERGED' : 'OPEN', labels: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
          checks: [{ name: 'ci', ...ciStatus }, { context: 'agent-os/adversarial-gate', state: 'SUCCESS' }] }),
        fetchCiCostImpl: async ({ headSha }) => ({ headSha, ok: true }),
        emitDocsFastPathAttestationImpl: async () => {} });
    },
    ...overrides });
  return { state, run };
}

test('DOCSFASTBASE-01 a docs PR on the default branch merges with no stacked-base read failure', async t => {
  const { state, run } = harness(t);
  assert.equal(await run(), 'terminal');
  assert.equal(state.merged, 1);
  assert.equal(state.baseReads, 1);
  assert.ok(state.logs.every(line => !/stacked-base-read-failed|live-base-unresolved/.test(line)), state.logs.join('\n'));
});

test('DOCSFASTBASE-01 a transient base read failure retries instead of failing on a null abort signal', async t => {
  const { state, run } = harness(t, { baseReads: count => {
    if (count === 1) throw Object.assign(new Error('gh: Bad Gateway (HTTP 502)'), { stderr: 'HTTP 502' });
    return { stdout: JSON.stringify({ base: { ref: 'main', repo: { default_branch: 'main' } } }) };
  } });
  assert.equal(await run(), 'terminal');
  assert.equal(state.baseReads, 2);
  assert.equal(state.merged, 1);
});

test('DOCSFASTBASE-01 repeated base read failures withdraw the waiver and release the PR to review', async t => {
  const { state, run } = harness(t, { baseReads: () => {
    throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'HTTP 404' });
  } });
  let passes = 0, outcome;
  do {
    passes++;
    state.clockOffset += 3_600_000; // step past the per-head backoff between ticks
    outcome = await run();
  } while (outcome !== null && passes < mergeLeaseMaxGateAttempts());
  assert.equal(outcome, null, 'the fast path stops owning the wait');
  assert.equal(passes, mergeLeaseMaxGateAttempts(), 'the limit is the existing retry record, not a new knob');
  assert.equal(state.merged, 0);
  assert.deepEqual(state.statuses.at(-1), { state: 'pending', reason: DOCS_WITHDRAWAL_REASON,
    description: 'Adversarial review pending; docs waiver withdrawn.' });
  assert.ok(state.logs.some(line => /readError=unknown/.test(line)), 'the classified read error is logged');
  const daemonRuns = state.daemonRuns;
  assert.equal(await run(), null, 'ordinary review owns the head afterwards');
  assert.equal(state.daemonRuns, daemonRuns, 'no further fast-path merge attempt');
});

test('DOCSFASTBASE-01 unsettled CI never withdraws the waiver', async t => {
  const { state, run } = harness(t, { ciStatus: { status: 'IN_PROGRESS' } });
  for (let pass = 0; pass < 8; pass++) {
    state.clockOffset += 3_600_000;
    assert.equal(await run(), 'not-eligible');
  }
  assert.ok(state.statuses.every(decision => decision.state === 'success'));
  assert.equal(state.merged, 0);
});

test('DOCSFASTBASE-01 only repeated base read holds count toward withdrawal', async t => {
  const limit = mergeLeaseMaxGateAttempts();
  for (const [noMergeReason, noMergeReleases, withdrawn] of [
    ['stacked-base-read-failed', limit - 1, false], ['stacked-base-read-failed', limit, true],
    ['live-base-unresolved', limit, true], ['pr-base-moved', limit, false],
    ['gate-read-failed', limit, false], [null, limit, false],
  ]) {
    const { state, run } = harness(t, { readAttemptsImpl: () => [
      { pr: 99, head, noMergeReason: 'stacked-base-read-failed', noMergeReleases: 50 },
      { pr: prNumber, head: 'f'.repeat(40), noMergeReason: 'stacked-base-read-failed', noMergeReleases: 50 },
      { pr: prNumber, head, noMergeReason, noMergeReleases }] });
    const outcome = await run({ runDaemonImpl: async () => ({ reason: 'stacked-base-read-failed', readError: 'timeout' }) });
    assert.equal(outcome === null, withdrawn, `${noMergeReason}:${noMergeReleases}`);
    assert.equal(state.statuses.at(-1).state, withdrawn ? 'pending' : 'success');
  }
  // Unreadable retry evidence keeps the wait and never fails the pass.
  const { run } = harness(t, { readAttemptsImpl: () => { throw new Error('synthetic record outage'); } });
  assert.equal(await run({ runDaemonImpl: async () => ({ reason: 'stacked-base-read-failed' }) }), 'stacked-base-read-failed');
});

test('an unresolved rollup base withdraws the waiver before a lease can be used', async t => {
  const { state, run } = harness(t, { rollupBase: null });
  assert.equal(await run(), null);
  assert.equal(state.statuses.at(-1).reason, DOCS_WITHDRAWAL_REASON);
  assert.equal(state.baseReads, 0);
  assert.equal(state.merged, 0);
});
