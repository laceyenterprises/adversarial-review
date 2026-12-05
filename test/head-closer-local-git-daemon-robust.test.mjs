import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execGhWithRetry } from '../src/gh-cli.mjs';

import {
  resolveLocalRepoCheckout,
  buildNonReviewableHeadDeltaEvidence,
  fetchVerifiedCommitFromLocalGit,
  getHeadCloserCommitSuppression,
  fetchHeadCloserVerifiedCommit,
  isTerminalCloserCommitIdentity,
} from '../src/head-closer-commit-suppression.mjs';

// The local closer-commit reader resolves a repo SLUG (`owner/name`) to the
// daemon's checkout at `${HQ_ROOT}/repos/<name>` — running `git -C owner/name`
// directly is the bug this file guards against. Give it real temp checkouts so
// the slug-based calls below resolve to an existing directory (git is mocked, so
// the dir only needs to exist).
const originalHqRoot = process.env.HQ_ROOT;
const tempRoots = [];
const TEST_HQ_ROOT = mkdtempSync(join(tmpdir(), 'closer-hqroot-'));
tempRoots.push(TEST_HQ_ROOT);
for (const name of ['agent-os', 'finch', 'adversarial-review']) {
  mkdirSync(join(TEST_HQ_ROOT, 'repos', name), { recursive: true });
}
process.env.HQ_ROOT = TEST_HQ_ROOT;

after(() => {
  if (originalHqRoot === undefined) {
    delete process.env.HQ_ROOT;
  } else {
    process.env.HQ_ROOT = originalHqRoot;
  }
  for (const root of tempRoots) {
    rmSync(root, { recursive: true, force: true });
  }
});

const HAMMER_MESSAGE = [
  'HAM remediate final adversarial findings',
  '',
  'Worker-Class: hammer',
  'Worker-Ticket: HAM',
  'Reviewed-Head: fd1ece516ecded50e2233e18cab0c07acf682ad5',
  'Closed-By: hammer (adversarial-pipe-mode)',
  'Remediated-Findings: 2 addressed (1 blocking, 1 non-blocking)',
].join('\n');

const HEAD_SHA = 'e95ce0c267ede587f453925aad6ca508f6856339';
const PARENT_SHA = '7097a3c3a0000000000000000000000000000000';
const SECOND_PARENT_SHA = '8097a3c3a0000000000000000000000000000000';
const NON_RECURSIVE_FETCH_PREFIX = '-c fetch.recurseSubmodules=false fetch --quiet --no-tags origin';

// A fake `git` execFileImpl that answers the exact commands the local reader issues.
function makeFakeGit({
  message = HAMMER_MESSAGE,
  parent = PARENT_SHA,
  files = ['modules/worker-pool/lib/hq-drs.sh'],
  failObjectRead = false,
  missingUntilFetch = false,
  failShaFetch = false,
  failPullRefFetch = false,
  transientShaFetchFailures = 0,
  transientPullRefFetchFailures = 0,
} = {}) {
  const calls = [];
  let fetched = false;
  let shaFetchAttempts = 0;
  let pullRefFetchAttempts = 0;
  const impl = async (file, args) => {
    if (args[0] === 'repo' && args[1] === 'list') { const root = args.includes('--root') ? args[args.indexOf('--root') + 1] : TEST_HQ_ROOT; return {stdout: JSON.stringify({repos: readdirSync(join(root, 'repos')).map(name => ({name, checkoutPath: join(root, 'repos', name)})), errors: []})}; }
    calls.push(args.join(' '));
    assert.equal(file, 'git');
    const joined = args.join(' ');
    if (joined.includes('fetch --quiet --no-tags origin')) {
      if (joined.includes(`origin ${HEAD_SHA}`)) {
        shaFetchAttempts += 1;
        if (shaFetchAttempts <= transientShaFetchFailures) {
          throw Object.assign(new Error('TLS handshake timeout'), { code: 'ETIMEDOUT' });
        }
      }
      if (joined.includes('+refs/pull/')) {
        pullRefFetchAttempts += 1;
        if (pullRefFetchAttempts <= transientPullRefFetchFailures) {
          throw Object.assign(new Error('remote end hung up unexpectedly'), { code: 'ECONNRESET' });
        }
      }
      if (joined.includes(`origin ${HEAD_SHA}`) && failShaFetch) {
        throw new Error(`fatal: couldn't find remote ref ${HEAD_SHA}`);
      }
      if (joined.includes('+refs/pull/') && failPullRefFetch) {
        throw new Error('fatal: couldn\'t find remote ref refs/pull/5348/head');
      }
      fetched = true;
      return { stdout: '' };
    }
    if ((failObjectRead || (missingUntilFetch && !fetched)) && (joined.includes('show') || joined.includes('diff-tree'))) {
      const err = new Error(`fatal: bad object ${HEAD_SHA}`);
      err.stderr = `fatal: bad object ${HEAD_SHA}`;
      throw err;
    }
    if (joined.includes('--format=%H %P')) return { stdout: `${HEAD_SHA} ${parent}\n` };
    if (joined.includes('--format=%B')) return { stdout: `${message}\n` };
    if (joined.includes('diff-tree')) return { stdout: `${files.join('\n')}\n` };
    throw new Error(`unexpected git args: ${joined}`);
  };
  impl.calls = calls;
  return impl;
}

