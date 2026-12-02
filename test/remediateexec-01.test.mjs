import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildFollowUpJob, writeFollowUpJob, readFollowUpJob, claimNextFollowUpJob } from '../src/follow-up-jobs.mjs';
import { recoverEndedRemediationRound } from '../src/remediation-ended-round-recovery.mjs';
import { deriveNextActionSnapshot, nextAction } from '../src/pr-next-action.mjs';
import { closureOwnerShadowEvidence } from '../src/pr-next-action-consumer.mjs';
import { requestEligibleHammerWake } from '../src/hammer-wake.mjs';
import { classifyClosureOwnership } from '../src/merge-agent-rescue-classifier.mjs';
import { publishRemediation } from '../src/remediation-publication.mjs';
import { completeWorkerPublishedHead } from '../src/remediation-published-head.mjs';
import { acquireAmaCloserLease } from '../src/ama/closer-lease.mjs';
import { recoveryDigest } from '../src/comment-only-recovery-record.mjs';
import { remediationBudgetHandoffAllowed } from '../src/remediation-round-recovery.mjs';
import * as remediationScope from '../src/remediation-scope.mjs';

const HEAD = 'a'.repeat(40), AT = '2026-01-01T00:00:00.000Z', NOW = '2026-01-01T00:10:00.000Z';
const BODY = '## Blocking issues\n- **Incorrect result**\n  - **Problem:** incorrect result.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nRequest changes\n';
const quiet = { log() {}, warn() {} };
test('absent job cannot authorize budget handoff', () => {
  assert.equal(remediationBudgetHandoffAllowed(null), false);
});
function fixture(t, overrides = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'remediateexec-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const job = { ...buildFollowUpJob({ repo: 'fixture/repo', prNumber: 42, branch: 'topic',
    revisionRef: HEAD, reviewerModel: 'codex', reviewBody: BODY, reviewPostedAt: AT }),
  status: 'stopped', stoppedAt: AT, remediationWorker: { state: 'completed' }, ...overrides };
  job.remediationPlan = { ...job.remediationPlan, currentRound: 1, maxRounds: 3,
    rounds: [{ round: 1, state: 'stopped' }], stop: { code: 'committed-unpublished' },
    ...overrides.remediationPlan };
  const jobPath = join(rootDir, 'data/follow-up-jobs', job.status, `${job.jobId}.json`);
  writeFollowUpJob(jobPath, job);
  const options = { rootDir, repo: job.repo, prNumber: job.prNumber, headSha: job.revisionRef, now: NOW };
  return { rootDir, job, jobPath, options };
}

for (const [status, code] of [['stopped', 'committed-unpublished'], ['stopped', 'no-progress'],
  ['stopped', 'stale-heartbeat'], ['stopped', 'worker-timeout'], ['failed', 'worker-failure'],
  ['failed', 'artifact-empty-completion'], ['failed', 'artifact-missing-completion'],
  ['failed', 'invalid-remediation-reply'], ['failed', 'hq-dispatch-failed'],
  ['failed', 'hq-dispatch-transient-budget-exhausted']]) {
  test(`ended ${status}:${code} queues the next bounded round exactly once`, async t => {
    const f = fixture(t, { status, failure: { code },
      remediationPlan: { stop: status === 'failed' ? null : { code } } });
    const first = await recoverEndedRemediationRound(f.options);
    assert.equal(first.recreated, true, JSON.stringify(first));
    assert.equal(first.previousStopCode, code);
    const pending = readFollowUpJob(first.jobPath);
    assert.equal(pending.remediationJobMissingRecovery.previousStopCode, code);
    assert.ok(pending.remediationPlan.nextAction.reason.endsWith(`(stop was ${code}).`));
    assert.equal(pending.remediationPlan.currentRound, 1);
    assert.equal(pending.remediationPlan.maxRounds, 3);
    assert.equal(pending.remediationPlan.nextAction.round, 2);
    assert.equal(pending.remediationPlan.nextAction.operatorOverride, false);
    assert.equal(pending.remediationPlan.retryAfter, '2026-01-01T00:05:00.000Z');
    assert.equal((await recoverEndedRemediationRound(f.options)).recreated, false);
    const claim = claimNextFollowUpJob({ rootDir: f.rootDir, claimedAt: NOW, claimedBy: 'fixture',
      requiredModel: 'codex', routingResolver: () => ({ workerClass: 'codex' }) });
    assert.ok(claim, 'normal consumer claims the recovered job');
    assert.equal(claim.job.remediationPlan.currentRound, 2);
  });
}

