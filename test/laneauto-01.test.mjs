import './helpers/rate-limit-state-isolation.mjs';
import { requestCloserSuccessor, readCloserSuccessor, settleCloserSuccessor } from '../src/ama/closer-successor.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handoffFinalFixAll, finalFixAllQueueOwner } from '../src/ama/final-fix-all.mjs';
import { maybeDispatchAmaClosureFor } from '../src/ama-closure-orchestration.mjs';
import { claimNextFollowUpJob, createFollowUpJob, getFollowUpJobDir, listFollowUpJobsInDir, writeFollowUpJob } from '../src/follow-up-jobs.mjs';
import { remediationCloseout, closeoutRereview } from '../src/remediation-closeout.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';
import { acquireAmaCloserLease, updateAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { tryAcquireCloserIntentLock } from '../src/ama/pre-receipt-intent.mjs';
import { DEFERRED_SOURCE_HOLD, startDeferredSourceCustody } from '../src/ama/deferred-source-custody.mjs';

const HEAD = 'a'.repeat(40), NEXT = 'b'.repeat(40), AT = '2026-01-01T00:00:00.000Z';
const BODY = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- Synthetic finding\n\n## Verdict\nComment only';
const CLEAN = BODY.replace('Synthetic finding', 'None.');
const quiet = { log() {}, warn() {}, error() {} };
function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'laneauto-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let body = BODY, head = HEAD, reads = 0;
  const effects = [];
  const identity = { rootDir, repo: 'fixture/repo', prNumber: 5, headSha: HEAD, now: AT };
  const execFileImpl = async (_bin, args) => {
    reads++;
    return { stdout: JSON.stringify(args[0] === 'api' ? [[]] : {
      state: 'OPEN', headRefOid: head, headRefName: 'synthetic-branch', baseRefName: 'main',
      title: '[codex] Synthetic change', reviews: [{ body }], comments: [],
    }) };
  };
  const args = { rootDir, repoPath: identity.repo, prNumber: 5, currentRevisionRef: HEAD,
    reviewStateRow: { repo: identity.repo, pr_number: 5, pr_state: 'open', review_status: 'posted',
      reviewer: 'codex', reviewer_head_sha: HEAD, review_body: body, posted_at: AT },
    dispatchJob: { remediationStopCode: 'max-rounds-reached' }, labelNames: [],
    candidate: { headSha: HEAD, title: '[codex] Synthetic change', prState: 'OPEN',
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
    now: () => Date.parse(AT), logger: quiet, env: { ...process.env, HQ_ROOT: rootDir },
    loadConfigImpl: () => ({ getMergeAuthorityConfig: () => ({ enabled: true }) }),
    fetchLatestHeadReviewBodiesImpl: async () => [body], fetchMergedProtectiveDependentsImpl: async () => [],
    handoffFinalFixAllImpl: params => handoffFinalFixAll({ ...params, execFileImpl }),
    requestEligibleHammerWakeImpl: () => ({ requested: false }),
    observeClosureWaitImpl: async () => ({ exhausted: true, retryAfterMs: 30_000 }),
    runDaemonCleanMergeAttemptImpl: async () => { effects.push('daemon'); return { disposition: 'merged', merged: true }; },
    maybeDispatchAmaCloserImpl: async () => { effects.push('closer'); return { dispatched: true, reason: 'dispatched' }; },
  };
  return { rootDir, args, identity, effects, execFileImpl, reads: () => reads,
    review: (nextBody, nextHead = HEAD) => {
      body = nextBody; head = nextHead;
      args.candidate.headSha = nextHead; args.currentRevisionRef = nextHead;
      Object.assign(args.reviewStateRow, { reviewer_head_sha: nextHead, review_body: body });
    } };
}
function finish(f, job, outputHead = NEXT) {
  const bucket = job.status === 'in_progress' ? 'inProgress' : 'pending';
  const old = join(getFollowUpJobDir(f.rootDir, bucket), `${job.jobId}.json`);
  const completed = { ...job, status: 'completed',
    completion: { workerPushedHeadSha: outputHead, finalRemediationPush: outputHead !== job.revisionRef,
      finalRoundOutcome: { completed: true },
      workerPushProof: { method: 'git-cherry-replay', workerCommits: 1, producedAttestationId: 'lha_fixture' } },
    reReview: { requested: false, nextAction: { head: outputHead, action: 'hammer', actor: 'hammer' } } };
  writeFileSync(old, JSON.stringify(completed));
  const dir = getFollowUpJobDir(f.rootDir, 'completed');
  mkdirSync(dir, { recursive: true });
  renameSync(old, join(dir, `${job.jobId}.json`));
  return completed;
}

test('final-round non-blocking review enqueues one runnable fix-all and fences every closer', async t => {
  const f = fixture(t);
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, 'final-fix-all-builder-remediation');
  assert.equal(result.nextAction.actor, 'remediator');
  assert.equal(result.nextAction.reason, 'final-fix-all');
  assert.deepEqual(f.effects, []);
  const [{ job }] = listFollowUpJobsInDir(f.rootDir, 'pending');
  assert.equal(job.reviewBody, BODY);
  assert.equal(job.closureHandoff.review, 'closeout');
  assert.equal(job.builderTag, 'codex');
  assert.equal(job.finalRound, undefined);
  assert.equal(job.remediationPlan.maxRounds, 1);
  const prompt = buildRemediationPrompt(job, { template: 'Synthetic template.', remediationReplyPath: join(f.rootDir, 'reply.json') });
  assert.match(prompt, /fix every finding/);
  assert.match(prompt, /fix this PR's own red checks/);
  assert.match(prompt, /Record each advisory fix under `nonBlocking\[\]` with the exact title from the review/);
  assert.match(prompt, /exact-head closer validation against the original findings, source preservation and required CI, with no further automatic review/);
  assert.match(prompt, /reReview.requested = false/);
  assert.match(prompt, /reReview.reason = null/);
  assert.match(prompt, /## Comment-only final round \(authoritative\)/);
  assert.doesNotMatch(prompt, /only a fresh adversarial pass can replace it/);
  assert.doesNotMatch(prompt, /Request a fresh full adversarial review/);
  // The pending receipt survives the ordinary liveness grace.
  f.args.now = () => Date.parse(AT) + 60 * 60 * 1000;
  const again = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(again.nextAction.actor, 'remediator');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
  assert.deepEqual(f.effects, []);
  const claimed = claimNextFollowUpJob({ rootDir: f.rootDir, claimedAt: AT });
  assert.equal(claimed.job.jobId, job.jobId);
  assert.equal(claimed.job.remediationPlan.currentRound, 1);
  assert.equal(finalFixAllQueueOwner(f.rootDir, f.identity).jobId, job.jobId);
});

test('fix-all closeout normalizes source, review, publication and CI SHA case', t => {
  const f = fixture(t);
  const job = { repo: f.identity.repo, prNumber: 5, revisionRef: HEAD.toUpperCase(), reviewBody: BODY,
    closureHandoff: { reason: 'final-fix-all', headSha: HEAD, review: 'closeout' },
    remediationPlan: { currentRound: 1, maxRounds: 1 } };
  const snapshot = deriveNextActionSnapshot({ observations: {
    leases: { closer: null }, launches: { closer: null }, policy: { autonomousMergeExecutionEnabled: true },
    reviews: { state: 'complete', value: { verdict: 'comment-only', headSha: HEAD.toUpperCase(),
      blockingFindingState: 'known', blockingFindingCount: 0,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 1 } },
  } });
  const closeout = remediationCloseout({ rootDir: f.rootDir, job, snapshot, completedAt: AT,
    headSha: NEXT.toUpperCase(), workerPushedHeadSha: NEXT, ciGate: { state: 'green', headSha: NEXT.toUpperCase() } });
  assert.deepEqual(closeout.snapshot.observations.remediation.value.finalPush, { headSha: NEXT, suppressed: true });
  assert.equal(closeoutRereview(closeout).requested, false);
  assert.equal(closeout.decision.action, 'hammer');

  const unchanged = remediationCloseout({ rootDir: f.rootDir,
    job: { ...job, closureHandoff: { reason: 'conflict-primary-unproven', review: 'full' } },
    snapshot, completedAt: AT, headSha: HEAD, workerPushedHeadSha: HEAD.toUpperCase(),
    ciGate: { state: 'green', headSha: HEAD } });
  assert.equal(unchanged.snapshot.observations.remediation.value.fullReviewRequired, undefined);
});

for (const checks of ['green', 'pending', 'failed']) test(`fix-all publication hands off exact-head closeout with ${checks} checks`, async t => {
  const f = fixture(t);
  await handoffFinalFixAll({ ...f.identity, reviewBody: BODY, execFileImpl: f.execFileImpl });
  const claimed = claimNextFollowUpJob({ rootDir: f.rootDir, claimedAt: AT });
  const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#5', head: HEAD, observedAt: AT,
    observations: { leases: { closer: null }, launches: { closer: null },
      policy: { autonomousMergeExecutionEnabled: true } } });
  const closeout = remediationCloseout({ rootDir: f.rootDir, job: claimed.job, snapshot,
    completedAt: AT, headSha: NEXT, workerPushedHeadSha: NEXT,
    lifecycle: { prState: 'OPEN', headSha: NEXT, mergeable: 'MERGEABLE' }, ciGate: { state: checks, headSha: NEXT } });
  assert.equal(closeout.snapshot.observations.remediation.value.fullReviewRequired, undefined);
  assert.deepEqual(closeout.snapshot.observations.remediation.value.finalPush, { headSha: NEXT, suppressed: true });
  assert.equal(closeoutRereview(closeout, 'Worker requested a fresh pass').requested, false);
  assert.equal(closeout.decision.action, checks === 'pending' ? 'wait-for-CI' : 'hammer');
  const observed = closeout.snapshot.observations.reviews.value;
  assert.equal(observed.headSha, HEAD);
  assert.equal(observed.nonBlockingFindingCount, 1);
});

