import './helpers/load-aware-timeout-fixture.mjs';
import './helpers/dispatch-read-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { HAMMER_INFRASTRUCTURE_OUTCOMES, HAMMER_STOP_ORIGINS, hammerStopOrigin, closerFaultRecovery,
  setUnregisteredStopCodeSink } from '../src/ama/hammer-stop-origin.mjs';
import { isPrScopedCloserStop } from '../src/ama/closer-inconclusive-retry.mjs';
import { recordHammerEarlyFailure, CloserCorrectionRequired } from '../src/ama/hammer-terminal-audit.mjs';
import { runHelperStep } from '../bin/hammer-helper-step.mjs';
import { recordHammerRetryDispatch, refundCloserSelfError, readHammerRetryCapLedger,
} from '../src/ama/hammer-retry-cap.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { readAmaAuditEntry } from '../src/ama/audit.mjs';
import { projectHammerStopAudit, hammerPhaseAttempt } from '../src/ama/hammer-phase-outcome.mjs';
import { canonicalHammerValidation, ownPackageImportFault } from '../src/ama/hammer-canonical-validation.mjs';

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'hamselferrors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const head = 'a'.repeat(40);
const isolatedEnv = root => ({ PATH: process.env.PATH, HOME: root, TMPDIR: root,
  HQ_ROOT: root, HAM_HQ_ROOT: root,
  ...(process.env.NETGUARD_LOG ? { NETGUARD_LOG: process.env.NETGUARD_LOG } : {}) });

function strictFixtureEnv(root, repo) {
  const config = join(root, 'config.yaml');
  writeFileSync(config, 'version: 1\ngithub:\n  org: synthetic\n');
  return { ...isolatedEnv(root), AGENT_OS_CONFIG_PATH: config, HAM_REPO: `synthetic/${repo}` };
}

test('every registered stop reason has a pinned origin; new reasons require an explicit decision', () => {
  const table = JSON.parse(readFileSync(new URL('./fixtures/hammer-stop-origins.json', import.meta.url)));
  assert.deepEqual(HAMMER_STOP_ORIGINS, table);
  for (const [reason, origin] of Object.entries(table)) {
    assert.equal(hammerStopOrigin(reason), origin);
    if (!reason.includes(':')) assert.equal(hammerStopOrigin(`${reason}:synthetic-detail`), origin);
    assert.equal(hammerPhaseAttempt({ outcome: 'failed-without-merge', reason }).outcome,
      origin === 'world' && reason !== 'factory-custody-held' ? 'failed-without-merge' : 'deferred', reason);
  }
  // MRQ-02: an unregistered well-formed code is infrastructure; only a
  // malformed reason (including prototype keys) throws.
  const restore = setUnregisteredStopCodeSink(() => {});
  try {
    assert.equal(hammerStopOrigin('new-stop'), 'infrastructure');
    for (const reason of ['__proto__', 'toString']) assert.throws(() => hammerStopOrigin(reason), /Malformed/);
  } finally { restore(); }
});

test('the worker credential 404 is registered for PR-wide operator escalation', () => {
  const reason = 'live-head-worker-credential-404';
  assert.equal(HAMMER_STOP_ORIGINS[reason], 'infrastructure');
  assert.equal(isPrScopedCloserStop(reason), true);
});

test('command errors remain closer faults without legacy infrastructure membership', async () => {
  const moduleUrl = new URL('../src/ama/hammer-stop-origin.mjs', import.meta.url);
  // Load an isolated registry as if the legacy Set entry had been pruned.
  const source = readFileSync(moduleUrl, 'utf8')
    .replace("  'hammer-command-error',\n", '')
    .replace("'../atomic-write.mjs'", JSON.stringify(new URL('../atomic-write.mjs', moduleUrl).href))
    .replace("'../harness-fault.mjs'", JSON.stringify(new URL('../harness-fault.mjs', moduleUrl).href));
  const registry = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  assert.equal(registry.HAMMER_INFRASTRUCTURE_OUTCOMES.has('hammer-command-error'), false);
  assert.equal(registry.hammerStopOrigin('hammer-command-error'), 'closer');
  assert.equal(registry.HAMMER_CLOSER_FAULTS.has('hammer-command-error'), true);
});