test('failed round audit preserves an explicit stop code before the failure code', async t => {
  const f = fixture(t, { status: 'failed', failure: { code: 'worker-timeout' },
    remediationPlan: { stop: { code: ' stale-heartbeat ' } } });
  const result = await recoverEndedRemediationRound(f.options);
  assert.equal(result.recreated, true);
  assert.equal(result.previousStopCode, 'stale-heartbeat');
  const pending = readFollowUpJob(result.jobPath);
  assert.equal(pending.remediationJobMissingRecovery.previousStopCode, 'stale-heartbeat');
  assert.ok(pending.remediationPlan.nextAction.reason.endsWith('(stop was stale-heartbeat).'));
});

for (const [label, reviewBody, reason] of [
  ['missing', undefined, 'review-body-missing'],
  ['null', null, 'review-body-missing'],
  ['empty', '', 'review-body-missing'],
  ['whitespace', ' \n\t ', 'review-body-missing'],
  ['clean', '## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nApproved\n',
    'review-settled-clean'],
]) test(`ended round with ${label} review reports its refusal without changing the job`, async t => {
  const f = fixture(t, { reviewBody });
  const before = readFollowUpJob(f.jobPath);
  const result = await recoverEndedRemediationRound({ ...f.options,
    publicationEnv: {},
    execFileImpl: () => assert.fail('refused review must not invoke git'),
    publishImpl: () => assert.fail('refused review must not publish') });
  assert.deepEqual(result, { recreated: false, reason, jobId: f.job.jobId });
  assert.deepEqual(readFollowUpJob(f.jobPath), before);
});

test('a future backoff, moved head, exhausted round and explicit stop never redrive', async t => {
  for (const overrides of [
    { remediationPlan: { retryAfter: '2026-01-01T01:00:00.000Z' } },
    { remediationPlan: { currentRound: 3 } },
    { remediationPlan: { stop: { code: 'operator-stop' } } },
    { status: 'failed', failure: { code: 'branch-contamination' } },
    { status: 'failed', failure: { code: 'worker-failure', needsOperator: true } },
  ]) {
    const f = fixture(t, overrides);
    assert.equal((await recoverEndedRemediationRound(f.options)).recreated, false);
    assert.equal(readFollowUpJob(f.jobPath).status, f.job.status);
  }
  const f = fixture(t);
  assert.equal((await recoverEndedRemediationRound({ ...f.options, headSha: 'b'.repeat(40) })).recreated, false);
});

test('an older queued owner wins over the latest terminal record', async t => {
  const f = fixture(t);
  const active = { ...f.job, jobId: `${f.job.jobId}-older`, status: 'pending', stoppedAt: null,
    createdAt: '2025-12-31T23:00:00.000Z' };
  writeFollowUpJob(join(f.rootDir, 'data/follow-up-jobs/pending', `${active.jobId}.json`), active);
  assert.equal((await recoverEndedRemediationRound(f.options)).recreated, false);
  assert.equal(readFollowUpJob(f.jobPath).status, 'stopped');
});

