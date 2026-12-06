import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCloseCommands } from '../bin/close-commands.mjs';

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;

test('worker-authored close commands never create local scope evidence', t => {
  const root = mkdtempSync(join(tmpdir(), 'scope-validation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  writeFileSync(join(checkout, '.nvmrc'), `${process.version}\n`);
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '.nvmrc');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-qm', 'Synthetic validation');
  const head = git('rev-parse', 'HEAD');
  const commandsPath = join(root, 'close-commands.json');
  const evidencePath = join(root, `remediation-scope-validation-${head}.json`);
  const run = exit => {
    writeFileSync(commandsPath, JSON.stringify({ validations: [{ args: [process.execPath, '-e',
      `console.error("Failure at test/fixtures/example.txt:3:2"); process.exitCode = ${exit};`,
      'tests/anything.test.mjs'] }] }));
    const [args] = parseCloseCommands(readFileSync(commandsPath, 'utf8'));
    return spawnSync(process.execPath, [validator, ...args], {
    cwd: checkout, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, HAM_RUN_DIR: root, HAM_HQ_ROOT: root, HAM_REPO: 'fixture/repo',
      HAM_CLOSE_VALIDATION_HEAD: '', HAM_CLOSE_VALIDATION_RECEIPT: '', HAM_CONTROLLER_RECORD: '',
      HQ_WORKER_RUN_ID: '', HQ_LAUNCH_REQUEST_ID: '', AGENT_OS_WORKER_LRQ_ID: '', LAUNCH_REQUEST_ID: '', TMPDIR: root },
    });
  };
  const passed = run(0);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(existsSync(evidencePath), false);
  const dirtyPath = join(checkout, 'dirty.txt');
  writeFileSync(dirtyPath, 'uncommitted fixture');
  const dirty = run(1);
  assert.equal(dirty.status, 1, dirty.stderr);
  assert.equal(existsSync(evidencePath), false);
  rmSync(dirtyPath);
  const failed = run(1);
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(existsSync(evidencePath), false);
  assert.equal(run(0).status, 0);
  assert.equal(existsSync(evidencePath), false);
});

