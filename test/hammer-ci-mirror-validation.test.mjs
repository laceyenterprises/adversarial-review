import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const wrapper = new URL('../bin/hammer-ci-mirror-validation.py', import.meta.url).pathname;
const fixture = readFileSync(new URL('./fixtures/ci-mirror-budget.py', import.meta.url), 'utf8');
const diagnostics = JSON.parse(readFileSync(new URL('./fixtures/hammer-socket-diagnostics.json', import.meta.url)));
const contractFixture = readFileSync(new URL('./fixtures/ci-mirror-contract.py', import.meta.url), 'utf8');

for (const status of ['pass', 'skipped', 'inconclusive', 'fail']) {
  test(`mirror classifies streamed failure names by outcome (${status})`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-failure-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'mirror.py');
    const receipt = join(dir, 'receipt.json');
    writeFileSync(join(dir, 'check.py'),
      'print("not ok 1 - quoted test name")\nprint("ordinary output " * 10000)\nprint("diagnostic end")\n');
    writeFileSync(join(dir, 'plan.json'), '{"manifests":{},"reason":"fixture"}');
    writeFileSync(script, fixture.replace('CheckResult("fail" if result.returncode else "pass",',
      `CheckResult("${status}",`));
    const result = spawnSync('python3', [wrapper, join(dir, 'plan.json'), receipt, script],
      { cwd: dir, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, status === 'fail' ? 42 : 0, result.stderr);
    const { checks } = JSON.parse(readFileSync(receipt, 'utf8'));
    for (const check of checks) {
      assert.equal(check.result, status);
      if (status === 'fail') {
        assert.deepEqual(check.failure.tests, ['quoted test name']);
        assert.match(check.failure.outputTail, /diagnostic end/);
      } else {
        assert.equal(check.failure, undefined);
        if (status === 'inconclusive') {
          assert.deepEqual(check.provisionalFailure.tests, ['quoted test name']);
          assert.match(check.provisionalFailure.outputTail, /diagnostic end/);
        } else {
          assert.equal(check.provisionalFailure, undefined);
        }
      }
    }
  });
}

for (const [name, lane, status, exact] of [
  ['telegram-responder-guard', 'python', 'pass', true],
  ['Telegram responder guard', 'node', 'inconclusive', true],
  ['Telegram responder guard', 'python', 'pass', false],
  ['unrelated-test', 'node', 'pass', true],
]) {
  test(`mirror classifies ${name} ${lane} ${status} reason with exact=${exact}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-inspection-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'scripts/ci-mirror'), { recursive: true });
    writeFileSync(join(dir, 'scripts/ci-mirror/checks.json'), JSON.stringify({
      'path-glob': { 'src/**': [name, 'later'].map(name => ({ name, command: name })) },
    }));
    const text = `telegram guard lane ${lane}: ps unusable in this sandbox: no verdict`;
    const reason = `earlier diagnostic; ${exact ? text : `prefix ${text}`}; later diagnostic`;
    const script = join(dir, 'mirror.py');
    writeFileSync(script, contractFixture.replace('return CheckResult(check, "pass", 0.0)',
      `return CheckResult(check, "${status}", 0.0, output="decorated output", reason=${JSON.stringify(reason)})`));
    const plan = join(dir, 'plan.json');
    const receipt = join(dir, 'receipt.json');
    writeFileSync(plan, '{"manifests":{},"reason":"fixture"}');
    const result = spawnSync('python3', [wrapper, plan, receipt, script, '--', 'src/example.mjs'], {
      cwd: dir, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, FIXTURE_LOCAL_CHECKS: join(dir, 'local-checks') },
    });
    assert.ifError(result.error);
    const refused = exact && name !== 'unrelated-test';
    assert.equal(result.status, refused ? 75 : 0, result.stderr);
    const { checks } = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(checks.length, refused ? 1 : 2, 'a typed refusal stops before the later check');
    assert.equal(checks[0].localReason, refused ? 'process-inspection-unavailable' : reason);
    assert.equal(checks[0].result, refused ? 'inconclusive' : 'pass');
  });
}

for (const { name, output, stdout = '', socketPathFault } of diagnostics) {
  test(`failed mirror checks classify buffered output for ${name}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-socket-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'mirror.py');
    const receipt = join(dir, 'receipt.json');
    writeFileSync(join(dir, 'check.py'), `import sys\nsys.stdout.write(${JSON.stringify(stdout)})\nsys.exit(${JSON.stringify(output)})\n`);
    writeFileSync(join(dir, 'plan.json'), '{"manifests":{},"reason":"fixture"}');
    writeFileSync(script, fixture);
    const result = spawnSync('python3', [wrapper, join(dir, 'plan.json'), receipt, script],
      { cwd: dir, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 42, result.stderr);
    const { checks, selectedCheckCount, selectionSizeReason } = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(selectedCheckCount, undefined);
    assert.equal(selectionSizeReason, 'selection-size-unavailable');
    assert.match(result.stderr, /selection-size-unavailable/);
    assert.ok(checks.length > 0);
    assert.ok(checks.every(check => check.result === 'fail'
      && check.socketPathFault === (socketPathFault ? true : undefined)));
  });
}

