import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import { allowFixtureCustody } from './helpers/local-github-remote.mjs';
import assert from 'node:assert/strict';
import { withoutConfigSchemaDiagnostics } from './helpers/config-schema-diagnostic.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { meteredExecFile, meteredExecFileSync } from '../src/metered-gh.mjs';
import { execGhWithRetry } from '../src/gh-cli.mjs';
import { hammerTokenSession, withHammerToken, withHammerTokenSync } from '../src/hammer-token.mjs';
import { githubCredential, githubBudgetKey, markGitHubRateLimited, withGitHubBudgetScope } from '../src/rate-limit-throttle.mjs';
import { assertProducerContract, recordedFixture, fixtureProvenance } from './helpers/recorded-producer-fixtures.mjs';

const expired = 'synthetic-expired-token';
const fresh = 'synthetic-token';
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
// Python shlex.quote, as the launch refresh command quotes each exported value.
const shlexQuote = value => /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
// Explicit consumer mutations/compatibility cases for aliases, expiry and shell
// quoting. The shared happy-path refresh below uses recorded producer bytes.
const exportLines = (entitled, token, { expiresAt = new Date(Date.now() + 60_000).toISOString(), ...overrides } = {}) =>
  Object.entries({ [entitled]: token, GH_TOKEN: token, GITHUB_TOKEN: token,
    [`${entitled}_EXPIRES_AT`]: expiresAt, GH_TOKEN_EXPIRES_AT: expiresAt, ...overrides })
    .map(([key, value]) => `export ${key}=${shlexQuote(value)}\n`).join('');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-token-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Extensionless fake executables must not inherit a temporary parent's ESM mode.
  writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}\n');
  const refreshes = join(dir, 'refreshes');
  const command = join(dir, 'refresh.cjs');
  writeFileSync(command, `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(refreshes)}, 'refresh\\n');
process.stderr.write(${JSON.stringify(fresh)});
process.stdout.write(${JSON.stringify(recordedFixture('github-token-refresh'))});
`);
  const env = { PATH: dir, HOME: dir, HAM_ROOT_DIR: dir, HAMMER_LACEY_GH_TOKEN: expired,
    GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json'),
    HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: `${quote(process.execPath)} ${quote(command)}` };
  return { dir, env, refreshes, count: () => readFileSync(refreshes, 'utf8').trim().split('\n').length };
}
const rejected = () => Object.assign(new Error('gh: Bad credentials (HTTP 401)'), { stderr: 'Bad credentials', code: 1 });

