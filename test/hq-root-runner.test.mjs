import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const testDir = dirname(fileURLToPath(import.meta.url));

test('runner isolates inherited roots and credentials, ignores exhausted home quota and cleans up each root', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'hq-runner-fixture-'));
  try {
    const home = join(fixture, 'home');
    const inheritedRoot = join(home, 'agent-os-hq');
    const secondaryRoot = join(fixture, 'secondary-hq');
    const status = JSON.stringify({ state: 'exhausted' });
    for (const root of [inheritedRoot, secondaryRoot]) {
      mkdirSync(join(root, 'quota'), { recursive: true });
      writeFileSync(join(root, 'quota', 'google-agy.status.json'), status);
    }
    for (const { primary, fail } of [
      { primary: inheritedRoot, fail: false },
      { primary: '', fail: false },
      { primary: inheritedRoot, fail: true },
      { primary: inheritedRoot, fail: 'kill' },
    ]) {
      const report = mkdtempSync(join(fixture, 'reports-'));
      const env = {
        ...process.env,
        HOME: home,
        HQ_ROOT: primary,
        AGENT_OS_HQ_ROOT: secondaryRoot,
        AGENT_OS_DEPLOY_CHECKOUT: fixture,
        HAM_PRODUCED_HEAD: 'a'.repeat(40),
        HAM_MERGE_LEASE_ID: 'host-lease',
        HAM_AUDIT_PATH: join(fixture, 'host-audit.json'),
        HCP_TOKEN: 'fixture-token',
        HCP_BEARER_TOKEN: 'fixture-bearer-token',
        HCP_TOKEN_PATH: join(fixture, 'host-token'),
        HCP_BASE_URL: 'https://fixture.invalid',
        NODE_COMPILE_CACHE: join(fixture, 'host-compile-cache'),
        GIT_DIR: join(fixture, 'host.git'),
        GIT_WORK_TREE: fixture,
        AGENT_OS_WORKER_RUN_AS_USER: 'fixture-primary-worker',
        HQ_WORKER_RUN_AS_USER: 'fixture-fallback-worker',
        HAMMER_LACEY_GH_TOKEN_REFRESH_COMMAND: 'exit 91',
        MERGE_AGENT_GH_TOKEN_REFRESH_COMMAND: 'exit 91',
        HQ_ENTITLEMENT_GH_TOKEN_REFRESH_COMMAND: 'exit 91',
        GH_TOKEN_REFRESH_COMMAND: 'exit 91',
        GITHUB_TOKEN_REFRESH_COMMAND: 'exit 91',
        OP_CLI: join(fixture, 'inherited-op'),
        OP_SERVICE_ACCOUNT_TOKEN: 'synthetic-service-account',
        OP_CONNECT_HOST: 'https://fixture.invalid',
        OP_CONNECT_TOKEN: 'synthetic-connect-token',
        OP_SESSION_FIXTURE: 'synthetic-session',
        OP_FIXTURE_EXTRA: 'synthetic-extra',
        HQ_ROOT_FIXTURE_REPORT: report,
        HQ_ROOT_FIXTURE_FAIL: fail === true ? '1' : fail || '0',
        ADVERSARIAL_REVIEW_TEST_TEMP_BASE: fixture,
      };
      delete env.NODE_TEST_CONTEXT;
      const child = spawnSync(process.execPath, [join(testDir, 'run-tests.mjs'), 'hq-root-runner-probe.test.mjs', 'hq-root-runner-peer.test.mjs'], {
        env, encoding: 'utf8', timeout: 30_000,
      });
      assert.equal(child.status, fail ? 1 : 0, `${child.stdout}\n${child.stderr}`);
      if (fail === true) assert.match(child.stdout + child.stderr, /synthetic fixture failure/);
      const reports = readdirSync(report).map((file) => JSON.parse(readFileSync(join(report, file), 'utf8')));
      assert.equal(reports.length, 2);
      assert.equal(new Set(reports.map(({ root }) => root)).size, 2, 'each file must get a different HQ root');
      assert.equal(new Set(reports.map(({ home }) => home)).size, 2, 'each file must get a different home');
      assert.equal(new Set(reports.map(({ tmp }) => tmp)).size, 2, 'each file must get a different temporary directory');
      for (const observed of reports) {
        assert.equal(existsSync(observed.tmp), false, 'the file temporary directory must be removed after exit');
        assert.notEqual(observed.root, inheritedRoot);
        assert.notEqual(observed.root, secondaryRoot);
        assert.notEqual(observed.home, home);
        assert.notEqual(observed.deployCheckout, fixture);
        assert.equal(existsSync(observed.root), false, 'the file HQ root must be removed after exit');
        assert.equal(existsSync(observed.home), false, 'the file home must be removed after exit');
      }
    }
    for (const root of [inheritedRoot, secondaryRoot]) {
      assert.equal(readFileSync(join(root, 'quota', 'google-agy.status.json'), 'utf8'), status);
      assert.equal(existsSync(join(root, 'fixture-state.json')), false);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
