import './helpers/load-aware-timeout-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findFinalRemediationPushJob, isCompletedFinalRemediationJob } from '../src/comment-only-final-round.mjs';
import { claimWithExhaustedHeadMergeCustody, exhaustedHeadVerdictReason } from '../src/exhausted-head-verdict.mjs';
import { pendingExplicitReviewIntent, priorityReviewIntent, recordExplicitReviewIntent } from '../src/explicit-review-intent.mjs';
import { claimNextFollowUpJob, createFollowUpJob, markFollowUpJobSpawned, markFollowUpJobStopped } from '../src/follow-up-jobs.mjs';
import { reconcileFollowUpJob, resolveHqReplyPath } from '../src/follow-up-remediation.mjs';
import { ensureReviewStateSchema, openReviewStateDb } from '../src/review-state.mjs';
import { guardRereviewCiBeforeReviewer } from '../src/reviewer-ci-admission.mjs';

function writeValidReply(replyPath, job, overrides = {}) {
  writeFileSync(replyPath, `${JSON.stringify({
    kind: 'adversarial-review-remediation-reply',
    schemaVersion: 1,
    jobId: job.jobId,
    repo: job.repo,
    prNumber: job.prNumber,
    outcome: 'completed',
    summary: 'Applied the remediation changes.',
    validation: ['npm test'],
    addressed: [],
    pushback: [],
    blockers: [],
    reReview: {
      requested: false,
      reason: null,
    },
    ...overrides,
  }, null, 2)}\n`, 'utf8');
}

const liveIdentityRefusals = ['retargeted base', 'moved head', 'closed PR', 'malformed base SHA', 'unreadable PR'];