for (const mode of ['async', 'sync']) test(`${mode}: an unknown custody scope survives a credential retry`, async t => {
  const f = fixture(t);
  const config = join(f.dir, 'config.yaml');
  const custodyEnv = { AGENT_OS_CONFIG_PATH: config, AGENT_OS_DEPLOY_CHECKOUT: f.dir };
  const prior = Object.fromEntries(Object.keys(custodyEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, custodyEnv);
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  writeFileSync(config, 'version: 1\nfactory_custody: [');
  allowFixtureCustody(f.dir);
  let calls = 0;
  const execute = () => {
    assert.equal(++calls, 1, 'policy must run again before a retry can send');
    writeFileSync(config, 'version: 1\n');
    writeFileSync(join(f.dir, 'modules/worker-pool/bin/hq'), '#!/bin/sh\nexit 75\n');
    throw rejected();
  };
  const args = ['api', '--method', 'POST', 'repos/fixture/repo/issues/42/comments'];
  await assert.rejects(async () => mode === 'async'
    ? meteredExecFile(execute, 'gh', args, { env: f.env, hammerToken: true })
    : meteredExecFileSync(execute, 'gh', args, { env: f.env, hammerToken: true }), {
    code: 'FACTORY_CUSTODY_HELD',
    factoryCustody: { surface: 'review-service-gh', repository: 'fixture/repo', generation: null,
      reason: 'custody-config-unavailable' },
  });
  assert.equal(calls, 1);
  assert.equal(f.count(), 2);
});

test('a metered hammer write can decline auth replay and still redact errors', async t => {
  const f = fixture(t);
  allowFixtureCustody(f.dir);
  f.env.AGENT_OS_DEPLOY_CHECKOUT = f.dir;
  let calls = 0;
  await assert.rejects(meteredExecFile(async (_command, _args, options) => {
    calls += 1;
    assert.equal(options.env.GH_TOKEN, fresh);
    throw Object.assign(rejected(), { stdout: fresh });
  }, 'gh', ['api', '--method', 'POST', 'repos/fixture/repo/issues/42/comments'], {
    env: f.env, hammerToken: true, retryAuthFailure: false,
  }), { code: 1, stdout: '[redacted]' });
  assert.equal(calls, 1);
  assert.equal(f.count(), 1);
});

function checkRecordedRefresh(t, output) {
  assertProducerContract('github-token-refresh', () => {
    const f = fixture(t);
    delete f.env.HAMMER_LACEY_GH_TOKEN;
    writeFileSync(join(f.dir, 'refresh.cjs'), `process.stdout.write(${JSON.stringify(output)});`);
    const session = hammerTokenSession({ env: f.env });
    const prepared = session.prepare();
    assert.equal(prepared.env.GH_TOKEN, fresh);
    assert.equal(prepared.env.GITHUB_TOKEN, fresh);
    assert.equal(session.redact(fresh), '[redacted]');
  });
}

test('parses the recorded hq github-token refresh export lines and redacts the token', t => {
  checkRecordedRefresh(t, recordedFixture('github-token-refresh'));
});

test('negative recorded refresh mutation fails with producer/version and no token output', t => {
  const output = recordedFixture('github-token-refresh').replaceAll('export ', 'invalid ');
  assert.throws(() => checkRecordedRefresh(t, output), error => {
    assert.equal(error.message, `github-token-refresh contract ${fixtureProvenance.recorded.producers['github-token-refresh'].contractVersion}: recorded producer fixture drift`);
    assert.doesNotMatch(error.stack, /synthetic-token/);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('dedicated refresh-only entitlement takes precedence over legacy static and refresh credentials', t => {
  const f = fixture(t);
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  f.env.MERGE_AGENT_GH_TOKEN = 'synthetic-legacy-token';
  f.env.MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND = 'exit 99';
  const session = hammerTokenSession({ env: f.env });
  assert.equal(session.prepare().env.GH_TOKEN, fresh);
  assert.equal(f.count(), 1);
  delete f.env.MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND;
  assert.equal(hammerTokenSession({ env: f.env }).prepare().env.GH_TOKEN, fresh);
  assert.equal(f.count(), 2);
});

test('binary redaction preserves invalid UTF-8 around repeated secrets and in errors', t => {
  const f = fixture(t);
  const session = hammerTokenSession({ env: f.env });
  session.prepare();
  const bytes = Buffer.from([0xff, 0xfe, 0, 0x80, 0xc3]);
  assert.deepEqual(session.redact(bytes), bytes);
  const input = Buffer.concat([bytes, Buffer.from(expired), bytes, Buffer.from(fresh), Buffer.from(fresh), bytes]);
  const expected = Buffer.concat([bytes, Buffer.from('[redacted]'), bytes, Buffer.from('[redacted][redacted]'), bytes]);
  assert.deepEqual(session.redact(input), expected);
  const error = Object.assign(new Error('permission denied'), { stdout: input, stderr: bytes, output: [null, input, bytes] });
  assert.throws(() => session.retry(error), actual => {
    assert.deepEqual(actual.stdout, expected);
    assert.deepEqual(actual.stderr, bytes);
    assert.deepEqual(actual.output, [null, expected, bytes]);
    return true;
  });
});

test('metered CLI removes cancellation listeners after both authentication attempts', t => {
  const f = fixture(t);
  const calls = join(f.dir, 'calls');
  const preload = join(f.dir, 'listeners.cjs');
  writeFileSync(preload, `const assert = require('node:assert/strict');
const before = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
process.on('exit', () => {
  assert.deepEqual(['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal)), before);
});
`);
  writeFileSync(join(f.dir, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const retried = fs.existsSync(${JSON.stringify(calls)});
fs.appendFileSync(${JSON.stringify(calls)}, 'call\\n');
if (!retried) { process.stderr.write('HTTP 401 Bad credentials'); process.exit(1); }
process.stdout.write('retried');
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['--require', preload, resolve('bin/metered-gh.mjs'), 'exec-hammer', 'api', 'fixture'], {
    env: f.env, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'retried');
  assert.equal(readFileSync(calls, 'utf8'), 'call\ncall\n');
  assert.equal(f.count(), 2);
});

test('cross-user dispute refreshes before sudo and strips command environment even with env retention', t => {
  const f = fixture(t);
  f.env.HAM_NODE_BIN = process.execPath;
  f.env.MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND = 'exit 99';
  f.env.HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND = 'exit 98';
  writeFileSync(join(f.dir, 'sudo'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 4), ['-A', '-H', '-u', 'fixture-owner']);
assert.ok(!args.some(arg => arg.startsWith('--preserve-env')));
const result = spawnSync('/usr/bin/env', args.slice(5), { env: process.env, stdio: 'inherit' });
process.exit(result.status ?? 99);
`, { mode: 0o755 });
  const source = readFileSync(resolve('templates/hammer-prompt.md'), 'utf8');
  const setup = source.slice(source.indexOf('HAM_DISPUTE_RUN=()'), source.indexOf('DISPUTED_HEAD=$'))
    .replace('"$(id -un)"', '"fixture-worker"').replaceAll('<<ROOT_DIR>>', resolve('.'));
  const verify = `const assert = require('node:assert/strict');
assert.equal(process.env.GH_TOKEN, ${JSON.stringify(fresh)});
assert.equal(process.env.GITHUB_TOKEN, ${JSON.stringify(fresh)});
for (const key of ['HAMMER_LACEY_GH_TOKEN', 'MERGE_AGENT_GH_TOKEN', 'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND', 'MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND', 'HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND']) assert.equal(process.env[key], undefined);
process.stdout.write('owner received static credential');`;
  const run = `HAM_DISPUTE_OWNER=fixture-owner\n${setup}\n"\${HAM_DISPUTE_RUN[@]}" "$HAM_NODE_BIN" -e ${quote(verify)}`;
  const result = spawnSync('/bin/bash', ['-c', run], { env: f.env, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'owner received static credential');
  assert.equal(f.count(), 1);

  // Without a held token a failed refresh still stops before crossing users.
  const failed = spawnSync('/bin/bash', ['-c', run], {
    env: { ...f.env, HAMMER_LACEY_GH_TOKEN: '', HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: 'exit 1' }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
});

test('shell credential guards admit refresh-only entitlements and reject ambient credentials', () => {
  for (const [file, expectedCount] of [['bin/hammer-publish.sh', 2], ['bin/hammer-verify-head.sh', 1]]) {
    const source = readFileSync(resolve(file), 'utf8');
    const guards = [...source.matchAll(/if (\[ -z [^\n]+); then\n\s+echo "HAM hard-blocker: no entitled hammer token/g)];
    assert.equal(guards.length, expectedCount, file);
    for (const [, condition] of guards) {
      for (const variable of ['HAMMER_LACEY_GH_TOKEN', 'MERGE_AGENT_GH_TOKEN',
        'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND', 'MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND',
        'HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND', 'missing']) {
        const env = { GH_TOKEN: 'synthetic-ambient', GITHUB_TOKEN: 'synthetic-ambient' };
        if (variable !== 'missing') env[variable] = 'synthetic-entitlement';
        const result = spawnSync('/bin/bash', ['-c', `if ${condition}; then exit 1; fi`], { env, timeout: 5000 });
        assert.equal(result.status, variable === 'missing' ? 1 : 0, `${file}: ${variable}`);
      }
    }
  }
});

test('context metadata refreshes and retries entitled credentials before HAM_ROOT_DIR is exported', t => {
  const f = fixture(t);
  delete f.env.HAM_ROOT_DIR;
  f.env.GH_TOKEN = 'synthetic-ambient-token';
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const requests = join(f.dir, 'requests.jsonl');
  const rejectedOnce = join(f.dir, 'rejected-once');
  writeFileSync(join(f.dir, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const path = process.argv[3];
fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify(path) + '\\n');
if (process.env.GH_TOKEN !== ${JSON.stringify(fresh)}) {
  process.stderr.write('Bad credentials (HTTP 401)'); process.exit(1);
}
if (path === 'repos/fixture/repo/pulls/42' && !fs.existsSync(${JSON.stringify(rejectedOnce)})) {
  fs.writeFileSync(${JSON.stringify(rejectedOnce)}, '');
  process.stderr.write('Bad credentials (HTTP 401)'); process.exit(1);
}
if (path.includes('/reviews?') || path.includes('/statuses?')) console.log('[]');
else if (path.includes('/check-runs?')) console.log('{"check_runs":[]}');
else if (path.includes('/protection')) console.log('{}');
else console.log(JSON.stringify({state:'open',head:{sha:'${head}'},base:{sha:'${base}',ref:'main'}}));
`, { mode: 0o755 });
  const state = join(f.dir, 'state.json');
  writeFileSync(state, '{}');
  const result = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main',
    resolve('bin/hammer-context.mjs'), 'fixture/repo', '42', '--state-file', state], {
    env: f.env, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  const snapshot = JSON.parse(result.stdout);
  assert.equal(snapshot.head, head);
  const calls = readFileSync(requests, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.filter(path => path === 'repos/fixture/repo/pulls/42').length, 2);
  assert.equal(f.count(), calls.length, 'every call, including the forced retry, refreshes the entitlement');
});

for (const mode of ['async', 'sync', 'spawn']) {
  test(`${mode}: refresh an aged launch token before each GitHub call and once more after 401`, async t => {
    const f = fixture(t);
    let calls = 0;
    const execute = (_command, _args, options) => {
      calls++;
      assert.equal(options.env.GH_TOKEN, fresh);
      assert.equal(options.env.GITHUB_TOKEN, fresh);
      assert.equal(options.credentialEnv, undefined);
      if (calls === 1) {
        if (mode === 'spawn') return { status: 1, stderr: 'HTTP/2.0 401 Unauthorized', stdout: expired };
        throw rejected();
      }
      return mode === 'sync' ? 'ok' : { status: 0, stdout: 'ok', stderr: '' };
    };
    const run = () => mode === 'async'
      ? meteredExecFile(async (...args) => execute(...args), 'gh', ['api', 'fixture'], { env: f.env })
      : meteredExecFileSync(execute, 'gh', ['api', 'fixture'], { env: f.env });
    const result = await run();
    assert.equal(mode === 'sync' ? result : result.stdout, 'ok');
    assert.equal(calls, 2);
    assert.equal(f.count(), 2, 'one pre-call refresh and exactly one refresh after rejection');
    // A later call cannot reuse the token captured before a CI wait.
    await run();
    assert.equal(f.count(), 3);
  });

  test(`${mode}: second rejection stops with the refresh outcome`, async t => {
    const f = fixture(t);
    let calls = 0;
    const execute = () => {
      calls++;
      if (mode === 'spawn') return { status: 1, stderr: 'Bad credentials', stdout: fresh };
      throw rejected();
    };
    const run = () => mode === 'async'
      ? meteredExecFile(async () => execute(), 'gh', ['api', 'fixture'], { env: f.env })
      : meteredExecFileSync(execute, 'gh', ['api', 'fixture'], { env: f.env });
    await assert.rejects(async () => run(), error => {
      assert.equal(error.hammerAuthHandled, true);
      assert.match(error.message, /refresh succeeded, but GitHub rejected the retried call/);
      assert.doesNotMatch(error.stderr, new RegExp(`${expired}|${fresh}`));
      return true;
    });
    assert.equal(calls, 2);
    assert.equal(f.count(), 2);
  });
}

test('without a refresh command the entitled variable is used unchanged', async () => {
  const env = { HAM_ROOT_DIR: '/synthetic/closer', HAMMER_LACEY_GH_TOKEN: expired, GH_TOKEN: 'synthetic-other-token' };
  const result = await meteredExecFile(async (_command, _args, options) => {
    assert.equal(options.env.GH_TOKEN, expired);
    assert.equal(options.env.GITHUB_TOKEN, expired);
    return { stdout: 'ok' };
  }, 'gh', ['api', 'fixture'], { env });
  assert.equal(result.stdout, 'ok');
});

test('legacy variable command wins over the launch fallback; dedicated identity wins over legacy', t => {
  const f = fixture(t);
  const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  const env = { ...f.env, HAMMER_LACEY_GH_TOKEN: '', MERGE_AGENT_GH_TOKEN: expired,
    MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND: command,
    HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND: 'exit 99' };
  assert.equal(hammerTokenSession({ env }).prepare().env.GH_TOKEN, fresh);
  env.HAMMER_LACEY_GH_TOKEN = expired;
  env.MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND = 'exit 99';
  assert.equal(hammerTokenSession({ env }).prepare().env.GH_TOKEN, fresh);
  delete env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  env.HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND = command;
  assert.equal(hammerTokenSession({ env }).prepare().env.GH_TOKEN, fresh);
});

test('credentialEnv survives gh-cli allowlisting without falling through to watcher broker refresh', async t => {
  const f = fixture(t);
  let calls = 0;
  await assert.rejects(execGhWithRetry({ env: f.env, args: ['api', 'fixture'],
    execFileImpl: async (_command, _args, options) => {
      calls++;
      assert.equal(options.env.GH_TOKEN, fresh);
      throw rejected();
    },
    refreshGhAuthImpl: () => assert.fail('closer must never use the watcher broker'),
  }), /refresh succeeded, but GitHub rejected/);
  assert.equal(calls, 2);
  assert.equal(f.count(), 2);
});

for (const command of ['exit 1', "printf ''", "printf 'invalid output'"]) {
  test(`failed refresh without a held token fails before GitHub: ${command}`, async () => {
    await assert.rejects(meteredExecFile(async () => assert.fail('no GitHub call'), 'gh', ['api', 'fixture'], {
      env: { HAM_ROOT_DIR: '/synthetic/closer', HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: command },
    }), /refresh failed/);
  });
}

test('export-line output with a single-quoted value yields the entitled token', () => {
  const token = 'synthetic~quoted~token';
  const other = "synthetic'other";
  const output = exportLines('HAMMER_LACEY_GH_TOKEN', token, { GH_TOKEN: 'synthetic-generic-token', GITHUB_TOKEN: other });
  assert.match(output, /^export HAMMER_LACEY_GH_TOKEN='synthetic~quoted~token'$/m);
  assert.match(output, /^export GITHUB_TOKEN='synthetic'"'"'other'$/m);
  const session = hammerTokenSession({ env: { HAM_ROOT_DIR: '/synthetic/closer',
    HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: `printf %s ${quote(output)}` } });
  assert.equal(session.prepare().env.GH_TOKEN, token);
  // Every minted value is redacted, not only the selected one.
  assert.equal(session.redact(`${token} synthetic-generic-token ${other}`), '[redacted] [redacted] [redacted]');
});

test('export-line output without the session variable falls back to GH_TOKEN', () => {
  const output = exportLines('SYNTHETIC_ENTITLED_GH_TOKEN', fresh);
  for (const env of [{ MERGE_AGENT_GH_TOKEN: expired }, {}]) {
    const session = hammerTokenSession({ hammerToken: true, env: { ...env, HAM_ROOT_DIR: '/synthetic/closer',
      HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND: `printf %s ${quote(output)}` } });
    assert.equal(session.prepare().env.GH_TOKEN, fresh);
  }
});

test('a bare token line is still accepted', () => {
  for (const output of [fresh, `${fresh}\n`, `\n${fresh}\r\n`]) {
    const session = hammerTokenSession({ env: { HAM_ROOT_DIR: '/synthetic/closer',
      HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: `printf %s ${quote(output)}` } });
    assert.equal(session.prepare().env.GH_TOKEN, fresh);
  }
});

const secret = 'synthetic-leaked-value';
for (const output of [
  `GH_TOKEN=${secret}`,
  `export GH_TOKEN="${secret}"`,
  `export GH_TOKEN=$(printf ${secret})`,
  `export GH_TOKEN=${secret} extra`,
  `export GH_TOKEN=''`,
  `export GH_TOKEN='${secret}`,
  `export GH_TOKEN='${secret} ${secret}'`,
  `export GH_TOKEN_EXPIRES_AT=${secret}`,
  `export GH_TOKEN=${secret}\nnot an export line`,
  `${secret}\n${secret}`,
  `'${secret}'`,
]) {
  test(`garbage refresh output is rejected without leaking it: ${JSON.stringify(output.replaceAll(secret, 'S'))}`, () => {
    const session = hammerTokenSession({ env: { HAM_ROOT_DIR: '/synthetic/closer',
      HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: `printf %s ${quote(output)}` } });
    assert.throws(() => session.prepare(), error => {
      assert.match(error.message, /refresh failed \(empty or invalid output\)/);
      assert.doesNotMatch(`${error.message}\n${error.stderr}\n${error.stack}`, new RegExp(secret));
      return true;
    });
  });
}

// Each case runs in a fresh process to isolate the warning suppression state.
function runSessions(env, script) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { meteredExecFile } from ${JSON.stringify(new URL('../src/metered-gh.mjs', import.meta.url).href)};
    const expired = ${JSON.stringify(expired)}, fresh = ${JSON.stringify(fresh)};
    ${script}`], { env, encoding: 'utf8', timeout: 10000 });
}

for (const mode of ['async', 'sync', 'spawn']) {
  for (const variable of ['HAMMER_LACEY_GH_TOKEN', 'MERGE_AGENT_GH_TOKEN', 'HQ_ENTITLEMENT_GH_TOKEN']) {
    for (const initialToken of [undefined, expired]) {
      test(`${mode}: ${variable} retains a refreshed token across calls with ${initialToken ? 'an expired launch token' : 'no launch token'}`, async t => {
        const f = fixture(t);
        const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
        delete f.env.HAMMER_LACEY_GH_TOKEN;
        delete f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
        // Fail the same command on later calls without changing its identity.
        f.env[`${variable}_REFRESH_COMMAND`] = `if [ -f ${quote(f.refreshes)} ]; then exit 1; fi; ${command}`;
        if (initialToken) f.env[variable === 'HQ_ENTITLEMENT_GH_TOKEN' ? 'GH_TOKEN' : variable] = initialToken;
        const execute = (_command, _args, active) => {
          assert.equal(active.env.GH_TOKEN, fresh);
          assert.equal(active.env.GITHUB_TOKEN, fresh);
          return mode === 'sync' ? fresh : { status: 0, stdout: fresh, stderr: '' };
        };
        // Also cover allowlisted child environments rebuilt for every call.
        const run = () => {
          const options = { credentialEnv: f.env, env: { PATH: f.dir }, hammerToken: true };
          return mode === 'async'
            ? meteredExecFile(async (...args) => execute(...args), 'gh', ['api', 'fixture'], options)
            : meteredExecFileSync(execute, 'gh', ['api', 'fixture'], options);
        };
        for (let call = 0; call < 2; call++) {
          const result = await run();
          assert.equal(mode === 'sync' ? result : result.stdout, '[redacted]');
        }
        assert.equal(f.count(), 1);
        assert.notEqual(f.env[variable], fresh, 'do not replace launch credentials');
      });
    }
  }

  for (const expiryVariable of ['HAMMER_LACEY_GH_TOKEN_EXPIRES_AT', 'GH_TOKEN_EXPIRES_AT']) {
    test(`${mode}: refreshed ${expiryVariable} skips later calls but a 401 still forces refresh`, async t => {
      const f = fixture(t);
      delete f.env.HAMMER_LACEY_GH_TOKEN;
      const other = "synthetic'other";
      const output = `export HAMMER_LACEY_GH_TOKEN=${fresh}\nexport GITHUB_TOKEN=${shlexQuote(other)}\nexport ${expiryVariable}=${new Date(Date.now() + 60 * 60_000).toISOString()}\n`;
      writeFileSync(join(f.dir, 'refresh.cjs'), `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(f.refreshes)}, 'refresh\\n');
process.stdout.write(${JSON.stringify(output)});
`);
      let rejectNext = false;
      let calls = 0;
      const execute = (_command, _args, active) => {
        calls++;
        assert.equal(active.env.GH_TOKEN, fresh);
        if (rejectNext) {
          rejectNext = false;
          if (mode === 'spawn') return { status: 1, stderr: 'HTTP 401 Bad credentials' };
          throw rejected();
        }
        return mode === 'sync' ? `${fresh} ${other}` : { status: 0, stdout: `${fresh} ${other}`, stderr: '' };
      };
      const run = () => mode === 'async'
        ? meteredExecFile(async (...args) => execute(...args), 'gh', ['api', 'fixture'], { env: f.env })
        : meteredExecFileSync(execute, 'gh', ['api', 'fixture'], { env: f.env });
      for (let call = 0; call < 2; call++) {
        const result = await run();
        assert.equal(mode === 'sync' ? result : result.stdout, '[redacted] [redacted]');
      }
      assert.equal(f.count(), 1, 'cached expiry skips the second proactive refresh');
      rejectNext = true;
      await run();
      assert.equal(f.count(), 2, '401 forces refresh despite the cached expiry');
      assert.equal(calls, 4);
    });
  }
}

test('cached refreshed credentials do not cross environments or changed launch identities', t => {
  const f = fixture(t);
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = `if [ -f ${quote(f.refreshes)} ]; then exit 1; fi; ${command}`;
  assert.equal(hammerTokenSession({ env: f.env }).prepare().env.GH_TOKEN, fresh);
  assert.throws(() => hammerTokenSession({ env: { ...f.env } }).prepare(), /refresh failed/);
  f.env.HAMMER_LACEY_GH_TOKEN = 'synthetic-replacement-token';
  assert.equal(hammerTokenSession({ env: f.env }).prepare().env.GH_TOKEN, 'synthetic-replacement-token');
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  f.env.MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  delete f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  assert.throws(() => hammerTokenSession({ env: f.env }).prepare(), /refresh failed/);
});

test('default process credentials retain refresh-only tokens across metered calls', t => {
  const f = fixture(t);
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = `if [ -f ${quote(f.refreshes)} ]; then exit 1; fi; ${command}`;
  const result = runSessions(f.env, `
    for (let call = 0; call < 2; call++) {
      const out = await meteredExecFile(async (_command, _args, active) => {
        if (active.env.GH_TOKEN !== fresh) throw new Error('wrong credential');
        return { stdout: active.env.GH_TOKEN };
      }, 'gh', ['api', 'fixture']);
      if (out.stdout !== '[redacted]') throw new Error('credential was not redacted');
      if (process.env.HAMMER_LACEY_GH_TOKEN) throw new Error('launch environment was mutated');
    }`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.count(), 1);
  assert.equal(result.stderr.match(/proactive entitled token refresh/g).length, 1);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${expired}|${fresh}`));
});