const throwingGh = async () => {
  throw new Error('gh api repos/.../commits/<sha> failed (daemon context, no interactive auth)');
};

test('fetchVerifiedCommitFromLocalGit: parses sha/parent/message/files from local git', async () => {
  const git = makeFakeGit();
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.equal(commit.parents[0].sha, PARENT_SHA);
  assert.match(commit.message, /Closed-By: hammer \(adversarial-pipe-mode\)/);
  assert.equal(commit.files[0].filename, 'modules/worker-pool/lib/hq-drs.sh');
  // The Closed-By trailer must resolve to the terminal closer identity.
  assert.equal(isTerminalCloserCommitIdentity(commit).suppressed, true);
});

test('fetchVerifiedCommitFromLocalGit: preserves every merge parent from local git', async () => {
  const git = makeFakeGit({ parent: `${PARENT_SHA} ${SECOND_PARENT_SHA}` });
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
  });
  assert.deepEqual(commit.parents, [
    { sha: PARENT_SHA },
    { sha: SECOND_PARENT_SHA },
  ]);
});

test('fetchVerifiedCommitFromLocalGit: extracts identity hashes from warning-prefixed output', async () => {
  const git = makeFakeGit();
  const originalImpl = git;
  const warningGit = async (file, args) => {
    const joined = args.join(' ');
    if (joined.includes('--format=%H %P')) {
      originalImpl.calls.push(args.join(' '));
      return {
        stdout: [
          'warning: ignoring suspicious replacement ref',
          `${HEAD_SHA} ${PARENT_SHA} ${SECOND_PARENT_SHA}`,
          '',
        ].join('\n'),
      };
    }
    return originalImpl(file, args);
  };
  warningGit.calls = originalImpl.calls;
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: warningGit,
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.deepEqual(commit.parents, [
    { sha: PARENT_SHA },
    { sha: SECOND_PARENT_SHA },
  ]);
});

test('fetchVerifiedCommitFromLocalGit: removes leading git diagnostics from commit message output', async () => {
  const git = makeFakeGit({
    message: [
      'warning: ignoring suspicious replacement ref',
      'hint: run git maintenance',
      HAMMER_MESSAGE,
    ].join('\n'),
  });
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
  });
  assert.equal(commit.message, HAMMER_MESSAGE);
  assert.equal(commit.commit.message, HAMMER_MESSAGE);
  assert.equal(isTerminalCloserCommitIdentity(commit).suppressed, true);
});

