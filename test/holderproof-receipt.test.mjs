import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, chownSync, rmSync, readFileSync, statSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordPublishedRewrite, recordWorkspaceRewrite, rewriteRepositoryKey } from '../src/branch-rewrite-receipt.mjs';
import { publishRemediation } from '../src/remediation-publication.mjs';
import { resolveQueueGitAdapter } from '../src/finalization/queue-git.mjs';
import { retryGithubAuthPushOnce } from '../src/github-auth-recovery.mjs';

const oldHead = 'a'.repeat(40), newHead = 'b'.repeat(40), base = 'c'.repeat(40);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'holderproof-'));
  // macOS /tmp inherits wheel, outside the worker's groups; shared HQ uses its group.
  chownSync(root, process.getuid(), process.getgid());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, env: { ...process.env, HQ_ROOT: root, HQ_LAUNCH_REQUEST_ID: 'lrq_fixture' } };
}
function receipt(root) {
  const dir = join(root, 'dispatch', 'branch-rewrites', 'github.com%2Fexample%2Frepo', 'topic%2Fsample');
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  const path = join(dir, files[0]);
  assert.equal(statSync(path).mode & 0o777, 0o660);
  assert.equal(statSync(dir).mode & 0o777, 0o770);
  // Darwin inherits directory groups but clears the requested setgid bit.
  if (process.platform !== 'darwin') assert.equal(statSync(dir).mode & 0o2000, 0o2000);
  return JSON.parse(readFileSync(path));
}

test('receipt matches the shared Python schema, encoded paths, modes and actual leased tips', t => {
  const f = fixture(t);
  const result = recordPublishedRewrite({ repository: 'github.com/example/repo', branch: 'topic/sample',
    oldHead, newHead, actor: 'fixture', env: f.env });
  const row = receipt(f.root);
  assert.equal(row.event, 'worker.branch_rewritten');
  assert.equal(row.repo, 'github.com/example/repo');
  assert.equal(row.branch, 'topic/sample');
  assert.equal(row.oldHead, oldHead); assert.equal(row.newHead, newHead);
  assert.equal(row.launchRequestId, 'lrq_fixture');
  assert.equal(row.actor, 'fixture'); assert.ok(Date.parse(row.recordedAt));
  assert.ok(result.rewriteReceipt);
  for (const url of ['git@github.com:Example/Repo.git', 'https://github.com/Example/Repo.git',
    'workerpush::https://github.com/Example/Repo.git', 'ssh://git@github.com/Example/Repo.git',
    ' git@github.com:Example/Repo.git\n', '\tworkerpush::git@github.com:Example/Repo.git\r\n']) {
    assert.equal(rewriteRepositoryKey(url), 'github.com/example/repo');
  }
  assert.throws(() => rewriteRepositoryKey('https://example.invalid/Example/Repo.git'));
});

test('receipt accepts uppercase hexadecimal tips while rejecting zero and malformed tips', t => {
  const f = fixture(t);
  const options = { repository: 'github.com/example/repo', branch: 'topic/sample', actor: 'fixture', env: f.env };
  assert.ok(recordPublishedRewrite({ ...options, oldHead: oldHead.toUpperCase(), newHead: newHead.toUpperCase() }).rewriteReceipt);
  assert.equal(receipt(f.root).oldHead, oldHead.toUpperCase());
  assert.equal(receipt(f.root).newHead, newHead.toUpperCase());
  for (const tip of ['0'.repeat(40), 'G'.repeat(40), 'A'.repeat(39)]) {
    assert.ok(recordPublishedRewrite({ ...options, oldHead: tip, newHead }).rewriteReceiptError);
  }
  receipt(f.root); // Invalid tips did not add receipts.
});

