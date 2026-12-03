import { primaryChangeFixture } from './helpers/primary-change.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  headHasValidatedHamTerminalRemediation,
  runDaemonCleanMergeAttempt as runDaemonCleanMergeAttemptReal,
} from '../src/daemon-clean-merge.mjs';
import { DAEMON_MERGE_DISPOSITION } from '../src/ama/daemon-merge.mjs';
import { __test__ as githubApi } from '../src/github-api.mjs';
import { readCloserReviewProof } from '../src/ama/closer-review-proof.mjs';
import { resolveQueueOwnerAdapter } from '../src/finalization/queue-owner.mjs';
import { openFinalizationQueueStore } from '../src/finalization/queue-store.mjs';

// The daemon HAM terminal-remediation re-merge (this fix): a findings-present PR
// whose CURRENT head an entitled hammer already remediated AND validated under
// the merge lease, but could not land because GitHub required checks had not gone
// green inside the hammer's bounded remote-CI wait window. With no live worker
// left, the daemon lands it on a later tick once CI settles — no fresh hammer, no
// per-head hammer retry cap consumption — while STILL re-verifying green CI +
// mergeable + head-match live.

const REVIEWED_HEAD = 'a'.repeat(40);
const HAM_HEAD = 'b'.repeat(40);

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'daemon-ham-remerge-'));
}

// Mirrors the durable attempt the hammer writes via ama-audit while holding the
// merge lease (templates/hammer-prompt.md): validated head-match marker + an
// embedded ama-check eligibility trace whose hamTerminalRemediation.ok is true.
// eligible:false here on purpose — the hammer recorded this attempt when it gave
// up waiting for still-pending required CI (ci-not-green in the trace).
function hamValidatedAuditEntry(head) {
  return {
    status: 'failed-without-merge',
    attempts: [
      {
        attemptNumber: 1,
        preMergeEligible: false,
        attemptPhase: 'hammer-gh-pr-merge',
        headMatchEvidence: 'ham_terminal_remediation_validated',
        validatedHead: head,
        reason: 'github-gate-timeout',
        remoteCiStatus: 'remote-ci-timeout',
        eligibilityTrace: {
          eligible: false,
          reasons: ['ci-not-green'],
          trace: { hamTerminalRemediation: { ok: true,
            auditComment: { createdAt: '2026-08-06T00:00:00Z' } } },
        },
      },
    ],
  };
}

