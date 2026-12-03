import { readFileSync } from 'node:fs';
import { fetchHammerHeadRange } from '../src/ama/hammer-head-validation.mjs';
import { primaryChangeFixture } from './helpers/primary-change.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { isEligibleForAmaClosure, __testables__ } from '../src/ama/eligibility.mjs';
import { checkPrimaryChange } from '../src/ama/primary-change.mjs';
import { primaryChangeExactReviewEvidence } from '../src/ama/primary-change.mjs';
import { recoverStrandedCloserHead } from '../src/ama/closer-head-recovery.mjs';
import { buildHamTerminalRemediationEvidenceFromGroundTruth } from '../src/ama/dispatch-closer.mjs';
import { parseCommitTrailers } from '../src/ama/ham-provenance.mjs';
import { isTerminalCloserCommitIdentity } from '../src/head-closer-commit-suppression.mjs';
import { DEFAULT_ADVERSARIAL_GATE_CONTEXT } from '../src/adversarial-gate-context.mjs';

const GATE_CONTEXT = DEFAULT_ADVERSARIAL_GATE_CONTEXT;
const ENV = { ADV_GATE_STATUS_CONTEXT: GATE_CONTEXT };

for (const [name, overrides, repairable] of [
  ['red CI', { prMetadata: { statusCheckRollup: [{ name: 'synthetic-check', conclusion: 'FAILURE' }] } }, true],
  ['conflict', { prMetadata: { mergeableState: 'CONFLICTING' } }, true],
  ['findings', { reviewState: { verdict: 'request-changes', blockingFindingCount: 1 } }, true],
  ['closed', { prMetadata: { isOpen: false } }, false],
  ['draft', { prMetadata: { isDraft: true } }, false],
  ['hold', { prMetadata: { labels: ['do-not-merge'] } }, false],
  ['risk', { reviewState: { riskClass: 'unknown' } }, false],
  ['protection', { prMetadata: { branchProtection: { requiredContexts: [] } } }, false],
  ['disabled', { cfg: { enabled: false } }, false],
]) test(`repair admission retains existing structural restrictions: ${name}`, () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture(overrides);
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.repairAdmission.ok, repairable);
  assert.equal(result.eligible, false, 'repair admission never grants merge permission');
});

/**
 * Default eligible fixture: every gate passes. Each test below mutates ONE
 * gate at a time to verify the predicate fails on exactly that one gate
 * (and that the other gates stay green in `result.trace`).
 */
function eligibleFixture(overrides = {}) {
  const headSha = 'abc12345';
  const reviewState = {
    verdict: 'approved',
    headSha,
    riskClass: 'low',
    remediationPending: false,
    operatorApprovedEvidence: null,
    blockingFindingCount: 0,
    blockingFindingState: 'known',
    nonBlockingFindingCount: 0,
    nonBlockingFindingState: 'known',
    prAuthor: 'codex-worker-bot',
    reviewerFamily: 'claude',
    ...overrides.reviewState,
  };
  const prMetadata = {
    prNumber: 1234,
    headSha,
    isOpen: true,
    isDraft: false,
    mergeableState: 'MERGEABLE',
    labels: [],
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'test', conclusion: 'SUCCESS' },
    ],
    branchProtection: { requiredContexts: [GATE_CONTEXT] },
    author: 'codex-worker-bot',
    ...overrides.prMetadata,
  };
  const cfg = {
    enabled: true,
    strictNonBlockingRemediation: true,
    workerClass: 'codex',
    mergeMethod: 'squash',
    eligibility: {
      riskClasses: ['low'],
      fastMergeLabels: ['fast-merge:test-fixtures', 'fast-merge:docs'],
    },
    branchProtection: {},
    ...overrides.cfg,
  };
  return { reviewState, prMetadata, cfg };
}

// ---------------------------------------------------------------------------
// Truth-table sanity: the fully-eligible default fixture is eligible.
// ---------------------------------------------------------------------------

test('eligible: a settled-success Approved review with all gates green is eligible', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture();
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.deepEqual(result.reasons, []);
  assert.equal(result.trace.verdict.settledSuccess, true);
  assert.equal(result.trace.riskClass.allowed, true);
  assert.equal(result.trace.ciGreen.green, true);
  assert.equal(result.trace.branchProtection.ok, true);
  assert.deepEqual(result.trace.blockLabels, []);
});

test('eligible: Comment-only (clean) settled-success is eligible', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'comment-only' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

test('not eligible: Comment-only with open non-blocking findings requires remediation in strict mode', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
  assert.equal(result.trace.verdict.settledSuccess, false);
  assert.equal(result.trace.verdict.nonBlockingFindings.count, 1);
});

test('eligible: Comment-only with explicit None non-blocking section remains a direct close', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.settledSuccess, true);
  assert.deepEqual(result.reasons, []);
});

test('not eligible: settled-success with unknown non-blocking state fails closed in strict mode', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'unknown',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.ok(result.reasons.includes('non-blocking-findings-unknown'));
  assert.equal(result.trace.verdict.nonBlockingFindings.known, false);
  assert.equal(result.trace.verdict.settledSuccess, false);
});

test('eligible: omitted domain remediation policy defers non-blocking findings', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      nonBlockingFindingCount: 2,
      nonBlockingFindingState: 'known',
    },
    cfg: { strictNonBlockingRemediation: undefined },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.strictNonBlockingRemediation, false);
  assert.equal(result.trace.verdict.settledSuccess, true);
});

test('eligible: current-head operator-approved waives strict non-blocking finding gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'comment-only',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, true);
  assert.ok(!result.reasons.includes('non-blocking-findings-present'));
});

test('eligible: canonical rebase coverage clears stale-review-head', () => {
  const reviewedHead = '11111111';
  const currentHead = '22222222';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { headSha: reviewedHead },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    rebaseReviewCoverage: {
      active: true,
      reviewedHead,
      currentHead,
      evidence: 'content_equivalent_rebased_head',
      contentEquivalence: {
        equivalent: true,
        reviewedCount: 1,
        rebasedCount: 1,
        dropped: [],
        added: [],
      },
    },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(!result.reasons.includes('stale-review-head'));
  assert.equal(
    result.trace.headMatch.rebaseReviewCoverage.marker,
    'content_equivalent_rebased_head',
  );
});

// STALECLOSER-03: the shared closer-authored-stale predicate clears the stale
// head only for the exact reviewed/current pair it judged eligible.
for (const [label, closerAuthoredStale, cleared] of [
  ['eligible exact pair', { eligible: true, reviewedHead: '11111111', currentHead: '22222222' }, true],
  ['retry', { eligible: false, decision: 'retry', reviewedHead: '11111111', currentHead: '22222222' }, false],
  ['other current head', { eligible: true, reviewedHead: '11111111', currentHead: '33333333' }, false],
  ['other reviewed head', { eligible: true, reviewedHead: '44444444', currentHead: '22222222' }, false],
]) {
  test(`STALECLOSER-03 closer-authored stale evidence (${label}) ${cleared ? 'clears' : 'keeps'} stale-review-head`, () => {
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      reviewState: { headSha: '11111111' },
      prMetadata: { headSha: '22222222' },
    });
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV, closerAuthoredStale });
    assert.equal(result.reasons.includes('stale-review-head'), !cleared, JSON.stringify(result.reasons));
    assert.equal(result.trace.headMatch.closerAuthoredStale, cleared);
    if (cleared) assert.equal(result.eligible, true, JSON.stringify(result.reasons));
  });
}

test('not eligible: empty patch-id rebase coverage keeps stale-review-head', () => {
  const reviewedHead = '11111111';
  const currentHead = '22222222';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { headSha: reviewedHead },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    rebaseReviewCoverage: {
      active: true,
      reviewedHead,
      currentHead,
      evidence: 'content_equivalent_rebased_head',
      contentEquivalence: {
        equivalent: true,
        reviewedCount: 0,
        rebasedCount: 0,
        dropped: [],
        added: [],
      },
    },
  });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('stale-review-head'));
  assert.equal(
    result.trace.headMatch.rebaseReviewCoverage.checks.contentEquivalenceNonEmpty,
    false,
  );
});

test('not eligible: rebase coverage ignores legacy enabled and marker aliases', () => {
  const reviewedHead = '11111111';
  const currentHead = '22222222';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { headSha: reviewedHead },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    rebaseReviewCoverage: {
      enabled: true,
      reviewedHead,
      currentHead,
      marker: 'content_equivalent_rebased_head',
      contentEquivalence: {
        equivalent: true,
        reviewedCount: 1,
        rebasedCount: 1,
        dropped: [],
        added: [],
      },
    },
  });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('stale-review-head'));
  assert.equal(result.trace.headMatch.rebaseReviewCoverage.checks.active, false);
  assert.equal(result.trace.headMatch.rebaseReviewCoverage.checks.marker, false);
});

test('eligible: watcher-recorded trailer-only head delta clears stale-review-head', () => {
  const reviewedHead = '11111111';
  const currentHead = '22222222';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { headSha: reviewedHead },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    nonReviewableHeadDelta: {
      active: true,
      evidence: 'non_reviewable_head_delta',
      reviewedHead,
      currentHead,
      reason: 'closer-commit-trailer',
      suppression: {
        suppressed: true,
        reason: 'closer-commit-trailer',
        matched: 'Closed-By',
      },
      commit: {
        sha: currentHead,
        parentSha: reviewedHead,
        changedFiles: [],
      },
    },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(!result.reasons.includes('stale-review-head'));
  assert.equal(result.trace.headMatch.nonReviewableHeadDelta.marker, 'non_reviewable_head_delta');
  assert.equal(result.trace.headMatch.nonReviewableHeadDelta.checks.emptyDiff, true);
});

test('not eligible: trailer-marked head with a real code delta keeps stale-review-head', () => {
  const reviewedHead = '11111111';
  const currentHead = '22222222';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { headSha: reviewedHead },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    nonReviewableHeadDelta: {
      active: true,
      evidence: 'non_reviewable_head_delta',
      reviewedHead,
      currentHead,
      reason: 'closer-commit-trailer',
      suppression: {
        suppressed: true,
        reason: 'closer-commit-trailer',
        matched: 'Closed-By',
      },
      commit: {
        sha: currentHead,
        parentSha: reviewedHead,
        changedFiles: ['runtime/agent.js'],
      },
    },
  });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('stale-review-head'));
  assert.equal(result.trace.headMatch.nonReviewableHeadDelta.checks.emptyDiff, false);
});

test('not eligible: blocking findings still refuse despite trailer-only head delta', () => {
  const reviewedHead = '11111111';
  const currentHead = '22222222';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    nonReviewableHeadDelta: {
      active: true,
      evidence: 'non_reviewable_head_delta',
      reviewedHead,
      currentHead,
      reason: 'closer-commit-trailer',
      suppression: {
        suppressed: true,
        reason: 'closer-commit-trailer',
        matched: 'Closed-By',
      },
      commit: {
        sha: currentHead,
        parentSha: reviewedHead,
        changedFiles: [],
      },
    },
  });
  assert.equal(result.eligible, false);
  assert.ok(!result.reasons.includes('stale-review-head'));
  assert.ok(result.reasons.includes('blocking-findings-present'));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.equal(result.trace.headMatch.ok, true);
});

test('eligible: current-head HAM terminal remediation clears stale reviewed head', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ headSha: currentHead, parentSha: reviewedHead }),
  });

  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.headMatch.ok, true);
  assert.equal(result.trace.headMatch.hamTerminalRemediation, true);
  assert.ok(!result.reasons.includes('stale-review-head'));
});