test('new infrastructure stop reasons agree across Set and origin lookups', () => {
  for (const reason of [
    'conflict-pr-read-failed', 'conflict-source-unavailable', 'conflict-base-unavailable',
    'checkout-timeout', 'live-head-read-failed', 'pr-mergeability-unknown',
    'withdrawn-review-dismissal-failed', 'terminal-review-evidence-unavailable',
  ]) {
    assert.equal(HAMMER_INFRASTRUCTURE_OUTCOMES.has(reason), true, reason);
    assert.equal(hammerStopOrigin(reason), 'infrastructure', reason);
  }
});

// Read the shipped procedure, scripts, and typed JS stop sinks. In particular,
// conflict repair prints reasons through ham_conflict_stop, not assignments.
function emittedStops(source) {
  source = source.replace(/^\s*(?:#|\/\/).*$/gm, '');
  const reasons = new Set();
  for (const pattern of [
    /HAM_PHASE_OUTCOME=["']?([a-z][a-z0-9-]+)/g,
    /(?:reportHammerEarlyFailure|recordHammerEarlyFailure|refuseEnvironment|closerHelperError|worldFactError)\(['"`]([a-z][a-z0-9-]+)/g,
    /phaseOutcome:\s*['"]([a-z][a-z0-9-]+)/g,
    /ham_(?:conflict_stop|close_finish)\s+(?:[0-9]+|\$\?)[ \t]+["']?([a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?)/g,
    /ham_append_terminal_audit\s+[a-z-]+\s+["']?([a-z][a-z0-9-]+)/g,
    /ham_commit_message_abort\s+([a-z][a-z0-9-]+)/g,
    /HAM_CONFLICT_PROOF_REASON=([a-z][a-z0-9-]+)/g,
  ]) for (const match of source.matchAll(pattern)) reasons.add(match[1]);
  // The helper wrapper constructs <step>-failed and <step>-timeout. The
  // terminal helper also normalizes stale successes to <procedure-step>-failed.
  for (const match of source.matchAll(/ham_read[ \t]+([a-z][a-z0-9-]+)[ \t]+["'$]|ham_step\s+(?:read|mutation)(?::report)?\s+([a-z][a-z0-9-]+)/g)) {
    for (const suffix of ['failed', 'timeout']) reasons.add(`${match[1] || match[2]}-${suffix}`);
  }
  for (const match of source.matchAll(/HAM_PROCEDURE_STEP=([a-z][a-z0-9-]+)/g)) reasons.add(`${match[1]}-failed`);
  return reasons;
}

test('shipped phase, stop-helper, controller and procedure emissions all have registered origins', () => {
  const paths = ['templates/hammer-prompt.md', 'src/hammer-procedure.mjs',
    ...readdirSync(new URL('../bin', import.meta.url)).filter(name => name.startsWith('hammer-') || name === 'dispute-finding.mjs').map(name => `bin/${name}`),
    ...readdirSync(new URL('../src/ama', import.meta.url)).filter(name => name.endsWith('.mjs')).map(name => `src/ama/${name}`)];
  const successes = new Set(['published', 'verified', 'ci-settled', 'ci-wait-not-needed']);
  const emitted = new Set(), missing = [];
  for (const path of paths) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const reasons = emittedStops(source);
    // hammer-merge reads terminalReviewProof.reason directly from this producer.
    if (['src/ama/reviewer-authority.mjs', 'src/ama/closer-review-proof.mjs'].includes(path)) {
      for (const match of source.matchAll(/reason:\s*'([a-z][a-z0-9-]+)'/g)) reasons.add(match[1]);
    }
    for (const reason of reasons) {
      emitted.add(reason);
      if (!successes.has(reason) && !Object.hasOwn(HAMMER_STOP_ORIGINS, reason)) missing.push(`${path}: ${reason}`);
    }
  }
  assert.ok(emitted.has('conflict-resolver-failed'), 'must inspect the conflict stop helper');
  assert.ok(emitted.has('checkout-failed'), 'must expand helper step outcomes');
  assert.ok(emitted.has('review-changed-since-validation'), 'must inspect forwarded review-proof reasons');
  assert.ok(emitted.has('operator-review-changes-requested'), 'must inspect forwarded operator-veto reasons');
  assert.ok(emitted.has('audit-not-published'), 'must inspect terminal audit calls');
  assert.deepEqual(missing, []);
});

test('conflict resolver failure is a terminal world fact, never a retryable closer fault', t => {
  const root = scratch(t);
  const env = { HAM_RUN_DIR: root, HAM_HQ_ROOT: root, HAM_REPO: 'synthetic/repo',
    HAM_PR_NUMBER: '1', HAM_REVIEWED_SHA: head };
  assert.equal(hammerStopOrigin('conflict-resolver-failed'), 'world');
  recordHammerEarlyFailure('conflict-resolver-failed', { env, final: true });
  const attempt = readAmaAuditEntry(root, env.HAM_REPO, 1, head).attempts.at(-1);
  assert.equal(attempt.reason, 'conflict-resolver-failed');
  assert.equal(attempt.stopOrigin, 'world');
  assert.equal(attempt.outcome, 'failed-without-merge');
  assert.equal(existsSync(join(root, 'self-error-corrections.json')), false);
});

test('unknown runtime stop keeps its original reason in the durable audit', t => {
  const root = scratch(t);
  const env = { HAM_HQ_ROOT: root, HAM_REPO: 'synthetic/repo', HAM_PR_NUMBER: '1', HAM_REVIEWED_SHA: head };
  t.after(setUnregisteredStopCodeSink(() => {}));
  recordHammerEarlyFailure('synthetic-unknown-stop:diagnostic', { env, final: true });
  const attempt = readAmaAuditEntry(root, env.HAM_REPO, 1, head).attempts.at(-1);
  // MRQ-02: never stop-reason-unregistered; an infrastructure deferral.
  assert.equal(attempt.reason, 'unregistered-stop-code');
  assert.equal(attempt.originalReason, 'synthetic-unknown-stop:diagnostic');
  assert.equal(attempt.reasonDetail, attempt.originalReason);
  assert.equal(attempt.stopOrigin, 'infrastructure');
  assert.equal(attempt.outcome, 'deferred');
});

test('final closer fault requires correction once, then defers without terminal-stop credit', t => {
  const root = scratch(t);
  const env = { HAM_RUN_DIR: root, HAM_HQ_ROOT: root, HAM_REPO: 'synthetic/repo',
    HAM_PR_NUMBER: '1', HAM_REVIEWED_SHA: head, HQ_LAUNCH_REQUEST_ID: 'lrq_synthetic', HQ_WORKER_RUN_ID: 'wrun_synthetic' };
  assert.throws(() => recordHammerEarlyFailure('controller-setup-failed', { env, final: true }), CloserCorrectionRequired);
  recordHammerEarlyFailure('controller-setup-failed', { env, final: true });
  const audit = readAmaAuditEntry(root, env.HAM_REPO, 1, head);
  assert.equal(audit.attempts.at(-1).outcome, 'deferred');
  assert.equal(audit.attempts.at(-1).reason, 'controller-setup-failed');
  assert.equal(closerFaultRecovery('controller-setup-failed', { env }), 'defer');
  recordHammerEarlyFailure('head-changed', { env, final: true });
  const world = readAmaAuditEntry(root, env.HAM_REPO, 1, head);
  assert.equal(world.attempts.at(-1).outcome, 'failed-without-merge', 'head fence overrides provisional harness deferral');
});

test('historical explicit hammer faults project to deferrals without rewriting facts or masking world refusals', () => {
  const attempt = { outcome: 'failed-without-merge', reason: 'controller-setup-failed',
    attemptPhase: 'hammer-early-exit', launchRequestId: 'lrq_synthetic-old' };
  const original = { status: 'failed-without-merge', attempts: [attempt] };
  const projected = projectHammerStopAudit(original);
  assert.equal(projected.status, 'deferred');
  assert.equal(projected.attempts[0].recordedOutcome, 'failed-without-merge');
  assert.equal(original.attempts[0].outcome, 'failed-without-merge');
  const oldPlan = structuredClone(original);
  oldPlan.attempts[0].reason = 'review-evidence-invalid:plan-invalid';
  assert.equal(projectHammerStopAudit(oldPlan).attempts[0].reason, 'plan-invalid');
  assert.equal(projectHammerStopAudit(oldPlan).attempts[0].reasonDetail, 'review-evidence-invalid:plan-invalid');
  for (const mutate of [
    doc => { doc.attempts[0].attemptPhase = 'daemon'; },
    doc => { doc.closureAuthority = 'ham-terminal-remediation'; doc.attempts[0].path = 'daemon'; },
    doc => { doc.attempts[0].reasons = ['blocking-findings-present']; },
    doc => { doc.attempts[0].githubGate = { reasons: ['head-changed'] }; },
    doc => { doc.attempts[0].reason = 'new-unregistered-historical-reason'; },
    doc => { doc.attempts.unshift({ ...attempt, reason: 'head-changed' }); },
    doc => { doc.attempts[0] = null; },
    doc => { doc.status = 'succeeded'; },
  ]) {
    const doc = structuredClone(original);
    mutate(doc);
    assert.equal(projectHammerStopAudit(doc), doc);
  }
});

test('unavailable or corrupt correction receipts defer rather than allowing repeated corrections', t => {
  const root = scratch(t), env = { HAM_RUN_DIR: root };
  for (const value of ['null', '[]', '{"operation":"unknown-reason"}', 'invalid-json']) {
    writeFileSync(join(root, 'self-error-corrections.json'), value);
    assert.equal(closerFaultRecovery('helper-input-invalid', { env }), 'defer');
  }
  writeFileSync(join(root, 'not-a-directory'), '');
  assert.equal(closerFaultRecovery('helper-input-invalid', { env: { HAM_RUN_DIR: join(root, 'not-a-directory') } }), 'defer');
});

test('misused mutation helper requests corrected input, then succeeds without replay or a terminal audit', async t => {
  const root = scratch(t);
  const helper = join(root, 'helper.mjs');
  writeFileSync(helper, `import {writeFileSync} from 'node:fs';
if(process.argv[2] !== 'blocking') {
 writeFileSync(process.env.HAM_HELPER_FAILURE_FILE,'helper-kind-mismatch');
 console.error('usage: blocking-only helper; non-blocking findings use hammer-edit-plan kind=non-blocking');
 process.exitCode=21;
} else console.log('authorized synthetic result');`);
  const reports = [], output = [];
  const options = { mode: 'mutation:report', step: 'dispute-finding', nominal: 1, ceiling: 1,
    command: process.execPath, env: { ...isolatedEnv(root), HAM_RUN_DIR: root } };
  const deps = { budget: () => 1, report: reason => reports.push(reason), stderr: () => {}, stdout: text => output.push(text) };
  assert.equal(await runHelperStep({ ...options, args: [helper, 'non-blocking'] }, deps), 21);
  assert.deepEqual(reports, []);
  assert.equal(await runHelperStep({ ...options, args: [helper, 'blocking'] }, deps), 0);
  assert.deepEqual(reports, []);
  assert.match(output.join(''), /authorized synthetic result/);
  assert.equal(await runHelperStep({ ...options, args: [helper, 'non-blocking'] }, deps), 75);
  assert.deepEqual(reports, ['helper-kind-mismatch']);
});

test('canonical runner replaces ad-hoc validation and holds mirror setup faults as UNKNOWN', t => {
  const root = scratch(t);
  writeFileSync(join(root, '.nvmrc'), `${process.version}\n`);
  mkdirSync(join(root, 'scripts/ci-mirror'), { recursive: true });
  mkdirSync(join(root, 'modules/example/src/synthetic_package'), { recursive: true });
  writeFileSync(join(root, 'modules/example/src/synthetic_package/__init__.py'), '');
  const mirror = readFileSync(new URL('./fixtures/ci-mirror-baseline.py', import.meta.url), 'utf8');
  writeFileSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'),
    `${mirror}\nprint("ModuleNotFoundError: No module named 'synthetic_package'", flush=True)\nprint('synthetic later output ' * 10000, flush=True)\nsys.exit(1)\n`);
  assert.deepEqual(canonicalHammerValidation(root, ['modules/example/src/example.py'], { env: {} }), {
    command: 'python3', args: ['scripts/ci-mirror/run-ci-mirror.py', '--', 'modules/example/src/example.py'] });
  assert.equal(ownPackageImportFault("ModuleNotFoundError: No module named 'third_party'", new Set(['synthetic_package'])), false);
  const fixtureEnv = strictFixtureEnv(root, 'agent-os');
  const validationEnv = { ...fixtureEnv,
    HQ_LAUNCH_REQUEST_ID: 'lrq_synthetic-validation', HQ_WORKER_RUN_ID: 'wrun_synthetic-validation' };
  const result = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
    '--canonical', '--', 'modules/example/src/example.py'], { cwd: root, env: validationEnv, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /canonical-validation-deferred: canonical-mirror-environment-unavailable/);
  const progress = join(root, 'dispatch', validationEnv.HQ_LAUNCH_REQUEST_ID,
    'hammer-progress', validationEnv.HQ_WORKER_RUN_ID);
  assert.equal(JSON.parse(readFileSync(join(progress, 'last-phase.json'))).reason,
    'canonical-validation-deferred');
  for (const receipt of ['validation-passed', 'validation-failed', 'terminal-stop']) {
    assert.equal(existsSync(join(progress, `${receipt}.json`)), false, receipt);
  }
  writeFileSync(join(root, 'git'), '#!/bin/sh\nprintf "modules/example/src/example.py\\n"\n', { mode: 0o755 });
  const legacy = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
    '--pytest', '--', 'arbitrary-ad-hoc-test.py'], { cwd: root,
    env: { ...fixtureEnv, PATH: `${root}:${fixtureEnv.PATH}` },
    encoding: 'utf8', timeout: 20000 });
  assert.equal(legacy.status, 1, legacy.stderr);
  assert.match(legacy.stderr, /canonical-validation-deferred: canonical-mirror-environment-unavailable/);
  const noGit = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
    '--', 'arbitrary-ad-hoc-test.py'], { cwd: root, env: validationEnv, encoding: 'utf8', timeout: 20000 });
  assert.equal(noGit.status, 127, noGit.stderr);
  assert.match(noGit.stderr, /canonical-validation-deferred: canonical-mirror-environment-unavailable/);
  writeFileSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'), `${mirror}\nprint("FAILED synthetic assertion")\nsys.exit(1)\n`);
  const failure = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
    '--canonical', '--', 'modules/example/src/example.py'], { cwd: root, env: isolatedEnv(root), encoding: 'utf8', timeout: 20000 });
  assert.equal(failure.status, 1, failure.stderr);
  assert.doesNotMatch(failure.stderr, /local-battery-skipped/);
});

test('canonical CLI rejects invalid paths as usage errors without running validation or recording a verdict', t => {
  const root = scratch(t);
  mkdirSync(join(root, 'scripts/ci-mirror'), { recursive: true });
  writeFileSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'), 'open("runner-executed", "w").close()\n');
  const env = { ...isolatedEnv(root), HQ_LAUNCH_REQUEST_ID: 'lrq_invalid-path',
    HQ_WORKER_RUN_ID: 'wrun_invalid-path' };
  for (const path of ['/absolute/file.py', '-option.py', 'src/../foreign.py']) {
    const result = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
      '--canonical', '--', path], { cwd: root, env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 64, result.stderr);
    const diagnostic = result.stderr.replace(/^\[adversarial-config\] schema source=.*\n/gm, '');
    assert.equal(diagnostic, 'usage: hammer-validate.mjs --canonical [--nominal-timeout 1..3600] -- <changed repository-relative files>\n');
    assert.equal(existsSync(join(root, 'runner-executed')), false);
    const progress = join(root, 'dispatch', env.HQ_LAUNCH_REQUEST_ID, 'hammer-progress', env.HQ_WORKER_RUN_ID);
    for (const receipt of ['validation-passed', 'validation-failed', 'terminal-stop', 'last-phase']) {
      assert.equal(existsSync(join(progress, `${receipt}.json`)), false, receipt);
    }
    assert.equal(readdirSync(root).some(name => name.startsWith('ham-validation-')), false);
  }
});

