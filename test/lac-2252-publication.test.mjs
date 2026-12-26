import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { renderHammerProcedure } from '../src/hammer-procedure.mjs';
import { activeHammerPublication, hammerPublicationPath } from '../src/ama/hammer-publication-ownership.mjs';
import { hammerPhaseAttempt } from '../src/ama/hammer-phase-outcome.mjs';
import { allowFixtureCustody, localGitHubRemote } from './helpers/local-github-remote.mjs';

const root = resolve(import.meta.dirname, '..');
const repo = 'fixture/repo';
const identity = { repo, prNumber: 42 };

function fixture(t, { builderEmail = 'fixture@example.invalid' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lac-2252-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = join(dir, 'origin.git'), author = join(dir, 'author'), closer = join(dir, 'closer');
  const bin = join(dir, 'bin'), controller = join(dir, 'controller.json');
  mkdirSync(bin);
  const deploy = join(dir, 'deploy');
  allowFixtureCustody(deploy);
  const env = {
    AGENT_OS_DEPLOY_CHECKOUT: deploy,
    PATH: `${bin}:${process.env.PATH}`, HOME: dir, TMPDIR: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: builderEmail,
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer', HAM_CONTROLLER_RECORD: controller, HAM_CONTROLLER_TOKEN: 'synthetic-owner',
    HAM_CONTROLLER_PID: String(process.pid), HAM_RUN_DIR: dir, ADVERSARIAL_REVIEW_STATE_DIR: join(dir, 'state'),
    GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json'), HAM_NODE_BIN: process.execPath,
  };
  writeFileSync(controller, JSON.stringify({ state: 'running', startedAt: new Date().toISOString(),
    controllerPid: process.pid, token: env.HAM_CONTROLLER_TOKEN }));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd, file, contents = file) => {
    writeFileSync(join(cwd, file), `${contents}\n`);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-qm', file);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, author);
  commit(author, 'base');
  git(author, 'push', '-q', 'origin', 'main');
  git(author, 'checkout', '-qb', 'feature');
  const start = commit(author, 'original');
  git(author, 'push', '-q', 'origin', 'feature');
  git(dir, 'clone', '-qb', 'feature', remote, closer);
  const { ssh, url } = localGitHubRemote(dir, remote);
  git(closer, 'config', 'core.sshCommand', ssh);
  git(closer, 'config', 'ssh.variant', 'simple');
  git(closer, 'remote', 'set-url', 'origin', url);
  env.HAM_BASE_HEAD = start;
  const remoteHead = () => git(dir, '--git-dir', remote, 'rev-parse', 'refs/heads/feature');
  writeFileSync(join(bin, 'gh'), `#!${process.execPath}
const {execFileSync} = require('node:child_process');
if (process.env.GH_TOKEN !== 'synthetic-hammer' || process.argv.slice(2).join(' ') !== 'api repos/fixture/repo/pulls/42') process.exit(91);
if (process.env.FIXTURE_READ_OUTAGE) process.exit(92);
const head = ref => execFileSync('git', ['--git-dir', ${JSON.stringify(remote)}, 'rev-parse', ref]).toString().trim();
console.log(JSON.stringify({head: {ref: 'feature', sha: process.env.FIXTURE_STALE_HEAD || head('refs/heads/feature'), repo: {full_name: 'fixture/repo'}}, base: {ref: 'main', sha: process.env.FIXTURE_STALE_BASE || head('refs/heads/main')}}));
`, { mode: 0o755 });
  const pushLog = join(dir, 'push-log');
  writeFileSync(join(closer, '.git', 'hooks', 'pre-push'), `#!/bin/sh\nprintf 'push\\n' >> '${pushLog}'\n`, { mode: 0o755 });
  const rendered = join(dir, 'publish.sh');
  writeFileSync(rendered, renderHammerProcedure('hammer-publish', { ROOT_DIR: root, RUN_DIR: dir, HQ_ROOT: dir,
    REPO: repo, PR_NUMBER: '42', PR_URL: '42', REVIEWED_SHA: start, TARGET_REMEDIATION_SHA: start }));
  const run = (command, args, extra = {}) => {
    const result = spawnSync(command, args, { cwd: closer, env: { ...env, ...extra }, encoding: 'utf8', timeout: 20000 });
    assert.ifError(result.error);
    return result;
  };
  const api = extra => run(process.execPath, [join(root, 'bin', 'hammer-api-publish.mjs'), repo, String(identity.prNumber)], extra);
  const direct = (candidate, expected, extra) => run(process.execPath,
    [join(root, 'bin', 'hammer-owned-publication.mjs'), repo, '42', 'head', candidate, 'feature', expected], extra);
  const rebase = (base, extra) => run(process.execPath,
    [join(root, 'bin', 'hammer-owned-publication.mjs'), repo, '42', 'rebase', start, 'fixture-id'],
    { ...extra, HAM_PUBLICATION_BASE: base });
  const phase = extra => run('/bin/bash', ['-c', `
export HAM_COMMIT_PUBLICATION_ONLY=1
HAM_MERGE_LEASE_HELD=1
ham_release_merge_lease() { HAM_MERGE_LEASE_HELD=0; }
if source "$1"; then status=0; else status=$?; fi
printf 'exit=%s outcome=%s held=%s pushed=%s\\n' "$status" "$HAM_PHASE_OUTCOME" "$HAM_MERGE_LEASE_HELD" "$HAM_PUSHED_HEAD"
exit "$status"
`, '_', rendered], extra);
  return { dir, bin, remote, url, author, closer, git, start, commit, remoteHead, pushLog, api, direct, phase, rebase,
    advance: () => { const head = commit(author, 'concurrent-repair'); git(author, 'push', '-q', 'origin', 'feature'); return head; } };
}

const output = result => JSON.parse(result.stdout.split('\n')[0]);

function publicRebaseFixture(t, { allowBuilder = true } = {}) {
  const email = 'builder[bot]@users.noreply.github.com';
  const f = fixture(t, { builderEmail: email });
  const originalBase = f.git(f.author, 'rev-parse', 'main');
  f.git(f.author, 'checkout', 'main');
  const base = f.commit(f.author, 'new-base');
  f.git(f.author, 'push', 'origin', 'main');
  f.git(f.closer, 'fetch', 'origin', 'main');
  const config = join(f.dir, 'config.yaml');
  const denylist = join(f.dir, 'denylist.txt');
  writeFileSync(denylist, 'literal:internal.example.invalid\n');
  writeFileSync(config, JSON.stringify({ version: 1, worker_pool: { public_hygiene: {
    repos: [repo], denylist_path: denylist,
    identities: { hammer: { name: 'Fixture Bot', email: 'fixture[bot]@users.noreply.github.com' },
      ...(allowBuilder && { codex: { name: 'Fixture', email } }) },
  } } }));
  return { f, originalBase, base, extra: { AGENT_OS_CONFIG_PATH: config } };
}

test('public rebase detects a moved base and aborts a non-conflict replay failure', t => {
  const { f, originalBase, base, extra } = publicRebaseFixture(t);
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(f.bin, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args.includes('--onto')) args.splice(args.indexOf('rebase') + 1, 0, '--exec', 'false');
const result = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
process.exit(result.status ?? 99);
`, { mode: 0o755 });
  const moved = f.rebase(originalBase, extra);
  assert.equal(moved.status, 1, moved.stderr);
  assert.match(moved.stderr, /^public-rebase-base-moved:/m);
  const failed = f.rebase(base, extra);
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /execution failed: false/);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start, failed.stderr);
  assert.equal(f.git(f.closer, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(f.closer, '.git', 'rebase-merge')), false);
  assert.equal(f.remoteHead(), f.start);
});

for (const mode of ['forced-timeout', 'graceful-timeout', 'completed-timeout', 'overflow']) {
  test(`public rebase restores a settled ${mode} without stranded locks`, t => {
    const { f, base, extra } = publicRebaseFixture(t);
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const marker = join(f.dir, 'replay-entered');
    const graceful = join(f.dir, 'graceful-cleanup');
    const script = join(f.dir, 'replay.cjs');
    writeFileSync(script, `
const { writeFileSync, rmSync } = require('node:fs');
const locks = ['index', 'HEAD', 'ORIG_HEAD'].map(name => '.git/' + name + '.lock');
for (const lock of locks) writeFileSync(lock, 'owned replay lock');
writeFileSync(${JSON.stringify(marker)}, 'entered');
process.on('SIGTERM', () => {
  if (${mode === 'graceful-timeout'}) {
    for (const lock of locks) rmSync(lock);
    writeFileSync(${JSON.stringify(graceful)}, 'cleaned');
    process.exit(1);
  }
});
if (${mode === 'overflow'}) {
  const chunk = 'x'.repeat(1024 * 1024);
  let count = 0;
  const output = () => {
    while (count++ < 66) if (!process.stdout.write(chunk)) {
      process.stdout.once('drain', output);
      return;
    }
  };
  output();
}
setInterval(() => {}, 1000);
`);
    writeFileSync(join(f.bin, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const replay = args.includes('--onto');
if (replay && ${mode !== 'completed-timeout'}) {
  args.splice(args.indexOf('rebase') + 1, 0, '--exec', ${JSON.stringify(`"${process.execPath}" "${script}"`)});
}
const result = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
if (replay && result.status === 0 && ${mode === 'completed-timeout'}) {
  writeFileSync(${JSON.stringify(marker)}, 'completed');
  setInterval(() => {}, 1000);
} else process.exit(result.status ?? 99);
`, { mode: 0o755 });
    const result = f.rebase(base, { ...extra, HAM_REBASE_CI_DEADLINE: String(Math.ceil(Date.now() / 1000) + 9) });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(existsSync(marker), true, `the replay reached the injected failure\n${result.stderr}`);
    assert.match(result.stderr, mode === 'overflow' ? /maxBuffer exceeded/ : /public-rebase-timeout:.*restored the scratch checkout/);
    assert.doesNotMatch(result.stderr, /public-rebase-cleanup-failed:/);
    assert.equal(existsSync(graceful), mode === 'graceful-timeout', 'TERM grace permits Git-style cleanup');
    assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
    assert.equal(f.git(f.closer, 'status', '--porcelain'), '');
    for (const path of ['rebase-merge', 'rebase-apply', 'index.lock', 'HEAD.lock', 'ORIG_HEAD.lock']) {
      assert.equal(existsSync(join(f.closer, '.git', path)), false, `${path} removed`);
    }
    assert.equal(f.remoteHead(), f.start);
  });
}