test('missing initial follow-up is left to the reviewer reaper with its budget evidence', async t => {
  const f = fixture(t);
  rmSync(f.jobPath);
  const options = { ...f.options, missingJobInput: { repo: f.job.repo, prNumber: 42,
    branch: 'topic', baseBranch: 'main', revisionRef: HEAD, reviewerModel: 'codex',
    reviewPostedAt: AT, reviewBody: BODY, singleReview: { applied: true, basis: 'super-small' } } };
  const result = await recoverEndedRemediationRound(options);
  assert.equal(result.recreated, false);
  assert.equal(result.reason, 'no-prior-job');
  assert.equal(existsSync(f.jobPath), false);
});

test('a live closer lease prevents round recovery', async t => {
  const f = fixture(t);
  assert.equal(acquireAmaCloserLease({ rootDir: f.rootDir, repo: f.job.repo,
    prNumber: 42, headSha: HEAD, watcherPid: process.pid }).acquired, true);
  const result = await recoverEndedRemediationRound(f.options);
  assert.equal(result.recreated, false);
  assert.equal(result.reason, 'closer-owned');
});

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
const gitIn = work => (...args) => execFileSync('git', ['-C', work, ...args],
  { env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let retainedSeedRoot;
let retainedSeedHead;
test.after(() => {
  if (retainedSeedRoot) rmSync(retainedSeedRoot, { recursive: true, force: true });
});

function prepareRetainedSeed(makeGit = gitIn) {
  retainedSeedRoot = mkdtempSync(join(tmpdir(), 'remediateexec-seed-'));
  try {
    const work = join(retainedSeedRoot, 'worker'), remote = join(retainedSeedRoot, 'remote.git');
    mkdirSync(work);
    const git = makeGit(work);
    git('init', '-q', '--bare', '-b', 'main', remote);
    git('init', '-q', '-b', 'main');
    git('config', 'core.hooksPath', '/dev/null');
    writeFileSync(join(work, 'base.txt'), 'base\n');
    git('add', 'base.txt'); git('commit', '-qm', 'base');
    git('remote', 'add', 'origin', remote); git('push', '-q', 'origin', 'main');
    git('checkout', '-qb', 'topic');
    writeFileSync(join(work, 'feature.txt'), 'feature\n');
    git('add', 'feature.txt'); git('commit', '-qm', 'feature');
    git('push', '-q', 'origin', 'topic');
    const head = git('rev-parse', 'HEAD');
    writeFileSync(join(work, 'fix.txt'), 'fix\n');
    git('add', 'fix.txt');
    retainedSeedHead = head;
  } catch (error) {
    rmSync(retainedSeedRoot, { recursive: true, force: true });
    retainedSeedRoot = undefined;
    retainedSeedHead = undefined;
    throw error;
  }
}

test('partial retained seed setup removes its directory and clears readiness before retry', () => {
  for (const failAt of ['init', 'push -q origin topic', 'add fix.txt']) {
    let partialRoot;
    const failure = new Error(`synthetic seed failure at ${failAt}`);
    assert.throws(() => prepareRetainedSeed(work => {
      partialRoot = join(work, '..');
      return (...args) => {
        if (args[0] === failAt || args.join(' ') === failAt) throw failure;
        return HEAD;
      };
    }), error => error === failure);
    assert.equal(existsSync(partialRoot), false);
    assert.equal(retainedSeedRoot, undefined);
    assert.equal(retainedSeedHead, undefined);
  }
});

function retainedFixture(t) {
  const f = fixture(t);
  if (!retainedSeedHead) prepareRetainedSeed();
  // Each case gets independent worktree, index, refs and remote. Production
  // fetches and pushes run against the copies, including cases that drop refs.
  const work = join(f.rootDir, 'worker'), remote = join(f.rootDir, 'remote.git');
  cpSync(join(retainedSeedRoot, 'worker'), work, { recursive: true });
  cpSync(join(retainedSeedRoot, 'remote.git'), remote, { recursive: true });
  const git = gitIn(work);
  git('remote', 'set-url', 'origin', remote);
  git('commit', '-qm', `repair\n\nWorker-Job-Id: ${f.job.jobId}`);
  const head = retainedSeedHead;
  const local = git('rev-parse', 'HEAD');
  f.job.revisionRef = head;
  f.job.reviewBody = `## Blocking issues
- **Incorrect result**
  - **File:** \`fix.txt\`
  - **Lines:** 1
  - **Problem:** The expected output is missing.
  - **Why it matters:** The synthetic case returns an incomplete result.
  - **Recommended fix:** Record the expected output.

## Non-blocking issues
- None.

## Verdict
Request changes
`;
  f.job.remediationWorker = { state: 'completed', workspaceDir: work, spawnedAt: AT };
  f.job.remediationPlan.rounds[0].spawnedAt = AT;
  f.job.remediationPlan.rounds[0].startHeadSha = head;
  f.job.unpublishedWork = { commitSha: local, workspaceDir: work };
  writeFollowUpJob(f.jobPath, f.job);
  const execFileImpl = async (cmd, args, opts) => ({ stdout: cmd === 'gh'
    ? `${git('ls-remote', 'origin', 'refs/heads/topic').split('\t')[0]}\n`
    : execFileSync(cmd, args, { ...opts, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) });
  return { ...f, work, git, local, head,
    options: { ...f.options, headSha: head, execFileImpl, publicationEnv: gitEnv } };
}

test('watcher discovery requeues retained work without git or worker credentials', async t => {
  const f = retainedFixture(t);
  const result = await recoverEndedRemediationRound({ ...f.options, publicationEnv: null,
    execFileImpl: () => assert.fail('watcher recovery must not await network publication') });
  assert.equal(result.recreated, true);
  assert.deepEqual(readFollowUpJob(result.jobPath).unpublishedWork, f.job.unpublishedWork);
  assert.equal(f.git('ls-remote', 'origin', 'refs/heads/topic').split('\t')[0], f.head);
});

test('retained publication refuses a workspace owned by another uid before any git call', async t => {
  const f = retainedFixture(t);
  const result = await recoverEndedRemediationRound({ ...f.options,
    statImpl: () => ({ uid: process.getuid() + 1 }),
    execFileImpl: () => assert.fail('cross-user workspace must remain untouched') });
  assert.equal(result.recreated, true);
  assert.deepEqual(readFollowUpJob(result.jobPath).unpublishedWork, f.job.unpublishedWork);
});

for (const requeueRefused of [false, true])
test(`retained scope refusal preserves its follow-ups with requeue refused=${requeueRefused}`, async t => {
  const f = retainedFixture(t);
  const configPath = join(f.rootDir, 'config.yaml');
  // Before the reader exists, publication always enforces scope and the schema
  // does not declare this key.
  const config = { version: 1 };
  if (typeof remediationScope.remediationScopeEnforced === 'function') {
    config.roles = { adversarial: { remediation_scope_enforced: true } };
  }
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(join(f.work, 'unrelated.txt'), 'unrelated repair\n');
  f.git('add', 'unrelated.txt');
  f.git('commit', '-qm', `outside scope\n\nWorker-Job-Id: ${f.job.jobId}`);
  f.job.unpublishedWork.commitSha = f.git('rev-parse', 'HEAD');
  writeFollowUpJob(f.jobPath, f.job);
  const result = await recoverEndedRemediationRound({ ...f.options,
    publicationEnv: { ...gitEnv, AGENT_OS_CONFIG_PATH: configPath, AGENT_OS_ROOT: f.rootDir },
    ...(requeueRefused ? { requeueImpl: () => { throw new Error('synthetic requeue failure'); } } : {}),
    publishImpl: args => publishRemediation({ ...args, pushCommand: 'git' }) });
  assert.equal(result.recreated, !requeueRefused);
  assert.equal(result.reason, requeueRefused ? 'requeue-refused' : 'recreated');
  assert.deepEqual(result.followUps, ['unrelated.txt']);
  assert.equal(f.git('ls-remote', 'origin', 'refs/heads/topic').split('\t')[0], f.head);
  const persisted = readFollowUpJob(result.jobPath ?? f.jobPath);
  assert.deepEqual(persisted.unpublishedWork, { ...f.job.unpublishedWork, followUps: ['unrelated.txt'] });
  assert.equal(persisted.remediationPlan.currentRound, f.job.remediationPlan.currentRound);
  if (!requeueRefused) {
    assert.equal(persisted.status, 'pending');
    assert.equal(persisted.remediationPlan.nextAction.round, f.job.remediationPlan.currentRound + 1);
  }
});

for (const suppliedSnapshot of [true, false]) for (const missingBaseRef of [false, true])
test(`verified retained work completes without another round: suppliedSnapshot=${suppliedSnapshot}, missingBaseRef=${missingBaseRef}`, async t => {
  const f = retainedFixture(t);
  if (missingBaseRef) f.git('update-ref', '-d', 'refs/remotes/origin/main');
  let pushes = 0;
  let reviews = 0;
  const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#42', head: f.local, observedAt: NOW,
    observations: { policy: { strictMode: true, autonomousMergeExecutionEnabled: true },
      leases: { closer: null }, launches: { closer: null }, controls: {}, progress: {} } });
  const result = await recoverEndedRemediationRound({ ...f.options,
    ...(suppliedSnapshot ? { snapshot } : {}), publishImpl: args => {
    pushes++;
    return publishRemediation({ ...args, pushCommand: 'git', env: gitEnv });
  }, completeImpl: args => completeWorkerPublishedHead({ ...args,
    requestReviewRereviewImpl: () => { reviews++; return { triggered: true, status: 'pending' }; },
    requestRereviewWakeImpl: () => ({ requested: true }),
    requestWatcherWakeImpl: () => ({ requested: true }) }) });
  assert.equal(pushes, 1);
  assert.equal(result.completed, true, JSON.stringify(result));
  assert.equal(result.recreated, false);
  assert.equal(reviews, 1);
  assert.equal(f.git('ls-remote', 'origin', 'refs/heads/topic').split('\t')[0], f.local);
  const completed = readFollowUpJob(result.jobPath);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.completion.workerPushedHeadSha, f.local);
  assert.equal(completed.unpublishedWork, null);
  assert.equal(completed.reReview.requested, true);
  assert.equal(completed.remediationPlan.currentRound, 1);
  assert.equal(completed.remediationPlan.maxRounds, 3);
  assert.equal((await recoverEndedRemediationRound(f.options)).recreated, false);
  assert.equal(reviews, 1);
});

