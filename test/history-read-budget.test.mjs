import './helpers/load-aware-timeout-fixture.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { getEventListeners } from 'node:events';
import { createHistoryReader } from '../src/ama/history-reader.mjs';
import { execHistoryFile, historyChildExecutor } from '../src/ama/history-child.mjs';
import { withHistoryReadBudget } from '../src/ama/history-read-policy.mjs';
import { currentGitHubBudgetScope } from '../src/rate-limit-throttle.mjs';

const base = 'a'.repeat(40), head = 'c'.repeat(40);
const prPath = 'repos/fixture/repo/pulls/42';
const rootDir = mkdtempSync(join(tmpdir(), 'history-budget-suite-'));
after(() => rmSync(rootDir, { recursive: true, force: true }));
const never = () => new Promise(() => {});
const compare = { status: 'ahead', total_commits: 0, commits: [], merge_base_commit: { sha: base } };

function value(path) {
  if (path.includes('/reviews?')) return [];
  if (path === prPath) return { head: { sha: head }, base: { sha: base } };
  if (path.includes('/compare/')) return compare;
  if (path.includes('/git/trees/')) return { tree: path.endsWith(base) ? [] : [
    { path: 'source.mjs', type: 'blob', mode: '100644', sha: head },
  ], truncated: false };
  if (path.includes('/git/blobs/')) return { encoding: 'base64', content: 'eAo=', size: 2 };
  assert.fail(`unexpected read ${path}`);
}

for (const includePatch of [false, null]) {
  test(`both compare entry points return metadata without blob reads when includePatch is ${includePatch}`, async () => {
    const get = createHistoryReader({ execGhWithRetryImpl: async ({ args }) => {
      const path = args[1];
      assert.ok(!path.includes('/git/blobs/'), `unexpected blob read: ${path}`);
      return { stdout: JSON.stringify(value(path)) };
    } });
    const path = `repos/fixture/repo/compare/${base}...${head}`;
    const expected = [{ filename: 'source.mjs', status: 'added', sha: head }];
    const result = await get(path, { includePatch });
    assert.equal(result.filesComplete, true);
    assert.deepEqual(result.files, expected);
    assert.deepEqual((await get.compareFiles(path, includePatch)).files, expected);
  });
}

for (const [usage, read] of [
  ['compare with includePatch enabled', (get, path) => get(path, { includePatch: true })],
  ['compare with includePatch omitted', (get, path) => get(path)],
  ['compareFiles with includePatch enabled', (get, path) => get.compareFiles(path, true)],
  ['compareFiles with includePatch omitted', (get, path) => get.compareFiles(path)],
]) {
  test(`${usage} reads the blob and reconstructs the patch on a fresh reader`, async () => {
    const blobReads = [];
    const get = createHistoryReader({ execGhWithRetryImpl: async ({ args }) => {
      const path = args[1];
      if (path.includes('/git/blobs/')) blobReads.push(path);
      return { stdout: JSON.stringify(value(path)) };
    } });
    const result = await read(get, `repos/fixture/repo/compare/${base}...${head}`);
    assert.equal(result.filesComplete, true);
    assert.deepEqual(result.files, [{
      filename: 'source.mjs', status: 'added', sha: head,
      patch: '@@ -0,0 +1 @@\n+x\n', additions: 1, deletions: 0,
    }]);
    assert.deepEqual(blobReads, [`repos/fixture/repo/git/blobs/${head}`]);
  });
}

test('synchronous deadline exhaustion retains its code through the history error wrapper', async () => {
  let samples = 0, reads = 0;
  const get = createHistoryReader({ contextTimeoutMs: 25,
    nowMs: () => ++samples <= 2 ? 0 : 50,
    execGhWithRetryImpl: async () => { reads++; return { stdout: '{}' }; } });
  await assert.rejects(get(prPath), error => {
    assert.match(error.message, /history read failed: history-read-failed:transient:transport attempts=0 repos\/fixture\/repo\/pulls\/42/);
    assert.equal(error.code, 'HISTORY_READ_TIMEOUT');
    assert.equal(error.cause.code, 'HISTORY_READ_TIMEOUT');
    return true;
  });
  assert.equal(reads, 0, 'an expired budget must not start a transport');
});




for (const stage of ['metadata', 'tree', 'blob']) {
  test(`standalone rescue-shaped reader bounds a stalled ${stage} transport`, { timeout: 2000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let transportSignal, markTransportStarted;
    const transportStarted = new Promise(resolve => { markTransportStarted = resolve; });
    const get = createHistoryReader({ contextTimeoutMs: 25, nowMs: () => 0,
      execGhWithRetryImpl: async ({ args, signal }) => {
        assert.ok(currentGitHubBudgetScope(), 'standalone CLI must defer exhausted quota');
        const path = args[1];
        if (stage === 'metadata' || path.includes(`/git/${stage === 'tree' ? 'trees' : 'blobs'}/`)) {
          transportSignal = signal;
          markTransportStarted();
          return never();
        }
        return { stdout: JSON.stringify(value(path)) };
      } });
    const expired = assert.rejects(get(`repos/fixture/repo/compare/${base}...${head}`),
      { code: 'HISTORY_READ_TIMEOUT' });
    await transportStarted;
    t.mock.timers.tick(25);
    await expired;
    assert.equal(transportSignal.aborted, true);
  });
}



