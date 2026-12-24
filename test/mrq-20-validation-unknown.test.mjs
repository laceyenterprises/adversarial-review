// MRQ-20: a host-local validation that times out, is killed for load or is
// denied process inspection is UNKNOWN. UNKNOWN never blocks a merge whose
// exact head's declared required contexts are green, never passes when they
// are red, pending, absent or undeclared, and a genuine local failure still
// blocks. Synthetic repositories and checks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config-loader.mjs';
import { classifyCheckRollup } from '../src/checks-summary.mjs';
import { evaluateMergeEligibility } from '../src/ama/merge-eligibility.mjs';
import { resolveRepositoryRequiredCheckContexts, resolveRequiredCheckContextsFromCfg }
  from '../src/ama/required-check-contexts.mjs';
import {
  UNKNOWN_CONTEXTS_NOT_GREEN, UNKNOWN_CONTEXTS_UNDECLARED, recordedUnknownDefersToCi,
  readDeferredValidationChecks, unknownValidationCiGate, unknownValidationDeferral,
} from '../src/ama/local-validation-unknown.mjs';
import { classifyQueueChecks, resolveQueueRequiredSet } from '../src/finalization/queue-check-reader.mjs';
import { queueLocalValidationUnknown, validateQueueHandoff } from '../src/finalization/queue-handoff.mjs';
import { queueHandoffFixture } from './helpers/queue-handoff-fixture.mjs';

const REPO = 'example/alpha';
const OTHER = 'example/beta';
const HEAD = 'a'.repeat(40);
const cfg = { requiredCheckContexts: [],
  requiredCheckContextsByRepository: [{ repository: REPO, contexts: ['repo-guards'] }] };
const run = (name, conclusion = 'SUCCESS') => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });
const green = [run('repo-guards'), run('lint')];

test('deferred check receipts handle absent evidence and normalize unreadable payloads', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mrq20-receipt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const recorded of [null, undefined, {}]) {
    assert.equal(readDeferredValidationChecks(dir, HEAD, recorded), null);
  }
  const recorded = { localValidationReceipt: join(dir, 'checks.json') };
  assert.equal(readDeferredValidationChecks(dir, HEAD, recorded), null);
  for (const payload of ['{', 'null', '{}', JSON.stringify({ head: HEAD, checks: [null] })]) {
    writeFileSync(recorded.localValidationReceipt, payload);
    assert.throws(() => readDeferredValidationChecks(dir, HEAD, recorded), /^Error: invalid validation receipt$/);
  }
  const evidence = { head: HEAD, checks: [{ result: 'pass' }] };
  writeFileSync(recorded.localValidationReceipt, JSON.stringify(evidence));
  assert.deepEqual(readDeferredValidationChecks(dir, HEAD, recorded), evidence);
  assert.deepEqual(readDeferredValidationChecks(dir, HEAD, { localValidationReceipt: 'checks.json' }), evidence);
  assert.throws(() => readDeferredValidationChecks(dir, 'b'.repeat(40), recorded), /invalid validation receipt/);
  assert.throws(() => readDeferredValidationChecks(dir, HEAD,
    { localValidationReceipt: join(dir, '..', 'checks.json') }), /invalid validation receipt path/);
  assert.throws(() => readDeferredValidationChecks(dir, HEAD,
    { localValidationReceipt: '../checks.json' }), /invalid validation receipt path/);
  const unreadable = join(dir, 'directory');
  mkdirSync(unreadable);
  assert.throws(() => readDeferredValidationChecks(dir, HEAD,
    { localValidationReceipt: unreadable }), /^Error: invalid validation receipt$/);
});

test('repository-scoped contexts bind to one repository and keep global callers unchanged', () => {
  assert.deepEqual(resolveRequiredCheckContextsFromCfg(cfg, { repository: REPO }), ['repo-guards']);
  assert.deepEqual(resolveRequiredCheckContextsFromCfg(cfg, { repository: 'Example/Alpha' }), ['repo-guards']);
  assert.deepEqual(resolveRequiredCheckContextsFromCfg(cfg, { repository: OTHER }), []);
  // No repository: exactly the pre-MRQ-20 global list.
  assert.deepEqual(resolveRequiredCheckContextsFromCfg(cfg), []);
  const both = { requiredCheckContexts: ['unit'], requiredCheckContextsByRepository: cfg.requiredCheckContextsByRepository };
  assert.deepEqual(resolveRequiredCheckContextsFromCfg(both, { repository: REPO }), ['unit', 'repo-guards']);
  assert.deepEqual(resolveRequiredCheckContextsFromCfg(both, { repository: OTHER }), ['unit']);
  assert.deepEqual(resolveRepositoryRequiredCheckContexts({ requiredCheckContextsByRepository: 'bad' }, REPO), []);
});

