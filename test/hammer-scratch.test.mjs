import './helpers/dispatch-read-fixture.mjs';
import { launchRetryFixture as baseLaunchRetryFixture } from './helpers/launch-retry-fixture.mjs';
import Database from 'better-sqlite3';
import { readLaunchRequestStatusFromLedgerAsync } from '../src/session-ledger-read-adapter.mjs';
import { buildMergeAgentPrompt, FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER } from '../src/merge-agent-prompt.mjs';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';
import { HAMMER_PHASES } from '../src/hammer-procedure.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hammerScratchEnvironment, maybeDispatchAmaCloser } from './helpers/closer-dispatch-fixture.mjs';
import {
  amaCloserDispatchFilePath, composeCloserPrompt, createHammerScratchDir, cleanupHammerScratchDir,
  hammerScratchEnvironment as productionHammerScratchEnvironment,
  reconcileAmaCloserDispatches, reconcileAmaCloserLease, substituteTemplate, updateAmaCloserDispatchRecord,
} from '../src/ama/dispatch-closer.mjs';
import { acquireAmaCloserLease, amaCloserLeaseFilePath, deleteAmaCloserLease, readAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { recordHammerEarlyFailure } from '../src/ama/hammer-terminal-audit.mjs';
import { readHammerRetryCapLedger, refundHammerRetryDispatch } from '../src/ama/hammer-retry-cap.mjs';

const repoRoot = resolve(new URL('..', import.meta.url).pathname);
const head = 'b'.repeat(40);
const logger = { log() {}, info() {}, warn() {}, error() {} };
function launchRetryFixture(root, status) {
  const target = baseLaunchRetryFixture(root, status);
  const db = new Database(target.path);
  db.exec('ALTER TABLE launch_requests ADD COLUMN target_repo TEXT; ALTER TABLE launch_requests ADD COLUMN head_sha TEXT');
  db.prepare('UPDATE launch_requests SET ticket_ref = ?, target_repo = ?, head_sha = ?')
    .run('AMA-PR-42', 'fixture/repo', head);
  db.close();
  return target;
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hammer-scratch-test-'));
  t.after(() => {
    const promptDir = join(root, 'data', 'follow-up-jobs', 'ama-closer-prompts');
    if (existsSync(promptDir)) {
      for (const name of readdirSync(promptDir)) {
        cleanupHammerScratchDir({ scratchDir: join(promptDir, name), promptDir });
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

// The rendered placeholders map to the literal 'synthetic', so HAM_HQ_ROOT would be
// a relative path and a worker's inherited launch and run ids would let a
// failing render record its early-failure phase receipt under the checkout.
// Render with no inherited launch identity and an absolute temporary HQ root.
function hermeticRenderEnv(values, hqRoot) {
  const env = { ...process.env, ...values, HAM_HQ_ROOT: hqRoot };
  for (const key of ['HQ_LAUNCH_REQUEST_ID', 'LAUNCH_REQUEST_ID', 'HQ_WORKER_RUN_ID']) delete env[key];
  return env;
}

function settleScratchLease(root, terminalOutcome = 'failed-without-merge') {
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  updateAmaCloserLease({ rootDir: root, ...identity, status: 'terminal', terminalOutcome });
  // A later terminal-record observation retries its idempotent cleanup.
  updateAmaCloserDispatchRecord(root, identity, current => current);
}

for (const state of ['unreadable', 'OPEN']) {
  test(`LEASEORPHAN-01: terminal launch records status and retains scratch while ${state} PR evidence retains lease`, t => {
    const root = fixture(t);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    const now = '2026-10-01T00:00:00Z';
    const scratchDir = createHammerScratchDir(root);
    acquireAmaCloserLease({ rootDir: root, ...identity, now, host: 'synthetic-host', watcherPid: 123 });
    updateAmaCloserLease({ rootDir: root, ...identity, status: 'dispatched', lrqId: 'synthetic-lrq', now });
    updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatched',
      launchRequestId: 'synthetic-lrq', lastObservedStatus: 'starting', scratchDir, promptDir: root }));
    const before = readAmaCloserLease(root, identity);
    assert.equal(reconcileAmaCloserLease({ rootDir: root, hqRoot: root, ...identity, now, logger,
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded', terminal_at: now } }),
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
      readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
      readPullRequestStateImpl: () => state === 'unreadable' ? null : { state },
    }), false);
    assert.deepEqual(readAmaCloserLease(root, identity), before, 'scratch cleanup cannot release merge authority');
    const record = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, identity)));
    assert.equal(record.lastObservedStatus, 'unverified-terminal-success');
    assert.equal(record.terminalLaunchStatus, 'succeeded');
    assert.equal(record.lastObservedAt, now);
    assert.equal(existsSync(scratchDir), true, 'closeout scripts outlive the lease they must release');
  });
}

function dispatchArgs(root) {
  const gate = 'fixture/gate';
  const user = userInfo().username;
  return {
    reviewState: { verdict: 'comment-only', reviewCycleExhausted: true, headSha: head, riskClass: 'low', remediationPending: false,
      blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0, prAuthor: 'synthetic-builder' },
    prMetadata: { prNumber: 42, headSha: head, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE',
      labels: [], author: 'synthetic-builder', branchProtection: { requiredContexts: [gate] },
      statusCheckRollup: [{ __typename: 'CheckRun', name: gate, conclusion: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'synthetic-integration', conclusion: 'FAILURE' }] },
    cfg: { enabled: true, workerClass: 'hammer', mergeMethod: 'squash',
      eligibility: { riskClasses: ['low'], highRiskRequiresTwoKey: false }, branchProtection: { required: true } },
    options: { env: { ADV_GATE_STATUS_CONTEXT: gate } },
    dispatchContext: { rootDir: root, repo: 'fixture/repo', prUrl: 'https://github.com/fixture/repo/pull/42',
      reviewedSha: head, riskClass: 'low', requiredGateContext: gate, reviewedBy: 'synthetic-reviewer',
      reviewer: 'codex', parentSession: 'synthetic-session', hqPath: 'synthetic-hq', hqRoot: join(root, 'hq'),
      hqOwnerUser: user, currentUser: user, dispatchedAt: '2026-10-01T00:00:00Z',
      livePrProbeImpl: async () => ({ state: 'OPEN', headBranchExists: true, headRefName: 'synthetic-branch' }) },
    readTemplateImpl: () => 'PR <<PR_NUMBER>> scratch=<<RUN_DIR>>',
    resolveCloserDispatchHarnessImpl: async ({ workerClass }) => ({ workerClass, fellBack: false }),
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readBuildCompletionProducerEvidenceImpl: () => ({ ok: false, reason: 'missing-build-completion-producer-evidence' }),
    deliverAlertImpl: async () => {},
    logger,
  };
}

for (const [reason, status] of [
  ['quota-resume-phase-inputs-missing', 'failed'],
  ['quota-resume-phase-inputs-missing', 'canceled'],
  ['dispatch-phase-scripts-missing', 'failed'],
]) {
  test(`HAMSCRATCHRESUME-01: ${reason} (${status}) bounds broken-input recovery through normal closer dispatch`, async t => {
    const root = fixture(t);
    const args = dispatchArgs(root);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    const launches = [];
    const execFileImpl = async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv[1] !== 'status') {
        const id = `synthetic-launch-${launches.length + 1}`;
        launches.push(id);
        return { stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: id }) };
      }
      return { stdout: '{}' };
    };
    const path = amaCloserDispatchFilePath(root, identity);
    const readRecord = () => JSON.parse(readFileSync(path));
    assert.equal((await maybeDispatchAmaCloser({ ...args, execFileImpl })).dispatched, true);
    const original = readRecord();
    const alerts = [];
    args.deliverAlertImpl = async (message, options) => alerts.push({ message, options });
    rmSync(original.scratchDir, { recursive: true, force: true });
    let currentLaunch = original.launchRequestId;
    const readLaunchRequestStatusImpl = ({ launchRequestId }) => ({ ok: true, retryChain: [],
      row: { launch_request_id: launchRequestId, status: launchRequestId === currentLaunch ? status : 'running',
        ...(reason.startsWith('quota-') ? { failure_class: reason,
          worker_killed_cause: 'provider_quota_exhausted',
          last_admit_refusal_reason: 'quota_resume_retry_enqueued' } : {}) } });
    const audit = () => recordHammerEarlyFailure(reason, { env: {
      HAM_HQ_ROOT: args.dispatchContext.hqRoot, HAM_REPO: identity.repo,
      HAM_PR_NUMBER: '42', HAM_TARGET_REMEDIATION_SHA: head, HQ_LAUNCH_REQUEST_ID: currentLaunch,
    } });
    if (!reason.startsWith('quota-')) audit();
    const result = await maybeDispatchAmaCloser({ ...args, readLaunchRequestStatusImpl, execFileImpl });
    assert.equal(result.dispatched, true, JSON.stringify(result));
    const replacement = readRecord();
    assert.notEqual(replacement.scratchDir, original.scratchDir);
    assert.ok(HAMMER_PHASES.every(phase => existsSync(join(replacement.scratchDir, `${phase}.sh`))));
    assert.notEqual(readAmaCloserLease(root, identity).lrqId, original.launchRequestId);
    assert.equal(readHammerRetryCapLedger(root, identity).attemptCount, 1, 'invalid inputs do not spend the PR retry cap');
    assert.equal(refundHammerRetryDispatch(root, identity, {
      jobKey: head, headSha: head, launchRequestId: original.launchRequestId,
    }).reason, 'already-refunded', 'sibling refund cannot credit the same dispatch again');
    // Quota scratch repair remains one-shot. Closer-owned missing scripts use
    // the bounded three-refund harness budget, without spending adjudication.
    currentLaunch = replacement.launchRequestId;
    if (!reason.startsWith('quota-')) {
      for (let refund = 2; refund < 3; refund++) {
        audit();
        const recovered = await maybeDispatchAmaCloser({ ...args, readLaunchRequestStatusImpl, execFileImpl });
        assert.equal(recovered.dispatched, true, JSON.stringify(recovered));
        currentLaunch = readRecord().launchRequestId;
        assert.equal(readHammerRetryCapLedger(root, identity).attemptCount, 1);
      }
      audit();
    }
    const again = await maybeDispatchAmaCloser({ ...args, readLaunchRequestStatusImpl, execFileImpl });
    assert.equal(again.dispatched, false, JSON.stringify(again));
    assert.equal(launches.length, reason.startsWith('quota-') ? 2 : 3);
    if (!reason.startsWith('quota-')) {
      // INCONCLUSIVERETRY-01b: the third harness fault is surfaced once and
      // owned with backoff; it is never a park and never spends budget.
      assert.equal(again.reason, 'closer-inconclusive-retry-backoff');
      assert.equal(again.recoveryWait, true);
      assert.notEqual(again.needsOperator, true);
      assert.equal(again.ownedRetry.owner, 'watcher');
      const ledger = readHammerRetryCapLedger(root, identity);
      assert.equal(ledger.selfErrorRefunds[head].length, 3);
      assert.equal(ledger.attemptCount, 0);
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].options.event, 'ama_closer.inconclusive_retry_surfaced');
      args.dispatchContext = { ...args.dispatchContext, dispatchedAt: again.ownedRetry.nextAttemptAt };
      const retried = await maybeDispatchAmaCloser({ ...args, readLaunchRequestStatusImpl, execFileImpl });
      assert.equal(retried.dispatched, true, JSON.stringify(retried));
      assert.equal(alerts.length, 1, 'surfaced once');
    }
  });
}