for (const failureAt of ['directory-open', 'directory-fsync', 'file-fsync']) {
  test(`receipt preserves a committed file despite directory sync failure: ${failureAt}`, t => {
    const f = fixture(t);
    const open = fs.openSync, flush = fs.fsyncSync;
    let directoryFd;
    t.mock.method(fs, 'openSync', (path, flags, ...args) => {
      if (flags === 'r') {
        if (failureAt === 'directory-open') throw Object.assign(new Error('unsupported'), { code: 'EINVAL' });
        directoryFd = open(path, flags, ...args);
        return directoryFd;
      }
      return open(path, flags, ...args);
    });
    t.mock.method(fs, 'fsyncSync', fd => {
      if ((failureAt === 'directory-fsync' && fd === directoryFd)
        || (failureAt === 'file-fsync' && fd !== directoryFd)) {
        throw Object.assign(new Error('unsupported'), { code: 'EINVAL' });
      }
      return flush(fd);
    });
    syncBuiltinESMExports();
    let result;
    try {
      result = recordPublishedRewrite({ repository: 'github.com/example/repo', branch: 'topic/sample',
        oldHead, newHead, actor: 'fixture', env: f.env });
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    if (failureAt === 'file-fsync') {
      assert.equal(result.rewriteReceiptError.code, 'EINVAL');
      const dir = join(f.root, 'dispatch', 'branch-rewrites', 'github.com%2Fexample%2Frepo', 'topic%2Fsample');
      assert.deepEqual(readdirSync(dir), []);
    } else {
      assert.ok(result.rewriteReceipt);
      assert.equal(result.rewriteReceiptError, undefined);
      assert.equal(receipt(f.root).newHead, newHead);
    }
  });
}

for (const outcome of ['rewrite', 'forward', 'rejected', 'storage-failed', 'unknown-ancestry', 'remote-unavailable', 'invalid-remote']) {
  test(`remediation publisher receipts only successful rewrites: ${outcome}`, async t => {
    const f = fixture(t);
    if (outcome === 'storage-failed') writeFileSync(join(f.root, 'dispatch'), 'blocked');
    const calls = [];
    const execute = async (command, args) => {
      calls.push(args);
      if (args.includes('merge-base') && args.includes('--is-ancestor')) {
        assert.ok(calls.some(call => call.includes('ls-remote')), 'receipt inspection follows destination confirmation');
        assert.deepEqual(args.slice(-2), [oldHead, newHead]);
        if (outcome === 'unknown-ancestry') throw Object.assign(new Error('missing object'), { code: 128 });
        if (outcome !== 'forward') throw Object.assign(new Error('not ancestor'), { code: 1 });
      }
      if (args.includes('push') && outcome === 'rejected') throw new Error('lease refused');
      if (args.includes('ls-remote')) return { stdout: `${newHead}\trefs/heads/topic/sample\n` };
      if (args.includes('remote')) {
        if (outcome === 'remote-unavailable') throw Object.assign(new Error('remote unavailable'), { code: 128 });
        return { stdout: outcome === 'invalid-remote' ? 'unverified remote' : 'git@github.com:example/repo.git\n' };
      }
      if (args.at(-1) === '--show-toplevel') return { stdout: f.root };
      if (args.includes('rev-parse')) return { stdout: args.some(x => x.includes('origin/main')) ? base : newHead };
      if (args.includes('merge-base')) return { stdout: base };
      if (args.includes('diff')) return { stdout: 'feature.txt\0' };
      return { stdout: '' };
    };
    const options = { workspaceDir: f.root, repo: 'example/repo', baseBranch: 'main', branch: 'topic/sample', previousHead: oldHead,
      expectedRemoteSha: oldHead, env: f.env, execFileImpl: execute, pushCommand: 'fixture-push' };
    if (['remote-unavailable', 'invalid-remote'].includes(outcome)) {
      const configDir = mkdtempSync(join(tmpdir(), 'holderproof-custody-'));
      const configPath = join(configDir, 'config.yaml');
      writeFileSync(configPath, 'version: 1\nfactory_custody:\n  excluded_repositories: [example/other]\n');
      const priorConfig = process.env.AGENT_OS_CONFIG_PATH;
      process.env.AGENT_OS_CONFIG_PATH = configPath;
      t.after(() => {
        if (priorConfig === undefined) delete process.env.AGENT_OS_CONFIG_PATH;
        else process.env.AGENT_OS_CONFIG_PATH = priorConfig;
        rmSync(configDir, { recursive: true, force: true });
      });
      await assert.rejects(publishRemediation(options), outcome === 'invalid-remote'
        ? { code: 'FACTORY_CUSTODY_HELD' } : /remote unavailable/);
      assert.equal(calls.some(args => args.includes('push')), false);
      assert.equal(readdirSync(f.root).length, 0);
      return;
    }
    if (outcome === 'rejected') {
      await assert.rejects(publishRemediation(options), /lease refused/);
      assert.equal(readdirSync(f.root).length, 0);
      return;
    }
    const result = await publishRemediation(options);
    assert.equal(result.published, true);
    assert.equal(calls.filter(args => args.includes('push')).length, 1);
    if (outcome === 'rewrite') assert.equal(receipt(f.root).newHead, newHead);
    if (outcome === 'forward') assert.equal(readdirSync(f.root).length, 0);
    if (outcome === 'unknown-ancestry') {
      assert.deepEqual(result.rewriteReceiptError, { repo: null, branch: 'topic/sample', oldHead, newHead,
        actor: 'review-service:remediation', code: 128 });
      assert.equal(readdirSync(f.root).length, 0);
    }
    if (outcome === 'storage-failed') {
      assert.equal(result.rewriteReceiptError.oldHead, oldHead);
      assert.equal(result.rewriteReceiptError.newHead, newHead);
    }
  });
}

for (const outcome of ['rewrite', 'forward', 'unknown-ancestry', 'rejected']) test(`finalization receipt follows successful rewrite evidence: ${outcome}`, async t => {
  const f = fixture(t), entry = { lane: { repository: 'example/repo', base: 'main' }, prNumber: 7, head: oldHead,
    rebase: { headRepository: 'example/repo', headRef: 'topic/sample' } };
  // Adapter validates the content-derived workspace prefix independently of Git.
  const { createHash } = await import('node:crypto');
  const key = createHash('sha256').update(JSON.stringify(['example/repo', 7, oldHead])).digest('hex');
  const workspace = `${key}-sample`;
  mkdirSync(join(f.root, 'data', 'finalization-git', workspace), { recursive: true });
  entry.rebase.workspace = workspace;
  const calls = [];
  const publisher = resolveQueueGitAdapter({ rootDir: f.root, env: f.env, run: async args => {
    calls.push(args);
    if (args[0] === 'push' && outcome === 'rejected') {
      throw Object.assign(new Error('refused'), { reason: 'git-command-refused', publicationRefused: true });
    }
    if (args[0] === 'merge-base') {
      assert.deepEqual(args, ['merge-base', '--is-ancestor', oldHead, newHead]);
      if (outcome !== 'forward') throw Object.assign(new Error('ancestry'), { code: outcome === 'rewrite' ? 1 : 128 });
    }
    return '';
  }, resolveRemote: () => f.root });
  const result = await publisher.push({ entry, intent: { expectedOldHead: oldHead, candidate: newHead,
    deadline: new Date(Date.now() + 60000).toISOString(), timeoutMs: 30000 } });
  assert.equal(result.outcome, outcome === 'rejected' ? 'not-applied' : 'succeeded');
  assert.equal(calls[0][0], 'push');
  if (outcome === 'rewrite') assert.equal(receipt(f.root).actor, 'review-service:finalization-queue');
  else {
    assert.equal(result.rewriteReceipt, undefined);
    assert.equal(readdirSync(f.root).includes('dispatch'), false);
  }
  if (outcome === 'unknown-ancestry') assert.equal(result.rewriteReceiptError.repo, 'github.com/example/repo');
});

test('workspace recorder skips fast forwards and reports unknown ancestry without evidence', async t => {
  const f = fixture(t);
  const options = { oldHead, newHead, branch: 'topic/sample', actor: 'fixture', env: f.env };
  assert.deepEqual(await recordWorkspaceRewrite({ ...options, git: async () => '' }), {});
  const failure = await recordWorkspaceRewrite({ ...options, git: async () => { throw Object.assign(new Error(), { code: 128 }); } });
  assert.equal(failure.rewriteReceiptError.code, 128);
  assert.equal(failure.rewriteReceiptError.repo, null);
  assert.equal(readdirSync(f.root).length, 0);
});

test('workspace resolution failures retain available repository identity and exact recovery tips', async t => {
  const f = fixture(t);
  for (const repository of [undefined, 'github.com/example/repo']) {
    const failure = await recordWorkspaceRewrite({ repository, oldHead, newHead, branch: 'topic/sample', actor: 'fixture', env: f.env,
      git: async args => {
        if (args[0] === 'merge-base') throw Object.assign(new Error('unavailable'), { code: repository ? 128 : 1 });
        throw new Error('remote unavailable');
      } });
    assert.deepEqual(failure.rewriteReceiptError, { repo: repository || null, oldHead, newHead, branch: 'topic/sample', actor: 'fixture',
      code: repository ? 128 : 'rewrite-receipt-unavailable' });
  }
});

test('auth recovery records the exact successful rewrite without relying on git-safe workspace metadata', async t => {
  const f = fixture(t);
  for (const path of ['modules/worker-pool/lib/hq-gh.sh', 'modules/worker-pool/lib/shims/gh', 'modules/worker-pool/bin/git-safe']) {
    const { dirname } = await import('node:path');
    mkdirSync(dirname(join(f.root, path)), { recursive: true }); writeFileSync(join(f.root, path), 'synthetic');
  }
  let pushes = 0;
  const result = await retryGithubAuthPushOnce({ workspaceDir: f.root, branch: 'topic/sample',
    repo: 'upstream/repo', prNumber: 7, commitSha: newHead, expectedRemoteSha: oldHead,
    env: { ...f.env, HQ_REPO_ROOT: f.root }, retryDelaysMs: [],
    execFileImpl: async (command, args) => {
      if (command === 'bash') { pushes++; return { stdout: '' }; }
      if (args.includes('merge-base')) throw Object.assign(new Error(), { code: 1 });
      if (args.includes('remote')) return { stdout: 'git@github.com:example/repo.git' };
      throw new Error('unexpected operation');
    } });
  assert.equal(result.pushed, true); assert.equal(pushes, 1);
  assert.equal(receipt(f.root).actor, 'review-service:auth-recovery');
});
