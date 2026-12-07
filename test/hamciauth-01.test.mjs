// HAMCIAUTH-01: a hammer whose local validation is UNKNOWN for a timeout or
// load stop, with no local failure observed, a clean committed head and
// declared required contexts, hands validation authority to the exact-head
// required GitHub checks. That holds under the HAM controller and with partial
// coverage. It publishes instead of parking for an operator. Merge gates are
// unchanged. Synthetic repositories, launches and checks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  UNKNOWN_CONTEXTS_NOT_GREEN, finalizedUnknownDefersToCi, hasCompletedUnknownValidationEvidence, recordedUnknownDefersToCi,
  unknownDefersToCi, unknownValidationCiGate,
} from '../src/ama/local-validation-unknown.mjs';

const REPO = 'example/alpha';
const REMOTE = 'b'.repeat(40);
const LAUNCH = 'lrq_fixture-hamciauth';
const CONTEXTS = ['repo-guards'];
const pass = name => ({ name, status: 'run', result: 'pass' });
// Two of five selected checks finished and passed before the absolute timeout.
const PARTIAL = { selectedCheckCount: 5, checks: [pass('first'), pass('second')] };
const run = (name, conclusion = 'SUCCESS') => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });

test('the rule: partial coverage with no failure on a clean head defers to declared CI', () => {
  const base = { reason: 'absolute-timeout', requiredContexts: CONTEXTS, checks: PARTIAL.checks, cleanCheckout: true };
  assert.equal(unknownDefersToCi(base).ciAuthoritative, true);
  for (const reason of ['no-progress-timeout', 'child-check-timeout', 'external-timeout:SIGALRM',
    'validation-budget-exceeded', 'validation-killed', 'node-pin-unavailable']) {
    assert.equal(unknownDefersToCi({ ...base, reason }).ciAuthoritative, true, reason);
  }
  assert.equal(unknownDefersToCi({ ...base, localFailureObserved: true }).reason, 'local-failure-observed');
  assert.equal(unknownDefersToCi({ ...base, checks: [...PARTIAL.checks, { name: 'third', result: 'fail' }] }).reason,
    'local-failure-observed');
  assert.equal(unknownDefersToCi({ ...base, checks: [{ name: 'interrupted check', failure: { tests: ['fixture'] } }] }).reason,
    'local-failure-observed');
  assert.equal(unknownDefersToCi({ ...base, requiredContexts: [] }).ciAuthoritative, false);
  assert.deepEqual(unknownDefersToCi({ ...base, forPublication: true, requiredContexts: [] }),
    { ciAuthoritative: false, publishable: true, requiredContexts: [] });
  assert.equal(unknownDefersToCi({ ...base, forPublication: true, requiredContexts: [], cleanCheckout: false }).publishable, false);
  assert.equal(unknownDefersToCi({ ...base, cleanCheckout: false }).reason, 'checkout-not-clean-at-head');
  for (const reason of ['canceled:SIGTERM', 'node-pin-undeclared']) {
    assert.equal(unknownDefersToCi({ ...base, reason }).ciAuthoritative, false, reason);
  }
  const receipt = { validation: 'unknown', reason: 'absolute-timeout', ciAuthoritative: true, cleanup: 'finished',
    coverageComplete: false, cleanCheckout: true, localFailureObserved: false };
  assert.equal(hasCompletedUnknownValidationEvidence(receipt), true);
  assert.equal(hasCompletedUnknownValidationEvidence({ ...receipt, requiredContexts: [] }), false);
  assert.equal(recordedUnknownDefersToCi(receipt, CONTEXTS), true);
  assert.equal(recordedUnknownDefersToCi({ ...receipt, cleanCheckout: undefined }, CONTEXTS), false);
  assert.equal(recordedUnknownDefersToCi({ ...receipt, cleanup: 'controller-owned' }, CONTEXTS), false);
  assert.equal(recordedUnknownDefersToCi({ ...receipt, localFailureObserved: true }, CONTEXTS), false);
});

