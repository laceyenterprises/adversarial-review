import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { ManagedMirrorUnavailableError, canonicalHammerValidation } from '../src/ama/hammer-canonical-validation.mjs';
import { compareMirrorFailures } from '../src/ama/hammer-validation-baseline.mjs';

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;
const changed = ['src/example.py', 'docs/guide.md'];

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'hamforeignmirror-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// A synthetic managed runtime: binding helper plus a stub mirror runner that
// records how it was invoked and exits with the requested status.
function managedRuntime(root) {
  const runtime = join(root, 'runtime');
  const python = join(runtime, 'modules/worker-pool/lib/python/cwp_dispatch');
  mkdirSync(python, { recursive: true });
  mkdirSync(join(runtime, 'scripts/ci-mirror'), { recursive: true });
  writeFileSync(join(python, '__init__.py'), '');
  writeFileSync(join(python, 'ci_mirror_binding.py'), `import sys
action, workspace, root = sys.argv[1:4]
if action != "resolve":
    sys.exit(2)
with open(root + "/binding-call.txt", "w") as handle:
    handle.write(workspace)
print(root)
`);
  writeFileSync(join(runtime, 'scripts/ci-mirror/run-ci-mirror.py'), `from pathlib import Path
Path("unscoped-runner-executed").touch()
`);
  return runtime;
}

const fixtureEnv = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  ...(process.env.NETGUARD_LOG ? { NETGUARD_LOG: process.env.NETGUARD_LOG } : {}),
};

const git = (dir, ...args) => execFileSync('git', args, {
  cwd: dir, env: fixtureEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

function commit(dir, message) {
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
}

function checkout(root, { declared = true, binding = true } = {}) {
  const dir = join(root, 'checkout');
  mkdirSync(join(dir, 'scripts/ci-mirror'), { recursive: true });
  mkdirSync(join(dir, '.git-hooks'));
  writeFileSync(join(dir, '.nvmrc'), `${process.version}\n`);
  if (declared) writeFileSync(join(dir, 'scripts/ci-mirror/checks.json'), '{"checks": []}\n');
  if (binding) writeFileSync(join(dir, '.git-hooks/ci-mirror-binding.json'), '{}\n');
  writeFileSync(join(dir, 'README.md'), 'synthetic\n');
  git(dir, 'init', '-q', '--template=');
  commit(dir, 'Synthetic');
  return dir;
}

const runtimeEnv = (root, runtime) => ({ ...fixtureEnv, HOME: root, TMPDIR: root, HQ_ROOT: root,
  HAM_HQ_ROOT: root, HAM_RUN_DIR: root, HAM_REPO: 'synthetic/example', HQ_PYTHON3: 'python3', AGENT_OS_PY: '',
  AGENT_OS_DEPLOY_CHECKOUT: runtime });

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
  assert.deepEqual(canonicalHammerValidation(dir, changed, { env: { HQ_PYTHON3: '/fixture/python3' } }),
    { command: '/fixture/python3', args: ['scripts/ci-mirror/run-ci-mirror.py', '--', ...changed] });
});

