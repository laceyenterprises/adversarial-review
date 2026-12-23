import './helpers/load-aware-timeout-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { renderHammerProcedure } from '../src/hammer-procedure.mjs';
import { acquireMergeLease, inspectMergeLease, readMergeLeaseAttempts, releaseMergeLease } from '../src/ama/merge-lease.mjs';
import { loadAwareTimeoutMs } from '../src/load-aware-timeout.mjs';

const rootDir = resolve(new URL('..', import.meta.url).pathname);
const subprocessTimeout = loadAwareTimeoutMs(20_000);
const merge = readFileSync(join(rootDir, 'bin/hammer-merge.sh'), 'utf8');
const verify = readFileSync(join(rootDir, 'bin/hammer-verify-head.sh'), 'utf8');
const head = 'a'.repeat(40);
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const render = source => source
  .replaceAll('"<<ROOT_DIR>>/bin/hammer-writer-hold.mjs"', quote(join(rootDir, 'bin/hammer-writer-hold.mjs')))
  .replaceAll('<<ROOT_DIR>>', quote(rootDir))
  .replaceAll('<<TARGET_REMEDIATION_SHA>>', head)
  .replaceAll('<<PR_URL>>', 'fixture-url').replaceAll('<<REPO>>', 'fixture/repo').replaceAll('<<PR_NUMBER>>', '7702')
  .replaceAll('<<HQ_ROOT>>', '$TEST_ROOT').replaceAll('<<REVIEWER>>', 'claude').replaceAll('<<RISK_CLASS>>', 'critical')
  .replaceAll('<<RUN_DIR>>', '$TEST_ROOT');

test('CI retry renewal consumes the inspection lease alias and fences other holders', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-retry-renewal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const identity = { rootDir: dir, repo: 'fixture/repo', base: 'main' };
  const acquired = acquireMergeLease({ ...identity, holderPr: 7702, holderHead: head,
    holderPid: process.pid, now: '2026-06-20T18:00:00Z' });
  assert.equal(acquired.acquired, true);
  const renewal = merge.slice(merge.indexOf('ham_renew_ci_retry_lease()'),
    merge.indexOf('ham_validate_ci_retry()'))
    .replace("rootDir: '<<ROOT_DIR>>'", `rootDir: ${JSON.stringify(dir)}`)
    .replaceAll('<<ROOT_DIR>>', rootDir).replaceAll('<<REPO>>', identity.repo);
  const run = (leaseId, pr = 7702) => spawnSync('/bin/bash', ['-c', `
HAM_NODE_BIN=${quote(process.execPath)}
HAM_MERGE_LEASE_ID=${quote(leaseId)}
BASE_BRANCH=main
${renewal.replaceAll('<<PR_NUMBER>>', String(pr))}
ham_renew_ci_retry_lease
`], { encoding: 'utf8', timeout: 5000 });
  const result = run(acquired.lease.leaseId);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const renewed = inspectMergeLease(identity);
  assert.equal(renewed.lease, renewed.holder);
  assert.equal(renewed.lease.leaseId, acquired.lease.leaseId);
  assert.equal(renewed.lease.previousAcquiredAt, acquired.lease.acquiredAt);
  assert.notEqual(renewed.lease.acquiredAt, acquired.lease.acquiredAt);
  for (const [leaseId, pr] of [['wrong-lease', 7702], [acquired.lease.leaseId, 7703]]) {
    const refused = run(leaseId, pr);
    assert.equal(refused.error, undefined);
    assert.equal(refused.status, 1, refused.stderr);
    assert.deepEqual(inspectMergeLease(identity).lease, renewed.lease);
  }
  assert.equal(releaseMergeLease({ ...identity, ...renewed.lease }).released, true);
  const missing = run(acquired.lease.leaseId);
  assert.equal(missing.error, undefined);
  assert.equal(missing.status, 1, missing.stderr);
});

