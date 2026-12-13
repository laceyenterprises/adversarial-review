import './helpers/rate-limit-state-isolation.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { SERIAL_TEST_FILES, orderFiles, planFullShards, workerCount, suiteTimeoutMs } from './helpers/parallel-plan.mjs';
import { trackNativeFiles } from './helpers/parallel-reporter.mjs';
import { fixtureGitEnv } from './helpers/fixture-git-env.mjs';
import { SANDBOX_OWNER_MARKER } from './helpers/runner-sandbox.mjs';

const helper = path.join(import.meta.dirname, 'helpers', 'parallel-runner.mjs');

for (const tagged of [false, true]) test(`plain coordinator events distinguish an identically located worker case (tagged=${tagged})`, () => {
  const file = '/suite/file.test.mjs';
  const fileEvent = { name: file, file, nesting: 0, line: 1, column: 1 };
  const caseEvent = tagged ? { ...fileEvent, entryFile: file } : { ...fileEvent };
  const track = trackNativeFiles(new Map([[file, 'file.test.mjs']]));
  const event = (phase, data) => track({ type: `test:${phase}`, data });
  assert.equal(event('enqueue', fileEvent), undefined);
  assert.equal(event('dequeue', fileEvent), 'file.test.mjs');
  assert.equal(event('enqueue', caseEvent), undefined);
  assert.equal(event('dequeue', caseEvent), undefined);
  assert.equal(event('complete', caseEvent), undefined);
  assert.equal(event('complete', fileEvent), 'file.test.mjs');
  assert.equal(event('complete', fileEvent), undefined);
});

test('an untagged worker can exit with a matching case still outstanding', () => {
  const file = '/suite/file.test.mjs';
  const fileEvent = { __proto__: null, name: file, file, nesting: 0, line: 1, column: 1 };
  const track = trackNativeFiles(new Map([[file, 'file.test.mjs']]));
  track({ type: 'test:enqueue', data: fileEvent });
  track({ type: 'test:dequeue', data: fileEvent });
  track({ type: 'test:enqueue', data: { ...fileEvent } });
  assert.equal(track({ type: 'test:complete', data: fileEvent }), 'file.test.mjs');
});

test('local parallelism uses half the available cores up to four, or an override', () => {
  assert.equal(workerCount(100, {}, 16), 4);
  assert.equal(workerCount(100, {}, 7), 3);
  assert.equal(workerCount(100, {}, 1), 1);
  assert.equal(workerCount(3, {}, 16), 3);
  assert.equal(workerCount(0, {}, 16), 0);
  assert.equal(workerCount(100, { AR_TEST_CONCURRENCY: '6' }, 16), 6);
  for (const invalid of ['', '0', '-1', '2.5', 'Infinity', '9007199254740992']) {
    assert.equal(workerCount(100, { AR_TEST_CONCURRENCY: invalid }, 16), 4);
  }
  assert.equal(workerCount(100, { CI: 'true', AR_TEST_CONCURRENCY: '1' }, 2), 8);
  assert.equal(workerCount(3, { CI: '1' }, 2), 3);
});

test('suite deadline scales with the configured limit only when parallel files queue', () => {
  for (const [limit, seconds] of [[1, 7200], [2, 3600], [4, 1800], [8, 900], [16, 900]]) {
    const env = { AR_TEST_CONCURRENCY: String(limit) };
    assert.equal(suiteTimeoutMs(100, env, 16), seconds * 1000);
    for (const files of [0, 1, limit]) {
      assert.equal(suiteTimeoutMs(files, env, 16), 900_000);
    }
  }
  assert.equal(suiteTimeoutMs(100, {}, 16), 1_800_000);
  assert.equal(suiteTimeoutMs(4, {}, 16), 900_000);
  for (const files of [0, 1, 2, 8, 100]) {
    assert.equal(suiteTimeoutMs(files, { CI: 'true', AR_TEST_CONCURRENCY: '1' }, 2), 900_000);
  }
});

test('fixture commits, push and fetch skip auto-maintenance in a fresh home', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'fixture-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  mkdirSync(home);
  const trace = path.join(root, 'git-trace.jsonl');
  const env = fixtureGitEnv({ ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '9', GIT_CONFIG_KEY_8: 'maintenance.auto', GIT_CONFIG_VALUE_8: 'true',
    GIT_CONFIG_PARAMETERS: 'invalid inherited config',
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_TRACE2_EVENT: trace });
  assert.equal(env.GIT_CONFIG_KEY_8, undefined);
  assert.equal(env.GIT_CONFIG_PARAMETERS, undefined);
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', timeout: 10_000 }).trim();
  git('init', '--quiet', '--template=');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'fixture');
  git('init', '--quiet', '--bare', '--template=', path.join(root, 'remote.git'));
  // Git transport strips command config on the receiving side. Configure that
  // separate fixture explicitly; the runner environment controls the client.
  git('--git-dir', path.join(root, 'remote.git'), 'config', 'maintenance.auto', 'false');
  git('push', '--quiet', path.join(root, 'remote.git'), 'HEAD:refs/heads/fixture');
  git('fetch', '--quiet', path.join(root, 'remote.git'), 'refs/heads/fixture');
  for (const [key, value] of [['maintenance.auto', 'false'], ['gc.auto', '0'], ['gc.autoDetach', 'false']]) {
    assert.equal(git('config', '--get', key), value);
  }
  const events = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const command of ['commit', 'push', 'fetch']) {
    assert.ok(events.some(event => event.event === 'start' && event.argv.includes(command)), command);
  }
  assert.deepEqual(events.filter(event => ['start', 'child_start'].includes(event.event)
    && event.argv?.includes('maintenance')), []);
});

