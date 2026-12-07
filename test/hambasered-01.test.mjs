import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync,
  writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { baseResultsPath, classifyPreexistingFailures } from '../src/ama/hammer-preexisting-failures.mjs';

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;
const PASSING = "import test from 'node:test';\ntest('behaves', () => {});\n";
const failing = name => `import test from 'node:test';\ntest(${JSON.stringify(name)}, () => { throw new Error('red'); });\n`;
// The real runner reports each failing file on stderr as `Failed test file: <file>`.
const RUNNER = `import { spawnSync } from 'node:child_process';
let status = 0;
for (const file of process.argv.slice(2)) {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8' });
  process.stdout.write(result.stdout);
  if (result.status !== 0) { console.error('Failed test file: ' + file); status = 1; }
}
process.exitCode = status;
`;

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(root, files, message) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

// A synthetic repository: `base` is the target tip, `head` the PR commit on top.
function fixture(t, { base, head }) {
  const root = mkdtempSync('/tmp/ar-pre-test-');
  const state = mkdtempSync('/tmp/ar-pre-state-');
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(state, { recursive: true, force: true }); });
  git(root, 'init', '-q', '-b', 'main');
  const baseSha = commit(root, { 'package.json': '{"name":"adversarial-review","engines":{"node":">=22.10 <27"}}\n',
    'test/run-tests.mjs': RUNNER, ...base }, 'base');
  const headSha = commit(root, head, 'head');
  return { root, state, baseSha, headSha };
}

function validate({ root, state, baseSha, headSha }, files, { standalone = false } = {}) {
  const receipt = join(state, 'validation.json');
  const result = spawnSync(process.execPath, [validator, '--canonical', '--', ...files], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: state, TMPDIR: state, NETGUARD_LOG: process.env.NETGUARD_LOG || '',
      ...(standalone ? {} : { HAM_RUN_DIR: state }),
      HAM_CLOSE_VALIDATION_RECEIPT: receipt, HAM_CLOSE_VALIDATION_HEAD: headSha,
      HAM_VALIDATION_TARGET_BASE: baseSha },
  });
  assert.ifError(result.error);
  return { result, receipt: JSON.parse(readFileSync(receipt, 'utf8')) };
}

test('a file already red on the base does not fail validation and is reported', t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') },
    head: { 'README.md': 'head change\n' } });
  const { result, receipt } = validate(f, ['test/known-red.test.mjs']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /test\/known-red\.test\.mjs already failed on target base/);
  assert.deepEqual(receipt.preexistingFailures, ['test/known-red.test.mjs']);
  assert.equal(receipt.baseSha, f.baseSha);
  assert.equal(receipt.status, 0);
  assert.ok(existsSync(baseResultsPath(f.state, f.baseSha)));
});

test('a file that passes on the base and fails on the head blocks', t => {
  const f = fixture(t, { base: { 'test/regress.test.mjs': PASSING },
    head: { 'test/regress.test.mjs': failing('regressed') } });
  const { result, receipt } = validate(f, ['test/regress.test.mjs']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(receipt.preexistingFailures, undefined);
});

test('a new test file that fails on the head blocks because the base lacks it', t => {
  const f = fixture(t, { base: {}, head: { 'test/fresh.test.mjs': failing('fresh') } });
  const { result, receipt } = validate(f, ['test/fresh.test.mjs']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(receipt.preexistingFailures, undefined);
});

test('one new failure blocks even when another selected file is already red on the base', t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red'), 'test/regress.test.mjs': PASSING },
    head: { 'test/regress.test.mjs': failing('regressed') } });
  const { result, receipt } = validate(f, ['test/known-red.test.mjs', 'test/regress.test.mjs']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(receipt.preexistingFailures, undefined);
});

test('a head failure the red base file does not have blocks', t => {
  const twice = `import test from 'node:test';
test('known red', () => { throw new Error('red'); });
test('new regression', () => { throw new Error('red'); });
`;
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') },
    head: { 'test/known-red.test.mjs': twice } });
  const { result, receipt } = validate(f, ['test/known-red.test.mjs']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /target-base comparison declined \(failure-absent-on-base\)/);
  assert.equal(receipt.preexistingFailures, undefined);
});

