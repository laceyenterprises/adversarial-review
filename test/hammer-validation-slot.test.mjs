import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const shim = new URL('../bin/hammer-validation-slot.py', import.meta.url).pathname;
const bounded = new URL('../src/ama/bounded-command.mjs', import.meta.url).href;
const mirror = new URL('../bin/hammer-ci-mirror-validation.py', import.meta.url).pathname;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'closer-slot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const pkg of ['agent_os_config', 'cwp_dispatch']) mkdirSync(join(root, pkg));
  writeFileSync(join(root, 'agent_os_config/__init__.py'), 'class AgentOSConfigError(Exception): pass\n');
  writeFileSync(join(root, 'agent_os_config/roots.py'), 'import os\ndef legacy_hq_root(): return os.environ["HQ_ROOT"]\n');
  writeFileSync(join(root, 'cwp_dispatch/dispatch_core_import.py'), `
def worker_pool_value_runtime(key, *, default):
    assert key == 'validation.max_concurrent_runs'
    assert default >= 2
    return 1
`);
  // An offline stand-in for the Agent OS admission context manager. Use a
  // real flock to test descriptor inheritance and kernel release on kill.
  writeFileSync(join(root, 'cwp_dispatch/worker_validation.py'), `
from contextlib import contextmanager
import fcntl, os

@contextmanager
def _validation_slot(state, count):
    assert count == 1
    if os.environ.get('FIXTURE_ADMISSION_ERROR'):
        raise PermissionError('fixture slot unavailable')
    state.mkdir(exist_ok=True)
    with (state / 'fixture.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('waiting', flush=True)
            if os.environ.get('FIXTURE_WAIT_CEILING'):
                yield None, 'wait_ceiling', 300
                return
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield lock.fileno(), 'acquired', 10
        else:
            yield lock.fileno(), 'acquired', 0
`);
  const env = { ...process.env, HQ_ROOT: root, TMPDIR: root, HAM_CONTROLLER_RECORD: '' };
  const args = (code, runtime = root) => ['-I', shim, runtime, process.execPath, '--input-type=module', '-e', code];
  const start = code => {
    const child = spawn('python3', args(code), { env, stdio: ['pipe', 'pipe', 'inherit'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    return child;
  };
  const run = (code, options = {}) => spawnSync('python3', args(code, options.runtime), {
    env: { ...env, ...options.env }, encoding: 'utf8', timeout: 5000,
  });
  return { root, start, run };
}

const printSlot = 'console.log(process.env.HAM_VALIDATION_SLOT)';
const checkLock = `
import os
lock = os.stat(os.path.join(os.environ['HQ_ROOT'], 'state', 'fixture.lock'))
fd = os.fstat(int(os.environ['HAM_VALIDATION_SLOT_FD']))
assert (fd.st_dev, fd.st_ino) == (lock.st_dev, lock.st_ino)
`;

test('second closer waits for the slot and then gets its full deadline for serial head and base runs', { timeout: 8000 }, async t => {
  const f = fixture(t);
  const first = f.start(`
    import { runBounded } from ${JSON.stringify(bounded)};
    await runBounded(process.execPath, ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'],
      { timeoutMs: 8000, idleMs: 8000, validationSlotFd: 9,
        observeOutput: chunk => process.stdout.write(chunk) });
  `);
  const suitePid = Number(String((await once(first.stdout, 'data'))[0]).trim());
  assert.ok(suitePid > 1);
  const killSuite = () => {
    try { process.kill(-suitePid, 'SIGKILL'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  t.after(killSuite);
  const second = f.start(`
    import { runBounded } from ${JSON.stringify(bounded)};
    ${printSlot};
    for (const suite of ['head', 'base']) {
      const status = await runBounded('python3', ['-c', ${JSON.stringify(checkLock)} + '\\nprint(' + JSON.stringify(suite) + ')'],
        { timeoutMs: 2000, idleMs: 2000, validationSlotFd: 9 });
      if (status !== 0) process.exit(status);
    }
  `);
  const output = [];
  second.stdout.on('data', chunk => output.push(String(chunk)));
  assert.equal(String((await once(second.stdout, 'data'))[0]).trim(), 'waiting');
  const firstClosed = once(first, 'close');
  first.kill('SIGKILL');
  assert.deepEqual(await firstClosed, [null, 'SIGKILL']);
  const fallback = f.run(printSlot, { env: { FIXTURE_WAIT_CEILING: '1' } });
  assert.deepEqual(JSON.parse(fallback.stdout.split('\n')[1]),
    { admission: 'wait_ceiling', waitSeconds: 300, slotCount: 1 });
  const secondClosed = once(second, 'close');
  killSuite();
  assert.deepEqual(await secondClosed, [0, null]);
  assert.match(output.join(''), /"waitSeconds": 10.*\nhead\s+base/s);
});

test('success, failure and a drained timeout release the slot', t => {
  const f = fixture(t);
  for (const [code, status] of [['', 0], ['process.exit(2)', 2], ['setInterval(() => {}, 1000)', 124]]) {
    const result = f.run(`
      import { runBounded } from ${JSON.stringify(bounded)};
      process.exitCode = await runBounded(process.execPath, ['-e', ${JSON.stringify(code)}],
        { timeoutMs: ${status === 124 ? 100 : 2000}, idleMs: 2000, graceMs: 50, validationSlotFd: 9 });
    `);
    assert.equal(result.status, status, result.stderr);
    const next = f.run(printSlot);
    assert.deepEqual(JSON.parse(next.stdout), { admission: 'acquired', waitSeconds: 0, slotCount: 1 });
  }
});

test('missing Agent OS imports preserve the command and record the fallback', t => {
  const f = fixture(t);
  const result = f.run(printSlot, { runtime: join(f.root, 'absent') });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { admission: 'runtime-unavailable', waitSeconds: 0 });
});

test('admission errors fall back while preserving the validator exit status', t => {
  const f = fixture(t);
  const result = f.run(`${printSlot}; console.log(process.env.HAM_VALIDATION_SLOT_FD); process.exit(7)`,
    { env: { FIXTURE_ADMISSION_ERROR: '1', HAM_VALIDATION_SLOT_FD: '9' } });
  assert.equal(result.status, 7, result.stderr);
  const [slot, fd] = result.stdout.trim().split('\n');
  assert.deepEqual(JSON.parse(slot), { admission: 'runtime-unavailable', waitSeconds: 0 });
  assert.equal(fd, 'undefined');
  assert.match(result.stderr, /fixture slot unavailable/);
});

const mirrorCheck = `
import os, runpy, shlex, sys
run_attached = runpy.run_path(sys.argv[1])['run_attached']
command = shlex.join([sys.executable, '-c', sys.argv[2]])
mode = sys.argv[3] if len(sys.argv) > 3 else 'inherit'
env = None if mode == 'inherit' else dict(os.environ)
if mode == 'env-only':
    os.environ.pop('HAM_VALIDATION_SLOT_FD')
    os.environ.pop('HAM_VALIDATION_SLOT_ID')
elif mode == 'omitted':
    env.pop('HAM_VALIDATION_SLOT_FD')
    env.pop('HAM_VALIDATION_SLOT_ID')
sys.exit(run_attached(command, cwd=os.getcwd(), env=env, timeout=2,
                      capture=lambda chunk: None).returncode)
`;

test('CI mirror check receives the admitted lock through the wrapper', t => {
  const f = fixture(t);
  const noSlot = `
import os
assert 'HAM_VALIDATION_SLOT_FD' not in os.environ
try:
    os.fstat(9)
except OSError:
    pass
else:
    raise AssertionError('fd 9 was forwarded despite the explicit environment')
`;
  for (const [mode, check] of [['inherit', checkLock], ['env-only', checkLock], ['omitted', noSlot]]) {
    const result = f.run(`
      import { runBounded } from ${JSON.stringify(bounded)};
      process.exitCode = await runBounded('python3', ${JSON.stringify(['-c', mirrorCheck, mirror, check, mode])},
        { timeoutMs: 3000, idleMs: 3000, validationSlotFd: 9 });
    `);
    assert.equal(result.status, 0, `${mode}: ${result.stderr}`);
  }
});

test('CI mirror ignores a closed advertised slot descriptor', () => {
  const result = spawnSync('python3', ['-c', mirrorCheck, mirror,
    "import os; assert 'HAM_VALIDATION_SLOT_FD' not in os.environ"], {
    env: { ...process.env, HAM_VALIDATION_SLOT_FD: '9' }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /descriptor 9 unavailable/);
});

test('both shipped controllers wait outside the merge lease', () => {
  const legacy = readFileSync(new URL('../bin/merge-agent-close-controller.sh', import.meta.url), 'utf8');
  assert.match(legacy, /ham_exec_with_validation_slot[\s\S]*MERGE_LEASE_HELPER" acquire/);
  const hammer = readFileSync(new URL('../bin/hammer-close-controller.sh', import.meta.url), 'utf8');
  assert.match(hammer, /ham_release_merge_lease --yield local-validation[\s\S]*ham_close_validate "\$ham_close_saved_head"/);
});

test('shell fallback clears both inherited validation slot markers', () => {
  const script = new URL('../bin/hammer-node-runtime.sh', import.meta.url).pathname;
  const result = spawnSync('/bin/bash', ['-c', 'source "$1" && ham_exec_with_validation_slot "$2" "$3" -e "$4"',
    'fixture', script, '/nonexistent/fixture/runtime', process.execPath,
    'console.log([process.env.HAM_VALIDATION_SLOT_FD, process.env.HAM_VALIDATION_SLOT_ID].join(","))'], {
    env: { ...process.env, HAM_NODE_BIN: process.execPath, HAM_VALIDATION_SLOT_FD: '9', HAM_VALIDATION_SLOT_ID: 'stale' },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), ',');
});

test('the isolated validation shim drops empty import roots', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'agent_os_config/__init__.py'),
    'import sys\nassert all(sys.path)\nclass AgentOSConfigError(Exception): pass\n');
  const result = f.run(printSlot, { runtime: `:${f.root}:` });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).admission, 'acquired');
});