test('measured order is longest first with deterministic ties and unknown files', () => {
  assert.deepEqual([...SERIAL_TEST_FILES], ['test/smv.test.mjs']);
  const files = ['e', 'd', 'c', 'b', 'a'];
  const durations = { a: 8, b: 7, c: 6, d: 5 };
  const expected = ['a', 'b', 'e', 'c', 'd'];
  assert.deepEqual(orderFiles(files, durations), expected);
  assert.deepEqual(orderFiles([...files].reverse(), durations), expected);
  assert.deepEqual(orderFiles(['z', 'a', 'b'], {}), ['a', 'b', 'z']);
  assert.deepEqual(orderFiles([], {}), []);
});

test('full shards partition every file exactly once with deterministic measured balance', () => {
  const files = ['a', 'b', 'c', 'd', 'e'];
  const durations = { a: 8, b: 7, c: 6, d: 5, e: 4 };
  const shards = planFullShards(files, durations);
  assert.deepEqual(shards, [['a', 'd', 'e'], ['b', 'c']]);
  assert.deepEqual(planFullShards([...files].reverse(), durations), shards);
  assert.deepEqual(shards.flat().sort(), [...files].sort());
  assert.equal(new Set(shards.flat()).size, files.length);
  assert.deepEqual(planFullShards([], {}), [[], []]);
  assert.deepEqual(planFullShards(['only'], {}), [['only'], []]);
});