function runWait(t, { gate, greenAfterSleep = false, greenAfterPolls = 1, launches = 1, overlap = false, rebaseConflict = false, failAfterGreen = false, lateGate, fixture = null, staleAbortBeforeAcquire = false, daemonDuringWait = false, transientRead = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-wait-refund-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'clock'), '0');
  writeFileSync(join(dir, 'config.yaml'), 'version: 1\n');
  writeFileSync(join(dir, 'clock.mjs'), `
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
const NativeDate = Date;
const now = () => 1800000000000 + Number(readFileSync(${JSON.stringify(join(dir, 'clock'))}, 'utf8')) * 1000;
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [now()])); }
  static now() { return now(); }
};
os.loadavg = () => [0, 0, 0];
syncBuiltinESMExports();
`);
  writeFileSync(join(dir, 'gate.json'), JSON.stringify({ headMatches: true, state: 'OPEN', ...gate }));
  writeFileSync(join(dir, 'verdict.json'), JSON.stringify({
    eligible: true, trace: { headMatch: { current: fixture?.head || head } },
  }));
  const renderedMerge = renderHammerProcedure('hammer-merge', {
    ROOT_DIR: rootDir, RUN_DIR: '$TEST_ROOT', HQ_ROOT: rootDir, REPO: 'fixture/repo', PR_NUMBER: '7702',
    PR_URL: 'fixture-url', REVIEWED_SHA: head, TARGET_REMEDIATION_SHA: head,
    MERGE_METHOD: 'squash', REVIEWER: 'claude', RISK_CLASS: 'critical',
  });
  const helpers = renderedMerge.slice(renderedMerge.indexOf('ham_required_gate_ok()'),
    renderedMerge.indexOf('ham_merge_error_retryable()'));
  const dispatchHelpers = renderedMerge.slice(renderedMerge.indexOf('ham_merge_refresh_predicate() {'),
    renderedMerge.indexOf('HAM_LOCAL_CI_STATUS=local-battery'));
  const release = verify.slice(verify.indexOf('ham_mark_merge_lease_retryable_abort()'), verify.indexOf('ham_acquire_merge_lease()'));
  const loop = render(merge.slice(merge.indexOf('HAM_LOCAL_CI_STATUS=local-battery'), merge.indexOf('\nHAM_MERGE_ATTEMPTS=0')));
  const acquire = render(verify.slice(verify.indexOf('ham_acquire_merge_lease()'), verify.indexOf('ham_update_branch_conflict()')))
    .replace(' acquire \\', ' acquire --root-dir "$TEST_ROOT" \\');
  const overlapHelper = render(verify.slice(verify.indexOf('ham_base_touches_pr_files()'), verify.indexOf('# Resolve whether')));
  const finalGateStart = renderedMerge.indexOf('  if ! ham_required_gate_ok; then',
    renderedMerge.indexOf('HAM_MERGE_ATTEMPTS=0'));
  const finalGate = renderedMerge.slice(finalGateStart,
    renderedMerge.indexOf('\n  ham_check_merge_admission || return $?', finalGateStart));
  writeFileSync(join(dir, 'gh'), `#!/bin/bash
printf '{"headRefOid":"%s","state":"OPEN","isDraft":false,"labels":[],"statusCheckRollup":[]}' "$POST_REMEDIATION_SHA"
`, { mode: 0o755 });
  const script = `
export AGENT_OS_CONFIG_PATH=${quote(join(dir, 'config.yaml'))}
export NODE_OPTIONS="${process.env.NODE_OPTIONS || ''} --import=${join(dir, 'clock.mjs')}"
FAKE_CLOCK_SECONDS=0
export PATH=${quote(dir)}:"$PATH"
HAM_NODE_BIN=${quote(process.execPath)}
export TEST_ROOT=${quote(dir)}
BASE_BRANCH=main
ham_capture_current_base_sha() { HAM_CAPTURED_BASE_SHA=${fixture ? '$(git rev-parse origin/main)' : 'd'.repeat(40)}; }
export POST_REMEDIATION_SHA=${fixture?.head || head}
HAM_GATE_JSON="$TEST_ROOT/gate.json"
HAM_VERDICT_FILE="$TEST_ROOT/verdict.json"
HAM_MERGE_LEASE_RELEASE_RETRY_CAP=1
HAM_REMOTE_CI_WAIT_SECONDS=${greenAfterSleep ? greenAfterPolls + 1 : 1}
HAM_REMOTE_CI_POLL_SECONDS=1
HAM_REMOTE_CI_GATE_READ_FAILURE_LIMIT=${transientRead ? 3 : 1}
${render(release).replace(' release \\', ' release --root-dir "$TEST_ROOT" \\')}
${helpers}
${dispatchHelpers}
ham_wait_only=0 ham_review_wait=0 ham_ci_retry_needs_validation=0
${render(merge.slice(merge.indexOf('ham_ci_sleep()'), merge.indexOf('# One cadence helper')))}
${acquire}
ham_pr() { printf '{"headRefOid":"%s","state":"OPEN","isDraft":false,"labels":[],"statusCheckRollup":[]}' "$POST_REMEDIATION_SHA"; }
ham_is_full_sha() { [[ "$1" =~ ^[0-9a-fA-F]{40}$ ]]; }
HAM_MERGE_LEASE_WAIT_SECONDS=0
${fixture ? `${overlapHelper}
HAM_VALIDATION_BASE_SHA=${quote(fixture.validationBase)}
ham_bounded_git_sync() { git fetch origin main >/dev/null 2>&1; }` : `ham_base_touches_pr_files() { return ${overlap ? 0 : 1}; }`}
ham_rebase_head() {
  echo rebase >> "$TEST_ROOT/retries"
  ${rebaseConflict ? 'HAM_PHASE_OUTCOME=rebase-conflict; return 21' : ':'}
  if [ -d .git ]; then git rebase origin/main >/dev/null 2>&1 || return 21; fi
  ham_base_touches_pr_files() { return 1; }
}
ham_renew_ci_retry_lease() { [ "$HAM_MERGE_LEASE_HELD" -eq 1 ]; }
ham_validate_ci_retry() { echo validate >> "$TEST_ROOT/retries"; }
ham_refresh_github_gate() {
  FAKE_CLOCK_SECONDS=$((FAKE_CLOCK_SECONDS + 60))
  echo "$FAKE_CLOCK_SECONDS" > "$TEST_ROOT/clock"
  ${transientRead ? 'if [ "$FAKE_SECONDS" -eq 0 ]; then return 1; fi' : ':'}
  return 0
}
ham_append_terminal_audit() { echo "$*" >> "$TEST_ROOT/audits"; }
date() { echo "$FAKE_SECONDS"; }
sleep() {
  ${daemonDuringWait ? `
  [ "$HAM_MERGE_LEASE_HELD" -eq 0 ] || exit 91
  "$HAM_NODE_BIN" --input-type=module - "$TEST_ROOT" <<'NODE'
