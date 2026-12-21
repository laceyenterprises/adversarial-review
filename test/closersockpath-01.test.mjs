import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';
import { refundInconclusiveExhaustion } from '../src/ama/closure-budget-escalation.mjs';
import { createValidationScratch, HAMMER_SCRATCH_LINK, HAMMER_TEMPDIR_LINK, reapValidationScratch,
  validationScratchEnv } from '../src/ama/hammer-validation-scratch.mjs';
import { hammerScratchEnvironment } from './helpers/closer-dispatch-fixture.mjs';

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;
const socketFault = 'harness-fault:socket-path';
const diagnostics = JSON.parse(readFileSync(new URL('./fixtures/hammer-socket-diagnostics.json', import.meta.url)));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ar-sock-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('pytest basetemp relocation preserves flags across shell quoting styles', () => {
  const root = '/tmp/ar-hv-12345678';
  for (const option of [
    '--basetemp=/long/run/tmp-tests',
    '--basetemp="/long/run with spaces/tmp-tests"',
    "--basetemp='/long/run with spaces/tmp-tests'",
    '--basetemp="/long/run with \\"quotes\\"/tmp-tests"',
    '--basetemp=/first --basetemp="/last path"',
  ]) {
    const env = { HAM_RUN_DIR: '/long/run', PYTEST_ADDOPTS: `-q ${option} -o tmp_path_retention_count=1` };
    const relocated = validationScratchEnv(env, root);
    const basetemps = option.includes('/first') ? `--basetemp=${root}/p --basetemp=${root}/p` : `--basetemp=${root}/p`;
    assert.equal(relocated.PYTEST_ADDOPTS, `-q ${basetemps} -o tmp_path_retention_count=1`);
    assert.equal(env.PYTEST_ADDOPTS, `-q ${option} -o tmp_path_retention_count=1`);
  }
  const flags = '-q -k test_basetemp --custom-basetemp=/keep';
  assert.equal(validationScratchEnv({ HAM_RUN_DIR: '/long/run', PYTEST_ADDOPTS: flags }, root).PYTEST_ADDOPTS, flags);
  assert.equal(validationScratchEnv({ HAM_RUN_DIR: '/long/run' }, root).PYTEST_ADDOPTS, undefined);
  assert.equal(validationScratchEnv({ HAM_RUN_DIR: '/long/run', PYTEST_ADDOPTS: '--basetemp=/old' },
    '/tmp/a b').PYTEST_ADDOPTS, "--basetemp='/tmp/a b/p'");
});