test('eligible: validated HAM terminal remediation merges WITHOUT an exhausted review cycle (operator 2026-08-05)', () => {
  // The hammer's contract is remediate -> rebase -> MERGE. A validated (.ok) HAM
  // terminal remediation is the terminal merge authority on its own; it does NOT
  // require the review cycle to be exhausted / finalHammer.active, and NO fresh
  // settled-success verdict or re-review of the remediated head is required.
  // This is the exact setup that already merged when reviewCycleExhausted: true;
  // it must now ALSO merge when the cycle is not exhausted.
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: false,
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ headSha: currentHead, parentSha: reviewedHead }),
  });

  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(!result.reasons.includes('verdict-not-settled-success'));
  assert.ok(!result.reasons.includes('blocking-findings-present'));
});

test('not eligible: validated HAM terminal remediation on a NON-exhausted cycle still blocks on red CI (structural gate survives new authority)', () => {
  // Guard for the 2026-08-05 change: waiving the adversarial verdict/finding gates
  // for a validated .ok remediation must NOT waive structural safety gates. Red CI
  // still blocks even without an exhausted cycle.
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: false,
    },
    prMetadata: {
      headSha: currentHead,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' }],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ headSha: currentHead, parentSha: reviewedHead }),
  });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('ci-not-green'));
});

test('not eligible: current-head HAM terminal remediation does not waive structural hard gates', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const base = {
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: currentHead },
  };
  const options = {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ headSha: currentHead, parentSha: reviewedHead }),
  };

  const redCi = eligibleFixture({
    ...base,
    prMetadata: {
      ...base.prMetadata,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' }],
    },
  });
  const redCiResult = isEligibleForAmaClosure(redCi.reviewState, redCi.prMetadata, redCi.cfg, options);
  assert.equal(redCiResult.eligible, false);
  assert.ok(redCiResult.reasons.includes('ci-not-green'));
  assert.ok(!redCiResult.reasons.includes('stale-review-head'));

  const nonMergeable = eligibleFixture({
    ...base,
    prMetadata: {
      ...base.prMetadata,
      mergeableState: 'DIRTY',
    },
  });
  const nonMergeableResult = isEligibleForAmaClosure(
    nonMergeable.reviewState,
    nonMergeable.prMetadata,
    nonMergeable.cfg,
    options,
  );
  assert.equal(nonMergeableResult.eligible, false);
  assert.ok(nonMergeableResult.reasons.includes('pr-not-mergeable'));
  assert.ok(!nonMergeableResult.reasons.includes('stale-review-head'));

  const mismatchedHead = eligibleFixture({
    ...base,
    prMetadata: { headSha: 'feedface' },
  });
  const mismatchedHeadResult = isEligibleForAmaClosure(
    mismatchedHead.reviewState,
    mismatchedHead.prMetadata,
    mismatchedHead.cfg,
    options,
  );
  assert.equal(mismatchedHeadResult.eligible, false);
  assert.ok(mismatchedHeadResult.reasons.includes('stale-review-head'));
});

test('not eligible: ambiguous HAM audit evidence does not clear stale reviewed head', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: { active: true },
  });

  assert.equal(result.eligible, false);
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.trace.headMatch.hamTerminalRemediation, false);
  assert.ok(result.reasons.includes('stale-review-head'));
});

// ---------------------------------------------------------------------------
// Verdict gate (SPEC §4.2 #1)
// ---------------------------------------------------------------------------

test('not eligible: Request-changes verdict without operator-approved override', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.equal(result.trace.verdict.settledSuccess, false);
});

test('eligible: Request-changes with current-head operator-approved override', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_abc',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, true);
});

test('eligible: same-login operator-approved override is allowed at single-operator scale', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'codex-worker-bot',
        eventId: 'LE_self',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, true);
});

test('eligible: bot-applied operator-approved is honored and audited in observe mode', () => {
  const logs = [];
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'codex-worker-bot',
        eventId: 'LE_bot_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: {
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'observe',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    logger: { info: (line) => logs.push(JSON.parse(line)) },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, true);
  assert.equal(result.trace.verdict.operatorMutationAudit.event, 'operator_mutation_audit');
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.honored, true);
  assert.equal(logs[0].event, 'operator_mutation_audit');
});

test('not eligible: unknown-actor operator-approved is ignored and audited in observe mode', () => {
  const logs = [];
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'unknown',
        eventId: 'LE_unknown_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: {
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'observe',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    logger: { info: (line) => logs.push(JSON.parse(line)) },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.honored, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.reason, 'operator-provenance-missing');
  assert.equal(logs[0].event, 'operator_mutation_audit');
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('not eligible: bot-applied operator-approved is ignored and audited in enforce mode', () => {
  const logs = [];
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'codex-worker-bot',
        eventId: 'LE_bot_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: {
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'enforce',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    logger: { info: (line) => logs.push(JSON.parse(line)) },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.honored, false);
  assert.equal(logs[0].event, 'operator_mutation_audit');
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('not eligible: stale bot-applied operator-approved is still audited', () => {
  const logs = [];
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      headSha: 'old-reviewed-head',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'stale-head',
        actor: 'codex-worker-bot',
        eventId: 'LE_stale_bot_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: {
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'enforce',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    logger: { info: (line) => logs.push(JSON.parse(line)) },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.honored, false);
  assert.equal(logs[0].event, 'operator_mutation_audit');
  assert.equal(logs[0].actor, 'codex-worker-bot');
  assert.ok(result.reasons.includes('stale-review-head'));
});

test('eligible: allowlisted human-applied operator-approved is honored and remains head-bound', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      headSha: 'old-reviewed-head',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'Paul-The-Operator',
        eventId: 'LE_human_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: {
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'enforce',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, true);
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, true);
  assert.ok(!result.reasons.includes('stale-review-head'));

  const stale = isEligibleForAmaClosure(
    {
      ...reviewState,
      operatorApprovedEvidence: {
        ...reviewState.operatorApprovedEvidence,
        observedRevisionRef: 'stale-head',
      },
    },
    prMetadata,
    cfg,
    { env: ENV },
  );
  assert.equal(stale.trace.verdict.operatorOverride, false);
  assert.ok(stale.reasons.includes('stale-review-head'));
});

test('not eligible: missing operator-approved actor is non-allowlisted in enforce mode', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: null,
        eventId: 'LE_missing_actor',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: {
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'enforce',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.actor, null);
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
});

test('not eligible: stale operator-approved evidence (head changed since label) is ignored', () => {
  // SPEC §4.2 #4 / §6 AC#7 — operator-approved label events that were applied
  // at a stale head do NOT clear the verdict gate. The review itself is still
  // current (so the review-based head-match passes), but the override branch
  // is unavailable because the evidence is no longer head-scoped.
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        // OLD head — does not match the PR's current head.
        observedRevisionRef: 'OLD-head-1111111',
        actor: 'paul-the-operator',
        eventId: 'LE_stale',
        observedAt: '2026-06-10T18:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  // Verdict gate falls through because the override is stale.
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.equal(result.trace.verdict.operatorOverride, false);
  // The review-based head-match still passes (review head == current head),
  // so stale-review-head is NOT in reasons — proves the stale label is
  // rejected on its own terms, not on a coincidental head mismatch.
  assert.ok(!result.reasons.includes('stale-review-head'));
});

test('not eligible: operator-approved evidence is ignored after the label is removed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: [] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_revoked_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

// ---------------------------------------------------------------------------
// Risk-class gate (SPEC §4.2 #3)
// ---------------------------------------------------------------------------

test('not eligible: high risk class is not in the default `low` allowlist', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'high' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
  assert.equal(result.trace.riskClass.allowed, false);
});

test('eligible: medium risk class passes when the operator extends `risk_classes`', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'medium' },
    cfg: {
      eligibility: {
        riskClasses: ['low', 'medium'],
        fastMergeLabels: ['fast-merge:test-fixtures', 'fast-merge:docs'],
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

test('not eligible: merge-agent-requested fallback label does not satisfy the AMA risk gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved', 'merge-agent-requested'] },
    reviewState: {
      riskClass: 'critical',
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    mergeAgentRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_merge_requested',
      observedAt: '2026-06-10T20:00:00Z',
    },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.permitted, false);
  assert.equal(result.trace.verdict.operatorOverride, true);
  assert.equal(result.trace.riskClass.adversarialMergeRequestedOverride, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('eligible: critical risk class requires current-head adversarial-merge-requested plus operator-approved', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved', 'adversarial-merge-requested'] },
    reviewState: {
      riskClass: 'critical',
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_merge_requested',
      observedAt: '2026-06-10T20:01:00Z',
    },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.riskClass.permitted, true);
  assert.equal(result.trace.riskClass.requiresTwoKey, true);
});

test('not eligible: adversarial-merge-requested from PR author is rejected', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved', 'adversarial-merge-requested'] },
    reviewState: {
      riskClass: 'critical',
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: prMetadata.author,
      eventId: 'LE_self_request',
      observedAt: '2026-06-10T20:01:00Z',
    },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, true);
  assert.equal(result.trace.riskClass.adversarialMergeRequestedOverride, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('not eligible: adversarial-merge-requested evidence is ignored after the label is removed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      riskClass: 'critical',
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_revoked_merge_requested',
      observedAt: '2026-06-10T20:01:00Z',
    },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.adversarialMergeRequestedOverride, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('not eligible: `unknown` risk class is never in the default allowlist', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'unknown' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

// ---------------------------------------------------------------------------
// `eligibility.high_risk_requires_two_key` — opt-out that lets AMA be the
// single authority for EVERY risk class. Default true preserves the two-key
// requirement for high/critical; `unknown` is never waived.
// ---------------------------------------------------------------------------

// Full eligibility sub-config (the fixture spread replaces `cfg.eligibility`
// wholesale, so each override must restate every key the predicate reads).
const eligibilityCfg = (highRiskRequiresTwoKey, riskClasses = ['low', 'medium', 'high', 'critical']) => ({
  eligibility: {
    riskClasses,
    fastMergeLabels: ['fast-merge:test-fixtures', 'fast-merge:docs'],
    highRiskRequiresTwoKey,
  },
});

test('eligible: high risk closes single-key when high_risk_requires_two_key=false and high is allowlisted', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'high' },
    cfg: eligibilityCfg(false),
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.riskClass.requiresTwoKey, false);
  assert.equal(result.trace.riskClass.highRiskRequiresTwoKey, false);
  assert.equal(result.trace.riskClass.permitted, true);
});

test('eligible: critical risk closes single-key when high_risk_requires_two_key=false and critical is allowlisted', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'critical' },
    cfg: eligibilityCfg(false),
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.riskClass.requiresTwoKey, false);
  assert.equal(result.trace.riskClass.permitted, true);
});

test('not eligible: `unknown` risk still requires two-key even when high_risk_requires_two_key=false', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'unknown' },
    cfg: eligibilityCfg(false),
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.requiresTwoKey, true);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('not eligible: high risk single-key still requires high in the allowlist', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'high' },
    // knob waives two-key, but high is NOT in risk_classes -> still refused.
    cfg: eligibilityCfg(false, ['low', 'medium']),
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.requiresTwoKey, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('not eligible: final hammer does not waive a missing high-risk allowlist entry', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      riskClass: 'high',
      reviewCycleExhausted: true,
    },
    // High/critical may be single-key, but only when the class is configured.
    cfg: eligibilityCfg(false, ['low', 'medium']),
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.requiresTwoKey, false);
  assert.equal(result.trace.riskClass.finalHammerWaivable, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
  assert.ok(!result.trace.finalHammer.waived.includes('risk-class-not-permitted'));
});

