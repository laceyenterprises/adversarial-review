// A real test-file process, also selected by the runner integration test.
import './helpers/rate-limit-state-isolation.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import test from 'node:test';
import { resolveHqRoot } from '../src/hq-root.mjs';
import { spawnReviewer } from '../src/reviewer-spawn-settle.mjs';

test('runner gives the shared HQ resolver canonical roots inside its sandbox', () => {
  const root = resolveHqRoot();
  for (const prefix of ['hq-', 'home-']) {
    assert.equal(readdirSync(process.env.ADVERSARIAL_REVIEW_TEST_CWD, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix)).length, 1,
      'preload and test imports must initialize the isolation guard once');
  }
  assert.equal(process.env.HQ_ROOT, process.env.AGENT_OS_HQ_ROOT);
  assert.equal(process.env.AGENT_OS_WORKER_RUN_AS_USER, undefined);
  assert.equal(process.env.HQ_WORKER_RUN_AS_USER, undefined);
  for (const key of ['HAM_PRODUCED_HEAD', 'HAM_MERGE_LEASE_ID', 'HAM_AUDIT_PATH',
    'HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND', 'MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND',
    'HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND', 'GH_TOKEN_REFRESH_COMMAND', 'GITHUB_TOKEN_REFRESH_COMMAND',
    'HCP_TOKEN', 'HCP_BEARER_TOKEN', 'HCP_TOKEN_PATH', 'HCP_BASE_URL',
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    assert.equal(process.env[key], undefined, `runner must remove inherited ${key}`);
  }
  const deployCheckout = process.env.AGENT_OS_DEPLOY_CHECKOUT;
  const beneathSandbox = relative(process.env.ADVERSARIAL_REVIEW_TEST_SANDBOX_ROOT, deployCheckout);
  assert.ok(beneathSandbox && beneathSandbox !== '..' && !beneathSandbox.startsWith(`..${sep}`) && !isAbsolute(beneathSandbox),
    'the synthetic deploy checkout must be inside the runner sandbox');
  assert.equal(process.env.GIT_CEILING_DIRECTORIES, process.env.ADVERSARIAL_REVIEW_TEST_SANDBOX_ROOT);
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: homedir(), encoding: 'utf8', timeout: 5_000 });
  assert.notEqual(git.status, 0, 'an uninitialized fixture must not discover an enclosing checkout');
  for (const directory of [root, homedir()]) {
    assert.equal(directory, realpathSync(directory), 'worker roots must be canonical');
    const beneathWorker = relative(process.env.ADVERSARIAL_REVIEW_TEST_CWD, directory);
    assert.ok(beneathWorker && beneathWorker !== '..' && !beneathWorker.startsWith(`..${sep}`) && !isAbsolute(beneathWorker),
      'worker roots must be inside their worker sandbox for coordinator cleanup');
  }
  const child = spawnSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify({
    HQ_ROOT: process.env.HQ_ROOT,
    AGENT_OS_WORKER_RUN_AS_USER: process.env.AGENT_OS_WORKER_RUN_AS_USER,
    HQ_WORKER_RUN_AS_USER: process.env.HQ_WORKER_RUN_AS_USER,
  }))`], {
    encoding: 'utf8', timeout: 5_000,
  });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  assert.deepEqual(JSON.parse(child.stdout), { HQ_ROOT: root });
  // Extensionless CommonJS commands must not inherit the checkout's ESM package.
  const commonJs = join(tmpdir(), 'commonjs-probe');
  writeFileSync(commonJs, `const os = require('node:os'); process.stdout.write(os.tmpdir());`);
  const fixture = spawnSync(process.execPath, [commonJs], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(fixture.status, 0, fixture.stderr);
  assert.equal(fixture.stdout, tmpdir());
  assert.equal(process.env.NODE_COMPILE_CACHE, undefined);
  if (process.env.HQ_ROOT_FIXTURE_REPORT) {
    writeFileSync(join(process.env.HQ_ROOT_FIXTURE_REPORT, `${process.pid}.json`), JSON.stringify({ root, home: homedir(), tmp: tmpdir(), deployCheckout }));
  }
});

test('runner strips inherited 1Password settings and replaces op with an offline stub', () => {
  assert.deepEqual(Object.keys(process.env).filter(key => key.startsWith('OP_')), []);
  const stub = join(process.env.ADVERSARIAL_REVIEW_TEST_SANDBOX_ROOT, 'fixture-bin', 'op');
  const resolved = spawnSync('/bin/sh', ['-c', 'command -v op'], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(resolved.status, 0);
  assert.ok(resolved.stdout.trim() === stub, 'op must resolve to this sandbox’s fixture');

  const result = spawnSync('op', [], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(result.status, 78);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'offline fixture: inject a fake op\n');
  assert.ok(!readdirSync(tmpdir()).some(name => name.startsWith('com.agilebits.op.')),
    'the offline fixture must leave no daemon directory in TMPDIR');
});

test('runner quota probe cannot see an inherited exhausted Gemini status', async () => {
  let spawned = false;
  const result = await spawnReviewer({
    repo: 'fixture-owner/demo',
    prNumber: 1,
    builderTag: 'codex',
    reviewerModel: 'gemini',
    reviewerHeadSha: 'fixture-head',
    reviewerSessionUuid: 'fixture-session',
    reviewAttemptNumber: 1,
    reviewDbAttemptNumber: 1,
    maxRemediationRounds: 2,
    // Read the real quota decision using only the runner-provided roots.
    quotaCheckEnv: {
      HQ_ROOT: process.env.HQ_ROOT,
      AGENT_OS_HQ_ROOT: process.env.AGENT_OS_HQ_ROOT,
      AGENT_OS_REVIEWER_QUOTA_CHECK_ENABLED: 'true',
    },
    agyReviewerIdentityPool: { plan: () => ({ multi: false }) },
    reviewerRuntimeAdapterOverride: {
      async spawnReviewer() {
        spawned = true;
        return { ok: true, reviewBody: 'fixture review', reviewBodyDelivery: 'adapter' };
      },
    },
    beginReviewerPassImpl() {},
    completeReviewerPassImpl() {},
    postGitHubReviewWithCaptureImpl: async () => {},
    readBestReviewerEvidenceTokenUsageImpl: async () => null,
    ledgerLookupSleepImpl: async () => {},
  });
  assert.equal(spawned, true, 'the inherited exhausted status must not block the fixture reviewer');
  assert.equal(result.ok, true);
  // Exercise a write through the shared root as well as a quota read.
  writeFileSync(join(resolveHqRoot(), 'fixture-state.json'), '{}');
  if (process.env.HQ_ROOT_FIXTURE_FAIL === '1') assert.fail('synthetic fixture failure');
  if (process.env.HQ_ROOT_FIXTURE_FAIL === 'kill') process.kill(process.pid, 'SIGKILL');
  if (process.env.HQ_ROOT_FIXTURE_HOLD) {
    // File existence is the parent's readiness signal; publish complete JSON.
    const ready = process.env.HQ_ROOT_FIXTURE_HOLD;
    writeFileSync(`${ready}.tmp`, JSON.stringify({ pid: process.pid }));
    renameSync(`${ready}.tmp`, ready);
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
});