test('refresh without expiry does not reuse the launch token expiry across calls', async t => {
  const f = fixture(t);
  f.env.HAMMER_LACEY_GH_TOKEN_EXPIRES_AT = new Date(Date.now() + 60 * 60_000).toISOString();
  writeFileSync(join(f.dir, 'refresh.cjs'), `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(f.refreshes)}, 'refresh\\n');
process.stdout.write(${JSON.stringify(fresh)});
`);
  let calls = 0;
  const execute = async (_command, _args, active) => {
    if (++calls === 1) throw rejected();
    assert.equal(active.env.GH_TOKEN, fresh);
    return { stdout: 'ok' };
  };
  await meteredExecFile(execute, 'gh', ['api', 'fixture'], { env: f.env });
  await meteredExecFile(execute, 'gh', ['api', 'fixture'], { env: f.env });
  assert.equal(f.count(), 2, 'forced refresh, then proactive refresh without inherited expiry');
});

test('proactive refresh warnings resume after a successful refresh in the same process', t => {
  const f = fixture(t);
  const result = runSessions(f.env, `
    const command = process.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
    const run = () => meteredExecFile(async () => ({ stdout: 'ok' }), 'gh', ['api', 'fixture'], {});
    process.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = 'exit 1';
    await run();
    await run();
    process.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = command;
    await run();
    process.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = 'exit 1';
    await run();
    await run();`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.match(/proactive entitled token refresh/g).length, 2);
  assert.equal(f.count(), 1);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${expired}|${fresh}`));
});

for (const command of ['exit 1', `printf %s ${quote(`export GH_TOKEN="${fresh}"`)}`]) {
  test(`a failed proactive refresh with a held token proceeds with it and warns once: ${command}`, t => {
    const f = fixture(t);
    f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = command;
    const result = runSessions(f.env, `
      for (let call = 0; call < 2; call++) {
        const out = await meteredExecFile(async (_command, _args, options) => ({ stdout: options.env.GH_TOKEN }), 'gh', ['api', 'fixture'], {});
        if (out.stdout !== '[redacted]') throw new Error('held token was not used');
        console.log('call ' + call + ' used the held token');
      }`);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'call 0 used the held token\ncall 1 used the held token\n');
    assert.match(result.stderr, /proactive entitled token refresh failed \((?:command error|empty or invalid output)\); continuing with the held token/);
    assert.equal(result.stderr.match(/proactive entitled token refresh/g).length, 1);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${expired}|${fresh}`));
  });
}

