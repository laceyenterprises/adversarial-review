import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { legacyLaneWriteMain } from '../bin/legacy-lane-write.mjs';
import { runLegacyLaneWrite } from '../src/finalization/legacy-lane-write.mjs';
import { openFinalizationQueueStore } from '../src/finalization/queue-store.mjs';
import { runCommandKeepingOutput } from '../src/run-command-keeping-output.mjs';
import { withoutConfigSchemaDiagnostics } from './helpers/config-schema-diagnostic.mjs';

const helper = fileURLToPath(new URL('../bin/metered-gh.mjs', import.meta.url));

function fixture(t, script) {
  const dir = mkdtempSync(join(tmpdir(), 'metered-gh-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (script !== null) writeFileSync(join(dir, 'gh'), `#!${process.execPath}\n${script}\n`, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: dir,
    GHO_RATE_LIMIT_SHARED_STATE_PATH: join(dir, 'budget.json'),
    GHO_API_CALL_LOG_DISABLE: '1',
  };
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'HAMMER_LACEY_GH_TOKEN',
    'MERGE_AGENT_GH_TOKEN', 'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND',
    'MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND', 'HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND']) {
    delete env[key];
  }
  return env;
}

test('ham_gh allows reads but refuses head writers before spawning gh', t => {
  const env = fixture(t, 'console.log(JSON.stringify(process.argv.slice(2)))');
  Object.assign(env, { HAM_HQ_ROOT: env.PATH, HQ_LAUNCH_REQUEST_ID: 'lrq_fixture', HQ_WORKER_RUN_ID: 'wrun_fixture' });
  const invoke = argv => spawnSync(process.execPath, [helper, 'exec-hammer', ...argv],
    { env, encoding: 'utf8', timeout: 5000 });
  for (const argv of [
    ['api', '--method', 'PATCH', 'repos/example/repo.name/issues/comments/1', '-f', 'body=fixture'],
    ['api', '--paginate', '--slurp', 'repos/example/repo/issues/1/comments'],
    ['api', 'repos/example/repo/pulls/1', '--jq', '.head.sha'],
    ['api', '/repos/example/repo/pulls/1', '-q.head.sha', '-H', 'Accept: application/json', '--cache=5m'],
    ['api', 'repos/{owner}/{repo}/issues/1'],
    ['api', '-X', 'GET', 'user', '--header=Accept: application/json'],
    ['api', '-iX', 'GET', '--silent=false', '--', '/rate_limit'],
    ['api', '--method=GET', 'search/issues', '-f', 'q=repo:example/repo'],
    ['run', 'view', '123', '--log-failed'], ['run', 'list', '--limit', '1'],
  ]) {
    const result = invoke(argv);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), argv);
  }
  for (const argv of [['pr', 'update-branch', '1'], ['pr', 'create'],
    ['api', 'user', '-t=', '--silent'],
    ...['./repo', '../repo', 'example/.', 'example/..', '.../repo', 'example/....'].map(path =>
      ['api', '--method', 'PATCH', `repos/${path}/issues/comments/1`, '-f', 'body=fixture']),
    ['api', '--method=PATCH', 'repos/example/repo/git/refs/heads/feature', '-f', 'sha=new'],
    ['api', '-XPATCH', 'repos/../repo/pulls/1', '-f', 'body=fixture'],
    ['api', '-XPATCH', 'repos/example/../issues/1', '-f', 'body=fixture'],
    ['api', 'repos/example/repo/pulls/1/update-branch', '-f', 'expected_head_sha=old'],
    ['api', '-XPUT', '/repos/example/repo/pulls/1/update-branch'],
    ['api', 'graphql', '-f', 'query=mutation { updatePullRequestBranch(input:{}) { clientMutationId } }']]) {
    const result = invoke(argv);
    assert.equal(result.status, 77, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /rewrite-requires-native-publication/);
  }
  assert.equal(existsSync(join(env.PATH, 'dispatch')), false);
});