test('a passing selection never replays the base', t => {
  const f = fixture(t, { base: {}, head: { 'test/ok.test.mjs': PASSING } });
  const { result, receipt } = validate(f, ['test/ok.test.mjs']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(receipt.preexistingFailures, undefined);
  assert.deepEqual(readdirSync(f.state).filter(name => name.startsWith('validation-base-results-')), []);
});

for (const [label, lines] of [
  ['unnamed TAP', ['not ok 1']],
  ['more than 20 names', Array.from({ length: 21 }, (_, i) => `not ok ${i + 1} - failure ${i}`)],
  ['more than 50 files', ['not ok 1 - known red', ...Array.from({ length: 51 }, (_, i) =>
    `Failed test file: test/file-${i}.test.mjs`)]],
]) {
  test(`incomplete head attribution (${label}) prevents replay`, t => {
    const file = 'test/known-red.test.mjs';
    const headRunner = `console.error('Failed test file: ${file}');\n${lines.map(line =>
      `console.${line.startsWith('Failed test file:') ? 'error' : 'log'}(${JSON.stringify(line)});`).join('\n')}
process.exitCode = 1;`;
    const f = fixture(t, { base: { [file]: failing('known red') }, head: { 'test/run-tests.mjs': headRunner } });
    const { result, receipt } = validate(f, [file]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /target-base comparison declined \(unattributed-failure\)/);
    assert.equal(receipt.preexistingFailures, undefined);
    assert.equal(existsSync(baseResultsPath(f.state, f.baseSha)), false);
  });
}

function replayHarness(f, outcomes) {
  const calls = [];
  const runBounded = async (_node, args, options) => {
    calls.push(args[1]);
    assert.notEqual(options.cwd, f.root, 'the PR checkout is never the replay directory');
    options.observeOutput('not ok 1 - known red\n');
    const status = outcomes[args[1]] ?? 1;
    options.observeCleanup({ cleanup: 'finished', reason: status === 124 ? 'no-progress-timeout' : 'exited' });
    return status;
  };
  const classify = (overrides = {}) => classifyPreexistingFailures({
    failedFiles: ['test/known-red.test.mjs'], failedTests: ['known red'], checkout: f.root, cacheRoot: f.state,
    env: { PATH: process.env.PATH }, node: process.execPath, nodeVersion: 'v-fixture',
    deadline: Date.now() + 900_000, runBounded, ...overrides });
  return { calls, classify };
}

test('base results are cached per base SHA', async t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') }, head: { 'README.md': 'one\n' } });
  const { calls, classify } = replayHarness(f, {});
  const first = await classify({ targetBase: f.baseSha });
  assert.deepEqual(first.preexistingFailures, ['test/known-red.test.mjs']);
  assert.equal(first.baseSha, f.baseSha);
  assert.deepEqual(calls, ['test/known-red.test.mjs']);
  // The same base answers from its cache without another replay.
  const again = await classify({ targetBase: f.baseSha });
  assert.deepEqual(again.preexistingFailures, ['test/known-red.test.mjs']);
  assert.equal(calls.length, 1);
  // A different base SHA has its own result file and replays again.
  const otherBase = commit(f.root, { 'README.md': 'two\n' }, 'base two');
  commit(f.root, { 'README.md': 'three\n' }, 'head two');
  const other = await classify({ targetBase: otherBase });
  assert.equal(other.baseSha, otherBase);
  assert.equal(calls.length, 2);
  assert.deepEqual(readdirSync(f.state).filter(name => name.startsWith('validation-base-results-')).sort(),
    [f.baseSha, otherBase].map(sha => `validation-base-results-${sha}.json`).sort());
  // A cached pass keeps blocking without replaying.
  const otherPath = baseResultsPath(f.state, otherBase);
  const cached = JSON.parse(readFileSync(otherPath, 'utf8'));
  cached.files['test/known-red.test.mjs'] = { outcome: 'pass' };
  writeFileSync(otherPath, JSON.stringify(cached));
  const passed = await classify({ targetBase: otherBase });
  assert.deepEqual(passed.blockingFailures, ['test/known-red.test.mjs']);
  assert.equal(calls.length, 2);
});