test('fix-all closeout does not carry an unknown or blocking source verdict, wrong source or wrong publication', t => {
  const f = fixture(t);
  const job = { repo: f.identity.repo, prNumber: 5, revisionRef: HEAD, reviewBody: BODY,
    closureHandoff: { reason: 'final-fix-all', headSha: HEAD, review: 'closeout' },
    remediationPlan: { currentRound: 1, maxRounds: 1 } };
  const decide = (job, workerPushedHeadSha = NEXT) => remediationCloseout({ rootDir: f.rootDir, job,
    completedAt: AT, headSha: NEXT, workerPushedHeadSha, ciGate: { state: 'green', headSha: NEXT } });
  for (const reviewBody of ['Review unreadable', BODY.replace('- None.', '- Blocking finding'),
    BODY.replace('Comment only', 'Request changes')]) {
    const result = decide({ ...job, reviewBody });
    assert.equal(result.snapshot.observations.remediation.value.finalPush, undefined);
    assert.equal(result.decision.action, 'review');
  }
  for (const result of [decide(job, HEAD), decide({ ...job, closureHandoff: { ...job.closureHandoff, headSha: NEXT } })]) {
    assert.equal(result.snapshot.observations.remediation.value.finalPush, undefined);
    assert.equal(result.decision.action, 'review');
  }
  const unreadable = remediationCloseout({ rootDir: f.rootDir, job, completedAt: AT,
    headSha: NEXT, workerPushedHeadSha: NEXT, ciGate: { state: 'green', headSha: NEXT },
    snapshot: deriveNextActionSnapshot({ observations: { policy: { autonomousMergeExecutionEnabled: true },
      leases: { closer: null }, launches: { closer: null },
      reviews: { state: 'error', value: { verdict: 'comment-only', headSha: HEAD,
        blockingFindingState: 'known', blockingFindingCount: 0, nonBlockingFindingState: 'known' } },
    } }) });
  assert.equal(unreadable.snapshot.observations.remediation.value.finalPush, undefined);
  assert.equal(unreadable.decision.reason, 'reviews-unknown');
});