test('review-service canonical selection runs touched and importer tests through its own offline runner', t => {
  const root = scratch(t);
  mkdirSync(join(root, 'test/adapters'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"name":"adversarial-review","engines":{"node":">=22.10 <27"}}');
  writeFileSync(join(root, 'test/example.test.mjs'), "import '../src/example.mjs';");
  writeFileSync(join(root, 'test/adapters/adapter.test.mjs'), '');
  writeFileSync(join(root, 'test/unrelated.test.mjs'), '');
  const runner = canonicalHammerValidation(root, ['src/example.mjs', 'test/adapters/adapter.test.mjs']);
  assert.equal(runner.command, process.execPath);
  assert.deepEqual(runner.args, ['test/run-tests.mjs', 'test/example.test.mjs', 'test/adapters/adapter.test.mjs']);
  assert.equal(runner.selectedTestFiles, 2);
  assert.equal(canonicalHammerValidation(root, ['docs/unrelated.md']), null);
  assert.throws(() => canonicalHammerValidation(root, ['../foreign']), /repository-relative/);

  for (const status of [0, 124]) {
    writeFileSync(join(root, 'test/run-tests.mjs'), `process.exit(${status});`);
    const result = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
      '--canonical', '--', 'src/example.mjs', 'test/adapters/adapter.test.mjs'],
    { cwd: root, env: { ...isolatedEnv(root), AR_TEST_CONCURRENCY: '1' }, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, status, result.stderr);
    assert.match(result.stderr, new RegExp(`targeted Node validation files=2 workerLimit=1 wallMs=\\d+ budgetMs=\\d+ exitStatus=${status}\\b`));
  }
});

