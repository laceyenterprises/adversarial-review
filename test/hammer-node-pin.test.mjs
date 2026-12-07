import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { resolveValidationNode, validationNodeEnvironment } from '../src/ama/hammer-node-pin.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';
import { HAMMER_INFRASTRUCTURE_OUTCOMES, registeredHammerStopOrigin } from '../src/ama/hammer-stop-origin.mjs';
import { runHammerController } from '../src/ama/hammer-controller.mjs';

const root = join(import.meta.dirname, '..');
const pinnedVersion = process.versions.node === '22.22.3' ? '22.22.4' : '22.22.3';
const mirrorContract = readFileSync(new URL('./fixtures/ci-mirror-baseline.py', import.meta.url), 'utf8');
const mirrorScript = body => `${mirrorContract}\ndef main(_args):\n${body.trimEnd().split('\n')
  .map(line => `    ${line}`).join('\n')}\n`;

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'ham-pin-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const cwd = join(scratch, 'target');
  const workerNode = join(scratch, 'worker', 'bin', 'node');
  const pinnedNode = join(scratch, 'target runtime', 'bin', 'node');
  const runDir = join(scratch, 'run');
  mkdirSync(cwd);
  mkdirSync(runDir);
  function write(path, body, mode = 0o644) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body, { mode });
  }
  for (const [node, version] of [[workerNode, '26.10.0'], [pinnedNode, pinnedVersion]]) {
    write(node, `#!/bin/sh\n[ "$1" = --version ] || exit 1\nprintf 'v${version}\\n'\n`, 0o755);
  }
  const config = join(scratch, 'config.yaml');
  write(config, 'version: 1\ngithub:\n  org: fixture\n');
  const env = { PATH: `${dirname(workerNode)}:${process.env.PATH}`, PYTHONPATH: process.env.PYTHONPATH,
    TMPDIR: scratch, HAM_NODE_BIN: workerNode, HAM_RUN_DIR: runDir, HAM_REPO: 'fixture/project',
    AGENT_OS_CONFIG_PATH: config,
    HAM_LOCAL_VALIDATION_CI_DEDUP: '0', AGENT_OS_NODE_BIN: pinnedNode };
  const receipt = join(runDir, 'validation.json');
  const validate = (nodeArgs = [], paths = ['some-file']) => spawnSync(process.execPath,
    [...nodeArgs, join(root, 'bin/hammer-validate.mjs'), '--canonical', '--', ...paths],
    { cwd, env: { ...env, HAM_CLOSE_VALIDATION_RECEIPT: receipt }, encoding: 'utf8', timeout: 15000 });
  return { cwd, workerNode, pinnedNode, env, validate, receipt,
    writeTarget: (path, body) => write(join(cwd, path), body) };
}

test('the canonical mirror uses the explicit runtime matching the exact manifest version', t => {
  const { cwd, env, pinnedNode, validate, receipt, writeTarget } = fixture(t);
  env.HAM_REPO = 'fixture/agent-os';
  delete env.AGENT_OS_NODE_BIN;
  env.HAM_VALIDATION_NODE_BIN = pinnedNode;
  writeTarget('runtime/node/manifest.json', JSON.stringify({ version: pinnedVersion }));
  writeTarget('.nvmrc', '26\n');
  assert.deepEqual(resolveValidationNode(cwd, env, process.execPath), { node: pinnedNode, version: pinnedVersion });
  env.FIXTURE_BASELINE_MODE = 'all';
  env.FIXTURE_PINNED_NODE = pinnedNode;
  env.FIXTURE_PINNED_VERSION = `v${pinnedVersion}`;
  writeTarget('check.py', `import os
import shutil
import subprocess
assert os.environ["HAM_NODE_BIN"] == os.environ["FIXTURE_PINNED_NODE"]
assert shutil.which("node").endswith("/node-bin/node")
assert subprocess.check_output(["node", "--version"], text=True).strip() == os.environ["FIXTURE_PINNED_VERSION"]
`);
  writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorContract);
  const validation = validate();
  assert.equal(validation.status, 0, validation.stderr);
  assert.ok(validation.stderr.includes(`target Node v${pinnedVersion}`));
  const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(evidence.selectedCheckCount, 2);
  assert.deepEqual(evidence.checks.map(check => [check.name, check.result]), [['passing', 'pass'], ['regression', 'pass']]);
});

test('the validation-only runtime takes precedence and a version mismatch falls through', t => {
  const { cwd, env, pinnedNode, workerNode, writeTarget } = fixture(t);
  writeTarget('package.json', '{"engines":{"node":">=22 <27"}}');
  env.HAM_VALIDATION_NODE_BIN = pinnedNode;
  assert.deepEqual(resolveValidationNode(cwd, env, workerNode), { node: pinnedNode, version: pinnedVersion, rangePin: true });

  writeTarget('.nvmrc', '26.10.0\n');
  assert.deepEqual(resolveValidationNode(cwd, env, workerNode), { node: workerNode, version: '26.10.0' });
});

