import test from 'node:test';
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectPrimaryReversalReview } from '../src/ama/primary-reversal-review.mjs';
import { buildReviewerExtraContext } from '../src/reviewer-prompt.mjs';
import { isEligibleForAmaClosure } from '../src/ama/eligibility.mjs';
import { evaluateMergeEligibility } from '../src/ama/merge-eligibility.mjs';
import { evaluateHammerStopHold, isRepairableNoMerge } from '../src/ama/hammer-stop-hold.mjs';
import { ensureExplicitReviewIntentSchema, pendingPrimaryReversalReviewIntent,
  primaryReversalReviewRequest, recordExplicitReviewIntent, settleExplicitReviewIntent } from '../src/explicit-review-intent.mjs';

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ar-author-line-review-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Review Fixture', '-c',
    'user.email=review@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const commitFile = (file, contents, message) => {
    writeFileSync(join(cwd, file), contents);
    git('add', '--', file);
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'base');
  const path = 'feature file.mjs';
  const base = commitFile(path, 'upstream\nexisting\n', 'Base');
  git('update-ref', 'refs/remotes/origin/base', base);
  const reviewedHead = commitFile(path, 'upstream\nauthorFeature()\nexisting\n', 'Add feature');
  return { cwd, git, path, base, reviewedHead, commitFile };
}

for (const rebase of [false, true]) {
  test(`author-line facts reach the exact-head review after a hammer ${rebase ? 'rebase' : 'edit'}`, async t => {
    const { cwd, git, path, base, reviewedHead, commitFile } = repository(t);
    if (rebase) {
      git('checkout', '--detach', base);
      const advanced = commitFile('unrelated.mjs', 'base advancement\n', 'Advance base');
      git('update-ref', 'refs/remotes/origin/base', advanced);
    }
    const headSha = commitFile(path, 'existing\n', 'Hammer change');
    const facts = await collectPrimaryReversalReview({ cwd, reviewedHead, headSha, baseRef: 'base' });
    assert.deepEqual(facts.removed, [{ file: path, line: 2, text: 'authorFeature()' }]);
    const options = {
      repo: 'fixture/repo', prNumber: 7, prContext: { headRefOid: base }, primaryReversalReview: facts,
      readTenureReviewRangeImpl: () => null, readFindingDisputeReservationsImpl: () => [],
      fetchLinkedSpecContentsImpl: async () => '', buildHardeningReviewContextImpl: () => '', log: null,
    };
    const prompt = await buildReviewerExtraContext({ ...options, reviewedHeadSha: headSha });
    assert.match(prompt, /undoes intended PR or ticket behavior/);
    assert.match(prompt, /removes behavior that no finding asked to remove/);
    assert.match(prompt, /Equivalent rewrites and requested corrections that preserve intended behavior are not findings/);
    assert.ok(prompt.includes('authorFeature()'));
    assert.doesNotMatch(await buildReviewerExtraContext({ ...options, reviewedHeadSha: base }), /authorFeature\(\)/);
  });
}

test('clean exact-head review permits merge without a trailer and a stale or blocking review refuses', t => {
  const { reviewedHead, path, commitFile } = repository(t);
  const headSha = commitFile(path, 'upstream\nreplacementFeature()\nexisting\n', 'Rewrite the feature');
  const prMetadata = { headSha, isOpen: true, isDraft: false, mergeableState: 'MERGEABLE', labels: [],
    statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }], branchProtection: { enabled: false } };
  const cfg = { enabled: true, autonomousMergeExecutionEnabled: true, branchProtection: { required: false },
    eligibility: { riskClasses: ['low'] } };
  const review = { verdict: 'approved', headSha, riskClass: 'low', remediationPending: false,
    blockingFindingState: 'known', blockingFindingCount: 0, nonBlockingFindingState: 'known', nonBlockingFindingCount: 0 };
  const eligibility = state => isEligibleForAmaClosure(state, prMetadata, cfg);
  assert.ok(eligibility({ ...review, headSha: reviewedHead }).reasons.includes('stale-review-head'));
  assert.ok(eligibility({ ...review, verdict: 'request-changes', blockingFindingCount: 1 }).reasons.includes('blocking-findings-present'));
  assert.equal(eligibility(review).eligible, true, JSON.stringify(eligibility(review).reasons));
  const final = { candidateHead: headSha, validatedHead: headSha, reviewedHead: headSha, verdict: 'settled-success',
    requiredChecks: prMetadata.statusCheckRollup, leaseHeld: true, mergeable: true, branchProtectionRequired: false, labels: [] };
  assert.equal(evaluateMergeEligibility(final).eligible, true);
  assert.ok(evaluateMergeEligibility({ ...final, reviewedHead }).reasons.includes('stale-review-head'));
  assert.ok(evaluateMergeEligibility({ ...final, leaseHeld: false }).reasons.includes('lease-not-held'));
  assert.ok(evaluateMergeEligibility({ ...final, requiredChecks: [] }).reasons.includes('ci-not-green'));
});