test('not eligible: high risk still requires two-key by default (knob unset) even if allowlisted', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { riskClass: 'high' },
    // highRiskRequiresTwoKey omitted -> predicate defaults it to true.
    cfg: {
      eligibility: {
        riskClasses: ['low', 'medium', 'high', 'critical'],
        fastMergeLabels: ['fast-merge:test-fixtures', 'fast-merge:docs'],
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.requiresTwoKey, true);
  assert.equal(result.trace.riskClass.highRiskRequiresTwoKey, true);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

// ---------------------------------------------------------------------------
// CI-green gate (SPEC §4.2 #5)
// ---------------------------------------------------------------------------

test('not eligible: a failing external check fails CI gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: {
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' },
      ],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.equal(result.trace.ciGreen.green, false);
});

test('not eligible: a pending external check fails CI gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: {
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' },
        { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' },
      ],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('ci-not-green'));
});

test('not eligible: missing statusCheckRollup fails closed as unknown CI', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { statusCheckRollup: undefined },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.equal(result.trace.ciGreen.conclusion, null);
});

test('not eligible: malformed statusCheckRollup object fails closed as unknown CI', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { statusCheckRollup: {} },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.equal(result.trace.ciGreen.conclusion, null);
});

test('not eligible: only the adversarial-review self-gate is present → CI fails closed (EMPTY-CHECKS)', () => {
  // SPEC §4.2 #5 — the classifier still excludes the adversarial-review
  // pipeline's own status context to avoid circular gating. But EMPTY-CHECKS
  // retired the fail-open empty-rollup branch: once the self-gate is excluded
  // the relevant rollup is empty, which now classifies `null` (unknown), so a
  // PR with zero external checks is NOT eligible (accrues `ci-not-green`).
  // This converges with the MSM merge predicate, which already failed closed
  // on empty. The daemon clean-park path surfaces such a PR to operators
  // (EMPTY-CHECKS Fix 2) rather than silently holding it.
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: {
      statusCheckRollup: [
        // Adversarial-review's own gate, in the failing state — still excluded
        // from the AMA classifier per SPEC §4.2 #5, leaving an empty rollup.
        { __typename: 'StatusContext', context: GATE_CONTEXT, state: 'FAILURE' },
      ],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.equal(result.trace.ciGreen.conclusion, null);
});

// ---------------------------------------------------------------------------
// Branch-protection gate (SPEC §4.2 #9 + AC#8)
// ---------------------------------------------------------------------------

test('not eligible: branch protection does NOT require the configured gate context', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { branchProtection: { requiredContexts: ['unrelated/ci'] } },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('branch-protection-missing-gate'));
  assert.equal(result.trace.branchProtection.ok, false);
});

test('not eligible: branch protection has no required contexts at all', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { branchProtection: { requiredContexts: [] } },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('branch-protection-missing-gate'));
});

test('not eligible: forbidden branch-protection evidence still fails closed and stays explicit in trace', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: {
      branchProtection: {
        requiredContexts: [],
        reason: 'branch-protection-forbidden',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('branch-protection-missing-gate'));
  assert.equal(result.trace.branchProtection.observedReason, 'branch-protection-forbidden');
  assert.deepEqual(result.trace.branchProtection.requiredContexts, []);
});

test('eligible: branch_protection.required=false drops ONLY the gate requirement (plan without branch protection)', () => {
  // Simulates a repo whose GitHub plan offers no branch protection: the
  // gate context can never be present, so the operator opts out via
  // roles.adversarial.merge_authority.branch_protection.required=false.
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { branchProtection: { requiredContexts: [] } },
    cfg: {
      branchProtection: {
        required: false,
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(!result.reasons.includes('branch-protection-missing-gate'));
  assert.equal(result.trace.branchProtection.required, false);
  assert.equal(result.trace.branchProtection.ok, true);
  assert.equal(result.trace.branchProtection.waived, true);
  assert.equal(result.trace.branchProtection.auditReason, 'branch_protection_requirement_waived');
});

test('not eligible: branch_protection.required=false still enforces every OTHER §4.2 gate', () => {
  // Opting out of branch protection must NOT weaken any other hard gate.
  // Here a blocking finding is present, so the PR stays ineligible even
  // though the branch-protection gate is waived.
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { blockingFindingCount: 1, blockingFindingState: 'known' },
    prMetadata: { branchProtection: { requiredContexts: [] } },
    cfg: {
      branchProtection: {
        required: false,
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(!result.reasons.includes('branch-protection-missing-gate'));
  assert.ok(result.reasons.includes('blocking-findings-present'));
});

// ---------------------------------------------------------------------------
// Hard-stop label gate (SPEC §4.2 #6)
// ---------------------------------------------------------------------------

test('not eligible: `adversarial-merge-blocked` label always fails closed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['adversarial-merge-blocked'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('label-adversarial-merge-blocked'));
});

test('not eligible: `do-not-merge` label fails closed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: [{ name: 'do-not-merge' }] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('label-do-not-merge'));
});

for (const label of [
  'merge-agent-skip',
  'do-not-merge',
  'no-merge-hold',
  'adversarial-merge-blocked',
]) {
  test(`not eligible: GitHub-style ${label} label object fails closed`, () => {
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      prMetadata: { labels: [{ name: label }] },
    });
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
    assert.equal(result.eligible, false);
    assert.ok(result.reasons.includes(`label-${label}`));
  });
}

test('HAMCLOSE-01 diagnostic stuck label does not require scoped recovery evidence', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['merge-agent-stuck'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true);
  assert.deepEqual(result.trace.blockLabels, []);
});

test('eligible: `merge-agent-stuck` label cleared by current-head merge-agent-requested recovery evidence', () => {
  // SPEC §4.2 #6 — the merge-agent-stuck carve-out for documented recovery.
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['merge-agent-stuck', 'merge-agent-requested'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    recoveryEvidence: {
      kind: 'merge-agent-requested',
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_recovery',
      observedAt: '2026-06-10T20:30:00Z',
    },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.deepEqual(result.trace.blockLabels, []);
});

test('eligible: `merge-agent-stuck` recovery allows same-login merge-agent-requested evidence', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['merge-agent-stuck', 'merge-agent-requested'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    recoveryEvidence: {
      kind: 'merge-agent-requested',
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'codex-worker-bot',
      eventId: 'LE_self_recovery',
      observedAt: '2026-06-10T20:30:00Z',
    },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.deepEqual(result.trace.blockLabels, []);
});

test('HAMCLOSE-01 diagnostic stuck label does not depend on operator approval', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['merge-agent-stuck', 'operator-approved'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    recoveryEvidence: {
      kind: 'operator-approved',
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_wrong_recovery',
      observedAt: '2026-06-10T20:30:00Z',
    },
  });
  assert.equal(result.eligible, true);
  assert.deepEqual(result.trace.blockLabels, []);
});

test('HAMCLOSE-01 diagnostic stuck label does not depend on stale recovery evidence', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['merge-agent-stuck', 'merge-agent-recovery-in-flight'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    recoveryEvidence: {
      kind: 'merge-agent-recovery-in-flight',
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_stale_recovery',
      observedAt: '2026-06-10T20:30:00Z',
    },
  });
  assert.equal(result.eligible, true);
  assert.deepEqual(result.trace.blockLabels, []);
});

// ---------------------------------------------------------------------------
// Mergeability gate (SPEC §4.2 #7)
// ---------------------------------------------------------------------------

test('not eligible: closed PR fails the mergeability gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { isOpen: false },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('pr-not-open'));
});

test('not eligible: draft PR fails the mergeability gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { isDraft: true },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('pr-is-draft'));
});

test('not eligible: GitHub mergeableState=CONFLICTING fails the mergeability gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { mergeableState: 'CONFLICTING' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('pr-not-mergeable'));
});

// ---------------------------------------------------------------------------
// Remediation-pending gate
// ---------------------------------------------------------------------------

test('not eligible: remediation-pending=true fails closed without operator-approved override', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { remediationPending: true },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('remediation-pending'));
  // Verdict gate also fails because a settled-success requires not-pending.
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('eligible: operator-approved clears remediation-pending when structural gates still pass', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      remediationPending: true,
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_remediation_override',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(!result.reasons.includes('remediation-pending'));
});

test('not eligible: missing remediationPending fails closed without operator-approved override', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { remediationPending: undefined },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('remediation-state-unknown'));
  assert.equal(result.trace.remediation.known, false);
});

test('not eligible: malformed remediationPending fails closed without operator-approved override', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { remediationPending: 'false' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('remediation-state-unknown'));
  assert.equal(result.trace.remediation.known, false);
});

test('not eligible: disabled AMA config fails closed even with a green snapshot', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    cfg: { enabled: false },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('ama-disabled'));
  assert.equal(result.trace.config.enabled, false);
});

test('not eligible: active fast-merge override state fails closed until AMA imports the FML contract', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['fast-merge:docs'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    fastMergeState: {
      authorizedHeadSha: 'abc12345',
      currentHeadAuthorized: true,
      active: true,
    },
  });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('fast-merge-state-unsupported'));
  assert.equal(result.trace.fastMerge.active, true);
});

test('not eligible: comment-only review with structured blocking findings is not settled success', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 2,
      blockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('blocking-findings-present'));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.equal(result.trace.verdict.blockingFindings.count, 2);
});

test('not eligible: approved review with structured blocking findings is not settled success', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('blocking-findings-present'));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('not eligible: unknown blocker state fails closed even with approved verdict', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      blockingFindingCount: 0,
      blockingFindingState: 'unknown',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('blocking-findings-unknown'));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.equal(result.trace.verdict.blockingFindings.known, false);
});

test('not eligible: malformed blocker count fails closed as unknown blocker state', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      blockingFindingCount: Number.NaN,
      blockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('blocking-findings-unknown'));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

// ---------------------------------------------------------------------------
// Cross-cutting: multiple gates failing simultaneously
// ---------------------------------------------------------------------------

test('reasons accumulate when multiple gates fail at once', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', riskClass: 'critical' },
    prMetadata: {
      labels: ['adversarial-merge-blocked'],
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' },
      ],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  // All four gates must surface in reasons; operators read this to triage.
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
  assert.ok(result.reasons.includes('ci-not-green'));
  assert.ok(result.reasons.includes('label-adversarial-merge-blocked'));
});

// ---------------------------------------------------------------------------
// Override evidence: non-applied / non-attributable
// ---------------------------------------------------------------------------

test('operator-approved evidence with applied=false is ignored', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: false,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_x',
        observedAt: '2026-06-10T20:00:00Z',
        reason: 'stale-or-non-attributable',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('operator-approved evidence with actor=`unknown` fails closed in observe and enforce mode', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'unknown',
        eventId: 'LE_unknown_actor',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.allowed, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.honored, false);
  assert.equal(result.trace.verdict.operatorMutationAudit.reason, 'operator-provenance-missing');

  const enforced = isEligibleForAmaClosure(
    reviewState,
    prMetadata,
    {
      ...cfg,
      operatorLogins: ['paul-the-operator'],
      operatorLabelActorEnforcement: 'enforce',
    },
    { env: ENV },
  );
  assert.equal(enforced.eligible, false);
  assert.equal(enforced.trace.verdict.operatorOverride, false);
  assert.equal(enforced.trace.verdict.operatorMutationAudit.honored, false);
});

test('operator-approved evidence missing event id fails closed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: null,
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
});

test('operator-approved evidence missing observedAt fails closed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_missing_time',
        observedAt: null,
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.verdict.operatorOverride, false);
});

