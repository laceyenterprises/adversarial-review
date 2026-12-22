import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMergeCommitBody } from '../src/ama/closing-keywords.mjs';
import { proveQueueRebase } from '../src/finalization/queue-rebase-proof.mjs';
import { createQueueGitHub } from '../src/finalization/queue-github.mjs';
import { publishHammerTree } from '../src/ama/hammer-api-publish.mjs';
import { assertPublicPushIdentity, publicCoauthorIdentities, publicGitEnvironment, resetPublicRebaseAuthor } from '../src/public-git-identity.mjs';
import { pushOssReadinessRemediationCommit } from '../src/remediation-oss-readiness.mjs';
import { publishRemediation } from '../src/remediation-publication.mjs';
import { configureRemediationWorkspaceIdentityWithConfig, remediationWorkerGitIdentityWithConfig } from '../src/remediation-identity-config.mjs';

const repo = 'fixture-org/public-repo';
const privateRepo = 'fixture-org/private-repo';
const bot = { name: 'Fixture Bot', email: '123+fixture[bot]@users.noreply.github.com' };
const raw = { name: 'Remediation Fixture', email: 'remediation@example.invalid' };
const get = (key, fallback) => ({
  'worker_pool.public_hygiene.repos': [repo],
  'worker_pool.public_hygiene.identities': { 'remediator-codex': bot, 'merge-agent': bot },
})[key] ?? fallback;

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'public-git-identity-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (args, identity = bot) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd, env: publicGitEnvironment(identity), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  git(['init', '-q']);
  const commit = (name, identity) => {
    writeFileSync(join(cwd, name), name);
    git(['add', name]);
    git(['commit', '-qm', name], identity);
    return git(['rev-parse', 'HEAD']).trim();
  };
  return { cwd, git, commit };
}

test('public workspace setup uses the supplied config reader and Git environment', async t => {
  const { cwd } = workspace(t);
  const env = { GIT_CONFIG_NOSYSTEM: '1' };
  const calls = [];
  await configureRemediationWorkspaceIdentityWithConfig({
    workspaceDir: cwd, workerClass: 'remediator-codex', repo, getConfigImpl: get, env,
    execFileImpl: async (file, args, options) => {
      assert.equal(file, 'git');
      assert.deepEqual(args.slice(0, 2), ['-C', cwd]);
      assert.equal(options.env, env);
      calls.push(args.slice(2));
    },
  });
  assert.deepEqual(calls, [
    ['config', 'extensions.worktreeConfig', 'true'],
    ['config', '--worktree', 'user.name', bot.name],
    ['config', '--worktree', 'user.email', bot.email],
  ]);
});

test('workspace setup without options rejects with the missing workspace error', async () => {
  await assert.rejects(configureRemediationWorkspaceIdentityWithConfig(), /workspaceDir is required/);
});

test('guarded publication requires a repository even with an explicit branch', async () => {
  await assert.rejects(publishRemediation({ baseBranch: 'main', previousHead: 'a'.repeat(40), branch: 'topic',
    execFileImpl: () => assert.fail('publication touched Git without repository evidence') }),
  { code: 'remediation-publication-unproven' });
});

test('public publication refuses a raw intermediate author under a bot tip', async t => {
  const { git, commit } = workspace(t);
  const base = commit('base', raw);
  const offending = commit('raw-remediation', raw);
  const head = commit('bot-tip', bot);
  const candidate = { repo, head, previousHead: base, base, get, git };
  await assert.rejects(assertPublicPushIdentity(candidate), error => {
    assert.equal(error.code, 'public-identity-refused');
    assert.match(error.message, new RegExp(offending));
    assert.ok(!error.message.includes(raw.email));
    return true;
  });
  await assertPublicPushIdentity({ ...candidate, repo: privateRepo, git: () => assert.fail('private history was examined') });
});

test('public identity read timeout is inconclusive for custody', async t => {
  const { git, commit } = workspace(t);
  const base = commit('base', raw);
  const head = commit('bot-tip', bot);
  const timeout = Object.assign(new Error('injected timeout'), { code: 'ETIMEDOUT' });
  await assert.rejects(assertPublicPushIdentity({ repo, head, previousHead: base, base, get, git: args => {
    if (args[0] === 'log') throw timeout;
    return git(args);
  } }), error => {
    assert.equal(error.code, 'public-identity-unavailable');
    assert.equal(error.phaseOutcome, 'publish-head-read-failed');
    assert.equal(error.cause, timeout);
    return true;
  });
});