test('legacy preservation metadata preserves active redrive evidence requirements', () => {
  const reasons = ['primary-change-reverted', 'ci-not-green'];
  const stop = { predicate: reasons[0], reasons, refusal: { reasons: [reasons[0]] } };
  assert.equal(isRepairableNoMerge(stop), false);
  const failedChecks = [{ name: 'unit', state: 'FAILURE' }];
  assert.equal(isRepairableNoMerge({ ...stop, failedChecks }), true);
  assert.equal(isRepairableNoMerge({ ...stop, failedChecks,
    refusal: { reasons: ['blocking-findings-present'] } }), false);
});

test('archived preservation refusals redrive the closer after the existing backoff', async t => {
  const { cwd: rootDir, reviewedHead: headSha } = repository(t);
  for (const [index, reason] of ['primary-change-reverted', 'primary-change-unknown'].entries()) {
    const args = { rootDir, hqRoot: rootDir, repo: 'fixture/repo', prNumber: index + 1, headSha,
      deliverAlertImpl: () => assert.fail('legacy refusal paged'),
      readAuditImpl: () => ({ closureAuthority: 'ham-terminal-remediation', attempts: [{ headSha,
        outcome: 'failed-without-merge', reason, startedAt: '2026-01-01T00:00:00.000Z' }] }) };
    const initial = await evaluateHammerStopHold({ ...args, now: '2026-01-01T00:01:00.000Z' });
    assert.equal(initial.action, 'hold');
    assert.equal(initial.hammerStop.refusal, null);
    assert.equal(isRepairableNoMerge(initial.hammerStop), true);
    assert.equal(isRepairableNoMerge({ predicate: 'operator-hold', reasons: [reason] }), false);
    const retry = await evaluateHammerStopHold({ ...args, now: '2026-01-01T00:07:00.000Z' });
    assert.equal(retry.action, 'release');
  }
});

for (const coalesced of [false, true]) {
  test(`only active ${coalesced ? 'coalesced' : 'legacy'} handoff intents influence review admission`, t => {
    const db = new Database(':memory:');
    t.after(() => db.close());
    ensureExplicitReviewIntentSchema(db);
    const identity = { repo: 'fixture/repo', prNumber: 7, headSha: 'a'.repeat(40) };
    const requestedAt = '2026-01-01T00:00:00Z';
    if (coalesced) recordExplicitReviewIntent(db, { ...identity, requestedAt, requestId: 'operator:7', actor: 'operator' });
    const pending = recordExplicitReviewIntent(db, { ...identity, requestedAt,
      ...primaryReversalReviewRequest(identity.headSha), actor: 'primary-change-gate' });
    const intent = pendingPrimaryReversalReviewIntent(db, identity);
    assert.equal(intent.state, coalesced ? 'coalesced' : 'pending');
    assert.equal(intent.actor, 'primary-change-gate');
    settleExplicitReviewIntent(db, pending, 'hard-review-attempt-ceiling', requestedAt);
    assert.equal(pendingPrimaryReversalReviewIntent(db, identity), null);
  });
}