import { acquireDaemonMergeLease, releaseMergeLease } from '${rootDir}/src/ama/merge-lease.mjs';
import { hostname } from 'node:os';
const rootDir = process.argv[2];
const result = acquireDaemonMergeLease({ rootDir, repo: 'fixture/repo', base: 'main',
  holderPr: 100, holderHead: 'daemon-head', holderPid: process.pid, holderHost: hostname() });
if (!result.acquired) process.exit(92);
if (!releaseMergeLease({ rootDir, ...result.lease, merged: true }).released) process.exit(93);
NODE
  [ "$?" -eq 0 ] || exit 94
  echo daemon-served >> "$TEST_ROOT/daemon-service"
  ` : ':'}
  FAKE_SECONDS=$((FAKE_SECONDS + 1))
  FAKE_CLOCK_SECONDS=$((FAKE_CLOCK_SECONDS + 60))
  echo "$FAKE_CLOCK_SECONDS" > "$TEST_ROOT/clock"
  ${greenAfterSleep ? `if [ "$FAKE_SECONDS" -ge ${greenAfterPolls} ]; then jq \'.ok = true | .checksConclusion = "SUCCESS" | .reasons = []\' "$HAM_GATE_JSON" > "$TEST_ROOT/green.json"; mv "$TEST_ROOT/green.json" "$HAM_GATE_JSON"; fi` : ':'}
}
wait_phase() {
${loop}
}
for launch in $(seq 1 ${launches}); do
  FAKE_SECONDS=0
  FAKE_CLOCK_SECONDS=$((FAKE_CLOCK_SECONDS + 60))
  echo "$FAKE_CLOCK_SECONDS" > "$TEST_ROOT/clock"
  ${staleAbortBeforeAcquire ? 'HAM_MERGE_LEASE_RETRYABLE_ABORT=1; HAM_MERGE_LEASE_RETRYABLE_ABORT_REASON=old-acquisition' : ':'}
  ham_acquire_merge_lease || exit $?
  ${daemonDuringWait ? `"$HAM_NODE_BIN" --input-type=module - "$TEST_ROOT" <<'NODE'
import { acquireDaemonMergeLease } from '${rootDir}/src/ama/merge-lease.mjs';
import { hostname } from 'node:os';
const result = acquireDaemonMergeLease({ rootDir: process.argv[2], repo: 'fixture/repo', base: 'main',
  holderPr: 100, holderHead: 'daemon-head', holderPid: process.ppid, holderHost: hostname() });
if (result.acquired || result.queuePosition !== 1) process.exit(95);
NODE
  [ "$?" -eq 0 ] || exit 95` : ':'}
  ${staleAbortBeforeAcquire ? '[ "$HAM_MERGE_LEASE_RETRYABLE_ABORT" -eq 0 ] && [ -z "$HAM_MERGE_LEASE_RETRYABLE_ABORT_REASON" ] || exit 90' : ':'}
  wait_phase
  phase_status=$?
  ${lateGate ? `printf '%s\\n' ${quote(JSON.stringify({ state: 'OPEN', headMatches: true, isDraft: false, ...lateGate }))} > "$HAM_GATE_JSON"
  final_gate() { ${finalGate} }
  final_gate
  phase_status=$?
  echo "outcome:$HAM_PHASE_OUTCOME" >> "$TEST_ROOT/audits"` : failAfterGreen ? `jq '.ok = false | .checksConclusion = "FAILURE" | .reasons = ["ci-not-green"]' "$HAM_GATE_JSON" > "$TEST_ROOT/red.json"; mv "$TEST_ROOT/red.json" "$HAM_GATE_JSON"
  final_gate() { ${finalGate}
  }
  final_gate
  phase_status=$?` : 'ham_release_merge_lease'}
  echo "exit:$phase_status" >> "$TEST_ROOT/audits"