for (const status of ['pass', 'skipped', 'inconclusive', 'fail', 'deadline']) {
  test(`a mirror check ending in ${status} settles its provisional failure evidence`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-stream-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'mirror.py');
    const plan = join(dir, 'plan.json');
    const receipt = join(dir, 'receipt.json');
    writeFileSync(plan, '{"manifests":{},"reason":"fixture"}');
    writeFileSync(script, fixture.replace('"fail" if result.returncode else "pass"', JSON.stringify(status)));
    const result = spawnSync('python3', ['-B', '-c', `
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

wrapper = sys.argv.pop(1)
spec = importlib.util.spec_from_file_location("wrapper", wrapper)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
receipt = Path(sys.argv[2])

def run_attached(command, *, cwd, env, timeout, capture):
    first = b"not ok 1 - fixture failure\\n"
    capture(first)
    assert json.loads(receipt.read_text())["checks"][-1]["failure"]["tests"] == ["fixture failure"]
    inode = receipt.stat().st_ino
    capture(first)
    assert receipt.stat().st_ino == inode
    capture(b"more output\\n")
    assert receipt.stat().st_ino == inode
    second = b"FAILED second failure\\n"
    capture(second)
    assert json.loads(receipt.read_text())["checks"][-1]["failure"]["tests"] == ["fixture failure", "second failure"]
    if ${status === 'deadline' ? 'True' : 'False'}:
        capture(b"final diagnostic" + bytes([10]))
        raise module.CheckDeadline
    return subprocess.CompletedProcess(command, 7, (first + second + b"final diagnostic\\n").decode())

module.run_attached = run_attached
sys.exit(module.main())
`, wrapper, plan, receipt, script], { cwd: dir, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    const deadline = status === 'deadline';
    assert.equal(result.status, deadline ? 124 : status === 'fail' ? 42 : 0, result.stderr);
    const { checks } = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(checks.length, deadline ? 1 : 2);
    for (const row of checks) {
      assert.equal(row.result, deadline ? 'inconclusive' : status);
      if (status === 'fail' || deadline) {
        assert.deepEqual(row.failure.tests, ['fixture failure', 'second failure']);
        assert.match(row.failure.outputTail, /final diagnostic\n$/);
      } else {
        assert.equal(row.failure, undefined);
      }
    }
  });
}