for (const clean of [true, false]) test(`newer exact-head review ${clean ? 'merges clean through daemon' : 'keeps new findings with the closer'}`, async t => {
  const f = fixture(t);
  await maybeDispatchAmaClosureFor(f.args);
  const [{ job }] = listFollowUpJobsInDir(f.rootDir, 'pending');
  finish(f, job);
  f.review(clean ? CLEAN : BODY, NEXT);
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.deepEqual(f.effects, [clean ? 'daemon' : 'closer']);
  assert.notEqual(result.nextAction?.reason, 'suppressed-final-push');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
});

test('terminal receipt deduplicates a review edit at the same head without remote reads', async t => {
  const f = fixture(t);
  await handoffFinalFixAll({ ...f.identity, reviewBody: BODY, execFileImpl: f.execFileImpl });
  const [{ job }] = listFollowUpJobsInDir(f.rootDir, 'pending');
  finish(f, job, HEAD);
  const result = await handoffFinalFixAll({ ...f.identity, reviewBody: BODY + '\nEdited.',
    execFileImpl: () => assert.fail('durable receipt must precede remote reads') });
  assert.equal(result.action, 'fallback');
});

test('archived stopped fix-all receipt falls back without remote reads or another enqueue', async t => {
  const f = fixture(t);
  await handoffFinalFixAll({ ...f.identity, reviewBody: BODY, execFileImpl: f.execFileImpl });
  const [{ job }] = listFollowUpJobsInDir(f.rootDir, 'pending');
  const pendingPath = join(getFollowUpJobDir(f.rootDir, 'pending'), `${job.jobId}.json`);
  writeFileSync(pendingPath, JSON.stringify({ ...job, status: 'stopped', stoppedAt: AT }));
  const archiveDir = join(getFollowUpJobDir(f.rootDir, 'stoppedArchived'), '2026-01');
  mkdirSync(archiveDir, { recursive: true });
  renameSync(pendingPath, join(archiveDir, `${job.jobId}.json`));
  const result = await handoffFinalFixAll({ ...f.identity, reviewBody: BODY + '\nEdited.',
    execFileImpl: () => assert.fail('archived receipt must precede remote reads'),
    createJobImpl: () => assert.fail('archived receipt must prevent another enqueue') });
  assert.deepEqual(result, { action: 'fallback' });
  assert.equal(finalFixAllQueueOwner(f.rootDir, f.identity), null);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
});

