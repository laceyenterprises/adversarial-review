import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyKbDispatchRoute, isKbRepository, kbNoRequiredChecks, kbRouteHold, readUnconfirmedCommitters,
  resetKbRepositoryMemoForTesting, resolveKbDispatchRoute,
} from '../src/kb-repository.mjs';
import { summarizeChecksConclusion } from '../src/checks-summary.mjs';
import { __testables__ } from '../src/ama/eligibility.mjs';
import { KB_SOURCE_HOLD } from '../src/finding-batch-kb-source.mjs';
import { githubOwnerTokens } from '../src/github-owner-token.mjs';
import { ownReviewerSizeFailure } from '../src/reviewer-size-owner.mjs';

const { classifyCiGreen } = __testables__;

// Fixture repositories are not routed through owner-token minting.
mock.method(githubOwnerTokens, 'routedOwner', () => null);

// Synthetic fixtures only: invented repository, agent and PR names.
const KB = 'sample/sample-kb';
const CODE = 'sample/sample-service';
const HEAD = 'a'.repeat(40);

function checkout(t, { agents = { 'sample-writer': { permittedRepos: ['sample-kb'] } } } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kbclose-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'modules', 'worker-pool'), { recursive: true });
  writeFileSync(join(root, 'modules', 'worker-pool', 'kb-repos.json'),
    JSON.stringify({ repos: { 'sample-kb': {} }, sourceAgents: agents }));
  resetKbRepositoryMemoForTesting();
  return { AGENT_OS_ROOT: root, HQ_ROOT: root };
}

// The last commit is the reviewed head.
const commitLines = messages => ({ stdout: messages.map((message, i) => JSON.stringify({
  sha: i === messages.length - 1 ? HEAD : String(i).repeat(40), parents: [], commit: { message } })).join('\n') });
const trailer = agent => `Update notes\n\nKB-Source-Agent: ${agent}`;

test('a repository is KB only when kb-repos.json declares it', t => {
  const env = checkout(t);
  assert.equal(isKbRepository(KB, env), true);
  assert.equal(isKbRepository(CODE, env), false);
  assert.equal(isKbRepository(KB, { AGENT_OS_ROOT: join(tmpdir(), 'kbclose-absent') }), false);
});

test('KB dispatch route is iq with the declared source agent; code repositories are untouched', async t => {
  const env = checkout(t);
  const reads = [];
  const execFileImpl = async (_bin, args) => { reads.push(args); return commitLines([trailer('sample-writer')]); };
  const route = await resolveKbDispatchRoute({ repo: KB, prNumber: 7, headSha: HEAD, env, execFileImpl });
  assert.deepEqual(route, { kb: true, workerClass: 'iq', kbSourceAgent: 'sample-writer' });
  assert.deepEqual(applyKbDispatchRoute(['dispatch', '--worker-class', 'codex', '--root', '/x'], route),
    ['dispatch', '--worker-class', 'iq', '--root', '/x', '--kb-source-agent', 'sample-writer']);
  assert.deepEqual(await resolveKbDispatchRoute({ repo: CODE, prNumber: 7, headSha: HEAD, env, execFileImpl }),
    { kb: false });
  assert.equal(reads.length, 1, 'a code repository reads nothing');
});

test('an ambiguous or unattributed KB source agent holds and never routes a code class', async t => {
  for (const [name, messages, agents] of [
    ['disagreeing trailers', [trailer('sample-writer'), trailer('other-writer')],
      { 'sample-writer': { permittedRepos: ['sample-kb'] }, 'other-writer': { permittedRepos: ['sample-kb'] } }],
    ['no trailer', ['Update notes'], undefined],
    ['agent not permitted for the repository', [trailer('other-writer')],
      { 'sample-writer': { permittedRepos: ['sample-kb'] }, 'other-writer': { permittedRepos: ['elsewhere'] } }],
  ]) {
    await t.test(name, async t => {
      const env = checkout(t, agents ? { agents } : undefined);
      const route = await resolveKbDispatchRoute({ repo: KB, prNumber: 7, headSha: HEAD, env,
        execFileImpl: async () => commitLines(messages) });
      assert.equal(route.hold, KB_SOURCE_HOLD);
      assert.equal(route.workerClass, undefined);
      assert.equal(applyKbDispatchRoute(['dispatch', '--worker-class', 'codex'], route)[2], 'codex');
      assert.deepEqual({ ...kbRouteHold(route), detail: undefined }, { dispatched: false, skipMergeAgent: true,
        needsOperator: true, reason: KB_SOURCE_HOLD, operatorReason: KB_SOURCE_HOLD, detail: undefined });
    });
  }
});

test('a transient KB commit read defers instead of holding', async t => {
  const env = checkout(t);
  const route = await resolveKbDispatchRoute({ repo: KB, prNumber: 7, headSha: HEAD, env,
    execFileImpl: async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } });
  assert.ok(route.deferred);
  assert.equal(kbRouteHold(route).recoveryWait, true);
});

