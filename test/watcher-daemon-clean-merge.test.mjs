import {dispatchReadTransport} from '../src/dispatch-read-client.mjs';
import {userInfo} from 'node:os';
import { acquireMergeLease, acquireDaemonMergeLease, inspectMergeLease, readMergeLeaseWaiters, releaseMergeLease, withDaemonMergeReservation } from '../src/ama/merge-lease.mjs';
import './helpers/load-aware-timeout-fixture.mjs';
import { createNoProgressLaneGate, handlePostedReviewRow } from '../src/posted-review-row.mjs';
import { proveCloserAuthoredStaleHead } from '../src/closer-authored-stale.mjs';
import { updateAmaCloserDispatchRecord, readAmaCloserDispatchRecord } from '../src/ama/dispatch-closer.mjs';
import { inspectCiBootstrap } from '../src/ci-recovery.mjs';
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getHeadCloserCommitSuppression } from '../src/head-closer-commit-suppression.mjs';

import { maybeDispatchAmaClosureFor, readHeadAttestationChainForPr, resolveOperatorMergeAccountability, runDaemonCleanMergeAttempt as runDaemonCleanMergeAttemptReal, resolveDaemonWorkerIdentityForPr, resolveDaemonWorkerIdentityFromHeadAttestation } from "../src/watcher.mjs";
import {
  attemptDaemonCleanMerge,
  DAEMON_MERGE_DISPOSITION,
  DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS,
} from '../src/ama/daemon-merge.mjs';
import { resolveMergeAgentCoexistenceForWatcher } from '../src/ama-closure-orchestration.mjs';
import { createAmaHammerBackgroundQueue } from '../src/ama-hammer-background-dispatch.mjs';
import { observeClosureWait } from '../src/ama/closure-wait.mjs';
import { readDaemonMergeParks } from '../src/daemon-merge-park-log.mjs';
import { appendAmaAuditAttempt } from '../src/ama/audit.mjs';
import { __testables__ as daemonCleanMergeTestables } from '../src/daemon-clean-merge.mjs';
import { hasOperatorApprovedOverride } from '../src/ama/eligibility.mjs';
import { followUpJobFilePrefix } from '../src/follow-up-job-names.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';

// Integration test for the MSM-03 wiring seam in `maybeDispatchAmaClosureFor`:
// the daemon clean-merge attempt runs BEFORE the AMA closer dispatch, and any
// disposition other than `not-taken` short-circuits (no closer/hammer spawn).

// Saving and restoring the CI cost mode relies on node:test's default serial
// execution of top-level tests in this file. Scope the override to test bodies.
function advisoryTest(register) {
  return (name, options, run) => {
    if (typeof name === 'function') {
      run = name;
      name = undefined;
    } else if (name !== null && typeof name === 'object') {
      run = options;
      options = name;
      name = undefined;
    } else if (typeof options === 'function') {
      run = options;
      options = undefined;
    }
    if (typeof run !== 'function' || options?.skip) return register(name, options, run);
    if (run.length === 2) throw new TypeError('CI cost mode fixture requires a synchronous or promise-based test body');
    return register(name ?? run.name, options, t => withCiCostMode(undefined, () => run(t)));
  };
}

const test = Object.assign(advisoryTest(nodeTest), nodeTest, {
  only: advisoryTest(nodeTest.only),
  todo: advisoryTest(nodeTest.todo),
});

test.skip('skip registration accepts a done callback without running its body', (_t, done) => {
  done(new Error('skipped body ran'));
});

test('advisory test registration runs options-first bodies and rejects done callbacks', async t => {
  const register = advisoryTest(t.test.bind(t));
  await withCiCostMode('blocking', async () => {
    let ran = false;
    await register({ timeout: 1000 }, async function optionsFirst() {
      ran = true;
      assert.equal(process.env.AMA_CI_COST_MODE, undefined);
    });
    assert.equal(ran, true, 'node:test ran the options-first body');
    assert.equal(process.env.AMA_CI_COST_MODE, 'blocking');
    await register('skipped done callback', { skip: true }, (_t, done) => {
      ran = false;
      done();
    });
    assert.equal(ran, true, 'node:test skipped the callback body');
    assert.throws(() => register('done callback', (_t, done) => done()), /requires a synchronous or promise-based test body/);
  });
});

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'watcher-daemon-clean-merge-'));
}

function loadAmaEnabledConfig() {
  return {
    getMergeAuthorityConfig() {
      return {
        enabled: true,
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
        strictNonBlockingRemediation: true,
        lha: { consumeAttestations: false },
      };
    },
    getOrchestrationMode() {
      return 'native';
    },
  };
}

function loadAmaEnabledAutonomousDisabledConfig() {
  return {
    getMergeAuthorityConfig() {
      return {
        enabled: true,
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: false,
        strictMode: true,
        lha: { consumeAttestations: false },
      };
    },
    getOrchestrationMode() {
      return 'native';
    },
  };
}

function loadAmaEnabledRequiredContextsConfig() {
  return {
    getMergeAuthorityConfig() {
      return {
        enabled: true,
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
        lha: { consumeAttestations: false },
        requiredCheckContexts: ['ci/lint', 'ci/test'],
      };
    },
    getOrchestrationMode() {
      return 'native';
    },
  };
}

const CLEAN_COMMENT_ONLY_REVIEW_BODY = [
  '## Blocking Issues',
  '',
  '- None.',
  '',
  '## Non-blocking Issues',
  '',
  '- None.',
  '',
  '## Verdict',
  '',
  'Comment only',
].join('\n');

function baseArgs(rootDir) {
  return {
    rootDir,
    reviewStateRow: {
      review_status: 'posted',
      review_body: CLEAN_COMMENT_ONLY_REVIEW_BODY,
      reviewer_head_sha: 'head-live',
      reviewer: 'codex',
    },
    dispatchJob: { blockingFindingCount: 0, blockingFindingState: 'known' },
    candidate: {
      headSha: 'head-live',
      title: 'Preserve author title',
      baseBranch: 'main',
      prState: 'open',
      isDraft: false,
      riskClass: 'low',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
      prAuthor: 'builder',
    },
    labelNames: [],
    repoPath: 'acme/repo',
    prNumber: 300,
    currentRevisionRef: 'head-live',
    loadConfigImpl: loadAmaEnabledConfig,
    fetchLatestHeadReviewBodiesImpl: async () => [CLEAN_COMMENT_ONLY_REVIEW_BODY],
    liveReviewRetryDelaysMs: [0, 0],
    logger: { warn() {}, log() {} },
  };
}

test('an exhausted wake still pages through the bounded closure wait', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = baseArgs(rootDir);
  const pages = [];
  let now = Date.now();
  args.reviewStateRow.posted_at = new Date(now).toISOString();
  const pass = () => maybeDispatchAmaClosureFor({ ...args, now: () => now,
    requestEligibleHammerWakeImpl: () => ({ reason: 'wake-expiry-cap-reached', retryable: false }),
    observeClosureWaitImpl: wait => wait.waitClass === 'wake-expiry-cap-reached'
      ? observeClosureWait({ ...wait, pageImpl: async text => pages.push(text) }) : { exhausted: true },
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
      reason: 'pending-required-checks' }),
  });
  await pass();
  assert.equal(pages.length, 0);
  now += 86_400_000;
  await pass();
  await pass();
  assert.equal(pages.length, 1);
  assert.match(pages[0], /Three renewed closer wake windows expired/);
});

function findingsArgs(rootDir) {
  const args = baseArgs(rootDir);
  const body = CLEAN_COMMENT_ONLY_REVIEW_BODY.replace('## Non-blocking Issues\n\n- None.',
    '## Non-blocking Issues\n\n- Improve the error message.');
  return { ...args, reviewStateRow: { ...args.reviewStateRow, review_body: body },
    dispatchJob: { ...args.dispatchJob, remediationStopCode: 'max-rounds-reached', nonBlockingFindingCount: 1, nonBlockingFindingState: 'known' },
    fetchLatestHeadReviewBodiesImpl: async () => [body] };
}

function recordFinalPush({ rootDir, repoPath, prNumber }, headSha) {
  const completedDir = join(rootDir, 'data/follow-up-jobs/completed');
  mkdirSync(completedDir, { recursive: true });
  writeFileSync(join(completedDir, `${followUpJobFilePrefix(repoPath, prNumber)}fixture.json`), JSON.stringify({
    repo: repoPath, prNumber, status: 'completed', revisionRef: 'd'.repeat(40),
    completion: { finalRemediationPush: true, workerPushedHeadSha: headSha },
    reReview: { requested: false, nextAction: { head: headSha } },
  }));
}

for (const scenario of ['fresh-clean', 'fresh-finding', 'older-clean', 'new-head', 'live-closer']) {
test(`CLOSERREARM-01 ${scenario} after a terminal closer stop`, async t => {
  const { acquireAmaCloserLease, updateAmaCloserLease } = await import('../src/ama/closer-lease.mjs');
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = scenario === 'fresh-finding' ? findingsArgs(rootDir) : baseArgs(rootDir);
  const head = 'a'.repeat(40), oldHead = scenario === 'new-head' ? 'b'.repeat(40) : head;
  const stoppedAt = '2026-01-01T00:00:00.000Z';
  const postedAt = scenario === 'older-clean' ? '2025-12-31T23:59:00.000Z' : '2026-01-01T00:10:00.000Z';
  const identity = { rootDir, repo: args.repoPath, prNumber: args.prNumber, headSha: oldHead };
  appendAmaAuditAttempt({ hqRoot: rootDir, ...identity, attempt: {
    outcome: 'failed-without-merge', attemptPhase: 'hammer-terminal',
    reason: 'review-read-failed', head: oldHead, startedAt: stoppedAt,
    closingStatus: 'Final adjudication ended without merge; operator follow-through required.',
  } });
  acquireAmaCloserLease({ ...identity, now: stoppedAt });
  updateAmaCloserLease({ ...identity, status: 'dispatched', lrqId: 'synthetic-ended', now: stoppedAt });
  if (scenario !== 'live-closer') updateAmaCloserLease({ ...identity, status: 'terminal',
    terminalOutcome: 'failed-without-merge', now: stoppedAt });
  t.mock.method(dispatchReadTransport, 'lookup', async () => ({
    schema_version: 1, status: 'found', complete: true, roots: ['synthetic-ended'],
    items: [{ launch_request_id: 'synthetic-ended',
      status: scenario === 'live-closer' ? 'running' : 'succeeded',
      terminal_at: scenario === 'live-closer' ? null : stoppedAt }], retry_edges: [],
  }));
  let merges = 0;
  await maybeDispatchAmaClosureFor({ ...args,
    candidate: { ...args.candidate, headSha: head }, currentRevisionRef: head,
    reviewStateRow: { ...args.reviewStateRow, reviewer_head_sha: head, posted_at: postedAt },
    now: () => Date.parse(postedAt),
    env: { ...process.env, HQ_ROOT: rootDir },
    runDaemonCleanMergeAttemptImpl: async input => {
      assert.equal(input.currentPrHeadSha, head);
      assert.equal(input.sharedNextAction.decision.actor, 'daemon');
      if (scenario === 'fresh-clean') {
        assert.ok(input.sharedNextAction.decision.evidenceRefs.includes('stop-superseded-by-exact-head-review'));
      }
      merges++;
      return { disposition: 'merged', merged: true };
    },
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, reason: 'synthetic-stop' }),
    deliverAlertImpl: async () => {},
  });
  assert.equal(merges, ['fresh-clean', 'new-head'].includes(scenario) ? 1 : 0);
});
}

test('CIUNKNOWN-01 settled zero-finding review stays on merge path when CI is unknown', async () => {
  const rootDir = tempRoot();
  try {
    let hammerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      candidate: { ...baseArgs(rootDir).candidate, statusCheckRollup: [] },
      dispatchJob: { blockingFindingCount: 0, blockingFindingState: 'known',
        nonBlockingFindingCount: 0, nonBlockingFindingState: 'known' },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'not-eligible', reasons: ['ci-not-green'], ciMergePathPending: true,
      }),
      maybeDispatchAmaCloserImpl: async () => { hammerCalls++; return { dispatched: true }; },
    });
    assert.equal(result.nextAction.action, 'wait-for-CI');
    assert.equal(result.skipMergeAgent, true);
    assert.equal(hammerCalls, 0);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

for (const proofCase of ['verified', 'unverified', 'foreign-head', 'foreign-repo', 'unavailable', 'truncated', 'missing-schema']) {
test(`CIUNKNOWN-01 bootstrap proof ${proofCase} retains exact merge authority`, async t => {
  const rootDir = tempRoot();
  try {
    const head = '2f1c6edc'.padEnd(40, '0');
    t.mock.method(dispatchReadTransport, 'hostServicesSync', request => ({
      ...(proofCase === 'missing-schema' ? {} : {schema_version: 1}),
      status: ['unavailable', 'truncated'].includes(proofCase) ? proofCase : 'found',
      data: {repo: proofCase === 'foreign-repo' ? 'acme/foreign' : request.repo,
        headSha: proofCase === 'foreign-head' ? 'f'.repeat(40) : request.head_sha,
        verified: proofCase !== 'unverified' && request.action === 'managed_ci'},
    }));
    t.mock.method(dispatchReadTransport, 'observationSync', () => ({schema_version: 1, status: 'found', ownerUser: userInfo().username}));
    let proofReads = 0;
    const notices = [];
    let merged = false;
    let attempted;
    const result = await runDaemonCleanMergeAttempt({ rootDir,
      cfg: { autonomousMergeExecutionEnabled: true, strictMode: true,
        branchProtection: { required: false }, lha: { consumeAttestations: false } },
      repoPath: 'acme/searchlight', prNumber: 2,
      candidate: { baseBranch: 'main', headSha: head, prState: 'open', title: '[codex] bootstrap fixture' },
      gateSnapshot: { reviewedHeadSha: head, settledReview: { verdict: 'settled-success' } },
      reviewState: { blockingFindingCount: 0, blockingFindingState: 'known',
        nonBlockingFindingCount: 0, nonBlockingFindingState: 'known' },
      reviewStateRow: { reviewer: 'gemini' }, currentPrHeadSha: head,
      fetchRollupImpl: async () => ({ headSha: head, state: merged ? 'MERGED' : 'OPEN',
        checks: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: [] }),
      inspectCiBootstrapImpl: async args => {
        proofReads++;
        return inspectCiBootstrap({ ...args, deliverAlertImpl: async (text, { payload }) => {
          notices.push([text, payload.reason]);
          return { queued: true };
        } });
      },
      readBuildCompletionSignalForPrImpl: () => ({ ok: true, row: {
        launch_request_id: 'lrq_bootstrap', worker_class: 'codex', head_sha: head } }),
      attemptDaemonCleanMergeImpl: async args => {
        attempted = args;
        const { attemptDaemonCleanMerge } = await import('../src/ama/daemon-merge.mjs');
        return attemptDaemonCleanMerge(args);
      },
      execFileImpl: async (command, args) => {
        assert.equal(command, 'gh');
        if (args[0] === 'api') {
          const path = args.at(-1);
          const result = path.includes('/actions/workflows') ? { total_count: 0, workflows: [] }
            : path.endsWith('/rules/branches/main') ? []
            : path.endsWith('/branches/main') ? { name: 'main', protected: false }
            : path.endsWith('/status') ? { total_count: 0, statuses: [] }
            : path.endsWith('/check-suites') ? { total_count: 0, check_suites: [] } : null;
          assert.notEqual(result, null, path);
          return { stdout: JSON.stringify(result) };
        }
        assert.ok(args.includes('--match-head-commit'));
        merged = true;
        return { stdout: '', stderr: '' };
      },
      env: { HQ_ROOT: rootDir }, logger: { log() {}, warn() {} },
    });
    assert.deepEqual(notices, proofCase === 'verified' ? [] : [
      [`acme/searchlight#2@${head}: repo has no CI`, 'repo has no CI'],
    ]);
    if (proofCase === 'verified') {
      assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
      assert.ok(proofReads >= 2);
      assert.equal(attempted.auditMetadata.ciMode, 'no-ci-bootstrap');
      assert.equal(attempted.liveGate.requiredChecks, true);
    } else {
      assert.notEqual(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
      assert.equal(merged, false);
    }
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});
}

test('AMA closure loads merge-authority policy for the supplied domain id', async () => {
  const rootDir = tempRoot();
  try {
    mkdirSync(join(rootDir, 'domains'), { recursive: true });
    writeFileSync(
      join(rootDir, 'domains', 'security-pr.json'),
      JSON.stringify({
        id: 'security-pr',
        mergeAuthority: { enabled: false },
      }),
    );

    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      domainId: 'security-pr',
      runDaemonCleanMergeAttemptImpl: async () => {
        throw new Error('domain-disabled AMA must short-circuit before daemon merge');
      },
      maybeDispatchAmaCloserImpl: async () => {
        throw new Error('domain-disabled AMA must not dispatch a closer');
      },
    });

    assert.deepEqual(result, {
      dispatched: false,
      reason: 'ama-disabled',
      amaEnabled: false,
      namedReason: 'ama-disabled',
    });
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('AMA disabled audit eligibility reads required check contexts from merge-authority config', async () => {
  const rootDir = tempRoot();
  try {
    let auditArgs = null;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      candidate: {
        ...baseArgs(rootDir).candidate,
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'ci/lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'not-eligible',
      }),
      writeAutonomousMergeDisabledAuditImpl: (args) => {
        auditArgs = args;
        return { written: true, path: '/tmp/audit.json' };
      },
      loadConfigImpl: () => {
        const loaded = loadAmaEnabledRequiredContextsConfig();
        return {
          ...loaded,
          getMergeAuthorityConfig() {
            return {
              ...loaded.getMergeAuthorityConfig(),
              autonomousMergeExecutionEnabled: false,
            };
          },
        };
      },
    });

    assert.equal(result.reason, 'autonomous-merge-execution-disabled');
    assert.deepEqual(auditArgs?.eligibilityReasons, ['ci-not-green']);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('eligible daemon merge during recovery bypasses full closer capacity', async () => {
  const rootDir = tempRoot();
  try {
    for (let prNumber = 900; prNumber < 932; prNumber++) {
      const identity = { repo: 'acme/repo', prNumber, headSha: baseArgs(rootDir).candidate.headSha };
      updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity,
        state: 'dispatched', launchRequestId: `live-${prNumber}`, lastObservedStatus: 'running',
        lastAttemptedAt: new Date().toISOString() }));
    }
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      automatedRecovery: true,
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.MERGED,
        reason: 'merged',
        merged: true,
        attempts: 1,
      }),
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: false, reason: 'ama-closer-launch-in-progress' };
      },
    });

    assert.equal(closerCalls, 0, 'the closer/hammer must NOT be dispatched when the daemon merged');
    assert.equal(result.dispatched, false);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, `daemon-${DAEMON_MERGE_DISPOSITION.MERGED}`);
    assert.equal(result.daemonCleanMerge.merged, true);
    assert.equal(result.amaEnabled, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a trailer-only hammer head goes to independent review after its live checks settle', async t => {
  const rootDir = tempRoot();
  try {
    const reviewedHead = 'reviewed-trailer-head';
    const currentHead = 'current-trailer-head';
    const base = baseArgs(rootDir);
    const checks = base.candidate.statusCheckRollup;
    let liveReads = 0;
    let seenOptions = null;
    const result = await maybeDispatchAmaClosureFor({
      ...base,
      logger: { warn() {}, debug: message => {
        if (message.includes('hammer-head-ownership')) t.diagnostic(message);
      } },
      reviewStateRow: {
        ...base.reviewStateRow,
        reviewer_head_sha: reviewedHead,
      },
      dispatchJob: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      candidate: {
        ...base.candidate,
        headSha: currentHead,
        statusCheckRollup: checks.map(check => ({ ...check, status: 'IN_PROGRESS', conclusion: undefined })),
      },
      currentRevisionRef: currentHead,
      fetchCurrentPrStateImpl: async () => {
        liveReads++;
        return { state: 'OPEN', headSha: currentHead, statusCheckRollup: checks };
      },
      fetchLatestHeadReviewBodiesImpl: async (_repo, _pr, head) => head === currentHead ? [] : [CLEAN_COMMENT_ONLY_REVIEW_BODY],
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'covered-by-closer-test',
      }),
      resolveHeadCloserCommitSuppressionImpl: options => getHeadCloserCommitSuppression({ ...options,
        activeHammerPublicationImpl: () => null, readPrTenureImpl: async () => null,
        fetchVerifiedCommitFromLocalGitImpl: async () => { await delay(10); return null; },
        execGhWithRetryImpl: async () => {
          await delay(30);
          return { stdout: JSON.stringify({ sha: currentHead, message: 'Closed-By: hammer',
            authorLogin: 'the-hammer-lacey[bot]' }) };
        },
      }),
      fetchHeadCloserVerifiedCommitImpl: async ({ headSha }) => {
        assert.equal(headSha, currentHead);
        return {
          sha: currentHead,
          parentSha: reviewedHead,
          message: [
            'HAM bookkeeping closeout',
            '',
            'Closed-By: hammer (adversarial-pipe-mode)',
            '',
          ].join('\n'),
          trailers: { 'closed-by': 'hammer (adversarial-pipe-mode)' },
          committer: 'the-hammer-lacey[bot]',
          changedFiles: [],
        };
      },
      maybeDispatchAmaCloserImpl: async ({ options }) => {
        seenOptions = options;
        return { dispatched: false, reason: 'not-eligible', reasons: [] };
      },
    });

    assert.equal(liveReads, 1);
    assert.equal(result.reason, 'handed-to-review');
    assert.equal(result.nextAction.action, 'review');
    assert.equal(result.nextAction.head, currentHead);
    assert.deepEqual(result.ownerProofFacts.checks, checks);
    assert.equal(seenOptions, null);
    assert.ok(!result.closerAuthoredStale.reasons.includes('ci-pending'));
    assert.equal(result.closerAuthoredStale.carryForward, false, 'ownership does not certify the stale verdict');
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('daemon loads merge-authority config with the adversarial config.yaml module (not shell-env-only)', async () => {
  // Regression for the 2026-07-16 outage: the shell agent_os_config_export
  // mis-resolves nested lha.consume_attestations (emits true even when
  // config.yaml sets false), so the daemon must read merge-authority config
  // from the reviewed config.yaml MODULE, not from the shell env alone.
  const rootDir = tempRoot();
  try {
    let receivedArgs;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      loadConfigImpl: (args) => { receivedArgs = args; return loadAmaEnabledConfig(); },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.MERGED,
        reason: 'merged',
        merged: true,
        attempts: 1,
      }),
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: true }),
    });

    assert.ok(receivedArgs?.modulePaths?.length, 'loadConfigImpl must be called with modulePaths');
    assert.ok(
      receivedArgs.modulePaths.some((p) => String(p).endsWith('/config.yaml')),
      'modulePaths must include the adversarial config.yaml module',
    );
    assert.equal(result.amaEnabled, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('AMA closure preserves local merge-authority overrides over domain defaults', async () => {
  const rootDir = tempRoot();
  try {
    mkdirSync(join(rootDir, 'domains'), { recursive: true });
    writeFileSync(
      join(rootDir, 'domains', 'code-pr.json'),
      JSON.stringify({
        id: 'code-pr',
        mergeAuthority: {
          autonomousMergeExecutionEnabled: true,
          strictMode: true,
          strictNonBlockingRemediation: true,
          workerClass: 'hammer',
          workerClassFallback: ['claude-code'],
          mergeMethod: 'squash',
          lha: { consumeAttestations: true },
          autoHammerOnEligibilityMiss: false,
          eligibility: {
            riskClasses: ['low'],
            fastMergeLabels: ['fast-merge:test-fixtures'],
            highRiskRequiresTwoKey: true,
          },
          branchProtection: { required: true },
        },
      }),
    );

    const localSource = 'local:/fixture/config.local.yaml';
    let daemonCfg = null;
    let closerCfg = null;
    const result = await maybeDispatchAmaClosureFor({
      ...findingsArgs(rootDir),
      candidate: {
        ...baseArgs(rootDir).candidate,
        riskClass: 'medium',
        branchProtection: { requiredContexts: [] },
      },
      loadConfigImpl: () => ({
        sources: {
          'roles.adversarial.merge_authority.lha.consume_attestations': localSource,
          'roles.adversarial.merge_authority.auto_hammer_on_eligibility_miss': localSource,
          'roles.adversarial.merge_authority.eligibility.risk_classes': localSource,
          'roles.adversarial.merge_authority.eligibility.high_risk_requires_two_key': localSource,
          'roles.adversarial.merge_authority.branch_protection.required': localSource,
        },
        getMergeAuthorityConfig() {
          return {
            enabled: true,
            mergeMethod: 'squash',
            autonomousMergeExecutionEnabled: true,
            strictMode: true,
            strictNonBlockingRemediation: true,
            workerClass: 'hammer',
            workerClassFallback: ['claude-code'],
            lha: { consumeAttestations: false },
            autoHammerOnEligibilityMiss: true,
            eligibility: {
              riskClasses: ['low', 'medium', 'high', 'critical'],
              fastMergeLabels: ['fast-merge:custom'],
              highRiskRequiresTwoKey: false,
            },
            branchProtection: { required: false },
          };
        },
        getOrchestrationMode() {
          return 'native';
        },
      }),
      runDaemonCleanMergeAttemptImpl: async ({ cfg }) => {
        daemonCfg = cfg;
        return {
          disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
          reason: 'non-blocking-findings-present',
        };
      },
      maybeDispatchAmaCloserImpl: async ({ cfg }) => {
        closerCfg = cfg;
        return { dispatched: false, reason: 'diagnostic' };
      },
    });

    assert.equal(result.amaEnabled, true);
    assert.equal(daemonCfg, null, 'the selected final hammer skips the daemon');
    for (const cfg of [closerCfg]) {
      assert.equal(cfg.lha.consumeAttestations, false);
      assert.equal(cfg.autoHammerOnEligibilityMiss, true);
      assert.deepEqual(cfg.eligibility.riskClasses, ['low', 'medium', 'high', 'critical']);
      assert.equal(cfg.eligibility.highRiskRequiresTwoKey, false);
      assert.equal(cfg.branchProtection.required, false);
      assert.deepEqual(
        cfg.eligibility.fastMergeLabels,
        ['fast-merge:test-fixtures'],
        'domain default still wins when no local source is present for this leaf',
      );
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon fail-closed → skips closer dispatch; no hammer from the retry path', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'permanent-merge-rejection',
        merged: false,
        attempts: 1,
      }),
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });

    assert.equal(closerCalls, 0, 'a daemon fail-closed must NOT spawn a hammer');
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, `daemon-${DAEMON_MERGE_DISPOSITION.FAILED_CLOSED}`);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon fail-closed retains its reasons for automated recovery', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    const warns = [];
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      logger: { log: (m) => logs.push(String(m)), warn: (m) => warns.push(String(m)) },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'merge-retry-budget-exhausted',
        merged: false,
        attempts: 4,
        // The daemon only takes clean reviews, so a fail-closed park is a
        // zero-finding clean PR that needs a manual close.
        manualCloseRequired: true,
      }),
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });

    // A retryable no-merge observation belongs to the common capped repair owner.
    assert.equal(closerCalls, 1);
    assert.equal(result.nextAction.reason, 'retry-no-merge');
    assert.equal(result.dispatched, true);

    // The park is now observable: a structured pageable event plus a human line.
    const parkEvent = logs
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .find((doc) => doc?.event === 'ama.daemon_clean_park.manual_close_required');
    assert.equal(parkEvent, undefined, 'the shared recovery router owns exhaustion paging');
    assert.ok(logs.some((line) => /hammer_fallback/.test(line)));

  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('transient daemon gate-read failure without manual-close requirement does not page', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      logger: { log: (m) => logs.push(String(m)), warn() {} },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-read-failed',
        merged: false,
        attempts: 1,
        // A later tick can retry this read.
        manualCloseRequired: false,
      }),
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: true }),
    });

    assert.equal(result.skipMergeAgent, true);
    const parkEvent = logs
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .find((doc) => doc?.event === 'ama.daemon_clean_park.manual_close_required');
    assert.equal(parkEvent, undefined, 'no clean-park signal when manualCloseRequired is false');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