const GREEN_CHECK = { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' };

function findingsReviewArgs(rootDir, overrides = {}) {
  return {
    rootDir,
    cfg: {
      mergeMethod: 'squash',
      autonomousMergeExecutionEnabled: true,
      strictMode: true,
      lha: { consumeAttestations: false },
      requiredCheckContexts: ['ci/lint', 'ci/test'],
    },
    repoPath: 'acme/repo',
    prNumber: 4987,
    candidate: {
      baseBranch: 'main',
      headSha: HAM_HEAD,
      statusCheckRollup: [GREEN_CHECK],
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      prState: 'open',
      branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
    },
    gateSnapshot: {
      reviewedHeadSha: REVIEWED_HEAD,
      settledReview: { verdict: 'changes-requested' },
    },
    mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
    // Blocking finding present → NOT daemon-clean.
    reviewState: {
      headSha: REVIEWED_HEAD,
      riskClass: 'low',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
    },
    reviewStateRow: { reviewer: 'codex' },
    currentPrHeadSha: HAM_HEAD,
    fetchRollupImpl: async () => ({
      state: 'OPEN',
      headSha: HAM_HEAD,
      comments: [{ author: 'the-hammer-lacey[bot]',
        createdAt: '2026-08-06T00:00:00Z',
        body: `HAM-Base-Head: ${REVIEWED_HEAD}\nHAM-Validated-Head: ${HAM_HEAD}` }],
      reviews: [],
      headRefName: 'ham/branch',
      statusCheckRollup: [GREEN_CHECK],
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
    }),
    readBuildCompletionSignalForPrImpl: () => ({
      ok: true,
      row: { launch_request_id: 'lrq_hammer', worker_class: 'hammer', head_sha: HAM_HEAD },
    }),
    acquireMergeLeaseImpl: () => ({
      acquired: true,
      lease: {
        repo: 'acme/repo',
        base: 'main',
        leaseId: 'lease-1',
        holderPr: 4987,
        holderHead: HAM_HEAD,
        acquiredAt: '2026-08-06T00:00:00.000Z',
      },
    }),
    releaseMergeLeaseImpl: () => {},
    logger: { warn() {}, log() {} },
    env: { HQ_ROOT: rootDir },
    ...overrides,
  };
}

test('HAMLATEAUDIT-01: daemon terminal-audit reuse checks fresh exact-head review bodies', async () => {
  const rootDir = tempRoot();
  try {
    const args = findingsReviewArgs(rootDir);
    const rollup = await args.fetchRollupImpl();
    const body = '## Blocking Issues\n- None.\n\n## Non-blocking Issues\n- None.\n\n## Verdict\nComment only';
    const review = { commit: { oid: HAM_HEAD }, author: { login: 'lacey-codex-reviewer' },
      state: 'COMMENTED', submittedAt: '2026-08-05T23:59:00Z', body };
    rollup.reviews = [review, { ...review, submittedAt: '2026-08-06T00:05:00Z',
      body: body.replace('## Non-blocking Issues\n- None.', '## Non-blocking Issues\n- **Artwork color changed.** Restore it.') }]
      .map(githubApi.normalizeReview);
    // A newer marker cannot silently refresh an older eligible audit's proof.
    rollup.comments.push({ ...rollup.comments[0], createdAt: '2026-08-06T00:10:00Z' });
    let observed = null;
    await runDaemonCleanMergeAttempt({ ...args,
      fetchRollupImpl: async () => rollup,
      readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
      attemptDaemonCleanMergeImpl: async options => {
        observed = await options.fetchLiveGateImpl();
        return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, merged: false };
      },
    });
    assert.equal(observed.terminalReviewProof.ok, false);
    assert.equal(observed.terminalReviewProof.reason, 'review-changed-since-validation');
    rollup.reviews = [githubApi.normalizeReview(review)];
    observed = await argsForLiveGate();
    assert.deepEqual(observed.terminalReviewProof, { ok: true });
    rollup.reviews = [githubApi.normalizeReview({ ...review, commit: undefined })];
    observed = await argsForLiveGate();
    assert.deepEqual(observed.terminalReviewProof,
      { ok: false, reason: 'terminal-review-evidence-unavailable' });

    async function argsForLiveGate() {
      let gate;
      await runDaemonCleanMergeAttempt({ ...args, fetchRollupImpl: async () => rollup,
        readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
        attemptDaemonCleanMergeImpl: async options => {
          gate = await options.fetchLiveGateImpl();
          return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, merged: false };
        },
      });
      return gate;
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon terminal-audit reuse across a native round requires a settled comment-only handoff', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = findingsReviewArgs(rootDir);
  args.cfg.autonomousCloserCommitCleanMergeEnabled = false;
  args.cfg.strictNonBlockingRemediation = true;
  args.gateSnapshot.settledReview.verdict = 'comment-only';
  args.reviewState.blockingFindingCount = 0;
  args.reviewState.nonBlockingFindingCount = 1;
  const rollup = await args.fetchRollupImpl();
  const nativeHead = 'c'.repeat(40);
  rollup.comments[0].body = `HAM-Base-Head: ${nativeHead}\nHAM-Validated-Head: ${HAM_HEAD}`;
  const dir = join(rootDir, 'data', 'follow-up-jobs', 'completed');
  mkdirSync(dir, { recursive: true });
  const jobId = 'acme__repo-pr-4987-job';
  const record = join(dir, `${jobId}.json`);
  const getAudit = () => hamValidatedAuditEntry(HAM_HEAD);
  let admittedHead;
  const run = () => runDaemonCleanMergeAttempt({ ...args, fetchRollupImpl: async () => rollup,
    readAmaAuditEntryImpl: getAudit, execGhWithRetryImpl: async ({ args: argv }) => {
      assert.ok(argv.includes(`repos/acme/repo/compare/${REVIEWED_HEAD}...${HAM_HEAD}`));
      return { stdout: '{"status":"diverged"}' };
    },
    attemptDaemonCleanMergeImpl: async options => {
      admittedHead = options.validatedHead;
      return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN };
    },
  });
  assert.equal((await run()).reason, 'stale-head');
  const job = { repo: args.repoPath, prNumber: args.prNumber, status: 'completed', jobId,
    kind: 'adversarial-review-follow-up', revisionRef: REVIEWED_HEAD, nonBlockingOnly: true,
    reviewBody: '## Verdict\nComment only',
    remediationPlan: { currentRound: 1, rounds: [
      { round: 1, state: 'completed', startHeadSha: REVIEWED_HEAD, resultingHeadSha: nativeHead },
    ] },
  };
  writeFileSync(record, JSON.stringify({ ...job, reReview: { requested: true, status: 'pending' } }));
  assert.equal((await run()).reason, 'stale-head');
  writeFileSync(record, JSON.stringify({ ...job, finalRound: 'comment-only',
    reReview: { requested: false, suppressed: 'comment-only-final-round', nextAction: { head: nativeHead } },
    remediationWorker: { state: 'completed', launchRequestId: jobId },
    completion: { finalRemediationPush: true, workerPushedHeadSha: nativeHead,
      finalRoundOutcome: { completed: true, push: 'descendant' },
      workerPushProof: { method: 'git-cherry-replay', workerCommits: 1 } },
  }));
  await run();
  assert.equal(admittedHead, HAM_HEAD);
});