test('a failed refresh after a 401 fails cleanly even when the proactive refresh also failed', t => {
  const f = fixture(t);
  f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = `printf %s ${quote(fresh)} >&2; exit 1`;
  const result = runSessions(f.env, `
    let calls = 0;
    try {
      await meteredExecFile(async (_command, _args, options) => {
        calls++;
        throw Object.assign(new Error('HTTP 401 Bad credentials ' + options.env.GH_TOKEN), { stderr: options.env.GH_TOKEN });
      }, 'gh', ['api', 'fixture'], {});
    } catch (error) {
      console.log(JSON.stringify({ calls, message: error.message, stderr: error.stderr, handled: error.hammerAuthHandled }));
    }`);
  assert.equal(result.status, 0, result.stderr);
  const outcome = JSON.parse(result.stdout);
  assert.equal(outcome.calls, 1);
  assert.equal(outcome.handled, true);
  assert.match(outcome.message, /refresh failed \(command error\)/);
  assert.equal(outcome.stderr, outcome.message);
  assert.equal(result.stderr.match(/proactive entitled token refresh/g).length, 1);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${expired}|${fresh}`));
});

test('the metered CLI keeps a held token through a failed proactive refresh without printing it', t => {
  const f = fixture(t);
  f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = `printf %s ${quote(`export GH_TOKEN="${fresh}"`)}`;
  writeFileSync(join(f.dir, 'gh'), `#!${process.execPath}
if (process.env.GH_TOKEN !== ${JSON.stringify(expired)}) process.exit(99);
process.stdout.write(process.env.GH_TOKEN);
process.stderr.write(process.env.GITHUB_TOKEN);
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, [resolve('bin/metered-gh.mjs'), 'exec-hammer', 'api', 'fixture'], {
    env: f.env, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '[redacted]');
  const stderr = withoutConfigSchemaDiagnostics(result.stderr)
    .replace(/^\[load-aware-timeout\] CPU sample unavailable; (?:using full load-based corroboration|reusing last good sample \(under 60s old\))\n/, '');
  assert.equal(stderr, 'hammer-token: warning: proactive entitled token refresh failed (empty or invalid output); continuing with the held token\n[redacted]');
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${expired}|${fresh}`));
});

test('a held token with a comfortably later known expiry skips the proactive refresh but not the forced one', async t => {
  const f = fixture(t);
  let calls = 0;
  const execute = async (_command, _args, options) => {
    calls++;
    if (calls === 1) {
      assert.equal(options.env.GH_TOKEN, expired);
      throw rejected();
    }
    assert.equal(options.env.GH_TOKEN, fresh);
    return { stdout: 'ok' };
  };
  f.env.HAMMER_LACEY_GH_TOKEN_EXPIRES_AT = new Date(Date.now() + 60 * 60_000).toISOString();
  assert.equal(hammerTokenSession({ env: f.env }).prepare().env.GH_TOKEN, expired);
  assert.throws(() => f.count(), /ENOENT/);
  assert.equal((await meteredExecFile(execute, 'gh', ['api', 'fixture'], { env: f.env })).stdout, 'ok');
  assert.equal(calls, 2);
  assert.equal(f.count(), 1, 'only the refresh after the rejection');
  for (const expiresAt of [new Date(Date.now() + 60_000).toISOString(), 'not-a-time', '4102444800']) {
    f.env.HAMMER_LACEY_GH_TOKEN_EXPIRES_AT = expiresAt;
    assert.equal(hammerTokenSession({ env: f.env }).prepare().env.GH_TOKEN, fresh, expiresAt);
  }
  assert.equal(f.count(), 4);
});

test('an ambient GH_TOKEN is neither kept on a failed refresh nor trusted to expire late', t => {
  const f = fixture(t);
  const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  const env = { HAM_ROOT_DIR: f.dir, GH_TOKEN: 'synthetic-ambient-worker',
    GH_TOKEN_EXPIRES_AT: new Date(Date.now() + 60 * 60_000).toISOString(),
    HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND: command };
  assert.equal(hammerTokenSession({ env, hammerToken: true }).prepare().env.GH_TOKEN, fresh);
  assert.equal(f.count(), 1);
  env.HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND = 'exit 1';
  assert.throws(() => hammerTokenSession({ env, hammerToken: true }).prepare(), /refresh failed \(command error\)/);
});

test('forced merge refresh requires a fresh entitled credential before transport', t => {
  const f = fixture(t);
  f.env.HAMMER_LACEY_GH_TOKEN_EXPIRES_AT = new Date(Date.now() + 60 * 60_000).toISOString();
  const options = { hammerToken: true, forceCredentialRefresh: true, reportAuthFailure() {} };
  assert.equal(hammerTokenSession({ ...options, env: f.env }).prepare().env.GH_TOKEN, fresh);
  assert.equal(f.count(), 1);

  const env = { ...f.env };
  delete env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  for (const credentialEnv of [env, {}]) {
    assert.throws(() => hammerTokenSession({ ...options, env: credentialEnv }).prepare(), /no launch refresh command/);
  }
});

test('refresh command respects an explicit deadline and discards its diagnostics', t => {
  const f = fixture(t);
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  const command = `exec ${quote(process.execPath)} -e 'process.stderr.write("synthetic-secret"); setInterval(() => {}, 1000)'`;
  assert.throws(() => hammerTokenSession({ env: { ...f.env, HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: command } }).prepare({ timeoutMs: 25 }),
    error => /refresh failed \(timeout or signal\)/.test(error.message) && !error.message.includes('synthetic-secret'));
});

test('an absolute credential deadline fences forced retry preparation and is not a child option', async t => {
  const f = fixture(t);
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  f.env.HAMMER_LACEY_GH_TOKEN_EXPIRES_AT = new Date(start + 3_600_000).toISOString();
  let calls = 0;
  await assert.rejects(withHammerToken(active => {
    assert.equal('credentialDeadlineMs' in active, false);
    calls += 1;
    now = start + 100;
    throw rejected();
  }, { env: f.env, credentialDeadlineMs: start + 100 }), /failed \(deadline expired\)/);
  assert.equal(calls, 1);
  assert.equal(existsSync(f.refreshes), false, 'no refresh starts after the deadline');
});

for (const action of ['exec', 'exec-hammer']) for (const failure of [false, true]) {
  test(`metered CLI ${action} never emits token values on ${failure ? 'failure' : 'success'}`, t => {
    const f = fixture(t);
    writeFileSync(join(f.dir, action === 'exec-git' ? 'git' : 'gh'), `#!${process.execPath}
process.stdout.write(process.env.GH_TOKEN);
process.stderr.write(process.env.GITHUB_TOKEN + ${JSON.stringify(failure ? ' HTTP 401 Bad credentials' : '')});
process.exit(${failure ? 1 : 0});
`, { mode: 0o755 });
    const result = spawnSync(process.execPath, [resolve('bin/metered-gh.mjs'), action, 'api', 'fixture'], {
      env: f.env, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, failure ? 1 : 0);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${expired}|${fresh}`));
    assert.equal(f.count(), failure ? 2 : 1);
  });
}

