import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMergeCommitBody } from '../src/ama/closing-keywords.mjs';
import { proveQueueRebase } from '../src/finalization/queue-rebase-proof.mjs';
import { createQueueGitHub } from '../src/finalization/queue-github.mjs';
import { publishHammerTree } from '../src/ama/hammer-api-publish.mjs';
import { assertPublicPushIdentity, publicGitEnvironment, resetPublicRebaseAuthor } from '../src/public-git-identity.mjs';
import { remediationWorkerGitIdentityWithConfig } from '../src/remediation-identity-config.mjs';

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
  return { git, commit };
}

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
  const params = { prTitle: 'Fixture title', prBody, selfPrNumber: 7, getConfigImpl: get };
  assert.equal(buildMergeCommitBody({ ...params, repo }).text, `Co-authored-by: ${bot.name} <${bot.email}>\nReviewed-by: Fixture\n`);
  assert.equal(buildMergeCommitBody({ ...params, repo: privateRepo }).text, prBody);
});

test('public queue squash sends a sanitized explicit body with the expected head', async () => {
  const revisionRef = 'a'.repeat(40);
  const token = 'synthetic-token';
  const calls = [];
  const github = createQueueGitHub({ env: {}, mint: async () => ({ token, expiresAtMs: Date.now() + 3600000 }),
    execFileImpl: async (_tool, args) => {
      calls.push(args);
      return { stdout: JSON.stringify(args.includes('GET') ? {
        head: { sha: revisionRef }, title: 'Fixture', body: `Co-authored-by: ${raw.name} <${raw.email}>`,
      } : { merged: true }) };
    } });
  assert.equal((await github.squashWithExplicitBody({ repo, prNumber: 7, revisionRef, token, timeoutMs: 3000, getConfigImpl: get })).ok, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('PUT'));
  assert.ok(calls[1].includes(`sha=${revisionRef}`));
  assert.ok(calls[1].some(arg => arg.startsWith('commit_message=') && !arg.includes(raw.email)));
});