test('hammer refuses PR metadata writes before transport and tells the caller how to continue', t => {
  const env = fixture(t, 'process.stdout.write("unexpected-gh-spawn")');
  const endpoint = 'repos/example-org/example-repo/pulls/42';
  for (const argv of [
    ['api', '--method', 'PATCH', endpoint, '-F', 'body=@pr-body.md'],
    ['api', `/${endpoint}`, '-XPOST', '-f', 'title=Synthetic title'],
    ['api', endpoint, '-f', 'body=Synthetic description'],
    ['api', '-X', 'PATCH', 'repos/{owner}/{repo}/pulls/42', '-f', 'body=fixture'],
    ['api', '-XPATCH', 'repos/:owner/:repo/pulls/42', '-f', 'title=fixture'],
    ['api', '-XPATCH', 'repos/example-org/example-repo/issues/42', '-f', 'body=fixture'],
    ['-R', 'example-org/example-repo', 'pr', 'edit', '42', '--title', 'Synthetic title'],
    ['issue', 'edit', '42', '--body', 'fixture'],
    ['issue', '-R', 'example-org/example-repo', 'edit', '42', '--body', 'fixture'],
    ...[['-R', 'example-org/example-repo'], ['--repo', 'example-org/example-repo'],
      ['--repo=example-org/example-repo'], ['-Rexample-org/example-repo']]
      .map(flags => ['pr', ...flags, 'edit', '42', '--body', 'fixture']),
  ]) {
    const result = spawnSync(process.execPath, [helper, 'exec-hammer', ...argv],
      { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 77, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^pr-metadata-write-refused:.*editKind "defer".*hammer-close\.sh.*closing status/);
    assert.match(result.stderr, /Under strict policy, publish verified file fixes with hammer-close\.sh before stopping with pr-metadata-write-refused\./);
  }
});

test('collector reads accept leading repository flags and preserve gh argv', t => {
  const env = { ...fixture(t, 'console.log(JSON.stringify(process.argv.slice(2)))'), GH_TOKEN: 'collector-fixture' };
  for (const operation of ['list', 'view', 'checks']) {
    for (const flags of [[], ['--repo', 'fixture/repo'], ['-R', 'fixture/repo'],
      ['--repo=fixture/repo'], ['-Rfixture/repo']]) {
      const argv = [...flags, 'pr', operation, '--json', 'number'];
      const result = spawnSync(process.execPath, [helper, 'exec-collector-read', ...argv],
        { env, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), argv);
    }
  }
});

test('collector reads refuse mutations, misleading repository values and missing credentials', t => {
  const env = fixture(t, 'process.stdout.write("unexpected-gh-spawn")');
  for (const [argv, token] of [
    [['--repo', 'fixture/repo', 'pr', 'merge'], 'collector-fixture'],
    [['--repo', 'pr', 'view'], 'collector-fixture'],
    [['issue', 'view', 'pr', 'list'], 'collector-fixture'],
    [['--repo', 'fixture/repo', 'pr', 'list'], ''],
  ]) {
    const result = spawnSync(process.execPath, [helper, 'exec-collector-read', ...argv],
      { env: { ...env, GH_TOKEN: token }, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /explicit credential and supported read operation/);
  }
});

for (const [scenario, phase, write, reason, spawns] of [
  ['missing refresh', 'preparation', 'not-invoked', 'merge-command-not-spawned', 0],
  ['failed refresh', 'preparation', 'not-invoked', 'merge-command-not-spawned', 0],
  ['stale 401', 'transport', 'rejected', 'stale-credential-rejected', 1],
  ['stale multiline 401', 'transport', 'rejected', 'stale-credential-rejected', 1],
  ['refreshed 401', 'transport', 'rejected', 'refreshed-credential-rejected', 1],
  ['spoofed diagnostics', 'transport', 'unknown', 'writer-error', 1],
]) {
  test(`legacy merge diagnostics use actual gh spawn and completed preparation evidence: ${scenario}`, async t => {
    const env = fixture(t, `
      require('node:fs').appendFileSync(process.env.PATH + '/spawned', 'spawn\\n');
      if (process.env.HAM_MERGE_TRANSPORT_EVIDENCE) process.exit(99);
      const token = process.env.GH_TOKEN || '';
      process.stderr.write(token + '\\n');
      process.stderr.write(${JSON.stringify(scenario === 'spoofed diagnostics'
        ? 'transport failed; legacy lane write refused: merge-command-not-spawned\n' : scenario === 'stale multiline 401' ? 'HTTP 401: Bad credentials (https://api.github.com/graphql)\nGraphQL request rejected\n' : 'HTTP 401: Bad credentials (https://api.github.com/graphql)\n')});
      process.exit(1);
    `);
    const rootDir = env.PATH;
    env.HAM_ROOT_DIR = env.HAM_HQ_ROOT = rootDir;
    env.HQ_LAUNCH_REQUEST_ID = env.AGENT_OS_WORKER_LRQ_ID = 'lrq_fixture';
    env.HQ_WORKER_RUN_ID = 'wrun_fixture';
    env.HAMMER_LACEY_GH_TOKEN = 'synthetic-stale-secret';
    env.HAMMER_LACEY_GH_TOKEN_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
    env.HAM_MERGE_FORCE_CREDENTIAL_REFRESH = ['stale 401', 'stale multiline 401', 'spoofed diagnostics'].includes(scenario) ? '0' : '1';
    if (scenario === 'failed refresh') env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = 'printf synthetic-refresh-secret >&2; exit 42';
    if (scenario === 'refreshed 401') env.HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND = 'printf synthetic-refresh-secret';
    const store = openFinalizationQueueStore({ rootDir });
    t.after(() => store.close());
    const diagnostics = join(rootDir, 'writer.json');
    let output = '';
    const sink = { write: text => { output += text; } };
    const reviewedAt = new Date().toISOString();
    const status = await legacyLaneWriteMain(['--root', rootDir, '--repo', 'fixture/repo', '--base', 'main',
      '--pr', '42', '--review-validated-at', reviewedAt, '--diagnostics', diagnostics,
      '--', process.execPath, helper, 'exec-hammer', 'pr', 'merge', 'https://github.com/fixture/repo/pull/42',
      '--match-head-commit', 'a'.repeat(40)], { stdout: sink, stderr: sink,
      run: options => runLegacyLaneWrite({ ...options, readConfig: () => ({}), readReviewProof: () => ({ ok: true }),
        exec: (command, argv, childOptions) => runCommandKeepingOutput(command, argv, { ...childOptions, env: {
          ...env, HAM_MERGE_TRANSPORT_EVIDENCE: childOptions.env.HAM_MERGE_TRANSPORT_EVIDENCE,
        } }) }) });
    assert.equal(status, write === 'unknown' ? 1 : 75, output);
    const receipt = JSON.parse(readFileSync(diagnostics, 'utf8'));
    assert.deepEqual({ phase: receipt.phase, write: receipt.write, reason: receipt.reason }, { phase, write, reason });
    const spawnMarker = join(rootDir, 'spawned');
    assert.equal(existsSync(spawnMarker) ? readFileSync(spawnMarker, 'utf8').trim().split('\n').length : 0, spawns);
    assert.equal(existsSync(join(rootDir, 'dispatch/lrq_fixture/hammer-progress/wrun_fixture/merge-attempted.json')), spawns === 1);
    assert.equal(store.db.prepare('SELECT result_json FROM finalization_queue_legacy_writer').get().result_json === null, write === 'unknown');
    assert.doesNotMatch(output + JSON.stringify(receipt), /synthetic-(?:stale|refresh)-secret/);
    if (scenario === 'missing refresh') assert.match(output, /no launch refresh command/);
    if (scenario === 'failed refresh') assert.match(output, /refresh failed \(command error\)/);
  });
}

test('admit emits one parseable result for a singleton payload', t => {
  const env = fixture(t, null);
  const result = spawnSync(process.execPath, [helper, 'admit'], {
    env, input: JSON.stringify([{ resource: 'core' }]), encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { deferred: false });
});

for (const payload of [[], [{ resource: 'core' }, { resource: 'graphql' }], 'core', {}, null]) {
  test(`admit rejects unsupported payload ${JSON.stringify(payload)} without output`, t => {
    const env = fixture(t, null);
    const result = spawnSync(process.execPath, [helper, 'admit'], {
      env, input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /admit requires exactly one payload item/);
    assert.equal(result.stderr, 'admit requires exactly one payload item\n');
    assert.equal(existsSync(env.GHO_RATE_LIMIT_SHARED_STATE_PATH), false);
  });
}

for (const action of ['wait', 'limited', 'record']) {
  for (const payload of ['core', {}, null]) {
    test(`${action} rejects non-array payload ${JSON.stringify(payload)} before processing`, t => {
      const env = fixture(t, null);
      const result = spawnSync(process.execPath, [helper, action], {
        env, input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `${action} requires an array payload\n`);
      assert.equal(existsSync(env.GHO_RATE_LIMIT_SHARED_STATE_PATH), false);
    });
  }
}

for (const code of [0, 7]) {
  test(`exec helper preserves ordinary exit code ${code} and output`, t => {
    const env = fixture(t, `process.stdout.write('fixture output'); process.stderr.write('fixture diagnostic'); process.exit(${code});`);
    const result = spawnSync(process.execPath, [helper, 'exec', 'api', 'fixture'], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, code);
    assert.equal(result.stdout, 'fixture output');
    assert.equal(withoutConfigSchemaDiagnostics(result.stderr), 'fixture diagnostic');
  });
}

for (const prefix of [[], ['-R', 'fixture/repo'], ['--repo', 'fixture/repo'],
  ['--repo=fixture/repo'], ['-Rfixture/repo']]) {
  test(`hammer merge receipt accepts repository prefix ${JSON.stringify(prefix)}`, t => {
    const env = fixture(t, "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    env.HAM_HQ_ROOT = env.PATH;
    env.HQ_LAUNCH_REQUEST_ID = 'lrq_fixture';
    env.AGENT_OS_WORKER_LRQ_ID = 'lrq_fixture';
    env.HQ_WORKER_RUN_ID = 'wrun_fixture';
    const target = prefix.length ? '42' : 'https://github.com/fixture/repo/pull/42';
    const args = [...prefix, 'pr', 'merge', target, '--squash'];
    const result = spawnSync(process.execPath, [helper, 'exec-hammer', ...args],
      { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), args);
    const receipt = JSON.parse(readFileSync(join(env.HAM_HQ_ROOT,
      'dispatch/lrq_fixture/hammer-progress/wrun_fixture/merge-attempted.json'), 'utf8'));
    assert.equal(receipt.milestone, 'merge-attempted');
  });
}

for (const [args, status] of [[['api', 'pr', 'merge'], 77], [['--repo', 'pr', 'merge'], 77],
  [['pr', 'view', '42'], 0], [['pr', 'view', '--template', 'pr', 'merge'], 0]]) {
  test(`non-merge arguments emit no merge receipt: ${JSON.stringify(args)}`, t => {
    const env = fixture(t, "process.stdout.write('done');");
    env.HAM_HQ_ROOT = env.PATH;
    env.HQ_LAUNCH_REQUEST_ID = 'lrq_fixture';
    env.AGENT_OS_WORKER_LRQ_ID = 'lrq_fixture';
    env.HQ_WORKER_RUN_ID = 'wrun_fixture';
    const result = spawnSync(process.execPath, [helper, 'exec-hammer', ...args],
      { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, status, result.stderr);
    assert.equal(existsSync(join(env.HAM_HQ_ROOT,
      'dispatch/lrq_fixture/hammer-progress/wrun_fixture/merge-attempted.json')), false);
  });
}

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGALRM', 142], ['SIGKILL', 137]]) {
  test(`exec helper maps child ${signal} to exit code ${code}`, t => {
    const env = fixture(t, `process.kill(process.pid, '${signal}');`);
    const result = spawnSync(process.execPath, [helper, 'exec', 'api', 'fixture'], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, code);
    assert.equal(result.signal, null);
  });
}

test('exec helper falls back to 1 for a missing gh executable', t => {
  const env = fixture(t, null);
  const result = spawnSync(process.execPath, [helper, 'exec', 'api', 'fixture'], { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENOENT/);
});

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test(`exec helper preserves incoming ${signal} while killing its child`, t => {
    const env = fixture(t, `
process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});
process.stdout.write(process.pid + '\\n');
process.stderr.write('fixture diagnostic');
setTimeout(() => process.kill(process.ppid, '${signal}'), 50);
setTimeout(() => process.exit(99), 4000);
`);
    const result = spawnSync(process.execPath, [helper, 'exec', 'api', 'fixture'], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, code);
    assert.equal(result.signal, null);
    assert.equal(withoutConfigSchemaDiagnostics(result.stderr), 'fixture diagnostic');
    const pid = Number(result.stdout.trim());
    assert.ok(Number.isInteger(pid) && pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
}

test('CLI zero response attributes its raw quota headers without retaining debug secrets', async t => {
  const { readdirSync } = await import('node:fs');
  const reset = Math.floor((Date.now() + 3600_000) / 1000);
  const headers = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0',
    'x-ratelimit-used': '5000', 'x-ratelimit-reset': String(reset), 'x-ratelimit-resource': 'core' };
  const trace = '* Request at synthetic\n* Request to https://api.github.com/repos/example/project/pulls/7\n'
    + '< HTTP/2.0 200 OK\n' + Object.entries(headers).map(([key, value]) => `< ${key}: ${value}`).join('\n')
    + '\n< Authorization: never-retain\n* Request took synthetic\n';
  const env = fixture(t, `process.stdout.write('{}'); process.stderr.write(${JSON.stringify(trace)});`);
  env.GHO_API_CALL_LOG_ROOT_DIR = env.PATH;
  env.GHO_API_CONSUMER = 'synthetic-reviewer';
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_ENV;
  delete env.GHO_API_CALL_LOG_DISABLE;
  const result = spawnSync(process.execPath, [helper, 'exec', 'api', 'repos/example/project/pulls/7'], {
    env, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  const logDir = join(env.PATH, 'data', 'api-call-log');
  const rows = readdirSync(logDir).filter(name => name.endsWith('.jsonl')).flatMap(name =>
    readFileSync(join(logDir, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
  const exhaustion = rows.find(row => row.unit === 'budget_exhaustion');
  assert.ok(exhaustion);
  assert.equal(exhaustion.consumer, 'synthetic-reviewer');
  assert.equal(exhaustion.requestCategory, 'pr_state');
  assert.deepEqual(exhaustion.rawRateLimitHeaders, headers);
  assert.equal(JSON.stringify(rows).includes('never-retain'), false);
  assert.equal(result.stderr.includes('never-retain'), false);
});

for (const [argv, included] of [
  [['api', 'rate_limit', '-i'], true],
  [['api', '--method', 'GET', 'rate_limit', '--include'], true],
  [['api', 'rate_limit', '--include=true', '--silent'], true],
  [['api', '-iX', 'GET', 'rate_limit', '--silent'], true],
  [['api', '-i=false', 'rate_limit'], false],
  [['api', '-i', 'rate_limit', '--include=false'], false],
  [['api', '--jq', '-i', 'rate_limit'], false],
  [['api', '-q.i', 'rate_limit'], false],
  [['api', 'rate_limit', '--', '--include'], false],
]) {
  test(`CLI only meters stdout headers with an include flag for ${argv.join(' ')}`, t => {
    const envelope = 'HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 4999\r\nX-Ratelimit-Reset: 4102444800\r\n\r\n{}';
    const env = fixture(t, `process.stdout.write(${JSON.stringify(envelope)});`);
    const result = spawnSync(process.execPath, [helper, 'exec', ...argv], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, envelope);
    assert.equal(existsSync(env.GHO_RATE_LIMIT_SHARED_STATE_PATH), included);
    if (included) {
      const { buckets } = JSON.parse(readFileSync(env.GHO_RATE_LIMIT_SHARED_STATE_PATH, 'utf8'));
      assert.equal(Object.values(buckets)[0]?.remaining, 4999);
    }
  });
}

for (const [status, kind] of [[403, 'primary'], [429, 'secondary'], [404, null]]) {
  test(`hammer CLI carries only structured ${status} evidence into shell retry classification`, t => {
    const transcript = `* Request at fixture\n< HTTP/2.0 ${status}\n< X-Ratelimit-Remaining: ${kind === 'primary' ? 0 : 4000}\n< X-Ratelimit-Reset: 4102444800\n\n{}\n* Request took 1ms\ngh: HTTP ${status} rate limit exceeded\n`;
    const env = fixture(t, `process.stderr.write(${JSON.stringify(transcript)}); process.exit(1);`);
    const result = spawnSync(process.execPath, [helper, 'exec-hammer', 'pr', 'merge', '42', '--repo', 'fixture/repo'],
      { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1, result.stderr);
    if (kind) assert.match(result.stderr, new RegExp(`^github-rate-limit: ${kind}$`, 'm'));
    else assert.doesNotMatch(result.stderr, /^github-rate-limit:/m);
    const diagnostic = join(env.PATH, 'merge.stderr');
    writeFileSync(diagnostic, result.stderr);
    const source = readFileSync(new URL('../bin/hammer-merge.sh', import.meta.url), 'utf8');
    const functions = source.slice(source.indexOf('ham_merge_error_retryable() {'),
      source.indexOf('# A live holder is never preempted'));
    const classify = spawnSync('/bin/bash', ['-c', `${functions}
      if ham_merge_error_retryable "$1"; then echo retryable; fi
      if ham_merge_error_permanent "$1"; then echo permanent; fi
    `, 'fixture', diagnostic], { encoding: 'utf8' });
    assert.equal(classify.stdout.trim(), kind ? 'retryable' : '');
  });
}