test('fetchVerifiedCommitFromLocalGit: retries transient local git subprocess failures', async () => {
  const git = makeFakeGit();
  const attemptsByCommand = new Map();
  const flakyGit = async (file, args) => {
    const joined = args.join(' ');
    const attempts = (attemptsByCommand.get(joined) || 0) + 1;
    attemptsByCommand.set(joined, attempts);
    if ((joined.includes('--format=%H %P') || joined.includes('diff-tree')) && attempts === 1) {
      throw Object.assign(new Error('Input/output error'), { code: 'EIO' });
    }
    return git(file, args);
  };
  const sleeps = [];
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: flakyGit,
    retryBackoffMs: [1, 2],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.equal(commit.files[0].filename, 'modules/worker-pool/lib/hq-drs.sh');
  assert.deepEqual(sleeps, [1, 1]);
});

test('fetchVerifiedCommitFromLocalGit fetches a missing commit by sha, then reads identity', async () => {
  const git = makeFakeGit({ missingUntilFetch: true });
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.equal(isTerminalCloserCommitIdentity(commit).suppressed, true);
  assert.ok(
    git.calls.some((call) => call.includes(`fetch --quiet --no-tags origin ${HEAD_SHA}`)),
    'missing local object should be fetched directly by sha',
  );
  assert.ok(
    git.calls.some((call) => call.includes(`${NON_RECURSIVE_FETCH_PREFIX} ${HEAD_SHA}`)),
    'local sha fetch must not recurse into optional submodules from the daemon cache',
  );
});

test('fetchVerifiedCommitFromLocalGit retries timeout failures before treating missing-object text as fetchable', async () => {
  const git = makeFakeGit();
  let fetched = false;
  const mixedGit = async (file, args) => {
    const joined = args.join(' ');
    if (!fetched && joined.includes('show') && joined.includes('--format=%H %P')) {
      const err = Object.assign(
        new Error(`Command failed: git show ${HEAD_SHA}^{commit}\nfatal: ambiguous argument '${HEAD_SHA}^{commit}': unknown revision or path not in the working tree.\ntimeout while reading local mirror`),
        {
          code: 128,
          signal: 'SIGTERM',
          stderr: `fatal: ambiguous argument '${HEAD_SHA}^{commit}': unknown revision or path not in the working tree.`,
        },
      );
      throw err;
    }
    if (joined.includes(`fetch --quiet --no-tags origin ${HEAD_SHA}`)) {
      fetched = true;
    }
    return git(file, args);
  };
  mixedGit.calls = git.calls;
  const sleeps = [];
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: mixedGit,
    retryBackoffMs: [3, 7],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.deepEqual(sleeps, [3, 7], 'timeout missing-object reads should exhaust bounded retry before fetch');
  assert.ok(
    git.calls.some((call) => call.includes(`fetch --quiet --no-tags origin ${HEAD_SHA}`)),
    'exhausted mixed missing/transient read should still fetch the missing object directly',
  );
});

test('fetchVerifiedCommitFromLocalGit retries strong transient reads even with missing-object text', async () => {
  const git = makeFakeGit();
  let failedOnce = false;
  const transientBadObjectGit = async (file, args) => {
    const joined = args.join(' ');
    if (!failedOnce && joined.includes('show') && joined.includes('--format=%H %P')) {
      failedOnce = true;
      const err = Object.assign(
        new Error(`fatal: bad object ${HEAD_SHA}\nInput/output error`),
        {
          code: 'EIO',
          stderr: `fatal: bad object ${HEAD_SHA}\nInput/output error`,
        },
      );
      throw err;
    }
    return git(file, args);
  };
  transientBadObjectGit.calls = git.calls;
  const sleeps = [];
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: transientBadObjectGit,
    retryBackoffMs: [3, 7],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.deepEqual(sleeps, [3], 'strong transient local git errors should still use the retry ladder');
  assert.equal(
    git.calls.some((call) => call.includes(`fetch --quiet --no-tags origin ${HEAD_SHA}`)),
    false,
    'strong transient read recovery should not fetch when retry succeeds',
  );
});