test('the config loader round-trips repository-scoped required contexts and rejects malformed entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mrq20-config-'));
  try {
    const top = join(dir, 'config.yaml');
    writeFileSync(top, 'version: 1\n');
    assert.deepEqual(loadConfig({ topPath: top, env: {} }).getMergeAuthorityConfig().requiredCheckContextsByRepository, []);
    writeFileSync(top, `version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts_by_repository:\n        - repository: ${REPO}\n          contexts: [repo-guards]\n`);
    const loaded = loadConfig({ topPath: top, env: {} });
    assert.deepEqual(loaded.getMergeAuthorityConfig().requiredCheckContextsByRepository,
      [{ repository: REPO, contexts: ['repo-guards'] }]);
    assert.deepEqual(resolveRequiredCheckContextsFromCfg(loaded, { repository: REPO }), ['repo-guards']);
    for (const entry of ['        - repository: not-a-repo\n          contexts: [x]\n',
      `        - repository: ${REPO}\n          contexts: []\n`, '        - contexts: [x]\n']) {
      writeFileSync(top, `version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts_by_repository:\n${entry}`);
      assert.throws(() => loadConfig({ topPath: top, env: {} }), entry);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('timeout + green declared CI => eligible; timeout + red CI => blocked', () => {
  const requiredContexts = resolveRequiredCheckContextsFromCfg(cfg, { repository: REPO });
  assert.equal(unknownValidationDeferral({ reason: 'absolute-timeout', requiredContexts }).ciAuthoritative, true);
  assert.deepEqual(unknownValidationCiGate({ checks: green, requiredContexts }), { ok: true, conclusion: 'SUCCESS' });
  const red = unknownValidationCiGate({ checks: [run('repo-guards', 'FAILURE'), run('lint')], requiredContexts });
  assert.equal(red.ok, false);
  assert.equal(red.reason, UNKNOWN_CONTEXTS_NOT_GREEN);
  const pending = unknownValidationCiGate({ checks: [{ __typename: 'CheckRun', name: 'repo-guards', status: 'IN_PROGRESS' }], requiredContexts });
  assert.equal(pending.ok, false);
});

test('a declared-but-absent required context is not green', () => {
  const requiredContexts = ['repo-guards'];
  assert.equal(classifyCheckRollup([run('lint')], { requiredContexts }), 'PENDING');
  assert.equal(unknownValidationCiGate({ checks: [run('lint')], requiredContexts }).ok, false);
  const state = { verdict: 'settled-success', leaseHeld: true, mergeable: 'MERGEABLE', labels: [],
    branchProtectionRequired: false, candidateHead: HEAD, validatedHead: HEAD, requiredChecks: [run('lint')] };
  assert.equal(evaluateMergeEligibility(state).eligible, true, 'without a declaration the old shape still reads green');
  assert.deepEqual(evaluateMergeEligibility({ ...state, requiredCheckContexts: requiredContexts }).reasons, ['ci-not-green']);
});

test('UNKNOWN with no declared contexts, a real failure, or an ineligible stop never defers to CI', () => {
  assert.equal(unknownValidationCiGate({ checks: green, requiredContexts: [] }).reason, UNKNOWN_CONTEXTS_UNDECLARED);
  const contexts = ['repo-guards'];
  assert.equal(unknownValidationDeferral({ reason: 'absolute-timeout', requiredContexts: [] }).ciAuthoritative, false);
  assert.equal(unknownValidationDeferral({ reason: 'absolute-timeout', requiredContexts: contexts,
    localFailureObserved: true }).ciAuthoritative, false);
  for (const reason of ['canceled:SIGTERM', undefined]) {
    assert.equal(unknownValidationDeferral({ reason, requiredContexts: contexts }).ciAuthoritative, false, reason);
  }
  for (const reason of ['no-progress-timeout', 'child-check-timeout',
    'validation-budget-exceeded', 'validation-killed']) {
    assert.equal(unknownValidationDeferral({ reason, requiredContexts: contexts }).ciAuthoritative, true, reason);
  }
  const receipt = { validation: 'unknown', reason: 'absolute-timeout', ciAuthoritative: true,
    cleanup: 'finished', coverageComplete: true, localFailureObserved: false };
  assert.equal(recordedUnknownDefersToCi(receipt, contexts), true);
  assert.equal(recordedUnknownDefersToCi({ ...receipt, reason: 'process-inspection-unavailable' }, contexts), true);
  assert.equal(recordedUnknownDefersToCi(receipt, []), false);
  for (const ciAuthoritative of [false, undefined]) {
    assert.equal(recordedUnknownDefersToCi({ ...receipt, ciAuthoritative }, contexts), false);
  }
  assert.equal(recordedUnknownDefersToCi({ unreadable: true }, contexts), false);
});

// ---- bin/hammer-validate.mjs, with only the process boundary replaced ----

const validator = new URL('../bin/hammer-validate.mjs', import.meta.url).pathname;
const boundedHref = new URL('../bin/hammer-validate.mjs', import.meta.url).href;

function fixture(t, { declared = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mrq20-validate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts/ci-mirror'), { recursive: true });
  writeFileSync(join(root, 'scripts/ci-mirror/run-ci-mirror.py'), '');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--no-verify', '--allow-empty', '-qm', 'Synthetic validation');
  const config = join(root, 'cfg', 'config.yaml');
  mkdirSync(join(root, 'cfg'));
  writeFileSync(config, declared
    ? `version: 1\nroles:\n  adversarial:\n    merge_authority:\n      required_check_contexts_by_repository:\n        - repository: ${REPO}\n          contexts: [repo-guards]\n`
    : 'version: 1\n');
  writeFileSync(join(root, '.git/info/exclude'), '/*\n');
  return { root, head: git('rev-parse', 'HEAD'), config };
}

// scenario: { stop?: [reason, status], rows?: [...], output?: string, exit: number }
function runValidator({ root, head, config }, scenario, extraArgs = ['--canonical', '--', 'src/example.py'], envOverrides = {}) {
  const receipt = join(root, 'validation.json');
  const calls = join(root, 'battery-calls');
  const runner = `
    import { appendFileSync, writeFileSync } from 'node:fs';
    export async function runBounded(_command, _args, options) {
      appendFileSync(${JSON.stringify(calls)}, 'run\\n');
      const scenario = ${JSON.stringify(scenario)};
      if (scenario.rows) writeFileSync(process.env.HAM_CLOSE_VALIDATION_RECEIPT, JSON.stringify({ head: process.env.HAM_CLOSE_VALIDATION_HEAD, selectedCheckCount: scenario.rows.length, checks: scenario.rows }));
      if (scenario.output) options.observeOutput(scenario.output);
      if (scenario.createArtifact) writeFileSync(${JSON.stringify(join(root, 'validation-artifact'))}, 'output');
      if (scenario.concurrentReceipt) writeFileSync(${JSON.stringify(join(root, `validation-deferred-${head}.json`))},
        JSON.stringify(scenario.concurrentReceipt));
      if (scenario.stop) options.observeStop(...scenario.stop);
      options.observeCleanup?.({ cleanup: scenario.exit === 125 ? 'unconfirmed' : 'finished' });
      return scenario.exit;
    }`;
  const loader = join(root, 'loader.mjs');
  writeFileSync(loader, `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (context.parentURL === ${JSON.stringify(boundedHref)} && specifier === '../src/ama/bounded-command.mjs') {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(runner)}) };
      }
      return next(specifier, context);
    } });
  `);
  const env = { ...process.env, HAM_RUN_DIR: root, HAM_CLOSE_VALIDATION_RECEIPT: receipt,
    HAM_LOCAL_VALIDATION_CI_DEDUP: '0', HAM_CLOSE_VALIDATION_HEAD: head, HAM_HQ_ROOT: root, HAM_REPO: REPO, HAM_PR_NUMBER: '42',
    AGENT_OS_CONFIG_PATH: config, TMPDIR: root };
  for (const key of ['HQ_LAUNCH_REQUEST_ID', 'LAUNCH_REQUEST_ID', 'AGENT_OS_WORKER_LRQ_ID', 'HQ_WORKER_RUN_ID',
    'HAM_CONTROLLER_RECORD']) delete env[key];
  const result = spawnSync(process.execPath, ['--import', loader, validator, ...extraArgs], {
    cwd: root, encoding: 'utf8', timeout: 20_000, env: { ...env, ...envOverrides } });
  assert.ifError(result.error);
  return { ...result, batteries: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0 };
}

const deferralOf = ({ root, head }) => {
  const path = join(root, `validation-deferred-${head}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};

test('dirty canonical failures leave the committed head available for validation', t => {
  const repo = fixture(t);
  const source = join(repo.root, 'source.txt');
  const git = (...args) => execFileSync('git', args, { cwd: repo.root, encoding: 'utf8' }).trim();
  writeFileSync(source, 'committed\n');
  git('add', '-f', 'source.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--no-verify', '-qm', 'Track a validation input');
  repo.head = git('rev-parse', 'HEAD');
  writeFileSync(source, 'dirty\n');
  const failed = runValidator(repo, { output: 'not ok 1 - dirty failure\n', exit: 42 });
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(deferralOf(repo), null);
  const timedOut = runValidator(repo, { output: 'not ok 1 - interrupted dirty failure\n',
    stop: ['absolute-timeout', 124], exit: 124 });
  assert.equal(timedOut.status, 1, timedOut.stderr);
  assert.equal(deferralOf(repo), null);
  git('restore', 'source.txt');
  const passed = runValidator(repo, { exit: 0 });
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(passed.batteries, 3);

  assert.equal(runValidator(repo, { exit: 42 }).status, 1);
  const original = deferralOf(repo);
  assert.equal(original.localFailureObserved, true);
  writeFileSync(source, 'another dirty iteration\n');
  const local = runValidator(repo, { exit: 0 });
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.batteries, 5);
  assert.deepEqual(deferralOf(repo), original);
});

test('successful canonical validation ignores TAP failure text', t => {
  const repo = fixture(t);
  const result = runValidator(repo, { output: 'not ok 1 - fixture text\nnot ok 2 - expected # TODO known\n', exit: 0 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(deferralOf(repo), null);
});

test('a failing battery that dirties a clean checkout retains committed failure evidence', t => {
  const repo = fixture(t);
  writeFileSync(join(repo.root, '.git/info/exclude'), '/*\n!/validation-artifact\n');
  const result = runValidator(repo, { createArtifact: true, output: 'not ok 1 - fixture regression\n', exit: 42 });
  assert.equal(result.status, 1, result.stderr);
  const receipt = deferralOf(repo);
  assert.equal(receipt.cleanCheckout, false);
  assert.equal(receipt.localFailureObserved, true);
  assert.equal(receipt.publishable, false);
  assert.deepEqual(receipt.failure.tests, ['fixture regression']);
  const preflight = runValidator(repo, { exit: 0 }, ['--check-deferred']);
  assert.equal(preflight.status, 1, preflight.stderr);
  assert.equal(preflight.batteries, 1);
});

test('hammer-validate: a timeout with missing local results continues to exact-head CI', t => {
  const repo = fixture(t);
  const first = runValidator(repo, { stop: ['absolute-timeout', 124], exit: 124 });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /canonical-validation-deferred/);
  const receipt = deferralOf(repo);
  assert.equal(receipt.validation, 'unknown');
  assert.equal(receipt.ciAuthoritative, true);
  assert.deepEqual(receipt.requiredContexts, ['repo-guards']);
  const check = runValidator(repo, { exit: 0 }, ['--check-deferred']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stderr, /local-validation-unknown-github-required-gate-authoritative/);
  const again = runValidator(repo, { exit: 1 });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.batteries, 1, 'the recorded UNKNOWN is reused, not re-run');
});

test('hammer-validate: without declared contexts a timeout permits publication, while the merge gate fails closed', t => {
  const repo = fixture(t, { declared: false });
  const result = runValidator(repo, { stop: ['absolute-timeout', 124], exit: 124 }, undefined,
    { HQ_LAUNCH_REQUEST_ID: 'lrq_fixture', HQ_WORKER_RUN_ID: 'wrun_fixture' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /canonical-validation-deferred/);
  assert.match(result.stderr, /candidate can publish; required GitHub check contexts are undeclared/);
  assert.doesNotMatch(result.stderr, /github-required-gate-authoritative/);
  const phasePath = join(repo.root, 'dispatch', 'lrq_fixture', 'hammer-progress', 'wrun_fixture', 'last-phase.json');
  assert.equal(JSON.parse(readFileSync(phasePath, 'utf8')).reason, 'canonical-validation-deferred');
  assert.equal(deferralOf(repo).publishable, true);
  assert.equal(deferralOf(repo).ciAuthoritative, false);
  const receiptPath = join(repo.root, `validation-deferred-${repo.head}.json`);
  const receiptWithNewline = `${readFileSync(receiptPath, 'utf8')}\n`;
  writeFileSync(receiptPath, receiptWithNewline);
  const check = runValidator(repo, { exit: 0 }, ['--check-deferred']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stderr, /canonical-validation-deferred/);
  assert.doesNotMatch(check.stderr, /github-required-gate-authoritative/);
  assert.equal(readFileSync(receiptPath, 'utf8'), receiptWithNewline);
  const again = runValidator(repo, { exit: 1 });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.batteries, 1, 'the recorded UNKNOWN is reused');
  assert.equal(readFileSync(receiptPath, 'utf8'), receiptWithNewline);

  const receipt = deferralOf(repo);
  writeFileSync(receipt.localValidationReceipt, JSON.stringify({
    head: repo.head, selectedCheckCount: 1, checks: [{ name: 'unit', result: 'pass' }],
  }));
  const updated = runValidator(repo, { exit: 0 }, ['--check-deferred']);
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(deferralOf(repo).coverageComplete, true);
});

test('hammer-validate: an all-local-pass selection can continue after a standalone budget stop', t => {
  const repo = fixture(t);
  writeFileSync(join(repo.root, '.git/info/exclude'), '/*\n');
  const result = runValidator(repo, { rows: [{ name: 'local guard', status: 'run', result: 'pass' }],
    stop: ['absolute-timeout', 124], exit: 124 });
  assert.equal(result.status, 0, result.stderr);
  const receipt = deferralOf(repo);
  assert.equal(receipt.ciAuthoritative, true);
  assert.equal(receipt.coverageComplete, true);
  assert.equal(receipt.cleanup, 'finished');
  assert.equal(runValidator(repo, { exit: 1 }, ['--check-deferred']).status, 0);
});

test('hammer-validate: a real local failure still blocks', t => {
  const repo = fixture(t);
  const failed = runValidator(repo, { rows: [{ name: 'unit', status: 'failed', result: 'fail' }], exit: 42 });
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(deferralOf(repo).localFailureObserved, true);
});

test('hammer-validate: a failure observed before the stop keeps the head blocking', t => {
  const mirror = fixture(t);
  const afterRed = runValidator(mirror, { rows: [{ name: 'unit', status: 'failed', result: 'fail' }],
    stop: ['absolute-timeout', 124], exit: 124 });
  assert.notEqual(afterRed.status, 0);
  assert.equal(deferralOf(mirror).ciAuthoritative, false);
  assert.equal(deferralOf(mirror).localFailureObserved, true);
  const tap = fixture(t);
  const afterNotOk = runValidator(tap, { output: 'ok 1 - a\nnot ok 2 - b\n', stop: ['no-progress-timeout', 124], exit: 124 });
  assert.notEqual(afterNotOk.status, 0);
  assert.equal(deferralOf(tap).ciAuthoritative, false);
});

test('hammer-validate: the mirror budget stop and an external kill are UNKNOWN, not failed checks', t => {
  const budget = fixture(t);
  const overBudget = runValidator(budget, { rows: [{ name: 'unit', status: 'run', result: 'pass' }], exit: 75 });
  assert.equal(overBudget.status, 0, overBudget.stderr);
  assert.equal(deferralOf(budget).reason, 'validation-budget-exceeded');
  const killed = fixture(t);
  const sigkill = runValidator(killed, { exit: 137 });
  assert.equal(sigkill.status, 0, sigkill.stderr);
  assert.equal(deferralOf(killed).reason, 'validation-killed');
  // Without declared contexts the same stop is an UNKNOWN deferral, never a pass.
  const undeclared = fixture(t, { declared: false });
  const deferred = runValidator(undeclared, { exit: 137 });
  assert.equal(deferred.status, 0);
  assert.equal(deferralOf(undeclared).publishable, true);
  assert.equal(deferralOf(undeclared).ciAuthoritative, false);
});

// ---- the hammer's exact-head merge gate (bin/hammer-merge.sh), I/O stubbed ----

function runGate(t, { checks, contexts, unknown, validationChecks, reviewWait = false, liveHead = HEAD, previousHead = '',
  mergeable = 'MERGEABLE', reserved = false, reviewProof = false, baseRefOid = 'c'.repeat(40), receipt = {
  schemaVersion: 1, head: HEAD, validation: 'unknown', reason: 'absolute-timeout', ciAuthoritative: true,
  cleanup: 'finished', coverageComplete: true, localFailureObserved: false,
} }) {
  const root = new URL('../', import.meta.url);
  const script = readFileSync(new URL('bin/hammer-merge.sh', root), 'utf8');
  const gateCode = script.match(/<<'NODE' > "\$HAM_GATE_JSON"\n([\s\S]*?)\nNODE/)[1];
  const runDir = mkdtempSync(join(tmpdir(), 'mrq20-gate-'));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  if (reserved) {
    const reservationDir = join(runDir, 'data', 'ci-recovery');
    mkdirSync(reservationDir, { recursive: true });
    const key = createHash('sha256').update(`required-workflow:${REPO}:42:${HEAD}:repo-guards`).digest('hex');
    writeFileSync(join(reservationDir, `${key}.json`), JSON.stringify({ state: 'dispatched' }));
  }
  if (reviewProof) writeFileSync(join(runDir, 'verdict.json'), '{}');
  if (unknown) writeFileSync(join(runDir, `validation-deferred-${HEAD}.json`),
    typeof receipt === 'string' ? receipt : JSON.stringify(receipt));
  if (validationChecks) writeFileSync(join(runDir, 'checks.json'), JSON.stringify({ head: HEAD, checks: validationChecks }));
  const href = path => JSON.stringify(new URL(path, root).href);
  const code = `
import { evaluateMergeEligibility } from ${href('src/ama/merge-eligibility.mjs')};
import { adversarialOwnCheckContexts, classifyCheckRollup, isAdversarialOwnStatusContext, latestCheckRollupItems } from ${href('src/checks-summary.mjs')};
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hasUnreservedMissingRequiredContexts } from ${href('src/ci-recovery.mjs')};
const isMergeDisabledForRepository = () => false;
const ciCostMode = () => 'blocking';
import { tenureHeadNeedsReview } from ${href('src/pr-tenure.mjs')};
import { externalContributionBlockReason as readExternalAuthorBlock } from ${href('src/watcher-title-guardrails.mjs')};
const externalContributionBlockReason = (repo, prNumber) => readExternalAuthorBlock(repo, prNumber, { config: {} });
import { resolveRequiredCheckContextsFromCfg } from ${href('src/ama/required-check-contexts.mjs')};
import { finalizedUnknownDefersToCi, readUnknownValidationReceipt, unknownValidationCiGate } from ${href('src/ama/local-validation-unknown.mjs')};
const fetchHammerPr = async (_repo, _number, { withReviews }) => { const snapshot = { isDraft: false, title: 'Fixture PR', headSha: ${JSON.stringify(liveHead)}, state: 'OPEN', mergeable: ${JSON.stringify(mergeable)},
  baseRefName: 'main', baseRefOid: ${JSON.stringify(baseRefOid)},
  mergeStateStatus: 'CLEAN', labels: [], checks: ${JSON.stringify(checks)} };
  return { ...snapshot, readReviews: withReviews(snapshot) }; };
const loadEffectiveMergeAuthorityConfig = () => ({ requiredCheckContexts: [],
  requiredCheckContextsByRepository: ${JSON.stringify(contexts.length ? [{ repository: REPO, contexts }] : [])} });
const createHistoryReader = () => async () => { throw new Error('offline'); };
const fetchCiCost = async ({ headSha }) => ({ headSha, ok: true });
const closerReviewProof = async ({ snapshot }) => ({ ok: true, readReviews: snapshot.readReviews });
${gateCode.replace(/^import .*;\n/gm, '').replaceAll('<<REPO>>', REPO).replaceAll('<<PR_NUMBER>>', '42')
    .replaceAll('<<ROOT_DIR>>', runDir).replaceAll('<<TENURE_REVIEW_ARG>>', '').replaceAll('<<REVIEWED_SHA>>', HEAD).replaceAll('<<RUN_DIR>>', runDir)}`;
  const result = spawnSync(process.execPath, ['--input-type=module'], { input: code, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, POST_REMEDIATION_SHA: HEAD, HAM_REVIEW_PROOF_REQUIRED: reviewProof ? '1' : '0', HAM_REVIEW_VERDICT_FILE: join(runDir, 'verdict.json'), HAM_CI_REVIEW_WAIT: reviewWait ? '1' : '0', HAM_CI_PREVIOUS_HEAD: previousHead, HAM_BRANCH_PROTECTION_REQUIRED: 'false' } });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('hammer gate: UNKNOWN + green declared contexts merges; red, absent or undeclared does not', t => {
  const ok = runGate(t, { checks: green, contexts: ['repo-guards'], unknown: true });
  assert.equal(ok.checksConclusion, 'SUCCESS');
  assert.deepEqual(ok.localValidationUnknown, { ok: true, conclusion: 'SUCCESS' });
  assert.equal(ok.ok, true, JSON.stringify(ok));

  const red = runGate(t, { checks: [run('repo-guards', 'FAILURE'), run('lint')], contexts: ['repo-guards'], unknown: true });
  assert.equal(red.ok, false);
  assert.deepEqual(red.reasons, ['ci-not-green']);
  assert.equal(red.localValidationUnknown.reason, UNKNOWN_CONTEXTS_NOT_GREEN);

  const absent = runGate(t, { checks: [run('lint')], contexts: ['repo-guards'], unknown: true });
  assert.equal(absent.ok, false);
  assert.equal(absent.checksConclusion, 'PENDING');
  // Pending-only, so the existing bounded CI wait and retryable deferral apply.
  assert.deepEqual(absent.reasons, ['ci-not-green']);

  const undeclared = runGate(t, { checks: green, contexts: [], unknown: true });
  assert.equal(undeclared.ok, false);
  assert.ok(undeclared.reasons.includes('absolute-timeout'));
});

test('hammer gate waits without dispatch evidence or review proof when required CI is reserved', t => {
  const input = { checks: [run('lint')], contexts: ['repo-guards'], reviewProof: true };
  const unreserved = runGate(t, input);
  assert.ok(unreserved.dispatchRollup);
  assert.equal(unreserved.terminalReviewProof.readReviews, true);
  const reserved = runGate(t, { ...input, reserved: true });
  assert.equal(reserved.checksConclusion, 'PENDING');
  assert.equal(reserved.dispatchRollup, undefined);
  assert.equal(reserved.terminalReviewProof, null);
});

test('hammer gate: partial UNKNOWN requires the final check receipt despite green declared CI', t => {
  const receipt = { schemaVersion: 1, head: HEAD, validation: 'unknown', reason: 'absolute-timeout',
    ciAuthoritative: true, cleanup: 'finished', cleanCheckout: true, coverageComplete: false,
    localFailureObserved: false, localValidationReceipt: 'checks.json' };
  const options = { checks: green, contexts: ['repo-guards'], unknown: true, receipt };
  assert.equal(runGate(t, { ...options, validationChecks: [{ result: 'pass' }] }).ok, true);
  assert.equal(runGate(t, options).ok, false);
  assert.equal(runGate(t, { ...options, validationChecks: [
    { result: 'fail', name: 'local guard' },
  ] }).ok, false);
});

test('hammer gate: green CI never overrides failure-tainted or invalid UNKNOWN receipts', t => {
  const base = { schemaVersion: 1, head: HEAD, validation: 'unknown', reason: 'absolute-timeout',
    ciAuthoritative: true, cleanup: 'finished', coverageComplete: true, localFailureObserved: false };
  for (const receipt of [
    { ...base, localFailureObserved: true },
    { ...base, ciAuthoritative: false },
    { ...base, ciAuthoritative: undefined },
    { ...base, cleanup: 'unconfirmed' },
    { ...base, cleanup: 'controller-owned' },
    { ...base, coverageComplete: false },
    { ...base, head: 'b'.repeat(40), reason: undefined },
    { ...base, validation: 'fail' },
    '{unreadable',
    'null',
  ]) {
    const result = runGate(t, { checks: green, contexts: ['repo-guards'], unknown: true, receipt });
    assert.equal(result.checksConclusion, 'SUCCESS');
    assert.equal(result.ok, false, JSON.stringify(receipt));
    assert.equal(result.localValidationUnknown.ok, false);
    assert.ok(result.reasons.includes(receipt.reason || 'local-validation-unknown-not-deferrable'));
  }
});

test('hammer gate: a declared context that never reported is pending for every hammer merge', t => {
  const absent = runGate(t, { checks: [run('lint')], contexts: ['repo-guards'], unknown: false });
  assert.equal(absent.checksConclusion, 'PENDING');
  assert.ok(absent.reasons.includes('ci-not-green'));
  assert.equal(absent.localValidationUnknown, null);
  // Another repository's declaration never stalls this one.
  const undeclared = runGate(t, { checks: [run('lint')], contexts: [], unknown: false });
  assert.equal(undeclared.checksConclusion, 'SUCCESS');
});

// ---- queue-v2 equivalent ----

test('queue-v2: repository-scoped contexts join the lane required set; UNKNOWN validation is admissible', () => {
  const rules = { complete: true, contexts: [], sourceRef: 'rules:fixture', version: '1' };
  const scoped = resolveQueueRequiredSet({ cfg, rules, repository: REPO });
  assert.deepEqual(scoped.contexts, ['repo-guards']);
  assert.deepEqual(resolveQueueRequiredSet({ cfg, rules, repository: OTHER }).contexts, []);
  const snapshot = results => ({ complete: true, head: HEAD, requiredSet: scoped,
    results: results.map(result => ({ ...result, head: HEAD })) });
  assert.equal(classifyQueueChecks(snapshot([run('lint')])).kind, 'wait');
  assert.equal(classifyQueueChecks(snapshot(green)).kind, 'green');

  const { h: handoff, e: evidence } = queueHandoffFixture();
  const unknown = { ...evidence, localValidation: { ...handoff.localValidation, ok: false, result: 'unknown',
    ciAuthoritative: true, localFailureObserved: false, coverageComplete: true, cleanup: 'finished' } };
  assert.equal(queueLocalValidationUnknown(unknown), true);
  assert.equal(validateQueueHandoff(handoff, unknown), true);
  const failed = { ...unknown, localValidation: { ...unknown.localValidation, result: 'fail' } };
  assert.throws(() => validateQueueHandoff(handoff, failed), /failed localValidation/);
  for (const patch of [{ ciAuthoritative: false }, { ciAuthoritative: undefined }, { localFailureObserved: true },
    { cleanup: 'unconfirmed' }, { coverageComplete: false }]) {
    for (const ok of [false, true]) {
      const invalid = { ...unknown, localValidation: { ...unknown.localValidation, ...patch, ok } };
      assert.equal(queueLocalValidationUnknown(invalid), false);
      assert.throws(() => validateQueueHandoff(handoff, invalid), /failed localValidation/);
    }
  }
});


test('publication observes required checks on the published SHA before review handoff', t => {
  const options = { contexts: ['repo-guards'], reviewWait: true };
  const own = { __typename: 'StatusContext', context: 'agent-os/adversarial-gate', state: 'PENDING' };
  assert.deepEqual(runGate(t, { ...options, checks: [...green, own] }),
    { headMatches: true, previousHead: false, open: true, conclusion: 'SUCCESS' });
  assert.equal(runGate(t, { ...options, checks: [run('lint'), own] }).conclusion, 'PENDING');
  const sourceHead = 'b'.repeat(40);
  assert.equal(runGate(t, { ...options, checks: green, liveHead: sourceHead }).headMatches, false);
  assert.deepEqual(runGate(t, { ...options, checks: green, liveHead: sourceHead, previousHead: sourceHead }),
    { headMatches: false, previousHead: true, open: true, conclusion: 'PENDING' });
});

test('conflicting publication progress reflects exact-head external checks and current base', t => {
  const queued = { __typename: 'CheckRun', name: 'repo-guards', status: 'QUEUED', createdAt: '2026-12-01T00:00:00Z' };
  const running = { ...queued, status: 'IN_PROGRESS', startedAt: '2026-12-01T00:01:00Z' };
  const source = 'b'.repeat(40);
  const options = { contexts: ['repo-guards'], reviewWait: true, previousHead: source,
    mergeable: 'CONFLICTING', checks: [queued, run('lint')] };
  const baseline = runGate(t, options);
  assert.equal(baseline.conclusion, 'PENDING');
  assert.match(baseline.conflictProgress, /^[a-f0-9]{64}$/);
  const own = { __typename: 'StatusContext', context: 'agent-os/adversarial-gate', state: 'SUCCESS' };
  assert.equal(runGate(t, { ...options, checks: [run('lint'), own, queued] }).conflictProgress, baseline.conflictProgress);
  assert.notEqual(runGate(t, { ...options, checks: [running, run('lint')] }).conflictProgress, baseline.conflictProgress);
  assert.notEqual(runGate(t, { ...options, baseRefOid: 'd'.repeat(40) }).conflictProgress, baseline.conflictProgress);
  for (const changes of [
    { liveHead: 'e'.repeat(40) }, { liveHead: source }, { previousHead: '' }, { previousHead: HEAD }, { baseRefOid: '' },
    { mergeable: 'UNKNOWN' }, { mergeable: 'MERGEABLE' }, { checks: green },
  ]) {
    assert.equal(runGate(t, { ...options, ...changes }).conflictProgress, undefined);
  }
});

test('review wait yields a stalled conflicting publication while advancing checks settle normally', t => {
  const body = readFileSync(new URL('../bin/hammer-merge.sh', import.meta.url), 'utf8');
  const wait = body.split('HAM_CI_WAIT_HEAD="$POST_REMEDIATION_SHA"\n')[1].split('\nwhile :; do')[0];
  const dir = mkdtempSync(join(tmpdir(), 'mrq20-review-wait-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gate = join(dir, 'gate.json');
  const script = `
scenario=$1
HAM_GATE_JSON=$2
HAM_REMOTE_CI_DEADLINE=480
POST_REMEDIATION_SHA=${HEAD}
ham_review_wait=1
polls=0
date() { echo "$((polls * 30))"; }
ham_wait_for_check_poll() { :; }
ham_refresh_github_gate_once() {
  polls=$((polls + 1))
  local head_matches=true previous_head=false conclusion=PENDING
  local conflict_progress="${'c'.repeat(64)}"
  case "$scenario" in
    advancing)
      if [ "$polls" -ge 8 ]; then conclusion=SUCCESS
      elif [ "$polls" -ge 4 ]; then conflict_progress="${'d'.repeat(64)}"; fi ;;
    unreadable) if [ "$polls" -eq 4 ]; then return 1; fi ;;
    previous) head_matches=false; previous_head=true ;;
    foreign) head_matches=false ;;
    mergeable) conflict_progress="" ;;
  esac
  printf '{"headMatches":%s,"previousHead":%s,"open":true,"conclusion":"%s","conflictProgress":"%s"}\\n' \\
    "$head_matches" "$previous_head" "$conclusion" "$conflict_progress" > "$HAM_GATE_JSON"
}
run_wait() {
${wait}
}
run_wait
status=$?
printf '%s %s %s\\n' "$HAM_PHASE_OUTCOME" "$polls" "$status"
`;
  for (const [scenario, expected] of [
    ['stalled', 'required-checks-pending 5 1'],
    ['advancing', 'ci-settled 8 0'],
    ['unreadable', 'required-checks-pending 9 1'],
    ['previous', 'required-checks-pending 16 1'],
    ['foreign', 'head-changed 1 1'],
    ['mergeable', 'required-checks-pending 16 1'],
  ]) {
    const result = spawnSync('/bin/bash', ['-s', '--', scenario, gate], { input: script, encoding: 'utf8', timeout: 15_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected, scenario);
    assert.equal(result.stderr.includes('made no check progress'), ['stalled', 'unreadable'].includes(scenario), scenario);
  }
});