for (const scenario of ['settled', 'failed', 'pending', 'moved', 'empty-proven', 'empty-unknown', 'disabled']) {
  test(`closure samples pending checks once before deferral (${scenario})`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = findingsArgs(rootDir);
    const pending = [{ name: 'unit', status: 'IN_PROGRESS', startedAt: '2026-12-24T22:15:00Z' }];
    const settled = [{ ...pending[0], status: 'COMPLETED', conclusion: scenario === 'failed' ? 'FAILURE' : 'SUCCESS', completedAt: '2026-12-24T22:21:56Z' }];
    args.candidate.statusCheckRollup = pending;
    const empty = scenario.startsWith('empty-');
    if (empty) args.candidate.branchProtection.requiredContexts = [];
    if (scenario === 'disabled') args.loadConfigImpl = loadAmaEnabledAutonomousDisabledConfig;
    let reads = 0, proofReads = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...args,
      now: () => Date.parse('2026-12-24T22:22:00Z'),
      fetchCurrentPrStateImpl: async () => {
        reads++;
        return { state: 'OPEN', headSha: scenario === 'moved' ? 'other-head' : args.currentRevisionRef,
          statusCheckRollup: empty ? [] : scenario === 'pending' ? pending : settled };
      },
      kbNoRequiredChecksImpl: async ({ head, base, fresh }) => {
        proofReads++;
        assert.deepEqual({ head, base, fresh }, { head: args.currentRevisionRef, base: 'main', fresh: true });
        return scenario === 'empty-proven';
      },
      observeClosureWaitImpl: async () => ({ exhausted: false }),
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: true }),
      runDaemonCleanMergeAttemptImpl: () => assert.fail('standing findings require the closer'),
    });
    assert.equal(reads, scenario === 'disabled' ? 0 : 1);
    assert.equal(proofReads, empty ? 1 : 0);
    assert.deepEqual(result.ownerProofFacts.checks, empty ? []
      : ['pending', 'moved', 'disabled'].includes(scenario) ? pending : settled);
    if (scenario === 'failed') assert.equal(result.ownerProofFacts.reviewCycleExhausted, true);
    if (['settled', 'failed', 'empty-proven'].includes(scenario)) {
      assert.equal(result.nextAction.action, 'hammer');
    } else if (scenario === 'disabled') {
      assert.equal(result.nextAction.reason, 'merge-execution-disabled');
    } else {
      assert.equal(result.reason, 'pending-required-checks');
      assert.equal(result.nextAction.reason, 'checks-pending');
    }
  });
}

for (const [detail, mergeable, expectedLeases] of [
  ['pr-mergeability-unknown', 'UNKNOWN', 3],
  ['ci-cost-unauthorized', 'MERGEABLE', 0],
]) test(`persistent ${detail} pages once after three refresh cycles`, async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = baseArgs(rootDir);
  args.candidate.mergeable = mergeable;
  args.fetchPullRequestMergeabilityImpl = async () => args.candidate;
  args.mergeabilitySampleDelayMs = 0;
  const head = args.currentRevisionRef;
  let queue = createAmaHammerBackgroundQueue();
  t.after(() => queue.shutdown());
  let acquisitions = 0;
  let attemptResult;
  const pages = [];
  let liveGate = {
    candidateHead: head, prState: 'OPEN', labels: [], mergeable, mergeStateStatus: 'CLEAN',
    requiredChecks: args.candidate.statusCheckRollup,
    branchProtectionRequiredContexts: args.candidate.branchProtection.requiredContexts,
    ...(mergeable === 'MERGEABLE' ? { ciCostMode: 'blocking', ciCost: { headSha: head, ok: false, flagged: true } } : {}),
  };
  const pass = () => maybeDispatchAmaClosureFor({ ...args,
    backgroundDaemonMerge: true, amaHammerBackgroundQueueImpl: () => queue,
    observeClosureWaitImpl: wait => wait.waitClass === 'snapshot-refresh'
      ? observeClosureWait({ ...wait, pageImpl: message => pages.push(message) })
      : { exhausted: false },
    runDaemonCleanMergeAttemptImpl: async options => {
      attemptResult = await attemptDaemonCleanMerge({
        repo: args.repoPath, prNumber: args.prNumber, base: args.candidate.baseBranch,
        validatedHead: head, verdict: 'settled-success', reviewState: options.reviewState,
        hqRoot: rootDir, prTitle: args.candidate.title, liveGate,
        requiredGateContext: args.candidate.branchProtection.requiredContexts[0],
        fetchLiveGateImpl: async () => liveGate, logger: args.logger, sleep: async () => {},
        acquireLeaseImpl: async () => ({ acquired: true, lease: { leaseId: `lease-${++acquisitions}` } }),
        releaseLeaseImpl: () => {}, runMergeImpl: async () => ({ exitCode: 0 }),
      });
      return attemptResult;
    },
    maybeDispatchAmaCloserImpl: () => assert.fail('a gate decline must not dispatch a closer'),
  });
  for (let cycle = 1; cycle <= 5; cycle++) {
    assert.equal((await pass()).backgroundMerge.state, 'started');
    await queue.drain();
    const result = await pass();
    assert.equal(result.nextAction.reason, 'snapshot-refresh');
    assert.notEqual(result.reason, 'pending-required-checks');
    assert.equal(result.nextAction.deadline.class, 'refresh');
    assert.deepEqual(attemptResult.reasons, [detail]);
    assert.equal(pages.length, cycle >= 3 ? 1 : 0);
    if (cycle === 3) {
      await queue.shutdown();
      queue = createAmaHammerBackgroundQueue();
    }
  }
  assert.equal(acquisitions, expectedLeases);
  if (mergeable === 'UNKNOWN') {
    args.candidate.mergeable = 'MERGEABLE';
    liveGate = { ...liveGate, mergeable: 'MERGEABLE' };
    assert.equal((await pass()).backgroundMerge.state, 'started');
    await queue.drain();
    assert.equal((await pass()).daemonCleanMerge?.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  }
});

test('background daemon merges a clean interactive PR with tenure enabled', async t => {
  const rootDir = tempRoot();
  const queue = createAmaHammerBackgroundQueue();
  t.after(async () => {
    await queue.shutdown();
    rmSync(rootDir, { recursive: true, force: true });
  });
  const args = { ...baseArgs(rootDir), repoPath: 'example/interactive', prNumber: 7 };
  const head = 'a'.repeat(40);
  args.currentRevisionRef = args.candidate.headSha = args.reviewStateRow.reviewer_head_sha = head;
  const opener = { launch_request_id: 'interactive.claude-code.7', worker_class: 'claude-code',
    repo: args.repoPath, pr_number: args.prNumber, head_sha: head, signal_kind: 'pr_opened' };
  const selectors = [];
  const mergeCommands = [];
  const pass = () => maybeDispatchAmaClosureFor({ ...args, env: { HQ_ROOT: rootDir },
    backgroundDaemonMerge: true, amaHammerBackgroundQueueImpl: () => queue,
    runDaemonCleanMergeAttemptImpl: options => runDaemonCleanMergeAttempt({
      ...options,
      env: { HQ_ROOT: rootDir, AGENT_OS_WORKER_POOL_TENURE_ENABLED: 'true',
        ADVERSARIAL_DISPATCH_READS_ENABLED: '1', ADVERSARIAL_WORKER_OBSERVATIONS_ENABLED: '1' },
      dispatchSession: { dispatchLookup: async selector => {
        selectors.push(selector);
        return selector.observation === 'provenance'
          ? { schema_version: 1, observation: 'provenance', status: 'found', complete: true,
            next_offset: null, scope_complete: false, mutation_authority: false, items: [opener] }
          : { schema_version: 1, status: 'not_found', complete: true, roots: [], items: [], retry_edges: [] };
      } },
      readBuildCompletionSignalForPrImpl: async () => ({ ok: true, row: opener }),
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: head, baseRefName: 'main', labels: [],
        checks: args.candidate.statusCheckRollup, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      readLivePullRequestIdentityImpl: async () => ({ baseBranch: 'main', headSha: head }),
      execFileImpl: async (_cmd, argv) => {
        if (argv[0] === 'pr' && argv[1] === 'merge') mergeCommands.push(argv);
        return { stdout: '[]', stderr: '' };
      },
    }),
    maybeDispatchAmaCloserImpl: () => assert.fail('clean interactive PR should settle through the daemon'),
  });
  assert.equal((await pass()).backgroundMerge.state, 'started');
  await queue.drain();
  const result = await pass();
  assert.equal(result.daemonCleanMerge?.disposition, DAEMON_MERGE_DISPOSITION.MERGED,
    JSON.stringify(result.daemonCleanMerge));
  assert.equal(mergeCommands.length, 1);
  assert.equal(mergeCommands[0][mergeCommands[0].indexOf('--match-head-commit') + 1], head);
  assert.deepEqual(selectors.map(selector => selector.observation), ['provenance']);
});

test('same-head tenure decline lets review and findings take precedence over daemon recovery', () => {
  const head = 'a'.repeat(40);
  const reason = 'tenure-evidence-unavailable:tenure-build-identity-scope-denied';
  const clean = { headSha: head, verdict: 'approved', blockingFindingState: 'known', blockingFindingCount: 0,
    nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 };
  const observedAt = '2026-12-01T00:00:00Z';
  const select = (reviews, { labels = [], progress = {} } = {}) => nextAction(deriveNextActionSnapshot({
    subjectKey: 'acme/tenure#300', head, observedAt, anchors: { firstActionableAt: observedAt },
    observations: {
      pr: { state: 'OPEN', headSha: head, mergeable: 'MERGEABLE', labels },
      checks: { rollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
      reviews, remediation: { roundsLeft: true },
      leases: { closer: null }, launches: { closer: null },
      progress: { daemonExecution: { headSha: head, reason }, ...progress },
      policy: { autonomousMergeExecutionEnabled: true, strictMode: true,
        operatorLogins: ['operator'], operatorLabelActorEnforcement: 'enforce' },
    },
  }));
  const approval = { operatorApprovedEvidence: { applied: true, actor: 'operator',
    observedRevisionRef: head, eventId: 'approval-1', observedAt } };
  const missingVerdict = { ...clean, ...approval, verdict: null };
  for (const [reviews, options, row, action] of [
    [missingVerdict, {}, 'R13-review', 'review'],
    [missingVerdict, { progress: { closerAuthoredStale: { currentHead: head, reviewedHead: head,
      decision: 'rereview-exact-head' } } }, 'R13-review', 'review'],
    [{ ...clean, attestation: 'invalid' }, {}, 'R13-review', 'review'],
    [{ ...clean, verdict: 'request-changes', blockingFindingCount: 1 }, {}, 'R14-findings', 'remediate'],
  ]) {
    const decision = select(reviews, options);
    assert.equal(decision.row, row);
    assert.equal(decision.action, action);
  }
  assert.equal(select(clean).reason, reason);
  assert.equal(select({ ...clean, ...approval }, { labels: ['operator-approved'] }).reason, reason);
});

test('tenure denial uses its own bounded wait and retries the daemon on a later pass', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const reason = 'tenure-evidence-unavailable:tenure-build-identity-scope-denied';
  const pages = [];
  const grantNotices = [];
  const repoPath = 'acme/tenure-denial';
  let available = false;
  const pass = () => maybeDispatchAmaClosureFor({
    ...baseArgs(rootDir),
    repoPath,
    logger: { log() {}, warn: message => {
      if (message.includes('operator-action:grant-provenance-dispatch-read')) grantNotices.push(message);
    } },
    env: { AMA_CLOSURE_WAIT_BOUND_MS: '1' },
    observeClosureWaitImpl: wait => {
      assert.equal(wait.waitClass, 'tenure-evidence-unavailable');
      return observeClosureWait({ ...wait, startedAt: wait.now - 60_000, pageImpl: message => pages.push(message) });
    },
    runDaemonCleanMergeAttemptImpl: async () => available
      ? { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, remoteMergedConfirmed: true }
      : { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason },
    maybeDispatchAmaCloserImpl: () => assert.fail('unreadable tenure cannot dispatch a closer'),
  });
  for (let passNumber = 0; passNumber < 4; passNumber++) {
    const result = await pass();
    assert.equal(result.nextAction.reason, reason);
    assert.equal(result.snapshotRefreshRearm, undefined);
  }
  assert.equal(pages.length, 1);
  assert.ok(pages[0].includes(reason));
  assert.equal(grantNotices.length, 1);
  assert.ok(grantNotices[0].includes(`add ${repoPath} to provenance_repositories`));
  available = true;
  assert.equal((await pass()).reason, 'daemon-merged');
});

test('permanent daemon failure reaches shared recovery without a manual-close page', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      logger: { log: (message) => logs.push(String(message)), warn() {} },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'permanent-merge-rejection', permanent: true,
        manualCloseRequired: false,
      }),
      maybeDispatchAmaCloserImpl: async () => {
        throw new Error('permanent daemon failure must not dispatch a hammer');
      },
    });
    const parkEvent = logs
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .find((doc) => doc?.event === 'ama.daemon_clean_park.manual_close_required');
    assert.equal(parkEvent, undefined);
    assert.ok(logs.some((line) => /shared recovery router/.test(line)));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon deferred (lease contention) → skips closer dispatch this tick', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
        reason: 'lease-contended',
        queuePosition: 1,
        waitMessage: 'waiting for the merge lease, position 1',
        merged: false,
      }),
      observeClosureWaitImpl: async ({ reason }) => {
        assert.equal(reason, 'waiting for the merge lease, position 1');
        return { reason, exhausted: true, retryAfterMs: 30_000 };
      },
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });

    assert.equal(closerCalls, 0);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, `daemon-${DAEMON_MERGE_DISPOSITION.DEFERRED}`);
    assert.equal(result.boundedWait.reason, 'waiting for the merge lease, position 1');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

for (const [exhausted, otherHold] of [[false, false], [true, false], [true, true]]) {
  test(`LEASEFAIR-01 ${otherHold ? "co-occurring safety hold:" : ""} ${exhausted ? 'overdue' : 'pending'} lease notice names queue position without a safety hold`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = baseArgs(rootDir);
    const logs = [];
    const result = await handlePostedReviewRow({
      ...args, existing: args.reviewStateRow,
      currentReviewRowReader: () => args.reviewStateRow,
      latestFollowUpJobFinder: () => null,
      latestPostedReviewBodyFinder: () => CLEAN_COMMENT_ONLY_REVIEW_BODY,
      projectGateStatusSafe: async () => ({ decision: { state: 'success', reason: 'review-settled' } }),
      fetchMergeAgentCandidateImpl: async () => args.candidate,
      buildMergeAgentDispatchJobImpl: () => args.dispatchJob,
      dispatchMergeAgentForPRImpl: () => assert.fail('no other merge path'),
      resolveMergeAgentCoexistenceForWatcherImpl: async () => ({
        outcome: exhausted ? 'await-operator' : 'ama-pending',
        amaClosureResult: { reason: otherHold ? 'label-no-merge-hold' : 'daemon-deferred', skipMergeAgent: true,
          daemonCleanMerge: { reason: 'lease-contended', queuePosition: 2,
            waitMessage: 'waiting for the merge lease, position 2' } },
      }),
      logger: { log: message => logs.push(message), warn() {}, error: message => assert.fail(message) },
    });
    assert.equal(result.handled, true);
    if (otherHold) {
      assert.match(logs.join('\n'), /safety hold requires operator action/);
    } else {
      assert.match(logs.join('\n'), /waiting for the merge lease, position 2/);
      assert.doesNotMatch(logs.join('\n'), /safety hold requires operator action/);
    }
  });
}