for (const clock of ['wall', 'timestamp', 'function']) {
  test(`HAMTMP-05: terminal lease handling persists ledger status with ${clock} clock before retry admission`, async t => {
    const root = fixture(t);
    const args = dispatchArgs(root);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    assert.equal((await maybeDispatchAmaCloser({ ...args,
      execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }),
    })).dispatched, true);
    const path = amaCloserDispatchFilePath(root, identity);
    const scratchDir = JSON.parse(readFileSync(path)).scratchDir;
    updateAmaCloserLease({ rootDir: root, ...identity, status: 'terminal', terminalOutcome: 'failed-without-merge' });
    updateAmaCloserDispatchRecord(root, identity, record => ({ ...record, retryCount: 2 }));
    assert.equal(existsSync(scratchDir), true);
    const beforeObservation = Date.now();
    const observationTime = '2026-10-02T12:34:56Z';
    const observed = await maybeDispatchAmaCloser({ ...args,
      now: clock === 'wall' ? null : clock === 'function' ? () => observationTime : observationTime,
      readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'canceled' } }),
      execFileImpl: async () => ({ stdout: JSON.stringify({ status: 'synthetic-unknown' }) }),
    });
    const afterObservation = Date.now();
    const record = JSON.parse(readFileSync(path));
    assert.equal(record.lastObservedStatus, 'canceled', JSON.stringify(observed));
    assert.equal(record.terminalLaunchStatus, 'canceled');
    if (clock === 'wall') {
      assert.ok(Date.parse(record.lastObservedAt) >= beforeObservation
        && Date.parse(record.lastObservedAt) <= afterObservation, 'terminal observation uses the current wall clock');
    } else {
      assert.equal(record.lastObservedAt, observationTime, 'observation clock takes precedence over dispatch time');
    }
    assert.equal(existsSync(scratchDir), false);
  });
}

for (const sink of ['warn', 'error', 'function']) {
  test(`HAMTMP-01: scratch cleanup failures reach the ${sink} logger`, async t => {
    const root = fixture(t);
    const scratchDir = createHammerScratchDir(root);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatched',
      launchRequestId: 'synthetic-lrq', lastObservedStatus: 'running', scratchDir, promptDir: root }));
    const messages = [];
    const log = sink === 'function' ? message => messages.push(message) : {
      warn: 'not callable',
      [sink](message) {
        assert.equal(this, log, 'logger methods retain their receiver');
        messages.push(message);
      },
    };
    const originalRm = fs.rmSync;
    try {
      t.mock.method(fs, 'rmSync', (path, options) => {
        if (path === scratchDir) throw Object.assign(new Error('synthetic cleanup refusal'), { code: 'EPERM' });
        return originalRm(path, options);
      });
      syncBuiltinESMExports();
      const result = await reconcileAmaCloserDispatches(root, {
        ...(sink === 'function' ? { log } : { logger: log }),
        readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }),
      });
      assert.equal(result.changed, 1, 'cleanup failure does not prevent terminal reconciliation');
      assert.ok(messages.includes('hammer scratch cleanup failed: synthetic cleanup refusal'));
      assert.equal(existsSync(scratchDir), true);
      assert.equal(JSON.parse(readFileSync(amaCloserDispatchFilePath(root, identity))).state, 'launch-terminal');
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
}

test('HAMTMP-01: prompt composition preserves an omitted scratch directory for deferred substitution', () => {
  const prompt = composeCloserPrompt({ prNumber: 42, templateBody: 'PR <<PR_NUMBER>> scratch=<<RUN_DIR>>' });
  assert.equal(prompt, 'PR 42 scratch=<<RUN_DIR>>');
  assert.equal(substituteTemplate(prompt, { RUN_DIR: '/fixture/private-scratch' }),
    'PR 42 scratch=/fixture/private-scratch');
});

for (const status of ['succeeded', 'failed', 'canceled', 'reaped_stuck_requested']) {
  test(`LEASEORPHAN-01: ${status} run cleanup waits for explicit lease settlement`, async t => {
    const root = fixture(t);
    const result = await maybeDispatchAmaCloser({ ...dispatchArgs(root),
      execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq', dispatchId: 'synthetic-dispatch' }) }) });
    assert.equal(result.dispatched, true, JSON.stringify(result));
    const path = amaCloserDispatchFilePath(root, { repo: 'fixture/repo', prNumber: 42, headSha: head });
    const record = JSON.parse(readFileSync(path));
    assert.equal(statSync(record.scratchDir).mode & 0o777, 0o700);
    assert.equal(statSync(record.scratchDir).uid, userInfo().uid);
    assert.equal(readFileSync(result.promptPath, 'utf8'), `PR 42 scratch=${record.scratchDir}`);
    writeFileSync(join(record.scratchDir, 'publication.sh'), 'synthetic evidence');
    const options = { logger, readLaunchRequestStatusImpl: () => ({ ok: true, row: { status } }) };
    await reconcileAmaCloserDispatches(root, { ...options, dryRun: true });
    assert.equal(existsSync(record.scratchDir), true);
    await reconcileAmaCloserDispatches(root, options);
    assert.equal(existsSync(record.scratchDir), true);
    settleScratchLease(root);
    assert.equal(existsSync(record.scratchDir), false);
    const terminalRecord = JSON.parse(readFileSync(path));
    assert.equal(terminalRecord.terminalLaunchStatus, status);
    assert.notEqual(terminalRecord.lastObservedStatus, 'starting');
    // Reconciliation and next-run cleanup are idempotent.
    await reconcileAmaCloserDispatches(root, options);
  });
}

test('HAMTMP-01: a dispatch failure removes its unlaunched scratch directory', async t => {
  const root = fixture(t);
  let scratchDir;
  let promptPath;
  const args = dispatchArgs(root);
  const result = await maybeDispatchAmaCloser({ ...args, execFileImpl: async (_cmd, argv) => {
    promptPath = argv[argv.indexOf('--prompt') + 1];
    const prompt = readFileSync(promptPath, 'utf8');
    scratchDir = prompt.split('scratch=')[1];
    assert.equal(existsSync(scratchDir), true);
    throw new Error('synthetic permanent dispatch refusal');
  } });
  assert.equal(result.dispatched, false);
  assert.ok(scratchDir);
  assert.equal(existsSync(scratchDir), false);
  assert.equal(existsSync(promptPath), false);
});

test('HAMTMP-01: same-PR renders are fresh and every rendered helper uses private scratch', t => {
  const root = fixture(t);
  const directories = [createHammerScratchDir(root), createHammerScratchDir(root)];
  const hqRoot = fixture(t);
  assert.notEqual(directories[0], directories[1]);
  for (const scratchDir of directories) {
    assert.equal(statSync(scratchDir).mode & 0o777, 0o700);
    const values = Object.fromEntries([...readFileSync(join(repoRoot, 'templates/hammer-prompt.md'), 'utf8')
      .matchAll(/<<([A-Z_]+)>>/g)].map(m => [`HAM_${m[1]}`, 'synthetic']));
    Object.assign(values, { HAM_ROOT_DIR: resolve(realpathSync(join(repoRoot, 'bin/hammer-procedure.mjs')), '..', '..'), HAM_RUN_DIR: scratchDir, HAM_PR_NUMBER: '42' });
    const prompt = composeCloserPrompt({ templateBody: readFileSync(join(repoRoot, 'templates/hammer-prompt.md'), 'utf8'),
      rootDir: repoRoot, scratchDir, prNumber: 42 });
    assert.doesNotMatch(prompt, /\/tmp\/ham-/);
    assert.ok(prompt.includes(`/bin/bash "${scratchDir}/hammer-bootstrap.sh"`));
    assert.ok(prompt.includes(`/bin/hammer-close.sh" "${scratchDir}/close-plan.json"`));
    for (const phase of HAMMER_PHASES) {
      const rendered = spawnSync(process.execPath, [join(repoRoot, 'bin/hammer-procedure.mjs'), phase, '--render'], {
        env: hermeticRenderEnv(values, hqRoot), encoding: 'utf8', timeout: 10000,
      });
      assert.equal(rendered.status, 0, rendered.stderr);
      assert.doesNotMatch(rendered.stdout, /\/tmp\/ham-|<<RUN_DIR>>/);
      assert.ok(rendered.stdout.includes(scratchDir));
    }
  }
  assert.equal(readdirSync(root).length, 2);
});

test('HAMTMP-01: a launch with an ambiguous response retains scratch until terminal reconciliation', async t => {
  const root = fixture(t);
  const result = await maybeDispatchAmaCloser({ ...dispatchArgs(root), execFileImpl: async () => {
    throw Object.assign(new Error('synthetic response lost after launch'), {
      stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq', dispatchId: 'synthetic-dispatch' }),
    });
  } });
  assert.equal(result.reason, 'dispatch-response-ambiguous');
  const path = amaCloserDispatchFilePath(root, { repo: 'fixture/repo', prNumber: 42, headSha: head });
  const record = JSON.parse(readFileSync(path));
  assert.equal(existsSync(record.scratchDir), true);
  await reconcileAmaCloserDispatches(root, { logger,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'running' } }) });
  assert.equal(existsSync(record.scratchDir), true);
  await reconcileAmaCloserDispatches(root, { logger,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' } }) });
  assert.equal(existsSync(record.scratchDir), true);
  settleScratchLease(root);
  assert.equal(existsSync(record.scratchDir), false);
});

test('HAMTMP-01: the next admitted run removes a dead predecessor and renders a fresh directory', async t => {
  const root = fixture(t);
  const promptDir = join(root, 'prompts');
  const previous = createHammerScratchDir(promptDir);
  updateAmaCloserDispatchRecord(root, { repo: 'fixture/repo', prNumber: 42, headSha: head }, () => ({
    repo: 'fixture/repo', prNumber: 42, headSha: head, reviewedSha: head,
    workerClass: 'hammer', state: 'dispatch-failed', promptDir, scratchDir: previous,
    retryCount: 0, lastAttemptedAt: '2026-09-01T00:00:00Z',
  }));
  const args = dispatchArgs(root);
  args.dispatchContext.promptDir = promptDir;
  const result = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-new-lrq', dispatchId: 'synthetic-new-dispatch' }) }) });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  const path = amaCloserDispatchFilePath(root, { repo: 'fixture/repo', prNumber: 42, headSha: head });
  const record = JSON.parse(readFileSync(path));
  assert.notEqual(record.scratchDir, previous);
  assert.equal(existsSync(previous), false);
  assert.equal(existsSync(record.scratchDir), true);
  assert.equal(readFileSync(result.promptPath, 'utf8'), `PR 42 scratch=${record.scratchDir}`);
});

for (const status of ['succeeded', 'failed', 'cancelled']) {
  test(`HAMTMP-01: recording a fresh ${status} run observation removes scratch without teardown`, t => {
    const root = fixture(t);
    const scratchDir = createHammerScratchDir(root);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatched',
      lastObservedStatus: 'running', scratchDir, promptDir: root }));
    assert.equal(existsSync(scratchDir), true);
    updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, lastObservedStatus: status }));
    assert.equal(existsSync(scratchDir), false);
  });
}

