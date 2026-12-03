import './helpers/rate-limit-state-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFollowUpJob, claimNextFollowUpJob, requeueFollowUpJobForNextRound, readFollowUpJob, writeFollowUpJob, markFollowUpJobSpawned, buildRemediationReply, reapTerminalFollowUpWorkspaces } from '../src/follow-up-jobs.mjs';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';
import { publishRemediation } from '../src/remediation-publication.mjs';
import { findCommittedUnpublishedWork } from '../src/remediation-unpublished.mjs';
import { pickAdversarialGateStatus } from '../src/adversarial-gate-status.mjs';
import { reconcileFollowUpJob } from '../src/follow-up-remediation.mjs';
import { spawnReviewer } from '../src/reviewer-spawn-settle.mjs';
import { queueFollowUpForRecoveredPostedReview } from '../src/reviewer-pass-reaper.mjs';
import { createAgentRuntimeReviewerRuntimeAdapter } from '../src/adapters/reviewer-runtime/agent-runtime/index.mjs';
import { readReviewerRunRecord } from '../src/adapters/reviewer-runtime/run-state.mjs';

const reviewBody = '## Summary\nFix the synthetic retry.\n\n## Verdict\nRequest changes';
const head = 'a'.repeat(40);
const cleanReviewBody = '## Summary\nClean.\n\n## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nComment only';
function root(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'remedbranch-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  return rootDir;
}
function input(t) {
  return { rootDir: root(t), repo: 'fixture/repo', prNumber: 42,
    reviewerModel: 'Gemini 3.8 Flash (High)', reviewBody, revisionRef: head, builderTag: 'codex' };
}

test('REMEDBRANCH-01: job creation resolves a missing branch with one fake PR read', t => {
  const options = input(t);
  let reads = 0;
  const result = createFollowUpJob({ ...options, branch: '  ', builderTag: null, readPRHeadImpl: identity => {
    reads++;
    assert.deepEqual(identity, { repo: 'fixture/repo', prNumber: 42 });
    return { branch: 'feature/retry', builderTag: 'codex' };
  } });
  assert.equal(reads, 1);
  assert.equal(result.job.branch, 'feature/retry');
  assert.equal(result.job.builderTag, 'codex');
  assert.equal(readFollowUpJob(result.jobPath).branchResolution, null);
});

test('REMEDBRANCH-01: unresolved head holds and retries without charging a round or returning a worker job', t => {
  const options = input(t);
  const result = createFollowUpJob({ ...options, readPRHeadImpl: () => { throw new Error('synthetic read unavailable'); } });
  assert.equal(result.job.branchResolution.reason, 'branch-unresolved');
  const retryAt = result.job.branchResolution.retryAfter;
  assert.equal(claimNextFollowUpJob({ rootDir: options.rootDir, claimedAt: retryAt,
    readPRHeadImpl: () => ({ branch: null }) }), null);
  const held = readFollowUpJob(result.jobPath);
  assert.equal(held.remediationPlan.currentRound, 0);
  assert.equal(held.status, 'pending');
  const claimed = claimNextFollowUpJob({ rootDir: options.rootDir,
    claimedAt: held.branchResolution.retryAfter, readPRHeadImpl: () => ({ branch: 'feature/retry' }) });
  assert.equal(claimed.job.branch, 'feature/retry');
  assert.equal(claimed.job.branchResolution, null);
});