test('validation binds a real Unix socket and resolves a local module from a deep checkout', t => {
  const root = fixture(t);
  const checkout = join(root, 'checkout-'.repeat(15));
  mkdirSync(checkout);
  writeFileSync(join(checkout, 'dependency.cjs'), 'module.exports = 42;');
  writeFileSync(join(checkout, 'socket-test.cjs'), `
    const assert = require('node:assert/strict');
    const { lstatSync, mkdirSync, realpathSync } = require('node:fs');
    const { createServer } = require('node:net');
    const { tmpdir } = require('node:os');
    const { dirname, join } = require('node:path');
    const root = tmpdir();
    assert.equal(realpathSync(root), root);
    assert.equal(lstatSync(root).mode & 0o777, 0o700);
    assert.equal(lstatSync(root).uid, process.getuid());
    assert.equal(process.env.TMP, root);
    assert.equal(process.env.TEMP, root);
    assert.equal(process.env.PYTEST_ADDOPTS, '--quiet --basetemp=' + join(root, 'p'));
    assert.equal(require('./dependency.cjs'), 42);
    const socket = join(root, 'fixture-gateway-abcdef/longer/run/gateway-runtime.sock');
    assert.ok(Buffer.byteLength(socket) <= 92);
    mkdirSync(dirname(socket), { recursive: true });
    const server = createServer().listen(socket, () => {
      assert.ok(lstatSync(socket).isSocket());
      console.log('scratch=' + root);
      server.close();
    });
  `);
  const result = spawnSync(process.execPath, [validator, '--', process.execPath, './socket-test.cjs'], {
    cwd: checkout, encoding: 'utf8', timeout: 10_000,
    env: { PATH: process.env.PATH, HOME: root, NETGUARD_LOG: process.env.NETGUARD_LOG || '',
      HAM_RUN_DIR: checkout, TMPDIR: checkout, TMP: checkout, TEMP: checkout,
      PYTEST_ADDOPTS: `--quiet --basetemp=${JSON.stringify(join(checkout, 'tmp-tests'))}` },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const scratch = result.stdout.match(/^scratch=(.+)$/m)?.[1];
  assert.match(scratch, /^\/(?:private\/)?tmp\/ar-hv-[a-f0-9]{8}$/);
  assert.equal(existsSync(scratch), false);
  assert.equal(existsSync(join(checkout, 'tmp-tests')), false);
});

test('an overlong real temp parent fails before creating any scratch', async t => {
  const root = fixture(t);
  const base = join(root, 'é'.repeat(25));
  mkdirSync(base);
  await assert.rejects(createValidationScratch(base), /harness-fault:socket-path:.*bytes/);
  assert.deepEqual(readdirSync(base), []);
});

test('an explicit closer base still has to fit the socket budget', async t => {
  const base = join(fixture(t), 'é'.repeat(25));
  mkdirSync(base);
  await assert.rejects(createValidationScratch(base, { closer: true }), /harness-fault:socket-path:.*bytes/);
  assert.deepEqual(readdirSync(base), []);
});

test('a null closer base follows the default scratch allocation path', t => {
  const base = fixture(t);
  const module = new URL('../src/ama/hammer-validation-scratch.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=*', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { createValidationScratch } from ${JSON.stringify(module.href)};
      const defaultFailure = await createValidationScratch(undefined, { closer: true }).catch(error => error);
      assert.ok(defaultFailure instanceof Error);
      await assert.rejects(createValidationScratch(null, { closer: true }), {
        name: defaultFailure.name, message: defaultFailure.message,
      });
    `,
  ], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8', timeout: 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('closer dispatch fixtures require an owned base when allocating scratch', async () => {
  await assert.rejects(hammerScratchEnvironment(), /fixture scratch base is required/);
});

for (const fits of [true, false]) {
  test(`unwritable primary temp root ${fits ? 'uses a writable caller tmpdir' : 'refuses an over-budget caller tmpdir'}`, t => {
    const base = realpathSync(fits ? '/tmp' : fixture(t));
    const module = new URL('../src/ama/hammer-validation-scratch.mjs', import.meta.url);
    const result = spawnSync(process.execPath, [
      '--permission', '--allow-fs-read=*', `--allow-fs-write=${base}`, '--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { lstatSync, rmSync } from 'node:fs';
        import { createValidationScratch } from ${JSON.stringify(module.href)};
        if (${fits}) {
          const scratch = await createValidationScratch('/');
          try {
            assert.ok(scratch.startsWith(process.env.TMPDIR + '/ar-hv-'));
            assert.equal(lstatSync(scratch).mode & 0o777, 0o700);
          } finally {
            rmSync(scratch, { recursive: true, force: true });
          }
        } else {
          await assert.rejects(createValidationScratch('/'), /harness-fault:socket-path:.*bytes/);
        }
      `,
    ], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8', timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    if (!fits) assert.deepEqual(readdirSync(base), []);
  });
}

test('orphan reaping through a symlinked base preserves live, recent, and symlink candidates', async t => {
  const fixtureRoot = realpathSync(fixture(t));
  const root = join(fixtureRoot, 'scratch');
  const alias = join(fixtureRoot, 'alias');
  mkdirSync(root);
  symlinkSync(root, alias);
  for (const id of ['00000001', '00000002', '00000003', '00000004', '00000005', '00000007']) {
    mkdirSync(join(root, `ar-hv-${id}`), { mode: 0o700 });
  }
  const path = id => join(root, `ar-hv-${id}`);
  writeFileSync(join(path('00000002'), '.validator-pid'), String(process.pid));
  symlinkSync(path('00000001'), path('00000006'));
  symlinkSync(fixtureRoot, join(path('00000007'), HAMMER_SCRATCH_LINK));
  symlinkSync(path('00000007'), join(fixtureRoot, HAMMER_TEMPDIR_LINK));
  const now = Date.now() + 2 * 24 * 60 * 60 * 1000;
  let recentCensuses = 0;
  await reapValidationScratch(root, { snapshot: async () => { recentCensuses++; } });
  assert.equal(recentCensuses, 0);
  const timeouts = [];
  const later = { now, snapshot: async timeout => {
    timeouts.push(timeout);
    if (timeouts.length === 1) {
      return { ps: 'partial', lsof: '', cwdTimedOut: true };
    }
    assert.ok(existsSync(path('00000001')), 'an incomplete census cannot authorize removal');
    return { ps: `child TMPDIR=${path('00000003')}`, lsof: `n${path('00000004')}/child` };
  } };
  const expired = { ...later, now: now + 60 * 60 * 1000 };
  await Promise.all([reapValidationScratch(alias, expired), reapValidationScratch(alias, expired)]);
  assert.deepEqual(timeouts, [3000, 15_000]);
  assert.equal(existsSync(path('00000001')), false);
  assert.equal(existsSync(path('00000005')), false);
  for (const id of ['00000002', '00000003', '00000004', '00000007']) {
    assert.ok(existsSync(path(id)), `live scratch ${id} must survive`);
  }
  assert.ok(lstatSync(path('00000006')).isSymbolicLink());
});

test('orphan reap batches move past kept roots and retain a batch after an unreadable census', async t => {
  const root = realpathSync(fixture(t));
  const paths = ['00000001', '00000002', '00000003'].map(id => join(root, `ar-hv-${id}`));
  for (const path of paths) mkdirSync(path, { mode: 0o700 });
  const orphan = paths.at(-1);
  symlinkSync(join(root, 'gone'), join(orphan, '.closer-scratch'));
  const hour = 60 * 60 * 1000;
  const now = Date.now() + 25 * hour;
  const kept = { ps: paths.slice(0, -1).join('\n'), lsof: 'p1\nn/fixture' };

  // Expire discovery's budget after the second name, then allow the kept
  // candidates to pass through the independent removal budget.
  const ticks = [0, 1000, 5000];
  await reapValidationScratch(root, { now, clock: () => ticks.shift() ?? 5000, snapshot: async () => kept });
  assert.equal(readdirSync(root).filter(name => name.startsWith('ar-hv-')).length, paths.length);
  let attempts = 0;
  await reapValidationScratch(root, { now: now + hour + 10, snapshot: async () => {
    attempts++;
    throw new Error('synthetic census failure');
  } });
  assert.equal(attempts, 2);
  assert.ok(existsSync(orphan));
  await reapValidationScratch(root, { now: now + hour + 60_000, snapshot: async () => {
    attempts++;
    return kept;
  } });
  assert.equal(attempts, 2, 'a failed census still starts the cooldown');
  assert.ok(existsSync(orphan));
  await reapValidationScratch(root, { now: now + 2 * (hour + 10), snapshot: async () => kept });
  assert.equal(existsSync(orphan), false);
  assert.ok(paths.slice(0, -1).every(existsSync));
});

test('orphan reaping preserves a root replaced during the process census', async t => {
  const root = realpathSync(fixture(t));
  const path = join(root, 'ar-hv-00000001');
  mkdirSync(path, { mode: 0o700 });
  await reapValidationScratch(root, { now: Date.now() + 25 * 60 * 60 * 1000, snapshot: async () => {
    renameSync(path, join(root, 'original'));
    mkdirSync(path, { mode: 0o700 });
    return { ps: '1 synthetic-process', lsof: 'p1\nn/fixture' };
  } });
  assert.ok(existsSync(path));
});

for (const { name, output, stdout = '', socketPathFault } of diagnostics) {
  test(`validation exit is classified for ${name}`, t => {
    const root = fixture(t);
    const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root,
      NETGUARD_LOG: process.env.NETGUARD_LOG || '', HAM_HQ_ROOT: root, HAM_REPO: 'fixture/example',
      HAM_PR_NUMBER: '42', HAM_REVIEWED_SHA: 'a'.repeat(40), HQ_LAUNCH_REQUEST_ID: 'lrq_fixture',
      HQ_WORKER_RUN_ID: 'wrun_fixture', HAM_CLOSE_VALIDATION_RECEIPT: join(root, 'validation.json') };
    const result = spawnSync(process.execPath, [validator, '--', process.execPath, '-e',
      `process.stdout.write(${JSON.stringify(stdout)});
       process.stderr.write(${JSON.stringify(output)}); process.exitCode = 1;`], {
      cwd: root, env, encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, socketPathFault ? 75 : 1, result.stderr);
    const receipt = JSON.parse(readFileSync(env.HAM_CLOSE_VALIDATION_RECEIPT, 'utf8'));
    assert.equal(receipt.outcome, socketPathFault ? socketFault : undefined);
    const audit = readAmaAuditEntry(root, env.HAM_REPO, 42, env.HAM_REVIEWED_SHA);
    if (socketPathFault) {
      assert.match(result.stderr, /validation scratch: \/(?:private\/)?tmp\/ar-hv-[a-f0-9]{8}/);
      assert.match(receipt.socketPathDiagnostic, /validation scratch: \/(?:private\/)?tmp\/ar-hv-[a-f0-9]{8}/);
      const attempt = audit.attempts.at(-1);
      assert.equal(attempt.reason, socketFault);
      assert.equal(attempt.outcome, 'failed-without-merge');
      assert.equal(attempt.continuation, undefined);
      assert.deepEqual(classifyCloserOutcome({ reason: attempt.reason }),
        { kind: 'real', reason: socketFault, origin: 'world' });
    } else {
      assert.equal(receipt.socketPathDiagnostic, undefined);
      assert.ok(!audit);
    }
  });
}

test('closure-budget recovery cannot refund repeated socket stops on the same head', t => {
  assert.equal(classifyCloserOutcome({ failureClass: socketFault }).kind, 'real');
  assert.equal(classifyCloserOutcome({ reason: 'hammer-wall-clock-exceeded', failureClass: socketFault }).kind, 'real');
  const headSha = 'a'.repeat(40);
  const launches = ['lrq_first', 'lrq_second'];
  const root = fixture(t);
  const result = refundInconclusiveExhaustion({
    rootDir: root, hqRoot: root, repo: 'fixture/example', prNumber: 42, headSha,
    readLedgerImpl: () => ({ jobKey: headSha, dispatchCharges: Object.fromEntries(launches.map(launchRequestId =>
      [launchRequestId, { jobKey: headSha, headSha, launchRequestId }])) }),
    // A legacy socket deferral is still counted when no owner record already refunded it.
    readAuditImpl: () => ({ attempts: launches.map(launchRequestId =>
      ({ launchRequestId, reason: socketFault, outcome: 'deferred' })) }),
    recordRetryImpl: () => assert.fail('no owned infrastructure retry'),
    refundImpl: () => assert.fail('no infrastructure refund'),
  });
  assert.deepEqual(result, { recovered: false, reason: 'real-attempts-spent-budget', realAttempts: 2 });
});

test('canonical TAP battery preserves a product failure alongside a passing socket diagnostic name', t => {
  const root = fixture(t);
  const receipt = join(root, 'validation.json');
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'package.json'), '{"name":"adversarial-review","engines":{"node":">=22.10 <27"}}');
  writeFileSync(join(root, 'test/run-tests.mjs'), `
    import { spawnSync } from 'node:child_process';
    process.exitCode = spawnSync(process.execPath,
      ['--test', '--test-reporter=tap', ...process.argv.slice(2)], { stdio: 'inherit' }).status;
  `);
  writeFileSync(join(root, 'test/mixed.test.mjs'), `
    import test from 'node:test';
    test('OSError: AF_UNIX path too long', () => {});
    test('product regression', () => { throw new Error('product failure'); });
  `);
  const result = spawnSync(process.execPath, [validator, '--canonical', '--', 'test/mixed.test.mjs'], {
    cwd: root, encoding: 'utf8', timeout: 10_000,
    env: { PATH: process.env.PATH, HOME: root, NETGUARD_LOG: process.env.NETGUARD_LOG || '',
      HAM_CLOSE_VALIDATION_RECEIPT: receipt },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ok \d+ - OSError: AF_UNIX path too long$/m);
  assert.match(result.stdout, /^not ok \d+ - product regression$/m);
  const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(evidence.outcome, undefined);
  assert.equal(evidence.checks[0].status, 'failed');
});