test('missing pins are counted; installed-runtime gaps remain retryable', t => {
  const { env, validate, receipt, writeTarget } = fixture(t);
  env.HAM_REPO = 'fixture/agent-os';
  writeTarget('scripts/ci-mirror/run-ci-mirror.py', 'raise RuntimeError("mirror ran")\n');
  for (const [declaration, outcome, kind] of [
    [null, 'node-pin-undeclared', 'real'],
    ['{"version":"99.99.99"}', 'node-pin-unavailable', 'inconclusive'],
  ]) {
    if (declaration) writeTarget('runtime/node/manifest.json', declaration);
    const validation = validate();
    assert.equal(validation.status, outcome === 'node-pin-unavailable' ? 80 : 81, validation.stderr);
    assert.match(validation.stderr, new RegExp(outcome));
    assert.doesNotMatch(validation.stderr, /mirror ran/);
    const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(evidence.validation, 'unknown');
    assert.equal(evidence.outcome, outcome);
    assert.equal(evidence.checks[0].result, 'inconclusive');
    assert.equal(classifyCloserOutcome({ reason: outcome }).kind, kind);
  }
  assert.ok(HAMMER_INFRASTRUCTURE_OUTCOMES.has('node-pin-unavailable'));
  assert.equal(registeredHammerStopOrigin('node-pin-undeclared'), 'world');
});

test('.nvmrc and engines match installed versions and keep either supported matrix interpreter', t => {
  const { cwd, workerNode, pinnedNode, env, writeTarget } = fixture(t);
  writeTarget('package.json', '{"name":"adversarial-review","engines":{"node":">=22.10 <27"}}');
  for (const [node, version] of [[pinnedNode, pinnedVersion], [workerNode, '26.10.0']]) {
    assert.deepEqual(resolveValidationNode(cwd, { ...env, HAM_NODE_BIN: node }), { node, version, rangePin: true });
  }
  writeTarget('.nvmrc', `v${pinnedVersion} # target version\n`);
  assert.deepEqual(resolveValidationNode(cwd, env, workerNode),
    { node: pinnedNode, version: pinnedVersion });
});

test('validation uses explicit runtimes and ignores PATH-only runtimes and resolver scripts', t => {
  const { cwd, workerNode, pinnedNode, env, writeTarget } = fixture(t);
  writeTarget('runtime/node/manifest.json', JSON.stringify({ version: pinnedVersion }));
  const resolverMarker = join(cwd, 'resolver-ran');
  const deploy = join(dirname(cwd), 'deploy');
  const resolver = join(deploy, 'scripts/lib/resolve-node-runtime.sh');
  mkdirSync(dirname(resolver), { recursive: true });
  writeFileSync(resolver, 'touch "$RESOLVER_MARKER"\nprintf "%s\\n" "$FIXTURE_NODE"\n');
  Object.assign(env, { PATH: `${dirname(pinnedNode)}:${env.PATH}`, RESOLVER_MARKER: resolverMarker,
    AGENT_OS_DEPLOY_CHECKOUT: deploy, FIXTURE_NODE: pinnedNode });
  assert.deepEqual(resolveValidationNode(cwd, env, workerNode), { node: pinnedNode, version: pinnedVersion });
  env.AGENT_OS_NODE_BIN = workerNode;
  assert.equal(resolveValidationNode(cwd, { ...env, HAM_REPO: 'fixture/agent-os' }, workerNode).reason, 'node-pin-unavailable');
  assert.throws(() => readFileSync(resolverMarker), { code: 'ENOENT' });
});

test('the battery cannot return a reserved Node-pin stop status', t => {
  const { validate, receipt, writeTarget } = fixture(t);
  for (const status of [80, 81]) {
    writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript(`return ${status}\n`));
    const result = validate();
    assert.equal(result.status, 1, result.stderr);
    const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(evidence.status, 1);
    assert.equal(evidence.outcome, undefined);
    assert.equal(evidence.checks[0].status, 'failed');
    assert.equal(evidence.checks[0].exitStatus, status);
  }
});

test('unrelated repositories fall back without a usable pin and unsupported .nvmrc uses engines', t => {
  const { cwd, env, workerNode, writeTarget } = fixture(t);
  writeTarget('package.json', '{"name":"python-tooling"}');
  assert.deepEqual(resolveValidationNode(cwd, env), {});
  writeTarget('.nvmrc', 'lts/iron\n');
  assert.deepEqual(resolveValidationNode(cwd, env), {});
  writeTarget('package.json', '{"engines":{"node":"26.10.0"}}');
  assert.deepEqual(resolveValidationNode(cwd, env), { node: workerNode, version: '26.10.0', rangePin: true });
  assert.equal(resolveValidationNode(cwd, { ...env, HAM_REPO: 'fixture/agent-os' }).node, workerNode);
});

test('an expired candidate search ignores missing, malformed and rejected runtime paths', t => {
  const { cwd, env, workerNode, writeTarget } = fixture(t);
  writeTarget('package.json', '{"engines":{"node":"26.x"}}');
  const result = resolveValidationNode(cwd, {
    ...env, HAM_VALIDATION_NODE_BIN: undefined, HAM_NODE_BIN: 'relative/node', AGENT_OS_NODE_BIN: join(cwd, 'missing', 'node'),
  }, workerNode, { rejected: new Set([workerNode]), deadline: 0 });
  assert.equal(result.runtimeUnavailable, true);
  assert.equal(result.reason, 'node-pin-unavailable');
  assert.equal(result.budgetExpired, undefined);
});