for (const [name, setup, detail] of [
  ['the runtime root does not exist', (root, env) => { env.AGENT_OS_DEPLOY_CHECKOUT = join(root, 'absent'); },
    /binding helper/],
  ['the runtime has no binding helper', root => {
    rmSync(join(root, 'runtime/modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py')); }, /binding helper/],
  ['the checkout has no binding file', root => { rmSync(join(root, 'checkout/.git-hooks/ci-mirror-binding.json')); },
    /ci-mirror-binding\.json/],
  ['the Python interpreter is missing', (root, env) => { env.HQ_PYTHON3 = join(root, 'absent-python'); },
    /the managed Python runtime is not installed/],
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

function validate(root, dir, runtime, env = {}) {
  return spawnSync(process.execPath, [validator, '--canonical', '--', ...changed], {
    cwd: dir, env: { ...runtimeEnv(root, runtime), ...env }, encoding: 'utf8', timeout: 30_000 });
}

const evidence = result => JSON.parse(readFileSync(
  /local validation evidence: (\S+)/.exec(result.stderr)[1], 'utf8'));

const manifest = 'scripts/ci-mirror/checks.json';
const mirror = 'scripts/ci-mirror/run-ci-mirror.py';
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');

function rebaseFixture(t, { prManifest = false, changedRunner = false, rebase = true, currentPin = false } = {}) {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root, { binding: false });
  const pin = join(dir, '.git-hooks/ci-mirror-binding.json');
  mkdirSync(join(dir, '.git/info'), { recursive: true });
  writeFileSync(join(dir, '.git/info/exclude'), '.git-hooks/\n');
  writeFileSync(join(runtime, mirror), readFileSync(new URL('./fixtures/ci-mirror-baseline.py', import.meta.url)));
  const original = { manifest: digest(join(dir, manifest)), runner: digest(join(runtime, mirror)) };
  writeFileSync(pin, JSON.stringify(original));
  writeFileSync(join(runtime, 'modules/worker-pool/lib/python/cwp_dispatch/ci_mirror_binding.py'), `
import hashlib, json, subprocess, sys
from pathlib import Path
action, workspace, root = sys.argv[1:4]
pin = Path(workspace, ".git-hooks/ci-mirror-binding.json")
record = json.loads(pin.read_text())
manifest = "${manifest}"
current = Path(workspace, manifest).read_bytes()
actual = dict(manifest=hashlib.sha256(current).hexdigest(),
              runner=hashlib.sha256(Path(root, "${mirror}").read_bytes()).hexdigest())
with Path(root, "binding-actions").open("a") as log:
    print(action, file=log)
if action == "refresh-declared-manifest":
    assert current == subprocess.check_output(["git", "-C", workspace, "show", "HEAD:" + manifest])
    record["manifest"] = actual["manifest"]
else:
    assert action == "resolve"
if record != actual:
    sys.exit("foreign CI mirror runner/manifest binding changed; reinstall reviewed release")
if action == "refresh-declared-manifest":
    pin.write_text(json.dumps(record))
print(root)
`);
  git(dir, 'branch', 'candidate');
  writeFileSync(join(dir, 'check.py'), '# both fixture checks pass\n');
  if (!prManifest) writeFileSync(join(dir, manifest), '{"checks": {"from-base": {}}}\n');
  const base = commit(dir, 'Advance the base');
  git(dir, 'checkout', '-q', 'candidate');
  if (!rebase) git(dir, 'merge', '--ff-only', base);
  writeFileSync(join(dir, 'README.md'), 'PR change\n');
  if (prManifest) writeFileSync(join(dir, manifest), '{"checks": {"from-pr": {}}}\n');
  const source = commit(dir, 'PR change');
  if (rebase) {
    git(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'rebase', base);
    const head = git(dir, 'rev-parse', 'HEAD');
    assert.notEqual(head, source);
    writeFileSync(join(root, 'conflict-repair-publish.env'), `source=${source}\nhead=${head}\nbranch=candidate\nbase=${base}\n`);
  }
  if (currentPin) writeFileSync(pin, JSON.stringify({ ...original, manifest: digest(join(dir, manifest)) }));
  if (changedRunner) writeFileSync(join(runtime, mirror), '# changed runner\n');
  const result = validate(root, dir, runtime, {
    HAM_CLOSE_VALIDATION_HEAD: git(dir, 'rev-parse', 'HEAD'),
    HAM_LOCAL_VALIDATION_CI_DEDUP: '0',
    FIXTURE_BASELINE_MODE: 'pass',
  });
  return { result, original, pinned: JSON.parse(readFileSync(pin, 'utf8')), current: digest(join(dir, manifest)),
    actions: readFileSync(join(runtime, 'binding-actions'), 'utf8').trim().split('\n') };
}

test('hammer-validate refreshes a base-side manifest change after its rebase and validates the new head', t => {
  const { result, original, pinned, current, actions } = rebaseFixture(t);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actions, ['resolve', 'refresh-declared-manifest', 'resolve']);
  assert.notEqual(current, original.manifest);
  assert.deepEqual(pinned, { ...original, manifest: current });
  assert.deepEqual(evidence(result).checks.map(check => check.result), ['pass', 'pass']);
});