for (const outcome of ['merged', 'closed', 'stopped', 'failed', 'superseded']) {
  test(`HAMTMP-03: terminal ${outcome} outcome removes all scratch without another dispatch`, t => {
    const root = fixture(t);
    const scratchDir = createHammerScratchDir(root);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatched',
      lastObservedStatus: 'running', scratchDir, promptDir: root }));
    writeFileSync(join(scratchDir, 'ci-failed.log'), 'synthetic CI output');
    updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, outcome }));
    assert.equal(existsSync(scratchDir), false);
  });
}

test('HAMTMP-03: repeated terminal observation retries cleanup of an older record', t => {
  const root = fixture(t);
  const scratchDir = createHammerScratchDir(root);
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  const path = amaCloserDispatchFilePath(root, identity);
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...identity, state: 'dispatched',
    lastObservedStatus: 'succeeded', scratchDir, promptDir: root }));
  updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, lastError: null }));
  assert.equal(existsSync(scratchDir), false);
});

test('HAMTMP-03: recording an initial dispatch failure immediately removes scratch', t => {
  const root = fixture(t);
  const scratchDir = createHammerScratchDir(root);
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatching',
    lastObservedStatus: 'failed', scratchDir, promptDir: root }));
  writeFileSync(join(scratchDir, 'ci-failed.log'), 'synthetic CI output');
  assert.equal(existsSync(scratchDir), true);
  updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, state: 'dispatch-failed',
    lastObservedStatus: null }));
  assert.equal(existsSync(scratchDir), false);
});

test('HAMTMP-01: dispatching and inherited predecessor statuses cannot remove a new run directory', t => {
  const root = fixture(t);
  const scratchDir = createHammerScratchDir(root);
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatching',
    lastObservedStatus: 'failed', scratchDir, promptDir: root }));
  assert.equal(existsSync(scratchDir), true);
  updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, state: 'dispatched' }));
  assert.equal(existsSync(scratchDir), true);
  updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, lastObservedStatus: 'running' }));
  assert.equal(existsSync(scratchDir), true);
  updateAmaCloserDispatchRecord(root, identity, current => ({ ...current, lastObservedStatus: 'succeeded' }));
  assert.equal(existsSync(scratchDir), false);
});