test('malformed immutable declarations are counted', t => {
  const { cwd, env, writeTarget } = fixture(t);
  env.HAM_REPO = 'fixture/agent-os';
  writeTarget('package.json', '{invalid');
  assert.equal(resolveValidationNode(cwd, env).reason, 'node-pin-undeclared');
  writeTarget('runtime/node/manifest.json', '{invalid');
  assert.equal(resolveValidationNode(cwd, env).reason, 'node-pin-undeclared');
});

test('unrelated repositories retain the service runtime for malformed or unavailable pins', t => {
  const { cwd, env, writeTarget, validate } = fixture(t);
  for (const declaration of ['{invalid', '{"engines":{"node":"20.x"}}']) {
    writeTarget('package.json', declaration);
    const result = resolveValidationNode(cwd, env);
    assert.equal(result.reason, undefined);
    assert.match(result.warning, /using the service runtime/);
    writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript('print("python validated")\nreturn 0\n'));
    const validation = validate();
    assert.equal(validation.status, 0, validation.stderr);
    assert.match(validation.stdout, /python validated/);
    assert.match(validation.stderr, /using the service runtime/);
  }
});

test('strict repositories use configured owner/name with case normalization and require controller identity', t => {
  const { cwd, env } = fixture(t);
  for (const repo of ['FIXTURE/Agent-OS', 'Fixture/Adversarial-Review']) {
    assert.equal(resolveValidationNode(cwd, { ...env, HAM_REPO: repo }).reason, 'node-pin-undeclared');
  }
  for (const repo of ['fork/agent-os', 'fork/adversarial-review', 'prefix-fixture/agent-os', '']) {
    assert.deepEqual(resolveValidationNode(cwd, { ...env, HAM_REPO: repo }), {});
  }
  for (const repo of ['', 'agent-os']) {
    assert.match(resolveValidationNode(cwd, { ...env, HAM_REPO: repo, HAM_CONTROLLER_RECORD: 'controller' }).detail,
      /requires HAM_REPO owner\/name/);
  }
});

test('hydration runtime selection skips relative PATH entries and diagnoses a missing absolute Node', t => {
  const fx = abiFixture(t);
  const relativeWorker = relative(process.cwd(), dirname(fx.workerNode));
  assert.equal(resolveValidationNode(fx.cwd, {
    ...fx.env, PATH: `${relativeWorker}:${dirname(fx.pinnedNode)}`,
  }).node, fx.pinnedNode);
  assert.match(resolveValidationNode(fx.cwd, { ...fx.env, PATH: relativeWorker }).detail,
    /^adversarial-review-hydration-node-unavailable:/);
});

test('Adversarial Review uses and reports an explicit hydration runtime', t => {
  const fx = abiFixture(t);
  fx.env.HAM_VALIDATION_NODE_BIN = fx.first;
  const result = runSelected(fx, `import { test } from 'node:test';
    test('uses the explicit runtime', () => { ${mismatch(127)} });`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stderr, /target Node v20\.1\.0 .* via HAM_VALIDATION_NODE_BIN/);
  fx.env.HAM_VALIDATION_NODE_BIN = 'relative/node';
  const invalid = resolveValidationNode(fx.cwd, fx.env);
  assert.equal(invalid.reason, 'node-pin-unavailable');
  assert.match(invalid.detail, /no usable HAM_VALIDATION_NODE_BIN Node/);
});

test('receipt write failure preserves a dedicated pin-stop status', t => {
  const { env, validate, receipt } = fixture(t);
  env.HAM_REPO = 'fixture/agent-os';
  mkdirSync(receipt);
  const result = validate();
  assert.equal(result.status, 81, result.stderr);
  assert.match(result.stderr, /node-pin-undeclared/);
  assert.match(result.stderr, /local validation receipt unavailable/);
});

test('non-exact manifest versions fall through to usable declarations or service-runtime fallback', t => {
  const { cwd, env, workerNode, pinnedNode, writeTarget } = fixture(t);
  for (const manifest of ['{"version":"22"}', 'null', '{}', '{"version":22}']) {
    writeTarget('runtime/node/manifest.json', manifest);
    assert.deepEqual(resolveValidationNode(cwd, env), {}, manifest);
    for (const repo of ['fixture/agent-os', 'fixture/adversarial-review']) {
      assert.equal(resolveValidationNode(cwd, { ...env, HAM_REPO: repo }).reason, 'node-pin-undeclared');
    }
  }
  writeTarget('package.json', '{"engines":{"node":"26.10.0"}}');
  assert.deepEqual(resolveValidationNode(cwd, env), { node: workerNode, version: '26.10.0', rangePin: true });
  writeTarget('.nvmrc', `${pinnedVersion}\n`);
  assert.deepEqual(resolveValidationNode(cwd, env), { node: pinnedNode, version: pinnedVersion });
});

