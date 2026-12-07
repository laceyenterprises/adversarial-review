import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { ManagedMirrorUnavailableError, canonicalHammerValidation } from '../src/ama/hammer-canonical-validation.mjs';

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;
const changed = ['src/example.py', 'docs/guide.md'];

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'hamforeignmirror-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// A synthetic managed runtime: binding helper plus a stub mirror runner that
// records how it was invoked and exits with the requested status.
function managedRuntime(root, { exit = 0, binding = true } = {}) {
  const runtime = join(root, 'runtime');
  const python = join(runtime, 'modules/worker-pool/lib/python/cwp_dispatch');
  mkdirSync(python, { recursive: true });
  mkdirSync(join(runtime, 'scripts/ci-mirror'), { recursive: true });
  writeFileSync(join(python, '__init__.py'), '');
  if (binding) {
    writeFileSync(join(python, 'ci_mirror_binding.py'), `import sys
action, workspace, root = sys.argv[1:4]
if action != "resolve":
    sys.exit(2)
with open(root + "/binding-call.txt", "w") as handle:
    handle.write(workspace)
print(root)
`);
  }
  writeFileSync(join(runtime, 'scripts/ci-mirror/run-ci-mirror.py'), `import json, os, sys
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "call.json"), "w") as handle:
    json.dump({"argv": sys.argv[1:], "cwd": os.getcwd()}, handle)
print("synthetic mirror run")
sys.exit(${exit})
`);
  return runtime;
}

function checkout(root, { declared = true, binding = true } = {}) {
  const dir = join(root, 'checkout');
  mkdirSync(join(dir, 'scripts/ci-mirror'), { recursive: true });
  mkdirSync(join(dir, '.git-hooks'));
  writeFileSync(join(dir, '.nvmrc'), `${process.version}\n`);
  if (declared) writeFileSync(join(dir, 'scripts/ci-mirror/checks.json'), '{"checks": []}\n');
  if (binding) writeFileSync(join(dir, '.git-hooks/ci-mirror-binding.json'), '{}\n');
  writeFileSync(join(dir, 'README.md'), 'synthetic\n');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Synthetic');
  return dir;
}

const runtimeEnv = (root, runtime) => ({ PATH: process.env.PATH, HOME: root, TMPDIR: root, HQ_ROOT: root,
  HAM_HQ_ROOT: root, HAM_RUN_DIR: root, HAM_REPO: 'synthetic/example', HQ_PYTHON3: 'python3', AGENT_OS_PY: '',
  AGENT_OS_DEPLOY_CHECKOUT: runtime,
  ...(process.env.NETGUARD_LOG ? { NETGUARD_LOG: process.env.NETGUARD_LOG } : {}) });

test('a declared manifest with no in-repository runner selects the managed mirror runner as a mirror run', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root);
  const runner = canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) });
  assert.equal(runner.mirror, true);
  assert.equal(runner.command, 'python3');
  assert.deepEqual(runner.args, [join(realpathSync(runtime), 'scripts/ci-mirror/run-ci-mirror.py'), '--', ...changed]);
  assert.equal(existsSync(join(runtime, 'binding-call.txt')), true, 'the binding was resolved read-only');
});

test('no declaration and no runner is unchanged', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root, { declared: false });
  assert.equal(canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) }), null);
  assert.equal(existsSync(join(runtime, 'binding-call.txt')), false);
});

test('an in-repository runner still wins over the declared manifest', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root);
  writeFileSync(join(dir, 'scripts/ci-mirror/run-ci-mirror.py'), '');
  assert.deepEqual(canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) }),
    { command: 'python3', args: ['scripts/ci-mirror/run-ci-mirror.py', '--', ...changed] });
});

for (const [name, setup, detail] of [
  ['the runtime root does not exist', (root, env) => { env.AGENT_OS_DEPLOY_CHECKOUT = join(root, 'absent'); },
    /binding helper/],
  ['the runtime has no binding helper', root => {
    rmSync(join(root, 'runtime/modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py')); }, /binding helper/],
  ['the checkout has no binding file', root => { rmSync(join(root, 'checkout/.git-hooks/ci-mirror-binding.json')); },
    /ci-mirror-binding\.json/],
  ['the runtime has no runner', root => { rmSync(join(root, 'runtime/scripts/ci-mirror/run-ci-mirror.py')); }, /no CI-mirror runner/],
]) {
  test(`canonical validation names what is missing when ${name}`, t => {
    const root = scratch(t);
    const runtime = managedRuntime(root);
    const dir = checkout(root);
    const env = runtimeEnv(root, runtime);
    setup(root, env);
    assert.throws(() => canonicalHammerValidation(dir, changed, { env }),
      error => error instanceof ManagedMirrorUnavailableError && detail.test(error.message));
  });
}