test('a cached result recorded under another Node version is recomputed', async t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') }, head: { 'README.md': 'one\n' } });
  const { calls, classify } = replayHarness(f, {});
  await classify({ targetBase: f.baseSha });
  await classify({ targetBase: f.baseSha, nodeVersion: 'v-other' });
  assert.equal(calls.length, 2);
});

test('a full no-progress timeout is reported and reused only with a sufficient budget', async t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') }, head: { 'README.md': 'one\n' } });
  const { calls, classify } = replayHarness(f, { 'test/known-red.test.mjs': 124 });
  const hung = await classify({ targetBase: f.baseSha, failedTests: ['head-only name'] });
  assert.deepEqual(hung.preexistingFailures, ['test/known-red.test.mjs']);
  const cached = await classify({ targetBase: f.baseSha });
  assert.deepEqual(cached.preexistingFailures, hung.preexistingFailures);
  assert.equal(calls.length, 1);
  const shorter = await classify({ targetBase: f.baseSha, deadline: Date.now() + 10_000 });
  assert.equal(calls.length, 2, 'the cached hang cannot answer a clipped replay');
  assert.equal(shorter.declined, 'validation-budget-exhausted');
});

test('a timeout leaves unreplayed files with rejected cache entries blocking', async t => {
  const hungFile = 'test/a.test.mjs';
  const regressedFile = 'test/b.test.mjs';
  const f = fixture(t, { base: { [hungFile]: PASSING, [regressedFile]: PASSING },
    head: { [hungFile]: failing('hung on base'), [regressedFile]: failing('regressed') } });
  writeFileSync(baseResultsPath(f.state, f.baseSha), JSON.stringify({
    schemaVersion: 2, base: f.baseSha, node: 'v-fixture',
    files: { [regressedFile]: { outcome: 'timeout', idleMs: 1 } },
  }));
  const { calls, classify } = replayHarness(f, { [hungFile]: 124 });
  const result = await classify({ targetBase: f.baseSha, failedFiles: [hungFile, regressedFile],
    failedTests: ['hung on base', 'regressed'] });
  assert.deepEqual(calls, [hungFile]);
  assert.deepEqual(result.preexistingFailures, [hungFile]);
  assert.deepEqual(result.blockingFailures, [regressedFile]);
});

test('shared-deadline timeouts keep a passing base file blocking and are never cached', async t => {
  const file = 'test/known-red.test.mjs';
  const f = fixture(t, { base: { [file]: PASSING }, head: { [file]: failing('known red') } });
  const { classify } = replayHarness(f, {});
  for (const [budget, reason] of [[10_000, 'no-progress-timeout'], [900_000, 'absolute-timeout']]) {
    const result = await classify({ targetBase: f.baseSha, deadline: Date.now() + budget,
      runBounded: async (_node, _args, { observeCleanup }) => {
        observeCleanup({ cleanup: 'finished', reason });
        return 124;
      } });
    assert.equal(result.declined, 'validation-budget-exhausted');
    assert.deepEqual(result.blockingFailures, [file]);
    assert.equal(existsSync(baseResultsPath(f.state, f.baseSha)), false);
  }
});

test('standalone validation ignores the shared temp cache', async t => {
  const file = 'test/known-red.test.mjs';
  const f = fixture(t, { base: { [file]: PASSING }, head: { [file]: failing('known red') } });
  const { classify } = replayHarness(f, {});
  await classify({ targetBase: f.baseSha, nodeVersion: process.version.slice(1) });
  const path = baseResultsPath(f.state, f.baseSha);
  const cached = readFileSync(path, 'utf8');
  const { result, receipt } = validate(f, [file], { standalone: true });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(receipt.preexistingFailures, undefined);
  assert.equal(readFileSync(path, 'utf8'), cached);
});

