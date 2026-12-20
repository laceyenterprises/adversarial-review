import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hammerPublicationFailureOutcome, hammerPublicationFailureReason, publishHammerTree } from '../src/ama/hammer-api-publish.mjs';
import { hammerGhCall, hammerNetworkCall } from '../src/ama/hammer-api-network.mjs';
import { activeHammerPublication, hammerPublicationPath, withHammerPublication } from '../src/ama/hammer-publication-ownership.mjs';
import { RATE_LIMIT_LOCK_TIMEOUT } from '../src/rate-limit-throttle.mjs';
import { registeredHammerStopOrigin } from '../src/ama/hammer-stop-origin.mjs';
import { fleetCommitIdentityMatches, fetchHammerHeadRange } from '../src/ama/hammer-head-validation.mjs';
const apiCommit = JSON.parse(readFileSync(new URL('./fixtures/hammer-commits/api.json', import.meta.url)));
const gitCommit = JSON.parse(readFileSync(new URL('./fixtures/hammer-commits/git.json', import.meta.url)));
const published = 'c'.repeat(40);
const options = { repo: 'fixture/repo', branch: 'worker', expectedHead: 'before', localTree: 'tree', message: 'HAM\ntrailers',
  changes: [{ path: 'file', mode: '100644', contents: 'YQ==' }] };
test('real API fixture proves fleet identity; real git fixture and foreign author require re-review', async () => {
  assert.equal(fleetCommitIdentityMatches(apiCommit), true);
  for (const commit of [apiCommit, gitCommit, { ...apiCommit, author: { login: 'foreign' } }]) {
    const range = await fetchHammerHeadRange({ repo: 'fixture/repo', reviewedHead: 'reviewed', currentHead: commit.sha, env: {},
      get: async path => path.endsWith('/commits/main') ? { sha: 'base' } : { status: 'ahead', total_commits: 1, commits: [commit] } });
    assert.equal(range?.verified === true, commit === apiCommit);
  }
});
test('publication pins expected head and proves identical tree', async () => {
  const calls = [];
  const result = await publishHammerTree({ ...options, api: async (path, input) => {
    calls.push({ path, input });
    return input ? { data: { createCommitOnBranch: { commit: { oid: published } } } } : { commit: { tree: { sha: 'tree' } } };
  } });
  assert.equal(result.route, 'published');
  assert.equal(calls[0].input.variables.input.expectedHeadOid, 'before');
  assert.deepEqual(calls[0].input.variables.input.fileChanges.additions, options.changes.map(({ path, contents }) => ({ path, contents })));
});
test('tree mismatch and API errors refuse without granting Git fallback', async () => {
  const mismatch = await publishHammerTree({ ...options, api: async (_path, input) => input
    ? { data: { createCommitOnBranch: { commit: { oid: published } } } } : { commit: { tree: { sha: 'different' } } } });
  assert.equal(mismatch.route, 'refused');
  assert.equal(mismatch.observedHead, published);
  assert.match(mismatch.reason, /tree mismatch/);
  const error = await publishHammerTree({ ...options, api: async () => { throw new Error('offline'); } });
  assert.equal(error.route, 'refused');
  assert.equal(error.mutationUncertain, true);
});
test('file modes, symlinks and submodules fall back without calling API', async () => {
  for (const mode of ['100755', '120000', '160000']) {
    const result = await publishHammerTree({ ...options, changes: [{ path: 'file', mode }], api: () => assert.fail('API called') });
    assert.equal(result.route, 'git-fallback');
  }
});
test('a verification lock timeout retains the known published head and closer refusal', async () => {
  for (const rateLimitBridgeAction of ['admit', 'wait', 'record']) {
    const calls = [];
    const result = await publishHammerTree({ ...options, api: async path => {
      calls.push(path);
      if (path === 'graphql') return { data: { createCommitOnBranch: { commit: { oid: published } } } };
      throw Object.assign(new Error('budget lock unavailable'), { code: RATE_LIMIT_LOCK_TIMEOUT, rateLimitBridgeAction });
    } });
    assert.deepEqual(calls, ['graphql', `repos/fixture/repo/commits/${published}`]);
    assert.equal(result.route, 'refused');
    assert.equal(result.phaseOutcome, 'source-publication-refused');
    assert.equal(result.observedHead, published);
    assert.equal(result.mutationUncertain, true);
  }
});
test('API mutation refusal classifies a moved source without adopting a foreign head', async () => {
  for (const [live, expected] of [
    [{ commit: { sha: 'd'.repeat(40) } }, 'head-changed'],
    [{ commit: { sha: 'a'.repeat(40) } }, 'source-publication-refused'],
    [{ commit: { sha: 'invalid' } }, 'source-publication-refused'],
    [null, 'source-publication-refused'],
  ]) {
    const calls = [];
    const result = await publishHammerTree({ ...options, branch: 'worker/topic', expectedHead: 'a'.repeat(40),
      api: async path => {
        calls.push(path);
        if (path === 'graphql') throw new Error('expectedHeadOid rejected');
        assert.equal(path, 'repos/fixture/repo/branches/worker%2Ftopic');
        if (!live) throw new Error('read unavailable');
        return live;
      } });
    assert.deepEqual(calls, ['graphql', 'repos/fixture/repo/branches/worker%2Ftopic']);
    assert.equal(result.route, 'refused');
    assert.equal(result.phaseOutcome, expected);
    assert.equal(result.observedHead, undefined);
    assert.equal(result.mutationUncertain, true, 'head movement alone cannot settle an ambiguous mutation');
  }
});

