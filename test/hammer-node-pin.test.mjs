import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveValidationNode, validationNodeEnvironment } from '../src/ama/hammer-node-pin.mjs';
import { runHammerController } from '../src/ama/hammer-controller.mjs';
import { classifyCloserOutcome } from '../src/ama/closer-inconclusive-retry.mjs';
import { HAMMER_INFRASTRUCTURE_OUTCOMES, registeredHammerStopOrigin } from '../src/ama/hammer-stop-origin.mjs';

const root = join(import.meta.dirname, '..');
const pinnedVersion = process.versions.node === '22.22.3' ? '22.22.4' : '22.22.3';
const mirrorContract = readFileSync(new URL('./fixtures/ci-mirror-baseline.py', import.meta.url), 'utf8');
const mirrorScript = body => `${mirrorContract}\n${body}`;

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
  const { cwd, env, pinnedNode, validate, writeTarget } = fixture(t);
  env.HAM_REPO = 'fixture/agent-os';
  delete env.AGENT_OS_NODE_BIN;
  env.HAM_VALIDATION_NODE_BIN = pinnedNode;
  writeTarget('runtime/node/manifest.json', JSON.stringify({ version: pinnedVersion }));
  writeTarget('.nvmrc', '26\n');
  assert.deepEqual(resolveValidationNode(cwd, env, process.execPath), { node: pinnedNode, version: pinnedVersion });
  writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript(`import os
import shutil
import subprocess
print(os.environ["HAM_NODE_BIN"], flush=True)
print(shutil.which("node"), flush=True)
subprocess.run(["node", "--version"], check=True)
raise SystemExit(0)
`));
  const validation = validate();
  assert.equal(validation.status, 0, validation.stderr);
  assert.ok(validation.stderr.includes(`target Node v${pinnedVersion}`));
  const [selected, pathNode, version] = validation.stdout.trim().split('\n');
  assert.equal(selected, pinnedNode);
  assert.match(pathNode, /\/node-bin\/node$/);
  assert.equal(version, `v${pinnedVersion}`);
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
    writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript(`raise SystemExit(${status})\n`));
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
    writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript('print("python validated")\nraise SystemExit(0)\n'));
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
  Object.assign(fx.env, { HAM_VALIDATION_NODE_BIN: first, HAM_NODE_BIN: second, HAM_REPO: 'fixture/adversarial-review',
    SYNTHETIC_VALIDATOR_SECRET: 'fixture-only' });
  delete fx.env.AGENT_OS_NODE_BIN;
  fx.writeTarget('package.json', '{"name":"adversarial-review","engines":{"node":"20.x"}}');
  return { ...fx, first, second, log };
}

function installTargetedRunner(fx) {
  mkdirSync(join(fx.cwd, 'test/adapters'), { recursive: true });
  fx.writeTarget('test/run-tests.mjs', readFileSync(join(root, 'test/run-tests.mjs')));
  symlinkSync(join(root, 'test/helpers'), join(fx.cwd, 'test/helpers'), 'dir');
  symlinkSync(join(root, 'src'), join(fx.cwd, 'src'), 'dir');
  symlinkSync(join(root, 'node_modules'), join(fx.cwd, 'node_modules'), 'dir');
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

test('range validation retries only when the selected suite cannot load a binding', t => {
  const fx = abiFixture(t);
  fx.writeTarget('native/build/Release/first.cjs', 'module.exports = true;');
  fx.writeTarget('native/build/Release/second.cjs', mismatch());
  const result = runSelected(fx, `import { test } from 'node:test';
    test('first binding', async () => { await import('../native/build/Release/first.cjs'); });
    test('second binding', async () => { await import('../native/build/Release/second.cjs'); });`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stderr, /runtime ABI 127 cannot load native addon ABI 147/);
  assert.match(result.stderr, /retrying selected Node tests with v20\.2\.0/);
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\ntest/run-tests.mjs\n');
  const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
  assert.equal(evidence.status, 0);
  assert.equal(evidence.checks[0].exitStatus, 0);
});

test('range validation skips an alias of a rejected Node before retrying a distinct binary', t => {
  const fx = abiFixture(t);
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
  fx.writeTarget('scripts/ci-mirror/run-ci-mirror.py', mirrorScript('print("python validated")\nraise SystemExit(0)\n'));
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
  assert.match(validation.stderr, /target Node v20\.1\.0/);
  assert.throws(() => readFileSync(fx.log), { code: 'ENOENT' });
});

test('an invalid checkout-owned addon retains its failure on a clean exact head', t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('invalid.node', 'not a native library');
  fx.writeTarget('test/bindings.test.mjs', `import { createRequire } from 'node:module';
    createRequire(import.meta.url)('../invalid.node');`);
  const deferral = commitCandidate(fx);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /ERR_DLOPEN_FAILED/);
  assert.doesNotMatch(result.stderr, /retrying selected Node tests|node-pin-unavailable/);
  const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
  assert.equal(evidence.status, 1);
  assert.equal(evidence.checks[0].status, 'failed');
  assert.equal(evidence.checks[0].exitStatus, 1);
  assert.equal(JSON.parse(readFileSync(deferral, 'utf8')).localFailureObserved, true);
});