test('canonical Node spec reporter retains its assertion alongside inherited stderr', t => {
  const root = fixture(t);
  const receipt = join(root, 'validation.json');
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'package.json'), '{"name":"adversarial-review","engines":{"node":">=22.10 <27"}}');
  writeFileSync(join(root, 'test/run-tests.mjs'), `
    import { spawnSync } from 'node:child_process';
    spawnSync(process.execPath, ['-e', 'console.error("Error: listen ENAMETOOLONG: /fixture/run.sock")'],
      { stdio: ['ignore', 'ignore', 'inherit'] });
    process.exitCode = spawnSync(process.execPath,
      ['--test', '--test-reporter=spec', ...process.argv.slice(2)], { stdio: 'inherit' }).status;
  `);
  writeFileSync(join(root, 'test/mixed.test.mjs'), `
    import assert from 'node:assert/strict';
    import test from 'node:test';
    test('product behavior', () => assert.equal(0, 1));
  `);
  const result = spawnSync(process.execPath, [validator, '--canonical', '--', 'test/mixed.test.mjs'], {
    cwd: root, encoding: 'utf8', timeout: 10_000,
    env: { PATH: process.env.PATH, HOME: root, NETGUARD_LOG: process.env.NETGUARD_LOG || '',
      HAM_CLOSE_VALIDATION_RECEIPT: receipt },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /AssertionError/);
  assert.match(result.stdout, /^Error: listen ENAMETOOLONG:/m);
  const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(evidence.outcome, undefined);
  assert.equal(evidence.checks[0].status, 'failed');
});