test('native budget composites do not accumulate parent listeners across repeated reads', async () => {
  const controller = new AbortController();
  const failure = new Error('read failed');
  for (let i = 0; i < 25; i++) {
    assert.equal(await withHistoryReadBudget(signal => {
      assert.equal(signal.aborted, false);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
      return 'ok';
    }, { signal: controller.signal }), 'ok');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    await assert.rejects(withHistoryReadBudget(() => { throw failure; },
      { signal: controller.signal }), error => error === failure);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
});

test('budget composites clean up after timeout and propagate parent cancellation', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const rejected = assert.rejects(withHistoryReadBudget(never, { signal: controller.signal, timeoutMs: 10 }),
    { code: 'HISTORY_READ_TIMEOUT' });
  t.mock.timers.tick(10);
  await rejected;
  assert.equal(controller.signal.aborted, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const reason = new Error('caller cancelled');
  await assert.rejects(withHistoryReadBudget(signal => {
    controller.abort(reason);
    assert.equal(signal.reason, reason);
    return never();
  }, { signal: controller.signal }), error => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  let calls = 0;
  await assert.rejects(withHistoryReadBudget(() => { calls++; },
    { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('concurrent budget composites avoid parent listener warnings and clean up local listeners', async () => {
  const controller = new AbortController();
  const signals = [];
  const pending = Array.from({ length: 25 }, () => withHistoryReadBudget(signal => {
    signals.push(signal);
    return never();
  }, { signal: controller.signal }));
  await Promise.resolve();
  assert.equal(signals.length, 25);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const reason = new Error('cancel concurrent reads');
  controller.abort(reason);
  for (const result of await Promise.allSettled(pending)) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, reason);
  }
  for (const signal of signals) assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('production child executor accepts omitted args and honors the options overload', async () => {
  assert.deepEqual(await execHistoryFile(process.execPath), { stdout: '', stderr: '' });
  const output = await execHistoryFile(process.execPath, { encoding: 'buffer' });
  assert.ok(Buffer.isBuffer(output.stdout));
  assert.ok(Buffer.isBuffer(output.stderr));
  assert.equal(output.stdout.length, 0);
  assert.equal(output.stderr.length, 0);
});

test('cancelling a failed spawn never signals a missing PID', async t => {
  const kill = t.mock.method(process, 'kill', () => {});
  const controller = new AbortController();
  const pending = execHistoryFile(join(rootDir, 'missing-command'), [], { signal: controller.signal });
  assert.equal(pending.child.pid, undefined);
  const reason = new Error('caller cancelled');
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(kill.mock.callCount(), 0);
});

test('production child executor preserves stdout, diff exit 1 and bounded output failures', async () => {
  assert.equal(historyChildExecutor(promisify(execFile)), execHistoryFile);
  assert.deepEqual(await execHistoryFile(process.execPath, ['-e', "process.stdout.write('ok')"]), { stdout: 'ok', stderr: '' });
  await assert.rejects(execHistoryFile(process.execPath, ['-e',
    "process.stdout.write('patch'); process.exitCode = 1"]), error => error.code === 1 && error.stdout === 'patch');
  await assert.rejects(execHistoryFile(process.execPath, ['-e',
    "process.stdout.write('x'.repeat(1024))"], { maxBuffer: 10 }),
  { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  await assert.rejects(execHistoryFile(process.execPath, ['-e',
    'setInterval(() => {}, 1000)'], { timeout: 50 }), error => error.killed && error.signal === 'SIGKILL');
});

// Run a compare read whose deadline can expire only once the fixture reached
// the local diff. The reader's clock and its deadline timers are virtual, so a
// slow host cannot spend the budget on the GitHub reads, blob writes or child
// spawn first. Expiry is then a real timer callback, advanced explicitly.
async function compareTimesOutAtDiff(t, { contextTimeoutMs, diffImpl }) {
  let clock = 0, reached;
  const atDiff = new Promise(resolve => { reached = resolve; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  const get = createHistoryReader({ contextTimeoutMs, nowMs: () => clock,
    execGhWithRetryImpl: async ({ args }) => ({ stdout: JSON.stringify(value(args[1])) }),
    diffImpl: (...call) => { const pending = diffImpl(...call); reached(); return pending; } });
  const read = get(`repos/fixture/repo/compare/${base}...${head}`);
  // A read that fails before the diff fails the test here, not by timeout.
  await Promise.race([atDiff, read]);
  clock += contextTimeoutMs;
  t.mock.timers.tick(contextTimeoutMs);
  await assert.rejects(read, { code: 'HISTORY_READ_TIMEOUT' });
  t.mock.timers.reset();
}

// Scratch cleanup settles after the read rejects. Wait for that condition;
// the test timeout is the hang guard.
async function removed(directory) {
  while (existsSync(directory)) await delay(5);
  return true;
}

test('an injected diff ignoring abort cannot strand scratch cleanup', { timeout: 2000 }, async t => {
  let directory;
  await compareTimesOutAtDiff(t, { contextTimeoutMs: 100,
    diffImpl: (_command, _args, options) => { directory = options.cwd; return never(); } });
  assert.ok(directory);
  assert.equal(await removed(directory), true);
  assert.equal(existsSync(directory), false);
});

test('deadline kills a real stalled diff child and removes its scratch directory', { timeout: 3000 }, async t => {
  let child, directory, closed;
  t.after(() => { if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  await compareTimesOutAtDiff(t, { contextTimeoutMs: 250,
    diffImpl: (_command, _argv, options) => {
      assert.equal(options.killSignal, 'SIGKILL');
      directory = options.cwd;
      const pending = execHistoryFile(process.execPath, ['-e',
        "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'inherit'}); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], options);
      child = pending.child;
      closed = new Promise(resolve => child.once('close', (_code, signal) => resolve(signal)));
      return pending;
    } });
  assert.ok(child, 'fixture reached local diff');
  assert.equal(await closed, 'SIGKILL');
  assert.equal(await removed(directory), true);
  assert.equal(existsSync(directory), false);
});