for (const [name, options, action] of [
  ['the PR changes the manifest', { prManifest: true }, ['resolve']],
  ['the runner changed', { changedRunner: true }, ['resolve', 'refresh-declared-manifest', 'resolve']],
  ['the closer did not rebase', { rebase: false }, ['resolve']],
]) {
  test(`hammer-validate keeps the old pins when ${name}`, t => {
    const { result, original, pinned, actions } = rebaseFixture(t, options);
    assert.deepEqual(actions, action);
    if (options.prManifest) assert.match(result.stderr, /binding refresh skipped: checkout declaration differs/);
    if (options.changedRunner) assert.match(result.stderr, /binding refresh failed; retrying strict resolution/);
    assert.deepEqual(pinned, original);
    assert.match(result.stderr, /foreign CI mirror runner\/manifest binding changed/);
    assert.match(result.stderr, /canonical-validation-deferred: canonical-mirror-environment-unavailable/);
  });
}

test('hammer-validate defers a managed mirror without a scoped selection seam', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root);
  const result = validate(root, dir, runtime);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(evidence(result).checks[0].name, 'CI mirror');
  assert.equal(evidence(result).validation, 'unknown');
  assert.equal(existsSync(join(dir, 'unscoped-runner-executed')), false);
});

test('hammer-validate replays the failure on the target base with the managed mirror runner', t => {
  const root = scratch(t);
  const runtime = managedRuntime(root);
  const dir = checkout(root);
  writeFileSync(join(runtime, 'scripts/ci-mirror/run-ci-mirror.py'),
    readFileSync(new URL('./fixtures/ci-mirror-baseline.py', import.meta.url)));
  writeFileSync(join(dir, 'check.py'), `import sys
if sys.argv[1] == "regression":
    print("Fixture assertion failed")
    sys.exit(1)
`);
  const base = commit(dir, 'Add checks');
  writeFileSync(join(dir, 'README.md'), 'synthetic candidate\n');
  const head = commit(dir, 'Update candidate');

  const result = validate(root, dir, runtime, {
    HAM_CLOSE_VALIDATION_HEAD: head,
    HAM_VALIDATION_TARGET_BASE: base,
    HAM_LOCAL_VALIDATION_CI_DEDUP: '0',
    FIXTURE_BASELINE_MODE: 'fail',
  });
  assert.equal(result.status, 0, result.stderr);
  const receipt = evidence(result);
  assert.equal(receipt.head, head);
  assert.equal(receipt.baseSha, base);
  assert.equal(receipt.status, 0);
  assert.deepEqual(receipt.checks.map(({ name, result }) => [name, result]),
    [['passing', 'pass'], ['regression', 'baseline-red']]);
  assert.deepEqual(receipt.checks[1].base, { head: base, result: 'fail', exitStatuses: [1] });
});

test('an exhausted budget before replay keeps a completed candidate failure', async t => {
  const root = scratch(t);
  const path = join(root, 'candidate.check.log');
  writeFileSync(path, 'Fixture assertion failed\n');
  const check = { name: 'regression', result: 'fail', diagnostics: [{ path, exitStatus: 1 }] };
  const comparison = await compareMirrorFailures({
    observed: { perCheck: true, checks: [check] },
    candidateReceipt: join(root, 'candidate.json'),
    deadline: Date.now() - 1,
    prepareReplay: () => assert.fail('the replay must not start'),
    deferReplay: () => assert.fail('the completed failure must not be deferred'),
  });
  assert.equal(comparison, null);
  assert.equal(check.result, 'fail');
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

test('managed mirror with a current pin runs only strict resolve after rebase', t => {
  const { result, actions } = rebaseFixture(t, { currentPin: true });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actions, ['resolve']);
});