test('an unrelated repository retains its failure when only the unsupported service Node could pass', t => {
  const fx = abiFixture(t);
  fx.env.HAM_REPO = 'fixture/project';
  fx.env.HAM_NODE_BIN = process.execPath;
  const result = runSelected(fx, `import { test } from 'node:test';
    test('required binding', () => { if (process.env.FIXTURE_ABI) { ${mismatch()} } });`);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.doesNotMatch(result.stderr, /retrying selected Node tests|using the service runtime/);
  const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
  assert.equal(evidence.status, 1);
  assert.equal(evidence.checks[0].status, 'failed');
});

test('a real test failure alongside an ABI error blocks a runtime retry', t => {
  const fx = abiFixture(t);
  const result = runSelected(fx, `import { test } from 'node:test';
    test('abi mismatch', () => { ${mismatch()} });
    test('regression', () => { throw new Error('real failure'); });`);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /not ok .*regression/);
  assert.doesNotMatch(result.stderr, /retrying selected Node tests/);
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\n');
});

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

test('an expired retry budget uses timeout evidence without probing another runtime', t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('required binding', () => { ${mismatch()} });`);
  // Advance wall time after the first test starts, without racing its real
  // monotonic child timer. Any second version probe leaves a marker.
  const probe = join(fx.env.HAM_RUN_DIR, 'second-probe');
  writeFileSync(fx.second, `#!/bin/sh\ntouch '${probe}'\nprintf 'v20.2.0\\n'\n`);
  fx.writeTarget('validation-clock.mjs', `import { existsSync } from 'node:fs';
    const now = Date.now;
    Date.now = () => now() + (existsSync(${JSON.stringify(fx.log)}) ? 3_600_000 : 0);`);
  const deferral = commitCandidate(fx);
  const result = fx.validate(['--import', join(fx.cwd, 'validation-clock.mjs')], ['test/bindings.test.mjs']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.throws(() => readFileSync(probe), { code: 'ENOENT' });
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\n');
  const evidence = JSON.parse(readFileSync(fx.receipt, 'utf8'));
  assert.equal(evidence.status, 124);
  assert.equal(evidence.validation, 'unknown');
  assert.equal(evidence.checks[0].reason, 'absolute-timeout');
  const deferred = JSON.parse(readFileSync(deferral, 'utf8'));
  assert.equal(deferred.reason, 'absolute-timeout');
  assert.equal(deferred.ciAuthoritative, true);
});

for (const strict of [true, false]) {
  test(`an exhausted ${strict ? 'strict' : 'unrelated'} runtime search keeps its result at the deadline`, t => {
    const fx = abiFixture(t);
    if (!strict) fx.env.HAM_REPO = 'fixture/project';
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

test('exhausted range runtimes defer ABI-only failures on a clean exact head', t => {
  const fx = abiFixture(t);
  installTargetedRunner(fx);
  fx.writeTarget('test/bindings.test.mjs', `import { test } from 'node:test';
    test('required binding', () => { ${mismatch(99)} });`);
  const deferral = commitCandidate(fx);
  const result = fx.validate([], ['test/bindings.test.mjs']);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const evidence = JSON.parse(readFileSync(deferral, 'utf8'));
  assert.equal(evidence.reason, 'node-pin-unavailable');
  assert.equal(evidence.localFailureObserved, false);
  assert.equal(evidence.ciAuthoritative, true);
  assert.deepEqual(evidence.requiredContexts, ['offline-ci']);
  assert.match(result.stderr, /runtime ABI 127 cannot load native addon ABI 99/);
  assert.match(result.stderr, /runtime ABI 147 cannot load native addon ABI 99/);
});

test('exact pins never retry a battery on a different version', t => {
  const fx = abiFixture(t);
  fx.writeTarget('runtime/node/manifest.json', '{"version":"20.1.0"}');
  const result = runSelected(fx, `import { test } from 'node:test';
    test('load native binding', () => { ${mismatch()} });`);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.doesNotMatch(result.stderr, /retrying selected Node tests/);
  assert.equal(readFileSync(fx.log, 'utf8'), 'test/run-tests.mjs\n');
});