test('fetchVerifiedCommitFromLocalGit retries transient sha fetch failures before reading identity', async () => {
  const git = makeFakeGit({ missingUntilFetch: true, transientShaFetchFailures: 1 });
  const sleeps = [];
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    retryBackoffMs: [3, 7],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.deepEqual(sleeps, [3]);
  assert.equal(
    git.calls.filter((call) => call.includes(`fetch --quiet --no-tags origin ${HEAD_SHA}`)).length,
    2,
  );
  assert.equal(
    git.calls.some((call) => call.includes('+refs/pull/5348/head')),
    false,
    'transient sha fetch recovery should not fall through to pull-ref fetch',
  );
});

test('closer-commit reads bypass git for a missing repository until the fetch cache expires', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-01-01T00:00:00Z') });
  const repoPath = 'example-org/missing';
  const otherRepo = 'example-org/available';
  const calls = [];
  let unavailable = true;
  const execFileImpl = async (file, args) => {
    if (args[0] === 'repo' && args[1] === 'list') {
      return { stdout: JSON.stringify({ repos: ['missing', 'available'].map(name => ({
        name, checkoutPath: join(TEST_HQ_ROOT, name),
      })) }) };
    }
    assert.equal(file, 'git');
    calls.push(args);
    if (args[1] === join(TEST_HQ_ROOT, 'missing') && unavailable) {
      if (args.includes('show')) throw new Error(`fatal: bad object ${HEAD_SHA}`);
      assert.ok(args.includes('fetch'));
      throw Object.assign(new Error('git fetch failed'), {
        stderr: "fatal: repository 'https://github.com/example-org/missing.git/' not found",
      });
    }
    if (args.includes('--format=%H %P%x00%ae%x00%ce')) return { stdout: `${HEAD_SHA} ${PARENT_SHA}` };
    if (args.includes('--format=%B')) return { stdout: 'Closer fix\n\nClosed-By: hammer\n' };
    assert.ok(args.includes('diff-tree'));
    return { stdout: 'fixture.txt\n' };
  };
  const apiReads = [];
  const read = (repo, prNumber) => fetchHeadCloserVerifiedCommit({ repoPath: repo, prNumber,
    headSha: HEAD_SHA, execFileImpl, logger: {}, getuidImpl: () => 1, statImpl: async () => ({ uid: 1 }),
    execGhWithRetryImpl: async ({ args }) => {
      apiReads.push(args[1]);
      return { stdout: JSON.stringify({ sha: HEAD_SHA, commit: { message: 'API evidence' } }) };
    },
  });
  assert.equal((await read(repoPath, 1)).message, 'API evidence');
  assert.equal(calls.filter(args => args.includes('fetch')).length, 1);
  const firstReadCalls = calls.length;
  assert.equal((await read(repoPath, 2)).message, 'API evidence');
  assert.equal(calls.length, firstReadCalls);
  assert.match((await read(otherRepo, 3)).message, /Closed-By: hammer/);
  assert.ok(calls.length > firstReadCalls);
  assert.deepEqual(apiReads, Array(2).fill(`repos/${repoPath}/commits/${HEAD_SHA}`));
  unavailable = false;
  t.mock.timers.tick(5 * 60_000);
  assert.match((await read(repoPath, 4)).message, /Closed-By: hammer/);
  assert.equal(apiReads.length, 2);
});