test('REMEDBRANCH-01: failed branch lookups stop after three attempts and operator requeue resets the bound', t => {
  const options = input(t);
  let reads = 0;
  const readPRHeadImpl = () => { reads++; throw new Error('branch unavailable'); };
  const created = createFollowUpJob({ ...options, readPRHeadImpl });
  assert.equal(created.job.branchResolution.attempts, 1);
  assert.equal(claimNextFollowUpJob({ rootDir: options.rootDir,
    claimedAt: created.job.createdAt, readPRHeadImpl }), null);
  assert.equal(reads, 1, 'backoff must not perform a lookup');
  assert.equal(claimNextFollowUpJob({ rootDir: options.rootDir,
    claimedAt: created.job.branchResolution.retryAfter, readPRHeadImpl }), null);
  const held = readFollowUpJob(created.jobPath);
  assert.equal(held.branchResolution.attempts, 2);
  const stopped = claimNextFollowUpJob({ rootDir: options.rootDir, returnStopped: true,
    claimedAt: held.branchResolution.retryAfter, readPRHeadImpl });
  assert.equal(stopped.job.status, 'stopped');
  assert.equal(stopped.reason, 'branch-unresolved');
  assert.equal(stopped.job.branchResolution.attempts, 3);
  assert.equal(stopped.job.remediationPlan.currentRound, 0);
  assert.equal(stopped.job.remediationWorker, null);
  assert.equal(reads, 3);
  assert.equal(claimNextFollowUpJob({ rootDir: options.rootDir,
    claimedAt: '2099-01-01T00:00:00Z', readPRHeadImpl }), null);
  assert.equal(reads, 3, 'terminal jobs never probe again automatically');
  const requestedAt = '2099-01-01T00:00:00Z';
  const requeued = requeueFollowUpJobForNextRound({ rootDir: options.rootDir,
    jobPath: stopped.jobPath, requestedAt });
  assert.equal(requeued.job.branchResolution.attempts, 0);
  const ready = claimNextFollowUpJob({ rootDir: options.rootDir, claimedAt: requestedAt,
    readPRHeadImpl: () => ({ branch: 'feature/recovered' }) });
  assert.equal(ready.job.branch, 'feature/recovered');
  assert.equal(ready.job.branchResolution, null);
});

test('REMEDBRANCH-01: legacy branch holds receive only two further failed lookups', t => {
  const options = input(t);
  const created = createFollowUpJob({ ...options, readPRHeadImpl: () => ({ branch: null }) });
  delete created.job.branchResolution.attempts;
  writeFollowUpJob(created.jobPath, created.job);
  let reads = 0;
  const readPRHeadImpl = () => { reads++; return { branch: null }; };
  claimNextFollowUpJob({ rootDir: options.rootDir, claimedAt: created.job.branchResolution.retryAfter, readPRHeadImpl });
  const held = readFollowUpJob(created.jobPath);
  const stopped = claimNextFollowUpJob({ rootDir: options.rootDir, returnStopped: true,
    claimedAt: held.branchResolution.retryAfter, readPRHeadImpl });
  assert.equal(stopped.reason, 'branch-unresolved');
  assert.equal(reads, 2);
});

test('REMEDBRANCH-01: clean reviews settle without reading a missing branch', t => {
  const options = input(t);
  let reads = 0;
  const result = createFollowUpJob({ ...options, reviewBody: cleanReviewBody,
    readPRHeadImpl: () => { reads++; throw new Error('branch unavailable'); } });
  assert.equal(reads, 0);
  assert.equal(result.job.branchResolution?.state, undefined);
  const stopped = claimNextFollowUpJob({ rootDir: options.rootDir, returnStopped: true,
    readPRHeadImpl: () => { reads++; throw new Error('branch unavailable'); } });
  assert.equal(stopped.job.status, 'stopped');
  assert.equal(stopped.job.remediationPlan.stop.code, 'no-remediation-required');
  assert.equal(stopped.job.remediationPlan.currentRound, 0);
  assert.equal(reads, 0);
});

