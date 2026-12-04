import './helpers/registry-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gates from '../src/ama/operator-label-gates.mjs';
import { consumeNextFollowUpJob } from '../src/follow-up-remediation.mjs';
import { createFollowUpJob } from '../src/follow-up-jobs.mjs';
import { resolveSettledReviewVerdict } from '../src/adversarial-gate-status.mjs';
import { buildRemediationPrompt } from '../src/remediation-prompt-builder.mjs';
import { operatorLabelInputs } from '../src/ama/operator-label-inputs.mjs';
import { requiredFollowUpOperatorLabel } from '../src/follow-up-operator-label.mjs';

const head = 'a'.repeat(40);
const label = 'gym-freeze-port';
const clean = '## Blocking issues\n- None.\n\n## Non-blocking issues\n- None.\n\n## Verdict\nComment only\n';
const gatedBody = `## Blocking issues
- **[gym-freeze-guard]** operator-label-required:${label}

## Non-blocking issues
- None.

## Verdict
Request changes`;
const log = { log() {}, warn() {}, error() {}, info() {} };

test('retired pointer labels are ignored in legacy refusal and stopped follow-up records', () => {
  const retired = 'allow-submodule-pointer-bump';
  assert.deepEqual(operatorLabelInputs({
    awaitedInputs: [{ kind: 'operator-label', label: retired }],
    reasons: [`operator-label-required:${retired}`, 'operator-label-required:ci-cost-approved'],
  }), [{ kind: 'operator-label', label: 'ci-cost-approved' }]);
  const stopped = label => ({
    status: 'stopped', remediationPlan: { stop: { code: `operator-label-required:${label}` } },
  });
  assert.equal(requiredFollowUpOperatorLabel(stopped(retired)), null);
  assert.equal(requiredFollowUpOperatorLabel(stopped('ci-cost-approved')), 'ci-cost-approved');
});

test('REMLABEL-01: operator-only finding never dispatches; comment and page occur once', async t => {
  const oldRemediator = process.env.ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR;
  process.env.ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR = 'remediator-codex-corp';
  t.after(() => {
    if (oldRemediator === undefined) delete process.env.ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR;
    else process.env.ADVERSARIAL_REVIEW_DEFAULT_REMEDIATOR = oldRemediator;
  });
  const rootDir = mkdtempSync(join(tmpdir(), 'remlabel-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  createFollowUpJob({ branch: 'fixture/remediation', rootDir, repo: 'sample/repo', prNumber: 1, revisionRef: head,
    reviewerModel: 'claude', reviewBody: gatedBody, reviewPostedAt: '2026-10-16T12:00:00Z' });
  const comments = [];
  const pages = [];
  const args = { rootDir, promptTemplate: 'Remediate', log,
    resolvePRLifecycleImpl: async () => ({ prState: 'open', source: 'live', headSha: head }),
    postCommentImpl: async ({ body, workerClass }) => {
      assert.equal(workerClass, 'claude-code', 'the hold uses its reviewer bot without resolving remediation config');
      comments.push(body); return { posted: true };
    },
    deliverAlertImpl: async body => { pages.push(body); },
    execFileImpl: async () => { throw new Error('must not prepare or launch a worker'); },
    resolveRemediationWorkerClassImpl: async () => { throw new Error('must not route a remediator'); },
    spawnImpl: () => { throw new Error('must not spawn'); } };
  const result = await consumeNextFollowUpJob(args);
  assert.equal(result.reason, `operator-label-required:${label}`);
  assert.equal(result.job.remediationWorker.state, 'never-spawned');
  assert.equal(result.job.commentDeliveryExemption, 'no-remediation-started');
  assert.equal(result.job.remediationPlan.rounds.at(-1).spawnedAt, undefined);
  assert.equal((await consumeNextFollowUpJob(args)).reason, 'no-pending-jobs');
  const classification = gates.classifyOperatorGatedFindings(gatedBody);
  await gates.holdForOperatorLabels({ ...args, repo: 'sample/repo', prNumber: 1, headSha: head,
    gates: classification.gated.map(({ check, label, reason }) => ({ check, label, reason })) });
  assert.equal(comments.length, 1);
  assert.equal(pages.length, 1);
  assert.equal(readdirSync(join(rootDir, 'data', 'operator-label-holds')).some(name => name.endsWith('.lock')), false);
  assert.match(comments[0], /gym-freeze-port/);
  assert.match(comments[0], /leave the guarded changes in place/);
});

test('operator hold retries an unposted comment without repaging and releases each claim', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'remlabel-comment-retry-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  let comments = 0;
  let pages = 0;
  const args = { rootDir, repo: 'sample/repo', prNumber: 1, headSha: head, logger: log,
    gates: gates.classifyOperatorGatedFindings(gatedBody).gated.map(({ check, label, reason }) => ({ check, label, reason })),
    now: '2026-10-16T12:00:00Z',
    postCommentImpl: async () => ({ posted: ++comments > 1 }),
    deliverAlertImpl: async () => { pages++; } };
  const dir = join(rootDir, 'data', 'operator-label-holds');
  for (let attempt = 0; attempt < 3; attempt++) {
    await gates.holdForOperatorLabels(args);
    const files = readdirSync(dir);
    assert.equal(files.some(name => name.endsWith('.lock')), false);
    const receipt = JSON.parse(readFileSync(join(dir, files.find(name => name.endsWith('.json'))), 'utf8'));
    assert.equal(receipt.commentedAt, attempt === 0 ? null : args.now);
    assert.equal(receipt.alertedAt, args.now);
  }
  assert.equal(comments, 2, 'only the unposted comment retries');
  assert.equal(pages, 1, 'comment retry must not redeliver the alert');
});