test('adversarial-merge-requested evidence with applied=false is ignored', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['adversarial-merge-requested'] },
    reviewState: { riskClass: 'critical' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: false,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_x',
      observedAt: '2026-06-10T20:00:00Z',
    },
  });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('adversarial-merge-requested evidence missing provenance fails closed', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved', 'adversarial-merge-requested'] },
    reviewState: {
      riskClass: 'critical',
      verdict: 'request-changes',
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_operator',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'unknown',
      eventId: null,
      observedAt: null,
    },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.riskClass.adversarialMergeRequestedOverride, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

// ---------------------------------------------------------------------------
// __testables__ — internal helpers exposed for finer-grained probing.
// ---------------------------------------------------------------------------

test('__testables__ hard-stop label set matches SPEC §4.2 #6', () => {
  // Lock the exact set so adding a new hard-stop later is a deliberate
  // code change with a test update.
  assert.deepEqual(
    [...__testables__.HARD_STOP_LABELS],
    [
      'merge-agent-skip',
      'do-not-merge',
      'no-merge-hold',
      'duplicate-family-hold',
          'adversarial-merge-blocked',
    ],
  );
});

test('__testables__ settled-success verdict set matches SPEC §4.2 #1', () => {
  assert.deepEqual(
    [...__testables__.SETTLED_SUCCESS_VERDICTS].sort(),
    ['approved', 'comment-only'].sort(),
  );
});

// ---------------------------------------------------------------------------
// AMA "final hammer" (operator directive 2026-06-14): at review-cycle exhaustion
// AMA waives the soft convergence gates but keeps the hard safety gates.
// ---------------------------------------------------------------------------

test('final hammer: exhausted cycle does NOT waive verdict/blocking without validated HAM evidence', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 3,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  // Budget exhaustion ALONE must NOT auto-merge a Request-changes head with a
  // blocking finding. The hammer must first produce validated terminal
  // remediation evidence.
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.equal(result.trace.finalHammer.active, true);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.ok(result.reasons.includes('blocking-findings-present'));
  assert.ok(!result.trace.finalHammer.waived.includes('verdict-not-settled-success'));
});

test('final hammer: adversarial-merge-requested without validated HAM evidence does not waive verdict/blocking', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['adversarial-merge-requested'] },
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 2,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_adversarial_merge_requested',
      observedAt: '2026-06-10T20:00:00Z',
    },
  });

  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.equal(result.trace.riskClass.adversarialMergeRequestedOverride, true);
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.ok(result.reasons.includes('blocking-findings-present'));
  assert.ok(!result.trace.finalHammer.waived.includes('verdict-not-settled-success'));
  assert.ok(!result.trace.finalHammer.waived.includes('blocking-findings-present'));
});

test('final hammer + current-head operator override remains an optional early authority', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 3,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_abc',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, true);
});

test('final hammer: NEVER waives the structural branch-protection-missing-gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    // verdict satisfied by a current-head operator override so this isolates the
    // structural branch-protection gate.
    reviewState: {
      verdict: 'request-changes',
      reviewCycleExhausted: true,
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_abc',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    // repo GitHub plan offers no branch protection at all
    prMetadata: { labels: ['operator-approved'], branchProtection: { requiredContexts: [] } },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('branch-protection-missing-gate'));
  assert.ok(!result.trace.finalHammer.waived.includes('branch-protection-missing-gate'));
});

test('final hammer: does NOT fire before the cycle is exhausted', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 2,
      reviewCycleExhausted: false,
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.finalHammer.active, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('final hammer: NEVER waives a non-mergeable PR (hard gate)', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', reviewCycleExhausted: true },
    prMetadata: { mergeableState: 'CONFLICTING' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('pr-not-mergeable'));
});

test('final hammer: NEVER waives a red CI (hard gate)', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', reviewCycleExhausted: true },
    prMetadata: {
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' },
      ],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('ci-not-green'));
});

test('final hammer: NEVER waives a stale head without validated HAM or rebase authority', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      headSha: 'reviewed-head-before-rebase',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: 'live-head-after-rebase' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('stale-review-head'));
});

test('final hammer: NEVER waives a head-scoped adversarial-merge-blocked hard stop', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', reviewCycleExhausted: true },
    prMetadata: { labels: ['adversarial-merge-blocked'] },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeBlockedEvidence: { applied: true, observedRevisionRef: prMetadata.headSha },
  });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.some((r) => r.startsWith('label-')));
});

test('final hammer: high/critical risk still requires HAM evidence before terminal close', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', riskClass: 'critical', reviewCycleExhausted: true },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
});

test('final hammer: exhausted validated HAM remediation waives risk class without operator-approved', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      riskClass: 'critical',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence(),
    hamTerminalRemediationGroundTruth: hamGroundTruth(),
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.ok(result.trace.finalHammer.waived.includes('risk-class-not-permitted'));
  assert.equal(result.trace.riskClass.requiresTwoKey, true);
  assert.equal(result.trace.riskClass.permitted, false);
});

test('final hammer: pre-exhaustion HAM remediation does not waive high/critical risk', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      riskClass: 'critical',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: false,
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence(),
    hamTerminalRemediationGroundTruth: hamGroundTruth(),
  });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
  assert.equal(result.trace.finalHammer.active, false);
  assert.equal(result.trace.riskClass.finalHammerWaivable, false);
  assert.ok(!result.trace.finalHammer.waived.includes('risk-class-not-permitted'));
});

test('final hammer: operator-approved alone does not waive risk-class for medium not in allowlist', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    // verdict satisfied via operator override so this isolates the risk-class waiver.
    prMetadata: { labels: ['operator-approved'] },
    reviewState: {
      verdict: 'request-changes',
      riskClass: 'medium',
      reviewCycleExhausted: true,
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_abc',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: { eligibility: { riskClasses: ['low'] } }, // medium NOT permitted normally
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('risk-class-not-permitted'));
  assert.ok(!result.trace.finalHammer.waived.includes('risk-class-not-permitted'));
});

test('final hammer: waives risk-class for medium not in allowlist with adversarial merge request', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    // verdict satisfied via operator override so this isolates the risk-class waiver.
    prMetadata: { labels: ['operator-approved', 'adversarial-merge-requested'] },
    reviewState: {
      verdict: 'request-changes',
      riskClass: 'medium',
      reviewCycleExhausted: true,
      operatorApprovedEvidence: {
        applied: true,
        observedRevisionRef: 'abc12345',
        actor: 'paul-the-operator',
        eventId: 'LE_abc',
        observedAt: '2026-06-10T20:00:00Z',
      },
    },
    cfg: { eligibility: { riskClasses: ['low'] } }, // medium NOT permitted normally
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    adversarialMergeRequested: {
      applied: true,
      observedRevisionRef: 'abc12345',
      actor: 'paul-the-operator',
      eventId: 'LE_adversarial_merge_requested',
      observedAt: '2026-06-10T20:00:00Z',
    },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(result.trace.finalHammer.waived.includes('risk-class-not-permitted'));
});

// ---------------------------------------------------------------------------
// HAM terminal remediation (SPEC §1.1.1): a HAM-authored commit on top of the
// reviewed head can satisfy final-review findings without a re-review, but only
// with provenance, audit-comment mapping, live-head checks, and non-waived gates.
// ---------------------------------------------------------------------------

function boundAudit(body, reviewedHead = 'abc12345', headSha = 'def67890') {
  return body.includes('HAM-Validated-Head:') ? body
    : body + '\nHAM-Base-Head: ' + reviewedHead + '\nHAM-Validated-Head: ' + headSha;
}

function hamEvidence({
  headSha = 'def67890',
  parentSha = 'abc12345',
  reviewedHead = parentSha,
  audit = true,
  workerClass = 'hammer',
  workerTicket = 'HAM',
  remediatedFindings = '2 addressed (1 blocking, 1 non-blocking)',
  auditBody = 'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.',
  docCurrency = {
    status: 'not_applicable',
    changedFiles: ['src/auth.js'],
  },
  findings = [
    { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
    { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
  ],
} = {}) {
  if (!auditBody.includes('HAM-Validated-Head:')) auditBody += `\nHAM-Base-Head: ${reviewedHead}\nHAM-Validated-Head: ${headSha}`;
  return {
    active: true,
    ticket: workerTicket,
    commit: {
      sha: headSha,
      primaryChange: primaryChangeFixture(headSha),
      parentSha,
      trailers: {
        'Worker-Class': workerClass,
        'Worker-Ticket': workerTicket,
        'Reviewed-Head': reviewedHead,
        'Closed-By': 'hammer (adversarial-pipe-mode)',
        'Remediated-Findings': remediatedFindings,
      },
    },
    auditComment: audit
      ? {
          body: auditBody,
          docCurrency,
          findings,
        }
      : null,
  };
}

function hamGroundTruth({
  headSha = 'def67890',
  parentSha = 'abc12345',
  reviewedHead = parentSha,
  audit = true,
  workerClass = 'hammer',
  workerTicket = 'HAM',
  closedBy = 'hammer (adversarial-pipe-mode)',
  remediatedFindings = '2 addressed (1 blocking, 1 non-blocking)',
  auditAuthor = 'hammer-worker',
  author = 'hammer-worker',
  committer = undefined,
  changedFiles = ['src/auth.js'],
  auditBody = 'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.',
} = {}) {
  if (!auditBody.includes('HAM-Validated-Head:')) auditBody += `\nHAM-Base-Head: ${reviewedHead}\nHAM-Validated-Head: ${headSha}`;
  return {
    commit: {
      sha: headSha,
      primaryChange: primaryChangeFixture(headSha),
      parentSha,
      author,
      ...(committer !== undefined ? { committer } : {}),
      changedFiles,
      trailers: {
        'Worker-Class': workerClass,
        'Worker-Ticket': workerTicket,
        'Reviewed-Head': reviewedHead,
        'Closed-By': closedBy,
        'Remediated-Findings': remediatedFindings,
      },
    },
    range: { verified: true, reviewedHead, currentHead: headSha, baseSha: reviewedHead, commits: [headSha] },
    auditComment: audit
      ? {
          body: auditBody,
          author: auditAuthor,
          createdAt: '2026-06-13T12:30:00Z',
          id: 'IC_ham_audit',
        }
      : null,
  };
}

test('ham terminal remediation: exhausted HAM-authored live head over reviewed parent is eligible and records marker', () => {
  const warnings = [];
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: {
      ...hamEvidence(),
      auditComment: {
        body: boundAudit('HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.'),
        docCurrency: {
          status: 'not_applicable',
          changedFiles: ['src/auth.js'],
        },
        findings: [
          { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
          { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
        ],
      },
    },
    hamTerminalRemediationGroundTruth: hamGroundTruth(),
    logger: { warn: (message) => warnings.push(message) },
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.deepEqual(result.trace.hamTerminalRemediation.advisoryShortfall, []);
  assert.deepEqual(warnings, []);
  assert.equal(result.trace.hamTerminalRemediation.auditComment.author, 'hammer-worker');
  assert.deepEqual(result.trace.hamTerminalRemediation.verifiedCommit.changedFiles, ['src/auth.js']);
  assert.equal(result.trace.headMatch.hamTerminalRemediation, true);
  assert.ok(!result.reasons.includes('stale-review-head'));
  assert.deepEqual(
    result.trace.hamTerminalRemediation.waived.sort(),
    ['blocking-findings-present', 'verdict-not-settled-success'].sort(),
  );
});

test('ham terminal remediation: pre-exhaustion validated .ok blocking remediation MERGES (operator 2026-08-05: hammer remediates+rebases then merges; no exhausted cycle / re-review required)', () => {
  // Behavior change from the prior "stays on remediation loop" rule: a VALIDATED
  // `.ok` HAM terminal remediation is terminal merge authority for the blocking and
  // verdict gates on its own — it does not have to wait for the review cycle to be
  // exhausted, and no fresh settled-success verdict is required. (Non-blocking
  // identity coverage and structural gates are unaffected and covered elsewhere.)
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: false,
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence(),
    hamTerminalRemediationGroundTruth: hamGroundTruth(),
  });
  assert.equal(result.trace.hamTerminalRemediation.ok, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(!result.reasons.includes('blocking-findings-present'));
  assert.ok(!result.reasons.includes('verdict-not-settled-success'));
  assert.ok(result.trace.hamTerminalRemediation.waived.includes('blocking-findings-present'));
});

test('ham terminal remediation: leaked build-time HAM-02 ticket is advisory bookkeeping only', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ workerTicket: 'HAM-02' }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ workerTicket: 'HAM-02' }),
  });

  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.hamTerminalRemediation.checks.ticket, false);
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.equal(result.trace.hamTerminalRemediation.ok, true);
  assert.deepEqual(result.trace.hamTerminalRemediation.advisoryShortfall, ['ticket']);
});