test('HAMTMP-02: dispatch snapshots deployed phases and the prompt sources only private absolute scripts', async t => {
  const root = fixture(t);
  // The state root deliberately contains a different PR-checkout procedure.
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/hammer-verify-head.sh'), 'synthetic untrusted procedure');
  mkdirSync(join(root, 'templates'));
  writeFileSync(join(root, 'templates/hammer-bootstrap.sh'), 'synthetic untrusted bootstrap');
  const args = dispatchArgs(root);
  args.readTemplateImpl = () => readFileSync(join(repoRoot, 'templates/hammer-prompt.md'), 'utf8');
  const result = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  const record = JSON.parse(readFileSync(amaCloserDispatchFilePath(root,
    { repo: 'fixture/repo', prNumber: 42, headSha: head })));
  const prompt = readFileSync(result.promptPath, 'utf8');
  const bootstrapPath = join(record.scratchDir, 'hammer-bootstrap.sh');
  const bootstrap = readFileSync(bootstrapPath, 'utf8');
  assert.ok(prompt.includes(`/bin/bash "${bootstrapPath}"`));
  assert.equal(statSync(bootstrapPath).mode & 0o777, 0o600);
  assert.doesNotMatch(bootstrap, /<<[A-Z_]+>>|synthetic untrusted bootstrap/);
  assert.match(bootstrap, /read:report base-head 90 540/);
  assert.equal(existsSync(join(record.scratchDir, 'inputs.sh')), false);
  const referencePath = join(record.scratchDir, 'hammer-reference.md');
  const reference = readFileSync(referencePath, 'utf8');
  assert.equal(statSync(referencePath).mode & 0o777, 0o600);
  assert.doesNotMatch(reference, /<<[A-Z_]+>>|<!-- \/?hammer-reference:/);
  assert.ok(prompt.includes(referencePath));
  for (const name of ['B1', 'B2', 'B3', 'B4', 'E1']) {
    assert.ok(reference.includes(`## Appendix ${name}\n`), `missing deployed appendix ${name}`);
  }
  assert.match(reference, /Only exit 0 records withdrawal/);
  assert.match(reference, /At most one re-author per run/);
  assert.doesNotMatch(prompt, /hammer-procedure\.mjs|--render|\/tmp\/ham-/);
  assert.doesNotMatch(prompt, /(?:^|[\s`'"])bin\/(?:hammer-|run-bounded)/m);
  assert.match(prompt, /Fresh shells reset state(?:\/| and )cwd\./);
  for (const phase of ['hammer-verify-head', 'hammer-publish', 'hammer-merge']) {
    const path = join(record.scratchDir, `${phase}.sh`);
    // Bootstrap checks the private phase snapshots before invoking any reads.
    assert.ok(bootstrap.includes(phase), phase);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const script = readFileSync(path, 'utf8');
    assert.doesNotMatch(script, /\/tmp\/ham-|<<[A-Z_]+>>|synthetic untrusted procedure/);
    assert.ok(script.includes(record.scratchDir));
    assert.match(script, /ham_procedure_floor/);
  }
});

test('HAMTMP-02: copied renderer refuses outside the real dispatch root; deployed renderer accepts aliases', t => {
  const root = fixture(t);
  const foreign = join(root, 'foreign');
  const hqRoot = fixture(t);
  mkdirSync(foreign);
  cpSync(realpathSync(join(repoRoot, 'bin')), join(foreign, 'bin'), { recursive: true });
  // Include the renderer's dependencies so refusal exercises the root guard,
  // rather than failing module resolution before the guard can run.
  cpSync(realpathSync(join(repoRoot, 'src')), join(foreign, 'src'), { recursive: true });
  symlinkSync(realpathSync(join(repoRoot, 'node_modules')), join(foreign, 'node_modules'), 'dir');
  const env = Object.fromEntries([...readFileSync(join(repoRoot, 'bin/hammer-verify-head.sh'), 'utf8')
    .matchAll(/<<([A-Z_]+)>>/g)].map(m => [`HAM_${m[1]}`, 'synthetic']));
  Object.assign(env, { HAM_ROOT_DIR: resolve(realpathSync(join(repoRoot, 'bin/hammer-procedure.mjs')), '..', '..'), HAM_RUN_DIR: root });
  const render = path => spawnSync(process.execPath, [path, 'hammer-verify-head', '--render'],
    { env: hermeticRenderEnv(env, hqRoot), encoding: 'utf8', timeout: 10000 });
  const denied = render(join(foreign, 'bin/hammer-procedure.mjs'));
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /refus.*outside.*HAM_ROOT_DIR/i);
  assert.equal(denied.stdout, '');
  const alias = join(root, 'deployed-alias');
  symlinkSync(env.HAM_ROOT_DIR, alias, 'dir');
  env.HAM_ROOT_DIR = alias;
  const accepted = render(join(repoRoot, 'bin/hammer-procedure.mjs'));
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /ham_verify_head/);
});

test('hammer spawn inherits a private fixture TMPDIR that is removed with run evidence', async t => {
  const root = fixture(t);
  let scratchDir;
  let tempDir;
  const result = await maybeDispatchAmaCloser({ ...dispatchArgs(root),
    execFileImpl: async (_cmd, argv, options) => {
      const prompt = readFileSync(argv[argv.indexOf('--prompt') + 1], 'utf8');
      scratchDir = prompt.split('scratch=')[1];
      tempDir = options.env.TMPDIR;
      assert.equal(dirname(scratchDir), dirname(argv[argv.indexOf('--prompt') + 1]));
      assert.ok(existsSync(join(scratchDir, 'hammer-bootstrap.sh')));
      assert.ok(!tempDir.startsWith(`${realpathSync(dirname(scratchDir))}/`));
      assert.equal(statSync(tempDir).mode & 0o777, 0o700);
      assert.equal(statSync(tempDir).uid, process.getuid());
      assert.equal(existsSync(join(tempDir, '.validator-pid')), false);
      assert.equal(dirname(tempDir), realpathSync(root));
      const improvised = spawnSync('sh', ['-c', 'mktemp -d "${TMPDIR:-/tmp}/synthetic.XXXXXX"'],
        { env: options.env, encoding: 'utf8', timeout: 5000 });
      assert.equal(improvised.status, 0, improvised.stderr);
      writeFileSync(join(improvised.stdout.trim(), 'state'), 'synthetic state');
      return { stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) };
    } });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  await reconcileAmaCloserDispatches(root, { logger,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'succeeded' } }) });
  assert.equal(existsSync(scratchDir), true);
  assert.equal(existsSync(tempDir), true);
  settleScratchLease(root, 'succeeded');
  assert.equal(existsSync(scratchDir), false);
  assert.equal(existsSync(tempDir), false);
});


test('a closed PR bypasses short temp allocation and an allocation fault refunds the intent', async t => {
  const fault = async () => { throw new Error('harness-fault:socket-path: synthetic long fallback'); };
  const closed = dispatchArgs(fixture(t));
  closed.dispatchContext.livePrProbeImpl = async () => ({ state: 'CLOSED' });
  const refused = await maybeDispatchAmaCloser({ ...closed,
    hammerScratchEnvironmentImpl: async () => assert.fail('closed PR must skip temp allocation'),
    execFileImpl: async () => assert.fail('closed PR must skip launch') });
  assert.equal(refused.reason, 'live-pr-closed');

  const root = fixture(t);
  const args = dispatchArgs(root);
  const deferred = await maybeDispatchAmaCloser({ ...args, hammerScratchEnvironmentImpl: fault,
    execFileImpl: async () => assert.fail('temp setup failure must skip launch') });
  assert.equal(deferred.reason, 'closer-temp-directory-unavailable');
  assert.equal(deferred.recoveryWait, true);
  assert.ok(deferred.evidenceWait);
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  assert.equal(readAmaCloserLease(root, identity), null);
  const record = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, identity), 'utf8'));
  assert.equal(record.retryCount, 0);
  assert.equal(record.state, 'no-dispatch');
  const recovered = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }),
  });
  assert.equal(recovered.dispatched, true, recovered.reason);
});

test('HAMTMP-02: sibling remediation and fallback merge prompts invoke deployed helpers absolutely', () => {
  const job = { jobId: 'synthetic-job', repo: 'fixture/repo', prNumber: 42, baseBranch: 'main',
    reviewSummary: 'synthetic finding', reviewBody: 'synthetic review',
    remediationPlan: { maxRounds: 3, currentRound: 0 } };
  for (const round of [0, 1, 2]) {
    const prompt = buildRemediationPrompt({ ...job, remediationPlan: { ...job.remediationPlan, currentRound: round } },
      { hqRoot: '/fixture/hq', launchRequestId: 'synthetic-lrq' });
    assert.ok(prompt.includes(`"${repoRoot}/bin/run-bounded.sh"`));
    assert.doesNotMatch(prompt, /`bin\/run-bounded|\$\{ADVERSARIAL_REVIEW_ROOT\}/);
  }
  const prompt = buildMergeAgentPrompt(job, { trigger: FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER });
  // HAMCONTROLLERSCRIPT-01: the shipped controller resolves the lease helper
  // from its own checkout; the prompt names that script absolutely.
  assert.ok(prompt.includes(`'${repoRoot}/bin/hammer-controller.mjs' run '${repoRoot}/bin/merge-agent-close-controller.sh'`));
  const script = readFileSync(join(repoRoot, 'bin/merge-agent-close-controller.sh'), 'utf8');
  assert.ok(script.includes('MERGE_LEASE_HELPER="$MERGE_CLOSE_ROOT/bin/merge-lease.mjs"'));
  for (const action of ['acquire', 'release', 'needs-revalidation']) {
    assert.ok(script.includes(`"$MERGE_LEASE_HELPER" ${action}`));
  }
  assert.doesNotMatch(prompt, /node bin\//);
});


test('GENCONFLICT-01: merge-agent leased rebase uses the same generated-conflict helper', () => {
  const prompt = buildMergeAgentPrompt({
    repo: 'fixture/repo', prNumber: 42, branch: 'feature', baseBranch: 'main',
    headSha: head, strictRemediation: true,
  }, { trigger: FINAL_PASS_ON_BUDGET_EXHAUSTED_TRIGGER });
  // The normal merge path runs the shipped controller only when a merge is authorized.
  assert.match(prompt, /merge-agent-close-controller\.sh/);
  const script = readFileSync(join(repoRoot, 'bin/merge-agent-close-controller.sh'), 'utf8');
  assert.match(script, /hq generated-conflicts rebase --worktree "\$PWD" --onto "\$VALIDATION_BASE"/);
  assert.doesNotMatch(script, /\ngit rebase "\$VALIDATION_BASE"/);
  assert.match(script, /Failure aborts the rebase and removes this worktree/);
});

for (const status of ['requested', 'starting', 'running', 'parked']) {
  test(`SCRATCHRACE-01: a transitive ${status} fleet retry retains scratch and prevents closer dispatch`, async t => {
    const root = fixture(t);
    const args = dispatchArgs(root);
    const first = await maybeDispatchAmaCloser({ ...args,
      execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
    const path = amaCloserDispatchFilePath(root, { repo: 'fixture/repo', prNumber: 42, headSha: head });
    const before = readFileSync(path, 'utf8');
    const record = JSON.parse(before);
    const prompt = readFileSync(first.promptPath, 'utf8');
    const ledgerTarget = launchRetryFixture(root, status);
    assert.equal(reconcileAmaCloserLease({ rootDir: root, repo: 'fixture/repo', prNumber: 42,
      hqRoot: args.dispatchContext.hqRoot, ledgerTarget, logger }), false);
    assert.equal(existsSync(record.scratchDir), true, 'lease reconciliation must see fleet retries too');
    const result = await maybeDispatchAmaCloser({ ...args,
      dispatchContext: { ...args.dispatchContext, ledgerTarget },
      execFileImpl: async () => { assert.fail('a live retry must prevent all worker teardown and dispatch'); },
    });
    assert.equal(result.reason, 'dispatch-retry-live');
    assert.equal(result.liveRetryLaunchRequestId, 'synthetic-retry-leaf');
    assert.equal(existsSync(record.scratchDir), true);
    assert.equal(readFileSync(first.promptPath, 'utf8'), prompt);
    assert.equal(readFileSync(path, 'utf8'), before);
    const reconciled = await reconcileAmaCloserDispatches(root, { logger, ledgerTarget });
    assert.equal(reconciled.changed, 0);
    assert.equal(existsSync(record.scratchDir), true);
  });
}

test('SCRATCHRACE-01: a terminal retry chain still removes predecessor scratch', async t => {
  const root = fixture(t);
  const first = await maybeDispatchAmaCloser({ ...dispatchArgs(root),
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
  const scratchDir = readFileSync(first.promptPath, 'utf8').split('scratch=')[1];
  const ledgerTarget = launchRetryFixture(root, 'succeeded');
  const reconciled = await reconcileAmaCloserDispatches(root, { logger, ledgerTarget });
  assert.equal(reconciled.changed, 1);
  assert.equal(existsSync(scratchDir), true);
  settleScratchLease(root);
  assert.equal(existsSync(scratchDir), false);
});

test('RETRYCHAIN-01: PostgreSQL terminal retry chains allow a fresh hammer dispatch', async t => {
  const root = fixture(t);
  const args = dispatchArgs(root);
  const first = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
  const previousScratch = readFileSync(first.promptPath, 'utf8').split('scratch=')[1];
  const ledgerTarget = { backend: 'postgres', databaseName: 'synthetic' };
  let chainReads = 0;
  const result = await maybeDispatchAmaCloser({ ...args,
    dispatchContext: { ...args.dispatchContext, ledgerTarget },
    readLaunchRequestStatusImpl: probe => readLaunchRequestStatusFromLedgerAsync({ ...probe,
      includeRetryChain: true,
      dispatchSession: {dispatchLookup:async()=>{
        chainReads++;
        const items=[{launch_request_id:'synthetic-lrq',status:'failed',ticket_ref:'AMA-PR-42'},
          ...['succeeded','canceled'].map((status,index)=>({launch_request_id:`synthetic-terminal-${index}`,status,ticket_ref:'AMA-PR-42'}))];
        return {schema_version:1,status:'found',complete:true,roots:['synthetic-lrq'],items,
          retry_edges:items.slice(1).map(row=>({parent:'synthetic-lrq',child:row.launch_request_id}))};
      }},
    }),
    readPullRequestStateImpl: () => ({ state: 'OPEN' }),
    execFileImpl: async (_command, argv) => argv[0] === 'dispatch' && argv.includes('--prompt')
      ? { stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-fresh-hammer' }) }
      : { stdout: JSON.stringify({ status: 'failed' }) },
  });
  assert.ok(chainReads > 0);
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.equal(result.launchRequestId, 'synthetic-fresh-hammer');
  assert.equal(existsSync(previousScratch), true, 'replacement custody retains predecessor closeout evidence');
});

for (const repoSource of ['dispatchContext', 'prMetadata', 'repo', 'advanced-head', 'context-pr-number', 'top-level-pr-number', 'missing-retry-repo', 'null-retry-repo', 'foreign-retry-ticket', 'foreign-retry-repo', 'foreign-retry-head', 'advanced-foreign-retry-ticket']) {
  test(`SCRATCHRACE-01: a live logical-job refusal preserves predecessor artifacts with ${repoSource} repository`, async t => {
    const root = fixture(t);
    const args = dispatchArgs(root);
    const first = await maybeDispatchAmaCloser({ ...args,
      execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
    const path = amaCloserDispatchFilePath(root, { repo: 'fixture/repo', prNumber: 42, headSha: head });
    const previous = JSON.parse(readFileSync(path));
    const prompt = readFileSync(first.promptPath, 'utf8');
    const helper = join(previous.scratchDir, 'synthetic-phase.sh');
    writeFileSync(helper, 'synthetic phase helper');
    const ledgerTarget = launchRetryFixture(root, 'failed');
    let attemptedPrompt;
    let unlaunchedScratch;
    const retryArgs = { ...args, dispatchContext: { ...args.dispatchContext, ledgerTarget } };
    if (repoSource.endsWith('pr-number')) {
      retryArgs.prMetadata = { ...args.prMetadata };
      delete retryArgs.prMetadata.prNumber;
      if (repoSource === 'context-pr-number') retryArgs.dispatchContext.prNumber = 42;
      else retryArgs.prNumber = 42;
    }
    const targetHead = repoSource.startsWith('advanced-') ? 'c'.repeat(40) : head;
    if (repoSource.startsWith('advanced-')) {
      retryArgs.prMetadata = { ...args.prMetadata, headSha: targetHead };
      retryArgs.dispatchContext.allowStaleReviewHeadHammerResume = true;
      retryArgs.dispatchContext.targetRemediationSha = targetHead;
      retryArgs.dispatchContext.dispatchRecordHeadSha = head;
      retryArgs.dispatchContext.livePrProbeImpl = async () => ({ state: 'OPEN', headRefOid: targetHead,
        headBranchExists: true, headRefName: 'synthetic-branch' });
    } else if (repoSource !== 'dispatchContext' && !repoSource.includes('retry-repo') && !repoSource.startsWith('foreign-retry')) {
      delete retryArgs.dispatchContext.repo;
      if (repoSource === 'prMetadata') retryArgs.prMetadata = { ...args.prMetadata, repo: 'fixture/repo' };
      else retryArgs.repo = 'fixture/repo';
    }
    const result = await maybeDispatchAmaCloser({ ...retryArgs,
      readPullRequestStateImpl: () => ({ state: 'OPEN' }),
      readLaunchRequestStatusImpl: readLaunchRequestStatusFromLedgerAsync,
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv.includes('--prompt')) {
          attemptedPrompt = argv[argv.indexOf('--prompt') + 1];
          unlaunchedScratch = readFileSync(attemptedPrompt, 'utf8').split('scratch=')[1];
          assert.notEqual(attemptedPrompt, first.promptPath);
          assert.equal(readFileSync(first.promptPath, 'utf8'), prompt);
          assert.equal(readFileSync(helper, 'utf8'), 'synthetic phase helper');
          const db = new Database(ledgerTarget.path);
          db.prepare('UPDATE launch_requests SET status = ? WHERE launch_request_id = ?')
            .run('requested', 'synthetic-retry-leaf');
          if (repoSource.endsWith('foreign-retry-ticket')) db.exec("UPDATE launch_requests SET ticket_ref = 'CONFLICT-REBASE-42' WHERE launch_request_id = 'synthetic-retry-leaf'");
          if (repoSource === 'foreign-retry-repo') db.exec("UPDATE launch_requests SET target_repo = 'other/project' WHERE launch_request_id = 'synthetic-retry-leaf'");
          if (repoSource === 'foreign-retry-head') db.prepare("UPDATE launch_requests SET head_sha = ? WHERE launch_request_id = 'synthetic-retry-leaf'").run('c'.repeat(40));
          if (repoSource === 'missing-retry-repo') db.exec('ALTER TABLE launch_requests DROP COLUMN target_repo');
          if (repoSource === 'null-retry-repo') db.exec("UPDATE launch_requests SET target_repo = NULL WHERE launch_request_id = 'synthetic-retry-leaf'");
          db.close();
          throw Object.assign(new Error('synthetic dispatch refused'), {
            stderr: 'duplicate key value violates unique constraint "uq_worker_runs_live_logical_job"',
          });
        }
        return { stdout: JSON.stringify({ status: 'failed' }) };
      },
    });
    if (repoSource.includes('foreign-retry')) {
      assert.equal(result.reason, 'dispatch-retry-identity-mismatch', JSON.stringify(result));
      const current = JSON.parse(readFileSync(path));
      assert.equal(current.state, targetHead === head ? 'dispatch-failed' : 'launch-terminal');
      assert.equal(current.launchRequestId, previous.launchRequestId);
      const targetIdentity = { repo: 'fixture/repo', prNumber: 42, headSha: targetHead };
      const target = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, targetIdentity)));
      assert.equal(target.state, 'dispatch-failed');
      assert.equal(target.retryCount, previous.retryCount + 1);
      assert.equal(current.scratchDir, previous.scratchDir);
      assert.equal(readAmaCloserLease(root, targetIdentity), null);
      assert.equal(existsSync(attemptedPrompt), false);
      assert.equal(existsSync(unlaunchedScratch), false);
      assert.equal(readFileSync(first.promptPath, 'utf8'), prompt);
      return;
    }
    assert.equal(result.reason, 'dispatch-retry-live', JSON.stringify(result));
    assert.ok(attemptedPrompt, 'exercise the admission race after the terminal ledger snapshot');
    assert.equal(readFileSync(first.promptPath, 'utf8'), prompt);
    assert.equal(readFileSync(helper, 'utf8'), 'synthetic phase helper');
    const record = JSON.parse(readFileSync(path));
    assert.equal(record.state, 'dispatched');
    assert.equal(record.launchRequestId, previous.launchRequestId);
    assert.equal(record.scratchDir, previous.scratchDir);
    assert.equal(record.promptPath, first.promptPath);
    assert.equal(record.retryCount, previous.retryCount);
    assert.equal(record.headSha, head);
    assert.equal(record.reviewedSha, previous.reviewedSha);
    assert.equal(record.targetRemediationSha, previous.targetRemediationSha);
    assert.equal(record.liveRetryLaunchRequestId, 'synthetic-retry-leaf');
    if (targetHead !== head) {
      const targetIdentity = { repo: 'fixture/repo', prNumber: 42, headSha: targetHead };
      const targetRecord = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, targetIdentity)));
      assert.equal(targetRecord.state, 'no-dispatch');
      assert.equal(targetRecord.reason, 'dispatch-retry-live');
      assert.equal(targetRecord.retryOwnerHeadSha, head);
      assert.equal(targetRecord.launchRequestId, null);
      assert.equal(targetRecord.scratchDir, null);
      assert.equal(readAmaCloserLease(root, targetIdentity), null);
      // The next admission reads the target's pointer rather than inheriting
      // launch ownership or spending an attempt on another claim refusal.
      const next = await maybeDispatchAmaCloser({ ...retryArgs,
        reviewState: { ...retryArgs.reviewState, headSha: targetHead },
        dispatchContext: { ...retryArgs.dispatchContext, reviewedSha: targetHead,
          dispatchRecordHeadSha: targetHead },
        readLaunchRequestStatusImpl: readLaunchRequestStatusFromLedgerAsync,
        execFileImpl: async () => assert.fail('the predecessor retry already owns this admission'),
      });
      assert.equal(next.reason, 'dispatch-retry-live');
      assert.equal(next.launchRequestId, previous.launchRequestId);
      assert.equal(readFileSync(helper, 'utf8'), 'synthetic phase helper');
      assert.equal(JSON.parse(readFileSync(path)).retryCount, previous.retryCount);
    }
    assert.equal(existsSync(attemptedPrompt), false);
    assert.equal(existsSync(unlaunchedScratch), false);
  });
}

test('SCRATCHRACE-01: ordinary redispatch failure still cleans terminal predecessor and unlaunched scratch', async t => {
  const root = fixture(t);
  const args = dispatchArgs(root);
  const first = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
  const previousScratch = readFileSync(first.promptPath, 'utf8').split('scratch=')[1];
  const ledgerTarget = launchRetryFixture(root, 'failed');
  let newScratch;
  const result = await maybeDispatchAmaCloser({ ...args,
    dispatchContext: { ...args.dispatchContext, ledgerTarget },
    readPullRequestStateImpl: () => ({ state: 'OPEN' }),
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv.includes('--prompt')) {
        newScratch = readFileSync(argv[argv.indexOf('--prompt') + 1], 'utf8').split('scratch=')[1];
        throw new Error('synthetic permanent refusal');
      }
      return { stdout: JSON.stringify({ status: 'failed' }) };
    },
  });
  assert.equal(result.reason, 'dispatch-failed', JSON.stringify(result));
  assert.ok(newScratch);
  assert.equal(existsSync(newScratch), false);
  assert.equal(existsSync(previousScratch), false);
});