test('daemon HAM reuse runs the review gate inside the same lane ownership as the transport', async () => {
  const rootDir = tempRoot();
  const store = openFinalizationQueueStore({ rootDir });
  const lane = { repository: 'acme/repo', base: 'main' };
  const owner = resolveQueueOwnerAdapter(store);
  const args = findingsReviewArgs(rootDir);
  const rollup = await args.fetchRollupImpl();
  const operator = { user: { login: 'fixture-operator' }, id: 14, state: 'CHANGES_REQUESTED',
    commit_id: HAM_HEAD, submitted_at: '2026-08-06T00:05:00Z' };
  let invoked = 0;
  try {
    await runDaemonCleanMergeAttempt({ ...args,
      readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
      readCloserReviewProofImpl: request => {
        assert.equal(owner.tryLock(lane), null);
        assert.equal(request.validatedAt, '2026-08-06T00:00:00Z');
        return readCloserReviewProof(request, {
          fetchPr: async () => rollup,
          get: async () => ({ permission: 'admin' }),
        });
      },
      guardStackedBaseImpl: async () => null,
      execGhWithRetryImpl: async ({ execFileImpl, args }) => execFileImpl('gh', args, {}),
      execFileImpl: async (_program, argv) => {
        assert.deepEqual(argv.slice(0, 3), ['pr', 'merge', '4987']);
        assert.equal(argv[argv.indexOf('--match-head-commit') + 1], HAM_HEAD);
        invoked++;
        return { stdout: '' };
      },
      attemptDaemonCleanMergeImpl: async options => {
        const target = { repo: lane.repository, prNumber: 4987, head: HAM_HEAD, mergeMethod: 'squash', body: '', subject: '' };
        assert.equal((await options.fetchLiveGateImpl()).terminalReviewProof.ok, true);
        rollup.reviews = [operator];
        const held = await options.runMergeImpl(target);
        assert.equal(held.closureHold.reason, 'operator-review-changes-requested');
        assert.equal(held.mergeNotInvoked, true);
        assert.equal(invoked, 0);
        rollup.reviews = [{ ...operator, state: 'DISMISSED' }];
        assert.equal((await options.runMergeImpl(target)).exitCode, 0);
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true };
      },
    });
    assert.equal(invoked, 1);
  } finally {
    store.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon live proofs retain a configured operator veto across rebase before acquiring a merge lease', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = findingsReviewArgs(rootDir);
  const rollup = await args.fetchRollupImpl();
  rollup.reviews = [{ user: { login: 'fixture-operator' }, id: 14, state: 'CHANGES_REQUESTED',
    commit_id: REVIEWED_HEAD, submitted_at: '2026-08-06T00:05:00Z' }];
  let proof;
  await runDaemonCleanMergeAttempt({ ...args, cfg: { ...args.cfg, operatorLogins: ['fixture-operator'] },
    fetchRollupImpl: async () => rollup, readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
    attemptDaemonCleanMergeImpl: async options => {
      proof = options.liveGate.terminalReviewProof;
      assert.deepEqual((await options.fetchLiveGateImpl()).terminalReviewProof, proof);
      return { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN };
    },
  });
  assert.equal(proof.reason, 'operator-review-changes-requested');
  const result = await runDaemonCleanMergeAttempt({ ...args, cfg: { ...args.cfg, operatorLogins: ['fixture-operator'] },
    fetchRollupImpl: async () => rollup, readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
    acquireMergeLeaseImpl: () => assert.fail('operator veto must refuse before the merge lease'),
  });
  assert.equal(result.reason, 'operator-review-changes-requested');
  assert.equal(result.retryAfterMs, 300_000);
  assert.equal(result.skipMergeAgent, true);
});