for (const group of ['normal', 'zombie', 'live']) {
  test(`canonical timeout defers to CI and records ${group} group cleanup evidence`, t => {
    const root = mkdtempSync(join(tmpdir(), 'ham-cleanup-authority-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const checkout = join(root, 'checkout');
    mkdirSync(join(checkout, 'scripts/ci-mirror'), { recursive: true });
    writeFileSync(join(checkout, '.nvmrc'), `${process.version}\n`);
    writeFileSync(join(checkout, 'scripts/ci-mirror/run-ci-mirror.py'), '');
    const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', '.nvmrc', 'scripts/ci-mirror/run-ci-mirror.py');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--no-verify', '-qm', 'Synthetic validation');
    const head = git('rev-parse', 'HEAD');
    const receipt = join(root, 'validation.json');
    const loader = join(root, 'loader.mjs');
    const runner = `
      import { EventEmitter } from 'node:events';
      import { PassThrough } from 'node:stream';
      import { writeFileSync } from 'node:fs';
      import { runBounded as actual } from ${JSON.stringify(new URL('../src/ama/bounded-command.mjs', import.meta.url).href)};
      import { controllerGroupSnapshot } from ${JSON.stringify(new URL('../src/controller-process-census.mjs', import.meta.url).href)};
      export function runBounded(command, args, options) {
        writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ head: ${JSON.stringify(head)}, checks: [] }));
        const group = ${JSON.stringify(group)};
        const child = Object.assign(new EventEmitter(), {
          pid: 42424, exitCode: null, signalCode: null,
          stdout: new PassThrough(), stderr: new PassThrough(), unref() {},
          kill(signal) {
            this.signalCode = signal;
            setImmediate(() => {
              this.emit('exit', null, signal);
              this.stdout.end();
              this.stderr.end();
              this.emit('close');
            });
          },
        });
        return actual(command, args, {
          ...options, timeoutMs: 30, graceMs: 30,
          spawnImpl: () => child,
          killImpl(_pid, signal) {
            if (group !== 'normal') throw Object.assign(new Error('permission denied'), { code: 'EPERM' });
            if (!child.signalCode) child.kill(signal);
            else throw Object.assign(new Error('reaped'), { code: 'ESRCH' });
          },
          groupSnapshot: pgid => controllerGroupSnapshot(pgid, {
            platform: 'linux',
            execFileSyncImpl: () => '42425 42424 ' + (group === 'live' ? 'S' : 'Z')
              + ' Sat Oct 24 08:00:00 2026\\n',
          }),
        });
      }`;
    writeFileSync(loader, `
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        if (context.parentURL === ${JSON.stringify(new URL('../bin/hammer-validate.mjs', import.meta.url).href)}) {
          const sources = {
            '../src/ama/bounded-command.mjs': ${JSON.stringify(runner)},
            '../src/ama/effective-policy.mjs':
              'export const loadEffectiveMergeAuthorityConfig = () => ({ requiredCheckContexts: ["fixture-check"] });',
          };
          if (Object.hasOwn(sources, specifier)) {
            return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(sources[specifier]) };
          }
        }
        return next(specifier, context);
      } });
    `);
    const result = spawnSync(process.execPath, ['--import', loader, validator, '--canonical', '--', 'src/example.py'], {
      cwd: checkout, encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, HAM_RUN_DIR: root, HAM_CLOSE_VALIDATION_RECEIPT: receipt,
        HAM_LOCAL_VALIDATION_CI_DEDUP: '0', HAM_HQ_ROOT: root, HAM_REPO: 'fixture/agent-os',
        HAM_CONTROLLER_RECORD: '', HQ_WORKER_RUN_ID: '', HQ_LAUNCH_REQUEST_ID: '',
        AGENT_OS_WORKER_LRQ_ID: '', LAUNCH_REQUEST_ID: '', TMPDIR: root },
    });
    assert.ifError(result.error);
    const retained = result.stderr.match(/scratch retained for orphan cleanup: (.+)/)?.[1];
    if (retained) t.after(() => rmSync(retained, { recursive: true, force: true }));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr.includes('run-bounded: cleanup EPERM'), group !== 'normal');
    const deferral = JSON.parse(readFileSync(join(root, `validation-deferred-${head}.json`), 'utf8'));
    assert.equal(deferral.validation, 'unknown');
    assert.equal(deferral.reason, 'absolute-timeout');
    assert.equal(deferral.cleanup, group === 'live' ? 'unconfirmed' : 'finished');
    assert.equal(deferral.ciAuthoritative, true);
    assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).status, group === 'live' ? 125 : 124);
  });
}

