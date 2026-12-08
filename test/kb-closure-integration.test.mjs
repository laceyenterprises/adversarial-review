import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './helpers/load-aware-timeout-fixture.mjs';
import { maybeDispatchAmaClosureFor, runDaemonCleanMergeAttempt as runDaemonCleanMergeAttemptReal } from '../src/watcher.mjs';
import { DAEMON_MERGE_DISPOSITION } from '../src/ama/daemon-merge.mjs';
import { loadEffectiveMergeAuthorityConfig, resolveMergeAuthorityStrictMode } from '../src/ama/effective-policy.mjs';

// KBCLOSE-01 integration fixtures: synthetic repositories, agents and PR numbers only.
delete process.env.AMA_CI_COST_MODE;

function runDaemonCleanMergeAttempt(args) {
  return runDaemonCleanMergeAttemptReal({
    guardStackedBaseImpl: async () => null,
    inspectCiBootstrapImpl: async () => ({ mode: null }),
    ...args,
  });
}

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

function findingsArgs(rootDir) {
  const args = baseArgs(rootDir);
  const body = CLEAN_COMMENT_ONLY_REVIEW_BODY.replace('## Non-blocking Issues\n\n- None.',
    '## Non-blocking Issues\n\n- Improve the error message.');
  return { ...args, reviewStateRow: { ...args.reviewStateRow, review_body: body },
    dispatchJob: { ...args.dispatchJob, remediationStopCode: 'max-rounds-reached', nonBlockingFindingCount: 1, nonBlockingFindingState: 'known' },
    fetchLatestHeadReviewBodiesImpl: async () => [body] };
}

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


// ─────────────────────────────────────────────────────────────────────────────
// KBCLOSE-01 — knowledge-base repositories (synthetic names only).
// ─────────────────────────────────────────────────────────────────────────────

const KB_REPO = 'sample/sample-kb';

function kbEnv(rootDir) {
  const policyDir = join(rootDir, 'modules', 'worker-pool');
  mkdirSync(policyDir, { recursive: true });
  writeFileSync(join(policyDir, 'kb-repos.json'), JSON.stringify({ repos: { 'sample-kb': {} },
    sourceAgents: { 'sample-writer': { permittedRepos: ['sample-kb'] } } }));
  return { HQ_ROOT: rootDir, HQ_REPO_ROOT: rootDir, AGENT_OS_ROOT: rootDir };
}

const kbAuthors = lines => async ({ args }) => {
  const head = 'c'.repeat(40);
  if (/\/pulls\/\d+$/.test(args[1])) return { stdout: JSON.stringify({
    base: { sha: 'b'.repeat(40) }, head: { sha: head }, commits: lines.length,
  }) };
  return { stdout: lines.map((line, i) => JSON.stringify({ ...line,
    sha: i === lines.length - 1 ? head : String(i).repeat(40),
  })).join('\n') };
};

for (const [name, repoPath, expectMerge] of [['KB repository', KB_REPO, true], ['non-KB repository', 'acme/repo', false]]) {
  test(`KBCLOSE-01 unresolved worker identity on a clean review: ${name}`, async t => {
    const rootDir = tempRoot();
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const head = 'c'.repeat(40);
    const logs = [];
    let attempt = null;
    const result = await runDaemonCleanMergeAttempt({
      ...unattributedDaemonArgs({ rootDir, head }), repoPath, env: kbEnv(rootDir),
      execGhWithRetryImpl: kbAuthors([{ login: 'sample-author', name: 'A' }, { login: null, name: 'Fallback' },
        { login: 'sample-author', name: 'A' }]),
      logger: { warn() {}, log: message => logs.push(String(message)) },
      attemptDaemonCleanMergeImpl: async args => {
        attempt = args;
        return { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 };
      },
    });
    if (!expectMerge) {
      assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.FAILED_CLOSED);
      assert.equal(result.reason, 'worker-identity-unresolved');
      assert.equal(attempt, null);
      return;
    }
    assert.equal(result.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
    const { auditMetadata } = attempt;
    assert.equal(auditMetadata.mergeAccountability, 'autonomous-accountability');
    const accountability = auditMetadata.autonomousMergeAccountability;
    assert.equal(accountability.label, 'kb-repository-declaration');
    assert.equal(accountability.headSha, head);
    assert.equal(accountability.inputs.kbRepository, KB_REPO);
    assert.equal(accountability.inputs.reviewedHead, head);
    assert.deepEqual(accountability.inputs.review,
      { verdict: 'settled-success', blockingFindingCount: 0, nonBlockingFindingCount: 0 });
    assert.deepEqual(accountability.inputs.unconfirmedCommitters, ['Fallback', 'sample-author']);
    assert.deepEqual(attempt.noCiRepositories, [KB_REPO], 'a KB repository is a declared no-CI repository');
    assert.ok(logs.some(line => line.includes('autonomous_accountability_substituted')));
  });
}