test('ham terminal remediation: safety-core pass self-certifies with all bookkeeping checks failing and warns', () => {
  const warnings = [];
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: currentHead,
      parentSha: reviewedHead,
      workerTicket: 'HAM-02',
      remediatedFindings: 'not parseable',
      auditBody: 'local stale audit body',
      docCurrency: {
        status: 'updated',
        changedFiles: ['src/auth.js'],
        docsUpdated: ['README.md'],
      },
      findings: [{ title: 'different finding', blocking: false, file: 'README.md', addressed: false }],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: currentHead,
      parentSha: reviewedHead,
      workerTicket: 'HAM-02',
      closedBy: 'hammer-closer',
      remediatedFindings: 'also not parseable',
      auditAuthor: 'hammer-worker',
      auditBody: 'verified audit body drifted',
      changedFiles: ['src/auth.js'],
    }),
    logger: { warn: (message) => warnings.push(message) },
  });

  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.deepEqual(
    result.trace.hamTerminalRemediation.advisoryShortfall,
    ['ticket', 'auditComment', 'docCurrency', 'closedBy', 'remediatedFindings'],
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /self-certified on safety-core/);
  assert.match(warnings[0], /ticket,auditComment,docCurrency,closedBy,remediatedFindings/);
  assert.ok(!result.reasons.includes('stale-review-head'));
  assert.ok(!result.reasons.includes('blocking-findings-present'));
});

test('ham terminal remediation: COMMENTED review with bookkeeping drift self-certifies instead of stale-review-head deadlock', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
      remediationPending: false,
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: currentHead,
      parentSha: reviewedHead,
      workerTicket: 'HAM-02',
      remediatedFindings: '0 addressed (0 blocking, 1 non-blocking)',
      auditBody: 'stale copied audit body',
      findings: [],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: currentHead,
      parentSha: reviewedHead,
      workerTicket: 'HAM-02',
      remediatedFindings: '0 addressed (0 blocking, 1 non-blocking)',
      auditBody: 'verified audit body changed after force-push',
    }),
  });

  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.ok(result.trace.hamTerminalRemediation.advisoryShortfall.length > 0);
  assert.ok(!result.reasons.includes('stale-review-head'));
});

for (const auditAuthor of ['hammer-worker', 'the-hammer-lacey[bot]']) {
  test(`ham terminal remediation: server-rebased HAM commit validates exact head with fleet range for ${auditAuthor}`, () => {
    const reviewedHead = 'abc12345';
    const rebasedParent = 'fc53d29b';
    const currentHead = 'def67890';
    const auditBody = 'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.' + `\nHAM-Validated-Head: ${currentHead}`;
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      reviewState: {
        headSha: reviewedHead,
        verdict: 'request-changes',
        blockingFindingCount: 1,
        blockingFindingState: 'known',
        reviewCycleExhausted: true,
      },
      prMetadata: { headSha: currentHead },
    });
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      env: ENV,
      hamTerminalRemediation: {
        ...hamEvidence({
          headSha: currentHead,
          parentSha: reviewedHead,
          reviewedHead,
          auditBody,
        }),
        auditComment: {
          body: auditBody,
          docCurrency: {
            status: 'not_applicable',
            changedFiles: ['src/auth.js'],
          },
          findings: [
            { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
            { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
          ],
        },
      },
      hamTerminalRemediationGroundTruth: { ...hamGroundTruth({
        headSha: currentHead,
        parentSha: rebasedParent,
        reviewedHead,
        auditAuthor,
        committer: 'hammer-worker',
        auditBody,
      }), range: { verified: true, reviewedHead, currentHead, baseSha: rebasedParent, commits: [currentHead] } },
    });
    assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
    assert.equal(result.trace.hamTerminalRemediation.checks.parent, true);
    assert.equal(result.trace.hamTerminalRemediation.checks.auditCommentAuthor, true);
    assert.equal(result.trace.hamTerminalRemediation.reviewedParent, reviewedHead);
    assert.equal(result.trace.hamTerminalRemediation.actualParent, rebasedParent);
    assert.equal(result.trace.hamTerminalRemediation.reviewedHeadTrailer, reviewedHead);
    assert.equal(result.trace.headMatch.hamTerminalRemediation, true);
    assert.ok(!result.reasons.includes('stale-review-head'));
    assert.ok(result.trace.hamTerminalRemediation.waived.includes('verdict-not-settled-success'));
  });
}

test('ham terminal remediation: valid evidence waives strict non-blocking finding gate', () => {
  const finding = { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true };
  const auditBody = 'HAM audit: addressed README note is stale in README.md. Doc-currency: updated README.md for changed files README.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
      // Coverage gate input: the single current non-blocking finding identity
      // matches the HAM addressed finding title below, so coverage is met.
      nonBlockingFindingIdentities: ['readme note is stale'],
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      remediatedFindings: '1 addressed (0 blocking, 1 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['README.md'],
        docsUpdated: ['README.md'],
      },
      findings: [finding],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      remediatedFindings: '1 addressed (0 blocking, 1 non-blocking)',
      auditBody,
      changedFiles: ['README.md'],
    }),
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
  assert.ok(result.trace.hamTerminalRemediation.waived.includes('non-blocking-findings-present'));
  assert.equal(result.trace.hamTerminalRemediation.addressedFindings.nonBlocking, 1);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, true);
});

// Round-4 fix (2026-06-22): strict `.ok` must NOT bypass identity coverage for
// the non-blocking lane. `.ok` proves the addressed COUNT matches the current
// review and the HAM's own audit-coverage, but NOT that the HAM addressed the
// current review's specific non-blocking findings by identity. A HAM can match
// the count (1 addressed, 1 standing) while addressing a DIFFERENT finding.
test('ham terminal remediation: strict .ok does NOT bypass non-blocking identity coverage', () => {
  const finding = { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true };
  const auditBody = 'HAM audit: addressed README note is stale in README.md. Doc-currency: updated README.md for changed files README.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
      // The current standing non-blocking finding is a DIFFERENT identity than
      // the one the HAM addressed — count matches (1 == 1), identity does not.
      nonBlockingFindingIdentities: ['unrelated nit the ham did not address'],
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      remediatedFindings: '1 addressed (0 blocking, 1 non-blocking)',
      auditBody,
      docCurrency: { status: 'updated', changedFiles: ['README.md'], docsUpdated: ['README.md'] },
      findings: [finding],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      remediatedFindings: '1 addressed (0 blocking, 1 non-blocking)',
      auditBody,
      changedFiles: ['README.md'],
    }),
  });
  // `.ok` is true (full provenance + count-match) ...
  assert.equal(result.trace.hamTerminalRemediation.ok, true, JSON.stringify(result.trace.hamTerminalRemediation, null, 2));
  // ... but identity coverage fails, so the non-blocking finding is NOT waived.
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
  assert.ok(!result.trace.hamTerminalRemediation.waived.includes('non-blocking-findings-present'));
});

// Round-3 fix (2026-06-21): the non-blocking waiver is no longer dropped on bare
// `activeAuthorized` HAM evidence. Even with a real HAM commit + provenance +
// audit, the waiver requires the HAM's addressed non-blocking findings to COVER
// EVERY current standing non-blocking finding by identity. This is the
// reviewer's exact scenario: the review has 2 non-blocking findings, the HAM
// addressed only 1 → coverage not met → the PR does NOT merge.
test('ham terminal remediation: non-blocking waiver REFUSED when HAM covers only a subset of current non-blocking findings', () => {
  const finding = { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true };
  const auditBody = 'HAM audit: addressed README note is stale in README.md. Doc-currency: updated README.md for changed files README.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      // Two current standing non-blocking findings; the HAM addressed only the
      // first ('README note is stale'). The second is uncovered → no waiver.
      nonBlockingFindingCount: 2,
      nonBlockingFindingState: 'known',
      nonBlockingFindingIdentities: ['readme note is stale', 'unrelated nit still standing'],
    },
    prMetadata: { headSha: 'abc12345' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['README.md'],
        docsUpdated: ['README.md'],
      },
      findings: [finding],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      changedFiles: ['README.md'],
    }),
  });
  assert.equal(
    result.trace.hamTerminalRemediation.ok,
    true,
    JSON.stringify(result.trace.hamTerminalRemediation, null, 2),
  );
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.deepEqual(result.trace.hamTerminalRemediation.advisoryShortfall, ['remediatedFindings']);
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
  assert.ok(!result.trace.hamTerminalRemediation.waived.includes('non-blocking-findings-present'));
});

test('ham terminal remediation: non-blocking waiver REFUSED when known count exceeds parsed identities', () => {
  const finding = { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true };
  const auditBody = 'HAM audit: addressed README note is stale in README.md. Doc-currency: updated README.md for changed files README.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      // Regression for compact legacy sections: the count path saw two
      // top-level bullets, while the identity parser only surfaced one title.
      // That one title being addressed must not waive the unparsed second
      // standing finding.
      nonBlockingFindingCount: 2,
      nonBlockingFindingState: 'known',
      nonBlockingFindingIdentities: ['readme note is stale'],
    },
    prMetadata: { headSha: 'abc12345' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['README.md'],
        docsUpdated: ['README.md'],
      },
      findings: [finding],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      changedFiles: ['README.md'],
    }),
  });
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.identityCoverageOk, false);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.identityCountCoversKnownCount, false);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
  assert.ok(!result.trace.hamTerminalRemediation.waived.includes('non-blocking-findings-present'));
});

// Coverage MET: when the HAM's addressed non-blocking findings cover EVERY
// current standing non-blocking finding by identity, the non-blocking waiver
// holds even though strict `.ok` finding-count provenance fails (the HAM's
// declared count never matches an ever-churning fresh review).
test('ham terminal remediation: non-blocking waiver GRANTED when HAM covers every current non-blocking finding by identity', () => {
  const findings = [
    { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
    { title: 'Typo in CONTRIBUTING', blocking: false, file: 'CONTRIBUTING.md', addressed: true },
  ];
  const auditBody = 'HAM audit: addressed README note is stale in README.md and Typo in CONTRIBUTING in CONTRIBUTING.md. Doc-currency: updated README.md for changed files README.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 2,
      nonBlockingFindingState: 'known',
      nonBlockingFindingIdentities: ['readme note is stale', 'typo in contributing'],
    },
    prMetadata: { headSha: 'abc12345' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      // Strict count mismatch on purpose: 99 declared vs 2 in the map → .ok=false.
      remediatedFindings: '2 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['README.md'],
        docsUpdated: ['README.md'],
      },
      findings,
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '2 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      changedFiles: ['README.md'],
    }),
  });
  assert.equal(
    result.trace.hamTerminalRemediation.ok,
    true,
    JSON.stringify(result.trace.hamTerminalRemediation, null, 2),
  );
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.deepEqual(result.trace.hamTerminalRemediation.advisoryShortfall, ['remediatedFindings']);
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.ok(result.trace.hamTerminalRemediation.waived.includes('non-blocking-findings-present'));
  assert.ok(!result.reasons.includes('non-blocking-findings-present'));
});