test('a pull-ref authentication failure is cached after an ordinary SHA fetch refusal', async () => {
  const repoPath = 'example-org/ssh-fixture';
  const calls = [];
  const execFileImpl = async (file, args) => {
    if (args[0] === 'repo' && args[1] === 'list') {
      return { stdout: JSON.stringify({ repos: [{ name: 'ssh-fixture', checkoutPath: TEST_HQ_ROOT }] }) };
    }
    assert.equal(file, 'git');
    calls.push(args);
    if (args.includes('show')) throw new Error(`fatal: bad object ${HEAD_SHA}`);
    if (args.at(-1) === HEAD_SHA) throw new Error(`fatal: couldn't find remote ref ${HEAD_SHA}`);
    assert.match(args.at(-1), /^\+refs\/pull\/1\/head:/);
    throw new Error('git@example.invalid: Permission denied (publickey).');
  };
  const read = prNumber => fetchVerifiedCommitFromLocalGit({ repoPath, prNumber, headSha: HEAD_SHA,
    execFileImpl, logger: {}, getuidImpl: () => 1, statImpl: async () => ({ uid: 1 }) });
  assert.equal(await read(1), null);
  assert.equal(calls.filter(args => args.includes('fetch')).length, 2);
  const firstReadCalls = calls.length;
  assert.equal(await read(2), null);
  assert.equal(calls.length, firstReadCalls);
});

test('fetchVerifiedCommitFromLocalGit falls back to pull-ref fetch after exhausted transient sha fetch', async () => {
  const git = makeFakeGit({ missingUntilFetch: true, transientShaFetchFailures: 3 });
  const sleeps = [];
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    retryBackoffMs: [3, 7],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.deepEqual(sleeps, [3, 7]);
  assert.equal(
    git.calls.filter((call) => call.includes(`fetch --quiet --no-tags origin ${HEAD_SHA}`)).length,
    3,
  );
  assert.equal(
    git.calls.some((call) => call.includes('+refs/pull/5348/head')),
    true,
    'exhausted transient sha fetch should still try the PR head ref before remote gh fallback',
  );
});

test('fetchVerifiedCommitFromLocalGit falls back to pull-ref fetch when bare sha fetch is rejected', async () => {
  const git = makeFakeGit({ missingUntilFetch: true, failShaFetch: true });
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.ok(
    git.calls.some((call) => call.includes('fetch --quiet --no-tags origin +refs/pull/5348/head:refs/remotes/origin/pr/5348')),
    'bare sha rejection should fall back to the PR head ref',
  );
  assert.ok(
    git.calls.some((call) => call.includes(`${NON_RECURSIVE_FETCH_PREFIX} +refs/pull/5348/head:refs/remotes/origin/pr/5348`)),
    'local pull-ref fetch must not recurse into optional submodules from the daemon cache',
  );
});

test('fetchVerifiedCommitFromLocalGit retries transient pull-ref fetch after permanent bare-sha rejection', async () => {
  const git = makeFakeGit({
    missingUntilFetch: true,
    failShaFetch: true,
    transientPullRefFetchFailures: 1,
  });
  const sleeps = [];
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    retryBackoffMs: [5, 9],
    sleepImpl: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit.sha, HEAD_SHA);
  assert.deepEqual(sleeps, [5]);
  assert.equal(
    git.calls.filter((call) => call.includes('fetch --quiet --no-tags origin +refs/pull/5348/head:refs/remotes/origin/pr/5348')).length,
    2,
  );
});

test('fetchVerifiedCommitFromLocalGit does not fetch missing commits from daemon-owned checkouts', async () => {
  const git = makeFakeGit({ missingUntilFetch: true });
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    getuidImpl: () => Number.MAX_SAFE_INTEGER,
    logger: { warn() {}, debug() {} },
  });
  assert.equal(commit, null);
  assert.equal(
    git.calls.some((call) => call.includes('fetch --quiet --no-tags origin')),
    false,
    'cross-user local checkout reads must not mutate daemon-owned git state',
  );
});

test('fetchHeadCloserVerifiedCommit forwards local checkout ownership injections', async () => {
  const sentinels = {
    getuidImpl: () => Number.MAX_SAFE_INTEGER,
    statImpl: async () => ({ uid: Number.MAX_SAFE_INTEGER }),
  };
  let forwarded;
  await fetchHeadCloserVerifiedCommit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    fetchVerifiedCommitFromLocalGitImpl: async (options) => {
      forwarded = options;
      return null;
    },
    execGhWithRetryImpl: async () => ({
      stdout: JSON.stringify({
        sha: HEAD_SHA,
        commit: { message: 'remote verified closer by login' },
        committer: { login: 'merge-agent-lacey' },
        parents: [{ sha: PARENT_SHA }],
      }),
    }),
    ...sentinels,
    logger: { warn() {}, debug() {} },
  });
  assert.equal(forwarded.getuidImpl, sentinels.getuidImpl);
  assert.equal(forwarded.statImpl, sentinels.statImpl);
});