test('publication preserves an explicit closer refusal on a typed lock timeout', () => {
  const error = Object.assign(new Error('recording lock unavailable'), {
    code: RATE_LIMIT_LOCK_TIMEOUT,
    rateLimitBridgeAction: 'record',
    phaseOutcome: 'source-publication-refused',
  });
  const outcome = hammerPublicationFailureOutcome(error);
  assert.equal(outcome, 'source-publication-refused');
  assert.equal(registeredHammerStopOrigin(outcome), 'closer');
});

test('publication preserves the GitHub budget lock timeout as an infrastructure refusal', async () => {
  const diagnostic = 'Timed out waiting for rate-limit lock: /fixture/github-budget.lock';
  const admissionError = Object.assign(new Error('budget lock unavailable'), {
    code: RATE_LIMIT_LOCK_TIMEOUT, rateLimitBridgeAction: 'admit',
  });
  const timeout = 'source-publication-rate-limit-lock-timeout';
  const expectedHead = 'a'.repeat(40);
  for (const [error, liveHead, phaseOutcome] of [
    [admissionError, expectedHead, timeout],
    [admissionError, published, 'head-changed'],
    [Object.assign(new Error('recording lock unavailable'), {
      code: RATE_LIMIT_LOCK_TIMEOUT, rateLimitBridgeAction: 'record',
    }), published, 'head-changed'],
    [new Error(diagnostic), expectedHead, 'source-publication-refused'],
    [new Error('source ancestry unproven'), expectedHead, 'source-publication-refused'],
    [new Error(`remote body mentions ${diagnostic}`), expectedHead, 'source-publication-refused'],
    [Object.assign(new Error('Command failed: gh api'), { stderr: `Error: ${diagnostic}` }), expectedHead, 'source-publication-refused'],
  ]) {
    const result = await publishHammerTree({ ...options, expectedHead, api: async (_path, input) => {
      if (input) throw error;
      return { commit: { sha: liveHead } };
    } });
    assert.equal(result.route, 'refused');
    assert.equal(result.phaseOutcome, phaseOutcome);
    assert.equal(result.mutationUncertain, true);
  }
  assert.equal(registeredHammerStopOrigin(timeout), 'infrastructure');
  assert.equal(registeredHammerStopOrigin('source-publication-refused'), 'closer');
});
test('a landed API mutation with a recording timeout and failed readback retains uncertain custody', async t => {
  // Include "timeout" in the diagnostic path to exercise the network retry guard.
  const dir = mkdtempSync(join(tmpdir(), 'hammer-record-timeout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const budgetPath = join(dir, 'budget.json');
  mkdirSync(`${budgetPath}.lock`);
  const preload = join(dir, 'clock.cjs');
  writeFileSync(preload, 'let now = Date.now(); Date.now = () => (now += 3_600_000);\n');
  const controllerPath = join(dir, 'controller.json');
  writeFileSync(controllerPath, JSON.stringify({ state: 'running', controllerPid: process.pid,
    token: 'fixture', startedAt: new Date().toISOString() }));
  const env = { PATH: '/bin:/usr/bin', HOME: dir, HAM_ROOT_DIR: dir,
    HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer-token', GHO_RATE_LIMIT_SHARED_STATE_PATH: budgetPath,
    NODE_OPTIONS: `--require ${JSON.stringify(preload)}`, HAM_CONTROLLER_RECORD: controllerPath,
    HAM_CONTROLLER_PID: String(process.pid), HAM_CONTROLLER_TOKEN: 'fixture' };
  const identity = { rootDir: dir, repo: options.repo, prNumber: 42 };
  const expectedHead = 'a'.repeat(40);
  let remoteHead = expectedHead;
  let mutationCalls = 0, readCalls = 0;
  const result = await withHammerPublication({ ...identity, env }, beginMutation => publishHammerTree({
    ...options, expectedHead,
    api: async (_path, input) => {
      if (!input) {
        readCalls++;
        throw new Error('branch read unavailable');
      }
      beginMutation();
      try {
        await hammerGhCall(['api', 'graphql'], JSON.stringify(input), { env,
          execFileImpl: () => {
            mutationCalls++;
            remoteHead = published;
            return { status: 0, stdout: JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: published } } } }),
              stderr: '* Request at fixture\n< HTTP/2.0 200 OK\n< X-Ratelimit-Remaining: 4900\n< X-Ratelimit-Reset: 4102444800\n* Request took 1ms\n' };
          } });
      } catch (error) {
        assert.equal(error.code, RATE_LIMIT_LOCK_TIMEOUT);
        assert.equal(error.rateLimitBridgeAction, 'record');
        throw error;
      }
      assert.fail('the real recording bridge should time out');
    },
  }));
  assert.equal(mutationCalls, 1);
  assert.equal(readCalls, 1);
  assert.equal(remoteHead, published);
  assert.equal(result.route, 'refused');
  assert.equal(result.phaseOutcome, 'source-publication-refused');
  assert.match(result.reason, /^RATE_LIMIT_LOCK_TIMEOUT:/);
  const record = JSON.parse(readFileSync(hammerPublicationPath(dir, identity), 'utf8'));
  assert.equal(record.uncertain, true);
  assert.equal(record.publishing, false);
  assert.deepEqual(record.heads, []);
  assert.equal(activeHammerPublication({ ...identity, headSha: published }).reason, 'closer-publication-unconfirmed');
});