test('full-shard CLI plans cover the complete inventory and reject mixed selectors', () => {
  const runner = path.join(import.meta.dirname, 'run-tests.mjs');
  const env = { ...process.env };
  for (const key of ['AR_TEST_PR_BASE', 'AR_TEST_PR_SHARD', 'AR_TEST_FULL_SHARD']) delete env[key];
  const plan = (extra = {}) => JSON.parse(execFileSync(process.execPath, [runner, '--dry-run'], {
    env: { ...env, ...extra }, encoding: 'utf8', timeout: 10_000,
  }));
  const full = plan();
  const parts = ['0', '1'].map(index => plan({ AR_TEST_FULL_SHARD: index }));
  const actual = parts.flatMap(part => part.files);
  assert.deepEqual([...actual].sort(), [...full.files].sort());
  assert.equal(new Set(actual).size, full.files.length);
  assert.ok(parts.every(part => part.selectedCount === full.files.length));
  for (const extra of [{ AR_TEST_FULL_SHARD: '2' },
    { AR_TEST_FULL_SHARD: '0', AR_TEST_PR_BASE: 'HEAD' }]) {
    const result = spawnSync(process.execPath, [runner, '--dry-run'], {
      env: { ...env, ...extra }, encoding: 'utf8', timeout: 10_000,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /AR_TEST_FULL_SHARD requires the full suite/);
  }
});

function singleFlightFixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-share-'));
  const checkout = path.join(root, 'checkout');
  const testDir = path.join(checkout, 'test');
  mkdirSync(path.join(testDir, 'adapters'), { recursive: true });
  copyFileSync(path.join(import.meta.dirname, 'run-tests.mjs'), path.join(testDir, 'run-tests.mjs'));
  for (const name of ['src', 'node_modules', 'test/helpers']) {
    symlinkSync(path.join(import.meta.dirname, '..', name), path.join(checkout, name), 'dir');
  }
  writeFileSync(path.join(checkout, '.gitignore'), '/scratch/\n/node_modules\n/data/\n');
  const release = path.join(root, 'release');
  const starts = path.join(root, 'starts');
  const held = 'held.test.mjs', other = 'other.test.mjs';
  writeFileSync(path.join(testDir, held), `
    import assert from 'node:assert/strict';
    import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
    import { test } from 'node:test';
    import { setTimeout as delay } from 'node:timers/promises';
    appendFileSync(${JSON.stringify(starts)}, 'held\\n');
    if (process.env.RUNNER_FIXTURE_CHECK_SHARE_ENV) assert.equal(process.env.AR_TEST_NO_SHARE, undefined);
    if (process.env.RUNNER_FIXTURE_HOLD) {
      while (!existsSync(${JSON.stringify(release)})) await delay(20);
      if (process.env.RUNNER_FIXTURE_HOLD === '1') assert.fail('synthetic suite failure');
    }
    if (process.env.RUNNER_FIXTURE_LEAK) mkdirSync(${JSON.stringify(path.join(checkout, 'data'))});
    if (process.env.RUNNER_FIXTURE_ABI) test('loads native binding', () => {
      throw Object.assign(new Error('NODE_MODULE_VERSION 99. This version of Node.js requires NODE_MODULE_VERSION 147.'),
        { code: 'ERR_DLOPEN_FAILED' });
    });
  `);
  writeFileSync(path.join(testDir, other), `
    import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(starts)}, 'other\\n');
  `);
  const env = fixtureGitEnv({ ...process.env, CI: 'false', ADVERSARIAL_REVIEW_TEST_TEMP_BASE: root });
  delete env.NODE_TEST_CONTEXT;
  const git = (...args) => execFileSync('git', args, { cwd: checkout, env, timeout: 10_000 }).toString().trim();
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture', '--allow-empty');
  git('init', '-q', '--template=');
  git('add', '--all');
  commit();
  const marker = path.join(checkout, 'scratch', 'test-runner', SANDBOX_OWNER_MARKER);
  const runs = [];
  const run = (file = held, extraEnv = {}) => {
    const child = spawn(process.execPath, [path.join(testDir, 'run-tests.mjs'), file], {
      cwd: checkout, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
    });
    const result = { child, stderr: '', stdout: '' };
    child.stdout.setEncoding('utf8').on('data', chunk => { result.stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { result.stderr += chunk; });
    result.done = new Promise(resolve => child.on('close', status => resolve(status)));
    runs.push(result);
    return result;
  };
  t.after(async () => {
    writeFileSync(release, '');
    await Promise.all(runs.map(result => result.done));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, testDir, held, other, marker, starts, release, run, commit };
}

async function waitForFixture(check, description) {
  const deadline = Date.now() + 10_000;
  while (!check() && Date.now() < deadline) await delay(20);
  assert.ok(check(), description);
}

test('identical local runners share the live result without starting another coordinator', async t => {
  const { testDir, held, other, marker, starts, release, run, commit } = singleFlightFixture(t);
  const edited = path.join(testDir, other);
  appendFileSync(edited, '// first unstaged edit\n');
  const initialBytes = readFileSync(edited);
  const first = run(held, { RUNNER_FIXTURE_HOLD: '1' });
  await waitForFixture(() => existsSync(starts), 'owner started the fixture');
  const duplicate = run();
  await waitForFixture(() => /Waiting for an identical local test run/.test(duplicate.stderr), 'duplicate joined the owner');
  assert.equal(duplicate.child.exitCode, null);
  assert.equal(readFileSync(starts, 'utf8'), 'held\n');

  const differentSelection = run(other);
  assert.equal(await differentSelection.done, 0, differentSelection.stderr);
  const hammer = run(held, { AR_TEST_NO_SHARE: '1', RUNNER_FIXTURE_CHECK_SHARE_ENV: '1' });
  assert.equal(await hammer.done, 0, hammer.stderr);
  assert.match(hammer.stderr, /Test plan:/);
  assert.match(hammer.stdout, /TAP version/);
  const ci = run(held, { CI: 'true' });
  assert.equal(await ci.done, 0, ci.stderr);
  assert.doesNotMatch(ci.stderr, /Waiting for an identical local test run/);
  appendFileSync(edited, '// another unstaged edit with the same Git status\n');
  const changedTree = run();
  assert.equal(await changedTree.done, 0, changedTree.stderr);
  writeFileSync(edited, initialBytes);
  commit(); // Same tree, new HEAD.
  const differentHead = run();
  assert.equal(await differentHead.done, 0, differentHead.stderr);
  assert.equal(readFileSync(starts, 'utf8'), 'held\nother\nheld\nheld\nheld\nheld\n');

  writeFileSync(release, '');
  assert.equal(await first.done, 1, first.stderr);
  assert.equal(await duplicate.done, 1, duplicate.stderr);
  const summary = /^Test suite: 1 files, 1 failed, .*$/m;
  assert.match(first.stderr, summary);
  assert.equal(duplicate.stderr.match(summary)?.[0], first.stderr.match(summary)[0]);
  assert.match(duplicate.stderr, /Reused the running local test result \(exit 1\)/);
  assert.doesNotMatch(duplicate.stderr, /Test plan:|Test sandbox cleanup:/);
  assert.equal(duplicate.stdout, '');
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')).runs, []);
});

test('a local runner reclaims a stale flight even if the owner PID is live again', async t => {
  const { held, marker, starts, release, run } = singleFlightFixture(t);
  const first = run(held, { RUNNER_FIXTURE_HOLD: '1' });
  await waitForFixture(() => existsSync(starts), 'owner started the fixture');
  const abandoned = JSON.parse(readFileSync(marker, 'utf8'));
  const [record] = abandoned.runs;
  writeFileSync(release, '');
  assert.equal(await first.done, 1, first.stderr);
  record.pid = process.pid;
  writeFileSync(path.join(path.dirname(marker), `.flight-${record.id}.lock`), '');
  writeFileSync(marker, JSON.stringify(abandoned));

  const replacement = run();
  assert.equal(await replacement.done, 0, replacement.stderr);
  assert.match(replacement.stderr, /Test plan:/);
  assert.equal(readFileSync(starts, 'utf8'), 'held\nheld\n');
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')).runs, []);
});

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) test(`a waiter takes over when its owner receives ${signal}`, async t => {
  const { held, starts, run } = singleFlightFixture(t);
  const owner = run(held, { RUNNER_FIXTURE_HOLD: '1' });
  await waitForFixture(() => existsSync(starts), 'owner started the fixture');
  const waiter = run();
  await waitForFixture(() => /Waiting for an identical local test run/.test(waiter.stderr), 'waiter joined the owner');
  assert.ok(owner.child.kill(signal));
  assert.equal(await owner.done, 128 + constants.signals[signal], owner.stderr);
  assert.equal(await waiter.done, 0, waiter.stderr);
  assert.match(waiter.stderr, /Test plan:/);
  assert.equal(readFileSync(starts, 'utf8'), 'held\nheld\n');
});

test('timings and checkpoint requests each run while an identical owner is active', async t => {
  const { root, held, starts, run } = singleFlightFixture(t);
  const owner = run(held, { RUNNER_FIXTURE_HOLD: '1' });
  await waitForFixture(() => existsSync(starts), 'owner started the fixture');
  const timings = path.join(root, 'timings.json');
  const checkpoint = path.join(root, 'checkpoint.jsonl');
  const timingRun = run(held, { AR_TEST_TIMINGS: timings });
  const checkpointRun = run(held, { AR_TEST_CHECKPOINT: checkpoint });
  assert.equal(await timingRun.done, 0, timingRun.stderr);
  assert.equal(await checkpointRun.done, 0, checkpointRun.stderr);
  assert.equal(owner.child.exitCode, null);
  assert.deepEqual(JSON.parse(readFileSync(timings, 'utf8')).files.map(file => file.file), [`test/${held}`]);
  const journal = readFileSync(checkpoint, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(journal.map(entry => entry.type), ['plan', 'completed']);
  assert.equal(journal[1].file, `test/${held}`);
});

test('a native-addon report request runs while an identical owner is active', async t => {
  const { root, held, starts, run } = singleFlightFixture(t);
  const owner = run(held, { RUNNER_FIXTURE_HOLD: 'pass' });
  await waitForFixture(() => existsSync(starts), 'owner started the fixture');
  const report = path.join(root, 'native-addon.json');
  const validation = run(held, { AR_TEST_NATIVE_ADDON_REPORT: report, RUNNER_FIXTURE_ABI: '1' });
  assert.equal(await validation.done, 1, validation.stderr);
  assert.equal(owner.child.exitCode, null);
  assert.match(validation.stdout, /not ok \d+ - loads native binding/);
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), ['runtime ABI 147 cannot load native addon ABI 99']);
});