test('live closer and PR dispatch lock each prevent fix-all enqueue', async t => {
  const f = fixture(t);
  const release = tryAcquireCloserIntentLock(f.rootDir, f.identity);
  assert.equal((await handoffFinalFixAll({ ...f.identity, reviewBody: BODY })).reason, 'final-fix-all-owner-busy');
  release();
  acquireAmaCloserLease({ ...f.identity, watcherPid: process.pid });
  updateAmaCloserLease({ ...f.identity, status: 'dispatched', lrqId: 'synthetic-lrq' });
  const held = await handoffFinalFixAll({ ...f.identity, reviewBody: BODY });
  assert.equal(held.reason, 'final-fix-all-existing-owner');
  assert.equal(f.reads(), 0);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
});

test('existing remediation owner prevents another enqueue', async t => {
  const f = fixture(t);
  createFollowUpJob({ rootDir: f.rootDir, repo: f.identity.repo, prNumber: 5, revisionRef: HEAD,
    branch: 'synthetic-branch', reviewBody: BODY, reviewPostedAt: AT });
  const result = await handoffFinalFixAll({ ...f.identity, reviewBody: BODY });
  assert.equal(result.reason, 'final-fix-all-existing-owner');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
});

test('blocking final review preserves existing closure routing', async t => {
  const f = fixture(t);
  f.review(BODY.replace('- None.', '- [P1] Synthetic blocker').replace('Comment only', 'Request changes'));
  f.args.handoffFinalFixAllImpl = () => assert.fail('blocking review cannot enter fix-all lane');
  await maybeDispatchAmaClosureFor(f.args);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
  assert.ok(!f.effects.includes('daemon'));
});


test('concurrent enqueue attempts and review edits keep one source-head receipt', async t => {
  const f = fixture(t);
  const results = await Promise.all([
    handoffFinalFixAll({ ...f.identity, reviewBody: BODY, execFileImpl: f.execFileImpl }),
    handoffFinalFixAll({ ...f.identity, reviewBody: BODY + '\nEdited.', execFileImpl: f.execFileImpl }),
  ]);
  assert.equal(results.filter(result => result.remediation).length, 1);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
});

test('a moved or closed live head cannot enqueue the stale review', async t => {
  const f = fixture(t);
  f.review(BODY, NEXT);
  const result = await handoffFinalFixAll({ ...f.identity, reviewBody: BODY, execFileImpl: f.execFileImpl });
  assert.equal(result.action, 'none');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
});

for (const mode of ['not-final', 'disabled', 'stale-review', 'conflict', 'dirty']) test(`fix-all preserves ${mode} routing`, async t => {
  const f = fixture(t);
  if (mode === 'not-final') f.args.dispatchJob = {};
  if (mode === 'disabled') f.args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ enabled: true, autonomousMergeExecutionEnabled: false }) });
  if (mode === 'stale-review') f.args.candidate.headSha = NEXT;
  if (mode === 'conflict') { f.args.candidate.mergeable = 'CONFLICTING'; f.args.candidate.mergeStateStatus = 'DIRTY'; }
  if (mode === 'dirty') f.args.candidate.mergeStateStatus = 'DIRTY';
  f.args.handoffFinalFixAllImpl = () => assert.fail('ineligible review cannot enter fix-all');
  await maybeDispatchAmaClosureFor(f.args);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
});