for (const predecessor of [true, false]) {
  test(`SCRATCHRACE-01: unproven live-claim refusal is charged (predecessor=${predecessor})`, async t => {
    const root = fixture(t);
    const args = dispatchArgs(root);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    if (predecessor) await maybeDispatchAmaCloser({ ...args,
      execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
    const ledgerTarget = launchRetryFixture(root, 'failed');
    const result = await maybeDispatchAmaCloser({ ...args,
      dispatchContext: { ...args.dispatchContext, ledgerTarget },
      readPullRequestStateImpl: () => ({ state: 'OPEN' }),
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv.includes('--prompt')) throw Object.assign(new Error('synthetic refusal'), {
          stderr: 'duplicate key value violates unique constraint "uq_worker_runs_live_logical_job"',
        });
        return { stdout: JSON.stringify({ status: 'failed' }) };
      },
    });
    assert.equal(result.reason, 'dispatch-failed', JSON.stringify(result));
    assert.equal(result.skipMergeAgent, false);
    const record = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, identity)));
    assert.equal(record.retryCount, predecessor ? 2 : 1);
    assert.equal(record.state, 'dispatch-failed');
    assert.equal(record.launchRequestId, null);
    assert.equal(readAmaCloserLease(root, identity), null, 'no unknown LRQ lease is invented');
    if (predecessor) {
      let pages = 0;
      const cappedArgs = { ...args, dispatchContext: { ...args.dispatchContext, ledgerTarget },
        deliverAlertImpl: async () => { pages += 1; return { ok: true }; },
        execFileImpl: async () => assert.fail('the fast retry cap must stop admission'),
      };
      const capped = await maybeDispatchAmaCloser(cappedArgs);
      assert.equal(capped.reason, 'dispatch-refusal-slow-retry-wait');
      const exhausted = await maybeDispatchAmaCloser({ ...cappedArgs,
        dispatchContext: { ...cappedArgs.dispatchContext, dispatchedAt: '2026-10-01T07:00:00Z' },
      });
      assert.equal(exhausted.reason, 'dispatch-retry-exhausted');
      assert.equal(Boolean(exhausted.skipMergeAgent), false);
      assert.ok(pages > 0, 'bounded refusal recovery pages the operator');
    }
  });
}