test('getHeadCloserCommitSuppression forwards local checkout ownership injections', async () => {
  const sentinels = {
    getuidImpl: () => Number.MAX_SAFE_INTEGER,
    statImpl: async () => ({ uid: Number.MAX_SAFE_INTEGER }),
  };
  let forwarded;
  await getHeadCloserCommitSuppression({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    fetchVerifiedCommitFromLocalGitImpl: async (options) => {
      forwarded = options;
      return null;
    },
    execGhWithRetryImpl: async () => ({
      stdout: JSON.stringify({
        sha: HEAD_SHA,
        message: 'external',
        authorLogin: 'some-human',
      }),
    }),
    ...sentinels,
    logger: { warn() {}, debug() {} },
  });
  assert.equal(forwarded.getuidImpl, sentinels.getuidImpl);
  assert.equal(forwarded.statImpl, sentinels.statImpl);
});

test('regression: getHeadCloserCommitSuppression recognizes the closer identity from LOCAL git even when gh throws (daemon failure)', async () => {
  const git = makeFakeGit();
  const result = await getHeadCloserCommitSuppression({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    execGhWithRetryImpl: throwingGh, // simulate the daemon-context gh failure that starved the resume
    logger: { warn() {}, debug() {} },
  });
  assert.equal(result.suppressed, true);
  assert.equal(result.reason, 'closer-commit-trailer');
});

test('fetchHeadCloserVerifiedCommit keeps local identity without fetching intent history', async () => {
  const git = makeFakeGit();
  let ghCalled = false;
  const commit = await fetchHeadCloserVerifiedCommit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    execGhWithRetryImpl: async () => { ghCalled = true; throw new Error('should not reach gh'); },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(ghCalled, false);
  assert.equal(commit.primaryChange, undefined);
  assert.equal(commit.sha, HEAD_SHA);
  assert.match(commit.message, /Closed-By: hammer/);
});

test('buildNonReviewableHeadDeltaEvidence records watcher closer-trailer empty-diff proof', async () => {
  const git = makeFakeGit({ files: [] });
  const commit = await fetchHeadCloserVerifiedCommit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    execGhWithRetryImpl: throwingGh,
    logger: { warn() {}, debug() {} },
  });
  const evidence = buildNonReviewableHeadDeltaEvidence({
    reviewedHead: PARENT_SHA,
    currentHead: HEAD_SHA,
    verifiedCommit: commit,
    suppression: {
      suppressed: true,
      reason: 'closer-commit-trailer',
      matched: 'Closed-By',
    },
  });

  assert.equal(evidence.evidence, 'non_reviewable_head_delta');
  assert.equal(evidence.reviewedHead, PARENT_SHA);
  assert.equal(evidence.currentHead, HEAD_SHA);
  assert.equal(evidence.reason, 'closer-commit-trailer');
  assert.equal(evidence.suppression.suppressed, true);
  assert.equal(evidence.commit.sha, HEAD_SHA);
  assert.equal(evidence.commit.parentSha, PARENT_SHA);
  assert.deepEqual(evidence.commit.changedFiles, []);
  assert.equal(evidence.nonReviewableReason, true);
});