test('the one-round work order preserves critical risk classification', async t => {
  const f = fixture(t);
  await handoffFinalFixAll({ ...f.identity, reviewBody: BODY, riskClass: 'critical', execFileImpl: f.execFileImpl });
  const [{ job }] = listFollowUpJobsInDir(f.rootDir, 'pending');
  assert.equal(job.riskClass, 'critical');
  assert.equal(job.remediationPlan.maxRounds, 1);
  const claimed = claimNextFollowUpJob({ rootDir: f.rootDir, claimedAt: AT });
  assert.equal(claimed.job.riskClass, 'critical');
  assert.equal(claimed.job.remediationPlan.maxRounds, 1);
});

test('final findings with the PR own red checks select builder fix-all', async t => {
  const f = fixture(t);
  f.args.candidate.statusCheckRollup[0].conclusion = 'FAILURE';
  await maybeDispatchAmaClosureFor(f.args);
  const [{ job }] = listFollowUpJobsInDir(f.rootDir, 'pending');
  assert.equal(job.closureHandoff.reason, 'final-fix-all');
  assert.deepEqual(f.effects, []);
});


test('remediation queued during live metadata reads wins the handoff', async t => {
  const f = fixture(t);
  let appeared = false;
  const result = await handoffFinalFixAll({ ...f.identity, reviewBody: BODY,
    execFileImpl: async (...args) => {
      if (!appeared) {
        appeared = true;
        createFollowUpJob({ rootDir: f.rootDir, repo: f.identity.repo, prNumber: 5, revisionRef: HEAD,
          branch: 'synthetic-branch', reviewBody: BODY, reviewPostedAt: AT });
      }
      return f.execFileImpl(...args);
    } });
  assert.equal(result.reason, 'final-fix-all-existing-owner');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
});


test('the 1-of-1 non-blocking cap selects hammer even with a 1-of-2 general budget', async t => {
  const f = fixture(t);
  f.args.dispatchJob = null;
  f.args.resolveReviewCycleExhaustionImpl = () => ({ reviewCycleExhausted: false });
  const { job, jobPath } = createFollowUpJob({ ...f.identity, revisionRef: HEAD,
    branch: 'synthetic-branch', reviewBody: BODY, reviewPostedAt: AT });
  writeFollowUpJob(jobPath, { ...job, nonBlockingRoundsBefore: 1, nonBlockingMaxRounds: 1,
    remediationPlan: { ...job.remediationPlan, currentRound: 1, maxRounds: 2 } });
  const stopped = claimNextFollowUpJob({ rootDir: f.rootDir, claimedAt: AT, returnStopped: true });
  assert.equal(stopped.finalCapResult.successorState, 'successor-pending');
  const first = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(first.reason, 'successor-enrolled', JSON.stringify(first));
  assert.equal(first.nextAction.row, 'R14-findings');
  assert.equal(first.nextAction.actor, 'hammer');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
  await maybeDispatchAmaClosureFor(f.args);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
  assert.equal(readCloserSuccessor(f.rootDir, f.identity).status, 'successor-enrolled');
  assert.deepEqual(f.effects, [], 'no competing closer or daemon merge');
});

for (const alreadyRefused of [false, true]) test(`the remediator takes a ${alreadyRefused ? 'previously refused' : 'pending'} cap successor`, async t => {
  const f = fixture(t), recoveries = [];
  f.args.dispatchJob = null;
  f.args.resolveReviewCycleExhaustionImpl = () => ({ reviewCycleExhausted: false });
  // The receipt can survive without its corresponding cap-stop evidence.
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap',
    refusingReasons: ['remediation-rounds-exhausted'] });
  if (alreadyRefused) {
    const legacy = await settleCloserSuccessor({ ...f.identity, admitted: false, observeWaitImpl: async () => {} });
    assert.equal(legacy.status, 'needs-closer');
  }
  f.args.handoffFinalFixAllImpl = () => assert.fail('the selected remediator owns this dispatch');
  f.args.observeClosureWaitImpl = async input => {
    assert.notEqual(input.waitClass, 'closer-successor');
    return {};
  };
  f.args.recreateMissingRemediationJobImpl = async ({ headSha }) => {
    recoveries.push(headSha);
    return { recreated: true };
  };
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, 'active-remediation-job');
  assert.equal(result.nextAction.row, 'R14-findings');
  assert.equal(result.nextAction.action, 'remediate');
  assert.equal(result.nextAction.actor, 'remediator');
  assert.equal(result.nextAction.queue.intent, 'dispatch');
  assert.deepEqual(recoveries, [HEAD]);
  const receipt = readCloserSuccessor(f.rootDir, f.identity);
  assert.equal(receipt.status, 'decision-owned');
  assert.equal(receipt.owner, 'remediator');
  assert.equal(receipt.nextAction.decisionKey, result.nextAction.decisionKey);
  assert.deepEqual(f.effects, []);
});