for (const scenario of ['fixture-only', 'replayed fixture-only', ...liveIdentityRefusals, 'green fixture-only', 'runtime edit',
  'final-round runtime edit', 'foreign failed head', 'foreign stale head', 'stale review stop', 'foreign push', 'foreign parent',
  'source blocker', 'reply blocker', 'operator review']) {
  test(`Advisory CI recovery preserves review authority for ${scenario}`, async t => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'advisory-ci-repair-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    const hqRoot = path.join(rootDir, 'hq');
    const workspaceDir = path.join(rootDir, 'work');
    const git = (...args) => execFileSync('git', ['-C', workspaceDir, ...args], { encoding: 'utf8' }).trim();
    for (const dir of ['test', 'src', 'docs/changes']) mkdirSync(path.join(workspaceDir, dir), { recursive: true });
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    const change = (name, text) => {
      writeFileSync(path.join(workspaceDir, name), `${text}\n`);
      git('add', name);
    };
    change('README.md', 'Base');
    git('commit', '-qm', 'Base');
    const originalBase = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', originalBase);
    change('test/behavior.test.mjs', '// existing expectation');
    change('docs/changes/sample.md', 'Initial change note');
    change('src/behavior.mjs', 'export const behavior = 1;');
    git('commit', '-qm', 'Reviewed source');
    const reviewedHead = git('rev-parse', 'HEAD');
    if (['foreign failed head', 'foreign stale head'].includes(scenario)) {
      change('src/behavior.mjs', 'export const behavior = 2;');
      git('commit', '-qm', 'Foreign source change');
    }
    const failedHead = git('rev-parse', 'HEAD');

    const repo = 'example/project';
    const prNumber = 41;
    const ciTitle = '[ci-regression] Failed external CI';
    const blockingSection = scenario === 'source blocker'
      ? '- **Runtime failure**\n  - **File:** `src/behavior.mjs`\n  - **Problem:** The runtime operation fails.' : '- None.';
    const verdict = scenario === 'source blocker' ? 'Request changes' : 'Comment only';
    const reviewBody = `## Blocking issues\n${blockingSection}\n\n## Non-blocking issues\n- **Fixture coverage**\n\n## Verdict\n${verdict}`;
    const created = createFollowUpJob({ rootDir, repo, prNumber, reviewerModel: 'claude',
      builderTag: 'claude-code', branch: 'fixture/remediation', baseBranch: 'main', revisionRef: reviewedHead, reviewBody,
      critical: scenario === 'source blocker', maxRemediationRounds: scenario === 'final-round runtime edit' ? 1 : 2 });
    const stopped = markFollowUpJobStopped({ rootDir, jobPath: created.jobPath,
      stopCode: ['foreign stale head', 'stale review stop'].includes(scenario) ? 'stale-review-head' : 'branch-unresolved',
      commentDeliveryExemption: 'interrupted-without-reconciled-reply' });
    const warnings = [];
    const log = { log() {}, warn(message) { warnings.push(message); }, error() {} };
    const admission = await guardRereviewCiBeforeReviewer({
      rootDir, repo, prNumber, passKind: 'rereview', reviewerHeadSha: failedHead,
      latestJobFinder: () => stopped, log,
      inspectCiImpl: async () => ({ state: 'failed', headSha: failedHead, failedChecks: [{ name: 'Unit tests', state: 'FAILURE' }] }),
    });
    assert.equal(admission.reason, 'ci-regression-requeued');
    assert.equal(admission.job.nonBlockingOnly, false);
    assert.match(admission.job.reviewBody, /\[ci-regression\]/);
    assert.equal(Boolean(admission.job.advisoryCiRecovery),
      !['foreign failed head', 'foreign stale head', 'stale review stop', 'source blocker'].includes(scenario));
    const active = claimNextFollowUpJob({ rootDir });
    const { replyDir, replyPath } = resolveHqReplyPath({ hqRoot, launchRequestId: active.job.jobId });
    mkdirSync(replyDir, { recursive: true });
    const outputPath = path.join(workspaceDir, 'last-message.md');
    writeFileSync(outputPath, 'Updated the failing expectation.\n');
    const spawned = markFollowUpJobSpawned({ jobPath: active.jobPath, spawnedAt: '2026-04-21T10:01:00.000Z',
      worker: { model: 'codex', state: 'spawned', processId: 12345, launchRequestId: active.job.jobId,
        workspaceDir: path.relative(rootDir, workspaceDir), outputPath: path.relative(rootDir, outputPath), replyPath } });
    const reReview = scenario === 'reply blocker' ? { requested: false, reason: null }
      : { requested: true, reason: 'The fixture passes locally and hosted checks are still running.' };
    const addressed = [{ title: ciTitle, finding: 'The test failed.', action: 'Corrected the fixture expectation.' }];
    if (scenario === 'source blocker') {
      addressed.push({ title: 'Runtime failure', finding: 'The runtime operation fails.', action: 'Repaired the operation.' });
    }
    writeValidReply(replyPath, spawned.job, { reReview, addressed,
      ...(scenario === 'reply blocker' ? { outcome: 'partial', addressed: [],
        blockers: [{ title: ciTitle, finding: 'The test failed.', reasoning: 'A failing check still needs investigation.' }] } : {}) });
    let liveBase = originalBase;
    if (scenario === 'replayed fixture-only' || liveIdentityRefusals.includes(scenario)) {
      git('checkout', '-q', '--detach', originalBase);
      change('README.md', 'Updated base');
      git('commit', '-qm', 'Base advanced');
      liveBase = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach', failedHead);
      git('rebase', '-q', '--onto', liveBase, originalBase);
      assert.notEqual(git('rev-parse', 'HEAD'), failedHead);
      assert.equal(git('rev-parse', 'refs/remotes/origin/main'), originalBase);
    }
    if (scenario === 'foreign parent') {
      change('src/behavior.mjs', 'export const behavior = 3;');
      git('commit', '-qm', 'Unrelated intervening change');
    }
    change('test/behavior.test.mjs', '// corrected expectation');
    change('docs/changes/sample.md', 'Corrected fixture expectation');
    if (scenario.endsWith('runtime edit')) change('src/behavior.mjs', 'export const behavior = 3;');
    git('commit', '-qm', 'Repair CI fixture', '-m', `Worker-Job-Id: ${active.job.jobId}`);
    const publishedHead = git('rev-parse', 'HEAD');
    if (scenario === 'foreign push') {
      change('test/behavior.test.mjs', '// unrelated further edit');
      git('commit', '-qm', 'Unrelated change');
    }
    const liveHead = git('rev-parse', 'HEAD');
    const db = openReviewStateDb(rootDir);
    t.after(() => db.close());
    ensureReviewStateSchema(db);
    if (scenario === 'operator review') {
      recordExplicitReviewIntent(db, { repo, prNumber, headSha: liveHead, actor: 'fixture-operator',
        requestId: 'operator-review', requestedAt: new Date().toISOString() });
    }
    const requests = [];
    const previousHqRoot = process.env.HQ_ROOT;
    process.env.HQ_ROOT = hqRoot;
    t.after(() => {
      if (previousHqRoot === undefined) delete process.env.HQ_ROOT;
      else process.env.HQ_ROOT = previousHqRoot;
    });
    const result = await reconcileFollowUpJob({
      rootDir, job: spawned.job, jobPath: spawned.jobPath, isWorkerRunning: () => false, log,
      resolvePRLifecycleImpl: async () => ({ source: 'live', prState: 'open', headSha: liveHead }),
      execFileImpl: async (bin, args, options) => {
        if (bin === 'gh') {
          assert.equal(options.env.GH_DEBUG, 'api', 'replay lookups must use the metered transport');
          assert.match(args[1], new RegExp(`^repos/${repo}/`));
        }
        if (bin === 'gh' && args[1] === `repos/${repo}/pulls/${prNumber}`) {
          if (scenario === 'unreadable PR') throw new Error('fixture GitHub transport failure');
          return { stdout: JSON.stringify({
            number: prNumber, repository: repo, state: scenario === 'closed PR' ? 'closed' : 'open',
            merged_at: null, headSha: scenario === 'moved head' ? reviewedHead : liveHead,
            baseBranch: scenario === 'retargeted base' ? 'release' : 'main',
          }) };
        }
        if (bin === 'gh' && args[1].includes('/git/ref/heads/')) {
          const branch = scenario === 'retargeted base' ? 'release' : 'main';
          return { stdout: JSON.stringify({ ref: `refs/heads/${branch}`, object: {
            type: 'commit', sha: scenario === 'malformed base SHA' ? 'not-a-commit' : liveBase,
          } }) };
        }
        if (bin === 'gh' && args[1] === `repos/${repo}/branches/main` && scenario === 'malformed base SHA') {
          return { stdout: JSON.stringify({ name: 'main', commit: { sha: 'not-a-commit' } }) };
        }
        assert.equal(bin, 'git', `unexpected ${bin} call`);
        return { stdout: execFileSync(bin, args, { encoding: 'utf8' }) };
      },
      auditWorkspaceForContaminationImpl: async () => ({ suspect: [], error: null }),
      inspectRemediationCiRegressionImpl: async () => ({
        state: ['green fixture-only', 'final-round runtime edit'].includes(scenario) ? 'green' : 'pending', headSha: liveHead,
      }),
      requestReviewRereviewImpl: request => { requests.push(request); return { triggered: true, status: 'pending' }; },
      requestRereviewWakeImpl: () => ({ requested: true }),
      requestWatcherWakeImpl: () => ({ requested: true }),
      postCommentImpl: async () => ({ posted: true }),
    });
    const handoff = findFinalRemediationPushJob(rootDir, { repo, prNumber, headSha: liveHead }, log);
    const detail = JSON.stringify({ action: result.action, reason: result.reason, failure: result.job?.failure });
    if (['fixture-only', 'replayed fixture-only', 'green fixture-only', 'operator review'].includes(scenario)) {
      assert.equal(result.action, 'completed', detail);
      assert.deepEqual(result.job.remediationReply.payload.reReview, reReview);
      assert.equal(result.job.reReview.requested, false);
      assert.deepEqual(requests, []);
      assert.equal(result.job.revisionRef, failedHead);
      assert.equal(result.job.reviewBody, admission.job.reviewBody);
      assert.equal(handoff?.revisionRef, reviewedHead, JSON.stringify({ completion: result.job.completion, reReview: result.job.reReview }));
      assert.deepEqual(handoff?.completion.advisoryCiRepair, { failedHeadSha: failedHead, reviewedHeadSha: reviewedHead, headSha: publishedHead });
      assert.equal(handoff.reviewBody, reviewBody);
      const legacyFailedHead = 'f'.repeat(40);
      assert.equal(isCompletedFinalRemediationJob({
        ...handoff,
        advisoryCiRecovery: { ...handoff.advisoryCiRecovery, failedHeadSha: legacyFailedHead },
        completion: { ...handoff.completion, advisoryCiRepair: { ...handoff.completion.advisoryCiRepair, failedHeadSha: legacyFailedHead } },
        remediationPlan: { ...handoff.remediationPlan, rounds: handoff.remediationPlan.rounds.map(round =>
          ({ ...round, startHeadSha: legacyFailedHead })) },
      }), false);
      assert.equal(handoff.reReview.nextAction.action, scenario === 'green fixture-only' ? 'hammer' : 'wait-for-CI');
      const intent = priorityReviewIntent(pendingExplicitReviewIntent(db, { repo, prNumber, headSha: liveHead }));
      assert.equal(intent?.request_id, scenario === 'operator review' ? 'operator-review' : undefined);
      const claim = claimWithExhaustedHeadMergeCustody({
        db, rootDir, repo, prNumber, headSha: liveHead, base: 'main',
        readRow: () => ({ revision_ref: liveHead, rereview_requested_at: new Date().toISOString(),
          rereview_reason: exhaustedHeadVerdictReason(liveHead) }),
        hasPriorityIntent: () => priorityReviewIntent(pendingExplicitReviewIntent(db, { repo, prNumber, headSha: liveHead })),
        readDeliveredHead: () => reviewedHead,
        closureDeferral: () => isCompletedFinalRemediationJob(handoff) && handoff.revisionRef === reviewedHead
          ? 'completed-final-remediation-closure' : null,
      }, () => 'claimed');
      assert.deepEqual(claim, scenario === 'operator review' ? { claim: 'claimed' }
        : { reason: 'completed-final-remediation-closure' });
    } else if (scenario === 'final-round runtime edit') {
      assert.equal(result.action, 'completed', detail);
      assert.equal(handoff, null);
      assert.ok(result.job.advisoryCiRecovery, detail);
      assert.equal(result.job.completion.advisoryCiRepair, undefined);
      assert.equal(result.job.reReview.nextAction.action, 'review');
      assert.equal(requests[0]?.targetRevisionRef, liveHead, detail);
      assert.ok(warnings.some(message => message.includes('repair diff exceeds test, fixture, and change note scope')));
    } else {
      assert.equal(handoff, null);
      assert.equal(requests[0]?.targetRevisionRef, liveHead, detail);
      assert.equal(requests[0]?.explicitReviewRequest.actor, 'remediation-watch');
      if (liveIdentityRefusals.includes(scenario)) {
        const refusal = scenario === 'unreadable PR' ? 'live base read failed'
          : 'live base is unavailable or the PR head or base branch changed';
        assert.ok(warnings.some(message => message.includes(refusal)), warnings.join(' | '));
      }
    }
  });
}