for (const [name, signature, extraCall, compatible] of [
  ['annotated production contract',
    'command: str, *, cwd: Path, env: dict[str, str], timeout: float | None', '', true],
  ['additional keyword', 'command, *, cwd, env, timeout, encoding="utf-8"', ', encoding="utf-8"', false],
  ['positional parameters', 'command, cwd, env, timeout', '', false],
  ['default timeout', 'command, *, cwd, env, timeout=None', '', false],
  ['variadic keywords', 'command, *, cwd, env, timeout, **kwargs', ', encoding="utf-8"', false],
]) {
  test(`mirror shell runner preserves ${name}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-signature-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'mirror.py');
    const receipt = join(dir, 'receipt.json');
    writeFileSync(join(dir, 'check.py'), 'print("combined output")\n');
    writeFileSync(join(dir, 'plan.json'), '{"manifests":{},"reason":"fixture"}');
    writeFileSync(script, fixture
      .replace('def run_shell_command(command, *, cwd, env, timeout):',
        `def run_shell_command(${signature}):\n    print("original-runner", file=sys.stderr)`)
      .replace('timeout=float(os.environ.get("FIXTURE_CHECK_TIMEOUT", "8")),',
        `timeout=float(os.environ.get("FIXTURE_CHECK_TIMEOUT", "8"))${extraCall},`)
      .replace('    return CheckResult("fail"',
        '    assert result.stderr is None\n    assert isinstance(result.stdout, str)\n    return CheckResult("fail"'));
    const result = spawnSync('python3', [wrapper, join(dir, 'plan.json'), receipt, script],
      { cwd: dir, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /combined output/);
    const checks = JSON.parse(readFileSync(receipt, 'utf8')).checks;
    assert.equal(checks.length, 2);
    assert.ok(checks.every(row => row.result === 'pass'));
    if (compatible) {
      assert.doesNotMatch(result.stderr, /original-runner|unsupported shell runner/);
    } else {
      assert.match(result.stderr, /unsupported shell runner signature/);
      assert.equal(result.stderr.match(/original-runner/g)?.length, 2);
    }
  });
}

test('a check process exit 124 remains a local failure and later checks run', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-exit-124-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'mirror.py');
  const receipt = join(dir, 'receipt.json');
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, '{"manifests":{},"reason":"fixture"}');
  writeFileSync(script, readFileSync(new URL('./fixtures/ci-mirror-baseline.py', import.meta.url), 'utf8'));
  writeFileSync(join(dir, 'check.py'), 'import sys\nsys.exit(124 if sys.argv[1] == "passing" else 0)\n');
  const result = spawnSync('python3', [wrapper, plan, receipt, script], {
    cwd: dir, encoding: 'utf8', timeout: 5000, env: { ...process.env, FIXTURE_BASELINE_MODE: 'all' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 42, result.stderr);
  const { checks } = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.deepEqual(checks.map(check => [check.result, check.diagnostics?.[0]?.exitStatus]), [['fail', 124], ['pass', undefined]]);
});

test('the failure tail reaches the receipt before the check returns', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-active-tail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'mirror.py');
  const receipt = join(dir, 'receipt.json');
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, '{"manifests":{},"reason":"fixture"}');
  writeFileSync(script, fixture);
  writeFileSync(join(dir, 'check.py'), `import json
import sys
import time
from pathlib import Path

if sys.argv[1] == "wait":
    sys.exit(0)
print("not ok 1 - synthetic test", flush=True)
time.sleep(1.2)
print("synthetic trailing assertion detail", flush=True)
for attempt in range(40):
    checks = json.loads(Path("receipt.json").read_text())["checks"]
    if "synthetic trailing assertion detail" in checks[0].get("failure", {}).get("outputTail", ""):
        Path("tail-observed").touch()
        break
    time.sleep(0.05)
sys.exit(1)
`);
  const result = spawnSync('python3', [wrapper, plan, receipt, script], { cwd: dir, encoding: 'utf8', timeout: 8000 });
  assert.ifError(result.error);
  assert.equal(result.status, 42, result.stderr);
  assert.equal(readFileSync(join(dir, 'tail-observed'), 'utf8'), '');
});

test('a scoped manifest with no checks yields UNKNOWN without a run_checks hook', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ham-mirror-empty-manifest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'mirror.py');
  const receipt = join(dir, 'receipt.json');
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, '{"manifests":{},"reason":"fixture"}');
  writeFileSync(script, fixture.replace(/def load_manifest.*?(?=def run_shell_command)/s,
    'def load_manifest(path):\n    return []\n\n\n'));
  const result = spawnSync('python3', [wrapper, plan, receipt, script], { cwd: dir, encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 75, result.stderr);
  const evidence = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(evidence.selectionSizeReason, 'selection-empty-after-scoping');
  assert.deepEqual(evidence.checks, []);
});