test('PATH setup and phase-record failures preserve the classified exit and receipt', t => {
  const { cwd, env, validate, receipt, writeTarget } = fixture(t);
  Object.assign(env, { HAM_HQ_ROOT: cwd, HQ_LAUNCH_REQUEST_ID: 'lrq_fixture', HQ_WORKER_RUN_ID: 'wrun_fixture' });
  writeTarget('package.json', JSON.stringify({ engines: { node: process.versions.node } }));
  writeTarget('failures.mjs', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const mkdir = fs.mkdirSync;
    fs.mkdirSync = (path, ...args) => {
      if (String(path).endsWith('/node-bin')) {
        throw Object.assign(new Error('fixture PATH setup failure'), { code: 'EACCES' });
      }
      if (String(path).endsWith('/hammer-progress/wrun_fixture')) {
        console.error('fixture phase write failed');
        throw Object.assign(new Error('phase write unavailable'), { code: 'EACCES' });
      }
      return mkdir(path, ...args);
    };
    syncBuiltinESMExports();
  `);
  const result = validate(['--import', join(cwd, 'failures.mjs')]);
  assert.equal(result.status, 78, result.stderr);
  assert.match(result.stderr, /unable to prepare target Node PATH \(EACCES\)/);
  assert.match(result.stderr, /fixture phase write failed/);
  const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(evidence.status, 78);
  assert.equal(evidence.validation, 'unknown');
  assert.equal(evidence.checks[0].reason, 'validation-environment-failed');
});

test('target Node PATH keeps existing tool order', t => {
  const { env, pinnedNode } = fixture(t);
  const scratch = mkdtempSync(join(tmpdir(), 'ham-pin-path-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const originalPath = `/venv/bin:${dirname(pinnedNode)}:/usr/bin`;
  const selected = validationNodeEnvironment({ ...env, PATH: originalPath }, pinnedNode, scratch);
  assert.equal(selected.HAM_NODE_BIN, pinnedNode);
  assert.equal(selected.PATH, `${join(scratch, 'node-bin')}:${originalPath}`);
  assert.equal(readlinkSync(join(scratch, 'node-bin', 'node')), pinnedNode);
});

// These two installed candidates use the host executable to run the real test
// coordinator. A fixture variable models which ABI a selected binding needs.
function abiFixture(t) {
  const fx = fixture(t);
  const first = fx.pinnedNode;
  const second = fx.workerNode;
  const log = join(fx.cwd, '..', 'runtime.log');
  for (const [node, version, abi] of [[first, '20.1.0', 127], [second, '20.2.0', 147]]) {
    writeFileSync(node, `#!/bin/sh
if [ "$1" = --version ]; then
  [ -z "$SYNTHETIC_VALIDATOR_SECRET" ] || exit 99
  printf 'v${version}\\n'
  exit 0
fi
printf '%s\\n' "$1" >> '${log}'
FIXTURE_ABI=${abi} exec '${process.execPath}' "$@"
`);
  }
  Object.assign(fx.env, { HAM_NODE_BIN: first, HAM_REPO: 'fixture/adversarial-review',
    SYNTHETIC_VALIDATOR_SECRET: 'fixture-only' });
  delete fx.env.AGENT_OS_NODE_BIN;
  fx.writeTarget('package.json', JSON.stringify({
    name: 'adversarial-review', engines: { node: '20.x' },
    dependencies: { 'fixture-dep': '1.0.0' },
    devDependencies: { 'missing-fixture-dependency': '1.0.0' },
    optionalDependencies: { '@fixture/missing': '1.0.0' },
  }));
  return { ...fx, first, second, log };
}

function installTargetedRunner(fx) {
  mkdirSync(join(fx.cwd, 'test/adapters'), { recursive: true });
  fx.writeTarget('test/run-tests.mjs', readFileSync(join(root, 'test/run-tests.mjs')));
  symlinkSync(join(root, 'test/helpers'), join(fx.cwd, 'test/helpers'), 'dir');
  symlinkSync(join(root, 'src'), join(fx.cwd, 'src'), 'dir');
  mkdirSync(join(fx.cwd, 'node_modules'), { recursive: true });
  for (const entry of readdirSync(join(root, 'node_modules'))) {
    symlinkSync(join(root, 'node_modules', entry), join(fx.cwd, 'node_modules', entry));
  }
  fx.writeTarget('.gitignore', 'node_modules/\n');
}

function mismatch(abi = 147) {
  return `if (+process.env.FIXTURE_ABI !== ${abi}) {
    throw Object.assign(new Error('NODE_MODULE_VERSION ${abi}. This version of Node.js requires\\n'
      + 'NODE_MODULE_VERSION ' + process.env.FIXTURE_ABI + '.'), { code: 'ERR_DLOPEN_FAILED' });
  }`;
}

function runSelected(fx, source) {
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', source);
  return fx.validate([], ['test/bindings.test.mjs']);
}

test('canonical tests use the npm hydration Node instead of the first in-range service candidate', t => {
  const fx = abiFixture(t);
  const npm = join(dirname(fx.second), 'npm');
  writeFileSync(npm, `#!/usr/bin/env node
    const fs = require('node:fs');
    fs.mkdirSync('node_modules');
    fs.writeFileSync('node_modules/binding.cjs', 'module.exports = ' + process.env.FIXTURE_ABI);
  `, { mode: 0o755 });
  execFileSync('npm', ['ci'], { cwd: fx.cwd, env: fx.env });
  const candidateProbe = join(fx.env.HAM_RUN_DIR, 'candidate-probe');
  writeFileSync(fx.first, `#!/bin/sh\ntouch '${candidateProbe}'\nprintf 'v20.1.0\n'\n`);
  const result = runSelected(fx, `import { test } from 'node:test';
    import assert from 'node:assert/strict';
    import abi from '../node_modules/binding.cjs';
    test('hydrated binding loads', () => assert.equal(+process.env.FIXTURE_ABI, abi));`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /ok .*hydrated binding loads/);
  assert.match(result.stderr, /target Node v20\.2\.0 .* via PATH/);
  assert.throws(() => readFileSync(candidateProbe), { code: 'ENOENT' });
  assert.equal(readFileSync(fx.log, 'utf8'), `${npm}\ntest/run-tests.mjs\n`);
});

test('range validation skips an alias of a rejected Node before retrying a distinct binary', t => {
  const fx = abiFixture(t);
  fx.env.HAM_VALIDATION_NODE_BIN = fx.first;
  fx.env.AGENT_OS_NODE_BIN = fx.second;
  const aliasDir = join(fx.env.HAM_RUN_DIR, 'runtime-alias');
  mkdirSync(aliasDir);
  fx.env.HAM_NODE_BIN = join(aliasDir, 'node');
  symlinkSync(fx.first, fx.env.HAM_NODE_BIN);
  fx.env.AGENT_OS_NODE_BIN = fx.second;
  const result = runSelected(fx, `import { test } from 'node:test';
    test('required binding', () => { ${mismatch()} });`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(result.stderr, /retrying selected Node tests with v20\.1\.0/);
  assert.match(result.stderr, /retrying selected Node tests with v20\.2\.0/);
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\ntest/run-tests.mjs\n');
});

test('range validation retries when a top-level native load fails before tests register', t => {
  const fx = abiFixture(t);
  fx.env.HAM_VALIDATION_NODE_BIN = fx.first;
  fx.env.AGENT_OS_NODE_BIN = fx.second;
  fx.writeTarget('binding.node', 'fixture handled by process.dlopen stub');
  const result = runSelected(fx, `import { createRequire } from 'node:module';
    import { test } from 'node:test';
    // Keep the real .node extension loader and uncaught exception reporting.
    const dlopen = process.dlopen;
    process.dlopen = (_module, filename) => {
      if (+process.env.FIXTURE_ABI === 147) return;
      const message = "The module '" + filename + "'\\n"
        + 'was compiled against a different Node.js version using\\n'
        + 'NODE_MODULE_VERSION 147. This version of Node.js requires\\n'
        + 'NODE_MODULE_VERSION ' + process.env.FIXTURE_ABI + '. Please try re-compiling or re-installing\\n'
        + 'the module (for instance, using \`npm rebuild\` or \`npm install\`).';
      throw Object.assign(new Error(message), { code: 'ERR_DLOPEN_FAILED' });
    };
    try {
      createRequire(import.meta.url)('../binding.node');
    } finally {
      process.dlopen = dlopen;
    }
    test('binding loaded after retry', () => {});`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /ERR_DLOPEN_FAILED/);
  assert.match(result.stdout, /ok \d+ - binding loaded after retry/);
  assert.match(result.stderr, /runtime ABI 127 cannot load native addon ABI 147/);
  assert.match(result.stderr, /retrying selected Node tests with v20\.2\.0/);
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\ntest/run-tests.mjs\n');
});

test('the controller confirms cleanup on both attempts and preserves the retry verdict', async t => {
  const fx = abiFixture(t);
  fx.env.HAM_VALIDATION_NODE_BIN = fx.first;
  fx.env.AGENT_OS_NODE_BIN = fx.second;
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('required binding', () => { ${mismatch()} throw new Error('retry exposed a regression'); });`);
  const script = join(fx.env.HAM_RUN_DIR, 'close.sh');
  const diagnostics = join(fx.env.HAM_RUN_DIR, 'validator.log');
  writeFileSync(script, `cd "$FIXTURE_TARGET" || exit 1
"$FIXTURE_NODE" "$FIXTURE_VALIDATOR" --canonical -- test/bindings.test.mjs > "$FIXTURE_LOG" 2>&1
`);
  const launchRequestId = 'lrq_node-pin-fixture';
  const acknowledgments = [];
  const status = await runHammerController(script, [], {
    env: { ...fx.env, HAM_ROOT_DIR: root, HAM_HQ_ROOT: fx.env.HAM_RUN_DIR, HAM_PR_NUMBER: '42',
      HQ_LAUNCH_REQUEST_ID: launchRequestId, HAM_CLOSE_VALIDATION_RECEIPT: fx.receipt,
      FIXTURE_TARGET: fx.cwd, FIXTURE_NODE: process.execPath, FIXTURE_LOG: diagnostics,
      FIXTURE_VALIDATOR: join(root, 'bin/hammer-validate.mjs') },
    timeoutMs: 15_000, pollMs: 25,
    readLaunchImpl: async () => ({ ok: true, row: { launch_request_id: launchRequestId, status: 'running' } }),
    readDispatchFilesImpl: () => ({ ok: true, metadata: { launchRequestId, launchEnvironment: { dispatchReadsEnabled: false } } }),
    spawnImpl: (...args) => {
      const child = spawn(...args);
      const control = child.stdio[4];
      const write = control.write.bind(control);
      control.write = (message, ...options) => {
        if (message.startsWith('clear:')) acknowledgments.push(message);
        return write(message, ...options);
      };
      return child;
    },
  });
  const output = readFileSync(diagnostics, 'utf8');
  assert.equal(status, 1, output);
  assert.equal(new Set(acknowledgments).size, 2, output);
  assert.equal(acknowledgments.length, 2, output);
  assert.match(output, /retry exposed a regression/);
  const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
  assert.equal(evidence.status, 1);
  assert.equal(evidence.checks[0].status, 'failed');
  assert.equal(evidence.checks[0].exitStatus, 1);
});

test('Python-only mirror does not execute unused addons or walk its dependency inventory', t => {
  const fx = abiFixture(t);
  fx.writeTarget('node_modules/unused/build/Release/addon.node', 'fixture');
  fx.writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript('print("python validated")\nreturn 0\n'));
  fx.writeTarget('deny-addon-scan.mjs', `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readdirSync;
    fs.readdirSync = (path, ...args) => {
      if (String(path).endsWith('/node_modules')) throw Error('dependency walk forbidden');
      return read(path, ...args);
    };
    syncBuiltinESMExports();`);
  const validation = fx.validate(['--import', join(fx.cwd, 'deny-addon-scan.mjs')]);
  assert.equal(validation.status, 0, validation.stderr);
  assert.match(validation.stdout, /python validated/);
  assert.match(validation.stderr, /target Node v20\.2\.0/);
  assert.throws(() => readFileSync(fx.log), { code: 'ENOENT' });
});

for (const [kind, source, diagnostic] of [
  ['invalid checkout-owned addon', `import { createRequire } from 'node:module';
    createRequire(import.meta.url)('../invalid.node');`, /ERR_DLOPEN_FAILED/],
  ['missing relative import', `import '../missing-fixture.mjs';`, /ERR_MODULE_NOT_FOUND/],
  ['undeclared bare import', `import 'undeclared-fixture-dependency';`, /ERR_MODULE_NOT_FOUND/],
  ['undeclared CommonJS import', `import { createRequire } from 'node:module';
    createRequire(import.meta.url)('undeclared-fixture-dependency');`, /MODULE_NOT_FOUND/],
  ['missing subpath of a declared CommonJS package', `import { createRequire } from 'node:module';
    createRequire(import.meta.url)('@fixture/missing/not-a-file');`, /MODULE_NOT_FOUND/],
  ['earlier loader code followed by a different crash', `console.error("  code: 'MODULE_NOT_FOUND'");
    throw new Error('regression');`, /regression/],
]) test(`a top-level ${kind} retains its failure on a clean exact head`, t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('invalid.node', 'not a native library');
  fx.writeTarget('test/bindings.test.mjs', source);
  const deferral = commitCandidate(fx);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, diagnostic);
  assert.doesNotMatch(result.stderr, /retrying selected Node tests|node-pin-unavailable/);
  const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
  assert.equal(evidence.status, 1);
  assert.equal(evidence.checks[0].status, 'failed');
  assert.equal(evidence.checks[0].exitStatus, 1);
  assert.equal(JSON.parse(readFileSync(deferral, 'utf8')).localFailureObserved, true);
});

test('a real test failure alongside an ABI error is saved and reused', t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('abi mismatch', () => { ${mismatch(99)} });
    test('regression', () => { throw new Error('real failure'); });`);
  const deferral = commitCandidate(fx);
  const validate = () => fx.validate([], ['test/bindings.test.mjs']);
  const result = validate();
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /not ok .*regression/);
  assert.equal(JSON.parse(readFileSync(deferral, 'utf8')).localFailureObserved, true);
  const replay = validate();
  assert.equal(replay.status, 1, replay.stderr);
  assert.match(replay.stderr, /validation-failed/);
  assert.equal(replay.stdout, '');
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\n');
});