// ---- bin/hammer-validate.mjs, with only the process boundary replaced ----

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;
const validatorHref = new URL('../bin/hammer-validate.mjs', import.meta.url).href;

function fixture(t, { declared = true, clean = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hamciauth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  mkdirSync(join(root, 'scripts/ci-mirror'), { recursive: true });
  writeFileSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'), '');
  writeFileSync(join(root, 'example.py'), 'value = 1\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--no-verify', '-qm', 'Synthetic remediation');
  // Run artifacts sit in the checkout root; keep them out of `git status`.
  writeFileSync(join(root, '.git/info/exclude'), '/*\n');
  if (!clean) writeFileSync(join(root, 'example.py'), 'value = 2\n');
  mkdirSync(join(root, 'cfg'));
  const config = join(root, 'cfg', 'config.yaml');
  writeFileSync(config, `version: 1\ngithub:\n  org: example\n` + (declared
    ? `roles:\n  adversarial:\n    merge_authority:\n      required_check_contexts_by_repository:\n        - repository: ${REPO}\n          contexts: [repo-guards]\n`
    : ''));
  const controllerRecord = join(root, `controller-${randomUUID()}.json`);
  return { root, head: git('rev-parse', 'HEAD'), config, controllerRecord };
}

function baseEnv({ root, head, config, remoteHead = REMOTE }) {
  const env = { ...process.env, HAM_RUN_DIR: root, HAM_LOCAL_VALIDATION_CI_DEDUP: '0', HAM_CLOSE_VALIDATION_HEAD: head,
    HAM_HQ_ROOT: root, HAM_REPO: REPO, HAM_PR_NUMBER: '42', HAM_TARGET_REMEDIATION_SHA: remoteHead,
    HQ_LAUNCH_REQUEST_ID: LAUNCH, AGENT_OS_CONFIG_PATH: config, TMPDIR: root,
    HAM_HELPER_FAILURE_FILE: join(root, 'early-failure') };
  for (const key of ['LAUNCH_REQUEST_ID', 'AGENT_OS_WORKER_LRQ_ID', 'HQ_WORKER_RUN_ID', 'HAM_CONTROLLER_RECORD',
    'HAM_CLOSE_VALIDATION_REMOTE_HEAD', 'HAM_CLOSE_VALIDATION_RECEIPT']) delete env[key];
  return env;
}

// scenario: { rows?, output?, stop?: [reason, status], exit, cleanup?, runnerUnavailable? }
function runValidator(repo, scenario, { args = ['--canonical', '--', 'example.py'], controlled = false, extraEnv = {} } = {}) {
  const env = { ...baseEnv(repo), ...extraEnv };
  if (controlled) {
    env.HAM_CONTROLLER_RECORD = repo.controllerRecord;
    env.HAM_CLOSE_VALIDATION_RECEIPT = join(repo.root, 'validation.json');
  }
  const calls = join(repo.root, 'battery-calls');
  const runner = `
    import { appendFileSync, writeFileSync } from 'node:fs';
    export async function runBounded(_command, _args, options) {
      appendFileSync(${JSON.stringify(calls)}, 'run\\n');
      const scenario = ${JSON.stringify(scenario)};
      // The mirror wrapper's argv: [wrapper, coverage plan, check receipt, ...].
      const receipt = _args[2];
      if (scenario.rows) writeFileSync(receipt, JSON.stringify({ head: ${JSON.stringify(repo.head)},
        selectedCheckCount: scenario.rows.selectedCheckCount, checks: scenario.rows.checks }));
      if (scenario.output) options.observeOutput(scenario.output);
      if (scenario.stop) options.observeStop(...scenario.stop);
      if (scenario.exitAtStop) process.exit(scenario.exit);
      if (scenario.teardownOutput) {
        writeFileSync('example.py', 'value = 3\\n');
        for (const chunk of scenario.teardownOutput) options.observeOutput(chunk);
      }
      options.observeCleanup?.({ cleanup: scenario.cleanup || 'finished' });
      return scenario.exit;
    }`;
  const loader = join(repo.root, 'loader.mjs');
  writeFileSync(loader, `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (context.parentURL !== ${JSON.stringify(validatorHref)}) return next(specifier, context);
      if (${Boolean(scenario.runnerUnavailable)} && specifier === '../src/ama/hammer-canonical-validation.mjs') {
        const source = ${JSON.stringify(
          `export * from ${JSON.stringify(new URL('../src/ama/hammer-canonical-validation.mjs', import.meta.url).href)};
          export const canonicalHammerValidation = () => null;`,
        )};
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
      }
      if (specifier === '../src/ama/bounded-command.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(runner)}) };
      }
      return next(specifier, context);
    } });
  `);
  const result = spawnSync(process.execPath, ['--import', loader, validator, ...args], {
    cwd: repo.root, encoding: 'utf8', timeout: 30_000, env });
  assert.ifError(result.error);
  return { ...result, batteries: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0 };
}

const deferralOf = ({ root, head }) => {
  const path = join(root, `validation-deferred-${head}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};

test('an unavailable Node pin permits publication on a clean exact head and requires declared CI for merge', t => {
  for (const options of [{}, { clean: false }, { declared: false }, { mismatch: true }]) {
    const repo = fixture(t, options);
    writeFileSync(repo.config, readFileSync(repo.config, 'utf8').replace(`repository: ${REPO}`, 'repository: example/agent-os'));
    writeFileSync(join(repo.root, '.nvmrc'), '99.99.99\n');
    execFileSync('git', ['add', '-f', '.nvmrc'], { cwd: repo.root });
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--no-verify', '-qm', 'Synthetic runtime bump'], { cwd: repo.root });
    repo.head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.root, encoding: 'utf8' }).trim();
    const extraEnv = { HAM_REPO: 'example/agent-os',
      ...(options.mismatch ? { HAM_CLOSE_VALIDATION_HEAD: REMOTE } : {}) };
    const result = runValidator(repo, { exit: 0 }, { extraEnv });
    const canPublish = options.clean !== false && !options.mismatch;
    const contexts = options.declared === false ? [] : CONTEXTS;
    assert.equal(result.status, canPublish ? 0 : 75, result.stderr);
    assert.equal(result.batteries, 0);
    const recorded = deferralOf(repo);
    if (!canPublish) {
      assert.equal(recorded, null, 'an unbound run leaves no exact-head deferral');
    } else {
      assert.equal(recorded.publishable, true);
      assert.equal(recorded.ciAuthoritative, contexts.length > 0);
      assert.equal(recorded.reason, 'node-pin-unavailable');
      assert.deepEqual(recorded.requiredContexts, contexts);
      assert.equal(recorded.coverageComplete, false);
      assert.equal(recorded.cleanup, 'finished');
      const evidence = JSON.parse(readFileSync(recorded.localValidationReceipt, 'utf8'));
      assert.equal(evidence.validation, 'unknown');
      assert.equal(evidence.checks[0].result, 'inconclusive');
      assert.equal(finalizedUnknownDefersToCi(repo.root, repo.head, recorded, contexts), contexts.length > 0);
      const queue = runValidator(repo, { exit: 1 }, { args: ['--queue-validation-result', repo.head], extraEnv });
      assert.equal(queue.status, contexts.length ? 0 : 75, queue.stderr);
      assert.equal(queue.batteries, 0);

      writeFileSync(join(repo.root, 'example.py'), 'value = 2\n');
      const dirty = runValidator(repo, { exit: 0 }, { extraEnv: { ...extraEnv, HAM_CLOSE_VALIDATION_HEAD: '' } });
      assert.equal(dirty.status, 75, dirty.stderr);
      assert.equal(dirty.batteries, 0);
      assert.deepEqual(deferralOf(repo), recorded);
    }
  }
});

test('controller runtime gap retains UNKNOWN until its round drains, then reuses evidence without a battery', async t => {
  const repo = fixture(t);
  writeFileSync(join(repo.root, '.nvmrc'), '99.99.99\n');
  writeFileSync(repo.config, readFileSync(repo.config, 'utf8').replace(`repository: ${REPO}`, 'repository: example/agent-os'));
  execFileSync('git', ['add', '-f', '.nvmrc'], { cwd: repo.root });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--no-verify', '-qm', 'Synthetic runtime bump'], { cwd: repo.root });
  repo.head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.root, encoding: 'utf8' }).trim();
  const extraEnv = { HAM_REPO: 'example/agent-os' };
  const stopped = runValidator(repo, { exit: 0 }, { controlled: true, extraEnv });
  assert.equal(stopped.status, 75, stopped.stderr);
  assert.equal(stopped.batteries, 0);
  assert.equal(deferralOf(repo).ciAuthoritative, false);
  assert.equal(deferralOf(repo).cleanup, 'controller-owned');
  await drainController(repo, { reason: 'shell-exited' });
  const resumed = runValidator(repo, { exit: 1 }, { args: ['--check-deferred'], extraEnv });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.batteries, 0);
  assert.equal(finalizedUnknownDefersToCi(repo.root, repo.head, deferralOf(repo), CONTEXTS), true);
});

test('non-canonical pytest skips an unrelated tooling Node declaration', t => {
  const repo = fixture(t);
  writeFileSync(join(repo.root, 'package.json'), '{invalid');
  const result = runValidator(repo, { exit: 0 }, { args: ['--pytest', '--', 'example.py'] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.batteries, 1);
  assert.doesNotMatch(result.stderr, /node-pin/);
  const missingIdentity = runValidator(repo, { exit: 0 }, { args: ['--pytest', '--', 'example.py'],
    controlled: true, extraEnv: { HAM_REPO: '' } });
  assert.equal(missingIdentity.status, 80, missingIdentity.stderr);
  assert.equal(missingIdentity.batteries, result.batteries, 'missing controller identity starts no additional battery');
  assert.match(missingIdentity.stderr, /requires HAM_REPO owner\/name/);
});

// The owning controller stops the round, drains its group, then retains the
// source commit and final check receipt, as hammer-controller.mjs does.
async function drainController(repo, { drained = true, reason = 'validation-stopped',
  leaseCleanup = { released: false, reason: 'no-acquisition-receipt' } } = {}) {
  const record = { schemaVersion: 1, launchRequestId: LAUNCH, state: drained ? 'quiescent' : 'cleanup-unconfirmed',
    reason, drained, leaseCleanup };
  writeFileSync(repo.controllerRecord, JSON.stringify(record));
}

test('standalone edits neither create nor reuse committed validation failures', t => {
  const repo = fixture(t, { clean: false });
  const extraEnv = { HAM_CLOSE_VALIDATION_HEAD: '' };
  const dirtyFailure = runValidator(repo, { exit: 42 }, { extraEnv });
  assert.equal(dirtyFailure.status, 1, dirtyFailure.stderr);
  assert.equal(deferralOf(repo), null);
  assert.equal(existsSync(join(repo.root, 'early-failure')), false);

  const file = join(repo.root, 'example.py');
  writeFileSync(file, 'value = 1\n');
  const cleanPass = runValidator(repo, { exit: 0 }, { extraEnv });
  assert.equal(cleanPass.status, 0, cleanPass.stderr);
  assert.equal(cleanPass.batteries, 2, 'reverting the edits reruns validation at the same head');
  assert.equal(runValidator(repo, { exit: 42 }, { extraEnv }).status, 1);
  const committedFailure = deferralOf(repo);
  assert.equal(committedFailure.localFailureObserved, true);

  writeFileSync(file, 'value = 3\n');
  const dirtyPass = runValidator(repo, { exit: 0 }, { extraEnv });
  assert.equal(dirtyPass.status, 0, dirtyPass.stderr);
  assert.equal(dirtyPass.batteries, 4, 'uncommitted changes run their own validation');
  assert.deepEqual(deferralOf(repo), committedFailure);
});

test('a dirty standalone socket deferral returns 75 and preserves the committed receipt', t => {
  const repo = fixture(t);
  const extraEnv = { HAM_CLOSE_VALIDATION_HEAD: '' };
  const socket = { rows: { checks: [{ name: 'socket', result: 'fail', socketPathFault: true }] }, exit: 42 };
  const first = runValidator(repo, socket, { extraEnv });
  assert.equal(first.status, 0, first.stderr);
  const committed = deferralOf(repo);
  assert.equal(committed.ciAuthoritative, true);

  writeFileSync(join(repo.root, 'example.py'), 'value = 2\n');
  const dirty = runValidator(repo, socket, { extraEnv });
  assert.equal(dirty.status, 75, dirty.stderr);
  assert.equal(dirty.batteries, 2);
  assert.deepEqual(deferralOf(repo), committed);
});

test('a failure during teardown invalidates an owned deferral even if the check dirties the checkout', t => {
  const repo = fixture(t);
  const stopped = runValidator(repo, { rows: PARTIAL, stop: ['absolute-timeout', 124], exit: 124,
    teardownOutput: ['not ok 1 - teardown failure\n', 'trailing assertion details\n'] });
  assert.equal(stopped.status, 1, stopped.stderr);
  const recorded = deferralOf(repo);
  assert.equal(recorded.cleanCheckout, false);
  assert.equal(recorded.localFailureObserved, true);
  assert.equal(recorded.ciAuthoritative, false);
  assert.deepEqual(recorded.failure.tests, ['teardown failure']);
  assert.match(recorded.failure.outputTail, /trailing assertion details/);

  writeFileSync(join(repo.root, 'example.py'), 'value = 1\n');
  const check = runValidator(repo, { exit: 0 }, { args: ['--check-deferred'] });
  assert.equal(check.status, 1, check.stderr);
  assert.equal(check.batteries, 1);
});

test('a controller stop retains TAP evidence even when the runner exits before teardown', t => {
  const repo = fixture(t);
  const stopped = runValidator(repo, {
    rows: PARTIAL, output: 'not ok 1 - failure before stop\n',
    stop: ['absolute-timeout', 124], exit: 124, exitAtStop: true,
  }, { controlled: true });
  assert.equal(stopped.status, 124, stopped.stderr);
  const recorded = deferralOf(repo);
  assert.equal(recorded.localFailureObserved, true);
  assert.equal(recorded.publishable, false);
  assert.deepEqual(recorded.failure.tests, ['failure before stop']);
});

test('successful runner output alone cannot create a committed validation failure', t => {
  const repo = fixture(t);
  const output = 'not ok 1 - expected failure # TODO\n';
  const pass = runValidator(repo, { output, rows: PARTIAL, exit: 0 });
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(deferralOf(repo), null);
  assert.equal(existsSync(join(repo.root, 'early-failure')), false);
});

test('controller + absolute timeout after 2 of 5 passing checks => re-judged after drain, publishes to exact-head CI', async t => {
  const repo = fixture(t);
  const stopped = runValidator(repo, { rows: PARTIAL, stop: ['absolute-timeout', 124], exit: 124,
    cleanup: 'controller-owned' }, { controlled: true });
  assert.notEqual(stopped.status, 0, 'the stopped validator itself claims nothing');
  const recorded = deferralOf(repo);
  assert.equal(recorded.reason, 'absolute-timeout');
  assert.equal(recorded.cleanCheckout, true);
  assert.equal(recorded.localFailureObserved, false);
  assert.equal(recorded.ciAuthoritative, false, 'cleanup is still controller-owned');
  assert.equal(existsSync(join(repo.root, 'early-failure')), false,
    'no early terminal audit while the close can still continue to CI');
  // Before drain, the close command does not continue.
  const undrained = runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] });
  assert.equal(undrained.status, 75, undrained.stderr);

  await drainController(repo);
  const check = runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stderr, /local-validation-unknown-github-required-gate-authoritative/);
  assert.equal(check.batteries, 1, 'the UNKNOWN is reused, never re-run');
  const receipt = deferralOf(repo);
  assert.equal(receipt.ciAuthoritative, true);
  assert.equal(receipt.cleanup, 'finished');
  assert.equal(receipt.coverageComplete, false, 'partial coverage is recorded honestly');
  assert.equal(receipt.localValidationReceipt, join(repo.root, 'validation.json'));
  // The next close round reuses the receipt rather than validating again.
  const reused = runValidator(repo, { exit: 1 }, { controlled: true });
  assert.equal(reused.status, 0, reused.stderr);
  assert.equal(reused.batteries, 1);

  // Merge gates are unchanged: only green exact-head declared contexts pass.
  assert.equal(recordedUnknownDefersToCi(receipt, CONTEXTS), true);
  assert.deepEqual(unknownValidationCiGate({ checks: [run('repo-guards')], requiredContexts: CONTEXTS }),
    { ok: true, conclusion: 'SUCCESS' });
  assert.equal(unknownValidationCiGate({ checks: [run('repo-guards', 'FAILURE')], requiredContexts: CONTEXTS }).reason,
    UNKNOWN_CONTEXTS_NOT_GREEN);
  assert.equal(unknownValidationCiGate({ checks: [run('lint')], requiredContexts: CONTEXTS }).ok, false,
    'an absent declared context is pending, never green');
});

test('standalone hammer: timeout with partial coverage on a clean committed head continues to CI', t => {
  const repo = fixture(t);
  const result = runValidator(repo, { rows: PARTIAL, stop: ['absolute-timeout', 124], exit: 124 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /local-validation-unknown-github-required-gate-authoritative/);
  const receipt = deferralOf(repo);
  assert.equal(receipt.ciAuthoritative, true);
  assert.equal(receipt.coverageComplete, false);
});

for (const exit of [75, 137]) {
  for (const [drained, cleanup] of [[false, 'unconfirmed'], [true, 'finished']]) {
    test(`controller: shell exit ${exit} with ${cleanup} cleanup promotes a deferred receipt`, async t => {
      const repo = fixture(t);
      const stopped = runValidator(repo, { rows: PARTIAL, exit, cleanup: 'controller-owned' }, { controlled: true });
      assert.equal(stopped.status, 75, stopped.stderr);
      const check = () => runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] });
      assert.equal(check().status, 75);
      assert.equal(deferralOf(repo).cleanup, 'controller-owned');
      await drainController(repo, { drained, reason: 'shell-exited' });
      const resumed = check();
      assert.equal(resumed.status, 0, resumed.stderr);
      assert.equal(resumed.batteries, stopped.batteries, 'the deferred check starts no battery');
      assert.equal(deferralOf(repo).cleanup, cleanup);
    });
  }
}

test('a drained shell exit can reuse controller-owned evidence for a socket-path fault', async t => {
  const repo = fixture(t);
  const stopped = runValidator(repo, {
    rows: { checks: [{ name: 'socket', result: 'fail', socketPathFault: true }] },
    exit: 42,
    cleanup: 'controller-owned',
  }, { controlled: true });
  assert.equal(stopped.status, 75, stopped.stderr);
  assert.equal(deferralOf(repo).reason, 'harness-fault:socket-path');
  assert.equal(deferralOf(repo).cleanup, 'controller-owned');
  const check = () => runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] });
  await drainController(repo, { reason: 'shell-exited', leaseCleanup: { released: false, reason: 'lease-cleanup-failed' } });
  assert.equal(check().status, 75);
  await drainController(repo, { reason: 'shell-exited' });
  const resumed = check();
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.batteries, 1);
  assert.equal(deferralOf(repo).cleanup, 'finished');
});

test('a missing runner leaves a finished deferral without launching a battery', t => {
  const repo = fixture(t);
  const result = runValidator(repo, { runnerUnavailable: true }, { controlled: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.batteries, 0);
  assert.equal(deferralOf(repo).reason, 'canonical-mirror-environment-unavailable');
  assert.equal(deferralOf(repo).cleanup, 'finished');
});

test('controller: unreadable final validation evidence keeps a drained receipt deferred', async t => {
  const repo = fixture(t);
  const stopped = runValidator(repo, { rows: PARTIAL, stop: ['absolute-timeout', 124], exit: 124, cleanup: 'controller-owned' },
    { controlled: true });
  assert.equal(stopped.status, 75, stopped.stderr);
  const recorded = deferralOf(repo);
  assert.equal(recorded.cleanup, 'controller-owned');

  await drainController(repo);
  const validEvidence = readFileSync(recorded.localValidationReceipt);
  const checkDeferred = () => runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] });
  writeFileSync(recorded.localValidationReceipt, '{\n');
  const resumed = checkDeferred();
  assert.equal(resumed.status, 75, resumed.stderr);
  assert.equal(resumed.batteries, stopped.batteries, 'the deferred check starts no battery');
  assert.deepEqual(deferralOf(repo), recorded, 'the unreadable evidence leaves the receipt unpromoted');

  writeFileSync(recorded.localValidationReceipt, validEvidence);
  const restored = checkDeferred();
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(restored.batteries, stopped.batteries, 'restored evidence is reused without a battery');
  assert.equal(deferralOf(repo).cleanup, 'finished');
  assert.equal(deferralOf(repo).ciAuthoritative, true);
});

test('close, queue and merge evidence require the final exact-head check receipt for a new UNKNOWN', async t => {
  const repo = fixture(t);
  runValidator(repo, { rows: PARTIAL, stop: ['absolute-timeout', 124], exit: 124, cleanup: 'controller-owned' },
    { controlled: true });
  await drainController(repo);
  const checkClose = () => runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] });
  const checkQueue = () => runValidator(repo, { exit: 1 }, { args: ['--queue-validation-result', repo.head] });
  assert.equal(checkClose().status, 0);
  assert.equal(checkQueue().stdout.trim(), 'unknown');
  const recorded = deferralOf(repo);
  const receiptPath = recorded.localValidationReceipt;
  const checkMergeEvidence = () => finalizedUnknownDefersToCi(repo.root, repo.head, recorded, CONTEXTS);
  assert.equal(checkMergeEvidence(), true);
  rmSync(receiptPath);
  assert.equal(checkMergeEvidence(), false);
  assert.equal(checkClose().status, 75);
  assert.equal(checkQueue().status, 75);
  writeFileSync(receiptPath, JSON.stringify({ head: REMOTE, checks: PARTIAL.checks }));
  assert.equal(checkClose().status, 75);
  assert.equal(checkQueue().status, 75);
  writeFileSync(receiptPath, JSON.stringify({ head: repo.head, checks: [{ result: 'fail' }] }));
  assert.equal(checkMergeEvidence(), false);
  assert.equal(checkClose().status, 1);
  assert.equal(checkQueue().status, 75);
});

test('controller: any observed local failure keeps the head blocked', async t => {
  const repo = fixture(t);
  const rows = { selectedCheckCount: 5, checks: [pass('first'), { name: 'second', status: 'failed', result: 'fail' }] };
  const stopped = runValidator(repo, { rows, stop: ['absolute-timeout', 124], exit: 124, cleanup: 'controller-owned' },
    { controlled: true });
  assert.notEqual(stopped.status, 0);
  assert.equal(deferralOf(repo).localFailureObserved, true);
  await drainController(repo);
  assert.equal(runValidator(repo, { exit: 1 }, { args: ['--check-deferred'] }).status, 1);
  assert.equal(deferralOf(repo).ciAuthoritative, false);
});