test('unreadable remote base preserves retained work and uses the ordinary retry budget', async t => {
  const f = retainedFixture(t);
  let fetched = false;
  const result = await recoverEndedRemediationRound({ ...f.options,
    execFileImpl: async (command, args, settings) => {
      if (command === 'git' && args.includes('fetch')) {
        fetched = true;
        assert.ok(args.includes('--no-recurse-submodules'));
        throw new Error('synthetic unavailable base');
      }
      assert.ok(!args.includes('cherry'), 'base must be refreshed before comparing commits');
      return f.options.execFileImpl(command, args, settings);
    },
    publishImpl: () => assert.fail('unreadable base cannot authorize publication') });
  assert.equal(fetched, true);
  assert.equal(result.recreated, true);
  const pending = readFollowUpJob(result.jobPath);
  assert.equal(pending.unpublishedWork.commitSha, f.local);
  assert.equal(pending.remediationPlan.currentRound, 1);
  assert.equal(pending.remediationPlan.maxRounds, 3);
});

test('publication recovery cannot complete a changed source or an unvalidated final-round reply', t => {
  const f = retainedFixture(t);
  for (const changed of [false, true]) {
    const job = { ...f.job, ...(changed ? {} : { finalRound: 'comment-only' }) };
    writeFollowUpJob(f.jobPath, job);
    const source = readFollowUpJob(f.jobPath);
    const proof = { sourceDigest: recoveryDigest(source), headSha: f.local,
      proof: { method: 'git-cherry-replay' }, completedFinalRound: false };
    if (changed) writeFollowUpJob(f.jobPath, { ...source, reviewBody: 'changed review evidence' });
    assert.equal(completeWorkerPublishedHead({ rootDir: f.rootDir, jobPath: f.jobPath,
      headSha: f.local, publicationRecovery: proof }), null);
    assert.equal(readFollowUpJob(f.jobPath).status, 'stopped');
  }
});