// Fail closed: identities unknown (not supplied) while the review reports
// non-blocking findings present → no waiver regardless of activeAuthorized HAM.
test('ham terminal remediation: non-blocking waiver REFUSED when current non-blocking identities are unknown', () => {
  const finding = { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true };
  const auditBody = 'HAM audit: addressed README note is stale in README.md. Doc-currency: updated README.md for changed files README.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
      // Identities deliberately omitted → undefined → fail closed.
    },
    prMetadata: { headSha: 'abc12345' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['README.md'],
        docsUpdated: ['README.md'],
      },
      findings: [finding],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (0 blocking, 99 non-blocking)',
      auditBody,
      changedFiles: ['README.md'],
    }),
  });
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
});

// Trivial coverage: zero current non-blocking findings + activeAuthorized HAM
// → still eligible (coverage trivially satisfied, no waiver even needed).
test('ham terminal remediation: zero current non-blocking findings remains eligible (trivial coverage)', () => {
  const auditBody = 'HAM audit: addressed Auth path not threaded in src/auth.js. Doc-currency: updated src/auth.js for changed files src/auth.js.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      // Request-changes head with a real blocking finding the HAM remediated
      // (strict .ok lane) and ZERO current non-blocking findings → the
      // non-blocking coverage gate is trivially satisfied and never blocks.
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
      nonBlockingFindingIdentities: [],
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: 'abc12345' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (1 blocking, 0 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['src/auth.js'],
        docsUpdated: ['src/auth.js'],
      },
      findings: [{ title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true }],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: 'abc12345',
      parentSha: 'abc12345',
      remediatedFindings: '1 addressed (1 blocking, 0 non-blocking)',
      auditBody,
      changedFiles: ['src/auth.js'],
    }),
  });
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.equal(result.trace.hamTerminalRemediation.nonBlockingCoverage.ok, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

test('ham terminal remediation: clean zero-finding review accepts empty finding map', () => {
  const auditBody = 'HAM audit: final review had no blocking or non-blocking findings. Doc-currency: updated modules/worker-pool/worker-pool-walkthrough.md.';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
      nonBlockingFindingIdentities: [],
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: 'def67890',
      parentSha: 'abc12345',
      remediatedFindings: '0 addressed (0 blocking, 0 non-blocking)',
      auditBody,
      docCurrency: {
        status: 'updated',
        changedFiles: ['modules/worker-pool/worker-pool-walkthrough.md'],
        docsUpdated: ['modules/worker-pool/worker-pool-walkthrough.md'],
      },
      findings: [],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: 'def67890',
      parentSha: 'abc12345',
      remediatedFindings: '0 addressed (0 blocking, 0 non-blocking)',
      auditAuthor: 'lacey-merge-agent[bot]',
      auditBody,
      changedFiles: ['modules/worker-pool/worker-pool-walkthrough.md'],
    }),
  });
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

test('ham terminal remediation: self-attested active does not waive strict non-blocking gate', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: { active: true },
  });
  assert.equal(result.trace.hamTerminalRemediation.active, true);
  assert.equal(result.trace.hamTerminalRemediation.activeAuthorized, false);
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('non-blocking-findings-present'));
  assert.ok(!result.trace.hamTerminalRemediation.waived.includes('non-blocking-findings-present'));
});

test('ham terminal remediation: request-changes with known-zero blockers is not waived on .active alone', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 0,
      blockingFindingState: 'known',
      nonBlockingFindingCount: 0,
      nonBlockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: { active: true },
  });
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
  assert.ok(!result.trace.hamTerminalRemediation.waived.includes('verdict-not-settled-success'));
});

test('ham terminal remediation: blocking findings are NOT waived without strict .ok provenance', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    // active but NOT validated: an entitled hammer can't merge past a real blocker
    // it hasn't proven it remediated.
    hamTerminalRemediation: { active: true },
  });
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.eligible, false, JSON.stringify(result, null, 2));
  assert.ok(result.reasons.includes('blocking-findings-present'));
});

test('ham terminal remediation: claimed doc updates must be in the verified diff', () => {
  const auditBody = [
    'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md.',
    'Doc-currency: updated docs/data-model/catalog.json for changed files migrations/001-add-profile.sql.',
  ].join(' ');
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: {
      ...hamEvidence({
        auditBody,
        docCurrency: {
          status: 'updated',
          changedFiles: ['migrations/001-add-profile.sql'],
          docsUpdated: ['docs/data-model/catalog.json'],
        },
      }),
      auditComment: {
        body: boundAudit(auditBody),
        docCurrency: {
          status: 'updated',
          changedFiles: ['migrations/001-add-profile.sql'],
          docsUpdated: ['docs/data-model/catalog.json'],
        },
        findings: [
          { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
          { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
        ],
      },
    },
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      auditBody,
      changedFiles: ['migrations/001-add-profile.sql'],
    }),
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.hamTerminalRemediation.checks.docCurrency, false);
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.deepEqual(result.trace.hamTerminalRemediation.advisoryShortfall, ['docCurrency']);
  assert.equal(result.trace.hamTerminalRemediation.docCurrency.docsUpdatedInCommit, false);
});

test('ham terminal remediation: later non-HAM live head is rejected', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: 'fedcba09' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: 'def67890' }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ headSha: 'def67890' }),
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, false);
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.trace.hamTerminalRemediation.marker, null);
  assert.equal(result.trace.hamTerminalRemediation.checks.head, false);
  assert.ok(result.reasons.includes('stale-review-head'));
});

test('ham terminal remediation: parent not reviewed head is rejected', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const slippedParent = 'feedbeef';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: currentHead,
      parentSha: slippedParent,
      reviewedHead: slippedParent,
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: currentHead,
      parentSha: slippedParent,
      reviewedHead: slippedParent,
    }),
  });

  assert.equal(result.eligible, false);
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, false);
  assert.equal(result.trace.hamTerminalRemediation.checks.parent, false);
  assert.equal(result.trace.hamTerminalRemediation.marker, null);
  assert.ok(result.reasons.includes('stale-review-head'));
});

test('ham terminal remediation: absent audit/provenance evidence is rejected', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ audit: false, workerClass: 'codex' }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ audit: false, workerClass: 'codex' }),
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.trace.hamTerminalRemediation.checks.workerClass, false);
  assert.equal(result.trace.hamTerminalRemediation.checks.auditComment, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

test('ham terminal remediation: failed live-head checks still block merge', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: {
      headSha: 'def67890',
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', conclusion: 'FAILURE' },
      ],
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: {
      ...hamEvidence(),
      auditComment: {
        body: boundAudit('HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.'),
        docCurrency: {
          status: 'not_applicable',
          changedFiles: ['src/auth.js'],
        },
        findings: [
          { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
          { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
        ],
      },
    },
    hamTerminalRemediationGroundTruth: hamGroundTruth(),
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
  assert.ok(result.reasons.includes('ci-not-green'));
});

test('ham terminal remediation: forged self-attested parent and trailers do not waive gates', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: {
      ...hamEvidence(),
      auditComment: {
        body: boundAudit('HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.'),
        docCurrency: {
          status: 'not_applicable',
          changedFiles: ['src/auth.js'],
        },
        findings: [
          { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
          { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
        ],
      },
    },
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      parentSha: '00000000',
      workerClass: 'codex',
    }),
  });
  assert.equal(result.eligible, false);
  assert.equal(result.trace.hamTerminalRemediation.ok, false);
  assert.equal(result.trace.hamTerminalRemediation.checks.workerClass, false);
  assert.equal(result.trace.hamTerminalRemediation.checks.parent, false);
  assert.ok(result.reasons.includes('verdict-not-settled-success'));
});

for (const author of ['hammer-worker', 'codex-worker-bot']) {
  test(`ham terminal remediation: App head binding permits arbitrary commit metadata (author=${author})`, () => {
    const reviewedHead = 'abc12345';
    const currentHead = 'def67890';
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      reviewState: {
        headSha: reviewedHead,
        verdict: 'request-changes',
        blockingFindingCount: 1,
        blockingFindingState: 'known',
      },
      prMetadata: { headSha: currentHead },
    });
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      env: ENV,
      hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
      hamTerminalRemediationGroundTruth: hamGroundTruth({
        headSha: currentHead,
        parentSha: reviewedHead,
        author,
        committer: 'some-human-contributor',
      }),
    });

    assert.equal(result.eligible, true);
    assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
    assert.equal(result.trace.hamTerminalRemediation.ok, true);
    assert.equal(result.trace.hamTerminalRemediation.checks.commitIdentity, false);
    assert.deepEqual(result.reasons, []);
  });
}

test('ham terminal remediation: null GitHub committer falls back to verified author identity', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: currentHead,
      parentSha: reviewedHead,
      author: 'hammer-worker',
      committer: null,
    }),
  });

  assert.equal(result.trace.hamTerminalRemediation.checks.commitIdentity, true);
  assert.equal(result.trace.hamTerminalRemediation.ok, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

test('ham terminal remediation: App head binding permits unlinked commit identities', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: currentHead,
      parentSha: reviewedHead,
      author: null,
      committer: null,
    }),
  });

  assert.equal(result.eligible, true);
  assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.equal(result.trace.hamTerminalRemediation.ok, true);
  assert.equal(result.trace.hamTerminalRemediation.checks.commitIdentity, false);
  assert.equal(result.trace.hamTerminalRemediation.reasonCode, null);
  assert.deepEqual(result.trace.hamTerminalRemediation.commitIdentity, {
    authorLoginNull: true, committerLoginNull: true,
  });
});

test('ham terminal remediation: unmapped audit finding titles still satisfy coverage', () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'def67890';
  const auditBody = [
    'HAM audit:',
    '- **Auth path not threaded** (blocking) - Addressed the auth handoff.',
    'Doc-currency: not applicable for changed files src/auth.js.',
  ].join('\n');
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      headSha: reviewedHead,
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: { headSha: currentHead },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      headSha: currentHead,
      parentSha: reviewedHead,
      remediatedFindings: '1 addressed (1 blocking, 0 non-blocking)',
      auditBody,
      findings: [{ title: 'Auth path not threaded', blocking: true, file: '', addressed: true }],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      headSha: currentHead,
      parentSha: reviewedHead,
      remediatedFindings: '1 addressed (1 blocking, 0 non-blocking)',
      auditBody,
      changedFiles: ['src/auth.js'],
    }),
  });

  assert.equal(result.trace.hamTerminalRemediation.checks.auditComment, true);
  assert.equal(result.trace.hamTerminalRemediation.checks.remediatedFindings, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

test('ham terminal remediation: doc-currency validation ignores global status phrases', () => {
  const auditBody = [
    'HAM audit:',
    '- **README note is stale** (non-blocking) - Updated README.md; unrelated quoted text says not applicable.',
    'Doc-currency: updated README.md for changed files README.md.',
  ].join('\n');
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'comment-only',
      nonBlockingFindingCount: 1,
      nonBlockingFindingState: 'known',
      nonBlockingFindingIdentities: ['README note is stale'],
    },
    prMetadata: { headSha: 'def67890' },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({
      auditBody,
      remediatedFindings: '1 addressed (0 blocking, 1 non-blocking)',
      docCurrency: {
        status: 'updated',
        changedFiles: ['README.md'],
        docsUpdated: ['README.md'],
      },
      findings: [{ title: 'README note is stale', blocking: false, file: 'README.md', addressed: true }],
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({
      auditBody,
      remediatedFindings: '1 addressed (0 blocking, 1 non-blocking)',
      changedFiles: ['README.md'],
    }),
  });

  assert.equal(result.trace.hamTerminalRemediation.checks.docCurrency, true);
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
});