test('real synchronous gh execution receives a refreshed token', t => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'gh'), `#!${process.execPath}
if (process.env.GH_TOKEN !== ${JSON.stringify(fresh)}) process.exit(99);
process.stdout.write('ok');
`, { mode: 0o755 });
  assert.equal(meteredExecFileSync(execFileSync, 'gh', ['api', 'fixture'], { env: f.env, encoding: 'utf8' }), 'ok');
});

test('a missing refresh command reports unavailable without repeating a rejected call', async () => {
  let calls = 0;
  await assert.rejects(meteredExecFile(async () => { calls++; throw rejected(); }, 'gh', ['api', 'fixture'], {
    env: { HAM_ROOT_DIR: '/synthetic/closer', MERGE_AGENT_GH_TOKEN: expired },
  }), /refresh unavailable \(no launch refresh command\)/);
  assert.equal(calls, 1);
});

test('a refresh failure after rejection reports the failed refresh without a second GitHub call', async t => {
  const f = fixture(t);
  const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = `if [ -f ${quote(f.refreshes)} ]; then exit 1; fi; ${command}`;
  let calls = 0;
  await assert.rejects(meteredExecFile(async () => { calls++; throw rejected(); }, 'gh', ['api', 'fixture'], {
    env: f.env,
  }), /refresh failed \(command error\)/);
  assert.equal(calls, 1);
});