done
`;
  const result = spawnSync('/bin/bash', ['-c', script], { encoding: 'utf8', timeout: subprocessTimeout, cwd: fixture?.repo || dir });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return { dir, audit: readFileSync(join(dir, 'audits'), 'utf8'),
    attempts: readMergeLeaseAttempts(dir, { repo: 'fixture/repo', base: 'main' }) };
}

test('four same-head pending CI launches refund planned wait yields', t => {
  const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] }, launches: 4 });
  assert.equal(result.audit.match(/deferred required-checks-pending/g).length, 4);
  assert.equal(result.audit.match(/exit:20/g).length, 4);
  assert.equal(result.attempts[0].attempts, 0);
  assert.equal(result.attempts[0].retryable, 4);
  assert.equal(result.attempts[0].consecutiveNoMergeReleases, 0);
  assert.equal(result.attempts[0].parkedReason, null);
});

test('CI-green reacquisition charges only the settled gate attempt', t => {
  const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] }, greenAfterSleep: true });
  assert.equal(result.audit, 'exit:0\n');
  assert.equal(result.attempts[0].attempts, 1);
  assert.equal(result.attempts[0].retryable, 1);
});

test('successful acquisition clears refund state inherited from a previous lease', t => {
  const result = runWait(t, { gate: { ok: true, checksConclusion: 'SUCCESS', reasons: [] }, staleAbortBeforeAcquire: true });
  assert.equal(result.audit, 'exit:0\n');
  assert.equal(result.attempts[0].attempts, 1);
  assert.equal(result.attempts[0].retryable, 1);
});

for (const failAfterGreen of [false, true]) {
  test(`multi-poll CI wait charges reacquired attempt on ${failAfterGreen ? 'real gate failure' : 'normal release'}`, t => {
    const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] },
      greenAfterSleep: true, greenAfterPolls: 3, failAfterGreen });
    assert.match(result.audit, failAfterGreen ? /failed-without-merge github-gate-not-green\nexit:20/ : /^exit:0\n$/);
    assert.equal(result.attempts[0].attempts, 1);
    assert.equal(result.attempts[0].retryable, 1, 'the earlier wait refund remains recorded');
    assert.equal(result.attempts[0].consecutiveNoMergeReleases, 1, 'the settled gate release is charged');
  });
}

function rebasedFixture(t, moveAfterRebase = false, disjoint = false) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-wait-base-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  const remote = join(dir, 'remote');
  mkdirSync(repo);
  mkdirSync(remote);
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(remote, 'init', '--bare', '--initial-branch=main');
  git(repo, 'init', '--initial-branch=main');
  git(repo, 'config', 'user.name', 'Fixture');
  git(repo, 'config', 'user.email', 'fixture@example.test');
  git(repo, 'remote', 'add', 'origin', remote);
  const shared = join(repo, 'shared.txt');
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  writeFileSync(shared, `${lines.join('\n')}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'initial base');
  const validationBase = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-b', 'topic');
  lines[0] = 'PR change';
  writeFileSync(shared, `${lines.join('\n')}\n`);
  git(repo, 'commit', '-am', 'PR change');
  git(repo, 'checkout', 'main');
  lines[0] = 'line 0';
  lines[29] = 'base change before rebase';
  writeFileSync(shared, `${lines.join('\n')}\n`);
  git(repo, 'commit', '-am', 'overlapping file before rebase');
  git(repo, 'push', 'origin', 'main');
  git(repo, 'checkout', 'topic');
  git(repo, 'rebase', 'main');
  const head = git(repo, 'rev-parse', 'HEAD');
  if (moveAfterRebase) {
    git(repo, 'checkout', 'main');
    lines[29] = 'base change after rebase';
    writeFileSync(disjoint ? join(repo, 'unrelated.txt') : shared, `${lines.join('\n')}\n`);
    git(repo, 'add', disjoint ? 'unrelated.txt' : 'shared.txt');
    git(repo, 'commit', '-m', 'base advancement after rebase');
    git(repo, 'push', 'origin', 'main');
    git(repo, 'checkout', 'topic');
  }
  return { repo, head, validationBase };
}

