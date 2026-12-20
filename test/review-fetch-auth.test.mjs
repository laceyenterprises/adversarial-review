import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createGithubOwnerTokenSelector } from '../src/github-owner-token.mjs';
import { reviewFetchAuth } from '../src/review-fetch-auth.mjs';

const repo = 'target-org/project';
const url = `https://github.com/${repo}.git`;
const homeToken = 'ghs_home_fixture';
const targetToken = 'ghs_target_fixture';
const selectFixtureToken = async () => targetToken;

test('review fetch prefers GH_TOKEN and keeps the selector source credential requirement', async t => {
  const env = { GH_TOKEN: homeToken, GITHUB_TOKEN: 'ghs_secondary_fixture', GH_CODEX_REVIEWER_TOKEN: homeToken };
  const mint = t.mock.fn(async () => ({ token: targetToken }));
  const { select } = createGithubOwnerTokenSelector({ readHomeOwner: () => 'home-org', mint });
  const selectToken = t.mock.fn(select);

  const auth = await reviewFetchAuth({ repo, env, selectToken });
  const basic = Buffer.from(`x-access-token:${targetToken}`).toString('base64');
  assert.equal(selectToken.mock.calls[0].arguments[0].token, homeToken);
  assert.equal(mint.mock.calls[0].arguments[0].repo, repo);
  assert.ok(Object.values(auth.env).includes(`Authorization: Basic ${basic}`));
  assert.equal(await reviewFetchAuth({ repo, env: {}, selectToken }), null);
  assert.equal(selectToken.mock.callCount(), 1);

  await reviewFetchAuth({ repo: 'home-org/project', env: { GITHUB_TOKEN: homeToken }, selectToken });
  assert.equal(selectToken.mock.calls[1].arguments[0].token, homeToken);
  assert.equal(mint.mock.callCount(), 1);
});

test('a secondary App credential is used when GH_TOKEN is a PAT', async t => {
  const env = { GH_TOKEN: 'ghp_fixture', GITHUB_TOKEN: homeToken, GH_CODEX_REVIEWER_TOKEN: homeToken };
  const mint = t.mock.fn(async () => ({ token: targetToken }));
  const { select } = createGithubOwnerTokenSelector({ readHomeOwner: () => 'home-org', mint });
  for (const target of ['home-org/project', repo]) {
    assert.ok(await reviewFetchAuth({ repo: target, env, selectToken: select }));
  }
  assert.equal(mint.mock.callCount(), 1);
});

test('failed cross-owner mint does not produce fetch auth from the home App token', async () => {
  const env = { GH_TOKEN: homeToken, GH_CODEX_REVIEWER_TOKEN: homeToken };
  const { select } = createGithubOwnerTokenSelector({
    readHomeOwner: () => 'home-org',
    mint: async () => { throw new Error('fixture mint failure'); },
  });
  assert.equal(await reviewFetchAuth({ repo, env, selectToken: select }), null);
});

test('authenticated child rebuilds Git config and disables inherited askpass', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-fetch-config-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const globalConfig = join(cwd, 'global');
  writeFileSync(globalConfig, '[core]\n\taskPass = /configured-askpass\n');

  for (const count of ['invalid', '-1', '1']) {
    const env = { GH_TOKEN: homeToken, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: globalConfig,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: count, GIT_CONFIG_KEY_0: 'http.proxy',
      GIT_CONFIG_VALUE_0: 'http://injected.invalid', GIT_CONFIG_PARAMETERS: 'malformed',
      GIT_ASKPASS: '/env-askpass', SSH_ASKPASS: '/ssh-askpass' };
    const auth = await reviewFetchAuth({ repo, env, selectToken: selectFixtureToken });
    assert.equal(auth.env.GIT_ASKPASS, undefined);
    assert.equal(auth.env.GIT_CONFIG_PARAMETERS, undefined);
    assert.equal(auth.env.GIT_TERMINAL_PROMPT, '0');
    const config = key => execFileSync('git', ['config', '--get', key], { cwd, env: auth.env, encoding: 'utf8' }).trim();
    assert.equal(config('core.askPass'), '');
    assert.equal(config('credential.interactive'), 'false');
    assert.ok(!Object.values(auth.env).includes('http://injected.invalid'));
    assert.equal(env.GIT_CONFIG_COUNT, count);
  }
});

test('explicit Git HTTPS helper bypasses ordinary SSH rewrites and keeps file config', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-fetch-transport-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const globalConfig = join(cwd, 'global');
  writeFileSync(globalConfig, `[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n[safe]\n\tdirectory = ${cwd}\n`);
  const systemConfig = join(cwd, 'system');
  writeFileSync(systemConfig, '[http]\n\tproxy = http://proxy.invalid\n');
  writeFileSync(join(cwd, 'git-remote-https'), `#!/bin/sh
printf '%s\\n' "$2" >&2
read -r command
[ "$command" = capabilities ] || exit 1
printf '\\n'
read -r command
[ "$command" = list ] || exit 1
printf '\\n'
`, { mode: 0o755 });

  const env = { GH_TOKEN: homeToken, PATH: process.env.PATH, GIT_EXEC_PATH: cwd,
    GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_SYSTEM: systemConfig };
  const auth = await reviewFetchAuth({ repo, env, selectToken: selectFixtureToken });
  const git = (...args) => execFileSync('git', args, { cwd, env: auth.env, encoding: 'utf8' }).trim();
  assert.equal(git('ls-remote', '--get-url', url), `git@github.com:${repo}.git`);
  assert.equal(git('config', '--get', 'http.proxy'), 'http://proxy.invalid');
  assert.equal(git('config', '--get', 'safe.directory'), cwd);
  const probe = spawnSync('git', ['ls-remote', auth.remote], { cwd, env: auth.env, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  assert.ok(probe.stderr.split(/\r?\n/).includes(url), probe.stderr);
});