test('KBCLOSE-01 a KB merge still needs a clean exact-head review and readable committers', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const head = 'c'.repeat(40);
  const run = overrides => runDaemonCleanMergeAttempt({
    ...unattributedDaemonArgs({ rootDir, head }), repoPath: KB_REPO, env: kbEnv(rootDir),
    execGhWithRetryImpl: kbAuthors([{ login: 'sample-author', name: 'A' }]),
    attemptDaemonCleanMergeImpl: async () => ({ disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true, attempts: 1 }),
    ...overrides,
  });
  const unreadable = await run({ execGhWithRetryImpl: async () => { throw new Error('offline'); } });
  assert.equal(unreadable.reason, 'worker-identity-unresolved');
  const stale = await run({ reviewState: { ...unattributedDaemonArgs({ rootDir, head }).reviewState,
    nonBlockingFindingCount: 1 } });
  assert.notEqual(stale.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
  const moved = await run({ gateSnapshot: { reviewedHeadSha: 'd'.repeat(40), settledReview: { verdict: 'comment-only' } },
    reviewState: { ...unattributedDaemonArgs({ rootDir, head }).reviewState, headSha: 'd'.repeat(40) } });
  assert.notEqual(moved.disposition, DAEMON_MERGE_DISPOSITION.MERGED);
});

function kbClosureArgs(rootDir, { repoPath = KB_REPO, rollup = [], proven = true } = {}) {
  const args = baseArgs(rootDir);
  const head = 'b'.repeat(40);
  return { ...args, repoPath, env: { ...process.env, ...kbEnv(rootDir) }, currentRevisionRef: head,
    reviewStateRow: { ...args.reviewStateRow, reviewer_head_sha: head },
    candidate: { ...args.candidate, headSha: head, statusCheckRollup: rollup, branchProtection: { requiredContexts: [] } },
    mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
    kbNoRequiredChecksImpl: async ({ repo }) => proven && repo === KB_REPO,
    // The real daemon refuses an unproven empty rollup with ci-not-green.
    runDaemonCleanMergeAttemptImpl: async ({ repoPath: repo }) => repo === KB_REPO && proven && rollup.length === 0
      ? { disposition: DAEMON_MERGE_DISPOSITION.MERGED, merged: true }
      : { disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason: 'not-eligible', reasons: ['ci-not-green'] },
    observeClosureWaitImpl: async () => ({}),
    maybeDispatchAmaCloserImpl: async () => ({ dispatched: true, reason: 'fixture-hammer' }) };
}

test('KBCLOSE-01 KB closure is not pending-required-checks when nothing requires or reports checks', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const run = options => maybeDispatchAmaClosureFor(kbClosureArgs(rootDir, options));
  const kb = await run({});
  assert.notEqual(kb.reason, 'pending-required-checks');
  assert.notEqual(kb.nextAction?.reason, 'checks-pending');
  const code = await run({ repoPath: 'acme/repo' });
  assert.equal(code.reason, 'pending-required-checks', 'the same shape on a code repository still waits');
  assert.equal(code.nextAction.reason, 'checks-pending');
  const unproven = await run({ proven: false });
  assert.equal(unproven.nextAction.reason, 'checks-pending', 'a KB repository without proof still waits');
  const pending = await run({ rollup: [{ name: 'unit', status: 'IN_PROGRESS' }] });
  assert.equal(pending.reason, 'pending-required-checks', 'a pending check on a KB head is honored');
  assert.equal(pending.nextAction.reason, 'checks-pending');
});