test('validated head containing current base skips unnecessary failing git diffs', t => {
  const fixture = rebasedFixture(t);
  const helper = verify.slice(verify.indexOf('ham_base_touches_pr_files()'), verify.indexOf('# Shared by initial verification'));
  const result = spawnSync('/bin/bash', ['-c', `
BASE_BRANCH=main
POST_REMEDIATION_SHA=${fixture.head}
ham_is_full_sha() { [[ "$1" =~ ^[0-9a-fA-F]{40}$ ]]; }
ham_bounded_git_sync() { command git fetch origin main >/dev/null 2>&1; }
git() {
  if [ "$1" = diff ]; then echo unexpected-diff >&2; return 128; fi
  command git "$@"
}
${helper}
ham_base_touches_pr_files validated-head
`], { cwd: fixture.repo, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stderr);
});

for (const validationBase of ['old', '', 'malformed']) {
  test(`rebased head clears real overlap guard after CI wait with ${validationBase || 'missing'} validation base`, t => {
    const fixture = rebasedFixture(t);
    if (validationBase !== 'old') fixture.validationBase = validationBase;
    const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] },
      greenAfterSleep: true, greenAfterPolls: 3, fixture });
    assert.equal(result.audit, 'exit:0\n', 'already incorporated base changes permit merge to proceed');
    assert.equal(result.attempts[0].attempts, 1);
    assert.equal(result.attempts[0].retryable, 1);
  });
}