for (const [leasePresent, failureCode] of [[true, 'ETIMEDOUT'], [false, 'ABORT_ERR'], [true, 'malformed-output']])
test(`RETRYCHAIN-02: unreadable retry evidence logs ${failureCode} and preserves ownership (lease=${leasePresent})`, async t => {
  const root = fixture(t);
  const args = dispatchArgs(root);
  const first = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  const path = amaCloserDispatchFilePath(root, identity);
  const before = readFileSync(path, 'utf8');
  const probe = async () => ({ok:true,row:{launch_request_id:'synthetic-lrq',status:'failed'},retryChainUnreadable:true,
    retryChainFailure:{reason:'dispatch-read-unavailable',detail:'dispatch evidence unavailable',elapsedMs:0}});
  const events = [];
  const diagnosticLogger = { ...logger, warn: line => events.push(JSON.parse(line)) };
  assert.equal(reconcileAmaCloserLease({ rootDir: root, ...identity, logger,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' }, retryChainUnreadable: true }) }), false);
  if (!leasePresent) deleteAmaCloserLease(root, identity);
  const result = await maybeDispatchAmaCloser({ ...args, logger: diagnosticLogger, readLaunchRequestStatusImpl: probe,
    execFileImpl: async () => assert.fail('incomplete retry evidence cannot authorize dispatch') });
  assert.equal(result.reason, 'dispatch-retry-chain-unreadable');
  const diagnostic = events.filter(event => event.event === 'ama_closer.retry_chain_unreadable');
  assert.equal(diagnostic.length, 1);
  assert.equal(diagnostic[0].reason, 'dispatch-read-unavailable');
  assert.equal(diagnostic[0].detail, 'dispatch evidence unavailable');
  assert.ok(diagnostic[0].elapsedMs >= 0);
  assert.equal(Object.hasOwn(diagnostic[0], 'row'), false);
  assert.equal(Object.hasOwn(diagnostic[0], 'target'), false);
  assert.doesNotMatch(JSON.stringify(diagnostic[0]), /synthetic-row-payload/);
  const scan = await reconcileAmaCloserDispatches(root, { logger, readLaunchRequestStatusImpl: probe });
  assert.equal(scan.changed, 0);
  assert.equal(scan.active.length, 1);
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(existsSync(first.promptPath), true);
  assert.equal(existsSync(JSON.parse(before).scratchDir), true);
});

for (const advancedHead of [false, true])
for (const unreadable of ['chain', 'probe'])
test(`SCRATCHRACE-01: retry traversal ${unreadable} failure releases new intent (advanced head=${advancedHead})`, async t => {
  const root = fixture(t);
  const args = dispatchArgs(root);
  const first = await maybeDispatchAmaCloser({ ...args,
    execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  const path = amaCloserDispatchFilePath(root, identity);
  const previous = JSON.parse(readFileSync(path));
  let refused = false;
  let attemptedPrompt, unlaunchedScratch;
  const targetHead = advancedHead ? 'c'.repeat(40) : head;
  const retryArgs = advancedHead ? { ...args,
    prMetadata: { ...args.prMetadata, headSha: targetHead },
    dispatchContext: { ...args.dispatchContext, allowStaleReviewHeadHammerResume: true,
      targetRemediationSha: targetHead, dispatchRecordHeadSha: head,
      livePrProbeImpl: async () => ({ state: 'OPEN', headRefOid: targetHead,
        headBranchExists: true, headRefName: 'synthetic-branch' }) },
  } : args;
  const result = await maybeDispatchAmaCloser({ ...retryArgs,
    readPullRequestStateImpl: () => ({ state: 'OPEN' }),
    readLaunchRequestStatusImpl: () => refused && unreadable === 'probe' ? { ok: false } :
      ({ ok: true, row: { status: 'failed' },
        ...(refused ? { retryChainUnreadable: true } : { retryChain: [] }) }),
    execFileImpl: async (_cmd, argv) => {
      if (argv[0] === 'dispatch' && argv.includes('--prompt')) {
        refused = true;
        attemptedPrompt = argv[argv.indexOf('--prompt') + 1];
        unlaunchedScratch = readFileSync(attemptedPrompt, 'utf8').split('scratch=')[1];
        throw new Error('uq_worker_runs_live_logical_job');
      }
      return { stdout: JSON.stringify({ status: 'failed' }) };
    },
  });
  assert.equal(result.reason, 'dispatch-retry-chain-unreadable');
  assert.equal(result.skipMergeAgent, true, 'incomplete retry evidence prevents fallback spawning');
  const record = JSON.parse(readFileSync(path));
  const targetIdentity = { ...identity, headSha: targetHead };
  const target = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, targetIdentity)));
  assert.equal(target.state, 'dispatch-failed');
  assert.equal(target.retryCount, previous.retryCount + 1);
  assert.equal(readAmaCloserLease(root, targetIdentity), null);
  assert.equal(record.launchRequestId, previous.launchRequestId);
  assert.equal(record.scratchDir, previous.scratchDir);
  if (advancedHead) assert.equal(record.state, 'launch-terminal');
  else assert.equal(record.state, 'dispatch-failed');
  assert.equal(existsSync(attemptedPrompt), false);
  assert.equal(existsSync(unlaunchedScratch), false);
  const next = await maybeDispatchAmaCloser({ ...retryArgs,
    readPullRequestStateImpl: () => ({ state: 'OPEN' }),
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' }, retryChainUnreadable: true }),
    execFileImpl: async () => assert.fail('unreadable predecessor still suppresses spawning'),
  });
  assert.equal(next.reason, 'dispatch-retry-chain-unreadable', JSON.stringify(next));
  assert.equal(existsSync(previous.scratchDir), true);
  assert.equal(existsSync(first.promptPath), true);
});

for (const evidence of ['missing', 'unreadable', 'retry-chain-unreadable']) {
  test(`SCRATCHRACE-01: ${evidence} historical terminal probe cannot poison live-record reconciliation`, async t => {
    const root = fixture(t);
    const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
    const historicalScratch = createHammerScratchDir(root);
    updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatched',
      launchRequestId: 'synthetic-historical', lastObservedStatus: 'failed', scratchDir: historicalScratch, promptDir: root,
      lastObservedAt: '2026-10-01T00:00:00Z' }));
    // Install artifacts after the writer's normal terminal cleanup.
    mkdirSync(historicalScratch, { recursive: true });
    const liveIdentity = { ...identity, prNumber: 43 };
    updateAmaCloserDispatchRecord(root, liveIdentity, () => ({ ...liveIdentity, state: 'dispatched',
      launchRequestId: 'synthetic-missing', lastObservedStatus: 'running',
      lastObservedAt: '2026-10-01T00:00:00Z' }));
    const healthyIdentity = { ...identity, prNumber: 44 };
    updateAmaCloserDispatchRecord(root, healthyIdentity, () => ({ ...healthyIdentity, state: 'dispatched',
      launchRequestId: 'synthetic-healthy', lastObservedStatus: 'running' }));
    const scan = await reconcileAmaCloserDispatches(root, { logger, now: '2026-10-02T00:00:00Z',
      readLaunchRequestStatusImpl: ({ launchRequestId }) => launchRequestId === 'synthetic-healthy'
        ? { ok: true, row: { status: 'failed' } }
        : launchRequestId === 'synthetic-historical' && evidence === 'retry-chain-unreadable'
          ? { ok: true, row: { status: 'failed' }, retryChainUnreadable: true }
        : { ok: false, reason: launchRequestId === 'synthetic-historical' && evidence === 'unreadable'
          ? 'synthetic-unreadable' : 'missing-launch-request-row' } });
    const historical = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, identity)));
    assert.equal(historical.lastObservedStatus, 'failed');
    assert.equal(historical.terminalLaunchStatus, undefined);
    assert.equal(existsSync(historicalScratch), true);
    assert.equal(scan.unreadable, 0);
    assert.equal(scan.missing, 1);
    assert.equal(JSON.parse(readFileSync(amaCloserDispatchFilePath(root, liveIdentity))).terminalLaunchStatus, 'not-found');
  });
}