for (const localFailureObserved of [true, false]) {
  test(`unreadable check evidence with localFailureObserved=${localFailureObserved}`, t => {
    const fx = abiFixture(t);
    const deferral = commitCandidate(fx);
    const failure = { tests: ['runtime ABI 127 cannot load native addon ABI 147'] };
    writeFileSync(fx.receipt, '{invalid');
    writeFileSync(deferral, JSON.stringify({ schemaVersion: 1, head: fx.env.HAM_CLOSE_VALIDATION_HEAD,
      validation: 'unknown', localFailureObserved, cleanup: 'finished', failure,
      localValidationReceipt: fx.receipt }));
    const result = fx.validate([], ['test/bindings.test.mjs']);
    assert.equal(result.status, localFailureObserved ? 1 : 75, result.stderr);
    assert.match(result.stderr, localFailureObserved ? /validation-failed/ : /canonical-validation-deferred/);
    assert.deepEqual(JSON.parse(readFileSync(deferral, 'utf8')).failure, failure);
    assert.throws(() => readFileSync(fx.log), { code: 'ENOENT' });
  });
}

function commitCandidate(fx) {
  writeFileSync(fx.env.AGENT_OS_CONFIG_PATH, `version: 1
github:
  org: fixture
roles:
  adversarial:
    merge_authority:
      required_check_contexts_by_repository:
        - repository: fixture/adversarial-review
          contexts: [offline-ci]
`);
  const git = (...args) => execFileSync('git', args, { cwd: fx.cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-verify', '-qm', 'Fixture');
  const head = git('rev-parse', 'HEAD');
  fx.env.HAM_CLOSE_VALIDATION_HEAD = head;
  return join(fx.env.HAM_RUN_DIR, `validation-deferred-${head}.json`);
}

for (const [kind, failure] of [
  ['native ABI', { tests: ['runtime ABI 127 cannot load native addon ABI 147'] }],
  ['native ABI in legacy TAP', { tests: ['loads a binding'], outputTail: `not ok 1 - loads a binding
  ---
  error: |-
    NODE_MODULE_VERSION 147. This version of Node.js requires
    NODE_MODULE_VERSION 127. Please try re-compiling or re-installing
  code: 'ERR_DLOPEN_FAILED'
  ...
1..1
# tests 1
# fail 1
` }],
  ['module load with zero tests', { tests: [], outputTail: `# Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'fixture-dep' imported from /test.mjs
#     at packageResolve (node:internal/modules/esm/resolve:1:1) {
#   code: 'ERR_MODULE_NOT_FOUND'
# }
#
# Node.js v26.10.0
# tests 0
# fail 1
` }],
]) test(`a saved ${kind} failure runs fresh`, t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('fresh battery', () => {});`);
  const deferral = commitCandidate(fx);
  const head = fx.env.HAM_CLOSE_VALIDATION_HEAD;
  writeFileSync(fx.receipt, JSON.stringify({ schemaVersion: 1, head, status: 1,
    checks: [{ name: 'canonical validator', status: 'failed', exitStatus: 1 }] }));
  writeFileSync(deferral, JSON.stringify({ schemaVersion: 1, head, outcome: 'deferred',
    validation: 'unknown', localFailureObserved: true, publishable: false, ciAuthoritative: false,
    cleanupOwner: 'controller', localValidationReceipt: fx.receipt, failure }));
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /ok .*fresh battery/);
  assert.throws(() => readFileSync(deferral), { code: 'ENOENT' });
});

for (const strict of [true, false]) {
  test(`an exhausted ${strict ? 'strict' : 'unrelated'} runtime search keeps its result at the deadline`, t => {
    const fx = abiFixture(t);
    if (!strict) fx.env.HAM_REPO = 'fixture/project';
    fx.env.HAM_VALIDATION_NODE_BIN = fx.first;
    delete fx.env.HAM_NODE_BIN;
    installTargetedRunner(fx);
    fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
      test('required binding', () => { ${mismatch()} });`);
    // The service path is the same candidate. Advance wall time once the
    // suite starts, leaving its monotonic child timer alone.
    fx.writeTarget('validation-clock.mjs', `import { existsSync } from 'node:fs';
      process.execPath = ${JSON.stringify(fx.first)};
      const now = Date.now;
      Date.now = () => now() + (existsSync(${JSON.stringify(fx.log)}) ? 3_600_000 : 0);`);
    const deferral = commitCandidate(fx);
    const result = fx.validate(['--import', join(fx.cwd, 'validation-clock.mjs')], ['test/bindings.test.mjs']);
    assert.equal(result.status, strict ? 0 : 1, result.stderr + result.stdout);
    assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\n');
    const deferred = JSON.parse(readFileSync(deferral, 'utf8'));
    const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
    if (strict) {
      assert.equal(deferred.reason, 'node-pin-unavailable');
      assert.equal(deferred.localFailureObserved, false);
      assert.equal(deferred.ciAuthoritative, true);
    } else {
      assert.equal(deferred.localFailureObserved, true);
      assert.equal(evidence.status, 1);
      assert.equal(evidence.checks[0].status, 'failed');
    }
  });
}