test('a pnpm workflow without a diff-selected runner defers its whole-suite scripts to CI', t => {
  const root = scratch(t);
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  writeFileSync(join(root, '.github/workflows/ci.yml'), 'on: pull_request\njobs: {test: {steps: [{run: pnpm test}]}}\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  writeFileSync(join(root, 'package.json'), '{"packageManager":"pnpm@10.11.0","scripts":{"test":"vitest run"}}');
  assert.equal(canonicalHammerValidation(root, ['src/example.ts']), null);
});

test('legacy canonical validation grants CI authority for Git discovery failures only with declared contexts', t => {
  const root = scratch(t);
  writeFileSync(join(root, '.nvmrc'), `${process.version}\n`);
  const env = { ...strictFixtureEnv(root, 'adversarial-review'),
    HQ_LAUNCH_REQUEST_ID: 'lrq_synthetic-git-failure', HQ_WORKER_RUN_ID: 'wrun_synthetic-git-failure' };
  for (const args of [
    ['init', '--quiet'],
    ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.test',
      '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'fixture'],
  ]) {
    const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
  }
  writeFileSync(join(root, '.git/info/exclude'), '/*\n');
  const progress = join(root, 'dispatch', env.HQ_LAUNCH_REQUEST_ID, 'hammer-progress', env.HQ_WORKER_RUN_ID);
  const cases = [
    { reviewedSha: undefined, phase: 'canonical-validation-deferred', message: 'candidate can publish' },
    { reviewedSha: 'missing-reviewed-sha', phase: 'canonical-validation-deferred', message: 'candidate can publish' },
    { reviewedSha: 'missing-reviewed-sha', phase: 'local-battery-skipped-github-required-gate-authoritative',
      message: 'wait for exact-head GitHub checks', contexts: true },
  ];
  for (const { reviewedSha, phase, message, contexts } of cases) {
    if (contexts) {
      writeFileSync(env.AGENT_OS_CONFIG_PATH, `version: 1
github:
  org: synthetic
roles:
  adversarial:
    merge_authority:
      required_check_contexts_by_repository:
        - repository: ${env.HAM_REPO}
          contexts: [repo-guards]
`);
    }
    const result = spawnSync(process.execPath, [new URL('../bin/hammer-validate.mjs', import.meta.url).pathname,
      '--', process.execPath, '-e', 'throw new Error("legacy command must not execute")'],
    { cwd: root, env: { ...env, ...(reviewedSha ? { HAM_REVIEWED_SHA: reviewedSha } : {}) },
      encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stderr.includes(`${phase}; ${message}`), result.stderr);
    assert.doesNotMatch(result.stderr, /Command failed|Error:|scratch retained/);
    assert.equal(JSON.parse(readFileSync(join(progress, 'last-phase.json'))).reason, phase);
    for (const receipt of ['validation-passed', 'validation-failed', 'terminal-stop']) {
      assert.equal(existsSync(join(progress, `${receipt}.json`)), false, receipt);
    }
  }
});

test('canonical selection resolves helper and source importers relative to each test directory', t => {
  const root = scratch(t);
  mkdirSync(join(root, 'test/adapters'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"name":"adversarial-review"}');
  writeFileSync(join(root, 'test/helper-user.test.mjs'), "import './helpers/shared-fixture.mjs';");
  writeFileSync(join(root, 'test/adapters/helper-user.test.mjs'), "import '../helpers/shared-fixture.mjs';");
  writeFileSync(join(root, 'test/adapters/local-helper-user.test.mjs'), "import './helpers/local-fixture.mjs';");
  writeFileSync(join(root, 'test/adapters/source-user.test.mjs'), "import '../../src/shared.mjs';");
  writeFileSync(join(root, 'test/unrelated.test.mjs'), '');
  for (const [changed, expected] of [
    ['test/helpers/shared-fixture.mjs', ['test/helper-user.test.mjs', 'test/adapters/helper-user.test.mjs']],
    ['test/adapters/helpers/local-fixture.mjs', ['test/adapters/local-helper-user.test.mjs']],
    ['src/shared.mjs', ['test/adapters/source-user.test.mjs']],
  ]) {
    assert.deepEqual(canonicalHammerValidation(root, [changed]),
      { command: process.execPath, args: ['test/run-tests.mjs', ...expected], selectedTestFiles: expected.length }, changed);
  }
});

test('harness refunds preserve all attempt budgets and dedupe, beyond the surfacing attempt (INCONCLUSIVERETRY-01b)', async t => {
  const root = scratch(t), identity = { repo: 'synthetic/repo', prNumber: 1 };
  let pages = 0;
  for (let index = 0; index < 5; index++) {
    const launchRequestId = `lrq_synthetic-${index}`;
    recordHammerRetryDispatch(root, identity, { jobKey: head, headSha: head, launchRequestId });
    const result = refundCloserSelfError(root, identity, { jobKey: head, headSha: head, launchRequestId });
    assert.equal(result.refunded, true, 'a harness fault never spends adjudication budget');
    assert.equal(refundCloserSelfError(root, identity, { jobKey: head, headSha: head, launchRequestId }).reason, 'already-refunded');
    const ledger = readHammerRetryCapLedger(root, identity);
    for (const key of ['attemptCount', 'targetAttemptCount', 'lifetimeAttemptCount']) assert.equal(ledger[key], 0, key);
  }
  for (let poll = 0; poll < 3; poll++) {
    await observeClosureWait({ rootDir: root, ...identity, headSha: head, reason: 'synthetic harness faults',
      waitClass: 'closer-inconclusive', immediate: true, pageImpl: async () => { pages++; } });
  }
  assert.equal(pages, 1);
  assert.equal(refundCloserSelfError(root, identity, { jobKey: head, headSha: head, launchRequestId: 'lrq_extra' }).reason, 'no-unrefunded-charge');
  assert.equal(refundCloserSelfError(root, identity, { jobKey: 'other', headSha: head, launchRequestId: 'lrq_extra' }).reason, 'identity-mismatch');
  recordHammerRetryDispatch(root, identity, {
    jobKey: 'b'.repeat(40), headSha: 'b'.repeat(40), launchRequestId: 'lrq_synthetic-new-series',
  });
  assert.equal(readHammerRetryCapLedger(root, identity).selfErrorRefunds[head].length, 5,
    'a new review/head keeps the old head refund receipts');
});