test('SCRATCHRACE-01: interrupted admission still cleans terminal scratch belonging to another PR', async t => {
  const root = fixture(t);
  const args = dispatchArgs(root);
  const identity = { repo: 'fixture/repo', prNumber: 43, headSha: head };
  const scratchDir = createHammerScratchDir(root);
  updateAmaCloserDispatchRecord(root, identity, () => ({ ...identity, state: 'dispatched',
    launchRequestId: 'synthetic-other', lastObservedStatus: 'running', scratchDir, promptDir: root,
    lastObservedAt: args.dispatchContext.dispatchedAt }));
  const controller = new AbortController();
  await assert.rejects(maybeDispatchAmaCloser({ ...args, signal: controller.signal,
    readLaunchRequestStatusImpl: () => ({ ok: true, row: { status: 'failed' } }),
    observeCloserBacklogImpl: async () => {
      controller.abort(new Error('synthetic admission abort'));
      return 0;
    },
    execFileImpl: async () => assert.fail('aborted admission cannot launch'),
  }), /synthetic admission abort/);
  assert.equal(existsSync(scratchDir), false);
});

for (const interrupted of ['prelaunch', 'dispatch']) {
  test(`SCRATCHRACE-01: ${interrupted} admission abort preserves deferred predecessor artifacts`, async t => {
    const root = fixture(t);
    const args = dispatchArgs(root);
    const first = await maybeDispatchAmaCloser({ ...args,
      execFileImpl: async () => ({ stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-lrq' }) }) });
    const previousScratch = readFileSync(first.promptPath, 'utf8').split('scratch=')[1];
    const helper = join(previousScratch, 'synthetic-phase.sh');
    writeFileSync(helper, 'synthetic phase helper');
    const controller = new AbortController();
    let newPrompt;
    let newScratch;
    const attempt = maybeDispatchAmaCloser({ ...args, signal: controller.signal,
      dispatchContext: { ...args.dispatchContext, ledgerTarget: launchRetryFixture(root, 'failed') },
      readPullRequestStateImpl: () => ({ state: 'OPEN' }),
      // The harness resolves after terminal predecessor cleanup is deferred,
      // but before a new attempt can launch.
      resolveCloserDispatchHarnessImpl: async () => {
        if (interrupted === 'prelaunch') controller.abort(new Error('synthetic admission abort'));
        controller.signal.throwIfAborted();
        return { workerClass: 'hammer', fellBack: false };
      },
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'dispatch' && argv.includes('--prompt')) {
          newPrompt = argv[argv.indexOf('--prompt') + 1];
          newScratch = readFileSync(newPrompt, 'utf8').split('scratch=')[1];
          controller.abort(new Error('synthetic admission abort'));
          throw controller.signal.reason;
        }
        return { stdout: JSON.stringify({ status: 'failed' }) };
      },
    });
    if (interrupted === 'prelaunch') await assert.rejects(attempt, /synthetic admission abort/);
    else assert.equal((await attempt).reason, 'dispatch-interrupted');
    assert.equal(readFileSync(helper, 'utf8'), 'synthetic phase helper');
    assert.equal(existsSync(first.promptPath), true);
    if (interrupted === 'dispatch') {
      assert.ok(newScratch);
      assert.equal(existsSync(newScratch), true, 'submitted unknown launch retains its scratch');
      assert.equal(existsSync(newPrompt), true, 'submitted unknown launch retains its prompt');
    }
  });
}

for (const status of ['merged', 'closed', 'no-merge', 'no-merge:synthetic-stop', 'failed', 'superseded']) {
  test(`SCRATCHLEAK-01: ${status} terminal writer removes the unheld run and test tree`, t => {
    const root = fixture(t);
    const scratchDir = createHammerScratchDir(root);
    mkdirSync(join(scratchDir, 'tmp-tests'));
    writeFileSync(join(scratchDir, 'tmp-tests', 'synthetic-test'), 'synthetic');
    updateAmaCloserDispatchRecord(root, { repo: 'fixture/repo', prNumber: 42, headSha: head },
      () => ({ state: 'dispatched', outcome: status, scratchDir, promptDir: root }));
    assert.equal(existsSync(scratchDir), false);
  });
}

test('SCRATCHLEAK-01: draining recorded process retains scratch until it exits', t => {
  const root = fixture(t);
  const scratchDir = createHammerScratchDir(root);
  const record = { state: 'launch-terminal', scratchDir, promptDir: root, pid: 12345 };
  assert.equal(cleanupHammerScratchDir(record, logger, { processKillImpl: () => {} }), false);
  assert.equal(existsSync(scratchDir), true);
  assert.equal(cleanupHammerScratchDir(record, logger, { processKillImpl: () => {
    throw Object.assign(new Error('synthetic absent process'), { code: 'ESRCH' });
  } }), true);
  assert.equal(existsSync(scratchDir), false);
});

test('CLOSERSCRATCHCEILING-01: git started in closer scratch cannot discover the enclosing checkout', async t => {
  const root = fixture(t);
  const base = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete base[key];
  const init = spawnSync('git', ['init', '-q', root], { encoding: 'utf8', env: base });
  assert.equal(init.status, 0, init.stderr);
  const promptDir = join(root, 'data', 'follow-up-jobs', 'ama-closer-prompts');
  const scratchDir = createHammerScratchDir(promptDir);
  const toplevel = (cwd, env) => spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, env, encoding: 'utf8' });

  // Control: the inherited environment alone walks up to the enclosing repo.
  const control = toplevel(scratchDir, base);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(realpathSync(control.stdout.trim()), realpathSync(root));

  const env = await hammerScratchEnvironment(scratchDir,
    { ...base, GIT_CEILING_DIRECTORIES: '/synthetic/ceiling' }, root);
  for (const cwd of [scratchDir, join(scratchDir, 'nested'), promptDir]) {
    mkdirSync(cwd, { recursive: true });
    const fenced = toplevel(cwd, env);
    assert.notEqual(fenced.status, 0, `${cwd} resolved ${fenced.stdout}`);
    assert.match(fenced.stderr, /not a git repository/);
  }

  // A repository the worker creates inside scratch is still discoverable.
  const inner = join(scratchDir, 'inner-repo');
  assert.equal(spawnSync('git', ['init', '-q', inner], { encoding: 'utf8', env: base }).status, 0);
  const innerTop = toplevel(inner, env);
  assert.equal(innerTop.status, 0, innerTop.stderr);
  assert.equal(realpathSync(innerTop.stdout.trim()), realpathSync(inner));

  // Inherited ceilings are preserved, not replaced.
  assert.deepEqual(env.GIT_CEILING_DIRECTORIES.split(':'),
    [resolve(promptDir), resolve(promptDir, '..'), '/synthetic/ceiling']);
});