for (const [reason, status, deferred, runnerStatus = status] of [
  ['inspection-and-import-fault', 75, true],
  ['canceled:SIGTERM', 125, false],
  ['canceled:SIGINT', 125, false],
  ['canceled:SIGHUP', 125, false],
  ['absolute-timeout', 125, true],
  ['absolute-timeout-with-trailing-failure', 1, true, 125],
  ['validation-drain-unconfirmed', 125, true],
  ['scratch-unwritable', 78, true],
  ['scratch-budget', 75, true],
  ['socket-path', 75, true, 42],
  ['mixed-socket-and-product-failures', 1, true, 42],
]) {
  test(`canonical validator preserves ${reason} with runner status ${status}`, t => {
    const root = mkdtempSync(join(tmpdir(), 'ham-validation-deferral-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'scripts/ci-mirror'), { recursive: true });
    mkdirSync(join(root, 'src/synthetic_package'), { recursive: true });
    writeFileSync(join(root, '.nvmrc'), `${process.version}\n`);
    writeFileSync(join(root, 'src/synthetic_package/__init__.py'), '');
    writeFileSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'), '');
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', '.nvmrc');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--no-verify', '--allow-empty', '-qm', 'Synthetic validation');
    const head = git('rev-parse', 'HEAD');
    const receipt = join(root, 'validation.json');
    const loader = join(root, 'loader.mjs');
    // Substitute the process boundary, retaining the CLI's real receipt, audit,
    // fallback and scratch handling. No real signals or controller are needed.
    const runner = `
      import { writeFileSync } from 'node:fs';
      export async function runBounded(_command, _args, options) {
        if (${JSON.stringify(reason)} === 'inspection-and-import-fault') {
          options.observeOutput("ModuleNotFoundError: No module named 'synthetic_package'");
          writeFileSync(process.env.HAM_CLOSE_VALIDATION_RECEIPT, JSON.stringify({
            checks: [{ name: 'telegram-responder-guard', status: 'failed',
              result: 'inconclusive', localReason: 'process-inspection-unavailable' }]
          }));
        } else if (${JSON.stringify(reason)}.includes('socket')) {
          const checks = [{ name: 'socket', status: 'failed', result: 'fail', socketPathFault: true }];
          if (${JSON.stringify(reason)}.startsWith('mixed')) {
            checks.push({ name: 'product', status: 'failed', result: 'fail' });
          }
          writeFileSync(process.env.HAM_CLOSE_VALIDATION_RECEIPT, JSON.stringify({ checks }));
        } else {
          if (${reason === 'absolute-timeout-with-trailing-failure'}) {
            options.observeOutput('not ok 1 - product failure without a trailing newline');
          }
          options.observeStop(${JSON.stringify(reason)},
            ${reason.startsWith('canceled:') ? 143 : 125});
        }
        return ${runnerStatus};
      }`;
    writeFileSync(loader, `
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        if (context.parentURL !== ${JSON.stringify(new URL('../bin/hammer-validate.mjs', import.meta.url).href)}) {
          return next(specifier, context);
        }
        if (${reason.startsWith('scratch-')} && specifier === '../src/ama/hammer-validation-scratch.mjs') {
          const source = \`
            export async function createValidationScratch() {
              if (${reason === 'scratch-budget'}) {
                throw new Error('harness-fault:socket-path: temp root /fixture/overlong needs 98 bytes');
              }
              throw Object.assign(new Error('fixture setup error'), { code: 'ENOSPC' });
            }
            export function reapValidationScratch() {}
            export function validationScratchEnv() {}
          \`;
          return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
        }
        if (specifier === '../src/ama/bounded-command.mjs') {
          return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(runner)}) };
        }
        return next(specifier, context);
      } });
    `);
    const result = spawnSync(process.execPath, ['--import', loader, validator, '--canonical', '--', 'src/example.py'], {
      cwd: root, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, HAM_RUN_DIR: root, HAM_CLOSE_VALIDATION_RECEIPT: receipt,
        HAM_LOCAL_VALIDATION_CI_DEDUP: '0', HAM_HQ_ROOT: root, HAM_REPO: 'fixture/agent-os',
        HAM_PR_NUMBER: '42', HQ_LAUNCH_REQUEST_ID: 'lrq_fixture', TMPDIR: root },
    });
    assert.ifError(result.error);
    const retained = result.stderr.match(/scratch retained for orphan cleanup: (.+)/)?.[1];
    if (retained) t.after(() => rmSync(retained, { recursive: true, force: true }));
    assert.equal(result.status, status, result.stderr);
    assert.doesNotMatch(result.stderr, /local-battery-skipped-github-required-gate-authoritative/);
    assert.equal(existsSync(join(root, `validation-deferred-${head}.json`)), deferred);
    if (reason === 'absolute-timeout-with-trailing-failure') {
      const deferral = JSON.parse(readFileSync(join(root, `validation-deferred-${head}.json`), 'utf8'));
      assert.equal(deferral.localFailureObserved, true);
      assert.equal(deferral.ciAuthoritative, false);
    }
    const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(evidence.status, reason === 'absolute-timeout-with-trailing-failure' ? 125 :
      reason === 'mixed-socket-and-product-failures' ? 42 : status);
    if (reason === 'scratch-unwritable') {
      assert.match(result.stderr, /validation-environment-failed: .*ENOSPC/);
      assert.equal(evidence.outcome, undefined);
      assert.equal(evidence.socketPathDiagnostic, undefined);
      assert.equal(evidence.checks[0].reason, 'validation-environment-failed');
    }
    if (reason === 'scratch-budget') {
      assert.equal(evidence.outcome, 'harness-fault:socket-path');
      assert.equal(evidence.socketPathDiagnostic, 'temp root /fixture/overlong needs 98 bytes');
    }
    if (reason === 'socket-path') {
      assert.equal(evidence.outcome, 'harness-fault:socket-path');
      assert.match(evidence.socketPathDiagnostic, /validation scratch: \/(?:private\/)?tmp\/ar-hv-/);
      assert.equal(evidence.checks[0].result, 'inconclusive');
    }
    if (reason.startsWith('mixed')) {
      assert.equal(evidence.outcome, undefined);
      assert.ok(evidence.checks.every(check => check.result === 'fail'));
    }
    assert.equal(result.stderr.includes('canonical-validation-deferred'), deferred && !reason.startsWith('mixed'));
  });
}