test('fetchHeadCloserVerifiedCommit falls back to gh when local git has no closer identity', async () => {
  const external = makeFakeGit({ message: 'just a normal external push\n\nSigned-off-by: someone' });
  let ghCalled = false;
  const commit = await fetchHeadCloserVerifiedCommit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: external,
    execGhWithRetryImpl: async () => {
      ghCalled = true;
      return {
        stdout: JSON.stringify({
          sha: HEAD_SHA,
          commit: { message: 'remote verified closer by login' },
          committer: { login: 'merge-agent-lacey' },
          parents: [{ sha: PARENT_SHA }],
          files: [{ filename: 'src/changed.mjs' }],
        }),
      };
    },
    logger: { warn() {}, debug() {} },
  });
  assert.equal(ghCalled, true);
  assert.equal(commit.committer, 'merge-agent-lacey');
  assert.equal(commit.parentSha, PARENT_SHA);
  assert.deepEqual(commit.changedFiles, ['src/changed.mjs']);
});

test('fallback: when local fetch cannot make the commit readable, getHeadCloserCommitSuppression falls back to gh without noisy local-read error', async () => {
  const git = makeFakeGit({ failObjectRead: true, failShaFetch: true, failPullRefFetch: true });
  let ghCalled = false;
  const debugMessages = [];
  const gh = async ({ args }) => {
    ghCalled = true;
    assert.ok(args.includes('--jq'));
    return {
      stdout: JSON.stringify({
        sha: HEAD_SHA,
        message: HAMMER_MESSAGE,
        authorLogin: 'the-hammer-lacey[bot]',
      }),
    };
  };
  const result = await getHeadCloserCommitSuppression({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: git,
    execGhWithRetryImpl: gh,
    logger: { warn() {}, debug(message) { debugMessages.push(message); } },
  });
  assert.equal(ghCalled, true);
  assert.equal(result.suppressed, true);
  assert.equal(
    debugMessages.some((message) => String(message).includes('local closer-commit read failed')),
    false,
  );
});

test('safety: an external (non-closer) commit at a local head is NOT suppressed, and still consults gh for an author.login identity', async () => {
  const external = makeFakeGit({ message: 'just a normal external push\n\nSigned-off-by: someone' });
  let ghCalled = false;
  const gh = async () => {
    ghCalled = true;
    // gh sees a plain external commit too — no closer identity.
    return { stdout: JSON.stringify({ sha: HEAD_SHA, message: 'external', authorLogin: 'some-human' }) };
  };
  const result = await getHeadCloserCommitSuppression({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 5348,
    headSha: HEAD_SHA,
    execFileImpl: external,
    execGhWithRetryImpl: gh,
    logger: { warn() {}, debug() {} },
  });
  // local git found no closer trailer -> fell through to gh -> gh found no closer author identity either.
  assert.equal(ghCalled, true);
  assert.equal(result.suppressed, false);
});

// --- repo-slug → local-checkout resolution (the `git -C <slug>` bug) ----------

test('resolves a repo SLUG to ${HQ_ROOT}/repos/<name> for git -C (never the raw slug)', async () => {
  const git = makeFakeGit();
  await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/finch',
    prNumber: 8,
    headSha: HEAD_SHA,
    execFileImpl: git,
  });
  assert.ok(git.calls.length > 0, 'git should have been invoked');
  const checkout = join(TEST_HQ_ROOT, 'repos', 'finch');
  for (const c of git.calls) {
    assert.ok(
      c.startsWith(`-C ${checkout} `),
      `git must run in the resolved checkout dir, got: ${c}`,
    );
  }
});

test('an existing directory passed as repoPath is used as-is', async () => {
  const git = makeFakeGit();
  const dir = join(TEST_HQ_ROOT, 'repos', 'agent-os');
  await fetchVerifiedCommitFromLocalGit({
    repoPath: dir,
    prNumber: 1,
    headSha: HEAD_SHA,
    execFileImpl: git,
  });
  for (const c of git.calls) {
    assert.ok(c.startsWith(`-C ${dir} `), `expected -C ${dir}, got: ${c}`);
  }
});