test('KB closure needs a candidate head to prove its empty rollup', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = kbClosureArgs(rootDir);
  const provedHeads = [];
  args.kbNoRequiredChecksImpl = async ({ head }) => { provedHeads.push(head); return true; };
  await maybeDispatchAmaClosureFor({ ...args, currentRevisionRef: 'older-revision' });
  assert.deepEqual(provedHeads, [args.candidate.headSha]);

  provedHeads.length = 0;
  const result = await maybeDispatchAmaClosureFor({ ...args, candidate: { ...args.candidate, headSha: undefined },
    runDaemonCleanMergeAttemptImpl: async () => ({ disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN,
      reason: 'not-eligible', reasons: ['ci-not-green'] }) });
  assert.deepEqual(provedHeads, []);
  assert.equal(result.nextAction.reason, 'checks-pending');
  await maybeDispatchAmaClosureFor({ ...args, candidate: { ...args.candidate, headSha: 'invalid' } });
  assert.deepEqual(provedHeads, [], 'invalid candidate identities never reach the proof');
});

function lenientConfig() {
  const config = loadAmaEnabledConfig();
  return { ...config, getMergeAuthorityConfig: () => ({ ...config.getMergeAuthorityConfig(), strictNonBlockingRemediation: false }) };
}

const lenientConfigLoader = () => ({ getMergeAuthorityConfig: () => ({ enabled: true, strictNonBlockingRemediation: false }),
  sources: {} });

test('KBCLOSE-01 non-blocking findings are remediated for a KB repository and deferred elsewhere', async t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const run = async repoPath => {
    const args = findingsArgs(rootDir);
    return maybeDispatchAmaClosureFor({ ...args, repoPath, loadConfigImpl: lenientConfig,
      env: { ...process.env, ...kbEnv(rootDir) },
      mergeabilityForGate: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
      kbNoRequiredChecksImpl: async () => false,
      dispatchJob: { ...args.dispatchJob, remediationStopCode: undefined },
      runDaemonCleanMergeAttemptImpl: async () => ({ disposition: DAEMON_MERGE_DISPOSITION.NOT_TAKEN, reason: 'not-eligible' }),
      observeClosureWaitImpl: async () => ({}),
      maybeDispatchAmaCloserImpl: async () => ({ dispatched: true, reason: 'fixture-hammer' }) });
  };
  const kb = await run(KB_REPO);
  assert.equal(kb.nextAction.action, 'remediate');
  assert.equal(kb.nextAction.reason, 'review-findings');
  const code = await run('acme/repo');
  assert.notEqual(code.nextAction.action, 'remediate', 'a code repository keeps the lenient domain policy');
});

test('KBCLOSE-01 the strict-mode and effective-policy resolvers key on the KB declaration', t => {
  const rootDir = tempRoot();
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const priorRoot = process.env.HQ_REPO_ROOT;
  process.env.HQ_REPO_ROOT = kbEnv(rootDir).HQ_REPO_ROOT;
  t.after(() => { if (priorRoot === undefined) delete process.env.HQ_REPO_ROOT; else process.env.HQ_REPO_ROOT = priorRoot; });
  const loadPolicyImpl = () => ({ strictNonBlockingRemediation: false });
  const strict = repo => resolveMergeAuthorityStrictMode({ rootDir, repo, domainId: 'code-pr', loadPolicyImpl });
  assert.equal(strict(KB_REPO), true);
  assert.equal(strict('acme/repo'), false);
  assert.equal(loadEffectiveMergeAuthorityConfig({ rootDir, domainId: 'code-pr', repo: KB_REPO,
    loadConfigImpl: lenientConfigLoader }).strictNonBlockingRemediation, true);
});