for (const enabled of [true, false]) test(`a merge-disabled repository records operator custody (AMA enabled: ${enabled})`, async t => {
  const f = fixture(t);
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap' });
  if (!enabled) await settleCloserSuccessor({ ...f.identity, enabled: false, observeWaitImpl: async () => {} });
  f.args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ enabled, disabledRepositories: [f.identity.repo] }) });
  f.args.fetchLatestHeadReviewBodiesImpl = () => assert.fail('repository merge fence precedes closure work');
  f.args.handoffFinalFixAllImpl = () => assert.fail('repository merge fence');
  f.args.recreateMissingRemediationJobImpl = () => assert.fail('repository merge fence');
  f.args.observeClosureWaitImpl = () => assert.fail('operator custody ends successor paging');
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.dispatched, false);
  assert.equal(result.skipMergeAgent, true);
  assert.equal(result.reason, 'merge-disabled-for-repository');
  assert.equal(result.closureOwner.actor, 'operator');
  assert.equal(result.nextAction.action, 'operator-hold');
  assert.equal(result.nextAction.row, 'R02-hold');
  const receipt = readCloserSuccessor(f.rootDir, f.identity);
  assert.equal(receipt.status, 'decision-owned');
  assert.equal(receipt.reason, 'merge-disabled-for-repository');
  assert.equal(receipt.owner, 'operator');
  assert.deepEqual(receipt.nextAction, result.nextAction);
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 0);
  assert.deepEqual(f.effects, []);
});

for (const enabled of [true, false]) test(`merge-disabled successor surfaces retained source custody (AMA enabled: ${enabled})`, async t => {
  const f = fixture(t), notices = [];
  const hqRoot = join(f.rootDir, 'hq');
  f.args.env.HQ_ROOT = hqRoot;
  const launchRequestId = 'lrq_retained';
  assert.ok(startDeferredSourceCustody({
    env: { HAM_HQ_ROOT: hqRoot, HAM_REPO: f.identity.repo, HAM_PR_NUMBER: String(f.identity.prNumber),
      HAM_CLOSE_VALIDATION_REMOTE_HEAD: HEAD },
    launchRequestId, sourceHead: HEAD, clean: false,
  }));
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap' });
  f.args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ enabled, disabledRepositories: [f.identity.repo] }) });
  f.args.fetchLatestHeadReviewBodiesImpl = () => assert.fail('repository merge fence precedes closure work');
  f.args.handoffFinalFixAllImpl = () => assert.fail('repository merge fence');
  f.args.observeClosureWaitImpl = async input => { notices.push(input); return {}; };
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, DEFERRED_SOURCE_HOLD);
  assert.equal(result.needsOperator, true);
  assert.equal(result.launchRequestId, launchRequestId);
  assert.match(result.decisionCommand, /keep-custody/);
  assert.equal(result.nextAction.reason, 'merge-disabled-for-repository');
  assert.equal(result.skipMergeAgent, true);
  assert.equal(readCloserSuccessor(f.rootDir, f.identity).status, 'decision-owned');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].waitClass, DEFERRED_SOURCE_HOLD);
  assert.match(notices[0].reason, /discard-remediation/);
  assert.deepEqual(f.effects, []);
});

test('repository merge disable owns a receipt enrolled after the early policy check', async t => {
  const f = fixture(t);
  f.args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ enabled: true, disabledRepositories: [f.identity.repo] }) });
  f.args.resolveReviewCycleExhaustionImpl = () => {
    requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap' });
    return { reviewCycleExhausted: false };
  };
  f.args.handoffFinalFixAllImpl = () => assert.fail('repository merge fence');
  f.args.observeClosureWaitImpl = () => assert.fail('operator custody ends successor paging');
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, 'merge-disabled-for-repository');
  assert.equal(result.nextAction.action, 'operator-hold');
  assert.equal(readCloserSuccessor(f.rootDir, f.identity).status, 'decision-owned');
  assert.deepEqual(f.effects, []);
});