for (const findingLine of [
  '- Doc-currency: missing catalog update (blocking): Fixed README.md.',
  '  - Doc-currency: not applicable (non-blocking): Updated README.md.',
  '- **Doc-currency: not applicable** (blocking): Updated README.md.',
  'Finding Doc-currency: not applicable (non-blocking): Updated README.md.',
]) {
  test(`ham terminal remediation: doc-currency trace ignores finding prose: ${findingLine}`, () => {
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      prMetadata: { headSha: 'def67890' },
    });
    for (const claim of ['', '  Doc-currency: updated; README.md.', 'HAM audit: Doc-currency: updated README.md.', '- Doc-currency: updated README.md.']) {
      const auditBody = [findingLine, claim].filter(Boolean).join('\r\n');
      const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
        env: ENV,
        hamTerminalRemediation: hamEvidence({ auditBody,
          docCurrency: { status: 'updated', changedFiles: ['README.md'], docsUpdated: ['README.md'] },
        }),
        hamTerminalRemediationGroundTruth: hamGroundTruth({ auditBody, changedFiles: ['README.md'] }),
      });
      assert.equal(result.trace.hamTerminalRemediation.checks.docCurrency, Boolean(claim),
        'only the standalone or legacy inline attestation supplies doc-currency trace evidence');
    }
  });
}

test('ham terminal remediation: standalone doc-currency wins over a legacy validation bullet', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({ prMetadata: { headSha: 'def67890' } });
  const auditBody = '- Doc-currency: not applicable.\nDoc-currency: updated README.md.';
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: hamEvidence({ auditBody,
      docCurrency: { status: 'updated', changedFiles: ['README.md'], docsUpdated: ['README.md'] },
    }),
    hamTerminalRemediationGroundTruth: hamGroundTruth({ auditBody, changedFiles: ['README.md'] }),
  });
  assert.equal(result.trace.hamTerminalRemediation.checks.docCurrency, true);
});

test('PRIMARYLANEPROV-01: exact doc paths affect audit evidence independently of primary-change preservation', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({ prMetadata: { headSha: 'def67890' } });
  const changedFiles = ['src/example.mjs', 'docs/runtime.md', 'docs/operations.md'];
  for (const exactPaths of [false, true]) {
    const auditBody = [
      '- **Add startup diagnostic** (non-blocking) - Updated src/example.mjs.',
      `Doc-currency: updated ${exactPaths ? 'docs/runtime.md and docs/operations.md' : 'the runtime and operations guides'}.`,
    ].join('\n');
    const groundTruth = hamGroundTruth({ auditBody, changedFiles });
    const evidence = buildHamTerminalRemediationEvidenceFromGroundTruth({
      verifiedCommit: groundTruth.commit, verifiedAuditComment: groundTruth.auditComment,
    });
    assert.deepEqual(evidence.auditComment.docCurrency.docsUpdated, exactPaths ? changedFiles.slice(1) : []);
    for (const reverted of [false, true]) {
      const commit = { ...groundTruth.commit, primaryChange: {
        ...groundTruth.commit.primaryChange, ...(reverted ? { finalFiles: [] } : {}),
      } };
      const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
        env: ENV, hamTerminalRemediation: evidence,
        hamTerminalRemediationGroundTruth: { ...groundTruth, commit },
      });
      const trace = result.trace.hamTerminalRemediation;
      assert.equal(trace.checks.docCurrency, exactPaths);
      assert.equal(trace.checks.primaryChange, !reverted);
      assert.equal(trace.activeAuthorized, !reverted);
      assert.equal(result.reasons.includes('primary-change-reverted'), reverted);
    }
  }
});

test('ham terminal remediation: App audit author is mandatory; bookkeeping and empty diff do not veto a validated head', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
    },
    prMetadata: { headSha: 'def67890' },
  });
  const validEvidence = {
    ...hamEvidence(),
    auditComment: {
      body: boundAudit('HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.'),
      docCurrency: {
        status: 'not_applicable',
        changedFiles: ['src/auth.js'],
      },
      findings: [
        { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
        { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
      ],
    },
  };

  const forgedAuthor = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: validEvidence,
    hamTerminalRemediationGroundTruth: hamGroundTruth({ auditAuthor: 'codex-worker-bot' }),
  });
  assert.equal(forgedAuthor.eligible, false, JSON.stringify(forgedAuthor, null, 2));
  assert.equal(forgedAuthor.trace.hamTerminalRemediation.checks.auditCommentAuthor, false);
  assert.deepEqual(forgedAuthor.trace.hamTerminalRemediation.advisoryShortfall, []);

  const looseClosedBy = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: validEvidence,
    hamTerminalRemediationGroundTruth: hamGroundTruth({ closedBy: 'hammer-closer (adversarial-pipe-mode)' }),
  });
  assert.equal(looseClosedBy.eligible, true, JSON.stringify(looseClosedBy, null, 2));
  assert.equal(looseClosedBy.trace.hamTerminalRemediation.checks.closedBy, false);
  assert.deepEqual(looseClosedBy.trace.hamTerminalRemediation.advisoryShortfall, ['closedBy']);

  const mismatchedCounts = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: validEvidence,
    hamTerminalRemediationGroundTruth: hamGroundTruth({ remediatedFindings: '2 addressed (0 blocking, 2 non-blocking)' }),
  });
  assert.equal(mismatchedCounts.eligible, true, JSON.stringify(mismatchedCounts, null, 2));
  assert.equal(mismatchedCounts.trace.hamTerminalRemediation.checks.remediatedFindings, false);
  assert.deepEqual(mismatchedCounts.trace.hamTerminalRemediation.advisoryShortfall, ['remediatedFindings']);

  const emptyDiff = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: validEvidence,
    hamTerminalRemediationGroundTruth: hamGroundTruth({ changedFiles: [] }),
  });
  assert.equal(emptyDiff.eligible, true);
  assert.equal(emptyDiff.trace.hamTerminalRemediation.safetyCoreOk, true);
  assert.equal(emptyDiff.trace.hamTerminalRemediation.checks.nonEmptyCommit, false);
});

test('exhausted request-changes with blocking findings is eligible after validated HAM remediation without operator-approved', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: {
      verdict: 'request-changes',
      blockingFindingCount: 1,
      blockingFindingState: 'known',
      reviewCycleExhausted: true,
    },
    prMetadata: {
      headSha: 'def67890',
    },
  });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV,
    hamTerminalRemediation: {
      ...hamEvidence(),
      auditComment: {
        body: boundAudit('HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.'),
        docCurrency: {
          status: 'not_applicable',
          changedFiles: ['src/auth.js'],
        },
        findings: [
          { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
          { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
        ],
      },
    },
    hamTerminalRemediationGroundTruth: hamGroundTruth(),
  });
  assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
  assert.equal(result.trace.verdict.operatorOverride, false);
  assert.equal(result.trace.finalHammer.active, true);
  assert.equal(result.trace.hamTerminalRemediation.marker, 'ham_terminal_remediation_validated');
  assert.ok(result.trace.hamTerminalRemediation.waived.includes('blocking-findings-present'));
  assert.ok(result.trace.hamTerminalRemediation.waived.includes('verdict-not-settled-success'));
});

for (const variant of ['linked', 'missing', 'foreign', 'non-hammer']) {
  test(`HAMCLOSE-01: commit identity is diagnostic for ${variant}`, () => {
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      reviewState: { headSha: 'abc12345', verdict: 'request-changes',
        blockingFindingCount: 1, blockingFindingState: 'known' },
      prMetadata: { headSha: 'def67890' },
    });
    const groundTruth = hamGroundTruth({ author: null, committer: null });
    if (variant === 'linked') groundTruth.commit.committer = { login: 'the-hammer-lacey[bot]' };
    if (variant === 'foreign') groundTruth.commit.committer = { login: 'other-worker' };
    if (variant === 'missing') delete groundTruth.commit.committer;
    if (variant === 'non-hammer') groundTruth.commit.trailers['Worker-Class'] = 'codex';
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      env: ENV, hamTerminalRemediation: hamEvidence(),
      hamTerminalRemediationGroundTruth: groundTruth,
    });
    assert.equal(result.trace.hamTerminalRemediation.reasonCode, null);
    assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, true);
    assert.equal(result.eligible, true);
  });
}

test('HAMINTENT: hammer provenance cannot self-certify a reverted or unknown primary change', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({ prMetadata: { headSha: 'def67890' } });
  for (const primaryChange of [null, { ...primaryChangeFixture('def67890'), finalFiles: [] }]) {
    const groundTruth = hamGroundTruth();
    groundTruth.commit.primaryChange = primaryChange;
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      hamTerminalRemediation: hamEvidence(), hamTerminalRemediationGroundTruth: groundTruth,
    });
    assert.equal(result.eligible, false);
    assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, false);
    assert.equal(result.trace.hamTerminalRemediation.checks.primaryChange, false);
    assert.ok(result.reasons.includes(primaryChange ? 'primary-change-reverted' : 'primary-change-unknown'));
  }
});


test('HAM identity agrees across reversal, terminal eligibility and closer suppression', () => {
  const reviewedHead = 'a'.repeat(40), currentHead = 'c'.repeat(40);
  const primaryFile = { filename: 'src/auth.js', status: 'modified', additions: 1, deletions: 1,
    patch: '@@ -10 +10 @@\n-old\n+new' };
  const message = `repair\n\nWorker-Class: hammer\nWorker-Ticket: HAM\nClosed-By: hammer (adversarial-pipe-mode)\nReviewed-Head: ${reviewedHead}\nReversal-Authorized-By: PRR_identity finding=1`;
  const review = { node_id: 'PRR_identity', commit_id: reviewedHead, state: 'CHANGES_REQUESTED',
    user: { login: 'lacey-codex-reviewer[bot]' },
    body: '## Blocking issues\n- **Auth repair**\n  - **File:** `src/auth.js`\n  - **Lines:** `10`\n  - **Problem:** Revert.\n## Non-blocking issues\n- None.\n## Verdict\nRequest changes' };
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { headSha: reviewedHead, verdict: 'request-changes',
      blockingFindingCount: 1, blockingFindingState: 'known' },
    prMetadata: { headSha: currentHead },
  });
  for (const [author, committer, commitMessage, allowed] of [
    [null, 'the-hammer-lacey[bot]', message, true], // Ground-truth legacy hammer identity.
    ['codex-worker-bot', 'the-hammer-lacey[bot]', message, false],
    ['the-hammer-lacey[bot]', 'some-human-contributor', message, false],
    ['codex-worker-bot', 'the-hammer-lacey[bot]', message.replace('Closed-By: hammer (adversarial-pipe-mode)', ''), false],
    ['the-hammer-lacey[bot]', 'the-hammer-lacey[bot]', message.replace('Closed-By: hammer (adversarial-pipe-mode)', ''), true],
    ['the-hammer-lacey[bot]', null, message, true],
  ]) {
    const commit = { sha: currentHead, author: { login: author },
      committer: { login: committer }, commit: { message: commitMessage },
      files: [{ ...primaryFile, patch: '@@ -10 +10 @@\n-new\n+old' }] };
    const primaryChange = { ciCost: { headSha: currentHead, ok: true, failedCheck: false }, headSha: currentHead, hasHammerCommits: true,
      primaryHead: reviewedHead, mergeBase: 'b'.repeat(40), primaryFiles: [primaryFile], finalFiles: [],
      reversalAuthorizations: [{ commit, review, reviewedFiles: [primaryFile], parentFiles: [primaryFile] }] };
    const ground = hamGroundTruth({ headSha: currentHead, parentSha: reviewedHead,
      author: commit.author, committer: commit.committer });
    ground.commit.trailers = { ...parseCommitTrailers(commitMessage),
      'remediated-findings': ground.commit.trailers['Remediated-Findings'] };
    ground.commit.primaryChange = primaryChange;
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      env: ENV, hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: reviewedHead }),
      hamTerminalRemediationGroundTruth: ground,
    });
    assert.equal(checkPrimaryChange(primaryChange, currentHead).ok, allowed);
    assert.equal(result.trace.hamTerminalRemediation.checks.commitIdentity, allowed);
    assert.equal(result.trace.hamTerminalRemediation.safetyCoreOk, allowed);
    assert.equal(result.eligible, allowed);
    // Explicit terminal trailers remain a separate suppression path. Exercise
    // the linked identity branch without them, independently of merge authority.
    assert.equal(isTerminalCloserCommitIdentity({ ...commit, commit: { message:
      commitMessage.replace('Closed-By: hammer (adversarial-pipe-mode)', '') } }).suppressed,
    allowed && Boolean(author));
  }
});