test('real overlap guard retries base changes after the validated head was rebased', t => {
  const fixture = rebasedFixture(t, true);
  const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] },
    greenAfterSleep: true, greenAfterPolls: 3, fixture });
  assert.match(result.audit, /^exit:0\n$/);
});

test('LAC-2097: unresolved protection requires rebase and fresh CI even for disjoint advancement', t => {
  const fixture = rebasedFixture(t, true, true);
  const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] },
    greenAfterSleep: true, fixture });
  assert.match(result.audit, /^exit:0\n$/);
});

for (const transientRead of [false, true]) {
  test(`LEASEFAIR-01 daemon acquires while closer waits on ${transientRead ? 'unreadable' : 'pending'} CI`, t => {
    const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] },
      greenAfterSleep: true, greenAfterPolls: 3, daemonDuringWait: true, transientRead, overlap: true });
    assert.equal(result.audit, 'exit:0\n');
    assert.equal(readFileSync(join(result.dir, 'daemon-service'), 'utf8').match(/daemon-served/g).length, 3);
  });
}

for (const [name, gate] of [
  ['strict BEHIND with green CI', { checksConclusion: 'SUCCESS', mergeStateStatus: 'BEHIND', reasons: ['pr-not-mergeable'] }],
  ['closed PR', { checksConclusion: 'SUCCESS', state: 'CLOSED', reasons: ['pr-not-mergeable'] }],
  ['pending CI plus a label hold', { checksConclusion: 'PENDING', reasons: ['ci-not-green', 'label-do-not-merge'] }],
]) {
  test(`CI timeout retains failure audit for ${name}`, t => {
    const result = runWait(t, { gate: { ok: false, ...gate } });
    assert.match(result.audit, /failed-without-merge github-gate-timeout/);
    assert.doesNotMatch(result.audit, /deferred/);
  });
}

for (const checksConclusion of ['SUCCESS', null]) {
  test(`CONFLICTBEFORECI known conflict hands off bounded repair with CI ${checksConclusion}`, t => {
    const result = runWait(t, {
      gate: { ok: false, checksConclusion, mergeable: 'CONFLICTING', reasons: ['pr-not-mergeable'] },
      overlap: true, rebaseConflict: true,
    });
    assert.match(result.audit, /failed-without-merge rebase-conflict/);
    assert.match(result.audit, /exit:21/);
    assert.doesNotMatch(result.audit, /github-gate-timeout/);
    assert.equal(readFileSync(join(result.dir, 'retries'), 'utf8'), 'rebase\n');
    assert.equal(inspectMergeLease({ rootDir: result.dir, repo: 'fixture/repo', base: 'main' }).holder, null);
  });
}

test('base overlap after CI-green reacquire requires revalidation', t => {
  const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] }, greenAfterSleep: true, overlap: true });
  assert.equal(result.audit, 'exit:0\n');
  assert.equal(readFileSync(join(result.dir, 'retries'), 'utf8'), 'rebase\nvalidate\n');
});