for (const holdReason of ['hold-label', 'draft']) {
  test(`repository merge disable takes precedence over ${holdReason}`, () => {
    const decide = mergeDisabledForRepository => nextAction(deriveNextActionSnapshot({
      subjectKey: 'fixture/repo#5', head: HEAD, observedAt: AT,
      observations: {
        pr: { headSha: HEAD, state: 'OPEN', isDraft: holdReason === 'draft' },
        controls: { labels: holdReason === 'hold-label' ? [{ name: 'do-not-merge', actorKind: 'human' }] : [] },
        policy: { mergeDisabledForRepository },
      },
    }));
    const ordinary = decide(false);
    assert.equal(ordinary.reason, holdReason);
    const disabled = decide(true);
    assert.equal(disabled.reason, 'merge-disabled-for-repository');
    assert.equal(disabled.action, 'operator-hold');
    assert.notEqual(disabled.decisionKey, ordinary.decisionKey);
  });
}

test('watcher persists and alerts a refused successor instead of losing the pre-claim cap handoff', async t => {
  const f = fixture(t), alerts = [];
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap' });
  const handoff = f.args.handoffFinalFixAllImpl;
  f.args.handoffFinalFixAllImpl = async () => ({ action: 'hold', reason: 'final-fix-all-owner-busy' });
  f.args.observeClosureWaitImpl = async input => { alerts.push(input); return {}; };
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, 'needs-closer');
  assert.equal(readCloserSuccessor(f.rootDir, f.identity).status, 'needs-closer');
  assert.equal(alerts.some(input => input.waitClass === 'closer-successor' && input.immediate), true);
  assert.deepEqual(f.effects, []);
  f.args.handoffFinalFixAllImpl = handoff;
  assert.equal((await maybeDispatchAmaClosureFor(f.args)).reason, 'successor-enrolled');
  assert.equal(listFollowUpJobsInDir(f.rootDir, 'pending').length, 1);
});


test('CLOSERCONFLICT-01: a pending successor routes a conflicting PR to the closer', async t => {
  const f = fixture(t);
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'closer-ended-without-merge' });
  f.args.candidate = { ...f.args.candidate, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' };
  f.args.handoffFinalFixAllImpl = async () => assert.fail('findings successor cannot own a conflict');
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.dispatched, true, JSON.stringify(result));
  assert.deepEqual(f.effects, ['closer']);
});

test('disabled AMA still records and alerts a pending cap successor refusal', async t => {
  const f = fixture(t), alerts = [];
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap' });
  f.args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ enabled: false }) });
  f.args.observeClosureWaitImpl = async input => { alerts.push(input); return {}; };
  const result = await maybeDispatchAmaClosureFor(f.args);
  assert.equal(result.reason, 'needs-closer');
  assert.equal(readCloserSuccessor(f.rootDir, f.identity).reason, 'successor-path-disabled');
  assert.equal(alerts.length, 1);
  assert.deepEqual(f.effects, []);
});

for (const strictMode of [true, false]) test(`spent successor fallback respects strict exact-head scope (strict=${strictMode})`, async t => {
  const f = fixture(t);
  requestCloserSuccessor({ ...f.identity, reviewBody: BODY, source: 'follow-up-pre-claim-cap' });
  // Failed CI keeps both modes on the hammer route, isolating fallback policy.
  f.args.candidate.statusCheckRollup[0].conclusion = 'FAILURE';
  f.args.loadConfigImpl = () => ({ getMergeAuthorityConfig: () => ({ enabled: true, strictMode }) });
  f.args.handoffFinalFixAllImpl = async () => ({ action: 'fallback', reason: 'final-fix-all-spent' });
  const result = await maybeDispatchAmaClosureFor(f.args);
  if (strictMode) {
    assert.deepEqual(f.effects, ['closer']);
    assert.equal(result.nextAction.action, 'hammer');
  } else {
    assert.deepEqual(f.effects, []);
    assert.equal(result.reason, 'needs-closer');
    assert.equal(readCloserSuccessor(f.rootDir, f.identity).reason, 'final-fix-all-spent');
  }
});
