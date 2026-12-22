import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createGitHubPRSubjectAdapter } from '../src/adapters/subject/github-pr/index.mjs';
import { closeEmptyPullRequest } from '../src/empty-pr-close.mjs';
import { OPERATOR_HOLD_LABELS } from '../src/operator-hold-labels.mjs';

const headSha = 'a'.repeat(40), baseSha = 'b'.repeat(40);
const open = { state: 'open', draft: false, labels: [], changed_files: 0,
  head: { sha: headSha }, base: { sha: baseSha } };

test('an already closed external pull request is terminal without a mutation', async t => {
  const repo = 'external-fixture/repo';
  const read = fs.readFileSync;
  const mock = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path instanceof URL && path.href === new URL('../config.json', import.meta.url).href) {
      return JSON.stringify({ externalContributions: { [repo]: true } });
    }
    return read(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    const result = await closeEmptyPullRequest({ repo, prNumber: 1, headSha,
      execFileImpl: async (_command, args) => {
        assert.deepEqual(args, ['api', `repos/${repo}/pulls/1`]);
        return { stdout: JSON.stringify({ state: 'closed', user: { login: 'contributor', type: 'User' } }) };
      },
    });
    assert.deepEqual(result, { closed: false, terminal: true });
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('fresh admission state bypasses discovery and falls back when the adapter omits the file count', async () => {
  const discovered = { ...open, number: 1, changed_files: 4 };
  const moved = { ...discovered, head: { sha: 'c'.repeat(40) }, changed_files: 0 };
  const adapterCalls = [];
  let detailReads = 0;
  const adapter = createGitHubPRSubjectAdapter({
    repos: ['fixture/repo'],
    prTrustGate: { evaluatePr: async () => ({ trusted: true }) },
    octokit: { rest: { pulls: { get: async () => {
      detailReads++;
      return { data: moved };
    } } } },
    env: { GHA_ADAPTER_BIN: '/fixture/github-adapter' },
    execFileImpl: async (_file, [kind]) => {
      adapterCalls.push(kind);
      const payload = kind === 'open-pull-requests' ? { pullRequests: [discovered] }
        : { pullRequest: { ...discovered, changed_files: undefined } };
      return { stdout: JSON.stringify(payload) };
    },
  });
  const [ref] = await adapter.discoverSubjects();
  assert.equal((await adapter.fetchState(ref)).changedFiles, 4);
  const current = await adapter.fetchState(ref, { fresh: true });
  assert.equal(current.headSha, moved.head.sha);
  assert.equal(current.changedFiles, 0);
  assert.equal((await adapter.fetchState({ subjectExternalId: ref.subjectExternalId }, { fresh: true })).changedFiles, 0);
  assert.equal(detailReads, 2);
  assert.deepEqual(adapterCalls, ['open-pull-requests', 'pr-state', 'pr-state']);
});

for (const [name, unsafe] of [
  ['draft', { draft: true }],
  ['unknown draft', { draft: undefined }],
  ['unknown labels', { labels: undefined }],
  ...OPERATOR_HOLD_LABELS.flatMap(label => [
    [label, { labels: [{ name: label }] }],
    [`${label} string`, { labels: [label] }],
  ]),
]) for (const phase of ['initial', 'fresh']) {
  test(`empty PR ${name} on ${phase} read is never closed`, async () => {
    let reads = 0;
    const result = await closeEmptyPullRequest({ repo: 'fixture/repo', prNumber: 1, headSha,
      execFileImpl: async (_command, args) => {
        assert.equal(args[0], 'api', 'unsafe PR must not receive a close or comment');
        if (args[1].includes('/compare/')) return { stdout: JSON.stringify({ files: [] }) };
        reads++;
        const apply = phase === 'initial' || reads === 2;
        return { stdout: JSON.stringify(apply ? { ...open, ...unsafe } : open) };
      } });
    assert.equal(result.closed, false);
    if (unsafe.draft === true) assert.equal(result.draft, true);
    assert.equal(reads, phase === 'initial' ? 1 : 2);
  });
}

test('fresh empty PR metadata must still show zero changed files', async () => {
  let reads = 0;
  const result = await closeEmptyPullRequest({ repo: 'fixture/repo', prNumber: 1, headSha,
    execFileImpl: async (_command, args) => {
      assert.equal(args[0], 'api');
      if (args[1].includes('/compare/')) return { stdout: '{"files":[]}' };
      return { stdout: JSON.stringify({ ...open, changed_files: ++reads === 1 ? 0 : 1 }) };
    } });
  assert.equal(result.closed, false);
});

test('an empty compare cannot close a PR whose head or base moves', async () => {
  for (const ref of ['head', 'base']) {
    let reads = 0;
    const result = await closeEmptyPullRequest({ repo: 'fixture/repo', prNumber: 1, headSha,
      execFileImpl: async (_command, args) => {
        assert.equal(args[0], 'api');
        if (args[1].includes('/compare/')) {
          assert.equal(args[1], `repos/fixture/repo/compare/${baseSha}...${headSha}`);
          return { stdout: '{"files":[]}' };
        }
        return { stdout: JSON.stringify(++reads === 1 ? open : { ...open, [ref]: { sha: 'c'.repeat(40) } }) };
      } });
    assert.equal(result.closed, false);
    assert.equal(result.reason, ref === 'head' ? 'head-changed' : 'unverified');
    assert.equal(reads, 2);
  }
});

test('failed close never posts a comment; retry closes then comments exactly once with telemetry', async () => {
  let closed = false, closes = 0, comments = 0, telemetry = 0;
  const args = { repo: 'fixture/repo', prNumber: 2, headSha, logger: { warn() {} },
    withApiTelemetry: async (_category, _context, call) => { telemetry++; return call(); },
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'api') return { stdout: JSON.stringify(argv[1].includes('/compare/') ? { files: [] } : { ...open, state: closed ? 'closed' : 'open' }) };
      if (argv[1] === 'close') { if (++closes === 1) throw new Error('close failed'); closed = true; }
      else { assert.equal(closed, true); comments++; }
      return { stdout: '' };
    } };
  assert.equal((await closeEmptyPullRequest(args)).closed, false);
  assert.equal(comments, 0);
  assert.equal((await closeEmptyPullRequest(args)).closed, true);
  await closeEmptyPullRequest(args);
  assert.equal(comments, 1); assert.equal(closes, 2); assert.equal(telemetry, 10);
});