for (const [prState, headSha, expected] of [
  ['closed', head, 'pr-closed'], ['merged', head, 'pr-merged'],
  ['open', 'b'.repeat(40), 'stale-review-head'],
]) {
  test(`operator-only review respects lifecycle before paging: ${expected}`, async t => {
    const rootDir = mkdtempSync(join(tmpdir(), 'remlabel-lifecycle-'));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    createFollowUpJob({ branch: 'fixture/remediation', rootDir, repo: 'sample/repo', prNumber: 1, revisionRef: head,
      reviewerModel: 'claude', reviewBody: gatedBody, reviewPostedAt: '2026-10-16T12:00:00Z' });
    let lifecycleReads = 0;
    const result = await consumeNextFollowUpJob({ rootDir, promptTemplate: 'Remediate', log,
      resolvePRLifecycleImpl: async () => { lifecycleReads++; return { prState, headSha, source: 'live' }; },
      postCommentImpl: async ({ body }) => {
        assert.doesNotMatch(body, /Operator-gated review held/);
        return { posted: true };
      },
      deliverAlertImpl: async () => assert.fail('obsolete PR must not page'),
      execFileImpl: async () => assert.fail('obsolete PR must not prepare a worker'),
      spawnImpl: () => assert.fail('obsolete PR must not spawn') });
    assert.equal(result.reason, expected);
    assert.equal(result.job.status, 'stopped');
    assert.equal(lifecycleReads, 1);
    assert.equal(result.job.remediationWorker.state, 'never-spawned');
  });
}

test('REMLABEL-01: mixed findings restrict the prompt to actionable fixes and preserve gated changes', () => {
  const body = gatedBody.replace('## Blocking issues', '## Blocking issues\n- **Repair parser** — reject malformed input.');
  const classification = gates.classifyOperatorGatedFindings(body);
  assert.equal(classification.allGated, false);
  assert.equal(classification.gated.length, 1);
  assert.equal(classification.actionable.length, 1);
  const prompt = buildRemediationPrompt({ jobId: 'sample-job', repo: 'sample/repo', prNumber: 1,
    baseBranch: 'main', reviewBody: body }, { template: 'Remediate', remediationReplyPath: '/tmp/sample/reply.json' });
  assert.match(prompt, /Only these blocking findings may be remediated:.*Repair parser/);
  assert.match(prompt, /Leave their changes in place/);
  assert.match(prompt, /Do not edit or restore/);
  assert.match(prompt, /Report them in blockers/);
});

test('REMLABEL-01: every staged remediator uses the guarded publisher and bounded lease replay', () => {
  for (const currentRound of [0, 1, 2]) {
    const prompt = buildRemediationPrompt({ jobId: 'sample-job', repo: 'sample/repo', prNumber: 1,
      baseBranch: 'main', branch: 'topic', revisionRef: head, reviewBody: gatedBody,
      remediationPlan: { currentRound, maxRounds: 3 } }, { remediationReplyPath: '/tmp/sample/reply.json' });
    assert.match(prompt, /remediation-publish\.mjs/);
    assert.match(prompt, /--previous-head 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'/);
    assert.match(prompt, /--expected-remote-sha <fresh-remote-sha>/);
    assert.match(prompt, /Retry (?:that stale-head replay )?at most three times/);
    assert.match(prompt, /diff-guard refusal is terminal/);
    assert.doesNotMatch(prompt, /git push --force-with-lease/);
  }
});


test('REMLABEL-01: closer classification uses the current review body after an operator hold', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'remlabel-settled-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const args = { repo: 'sample/repo', prNumber: 1, currentHeadSha: head,
    reviewRow: { review_status: 'posted', reviewer_head_sha: head },
    latestJobFinder: () => ({ status: 'stopped', revisionRef: head, reviewBody: gatedBody }),
    capturedReviewerPassFinder: () => null };
  const held = resolveSettledReviewVerdict(rootDir, { ...args, liveHeadReview: { resolved: true, bodies: [gatedBody] } });
  assert.equal(held.remediationPending, false);
  assert.equal(held.operatorLabelFindings.allGated, true);
  const fresh = resolveSettledReviewVerdict(rootDir, { ...args, liveHeadReview: { resolved: true, bodies: [clean] } });
  assert.equal(fresh.operatorLabelFindings.allGated, false);
  assert.equal(fresh.blockingFindingCount, 0);
  const unknown = resolveSettledReviewVerdict(rootDir, { ...args, liveHeadReview: { resolved: false } });
  assert.equal(unknown.operatorLabelFindings, null);
});


test('HAMMERNOCI-01: every remediator stage declines CI work and records follow-up-only findings', () => {
  for (const options of [{ currentRound: 0 }, { currentRound: 1 }, { currentRound: 2 }, { currentRound: 2, finalRound: 'comment-only' }]) {
    const prompt = buildRemediationPrompt({ jobId: 'sample-job', repo: 'sample/repo', prNumber: 1,
      baseBranch: 'main', branch: 'topic', revisionRef: head, reviewBody: clean,
      finalRound: options.finalRound,
      remediationPlan: { currentRound: options.currentRound, maxRounds: 3 } },
    { remediationReplyPath: '/fixture/reply.json' });
    assert.match(prompt, /operator-only CI rules take precedence over finding and CI repair requests/i);
    assert.match(prompt, /Never edit `\.github\/workflows\/` or add CI checks, CI suites, ci-mirror manifest entries, required checks, gates, ratchets, guards or override labels/);
    assert.match(prompt, /corresponding `pushback\[\]\.reasoning` field of the remediation reply as "declined: CI changes are operator-only"; change nothing for that finding/);
    assert.match(prompt, /recommends "track under a dedicated ticket" or "follow-up", record it in `followUps\[\]`; use `pushback\[\]` as well when blocking-finding accountability requires it/);
  }
});