test('permissions failures retain their status and redact both current and refreshed tokens', t => {
  const f = fixture(t);
  let calls = 0;
  assert.throws(() => meteredExecFileSync(() => {
    calls++;
    throw Object.assign(new Error(`HTTP 403 ${expired}`), { stderr: fresh, stdout: expired, status: 7 });
  }, 'gh', ['api', 'fixture'], { env: f.env }), error => {
    assert.equal(error.status, 7);
    assert.doesNotMatch(error.message + error.stderr + error.stdout + error.stack, new RegExp(`${expired}|${fresh}`));
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(f.count(), 1);
});

test('admission cache separates entitled identities even when the ambient credential is identical', async () => {
  const { withAdmissionReadCache } = await import('../src/watcher-admission-read-cache.mjs');
  let calls = 0;
  const execute = async (_command, _args, options) => {
    calls++;
    return { stdout: options.env.GH_TOKEN === expired ? 'first' : 'second' };
  };
  await withAdmissionReadCache(async () => {
    for (const [token, expected] of [[expired, 'first'], [fresh, 'second']]) {
      const result = await meteredExecFile(execute, 'gh', ['pr', 'view', '42', '--json', 'headRefOid,statusCheckRollup'], {
        env: { HAM_ROOT_DIR: '/synthetic/closer', GH_TOKEN: 'synthetic-ambient-token', HAMMER_LACEY_GH_TOKEN: token },
      });
      assert.equal(result.stdout, expected);
    }
  });
  assert.equal(calls, 2);
});

test('service and reviewer calls keep explicit credentials outside closer context', async () => {
  const env = { GH_TOKEN: 'synthetic-reviewer-token', MERGE_AGENT_GH_TOKEN: expired,
    MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND: 'exit 99' };
  const result = await execGhWithRetry({ env, args: ['api', 'fixture'],
    execFileImpl: async (_command, _args, options) => {
      assert.equal(options.env.GH_TOKEN, env.GH_TOKEN);
      return { stdout: 'ok' };
    },
  });
  assert.equal(result.stdout, 'ok');
});

for (const mode of ['async', 'sync', 'spawn']) {
  for (const variable of ['HAMMER_LACEY_GH_TOKEN', 'MERGE_AGENT_GH_TOKEN', 'HQ_ENTITLEMENT_GH_TOKEN']) {
    test(`${mode}: ${variable} refresh-only credential owns admission and telemetry`, async t => {
      const f = fixture(t);
      const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
      delete f.env.HAMMER_LACEY_GH_TOKEN;
      delete f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
      f.env[`${variable}_REFRESH_COMMAND`] = command;
      // Generic launch commands require the explicit closer marker.
      const options = { env: f.env, hammerToken: true };
      let calls = 0;
      const execute = (_command, _args, active) => {
        calls++;
        assert.equal(active.env.GH_TOKEN, fresh);
        assert.equal(active.credentialEnv, undefined);
        return { status: 0, stdout: 'ok', stderr: '* Request at fixture\n< HTTP/2.0 200 OK\n< X-Ratelimit-Remaining: 4900\n< X-Ratelimit-Reset: 4102444800\n* Request took 1ms\n' };
      };
      const previous = process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH;
      process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH = f.env.GHO_RATE_LIMIT_SHARED_STATE_PATH;
      t.after(() => {
        if (previous === undefined) delete process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH;
        else process.env.GHO_RATE_LIMIT_SHARED_STATE_PATH = previous;
      });
      await withGitHubBudgetScope({}, async () => {
        markGitHubRateLimited('core', 'default');
        const result = mode === 'async'
          ? await meteredExecFile(async (...args) => execute(...args), 'gh', ['api', 'fixture'], options)
          : meteredExecFileSync(mode === 'spawn' ? execute : (...args) => {
            const result = execute(...args);
            // Exercise the synchronous exception path and its telemetry too.
            throw Object.assign(new Error('HTTP 403 Forbidden'), result, { status: 1 });
          }, 'gh', ['api', 'fixture'], options);
        assert.equal(result.stdout, 'ok');
      }).catch(error => {
        if (mode !== 'sync') throw error;
        assert.equal(error.status, 1);
        assert.match(error.message, /HTTP 403 Forbidden/);
      });
      assert.equal(calls, 1);
      assert.equal(f.count(), 1);
      const buckets = JSON.parse(readFileSync(f.env.GHO_RATE_LIMIT_SHARED_STATE_PATH, 'utf8')).buckets;
      assert.deepEqual(Object.keys(buckets), [githubBudgetKey('core', githubCredential({ token: fresh }))]);
    });
  }
}

test('refresh-only admission-cache reads are keyed by the resolved credential', async t => {
  const f = fixture(t);
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  const { withAdmissionReadCache } = await import('../src/watcher-admission-read-cache.mjs');
  const other = 'synthetic-second-entitlement';
  let calls = 0;
  const execute = async (_command, _args, options) => {
    calls++;
    return { stdout: options.env.GH_TOKEN === fresh ? 'first' : 'second' };
  };
  await withAdmissionReadCache(async () => {
    for (const expected of ['first', 'second']) {
      const result = await meteredExecFile(execute, 'gh', ['pr', 'view', '42', '--json', 'headRefOid,statusCheckRollup'], { env: f.env });
      assert.equal(result.stdout, expected);
      f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = `printf %s ${quote(other)}`;
    }
  });
  assert.equal(calls, 2);
});

test('HAM_ROOT_DIR plus a generic launch refresh does not replace service credentials', async t => {
  const f = fixture(t);
  delete f.env.HAMMER_LACEY_GH_TOKEN;
  delete f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
  f.env.GH_TOKEN = 'synthetic-service-token';
  f.env.HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND = 'exit 99';
  const result = await execGhWithRetry({ env: f.env, args: ['api', 'fixture'],
    execFileImpl: async (_command, _args, options) => {
      assert.equal(options.env.GH_TOKEN, f.env.GH_TOKEN);
      return { stdout: 'ok' };
    },
  });
  assert.equal(result.stdout, 'ok');
});

for (const detail of ['HTTP 401', 'Requires authentication', 'Authentication failed', 'token has expired']) {
  test(`explicit refresh-only CLI context handles ${detail} without watcher remint`, async t => {
    const f = fixture(t);
    delete f.env.HAM_ROOT_DIR;
    delete f.env.HAMMER_LACEY_GH_TOKEN;
    let calls = 0;
    await assert.rejects(execGhWithRetry({ env: f.env, hammerToken: true, args: ['api', 'fixture'],
      execFileImpl: async (_command, _args, options) => {
        calls++;
        assert.equal(options.env.GH_TOKEN, fresh);
        throw new Error(detail);
      },
      refreshGhAuthImpl: () => assert.fail('closer must never use the watcher broker'),
    }), /refresh succeeded, but GitHub rejected/);
    assert.equal(calls, 2);
    assert.equal(f.count(), 2);
  });
}

for (const mode of ['async', 'sync']) {
  test(`${mode}: Git network calls install refresh-on-request authentication without token environment`, async t => {
    const f = fixture(t);
    delete f.env.HAMMER_LACEY_GH_TOKEN;
    f.env.GH_TOKEN = 'synthetic-ambient-worker';
    f.env.GIT_CONFIG_COUNT = '1';
    f.env.GIT_CONFIG_KEY_0 = 'color.ui';
    f.env.GIT_CONFIG_VALUE_0 = 'false';
    let calls = 0;
    const execute = (command, args, options) => {
      calls++;
      assert.equal(command, 'git');
      assert.deepEqual(args, ['push', 'origin', 'HEAD:worker', '--force-with-lease=worker:before']);
      assert.equal(options.env.GH_TOKEN, undefined);
      assert.equal(options.env.GITHUB_TOKEN, undefined);
      assert.equal(options.env.GIT_CONFIG_COUNT, '3');
      assert.equal(options.env.GIT_CONFIG_KEY_0, 'color.ui');
      assert.equal(options.env.GIT_CONFIG_VALUE_0, 'false');
      assert.equal(options.env.GIT_CONFIG_KEY_1, 'credential.helper');
      assert.equal(options.env.GIT_CONFIG_VALUE_1, '');
      assert.equal(options.env.GIT_CONFIG_KEY_2, 'credential.helper');
      assert.match(options.env.GIT_CONFIG_VALUE_2, /hammer-git-credential\.mjs/);
      return 'ok';
    };
    const args = ['push', 'origin', 'HEAD:worker', '--force-with-lease=worker:before'];
    const options = { env: f.env, hammerToken: true };
    const result = mode === 'async'
      ? await meteredExecFile(async (...args) => execute(...args), 'git', args, options)
      : meteredExecFileSync(execute, 'git', args, options);
    assert.equal(result, 'ok');
    assert.equal(calls, 1);
    assert.equal(f.env.GH_TOKEN, 'synthetic-ambient-worker');
  });
}

for (const file of ['bin/hammer-publish.sh', 'bin/hammer-merge.sh', 'bin/hammer-verify-head.sh', 'templates/hammer-bootstrap.sh']) {
  test(`${file}: shell gh calls explicitly enable refresh-only hammer credentials`, t => {
    const f = fixture(t);
    const source = readFileSync(resolve(file), 'utf8');
    const definition = source.match(/^ham_gh\(\) \{.*$/m)?.[0]
      ?? source.match(/source "<<ROOT_DIR>>"?\/bin\/hammer-shell-helpers\.sh"?.*$/m)?.[0];
    assert.ok(definition, file);
    const command = f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
    delete f.env.HAMMER_LACEY_GH_TOKEN;
    delete f.env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND;
    f.env.HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND = command;
    f.env.HAM_NODE_BIN = process.execPath;
    f.env.HAM_ROOT_DIR = resolve('.');
    writeFileSync(join(f.dir, 'gh'), `#!${process.execPath}
if (process.env.GH_TOKEN !== ${JSON.stringify(fresh)}) process.exit(99);
process.stdout.write('ok');
`, { mode: 0o755 });
    const result = spawnSync('/bin/bash', ['-c', `${definition.replaceAll('<<ROOT_DIR>>', resolve('.'))}\nham_gh api fixture`], {
      env: f.env, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'ok');
    assert.equal(f.count(), 1);
  });
}

// Node's execFileSync makes a spawn-level failure its own `.error`.
for (const [name, file, args, code] of [
  ['a timed-out child', '/bin/sh', ['-c', 'printf %s "$GH_TOKEN" >&2; exec sleep 3'], 'ETIMEDOUT'],
  ['a missing binary', 'hammer-token-missing-binary', [], 'ENOENT'],
]) {
  test(`${name} is redacted and rethrown as itself, not as a stack overflow`, t => {
    const f = fixture(t);
    let thrown;
    assert.throws(() => withHammerTokenSync(active => {
      try {
        return execFileSync(file, args, { ...active, env: { ...active.env, PATH: `${f.dir}:/bin:/usr/bin` }, stdio: 'pipe', timeout: 100 });
      } catch (error) { thrown = error; throw error; }
    }, { env: f.env }), actual => {
      assert.equal(actual, thrown);
      assert.equal(actual.error, actual);
      assert.equal(actual.code, code);
      if (code === 'ETIMEDOUT') {
        assert.equal(actual.signal, 'SIGTERM');
        assert.equal(String(actual.stderr), '[redacted]');
        assert.equal(String(actual.output[2]), '[redacted]');
      }
      assert.doesNotMatch(`${actual.message}${actual.stack}${actual.stdout}${actual.stderr}`, new RegExp(`${expired}|${fresh}`));
      return true;
    });
    assert.equal(f.count(), 1);
  });
}

test('a non-zero child exit is redacted and rethrown unchanged', t => {
  const f = fixture(t);
  let thrown;
  assert.throws(() => withHammerTokenSync(active => {
    try {
      return execFileSync('/bin/sh', ['-c', 'printf %s "$GH_TOKEN" >&2; exit 3'], { ...active, stdio: 'pipe' });
    } catch (error) { thrown = error; throw error; }
  }, { env: f.env }), actual => {
    assert.equal(actual, thrown);
    assert.equal(actual.error, undefined);
    assert.equal(actual.status, 3);
    assert.equal(actual.code, undefined);
    assert.equal(String(actual.stderr), '[redacted]');
    return true;
  });
  assert.equal(f.count(), 1);
});

test('deep error/output graphs are redacted iteratively with identity and cycles intact', () => {
  const session = hammerTokenSession({ env: { HAMMER_LACEY_GH_TOKEN: expired }, hammerToken: true });
  const root = Object.assign(new Error(expired), { code: 'ETIMEDOUT', signal: 'SIGTERM', status: null });
  let leaf = root;
  for (let i = 0; i < 20_000; i++) leaf = leaf.error = { message: expired };
  const output = [Buffer.from(expired), root];
  output.push(output);
  leaf.output = output;
  assert.equal(session.redact(root), root);
  assert.equal(root.message, '[redacted]');
  assert.equal(root.code, 'ETIMEDOUT');
  assert.equal(root.signal, 'SIGTERM');
  assert.equal(root.status, null);
  for (let node = root.error; node; node = node.error) assert.equal(node.message, '[redacted]');
  assert.equal(leaf.output, output);
  assert.equal(String(output[0]), '[redacted]');
  assert.equal(output[1], root);
  assert.equal(output[2], output);
});

test('wide mixed output redacts leaves and nested aliases while preserving scalars', () => {
  const session = hammerTokenSession({ env: { HAMMER_LACEY_GH_TOKEN: expired }, hammerToken: true });
  const nested = { message: expired };
  const output = Array.from({ length: 10_000 }, () => [expired, Buffer.from(expired), null, 0, false, nested]).flat();
  const error = { output };
  assert.equal(session.redact(error), error);
  assert.equal(error.output, output);
  for (let i = 0; i < output.length; i += 6) {
    assert.equal(output[i], '[redacted]');
    assert.equal(String(output[i + 1]), '[redacted]');
    assert.deepEqual(output.slice(i + 2, i + 5), [null, 0, false]);
    assert.equal(output[i + 5], nested);
  }
  assert.equal(nested.message, '[redacted]');
});