for (const retryAfter of ['2000-01-01T00:00:00Z', '2099-01-01T00:00:00Z']) {
  test(`REMEDBRANCH-01: legacy branch hold cannot prevent clean settlement (retry ${retryAfter})`, t => {
    const options = input(t);
    const created = createFollowUpJob({ ...options, branch: 'feature/retry', reviewBody: cleanReviewBody });
    const held = { ...created.job, branch: null,
      branchResolution: { state: 'blocked', reason: 'branch-unresolved', retryAfter } };
    writeFollowUpJob(created.jobPath, held);
    const decision = pickAdversarialGateStatus({ repo: held.repo, prNumber: held.prNumber,
      reviewRow: { review_status: 'posted', pr_state: 'open' }, latestJob: held });
    assert.equal(decision.state, 'success');
    assert.equal(decision.reason, 'review-settled');
    let reads = 0;
    const stopped = claimNextFollowUpJob({ rootDir: options.rootDir, returnStopped: true,
      readPRHeadImpl: () => { reads++; throw new Error('branch unavailable'); } });
    assert.equal(stopped.job.status, 'stopped');
    assert.equal(stopped.job.remediationPlan.stop.code, 'no-remediation-required');
    assert.equal(stopped.job.remediationPlan.currentRound, 0);
    assert.equal(reads, 0);
  });
}

test('REMEDBRANCH-01: clean operator retriggers still require branch resolution', t => {
  const options = input(t);
  const created = createFollowUpJob({ ...options, branch: 'feature/retry', reviewBody: cleanReviewBody });
  const held = { ...created.job, branch: null,
    branchResolution: { state: 'blocked', reason: 'branch-unresolved', retryAfter: '2099-01-01T00:00:00Z' },
    remediationPlan: { ...created.job.remediationPlan, nextAction: { operatorOverride: true } } };
  writeFollowUpJob(created.jobPath, held);
  assert.equal(claimNextFollowUpJob({ rootDir: options.rootDir }), null);
  const decision = pickAdversarialGateStatus({ repo: held.repo, prNumber: held.prNumber,
    reviewRow: { review_status: 'posted', pr_state: 'open' }, latestJob: held });
  assert.equal(decision.reason, 'branch-unresolved');
});

test('REMEDBRANCH-01: comment-only findings still hold for remediation branch evidence', t => {
  const options = input(t);
  mkdirSync(join(options.rootDir, 'domains'));
  writeFileSync(join(options.rootDir, 'domains/code-pr-security.json'), JSON.stringify({
    id: 'code-pr-security', mergeAuthority: { strictNonBlockingRemediation: true },
  }));
  const { job } = createFollowUpJob({ ...options,
    domainId: 'code-pr-security',
    reviewBody: cleanReviewBody.replace('## Non-blocking issues\n- None.', '## Non-blocking issues\n- **Retry edge**: Repair the retry.'),
    readPRHeadImpl: () => { throw new Error('branch unavailable'); } });
  assert.equal(job.branchResolution.reason, 'branch-unresolved');
  assert.equal(job.remediationPlan.currentRound, 0);
  assert.equal(claimNextFollowUpJob({ rootDir: options.rootDir, claimedAt: job.createdAt,
    readPRHeadImpl: () => { throw new Error('branch remains unavailable'); } }), null);
});

test('REMEDBRANCH-01: a branchless legacy prompt gives the publisher PR identity without an empty branch flag', t => {
  const options = input(t);
  const { job } = createFollowUpJob({ ...options, readPRHeadImpl: () => ({ branch: null }) });
  const replyPath = join(options.rootDir, 'replies', 'reply.json');
  const prompt = buildRemediationPrompt(job, { template: 'Synthetic instructions.', remediationReplyPath: replyPath,
    hqRoot: options.rootDir, launchRequestId: 'fixture-launch' });
  assert.doesNotMatch(prompt, /--branch\s+''/u);
  assert.match(prompt, /--repo 'fixture\/repo' --pr '42'/u);
});