test('a cached ABI failure with unconfirmed cleanup waits for controller drain', t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('fresh battery after drain', () => {});`);
  const deferral = commitCandidate(fx);
  const launchRequestId = 'lrq_node-pin-fixture';
  fx.env.HQ_LAUNCH_REQUEST_ID = launchRequestId;
  const controllerRecord = 'controller-00000000-0000-0000-0000-000000000000.json';
  const receipt = JSON.stringify({ schemaVersion: 1, head: fx.env.HAM_CLOSE_VALIDATION_HEAD,
    validation: 'unknown', localFailureObserved: true, cleanup: 'unconfirmed', controllerRecord,
    failure: { tests: ['runtime ABI 127 cannot load native addon ABI 147'] } });
  writeFileSync(deferral, receipt);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 75, result.stdout + result.stderr);
  assert.equal(readFileSync(deferral, 'utf8'), receipt);
  assert.throws(() => readFileSync(fx.log), { code: 'ENOENT' });

  writeFileSync(join(fx.env.HAM_RUN_DIR, controllerRecord), JSON.stringify({
    launchRequestId, state: 'quiescent', reason: 'shell-exited', drained: true,
    leaseCleanup: { reason: 'no-acquisition-receipt' },
  }));
  const afterDrain = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(afterDrain.status, 0, afterDrain.stdout + afterDrain.stderr);
  assert.match(afterDrain.stdout, /ok .*fresh battery after drain/);
  assert.throws(() => readFileSync(deferral), { code: 'ENOENT' });
});

for (const [kind, source, error] of [
  ['native ABI', `import { test } from 'node:test'; test('required binding', () => { ${mismatch(99)} });`,
    /runtime ABI 147 cannot load native addon ABI 99/],
  ['top-level native ABI', `import { createRequire } from 'node:module';
    process.dlopen = () => { ${mismatch(99)} };
    createRequire(import.meta.url)('../binding.node');`, /runtime ABI 147 cannot load native addon ABI 99/],
  ['module load with zero cases', `import 'missing-fixture-dependency';`, /ERR_MODULE_NOT_FOUND/],
  ['CommonJS module load with zero cases', `import { createRequire } from 'node:module';
    createRequire(import.meta.url)('@fixture/missing');`, /MODULE_NOT_FOUND/],
]) test(`a fresh ${kind} failure is inconclusive`, t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('binding.node', 'fixture handled by process.dlopen stub');
  fx.writeTarget('test/bindings.test.mjs', source);
  const deferral = commitCandidate(fx);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const evidence = JSON.parse(readFileSync(deferral, 'utf8'));
  const exhaustedAbi = kind.endsWith('ABI');
  assert.equal(evidence.reason, exhaustedAbi ? 'node-pin-unavailable' : 'validation-environment-failed');
  assert.equal(evidence.localFailureObserved, false);
  assert.equal(evidence.ciAuthoritative, true);
  assert.deepEqual(evidence.requiredContexts, ['offline-ci']);
  assert.match(result.stdout + result.stderr, error);
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\n'.repeat(exhaustedAbi ? 2 : 1));
});

test('a missing dependency in the test coordinator defers before TAP starts', t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/run-tests.mjs', `import 'missing-fixture-dependency';`);
  fx.writeTarget('test/bindings.test.mjs', 'throw new Error("test must not run");');
  const deferral = commitCandidate(fx);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /ERR_MODULE_NOT_FOUND/);
  const evidence = JSON.parse(readFileSync(deferral, 'utf8'));
  assert.equal(evidence.reason, 'validation-environment-failed');
  assert.equal(evidence.localFailureObserved, false);
});

for (const specifier of ['./missing-fixture.mjs', 'undeclared-fixture-dependency']) test(`a missing coordinator import of ${specifier} blocks before TAP starts`, t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/run-tests.mjs', `import '${specifier}';`);
  fx.writeTarget('test/bindings.test.mjs', 'throw new Error("test must not run");');
  const deferral = commitCandidate(fx);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.equal(JSON.parse(readFileSync(deferral, 'utf8')).localFailureObserved, true);
});

for (const genuineFailure of [false, true]) test(`the controller records cleanup with genuineFailure=${genuineFailure}`, async t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('required binding', () => { ${genuineFailure ? "throw new Error('regression');" : mismatch(99)} });`);
  const deferral = commitCandidate(fx);
  const script = join(fx.env.HAM_RUN_DIR, 'close.sh');
  const diagnostics = join(fx.env.HAM_RUN_DIR, 'validator.log');
  writeFileSync(script, `cd "$FIXTURE_TARGET" || exit 1
"$FIXTURE_NODE" "$FIXTURE_VALIDATOR" --canonical -- test/bindings.test.mjs > "$FIXTURE_LOG" 2>&1
`);
  const launchRequestId = 'lrq_node-pin-fixture';
  const status = await runHammerController(script, [], {
    env: { ...fx.env, HAM_ROOT_DIR: root, HAM_HQ_ROOT: fx.env.HAM_RUN_DIR, HAM_PR_NUMBER: '42',
      HQ_LAUNCH_REQUEST_ID: launchRequestId, HAM_CLOSE_VALIDATION_RECEIPT: fx.receipt,
      FIXTURE_TARGET: fx.cwd, FIXTURE_NODE: process.execPath, FIXTURE_LOG: diagnostics,
      FIXTURE_VALIDATOR: join(root, 'bin/hammer-validate.mjs') },
    timeoutMs: 15_000, pollMs: 25,
    readLaunchImpl: async () => ({ ok: true, row: { launch_request_id: launchRequestId, status: 'running' } }),
    readDispatchFilesImpl: () => ({ ok: true, metadata: { launchRequestId, launchEnvironment: { dispatchReadsEnabled: false } } }),
  });
  assert.equal(status, genuineFailure ? 1 : 75, readFileSync(diagnostics, 'utf8'));
  const evidence = JSON.parse(readFileSync(deferral, 'utf8'));
  assert.equal(evidence.localFailureObserved, genuineFailure);
  if (!genuineFailure) assert.equal(evidence.reason, 'node-pin-unavailable');
  assert.equal(evidence.cleanup, genuineFailure ? 'finished' : 'controller-owned');
  assert.match(evidence.controllerRecord, /^controller-[a-f0-9-]{36}\.json$/);
});