test('a binding refusal includes the first and subsequent stderr lines in a bounded diagnostic', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  writeFileSync(join(runtime, 'modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py'),
    'import sys\nprint("synthetic mismatch\\n\\n  reinstall binding " + "x" * 400 + "\\nfinal detail", file=sys.stderr)\nsys.exit(1)\n');
  const dir = checkout(root);
  const detail = `${'synthetic mismatch reinstall binding '.padEnd(148, 'x')} … ${' final detail'.padStart(149, 'x')}`;
  assert.throws(() => canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) }), {
    message: `managed CI mirror unavailable: the CI-mirror binding did not resolve (${detail})`,
  });
});

test('a long Python traceback keeps its exception at the end', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  writeFileSync(join(runtime, 'modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py'), `
def outer():
    inner()
def inner():
    raise RuntimeError("fixture cause")
outer()
`);
  const dir = checkout(root);
  assert.throws(() => canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) }),
    error => error instanceof ManagedMirrorUnavailableError
      && /did not resolve \(Traceback .* … .*RuntimeError: fixture cause\)$/.test(error.message));
});

test('a binding timeout reports its cause alongside partial stderr', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root);
  const exec = t.mock.method(childProcess, 'execFileSync', () => {
    throw Object.assign(new Error('synthetic timeout'), {
      code: 'ETIMEDOUT', signal: 'SIGKILL', stderr: 'binding started\n',
    });
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) }), {
      message: 'managed CI mirror unavailable: the CI-mirror binding did not resolve (binding started; ETIMEDOUT)',
    });
  } finally {
    exec.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a binding interpreter spawn failure includes its code when stderr is empty', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root);
  const env = runtimeEnv(root, runtime);
  env.HQ_PYTHON3 = join(runtime, 'non-executable-python');
  writeFileSync(env.HQ_PYTHON3, '', { mode: 0o644 });
  assert.throws(() => canonicalHammerValidation(dir, changed, { env }),
    error => error instanceof ManagedMirrorUnavailableError && /did not resolve \(EACCES\)$/.test(error.message));
});

test('a binding helper killed without stderr reports its signal', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  writeFileSync(join(runtime, 'modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py'),
    'import os, signal\nos.kill(os.getpid(), signal.SIGKILL)\n');
  const dir = checkout(root);
  assert.throws(() => canonicalHammerValidation(dir, changed, { env: runtimeEnv(root, runtime) }),
    error => error instanceof ManagedMirrorUnavailableError && /did not resolve \(SIGKILL\)$/.test(error.message));
});

function validate(root, dir, runtime, args = changed) {
  return spawnSync(process.execPath, [validator, '--canonical', '--', ...args], {
    cwd: dir, env: runtimeEnv(root, runtime), encoding: 'utf8', timeout: 30_000 });
}

const evidence = result => JSON.parse(readFileSync(
  /local validation evidence: (\S+)/.exec(result.stderr)[1], 'utf8'));

test('hammer-validate passes when the managed mirror runner exits 0', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root, { exit: 0 });
  const dir = checkout(root);
  const result = validate(root, dir, runtime);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(evidence(result).checks[0].name, 'CI mirror');
  assert.equal(evidence(result).checks[0].status, 'run');
  const call = JSON.parse(readFileSync(join(runtime, 'scripts/ci-mirror/call.json'), 'utf8'));
  assert.deepEqual(call.argv, ['--', ...changed]);
  assert.equal(call.cwd, execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim());
});

test('hammer-validate fails red when the managed mirror runner exits 42', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root, { exit: 42 });
  const dir = checkout(root);
  const result = validate(root, dir, runtime);
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stderr, /canonical-validation-deferred/);
  assert.doesNotMatch(result.stderr, /local-battery-skipped/);
  assert.deepEqual([evidence(result).checks[0].name, evidence(result).checks[0].status, evidence(result).checks[0].exitStatus],
    ['CI mirror', 'failed', 42]);
});

// Today's exit status for a null runner in the same committed fixture.
function undeclared(t) {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  return validate(root, checkout(root, { declared: false }), runtime);
}

test('hammer-validate keeps the environmental deferral, with a detail, when the managed runtime is missing', t => {
  const root = scratch(t);
  const runtime = join(root, 'absent-runtime');
  const dir = checkout(root);
  const result = validate(root, dir, runtime);
  assert.equal(result.status, undeclared(t).status, result.stderr);
  assert.match(result.stderr, /managed CI mirror unavailable: .*binding helper/);
  assert.match(result.stderr, /canonical-validation-deferred: canonical-mirror-environment-unavailable/);
});

test('hammer-validate with no declaration and no runner keeps today\'s environmental deferral', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root, { declared: false });
  const result = validate(root, dir, runtime);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /managed CI mirror unavailable/);
  assert.match(result.stderr, /canonical-validation-deferred: canonical-mirror-environment-unavailable/);
  assert.equal(existsSync(join(runtime, 'scripts/ci-mirror/call.json')), false);
});