test('REMEDBRANCH-01: publisher pins the candidate before branch hydration and refuses unresolved evidence', async t => {
  const env = { GH_TOKEN: 'synthetic-scoped-token' };
  const workspaceDir = root(t);
  for (const branch of ['feature/retry', null]) {
    const calls = [];
    await assert.rejects(publishRemediation({ workspaceDir, baseBranch: 'main', previousHead: head, repo: 'fixture/repo', prNumber: 42, env,
      execFileImpl: async (command, args, options) => {
        calls.push({ command, args });
        if (command === 'gh') {
          assert.deepEqual(args, ['api', 'repos/fixture/repo/pulls/42']);
          assert.equal(options.timeout, 8000);
          assert.equal(options.env.GH_TOKEN, env.GH_TOKEN);
          return { stdout: JSON.stringify({ base: { ref: 'main' }, head: { ref: branch } }) };
        }
        if (args.at(-1) === 'HEAD^{commit}') {
          assert.equal(calls.length, 1, 'pin the local tip before asynchronous branch hydration');
          assert.deepEqual(args.slice(-3), ['rev-parse', '--verify', 'HEAD^{commit}']);
          return { stdout: `${head}\n` };
        }
        if (args.at(-1) === '--show-toplevel') {
          assert.equal(calls.length, 2, 'resolve worktree-relative paths before publication');
          return { stdout: `${workspaceDir}\n` };
        }
        assert.equal(branch, 'feature/retry');
        assert.equal(calls[2].command, 'gh', 'hydrate before branch-dependent Git operations');
        throw new Error('synthetic Git boundary reached');
      } }), branch ? /synthetic Git boundary/ : { code: 'remediation-publication-unproven' });
    assert.equal(calls.some(call => call.args.includes('push')), false);
    if (!branch) assert.equal(calls.length, 3);
  }
});

test('REMEDBRANCH-01: unchanged workspace head overrides an unrelated SHA in publication commentary', async t => {
  const job = { jobId: 'fixture-job', revisionRef: head };
  const workspaceDir = root(t);
  for (const operationalBlockers of [[], [{ finding: 'Publisher blocked against remote head.', commitSha: 'b'.repeat(40) }]]) {
    const work = await findCommittedUnpublishedWork({ job, workspaceDir,
      reply: { summary: `Publisher failed while inspecting upstream commit ${'b'.repeat(40)}.`, operationalBlockers },
      execFileImpl: async () => ({ stdout: `${head}\n` }) });
    assert.equal(work, null);
  }
});

test('REMEDBRANCH-01: unavailable workspace retains explicit unpublished evidence despite malformed blockers', async t => {
  const job = { jobId: 'fixture-job', revisionRef: head };
  const workspaceDir = root(t);
  const commitSha = 'b'.repeat(40);
  const work = await findCommittedUnpublishedWork({ job, workspaceDir,
    reply: { summary: 'Committed locally but not pushed.', operationalBlockers: [null, 42, { commitSha }] },
    execFileImpl: async () => { throw new Error('HQ workspace unavailable'); } });
  assert.deepEqual(work, { jobId: job.jobId, workspaceDir, commitSha, reported: true,
    liveHeadSha: null, publicationReason: 'live-publication-unknown' });
});