test('a source changed during retained-work verification prevents publication', async t => {
  const f = retainedFixture(t);
  let changed = false;
  const result = await recoverEndedRemediationRound({ ...f.options,
    execFileImpl: async (...args) => {
      if (!changed) {
        changed = true;
        writeFollowUpJob(f.jobPath, { ...f.job, reviewBody: 'concurrently replaced review' });
      }
      return f.options.execFileImpl(...args);
    },
    publishImpl: () => assert.fail('changed evidence cannot authorize publication') });
  assert.equal(result.reason, 'job-evidence-changed');
});

test('concurrent recoveries reserve one publisher; refusal keeps retained evidence and the ordinary budget', async t => {
  const f = retainedFixture(t);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const first = recoverEndedRemediationRound({ ...f.options, publishImpl: async () => {
    entered(); await wait; throw new Error('synthetic publication refusal');
  } });
  await started;
  const second = await recoverEndedRemediationRound(f.options);
  assert.equal(second.reason, 'round-recovery-owned');
  release();
  const result = await first;
  assert.equal(result.recreated, true);
  const pending = readFollowUpJob(result.jobPath);
  assert.equal(pending.unpublishedWork.commitSha, f.local);
  assert.equal(pending.remediationPlan.maxRounds, 3);
});

test('shared watcher, wake and rescue agree across findings, remaining budgets and live owners', t => {
  const f = fixture(t);
  for (const previousAction of ['remediate', 'hammer', 'wait-for-CI'])
    for (const count of [0, 1]) for (const left of [false, true]) for (const live of [false, true]) {
    const reviewState = { headSha: HEAD, verdict: count ? 'request-changes' : 'approved',
      attestation: 'valid', blockingFindingState: 'known', blockingFindingCount: count,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 };
    const evidence = closureOwnerShadowEvidence({ currentHead: HEAD, reviewState, roundsLeft: true,
      followUpJob: { ...f.job, status: live ? 'in_progress' : 'stopped',
        reReview: { nextAction: { action: previousAction, head: HEAD } },
        lastHeartbeatAt: new Date().toISOString(), remediationWorker: { state: 'running' },
        remediationPlan: { currentRound: left ? 1 : 2, maxRounds: 2,
          stop: { code: 'committed-unpublished' } } },
      strictMode: true, lease: null, launchRecord: null },
    { autonomousMergeExecutionEnabled: true, candidate: { state: 'OPEN', headSha: HEAD } });
    const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#42', head: HEAD, observedAt: NOW,
      anchors: { firstActionableAt: AT },
      observations: { ...evidence.observations, pr: { state: 'OPEN', headSha: HEAD, mergeable: 'MERGEABLE' },
        checks: { conclusion: 'SUCCESS' }, controls: {}, progress: {} } });
    const decision = nextAction(snapshot);
    const expected = live ? 'remediate' : count ? left ? 'remediate' : 'hammer' : 'daemon-merge';
    assert.equal(decision.action, expected, JSON.stringify({ count, left, live, decision }));
    const rescue = classifyClosureOwnership(decision, HEAD);
    assert.equal(rescue.closureOwner.action, expected);
    const wake = requestEligibleHammerWake({ rootDir: f.rootDir, repo: f.job.repo, prNumber: 42,
      headSha: HEAD, shared: { snapshot, decision }, log: quiet, observedAt: NOW, nowMs: Date.parse(NOW),
      requestWatcherWakeImpl: () => ({ requested: true }) });
    assert.equal(wake.outcome === 'skipped', expected === 'remediate');
    const broaderLedger = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#42', head: HEAD, observedAt: NOW,
      anchors: { firstActionableAt: AT },
      observations: { ...evidence.observations,
        remediation: { ...evidence.observations.remediation,
          value: { ...evidence.observations.remediation.value, completedRounds: 0, maxRounds: 6 } },
        pr: { state: 'OPEN', headSha: HEAD, mergeable: 'MERGEABLE' },
        checks: { conclusion: 'SUCCESS' }, controls: {}, progress: {} } });
    assert.equal(nextAction(broaderLedger).action, expected, 'a broader ledger cannot re-arm a spent job ceiling');
  }
});