test('SCRATCHLEAK-01: dispatch environment contains one private pytest base temp with retention one', async t => {
  const root = fixture(t);
  const promptDir = join(root, 'synthetic directory with spaces');
  const scratchDir = createHammerScratchDir(promptDir);
  const env = await hammerScratchEnvironment(scratchDir, { PYTEST_ADDOPTS: '-q -o tmp_path_retention_count=3', SYNTHETIC: 'retained' }, root);
  t.after(() => rmSync(env.TMPDIR, { recursive: true, force: true }));
  assert.equal(env.SYNTHETIC, 'retained');
  assert.equal(env.PYTEST_ADDOPTS, `-q -o tmp_path_retention_count=3 --basetemp=${JSON.stringify(join(env.TMPDIR, 'tmp-tests'))} -o tmp_path_retention_count=1`);
  let dispatchEnv;
  const result = await maybeDispatchAmaCloser({ ...dispatchArgs(root), execFileImpl: async (_cmd, argv, options) => {
    if (argv[0] === 'dispatch') dispatchEnv = options.env;
    return { stdout: JSON.stringify({ ticketRef: 'AMA-PR-42', launchRequestId: 'synthetic-temp-lrq' }) };
  } });
  assert.equal(result.dispatched, true, JSON.stringify(result));
  const record = JSON.parse(readFileSync(amaCloserDispatchFilePath(root, { repo: 'fixture/repo', prNumber: 42, headSha: head })));
  assert.equal(dispatchEnv.GIT_CEILING_DIRECTORIES.split(':')[0], resolve(record.scratchDir, '..'));
  assert.ok(dispatchEnv.PYTEST_ADDOPTS.includes(`--basetemp=${JSON.stringify(join(dispatchEnv.TMPDIR, 'tmp-tests'))}`));
  assert.ok(dispatchEnv.PYTEST_ADDOPTS.endsWith('-o tmp_path_retention_count=1'));
});

test('closer fixture permits disabled dispatch without a scratch base', async t => {
  assert.equal((await maybeDispatchAmaCloser()).reason, 'ama-disabled');
  assert.equal((await maybeDispatchAmaCloser({ rootDir: fixture(t) })).reason, 'ama-disabled');
});

test('production closer allocation enforces the socket budget for an explicit parent', async t => {
  const root = fixture(t);
  const longBase = join(root, 'synthetic-oversized-socket-parent');
  mkdirSync(longBase);
  await assert.rejects(productionHammerScratchEnvironment(root, {}, longBase), /harness-fault:socket-path/);
  assert.deepEqual(readdirSync(longBase), []);
});

test('SCRATCHLEAK-01: unreadable lease defers disk cleanup without failing terminal status persistence', t => {
  const root = fixture(t);
  const scratchDir = createHammerScratchDir(root);
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  const leasePath = amaCloserLeaseFilePath(root, identity);
  mkdirSync(resolve(leasePath, '..'), { recursive: true });
  writeFileSync(leasePath, 'synthetic unreadable lease');
  const messages = [];
  const record = { ...identity, scratchDir, promptDir: root, state: 'launch-terminal' };
  assert.equal(cleanupHammerScratchDir(record, { warn: message => messages.push(message) }, { rootDir: root }), false);
  assert.equal(messages.length, 1);
  const next = updateAmaCloserDispatchRecord(root, identity, () => record,
    { cleanupScratchImpl: candidate => cleanupHammerScratchDir(candidate, logger, { rootDir: root }) });
  assert.equal(next.state, 'launch-terminal');
  assert.equal(existsSync(scratchDir), true);
});

// HAMSCRATCHRO-01: a target-repo test can leave a directory without owner
// write permission; scratch cleanup must still remove the tree safely.
const canTestReadOnly = process.getuid?.() !== 0;
function readOnlyScratch(root, mode = 0o500) {
  const scratchDir = createHammerScratchDir(root);
  const outside = join(root, 'outside-target');
  mkdirSync(outside);
  writeFileSync(join(outside, 'kept.txt'), 'synthetic outside content');
  const readonly = join(scratchDir, 'tmp-tests', 'tree', 'readonly');
  mkdirSync(readonly, { recursive: true });
  writeFileSync(join(readonly, 'file'), 'synthetic');
  symlinkSync(outside, join(readonly, 'link'));
  fs.chmodSync(join(outside, 'kept.txt'), 0o444);
  fs.linkSync(join(outside, 'kept.txt'), join(readonly, 'hardlink'));
  fs.chmodSync(readonly, mode);
  return { scratchDir, outside, readonly };
}
function restoreReadOnly(path) { try { fs.chmodSync(path, 0o700); } catch {} }
// Teardown must reopen read-only directories a failed run leaves behind.
function roFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hammer-scratch-test-'));
  t.after(() => {
    const reopen = path => {
      let entries = [];
      try { fs.chmodSync(path, 0o700); entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) if (entry.isDirectory()) reopen(join(path, entry.name));
    };
    reopen(root);
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

for (const mode of [0o500, 0o000]) test(`scratch cleanup preserves outside inodes under mode ${mode.toString(8)}`, { skip: !canTestReadOnly }, t => {
  const root = roFixture(t);
  const { scratchDir, outside } = readOnlyScratch(root, mode);
  t.after(() => restoreReadOnly(join(scratchDir, 'tmp-tests', 'tree', 'readonly')));
  const outsideMode = statSync(outside).mode;
  const messages = [];
  assert.equal(cleanupHammerScratchDir({ scratchDir, promptDir: root }, { warn: m => messages.push(m) }), true);
  assert.equal(existsSync(scratchDir), false);
  assert.deepEqual(messages, []);
  // Neither the link target's contents nor its mode may change.
  assert.equal(readFileSync(join(outside, 'kept.txt'), 'utf8'), 'synthetic outside content');
  assert.equal(statSync(outside).mode, outsideMode);
  assert.equal(statSync(join(outside, 'kept.txt')).mode & 0o777, 0o444);
});

test('scratch cleanup strips a trailing slash before unlinking a scratch symlink', t => {
  const root = fixture(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'kept'), 'synthetic');
  const link = join(root, 'hammer-scratch-link');
  symlinkSync(outside, link);
  assert.equal(cleanupHammerScratchDir({ promptDir: root, scratchDir: `${link}/` }, logger), true);
  assert.equal(existsSync(link), false);
  assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'synthetic');
});

test('HAMSCRATCHRO-01: an outside read-only directory behind a link keeps its mode', { skip: !canTestReadOnly }, t => {
  const root = roFixture(t);
  const { scratchDir, outside } = readOnlyScratch(root);
  fs.chmodSync(outside, 0o500);
  t.after(() => restoreReadOnly(outside));
  assert.equal(cleanupHammerScratchDir({ scratchDir, promptDir: root }, logger), true);
  assert.equal(existsSync(scratchDir), false);
  assert.equal(statSync(outside).mode & 0o777, 0o500);
  assert.equal(readFileSync(join(outside, 'kept.txt'), 'utf8'), 'synthetic outside content');
});

test('HAMSCRATCHRO-01: a live recorded pid keeps a read-only scratch tree', { skip: !canTestReadOnly }, t => {
  const root = roFixture(t);
  const { scratchDir, readonly } = readOnlyScratch(root);
  t.after(() => restoreReadOnly(readonly));
  assert.equal(cleanupHammerScratchDir({ scratchDir, promptDir: root, pid: process.pid }, logger), false);
  assert.equal(existsSync(join(readonly, 'file')), true);
  assert.equal(statSync(readonly).mode & 0o777, 0o500, 'a kept tree is not touched');
});

test('HAMSCRATCHRO-01: a held lease keeps a read-only scratch tree', { skip: !canTestReadOnly }, t => {
  const root = roFixture(t);
  const { scratchDir, readonly } = readOnlyScratch(root);
  t.after(() => restoreReadOnly(readonly));
  const identity = { repo: 'fixture/repo', prNumber: 42, headSha: head };
  acquireAmaCloserLease({ rootDir: root, ...identity, now: '2026-10-01T00:00:00Z', host: 'synthetic-host', watcherPid: 123 });
  assert.equal(cleanupHammerScratchDir({ scratchDir, promptDir: root, ...identity }, logger, { rootDir: root }), false);
  assert.equal(existsSync(join(readonly, 'file')), true);
  assert.equal(statSync(readonly).mode & 0o777, 0o500);
});

test('HAMSCRATCHRO-01: a path outside the hammer-scratch namespace is still refused', { skip: !canTestReadOnly }, t => {
  const root = roFixture(t);
  const foreign = join(root, 'other-dir');
  mkdirSync(join(foreign, 'readonly'), { recursive: true });
  writeFileSync(join(foreign, 'readonly', 'file'), 'synthetic');
  fs.chmodSync(join(foreign, 'readonly'), 0o500);
  t.after(() => restoreReadOnly(join(foreign, 'readonly')));
  assert.equal(cleanupHammerScratchDir({ scratchDir: foreign, promptDir: root }, logger), false);
  assert.equal(cleanupHammerScratchDir({ scratchDir: join(root, 'hammer-scratch-x', '..', 'other-dir'), promptDir: root }, logger), false);
  assert.equal(existsSync(join(foreign, 'readonly', 'file')), true);
  assert.equal(statSync(join(foreign, 'readonly')).mode & 0o777, 0o500);
});

test('HAMSCRATCHRO-01: a removal error other than a permission failure still logs and retains the tree', t => {
  const root = roFixture(t);
  const scratchDir = createHammerScratchDir(root);
  const sub = join(scratchDir, 'sub');
  mkdirSync(sub);
  if (canTestReadOnly) fs.chmodSync(sub, 0o500);
  t.after(() => restoreReadOnly(sub));
  const messages = [];
  const originalRm = fs.rmSync;
  t.mock.method(fs, 'rmSync', (path, options) => {
    if (path === scratchDir) throw Object.assign(new Error('synthetic I/O failure'), { code: 'EIO' });
    return originalRm(path, options);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(cleanupHammerScratchDir({ scratchDir, promptDir: root }, { warn: m => messages.push(m) }), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(messages, ['hammer scratch cleanup failed: synthetic I/O failure']);
  assert.equal(existsSync(sub), true);
  if (canTestReadOnly) assert.equal(statSync(sub).mode & 0o777, 0o500, 'other errors do not trigger permission repair');
});