for (const [auditExit, state, outcome] of [[1, 'OPEN', 'parked:merge-lease-timeout'], [65, 'MERGED', 'already-merged'], [65, 'OPEN', null]]) {
  test(`lease timeout preserves provenance and handles audit exit ${auditExit} with PR ${state}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'lease-timeout-audit-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const stub = join(dir, 'node-stub');
    writeFileSync(stub, `#!/bin/bash
case "$*" in
  *hammer-writer-hold.mjs*) exec ${quote(process.execPath)} "$@" ;;
  *merge-lease.mjs*) echo '{"timedOut":true,"waited_s":1}'; exit 75 ;;
  *ama-audit.mjs*) echo "$*" > "$AUDIT_ARGS"; exit ${auditExit} ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(dir, 'gh'), `#!/bin/bash
if [[ "$*" == *--jq* ]]; then echo ${state}; else echo '{"statusCheckRollup":[]}'; fi
`, { mode: 0o755 });
    const acquire = render(verify.slice(verify.indexOf('ham_lease_pr_view()'), verify.indexOf('ham_update_branch_conflict()')))
      .replaceAll('<<PR_URL>>', 'fixture-url').replaceAll('<<HQ_ROOT>>', quote(dir))
      .replaceAll('<<REVIEWER>>', 'claude').replaceAll('<<RISK_CLASS>>', 'critical');
    const result = spawnSync('/bin/bash', ['-c', `
export PATH=${quote(dir)}:"$PATH"
HAM_NODE_BIN=${quote(stub)}
TEST_ROOT=${quote(dir)}
POST_REMEDIATION_SHA=${head}
BASE_BRANCH=main
ham_capture_current_base_sha() { HAM_CAPTURED_BASE_SHA=${'d'.repeat(40)}; }
HAM_MERGE_LEASE_WAIT_SECONDS=1
ham_pr() {
  if [[ "$*" == *--jq* ]]; then echo ${state}; else echo '{"statusCheckRollup":[]}'; fi
}
${acquire}
ham_acquire_merge_lease
printf 'exit:%s outcome:%s' "$?" "$HAM_PHASE_OUTCOME"
`], { encoding: 'utf8', timeout: 5000, env: { ...process.env, AUDIT_ARGS: join(dir, 'audit-args') } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(dir, 'audit-args'), 'utf8'), /--reviewer claude --risk-class critical/);
    if (outcome) assert.equal(result.stdout, `exit:20 outcome:${outcome}`);
    else assert.match(result.stdout, /^exit:1/);
  });
}

for (const [phase, outcome] of ['initial', 'post-CI'].flatMap(phase =>
  ['acquired', 'exhausted', 'head-moved', 'ci-red'].map(outcome => [phase, outcome]))) {
  test(`LEASEFAIR-03 green closer ${phase} in-run lease retry: ${outcome}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'lease-green-retry-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const stub = join(dir, 'node-stub');
    writeFileSync(stub, `#!/bin/bash
case "$*" in
  *hammer-writer-hold.mjs*) exec ${quote(process.execPath)} "$@" ;;
  *--input-type=module*) exec ${quote(process.execPath)} "$@" ;;
  *merge-lease.mjs*)
    n=0; [ ! -f "$TEST_ROOT/acquires" ] || n=$(cat "$TEST_ROOT/acquires")
    n=$((n + 1)); echo "$n" > "$TEST_ROOT/acquires"
    if [ "$n" -eq 3 ] && [ "$TEST_OUTCOME" = acquired ]; then
      echo '{"acquired":true,"leaseId":"fixture-lease"}'; exit 0
    fi
    echo '{"timedOut":true,"waited_s":1,"reason":"lease-queue-no-progress","holders":[{"holderPr":123}],"closingStatus":"lease wait exhausted behind PR 123"}'; exit 75 ;;
  *ama-audit.mjs*)
    while [ "$#" -gt 1 ]; do
      if [ "$1" = --attempt-json ]; then cat "$2" >> "$TEST_ROOT/audits"; echo >> "$TEST_ROOT/audits"; exit 0; fi
      shift
    done ;;
esac
exit 1
`, { mode: 0o755 });
    const acquire = render(verify.slice(verify.indexOf('ham_acquire_merge_lease()'), verify.indexOf('ham_update_branch_conflict()')));
    const reacquire = merge.slice(merge.indexOf('if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ] &&'),
      merge.indexOf('if [ "$HAM_ALREADY_MERGED_VALIDATED_HEAD" -ne 1 ] && ham_base_touches_pr_files'));
    const reacquireHelper = merge.slice(merge.indexOf('ham_merge_reacquire_lease() {'),
      merge.indexOf('ham_dispatch_missing_ci() {'));
    const script = `