test('a terminal budget does not grant automatic handoff over explicit operator stops', t => {
  const f = fixture(t);
  for (const hold of [
    { status: 'stopped', remediationPlan: { currentRound: 2, maxRounds: 2, stop: { code: 'operator-stop' } } },
    { status: 'stopped', remediationPlan: { currentRound: 2, maxRounds: 2, stop: { code: 'subject-refused' } } },
    { status: 'stopped', remediationPlan: { currentRound: 2, maxRounds: 2,
      stop: { code: 'builder-cannot-remediate-own-pr' } } },
    { status: 'failed', failure: { code: 'branch-contamination' },
      remediationPlan: { currentRound: 2, maxRounds: 2 } },
    { status: 'failed', failure: { code: 'worker-failure', needsOperator: true },
      remediationPlan: { currentRound: 2, maxRounds: 2 } },
    { status: 'stopped', closureHandoff: { reason: 'final-fix-all', headSha: HEAD },
      remediationPlan: { currentRound: 2, maxRounds: 2, stop: { code: 'no-progress' } } },
  ]) {
    const evidence = closureOwnerShadowEvidence({ currentHead: HEAD, roundsLeft: true,
      reviewState: { headSha: HEAD, verdict: 'request-changes', attestation: 'valid',
        blockingFindingState: 'known', blockingFindingCount: 1, nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
      followUpJob: { ...f.job, ...hold }, strictMode: true, lease: null, launchRecord: null },
    { autonomousMergeExecutionEnabled: true, candidate: { state: 'OPEN', headSha: HEAD } });
    const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#42', head: HEAD, observedAt: NOW,
      observations: { ...evidence.observations, pr: { state: 'OPEN', headSha: HEAD, mergeable: 'MERGEABLE' },
        checks: { conclusion: 'SUCCESS' }, controls: {}, progress: {} } });
    assert.equal(nextAction(snapshot).action, 'remediate', 'the new budget proof cannot bypass a deliberate hold');
  }
});