test('public OSS readiness preserves observation errors and refuses completed non-ancestry', async t => {
  const { cwd } = workspace(t);
  const denylist = join(cwd, 'denylist.txt');
  const config = join(cwd, 'config.yaml');
  writeFileSync(denylist, 'literal:internal.example.invalid\n');
  writeFileSync(config, JSON.stringify({ version: 1, worker_pool: { public_hygiene: {
    repos: [repo], denylist_path: denylist, identities: { 'merge-agent': bot },
  } } }));
  const prior = process.env.AGENT_OS_CONFIG_PATH;
  process.env.AGENT_OS_CONFIG_PATH = config;
  t.after(() => {
    if (prior === undefined) delete process.env.AGENT_OS_CONFIG_PATH;
    else process.env.AGENT_OS_CONFIG_PATH = prior;
  });
  const networkError = Object.assign(new Error('remote permission denied'), { code: 128 });
  const missingObject = Object.assign(new Error('bad object'), { code: 128 });
  const nonAncestor = Object.assign(new Error('not an ancestor'), { code: 1 });
  const run = (operation, failure) => pushOssReadinessRemediationCommit({ repo, workspaceDir: cwd,
    commitSha: 'b'.repeat(40), branch: 'topic', execFileImpl: async (_command, args) => {
      const action = args[args.indexOf('-C') + 2];
      if (action === operation) throw failure;
      const output = { 'symbolic-ref': 'topic', config: 'origin', remote: 'offline-origin',
        'ls-remote': `${'a'.repeat(40)}\trefs/heads/topic` };
      assert.ok(action in output, `unexpected Git action ${action}`);
      return { stdout: output[action] };
    } });
  await assert.rejects(run('ls-remote', networkError), error => error === networkError);
  await assert.rejects(run('merge-base', missingObject), error => error === missingObject);
  await assert.rejects(run('merge-base', nonAncestor), { code: 'public-identity-refused' });
});

