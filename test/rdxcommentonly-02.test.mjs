// RDXCOMMENTONLY-02: a single-review job is "born exhausted" and handed to the
// hammer without remediation. Where merge authority is disabled for the
// repository no hammer follows, so the job takes its normal remediation round.

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  claimNextFollowUpJob,
  createFollowUpJob,
  isSingleReviewJob,
  isSingleReviewStop,
  markFollowUpJobCompleted,
  markFollowUpJobSpawned,
  summarizePRRemediationLedger,
} from '../src/follow-up-jobs.mjs';
import { isMergeDisabledForJobRepository } from '../src/ama/effective-policy.mjs';
import { findFinalRemediationPushJob } from '../src/comment-only-final-round.mjs';
import { deriveNextActionSnapshot } from '../src/pr-next-action.mjs';
import { closeoutRereview, remediationCloseout } from '../src/remediation-closeout.mjs';
import { completeWorkerPublishedHead } from '../src/remediation-published-head.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';

const DISABLED_REPO = 'example-org/no-merge-repo';
const MERGE_REPO = 'example-org/merge-repo';
const HEAD = '1'.repeat(40);
const PUSHED = '2'.repeat(40);
const AT = '2026-01-01T00:00:00.000Z';
const CLAIM_AT = '2026-01-01T00:01:00.000Z';
const APPLIED = { applied: true, superSmall: true, basis: 'docs-tests', stats: { files: 1, changedLines: 6 } };

const BODY = ['## Summary', 'Synthetic review.', '', '## Blocking issues', '- None.', '',
  '## Non-blocking issues',
  '- **Rename a helper for clarity**',
  '  - **File:** `src/example.mjs`',
  '  - **Lines:** `12`',
  '  - **Problem:** the name hides the side effect.',
  '  - **Why it matters:** readers miss the write.',
  '  - **Recommended fix:** rename it.', '',
  '## Verdict', 'Comment only'].join('\n');
const BLOCKING_BODY = BODY.replace('## Blocking issues\n- None.\n\n## Non-blocking issues',
  '## Blocking issues').replace('Comment only', 'Request changes');

const policy = () => ({ strictNonBlockingRemediation: false, disabledRepositories: [DISABLED_REPO] });
// A merge-authority domain that remediates non-blocking findings (otherwise a
// Comment-only review is settled clean and never reaches the claim guard).
const strictPolicy = () => ({ strictNonBlockingRemediation: true, disabledRepositories: [DISABLED_REPO] });