for (const code of ['worker-failure', 'worker-timeout'])
test(`shadow projection preserves ${code} budget handoff evidence`, () => {
  const evidence = closureOwnerShadowEvidence({ currentHead: HEAD, roundsLeft: true,
    reviewState: { headSha: HEAD, verdict: 'request-changes', attestation: 'valid',
      blockingFindingState: 'known', blockingFindingCount: 1,
      nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 },
    followUpJob: { status: 'failed', revisionRef: HEAD, failure: { code, needsOperator: false },
      remediationPlan: { currentRound: 2, maxRounds: 2 } },
    strictMode: true, lease: null, launchRecord: null },
  { autonomousMergeExecutionEnabled: true, candidate: { state: 'OPEN', headSha: HEAD } });
  const snapshot = deriveNextActionSnapshot({ subjectKey: 'fixture/repo#42', head: HEAD, observedAt: NOW,
    observations: { ...evidence.observations, pr: { state: 'OPEN', headSha: HEAD, mergeable: 'MERGEABLE' },
      checks: { conclusion: 'SUCCESS' }, controls: {}, progress: {} } });
  assert.equal(evidence.observations.remediation.job.failure.code, code);
  assert.equal(nextAction(snapshot).action, 'hammer');
  assert.equal(classifyClosureOwnership(nextAction(snapshot), HEAD).closureOwner.action, 'hammer');
});
