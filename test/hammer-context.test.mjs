import './helpers/rate-limit-state-isolation.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const context = new URL('../bin/hammer-context.mjs', import.meta.url);
const gate = new URL('../src/ama/closure-gate-read.mjs', import.meta.url);

function snapshot(t, { noCi, protection404 = false, emptyChecks = noCi }) {
  const dir = mkdtempSync(join(tmpdir(), 'hammer-context-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.yaml');
  const calls = join(dir, 'calls');
  const preload = join(dir, 'clock.mjs');
  const waits = join(dir, 'waits');
  const repo = noCi ? 'example-org/no-ci-kb' : 'example-org/with-ci';
  writeFileSync(config, `version: 1
adversarial:
  reviewer:
    load_aware:
      enabled: false
roles:
  adversarial:
    merge_authority:
      no_ci_repositories: [Example-Org/No-CI-KB]
`);
  writeFileSync(preload, `import { appendFileSync } from 'node:fs';
import { closureGateClock } from ${JSON.stringify(gate.href)};
let now = 0;
closureGateClock.now = () => now;
closureGateClock.sleep = ms => { now += ms; appendFileSync(${JSON.stringify(waits)}, ms + '\\n'); };
`);
  writeFileSync(waits, '');
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
printf '%s\\n' "$2" >> "$CALLS"
case "$2" in
  */reviews\\?*) echo '[]' ;;
  */pulls/1) echo '{"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}' ;;
  */check-runs\\?*) echo '${emptyChecks ? '{"check_runs":[]}' : '{"check_runs":[{"name":"CI","status":"completed","conclusion":"success"}]}'}' ;;
  */statuses\\?*) echo '[]' ;;
  */protection) ${protection404 ? 'echo "gh: Not Found (HTTP 404)" >&2; exit 1' : `echo '${noCi ? '{"required_status_checks":null}' : '{"required_status_checks":{"contexts":["CI"]}}'}'`} ;;
  */branches/main) echo '{"name":"main"}' ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main',
    '--import', preload, fileURLToPath(context), repo, '1'], {
    encoding: 'utf8', timeout: 10_000,
    env: { HOME: dir, TMPDIR: dir, PATH: dir, HQ_ROOT: dir, HAM_ROOT_DIR: dir,
      AGENT_OS_CONFIG_PATH: config, CALLS: calls, HAMMER_LACEY_GH_TOKEN: 'synthetic-hammer' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return { value: JSON.parse(result.stdout), calls: readFileSync(calls, 'utf8').trim().split('\n'),
    waitedMs: readFileSync(waits, 'utf8').trim().split('\n').reduce((total, ms) => total + Number(ms), 0) };
}

test('successful empty check reads do not wait for checks to appear', t => {
  const { value, waitedMs } = snapshot(t, { noCi: false, emptyChecks: true });
  assert.equal(waitedMs, 0);
  assert.deepEqual(value.checks, []);
});

test('configured no-CI context skips check and protection reads, including a contradicted protection 404', t => {
  const { value, calls, waitedMs } = snapshot(t, { noCi: true, protection404: true });
  assert.equal(waitedMs, 0);
  assert.deepEqual(calls, ['repos/example-org/no-ci-kb/pulls/1',
    'repos/example-org/no-ci-kb/pulls/1/reviews?per_page=100&page=1']);
  assert.deepEqual(value.checks, []);
  assert.deepEqual(value.requiredChecks, []);
  assert.equal(value.checksNotApplicable, true);
});

test('CI context retains green current-head checks and required contexts', t => {
  const { value, calls, waitedMs } = snapshot(t, { noCi: false });
  assert.equal(waitedMs, 0);
  assert.equal(calls.length, 5);
  assert.deepEqual(value.checks, [{ name: 'CI', conclusion: 'SUCCESS' }]);
  assert.deepEqual(value.requiredChecks, ['CI']);
  assert.equal(value.checksNotApplicable, undefined);
});