test('a checkout data leak is reported to the waiter as the failure reason', async t => {
  const { held, starts, release, run } = singleFlightFixture(t);
  const owner = run(held, { RUNNER_FIXTURE_HOLD: 'pass', RUNNER_FIXTURE_LEAK: '1' });
  await waitForFixture(() => existsSync(starts), 'owner started the fixture');
  const waiter = run();
  await waitForFixture(() => /Waiting for an identical local test run/.test(waiter.stderr), 'waiter joined the owner');
  writeFileSync(release, '');
  assert.equal(await owner.done, 1, owner.stderr);
  assert.equal(await waiter.done, 1, waiter.stderr);
  assert.match(waiter.stderr, /Test suite wrote into the checkout data directory:\n\(directory created\)/);
  assert.doesNotMatch(waiter.stderr, /0 failed/);
});

test('controller and repair CLI suites are scheduled ahead of median-duration files', () => {
  const durations = JSON.parse(readFileSync(new URL('./fixtures/suite-durations.json', import.meta.url), 'utf8'));
  const controller = 'test/hamcontrollerscript-01.test.mjs';
  const repair = 'test/repairdispatchread-01.test.mjs';
  const unmeasured = 'test/a-new-fixture.test.mjs';
  const order = orderFiles([unmeasured, controller, repair], durations);
  assert.deepEqual(order, [controller, repair, unmeasured]);
});

test('measured retirement and broker suites are scheduled ahead of an unmeasured file', () => {
  const durations = JSON.parse(readFileSync(new URL('./fixtures/suite-durations.json', import.meta.url), 'utf8'));
  const retirement = 'test/retire-legacy-repair.test.mjs';
  const broker = 'test/reviewer-broker.test.mjs';
  const unmeasured = 'test/a-new-fixture.test.mjs';
  assert.deepEqual(orderFiles([unmeasured, broker, retirement], durations), [retirement, broker, unmeasured]);
});