test('daemon not-taken (findings present) → falls through to the closer/hammer dispatch', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    let seenReviewState = null;
    const result = await maybeDispatchAmaClosureFor({
      ...findingsArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'blocking-findings-present',
      }),
      maybeDispatchAmaCloserImpl: async ({ reviewState }) => {
        closerCalls += 1;
        seenReviewState = reviewState;
        return { dispatched: true, reason: 'closer-took-over' };
      },
    });

    assert.equal(closerCalls, 1, 'not-taken must fall through to the existing closer/hammer path');
    assert.equal(result.dispatched, true);
    assert.equal(result.reason, 'closer-took-over');
    assert.ok(seenReviewState, 'closer received the reviewState');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('autonomous merge execution disabled → fail-closed audit; no daemon, closer, or old-path dispatch', async () => {
  const rootDir = tempRoot();
  try {
    let daemonCalls = 0;
    let closerCalls = 0;
    const audits = [];
    const identity = { repo: 'acme/repo', prNumber: 300, headSha: 'head-live' };
    const handler = { repoPath: identity.repo, ...identity };
    const gate = createNoProgressLaneGate({ rootDir, readReviewRow: () => null, logger: { warn() {}, log() {} } });
    for (let i = 0; i < 6; i++) await gate.record(handler);
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity, state: 'deferred-by-drain', updatedAt: new Date().toISOString() }));
    assert.equal(gate.evaluate(handler).reason, 'deferred-by-drain');
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      loadConfigImpl: loadAmaEnabledAutonomousDisabledConfig,
      runDaemonCleanMergeAttemptImpl: async () => {
        daemonCalls += 1;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, reason: 'should-not-run' };
      },
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
      writeAutonomousMergeDisabledAuditImpl: (entry) => {
        audits.push(entry);
        return { written: true };
      },
      env: { HQ_ROOT: rootDir },
    });

    assert.equal(daemonCalls, 0, 'flag OFF must not execute daemon merge');
    assert.equal(closerCalls, 0, 'flag OFF must not dispatch hammer/old closer path');
    assert.equal(result.dispatched, false);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, 'autonomous-merge-execution-disabled');
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity).state, 'no-dispatch');
    assert.equal(gate.evaluate(handler).run, false);
    assert.equal(result.autonomousMergeDisabled.path, 'daemon-merge');
    assert.deepEqual(result.autonomousMergeDisabled.flagState, {
      autonomousMergeExecutionEnabled: false,
      strictMode: true,
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0].path, 'daemon-merge');
    assert.equal(audits[0].flagState.autonomousMergeExecutionEnabled, false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('watcher passes strict_mode false into daemon merge attempt', async () => {
  const rootDir = tempRoot();
  try {
    let seenCfg = null;
    const cfgLoader = () => ({
      getMergeAuthorityConfig() {
        return {
          enabled: true,
          mergeMethod: 'squash',
          autonomousMergeExecutionEnabled: true,
          strictMode: false,
        };
      },
      getOrchestrationMode() {
        return 'native';
      },
    });
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      loadConfigImpl: cfgLoader,
      runDaemonCleanMergeAttemptImpl: async ({ cfg }) => {
        seenCfg = cfg;
        return {
          disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
          reason: 'not-eligible',
        };
      },
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, reason: 'not-eligible' }),
    });

    assert.equal(seenCfg.strictMode, false);
    assert.equal(result.amaEnabled, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('watcher routes an exhausted hammer publication to review at the live head', async () => {
  const rootDir = tempRoot();
  try {
    const reviewedHead = 'reviewed-head-before-ham';
    const liveHead = 'live-head-after-ham';
    const args = baseArgs(rootDir);
    let seenDispatchContext = null;
    let seenOptions = null;
    const result = await maybeDispatchAmaClosureFor({
      ...args,
      reviewStateRow: {
        ...args.reviewStateRow,
        review_body: [
          '## Blocking Issues',
          '',
          '- None.',
          '',
          '## Non-blocking Issues',
          '',
          '- None.',
          '',
          '## Verdict',
          '',
          'Comment only',
        ].join('\n'),
        reviewer_head_sha: reviewedHead,
        reviewer: 'codex',
      },
      dispatchJob: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      candidate: {
        ...args.candidate,
        headSha: liveHead,
      },
      currentRevisionRef: liveHead,
      resolveReviewCycleExhaustionImpl: () => ({
        reviewCycleExhausted: true,
        riskClass: 'low',
      }),
      proveCloserAuthoredStaleHeadImpl: args => proveCloserAuthoredStaleHead({ ...args, comments: [{
        author: 'the-hammer-lacey[bot]', body: `HAM-Base-Head: ${reviewedHead}\nHAM-Validated-Head: ${liveHead}`,
      }] }),
      fetchHeadCloserVerifiedCommitImpl: async () => ({ sha: liveHead, parentSha: reviewedHead, message: 'Closed-By: hammer' }),
      fetchLatestHeadReviewBodiesImpl: async (_repo, _pr, head) => head === reviewedHead
        ? [CLEAN_COMMENT_ONLY_REVIEW_BODY.replace('## Non-blocking Issues\n\n- None.',
          '## Non-blocking Issues\n\n- Synthetic finding.')] : [],
      resolveHeadCloserCommitSuppressionImpl: async () => ({
        suppressed: true,
        reason: 'closer-commit-trailer',
      }),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'not-eligible',
      }),
      maybeDispatchAmaCloserImpl: async ({ dispatchContext, options }) => {
        seenDispatchContext = dispatchContext;
        seenOptions = options;
        return { dispatched: true, reason: 'closer-took-over' };
      },
    });

    assert.equal(result.dispatched, false);
    assert.equal(result.nextAction.action, 'review');
    assert.equal(result.nextAction.head, liveHead);
    assert.equal(seenDispatchContext, null);
    assert.equal(seenOptions, null);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('watcher retries transient HAM stale-head resume proof errors by failing the tick', async () => {
  const rootDir = tempRoot();
  try {
    const reviewedHead = 'reviewed-head-before-ham';
    const liveHead = 'live-head-after-human-push';
    const args = baseArgs(rootDir);
    let closerCalls = 0;
    await assert.rejects(
      maybeDispatchAmaClosureFor({
        ...args,
        reviewStateRow: {
          ...args.reviewStateRow,
          reviewer_head_sha: reviewedHead,
        },
        candidate: {
          ...args.candidate,
          headSha: liveHead,
        },
        currentRevisionRef: liveHead,
        resolveReviewCycleExhaustionImpl: () => ({
          reviewCycleExhausted: true,
          riskClass: 'low',
        }),
        resolveHeadCloserCommitSuppressionImpl: async () => {
          const err = new Error('TLS handshake timeout');
          err.stderr = 'TLS handshake timeout';
          throw err;
        },
        runDaemonCleanMergeAttemptImpl: async () => ({
          disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
          reason: 'not-eligible',
        }),
        maybeDispatchAmaCloserImpl: async () => {
          closerCalls += 1;
          return { dispatched: true };
        },
      }),
      /TLS handshake timeout/,
    );
    assert.equal(closerCalls, 0);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('watcher fails closed on permanent HAM stale-head resume proof errors', async () => {
  const rootDir = tempRoot();
  try {
    const reviewedHead = 'reviewed-head-before-ham';
    const liveHead = 'live-head-after-human-push';
    const args = baseArgs(rootDir);
    let seenDispatchContext = null;
    const warnings = [];
    const result = await maybeDispatchAmaClosureFor({
      ...args,
      reviewStateRow: {
        ...args.reviewStateRow,
        reviewer_head_sha: reviewedHead,
      },
      candidate: {
        ...args.candidate,
        headSha: liveHead,
      },
      currentRevisionRef: liveHead,
      resolveReviewCycleExhaustionImpl: () => ({
        reviewCycleExhausted: true,
        riskClass: 'low',
      }),
      resolveHeadCloserCommitSuppressionImpl: async () => {
        const err = new Error('HTTP 404 Not Found');
        err.stderr = 'HTTP 404 Not Found';
        throw err;
      },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'not-eligible',
      }),
      fetchMergedProtectiveDependentsImpl: async () => [],
      maybeDispatchAmaCloserImpl: async ({ dispatchContext }) => {
        seenDispatchContext = dispatchContext;
        return { dispatched: false, reason: 'not-eligible' };
      },
      logger: { warn: (message) => warnings.push(message), log() {} },
    });

    assert.equal(result.dispatched, false);
    assert.equal(seenDispatchContext, null);
    assert.equal(result.nextAction.action, 'review');
    assert.ok(warnings.some(message => /not allowing hammer resume/.test(message)));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

for (const limitKind of [null, 'primary', 'secondary', 'deferred']) test(`daemon gh merge subprocess preserves timeout and ${limitKind || 'success'} evidence`, async () => {
  const rootDir = tempRoot();
  let capturedOptions = null;
  let capturedAttemptArgs = null;
  try {
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: false,
        strictNonBlockingRemediation: false,
        hammerLifetimeDispatchCeiling: 3,
      },
      repoPath: 'acme/repo',
      prNumber: 300,
      candidate: {
        baseBranch: 'main',
        headSha: 'head-live',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'head-live',
        settledReview: { verdict: 'settled-success' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      reviewStateRow: { reviewer: 'codex' },
      currentPrHeadSha: 'head-live',
      // Exercise the result-reduction seam without recording synthetic quota
      // failures into this file's shared transport state.
      ...(limitKind ? { execGhWithRetryImpl: ({ execFileImpl, args, timeoutMs }) =>
        execFileImpl('gh', args, { timeout: timeoutMs }) } : {}),
      execFileImpl: async (_command, _args, options) => {
        capturedOptions = options;
        assert.equal(_args[_args.indexOf('--body') + 1], 'Fix: PR #7732');
        assert.equal(_args[_args.indexOf('--subject') + 1], 'Fix PR #7732 regression (#300)');
        if (limitKind) throw Object.assign(new Error('HTTP 403 forbidden'), { code: 1 },
          limitKind === 'deferred' ? { budgetDeferred: true } : { githubRateLimitKind: limitKind });
        return { stdout: '', stderr: '' };
      },
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'head-live',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      acquireMergeLeaseImpl: () => ({
        acquired: true,
        lease: {
          repo: 'acme/repo',
          base: 'main',
          leaseId: 'lease-1',
          holderPr: 300,
          holderHead: 'head-live',
          acquiredAt: '2026-07-05T00:00:00.000Z',
        },
      }),
      releaseMergeLeaseImpl: () => {},
      readBuildCompletionSignalForPrImpl: () => ({
        ok: true,
        row: {
          launch_request_id: 'lrq_test_worker',
          worker_class: 'codex',
          head_sha: 'head-live',
        },
      }),
      attemptDaemonCleanMergeImpl: async (attemptArgs) => {
        capturedAttemptArgs = attemptArgs;
        assert.deepEqual(attemptArgs.liveGate.requiredChecks, []);
        assert.equal(attemptArgs.liveGate.strictNonBlockingRemediation, false);
        const refreshedGate = await attemptArgs.fetchLiveGateImpl();
        assert.deepEqual(refreshedGate.requiredChecks, []);
        assert.equal(refreshedGate.strictNonBlockingRemediation, false);
        return attemptArgs.runMergeImpl({
        repo: 'acme/repo',
        prNumber: 300,
        head: 'head-live',
        mergeMethod: 'squash',
        body: 'Fix: PR #7732',
        subject: 'Fix PR #7732 regression (#300)',
        });
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: '/tmp/hq' },
    });

    assert.equal(result.exitCode, limitKind ? 1 : 0);
    if (limitKind === 'deferred') assert.equal(result.budgetDeferred, true);
    else if (limitKind) assert.equal(result.githubRateLimitKind, limitKind);
    assert.equal(capturedOptions.timeout, DAEMON_MERGE_SUBPROCESS_TIMEOUT_MS);
    assert.deepEqual(capturedAttemptArgs.flags, {
      autonomousMergeExecutionEnabled: true,
      mergeCapabilityEnforcement: 'observe',
      strictMode: false,
    });
    assert.equal(capturedAttemptArgs.retryCap, undefined);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon clean merge resolves worker identity via head-independent pr_opened retry when the head moved', async () => {
  const rootDir = tempRoot();
  try {
    const readCalls = [];
    let mergeCalls = 0;
    let leaseReleased = false;
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
      },
      repoPath: 'acme/repo',
      prNumber: 561,
      candidate: {
        baseBranch: 'main',
        headSha: 'head-after-remediation',
        title: 'Preserve author title',
        statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
        labels: [],
        branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
      },
      gateSnapshot: {
        reviewedHeadSha: 'head-after-remediation',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      reviewStateRow: { reviewer: 'codex' },
      currentPrHeadSha: 'head-after-remediation',
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'head-after-remediation',
        statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        labels: [],
      }),
      acquireMergeLeaseImpl: () => ({
        acquired: true,
        lease: {
          repo: 'acme/repo',
          base: 'main',
          leaseId: 'lease-head-after-remediation',
          holderPr: 561,
          holderHead: 'head-after-remediation',
          acquiredAt: '2026-07-11T00:00:00.000Z',
        },
      }),
      releaseMergeLeaseImpl: () => {
        leaseReleased = true;
      },
      readBuildCompletionSignalForPrImpl: (args) => {
        readCalls.push(args);
        assert.equal(args.signalKind, 'pr_opened');
        // The single pr_opened row is pinned to the OPEN head, so the strict
        // current-head read misses after remediation; the head-independent
        // retry (headSha null) recovers the worker identity.
        if (args.headSha === 'head-after-remediation') {
          return { ok: false, reason: 'missing-build-completion-signal' };
        }
        return {
          ok: true,
          row: { launch_request_id: 'lrq-opener', worker_class: 'codex', head_sha: 'head-at-open' },
        };
      },
      execFileImpl: async () => {
        mergeCalls += 1;
        return { stdout: '', stderr: '' };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: rootDir },
    });

    assert.notEqual(
      result.reason,
      'worker-identity-unresolved',
      'a moved head must resolve identity from the head-independent pr_opened row, not fail closed',
    );
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(result.merged, true);
    assert.ok(mergeCalls >= 1, 'the merge proceeds once identity resolves');
    assert.equal(leaseReleased, true);
    assert.deepEqual(
      readCalls.map((call) => call.headSha ?? null),
      ['head-after-remediation', null],
      'strict current-head read first, then the head-independent retry',
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveDaemonWorkerIdentityForPr surfaces a failed head-independent retry', async () => {
  const readCalls = [];
  const identity = await resolveDaemonWorkerIdentityForPr({
    repo: 'acme/repo',
    prNumber: 561,
    currentHeadSha: 'head-after-remediation',
    currentBranch: 'feature',
    hqRoot: '/nonexistent-hq-root',
    rootDir: '/nonexistent-root',
    env: {},
    consumeHeadAttestations: false,
    readBuildCompletionSignalForPrImpl: (args) => {
      readCalls.push(args.headSha ?? null);
      if (args.headSha === 'head-after-remediation') {
        return { ok: false, reason: 'missing-build-completion-signal' };
      }
      throw new Error('database unavailable');
    },
  });
  assert.deepEqual(identity, {
    ok: false,
    reason: 'build-completion-read-failed',
    error: 'database unavailable',
  });
  assert.deepEqual(readCalls, ['head-after-remediation', null]);
});

test('resolveDaemonWorkerIdentityForPr resolves a moved head from the head-independent pr_opened row', async () => {
  const readCalls = [];
  const identity = await resolveDaemonWorkerIdentityForPr({
    repo: 'acme/repo',
    prNumber: 561,
    currentHeadSha: 'head-after-remediation',
    currentBranch: 'feature',
    hqRoot: '/nonexistent-hq-root',
    rootDir: '/nonexistent-root',
    env: {},
    consumeHeadAttestations: false,
    readBuildCompletionSignalForPrImpl: (args) => {
      readCalls.push(args.headSha ?? null);
      if (args.headSha === 'head-after-remediation') {
        return { ok: false, reason: 'missing-build-completion-signal' };
      }
      return {
        ok: true,
        row: { launch_request_id: 'lrq-opener', worker_class: 'codex', head_sha: 'head-at-open' },
      };
    },
  });
  assert.equal(identity.ok, true);
  assert.equal(identity.launchRequestId, 'lrq-opener');
  assert.equal(identity.workerClass, 'codex');
  assert.equal(identity.resolvedBy, 'pr-opened-head-moved');
  assert.equal(identity.headMovedAfterBuildCompletion, true);
  assert.deepEqual(readCalls, ['head-after-remediation', null]);
});

test('resolveDaemonWorkerIdentityForPr keeps the current-head fast path when the head has not moved', async () => {
  const readCalls = [];
  const identity = await resolveDaemonWorkerIdentityForPr({
    repo: 'acme/repo',
    prNumber: 562,
    currentHeadSha: 'head-at-open',
    currentBranch: 'feature',
    hqRoot: '/nonexistent-hq-root',
    rootDir: '/nonexistent-root',
    env: {},
    consumeHeadAttestations: false,
    readBuildCompletionSignalForPrImpl: (args) => {
      readCalls.push(args.headSha ?? null);
      return {
        ok: true,
        row: { launch_request_id: 'lrq-opener', worker_class: 'codex', head_sha: 'head-at-open' },
      };
    },
  });
  assert.equal(identity.ok, true);
  assert.equal(identity.resolvedBy, 'current-head');
  assert.equal(identity.headMovedAfterBuildCompletion, false);
  assert.deepEqual(readCalls, ['head-at-open'], 'no head-independent retry when the strict read resolves');
});

// Producer #665-remediation pairing: the producer now writes the owner-qualified
// `<owner>/<name>` identity (repoFullName/prRepoFullName) ALONGSIDE the short
// `repo`/`prRepo`. The resolver must match the full form exactly against the
// live GitHub rollup, keep legacy short-form records fail-closed, and never
// cross-match a same-name fork.
function provenanceSession(records) {
  return {dispatchLookup:async()=>({schema_version:1,observation:'provenance',status:'found',
    complete:true,next_offset:null,scope_complete:false,mutation_authority:false,
    // Negative policy fixtures may deliberately contain mismatched identities.
    items:records.map(record=>({launch_request_id:record.launchRequestId,worker_class:record.workerClass,
      repo:record.prRepoFullName || record.repoFullName || record.prRepo || record.repo,
      branch:record.branch,head_sha:record.prHeadSha,pr_number:record.prNumber}))})};
}
async function resolveIdentityFromProvenanceRecord({record,expectedRepo,prNumber,currentBranch}) {
  return resolveDaemonWorkerIdentityForPr({repo:expectedRepo,prNumber,currentBranch,
    currentHeadSha:'live-head-after-remediation',env:{},dispatchSession:provenanceSession([record]),
    consumeHeadAttestations:false,
    readBuildCompletionSignalForPrImpl:()=>({ok:false,reason:'missing-build-completion-signal'})});
}

test('AMA branch provenance matches the full rollup repo but cannot certify the opener', async () => {
  const identity = await resolveIdentityFromProvenanceRecord({
    expectedRepo: 'laceyenterprises/agent-os', // full form from the live GitHub rollup
    prNumber: 4018,
    currentBranch: 'claude-code/FIXTURE-4018',
    record: {
      repo: 'agent-os', // short form preserved for existing consumers
      prRepo: 'agent-os',
      repoFullName: 'laceyenterprises/agent-os',
      prRepoFullName: 'laceyenterprises/agent-os',
      prNumber: 4018,
      branch: 'claude-code/FIXTURE-4018',
      launchRequestId: 'lrq_full_identity',
      workerClass: 'claude-code',
      prHeadSha: 'head-at-open',
    },
  });
  assert.equal(identity.ok, false);
  assert.equal(identity.launchRequestId, undefined);
  assert.equal(identity.launchProvenanceReason, 'branch-provenance-does-not-prove-pr-opener');
});

test('AMA identity fallback keeps a legacy short-form-only provenance record fail-closed', async () => {
  const identity = await resolveIdentityFromProvenanceRecord({
    expectedRepo: 'laceyenterprises/agent-os',
    prNumber: 4018,
    currentBranch: 'claude-code/FIXTURE-4018',
    record: {
      repo: 'agent-os',
      prRepo: 'agent-os', // NO owner-qualified field (pre-fix record)
      prNumber: 4018,
      branch: 'claude-code/FIXTURE-4018',
      launchRequestId: 'lrq_legacy_short',
      workerClass: 'claude-code',
    },
  });
  assert.equal(identity.ok, false, 'short-form agent-os must not match laceyenterprises/agent-os');
});

test('AMA identity fallback never cross-matches a same-name different-owner fork', async () => {
  const identity = await resolveIdentityFromProvenanceRecord({
    expectedRepo: 'laceyenterprises/agent-os', // canonical repo PR
    prNumber: 4018,
    currentBranch: 'claude-code/FIXTURE-4018',
    record: {
      repo: 'agent-os',
      prRepo: 'agent-os',
      repoFullName: 'attacker/agent-os',
      prRepoFullName: 'attacker/agent-os', // fork: same name, different owner
      prNumber: 4018,
      branch: 'claude-code/FIXTURE-4018',
      launchRequestId: 'lrq_fork_spoof',
      workerClass: 'claude-code',
    },
  });
  assert.equal(identity.ok, false, 'a fork identity must never resolve the canonical repo PR');
});

test('daemon clean merge with LHA enforcement blocks missing produced attestation at live head', async () => {
  const rootDir = tempRoot();
  try {
    let buildCompletionReads = 0;
    let mergeCalls = 0;
    let leaseCalls = 0;
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
        lha: { consumeAttestations: true },
      },
      repoPath: 'acme/repo',
      prNumber: 563,
      candidate: {
        baseBranch: 'main',
        headSha: 'lha-live-head',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'lha-live-head',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: 'lha-live-head',
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'lha-live-head',
        headRefName: 'codex-lha-06/LHA-06',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      readHeadAttestationChainForPrImpl: async () => [],
      readBuildCompletionSignalForPrImpl: async () => {
        buildCompletionReads += 1;
        return {
          ok: true,
          row: {
            launch_request_id: 'lrq_branch_only_guess',
            worker_class: 'codex',
            head_sha: 'lha-live-head',
          },
        };
      },
      acquireMergeLeaseImpl: () => {
        leaseCalls += 1;
        return { acquired: true, lease: {} };
      },
      releaseMergeLeaseImpl: () => {},
      execFileImpl: async () => {
        mergeCalls += 1;
        return { stdout: '', stderr: '' };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: rootDir },
    });

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(result.reason, 'worker-identity-unresolved');
    assert.equal(result.workerIdentity.reason, 'missing-produced-head-attestation');
    assert.equal(buildCompletionReads, 0, 'LHA enforcement must not fall back to pr_opened reconstruction');
    assert.equal(leaseCalls, 0, 'missing attestation must block before acquiring a merge lease');
    assert.equal(mergeCalls, 0);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon clean merge awaits async worker identity reads and preserves zero launch IDs', async () => {
  const rootDir = tempRoot();
  try {
    let mergeAttempted = false;
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
      },
      repoPath: 'acme/repo',
      prNumber: 562,
      candidate: {
        baseBranch: 'main',
        headSha: 'async-head',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'async-head',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: 'async-head',
      readBuildCompletionSignalForPrImpl: async (args) => {
        assert.equal(args.headSha, 'async-head');
        return {
          ok: true,
          row: {
            launch_request_id: 0,
            worker_class: 'codex',
            head_sha: 'async-head',
          },
        };
      },
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'async-head',
        headRefName: 'worker/async-head',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      attemptDaemonCleanMergeImpl: async () => {
        mergeAttempted = true;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: rootDir },
    });

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(result.merged, true);
    assert.equal(mergeAttempted, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon clean merge fail-closes when worker LRQ identity cannot be resolved', async () => {
  const rootDir = tempRoot();
  try {
    let leaseCalls = 0;
    let mergeCalls = 0;
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
      },
      repoPath: 'acme/repo',
      prNumber: 562,
      candidate: {
        baseBranch: 'main',
        headSha: 'session-opened-head',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'session-opened-head',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: 'session-opened-head',
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'session-opened-head',
        headRefName: 'operator/session-opened',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      acquireMergeLeaseImpl: () => {
        leaseCalls += 1;
        return { acquired: true, lease: {} };
      },
      releaseMergeLeaseImpl: () => {},
      execFileImpl: async () => {
        mergeCalls += 1;
        return { stdout: '', stderr: '' };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: '/tmp/hq-root-for-test' },
    });

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(result.reason, 'worker-identity-unresolved');
    assert.equal(result.workerIdentity.reason, 'missing-build-completion-signal');
    assert.equal(leaseCalls, 0, 'unidentified PRs must fail before acquiring a merge lease');
    assert.equal(mergeCalls, 0);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon clean merge strict mode declines non-blocking findings before identity reads', async () => {
  const rootDir = tempRoot();
  const head = 'a'.repeat(40);
  try {
    let identityReads = 0;
    let liveFetches = 0;
    let leaseCalls = 0;
    let mergeCalls = 0;
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
        strictNonBlockingRemediation: true,
      },
      repoPath: 'acme/repo',
      prNumber: 563,
      candidate: {
        baseBranch: 'main',
        headSha: head,
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: head,
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        headSha: head.toUpperCase(),
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 1,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: head,
      resolveHeadCloserCommitSuppressionImpl: () => assert.fail('exact-head findings cannot use closer certification'),
      headHasValidatedHamTerminalRemediationImpl: () => assert.fail('exact-head findings cannot use the HAM audit'),
      readBuildCompletionSignalForPrImpl: () => {
        identityReads += 1;
        return {
          ok: true,
          row: {
            launch_request_id: 'lrq_with_finding',
            worker_class: 'codex',
            head_sha: head,
          },
        };
      },
      fetchRollupImpl: async () => {
        liveFetches += 1;
        return {
          state: 'OPEN',
          headSha: head,
          headRefName: 'worker/finding-head',
          statusCheckRollup: [],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
        };
      },
      acquireMergeLeaseImpl: () => {
        leaseCalls += 1;
        return { acquired: true, lease: {} };
      },
      releaseMergeLeaseImpl: () => {},
      execFileImpl: async () => {
        mergeCalls += 1;
        return { stdout: '', stderr: '' };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: '/tmp/hq-root-for-test' },
    });

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'non-blocking-findings-present');
    assert.equal(identityReads, 0, 'findings-present PRs must fall through to hammer without daemon identity reads');
    assert.equal(liveFetches, 0, 'findings-present PRs must not spend a daemon live-head refresh');
    assert.equal(leaseCalls, 0, 'strict-mode finding refusal must happen before the lease');
    assert.equal(mergeCalls, 0);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('#5053 strict exact-head closer findings route directly to the hammer', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = findingsArgs(rootDir);
  let hammers = 0;
  const routed = await maybeDispatchAmaClosureFor({ ...args,
    resolveHeadCloserCommitSuppressionImpl: () => assert.fail('strict final findings must skip daemon certification'),
    runDaemonCleanMergeAttemptImpl: () => assert.fail('shared decision must route directly to hammer'),
    maybeDispatchAmaCloserImpl: async input => {
      hammers++;
      assert.equal(input.reviewState.headSha, 'head-live');
      assert.equal(input.reviewState.nonBlockingFindingCount, 1);
      assert.equal(input.reviewState.nonBlockingFindingState, 'known');
      assert.match(input.settledReview.reviewBody, /Improve the error message/);
      return { dispatched: true };
    },
  });
  assert.equal(routed.nextAction.action, 'hammer');
  assert.equal(routed.nextAction.reason, 'review-findings-final');
  assert.equal(hammers, 1);
});

test('daemon clean merge defers when the live PR head moved after the tick snapshot', async () => {
  const rootDir = tempRoot();
  try {
    let identityReads = 0;
    let mergeAttempted = false;
    const result = await runDaemonCleanMergeAttempt({
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
      },
      repoPath: 'acme/repo',
      prNumber: 564,
      candidate: {
        baseBranch: 'main',
        headSha: 'stale-head',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'stale-head',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: 'stale-head',
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'live-head',
        headRefName: 'worker/live-head',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      readBuildCompletionSignalForPrImpl: () => {
        identityReads += 1;
        return { ok: false, reason: 'missing-build-completion-signal' };
      },
      attemptDaemonCleanMergeImpl: async () => {
        mergeAttempted = true;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: rootDir },
    });

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
    assert.equal(result.reason, 'pr-head-moved');
    assert.equal(result.snapshotHead, 'stale-head');
    assert.equal(result.liveHead, 'live-head');
    assert.equal(identityReads, 0, 'stale heads must not reach worker identity resolution');
    assert.equal(mergeAttempted, false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon clean merge refuses branch provenance when opener build completion is absent', async () => {
  const rootDir = tempRoot();
  try {
    const workerDir = join(rootDir, 'workers', 'claude-code-hcc-02-14a16b9d');
    mkdirSync(workerDir, { recursive: true });
    const publicRecord = {
        repo: 'acme/repo',
        prRepo: 'acme/repo',
        prNumber: 3464,
        branch: 'claude-code-hcc-02-14a16b9d/HCC-02',
        launchRequestId: 'lrq_8f7fc45e-3c3b-40f7-907d-9ab83635ed26',
        workerClass: 'claude-code',
        prHeadSha: 'superseded-worker-head',
      };
    const collisionDir = join(rootDir, 'workers', 'cross-org-collision');
    mkdirSync(collisionDir, { recursive: true });
    const collisionPath = join(collisionDir, 'launch-provenance.json');
    const collisionRecord = {
        prRepo: 'acme/repo',
        prNumber: 9999,
        branch: 'claude-code-hcc-02-14a16b9d/HCC-02',
        launchRequestId: 'lrq_wrong_cross_org_identity',
        workerClass: 'codex',
      };

    let mergeAttempted = false;
    let capturedIdentity = null;
    const result = await runDaemonCleanMergeAttempt({
      dispatchSession:provenanceSession([collisionRecord,publicRecord]),
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
      },
      repoPath: 'acme/repo',
      prNumber: 3464,
      candidate: {
        baseBranch: 'main',
        headSha: 'live-head-after-force-push',
        headRefName: 'claude-code-hcc-02-14a16b9d/HCC-02',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'live-head-after-force-push',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: 'live-head-after-force-push',
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'live-head-after-force-push',
        headRefName: 'claude-code-hcc-02-14a16b9d/HCC-02',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
      attemptDaemonCleanMergeImpl: async (attemptArgs) => {
        mergeAttempted = true;
        capturedIdentity = attemptArgs.workerIdentity;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: rootDir },
    });

    assert.equal(result.reason, 'worker-identity-unresolved');
    assert.equal(mergeAttempted, false);
    assert.equal(capturedIdentity, null);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon clean merge cannot use branch provenance or worker candidate files as opener proof', async () => {
  const rootDir = tempRoot();
  try {
    const staleWorkerDir = join(rootDir, 'workers', 'stale-cleanup-race');
    mkdirSync(staleWorkerDir, { recursive: true });
    const workerDir = join(rootDir, 'workers', 'codex-valid-provenance');
    mkdirSync(workerDir, { recursive: true });
    const publicRecord = {
        prRepo: 'acme/repo',
        prNumber: 1572,
        branch: 'codex-valid-provenance/FIXTURE-1572',
        launchRequestId: 'lrq_valid_after_missing_candidates',
        workerClass: 'codex',
        prHeadSha: 'live-head',
      };

    let capturedIdentity = null;
    const result = await runDaemonCleanMergeAttempt({
      dispatchSession:provenanceSession([publicRecord]),
      rootDir,
      cfg: {
        mergeMethod: 'squash',
        autonomousMergeExecutionEnabled: true,
        strictMode: true,
      },
      repoPath: 'acme/repo',
      prNumber: 1572,
      candidate: {
        baseBranch: 'main',
        headSha: 'live-head',
        headRefName: 'codex-valid-provenance/FIXTURE-1572',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        prState: 'open',
      },
      gateSnapshot: {
        reviewedHeadSha: 'live-head',
        settledReview: { verdict: 'comment-only' },
      },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      reviewState: {
        blockingFindingCount: 0,
        blockingFindingState: 'known',
        nonBlockingFindingCount: 0,
        nonBlockingFindingState: 'known',
      },
      currentPrHeadSha: 'live-head',
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headSha: 'live-head',
        headRefName: 'codex-valid-provenance/FIXTURE-1572',
        statusCheckRollup: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
      attemptDaemonCleanMergeImpl: async (attemptArgs) => {
        capturedIdentity = attemptArgs.workerIdentity;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
      logger: { warn() {}, log() {} },
      env: { HQ_ROOT: rootDir },
    });

    assert.equal(result.reason, 'worker-identity-unresolved');
    assert.equal(capturedIdentity, null);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveDaemonWorkerIdentityForPr rejects short-form launch provenance because repo owner is ambiguous across forks', async () => {
  // Merge-authority identity must not bridge short `<name>` provenance to a live
  // `<owner>/<name>` PR. A worker dispatched for attacker/agent-os and one
  // dispatched for laceyenterprises/agent-os would both write `agent-os` in this
  // legacy shape, so accepting it would allow cross-fork identity spoofing.
  const rootDir = tempRoot();
  try {
    const workerDir = join(rootDir, 'workers', 'codex-shw-05');
    mkdirSync(workerDir, { recursive: true });
    const publicRecord = {
        repo: 'agent-os',
        prRepo: 'agent-os',
        branch: 'codex-shw-05/SHW-05',
        launchRequestId: 'lrq_fdf9602a-60d2-4c5f-af77-bbb7bb6db2ab',
        workerClass: 'codex',
        prHeadSha: 'head-at-dispatch',
      };
    const identity = await resolveDaemonWorkerIdentityForPr({
      dispatchSession:provenanceSession([publicRecord]),
      repo: 'laceyenterprises/agent-os',
      prNumber: 4011,
      currentHeadSha: 'live-head-after-remediation',
      currentBranch: 'codex-shw-05/SHW-05',
      hqRoot: rootDir,
      rootDir: '/nonexistent-root',
      env: {},
      consumeHeadAttestations: false,
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    });
    assert.equal(identity.ok, false);
    assert.equal(identity.reason, 'missing-build-completion-signal');
    assert.equal(identity.launchProvenanceReason, 'missing-launch-provenance');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveDaemonWorkerIdentityForPr still fails closed for a PR whose live branch matches NO launch provenance (operator-opened PR — security preserved)', async () => {
  // A dispatched worker for a DIFFERENT branch exists on disk, but the PR under
  // evaluation was opened by hand on a branch no worker was dispatched to build.
  // Identity must NOT resolve: the gate exists so every autonomous merge is
  // attributable to a launching worker. The repo/prNumber relaxations must not
  // manufacture identity for an unattributable PR.
  const rootDir = tempRoot();
  try {
    const workerDir = join(rootDir, 'workers', 'codex-shw-05');
    mkdirSync(workerDir, { recursive: true });
    const publicRecord = {
        repo: 'agent-os',
        branch: 'codex-shw-05/SHW-05',
        launchRequestId: 'lrq_dispatched_worker',
        workerClass: 'codex',
      };
    const identity = await resolveDaemonWorkerIdentityForPr({
      dispatchSession:provenanceSession([publicRecord]),
      repo: 'laceyenterprises/agent-os',
      prNumber: 4012,
      currentHeadSha: 'live-head',
      currentBranch: 'claude-code/op-read-reject-empty-live',
      hqRoot: rootDir,
      rootDir: '/nonexistent-root',
      env: {},
      consumeHeadAttestations: false,
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    });
    assert.equal(identity.ok, false);
    assert.equal(identity.reason, 'missing-build-completion-signal');
    assert.equal(identity.launchProvenanceReason, 'missing-launch-provenance');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveDaemonWorkerIdentityForPr skips a launch-provenance record explicitly tagged to a DIFFERENT pr number even when repo+branch match (no cross-PR misattribution)', async () => {
  const rootDir = tempRoot();
  try {
    const workerDir = join(rootDir, 'workers', 'codex-shw-05');
    mkdirSync(workerDir, { recursive: true });
    const publicRecord = {
        repo: 'agent-os',
        branch: 'codex-shw-05/SHW-05',
        prNumber: 9999,
        launchRequestId: 'lrq_other_pr',
        workerClass: 'codex',
      };
    const identity = await resolveDaemonWorkerIdentityForPr({
      dispatchSession:provenanceSession([publicRecord]),
      repo: 'laceyenterprises/agent-os',
      prNumber: 4011,
      currentHeadSha: 'live-head',
      currentBranch: 'codex-shw-05/SHW-05',
      hqRoot: rootDir,
      rootDir: '/nonexistent-root',
      env: {},
      consumeHeadAttestations: false,
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    });
    assert.equal(identity.ok, false);
    assert.equal(identity.launchProvenanceReason, 'missing-launch-provenance');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveDaemonWorkerIdentityForPr launch provenance requires exact owner/name repo identity', async () => {
  // Provenance for a worker in a DIFFERENT owner namespace that happens to share
  // both repo name and branch must never be attributed to the upstream PR.
  const rootDir = tempRoot();
  try {
    const workerDir = join(rootDir, 'workers', 'codex-shared-branch');
    mkdirSync(workerDir, { recursive: true });
    const publicRecord = {
        repo: 'attacker/agent-os',
        branch: 'codex-shared/SHARED',
        launchRequestId: 'lrq_fork_spoof',
        workerClass: 'codex',
      };
    const identity = await resolveDaemonWorkerIdentityForPr({
      dispatchSession:provenanceSession([publicRecord]),
      repo: 'laceyenterprises/agent-os',
      prNumber: 4011,
      currentHeadSha: 'live-head',
      currentBranch: 'codex-shared/SHARED',
      hqRoot: rootDir,
      rootDir: '/nonexistent-root',
      env: {},
      consumeHeadAttestations: false,
      readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    });
    assert.equal(identity.ok, false);
    assert.equal(identity.launchProvenanceReason, 'missing-launch-provenance');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveDaemonWorkerIdentityForPr scopes the pr_opened signal to the current head', async () => {
  // 2026-07-11 root cause: the resolver queried signal_kind='merged' (the read
  // adapter default), but an OPEN worker PR only has a 'pr_opened' build-
  // completion row — the 'merged' row is written AFTER merge. So identity never
  // resolved pre-merge and every daemon-clean-merge fail-closed
  // worker-identity-unresolved (#3473/#3476/#3478 all had pr_opened, zero merged).
  const calls = [];
  const mockRead = async (args) => {
    calls.push(args);
    // Emulate the ledger: only the current head has worker provenance.
    if (args.signalKind === 'pr_opened' && args.headSha === 'abc123') {
      return { ok: true, row: { launch_request_id: 'lrq_test', worker_class: 'codex', head_sha: args.headSha } };
    }
    return { ok: false, reason: 'missing-build-completion-signal' };
  };
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'laceyenterprises/agent-os',
    prNumber: 3473,
    currentHeadSha: 'abc123',
    hqRoot: '/tmp/hq',
    rootDir: '/tmp/root',
    env: {},
    consumeHeadAttestations: false,
    readBuildCompletionSignalForPrImpl: mockRead,
  });
  assert.equal(result.ok, true, `identity must resolve from the pr_opened signal; got ${JSON.stringify(result)}`);
  assert.equal(result.launchRequestId, 'lrq_test');
  assert.equal(result.workerClass, 'codex');
  assert.equal(result.resolvedBy, 'current-head');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headSha, 'abc123');
  assert.ok(calls.length > 0 && calls.every((c) => c.signalKind === 'pr_opened'),
    `every build-completion read must use signalKind 'pr_opened'; got ${JSON.stringify(calls.map((c) => c.signalKind))}`);
});

test('resolveDaemonWorkerIdentityForPr fails closed when current head is missing', async () => {
  const calls = [];
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'laceyenterprises/agent-os',
    prNumber: 3473,
    currentHeadSha: '   ',
    hqRoot: '/tmp/hq',
    rootDir: '/tmp/root',
    env: {},
    readBuildCompletionSignalForPrImpl: async (args) => {
      calls.push(args);
      return {
        ok: true,
        row: { launch_request_id: 'lrq_stale', worker_class: 'codex', head_sha: 'oldhead' },
      };
    },
  });

  assert.deepEqual(result, { ok: false, reason: 'missing-current-head-sha' });
  assert.equal(calls.length, 0, 'missing current head must not degrade into a PR-level provenance query');
});

test('resolveDaemonWorkerIdentityForPr fails closed only when no pr_opened row exists at any head', async () => {
  const seenHeadShas = [];
  let chainReads = 0;
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: "agent-os",
    prNumber: 3491,
    currentHeadSha: "live-head-after-remediation",
    currentBranch: "codex-rrp-06/RRP-06",
    hqRoot: "/tmp/hq-root-nonexistent-daemon-headmove",
    env: {},
    consumeHeadAttestations: false,
    readBuildCompletionSignalForPrImpl: async (args) => {
      seenHeadShas.push(args.headSha ?? null);
      assert.equal(args.signalKind, "pr_opened");
      // Identity is a stable property of PR origin (WHICH worker opened it), so
      // the resolver first reads the current-head row, then retries head-independent
      // when the head moved. Authorization of the moved head is enforced downstream
      // (verdict pinned to commit_id===head, CI-green, LHA), NOT by refusing identity.
      // Here NO pr_opened row exists at any head → genuinely unresolved → fail closed.
      return { ok: false, reason: "missing-build-completion-signal" };
    },
    readHeadAttestationChainForPrImpl: async () => {
      chainReads += 1;
      return [];
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing-build-completion-signal');
  assert.deepEqual(seenHeadShas, ['live-head-after-remediation', null], 'strict current-head read, then the head-independent retry');
  assert.equal(chainReads, 0, 'flag-off path must not read the attestation chain');
});

test('resolveDaemonWorkerIdentityForPr resolves moved live head from produced attestation when LHA consumption is enabled', async () => {
  let buildCompletionReads = 0;
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: 'live-head-after-remediation',
    currentBranch: 'codex-lha-05/LHA-05',
    hqRoot: '/tmp/hq-root-unused',
    env: {},
    // LHA-06 remediation: consumption is enabled by the explicitly-resolved
    // config flag that callers pass from the canonical AgentOSConfig (which
    // honors YAML rollback), NOT a raw env var read inside the resolver.
    consumeHeadAttestations: true,
    readBuildCompletionSignalForPrImpl: async () => {
      buildCompletionReads += 1;
      return { ok: false, reason: 'should-not-read-build-completion-after-attestation-hit' };
    },
    readHeadAttestationChainForPrImpl: async () => [
      {
        valid: true,
        kind: 'produced',
        head_sha: 'open-head-before-remediation',
        parent_head_sha: null,
        producer_identity: 'codex:worker:lha-02',
        payload: { launch_request_id: 'lrq_old', worker_class: 'codex' },
        ts: '2026-07-12T01:00:00Z',
      },
      {
        valid: true,
        kind: 'produced',
        head_sha: 'live-head-after-remediation',
        parent_head_sha: 'open-head-before-remediation',
        producer_identity: 'codex:worker:lha-05',
        payload: { launch_request_id: 'lrq_lha_05', worker_class: 'codex' },
        attestation_id: 'lha_attest_live',
        ts: '2026-07-12T02:00:00Z',
      },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.resolvedBy, 'head-attestation');
  assert.equal(result.launchRequestId, 'lrq_lha_05');
  assert.equal(result.workerClass, 'codex');
  assert.equal(result.rowHeadSha, 'live-head-after-remediation');
  assert.equal(result.headMovedAfterBuildCompletion, true);
  assert.equal(result.attestationId, 'lha_attest_live');
  assert.equal(buildCompletionReads, 0, 'attested live head should replace reconstruction reads');
});

test('LHA enforcement blocks when the live head has no produced attestation', async () => {
  let buildCompletionReads = 0;
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: 'live-head',
    consumeHeadAttestations: true,
    readHeadAttestationChainForPrImpl: async () => [],
    readBuildCompletionSignalForPrImpl: async () => {
      buildCompletionReads += 1;
      return {
        ok: true,
        row: {
          launch_request_id: 'lrq_legacy_rollout',
          worker_class: 'codex',
          head_sha: 'live-head',
        },
      };
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing-produced-head-attestation');
  assert.equal(buildCompletionReads, 0, 'LHA enforcement must not reach legacy provenance');
});

test('rollback flag restores current-head build-completion fallback when produced attestation is absent', async () => {
  let buildCompletionReads = 0;
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: 'live-head',
    consumeHeadAttestations: false,
    readHeadAttestationChainForPrImpl: async () => {
      throw new Error('rollback must not read attestations');
    },
    readBuildCompletionSignalForPrImpl: async () => {
      buildCompletionReads += 1;
      return {
        ok: true,
        row: {
          launch_request_id: 'lrq_legacy_rollout',
          worker_class: 'codex',
          head_sha: 'live-head',
        },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.resolvedBy, 'current-head');
  assert.equal(buildCompletionReads, 1);
});

test('LHA consumption degrades to pr_opened on an attestation-INFRA (chain read) failure', async () => {
  // HAMMER-CLOSE-MODEL (2026-07-16): an unprovisioned/short LHA HMAC key makes
  // `hq attest chain` raise HCPHeadAttestationConfigurationError -> the chain
  // read fails. Previously that parked the PR worker-identity-unresolved and
  // zeroed autonomous merge fleet-wide (2026-07-15). It must now DEGRADE to the
  // pr_opened ledger identity so the PR still lands, stamped + logged.
  let buildCompletionReads = 0;
  const warnings = [];
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: 'live-head',
    consumeHeadAttestations: true,
    logger: { warn: (m) => warnings.push(String(m)), log() {} },
    readHeadAttestationChainForPrImpl: async () => {
      throw Object.assign(new Error('hq attest chain failed'), { code: 'ENOENT' });
    },
    readBuildCompletionSignalForPrImpl: async () => {
      buildCompletionReads += 1;
      return {
        ok: true,
        row: {
          launch_request_id: 'lrq_degrade_recover',
          worker_class: 'codex',
          head_sha: 'live-head',
        },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.launchRequestId, 'lrq_degrade_recover');
  assert.equal(result.workerClass, 'codex');
  assert.equal(result.attestationDegraded, true);
  assert.equal(result.attestationDegradeReason, 'head-attestation-chain-read-failed');
  assert.equal(buildCompletionReads, 1, 'an attestation-infra failure MUST reach the pr_opened path');
  assert.match(warnings.join('\n'), /attestation_degraded_to_pr_opened/);
});

test('LHA infra degrade cannot manufacture identity: fails closed (stamped) when no pr_opened row exists', async () => {
  // The degrade is not a bypass. With the attestation layer down AND no ledger
  // row, the resolver still fails closed — but records the degrade attempt so a
  // systemic version is observable (GPR-01 Sentinel aggregates the reason).
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: 'live-head',
    currentBranch: '', // launch-provenance short-circuits on empty branch (hermetic)
    consumeHeadAttestations: true,
    logger: { warn() {}, log() {} },
    readHeadAttestationChainForPrImpl: async () => {
      throw Object.assign(new Error('hq attest chain failed'), { code: 'ENOENT' });
    },
    readBuildCompletionSignalForPrImpl: async () => ({ ok: false, reason: 'missing-build-completion-signal' }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.attestationDegraded, true);
  assert.equal(result.attestationDegradeReason, 'head-attestation-chain-read-failed');
});

test('LHA consumption fails closed on malformed produced provenance', async () => {
  let buildCompletionReads = 0;
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: 'live-head',
    consumeHeadAttestations: true,
    readHeadAttestationChainForPrImpl: async () => [{
      valid: true,
      kind: 'produced',
      head_sha: 'live-head',
      payload: { worker_class: 'codex' },
      ts: '2026-07-12T02:00:00Z',
    }],
    readBuildCompletionSignalForPrImpl: async () => {
      buildCompletionReads += 1;
      return { ok: true, row: {} };
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing-launch-request-id');
  assert.equal(buildCompletionReads, 0, 'malformed attestations must not reach legacy provenance');
});

test('head attestation resolver rejects a missing current head before reading the chain', async () => {
  let chainReads = 0;
  const result = await resolveDaemonWorkerIdentityFromHeadAttestation({
    repo: 'agent-os',
    prNumber: 3491,
    currentHeadSha: '  ',
    readHeadAttestationChainForPrImpl: async () => {
      chainReads += 1;
      return [];
    },
  });

  assert.deepEqual(result, { ok: false, reason: 'missing-current-head-sha' });
  assert.equal(chainReads, 0);
});

test('head attestation chain read retries transient hq failures with bounded backoff', async () => {
  let attempts = 0;
  const delays = [];
  const rows = await readHeadAttestationChainForPr({
    repo: 'agent-os',
    prNumber: 3491,
    retryDelaysMs: [5, 10],
    sleepImpl: async (ms) => delays.push(ms),
    logger: { warn() {} },
    execFileImpl: async () => {
      attempts += 1;
      if (attempts < 3) {
        throw Object.assign(new Error('resource temporarily unavailable'), { code: 'EIO' });
      }
      return { stdout: '[{"kind":"produced"}]' };
    },
  });

  assert.equal(attempts, 3);
  assert.deepEqual(delays, [5, 10]);
  assert.deepEqual(rows, [{ kind: 'produced' }]);
});

test("resolveDaemonWorkerIdentityForPr still fails closed when no pr_opened row exists at any head", async () => {
  const result = await resolveDaemonWorkerIdentityForPr({
    repo: "agent-os",
    prNumber: 9999,
    currentHeadSha: "some-live-head",
    currentBranch: "codex-x/X-01",
    hqRoot: "/tmp/hq-root-nonexistent-daemon-headmove",
    consumeHeadAttestations: false,
    readBuildCompletionSignalForPrImpl: async () => ({ ok: false, reason: "missing-build-completion-signal" }),
  });
  assert.equal(result.ok, false);
});

// ── DCA-01: `fetchPullRequestRollup` field-contract regression ───────────────
// `fetchPullRequestRollup` (src/github-api.mjs) normalizes checks onto `checks`
// and the head onto `headRefOid` — NOT `statusCheckRollup`/`headSha`. The daemon
// clean-route used to read `rollup.statusCheckRollup`, which was always
// `undefined` → an empty required-checks array → a spurious `ci-not-green` that
// parked EVERY zero-finding clean PR on the in-loop re-fetch. These tests pin
// the real fetch contract so the field name cannot silently drift again.

function realRollupHelpers({ rootDir, prNumber = 700, head = 'clean-head' }) {
  return {
    fetchCiCostImpl: async ({ headSha }) => ({ headSha, ok: true }),
    rootDir,
    cfg: {
      mergeMethod: 'squash',
      autonomousMergeExecutionEnabled: true,
      strictMode: true,
    },
    repoPath: 'acme/repo',
    prNumber,
    // The watcher candidate snapshot uses the raw `gh pr view --json
    // statusCheckRollup` name and is deliberately EMPTY here, so the pre-lease
    // gate cannot pass by falling back to a candidate green rollup — the fix
    // must resolve greenness from the live `checks` field itself.
    candidate: {
      title: 'Preserve candidate title',
      baseBranch: 'main',
      headSha: head,
      statusCheckRollup: [],
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      prState: 'open',
      labels: [],
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
    },
    gateSnapshot: {
      reviewedHeadSha: head,
      settledReview: { verdict: 'comment-only' },
    },
    mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
    reviewState: {
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
    },
    reviewStateRow: { reviewer: 'codex' },
    currentPrHeadSha: head,
    acquireMergeLeaseImpl: () => ({
      acquired: true,
      lease: {
        repo: 'acme/repo',
        base: 'main',
        leaseId: `lease-${prNumber}`,
        holderPr: prNumber,
        holderHead: head,
        acquiredAt: '2026-07-19T00:00:00.000Z',
      },
    }),
    releaseMergeLeaseImpl: () => {},
    readBuildCompletionSignalForPrImpl: () => ({
      ok: true,
      row: { launch_request_id: 'lrq-clean', worker_class: 'codex', head_sha: head },
    }),
    logger: { warn() {}, log() {} },
    env: { HQ_ROOT: rootDir },
  };
}

test('DCA-01: clean PR with real-contract `checks` rollup now MERGES (was parked ci-not-green)', async () => {
  const rootDir = tempRoot();
  let mergeCalls = 0;
  try {
    const result = await runDaemonCleanMergeAttempt({
      ...realRollupHelpers({ rootDir, prNumber: 700, head: 'clean-head' }),
      // The authentic fetchPullRequestRollup contract: `checks` + `headRefOid`,
      // NO `statusCheckRollup`, NO `headSha`. Pre-fix this read as zero checks.
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        title: '', // normalizeRollup also uses an empty string for an absent title.
        headRefOid: 'clean-head',
        labels: [],
        checks: [
          { name: 'repo-guards', conclusion: 'SUCCESS' },
          { name: 'shellcheck', conclusion: 'SUCCESS' },
        ],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      execFileImpl: async (_cmd, args) => {
        mergeCalls += 1;
        assert.equal(args[args.indexOf('--subject') + 1], 'Preserve candidate title (#700)');
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(result.merged, true);
    assert.ok(mergeCalls >= 1, 'the merge button is actually clicked once eligible');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

async function withCiCostMode(mode, run) {
  const saved = process.env.AMA_CI_COST_MODE;
  if (mode === undefined) delete process.env.AMA_CI_COST_MODE;
  else process.env.AMA_CI_COST_MODE = mode;
  try {
    return await run();
  } finally {
    if (saved === undefined) delete process.env.AMA_CI_COST_MODE;
    else process.env.AMA_CI_COST_MODE = saved;
  }
}

async function costModeAttempt({ mode, envOverlay, evidence }) {
  const rootDir = tempRoot();
  const reads = [];
  let merges = 0;
  try {
    const helpers = realRollupHelpers({ rootDir, prNumber: 710, head: 'cost-head' });
    const result = await withCiCostMode(mode, () => runDaemonCleanMergeAttempt({
      ...helpers,
      env: { ...helpers.env, ...envOverlay },
      fetchCiCostImpl: async ({ headSha }) => {
        reads.push(headSha);
        return { headSha, ...(Array.isArray(evidence) ? evidence[reads.length - 1] : evidence) };
      },
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: 'cost-head', labels: [],
        checks: [{ name: 'tests', conclusion: 'SUCCESS' }], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      execFileImpl: async () => { merges += 1; return { stdout: '', stderr: '' }; },
    }));
    return { result, reads, merges };
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
}

test('DAEMONCICOST-01: advisory mode merges without reading CI cost', async () => {
  const { result, reads, merges } = await costModeAttempt({ mode: undefined,
    evidence: { ok: false, error: 'must not be read' } });
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.ok(merges >= 1);
  assert.deepEqual(reads, [], 'advisory evidence cannot change the decision, so it is not fetched');
});

test('DAEMONCICOST-01: any non-blocking mode value is advisory and skips the read', async () => {
  const { result, reads } = await costModeAttempt({ mode: 'advisory', evidence: { ok: true } });
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.deepEqual(reads, []);
});

test('supplied blocking CI-cost mode is enforced before and under the daemon lease', async () => {
  const authorized = { ok: true, flagged: true, authorized: true };
  const unauthorized = { ok: false, flagged: true };
  for (const evidence of [[unauthorized], [authorized, unauthorized]]) {
    const { result, reads, merges } = await costModeAttempt({ mode: 'advisory',
      envOverlay: { AMA_CI_COST_MODE: 'blocking' }, evidence });
    assert.match(JSON.stringify(result), /ci-cost-unauthorized/);
    assert.equal(merges, 0);
    assert.deepEqual(reads, evidence.map(() => 'cost-head'));
  }
});

for (const [name, evidence, reason] of [
  ['an unauthorized workflow change', { ok: false, flagged: true, failedCheck: false }, 'ci-cost-unauthorized'],
  ['a failed cost check run', { ok: true, failedCheck: true }, 'ci-cost-check-failed'],
  ['an unreadable cost read', { ok: false, error: 'fixture read error' }, 'ci-cost-read-failed'],
]) {
  test(`DAEMONCICOST-01: blocking mode still refuses ${name}`, async () => {
    const { result, reads, merges } = await costModeAttempt({ mode: 'blocking', evidence });
    assert.equal(merges, 0, 'no merge command runs');
    assert.notEqual(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.match(JSON.stringify(result), new RegExp(reason));
    assert.ok(reads.length >= 1);
  });
}

test('DAEMONCICOST-01: process blocking mode merges an authorized change and re-reads under the lease', async t => {
  for (const [name, envOverlay] of [
    ['mode omitted', {}],
    ['advisory mode', { AMA_CI_COST_MODE: 'advisory' }],
    ['empty mode', { AMA_CI_COST_MODE: '' }],
    ['explicitly undefined mode', { AMA_CI_COST_MODE: undefined }],
  ]) {
    await t.test(name, async () => {
      const { result, reads, merges } = await costModeAttempt({ mode: 'blocking', envOverlay,
        evidence: { ok: true, flagged: true, authorized: true, failedCheck: false } });
      assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED, JSON.stringify(result));
      assert.ok(merges >= 1);
      // Label provenance and check runs can change on a fixed head.
      assert.deepEqual(reads, ['cost-head', 'cost-head']);
    });
  }
});

test('LEASEFAIR-01 production daemon wiring registers a stable priority reservation', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const optionsSeen = [];
  const result = await runDaemonCleanMergeAttempt({
    ...realRollupHelpers({ rootDir, prNumber: 700, head: 'clean-head' }),
    pollIntervalMs: 900_000,
    fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: 'clean-head', labels: [],
      checks: [{ name: 'tests', conclusion: 'SUCCESS' }], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
    acquireMergeLeaseImpl: options => {
      optionsSeen.push(options);
      return { acquired: false, queuePosition: 2, existingLease: { holderPr: 99 } };
    },
    execFileImpl: () => assert.fail('no merge without the lease'),
  });
  assert.equal(result.reason, 'lease-contended');
  assert.equal(result.waitMessage, 'waiting for the merge lease, position 2');
  assert.equal(optionsSeen.length, 3);
  for (const options of optionsSeen) {
    assert.equal(options.registerWaiter, true);
    assert.equal(options.waiterPriority, 'daemon');
    assert.equal(options.waiterDeadlineSeconds, 1800);
    assert.equal(options.waiterId, 'daemon_700_clean-head');
  }
});

for (const scenario of ['timeout', 'refresh', 'acquire-error']) {
  test(`Daemon fences native daemon waiter cleanup after ${scenario}`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = realRollupHelpers({ rootDir });
    const lane = { rootDir, repo: args.repoPath, base: 'main', holderPid: process.pid };
    const target = { ...lane, holderPr: args.prNumber, holderHead: args.currentPrHeadSha };
    const now = new Date().toISOString();
    const closer = { ...lane, holderPr: 702, holderHead: 'ready', registerWaiter: true, waiterId: 'fixture-closer' };
    const controller = new AbortController();
    const held = scenario === 'acquire-error' ? null
      : acquireMergeLease({ ...lane, holderPr: 701, holderHead: 'held', now });
    let registered;
    let refresh;
    let laneAtAbort;
    let acquisitions = 0;
    let queuedCloser;
    const result = await withDaemonMergeReservation({ ...lane, pr: args.prNumber, head: args.currentPrHeadSha },
      () => runDaemonCleanMergeAttempt({
        ...args,
        signal: controller.signal,
        fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: args.currentPrHeadSha, labels: [],
          checks: [{ name: 'tests', conclusion: 'SUCCESS' }], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
        acquireMergeLeaseImpl: options => {
          acquisitions++;
          return acquireMergeLease({ ...options, now,
            ...(scenario === 'acquire-error' ? { captureProcessImpl: () => { throw new Error('capture failed'); } } : {}) });
        },
        attemptDaemonCleanMergeImpl: options => attemptDaemonCleanMerge({ ...options,
          sleep: async () => {
            if (acquisitions !== 1) return;
            [registered] = readMergeLeaseWaiters(rootDir, lane);
            assert.equal(registered.pr, args.prNumber);
            queuedCloser = acquireMergeLease(closer).waiter;
            if (scenario === 'refresh') refresh = acquireDaemonMergeLease({ ...target, now }).waiter;
            // Trigger the operation's deadline after registration while its
            // contention retry is suspended, then let the original work resume.
            await new Promise(resolve => setTimeout(() => {
              controller.abort(new Error('daemon-clean-merge-attempt timed out'));
              resolve();
            }, 0));
            laneAtAbort = inspectMergeLease(lane);
          },
        }),
        execFileImpl: () => assert.fail('canceled or failed acquire cannot click merge'),
      })).catch(error => {
      assert.equal(error, controller.signal.reason);
      return { reason: 'aborted' };
    });
    if (held) {
      assert.equal(laneAtAbort.holder.leaseId, held.lease.leaseId);
      assert.deepEqual(laneAtAbort.waiters, refresh ? [refresh, queuedCloser] : [queuedCloser]);
    }
    assert.equal(acquisitions, 1, 'an aborted retry never registers again');
    if (refresh) {
      assert.equal(refresh.updatedAt, registered.updatedAt);
      assert.equal(refresh.arrivedAt, registered.arrivedAt);
      assert.notEqual(refresh.registrationId, registered.registrationId);
    }
    if (held) assert.equal(releaseMergeLease({ ...lane, ...held.lease, merged: true }).released, true);
    assert.deepEqual(readMergeLeaseWaiters(rootDir, lane),
      scenario === 'refresh' ? [refresh, queuedCloser] : held ? [queuedCloser] : []);
    assert.equal(result.reason, held ? 'aborted' : 'lease-acquire-error');
    assert.equal(acquireMergeLease(closer).acquired, scenario !== 'refresh');
  });
}

for (const abortAt of ['during live gate reads', 'after release']) {
  test(`A daemon that times out ${abortAt} leaves no abandoned requeue`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = realRollupHelpers({ rootDir });
    const lane = { rootDir, repo: args.repoPath, base: 'main', holderPid: process.pid };
    const closer = { ...lane, holderPr: 702, holderHead: 'ready', registerWaiter: true, waiterId: 'fixture-closer' };
    const controller = new AbortController();
    const deadline = new Error('daemon-clean-merge-attempt timed out');
    let queuedCloser;
    const result = await runDaemonCleanMergeAttempt({
      ...args,
      signal: controller.signal,
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: args.currentPrHeadSha, labels: [],
        checks: [{ name: 'tests', conclusion: 'SUCCESS' }], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      acquireMergeLeaseImpl: acquireMergeLease,
      releaseMergeLeaseImpl: releaseMergeLease,
      attemptDaemonCleanMergeImpl: async options => {
        const settled = await attemptDaemonCleanMerge({ ...options,
          sleep: async () => {},
          fetchLiveGateImpl: async () => {
            if (!queuedCloser) {
              const { holder } = inspectMergeLease(lane);
              assert.equal(holder.holderPr, args.prNumber);
              queuedCloser = acquireMergeLease(closer).waiter;
              if (abortAt === 'during live gate reads') {
                controller.abort(deadline);
                assert.deepEqual(inspectMergeLease(lane).holder, holder, 'the abort callback never releases the holder');
              }
            }
            throw new Error('unavailable live gates');
          },
        });
        if (abortAt === 'after release') {
          assert.equal(inspectMergeLease(lane).holder, null);
          assert.equal(readMergeLeaseWaiters(rootDir, lane)[1].pr, args.prNumber, 'release requeued before cancellation');
          controller.abort(deadline);
        }
        return settled;
      },
      execFileImpl: () => assert.fail('unreadable live gates cannot click merge'),
    });
    assert.equal(result.reason, 'gate-read-failed');
    assert.equal(inspectMergeLease(lane).holder, null);
    assert.deepEqual(readMergeLeaseWaiters(rootDir, lane), [queuedCloser]);
    assert.equal(acquireMergeLease(closer).acquired, true);
  });
}

test('LVR-02 daemon lease receives incident markers from nested candidate subjects', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = realRollupHelpers({ rootDir, prNumber: 700, head: 'clean-head' });
  const body = '<!-- deploy-incident:v1 id=incident-nested -->';
  const optionsSeen = [];
  const result = await runDaemonCleanMergeAttempt({
    ...args,
    candidate: { ...args.candidate, subject: { body } },
    fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: 'clean-head', labels: [],
      checks: [{ name: 'tests', conclusion: 'SUCCESS' }], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
    acquireMergeLeaseImpl: options => {
      optionsSeen.push(options);
      return { acquired: false, queuePosition: 2, existingLease: { holderPr: 99 } };
    },
    execFileImpl: () => assert.fail('no merge without the lease'),
  });
  assert.equal(result.reason, 'lease-contended');
  assert.ok(optionsSeen.length > 0);
  assert.ok(optionsSeen.every(options => options.prBody === body));
});

test('DCA-01: a check that goes RED between pre-lease and the in-loop re-fetch parks (never merges) with ci-not-green + surfaced reasons', async () => {
  const rootDir = tempRoot();
  let mergeCalls = 0;
  let fetchCalls = 0;
  try {
    const result = await runDaemonCleanMergeAttempt({
      ...realRollupHelpers({ rootDir, prNumber: 701, head: 'flip-head' }),
      // Green on the first (pre-lease) fetch, red on the in-loop re-read — the
      // exact production park shape (in-loop `gate-not-eligible`).
      fetchRollupImpl: async () => {
        fetchCalls += 1;
        const conclusion = fetchCalls === 1 ? 'SUCCESS' : 'FAILURE';
        return {
          state: 'OPEN',
          headRefOid: 'flip-head',
          labels: [],
          checks: [{ name: 'repo-guards', conclusion }],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
        };
      },
      execFileImpl: async () => {
        mergeCalls += 1;
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(result.merged, false, 'a red gate must NEVER merge');
    assert.equal(mergeCalls, 0, 'the merge button is never clicked on a red gate');
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(result.reason, 'gate-not-eligible');
    assert.equal(result.manualCloseRequired, true, 'a zero-finding clean park needs a manual-close signal');
    assert.deepEqual(result.reasons, ['ci-not-green'], 'the exact tripping gate is surfaced on the result');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('DCA-01: an empty live rollup with configured workflows never merges', async () => {
  const rootDir = tempRoot();
  let mergeCalls = 0;
  let workflowReads = 0;
  try {
    const result = await runDaemonCleanMergeAttempt({
      ...realRollupHelpers({ rootDir, prNumber: 702, head: 'nocheck-head' }),
      cfg: { ...realRollupHelpers({ rootDir }).cfg, noCiRepositories: ['acme/repo'] },
      fetchRollupImpl: async () => ({
        state: 'OPEN',
        headRefOid: 'nocheck-head',
        labels: [],
        checks: [],
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
      }),
      execFileImpl: async (_file, args) => {
        if (args[0] === 'pr' && args[1] === 'merge') mergeCalls += 1;
        if (args[0] === 'api') {
          const payload = args[1].includes('/git/trees/')
            ? (workflowReads++, { truncated: false, tree: [{ path: '.github/workflows/ci.yml', type: 'blob' }] })
            : { protected: false, commit: { sha: 'base-head' } };
          return { stdout: JSON.stringify(payload) };
        }
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(result.merged, false, 'no checks reported is not green — must not merge');
    assert.equal(workflowReads, 2, 'base and head configuration reads run concurrently');
    assert.equal(mergeCalls, 0, 'the merge button is never clicked with zero checks');
    // Empty live checks are caught at the pre-lease gate (declines cleanly to the
    // hammer route) rather than reaching the in-loop park.
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'not-eligible');
    assert.deepEqual(result.reasons, ['ci-not-green']);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('resolveRollupRequiredChecks prefers `checks`, falls back to `statusCheckRollup`, and returns null when neither is present', () => {
  const { resolveRollupRequiredChecks } = daemonCleanMergeTestables;
  const checks = [{ name: 'ci', conclusion: 'SUCCESS' }];
  const legacy = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  // Authentic fetchPullRequestRollup contract wins.
  assert.strictEqual(resolveRollupRequiredChecks({ checks }), checks);
  // An empty live `checks` array is returned as-is (never masked) so an empty
  // live head reads NOT green.
  const empty = [];
  assert.strictEqual(resolveRollupRequiredChecks({ checks: empty }), empty);
  // `checks` wins even when a legacy field is also present.
  assert.strictEqual(resolveRollupRequiredChecks({ checks, statusCheckRollup: legacy }), checks);
  // Back-compat: snapshot/mocks that only carry the raw name still resolve.
  assert.strictEqual(resolveRollupRequiredChecks({ statusCheckRollup: legacy }), legacy);
  // Neither field present → null so the caller applies its own default.
  assert.strictEqual(resolveRollupRequiredChecks({}), null);
  assert.strictEqual(resolveRollupRequiredChecks(null), null);
});

test('Deliverable 2: daemon fail-closed on a REMEDIABLE gate (gate-not-eligible/ci-not-green) routes to the capped hammer, not a manual-close park', async () => {
  // A `ci-not-green` daemon park used to emit the manual-close-required signal and
  // stop. Deliverable 2 re-routes a hammer-remediable daemon fail-closed on an
  // attributed (identity-resolved) PR with findings to the SAME capped
  // `maybeDispatchAmaCloser` hammer the not-taken path uses. The daemon layer test
  // above still asserts the daemon itself fails closed with the surfaced reasons;
  // this asserts the ORCHESTRATION now hands it to the hammer instead of parking.
  const rootDir = tempRoot();
  try {
    const logs = [];
    const warns = [];
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      dispatchJob: { remediationStopCode: 'max-rounds-reached' },
      logger: { log: (m) => logs.push(String(m)), warn: (m) => warns.push(String(m)) },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-not-eligible',
        liveGate: { candidateHead: 'head-live', prState: 'OPEN', mergeable: 'MERGEABLE', requiredChecks: [{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }] },
        merged: false,
        attempts: 1,
        manualCloseRequired: true,
        reasons: ['ci-not-green'],
      }),
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });

    // The capped hammer took over — the PR did NOT park.
    assert.equal(closerCalls, 1, 'a remediable daemon fail-closed must fall through to the capped hammer');
    assert.equal(result.dispatched, true);

    const parsed = logs
      .map((line) => { try { return JSON.parse(line); } catch { return null; } });
    const parkEvent = parsed.find((doc) => doc?.event === 'ama.daemon_clean_park.manual_close_required');
    assert.equal(parkEvent, undefined, 'a remediable fail-closed must NOT emit the manual-close park signal');
    const fallbackEvent = parsed.find((doc) => doc?.event === 'ama.daemon_clean_fail_closed.hammer_fallback');
    assert.ok(fallbackEvent, 'a structured hammer-fallback event must be emitted');
    assert.deepEqual(fallbackEvent.reasons, ['ci-not-green'], 'the exact gate reasons[] are in the pageable event');
    assert.equal(fallbackEvent.reason, 'gate-not-eligible');
    assert.equal(fallbackEvent.hammerFallback, true);
    assert.match(logs.join('\n'), /gates=ci-not-green/, 'the human fallback line names the tripping gate');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Deliverable 1 — operator-approval auto-close lane.
//
// An un-attributed PR (no hq-dispatched worker launch-provenance: operator/agent
// infra-fix PRs on claude-code/* branches) fails the daemon worker-identity gate
// with `worker-identity-unresolved`. An explicit, head-scoped operator label IS
// the accountability that substitutes for worker identity so the CLEAN daemon
// merge proceeds under an operator-accountable lease — while every other daemon
// gate (settled-success verdict, strict zero-finding review, green required
// checks, mergeable, head-match) stays in force.
// ─────────────────────────────────────────────────────────────────────────────

function unattributedDaemonArgs({ rootDir, prNumber = 900, head = 'operator-pr-head', attestedFrom = null, checks = [{ name: 'ci', conclusion: 'SUCCESS' }] }) {
  return {
    fetchCiCostImpl: async ({ headSha }) => ({ headSha, ok: true }),
    rootDir,
    cfg: { mergeMethod: 'squash', autonomousMergeExecutionEnabled: true, strictMode: true },
    repoPath: 'acme/repo',
    prNumber,
    candidate: {
      baseBranch: 'main',
      headSha: head,
      statusCheckRollup: checks,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      prState: 'open',
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
      prAuthor: 'merge-operator',
      headRefName: 'claude-code/infra-fix',
      labels: [],
    },
    gateSnapshot: { reviewedHeadSha: head, settledReview: { verdict: 'comment-only' } },
    mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
    reviewState: {
      blockingFindingCount: 0, blockingFindingState: 'known',
      nonBlockingFindingCount: 0, nonBlockingFindingState: 'known',
      riskClass: 'low',
    },
    reviewStateRow: { reviewer: 'codex' },
    currentPrHeadSha: head,
    fetchRollupImpl: async () => ({
      state: 'OPEN', headRefOid: head,
      checks, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefName: 'claude-code/infra-fix',
      comments: attestedFrom ? [{ author: 'the-hammer-lacey[bot]',
        body: `HAM-Base-Head: ${attestedFrom}\nHAM-Validated-Head: ${head}` }] : [],
      labels: [],
    }),
    // Identity resolution fails on every path: no build-completion signal, no head
    // attestation, and an HQ_ROOT with no launch-provenance files.
    readBuildCompletionSignalForPrImpl: () => ({ ok: false, reason: 'missing-build-completion-signal' }),
    readHeadAttestationChainForPrImpl: async () => [],
    logger: { warn() {}, log() {} },
    env: { HQ_ROOT: '/tmp/hq-root-nonexistent-operator-lane' },
  };
}

function operatorApprovedEventAt(head, overrides = {}) {
  return {
    id: 'evt-op-approved-1',
    nodeId: 'evt-op-approved-1',
    label: 'operator-approved',
    actor: 'merge-operator',
    createdAt: '2026-07-20T00:00:00.000Z',
    headSha: head,
    ...overrides,
  };
}

for (const configMode of ['omitted', 'undefined', true, 'superseded']) {
  test(`strict domain policy refuses advisories despite current-head approval (${configMode})`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const head = 'a'.repeat(40), event = operatorApprovedEventAt(head);
    const args = unattributedDaemonArgs({ rootDir, head });
    const cfg = { operatorLogins: [event.actor], operatorLabelActorEnforcement: 'enforce', strictNonBlockingRemediation: true };
    if (configMode !== 'omitted') cfg.strictMode = configMode === 'undefined' ? undefined : true;
    const reviewedHead = configMode === 'superseded' ? 'b'.repeat(40) : head;
    const operatorApprovedEvidence = { applied: true, observedRevisionRef: head,
      actor: event.actor, eventId: event.id, observedAt: event.createdAt };
    assert.equal(hasOperatorApprovedOverride({ ...cfg, operatorApprovedEvidence },
      { headSha: head, labels: ['operator-approved'] }), true, 'fixture has a valid exact-head override');
    const result = await runDaemonCleanMergeAttempt({
      ...args, cfg,
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      gateSnapshot: { ...args.gateSnapshot, reviewedHeadSha: reviewedHead },
      reviewState: { ...args.reviewState, headSha: reviewedHead,
        nonBlockingFindingCount: 1, operatorApprovedEvidence },
      readBuildCompletionSignalForPrImpl: () => assert.fail('decline before identity reads'),
      resolveHeadCloserCommitSuppressionImpl: () => {
        assert.equal(configMode, 'superseded');
        return { suppressed: false };
      },
      headHasValidatedHamTerminalRemediationImpl: () => {
        assert.equal(configMode, 'superseded');
        return false;
      },
      fetchRollupImpl: () => assert.fail('decline before live reads'),
      attemptDaemonCleanMergeImpl: () => assert.fail('operator approval cannot bypass strict findings'),
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'non-blocking-findings-present');
  });
}

test('file stop refuses daemon closure before dependencies and recovers without reload', async () => {
  const rootDir = tempRoot();
  try {
    const directory = join(rootDir, 'control', 'halt');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'active.json'), '', { mode: 0o600 });
    const closure = await maybeDispatchAmaClosureFor({ ...baseArgs(rootDir), env: { HQ_ROOT: rootDir },
      observeClosureWaitImpl: async () => assert.fail('intentional stop must not age into a page'),
      runDaemonCleanMergeAttemptImpl: async () => assert.fail('stop before dependency reads'),
      maybeDispatchAmaCloserImpl: async () => assert.fail('no hammer while stopped') });
    assert.equal(closure.reason, 'fleet-stop-active');
    assert.equal(closure.skipMergeAgent, true);
    let attempts = 0;
    const args = { ...unattributedDaemonArgs({ rootDir }), env: { HQ_ROOT: rootDir },
      operatorApprovalEvent: operatorApprovedEventAt('operator-pr-head'),
      fetchRollupImpl: async () => { throw new Error('ledger/GitHub unavailable'); } };
    const stopped = await runDaemonCleanMergeAttempt(args);
    assert.equal(stopped.reason, 'fleet-stop-active');
    assert.equal(stopped.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
    assert.equal(stopped.skipMergeAgent, true);
    rmSync(join(directory, 'active.json'));
    const lateStop = await maybeDispatchAmaClosureFor({ ...baseArgs(rootDir), env: { HQ_ROOT: rootDir },
      observeClosureWaitImpl: async () => assert.fail('late stop must not enter wait paging'),
      runDaemonCleanMergeAttemptImpl: async () => ({ disposition: DAEMON_MERGE_DISPOSITION.DEFERRED,
        reason: 'fleet-stop-active', merged: false }),
      maybeDispatchAmaCloserImpl: async () => assert.fail('no late hammer') });
    assert.equal(lateStop.skipMergeAgent, true);
    const resumed = await runDaemonCleanMergeAttempt({ ...args,
      fetchRollupImpl: unattributedDaemonArgs({ rootDir }).fetchRollupImpl,
      attemptDaemonCleanMergeImpl: async () => { attempts++; return { reason: 'fixture-resumed' }; } });
    assert.equal(attempts, 1);
    assert.equal(resumed.reason, 'fixture-resumed');
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('stop appearing during merge checks or transport retry prevents every merge subprocess', async () => {
  for (const phase of ['checks', 'transport']) {
    const rootDir = tempRoot();
    try {
      const directory = join(rootDir, 'control', 'halt');
      mkdirSync(directory, { recursive: true });
      let subprocesses = 0;
      const arm = () => writeFileSync(join(directory, 'active.json'), '', { mode: 0o600 });
      const result = await runDaemonCleanMergeAttempt({
        ...unattributedDaemonArgs({ rootDir }), env: { HQ_ROOT: rootDir },
        operatorApprovalEvent: operatorApprovedEventAt('operator-pr-head'),
        execFileImpl: async () => { subprocesses++; return { stdout: '' }; },
        execGhWithRetryImpl: async ({ execFileImpl }) => {
          arm();
          return execFileImpl('gh', ['pr', 'merge']);
        },
        attemptDaemonCleanMergeImpl: async (options) => {
          if (phase === 'checks') arm();
          const response = await options.runMergeImpl({ repo: 'acme/repo', prNumber: 900,
            head: 'operator-pr-head', mergeMethod: 'squash', subject: 'Fixture', body: '' });
          assert.equal(response.exitCode, 1);
          assert.equal(response.closureHold.reason, 'fleet-stop-active');
          return response.closureHold;
        },
      });
      assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
      assert.equal(subprocesses, 0);
    } finally { rmSync(rootDir, { recursive: true, force: true }); }
  }
});

test('Deliverable 1: operator-approved at the current head substitutes for worker identity → clean daemon merge proceeds', async () => {
  const rootDir = tempRoot();
  try {
    let mergeAttempted = false;
    let seenAuditMetadata = null;
    const logs = [];
    const result = await runDaemonCleanMergeAttempt({
      ...unattributedDaemonArgs({ rootDir, prNumber: 900, head: 'op-head-900' }),
      logger: { warn() {}, log: (m) => logs.push(String(m)) },
      operatorApprovalEvent: operatorApprovedEventAt('op-head-900'),
      attemptDaemonCleanMergeImpl: async (args) => {
        mergeAttempted = true;
        seenAuditMetadata = args.auditMetadata;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
      },
    });

    assert.equal(mergeAttempted, true, 'operator approval must let the clean daemon merge proceed');
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.notEqual(result.reason, 'worker-identity-unresolved');
    // The audit records who the merge authority rested on.
    assert.equal(seenAuditMetadata.mergeAccountability, 'operator-approval');
    assert.equal(seenAuditMetadata.operatorApproval.label, 'operator-approved');
    assert.equal(seenAuditMetadata.operatorApproval.actor, 'merge-operator');
    assert.equal(seenAuditMetadata.operatorApproval.headSha, 'op-head-900');
    // A structured substitution event is emitted for observability.
    const evt = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .find((d) => d?.event === 'ama.daemon_clean_merge.operator_accountability_substituted');
    assert.ok(evt, 'a structured operator-accountability event is emitted');
    assert.equal(evt.label, 'operator-approved');
    assert.equal(evt.headSha, 'op-head-900');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('outside strict mode operator approval still needs a current-head review', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'remediated-head';
    const prior = 'reviewed-head';
    const args = unattributedDaemonArgs({ rootDir, prNumber: 901, head });
    const event = operatorApprovedEventAt(head);
    let mergeArgs = null;
    const result = await runDaemonCleanMergeAttempt({
      ...args,
      cfg: { ...args.cfg, strictMode: false, operatorLogins: ['merge-operator'], operatorLabelActorEnforcement: 'enforce' },
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      fetchRollupImpl: async () => ({
        state: 'OPEN', headRefOid: head, checks: args.candidate.statusCheckRollup,
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: ['operator-approved'],
      }),
      gateSnapshot: { reviewedHeadSha: prior, settledReview: { verdict: 'request-changes' } },
      reviewState: {
        ...args.reviewState, headSha: prior, blockingFindingCount: 1,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      operatorApprovalEvent: event,
      attemptDaemonCleanMergeImpl: async (input) => {
        mergeArgs = input;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'stale-review-head');
    assert.equal(result.exactHeadReview, true);
    assert.equal(mergeArgs, null);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('operator override on an attributed worker records approval instead of worker identity', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'attributed-override-head';
    const event = operatorApprovedEventAt(head);
    const args = unattributedDaemonArgs({ rootDir, prNumber: 915, head });
    const logs = [];
    let mergeArgs;
    const result = await runDaemonCleanMergeAttempt({
      ...args,
      cfg: { ...args.cfg, strictMode: false, operatorLogins: ['merge-operator'], operatorLabelActorEnforcement: 'enforce' },
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      fetchRollupImpl: async () => ({
        state: 'OPEN', headRefOid: head, checks: args.candidate.statusCheckRollup,
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: ['operator-approved'],
      }),
      gateSnapshot: { reviewedHeadSha: head, settledReview: { verdict: 'request-changes' } },
      reviewState: {
        ...args.reviewState, blockingFindingCount: 1,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      readBuildCompletionSignalForPrImpl: () => ({
        ok: true,
        row: { launch_request_id: 'worker-915', worker_class: 'codex', head_sha: head },
      }),
      logger: { warn() {}, log: (line) => logs.push(String(line)) },
      attemptDaemonCleanMergeImpl: async (input) => {
        mergeArgs = input;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(mergeArgs.workerIdentity.ok, true);
    assert.equal(mergeArgs.auditMetadata.closureAuthority, 'daemon-operator-approved-override');
    assert.equal(mergeArgs.auditMetadata.mergeAccountability, 'operator-approval');
    assert.deepEqual(mergeArgs.auditMetadata.operatorApproval, {
      label: 'operator-approved', actor: 'merge-operator', eventId: event.id,
      observedAt: event.createdAt, headSha: head,
    });
    const overrideEvent = logs.map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .find((doc) => doc?.event === 'ama.daemon_clean_merge.operator_override_merge');
    assert.equal(overrideEvent.actor, 'merge-operator');
    assert.equal(overrideEvent.eventId, event.id);
    assert.equal(overrideEvent.headSha, head);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('an operator-approved head with an older clean review still needs review', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'approved-new-head';
    const event = operatorApprovedEventAt(head);
    const args = realRollupHelpers({ rootDir, prNumber: 919, head });
    let mergeArgs = null;
    const result = await runDaemonCleanMergeAttempt({
      ...args,
      cfg: { ...args.cfg, operatorLogins: ['merge-operator'] },
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      gateSnapshot: { reviewedHeadSha: 'older-reviewed-head', settledReview: { verdict: 'comment-only' } },
      reviewState: {
        ...args.reviewState,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      operatorApprovalEvent: event,
      fetchRollupImpl: async () => ({
        state: 'OPEN', headRefOid: head, checks: [{ name: 'repo-guards', conclusion: 'SUCCESS' }],
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: ['operator-approved'],
      }),
      attemptDaemonCleanMergeImpl: async (input) => {
        mergeArgs = input;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'stale-review-head');
    assert.equal(result.exactHeadReview, true);
    assert.equal(mergeArgs, null);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('non-allowlisted actor cannot clear blocking findings in daemon observe mode', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'unlisted-actor-head';
    const event = operatorApprovedEventAt(head, { actor: 'BuilderBot' });
    const args = unattributedDaemonArgs({ rootDir, prNumber: 920, head });
    let mergeAttempted = false;
    const result = await runDaemonCleanMergeAttempt({
      ...args,
      cfg: { ...args.cfg, operatorLogins: ['merge-operator'], operatorLabelActorEnforcement: 'observe' },
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      gateSnapshot: { reviewedHeadSha: head, settledReview: { verdict: 'request-changes' } },
      reviewState: {
        ...args.reviewState,
        blockingFindingCount: 1,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      operatorApprovalEvent: event,
      attemptDaemonCleanMergeImpl: async () => { mergeAttempted = true; },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(mergeAttempted, false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('revoked operator approval holds the tick instead of dispatching a hammer from snapshot labels', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'approval-revoked-head';
    const event = operatorApprovedEventAt(head);
    const args = unattributedDaemonArgs({ rootDir, prNumber: 902, head });
    const daemonResult = await runDaemonCleanMergeAttempt({
      ...args,
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      reviewState: {
        ...args.reviewState,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      operatorApprovalEvent: event,
      // The head has not moved; only the live operator label was removed.
      fetchRollupImpl: async () => ({
        state: 'OPEN', headRefOid: head, checks: args.candidate.statusCheckRollup,
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: [],
      }),
    });
    assert.equal(daemonResult.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(daemonResult.reason, 'operator-approval-no-longer-current');

    let closerCalls = 0;
    const snapshot = baseArgs(rootDir);
    const result = await maybeDispatchAmaClosureFor({
      ...snapshot,
      candidate: { ...snapshot.candidate, labels: ['operator-approved'] },
      labelNames: ['operator-approved'],
      operatorApprovalEvent: operatorApprovedEventAt('head-live'),
      runDaemonCleanMergeAttemptImpl: async () => daemonResult,
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
    });
    assert.equal(closerCalls, 0);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.daemonCleanMerge.reason, 'operator-approval-no-longer-current');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('redundant approval removed before the live read leaves a worker-attributed clean merge eligible', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'clean-approval-removed-head';
    const event = operatorApprovedEventAt(head);
    const args = realRollupHelpers({ rootDir, prNumber: 917, head });
    let mergeArgs = null;
    const result = await runDaemonCleanMergeAttempt({
      ...args,
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      operatorApprovalEvent: event,
      reviewState: {
        ...args.reviewState,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      fetchRollupImpl: async () => ({
        state: 'OPEN', headRefOid: head, checks: [
          { name: 'repo-guards', conclusion: 'SUCCESS' },
        ],
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: [],
      }),
      attemptDaemonCleanMergeImpl: async (options) => {
        mergeArgs = options;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(mergeArgs.auditMetadata.mergeAccountability, 'worker-identity');
    assert.notEqual(mergeArgs.auditMetadata.closureAuthority, 'daemon-operator-approved-override');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('approval removed in the lease returns the same protective hold to orchestration', async () => {
  const rootDir = tempRoot();
  try {
    const head = 'in-lease-revoked-head';
    const event = operatorApprovedEventAt(head);
    const args = unattributedDaemonArgs({ rootDir, prNumber: 916, head });
    const daemonResult = await runDaemonCleanMergeAttempt({
      ...args,
      candidate: { ...args.candidate, labels: ['operator-approved'] },
      operatorApprovalEvent: event,
      reviewState: {
        ...args.reviewState,
        operatorApprovedEvidence: {
          applied: true, observedRevisionRef: head, actor: event.actor,
          eventId: event.id, observedAt: event.createdAt,
        },
      },
      fetchRollupImpl: async () => ({
        state: 'OPEN', headRefOid: head, checks: args.candidate.statusCheckRollup,
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: ['operator-approved'],
      }),
      attemptDaemonCleanMergeImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'operator-approval-no-longer-current',
      }),
    });
    assert.equal(daemonResult.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(daemonResult.reason, 'operator-approval-no-longer-current');

    let closerCalls = 0;
    const snapshot = baseArgs(rootDir);
    const result = await maybeDispatchAmaClosureFor({
      ...snapshot,
      candidate: { ...snapshot.candidate, labels: ['operator-approved'] },
      labelNames: ['operator-approved'],
      operatorApprovalEvent: operatorApprovedEventAt('head-live'),
      runDaemonCleanMergeAttemptImpl: async () => daemonResult,
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });
    assert.equal(closerCalls, 0);
    assert.equal(result.daemonCleanMerge.reason, 'operator-approval-no-longer-current');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a clean review at the previous head cannot authorize daemon merge of a hammer publication', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const reviewedHead = 'reviewed-clean-head-910';
  const head = 'closer-clean-head-910';
  const result = await runDaemonCleanMergeAttempt({
    ...unattributedDaemonArgs({ rootDir, prNumber: 910, head, attestedFrom: reviewedHead }),
    gateSnapshot: { reviewedHeadSha: reviewedHead, settledReview: { verdict: 'comment-only' } },
    reviewState: {
      headSha: reviewedHead,
      blockingFindingCount: 0, blockingFindingState: 'known',
      nonBlockingFindingCount: 0, nonBlockingFindingState: 'known',
      riskClass: 'low',
    },
    currentPrHeadSha: head,
    attemptDaemonCleanMergeImpl: async () => assert.fail('the stale verdict cannot authorize merge'),
  });
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.equal(result.reason, 'stale-review-head');
  assert.equal(result.exactHeadReview, true);
});

test('Deliverable 1: a STALE operator-approved (applied at an older head) does NOT substitute → still fails closed', async () => {
  const rootDir = tempRoot();
  try {
    let mergeAttempted = false;
    const result = await runDaemonCleanMergeAttempt({
      ...unattributedDaemonArgs({ rootDir, prNumber: 901, head: 'live-head-901' }),
      // Approval pinned to a prior head — no stale-approval carryover is allowed.
      operatorApprovalEvent: operatorApprovedEventAt('OLD-head-901'),
      attemptDaemonCleanMergeImpl: async () => {
        mergeAttempted = true;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });

    assert.equal(mergeAttempted, false, 'a stale-head approval must never authorize a merge');
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(result.reason, 'worker-identity-unresolved');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Deliverable 1: merge-agent-requested at the current head also substitutes for worker identity', async () => {
  const rootDir = tempRoot();
  try {
    let mergeAttempted = false;
    let seenAuditMetadata = null;
    const result = await runDaemonCleanMergeAttempt({
      ...unattributedDaemonArgs({ rootDir, prNumber: 902, head: 'mar-head-902' }),
      mergeAgentRequestEvent: {
        id: 'evt-mar-1', nodeId: 'evt-mar-1', label: 'merge-agent-requested',
        actor: 'merge-operator', createdAt: '2026-07-20T00:00:00.000Z', headSha: 'mar-head-902',
      },
      attemptDaemonCleanMergeImpl: async (args) => {
        mergeAttempted = true;
        seenAuditMetadata = args.auditMetadata;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
      },
    });

    assert.equal(mergeAttempted, true);
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(seenAuditMetadata.operatorApproval.label, 'merge-agent-requested');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Deliverable 1: operator-approved missing audit provenance (no event id) does NOT substitute', async () => {
  const rootDir = tempRoot();
  try {
    let mergeAttempted = false;
    const result = await runDaemonCleanMergeAttempt({
      ...unattributedDaemonArgs({ rootDir, prNumber: 903, head: 'prov-head-903' }),
      operatorApprovalEvent: operatorApprovedEventAt('prov-head-903', { id: null, nodeId: null }),
      attemptDaemonCleanMergeImpl: async () => {
        mergeAttempted = true;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });

    assert.equal(mergeAttempted, false, 'an unattributable approval cannot substitute for identity');
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(result.reason, 'worker-identity-unresolved');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Deliverable 1 SAFETY: operator approval substitutes for identity ONLY — a RED required gate still never merges', async () => {
  const rootDir = tempRoot();
  let mergeCalls = 0;
  try {
    // Identity fails, operator-approved is present at head — but CI is RED. The
    // real attemptDaemonCleanMerge (not injected) must decline; the merge button
    // is never clicked. Operator approval does not relax the CI gate.
    const result = await runDaemonCleanMergeAttempt({
      ...unattributedDaemonArgs({
        rootDir, prNumber: 904, head: 'red-head-904',
        checks: [{ name: 'ci', conclusion: 'FAILURE' }],
      }),
      operatorApprovalEvent: operatorApprovedEventAt('red-head-904'),
      acquireMergeLeaseImpl: () => ({ acquired: true, lease: { repo: 'acme/repo', base: 'main', leaseId: 'l904', holderPr: 904, holderHead: 'red-head-904', acquiredAt: '2026-07-20T00:00:00.000Z' } }),
      releaseMergeLeaseImpl: () => {},
      execFileImpl: async () => { mergeCalls += 1; return { stdout: '', stderr: '' }; },
    });

    assert.notEqual(result.merged, true, 'a red required gate must NEVER merge, even with operator approval');
    assert.equal(mergeCalls, 0, 'the merge button is never clicked on a red gate');
    assert.deepEqual(result.reasons, ['ci-not-green'], 'the tripping gate is surfaced');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Deliverable 2 — hammer/daemon fallback for daemon-fail-closed clean PRs.
//
// A REMEDIABLE gate (ci-not-green / pr-not-mergeable / stale-head) on an
// attributed (identity-resolved) clean PR routes to the SAME capped
// `maybeDispatchAmaCloser` hammer the not-taken path uses instead of parking.
// NON-remediable gates (verdict-not-eligible, lease-not-held) STILL park.
// FAILCLOSEDHAMMER-01: worker-identity-unresolved on a clean, green exact head
// hands the close to the hammer; on any other head it remains a refusal.
// ─────────────────────────────────────────────────────────────────────────────

test('Deliverable 2: daemon fail-closed stale-head routes to the capped hammer (fresh head gets its own hammer)', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...findingsArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'stale-head', merged: false, attempts: 1,
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });
    assert.equal(closerCalls, 1, 'a stale-head daemon fail-closed must fall through to the capped hammer');
    assert.equal(result.dispatched, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('MERGEORDER-01: candidate title and body are threaded into closer metadata', async () => {
  const rootDir = tempRoot();
  try {
    let capturedBody = null;
    let capturedTitle = null;
    const body = 'PR body fallback marker';
    const result = await maybeDispatchAmaClosureFor({
      ...findingsArgs(rootDir),
      candidate: {
        ...baseArgs(rootDir).candidate,
        prBody: body,
        title: 'Fix #7732 regression',
      },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
        reason: 'findings-unknown',
      }),
      fetchProtectivePredecessorStateImpl: async () => ({ state: 'MERGED' }),
      fetchMergedProtectiveDependentsImpl: async () => [],
      maybeDispatchAmaCloserImpl: async ({ prMetadata }) => {
        capturedBody = prMetadata.body;
        capturedTitle = prMetadata.title;
        return { dispatched: true };
      },
    });

    assert.equal(result.dispatched, true);
    assert.equal(capturedBody, body);
    assert.equal(capturedTitle, 'Fix #7732 regression');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('MERGEORDER-01: findings-present protective predecessor hold parks before daemon or hammer dispatch', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    let closerCalls = 0;
    let daemonCalls = 0;
    let emittedFinding = null;
    const requestChangesBody = [
      '## Blocking issues',
      '',
      '- Still broken.',
      '',
      '## Verdict',
      '',
      'Request changes',
    ].join('\n');
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      reviewStateRow: {
        ...baseArgs(rootDir).reviewStateRow,
        review_body: requestChangesBody,
      },
      dispatchJob: { blockingFindingCount: 1, blockingFindingState: 'known' },
      candidate: {
        ...baseArgs(rootDir).candidate,
        body: 'Protects-Against-Unsafe-Merge-Until-PR: #299',
      },
      logger: { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) },
      runDaemonCleanMergeAttemptImpl: async () => {
        daemonCalls += 1;
        throw new Error('protective hold must be evaluated before daemon route');
      },
      fetchProtectivePredecessorStateImpl: async ({ prNumber }) => {
        assert.equal(prNumber, 299);
        return { state: 'OPEN' };
      },
      fetchMergedProtectiveDependentsImpl: async () => [],
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
      emitProtectivePredecessorFindingImpl: async (finding) => {
        emittedFinding = finding;
      },
    });

    assert.equal(daemonCalls, 0, 'protective hold must be evaluated before daemon route');
    assert.equal(closerCalls, 0, 'an open protective predecessor must not fall through to HAM');
    assert.equal(result.dispatched, false);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, 'protective-predecessor-open');
    assert.equal(emittedFinding.protectorPrNumber, 299);
    assert.ok(logs.some((line) => line.includes('protective predecessor hold')));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('MERGEORDER-01: findings-present protective hold suppresses hammer before daemon fork', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    let daemonCalls = 0;
    let emittedFinding = null;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      dispatchJob: { blockingFindingCount: 1, blockingFindingState: 'known' },
      candidate: {
        ...baseArgs(rootDir).candidate,
        prBody: 'Protects-Against-Unsafe-Merge-Until-PR: #299',
      },
      env: { DISMISS_STALE_REQUEST_CHANGES_ON_RESOLVED: '0' },
      fetchProtectivePredecessorStateImpl: async ({ prNumber }) => {
        assert.equal(prNumber, 299);
        return { state: 'OPEN', prState: 'OPEN', isOpen: true };
      },
      runDaemonCleanMergeAttemptImpl: async () => {
        daemonCalls += 1;
        return {
          disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
          reason: 'blocking-findings-present',
        };
      },
      fetchMergedProtectiveDependentsImpl: async () => [],
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: true };
      },
      emitProtectivePredecessorFindingImpl: async (finding) => {
        emittedFinding = finding;
      },
    });

    assert.equal(daemonCalls, 0, 'protective gate must run before daemon clean-merge eligibility');
    assert.equal(closerCalls, 0, 'open protector must suppress HAM dispatch even with findings present');
    assert.equal(result.dispatched, false);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, 'protective-predecessor-open');
    assert.equal(emittedFinding.protectorPrNumber, 299);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('MERGEORDER-01: daemon protective hold reasons do not fall through to hammer', async () => {
  for (const reason of [
    'protective-predecessor-open',
    'protective-predecessor-state-unreadable',
    'protective-predecessor-not-found',
    'protective-predecessor-malformed-trailer',
  ]) {
    const rootDir = tempRoot();
    try {
      let closerCalls = 0;
      const result = await maybeDispatchAmaClosureFor({
        ...baseArgs(rootDir),
        runDaemonCleanMergeAttemptImpl: async () => ({
          disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
          reason,
        }),
        maybeDispatchAmaCloserImpl: async () => {
          closerCalls += 1;
          return { dispatched: true };
        },
      });

      assert.equal(closerCalls, 0, `${reason} must not dispatch HAM`);
      assert.equal(result.dispatched, false);
      assert.equal(result.skipMergeAgent, true);
      assert.equal(result.reason, reason);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }
});

test('Deliverable 2: daemon fail-closed pr-not-mergeable (conflict) routes to the capped hammer for rebase', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-not-eligible',
        liveGate: { candidateHead: 'head-live', prState: 'OPEN', mergeable: 'MERGEABLE', requiredChecks: [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }], mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, reasons: ['pr-not-mergeable'], merged: false, attempts: 1, manualCloseRequired: true,
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });
    assert.equal(closerCalls, 1);
    assert.equal(result.dispatched, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('selected final hammer skips speculative daemon merge and fallback logging', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...findingsArgs(rootDir),
      logger: { log: (m) => logs.push(String(m)), warn() {} },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-not-eligible', reasons: ['ci-not-green', 'verdict-not-eligible'],
        merged: false, attempts: 1, manualCloseRequired: true,
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });
    assert.equal(closerCalls, 1, 'a failed selected route must hand off');
    assert.equal(result.dispatched, true);
    const parsed = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } });
    assert.equal(result.nextAction.action, 'hammer');
    assert.equal(parsed.find(d => d?.event === 'ama.daemon_clean_fail_closed.hammer_fallback'), undefined,
      'a selected final hammer does not make a speculative daemon attempt');
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('daemon missing branch protection stays fail-closed for automated retry', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      candidate: {
        ...baseArgs(rootDir).candidate,
        branchProtection: { requiredContexts: [] },
      },
      logger: { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-not-eligible',
        reasons: ['branch-protection-missing-gate'],
        merged: false,
        attempts: 1,
        manualCloseRequired: false,
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });

    assert.equal(closerCalls, 0, 'missing branch protection must park, not hammer');
    assert.equal(result.skipMergeAgent, true);
    const parsed = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } });
    const parkEvent = parsed.find((d) => d?.event === 'ama.daemon_clean_park.manual_close_required');
    assert.equal(parkEvent, undefined);
    assert.deepEqual(result.daemonCleanMerge.reasons, ['branch-protection-missing-gate']);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('labels-only eligibility read failure holds without a manual-close page', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      logger: { log: (message) => logs.push(String(message)), warn() {} },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-not-eligible', reasons: ['labels-unavailable'],
        permanent: true, manualCloseRequired: true, merged: false, attempts: 1,
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });
    assert.equal(result.skipMergeAgent, true);
    assert.equal(closerCalls, 0);
    const events = logs.map((message) => { try { return JSON.parse(message); } catch { return null; } });
    assert.equal(events.some((event) => event?.event === 'ama.daemon_clean_park.manual_close_required'), false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('FAILCLOSEDHAMMER-01: worker-identity-unresolved fail-closed on a clean green exact head hands the close to the capped hammer', async () => {
  const rootDir = tempRoot();
  try {
    const logs = [];
    const decisions = [];
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      logger: { log: (m) => logs.push(String(m)), warn() {} },
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'worker-identity-unresolved', reasons: ['missing-build-completion-signal'],
        merged: false, attempts: 0,
      }),
      maybeDispatchAmaCloserImpl: async ({ sharedNextAction }) => {
        decisions.push(sharedNextAction.decision);
        return { dispatched: true };
      },
    });
    // The hammer merges under its own lease and head attestation; it does not
    // need the daemon's build identity. Every other merge predicate still holds.
    assert.equal(decisions.length, 1, 'the identity refusal reaches exactly one capped hammer admission');
    assert.deepEqual([decisions[0].action, decisions[0].actor, decisions[0].reason], ['hammer', 'hammer', 'daemon-failed-closed']);
    assert.equal(result.dispatched, true);
    const parsed = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } });
    assert.equal(parsed.find((d) => d?.event === 'ama.daemon_clean_fail_closed.hammer_fallback')?.hammerFallback, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('FAILCLOSEDHAMMER-01: worker-identity-unresolved with red CI stays a refusal (no repair around identity)', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'worker-identity-unresolved', reasons: ['missing-build-completion-signal'],
        merged: false, attempts: 0,
        liveGate: { candidateHead: 'head-live', prState: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
          requiredChecks: [{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }] },
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls += 1; return { dispatched: true }; },
    });
    assert.equal(closerCalls, 0, 'an un-attributed red head never gets a hammer through the identity hand-off');
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, `daemon-${DAEMON_MERGE_DISPOSITION.FAILED_CLOSED}`);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Deliverable 2: the hammer fallback is bounded by the SAME per-PR cap — a cap-exhausted closer parks without re-dispatch', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const result = await maybeDispatchAmaClosureFor({
      ...findingsArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => ({
        disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
        reason: 'gate-not-eligible', reasons: ['ci-not-green'], merged: false, attempts: 1,
      }),
      // The real maybeDispatchAmaCloser routes every hammer dispatch through the
      // per-PR hammer-retry-cap; at the ceiling it fails loud (GBI alert) and
      // suppresses with skipMergeAgent. The fallback calls it exactly once/tick.
      maybeDispatchAmaCloserImpl: async () => {
        closerCalls += 1;
        return { dispatched: false, skipMergeAgent: true, reason: 'hammer-lifetime-ceiling-reached', needsOperator: true };
      },
    });
    assert.equal(closerCalls, 1, 'the fallback calls the capped closer exactly once per tick — never an uncapped loop');
    assert.equal(result.dispatched, false);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.reason, 'hammer-lifetime-ceiling-reached');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

// ── Unit tests for the two pure classifiers ──────────────────────────────────


test('resolveOperatorMergeAccountability requires a head-scoped, attributable, provenanced operator label', () => {
  const head = 'live-head-xyz';
  const approved = { id: 'e1', label: 'operator-approved', actor: 'merge-operator', createdAt: 't', headSha: head };
  // Happy path
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: approved, mergeHeadSha: head }).label, 'operator-approved');
  assert.equal(resolveOperatorMergeAccountability({
    operatorApprovalEvent: { ...approved, id: null, nodeId: null, labelEventNodeId: 'legacy-e1' },
    mergeHeadSha: head, operatorLogins: ['merge-operator'], operatorLabelActorEnforcement: 'enforce',
  })?.label, 'operator-approved');
  assert.equal(resolveOperatorMergeAccountability({
    operatorApprovalEvent: { ...approved, actor: 'bot' }, mergeHeadSha: head,
    operatorLogins: ['merge-operator'], operatorLabelActorEnforcement: 'enforce',
  }), null);
  // Stale head → null (no carryover)
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: { ...approved, headSha: 'other' }, mergeHeadSha: head }), null);
  // Non-attributable → null
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: { ...approved, actor: '' }, mergeHeadSha: head }), null);
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: { ...approved, actor: 'unknown' }, mergeHeadSha: head }), null);
  // Missing provenance → null
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: { ...approved, id: null, nodeId: null }, mergeHeadSha: head }), null);
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: { ...approved, createdAt: null }, mergeHeadSha: head }), null);
  // merge-agent-requested accepted
  const mar = { id: 'e2', label: 'merge-agent-requested', actor: 'merge-operator', createdAt: 't', headSha: head };
  assert.equal(resolveOperatorMergeAccountability({ mergeAgentRequestEvent: mar, mergeHeadSha: head }).label, 'merge-agent-requested');
  // operator-approved preferred over merge-agent-requested when both present
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: approved, mergeAgentRequestEvent: mar, mergeHeadSha: head }).label, 'operator-approved');
  // No events / empty head → null
  assert.equal(resolveOperatorMergeAccountability({ mergeHeadSha: head }), null);
  assert.equal(resolveOperatorMergeAccountability({ operatorApprovalEvent: approved, mergeHeadSha: '' }), null);
});

// Inject history evidence so these wiring fixtures remain offline.
function runDaemonCleanMergeAttempt(args) {
  return runDaemonCleanMergeAttemptReal({
    guardStackedBaseImpl: async () => null,
    inspectCiBootstrapImpl: async () => ({ mode: null }),

    ...args,
  });
}

for (const disposition of [DAEMON_MERGE_DISPOSITION.NOT_TAKEN, DAEMON_MERGE_DISPOSITION.DEFERRED]) {
  test(`recovery reuses daemon result except when deferred: ${disposition}`, async () => {
    const rootDir = tempRoot();
    try {
      let calls = 0;
      await maybeDispatchAmaClosureFor({ ...baseArgs(rootDir), automatedRecovery: true,
        priorDaemonCleanMerge: { disposition, reason: 'not-eligible' },
        runDaemonCleanMergeAttemptImpl: async () => { calls++; return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason: 'not-eligible' }; },
        maybeDispatchAmaCloserImpl: async () => ({ dispatched: false, reason: 'not-eligible' }),
      });
      assert.equal(calls, disposition === DAEMON_MERGE_DISPOSITION.DEFERRED ? 1 : 0);
    } finally { rmSync(rootDir, { recursive: true, force: true }); }
  });
}


test('clean final reviews retain capped repair while a freshly moved head requires review', async () => {
  const rootDir = tempRoot();
  try {
    for (const disposition of [DAEMON_MERGE_DISPOSITION.NOT_TAKEN, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED]) {
      for (const gate of ['ci-not-green', 'pr-not-mergeable', 'stale-head']) {
        let hammers = 0;
        const args = baseArgs(rootDir);
        const result = await maybeDispatchAmaClosureFor({ ...args,
          dispatchJob: { ...args.dispatchJob, remediationStopCode: 'max-rounds-reached' },
          candidate: { ...args.candidate, mergeable: gate === 'pr-not-mergeable' ? 'CONFLICTING' : 'MERGEABLE',
            statusCheckRollup: [{ name: 'ci', conclusion: gate === 'ci-not-green' ? 'FAILURE' : 'SUCCESS' }] },
          runDaemonCleanMergeAttemptImpl: async () => ({ disposition,
            reason: gate === 'stale-head' ? gate : 'gate-not-eligible', reasons: [gate],
            ...(gate === 'stale-head' ? { liveGate: { candidateHead: 'c'.repeat(40), prState: 'OPEN',
              mergeable: 'MERGEABLE', requiredChecks: [{ name: 'ci', conclusion: 'SUCCESS' }] } } : {}) }),
          maybeDispatchAmaCloserImpl: async () => { hammers++; return { dispatched: true }; },
        });
        assert.equal(result.dispatched, gate !== 'stale-head', `${disposition}/${gate}`);
        assert.equal(hammers, gate === 'stale-head' ? 0 : 1, `${disposition}/${gate}`);
        if (gate === 'stale-head') assert.equal(result.nextAction.action, 'review');
      }
    }
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('fresh daemon failure overrides an empty candidate snapshot while cancelled recovery stays on merge path', async () => {
  const rootDir = tempRoot();
  try {
    for (const ciMergePathPending of [undefined, false, true]) {
      let hammers = 0;
      const result = await maybeDispatchAmaClosureFor({ ...baseArgs(rootDir),
        dispatchJob: { remediationStopCode: 'max-rounds-reached' },
        runDaemonCleanMergeAttemptImpl: async () => ({ disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
          reason: 'gate-not-eligible', reasons: ['ci-not-green'], ciMergePathPending,
          liveGate: { candidateHead: 'head-live', prState: 'OPEN', mergeable: 'MERGEABLE',
            requiredChecks: [{ name: 'unit', status: 'COMPLETED', conclusion: ciMergePathPending ? 'CANCELLED' : 'FAILURE' }] } }),
        maybeDispatchAmaCloserImpl: async () => { hammers++; return { dispatched: true }; },
      });
      assert.equal(hammers, ciMergePathPending ? 0 : 1);
      if (ciMergePathPending) assert.equal(result.nextAction.action, 'wait-for-CI');
    }
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('daemon recovery/bootstrap errors degrade to original checks and execution disable skips helpers', async () => {
  const rootDir = tempRoot();
  const head = 'f'.repeat(40);
  try {
    for (const enabled of [true, false]) {
      let calls = 0;
      const args = unattributedDaemonArgs({ rootDir, head });
      await runDaemonCleanMergeAttemptReal({ ...args,
        cfg: { ...args.cfg, autonomousMergeExecutionEnabled: enabled },
        operatorApprovalEvent: operatorApprovedEventAt(head),

        fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: head,
          checks: [{ name: 'ci', conclusion: 'FAILURE' }], labels: ['operator-approved'],
          mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefName: 'author/branch' }),
        inspectCiBootstrapImpl: async () => { calls++; throw new Error('outbox unavailable'); },
        recoverCancelledChecksImpl: async () => { calls++; throw new Error('HTTP 503'); },
        attemptDaemonCleanMergeImpl: async options => {
          assert.deepEqual(options.liveGate.requiredChecks, [{ name: 'ci', conclusion: 'FAILURE' }]);
          return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason: 'not-eligible', reasons: ['ci-not-green'] };
        },
      });
      assert.equal(calls, enabled ? 2 : 0);
    }
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('audited zero-finding no-CI close skips hammer and operator escalation', async () => {
  const rootDir = tempRoot();
  try {
    let closerCalls = 0;
    const head = 'a'.repeat(40);
    const gate = { candidateHead: head, requiredChecks: [], mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN', prState: 'OPEN', labels: [] };
    const audit = [];
    const result = await maybeDispatchAmaClosureFor({
      ...baseArgs(rootDir),
      runDaemonCleanMergeAttemptImpl: async () => attemptDaemonCleanMerge({
        repo: 'acme/repo', prNumber: 7, base: 'main', validatedHead: head,
        prTitle: '[codex] fixture no-CI remediation',
        verdict: 'settled-success', reviewState: {
          headSha: head, blockingFindingCount: 0, blockingFindingState: 'known',
          nonBlockingFindingCount: 0, nonBlockingFindingState: 'known',
        },
        noCiRepositories: ['acme/repo'], branchProtectionRequired: true,
        liveGate: gate, fetchLiveGateImpl: async () => gate,
        verifyNoCiConfiguredImpl: async () => ({ reason: 'no CI configured', head }),
        acquireLeaseImpl: async () => ({ acquired: true, lease: { leaseId: 'fixture' } }),
        releaseLeaseImpl: () => {}, runMergeImpl: async () => ({ exitCode: 0 }),
        hqRoot: rootDir, readAuditImpl: () => null, writeAuditImpl: () => {},
        appendAuditImpl: (entry) => audit.push(entry), logger: { log() {}, warn() {} },
      }),
      maybeDispatchAmaCloserImpl: async () => { closerCalls++; throw new Error('hammer must not run'); },
    });
    assert.equal(result.daemonCleanMerge.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.equal(result.skipMergeAgent, true);
    assert.equal(closerCalls, 0);
    assert.notEqual(result.needsOperator, true);
    assert.equal(audit.at(-1).attempt.ciConfiguration.reason, 'no CI configured');
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});


test('production daemon wiring verifies GitHub configuration twice for no-CI closure', async () => {
  const rootDir = tempRoot();
  try {
    const paths = [];
    let merges = 0;
    const result = await runDaemonCleanMergeAttempt({
      ...realRollupHelpers({ rootDir, head: 'no-ci-head' }),
      cfg: { ...realRollupHelpers({ rootDir }).cfg, noCiRepositories: ['acme/repo'],
        branchProtection: { required: true } },
      candidate: { ...realRollupHelpers({ rootDir, head: 'no-ci-head' }).candidate,
        branchProtection: { requiredContexts: [] } },
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: 'no-ci-head',
        labels: [], checks: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      execGhWithRetryImpl: async ({ args, timeoutMs, retries }) => {
        if (args[0] === 'pr' && args[1] === 'merge') { merges++; return { stdout: '' }; }
        assert.equal(args[0], 'api');
        paths.push(args[1]);
        assert.equal(timeoutMs, 15000);
        assert.equal(retries, 0);
        const payload = args[1].includes('/git/trees/') ? { truncated: false, tree: [] }
          : args[1].includes('/rules/') ? (assert.deepEqual(args.slice(2), ['--paginate', '--slurp']), [[]])
          : args[1].includes('/check-suites') ? { total_count: 0, check_suites: [] }
          : args[1].includes('/status?') ? { total_count: 0, statuses: [] }
          : { protected: false, commit: { sha: 'base-head' } };
        return { stdout: JSON.stringify(payload) };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED, JSON.stringify(result));
    assert.equal(merges, 1);
    assert.equal(paths.filter((path) => path.includes('/rules/')).length, 2);
    assert.equal(paths.filter((path) => path.includes('/git/trees/')).length, 4);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('production daemon never probes empty rollup without explicit repository opt-in', async () => {
  const rootDir = tempRoot();
  try {
    const result = await runDaemonCleanMergeAttempt({
      ...realRollupHelpers({ rootDir, head: 'no-ci-head' }),
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: 'no-ci-head',
        labels: [], checks: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      execGhWithRetryImpl: async () => assert.fail('no GitHub configuration probe or merge authorized'),
    });
    assert.equal(result.merged, false);
    assert.deepEqual(result.reasons, ['ci-not-green']);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});


test('production protection-read 403 refuses no-CI and preserves eligibility handoff', async () => {
  const rootDir = tempRoot();
  try {
    let merges = 0;
    const warnings = [];
    const helpers = realRollupHelpers({ rootDir, head: 'no-ci-head' });
    const result = await runDaemonCleanMergeAttempt({
      ...helpers,
      logger: { log() {}, warn: message => warnings.push(message) },
      cfg: { ...helpers.cfg, noCiRepositories: ['acme/repo'], branchProtection: { required: true } },
      candidate: { ...helpers.candidate, branchProtection: { requiredContexts: [] } },
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: 'no-ci-head',
        labels: [], checks: [], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      execGhWithRetryImpl: async ({ args }) => {
        if (args[0] === 'pr') { merges++; assert.fail('no merge authorized'); }
        if (args[1].endsWith('/protection')) {
          throw Object.assign(new Error('protection forbidden'), { stderr: 'HTTP 403' });
        }
        const payload = args[1].includes('/git/trees/') ? { truncated: false, tree: [] }
          : args[1].includes('/rules/') ? [[]]
          : args[1].includes('/check-suites') ? { total_count: 0, check_suites: [] }
          : args[1].includes('/status?') ? { total_count: 0, statuses: [] }
          : { protected: true, commit: { sha: 'base-head' } };
        return { stdout: JSON.stringify(payload) };
      },
    });
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'not-eligible');
    assert.deepEqual(result.reasons, ['ci-not-green', 'branch-protection-missing-gate']);
    assert.equal(merges, 0);
    assert.ok(warnings.some(message => message.includes('HTTP 403')));
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});


test('DRAINDEFER-01: execution kill switch retires the reviewed-head drain hint when the live head is unavailable', async () => {
  const rootDir = tempRoot();
  try {
    const args = baseArgs(rootDir);
    const identity = { repo: args.repoPath, prNumber: args.prNumber, headSha: 'head-live' };
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity,
      state: 'deferred-by-drain', updatedAt: new Date().toISOString() }));
    const result = await maybeDispatchAmaClosureFor({ ...args,
      candidate: { ...args.candidate, headSha: null }, currentRevisionRef: null,
      loadConfigImpl: loadAmaEnabledAutonomousDisabledConfig,
      writeAutonomousMergeDisabledAuditImpl: () => ({ written: true }),
      runDaemonCleanMergeAttemptImpl: async () => assert.fail('disabled execution must not merge'),
      maybeDispatchAmaCloserImpl: async () => assert.fail('disabled execution must not call closer'),
    });
    assert.equal(result.reason, 'autonomous-merge-execution-disabled');
    const record = readAmaCloserDispatchRecord(rootDir, identity);
    assert.equal(record.state, 'no-dispatch');
    assert.equal(record.reason, 'drain-wait-ended');
    const gate = createNoProgressLaneGate({ rootDir, readReviewRow: () => null, logger: { warn() {}, log() {} } });
    const handler = { repoPath: identity.repo, ...identity };
    for (let i = 0; i < 6; i++) await gate.record(handler);
    assert.equal(gate.evaluate(handler).run, false);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('DRAINDEFER-01: disabled AMA orchestration retires a fresh drain hint without closer admission', async () => {
  const rootDir = tempRoot();
  try {
    const identity = { repo: 'acme/repo', prNumber: 300, headSha: 'head-live' };
    updateAmaCloserDispatchRecord(rootDir, identity, () => ({ ...identity,
      state: 'deferred-by-drain', updatedAt: new Date().toISOString() }));
    const result = await maybeDispatchAmaClosureFor({ ...baseArgs(rootDir),
      loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: false }), getOrchestrationMode: () => 'native' }),
      maybeDispatchAmaCloserImpl: async () => assert.fail('disabled AMA must not call closer'),
    });
    assert.equal(result.reason, 'ama-disabled');
    assert.equal(readAmaCloserDispatchRecord(rootDir, identity).state, 'no-dispatch');
    const gate = createNoProgressLaneGate({ rootDir, readReviewRow: () => null, logger: { warn() {}, log() {} } });
    const handler = { repoPath: identity.repo, ...identity };
    for (let i = 0; i < 6; i++) await gate.record(handler);
    assert.equal(gate.evaluate(handler).run, false);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});


test('LEASEFAIR-04 production attempt removes reservations before declining an unclean head', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = realRollupHelpers({ rootDir });
  const leaseArgs = { rootDir, repo: args.repoPath, base: 'main', holderPr: 700, holderHead: 'clean-head', holderPid: process.pid };
  acquireMergeLease({ ...leaseArgs, holderPr: 701 });
  acquireDaemonMergeLease(leaseArgs);
  const result = await runDaemonCleanMergeAttempt({ ...args,
    reviewState: { ...args.reviewState, blockingFindingCount: 1 },
    fetchRollupImpl: () => assert.fail('unclean head declines before live gate reads'),
  });
  assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
  assert.deepEqual(readMergeLeaseWaiters(rootDir, leaseArgs), []);
});

test('LEASEFAIR-04 disabled watcher authority drops its reservation without invoking a daemon attempt', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = baseArgs(rootDir);
  const identity = { rootDir, repo: args.repoPath, base: args.candidate.baseBranch,
    holderPr: args.prNumber, holderHead: args.candidate.headSha, holderPid: process.pid };
  acquireMergeLease({ ...identity, holderPr: 999 });
  acquireDaemonMergeLease(identity);
  const result = await maybeDispatchAmaClosureFor({ ...args,
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: false }), getOrchestrationMode: () => 'native' }),
    runDaemonCleanMergeAttemptImpl: () => assert.fail('disabled authority must not attempt a merge'),
  });
  assert.equal(result.reason, 'ama-disabled');
  assert.deepEqual(readMergeLeaseWaiters(rootDir, identity), []);
});

test('handed-off advisory findings merge with either legacy host strict mode value', async t => {
  const { acquireAmaCloserLease, updateAmaCloserLease } = await import('../src/ama/closer-lease.mjs');
  for (const strictMode of [false, true]) {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = findingsArgs(rootDir);
    const identity = { rootDir, repo: args.repoPath, prNumber: args.prNumber, headSha: 'head-live' };
    acquireAmaCloserLease(identity);
    updateAmaCloserLease({ ...identity, status: 'dispatched', lrqId: 'fixture-finished' });
    updateAmaCloserLease({ ...identity, status: 'handed-to-review' });
    let merges = 0, hammers = 0;
    await maybeDispatchAmaClosureFor({ ...args,
      loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true, strictMode,
        autonomousMergeExecutionEnabled: true, lha: { consumeAttestations: false } }),
      getOrchestrationMode: () => 'native' }),
      runDaemonCleanMergeAttemptImpl: async () => { merges++; return { disposition: 'merged', merged: true }; },
      maybeDispatchAmaCloserImpl: async () => { hammers++; return { dispatched: true }; },
    });
    assert.equal(merges, 1);
    assert.equal(hammers, 0);
    {
      const waiting = await maybeDispatchAmaClosureFor({ ...args,
        loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true, strictMode,
          autonomousMergeExecutionEnabled: true, lha: { consumeAttestations: false } }),
        getOrchestrationMode: () => 'native' }),
        runDaemonCleanMergeAttemptImpl: async () => ({ disposition: 'not-taken', reason: 'not-eligible',
          reasons: ['ci-not-green'], ciMergePathPending: true }),
        maybeDispatchAmaCloserImpl: async () => { hammers++; return { dispatched: true }; },
      });
      assert.equal(waiting.nextAction.action, 'wait-for-CI');
      assert.equal(waiting.nextAction.actor, 'ci');
      assert.equal(hammers, 0);
    }
  }
});

for (const scenario of ['non-strict', 'strict', 'unparseable blocking section']) {
  test(`spent remediation budget with an exact-head review: ${scenario}`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const args = findingsArgs(rootDir);
    const headSha = 'c'.repeat(40);
    const strict = scenario === 'strict';
    const body = scenario === 'unparseable blocking section'
      ? args.reviewStateRow.review_body.replace('- None.', 'Details are unavailable.')
      : args.reviewStateRow.review_body;
    const shouldMerge = scenario === 'non-strict';
    recordFinalPush(args, headSha);
    let daemonAttempts = 0;
    let hammerDispatches = 0;
    const result = await maybeDispatchAmaClosureFor({ ...args,
      candidate: { ...args.candidate, headSha },
      currentRevisionRef: headSha,
      reviewStateRow: { ...args.reviewStateRow, reviewer_head_sha: headSha, review_body: body },
      fetchLatestHeadReviewBodiesImpl: async () => [body],
      resolveReviewCycleExhaustionImpl: () => ({ reviewCycleExhausted: true }),
      loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({
        enabled: true, strictMode: strict, strictNonBlockingRemediation: strict,
        autonomousMergeExecutionEnabled: true, lha: { consumeAttestations: false },
      }), getOrchestrationMode: () => 'native' }),
      runDaemonCleanMergeAttemptImpl: async ({ reviewState }) => {
        daemonAttempts++;
        assert.equal(reviewState.headSha, headSha);
        assert.equal(reviewState.blockingFindingState, 'known');
        assert.equal(reviewState.blockingFindingCount, 0);
        return { disposition: 'merged', merged: true };
      },
      maybeDispatchAmaCloserImpl: async ({ sharedNextAction }) => {
        hammerDispatches++;
        assert.equal(sharedNextAction.decision.reason, 'suppressed-final-push');
        return { dispatched: true };
      },
    });
    assert.equal(daemonAttempts, shouldMerge ? 1 : 0, JSON.stringify(result));
    if (shouldMerge) {
      assert.equal(result.daemonCleanMerge?.merged, true);
      assert.equal(hammerDispatches, 0);
    }
    if (!shouldMerge) assert.equal(hammerDispatches, 1, JSON.stringify(result));
  });
}

test('closure pre-check retains strict domain findings on a stale head with strict mode off', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = findingsArgs(rootDir);
  let audit;
  const result = await maybeDispatchAmaClosureFor({ ...args,
    reviewStateRow: { ...args.reviewStateRow, reviewer_head_sha: 'old-reviewed-head' },
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({
      enabled: true, autonomousMergeExecutionEnabled: false, strictMode: false,
      strictNonBlockingRemediation: true, lha: { consumeAttestations: false },
    }), getOrchestrationMode: () => 'native' }),
    writeAutonomousMergeDisabledAuditImpl: input => { audit = input; return { written: true }; },
  });
  assert.equal(result.autonomousMergeDisabled.path, 'hammer-merge');
  assert.equal(audit.path, 'hammer-merge');
});

test('a current gate snapshot cannot defer findings from a stale review', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = realRollupHelpers({ rootDir });
  const result = await runDaemonCleanMergeAttempt({ ...args,
    cfg: { ...args.cfg, strictNonBlockingRemediation: false },
    reviewState: { ...args.reviewState, headSha: 'old-reviewed-head', nonBlockingFindingCount: 1 },
    fetchRollupImpl: () => assert.fail('stale findings must decline before live reads'),
    attemptDaemonCleanMergeImpl: () => assert.fail('stale findings must not reach executor'),
  });
  assert.equal(result.reason, 'stale-review-head');
  assert.equal(result.exactHeadReview, true);
});

for (const strictNonBlockingRemediation of [true, false]) {
  test(`docs fast path skips advisory capture without an exact-head review (strict findings=${strictNonBlockingRemediation})`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const head = 'docs-head';
    const args = realRollupHelpers({ rootDir, head });
    let attempts = 0;
    const result = await runDaemonCleanMergeAttempt({ ...args,
      cfg: { ...args.cfg, strictNonBlockingRemediation },
      docsFastPath: { headSha: head, baseBranch: 'main', baseSha: 'base' },
      reviewState: { ...args.reviewState, headSha: 'old-reviewed-head', nonBlockingFindingCount: 1 },
      fetchRollupImpl: async () => ({ state: 'OPEN', headRefOid: head, labels: [],
        checks: [{ name: 'unit', conclusion: 'SUCCESS' }], mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
      attemptDaemonCleanMergeImpl: async input => {
        attempts++;
        assert.equal(input.validatedHead, head);
        assert.equal(input.liveGate.strictNonBlockingRemediation, strictNonBlockingRemediation);
        return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason: 'fixture-executor-reached' };
      },
    });
    assert.equal(attempts, 1, 'missing capture at the docs head must not stall the executor');
    assert.equal(result.reason, 'fixture-executor-reached');
  });
}

test('code-pr merges an advisory-only Comment-only review after a final push with the backlog queued', async t => {
  const { createHash } = await import('node:crypto');
  const { openReviewStateDb, ensureReviewStateSchema } = await import('../src/review-state.mjs');
  const { beginReviewerPass } = await import('../src/reviewer-pass-tokens.mjs');
  const { updateReviewerPassBodyCapture } = await import('../src/review-body-capture.mjs');
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'domains'));
  copyFileSync(new URL('../domains/code-pr.json', import.meta.url), join(rootDir, 'domains/code-pr.json'));
  const args = findingsArgs(rootDir);
  const headSha = 'a'.repeat(40);
  args.currentRevisionRef = args.candidate.headSha = args.reviewStateRow.reviewer_head_sha = headSha;
  args.candidate.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  recordFinalPush(args, headSha);
  const body = args.reviewStateRow.review_body;
  const digest = createHash('sha256').update(body).digest('hex');
  const db = openReviewStateDb(rootDir);
  ensureReviewStateSchema(db);
  t.after(() => db.close());
  db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref)
    VALUES (?,?,?,'codex','open',?)`).run(args.repoPath, args.prNumber, new Date().toISOString(), headSha);
  const key = { repo: args.repoPath, prNumber: args.prNumber, attemptNumber: 1, passKind: 'first-pass' };
  const pass = beginReviewerPass(rootDir, { ...key, reviewerClass: 'codex', headSha });
  updateReviewerPassBodyCapture(rootDir, { ...key, bodyMd: body, verdict: 'comment-only' });
  db.prepare("UPDATE reviewer_passes SET gh_comment_id='123' WHERE pass_id=?").run(pass.pass_id);
  let merges = 0, gateReads = 0, bootstrapReads = 0, costReads = 0;
  const config = { enabled: true, strictMode: true, strictNonBlockingRemediation: true, autonomousMergeExecutionEnabled: true,
    requiredCheckContexts: ['ci'], lha: { consumeAttestations: false } };
  const runDaemon = async options => {
    assert.equal(options.cfg.strictNonBlockingRemediation, false);
    assert.equal(options.reviewState.refusalReviewVersion, digest);
    assert.equal(options.gateSnapshot.settledReview.evidenceVersion, digest);
    const daemonResult = await runDaemonCleanMergeAttempt({ ...options,
      dismissStaleRequestChangesOnResolved: false,
      env: { HQ_ROOT: rootDir },
      fetchCiCostImpl: async ({ headSha }) => { costReads++; await delay(20); return { headSha, ok: true }; },
      inspectCiBootstrapImpl: () => { bootstrapReads++; return { mode: null }; },
      fetchRollupImpl: async () => {
        gateReads++;
        await delay(12);
        return { state: merges ? 'MERGED' : 'OPEN', headRefOid: headSha, headRefName: 'codex/fixture',
          checks: args.candidate.statusCheckRollup,
          mergeable: gateReads <= 2 ? 'UNKNOWN' : 'MERGEABLE', mergeStateStatus: 'CLEAN', labels: [] };
      },
      readBuildCompletionSignalForPrImpl: () => ({ ok: true, row: {
        launch_request_id: 'lrq_fixture', worker_class: 'codex', head_sha: headSha } }),
      execGhWithRetryImpl: async ({ args: command }) => {
        assert.deepEqual(command.slice(0, 5), ['pr', 'merge', String(args.prNumber), '--repo', args.repoPath]);
        assert.equal(command[command.indexOf('--match-head-commit') + 1], headSha);
        assert.equal(db.prepare(`SELECT count(*) n FROM finding_backlog
          WHERE repo=? AND pr_number=? AND head_sha=? AND outcome IS NULL`).get(args.repoPath, args.prNumber, headSha).n, 1);
        merges++;
        return { stdout: 'Merged', stderr: '' };
      },
    });
    const lag = JSON.parse(readFileSync(join(rootDir, 'data', 'ama-closure-lag', 'state.json'), 'utf8'));
    assert.equal(lag.prs[`${args.repoPath}#${args.prNumber}`].terminal, true,
      'the inline executor records completion before orchestration handles its disposition');
    assert.ok(daemonResult.mergedAt);
    return daemonResult;
  };
  const result = await maybeDispatchAmaClosureFor({ ...args,
    logger: { warn() {}, debug: message => {
      if (message.includes('daemon-clean-merge-attempt')) t.diagnostic(message);
    } },
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => config, getOrchestrationMode: () => 'native',
      sources: { 'roles.adversarial.merge_authority.lha.consume_attestations': 'cli' } }),
    runDaemonCleanMergeAttemptImpl: runDaemon,
    maybeDispatchAmaCloserImpl: async () => assert.fail('advisories must not dispatch a hammer'),
  });
  assert.equal(result.daemonCleanMerge.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  assert.equal(merges, 1);
  assert.equal(bootstrapReads, 0, 'advisories still require real CI');
  assert.equal(result.daemonCleanMerge.remoteMergedConfirmed, true);
  assert.equal(gateReads, 4, 'pre-lease, two in-lease reads and merge receipt');
  assert.equal(costReads, 0, 'advisory CI cost is never read on the merge path');
});

test('RDXMERGEOFF-02: repository merge-off audits once and dispatches neither merge path', async () => {
  const rootDir = tempRoot();
  try {
    const audits = [];
    const repoPath = 'HOST/Example-Org/Example-Repo';
    const result = await maybeDispatchAmaClosureFor({ ...baseArgs(rootDir), repoPath,
      loadConfigImpl: () => ({ ...loadAmaEnabledConfig(), getMergeAuthorityConfig: () => ({
        ...loadAmaEnabledConfig().getMergeAuthorityConfig(), disabledRepositories: ['example-org/example-repo'],
      }) }),
      runDaemonCleanMergeAttemptImpl: async () => assert.fail('daemon merge'),
      maybeDispatchAmaCloserImpl: async () => assert.fail('closer dispatch'),
      writeAutonomousMergeDisabledAuditImpl: entry => { audits.push(entry); return { written: true }; },
      env: { HQ_ROOT: rootDir },
    });
    assert.equal(result.skipMergeAgent, true);
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'merge-disabled-for-repository');
    assert.equal(result.amaEnabled, true);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].reason, 'merge-disabled-for-repository');
    assert.equal(audits[0].repoPath, repoPath);
    assert.equal(audits[0].flagState.autonomousMergeExecutionEnabled, false);
    assert.equal(result.nextAction.row, 'R02-hold');
    assert.equal(result.nextAction.action, 'operator-hold');
    assert.equal(result.nextAction.reason, 'merge-disabled-for-repository');
    const coexistence = await resolveMergeAgentCoexistenceForWatcher({
      ...baseArgs(rootDir), repoPath,
      maybeDispatchAmaClosureForImpl: async () => result,
      recoverAmaAutomationImpl: async () => assert.fail('repository hold must not enter recovery'),
      recoverOrphanImpl: async () => assert.fail('repository hold must not enter orphan recovery'),
    });
    assert.equal(coexistence.outcome, 'await-operator');
    assert.equal(coexistence.amaClosureResult.nextAction, result.nextAction);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('RDXMERGEOFF-02: unlisted closure result and merge policy are byte-identical', async () => {
  const rootDir = tempRoot();
  try {
    const inputs = [];
    const run = disabledRepositories => maybeDispatchAmaClosureFor({ ...baseArgs(rootDir),
      repoPath: 'home-org/other-repo',
      loadConfigImpl: () => ({ ...loadAmaEnabledConfig(), getMergeAuthorityConfig: () => ({
        ...loadAmaEnabledConfig().getMergeAuthorityConfig(), disabledRepositories,
      }) }),
      runDaemonCleanMergeAttemptImpl: async args => {
        inputs.push({ flags: args.flags, reviewState: args.reviewState, repoPath: args.repoPath });
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, reason: 'synthetic-merged' };
      },
      maybeDispatchAmaCloserImpl: async () => assert.fail('closer dispatch'),
      writeAutonomousMergeDisabledAuditImpl: () => assert.fail('disabled audit'),
      env: { HQ_ROOT: rootDir },
    });
    const before = await run([]);
    const after = await run(['example-org/example-repo']);
    assert.equal(JSON.stringify(after), JSON.stringify(before));
    assert.equal(JSON.stringify(inputs[1]), JSON.stringify(inputs[0]));
    assert.equal(inputs.length, 2);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});