for (const unsafe of ['symlink', 'writable file', 'writable directory']) {
  test(`base replay ignores a cache in a ${unsafe}`, async t => {
    const file = 'test/known-red.test.mjs';
    const f = fixture(t, { base: { [file]: PASSING }, head: { [file]: failing('known red') } });
    const { classify, calls } = replayHarness(f, { [file]: 0 });
    await classify({ targetBase: f.baseSha });
    const path = baseResultsPath(f.state, f.baseSha);
    const cached = JSON.parse(readFileSync(path, 'utf8'));
    cached.files[file] = { outcome: 'fail', failedTests: ['known red'] };
    writeFileSync(path, JSON.stringify(cached));
    if (unsafe === 'symlink') {
      const target = join(f.state, 'untrusted.json');
      writeFileSync(target, JSON.stringify(cached), { mode: 0o600 });
      rmSync(path);
      symlinkSync(target, path);
    } else chmodSync(unsafe === 'writable file' ? path : f.state, 0o777);
    const result = await classify({ targetBase: f.baseSha });
    assert.deepEqual(result.blockingFailures, [file]);
    assert.equal(calls.length, 2);
  });
}

test('base replay checks dependency inputs before cache reuse and rejects an invalid target', async t => {
  const file = 'test/known-red.test.mjs';
  const f = fixture(t, { base: { [file]: failing('known red') }, head: { 'README.md': 'one\n' } });
  const { classify, calls } = replayHarness(f, {});
  await classify({ targetBase: f.baseSha });
  commit(f.root, { 'packages/app/package-lock.json': '{}\n' }, 'change dependency inputs');
  assert.equal((await classify({ targetBase: f.baseSha })).declined, 'dependency-inputs-changed');
  assert.equal((await classify({ targetBase: 'release' })).declined, 'target-base-unavailable');
  assert.equal(calls.length, 1);
});

test('base replay parses stdout across chunks and retains early setup faults from stderr', async t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') }, head: { 'README.md': 'one\n' } });
  const { classify } = replayHarness(f, {});
  const replay = (failedTests, stderr) => classify({ targetBase: f.baseSha, cacheRoot: undefined, failedTests,
    runBounded: async (_node, _args, { observeOutput, observeCleanup }) => {
      observeOutput('not ok 1 - known ', 'stdout');
      observeOutput(stderr, 'stderr');
      observeOutput('red', 'stdout');
      observeCleanup({ cleanup: 'finished' });
      return 1;
    } });
  assert.equal((await replay(['known red'], 'not ok 1 - forged\n')).preexistingFailures.length, 1);
  assert.equal((await replay(['forged'], 'not ok 1 - forged\n')).declined, 'failure-absent-on-base');
  assert.equal((await replay(['known red'], `ERR_MODULE_NOT_FOUND\n${'x'.repeat(9000)}`)).declined, 'replay-setup-fault');
});

test('an unattributed failure, an exhausted budget or an unconfirmed drain stays blocking', async t => {
  const f = fixture(t, { base: { 'test/known-red.test.mjs': failing('known red') }, head: { 'README.md': 'one\n' } });
  const { classify } = replayHarness(f, {});
  assert.equal((await classify({ failedFiles: [] })).preexistingFailures.length, 0);
  assert.equal((await classify({ failedFiles: ['../escape.test.mjs'] })).declined, 'unattributed-failure');
  assert.equal((await classify({ targetBase: f.baseSha, deadline: Date.now() - 1 })).declined, 'validation-budget-exhausted');
  const undrained = await classify({ targetBase: f.baseSha, runBounded: async (_n, _a, options) => {
    options.observeCleanup({ cleanup: 'unconfirmed' });
    return 1;
  } });
  assert.deepEqual(undrained.blockingFailures, ['test/known-red.test.mjs']);
  assert.equal(undrained.declined, 'replay-cleanup-unconfirmed');
});