test('public rebase preserves pre-existing locks and refuses an expired replay deadline', t => {
  const { f, base, extra } = publicRebaseFixture(t);
  for (const name of ['index', 'HEAD', 'ORIG_HEAD']) {
    const path = join(f.closer, '.git', `${name}.lock`);
    writeFileSync(path, 'foreign lock');
    const result = f.rebase(base, extra);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`already has an ${name} lock`));
    assert.equal(readFileSync(path, 'utf8'), 'foreign lock');
    rmSync(path);
  }
  const expired = f.rebase(base, { ...extra, HAM_REBASE_CI_DEADLINE: '1' });
  assert.equal(expired.status, 1);
  assert.match(expired.stderr, /^public-rebase-deadline-expired:/m);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
  assert.equal(f.remoteHead(), f.start);
});

for (const landed of [false, true]) {
  test(`public rebase ${landed ? 'settles a lost push receipt' : 'restores the checkout for a retry after no push landed'}`, t => {
    const { f, base, extra } = publicRebaseFixture(t);
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const marker = join(f.dir, 'push-attempted');
    writeFileSync(join(f.bin, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const marker = ${JSON.stringify(marker)};
const git = () => spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' }).status ?? 99;
if (args[0] === 'push' && process.env.FIXTURE_LOST_PUSH) {
  if (existsSync(marker)) process.exit(98);
  writeFileSync(marker, 'pushed');
  if (${landed}) {
    if (git() !== 0) process.exit(98);
  }
  console.error('TLS connection timed out');
  process.exit(1);
}
process.exit(git());
`, { mode: 0o755 });
    const first = f.rebase(base, { ...extra, FIXTURE_LOST_PUSH: '1' });
    if (!landed) {
      assert.equal(first.status, 1, first.stderr);
      assert.match(first.stderr, /^public-rebase-push-retryable:/m);
      assert.match(first.stderr, /git push failed \(budget \d+ s\); the expected head is still advertised/);
      assert.match(first.stderr, /TLS connection timed out/);
      assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
      assert.equal(f.git(f.closer, 'status', '--porcelain'), '');
      assert.equal(f.remoteHead(), f.start);
      assert.equal(activeHammerPublication({ rootDir: f.dir, ...identity, headSha: f.start }), null);
    }
    const settled = landed ? first : f.rebase(base, extra);
    assert.equal(settled.status, 0, settled.stderr);
    const { head, route } = output(settled);
    assert.equal(route, 'published');
    assert.equal(f.remoteHead(), head);
    assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), head);
    assert.equal(f.git(f.closer, 'show', '-s', '--format=%an <%ae> %aI', head),
      f.git(f.closer, 'show', '-s', '--format=%an <%ae> %aI', f.start));
    assert.equal(f.git(f.closer, 'show', '-s', '--format=%cn <%ce>', head), 'Fixture Bot <fixture[bot]@users.noreply.github.com>');
    assert.equal(activeHammerPublication({ rootDir: f.dir, ...identity, headSha: head })?.reason,
      'active-closer-published-head');
  });
}

for (const [scenario, status, stdout, stderr] of [
  ['stale lease', 20, '!\tsha:ref\t[rejected] (stale info)', ''],
  ['server-side lease race', 20, '!\tsha:ref\t[remote rejected] (failed to update ref)', ''],
  ['remote rejection', 1, '!\tsha:ref\t[remote rejected] (hook declined)', 'hook declined'],
  ['credential failure', 76, '', 'git-credential-refresh-failed\n'],
]) {
  test(`public rebase restores the checkout and settles a ${scenario}`, t => {
    const { f, base, extra } = publicRebaseFixture(t);
    const preload = join(f.dir, 'transport.mjs');
    const readback = join(f.dir, 'readback');
    const pushStderr = scenario === 'server-side lease race'
      ? `remote: error: cannot lock ref 'refs/heads/feature': is at ${base} but expected ${f.start}\n` : stderr;
    writeFileSync(preload, `
import cp from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const realExec = cp.execFileSync;
cp.execFileSync = (command, args, options) => {
  if (command === 'git' && args[0] === 'push') {
    throw Object.assign(new Error('push refused'), { stdout: ${JSON.stringify(stdout)}, stderr: ${JSON.stringify(pushStderr)} });
  }
  if (command === 'git' && args[0] === 'ls-remote' && args[1] === '--') writeFileSync(${JSON.stringify(readback)}, '');
  return realExec(command, args, options);
};
syncBuiltinESMExports();
`);
    const result = f.rebase(base, { ...extra, NODE_OPTIONS: `--import=${preload}` });
    assert.equal(result.status, status, result.stderr);
    assert.match(result.stderr, status === 20 ? /Git exact-head lease refused publication/ : new RegExp(stderr.trim()));
    assert.doesNotMatch(result.stderr, /public-rebase-push-retryable/);
    assert.equal(existsSync(readback), status === 76);
    assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
    assert.equal(f.git(f.closer, 'status', '--porcelain'), '');
    assert.equal(f.remoteHead(), f.start);
    assert.equal(activeHammerPublication({ rootDir: f.dir, ...identity, headSha: f.start }), null);
  });
}

for (const readback of ['credential failure', 'exhausted deadline', 'exhausted deadline after push credential failure']) {
  test(`public rebase preserves uncertainty after ${readback} during push settlement`, t => {
    const { f, base, extra } = publicRebaseFixture(t);
    const preload = join(f.dir, 'transport.mjs');
    const deadline = Math.ceil(Date.now() / 1000) + 60;
    writeFileSync(preload, `
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const realExec = cp.execFileSync;
const deadlineMs = ${deadline} * 1000;
cp.execFileSync = (command, args, options) => {
  if (command === 'git' && args[0] === 'push') {
    assert.ok(options.timeout > 0 && options.timeout <= deadlineMs - Date.now() + 50);
    if (${readback.startsWith('exhausted deadline')}) Date.now = () => deadlineMs;
    if (${readback.endsWith('push credential failure')}) {
      throw Object.assign(new Error('push credential failure'), { stderr: 'git-credential-refresh-failed\\n' });
    }
    throw Object.assign(new Error('push timed out'), { code: 'ETIMEDOUT' });
  }
  if (command === 'git' && args[0] === 'ls-remote' && args[1] === '--') {
    assert.ok(options.timeout > 0 && options.timeout <= deadlineMs - Date.now() + 50);
    throw Object.assign(new Error('readback credential failure'), { stderr: 'git-credential-refresh-failed\\n' });
  }
  return realExec(command, args, options);
};
syncBuiltinESMExports();
`);
    const result = f.rebase(base, { ...extra, NODE_OPTIONS: `--import=${preload}`, HAM_REBASE_CI_DEADLINE: String(deadline) });
    assert.equal(result.status, readback.includes('credential failure') ? 76 : 1, result.stderr);
    assert.match(result.stderr, /^public rebase publication readback unavailable:/m);
    assert.match(result.stderr, readback === 'credential failure' ? /git-credential-refresh-failed/ : /git ls-remote deadline expired/);
    assert.doesNotMatch(result.stderr, /public-rebase-push-retryable/);
    assert.notEqual(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
    assert.equal(f.remoteHead(), f.start);
    assert.equal(activeHammerPublication({ rootDir: f.dir, ...identity, headSha: f.start })?.reason,
      'closer-publication-unconfirmed');
  });
}

test('public rebase will only receipt porcelain success from an allowed configured destination', t => {
  for (const [helper, confirmed] of [['otherhelper', false], ['workerpush', true]]) {
    const { f, base, extra } = publicRebaseFixture(t);
    if (!confirmed) {
      const config = JSON.parse(readFileSync(extra.AGENT_OS_CONFIG_PATH, 'utf8'));
      config.factory_custody = { excluded_repositories: ['fixture/other'] };
      writeFileSync(extra.AGENT_OS_CONFIG_PATH, JSON.stringify(config));
    }
    const preload = join(f.dir, 'transport.mjs');
    const controller = join(f.dir, 'controller.json');
    const launchRequestId = 'lrq_fixture-rebase', runId = 'wrun_fixture-rebase';
    writeFileSync(controller, JSON.stringify({ ...JSON.parse(readFileSync(controller, 'utf8')),
      schemaVersion: 1, launchRequestId, runId, ...identity }));
    writeFileSync(preload, `
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const realExec = cp.execFileSync;
cp.execFileSync = (command, args, options) => {
  if (command === 'git' && args[1] === 'remote') return Buffer.from('${helper}::git@github.com:fixture/repo.git');
  if (command === 'git' && args[0] === 'push') {
    realExec(command, args, options);
    return Buffer.from('To github.com:fixture/repo.git\\n+\\t' + args.at(-1) + '\\tforced update\\nDone\\n');
  }
  return realExec(command, args, options);
};
syncBuiltinESMExports();
`);
    const result = f.rebase(base, { ...extra, NODE_OPTIONS: `--import=${preload}`, HAM_HQ_ROOT: f.dir,
      HQ_LAUNCH_REQUEST_ID: launchRequestId, AGENT_OS_WORKER_LRQ_ID: launchRequestId,
      LAUNCH_REQUEST_ID: launchRequestId, HQ_WORKER_RUN_ID: runId });
    assert.equal(result.status, confirmed ? 0 : 75, result.stderr);
    const head = confirmed ? output(result).head : f.start;
    if (!confirmed) assert.equal(output(result).phaseOutcome, 'factory-custody-held');
    assert.equal(f.remoteHead(), head);
    const receipt = join(f.dir, 'dispatch', launchRequestId, 'hammer-publications', runId,
      basename(hammerPublicationPath(f.dir, identity)));
    assert.equal(existsSync(receipt), confirmed);
    if (confirmed) assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).publications[0].headSha, head);
  }
});

test('public rebase refuses to publish an author outside the configured bot identities', t => {
  const { f, base, extra } = publicRebaseFixture(t, { allowBuilder: false });
  const result = f.rebase(base, extra);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /requires configured bot attribution/);
  assert.equal(f.remoteHead(), f.start);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
});

test('a refused API publication surfaces only a valid observed SHA without claiming CI validation', () => {
  const source = readFileSync(join(root, 'bin', 'hammer-publish.sh'), 'utf8');
  const stop = source.slice(source.indexOf('  ham_commit_publication_stop() {'), source.indexOf('\n  HAM_API_PUBLISH_RESULT='));
  for (const observedHead of ['b'.repeat(40), '', 'invalid\nHAM-CI-Validated: true']) {
    const result = spawnSync('/bin/bash', ['-c', `${stop}\nif ham_commit_publication_stop "$1"; then exit 91; else exit $?; fi`,
      '_', JSON.stringify({ phaseOutcome: 'source-publication-refused', observedHead })], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1, result.stderr);
    if (observedHead === 'b'.repeat(40)) {
      assert.match(result.stderr, new RegExp(`HAM-Observed-Head: ${observedHead}`));
      assert.match(result.stderr, /HAM-CI-Validated: false/);
    } else assert.doesNotMatch(result.stderr, /HAM-Observed-Head:|HAM-CI-Validated: true/);
  }
});

test('commit publication preserves custody as a hold and releases the merge lease', () => {
  const source = readFileSync(join(root, 'bin', 'hammer-publish.sh'), 'utf8');
  const stop = source.slice(source.indexOf('  ham_commit_publication_stop() {'), source.indexOf('\n  HAM_API_PUBLISH_RESULT='));
  const result = spawnSync('/bin/bash', ['-c', `${stop}
ham_release_merge_lease() { echo lease-released; }
ham_commit_publication_stop "$1"; status=$?
printf '%s\\n' "$HAM_PHASE_OUTCOME"
exit "$status"`, '_', JSON.stringify({ phaseOutcome: 'factory-custody-held', reason: 'custody-excluded' })],
  { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 75, result.stderr);
  assert.equal(result.stdout, 'lease-released\nfactory-custody-held\n');
  assert.match(result.stderr, /local commits retained.*custody-excluded/);
});

test('stale A cannot replace descendant B through API fallback or a direct exact lease', t => {
  const f = fixture(t);
  const moved = f.advance();
  assert.equal(f.git(f.closer, 'rev-parse', 'refs/remotes/origin/feature'), f.start);
  const phase = f.phase();
  assert.equal(phase.status, 20, phase.stderr);
  assert.equal(output(phase).route, 'refused');
  assert.equal(output(phase).fallbackHead, undefined);
  assert.match(phase.stdout, /exit=20 outcome=head-changed held=0 pushed=$/m);
  // A direct caller already knows B and leases on B. The independent DAG check must refuse.
  const direct = f.direct(f.start, moved);
  assert.equal(direct.status, 20, direct.stderr);
  assert.equal(output(direct).phaseOutcome, 'head-changed');
  assert.equal(f.remoteHead(), moved);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), f.start);
  assert.equal(existsSync(f.pushLog), false);
  assert.equal(activeHammerPublication({ rootDir: f.dir, ...identity, headSha: moved }), null);
});

test('exact replay is publishable, repeated publication is a no-op, and unreadable or unbound sources refuse', t => {
  const f = fixture(t);
  f.git(f.author, 'checkout', '-q', 'main');
  const base = f.commit(f.author, 'new-base');
  f.git(f.author, 'push', '-q', 'origin', 'main');
  f.git(f.closer, 'fetch', '-q', 'origin');
  f.git(f.closer, 'rebase', 'origin/main');
  const candidate = f.git(f.closer, 'rev-parse', 'HEAD');
  assert.notEqual(candidate, f.start);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD^'), base);
  assert.deepEqual(output(f.api()), { route: 'git-fallback', branch: 'feature', fallbackHead: f.start, localHead: candidate, previousHead: f.start });
  for (const captured of ['', 'invalid', 'a'.repeat(40)]) {
    const result = output(f.direct(candidate, f.start, { HAM_BASE_HEAD: captured }));
    assert.equal(result.phaseOutcome, captured === 'a'.repeat(40) ? 'head-changed' : 'source-publication-refused');
    assert.equal(result.route, 'refused');
  }
  for (const env of [{ FIXTURE_READ_OUTAGE: '1' }, { HAM_CONTROLLER_TOKEN: '' }, { HAMMER_LACEY_GH_TOKEN: '' }, { HAM_BASE_HEAD: '' }]) {
    assert.equal(output(f.direct(candidate, f.start, env)).route, 'refused');
    assert.equal(f.remoteHead(), f.start);
    assert.equal(existsSync(f.pushLog), false);
  }
  f.git(f.closer, 'remote', 'set-url', 'origin', join(f.dir, 'unreadable.git'));
  assert.equal(output(f.direct(candidate, f.start)).phaseOutcome, 'source-publication-refused');
  f.git(f.closer, 'remote', 'set-url', 'origin', f.url);
  const published = f.direct(candidate, f.start);
  assert.equal(published.status, 0, published.stderr);
  assert.equal(output(published).route, 'published');
  assert.equal(f.remoteHead(), candidate);
  rmSync(f.pushLog);
  assert.deepEqual(output(f.direct(candidate, f.start)), { route: 'unchanged', head: candidate, previousHead: candidate });
  assert.equal(output(f.api()).route, 'unchanged');
  assert.equal(existsSync(f.pushLog), false);
});

test('a stale PR base SHA cannot prevent exact replay onto the live base branch', t => {
  const f = fixture(t);
  const staleBase = f.git(f.author, 'rev-parse', 'main');
  f.git(f.author, 'checkout', '-q', 'main');
  f.commit(f.author, 'new-base');
  f.git(f.author, 'push', '-q', 'origin', 'main');
  f.git(f.closer, 'fetch', '-q', 'origin');
  f.git(f.closer, 'rebase', 'origin/main');
  const candidate = f.git(f.closer, 'rev-parse', 'HEAD');
  const published = f.direct(candidate, f.start, { FIXTURE_STALE_BASE: staleBase });
  assert.equal(published.status, 0, published.stdout + published.stderr);
  assert.equal(output(published).route, 'published');
  assert.equal(f.remoteHead(), candidate);
});

for (const conflict of [false, true]) {
  test(`${conflict ? 'conflict repair' : 'local rebase'} plus a new commit refuses publication`, t => {
    const f = fixture(t);
    f.git(f.author, 'checkout', '-q', 'main');
    if (conflict) {
      writeFileSync(join(f.author, 'original'), 'base-side conflicting addition\n');
      f.git(f.author, 'add', 'original');
      f.git(f.author, 'commit', '-qm', 'conflicting base');
    } else f.commit(f.author, 'new-base');
    f.git(f.author, 'push', '-q', 'origin', 'main');
    f.git(f.closer, 'fetch', '-q', 'origin');
    if (conflict) {
      assert.throws(() => f.git(f.closer, 'rebase', 'origin/main'));
      writeFileSync(join(f.closer, 'original'), 'resolved both sides\n');
      f.git(f.closer, 'add', 'original');
      f.git(f.closer, '-c', 'core.editor=true', 'rebase', '--continue');
      const repaired = f.git(f.closer, 'rev-parse', 'HEAD');
      writeFileSync(join(f.dir, 'conflict-repair-publish.env'),
        `source=${f.start}\nhead=${repaired}\nbranch=feature\n`);
      assert.equal(output(f.api({ HAM_CLOSE_REBASE_HEAD: repaired })).route, 'git-fallback',
        'the validated repaired head uses the source-bound Git lease');
      assert.equal(output(f.api({ HAM_CLOSE_REBASE_HEAD: f.start })).phaseOutcome, 'head-changed',
        'publication cannot swap in a different checkout after validation');
    } else f.git(f.closer, 'rebase', 'origin/main');
    const candidate = f.commit(f.closer, 'follow-up-remediation');
    for (const result of [output(f.api()), output(f.direct(candidate, f.start))]) {
      assert.equal(result.route, 'refused');
      assert.equal(result.phaseOutcome, 'rewrite-requires-native-publication');
    }
    assert.equal(f.remoteHead(), f.start);
    assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), candidate);
    assert.equal(existsSync(f.pushLog), false);
  });
}

test('a pre-mutation fallback cannot repin after the source moves', t => {
  const f = fixture(t);
  f.commit(f.closer, 'original', 'first local edit');
  const candidate = f.commit(f.closer, 'original', 'second local edit');
  const fallback = output(f.api());
  assert.equal(fallback.route, 'git-fallback');
  const moved = f.advance();
  for (const env of [{}, { FIXTURE_STALE_HEAD: f.start }]) {
    const direct = f.direct(candidate, fallback.fallbackHead, env);
    assert.equal(direct.status, 20, direct.stderr);
    assert.equal(output(direct).phaseOutcome, 'head-changed');
  }
  assert.equal(f.remoteHead(), moved);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), candidate);
  assert.equal(existsSync(f.pushLog), false);
});


test('the physical lease refuses movement after the direct publisher verifies the source', t => {
  const f = fixture(t);
  const candidate = f.commit(f.closer, 'original', 'local edit');
  const moved = f.commit(f.author, 'late-author-edit');
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(f.bin, 'git'), `#!${process.execPath}
const {spawnSync, execFileSync} = require('node:child_process');
const args = process.argv.slice(2);
const realGit = ${JSON.stringify(realGit)};
if (args[0] === 'push') execFileSync(realGit, ['-C', ${JSON.stringify(f.author)}, 'push', 'origin', 'feature']);
process.exit(spawnSync(realGit, args, {stdio: 'inherit'}).status);
`, { mode: 0o755 });
  const result = f.direct(candidate, f.start);
  assert.equal(result.status, 20, result.stdout + result.stderr);
  assert.equal(output(result).phaseOutcome, 'head-changed');
  assert.equal(f.remoteHead(), moved);
  assert.equal(f.git(f.closer, 'rev-parse', 'HEAD'), candidate);
  assert.equal(activeHammerPublication({ rootDir: f.dir, ...identity, headSha: moved }), null);
});