test('headHasValidatedHamTerminalRemediation: true when a validated attempt matches the head', () => {
  const ok = headHasValidatedHamTerminalRemediation({
    hqRoot: '/tmp/hq',
    repo: 'acme/repo',
    prNumber: 4987,
    headSha: HAM_HEAD,
    readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
  });
  assert.equal(ok, true);
});

test('headHasValidatedHamTerminalRemediation: false when the validated head does not match', () => {
  const ok = headHasValidatedHamTerminalRemediation({
    hqRoot: '/tmp/hq',
    repo: 'acme/repo',
    prNumber: 4987,
    headSha: 'some-other-head',
    readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
  });
  assert.equal(ok, false);
});

test('headHasValidatedHamTerminalRemediation: false without the validated head-match marker', () => {
  const ok = headHasValidatedHamTerminalRemediation({
    hqRoot: '/tmp/hq',
    repo: 'acme/repo',
    prNumber: 4987,
    headSha: HAM_HEAD,
    readAmaAuditEntryImpl: () => ({
      attempts: [
        {
          headMatchEvidence: 'rebase-review-coverage',
          validatedHead: HAM_HEAD,
          eligibilityTrace: { trace: { hamTerminalRemediation: { ok: true } } },
        },
      ],
    }),
  });
  assert.equal(ok, false);
});

test('headHasValidatedHamTerminalRemediation: false when the trace hamTerminalRemediation.ok is not true', () => {
  const ok = headHasValidatedHamTerminalRemediation({
    hqRoot: '/tmp/hq',
    repo: 'acme/repo',
    prNumber: 4987,
    headSha: HAM_HEAD,
    readAmaAuditEntryImpl: () => ({
      attempts: [
        {
          headMatchEvidence: 'ham_terminal_remediation_validated',
          validatedHead: HAM_HEAD,
          eligibilityTrace: { trace: { hamTerminalRemediation: { ok: false } } },
        },
      ],
    }),
  });
  assert.equal(ok, false);
});

test('headHasValidatedHamTerminalRemediation: fails closed on read error and missing inputs', () => {
  assert.equal(
    headHasValidatedHamTerminalRemediation({
      hqRoot: '/tmp/hq',
      repo: 'acme/repo',
      prNumber: 4987,
      headSha: HAM_HEAD,
      readAmaAuditEntryImpl: () => {
        throw new Error('audit read failed');
      },
    }),
    false,
  );
  assert.equal(
    headHasValidatedHamTerminalRemediation({
      hqRoot: '',
      repo: 'acme/repo',
      prNumber: 4987,
      headSha: HAM_HEAD,
      readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
    }),
    false,
  );
});