test('REMEDBRANCH-01: agent-runtime posted review retains subject branch and builder tag through pass recovery', async t => {
  const rootDir = root(t);
  const sessionUuid = 'synthetic-review-session';
  let metadata;
  mkdirSync(join(rootDir, 'prompts', 'code-pr'), { recursive: true });
  mkdirSync(join(rootDir, 'prompts', 'shared'));
  writeFileSync(join(rootDir, 'prompts', 'shared', 'simplicity-and-cost.md'), 'Synthetic simplicity guidance.');
  writeFileSync(join(rootDir, 'prompts', 'code-pr', 'reviewer.first.md'), 'Synthetic review instructions.');
  const adapter = createAgentRuntimeReviewerRuntimeAdapter({ rootDir,
    agentRuntime: { async run(request) { return { runRef: request.idempotencyKey, mode: 'os',
      async await() { return { status: 'completed', artifact: { body: reviewBody } }; }, async cancel() {} }; } },
    logger: { warn() {}, error() {} } });
  let posted = 0;
  const result = await spawnReviewer({ rootDir, repo: 'fixture/repo', prNumber: 42,
    reviewerModel: 'gemini', builderTag: 'codex', branch: 'feature/retry',
    reviewerHeadSha: head, reviewerSessionUuid: sessionUuid, reviewAttemptNumber: 1, reviewDbAttemptNumber: 1,
    reviewerRuntimeAdapterOverride: adapter, domainId: 'code-pr',
    readReviewerQuotaDecisionImpl: async () => ({ available: true }),
    beginReviewerPassImpl: (_root, pass) => { metadata = pass.metadata; },
    completeReviewerPassImpl: (_root, pass) => { metadata = { ...metadata, ...pass.metadata }; },
    readBestReviewerEvidenceTokenUsageImpl: async () => null,
    readDurablePostedAtImpl: () => null,
    fetchPullRequestHeadAndStateImpl: async () => ({ state: 'open', headRefOid: head }),
    postGitHubReviewWithCaptureImpl: async () => { posted++; },
  });
  assert.equal(result.ok, true);
  assert.equal(posted, 1);
  const record = readReviewerRunRecord(rootDir, sessionUuid);
  assert.equal(record.subjectContext.branch, 'feature/retry');
  assert.equal(record.subjectContext.builderTag, 'codex');
  const queued = queueFollowUpForRecoveredPostedReview({ rootDir,
    row: { repo: 'fixture/repo', pr_number: 42, reviewer_model: 'Gemini 3.8 Flash (High)',
      head_sha: head, body_md: reviewBody, metadata_json: JSON.stringify(metadata) },
    reviewPostedAt: '2026-01-01T00:00:00Z', resolveHandoffConfigImpl: () => ({ enabled: false }),
    readSingleReviewDecisionImpl: () => null });
  const job = readFollowUpJob(queued.jobPath);
  assert.equal(job.branch, 'feature/retry');
  assert.equal(job.builderTag, 'codex');
});

test('REMEDBRANCH-01: reported committed-unpublished work names job and retained local commit in the gate', async t => {
  const commitSha = 'b'.repeat(40);
  const job = { jobId: 'fixture-job', repo: 'fixture/repo', prNumber: 42, revisionRef: head,
    status: 'stopped', reviewBody, remediationPlan: { stop: { code: 'committed-unpublished' } } };
  job.unpublishedWork = await findCommittedUnpublishedWork({ job, workspaceDir: root(t),
    reply: { summary: 'Committed locally but the publisher refused publication.', operationalBlockers: [{ finding: 'Empty branch prevented publication.', commitSha: 'c'.repeat(40) }] },
    execFileImpl: async () => ({ stdout: `${commitSha}\n` }) });
  const decision = pickAdversarialGateStatus({ repo: job.repo, prNumber: job.prNumber,
    reviewRow: { review_status: 'posted', pr_state: 'open' }, latestJob: job });
  assert.equal(decision.reason, 'remediation-committed-unpublished');
  assert.match(decision.description, /fixture-job/u);
  assert.match(decision.description, new RegExp(commitSha));
  assert.equal(decision.operatorDecisionRequired, false);
  assert.equal(decision.state, 'failure');
});

test('REMEDBRANCH-01: confirmed publication clears publication failure while awaiting current-head review', () => {
  const commitSha = 'b'.repeat(40);
  const job = { jobId: 'published-job', status: 'stopped', reviewBody,
    remediationPlan: { stop: { code: 'committed-unpublished' } }, unpublishedWork: { commitSha } };
  for (const liveHead of [null, head, commitSha]) {
    const decision = pickAdversarialGateStatus({ headSha: liveHead,
      reviewRow: { review_status: 'posted', pr_state: 'open' }, latestJob: job });
    assert.equal(decision.state, liveHead === commitSha ? 'pending' : 'failure');
    assert.equal(decision.reason, liveHead === commitSha
      ? 'remediation-published-awaiting-review' : 'remediation-committed-unpublished');
  }
  const stale = pickAdversarialGateStatus({ headSha: commitSha,
    reviewRow: { review_status: 'posted', pr_state: 'open', reviewer_head_sha: head }, latestJob: job });
  assert.equal(stale.reason, 'stale-review-head');
  assert.equal(stale.state, 'pending');
});