for (const compactPasses of [false, true]) for (const failure of [false, true]) test(`exclusive phase completes before parallel work and aggregates TAP (failure=${failure}, compact=${compactPasses})`, t => {
  const root = mkdtempSync(path.join(tmpdir(), 'serial-phase-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['serial.mjs', 'a.mjs', 'b.mjs'];
  const paths = Object.fromEntries(files.map(file => [file, path.join(root, file)]));
  const done = path.join(root, 'done');
  writeFileSync(paths['serial.mjs'], `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    test('exclusive assertion', t => {
      t.diagnostic('exclusive diagnostic retained');
      writeFileSync(${JSON.stringify(done)}, '');
      assert.equal(${failure}, false);
    });
  `);
  for (const file of ['a.mjs', 'b.mjs']) writeFileSync(paths[file], `
    import assert from 'node:assert/strict';
    import { existsSync } from 'node:fs';
    assert.ok(existsSync(${JSON.stringify(done)}), 'exclusive file has completed');
  `);
  const config = path.join(root, 'config.json'), report = path.join(root, 'report.json');
  writeFileSync(config, JSON.stringify({ files, paths, logDir: root, reportPath: report,
    compactPasses, nodeArgs: [], serialFiles: ['serial.mjs'], parallelFiles: files.slice(1), concurrency: 2 }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [helper, config],
    { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, failure ? 1 : 0, child.stdout + child.stderr);
  assert.equal((child.stdout.match(/^1\.\./gm) ?? []).length, 1, child.stdout);
  assert.match(child.stdout, /^1\.\.3$/m);
  assert.match(child.stdout, /^# tests 3$/m);
  assert.match(child.stdout, /exclusive diagnostic retained/);
  assert.match(child.stdout, new RegExp(`^# fail ${failure ? 1 : 0}$`, 'm'));
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).files.length, 3);
  if (failure) {
    assert.match(child.stderr, /Failed test file: serial.mjs/);
    assert.match(child.stdout, /ERR_ASSERTION/);
  }
  const details = child.stdout.match(/^\s+---$/gm) ?? [];
  assert.equal(details.length, compactPasses ? Number(failure) : 3);
});

for (const failure of [false, true]) test(`real parallel processes report every file and propagate failure=${failure}`, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'parallel-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['b.mjs', 'a.mjs'];
  const paths = Object.fromEntries(files.map((file) => [file, path.join(root, file)]));
  const preload = path.join(root, 'preload.mjs');
  writeFileSync(preload, 'globalThis.parallelFixturePreloaded = true;');
  const assertPreloaded = "import assert from 'node:assert/strict'; assert.equal(globalThis.parallelFixturePreloaded, true);";
  writeFileSync(paths['a.mjs'], `${assertPreloaded} console.log('fixture-a'); process.exitCode = ${failure ? 9 : 0};`);
  writeFileSync(paths['b.mjs'], `${assertPreloaded} console.log('fixture-b');`);
  const reportPath = path.join(root, 'report.json');
  const checkpointPath = path.join(root, 'checkpoint.jsonl');
  const config = path.join(root, 'config.json');
  writeFileSync(config, JSON.stringify({ files, paths, logDir: root, nodeArgs: ['--import', preload], reportPath,
    checkpointPath, parallelFiles: files, concurrency: 2 }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [helper, config], { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, failure ? 1 : 0, child.stderr);
  assert.match(child.stdout, /fixture-a[\s\S]*fixture-b/);
  if (failure) assert.match(child.stderr, /Failed test file: a.mjs/);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(report.files.map((r) => r.file), ['a.mjs', 'b.mjs']);
  assert.ok(report.files.every((r) => r.durationMs > 0));
  assert.ok(report.wallMs > 0);
  const journal = readFileSync(checkpointPath, 'utf8');
  const [plan, ...outcomes] = journal.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(plan, { type: 'plan', version: 1, nodeVersion: process.version, concurrency: 2, files });
  assert.deepEqual(outcomes.sort((a, b) => a.file.localeCompare(b.file)),
    report.files.map(({ file, status, durationMs }) => ({ type: 'completed', file, status, durationMs })));
  const duplicate = spawnSync(process.execPath, [helper, config],
    { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(duplicate.status, 1, duplicate.stdout + duplicate.stderr);
  assert.match(duplicate.stderr, /EEXIST/);
  assert.equal(readFileSync(checkpointPath, 'utf8'), journal);
});

test('a checkpoint write error fails the invocation after the native workers finish', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'checkpoint-write-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['a.mjs', 'b.mjs'];
  const paths = Object.fromEntries(files.map(file => [file, path.join(root, file)]));
  for (const file of files) writeFileSync(paths[file], `import test from 'node:test'; test('${file}', () => {});`);
  const checkpointPath = path.join(root, 'checkpoint.jsonl');
  const config = path.join(root, 'config.json');
  writeFileSync(config, JSON.stringify({ files, paths, logDir: root, nodeArgs: [],
    checkpointPath, parallelFiles: files, concurrency: 2 }));
  const preload = path.join(root, 'write-error.mjs');
  writeFileSync(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, data, ...options) => {
      if (typeof file === 'number' && typeof data === 'string' && data.startsWith('{"type":"completed"')) {
        throw new Error('simulated checkpoint I/O error');
      }
      return write(file, data, ...options);
    };
    syncBuiltinESMExports();
  `);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ['--import', preload, helper, config],
    { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, 1, child.stdout + child.stderr);
  assert.match(child.stderr, /Test checkpoint write failed: Error: simulated checkpoint I\/O error/);
  assert.match(child.stderr, /Test suite: 2 files, 0 failed/);
  assert.match(child.stdout, /^# pass 2$/m);
  assert.doesNotMatch(readFileSync(checkpointPath, 'utf8'), /"type":"completed"/);
});

for (const [files, ci, seconds] of [[1, 'false', 900], [2, 'false', 7200], [1, 'true', 900], [2, 'true', 900]]) test(`suite timeout bounds ${files} files with CI=${ci} and removes the running sandbox`, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-deadline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ready = path.join(root, 'ready');
  const hook = path.join(root, 'deadline.mjs');
  writeFileSync(hook, `
    import { existsSync } from 'node:fs';
    import { ChildProcess } from 'node:child_process';
    const emit = ChildProcess.prototype.emit;
    const started = new Set();
    ChildProcess.prototype.emit = function (event, ...args) {
      const result = emit.call(this, event, ...args);
      // Observe only after the runner's message handler has recorded the file.
      if (event === 'message' && args[0].phase === 'started') started.add(args[0].file);
      return result;
    };
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms, ...args) => {
      if (ms !== ${seconds * 1000}) return schedule(callback, ms, ...args);
      const check = () => started.has('test/hq-root-runner-probe.test.mjs')
        && started.size === ${ci === 'true' ? files : 1} && existsSync(${JSON.stringify(ready)})
        ? callback(...args) : schedule(check, 10);
      return schedule(check, 10);
    };
  `);
  const env = { ...process.env, ADVERSARIAL_REVIEW_TEST_TEMP_BASE: root,
    HQ_ROOT_FIXTURE_HOLD: ready, HQ_ROOT_FIXTURE_FAIL: '0', CI: ci, AR_TEST_CONCURRENCY: '1' };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ['--import', hook,
    path.join(import.meta.dirname, 'run-tests.mjs'), 'hq-root-runner-probe.test.mjs',
    ...(files > 1 ? ['hq-root.test.mjs'] : [])], {
    encoding: 'utf8', env, timeout: 30_000,
  });
  assert.equal(child.status, 1, child.stdout + child.stderr);
  assert.match(child.stderr, new RegExp(`Test suite timed out after ${seconds} seconds`));
  const waiting = files === 2 && ci === 'false' ? 1 : 0;
  assert.match(child.stderr, new RegExp(`${waiting} files waiting to start\\. Active test files: [^\\n]*test/hq-root-runner-probe\\.test\\.mjs`));
  assert.equal(readdirSync(root).some((file) => file.startsWith('art-')), false);
});

test('deadline tracking removes an out-of-order completed file and counts only queued files', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-completion-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.dirname(import.meta.dirname);
  mkdirSync(path.join(root, 'test', 'fixtures'), { recursive: true });
  mkdirSync(path.join(root, 'test', 'adapters'));
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(root, 'test', 'run-tests.mjs'), readFileSync(path.join(repo, 'test/run-tests.mjs')));
  for (const name of ['src', 'node_modules', 'test/helpers']) {
    symlinkSync(path.join(repo, name), path.join(root, name), 'dir');
  }
  const held = 'test/a-held.test.mjs', finished = 'test/b-finished.test.mjs';
  // Match the file wrapper's name and source location on Node 22.
  writeFileSync(path.join(root, held), `test(import.meta.filename, () => {});
    import test from 'node:test';
    test('held until the deadline', () => new Promise(resolve => setTimeout(resolve, 60_000)));
  `);
  writeFileSync(path.join(root, finished), "import test from 'node:test'; test('finished first', () => {});");
  writeFileSync(path.join(root, 'test/fixtures/suite-durations.json'), '{}');
  const hook = path.join(root, 'deadline.mjs');
  writeFileSync(hook, `
    import { ChildProcess } from 'node:child_process';
    const emit = ChildProcess.prototype.emit;
    const active = new Set(), completed = new Set();
    ChildProcess.prototype.emit = function (event, ...args) {
      const result = emit.call(this, event, ...args);
      if (event === 'message') {
        const { file, phase } = args[0];
        if (phase === 'started') active.add(file);
        if (phase === 'completed') { active.delete(file); completed.add(file); }
      }
      return result;
    };
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms, ...args) => {
      if (ms !== 900_000) return schedule(callback, ms, ...args);
      const check = () => active.has(${JSON.stringify(held)}) && completed.has(${JSON.stringify(finished)})
        ? callback(...args) : schedule(check, 10);
      return schedule(check, 10);
    };
  `);
  const env = { ...process.env, ADVERSARIAL_REVIEW_TEST_TEMP_BASE: root, CI: 'true',
    AR_TEST_CHECKPOINT: 'checkpoint.jsonl', AR_TEST_TIMINGS: 'timings.json' };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ['--import', hook, path.join(root, 'test/run-tests.mjs')], {
    cwd: root, encoding: 'utf8', env, timeout: 20_000,
  });
  assert.equal(child.error, undefined, child.stdout + child.stderr);
  assert.equal(child.status, 1, child.stdout + child.stderr);
  assert.match(child.stderr, /Test suite timed out after 900 seconds/);
  assert.match(child.stderr, /0 files waiting to start\. Active test files: test\/a-held\.test\.mjs\./);
  assert.doesNotMatch(child.stderr, /Active test files: [^\n]*b-finished/);
  assert.equal(existsSync(path.join(root, 'timings.json')), false);
  const [plan, outcome, ...remaining] = readFileSync(path.join(root, 'checkpoint.jsonl'), 'utf8')
    .trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(plan, { type: 'plan', version: 1, nodeVersion: process.version,
    concurrency: 2, files: [held, finished] });
  assert.deepEqual(outcome, { type: 'completed', file: finished, status: 0, durationMs: outcome.durationMs });
  assert.ok(outcome.durationMs > 0);
  assert.deepEqual(remaining, []);
  assert.equal(readdirSync(root).some(file => file.startsWith('art-')), false);
});

test('coordinator finishes native workers after its parent disconnects IPC', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-disconnect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = path.join(root, 'disconnected');
  const file = 'fixture.mjs', fixture = path.join(root, file);
  writeFileSync(fixture, `
    import assert from 'node:assert/strict';
    import { existsSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    for (let i = 0; i < 500 && !existsSync(${JSON.stringify(release)}); i++) await delay(10);
    assert.ok(existsSync(${JSON.stringify(release)}), 'parent disconnected before worker completes');
  `);
  const config = path.join(root, 'config.json'), reportPath = path.join(root, 'report.json');
  writeFileSync(config, JSON.stringify({ files: [file], paths: { [file]: fixture },
    logDir: root, nodeArgs: [], parallelFiles: [file], concurrency: 1, reportPath }));
  const launcher = path.join(root, 'launcher.mjs');
  writeFileSync(launcher, `
    import { fork } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const child = fork(${JSON.stringify(helper)}, [${JSON.stringify(config)}], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    child.once('message', () => child.disconnect());
    child.once('disconnect', () => writeFileSync(${JSON.stringify(release)}, ''));
    child.once('close', code => { process.exitCode = code ?? 1; });
  `);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [launcher], { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.doesNotMatch(child.stderr, /ERR_IPC_CHANNEL_CLOSED|Unhandled 'error'/);
  assert.equal(JSON.parse(readFileSync(reportPath, 'utf8')).files[0].status, 0);
});

test('native scheduling overlaps files within the configured worker bound', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'parallel-bound-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const active = path.join(root, 'active'), ready = path.join(root, 'ready');
  mkdirSync(active); mkdirSync(ready);
  const files = ['a.mjs', 'b.mjs', 'c.mjs', 'd.mjs'];
  const paths = Object.fromEntries(files.map(file => [file, path.join(root, file)]));
  for (const [index, file] of files.entries()) writeFileSync(paths[file], `
    import assert from 'node:assert/strict';
    import { readdirSync, writeFileSync, unlinkSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    const marker = ${JSON.stringify(active)} + '/' + process.pid;
    writeFileSync(marker, '');
    assert.ok(readdirSync(${JSON.stringify(active)}).length <= 2, 'worker bound');
    if (${index} < 2) {
      writeFileSync(${JSON.stringify(ready)} + '/' + process.pid, '');
      // The first two files must coexist; a serial scheduler cannot pass.
      while (readdirSync(${JSON.stringify(ready)}).length < 2) await delay(10);
    }
    unlinkSync(marker);
  `);
  const config = path.join(root, 'config.json');
  writeFileSync(config, JSON.stringify({ files, paths, logDir: root,
    nodeArgs: [], parallelFiles: files, concurrency: 2 }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [helper, config],
    { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(readdirSync(ready).length, 2);
  assert.equal(readdirSync(active).length, 0);
});


for (const failure of [false, true]) test(`exclusive phase preserves aggregate output and failure=${failure}`, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'parallel-phases-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const done = path.join(root, 'done');
  const files = ['serial.mjs', 'a.mjs', 'b.mjs'];
  const paths = Object.fromEntries(files.map(file => [file, path.join(root, file)]));
  writeFileSync(paths['serial.mjs'], `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    test('exclusive', t => {
      writeFileSync(${JSON.stringify(done)}, '');
      t.diagnostic('phase diagnostic retained');
      assert.equal(${failure}, false);
    });
  `);
  for (const file of files.slice(1)) writeFileSync(paths[file], `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { existsSync } from 'node:fs';
    test('parallel', () => assert.ok(existsSync(${JSON.stringify(done)})));
  `);
  const config = path.join(root, 'config.json'), reportPath = path.join(root, 'report.json');
  writeFileSync(config, JSON.stringify({ files, paths, logDir: root, reportPath,
    nodeArgs: [], serialFiles: ['serial.mjs'], parallelFiles: files.slice(1), concurrency: 2 }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [helper, config],
    { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, failure ? 1 : 0, child.stdout + child.stderr);
  assert.equal(child.stdout.match(/^1\.\.3$/gm)?.length, 1, child.stdout);
  assert.match(child.stdout, /# tests 3/);
  assert.match(child.stdout, new RegExp(`# fail ${failure ? 1 : 0}`));
  assert.match(child.stdout, /phase diagnostic retained/);
  assert.equal(JSON.parse(readFileSync(reportPath)).files.length, 3);
  if (failure) assert.match(child.stderr, /Failed test file: serial.mjs/);
});

test('full-run shard selection is not inherited by workers or nested explicit runners', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'full-shard-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.dirname(import.meta.dirname);
  mkdirSync(path.join(root, 'test', 'adapters'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(root, 'test', 'run-tests.mjs'),
    readFileSync(path.join(repo, 'test/run-tests.mjs')));
  for (const name of ['src', 'node_modules', 'test/helpers']) {
    symlinkSync(path.join(repo, name), path.join(root, name), 'dir');
  }
  const runner = path.join(root, 'test/run-tests.mjs');
  writeFileSync(path.join(root, 'test', 'probe.test.mjs'), `
    import assert from 'node:assert/strict';
    import { execFileSync } from 'node:child_process';
    import test from 'node:test';
    test('nested explicit selection', () => {
      assert.equal(process.env.AR_TEST_FULL_SHARD, undefined);
      const plan = JSON.parse(execFileSync(process.execPath,
        [${JSON.stringify(runner)}, 'probe.test.mjs', '--dry-run'],
        { encoding: 'utf8', timeout: 10_000 }));
      assert.deepEqual(plan.files, ['test/probe.test.mjs']);
    });
  `);
  const env = { ...process.env, AR_TEST_FULL_SHARD: '0',
    ADVERSARIAL_REVIEW_TEST_TEMP_BASE: root };
  for (const key of ['NODE_TEST_CONTEXT', 'AR_TEST_PR_BASE', 'AR_TEST_PR_SHARD']) delete env[key];
  const child = spawnSync(process.execPath, [runner],
    { cwd: root, env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.error, undefined, child.stdout + child.stderr);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stderr, /1 files, 0 exclusive, 1 parallel workers/);
  assert.match(child.stdout, /# pass 1/);
});

test('runner executes measured order across double-digit worker ranks', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'native-order-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.dirname(import.meta.dirname);
  mkdirSync(path.join(root, 'test', 'fixtures'), { recursive: true });
  mkdirSync(path.join(root, 'test', 'adapters'));
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(root, 'test', 'run-tests.mjs'),
    readFileSync(path.join(import.meta.dirname, 'run-tests.mjs')));
  for (const name of ['src', 'node_modules']) {
    symlinkSync(path.join(repo, name), path.join(root, name), 'dir');
  }
  mkdirSync(path.join(root, 'test', 'helpers'));
  for (const name of readdirSync(path.join(repo, 'test/helpers'))) {
    symlinkSync(path.join(repo, 'test/helpers', name), path.join(root, 'test/helpers', name));
  }
  const trace = path.join(root, 'order');
  const names = Array.from({ length: 12 }, (_, n) => `test/f${String(n).padStart(2, '0')}.test.mjs`);
  for (const file of names) writeFileSync(path.join(root, file), `
    import test from 'node:test';
    import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(trace)}, ${JSON.stringify(file + '\n')});
    test('ordered fixture', () => {});
  `);
  writeFileSync(path.join(root, 'test', 'fixtures', 'suite-durations.json'),
    JSON.stringify(Object.fromEntries(names.map((file, n) => [file, n + 1]))));
  // Force one slot to observe dispatch order independently of CPU capacity.
  const env = { ...process.env, CI: 'false', AR_TEST_CONCURRENCY: '1',
    ADVERSARIAL_REVIEW_TEST_TEMP_BASE: root, AR_TEST_TIMINGS: 'timings.json' };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [path.join(root, 'test', 'run-tests.mjs')],
    { cwd: root, env, encoding: 'utf8', timeout: 45_000 });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stderr, /12 files, 0 exclusive, 1 parallel workers/);
  assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n'), names.reverse());
  const report = JSON.parse(readFileSync(path.join(root, 'timings.json'), 'utf8'));
  assert.equal(report.files.length, names.length);
  assert.ok(report.files.every(file => file.status === 0));
  assert.equal(readdirSync(root).some(file => file.startsWith('art-')), false);
});

test('completed test flights expire even if a waiter PID has been reused', async t => {
  const { marker, run } = singleFlightFixture(t);
  assert.equal(await run().done, 0);
  writeFileSync(marker, JSON.stringify({ version: 1, runs: [{ id: 'completed',
    finishedAt: Date.now() - 60 * 60_000, result: { status: 0 }, waiters: [{ pid: process.pid }],
  }] }));
  assert.equal(await run().done, 0);
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')).runs, []);
});