test('daemon re-merges a HAM-validated remediated head under the ham terminal-remediation verdict', async () => {
  const rootDir = tempRoot();
  try {
    let captured = null;
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
        attemptDaemonCleanMergeImpl: async (args) => {
          captured = args;
          return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
        },
      }),
    );

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.ok(captured, 'attemptDaemonCleanMerge must be invoked for the HAM-validated head');
    assert.equal(captured.allowHamTerminalRemediation, true);
    assert.equal(captured.verdict, 'ham_terminal_remediation_validated');
    assert.deepEqual(captured.requiredCheckContexts, ['ci/lint', 'ci/test']);
    // Validated head is the CURRENT (remediation) head, not the stale reviewed head.
    assert.equal(captured.validatedHead, HAM_HEAD);
    assert.equal(captured.auditMetadata.closureAuthority, 'daemon-ham-terminal-remediation');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon resolves required check contexts from AgentOSConfig merge-authority subtree', async () => {
  const rootDir = tempRoot();
  try {
    let captured = null;
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        cfg: {
          mergeMethod: 'squash',
          autonomousMergeExecutionEnabled: true,
          strictMode: true,
          lha: { consumeAttestations: false },
          getMergeAuthorityConfig() {
            return { requiredCheckContexts: ['ci/lint', 'ci/test'] };
          },
        },
        readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
        attemptDaemonCleanMergeImpl: async (args) => {
          captured = args;
          return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
        },
      }),
    );

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    assert.deepEqual(captured.requiredCheckContexts, ['ci/lint', 'ci/test']);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('daemon still declines a findings PR whose current head is NOT HAM-validated', async () => {
  const rootDir = tempRoot();
  try {
    let attemptCalled = false;
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        readAmaAuditEntryImpl: () => ({ attempts: [] }),
        attemptDaemonCleanMergeImpl: async () => {
          attemptCalled = true;
          return { disposition: DAEMON_MERGE_DISPOSITION.MERGED };
        },
      }),
    );

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'blocking-findings-present');
    assert.equal(attemptCalled, false, 'must not attempt a daemon merge without HAM validation');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a HAM-validated head with still-pending required CI declines and falls through (real predicate)', async () => {
  const rootDir = tempRoot();
  try {
    // Real attemptDaemonCleanMerge (no injected impl). Pending/undispatched CI =
    // empty rollup, which evaluateMergeEligibility fails closed as ci-not-green.
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
        candidate: {
          baseBranch: 'main',
          headSha: HAM_HEAD,
          statusCheckRollup: [],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          prState: 'open',
          branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
        },
        fetchRollupImpl: async () => ({
          state: 'OPEN',
          headSha: HAM_HEAD,
          reviews: [],
          comments: [{ author: 'the-hammer-lacey[bot]',
            body: `HAM-Base-Head: ${REVIEWED_HEAD}\nHAM-Validated-Head: ${HAM_HEAD}` }],
          headRefName: 'ham/branch',
          statusCheckRollup: [],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
        }),
      }),
    );

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'not-eligible');
    assert.ok(Array.isArray(result.reasons) && result.reasons.includes('ci-not-green'));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a HAM daemon re-merge preserves a permanent fail-closed refusal', async () => {
  const rootDir = tempRoot();
  try {
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
        attemptDaemonCleanMergeImpl: async () => ({
          disposition: DAEMON_MERGE_DISPOSITION.FAILED_CLOSED,
          reason: 'permanent-merge-rejection',
          merged: false,
        }),
      }),
    );

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
    assert.equal(result.reason, 'permanent-merge-rejection');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('the HAM re-merge validates the AUDIT-CHECKED head, never a live head that moved past it', async () => {
  const rootDir = tempRoot();
  const MOVED_HEAD = 'pushed-after-audit-z000000000000000000000';
  try {
    let attemptCalled = false;
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        readAmaAuditEntryImpl: () => hamValidatedAuditEntry(HAM_HEAD),
        // A commit landed between the audit check (HAM_HEAD) and this fetch.
        fetchRollupImpl: async () => ({
          state: 'OPEN',
          headSha: MOVED_HEAD,
          headRefName: 'ham/branch',
          statusCheckRollup: [GREEN_CHECK],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
        }),
        attemptDaemonCleanMergeImpl: async () => {
          attemptCalled = true;
          return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
        },
      }),
    );

    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.DEFERRED);
    assert.equal(result.reason, 'pr-head-moved');
    assert.equal(attemptCalled, false, 'must never merge a head that advanced past the audit check');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('the HAM re-merge declines when the audit marker resolves without a concrete head to pin it to', async () => {
  const rootDir = tempRoot();
  const LIVE_HEAD = 'unvalidated-live-head-q00000000000000000';
  try {
    let attemptCalled = false;
    const result = await runDaemonCleanMergeAttempt(
      findingsReviewArgs(rootDir, {
        // No snapshot head at all: neither `currentPrHeadSha` nor `candidate.headSha`.
        currentPrHeadSha: null,
        candidate: {
          baseBranch: 'main',
          statusCheckRollup: [GREEN_CHECK],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          prState: 'open',
          branchProtection: { requiredContexts: ['agent-os/adversarial-gate'] },
        },
        // A reader that is not head-scoped would still report "validated" here.
        headHasValidatedHamTerminalRemediationImpl: () => true,
        fetchRollupImpl: async () => ({
          state: 'OPEN',
          headSha: LIVE_HEAD,
          headRefName: 'ham/branch',
          statusCheckRollup: [GREEN_CHECK],
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
        }),
        attemptDaemonCleanMergeImpl: async () => {
          attemptCalled = true;
          return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
        },
      }),
    );

    // Without a pinned audit head the head-moved guard cannot fire, so the lane
    // itself must fail closed rather than merge whatever the live head happens
    // to be. Falls through to the capped hammer, never a park.
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.NOT_TAKEN);
    assert.equal(result.reason, 'blocking-findings-present');
    assert.equal(attemptCalled, false, 'must not merge an unvalidated live head');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

// Inject history evidence so these wiring fixtures remain offline.
function runDaemonCleanMergeAttempt(args) {
  return runDaemonCleanMergeAttemptReal({
    fetchPrimaryChangeImpl: async ({ headSha }) => primaryChangeFixture(headSha),
    ...args,
  });
}