test('HAMCLOSE-01 App binding carries authority independently of commit ticket and Closed-By', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', blockingFindingCount: 1, blockingFindingState: 'known' },
    prMetadata: { headSha: 'def67890' },
  });
  for (const overrides of [{ workerTicket: 'HAM-lookalike' }, { closedBy: 'hammer' }]) {
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      env: ENV, hamTerminalRemediation: hamEvidence(),
      hamTerminalRemediationGroundTruth: hamGroundTruth({ author: null,
        committer: 'the-hammer-lacey[bot]', ...overrides }),
    });
    assert.equal(result.trace.hamTerminalRemediation.checks.commitIdentity, false);
    assert.equal(result.eligible, true);
  }
});


test('LABELGATE-01: label-only CI misses carry typed ineligibility', () => {
  const { reviewState, prMetadata, cfg } = eligibleFixture({ prMetadata: {
    statusCheckRollup: [{ name: 'submodule-pointer-gate', conclusion: 'FAILURE' }],
  } });
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, { env: ENV });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('operator-label-required:allow-submodule-pointer-bump'));
  assert.ok(result.reasons.includes('ci-not-green'));
});


test('HAMNOREREVIEW-01 primary-evidence refusal holds without requesting review', async () => {
  const currentHead = 'c'.repeat(40);
  const { reviewState, prMetadata, cfg } = eligibleFixture({
    reviewState: { verdict: 'request-changes', blockingFindingCount: 1,
      nonBlockingFindingCount: 1 },
    prMetadata: { headSha: currentHead },
  });
  const evidence = hamEvidence({ headSha: currentHead });
  const groundTruth = hamGroundTruth({ headSha: currentHead });
  const primary = { ...primaryChangeFixture(currentHead), finalFiles: [] };
  evidence.commit.primaryChange = primary;
  groundTruth.commit.primaryChange = primary;
  const verdict = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
    env: ENV, hamTerminalRemediation: evidence,
    hamTerminalRemediationGroundTruth: groundTruth,
  });
  assert.equal(verdict.eligible, false);
  assert.equal(verdict.trace.hamTerminalRemediation.activeAuthorized, false);
  assert.ok(verdict.reasons.includes('blocking-findings-present'));
  const missingEvidence = primaryChangeExactReviewEvidence(verdict.trace);
  assert.equal(missingEvidence?.evidence, 'reversal-authorization');
  const refusal = { dispatched: false, skipMergeAgent: true, needsOperator: true,
    reason: 'primary-change-repair-required', reasons: verdict.reasons,
    missingEvidence, exactHeadReview: true };
  let requests = 0;
  const recover = (result, owned = false) => recoverStrandedCloserHead({
    result, closerAuthored: true, rootDir: '/fixture', repo: 'fixture/repo',
    prNumber: 1234, headSha: currentHead, logger: { log() {}, warn() {} },
    probeOwnershipImpl: async () => ({ owned, uncertain: false }),
    requestBoundedReviewImpl: async () => { requests++; return { triggered: true }; },
  });
  const recovered = await recover(refusal);
  assert.equal(recovered, null);
  assert.equal(verdict.eligible, false);
  assert.equal(await recover({ ...refusal, exactHeadReview: false }), null);
  assert.equal(await recover(refusal, true), null);
  for (const reason of ['ci-not-green', 'pr-not-mergeable', 'blocking-label-present']) {
    assert.equal(await recover({ ...refusal, reasons: [...refusal.reasons, reason] }), null);
  }
  assert.equal(requests, 0);
});

for (const noDiff of [false, true]) test(`HAMFINAL-02: exact validation closes fleet head (no diff: ${noDiff})`, async () => {
  const reviewedHead = 'abc12345';
  const apiFixture = JSON.parse(readFileSync(new URL('./fixtures/hammer-commits/api.json', import.meta.url), 'utf8'));
  const currentHead = apiFixture.sha;
  const auditBody = `HAM-Validated-Head: ${currentHead}`;
  const { reviewState, prMetadata, cfg } = eligibleFixture({ prMetadata: { headSha: currentHead } });
  const ground = hamGroundTruth({ headSha: currentHead, parentSha: 'remediation-head', reviewedHead: '', auditBody,
    changedFiles: noDiff ? [] : ['src/auth.js'],
    workerClass: noDiff ? 'codex' : 'hammer',
    author: noDiff ? 'lacey-codex-agent[bot]' : 'hammer-worker',
    committer: noDiff ? 'lacey-codex-agent[bot]' : 'hammer-worker' });
  ground.range = await fetchHammerHeadRange({ repo: 'fixture/repo', reviewedHead, currentHead, env: {},
    get: async path => path.endsWith('/commits/main') ? { sha: 'base' }
      : { status: 'ahead', total_commits: 1, commits: [apiFixture] } });
  // Real API response shape: the author is the fleet App; GitHub commits it.
  ground.commit.committer = apiFixture.committer.login;
  const options = { env: ENV, hamTerminalRemediation: hamEvidence({ headSha: currentHead, parentSha: 'remediation-head', auditBody }),
    hamTerminalRemediationGroundTruth: ground };
  const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, options);
  assert.equal(result.eligible, true, JSON.stringify(result));
  assert.equal(result.trace.hamTerminalRemediation.checks.exactValidation, true);
  assert.equal(result.trace.headMatch.current, currentHead);
  for (const invalid of [null, { ...ground.range, verified: false }, { ...ground.range, currentHead: 'moved' }]) {
    const refused = isEligibleForAmaClosure(reviewState, prMetadata, cfg,
      { ...options, hamTerminalRemediationGroundTruth: { ...ground, range: invalid } });
    assert.equal(refused.eligible, false);
    assert.ok(refused.reasons.includes('stale-review-head'));
  }
  const inactive = isEligibleForAmaClosure(reviewState, prMetadata, cfg,
    { ...options, hamTerminalRemediation: { ...options.hamTerminalRemediation, active: false } });
  assert.equal(inactive.eligible, false);
  if (!noDiff) {
    const foreignCommitter = isEligibleForAmaClosure(reviewState, prMetadata, cfg,
      { ...options, hamTerminalRemediationGroundTruth: { ...ground,
        commit: { ...ground.commit, committer: 'lacey-codex-agent[bot]' } } });
    assert.equal(foreignCommitter.eligible, true, 'App exact-head proof is independent of commit metadata');
  }

});

test('HAMFINAL-02: validated hammer never transfers lease recovery to review', async () => {
  let reviews = 0;
  const result = await recoverStrandedCloserHead({
    result: { reason: 'not-eligible', reasons: ['stale-review-head'], hamTerminalRemediationValidated: true },
    closerAuthored: true, headSha: 'validated',
    requestBoundedReviewImpl: async () => { reviews++; },
  });
  assert.equal(result, null);
  assert.equal(reviews, 0);
});

for (const auditAuthor of ['hammer-worker', 'the-hammer-lacey[bot]']) {
  test(`ham terminal remediation: server-rebased HAM commit proves reviewed head with trailer for ${auditAuthor}`, () => {
    const reviewedHead = 'abc12345';
    const rebasedParent = 'fc53d29b';
    const currentHead = 'def67890';
    const auditBody = 'HAM audit: addressed Auth path not threaded in src/auth.js and README note is stale in README.md. Doc-currency: not applicable for changed files src/auth.js.';
    const { reviewState, prMetadata, cfg } = eligibleFixture({
      reviewState: {
        headSha: reviewedHead,
        verdict: 'request-changes',
        blockingFindingCount: 1,
        blockingFindingState: 'known',
        reviewCycleExhausted: true,
      },
      prMetadata: { headSha: currentHead },
    });
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, {
      env: ENV,
      hamTerminalRemediation: {
        ...hamEvidence({
          headSha: currentHead,
          parentSha: reviewedHead,
          reviewedHead,
          auditBody,
        }),
        auditComment: {
          body: auditBody,
          docCurrency: {
            status: 'not_applicable',
            changedFiles: ['src/auth.js'],
          },
          findings: [
            { title: 'Auth path not threaded', blocking: true, file: 'src/auth.js', addressed: true },
            { title: 'README note is stale', blocking: false, file: 'README.md', addressed: true },
          ],
        },
      },
      hamTerminalRemediationGroundTruth: hamGroundTruth({
        headSha: currentHead,
        parentSha: rebasedParent,
        reviewedHead,
        auditAuthor: 'the-hammer-lacey[bot]',
        auditBody,
      }),
    });
    assert.equal(result.eligible, true, JSON.stringify(result, null, 2));
    assert.equal(result.trace.hamTerminalRemediation.checks.parent, true);
    assert.equal(result.trace.hamTerminalRemediation.checks.auditCommentAuthor, true);
    assert.equal(result.trace.hamTerminalRemediation.reviewedParent, reviewedHead);
    assert.equal(result.trace.hamTerminalRemediation.actualParent, rebasedParent);
    assert.equal(result.trace.hamTerminalRemediation.reviewedHeadTrailer, reviewedHead);
    assert.equal(result.trace.headMatch.hamTerminalRemediation, true);
    assert.ok(!result.reasons.includes('stale-review-head'));
    assert.ok(result.trace.hamTerminalRemediation.waived.includes('verdict-not-settled-success'));
  });
}


test('HAMCLOSE-01 exact App-attested git heads pass the real predicate independently of commit identities and signatures', async () => {
  const reviewedHead = 'abc12345';
  const currentHead = 'b'.repeat(40);
  const earlier = 'c'.repeat(40);
  for (const startingBase of [reviewedHead, earlier]) {
    const auditBody = `HAM-Base-Head: ${startingBase}\nHAM-Validated-Head: ${currentHead}`;
    const comment = { author: 'the-hammer-lacey[bot]', body: auditBody };
    const prior = { author: 'the-hammer-lacey[bot]', body: `HAM-Base-Head: ${reviewedHead}\nHAM-Validated-Head: ${earlier}` };
    const ground = hamGroundTruth({ headSha: currentHead, parentSha: earlier, reviewedHead,
      auditBody, changedFiles: ['src/auth.js'], author: 'arbitrary-author', committer: 'arbitrary-committer' });
    ground.commit.commit = { verification: { verified: false, reason: 'unsigned' } };
    ground.auditComment = comment;
    ground.range = await fetchHammerHeadRange({ reviewedHead, currentHead,
      comments: [prior, comment], get() { throw new Error('App proof must not require commit signatures'); } });
    const { reviewState, prMetadata, cfg } = eligibleFixture({ prMetadata: { headSha: currentHead } });
    const options = { env: ENV, hamTerminalRemediation: hamEvidence({ headSha: currentHead,
      parentSha: earlier, auditBody }), hamTerminalRemediationGroundTruth: ground };
    const result = isEligibleForAmaClosure(reviewState, prMetadata, cfg, options);
    assert.equal(result.eligible, true, JSON.stringify(result));
    assert.equal(result.trace.hamTerminalRemediation.checks.exactValidation, true);
    const moved = isEligibleForAmaClosure(reviewState, { ...prMetadata, headSha: 'd'.repeat(40) }, cfg, options);
    assert.equal(moved.eligible, false, 'a push above the exact attestation does not inherit its authority');
  }
});