export TEST_ROOT=${quote(dir)} TEST_OUTCOME=${quote(outcome)}
HAM_NODE_BIN=${quote(stub)}
POST_REMEDIATION_SHA=${head}
BASE_BRANCH=main
ham_capture_current_base_sha() { HAM_CAPTURED_BASE_SHA=${'d'.repeat(40)}; }
HAM_MERGE_LEASE_WAIT_SECONDS=1
ham_lease_pr_view() {
  n=0; [ ! -f "$TEST_ROOT/acquires" ] || n=$(cat "$TEST_ROOT/acquires")
  live_head=${head}; conclusion=SUCCESS
  if [ "$n" -gt 0 ] && [ "$TEST_OUTCOME" = head-moved ]; then live_head=${'b'.repeat(40)}; fi
  if [ "$n" -gt 0 ] && [ "$TEST_OUTCOME" = ci-red ]; then conclusion=FAILURE; fi
  printf '{"headRefOid":"%s","state":"OPEN","labels":[],"statusCheckRollup":[{"name":"tests","status":"COMPLETED","conclusion":"%s"}]}' "$live_head" "$conclusion"
}
ham_release_merge_lease() { :; }
ham_append_terminal_audit() {
  jq -n --arg outcome "$1" --arg reason "$2" '{outcome:$outcome,reason:$reason}' >> "$TEST_ROOT/audits"
  echo >> "$TEST_ROOT/audits"
}
${acquire}
${reacquireHelper}
HAM_ALREADY_MERGED_VALIDATED_HEAD=0
HAM_REMOTE_CI_DEADLINE=$(( $(date +%s) + 900 ))
HAM_MERGE_LEASE_HELD=0
acquire_phase() {
${phase === 'post-CI' ? reacquire : 'ham_acquire_merge_lease'}
}
acquire_phase
printf 'exit:%s outcome:%s held:%s' "$?" "$HAM_PHASE_OUTCOME" "$HAM_MERGE_LEASE_HELD"
`;
    const result = spawnSync('/bin/bash', ['-c', script], { encoding: 'utf8', timeout: 15000, env: process.env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.error, undefined);
    const count = Number(readFileSync(join(dir, 'acquires'), 'utf8'));
    assert.equal(count, ['acquired', 'exhausted'].includes(outcome) ? 3 : 1);
    const audits = readFileSync(join(dir, 'audits'), 'utf8').trim().split(/\n\s*\n/).map(JSON.parse);
    assert.equal(audits.length, outcome === 'acquired' ? 2 : count);
    assert.ok(audits.every(audit => audit.outcome === 'deferred' && audit.reason === 'merge-lease-timeout'),
      'reacquisition must preserve the helper audit without appending a terminal failure');
    assert.equal(audits.at(-1).inRunRetry, outcome === 'acquired');
    assert.equal(audits.at(-1).leaseWaitExhausted, ['acquired', 'exhausted'].includes(outcome));
    assert.deepEqual(audits[0].holders, [{ holderPr: 123 }]);
    assert.match(result.stderr, /lease wait exhausted behind PR 123/);
    assert.match(result.stdout, outcome === 'acquired' ? /exit:0.*held:1/ : /exit:20 outcome:parked:merge-lease-timeout/);
  });
}

for (const [name, gate, retry] of [
  ['green', {}, true],
  ['pending', { checksConclusion: 'PENDING', reasons: ['pr-not-mergeable', 'ci-not-green'] }, true],
  ['red', { checksConclusion: 'FAILURE', reasons: ['pr-not-mergeable', 'ci-not-green'] }, false],
  ['draft', { isDraft: true }, false],
  ['closed', { state: 'CLOSED' }, false],
  ['held', { reasons: ['pr-not-mergeable', 'blocking-label-present'] }, false],
]) {
  test(`CLOSERCONFLICT-01: late conflict with ${name} gate facts ${retry ? 'requests repair' : 'stays refused'}`, t => {
    const result = runWait(t, { gate: { ok: false, checksConclusion: 'PENDING', reasons: ['ci-not-green'] },
      greenAfterSleep: true, lateGate: { ok: false, mergeable: 'CONFLICTING',
        checksConclusion: 'SUCCESS', reasons: ['pr-not-mergeable'], ...gate } });
    assert.match(result.audit, retry ? /^outcome:retry-final-gate-conflict\nexit:20\n$/
      : /^failed-without-merge github-gate-not-green\noutcome:.*\nexit:20\n$/);
    assert.equal(result.attempts[0].attempts, retry ? 0 : 1);
  });
}