test('a repo with NO local checkout returns null WITHOUT invoking git (quiet fallback to gh)', async () => {
  const git = makeFakeGit();
  const commit = await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/not-cloned-here',
    prNumber: 99,
    headSha: HEAD_SHA,
    execFileImpl: git,
  });
  assert.equal(commit, null);
  assert.equal(git.calls.length, 0, 'git must not run against a nonexistent checkout');
});

test('explicit hqRoot override resolves the slug (production defaults to process.env.HQ_ROOT)', async () => {
  const otherRoot = mkdtempSync(join(tmpdir(), 'closer-other-root-'));
  tempRoots.push(otherRoot);
  mkdirSync(join(otherRoot, 'repos', 'agent-os'), { recursive: true });
  const git = makeFakeGit();
  await fetchVerifiedCommitFromLocalGit({
    repoPath: 'laceyenterprises/agent-os',
    prNumber: 2,
    headSha: HEAD_SHA,
    hqRoot: otherRoot,
    execFileImpl: git,
  });
  const checkout = join(otherRoot, 'repos', 'agent-os');
  for (const c of git.calls) {
    assert.ok(c.startsWith(`-C ${checkout} `), `expected -C ${checkout}, got: ${c}`);
  }
});





test('HAMFINAL-02: no-diff hammer validation suppresses review of the exact fleet head', async () => {
  const calls = [];
  const invoke = headSha => getHeadCloserCommitSuppression({
    repoPath: 'example/repo', prNumber: 1, headSha,
    fetchVerifiedCommitFromLocalGitImpl: async () => null,
    execGhWithRetryImpl: async ({ args }) => {
      calls.push(args);
      if (args[1].includes('/commits/')) return { stdout: JSON.stringify({ sha: headSha,
        message: 'builder change', authorLogin: 'lacey-codex-agent[bot]', committerLogin: 'lacey-codex-agent[bot]' }) };
      return { stdout: JSON.stringify([[{ user: { login: 'the-hammer-lacey[bot]' }, body: 'HAM-Validated-Head: validated' }]]) };
    },
  });
  assert.equal((await invoke('validated')).reason, 'hammer-validated-head');
  assert.equal((await invoke('moved')).suppressed, false);
  assert.equal(calls.filter(args => args.includes('--slurp')).length, 2);
});


test('registered name-only inventory restores local closer resolution and shares its snapshot', async () => {
  let calls = 0;
  const execFileImpl = async () => {
    calls++;
    return { stdout: JSON.stringify({ repos: [{ name: 'agent-os',
      url: 'https://github.com/acme/agent-os', trunkBranch: 'main', commitSha: HEAD_SHA }], errors: [] }) };
  };
  const results = await Promise.all(Array.from({ length: 3 }, () =>
    resolveLocalRepoCheckout('acme/agent-os', TEST_HQ_ROOT, { execFileImpl })));
  assert.deepEqual(results, Array(3).fill(join(TEST_HQ_ROOT, 'repos', 'agent-os')));
  assert.equal(await resolveLocalRepoCheckout('foreign/agent-os', TEST_HQ_ROOT, { execFileImpl }), null);
  assert.equal(calls, 1);
});

test('name-only checkout resolution rejects ambiguous inventory and symlink escapes', async () => {
  const row = { name: 'agent-os', url: 'https://github.com/acme/agent-os' };
  assert.equal(await resolveLocalRepoCheckout('acme/agent-os', TEST_HQ_ROOT, {
    execFileImpl: async () => ({ stdout: JSON.stringify({ repos: [row, row], errors: [] }) }),
  }), null);
  const escaped = mkdtempSync(join(tmpdir(), 'closer-escape-'));
  tempRoots.push(escaped);
  symlinkSync(escaped, join(TEST_HQ_ROOT, 'repos', 'escape'));
  assert.equal(await resolveLocalRepoCheckout('acme/escape', TEST_HQ_ROOT, {
    execFileImpl: async () => ({ stdout: JSON.stringify({ repos: [{ name: 'escape',
      url: 'https://github.com/acme/escape' }], errors: [] }) }),
  }), null);
});