function setup(t, repo, extra = {}, loadPolicyImpl = policy, recordedDomain = 'code-pr') {
  const rootDir = mkdtempSync(join(tmpdir(), 'rdxcommentonly02-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  mkdirSync(join(rootDir, 'domains'));
  copyFileSync(new URL('../domains/code-pr.json', import.meta.url), join(rootDir, 'domains', 'code-pr.json'));
  const db = openReviewStateDb(rootDir);
  try {
    ensureReviewStateSchema(db);
    db.prepare(`INSERT INTO reviewed_prs(repo,pr_number,reviewed_at,reviewer,pr_state,revision_ref,domain_id)
      VALUES (?,?,?,'codex','open',?,?)`).run(repo.toLowerCase(), 9, AT, HEAD, recordedDomain);
  } finally {
    db.close();
  }
  const create = (overrides = {}) => createFollowUpJob({
    branch: 'fixture/remediation', rootDir, repo, prNumber: 9, reviewerModel: 'claude',
    linearTicketId: null, revisionRef: HEAD, reviewBody: BODY, reviewPostedAt: AT, critical: false,
    singleReview: APPLIED, loadPolicyImpl, ...extra, ...overrides,
  });
  return { rootDir, job: create().job, create };
}

const claim = (rootDir, loadPolicyImpl = policy) => claimNextFollowUpJob({
  rootDir, claimedAt: CLAIM_AT, launcherPid: 4242, returnStopped: true, loadPolicyImpl,
});

test('disabled-merge repository: a single-review job is claimed for remediation round 1', t => {
  const { rootDir, job } = setup(t, DISABLED_REPO);
  // Not born exhausted; the single-review record itself is kept.
  assert.equal(job.remediationPlan.currentRound, 0);
  assert.equal(isSingleReviewJob(job), true);
  const claimed = claim(rootDir);
  assert.notEqual(claimed.stopped, true);
  assert.equal(claimed.job.status, 'in_progress');
  assert.equal(claimed.job.remediationPlan.currentRound, 1);
  assert.equal(claimed.job.remediationPlan.stop ?? null, null);
});

test('merge-authority repository: the same job still stops with the single-review reason', t => {
  const { rootDir, job } = setup(t, MERGE_REPO, {}, strictPolicy);
  assert.equal(job.remediationPlan.currentRound, job.remediationPlan.maxRounds);
  const claimed = claim(rootDir, strictPolicy);
  assert.equal(claimed.stopped, true);
  assert.equal(claimed.reason, 'max-rounds-reached');
  assert.match(claimed.job.remediationPlan.stop.reason, /^single-review: super-small PR; the first review was the final round \(docs-tests\)/);
  assert.equal(isSingleReviewStop(claimed.job), true);
});

test('disabled-merge repository: a PR already at maxRounds still stops with the max-rounds reason', t => {
  const { rootDir, job } = setup(t, DISABLED_REPO, { priorCompletedRounds: 9, maxRemediationRounds: 2 });
  assert.ok(job.remediationPlan.currentRound >= job.remediationPlan.maxRounds);
  const claimed = claim(rootDir);
  assert.equal(claimed.stopped, true);
  assert.equal(claimed.reason, 'max-rounds-reached');
  assert.match(claimed.job.remediationPlan.stop.reason, /^Reached max remediation rounds \(\d+\/\d+\) before claim/);
  assert.equal(isSingleReviewStop(claimed.job), false);
  const ledger = summarizePRRemediationLedger(rootDir, claimed.job);
  assert.deepEqual(ledger.singleReviewStopJobIds, []);
  assert.equal(ledger.completedRoundsForPR, 0);
});

test('disabled-merge repository: an advisory cap stop adds no single-review credit', t => {
  const { rootDir, create } = setup(t, DISABLED_REPO);
  const first = claim(rootDir);
  markFollowUpJobCompleted({ rootDir, jobPath: first.jobPath, completedAt: CLAIM_AT,
    remediationWorker: { state: 'completed' }, resultingHeadSha: HEAD });
  const { job } = create({ revisionRef: PUSHED, reviewPostedAt: '2026-01-01T00:02:00.000Z' });
  assert.equal(job.nonBlockingRoundsBefore, 1);
  const stopped = claim(rootDir);
  assert.equal(stopped.stopped, true);
  assert.match(stopped.job.remediationPlan.stop.reason, /^Reached non-blocking remediation rounds/);
  assert.equal(isSingleReviewStop(stopped.job), false);
  const ledger = summarizePRRemediationLedger(rootDir, stopped.job);
  assert.deepEqual(ledger.singleReviewStopJobIds, []);
  assert.equal(ledger.completedRoundsForPR, 1);
});

test('disabled-merge repository: a blocking single-review fix closes out only its proven head', t => {
  const { rootDir } = setup(t, DISABLED_REPO, { reviewBody: BLOCKING_BODY, maxRemediationRounds: 2 });
  const { job, jobPath } = claim(rootDir);
  assert.equal(job.nonBlockingOnly, false);
  assert.equal(job.remediationPlan.currentRound, 1);
  assert.equal(job.remediationPlan.maxRounds, 2);

  for (const state of ['green', 'pending', 'failed']) {
    const shared = remediationCloseout({ rootDir, job, completedAt: CLAIM_AT, headSha: PUSHED,
      workerPushedHeadSha: PUSHED, ciGate: { state, headSha: PUSHED }, loadPolicyImpl: policy });
    assert.equal(shared.reviewRange, undefined);
    assert.equal(shared.snapshot.observations.remediation.value.roundsLeft, false);
    assert.equal(closeoutRereview(shared).requested, false);
    assert.equal(shared.decision.reason, 'merge-disabled-for-repository');
  }

  const foreign = '3'.repeat(40);
  const shared = remediationCloseout({ rootDir, job, completedAt: CLAIM_AT, headSha: foreign,
    workerPushedHeadSha: PUSHED, ciGate: { state: 'green', headSha: foreign }, loadPolicyImpl: policy });
  assert.equal(shared.snapshot.observations.remediation.value.roundsLeft, true);
  assert.equal(closeoutRereview(shared).requested, true);

  const tenured = { ...job, remediationWorker: { originTenureId: 'ten_fixture' } };
  const tenureCloseout = remediationCloseout({ rootDir, job: tenured, completedAt: CLAIM_AT, headSha: PUSHED,
    workerPushedHeadSha: PUSHED, ciGate: { state: 'green', headSha: PUSHED }, loadPolicyImpl: policy });
  assert.equal(tenureCloseout.reviewRange, `post-fix-review: ${HEAD}..${PUSHED}`);
  assert.equal(closeoutRereview(tenureCloseout).requested, true);

  const workspaceDir = join(rootDir, 'workspace');
  mkdirSync(join(workspaceDir, '.git'), { recursive: true });
  markFollowUpJobSpawned({ rootDir, jobPath, spawnedAt: CLAIM_AT,
    worker: { state: 'spawned', spawnedAt: CLAIM_AT, workspaceDir } });
  const snapshot = deriveNextActionSnapshot({ head: PUSHED, observedAt: CLAIM_AT,
    observations: { policy: { mergeDisabledForRepository: true } } });
  const result = completeWorkerPublishedHead({ rootDir, jobPath, headSha: PUSHED, completedAt: CLAIM_AT,
    ciGate: { state: 'pending', headSha: PUSHED }, snapshot,
    execFileSyncImpl: () => `${PUSHED}\nSynthetic commit\n\nWorker-Job-Id: ${job.jobId}\n`,
    requestReviewRereviewImpl: () => assert.fail('A second review was queued'),
    requestWatcherWakeImpl: () => ({ requested: true }),
  });
  assert.equal(result.job.status, 'completed');
  assert.equal(result.job.reReview.requested, false);
  assert.equal(findFinalRemediationPushJob(rootDir, { ...job, headSha: PUSHED }).jobId, job.jobId);
  assert.equal(findFinalRemediationPushJob(rootDir, { ...job, headSha: foreign }), null);
});

test('the default code-pr job domain resolves through the recorded PR domain', t => {
  const domainPolicy = ({ domainId }) => domainId === 'custom-pr'
    ? policy() : { strictNonBlockingRemediation: true };
  const { rootDir, job } = setup(t, DISABLED_REPO, { domainId: 'code-pr' }, domainPolicy, 'custom-pr');
  assert.equal(job.domainId, 'code-pr');
  assert.equal(job.remediationPlan.currentRound, 0);
  assert.equal(claim(rootDir, domainPolicy).job.status, 'in_progress');
});

for (const state of ['unknown', 'error']) {
  test(`single-review closeout uses confirmed repository policy when the snapshot is ${state}`, t => {
    const { rootDir } = setup(t, DISABLED_REPO, { reviewBody: BLOCKING_BODY, maxRemediationRounds: 2 });
    const { job } = claim(rootDir);
    const snapshot = deriveNextActionSnapshot({ head: PUSHED, observedAt: CLAIM_AT, observations: {
      policy: { state, value: null, provenance: { sourceRef: 'fixture-policy' } },
    } });
    const shared = remediationCloseout({ rootDir, job, completedAt: CLAIM_AT, headSha: PUSHED,
      workerPushedHeadSha: PUSHED, ciGate: { state: 'green', headSha: PUSHED }, snapshot, loadPolicyImpl: policy });

    assert.equal(shared.decision.reason, 'merge-disabled-for-repository');
    assert.equal(closeoutRereview(shared).requested, false);
    assert.equal(shared.snapshot.observations.policy.state, 'complete');
    assert.deepEqual(shared.snapshot.observations.policy.value, { mergeDisabledForRepository: true });
    assert.deepEqual(shared.snapshot.observations.policy.provenance, {
      sourceRef: 'repository-merge-disabled-lookup', previousState: state,
      previousProvenance: { sourceRef: 'fixture-policy' },
    });
    assert.ok(shared.decision.evidenceRefs.includes('policy:complete:repository-merge-disabled-lookup'));
  });
}

test('single-review closeout honors explicit snapshot policy without loading repository policy', t => {
  const { rootDir } = setup(t, DISABLED_REPO, { reviewBody: BLOCKING_BODY, maxRemediationRounds: 2 });
  const { job } = claim(rootDir);
  const snapshot = deriveNextActionSnapshot({ head: PUSHED, observedAt: CLAIM_AT, observations: {
    policy: { mergeDisabledForRepository: false, autonomousMergeExecutionEnabled: true },
  } });
  let policyReads = 0;
  const shared = remediationCloseout({ rootDir, job, completedAt: CLAIM_AT, headSha: PUSHED,
    workerPushedHeadSha: PUSHED, ciGate: { state: 'green', headSha: PUSHED }, snapshot,
    loadPolicyImpl: () => { policyReads += 1; return policy(); } });

  assert.equal(shared.reviewRange, `post-fix-review: ${HEAD}..${PUSHED}`);
  assert.equal(closeoutRereview(shared).requested, true);
  assert.equal(policyReads, 0);
  assert.deepEqual(shared.snapshot.observations.policy, snapshot.observations.policy);
});

test('single-review lookup preserves sibling fields from a complete policy observation', t => {
  const { rootDir } = setup(t, DISABLED_REPO, { reviewBody: BLOCKING_BODY, maxRemediationRounds: 2 });
  const { job } = claim(rootDir);
  const snapshot = deriveNextActionSnapshot({ head: PUSHED, observations: {
    policy: { state: 'complete', value: { autonomousMergeExecutionEnabled: false },
      provenance: { sourceRef: 'fixture-policy' } },
  } });
  const shared = remediationCloseout({ rootDir, job, completedAt: CLAIM_AT, headSha: PUSHED,
    workerPushedHeadSha: PUSHED, ciGate: { state: 'green', headSha: PUSHED }, snapshot, loadPolicyImpl: policy });
  assert.deepEqual(shared.snapshot.observations.policy.value, {
    autonomousMergeExecutionEnabled: false, mergeDisabledForRepository: true,
  });
  assert.deepEqual(shared.snapshot.observations.policy.provenance.previousProvenance, { sourceRef: 'fixture-policy' });
});

test('repository name case does not change the result', t => {
  const disabledRepo = DISABLED_REPO.toUpperCase();
  const { rootDir, job } = setup(t, disabledRepo);
  assert.equal(job.remediationPlan.currentRound, 0);
  assert.equal(claim(rootDir).job.remediationPlan.currentRound, 1);

  const loadDisabledPolicy = t.mock.fn(policy);
  assert.equal(isMergeDisabledForJobRepository({
    rootDir, repo: disabledRepo, prNumber: job.prNumber, domainId: 'code-pr', loadPolicyImpl: loadDisabledPolicy,
  }), true);
  assert.equal(loadDisabledPolicy.mock.callCount(), 1);

  const mergeRepo = 'Example-Org/MERGE-repo';
  const { rootDir: mergeRootDir, job: mergeJob } = setup(t, mergeRepo);
  const loadPolicyImpl = t.mock.fn(policy);
  assert.equal(isMergeDisabledForJobRepository({
    rootDir: mergeRootDir, repo: mergeRepo, prNumber: mergeJob.prNumber, domainId: 'code-pr', loadPolicyImpl,
  }), false);
  assert.equal(loadPolicyImpl.mock.callCount(), 1);
});

test('an unreadable policy leaves single review unchanged', t => {
  const { rootDir, job } = setup(t, DISABLED_REPO);
  assert.equal(isMergeDisabledForJobRepository({ rootDir, repo: DISABLED_REPO, prNumber: job.prNumber,
    domainId: 'code-pr',
    loadPolicyImpl: () => { throw new Error('unreadable'); } }), false);
});