test('OSS readiness reports a custody hold before pushing its retained commit', async t => {
  const { cwd, git, commit } = workspace(t);
  const candidate = commit('local readiness change', bot);
  const bin = join(cwd, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  const config = join(cwd, 'config.yaml');
  writeFileSync(config, `version: 1\nfactory_custody:\n  excluded_repositories: [${privateRepo}]\n`);
  writeFileSync(join(bin, 'hq'), '#!/bin/sh\nexit 75\n', { mode: 0o700 });
  const exec = t.mock.fn(async (_command, args) => ({ stdout: args.includes('symbolic-ref') ? 'topic' : 'origin' }));
  await assert.rejects(pushOssReadinessRemediationCommit({ repo: privateRepo, workspaceDir: cwd, commitSha: candidate,
    branch: 'topic', env: { ...process.env, AGENT_OS_DEPLOY_CHECKOUT: cwd, AGENT_OS_CONFIG_PATH: config },
    execFileImpl: exec }), { code: 'factory-custody-held' });
  assert.equal(exec.mock.calls.some(call => call.arguments[1].includes('push')), false);
  assert.equal(git(['rev-parse', 'HEAD']).trim(), candidate);
});

test('OSS readiness checks custody again before retrying a push', async t => {
  const { cwd, git, commit } = workspace(t);
  const candidate = commit('local readiness change', bot);
  const bin = join(cwd, 'modules/worker-pool/bin');
  mkdirSync(bin, { recursive: true });
  const config = join(cwd, 'config.yaml');
  writeFileSync(config, 'version: 1\n');
  writeFileSync(join(bin, 'hq'), '#!/bin/sh\nexit 75\n', { mode: 0o700 });
  let pushes = 0;
  const exec = async (_command, args) => {
    if (args[2] === 'push') {
      if (++pushes === 1) {
        writeFileSync(config, 'version: 1\nfactory_custody: [');
        throw Object.assign(new Error('remote end hung up unexpectedly'), { code: 128 });
      }
    }
    return { stdout: args.includes('symbolic-ref') ? 'topic' : 'origin' };
  };
  await assert.rejects(pushOssReadinessRemediationCommit({ repo: privateRepo, workspaceDir: cwd, commitSha: candidate,
    branch: 'topic', env: { ...process.env, AGENT_OS_DEPLOY_CHECKOUT: cwd, AGENT_OS_CONFIG_PATH: config },
    execFileImpl: exec }), error => {
    assert.equal(error.code, 'factory-custody-held');
    assert.equal(error.factoryCustody.reason, 'custody-config-unavailable');
    return true;
  });
  assert.equal(pushes, 1);
  assert.equal(git(['rev-parse', 'HEAD']).trim(), candidate);
});

test('public Git replay rewrites both author and committer before publication', async t => {
  const { git, commit } = workspace(t);
  const fork = commit('fork', raw);
  const previousHead = commit('topic', raw);
  git(['checkout', '--detach', fork]);
  const base = commit('main', raw);
  git(['rebase', '--exec', resetPublicRebaseAuthor, '--onto', base, fork, previousHead]);
  const head = git(['rev-parse', 'HEAD']).trim();
  assert.equal(git(['show', '-s', '--format=%an <%ae>%n%cn <%ce>']).trim(),
    `${bot.name} <${bot.email}>\n${bot.name} <${bot.email}>`);
  await assertPublicPushIdentity({ repo, head, previousHead, base, get, git });
  const replay = { oldHead: previousHead, candidate: head, exactBase: base, git };
  assert.equal(await proveQueueRebase(replay), null);
  assert.ok(await proveQueueRebase({ ...replay, publicIdentity: bot }));
});

test('public Hammer replay preserves an allowlisted builder and requires the configured publisher', async t => {
  const { git, commit } = workspace(t);
  const builder = { name: 'Fixture Builder', email: '456+builder[bot]@users.noreply.github.com' };
  const getIdentities = (key, fallback) => key === 'worker_pool.public_hygiene.identities'
    ? { 'remediator-codex': builder, 'merge-agent': bot }
    : get(key, fallback);
  const fork = commit('fork', raw);
  const previousHead = commit('topic', builder);
  git(['checkout', '--detach', fork]);
  const base = commit('main', raw);
  git(['rebase', '--onto', base, fork, previousHead]);
  const head = git(['rev-parse', 'HEAD']).trim();
  assert.equal(git(['show', '-s', '--format=%an <%ae>%n%cn <%ce>']).trim(),
    `${builder.name} <${builder.email}>\n${bot.name} <${bot.email}>`);
  await assertPublicPushIdentity({ repo, head, previousHead, base, get: getIdentities, git });
  await assert.rejects(assertPublicPushIdentity({ repo, head, previousHead, base, get, git }),
    { code: 'public-identity-refused' });
});

test('public remediation overrides the legacy worker identity', () => {
  const env = { REMEDIATION_WORKER_GIT_NAME_REMEDIATOR_CODEX: raw.name,
    REMEDIATION_WORKER_GIT_EMAIL_REMEDIATOR_CODEX: raw.email };
  assert.deepEqual(remediationWorkerGitIdentityWithConfig('remediator-codex', env, { repo, getConfigImpl: get }), bot);
  assert.deepEqual(remediationWorkerGitIdentityWithConfig('remediator-codex', env, { repo: privateRepo,
    getConfigImpl: get, loaderImpl: () => ({ get: () => null }) }), raw);
  assert.throws(() => remediationWorkerGitIdentityWithConfig('claude-code', env, { repo, getConfigImpl: get }),
    { code: 'public-identity-refused' });
});

test('public hammer skips API commit creation before any mutation', async () => {
  const result = await publishHammerTree({ repo, isPublic: target => target === repo,
    api: () => assert.fail('public API commit issued') });
  assert.deepEqual(result, { route: 'git-fallback' });
});

test('public squash drops non-bot and folded coauthors while preserving other trailers', () => {
  const prBody = `Co-authored-by: ${bot.name} <${bot.email}>\n  Co-Authored-By: ${raw.name} <${raw.email}>\nco-authored-by: ${bot.name} <${bot.email}>\n  extra text\nReviewed-by: Fixture\n`;
  const params = { prTitle: 'Fixture title', prBody, selfPrNumber: 7 };
  assert.equal(buildMergeCommitBody({ ...params, repo, publicCoauthors: publicCoauthorIdentities(repo, get) }).text,
    `Co-authored-by: ${bot.name} <${bot.email}>\nReviewed-by: Fixture\n`);
  assert.equal(buildMergeCommitBody({ ...params, repo: privateRepo }).text, prBody);
});

for (const fence of ['```', '~~~']) {
  test(`public squash neutralizes disallowed coauthors inside ${fence} examples`, () => {
    const human = `Co-authored-by: ${raw.name} <${raw.email}>`;
    const allowed = `Co-authored-by: ${bot.name} <${bot.email}>`;
    const prBody = `Intro\n\n${fence}\n${human}\n${allowed}\nexample\n${fence}\n`;
    const params = { prTitle: 'Fixture', prBody, selfPrNumber: 7, repo, trailers: 'Closed-By: merge-agent' };
    const message = buildMergeCommitBody({ ...params, publicCoauthors: [bot] }).text;
    assert.ok(!message.includes(human));
    assert.equal(message, prBody.replace(human, human.replace(':', ' —')) + '\n\nClosed-By: merge-agent');
    assert.equal(buildMergeCommitBody(params).text, prBody + '\n\nClosed-By: merge-agent');
  });
}

test('public queue squash sends a sanitized explicit body with the expected head', async () => {
  const revisionRef = 'a'.repeat(40);
  const token = 'synthetic-token';
  const calls = [];
  let writeFailure;
  let pr = { head: { sha: revisionRef }, title: `Fixture ${homedir()}/private/title`,
    body: `Co-authored-by: ${raw.name} <${raw.email}>` };
  const github = createQueueGitHub({ env: {}, mint: async () => ({ token, expiresAtMs: Date.now() + 3600000 }),
    execFileImpl: async (_tool, args) => {
      calls.push(args);
      if (args.includes('PUT') && writeFailure) return writeFailure();
      return { stdout: JSON.stringify(args.includes('GET') ? pr : { merged: true }) };
    } });
  const squash = () => github.squashWithExplicitBody({ repo, prNumber: 7, revisionRef, token, timeoutMs: 3000,
    publicCoauthors: publicCoauthorIdentities(repo, get) });
  assert.equal((await squash()).ok, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('PUT'));
  assert.ok(calls[1].includes(`sha=${revisionRef}`));
  assert.ok(calls[1].includes('commit_title=Fixture <local>/private/title (#7)'));
  assert.ok(calls[1].some(arg => arg.startsWith('commit_message=') && !arg.includes(raw.email)));
  pr = { ...pr, merged: true };
  assert.equal((await squash()).payload.idempotent, true);
  pr = { ...pr, head: { sha: 'b'.repeat(40) }, merged: false };
  assert.deepEqual(await squash(), { ok: false, reason: 'head-changed' });
  assert.equal(calls.filter(args => args.includes('PUT')).length, 1);
  pr.head.sha = revisionRef;
  writeFailure = () => ({ stdout: 'malformed receipt' });
  assert.deepEqual(await squash(), { ok: false, reason: 'adapter-error' });
  writeFailure = () => {
    pr.merged = true;
    throw new Error('already merged');
  };
  assert.equal((await squash()).payload.idempotent, true);
});

for (const failure of ['read', 'json', 'message']) {
  test(`queue squash retains diagnostics for a pre-mutation ${failure} failure`, async () => {
    const revisionRef = 'a'.repeat(40), warnings = [], calls = [];
    const github = createQueueGitHub({ env: {}, logger: { warn: text => warnings.push(text) },
      mint: async () => ({ token: 'fixture', expiresAtMs: Date.now() + 3600000 }),
      execFileImpl: async (_tool, args) => {
        calls.push(args);
        if (failure === 'read') throw new Error('fixture read unavailable');
        return { stdout: failure === 'json' ? 'malformed'
          : JSON.stringify({ head: { sha: revisionRef }, title: '' }) };
      } });
    const result = await github.squashWithExplicitBody({ repo, prNumber: 7, revisionRef, token: 'fixture', timeoutMs: 3000 });
    assert.equal(result.reason, 'adapter-unavailable');
    assert.match(result.detail, failure === 'message' ? /^merge-message: merge-title-missing$/ : /^pr-read: /);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes(result.detail));
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].includes('PUT'));
  });
}