test('a transient KB size route can retry without consuming the reservation', async t => {
  const env = checkout(t);
  const rootDir = mkdtempSync(join(tmpdir(), 'kb-size-action-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let available = false;
  const dispatched = [];
  const settle = () => ownReviewerSizeFailure({ rootDir, repo: KB, prNumber: 7, headSha: HEAD,
    result: { error: 'size failure' }, failureClass: 'reviewer-chunk-budget-exceeded',
    failureAt: '2026-07-04T10:00:00.000Z', env,
    execFileImpl: async () => {
      if (!available) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return commitLines([trailer('sample-writer')]);
    },
    dispatchImpl: async request => {
      dispatched.push(request);
      return { dispatched: true, launchRequestId: 'lrq-kb-size' };
    },
    alertImpl: async () => {},
  });
  assert.equal((await settle()).dispatch.error, 'kb-source-read-deferred');
  assert.equal(existsSync(join(rootDir, 'data', 'review-size-actions')), false);
  available = true;
  assert.equal((await settle()).dispatch.dispatched, true);
  assert.equal(dispatched[0].workerClass, 'iq');
  assert.equal(dispatched[0].kbRoute.kbSourceAgent, 'sample-writer');
  await settle();
  assert.equal(dispatched.length, 1);
});

function noChecksGithub({ protectedBranch = false, rules = [], runs = 0, statuses = 0, requiredChecks = null } = {}) {
  return async (_bin, args) => {
    const path = args[1];
    const json = value => ({ stdout: JSON.stringify(value) });
    if (path.includes('/check-suites')) return json({ total_count: runs, check_suites: runs
      ? [{ latest_check_runs_count: 1, conclusion: 'success', status: 'completed' }] : [] });
    if (path.includes('/status?')) return json({ total_count: statuses,
      statuses: statuses ? [{ context: 'ci' }] : [] });
    if (path.includes('/rules/')) return json([rules]);
    if (path.endsWith('/protection')) return json({ url: 'fixture://protection', required_status_checks: requiredChecks });
    return json({ protected: protectedBranch, commit: { sha: 'b'.repeat(40) } });
  };
}

test('KB no-checks proof needs no required checks and no head checks', async t => {
  const env = checkout(t);
  const prove = (github, repo = KB) => { resetKbRepositoryMemoForTesting();
    return kbNoRequiredChecks({ repo, base: 'main', head: HEAD, env, execFileImpl: github }); };
  assert.equal(await prove(noChecksGithub()), true);
  assert.equal(await prove(noChecksGithub({ protectedBranch: true, requiredChecks: null })), true);
  assert.equal(await prove(noChecksGithub({ protectedBranch: true, requiredChecks: { contexts: ['ci'] } })), false);
  assert.equal(await prove(noChecksGithub({ rules: [{ type: 'required_status_checks' }] })), false);
  assert.equal(await prove(noChecksGithub({ runs: 1 })), false);
  assert.equal(await prove(noChecksGithub({ statuses: 1 })), false);
  assert.equal(await prove(noChecksGithub(), CODE), false, 'a non-KB repository never reads green on no checks');
  assert.equal(await prove(async () => { throw new Error('offline'); }), false);
});

test('the proof only reads an unknown rollup as green', () => {
  const cfg = { requiredCheckContexts: [] };
  const rollup = (...items) => items;
  const read = (rollupItems, proven) => summarizeChecksConclusion(rollupItems, { env: {}, cfg, noRequiredChecksProven: proven });
  assert.equal(read(rollup(), false), null);
  assert.equal(read(rollup(), true), 'SUCCESS');
  assert.equal(read(rollup({ name: 'unit', status: 'IN_PROGRESS' }), true), 'PENDING');
  assert.equal(read(rollup({ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }), true), 'FAILURE');
  assert.equal(read(undefined, true), null);
  assert.equal(classifyCiGreen({ statusCheckRollup: [], noRequiredChecksProven: true }, {}).green, true);
  assert.equal(classifyCiGreen({ statusCheckRollup: [] }, {}).green, false);
});

test('unconfirmed committers are the distinct authors of the PR commits', async () => {
  const base = 'b'.repeat(40);
  const read = (count, rows) => readUnconfirmedCommitters({ repo: KB, prNumber: 7, headSha: HEAD,
    execGhWithRetryImpl: async ({ args }) => {
      if (args[1].endsWith('/pulls/7')) {
        return { stdout: JSON.stringify({ base: { sha: base }, head: { sha: HEAD }, commits: count }) };
      }
      const path = count > 250 ? `/compare/${base}...${HEAD}` : '/pulls/7/commits';
      assert.ok(args[1].endsWith(`${path}?per_page=100`));
      return { stdout: rows.map(row => JSON.stringify(row)).join('\n') };
    },
  });
  const authors = count => Array.from({ length: count }, (_, index) => ({
    sha: index === count - 1 ? HEAD : index.toString(16).padStart(40, '0'),
    login: index === 1 ? null : 'sample-author', name: 'Fallback Name',
  }));
  assert.deepEqual(await read(3, authors(3)), ['Fallback Name', 'sample-author']);
  assert.deepEqual(await read(251, authors(251)), ['Fallback Name', 'sample-author']);
  await assert.rejects(read(251, authors(250)), /complete commit authors unavailable/);
  await assert.rejects(read(3, authors(4).slice(0, 3)), /complete commit authors unavailable/);
});