test('the fixed GitHub transport retains the entitled token and API metering', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-gh-network-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: '/bin:/usr/bin', HOME: dir, HAM_ROOT_DIR: dir,
    HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer-token',
    GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json') };
  const calls = [];
  const result = await hammerGhCall(['api', 'repos/fixture/repo/pulls/42'], undefined, { env,
    execFileImpl: (command, args, options) => {
      calls.push([command, ...args]);
      assert.equal(options.env.GH_TOKEN, 'synthetic-hammer-token');
      assert.equal(options.env.GH_DEBUG, 'api');
      return Buffer.from('{}');
    } });
  assert.equal(String(result), '{}');
  assert.deepEqual(calls, [['gh', 'api', 'repos/fixture/repo/pulls/42']]);
});

test('the GitHub transport retries typed lock timeouts before command execution', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-gh-lock-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: '/bin:/usr/bin', HOME: dir, HAM_ROOT_DIR: dir,
    HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer-token',
    GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json') };
  for (const rateLimitBridgeAction of ['admit', 'wait']) {
    const pauses = [];
    let attempts = 0;
    const result = await hammerGhCall(['api', 'repos/fixture/repo/pulls/42'], undefined, { env,
      sleep: async ms => { pauses.push(ms); },
      execFileImpl: () => {
        if (++attempts === 1) {
          throw Object.assign(new Error('budget lock unavailable'), { code: RATE_LIMIT_LOCK_TIMEOUT, rateLimitBridgeAction });
        }
        return Buffer.from('{}');
      } });
    assert.equal(String(result), '{}');
    assert.equal(attempts, 2);
    assert.deepEqual(pauses, [500]);
  }
});

test('a timed-out post-publication git fetch under a managed token is retried as transient', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-api-network-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: '/bin:/usr/bin', HOME: dir, HAM_ROOT_DIR: dir, HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer-token',
    GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json') };
  const calls = [], pauses = [];
  const result = await hammerNetworkCall('git', ['fetch', 'origin', 'published'], undefined, { env,
    sleep: async ms => { pauses.push(ms); },
    execFileImpl: (command, args, options) => {
      calls.push([command, ...args]);
      // The first attempt is a genuine child timeout: Node makes it its own `.error`.
      if (calls.length === 1) return execFileSync('/bin/sh', ['-c', 'exec sleep 3'], { ...options, timeout: 100 });
      return Buffer.from('fetched');
    } });
  assert.equal(String(result), 'fetched');
  assert.deepEqual(calls, [['git', 'fetch', 'origin', 'published'], ['git', 'fetch', 'origin', 'published']]);
  assert.deepEqual(pauses, [500]);
});


test('publication diagnostics bound multiline child output without traversing error graphs', async () => {
  const error = Object.assign(new Error('spawnSync git ETIMEDOUT\n' + 'repeated finding\n'.repeat(10_000)), {
    code: 'ETIMEDOUT', stderr: Buffer.from('scratch fetch timed out\n' + 'repeated finding\n'.repeat(10_000)),
  });
  error.error = error;
  error.output = [null, null, error];
  assert.equal(hammerPublicationFailureReason(error), 'ETIMEDOUT: spawnSync git ETIMEDOUT: scratch fetch timed out');
  const result = await publishHammerTree({ ...options, api: async () => { throw error; } });
  assert.equal(result.reason, hammerPublicationFailureReason(error));
  const long = hammerPublicationFailureReason(new Error('x'.repeat(10_000)));
  assert.ok(long.length <= 512);
  assert.match(long, /\[truncated\]$/);
});

test('raw string rejections retain bounded first-line publication diagnostics', async () => {
  for (const [rejection, expected] of [
    ['transport offline\nrepeated finding', 'transport offline'],
    ['transport offline\r\nrepeated finding', 'transport offline'],
    ['', 'publication failed'],
    ['x'.repeat(10_000), 'x'.repeat(496) + ' ... [truncated]'],
  ]) {
    const result = await publishHammerTree({ ...options, api: () => Promise.reject(rejection) });
    assert.equal(result.reason, expected);
    assert.equal(result.route, 'refused');
    assert.equal(result.mutationUncertain, true);
    assert.ok(result.reason.length <= 512);
  }
});