test('source publication rechecks for a late local failure at the writer boundary', t => {
  const root = mkdtempSync(join(tmpdir(), 'ham-publication-validation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidate = 'a'.repeat(40);
  const live = 'b'.repeat(40);
  const evidence = join(root, 'checks.json');
  writeFileSync(evidence, JSON.stringify({ head: candidate, checks: [{ name: 'late failure', result: 'fail' }] }));
  writeFileSync(join(root, `validation-deferred-${candidate}.json`), JSON.stringify({ schemaVersion: 1,
    head: candidate, localFailureObserved: false, ciAuthoritative: true, localValidationReceipt: evidence }));
  const moduleUrl = new URL('../src/ama/hammer-source-publication.mjs', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { assertHammerSourceValidation } from ${JSON.stringify(moduleUrl.href)};
    assert.throws(() => assertHammerSourceValidation('${candidate}', '${live}'), { phaseOutcome: 'validation-failed' });
  `], { cwd: root, env: { ...process.env, HAM_RUN_DIR: root, HAM_HQ_ROOT: root,
    HAM_REPO: 'fixture/repo', HAM_PR_NUMBER: '42', HQ_LAUNCH_REQUEST_ID: 'lrq_fixture' }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
});

test('source publication requires eligible UNKNOWN evidence and respects completed check results', t => {
  const root = mkdtempSync(join(tmpdir(), 'ham-publication-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidate = 'a'.repeat(40);
  const live = 'b'.repeat(40);
  const moduleUrl = new URL('../src/ama/hammer-source-publication.mjs', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    import { assertHammerSourceValidation } from ${JSON.stringify(moduleUrl.href)};
    const head = '${candidate}';
    const failure = { tests: ['transient output'] };
    const checks = [
      { result: 'pass', failure },
      { result: 'skipped', failure },
      { result: 'fail', socketPathFault: true, failure },
      { result: 'inconclusive' },
    ];
    writeFileSync('checks.json', JSON.stringify({ head, checks }));
    const receipt = { schemaVersion: 1, head, localValidationReceipt: 'checks.json', validation: 'unknown',
      reason: 'absolute-timeout', cleanup: 'finished', cleanCheckout: true, localFailureObserved: false,
      ciAuthoritative: false, requiredContexts: [], publishable: true };
    const check = () => assertHammerSourceValidation(head, '${live}');
    const write = patch => writeFileSync('validation-deferred-' + head + '.json', JSON.stringify({ ...receipt, ...patch }));
    write({});
    assert.doesNotThrow(check);
    for (const patch of [{ cleanCheckout: false }, { cleanup: 'controller-owned' }, { reason: 'unrecognized-stop' }]) {
      write(patch);
      assert.throws(check, { phaseOutcome: 'source-publication-refused',
        message: 'local validation evidence does not permit publication' });
    }
    write({});
    writeFileSync('checks.json', JSON.stringify({ head, checks: {} }));
    assert.throws(check, { phaseOutcome: 'source-publication-refused', message: 'local validation evidence is unreadable' });
  `], { cwd: root, env: { ...process.env, HAM_RUN_DIR: root }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
});