for (const infrastructure of [false, true]) test(`REMEDBRANCH-01: committed-unpublished retains its workspace, infrastructure=${infrastructure}`, async t => {
  const options = input(t);
  const savedEnv = { ...process.env };
  t.after(() => { for (const key of ['HQ_ROOT', 'ADV_WITH_HQ_INTEGRATION', 'ADV_REPLIES_ROOT', 'AGENT_OS_DEPLOY_CHECKOUT']) {
    if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
  } });
  delete process.env.HQ_ROOT;
  delete process.env.ADV_WITH_HQ_INTEGRATION;
  process.env.AGENT_OS_DEPLOY_CHECKOUT = join(options.rootDir, 'deploy');
  process.env.ADV_REPLIES_ROOT = join(options.rootDir, 'replies');
  const commitSha = 'b'.repeat(40);
  const created = createFollowUpJob({ ...options, branch: 'feature/retry', maxRemediationRounds: 1 });
  const claimed = claimNextFollowUpJob({ rootDir: options.rootDir });
  const workspaceDir = join(options.rootDir, 'data', 'follow-up-jobs', 'workspaces', created.job.jobId);
  mkdirSync(workspaceDir, { recursive: true });
  const replyPath = join(options.rootDir, 'replies', created.job.jobId, 'remediation-reply.json');
  mkdirSync(join(options.rootDir, 'replies', created.job.jobId), { recursive: true });
  const reply = buildRemediationReply({ job: claimed.job, outcome: 'blocked',
    summary: 'Committed the validated retry fix locally; publisher refused publication.',
    validation: ['Synthetic validation passed.'], addressed: [], pushback: [], blockers: [],
    operationalBlockers: [{ title: 'publication-blocked', finding: 'The publisher command had an empty branch and refused publication.',
      reasoning: 'The fix remains committed locally for publication.', commitSha }], reReviewRequested: false });
  writeFileSync(replyPath, JSON.stringify(reply));
  const outputPath = join(workspaceDir, 'last-message.md');
  writeFileSync(outputPath, reply.summary);
  const spawned = markFollowUpJobSpawned({ rootDir: options.rootDir, jobPath: claimed.jobPath,
    worker: { processId: 12345, workspaceDir, outputPath, replyPath, model: 'codex' } });
  const result = await reconcileFollowUpJob({ rootDir: options.rootDir, job: spawned.job, jobPath: spawned.jobPath,
    isWorkerRunning: () => false, resolvePRLifecycleImpl: async () => infrastructure
      ? { source: 'live', prState: 'open', headSha: claimed.job.revisionRef } : null,
    inspectRemediationCiRegressionImpl: async () => ({ state: 'infrastructure', headSha: claimed.job.revisionRef,
      failedChecks: [{ name: 'unit', state: 'FAILURE', steps: [] }] }),
    execFileImpl: async () => ({ stdout: `${commitSha}\n` }),
    postCommentImpl: async () => ({ posted: true }), log: { log() {}, warn() {}, error() {} } });
  assert.equal(result.action, 'stopped', JSON.stringify(result.job.failure));
  assert.equal(result.job.remediationPlan.stop.code, 'committed-unpublished');
  assert.equal(result.job.unpublishedWork.commitSha, commitSha);
  assert.match(result.job.commentDelivery.body, new RegExp(commitSha));
  assert.match(result.job.remediationPlan.stop.reason, new RegExp(created.job.jobId));
  assert.doesNotMatch(result.job.remediationPlan.stop.reason, /operator decision required/u);
  let removed = false;
  const reaped = reapTerminalFollowUpWorkspaces({ rootDir: options.rootDir,
    workspaceRootDir: join(options.rootDir, 'data', 'follow-up-jobs', 'workspaces'),
    nowMs: Date.parse('2030-01-01T00:00:00Z'), ttlMs: 0,
    rmSyncImpl: () => { removed = true; } });
  assert.equal(reaped.scanned, 1);
  assert.equal(removed, false);
});
